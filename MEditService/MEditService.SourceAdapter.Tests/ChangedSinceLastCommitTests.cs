using System.Text;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;
using static MEditService.SourceAdapter.Tests.TestSupport.PluginBaselines;

namespace MEditService.SourceAdapter.Tests;

public sealed partial class SourceRepositoryBesideTheUsersGitTests
{
    private const string Plugin = "Test.esp";
    private const string Document = "plugin-source/Test.esp/npc_/Test.esp/000001.json";

    private static ScratchDirectory SourceMod()
    {
        var modFolder = new ScratchDirectory("medit-users-git-");
        PluginBaselines.Init(modFolder, [new TreeFile(Document, "{\"a\":1}"u8.ToArray())]);
        return modFolder;
    }

    private static string IndexOf(string modFolder) => Path.Combine(modFolder, ".git", "index");

    [Fact]
    public void ReadingTheChanges_LeavesAStatDirtyIndexUnwritten_WhichAPlainGitStatusWouldRewriteUnderIndexLock()
    {
        using var modFolder = SourceMod();
        File.SetLastWriteTimeUtc(Path.Combine(modFolder, Document), new DateTime(2001, 1, 1, 0, 0, 0, DateTimeKind.Utc));
        var before = File.ReadAllBytes(IndexOf(modFolder));

        var repository = TestAdapters.OpenSourceMod(modFolder, GameRelease.Fallout4);
        Assert.Empty(repository.ChangedSinceLastCommit(
            new PluginAddress(Plugin, "TestMod")).Value());

        Assert.Equal(before, File.ReadAllBytes(IndexOf(modFolder)));

        GitProbe.Run(Path.Combine(modFolder, ".git"), modFolder, "status", "--porcelain");
        Assert.NotEqual(before, File.ReadAllBytes(IndexOf(modFolder)));
    }
}

public sealed class SourceRepositoryChangedSinceLastCommitTests : IDisposable
{
    private const string PluginName = "Test.esp";
    private const string NpcFormKey = "000800:Test.esp";
    private const string NpcEditorId = "FixtureNpc";
    private const string NpcBody = "{\n  \"FormKey\": \"000800:Test.esp\",\n  \"EditorID\": \"FixtureNpc\"\n}";
    private const string EditedBody = "{\n  \"FormKey\": \"000800:Test.esp\",\n  \"EditorID\": \"Edited\"\n}";

    private static readonly PluginAddress Plugin = new(PluginName, "TestMod");
    private static readonly GameRelease Release = GameRelease.Fallout4;

    private static readonly string NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk =
        Path.Combine("plugin-source", PluginName, "Npcs", $"{NpcEditorId} - 000800_{PluginName}.json");

    private readonly ScratchDirectory _modFolder = new("medit-changed-");

    public void Dispose() => _modFolder.Dispose();

    private ISourceRepository SourceMod(params TreeFile[] extraFiles)
    {
        var files = new[] { new TreeFile(NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk, Encoding.UTF8.GetBytes(NpcBody)) }.Concat(extraFiles).ToArray();
        PluginBaselines.Init(
            _modFolder, files);
        return TestAdapters.OpenSourceMod(_modFolder, Release);
    }

    private static IReadOnlyDictionary<string, RecordChange> ChangesIn(ISourceRepository repository) =>
        repository.ChangedSinceLastCommit(Plugin).Value();

    [Fact]
    public void AnUnstagedEditNeverGitAdded_ToAFileInitAlreadyCommitted_IsModified()
    {
        var repository = SourceMod();

        File.WriteAllText(Path.Combine(_modFolder, NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk), EditedBody);

        var only = Assert.Single(ChangesIn(repository));
        Assert.Equal(NpcFormKey, only.Key);
        Assert.Equal(RecordChange.Modified, only.Value);
    }

    [Fact]
    public void AnEditWrittenBackToTheCommittedText_ChangesNoRecord()
    {
        var repository = SourceMod();
        File.WriteAllText(Path.Combine(_modFolder, NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk), EditedBody);
        ChangesIn(repository);

        File.WriteAllText(Path.Combine(_modFolder, NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk), NpcBody);

        Assert.Empty(ChangesIn(repository));
    }

    [Fact]
    public void AStagedMoveOfAFileNoRecordIsFiledIn_OutOfAFolderNamedLikeTheTree_ChangesNoRecord_GuardingAgainstARenamesBareOldPathTokenReturningWhichNoRenamesTurnsOff()
    {
        var rootSegment = PluginSourceRoot.For(PluginName).Split(Path.DirectorySeparatorChar)[0];
        const int widthOfThePorcelainStatusCodeAnEntryParseDrops = 3;
        var lookalikeFolderName = new string('x', widthOfThePorcelainStatusCodeAnEntryParseDrops) + rootSegment;
        var oldFolder = Directory.CreateDirectory(Path.Combine(_modFolder, lookalikeFolderName, PluginName)).FullName;
        File.WriteAllText(Path.Combine(oldFolder, "notes.txt"), "notes");
        PluginBaselines.Init(_modFolder, [new TreeFile(NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk, Encoding.UTF8.GetBytes(NpcBody))]);
        var repository = TestAdapters.OpenSourceMod(_modFolder, Release);
        var gitDir = Path.Combine(_modFolder, ".git");
        GitProbe.Run(gitDir, _modFolder, "add", "-f", $"{lookalikeFolderName}/{PluginName}/notes.txt");
        GitProbe.Run(gitDir, _modFolder, "commit", "-q", "-m", "Their own file");
        GitProbe.Run(gitDir, _modFolder, "mv", $"{lookalikeFolderName}/{PluginName}/notes.txt", "notes.txt");

        Assert.Empty(ChangesIn(repository));
    }

    [Fact]
    public void ADocumentHoldingTextBeyondAscii_RenamedWithItsTextKept_ChangesNoRecord()
    {
        var held = Path.Combine("plugin-source", PluginName, "Npcs", $"Held - 000900_{PluginName}.json");
        var repository = SourceMod(new TreeFile(held, Encoding.UTF8.GetBytes($"{{\"FormKey\":\"000900:{PluginName}\",\"Name\":\"Café — Sniper\"}}")));
        GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, "mv",
            held.Replace('\\', '/'), held.Replace("Held", "Renamed", StringComparison.Ordinal).Replace('\\', '/'));

        Assert.Empty(ChangesIn(repository));
    }

    [Fact]
    public void ADocumentRenamedAndEdited_IsModifiedNotDeletedAndAdded()
    {
        var repository = SourceMod();
        var renamed = Path.Combine("plugin-source", PluginName, "Npcs", $"Edited - 000800_{PluginName}.json");
        GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, "mv",
            NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk.Replace('\\', '/'), renamed.Replace('\\', '/'));
        File.WriteAllText(Path.Combine(_modFolder, renamed), EditedBody);

        var only = Assert.Single(ChangesIn(repository));
        Assert.Equal(NpcFormKey, only.Key);
        Assert.Equal(RecordChange.Modified, only.Value);
    }

    [Fact]
    public void AnEditToADocumentSortedBelowItsGroup_IsModified()
    {
        var sortedPath = Path.Combine("plugin-source", PluginName, "Npcs", "SortedByHand", $"Sorted - 000900_{PluginName}.json");
        var repository = SourceMod(new TreeFile(sortedPath, Encoding.UTF8.GetBytes($"{{\"FormKey\":\"000900:{PluginName}\"}}")));

        File.WriteAllText(Path.Combine(_modFolder, sortedPath), $"{{\"FormKey\":\"000900:{PluginName}\",\"EditorID\":\"Edited\"}}");

        var only = Assert.Single(ChangesIn(repository));
        Assert.Equal($"000900:{PluginName}", only.Key);
        Assert.Equal(RecordChange.Modified, only.Value);
    }

    [Fact]
    public void ADocumentTakenOutOfTheWorkingTree_ChangesNoRecordTheTreeHolds()
    {
        var repository = SourceMod();

        File.Delete(Path.Combine(_modFolder, NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk));

        Assert.Empty(ChangesIn(repository));
    }

    [Fact]
    public void AChangedFileAnotherProcessHolds_AnswersTheHold_NeverReadsAsADeletionOrAnUnreadableDocument()
    {
        var repository = SourceMod();
        var path = Path.Combine(_modFolder, NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk);
        File.WriteAllText(path, EditedBody);
        using var held = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None);

        Assert.IsType<SourceFailure.Inaccessible>(repository.ChangedSinceLastCommit(Plugin).Stopped());
    }

    [Fact]
    public void ASourceModTreeWhoseStatusGitCannotReport_AnswersGitsRefusal_NeverReadsAsEveryRecordAdded()
    {
        var repository = SourceMod();
        File.WriteAllText(Path.Combine(_modFolder, ".git", "index"), "not an index");

        Assert.IsType<SourceFailure.GitFailed>(repository.ChangedSinceLastCommit(Plugin).Stopped());
    }

    [Fact]
    public void ATreeWithNoRepository_HasNoLastCommit_SoEveryRecordIsAdded()
    {
        var path = Path.Combine(_modFolder, NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk);
        Directory.CreateDirectory(Path.GetDirectoryName(path).Require());
        File.WriteAllText(path, NpcBody);

        var only = Assert.Single(ChangesIn(TestAdapters.Source().OverFolder(TestMod.In(_modFolder), Release)));

        Assert.Equal((NpcFormKey, RecordChange.Added), (only.Key, only.Value));
    }

    [Fact]
    public void AnUntrackedDocument_IsAdded()
    {
        var repository = SourceMod();
        var untrackedFileStandingInForAPutWhichNeverRunsGitAdd = Path.Combine("plugin-source", PluginName, "Npcs", $"Created - 000900_{PluginName}.json");
        File.WriteAllText(
            Path.Combine(_modFolder, untrackedFileStandingInForAPutWhichNeverRunsGitAdd), $"{{\"FormKey\":\"000900:{PluginName}\",\"EditorID\":\"Created\"}}");

        var only = Assert.Single(ChangesIn(repository));
        Assert.Equal($"000900:{PluginName}", only.Key);
        Assert.Equal(RecordChange.Added, only.Value);
    }

    [Fact]
    public void AnEditToTheHeadersRecordDataJson_NamesItsComputedFormKey_ThoughTheDocumentCarriesNoFormKey()
    {
        var headerPath = PluginSourceRoot.HeaderDocument(PluginName);
        var repository = SourceMod(new TreeFile(headerPath, "{\"MasterReferences\": []}"u8.ToArray()));

        File.WriteAllText(Path.Combine(_modFolder, headerPath), "{\"MasterReferences\": [], \"Changed\": true}");

        var only = Assert.Single(ChangesIn(repository));
        Assert.Equal(PluginHeader.FormKeyFor(ModKey.FromFileName(PluginName)), only.Key);
        Assert.Equal(RecordChange.Modified, only.Value);
    }

    [Theory]
    [InlineData("plugin-source/Test.esp/000800.json")]
    [InlineData("plugin-source/Test.esp/Npcs/000800.txt")]
    [InlineData("plugin-source/Test.esp/Npcs/RecordData.json")]
    [InlineData("plugin-source/Test.esp/Cells/GroupRecordData.json")]
    [InlineData("plugin-source/Test.esp/NotARealFolder/000800.json")]
    public void AChangedFileThatIsNoRecordsDocument_ChangesNoRecord(string relativePath)
    {
        var normalized = relativePath.Replace('/', Path.DirectorySeparatorChar);
        var repository = SourceMod(new TreeFile(normalized, "{}"u8.ToArray()));

        File.WriteAllText(Path.Combine(_modFolder, normalized), "{\"changed\":true}");

        Assert.Empty(ChangesIn(repository));
    }

    [Fact]
    public void AChangedFileOutsideThePluginsSourceRoot_ChangesNoRecord()
    {
        var normalized = Path.Combine("NotPluginSource", "Test.esp", "Npcs", "000800.json");
        var repository = SourceMod();

        Directory.CreateDirectory(Path.Combine(_modFolder, Path.GetDirectoryName(normalized).Require()));
        File.WriteAllText(Path.Combine(_modFolder, normalized), "{\"FormKey\":\"000900:Test.esp\"}");

        Assert.Empty(ChangesIn(repository));
    }

    [Fact]
    public void AnEditToOneEmbeddedChild_NamesThatChildAlone_NeverItsSiblingOrItsOwners()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        var edited = new PlacedObject(mod) { EditorID = "EditedRef" };
        var sibling = new PlacedObject(mod) { EditorID = "SiblingRef" };
        var topCell = new Cell(mod) { EditorID = "TopCell" };
        topCell.Temporary.Add(edited);
        topCell.Temporary.Add(sibling);
        var worldspace = new Worldspace(mod) { EditorID = "World", TopCell = topCell };
        var worldspacePath = PluginSourceRoot.ContainerDocument(Path.Combine(
            PluginSourceRoot.For(PluginName), "Worldspaces",
            $"{worldspace.EditorID} - {worldspace.FormKey.ID:X6}_{worldspace.FormKey.ModKey.FileName}"));
        var repository = SourceMod(new TreeFile(worldspacePath, Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(worldspace, Release))));

        var file = Path.Combine(_modFolder, worldspacePath);
        File.WriteAllText(file, File.ReadAllText(file).Replace("EditedRef", "Renamed", StringComparison.Ordinal));

        var changes = ChangesIn(repository);
        var only = Assert.Single(changes);
        Assert.Equal(edited.FormKey.ToString(), only.Key);
        Assert.Equal(RecordChange.Modified, only.Value);
    }

    private static TreeFile ContainerFile(string relativeDirectory, IMajorRecordGetter record) =>
        new(PluginSourceRoot.ContainerDocument(Path.Combine(PluginSourceRoot.For(PluginName), relativeDirectory, PluginSourceRoot.Leaf(record))),
            Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(record, Release)));

    public static TheoryData<string, string, string[]> EditedHeldInAndChanged => new()
    {
        { SpatialPlugin.WorldspaceEditorId, "worldspace", [SpatialPlugin.WorldspaceEditorId] },
        { SpatialPlugin.ExteriorCellEditorId, "exterior", [SpatialPlugin.ExteriorCellEditorId] },
        { SpatialPlugin.InteriorCellEditorId, "interior", [SpatialPlugin.InteriorCellEditorId] },
    };

    [Theory]
    [MemberData(nameof(EditedHeldInAndChanged))]
    public void AnEditToASpatialRecord_NamesThatRecordAlone_NeverTheCellOrWorldspaceHoldingIt(
        string edited, string heldIn, string[] changed)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        var records = SpatialPlugin.AddTo(mod);
        records.Worldspace.SubCells.Clear();
        var worldspaceFile = ContainerFile("Worldspaces", records.Worldspace);
        var documents = new Dictionary<string, TreeFile>
        {
            ["worldspace"] = worldspaceFile,
            ["exterior"] = ContainerFile(Path.Combine("Worldspaces", PluginSourceRoot.Leaf(records.Worldspace), "0, 0", "0, 0"), records.ExteriorCell),
            ["interior"] = ContainerFile(Path.Combine("Cells", "0", "0"), records.InteriorCell),
        };
        var repository = SourceMod([.. documents.Values]);
        var formKeyOf = new IMajorRecordGetter[] { records.Worldspace, records.ExteriorCell, records.InteriorCell, records.ExteriorRef, records.InteriorRef }
            .ToDictionary(record => record.EditorID ?? "", record => record.FormKey.ToString());
        var holdingTheEdited = Path.Combine(_modFolder, documents[heldIn].RelativePath);

        File.WriteAllText(holdingTheEdited, File.ReadAllText(holdingTheEdited).Replace($"\"{edited}\"", "\"Renamed\"", StringComparison.Ordinal));

        Assert.Equal(
            changed.ToDictionary(name => formKeyOf[name], _ => RecordChange.Modified),
            ChangesIn(repository).ToDictionary(change => change.Key, change => change.Value));
    }
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class SourceRepositoryCommittedTextKeptTests : IDisposable
{
    private const string PluginName = "Test.esp";
    private const string NpcBody = "{\n  \"FormKey\": \"000800:Test.esp\",\n  \"EditorID\": \"FixtureNpc\"\n}";
    private const string FirstEdit = "{\n  \"FormKey\": \"000800:Test.esp\",\n  \"EditorID\": \"First\"\n}";
    private const string SecondEdit = "{\n  \"FormKey\": \"000800:Test.esp\",\n  \"EditorID\": \"Second\"\n}";

    private static readonly PluginAddress Plugin = new(PluginName, "TestMod");
    private static readonly string NpcRelative = Path.Combine("plugin-source", PluginName, "Npcs", $"FixtureNpc - 000800_{PluginName}.json");

    private readonly ScratchDirectory _modFolder = new("medit-committed-kept-");
    private readonly ScratchDirectory _linkedFolder = new("medit-committed-kept-linked-");
    private readonly FakeTimeProvider _clock = new(TimeProvider.System.GetUtcNow());

    public SourceRepositoryCommittedTextKeptTests()
    {
        PluginBaselines.Init(_modFolder, [new TreeFile(NpcRelative, Encoding.UTF8.GetBytes(NpcBody))]);
        Git("checkout", "-q", "-b", "edited");
        File.WriteAllText(NpcPath, FirstEdit);
        Git("add", "-A");
        Git("commit", "-q", "-m", "Edited");
        Git("checkout", "-q", "main");
    }

    public void Dispose()
    {
        _modFolder.Dispose();
        _linkedFolder.Dispose();
    }

    private string NpcPath => Path.Combine(_modFolder, NpcRelative);

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);

    private void PastTheSettleWindow() => _clock.SetUtcNow(TimeProvider.System.GetUtcNow().AddSeconds(3));

    private ISourceRepository Repository(string sourceFolder) =>
        TestAdapters.Source(_clock).OverFolder(TestMod.In(sourceFolder), GameRelease.Fallout4);

    private static IReadOnlyDictionary<string, RecordChange> ChangesIn(ISourceRepository repository, string npcPath) =>
        repository.ChangedSinceLastCommitIn(Plugin, [npcPath], []).Value();

    [Fact]
    public void AWriteToAFileWhoseCommittedTextWasAsked_IsComparedWithoutAskingGitAgain()
    {
        PastTheSettleWindow();
        var repository = Repository(_modFolder);
        File.WriteAllText(NpcPath, FirstEdit);
        ChangesIn(repository, NpcPath);
        File.WriteAllText(NpcPath, SecondEdit);

        var changes = GitOffPath.While(() => ChangesIn(repository, NpcPath));

        Assert.Equal(RecordChange.Modified, Assert.Single(changes).Value);
    }

    [Fact]
    public void AWrittenDocumentWhoseFileKeepsItsStamp_IsComparedInPlaceOfTheFile()
    {
        var written = new WrittenDocument(NpcPath, FirstEdit, FileStamp.Of(NpcPath).Require());

        var changes = Repository(_modFolder).ChangedSinceLastCommitIn(Plugin, [NpcPath], [written]).Value();

        Assert.Equal(RecordChange.Modified, Assert.Single(changes).Value);
    }

    [Theory]
    [InlineData("a commit", "add -A;commit -q -m Edited")]
    [InlineData("a checkout", "checkout -q -f edited")]
    [InlineData("a reset", "reset -q --soft edited")]
    [InlineData("a commit after the refs are packed", "pack-refs --all;add -A;commit -q -m Edited")]
    [InlineData("a branch switch and back", "checkout -q -f edited;checkout -q -f main")]
    public void AMoveOfHead_MakesTheTextAtTheNewLastCommitTheKeptOne(string moveName, string commands)
    {
        PastTheSettleWindow();
        var repository = Repository(_modFolder);
        File.WriteAllText(NpcPath, FirstEdit);
        Assert.NotEmpty(ChangesIn(repository, NpcPath));

        foreach (var command in commands.Split(';'))
        {
            Git(command.Split(' '));
            ChangesIn(repository, NpcPath);
        }

        Assert.True(ChangesIn(repository, NpcPath).Count == 0, $"after {moveName}");
    }

    [Fact]
    public void ACommitInTheTickOfTheLastOne_LeavingTheRefFileTheSameSizeAndDate_MakesItsTextTheKeptOne()
    {
        var repository = Repository(_modFolder);
        File.WriteAllText(NpcPath, FirstEdit);
        Assert.NotEmpty(ChangesIn(repository, NpcPath));
        var refFile = Path.Combine(_modFolder, ".git", "refs", "heads", "main");
        var stamped = File.GetLastWriteTimeUtc(refFile);

        Git("add", "-A");
        Git("commit", "-q", "-m", "Edited");
        File.SetLastWriteTimeUtc(refFile, stamped);
        PastTheSettleWindow();

        Assert.Empty(ChangesIn(repository, NpcPath));
    }

    [Fact]
    public void ACommitInALinkedWorktree_MakesItsTextTheKeptOne()
    {
        PastTheSettleWindow();
        var tree = Path.Combine(_linkedFolder, "linkedtree");
        Git("worktree", "add", "-q", "-b", "linked", tree);
        var linkedNpc = Path.Combine(tree, NpcRelative);
        var repository = Repository(tree);
        File.WriteAllText(linkedNpc, FirstEdit);
        Assert.NotEmpty(ChangesIn(repository, linkedNpc));

        var linkedGitDir = Path.Combine(_modFolder, ".git", "worktrees", "linkedtree");
        GitProbe.Run(linkedGitDir, tree, "add", "-A");
        GitProbe.Run(linkedGitDir, tree, "commit", "-q", "-m", "Edited");

        Assert.Empty(ChangesIn(repository, linkedNpc));
    }
}

public sealed partial class SourceModInTheInstanceRepositoryTests
{
    [Fact]
    public void ItsSource_ReadsWhatChangedSinceTheLastCommit()
    {
        const string Npc = "plugin-source/A.esp/Npcs/FixtureNpc - 000800_A.esp.json";
        var held = "{\n  \"FormKey\": \"000800:A.esp\",\n  \"EditorID\": \"FixtureNpc\"\n}"u8.ToArray();
        Assert.Null(TestAdapters.Source().Init(
            _sourceFolder, SourceInits.BuildFile, Of([new TreeFile(Npc, held)]), [], commit: true, heldIn: SourceModIn.InstanceRepository));
        var repository = TestAdapters.OpenSourceMod(_sourceFolder, GameRelease.Fallout4);
        Assert.Empty(repository.ChangedSinceLastCommit(A).Value());

        File.WriteAllText(Path.Combine(_sourceFolder, Npc), "{\n  \"FormKey\": \"000800:A.esp\",\n  \"EditorID\": \"Edited\"\n}");

        Assert.Equal([Npc], repository.WorkingTreeChangesOf(A).Value());
        Assert.Equal(new KeyValuePair<string, RecordChange>("000800:A.esp", RecordChange.Modified), Assert.Single(repository.ChangedSinceLastCommit(A).Value()));
    }
}
