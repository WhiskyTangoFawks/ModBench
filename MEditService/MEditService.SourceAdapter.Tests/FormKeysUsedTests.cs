using System.Text;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.SourceAdapter.Tests;

public sealed class SourceRepositoryFormKeysUsedTests : IDisposable
{
    private const string PluginName = "FormKeysUsed.esp";
    private static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    private static readonly GameRelease Release = GameRelease.Fallout4;

    private readonly ScratchDirectory _modFolder = new("medit-holds-");

    public void Dispose() => _modFolder.Dispose();

    private string Git(params string[] args) =>
        GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);

    private ISourceRepository SourceMod(params TreeFile[] files)
    {
        if (files.Length == 0) PluginBaselines.InitWithNoRecords(_modFolder);
        else PluginBaselines.Init(_modFolder, files);
        return TestAdapters.OpenSourceMod(_modFolder, Release);
    }

    private (ISourceRepository Repository, string Relative) UnreadableDocument()
    {
        var repository = SourceMod();
        var relative = Path.Combine(PluginSourceRoot.For(PluginName), "Npcs", "RenamedByHand.json");
        var file = Path.Combine(_modFolder, relative);
        Directory.CreateDirectory(Path.GetDirectoryName(file).Require());
        File.WriteAllText(file, $"{{\"FormKey\": \"000850:{PluginName}\", \"EditorID\": \"Hidden\"}}");
        FileModes.Set(file, "000");
        return (repository, relative);
    }

    [Fact]
    public void AnUncommittedHeaderDocument_IsHeld_ThoughNoRefButTheWorkingTreeCarriesIt()
    {
        var headerPath = PluginSourceRoot.HeaderDocument(PluginName);
        var repository = SourceMod(new TreeFile(headerPath, "{\"MasterReferences\": []}"u8.ToArray()));
        var headerFormKey = PluginHeader.FormKeyFor(ModKey.FromFileName(PluginName));

        var headerPathInGitsForwardSlashes = headerPath.Replace('\\', '/');
        Git("rm", "--cached", "-q", "--", headerPathInGitsForwardSlashes);
        Git("commit", "-q", "-m", "leave the header at no ref, as a plugin minted since the last commit has it");

        Assert.Empty(Git("ls-tree", "-r", "--name-only", "HEAD", "--", headerPathInGitsForwardSlashes));
        Assert.True(repository.FormKeysUsed(Plugin).Value().Contains(headerFormKey));
    }

    [Theory]
    [InlineData("Npcs/RenamedByHand.json")]
    [InlineData("Npcs/Misnamed - 000900_FormKeysUsed.esp.json")]
    public void AnUncommittedDocumentNamedForNoKeyItDeclares_IsHeld(string relativePath)
    {
        var repository = SourceMod();
        var file = Path.Combine(_modFolder, PluginSourceRoot.For(PluginName), relativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(file).Require());
        File.WriteAllText(file, $"{{\"FormKey\": \"000850:{PluginName}\", \"EditorID\": \"Hidden\"}}");

        Assert.True(repository.FormKeysUsed(Plugin).Value().Contains($"000850:{PluginName}"));
    }

    public static TheoryData<Func<ISourceRepository, Answer<IReadOnlySet<string>, SourceFailure>>> Queries { get; } =
    [
        repository => repository.FormKeysUsed(Plugin),
        repository => repository.EditorIdsHeld(Plugin),
    ];

    [Theory, Kind(Kinds.Posix)]
    [MemberData(nameof(Queries))]
    public void ADocumentTheTreeListsButCannotRead_StopsTheQuery_NamingIt_RatherThanFreeWhatItHolds(
        Func<ISourceRepository, Answer<IReadOnlySet<string>, SourceFailure>> query)
    {
        var (repository, relative) = UnreadableDocument();

        var stopped = Assert.IsType<SourceFailure.Inaccessible>(query(repository).Stopped());

        Assert.Contains(relative, stopped.Reason);
    }

    [Fact]
    public void ADocumentCommittedWithAnEditorIdThatIsNoString_IsHeld_OnceTheTreeHoldsItReadable()
    {
        var relativePath = Path.Combine(PluginSourceRoot.For(PluginName), "Npcs", $"Fixed - 000850_{PluginName}.json");
        var repository = SourceMod(new TreeFile(relativePath, System.Text.Encoding.UTF8.GetBytes($"{{\"FormKey\": \"000850:{PluginName}\", \"EditorID\": 5}}")));
        File.WriteAllText(Path.Combine(_modFolder, relativePath), $"{{\"FormKey\": \"000850:{PluginName}\", \"EditorID\": \"Fixed\"}}");

        Assert.True(repository.FormKeysUsed(Plugin).Value().Contains($"000850:{PluginName}"));
    }

    [Fact]
    public void AnUncommittedEmbeddedChild_IsHeld_UnderAnyFormKeySpellingThatParses()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        var child = new PlacedObject(mod) { EditorID = "TopCellRef", Position = new P3Float(7f, 8f, 9f), Scale = 6f };
        var topCell = new Cell(mod) { EditorID = "TopCell", WaterHeight = 5f };
        topCell.Temporary.Add(child);
        var worldspace = new Worldspace(mod) { EditorID = "World", TopCell = topCell };
        var worldspacePath = PluginSourceRoot.ContainerDocument(Path.Combine(
            PluginSourceRoot.For(PluginName), "Worldspaces",
            $"{worldspace.EditorID} - {worldspace.FormKey.ID:X6}_{worldspace.FormKey.ModKey.FileName}"));

        var repository = SourceMod(
            new TreeFile(worldspacePath, Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(worldspace, Release))));

        var movedInTheWorkingTreeAlone = $"00080A:{PluginName}";
        var file = Path.Combine(_modFolder, worldspacePath);
        File.WriteAllText(
            file,
            File.ReadAllText(file).Replace(child.FormKey.ToString(), movedInTheWorkingTreeAlone, StringComparison.Ordinal));

        Assert.True(repository.FormKeysUsed(Plugin).Value().Contains(movedInTheWorkingTreeAlone));
        Assert.True(repository.FormKeysUsed(Plugin).Value().Contains($"00080a:{PluginName}"));
        Assert.False(repository.FormKeysUsed(Plugin).Value().Contains($"00099F:{PluginName}"));
    }
}

public sealed class FormKeysUsedOfEmbeddedRecordsTests : SourceModOfEmbeddedRecords
{
    [Fact]
    public void TheEditorIdsHeld_WhenAnEmbeddedChildsEditorIdIsNoString_AreRefusedNamingItsOwnersFileAndTheField()
    {
        GiveANumberForTheEditorId(InteriorCellPath, "TempRef");

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.EditorIdsHeld(Plugin).Stopped());

        Assert.Equal(InteriorCellPath, refused.File?.SourceRelativePath);
        Assert.Contains("a child it embeds has an 'EditorID' that is not a string", refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void TheFormKeysUsed_IncludeEveryChildsFormKey_EmbeddedOrInAFileOfItsOwn()
    {
        var held = Repository.FormKeysUsed(Plugin).Value();

        Assert.Contains(_persistentRef.FormKey.ToString(), held);
        Assert.Contains(_temporaryRef.FormKey.ToString(), held);
        Assert.Contains(_topCellRef.FormKey.ToString(), held);
        Assert.Contains(_exteriorRef.FormKey.ToString(), held);
        Assert.Contains(_topic.FormKey.ToString(), held);
        Assert.Contains(_response.FormKey.ToString(), held);
        Assert.Contains(_response2.FormKey.ToString(), held);
    }
}

public sealed class FormKeysUsedSinceTheLastCommitTests : SourceModOfOneNpcAndAHeader
{
    [Fact]
    public void AKeyTheWorkingTreeDeleted_IsNotUsed_ThoughTheLastCommitHoldsIt()
    {
        var repository = SourceMod();
        repository.Remove(Plugin, new RecordIdentity(NpcFormKey, "npc_", NpcEditorId)).Wrote();

        Assert.DoesNotContain(NpcFormKey, repository.FormKeysUsed(Plugin).Value());
    }

    [Fact]
    public void AKeyCreatedSinceTheLastCommit_IsUsed()
    {
        var repository = SourceMod();
        repository.Put(Plugin, new SourceDocument("000900:Fixture.esp", "weap", "Later", LaterBody)).Wrote();

        Assert.Equal(
            [NpcFormKey, "000900:Fixture.esp"],
            repository.FormKeysUsed(Plugin).Value().Order(StringComparer.Ordinal).ToList());
    }

    [Fact]
    public void APluginWithNoSourceOfItsOwn_UsesNoKey()
    {
        Assert.Empty(SourceMod().FormKeysUsed(new PluginAddress("Other.esp", TestMod.Name)).Value());
    }

    [Fact]
    public void GroupMetadataAndAStrayFileDeclaringNoFormKey_UseNoKey_ForADocumentIsWhatDeclaresAFormKeyNotWhereItSits()
    {
        var repository = SourceMod();
        var npcsFolder = Path.Combine(PluginSourceRoot.In(_modFolder, PluginName), "Npcs");
        File.WriteAllText(Path.Combine(npcsFolder, "GroupRecordData.json"), "{\n  \"Type\": \"npc_\"\n}");
        File.WriteAllText(Path.Combine(npcsFolder, "notes.json"), "{\n  \"Note\": \"scratch\"\n}");

        Assert.Equal([NpcFormKey], repository.FormKeysUsed(Plugin).Value().ToList());
    }

    [Fact]
    public void ADocumentWhoseFormKeyMutagenCannotParse_RefusesTheKeysUsed_RatherThanLoseIt()
    {
        var repository = SourceModWithNpcDeclaring("not-a-formkey");

        var refused = Assert.IsType<SourceFailure.Unreadable>(repository.FormKeysUsed(Plugin).Stopped());

        Assert.Contains("declares not-a-formkey, which is no FormKey", refused.Reason, StringComparison.Ordinal);
    }

    private const string LaterBody = "{\n  \"FormKey\": \"000900:Fixture.esp\",\n  \"EditorID\": \"Later\"\n}";
}
