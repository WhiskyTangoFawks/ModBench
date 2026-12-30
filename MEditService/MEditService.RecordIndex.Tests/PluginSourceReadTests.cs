using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;
using static Mutagen.Bethesda.Skyrim.NpcMixIn;
using DocumentsByFormKey = System.Collections.Generic.Dictionary<string, (string RecordType, string Body)>;

namespace MEditService.RecordIndex.Tests;

public sealed class EditedRecordMarkingTests : KeptNpcInABaseAndItsWinner
{
    [Fact]
    public void AWorkingTreeChange_MarksOnlyTheEditedRecord()
    {
        using var index = Indexes.Reconciled(_fixture);
        var before = index.DocumentOf(_keptNpc, _baseKey);
        index.Edit(_base, before, index.BodyOf(_keptNpc, _baseKey).Replace("KeepMe", "RenamedInWorkingTree", StringComparison.Ordinal));

        Assert.Equal(WorkingTreeState.Modified, index.RowOf(_keptNpc, _baseKey)?.WorkingTreeState);
        Assert.Equal(WorkingTreeState.None, index.RowOf(_keptNpc, _winnerKey)?.WorkingTreeState);
        Assert.Equal(WorkingTreeState.None, index.RowOf(_soleSourcedNpcWhoseOneEntryIsItsOwnWinner, _baseKey)?.WorkingTreeState);
    }

    [Fact]
    public void ATreeDocumentDelimitingItsFormKeyWithAnUnderscore_IsTheRecordTheCanonicalKeyNames()
    {
        using var index = Indexes.Reconciled(_fixture);
        var document = Directory.EnumerateFiles(_base.ModFolderOf(), "*.json", SearchOption.AllDirectories)
            .Single(file => File.ReadAllText(file).Contains("\"KeepMe\"", StringComparison.Ordinal));
        File.WriteAllText(
            document,
            File.ReadAllText(document)
                .Replace(_keptNpc, _keptNpc.Replace(':', '_'), StringComparison.Ordinal)
                .Replace("KeepMe", "EditedInTree", StringComparison.Ordinal));

        index.NextCheckUntil(() => index.RowOf(_keptNpc, _baseKey)?.EditorId == "EditedInTree", "the edit read from the tree");

        Assert.Equal(WorkingTreeState.Modified, index.RowOf(_keptNpc, _baseKey)?.WorkingTreeState);
        Assert.Single(index.ListedIn(_baseKey), row => row.EditorId == "EditedInTree");
    }
}

public sealed class FailedReadStateTests : IDisposable
{
    private const string PluginName = "Plain.esp";
    private const string NpcEditorId = "PlainNpc";

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("failed-read-state")
        .WithPlugin(PluginName, mod => mod.Npcs.AddNew(NpcEditorId), origin: "PlainMod")
        .BuildScattered();
    private (TreeMoment When, Action Act)? _armed;
    private int _treeReads;
    private readonly HookedSource _source;

    private Action<string> _stamping = _ => { };

    public FailedReadStateTests() => _source = new HookedSource(FireIfArmed, text => _stamping(text));

    public void Dispose() => _fixture.Dispose();

    private LoadOrderEntry Plugin => _fixture.Plugins.Single();

    private OpenedIndex Reconciled(IPluginAdapter? adapter = null) =>
        Indexes.Reconciled(_fixture, _fixture.InstanceRoot, adapter, source: _source);

    private RecordSummary TheNpc(OpenedIndex index) =>
        index.ListedIn(Plugin.Key).Single(row => row.EditorId == NpcEditorId);

    private string NpcDocument => Directory.EnumerateFiles(Plugin.ModFolderOf(), "*.json", SearchOption.AllDirectories)
        .Single(file => File.ReadAllText(file).Contains($"\"{NpcEditorId}\"", StringComparison.Ordinal));

    private string StrayDocument => Path.Combine(Path.GetDirectoryName(NpcDocument).Require(), "Stray.json");

    private void ClaimedTwice()
    {
        var document = NpcDocument;
        var backup = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(document).Require(), "Backup")).FullName;
        File.Copy(document, Path.Combine(backup, Path.GetFileName(document)));
    }

    private void Mend()
    {
        foreach (var backup in Directory.EnumerateDirectories(Plugin.ModFolderOf(), "Backup", SearchOption.AllDirectories).ToList())
            Directory.Delete(backup, recursive: true);
    }

    private void Arm(TreeMoment when, Action act) => _armed = (when, act);

    private void FireIfArmed(TreeMoment moment, PluginAddress plugin)
    {
        if (!PluginAddress.Comparer.Equals(plugin, Plugin.Key)) return;
        if (moment == TreeMoment.ReadBegins) Interlocked.Increment(ref _treeReads);
        if (_armed is not { } armed || armed.When != moment) return;
        _armed = null;
        armed.Act();
    }

    private int TreeReads() => Volatile.Read(ref _treeReads);

    private static bool Failed(OpenedIndex index) => index.Status.Failures.Any(f => f.Name == PluginName);

    private bool ReadFromSource(OpenedIndex index) => index.ReadFromItsPluginSource(Plugin.Key);

    private bool SourceUnreadable(OpenedIndex index) => index.ReadFromItsPluginFileForItsUnreadableSource(Plugin.Key);

    private static string Reason(OpenedIndex index) => index.Status.Failures.Single(f => f.Name == PluginName).Reason;

    [Fact]
    public void ABinaryRewrittenDuringAFailedRead_IsReadAgain()
    {
        var adapter = new FailsToOpen(PluginFailures.Unparsed(), atOpen: n => n == 1, () =>
            PluginBinaries.Rewrite(Plugin.Path, mod => mod.Npcs.AddNew("WrittenAfterTheFailure")));

        using var index = Reconciled(adapter);

        Assert.False(Failed(index));
        Assert.Contains(index.ListedIn(Plugin.Key), row => row.EditorId == "WrittenAfterTheFailure");
    }

    [Fact]
    public void ATreeMendedWhileItsBinaryStoodInForIt_IsReadAgain()
    {
        SourceMods.Init(Plugin);
        ClaimedTwice();
        Arm(TreeMoment.ReadEnds, Mend);

        using var index = Reconciled();

        Assert.Null(_armed);
        Assert.False(Failed(index));
        Assert.True(ReadFromSource(index));
    }

    private string GitIndex => Path.Combine(Plugin.ModFolderOf(), ".git", "index");

    private OpenedIndex ATreeWhoseStatusGitCannotReport_OnceARecordChanges()
    {
        SourceMods.Init(Plugin);
        var index = Reconciled();
        var npc = NpcDocument;
        File.Copy(GitIndex, GitIndex + ".good");
        File.WriteAllText(GitIndex, "not an index");
        File.WriteAllText(npc, File.ReadAllText(npc).Replace(NpcEditorId, "RenamedNpc", StringComparison.Ordinal));
        index.NextCheckUntil(() => SourceUnreadable(index), "the binary read in the tree's place");
        return index;
    }

    [Fact]
    public void ATreeWhoseGitIsRepairedOutsideModbench_IsReadFromItsTree_AtTheNextCheck()
    {
        using var index = ATreeWhoseStatusGitCannotReport_OnceARecordChanges();

        File.Move(GitIndex + ".good", GitIndex, overwrite: true);

        index.NextCheckUntil(() => ReadFromSource(index), "the tree read again");
        Assert.Contains(index.ListedIn(Plugin.Key), row => row.EditorId == "RenamedNpc");
    }

    private void TreeReadAgainAtTheNextCheck(OpenedIndex index)
    {
        var readsBefore = TreeReads();
        index.NextCheckUntil(() => TreeReads() > readsBefore, "the tree read again at the next check");
    }

    [Fact]
    public void ABinaryReadThatRanOutOfMemory_BesideAnUnreadableDocument_IsNotReadAgainWhileItsBytesHold()
    {
        SourceMods.Init(Plugin);
        File.WriteAllText(StrayDocument, "{}");
        var binaryReads = 0;
        using var index = Reconciled(new PartwayAdapter(afterRecords: 0, () =>
        {
            Interlocked.Increment(ref binaryReads);
            throw Faults.Of(typeof(OutOfMemoryException));
        }));
        Assert.True(Failed(index));

        index.Reconcile(index.Holder, _fixture.DataFolder, [Plugin with { Origin = Plugin.Origin.ToLowerInvariant() }],
            GameRelease.Fallout4, _fixture.InstanceRoot);

        Assert.Equal(1, Volatile.Read(ref binaryReads));
    }

    [Fact]
    public void ATreeReadAgainAtEveryCheck_ReadsTheBinaryInItsPlaceOncePerChangeOfItsBytes()
    {
        SourceMods.Init(Plugin);
        File.WriteAllText(StrayDocument, "{}");
        using var adapter = new GatedPluginAdapter();
        using var index = Reconciled(adapter);
        Assert.True(SourceUnreadable(index));
        var binaryReads = adapter.OpenedTotal;

        TreeReadAgainAtTheNextCheck(index);
        TreeReadAgainAtTheNextCheck(index);

        Assert.Equal(binaryReads, adapter.OpenedTotal);
        Assert.True(SourceUnreadable(index));
    }

    [Fact]
    public void ATreeUnreadableWhenItsWholeReadBegan_IsReadAgainOnceReadable()
    {
        SourceMods.Init(Plugin);
        using var index = Reconciled();
        var untyped = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(Path.GetDirectoryName(NpcDocument)).Require(), "Untyped")).FullName;
        Arm(TreeMoment.StampsTaken, () => File.WriteAllText(StrayDocument, "{}"));
        File.WriteAllText(Path.Combine(untyped, "Gained.json"), $$"""{"FormKey":"000ABC:{{PluginName}}"}""");
        index.NextCheckUntil(() => SourceUnreadable(index), "the binary read in the tree's place");
        Assert.Null(_armed);
        File.Delete(StrayDocument);
        var readsBefore = TreeReads();

        index.NextCheckUntil(() => TreeReads() > readsBefore, "the tree read again");
    }

    [Fact]
    public void ABinaryHeldByAnotherProcessWhenItIsReadAgain_IsReadAtTheNextCheck()
    {
        using var index = Reconciled(new FailsToOpen(PluginFailures.Inaccessible(), atOpen: n => n == 2));
        PluginBinaries.Rewrite(Plugin.Path, mod => mod.Npcs.AddNew("WrittenBeforeTheHold"));
        index.NextCheckThatMayFailUntil(() => Failed(index), "the held read's failure");

        index.NextCheckUntil(() => !Failed(index), "the binary read again");

        Assert.Contains(index.ListedIn(Plugin.Key), row => row.EditorId == "WrittenBeforeTheHold");
    }

    [Fact]
    public async Task APluginWhoseStringsFileWasMissing_IsReadAgainOnceItArrivesWithItsBytesUnchanged()
    {
        var adapter = new FailsToOpen(await PluginFailures.MissingStringsAsync(), atOpen: n => n == 1);
        using var index = Reconciled(adapter);
        Assert.True(adapter.Failed);

        index.NextCheckUntil(() => !Failed(index), "the plugin read again");

        Assert.Equal(NpcEditorId, TheNpc(index).EditorId);
    }

    [Fact]
    public void ATreeDocumentHeldOnlyWhileTheTreeIsRead_IsReadAgainWithItsBytesUnchanged()
    {
        SourceMods.Init(Plugin);
        var document = NpcDocument;
        Arm(TreeMoment.ReadBegins, () =>
        {
            var hold = File.Open(document, FileMode.Open, FileAccess.Read, FileShare.None);
            Arm(TreeMoment.ReadEnds, hold.Dispose);
        });

        using var index = Reconciled();

        Assert.Equal(2, TreeReads());
        Assert.False(Failed(index));
        Assert.True(ReadFromSource(index));
    }

    [Fact]
    public void ABinaryHeldWhenAWarmLoadOpensIt_KeepsItsLastRead()
    {
        Reconciled().Dispose();

        using var index = Reconciled(new HeldAtFirstRead());

        Assert.Equal(NpcEditorId, TheNpc(index).EditorId);
        Assert.True(Failed(index));
    }

    [Fact]
    public void ABinaryThatHashesButIsHeldWhenItOpens_IsOpenedAtTheNextCheck()
    {
        using var index = Reconciled(new HeldAtFirstRead());
        Assert.True(Failed(index));

        index.NextCheckUntil(() => !Failed(index), "the binary opened again");

        Assert.Equal(NpcEditorId, TheNpc(index).EditorId);
    }

    [Fact]
    public void AValidationThatRunsOutOfMemory_IsThePluginsFailedToRead_WithoutReadingItWhole()
    {
        SourceMods.Init(Plugin);
        using var index = Reconciled();
        var document = NpcDocument;
        File.WriteAllText(document, File.ReadAllText(document).Replace($"\"{NpcEditorId}\"", "\"EditedNpc\"", StringComparison.Ordinal));
        var thrown = Faults.Of(typeof(OutOfMemoryException));
        Arm(TreeMoment.RecordRead, () => throw thrown);
        var readsBefore = TreeReads();

        index.NextCheckThatMayFailUntil(() => Failed(index), "the plugin's failure");

        Assert.StartsWith("Could not validate this plugin's source tree (", Reason(index), StringComparison.Ordinal);
        Assert.Contains(thrown.Message, Reason(index), StringComparison.Ordinal);
        Assert.Equal(NpcEditorId, TheNpc(index).EditorId);
        Assert.Equal(readsBefore, TreeReads());
    }

    [Fact]
    public void AnEditWhoseProjectionRunsOutOfMemoryAfterTheCheckStampedIt_IsThePluginsFailedToRead_WithoutReadingItWhole()
    {
        SourceMods.Init(Plugin);
        using var index = Reconciled();
        var document = NpcDocument;
        File.WriteAllText(document, File.ReadAllText(document).Replace($"\"{NpcEditorId}\"", "\"EditedNpc\"", StringComparison.Ordinal));
        var thrown = Faults.Of(typeof(OutOfMemoryException));
        const int theProjectionsStamp = 2;
        var stampsOfTheEdit = 0;
        _stamping = text =>
        {
            if (text.Contains("\"EditedNpc\"", StringComparison.Ordinal) && Interlocked.Increment(ref stampsOfTheEdit) == theProjectionsStamp)
                throw thrown;
        };
        var readsBefore = TreeReads();

        index.NextCheckThatMayFailUntil(() => Failed(index), "the plugin's failure");

        Assert.Contains(thrown.Message, Reason(index), StringComparison.Ordinal);
        Assert.Equal(readsBefore, TreeReads());
    }

    [Fact]
    public void AWarmLoadWhoseValidationRunsOutOfMemory_IsThePluginsFailedToRead_WithoutReadingItWhole()
    {
        SourceMods.Init(Plugin);
        using (Reconciled()) { }
        var document = NpcDocument;
        File.WriteAllText(document, File.ReadAllText(document).Replace($"\"{NpcEditorId}\"", "\"EditedNpc\"", StringComparison.Ordinal));
        var thrown = Faults.Of(typeof(OutOfMemoryException));
        Arm(TreeMoment.RecordRead, () => throw thrown);
        var readsBefore = TreeReads();

        using var index = Reconciled();

        Assert.Contains(thrown.Message, Reason(index), StringComparison.Ordinal);
        Assert.Equal(readsBefore, TreeReads());
    }

    [Fact]
    public void AWarmLoadWhoseValidationFails_ShowsTheLastRunsRows_AsTheLastGoodRead()
    {
        SourceMods.Init(Plugin);
        using (Reconciled()) { }
        var document = NpcDocument;
        File.WriteAllText(document, File.ReadAllText(document).Replace($"\"{NpcEditorId}\"", "\"EditedNpc\"", StringComparison.Ordinal));
        Arm(TreeMoment.RecordRead, () => throw Faults.Of(typeof(OutOfMemoryException)));

        using var index = Reconciled();

        var problems = Assert.Single(index.Queries.GetProblems().Value());
        var paths = Assert.Single(index.Queries.GetFilePaths(null).Value());
        Assert.Equal((Reason(index), Reason(index)), (problems.Failure, paths.Failure));
    }

    [Theory]
    [InlineData(typeof(InvalidOperationException), "the codec broke", "the codec broke")]
    [InlineData(typeof(InvalidOperationException), "", "could not be read")]
    [InlineData(typeof(IOException), "the file is held", "the file is held")]
    [InlineData(typeof(UnauthorizedAccessException), "the file is held", "the file is held")]
    public void ATreeWhoseReadThrows_SaysWhy_NeverBlank_OnThePluginsFolder(Type thrown, string message, string expected)
    {
        SourceMods.Init(Plugin);
        void Throw()
        {
            Arm(TreeMoment.ReadBegins, Throw);
            throw (Exception)System.Activator.CreateInstance(thrown, message).Require();
        }
        Arm(TreeMoment.ReadBegins, Throw);

        using var index = Reconciled();

        var unreadable = index.PluginResponseOf(Plugin.Key)?.PluginSourceUnreadable.Require();
        Assert.Contains(expected, unreadable?.Reason, StringComparison.Ordinal);
        Assert.Equal([PluginSourceRoot.In(Plugin.ModFolderOf(), Plugin.Name)], unreadable?.Paths);
    }

    [Fact]
    public void AWarmValidationThatThrows_ReadsThePluginWhole()
    {
        SourceMods.Init(Plugin);
        Reconciled().Dispose();
        var document = NpcDocument;
        File.WriteAllText(document, File.ReadAllText(document).Replace($"\"{NpcEditorId}\"", "\"EditedNpc\"", StringComparison.Ordinal));

        Arm(TreeMoment.RecordRead, () => throw new TimeoutException("the tree could not be compared"));

        using var index = Reconciled();

        Assert.Null(_armed);
        Assert.False(Failed(index));
        Assert.Contains(index.ListedIn(Plugin.Key), row => row.EditorId == "EditedNpc");
    }

    private sealed class HeldAtFirstRead : DelegatingPluginAdapter
    {
        private int _read;

        public HeldAtFirstRead() : base(TestAdapters.Mutagen()) { }

        public override Answer<PluginContent, PluginFailure> ReadContent(
            ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
            Interlocked.Increment(ref _read) == 1
                ? PluginFailures.Inaccessible()
                : base.ReadContent(modPath, loadOrder, strings, pluginSourceStyles);
    }

    private enum TreeMoment { StampsTaken, ReadBegins, ReadEnds, RecordRead }

    private sealed class HookedSource(Action<TreeMoment, PluginAddress> at, Action<string> stamping) : DelegatingSourceAdapter(TestAdapters.Source())
    {
        public override string ContentStamp(string text)
        {
            stamping(text);
            return base.ContentStamp(text);
        }

        public override ISourceRepositoryReads? Over(RegisteredPlugin plugin, GameRelease release) =>
            base.Over(plugin, release) is { } reads ? new HookedRepository(reads, at) : null;

        public override ISourceRepositoryReads? TreeOf(RegisteredPlugin plugin, GameRelease release) =>
            SourceReads(plugin) ? Over(plugin, release) : null;
    }

    private sealed class HookedRepository(ISourceRepositoryReads inner, Action<TreeMoment, PluginAddress> at) : ISourceRepositoryReads
    {
        public RecordStamps StampsOf(PluginAddress plugin)
        {
            var stamps = inner.StampsOf(plugin);
            at(TreeMoment.StampsTaken, plugin);
            return stamps;
        }

        public Answer<T, SourceFailure> ReadDocuments<T>(PluginAddress plugin, Func<IPluginDocuments, T> read)
        {
            at(TreeMoment.ReadBegins, plugin);
            try
            {
                return inner.ReadDocuments(plugin, read);
            }
            finally
            {
                at(TreeMoment.ReadEnds, plugin);
            }
        }

        public Answer<SourceDocument?, SourceFailure> RecordOf(PluginAddress plugin, RecordIdentity identity)
        {
            at(TreeMoment.RecordRead, plugin);
            return inner.RecordOf(plugin, identity);
        }

        public Answer<FilesRead?, SourceFailure> ReadFiles(PluginAddress plugin, IReadOnlyList<string> files, IReadOnlyList<WrittenDocument> written) =>
            inner.ReadFiles(plugin, files, written);

        public Answer<IReadOnlyDictionary<string, RecordChange>, SourceFailure> ChangedSinceLastCommitIn(
            PluginAddress plugin, IReadOnlyList<string> files, IReadOnlyList<WrittenDocument> written) =>
            inner.ChangedSinceLastCommitIn(plugin, files, written);

        public FilesStamp RepositoryStamp() => inner.RepositoryStamp();

        public Answer<IReadOnlyDictionary<string, RecordChange>, SourceFailure> ChangedSinceLastCommit(PluginAddress plugin) =>
            inner.ChangedSinceLastCommit(plugin);

        public Answer<IReadOnlyList<string>, SourceFailure> WorkingTreeChangesOf(PluginAddress plugin) =>
            inner.WorkingTreeChangesOf(plugin);

        public SourceFailure? WhyUnreadable(PluginAddress plugin, RecordIdentity identity, string body) =>
            inner.WhyUnreadable(plugin, identity, body);

        public Answer<SourceDocument?, SourceFailure> RecordFromText(PluginAddress plugin, string formKey, string text) =>
            inner.RecordFromText(plugin, formKey, text);

        public Answer<DocumentFile?, SourceFailure> DocumentOf(PluginAddress plugin, RecordIdentity identity) => inner.DocumentOf(plugin, identity);

        public Answer<string?, SourceFailure> RelativePathOf(PluginAddress plugin, RecordIdentity identity) => inner.RelativePathOf(plugin, identity);

        public Answer<string?, SourceFailure> FileNameOf(PluginAddress plugin, RecordIdentity identity) => inner.FileNameOf(plugin, identity);
    }
}

public sealed class FormIdChangeRederivationTests : IDisposable
{
    private readonly IndexedContainerMod _mod = new();
    private OpenedIndex Index => _mod.Index;

    public void Dispose() => _mod.Dispose();

    private IEnumerable<ChildRecordSummary> ChildrenOf(string cellKey)
    {
        var children = Index.Queries.GetCellChildRecords(_mod.Plugin, cellKey).Value();
        return children.Persistent.Concat(children.Temporary);
    }

    private string EmbeddedNavmeshKeyReadFromTheLiveChildRows =>
        ChildrenOf(_mod.EmbedCell).Single(c => c.RecordType == "navm").FormKey;

    private bool HoldsNavmesh(string cellKey, string navmeshKey) =>
        Index.Queries.GetCellChildRecords(_mod.Plugin, cellKey).Value().Temporary
            .Any(c => c.FormKey == navmeshKey && c.RecordType == "navm");

    private void ChangeFormIdWithATwoSidedPutAndRemoveThenNextCheck(string oldFormKey, string newFormKey, string newBody)
    {
        var repository = SourceMods.RepositoryOf(_mod.Entry);
        var current = Index.DocumentOf(oldFormKey, _mod.Plugin);
        repository.Put(_mod.Plugin, new SourceDocument(newFormKey, current.RecordType, current.EditorId, newBody)).Wrote();
        repository.Remove(_mod.Plugin, new RecordIdentity(oldFormKey, current.RecordType, current.EditorId)).Wrote();
        _mod.Index.NextCheck();
    }

    [Fact]
    public void ChangingTheFormIdOfAContainersOwnRecord_RepointsItsChildrensRows_AndTheOldKeyAnswersNothing()
    {
        var oldCellKey = _mod.EmbedCell;
        var navmesh = EmbeddedNavmeshKeyReadFromTheLiveChildRows;
        const string newCellKey = "F00010:ContainerFixture.esp";
        var before = _mod.Entry.SourceTextOf(Index.DocumentOf(oldCellKey, _mod.Plugin));
        var newBody = before.Replace(oldCellKey, newCellKey, StringComparison.Ordinal);
        Assert.NotEqual(before, newBody);

        ChangeFormIdWithATwoSidedPutAndRemoveThenNextCheck(oldCellKey, newCellKey, newBody);

        Assert.True(HoldsNavmesh(newCellKey, navmesh));
        Assert.Equal("temporary", Index.PlacementGroupIn(_mod.Plugin, newCellKey, _mod.TemporaryRef));

        Assert.Null(Index.CopyIn(oldCellKey, _mod.Plugin));
        Assert.Empty(ChildrenOf(oldCellKey));
    }

    [Fact]
    public void ChangingTheFormIdOfAnEmbeddedNavigationMesh_MovesItsChildRow_InFormIdOrderAmongItsCellsTemporaryChildren()
    {
        var cellKey = _mod.EmbedCell;
        var oldNavmeshKey = EmbeddedNavmeshKeyReadFromTheLiveChildRows;
        const string lowerNavmeshKey = "000001:ContainerFixture.esp";
        var document = Index.DocumentOf(cellKey, _mod.Plugin);

        Index.Edit(_mod.Entry, document, _mod.Entry.SourceTextOf(document).Replace(oldNavmeshKey, lowerNavmeshKey, StringComparison.Ordinal));

        Assert.Equal(lowerNavmeshKey, Index.Queries.GetCellChildRecords(_mod.Plugin, cellKey).Value().Temporary[0].FormKey);
        Assert.False(HoldsNavmesh(cellKey, oldNavmeshKey));
    }

    private static void RekeyTheWorldspace(OneExteriorCellWorldspaceFixture fixture, string newWorldspaceKey)
    {
        var current = fixture.Index.DocumentOf(fixture.Worldspace, fixture.Plugin);
        var repository = SourceMods.RepositoryOf(fixture.Entry);
        var identity = new RecordIdentity(fixture.Worldspace, current.RecordType, current.EditorId);
        repository.SaveChanges(repository.ChangesToRekey(fixture.Plugin, identity, newWorldspaceKey)).Wrote();
    }

    private static void RederiveTheWholePluginBecauseParentWorldspaceIsDerivedByWalkingTheWholeBlockTree(OneExteriorCellWorldspaceFixture fixture)
    {
        PluginBinaries.Touch(fixture.Entry.Path);
        fixture.Index.NextCheck();
    }

    [Fact]
    public void ChangingTheFormIdOfAWorldspace_MovesItsExteriorCell_AndTheOldKeyAnswersNothing()
    {
        using var fixture = new OneExteriorCellWorldspaceFixture();
        Assert.Equal([fixture.ExteriorCell], fixture.CellsOf(fixture.Worldspace));
        const string newWorldspaceKey = "F00020:WorldspaceFormId.esp";

        RekeyTheWorldspace(fixture, newWorldspaceKey);
        RederiveTheWholePluginBecauseParentWorldspaceIsDerivedByWalkingTheWholeBlockTree(fixture);

        Assert.Equal([fixture.ExteriorCell], fixture.CellsOf(newWorldspaceKey));
        Assert.Empty(fixture.CellsOf(fixture.Worldspace));
    }

    private sealed class OneExteriorCellWorldspaceFixture : IDisposable
    {
        private const string PluginName = "WorldspaceFormId.esp";
        private const string OriginNamingItsOwnModFolderBecauseInitAppliesToNothingElse = "WorldspaceFormIdMod";
        private readonly ScatteredFixtureData _fixture;

        public LoadOrderEntry Entry { get; }
        public PluginAddress Plugin => Entry.Key;
        public OpenedIndex Index { get; }
        public string Worldspace { get; }
        public string ExteriorCell { get; }

        public OneExteriorCellWorldspaceFixture()
        {
            FormKey worldspace = default, exteriorCell = default;
            _fixture = new PluginFixtureBuilder("worldspace-formid")
                .WithPlugin(PluginName, mod =>
                {
                    var world = new Worldspace(mod) { EditorID = "TestWorld" };
                    var ext = new Cell(mod) { EditorID = "ExtCell", Grid = new CellGrid { Point = new P2Int(3, 4) } };
                    var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
                    subBlock.Items.Add(ext);
                    var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
                    block.Items.Add(subBlock);
                    world.SubCells.Add(block);
                    mod.Worldspaces.Add(world);
                    (worldspace, exteriorCell) = (world.FormKey, ext.FormKey);
                }, origin: OriginNamingItsOwnModFolderBecauseInitAppliesToNothingElse)
                .BuildScattered()
                .CompiledPlugin();
            Entry = _fixture.Plugins.Single();
            (Worldspace, ExteriorCell) = (worldspace.ToString(), exteriorCell.ToString());
            Index = Indexes.Reconciled(_fixture);
        }

        public IEnumerable<string> CellsOf(string worldspace) =>
            Index.Queries.GetWorldspaceBlocks(Plugin, worldspace).Value().Blocks
                .SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells).Select(c => c.FormKey);

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }
}

public sealed class HandEditsReachTheNextCheckTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _mod;
    private readonly OpenedIndex _index;
    private readonly string _npc;

    public HandEditsReachTheNextCheckTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("refresh-by-keys")
            .WithPlugin("Fixture.esp", mod => npc = mod.Npcs.AddNew("FixtureNpc").FormKey, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        _mod = _fixture.Plugins.Single();
        _npc = npc.ToString();
        _index = Indexes.Reconciled(_fixture);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    [Fact]
    public void AHandEdit_LeavesTheServedDocumentUnchanged_UntilTheNextCheck()
    {
        var before = _index.BodyOf(_npc, _mod.Key);

        _mod.HandEdit(_index.DocumentOf(_npc, _mod.Key), "\"FixtureNpc\"", "\"RenamedByHand\"");

        Assert.Equal(before, _index.BodyOf(_npc, _mod.Key));
        Assert.Equal("FixtureNpc", _index.CopyIn(_npc, _mod.Key)?.EditorId);

        _index.NextCheck();

        Assert.Equal("RenamedByHand", _index.CopyIn(_npc, _mod.Key)?.EditorId);
    }

    [Fact]
    public void ADocumentTheTreeGains_LandsAsARecordListedAsAdded()
    {
        var formKey = "000F00:Fixture.esp";
        var body = _index.BodyOf(_npc, _mod.Key)
            .Replace(_npc, formKey, StringComparison.Ordinal)
            .Replace("\"FixtureNpc\"", "\"HandCreated\"", StringComparison.Ordinal);
        SourceMods.RepositoryOf(_mod).Put(_mod.Key, new SourceDocument(formKey, "npc_", "HandCreated", body)).Wrote();

        _index.NextCheck();

        Assert.Equal("HandCreated", _index.CopyIn(formKey, _mod.Key)?.EditorId);
        var listing = _index.Queries.GetRecords(["npc_"], _mod.Key, search: null, limit: 50, offset: 0).Value();
        Assert.Equal(WorkingTreeState.Added, listing.Items.Single(i => i.FormKey == formKey).WorkingTreeState);
    }
}

public sealed class PluginSourceUnreadableTests : IDisposable
{
    private const string PluginName = "Fixture.esp";
    private const string NpcEditorId = "FixtureNpc";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _entry;
    private readonly string _npc;

    public PluginSourceUnreadableTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("plugin-source-unreadable")
            .WithPlugin(PluginName, mod => npc = mod.Npcs.AddNew(NpcEditorId).FormKey, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        _entry = _fixture.Plugins.Single();
        _npc = npc.ToString();
    }

    public void Dispose() => _fixture.Dispose();

    private PluginAddress Plugin => _entry.Key;

    private string SourceRoot => PluginSourceRoot.In(_entry.ModFolderOf(), PluginName);

    private string NpcDocument => Directory.EnumerateFiles(SourceRoot, "*.json", SearchOption.AllDirectories)
        .Single(file => File.ReadAllText(file).Contains($"\"{_npc}\"", StringComparison.Ordinal));

    private string BackupOfTheNpcDocumentClaimingItsFormKeyAgain()
    {
        var document = NpcDocument;
        var folder = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(document).Require(), "Backup")).FullName;
        var backup = Path.Combine(folder, Path.GetFileName(document));
        File.Copy(document, backup);
        return backup;
    }

    private OpenedIndex Reconciled() => Indexes.Reconciled(_fixture, _fixture.InstanceRoot);

    [Fact]
    public void APluginItsBuiltModsPluginSourceHoldsNoFolderFor_ReadsItsPluginFile_AsAPluginWithNoPluginSource()
    {
        Directory.Delete(SourceRoot, recursive: true);

        using var index = Reconciled();

        Assert.Equal(NpcEditorId, index.DocumentOf(_npc, Plugin).EditorId);
        Assert.True(index.ReadAsAPluginWithNoPluginSource(Plugin));
        Assert.Empty(index.Status.Failures);
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task APluginSourceWithTwinFoldersNeitherSpelledAsTheLoadOrderNamesIt_NamesBothFolders_AndSoDoesItsReadBack()
    {
        var sources = Path.GetDirectoryName(SourceRoot).Require();
        Directory.Move(SourceRoot, Path.Combine(sources, PluginName.ToUpperInvariant()));
        Directory.CreateDirectory(Path.Combine(sources, PluginName.ToLowerInvariant()));

        using var index = Reconciled();

        var unreadable = index.PluginResponseOf(Plugin)?.PluginSourceUnreadable.Require();
        Assert.Contains(PluginName.ToUpperInvariant(), unreadable?.Reason, StringComparison.Ordinal);
        Assert.Contains(PluginName.ToLowerInvariant(), unreadable?.Reason, StringComparison.Ordinal);
        Assert.Equal([SourceRoot], unreadable?.Paths);
        var unread = await index.Queries.Hold([HandedPlugin.ReadBackSource(Plugin)], CancellationToken.None);
        Assert.Contains(PluginName.ToUpperInvariant(), unread, StringComparison.Ordinal);
        Assert.Contains(PluginName.ToLowerInvariant(), unread, StringComparison.Ordinal);
    }

    [Fact, Kind(Kinds.Posix)]
    public void APluginWhoseModSourceCannotBeListed_ShowsItsPluginFile_WithWhyOnItsPluginSource_AndTheIndexAnswers()
    {
        var sources = Path.GetDirectoryName(SourceRoot).Require();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        FileModes.Set(sources, "000");
        try
        {
            index.Receive(holder, SnapshotPlugins.Snapshot(_fixture.DataFolder, _fixture.InstanceRoot, GameRelease.Fallout4, _fixture.Plugins,
                modSources: [new ModSource(_entry.Origin, _entry.ModFolderOf(), _entry.ModFolderOf())]));

            Assert.Equal(LoadOrderState.Ready, index.Status.State);
            Assert.Equal(NpcEditorId, index.DocumentOf(_npc, Plugin).EditorId);
            var unreadable = index.PluginResponseOf(Plugin)?.PluginSourceUnreadable.Require();
            Assert.Contains(sources, unreadable?.Reason, StringComparison.Ordinal);
            Assert.Equal([SourceRoot], unreadable?.Paths);
        }
        finally
        {
            FileModes.Set(sources, "700");
        }
    }

    [Fact]
    public void APluginSourceThatFailsItsRead_SaysWhichFileStoppedIt_OnEachFile()
    {
        var document = NpcDocument;
        var backup = BackupOfTheNpcDocumentClaimingItsFormKeyAgain();

        using var index = Reconciled();

        var unreadable = index.PluginResponseOf(Plugin)?.PluginSourceUnreadable;
        Assert.Contains(Path.GetFileName(backup), unreadable?.Reason, StringComparison.Ordinal);
        Assert.Equivalent(new[] { document, backup }, unreadable?.Paths, strict: true);
    }

    [Fact]
    public void ACopyInAPluginThatIsNotActiveAndWhoseSourceIsUnreadable_IsRenderedFromItsPluginFile()
    {
        File.WriteAllText(NpcDocument, File.ReadAllText(NpcDocument).Replace(NpcEditorId, "EditedInTheTree", StringComparison.Ordinal));
        BackupOfTheNpcDocumentClaimingItsFormKeyAgain();
        using var index = Indexes.Reconciled(_fixture.DataFolder, [_entry with { Enabled = false }], _fixture.InstanceRoot);

        var rendered = index.Queries.GetRenderedDocument(Plugin, _npc).Value();

        Assert.Contains(NpcEditorId, rendered?.Text);
        Assert.DoesNotContain("EditedInTheTree", rendered?.Text);
    }

    [Fact]
    public void APluginSourceThatFailsOnceRead_ReadsItsPluginFile_NotTheTreesLastRows_AndOnceMendedItsTreeAgain()
    {
        using var index = Reconciled();
        var npc = index.DocumentOf(_npc, Plugin);
        index.Edit(_entry, npc, index.BodyOf(_npc, Plugin).Replace(NpcEditorId, "EditedInTheTree", StringComparison.Ordinal));
        Assert.Equal("EditedInTheTree", index.DocumentOf(_npc, Plugin).EditorId);
        var backup = BackupOfTheNpcDocumentClaimingItsFormKeyAgain();
        index.NextCheckUntil(
            () => index.ReadFromItsPluginFileForItsUnreadableSource(Plugin), "the plugin file read in its place");
        Assert.Equal(NpcEditorId, index.DocumentOf(_npc, Plugin).EditorId);
        Assert.Empty(index.Status.Failures);

        File.Delete(backup);
        index.NextCheckUntil(() => index.ReadFromItsPluginSource(Plugin), "the tree read again");

        Assert.Equal("EditedInTheTree", index.DocumentOf(_npc, Plugin).EditorId);
        Assert.Contains("belongs at", Assert.Single(index.SourceProblems()).Message, StringComparison.Ordinal);
    }

    [Fact]
    public void APluginSourceWrittenWhereThereWasNone_IsReadFromItsTree_AtTheNextCheck()
    {
        var aside = Path.Combine(_fixture.InstanceRoot, "aside");
        Directory.Move(SourceRoot, aside);
        using var index = Reconciled();
        Assert.True(index.ReadAsAPluginWithNoPluginSource(Plugin));

        Directory.Move(aside, SourceRoot);

        index.NextCheckUntil(() => index.ReadFromItsPluginSource(Plugin), "the tree read");
    }

    [Fact]
    public void APluginSourceRenamedAwayFromItsPluginFile_ReadsThePluginFile_AsAPluginWithNoPluginSource()
    {
        using var index = Reconciled();
        var npc = index.DocumentOf(_npc, Plugin);
        index.Edit(_entry, npc, index.BodyOf(_npc, Plugin).Replace(NpcEditorId, "EditedInTheTree", StringComparison.Ordinal));

        Directory.Move(SourceRoot, PluginSourceRoot.In(_entry.ModFolderOf(), "Renamed.esp"));

        index.NextCheckUntil(
            () => index.ReadAsAPluginWithNoPluginSource(Plugin), "the plugin file read in its place");
        Assert.Equal(NpcEditorId, index.DocumentOf(_npc, Plugin).EditorId);
    }
}

public sealed class PluginSourceNoBuildHasMadeTests : IDisposable
{
    private const string PluginName = "Fixture.esp";
    private const string NpcEditorId = "FixtureNpc";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _entry;

    public PluginSourceNoBuildHasMadeTests()
    {
        _fixture = new PluginFixtureBuilder("plugin-source-unbuilt")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew(NpcEditorId), origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        _entry = _fixture.Plugins.Single();
    }

    public void Dispose() => _fixture.Dispose();

    private PluginAddress Plugin => _entry.Key;

    private string SourceRoot => PluginSourceRoot.In(_entry.ModFolderOf(), PluginName);

    private OpenedIndex Reconciled(params LoadOrderEntry[] handed) => Indexes.Reconciled(
        _fixture.DataFolder, handed, _fixture.InstanceRoot, modSources: [new ModSource(_entry.Origin, _entry.ModFolderOf(), _entry.ModFolderOf())]);

    private OpenedIndex ReconciledWithNoBuild()
    {
        File.Delete(_entry.Path);
        return Reconciled();
    }

    private bool Resolves(OpenedIndex index) => index.Queries.ResolveNames([new NameQuery(PluginName, _entry.Origin)]).Holds(out _, out _);

    private static string NpcDocumentIn(string root) => Directory.EnumerateFiles(root, "*.json", SearchOption.AllDirectories)
        .Single(file => File.ReadAllText(file).Contains($"\"{NpcEditorId}\"", StringComparison.Ordinal));

    private JsonElement[] Rows(OpenedIndex index) =>
        index.Queries.Selected($"SELECT editor_id, is_active FROM npc_ WHERE plugin = '{PluginName}' AND origin = '{_entry.Origin}'");

    private (string?, bool) Row(OpenedIndex index)
    {
        var row = Assert.Single(Rows(index));
        return (row.GetProperty("editor_id").GetString(), row.GetProperty("is_active").GetBoolean());
    }

    [Fact]
    public void APluginNoBuildHasMade_ResolvesAsAPluginOfItsMod_AndASelectReadsItsRecordsAsNotActive()
    {
        using var index = ReconciledWithNoBuild();

        Assert.Equal(Plugin, Assert.Single(index.Queries.ResolveNames([new NameQuery(PluginName, _entry.Origin)]).Value()).Plugin);
        Assert.Equal((NpcEditorId, false), Row(index));
    }

    [Fact]
    public void APluginNoBuildHasMadeWhosePluginSourceDoesNotRead_FailsToRead_SayingWhy()
    {
        var npcDocument = NpcDocumentIn(SourceRoot);
        File.WriteAllText(npcDocument, "not a document");

        using var index = ReconciledWithNoBuild();

        var failure = Assert.Single(index.Status.Failures);
        Assert.Equal((PluginName, _entry.Origin), (failure.Name, failure.Origin));
        Assert.Contains(Path.GetFileName(npcDocument), failure.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void ABuiltPluginWithPluginSource_StaysOnePluginOfItsMod()
    {
        using var index = Reconciled(_entry);

        Assert.Equal((NpcEditorId, true), Row(index));
    }

    [Fact]
    public void PluginSourceWrittenOnDisk_Joins_AndDeleted_Leaves_AtTheChangeItsPathsSignal()
    {
        var aside = Path.Combine(_fixture.InstanceRoot, "aside");
        Directory.Move(SourceRoot, aside);
        using var index = ReconciledWithNoBuild();
        Assert.False(Resolves(index));

        Directory.Move(aside, SourceRoot);
        index.SignalChange([new PluginChange(Plugin, [SourceRoot])]);
        Waits.Reached(() => Rows(index).Length > 0, "the plugin's records joining");
        Assert.True(Resolves(index));

        Directory.Delete(SourceRoot, recursive: true);
        index.SignalChange([new PluginChange(Plugin, [SourceRoot])]);
        Waits.Reached(() => Rows(index).Length == 0, "the plugin's records leaving");
        Assert.False(Resolves(index));
    }

    private OpenedIndex ReconciledBeforeItsPluginSourceIsWritten(out string written)
    {
        written = Path.Combine(_fixture.InstanceRoot, "aside");
        Directory.Move(SourceRoot, written);
        return ReconciledWithNoBuild();
    }

    [Fact]
    public async Task PluginSourceWrittenOfAPluginNoBuildHasMade_IsHeld_OnceItsReadBackIsAnswered()
    {
        using var index = ReconciledBeforeItsPluginSourceIsWritten(out var written);
        Directory.Move(written, SourceRoot);

        Assert.Null(await index.Queries.Hold([HandedPlugin.ReadBackSource(Plugin)], CancellationToken.None));

        Assert.Equal((NpcEditorId, false), Row(index));
    }

    [Fact]
    public async Task PluginSourceWrittenOfAPluginNoBuildHasMadeThatDoesNotRead_IsAnsweredWhy()
    {
        using var index = ReconciledBeforeItsPluginSourceIsWritten(out var written);
        var npcDocument = NpcDocumentIn(written);
        File.WriteAllText(npcDocument, "not a document");
        Directory.Move(written, SourceRoot);

        var unread = await index.Queries.Hold([HandedPlugin.ReadBackSource(Plugin)], CancellationToken.None);

        Assert.Contains(Path.GetFileName(npcDocument), unread, StringComparison.Ordinal);
    }

    [Fact, Kind(Kinds.Posix)]
    public void PluginSourceThatCannotBeListed_KeepsThePluginsItListed_FailedToRead_SayingWhy_UntilItCanBe()
    {
        using var index = ReconciledWithNoBuild();
        var sources = Path.GetDirectoryName(SourceRoot).Require();

        FileModes.Set(sources, "000");
        try
        {
            index.NextCheckThatMayFailUntil(() => index.Status.Failures.Count > 0, "the plugin failing to read");
        }
        finally
        {
            FileModes.Set(sources, "700");
        }

        var failure = Assert.Single(index.Status.Failures);
        Assert.Equal((PluginName, _entry.Origin), (failure.Name, failure.Origin));
        Assert.Contains(sources, failure.Reason, StringComparison.Ordinal);
        index.NextCheckThatMayFailUntil(() => index.Status is { State: LoadOrderState.Ready, Failures.Count: 0 }, "the plugin read again");
        Assert.Equal((NpcEditorId, false), Row(index));
    }
}

public sealed class PluginSourceThatCannotBeListedTests : IDisposable
{
    private const string PluginName = "Unbuilt.esp";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _handed;
    private readonly LoadOrderEntry _unbuilt;
    private readonly LoadOrderHolder _holder = new();

    public PluginSourceThatCannotBeListedTests()
    {
        _fixture = new PluginFixtureBuilder("plugin-source-unlisted")
            .WithPlugin("Handed.esp", origin: "HandedMod")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("UnbuiltNpc"), origin: "UnbuiltMod")
            .BuildScattered();
        _handed = _fixture.Plugins.Single(plugin => plugin.Name == "Handed.esp");
        _unbuilt = _fixture.Plugins.Single(plugin => plugin.Name == PluginName);
        SourceMods.Init(_unbuilt);
        File.Delete(_unbuilt.Path);
    }

    public void Dispose() => _fixture.Dispose();

    private LoadOrderSnapshot Snapshot => SnapshotPlugins.Snapshot(
        _fixture.DataFolder, _fixture.InstanceRoot, GameRelease.Fallout4, [_handed],
        modSources: [new ModSource(_unbuilt.Origin, _unbuilt.ModFolderOf(), _unbuilt.ModFolderOf())]);

    [Fact, Kind(Kinds.Posix)]
    public void AtTheFirstListing_IsItsModSourcesUnreadablePluginSource_NamingTheFolder_UntilTheNextChangeListsIt()
    {
        var pluginSource = Path.GetDirectoryName(PluginSourceRoot.In(_unbuilt.ModFolderOf(), PluginName)).Require();
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Open(_holder, notifications: notifications);
        LoadOrderStatus Told() => notifications.Notifications.OfType<LoadOrderStatusNotification>().Last().Status;
        FileModes.Set(pluginSource, "000");
        try
        {
            index.Receive(_holder, Snapshot);
        }
        finally
        {
            FileModes.Set(pluginSource, "700");
        }

        Assert.Equal(LoadOrderState.Ready, Told().State);
        var unreadable = Assert.Single(Told().UnlistedPluginSources);
        Assert.Equal([pluginSource], unreadable.Paths);
        Assert.Contains(pluginSource, unreadable.Reason, StringComparison.Ordinal);
        Assert.True(index.Queries.ResolveNames([new NameQuery(_handed.Name, _handed.Origin)]).Holds(out _, out _));

        index.SignalChange([_handed.Key]);
        Waits.Reached(() => Told().UnlistedPluginSources.Count == 0, "the plugin source listed again");
        Assert.True(index.Queries.ResolveNames([new NameQuery(PluginName, _unbuilt.Origin)]).Holds(out _, out _));
    }

    [Fact, Kind(Kinds.Posix)]
    public void AnEmptyPluginSource_IsToldAsACheckFindsItUnlistable_AndAsTheNextChangeListsItAgain()
    {
        var pluginSource = Path.GetDirectoryName(PluginSourceRoot.In(_unbuilt.ModFolderOf(), PluginName)).Require();
        Directory.Delete(PluginSourceRoot.In(_unbuilt.ModFolderOf(), PluginName), recursive: true);
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Open(_holder, notifications: notifications);
        IReadOnlyList<UnreadableSource> Told() => notifications.Notifications.OfType<LoadOrderStatusNotification>().Last().Status.UnlistedPluginSources;
        index.Receive(_holder, Snapshot);

        FileModes.Set(pluginSource, "000");
        try
        {
            index.SignalChange();
            Waits.Reached(() => Told().Count == 1, "the check finding the plugin source unlisted");
        }
        finally
        {
            FileModes.Set(pluginSource, "700");
        }

        index.SignalChange([_handed.Key]);
        Waits.Reached(() => Told().Count == 0, "the next change listing it again");
    }
}

public sealed class AMasterNoBuildHasMadeTests : IDisposable
{
    private readonly ScratchDirectory _scratch = new("medit-master-unbuilt-");
    private readonly LoadOrderHolder _holder = new();

    public void Dispose() => _scratch.Dispose();

    [Fact]
    public void APluginWhoseMasterNoBuildHasMade_IsReadByTheStyleTheMastersPluginSourceDeclares()
    {
        using var index = Indexes.Open(_holder);

        ReceiveTheMasterUnbuilt(index);

        Assert.Empty(index.Status.Failures);
        var weapon = LightMasterAndChild.Weapon.ToString();
        Assert.Equal(
            [new PluginAddress(LightMasterAndChild.Child.FileName, PluginOrigin.DataDirectory)], index.Queries.GetRecordOwners([weapon]).Value()[weapon]);
    }

    [Fact]
    public void TheMastersStyle_IsAnsweredAsItsPluginSourceDeclaresIt()
    {
        using var index = Indexes.Open(_holder);

        ReceiveTheMasterUnbuilt(index);

        Assert.Equal(
            [KeyValuePair.Create(new PluginAddress(LightMasterAndChild.Master.FileName, "LightMod"), MasterStyle.Small)],
            index.Queries.GetPluginSourceListing().Styles);
    }

    private void ReceiveTheMasterUnbuilt(OpenedIndex index)
    {
        var lightMod = Directory.CreateDirectory(Path.Combine(_scratch.Path, "LightMod")).FullName;
        var data = Directory.CreateDirectory(Path.Combine(_scratch.Path, "Data")).FullName;
        var (masterPath, written) = LightMasterAndChild.Write(lightMod);
        var childPath = Path.Combine(data, LightMasterAndChild.Child.FileName);
        File.Move(written, childPath);
        PluginSources.Init(masterPath, "LightMod", GameRelease.Starfield);
        File.Delete(masterPath);
        index.Receive(_holder, SnapshotPlugins.Snapshot(data, _scratch.Path, GameRelease.Starfield,
            [new LoadOrderEntry(LightMasterAndChild.Child.FileName, childPath, PluginOrigin.DataDirectory, 0, Enabled: true, Winning: true)],
            modSources: [new ModSource("LightMod", lightMod, lightMod)]));
    }
}

public sealed class RecordSummaryWorkingTreeStateTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _base;
    private readonly PluginAddress _baseKey;
    private readonly FormKey _editedFormKey;

    public RecordSummaryWorkingTreeStateTests()
    {
        FormKey edited = default;
        _fixture = new PluginFixtureBuilder("record-summary-working-tree-state")
            .WithPlugin("Base.esm", mod => edited = mod.Npcs.AddNew("EditedOriginal").FormKey, origin: "BaseMod")
            .BuildScattered()
            .CompiledPlugin();
        _base = _fixture.Plugins.Single();
        _baseKey = _base.Key;
        _editedFormKey = edited;
    }

    public void Dispose() => _fixture.Dispose();

    private static RecordSummary SummaryFor(PagedResult<RecordSummary> page, string formKey) =>
        page.Items.Single(i => i.FormKey == formKey);

    private PagedResult<RecordSummary> Listing(OpenedIndex index) =>
        index.Queries.GetRecords(["npc_"], _baseKey, search: null, limit: 50, offset: 0).Value();

    [Fact]
    public void AnEditCommittedOutsideModbench_IsListedUnchanged_OnTheNextCheck()
    {
        using var index = Indexes.Reconciled(_fixture);
        var edited = _editedFormKey.ToString();
        var committed = index.DocumentOf(edited, _baseKey);
        index.Edit(_base, committed, index.BodyOf(edited, _baseKey).Replace("EditedOriginal", "EditedNew", StringComparison.Ordinal));
        Assert.Equal(WorkingTreeState.Modified, SummaryFor(Listing(index), edited).WorkingTreeState);

        _base.Git("add", "-A");
        _base.Git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "outside");
        index.NextCheck();

        Assert.Equal(WorkingTreeState.None, SummaryFor(Listing(index), edited).WorkingTreeState);
    }

    [Fact]
    public void WhileAChangedFileIsHeld_TheBinarysRecordsAreListedUnchanged_AndOnceReleased_ModifiedAgain()
    {
        using var index = Indexes.Reconciled(_fixture);
        var edited = _editedFormKey.ToString();
        var committed = index.DocumentOf(edited, _baseKey);
        index.Edit(_base, committed, index.BodyOf(edited, _baseKey).Replace("EditedOriginal", "EditedNew", StringComparison.Ordinal));
        using (new FileStream(_base.SourceFileOf(committed), FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            index.NextCheckUntil(
                () => index.ReadFromItsPluginFileForItsUnreadableSource(_baseKey), "the binary read in the tree's place");

            Assert.Equal(WorkingTreeState.None, SummaryFor(Listing(index), edited).WorkingTreeState);
        }

        index.NextCheckUntil(() => index.ReadFromItsPluginSource(_baseKey), "the tree read again");

        Assert.Equal(WorkingTreeState.Modified, SummaryFor(Listing(index), edited).WorkingTreeState);
    }
}

public sealed class SlowPluginWarningTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _plugin;
    private readonly string _npc;
    private readonly FakeTimeProvider _clock = new(TimeProvider.System.GetUtcNow());
    private readonly LoadOrderHolder _holder = new();
    private readonly List<LogEntry> _log = [];
    private readonly ILoggerFactory _loggers;
    private readonly CountingTreeSource _source;
    private readonly OpenedIndex _index;

    public SlowPluginWarningTests()
    {
        string npc = "";
        _fixture = new PluginFixtureBuilder("slow-plugin-warning")
            .WithPlugin("Slow.esp", mod => npc = mod.Npcs.AddNew("SlowNpc").FormKey.ToString(), origin: "SlowMod")
            .BuildScattered();
        _plugin = _fixture.Plugins.Single();
        _npc = npc;
        SourceMods.Init(_plugin);
        _source = new CountingTreeSource(TestAdapters.Source(_clock));
        _loggers = LoggerFactory.Create(b => b.AddProvider(new CollectingLoggerProvider(_log)));
        _index = Indexes.Open(_holder, loggerFactory: _loggers, timeProvider: _clock, source: _source);
    }

    public void Dispose()
    {
        _index.Dispose();
        _loggers.Dispose();
        _fixture.Dispose();
    }

    private void ItsGitStatusTakes(int seconds) => _source.BeforeNextGitStatus = () => _clock.Advance(TimeSpan.FromSeconds(seconds));

    private void Launch() => _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

    private List<string> Warnings()
    {
        lock (_log) return [.. _log.Where(entry => entry.Level == LogLevel.Warning).Select(entry => entry.Message)];
    }

    [Theory]
    [InlineData(9, new string[0])]
    [InlineData(11, new[] { "Reading Slow.esp (SlowMod) took 11 s" })]
    public void AReadOfOnePlugin_IsWarnedOfPastTenSeconds(int seconds, string[] warned)
    {
        ItsGitStatusTakes(seconds);

        Launch();

        Assert.Equal(warned, Warnings());
    }

    [Fact]
    public void ACheckOfOnePlugin_IsWarnedOfPastTenSeconds()
    {
        Launch();
        _plugin.HandEdit(_index.DocumentOf(_npc, _plugin.Key), "\"SlowNpc\"", "\"Edited\"");
        ItsGitStatusTakes(11);

        _index.NextCheckUntil(() => _index.CopyIn(_npc, _plugin.Key)?.EditorId == "Edited", "the edit read");

        Assert.Equal(["Checking Slow.esp (SlowMod) took 11 s"], Warnings());
    }
}

public sealed class SourceIngestContainerTests : IDisposable
{
    private readonly ContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private OpenedIndex Reloaded() => Indexes.Reconciled(_fixture.DataFolder, [_fixture.Entry]);

    private SourceProblem TheOneSourceProblemOf(OpenedIndex index)
    {
        var problems = index.Queries.GetProblems().Value() ?? throw new InvalidOperationException("Expected the record index to be ready.");
        return Assert.Single(Assert.Single(problems, p => PluginAddress.Comparer.Equals(p.Plugin, _fixture.Plugin)).Problems);
    }

    [Fact]
    public void AnExternallyEditedContainer_ServesItsEdit_ThroughStructuralDiff()
    {
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        File.WriteAllText(
            file,
            File.ReadAllText(file).Replace(ContainerModPlugin.EmbedCellEditorId, "RenamedCell", StringComparison.Ordinal));

        using var reloaded = Reloaded();

        Assert.Empty(reloaded.Status.Failures);
        Assert.Equal("RenamedCell", reloaded.DocumentOf(_fixture.EmbedCell.ToString(), _fixture.Plugin).EditorId);
    }

    [Fact]
    public void AnEmbeddedChildEditedInPlace_ServesItsEdit()
    {
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        File.WriteAllText(
            file,
            File.ReadAllText(file).Replace(
                $"\"EditorID\": \"{ContainerModPlugin.TemporaryRefEditorId}\"",
                "\"EditorID\": \"RenamedTempRef\"", StringComparison.Ordinal));

        using var reloaded = Reloaded();

        Assert.Empty(reloaded.Status.Failures);
        Assert.Equal("RenamedTempRef", reloaded.DocumentOf(_fixture.TemporaryRef.ToString(), _fixture.Plugin).EditorId);
    }

    [Fact]
    public void AnEmbeddedChildAddedInTheWorkingTree_AnswersOnlyAtEffective()
    {
        var newFormKey = $"000900:{ContainerMod.PluginName}";
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        var original = File.ReadAllText(file);
        var temporaryChild = ObjectEnclosingTheLineNaming(original, ContainerModPlugin.TemporaryRefEditorId);
        var withNewChild = original.Replace(
            temporaryChild,
            temporaryChild + ",\n" + temporaryChild
                .Replace(_fixture.TemporaryRef.ToString(), newFormKey, StringComparison.Ordinal)
                .Replace(ContainerModPlugin.TemporaryRefEditorId, "BrandNewRef", StringComparison.Ordinal),
            StringComparison.Ordinal);
        Assert.NotEqual(original, withNewChild);
        File.WriteAllText(file, withNewChild);

        using var reloaded = Reloaded();

        Assert.Empty(reloaded.Status.Failures);
        Assert.Equal("BrandNewRef", reloaded.DocumentOf(newFormKey, _fixture.Plugin).EditorId);
        Assert.Equal(WorkingTreeState.Added, reloaded.RowOf(newFormKey, _fixture.Plugin)?.WorkingTreeState);
    }

    [Fact]
    public void AnEmbeddedChildDeletedInTheWorkingTree_IsAbsentAtEffective()
    {
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        var original = File.ReadAllText(file);
        var persistentChild = ObjectEnclosingTheLineNaming(original, ContainerModPlugin.PersistentRefEditorId);
        var withoutPersistentChild = original.Replace(persistentChild, string.Empty, StringComparison.Ordinal);
        Assert.NotEqual(original, withoutPersistentChild);
        File.WriteAllText(file, withoutPersistentChild);

        using var reloaded = Reloaded();

        Assert.Empty(reloaded.Status.Failures);
        Assert.Null(reloaded.CopyIn(_fixture.PersistentRef.ToString(), _fixture.Plugin));
        Assert.NotNull(reloaded.CopyIn(_fixture.TemporaryRef.ToString(), _fixture.Plugin));
    }

    [Fact]
    public void AChildCommittedNamingATypeTheGameLacks_ThenFixedInTheWorkingTree_ReadsFine()
    {
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        var fixedText = File.ReadAllText(file);
        File.WriteAllText(file, WithTemporaryRefMisspelt(fixedText));
        _fixture.Entry.Git("add", "-A");
        _fixture.Entry.Git("commit", "-q", "-m", "a hand edit committed");
        File.WriteAllText(file, fixedText);

        using var reloaded = Reloaded();

        Assert.Empty(reloaded.Status.Failures);
        Assert.NotNull(reloaded.CopyIn(_fixture.TemporaryRef.ToString(), _fixture.Plugin));
    }

    private static string WithTemporaryRefMisspelt(string cellDocument) =>
        WithTemporaryRefEdited(cellDocument, "\"PlacedObject\"", "\"PlacedObjekt\"");

    private static string WithTemporaryRefEdited(string cellDocument, string from, string to)
    {
        var temporaryChild = ObjectEnclosingTheLineNaming(cellDocument, ContainerModPlugin.TemporaryRefEditorId);
        var edited = cellDocument.Replace(
            temporaryChild, temporaryChild.Replace(from, to, StringComparison.Ordinal), StringComparison.Ordinal);
        Assert.NotEqual(cellDocument, edited);
        return edited;
    }

    private static string ObjectEnclosingTheLineNaming(string document, string editorId)
    {
        var at = document.IndexOf($"\"{editorId}\"", StringComparison.Ordinal);
        Assert.True(at >= 0, $"The container's document holds no child named '{editorId}'.");
        var start = document.LastIndexOf('{', at);
        var depth = 0;
        for (var i = start; i < document.Length; i++)
        {
            if (document[i] == '{') depth++;
            else if (document[i] == '}' && --depth == 0) return document[start..(i + 1)];
        }
        throw new InvalidOperationException($"The child named '{editorId}' has no closing brace.");
    }

    [Theory]
    [InlineData("\"PlacedObject\"", "\"PlacedObjekt\"", "a 'PlacedObjekt'")]
    public void AnEmbeddedChildNoTypeResolves_LeavesThePluginSourceUnreadable_NamingTheChild_AndTheBinaryStillAnswersForIt(
        string spelled, string handEdited, string why)
    {
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        File.WriteAllText(file, WithTemporaryRefEdited(File.ReadAllText(file), spelled, handEdited));

        using var reloaded = Reloaded();

        var child = _fixture.TemporaryRef.ToString();
        Assert.NotNull(reloaded.CopyIn(child, _fixture.Plugin));
        Assert.NotNull(reloaded.RowOf(child, _fixture.Plugin));
        Assert.NotNull(reloaded.PlacementGroupIn(_fixture.Plugin, _fixture.EmbedCell.ToString(), child));
        Assert.True(reloaded.ReadFromItsPluginFileForItsUnreadableSource(_fixture.Plugin));
        Assert.Empty(reloaded.Status.Failures);
        var failure = TheOneSourceProblemOf(reloaded);
        Assert.Equal(Path.GetRelativePath(_fixture.Entry.ModFolderOf(), file), failure.SourceRelativePath);
        Assert.Contains(child, failure.Message, StringComparison.Ordinal);
        Assert.Contains(why, failure.Message, StringComparison.Ordinal);
    }
}

public sealed class SourceIngestParityTests(SourceParityFixture fixture) : IClassFixture<SourceParityFixture>
{
    [Fact]
    public void TheHeaderRow_IsByteIdentical_CompiledPluginAndNonCompiledPlugin_AndToTheTreesOwnFile()
    {
        var headerFormKey = PluginHeader.FormKeyFor(ModKey.FromFileName(RealDataPlugin.PluginFileName));

        Assert.Equal(PluginHeader.RecordType, fixture.FromBinary.DocumentOf(headerFormKey, fixture.Plugin).RecordType);
        Assert.Equal(PluginHeader.RecordType, fixture.FromSource.DocumentOf(headerFormKey, fixture.Plugin).RecordType);

        var binaryBody = fixture.FromBinary.BodyOf(headerFormKey, fixture.Plugin);
        var sourceBody = fixture.FromSource.BodyOf(headerFormKey, fixture.Plugin);
        Assert.Contains("\"ModHeader\"", binaryBody, StringComparison.Ordinal);

        Assert.Equal(binaryBody, sourceBody);

        var headerFile = Path.Combine(fixture.ModFolder, PluginSourceRoot.HeaderDocument(RealDataPlugin.PluginFileName));
        Assert.True(File.Exists(headerFile), $"expected the compiled plugin tree to hold {headerFile}");
        Assert.Equal(File.ReadAllBytes(headerFile), Encoding.UTF8.GetBytes(sourceBody));
    }

    [Fact]
    public void AFreshlyIngestedRealPlugin_ValidatesClean_AndAnnouncesNothingOfIt()
    {
        using var scratch = new ScratchDirectory("medit-source-parity-validates-");
        var partnerPath = Path.Combine(scratch, "Partner.esp");
        PluginBinaries.Rewrite(partnerPath, mod => mod.Npcs.AddNew("PartnerNpc"));
        var partner = new LoadOrderEntry("Partner.esp", partnerPath, "PartnerMod", 1, Enabled: true, Winning: true);
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Reconciled(
            scratch,
            [
                new LoadOrderEntry(RealDataPlugin.PluginFileName, Path.Combine(fixture.ModFolder, RealDataPlugin.PluginFileName), SourceParityFixture.Origin, 0, Enabled: true, Winning: true),
                partner,
            ],
            Directory.CreateDirectory(Path.Combine(scratch, "instance")).FullName,
            notifications: notifications);

        var announced = index.AnnouncedByChecks(notifications, () => Announcements.Touched(partner));

        Assert.All(announced, n => Assert.True(Announcements.PluginChanged(partner)(n)));
        Assert.Empty(index.Status.Failures);
    }

    [Fact]
    public void TheCompiledPluginsRow_SaysItReadsFromItsPluginSource()
    {
        Assert.True(fixture.FromSource.ReadFromItsPluginSource(fixture.Plugin));
    }

    [Fact]
    public void TheSameRecordsExist_CompiledPluginAndNonCompiledPlugin()
    {
        var binary = AllFormKeysInOneUnpagedQuery(fixture.BinaryInstanceRoot).ToHashSet(StringComparer.Ordinal);
        var source = AllFormKeysInOneUnpagedQuery(fixture.SourceInstanceRoot).ToHashSet(StringComparer.Ordinal);

        Assert.True(binary.Count > 2000, $"fixture looks wrong: only {binary.Count} records");
        Assert.True(
            IndexFiles.Rows(fixture.BinaryInstanceRoot, "SELECT form_key FROM records WHERE record_type = 'refr'").Count > 0,
            "fixture holds no placed references, which the tree embeds in their cells");
        Assert.Equal(binary.Count, source.Count);
        Assert.Empty(binary.Except(source, StringComparer.Ordinal));
        Assert.Empty(source.Except(binary, StringComparer.Ordinal));
    }

    [Fact]
    public void EveryRecordsDocument_IsByteIdentical_ExceptOnePinnedOverlayVsDeepParseCellDivergence()
    {
        var binaryDocuments = DocumentsIn(fixture.BinaryInstanceRoot);
        var sourceDocuments = DocumentsIn(fixture.SourceInstanceRoot);

        var mismatched = MismatchedFormKeys(binaryDocuments, sourceDocuments);

        Assert.Equal("cell=1", CountsByRecordType(mismatched, binaryDocuments));

        var binaryBody = binaryDocuments[mismatched[0]].Body;
        var sourceBody = sourceDocuments[mismatched[0]].Body;
        Assert.Contains("\"Break2\"", binaryBody, StringComparison.Ordinal);
        Assert.DoesNotContain("\"Break2\"", sourceBody, StringComparison.Ordinal);
        Assert.Equal(StripVersioningBlock(binaryBody), StripVersioningBlock(sourceBody));
    }

    [Theory]
    [InlineData("holdings")]
    [InlineData("cell_location")]
    [InlineData("form_references")]
    [InlineData("document_names")]
    public void ASideTablesRows_AreIdentical_CompiledPluginAndNonCompiledPlugin(string relation)
    {
        var binary = RowsOf(fixture.BinaryInstanceRoot, relation);
        var source = RowsOf(fixture.SourceInstanceRoot, relation);

        Assert.True(binary.Count > 0, $"the fixture produced no {relation} rows");
        var onlyBinary = binary.Except(source, StringComparer.Ordinal).ToList();
        var onlySource = source.Except(binary, StringComparer.Ordinal).ToList();
        Assert.True(
            binary.SequenceEqual(source, StringComparer.Ordinal),
            $"{relation}: {binary.Count} rows from the plugin file, {source.Count} from plugin source." +
            $"\nOnly plugin file:\n{string.Join('\n', onlyBinary.Take(20))}\nOnly plugin source:\n{string.Join('\n', onlySource.Take(20))}");
    }

    private static IEnumerable<string> AllFormKeysInOneUnpagedQuery(string instanceRoot) =>
        IndexFiles.Rows(instanceRoot, "SELECT form_key FROM records").Select(row => row[0]);

    private static DocumentsByFormKey DocumentsIn(string instanceRoot) =>
        IndexFiles.Rows(instanceRoot, "SELECT form_key, record_type, body FROM mirror.records")
            .ToDictionary(row => row[0], row => (row[1], row[2]), StringComparer.Ordinal);

    private static List<string> MismatchedFormKeys(
        DocumentsByFormKey binaryDocuments,
        DocumentsByFormKey sourceDocuments) =>
        [.. binaryDocuments
            .Where(binary => !sourceDocuments.TryGetValue(binary.Key, out var source) || binary.Value.Body != source.Body)
            .Select(binary => binary.Key)];

    private static string CountsByRecordType(
        List<string> formKeys, DocumentsByFormKey documents) =>
        string.Join(", ", formKeys
            .GroupBy(formKey => documents[formKey].RecordType, StringComparer.Ordinal)
            .OrderByDescending(group => group.Count())
            .Select(group => $"{group.Key}={group.Count()}"));

    private static string StripVersioningBlock(string body) =>
        Regex.Replace(body, "\"Versioning\": \\[[^\\]]*\\]", "\"Versioning\": []");

    private static List<string> RowsOf(string instanceRoot, string relation) =>
        [.. IndexFiles.Rows(instanceRoot, relation == "holdings" ? HoldingsWithNoOrderForChildrenFiledByName : $"SELECT * FROM {relation}").Select(row => string.Join(" | ", row))];

    private static readonly string HoldingsWithNoOrderForChildrenFiledByName = $"""
        SELECT plugin, origin, parent, child, slot, CASE WHEN slot IN ({FiledSlots}) THEN NULL ELSE slot_index END
        FROM holdings ORDER BY ALL
        """;

    private static string FiledSlots =>
        string.Join(", ", new[] { "qust", "dial" }.SelectMany(RecordTypes.For(GameRelease.Fallout4).FileSlotsOf).Select(slot => $"'{slot}'"));
}

public sealed class SourceIngestTests : IDisposable
{
    private const string PluginName = "Fixture.esp";
    private const string NpcEditorId = "FixtureNpc";
    private const float BaselineHeightMax = 0.5f;

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _entry;
    private readonly string _npc;
    private readonly string _otherNpc;
    private readonly string _race;

    public SourceIngestTests()
    {
        FormKey npc = default, otherNpc = default, race = default;
        _fixture = new PluginFixtureBuilder("source-ingest")
            .WithPlugin(PluginName, mod =>
            {
                var theRace = mod.Races.AddNew("FixtureRace");
                var theNpc = mod.Npcs.AddNew(NpcEditorId);
                theNpc.Race.SetTo(theRace);
                theNpc.HeightMax = BaselineHeightMax;
                otherNpc = mod.Npcs.AddNew("UntouchedNpc").FormKey;
                (npc, race) = (theNpc.FormKey, theRace.FormKey);
            }, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        _entry = _fixture.Plugins.Single();
        (_npc, _otherNpc, _race) = (npc.ToString(), otherNpc.ToString(), race.ToString());
    }

    public void Dispose() => _fixture.Dispose();

    private PluginAddress Plugin => _entry.Key;

    private string ModFolder => _entry.ModFolderOf();

    private OpenedIndex LaunchedFreshOverTheSameSourceModTreeAndToldNothing() => Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins);

    private string NpcSourceFile(OpenedIndex index) =>
        _entry.SourceFileOf(index.DocumentOf(_npc, Plugin));

    private IEnumerable<string> SourceFilesTheReadStoppedAt(OpenedIndex index) =>
        (index.Queries.GetProblems().Value() ?? throw new InvalidOperationException("Expected the record index to be ready."))
            .Single(p => PluginAddress.Comparer.Equals(p.Plugin, Plugin)).Problems.Select(p => p.SourceRelativePath);

    private string RootDocument => Path.Combine(ModFolder, PluginSourceRoot.HeaderDocument(PluginName));

    [Fact]
    public void AnUncommittedEdit_IsServedFromTheWorkingTree()
    {
        using (var live = LaunchedFreshOverTheSameSourceModTreeAndToldNothing())
            _entry.HandEdit(live.DocumentOf(_npc, Plugin), NpcEditorId, "ExternallyRenamed");

        using var reloaded = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        Assert.Equal("ExternallyRenamed", reloaded.DocumentOf(_npc, Plugin).EditorId);
    }

    [Fact]
    public void AnUncommittedHeaderEdit_IsServedFromTheWorkingTree()
    {
        var headerFormKey = PluginHeader.FormKeyFor(ModKey.FromFileName(PluginName));

        var editedThroughTheWholeModDoorBecauseItsReaderIsNotAGenericJsonParser = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        editedThroughTheWholeModDoorBecauseItsReaderIsNotAGenericJsonParser.ModHeader.Author = "RenamedByHand";
        File.WriteAllBytes(RootDocument, HeaderDocument.Write(editedThroughTheWholeModDoorBecauseItsReaderIsNotAGenericJsonParser));

        using var reloaded = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        Assert.Contains("RenamedByHand", reloaded.BodyOf(headerFormKey, Plugin), StringComparison.Ordinal);
    }

    [Fact, Kind(Kinds.Posix)]
    public void AHeaderFromASourceTreeSpelledInAnotherCase_IsKeyedAsTheLoadOrderSpellsItsPlugin_AndShowsItsWorkingTreeState()
    {
        var root = PluginSourceRoot.In(ModFolder, PluginName);
        Directory.Move(root, Path.Combine(Path.GetDirectoryName(root).Require(), PluginName.ToUpperInvariant()));
        using var index = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        var header = index.Queries.Selected("SELECT form_key, working_tree_state FROM records WHERE record_type = 'header'").Single();
        Assert.Equal($"header:{PluginName}", header.GetProperty("form_key").GetString());
        Assert.Equal("added", header.GetProperty("working_tree_state").GetString());
    }

    [Fact]
    public async Task ABinaryChangeOnACompiledPlugin_ReDerivesFromItsSourceTree_UnderALiveLoadOrder()
    {
        using var index = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        var before = index.DocumentOf(_npc, Plugin);
        Assert.Equal(NpcEditorId, before.EditorId);

        _entry.HandEdit(before, NpcEditorId, "ExternallyRenamed");

        PluginBinaries.Touch(_entry.Path);
        index.NextCheck();

        Assert.Equal("ExternallyRenamed", index.DocumentOf(_npc, Plugin).EditorId);
    }

    [Fact]
    public void AnUnreadableSourceDocument_AtValidation_ReadsTheBinaryInPlaceOfTheSourceDerivedRows()
    {
        using var index = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();
        var document = index.DocumentOf(_npc, Plugin);
        index.Edit(_entry, document, index.BodyOf(_npc, Plugin).Replace("\"HeightMax\": 0.5", "\"HeightMax\": 0.75", StringComparison.Ordinal));
        const float editedHeightMaxTheBinaryNeverHeldSoOnlySourceDerivedRowsCanAnswerIt = 0.75f;
        Assert.Equal(editedHeightMaxTheBinaryNeverHeldSoOnlySourceDerivedRowsCanAnswerIt, HeightMaxOf(index.DocumentOf(_npc, Plugin)));

        File.WriteAllText(RootDocument, "{ this is not json");

        index.NextCheckUntil(
            () => index.ReadFromItsPluginFileForItsUnreadableSource(Plugin), "the binary read in the tree's place");

        Assert.Equal(BaselineHeightMax, HeightMaxOf(index.DocumentOf(_npc, Plugin)));
        Assert.Empty(index.Status.Failures);
    }

    private static float HeightMaxOf(RecordDetail document) =>
        Assert.IsType<JsonElement>(document.Fields.Single(f => f.Metadata.Name == "HeightMax").Value).GetSingle();

    [Fact]
    public void ReconcilingOneEditedRecord_LeavesItsUntouchedSiblingClean()
    {
        using (var live = LaunchedFreshOverTheSameSourceModTreeAndToldNothing())
            _entry.HandEdit(live.DocumentOf(_npc, Plugin), NpcEditorId, "ExternallyRenamed");

        using var reloaded = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        var byFormKey = reloaded.ListedIn(Plugin).ToDictionary(r => r.FormKey, StringComparer.Ordinal);

        Assert.Equal(WorkingTreeState.Modified, byFormKey[_npc].WorkingTreeState);
        Assert.Equal(WorkingTreeState.None, byFormKey[_otherNpc].WorkingTreeState);
        Assert.Equal(WorkingTreeState.None, byFormKey[_race].WorkingTreeState);
    }

    [Fact]
    public void APluginWhoseBinaryCannotBeOpened_TakesARefreshOfItsSourceWithoutThrowing()
    {
        File.WriteAllText(_entry.Path, "this is not a plugin");
        var partnerPath = Path.Combine(_fixture.DataFolder, "Partner.esp");
        PluginBinaries.Rewrite(partnerPath, mod => mod.Npcs.AddNew("PartnerNpc"));
        using var index = Indexes.Reconciled(
            _fixture.DataFolder,
            [.. _fixture.Plugins, new LoadOrderEntry("Partner.esp", partnerPath, PluginOrigin.DataDirectory, 1, Enabled: true, Winning: true)]);
        Assert.Contains(index.Status.Failures, f => f.Name == PluginName);
        PluginBinaries.Touch(partnerPath);

        index.NextCheckThatMayFail();

        Assert.Equal(LoadOrderState.Ready, index.Status.State);
        Assert.Contains(index.Status.Failures, f => f.Name == PluginName);
    }

    [Fact]
    public void AnUnreadableSourceTree_ReadsTheBinaryInItsPlace_MarkedAsSuch()
    {
        const string halfWrittenRootHeaderTheWholeModDoorReadsFirst = "{ this is not json";
        File.WriteAllText(RootDocument, halfWrittenRootHeaderTheWholeModDoorReadsFirst);

        using var reloaded = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        Assert.NotNull(reloaded.CopyIn(_npc, Plugin));
        Assert.True(reloaded.ReadFromItsPluginFileForItsUnreadableSource(Plugin));
        Assert.Empty(reloaded.Status.Failures);
    }

    [Fact]
    public void ADirtyFileThatDeclaresNoFormKey_DegradesToTheBinary_NamingTheFile()
    {
        string document;
        using (var live = LaunchedFreshOverTheSameSourceModTreeAndToldNothing()) document = NpcSourceFile(live);
        File.WriteAllText(document, """{"EditorID": "HalfWritten"}""");

        using var reloaded = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        Assert.True(reloaded.ReadFromItsPluginFileForItsUnreadableSource(Plugin));
        Assert.Equal(Path.GetRelativePath(ModFolder, document), Assert.Single(SourceFilesTheReadStoppedAt(reloaded)));
    }
}

public sealed class SpatialWorkingTreeStateTests : IDisposable
{
    private const WorkingTreeState None = WorkingTreeState.None;
    private const WorkingTreeState Modified = WorkingTreeState.Modified;

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _entry;
    private readonly OpenedIndex _index;
    private readonly SpatialPlugin.Records _records;

    public SpatialWorkingTreeStateTests()
    {
        SpatialPlugin.Records records = default;
        _fixture = new PluginFixtureBuilder("spatial-working-tree-state")
            .WithPlugin("Spatial.esp", mod => records = SpatialPlugin.AddTo(mod), origin: "SpatialMod")
            .BuildScattered()
            .CompiledPlugin();
        _records = records;
        _entry = _fixture.Plugins.Single();
        _index = Indexes.Reconciled(_fixture);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static string FormKeyOf(IMajorRecordGetter record) => record.FormKey.ToString();

    private WorkingTreeState[] WorldspaceExteriorInteriorExteriorRefInteriorRefStates()
    {
        var plugin = _entry.Key;
        var queries = _index.Queries;
        static WorkingTreeState StateOf(IEnumerable<(string FormKey, WorkingTreeState State)> rows, string formKey) =>
            rows.Single(r => r.FormKey == formKey).State;
        var worldspaces = queries.GetWorldspaces(plugin).Value().Select(w => (w.FormKey, w.WorkingTreeState));
        var exteriorCells = queries.GetWorldspaceBlocks(plugin, FormKeyOf(_records.Worldspace)).Value()
            .Blocks.SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells).Select(c => (c.FormKey, c.WorkingTreeState));
        var interiorCells = queries.GetInteriorCells(plugin).Value()
            .SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells).Select(c => (c.FormKey, c.WorkingTreeState));
        var exteriorRefs = queries.GetCellChildRecords(plugin, FormKeyOf(_records.ExteriorCell)).Value().Persistent.Select(r => (r.FormKey, r.WorkingTreeState));
        var interiorRefs = queries.GetCellChildRecords(plugin, FormKeyOf(_records.InteriorCell)).Value().Persistent.Select(r => (r.FormKey, r.WorkingTreeState));
        return
        [
            StateOf(worldspaces, FormKeyOf(_records.Worldspace)),
            StateOf(exteriorCells, FormKeyOf(_records.ExteriorCell)),
            StateOf(interiorCells, FormKeyOf(_records.InteriorCell)),
            StateOf(exteriorRefs, FormKeyOf(_records.ExteriorRef)),
            StateOf(interiorRefs, FormKeyOf(_records.InteriorRef)),
        ];
    }

    [Fact]
    public void AnEditedPlacedReference_IsListedAsModified_NeverTheCellHoldingIt()
    {
        _index.RenameEditorId(_entry, _index.DocumentOf(FormKeyOf(_records.InteriorRef), _entry.Key), "Renamed");

        Assert.Equal([None, None, None, None, Modified], WorldspaceExteriorInteriorExteriorRefInteriorRefStates());
    }
}

public sealed class UnchangedSourceTreeTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _plugin;
    private readonly LoadOrderEntry _marker;
    private readonly string _npc;
    private readonly FakeTimeProvider _clock = new(TimeProvider.System.GetUtcNow());
    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly CountingTreeSource _source;
    private readonly OpenedIndex _index;

    public UnchangedSourceTreeTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("unchanged-source-tree")
            .WithPlugin("Base.esm", mod => npc = mod.Npcs.AddNew("Original").FormKey, origin: "BaseMod")
            .WithPlugin("Marker.esp", mod => mod.Npcs.AddNew("Marker"), origin: "MarkerMod")
            .BuildScattered();
        _plugin = _fixture.Plugins.Single(p => p.Name == "Base.esm");
        _marker = _fixture.Plugins.Single(p => p.Name == "Marker.esp");
        SourceMods.Init(_plugin);
        _npc = npc.ToString();
        _source = new CountingTreeSource(TestAdapters.Source(_clock));
        _index = Indexes.Open(_holder, notifications: _notifications, timeProvider: _clock, source: _source);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private void TimePasses() => _clock.Advance(TimeSpan.FromHours(1));

    private void CheckTheDisk()
    {
        var announced = Touched(_marker);
        var before = _notifications.Notifications.Count;
        _index.NextCheckUntil(() => _notifications.Since(before).Any(n => announced(n)), "the check validated");
    }

    private WorkingTreeState StateOfNpc() =>
        _index.Queries.GetRecords(["npc_"], _plugin.Key, search: null, limit: 50, offset: 0).Value().Items.Single(i => i.FormKey == _npc).WorkingTreeState;

    private void EditNpc() =>
        _index.Edit(_plugin, _index.DocumentOf(_npc, _plugin.Key), _index.BodyOf(_npc, _plugin.Key).Replace("Original", "Edited", StringComparison.Ordinal));

    [Fact]
    public void ATreeWhoseDocumentsAndRepositoryStandAsTheyWere_IsNotAskedWhatChangedSinceItsLastCommit()
    {
        TimePasses();
        CheckTheDisk();
        var asked = _source.GitStatusAsked;

        CheckTheDisk();
        CheckTheDisk();

        Assert.Equal(asked, _source.GitStatusAsked);
    }

    [Fact]
    public void ATreeCommittedOutsideModbench_WithNoDocumentTouched_IsListedUnchanged()
    {
        TimePasses();
        EditNpc();
        CheckTheDisk();
        CheckTheDisk();
        Assert.Equal(WorkingTreeState.Modified, StateOfNpc());

        _plugin.Git("add", "-A");
        _plugin.Git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "outside");
        CheckTheDisk();

        Assert.Equal(WorkingTreeState.None, StateOfNpc());
    }

    [Fact]
    public void ATreeCheckedWhileItsRepositoryWasTooRecentToVouch_IsAskedAgainOnceItHas()
    {
        EditNpc();
        CheckTheDisk();
        CheckTheDisk();
        var asked = _source.GitStatusAsked;

        TimePasses();
        CheckTheDisk();

        Assert.True(_source.GitStatusAsked > asked);
    }

    [Fact]
    public void ATreeWhoseRowsCameFromItsBinary_IsReadFromItsTreeAgain_WhenItsStampsAreAsTheyWere()
    {
        TimePasses();
        var build = Path.Combine(_plugin.ModFolderOf(), "build.json");
        var buildText = File.ReadAllText(build);
        CheckTheDisk();
        File.Delete(build);
        CheckTheDisk();
        Assert.False(_index.ReadFromItsPluginSource(_plugin.Key));

        File.WriteAllText(build, buildText);
        var anotherFileOfTheTree = Path.Combine(_plugin.ModFolderOf(), "plugin-source", _plugin.Name, "notes.txt");
        _index.TypeUnsaved(new DocumentChange(anotherFileOfTheTree, "unsaved"));

        Waits.Reached(() => _index.ReadFromItsPluginSource(_plugin.Key), "the plugin read from its source");
    }

    [Fact]
    public void ATreeWhoseDocumentIsEditedOutsideModbench_IsAskedAgain()
    {
        TimePasses();
        CheckTheDisk();
        CheckTheDisk();
        var asked = _source.GitStatusAsked;

        EditNpc();
        CheckTheDisk();

        Assert.True(_source.GitStatusAsked > asked);
    }
}

public sealed class UnsavedDocumentTests : IDisposable
{
    private const string CompiledPlugin = "CompiledPlugin.esp";
    private const string Absent = "000ABC:Absent.esp";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _compiledPlugin;
    private readonly string _npc;
    private readonly string _race;
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly List<LogEntry> _log = [];
    private readonly ILoggerFactory _loggers;
    private readonly OpenedIndex _index;
    private readonly string _file;

    public UnsavedDocumentTests()
    {
        (FormKey npc, FormKey race) = (default, default);
        _fixture = new PluginFixtureBuilder("unsaved-document")
            .WithPlugin(CompiledPlugin, mod =>
            {
                race = mod.Races.AddNew("PresentRace").FormKey;
                var added = mod.Npcs.AddNew("CompiledPluginNpc");
                added.Race.SetTo(race);
                npc = added.FormKey;
            }, origin: "SourceMod")
            .BuildScattered();
        _compiledPlugin = _fixture.Plugins.Single(p => p.Name == CompiledPlugin);
        (_npc, _race) = (npc.ToString(), race.ToString());
        SourceMods.Init(_compiledPlugin);
        _loggers = LoggerFactory.Create(b => b.AddProvider(new CollectingLoggerProvider(_log)));
        _index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, loggerFactory: _loggers, notifications: _notifications);
        _file = _compiledPlugin.SourceFileOf(_index.DocumentOf(_npc, _compiledPlugin.Key));
    }

    public void Dispose()
    {
        _index.Dispose();
        _loggers.Dispose();
        _fixture.Dispose();
    }

    private string Typed(string from, string to) => File.ReadAllText(_file).Replace(from, to, StringComparison.Ordinal);

    private void Hand(params DocumentChange[] documents) => HandUntil(RowsChanged(_npc), documents);

    private void HandUntil(Predicate<INotification> announced, params DocumentChange[] documents)
    {
        var before = _notifications.Notifications.Count;
        if (documents.Length == 0) _index.CloseUnsaved(_file);
        foreach (var document in documents) _index.TypeUnsaved(document);
        Waits.Reached(() => _notifications.Since(before).Any(n => announced(n)), "the hand-over's announcement");
    }

    private string Relative(string path) => Path.GetRelativePath(_compiledPlugin.ModFolderOf(), path);

    private PluginProblems ProblemsOfCompiledPlugin() => _index.Queries.GetProblems().Value().Single(p => p.Plugin.Name == CompiledPlugin);

    private SourceProblem StopOfCompiledPlugin() =>
        Assert.Single(ProblemsOfCompiledPlugin().Problems, problem => problem.SourceRelativePath == Relative(_file) && problem.FieldPath is null);

    private PluginRead ReadStateOfCompiledPlugin() => ReadStateOf(_index);

    private PluginRead ReadStateOf(OpenedIndex index) => index.PluginResponseOf(_compiledPlugin.Key).Require().ReadState;

    [Fact]
    public void AHandedDocumentsLinkToAMissingRecord_IsAProblemOnItsFile_AtItsRangeInTheHandedText()
    {
        var handed = "\n\n" + Typed(_race, Absent);

        Hand(new DocumentChange(_file, handed));

        var problem = Assert.Single(ProblemsOfCompiledPlugin().Problems, p => p.TargetFormKey == Absent);
        Assert.Equal(Relative(_file), problem.SourceRelativePath);
        var line = handed.Split('\n').ToList().FindIndex(l => l.Contains(Absent, StringComparison.Ordinal));
        Assert.Equal(line, problem.Range?.Start.Line);
        Assert.NotEqual(0, line);
    }

    [Fact]
    public void AHandedDocumentThatDoesNotParse_IsAnsweredAsItsParseError_OnTheFirstLine_BesideTheLinksOfItsLastGoodRead()
    {
        var good = "\n\n" + Typed(_race, Absent);
        Hand(new DocumentChange(_file, good));
        Assert.Contains(ProblemsOfCompiledPlugin().Problems, p => p.TargetFormKey == Absent);

        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, good + ",,"));

        var problems = ProblemsOfCompiledPlugin();
        Assert.Contains(problems.Problems, p => p.TargetFormKey == Absent);
        var stop = Assert.Single(problems.Problems, p => p.TargetFormKey is null);
        Assert.Equal(Ranges.FirstLine, stop.Range);
        Assert.Equal($"{Relative(_file)}: {stop.Message}", problems.Failure);
    }

    [Fact]
    public void ADroppedDocument_OfAFileSettledLongAgo_IsReadFromItsFileAgain()
    {
        File.SetLastWriteTimeUtc(_file, new DateTime(2020, 1, 1, 0, 0, 0, DateTimeKind.Utc));
        _index.SignalChange([new PluginChange(_compiledPlugin.Key, [_file])]);
        Hand(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved\"")));

        Hand();

        Assert.Equal("CompiledPluginNpc", _index.DocumentOf(_npc, _compiledPlugin.Key).EditorId);
    }

    [Fact]
    public void AHandedDocumentThatDoesNotRead_LeavesTheLastGoodRows_AndSaysWhy()
    {
        Hand(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved\"")));

        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved")));

        Assert.Equal("TypedUnsaved", _index.DocumentOf(_npc, _compiledPlugin.Key).EditorId);
        Assert.True(_index.ReadFromItsPluginSource(_compiledPlugin.Key));
        var stop = StopOfCompiledPlugin();
        Assert.Contains("is no record document", stop.Message, StringComparison.Ordinal);
        Assert.Contains(stop.Message, ProblemsOfCompiledPlugin().Failure, StringComparison.Ordinal);
    }

    [Fact]
    public void AHandedDocumentThatDoesNotRead_IsTheReasonOfAReadShowingTheLastGoodRead_NamingTheFileItStoppedAt()
    {
        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved")));

        Assert.Equal(new PluginRead(ReadStage.ShowingLastGoodRead, $"{Relative(_file)}: {StopOfCompiledPlugin().Message}"), ReadStateOfCompiledPlugin());
    }

    [Fact]
    public async Task AHandedDocumentThatDoesNotRead_IsWhyTheIndexDoesNotHoldWhatWasHanded()
    {
        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved")));

        var why = await _index.Queries.Hold([new HandedPlugin(_compiledPlugin.Key, [_file], [])], CancellationToken.None);

        Assert.Contains("is no record document", why, StringComparison.Ordinal);
    }

    [Fact]
    public void AHandedDocumentThatDoesNotRead_IsItsReadState_AndNoWarningInTheLog()
    {
        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved")));

        Assert.Equal(ReadStage.ShowingLastGoodRead, ReadStateOfCompiledPlugin().Stage);
        lock (_log) Assert.DoesNotContain(_log, entry => entry.Level >= LogLevel.Warning);
    }

    [Fact]
    public void AHandedDocumentThatReadsAgain_ClearsTheFailure_AndRefreshesItsRecord()
    {
        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved")));

        Hand(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedAgain\"")));

        Assert.Equal("TypedAgain", _index.DocumentOf(_npc, _compiledPlugin.Key).EditorId);
        Assert.Null(ProblemsOfCompiledPlugin().Failure);
        Assert.Equal(ReadStage.Read, ReadStateOfCompiledPlugin().Stage);
    }

    [Fact]
    public void AHandedDocumentThatDoesNotRead_WhenTheIndexOpens_LeavesTheRowsItHeld()
    {
        _index.Dispose();
        var holder = new LoadOrderHolder();
        using var reopened = Indexes.Open(holder);
        reopened.Unsaved.Typed(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved")));

        reopened.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

        Assert.True(reopened.ReadFromItsPluginSource(_compiledPlugin.Key));
        var read = ReadStateOf(reopened);
        Assert.Equal(ReadStage.ShowingLastGoodRead, read.Stage);
        Assert.StartsWith($"{Relative(_file)}: ", read.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void TheSameTextOnDisk_ReadsItsPluginFile()
    {
        File.WriteAllText(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved"));

        _index.NextCheckUntil(() => _index.ReadFromItsPluginFileForItsUnreadableSource(_compiledPlugin.Key), "the binary read in the tree's place");

        Assert.Equal(ReadStage.Read, ReadStateOfCompiledPlugin().Stage);
    }

    [Fact]
    public void AHandedDocumentClaimingAnotherRecordsFormKey_LeavesTheLastGoodRows_AndSaysWhy()
    {
        Hand(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved\"")));

        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved\"").Replace(_npc, _race, StringComparison.Ordinal)));

        Assert.Equal("TypedUnsaved", _index.DocumentOf(_npc, _compiledPlugin.Key).EditorId);
        Assert.True(_index.ReadFromItsPluginSource(_compiledPlugin.Key));
        Assert.Equal(ReadStage.ShowingLastGoodRead, ReadStateOfCompiledPlugin().Stage);
        Assert.Contains(ProblemsOfCompiledPlugin().Problems, stop => stop.SourceRelativePath == Relative(_file) && stop.FormKey == _race);
    }

    [Fact]
    public async Task ADisposalDuringAHandOver_IsNotLoggedAsAFailure()
    {
        var disposed = false;
        _notifications.OnPublish = notification =>
        {
            if (notification is not RowsChangedNotification || disposed) return;
            disposed = true;
            _index.Dispose();
            throw new OperationCanceledException();
        };

        _index.Unsaved.Typed(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved\"")));
        var holding = _index.Queries.Hold([new HandedPlugin(_compiledPlugin.Key, [_file], [])], CancellationToken.None);
        Waits.Reached(() => disposed, "the disposal");
        await holding.WaitAsync(Waits.Patience);

        lock (_log) Assert.DoesNotContain(_log, entry => entry.Message.Contains("failed unexpectedly", StringComparison.Ordinal));
    }

    [Fact]
    public void AHandOverAfterAFailedCheck_TriesTheCheckAgain()
    {
        var race = _index.DocumentOf(_race, _compiledPlugin.Key);
        _notifications.FaultsOn = notification => notification is RowsChangedNotification;
        _compiledPlugin.HandEdit(_index.DocumentOf(_npc, _compiledPlugin.Key), "\"CompiledPluginNpc\"", "\"EditedOnDisk\"");
        _index.SignalChange();
        Waits.Reached(() => _index.Status.State == LoadOrderState.Failed, "the check's failed status");
        _notifications.FaultsOn = null;
        _compiledPlugin.HandEdit(race, "\"PresentRace\"", "\"EditedUnsignalled\"");

        Hand(new DocumentChange(_file, Typed("\"EditedOnDisk\"", "\"TypedUnsaved\"")));

        Waits.Reached(() => _index.Status is { State: LoadOrderState.Ready, Validating: false }, "the retried check's status");
        Assert.Equal("EditedUnsignalled", _index.CopyIn(_race, _compiledPlugin.Key)?.EditorId);
    }
}

public sealed class ValidateByStampsTests : IDisposable
{
    private readonly FakeTimeProvider _clock = new(TimeProvider.System.GetUtcNow());
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _mod;
    private readonly LoadOrderEntry _partner;
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly CountingTreeSource _source;
    private readonly OpenedIndex _index;
    private readonly string _npc;

    public ValidateByStampsTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("validate-by-stamps")
            .WithPlugin("Fixture.esp", mod =>
            {
                npc = mod.Npcs.AddNew("FixtureNpc").FormKey;
                var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
                subBlock.Items.Add(new Cell(mod) { EditorID = "ExteriorCell", Grid = new CellGrid { Point = new P2Int(3, 4) } });
                var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
                block.Items.Add(subBlock);
                var world = new Worldspace(mod) { EditorID = "FixtureWorld" };
                world.SubCells.Add(block);
                mod.Worldspaces.Add(world);
            }, origin: "FixtureMod")
            .WithPlugin("Partner.esp", mod => mod.Npcs.AddNew("PartnerNpc"), origin: "PartnerMod")
            .BuildScattered()
            .CompiledPlugin();
        _mod = _fixture.Plugins.Single(p => p.Name == "Fixture.esp");
        _partner = _fixture.Plugins.Single(p => p.Name == "Partner.esp");
        _npc = npc.ToString();
        _source = new CountingTreeSource(TestAdapters.Source(_clock));
        _index = Indexes.Reconciled(_fixture, notifications: _notifications, source: _source);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private RecordDetail Npc => _index.DocumentOf(_npc, _mod.Key);

    private WorkingTreeState NpcState =>
        _index.RowOf(_npc, _mod.Key)?.WorkingTreeState ?? throw new InvalidOperationException($"Expected {_npc} to be listed.");

    private void ValidateUntilEditorId(string editorId) =>
        _index.NextCheckUntil(() => NpcNamed(editorId), $"the record named {editorId}");

    private bool NpcNamed(string editorId) =>
        _index.Queries.GetCompareRecords([new RecordCopy(_npc, _mod.Key)]).Holds(out var answer, out _)
        && answer.Compare is { } compare
        && compare.Overrides.Single().EditorId == editorId;

    private void ValidateUntilSourceUnreadable() =>
        _index.NextCheckUntil(() => _index.ReadFromItsPluginFileForItsUnreadableSource(_mod.Key), "the plugin file read in place of its source");

    private string NpcFile => _mod.SourceFileOf(Npc);

    [Fact]
    public void AHandEditOfTheSameLengthThatKeepsTheModificationTime_IsStillFound()
    {
        var file = NpcFile;
        var modified = File.GetLastWriteTimeUtc(file);
        File.WriteAllText(file, File.ReadAllText(file).Replace("\"FixtureNpc\"", "\"FixtureNpX\"", StringComparison.Ordinal));
        File.SetLastWriteTimeUtc(file, modified);

        ValidateUntilEditorId("FixtureNpX");

        Assert.Equal("FixtureNpX", Npc.EditorId);
    }

    [Theory]
    [InlineData("{0}")]
    [InlineData("RenamedByHand.json")]
    public void ADeletedDocumentWrittenBackByHand_ComesBack(string writtenTo)
    {
        var file = NpcFile;
        var text = File.ReadAllText(file);
        File.Delete(file);
        _index.NextCheckUntil(() => _index.CopyIn(_npc, _mod.Key) is null, "the record gone");
        File.WriteAllText(AnotherTool.Beside(file, writtenTo), text);

        ValidateUntilEditorId("FixtureNpc");

        Assert.Equal("FixtureNpc", Npc.EditorId);
        Assert.Equal(WorkingTreeState.None, NpcState);
    }

    [Fact]
    public void ADocumentDeletedByHand_LosesItsRows_WithoutItsRecordLookedForInTheTree()
    {
        File.Delete(NpcFile);
        var locatesBefore = _source.LocatesAsked;

        _index.NextCheckUntil(() => _index.CopyIn(_npc, _mod.Key) is null, "the record gone");

        Assert.Equal(locatesBefore, _source.LocatesAsked);
    }

    [Fact]
    public void AnUncommittedDocumentDeletedByHand_LosesItsRows()
    {
        const string created = "000900:Fixture.esp";
        _index.Create(_mod, created, "npc_", "CreatedNpc",
            _index.BodyOf(_npc, _mod.Key)
                .Replace(_npc, created, StringComparison.Ordinal)
                .Replace("\"FixtureNpc\"", "\"CreatedNpc\"", StringComparison.Ordinal));
        File.Delete(_mod.SourceFileOf(_index.DocumentOf(created, _mod.Key)));

        _index.NextCheck();

        Assert.Null(_index.CopyIn(created, _mod.Key));
    }

    [Fact]
    public void ADocumentThatCouldNotBeRead_IsRefreshedByTheNextValidation()
    {
        _mod.HandEdit(Npc, "\"FixtureNpc\"", "\"RenamedByHand\"");
        _index.NextCheck();
        Assert.Equal(WorkingTreeState.Modified, NpcState);
        using (new FileStream(NpcFile, FileMode.Open, FileAccess.Read, FileShare.None))
            ValidateUntilSourceUnreadable();
        Assert.Equal("FixtureNpc", Npc.EditorId);

        _index.NextCheck();

        Assert.Equal("RenamedByHand", Npc.EditorId);
    }

    [Fact]
    public void ATreeThatReturns_ReplacesTheBinarysRows()
    {
        _mod.HandEdit(Npc, "\"FixtureNpc\"", "\"RenamedByHand\"");
        _index.NextCheck();
        var treeThatLeavesAndReturns = PluginSourceRoot.In(_mod.ModFolderOf(), _mod.Name);
        Directory.Move(treeThatLeavesAndReturns, treeThatLeavesAndReturns + ".away");
        ValidateUntilEditorId("FixtureNpc");
        Directory.Move(treeThatLeavesAndReturns + ".away", treeThatLeavesAndReturns);

        ValidateUntilEditorId("RenamedByHand");

        Assert.Equal("RenamedByHand", Npc.EditorId);
    }

    [Theory]
    [InlineData("RenamedByHand.json")]
    public void ADocumentMovedByHand_KeepsItsRecord_AndAnnouncesNoChangeToIt(string movedTo)
    {
        var document = NpcFile;
        File.Move(document, AnotherTool.Beside(document, movedTo));

        var announced = _index.AnnouncedByChecks(_notifications, () => _partner.RenamedByHand(_index));

        Assert.Equal("FixtureNpc", Npc.EditorId);
        Assert.DoesNotContain(announced, Announcements.RowsChanged(_npc));
    }

    [Fact]
    public void ValidatingEveryPlugin_WhenOnePluginsTreeCannotBeRead_StillValidatesTheOthers()
    {
        FormKey other = default;
        using var fixture = new PluginFixtureBuilder("validate-two-compiled-plugin")
            .WithPlugin("Broken.esp", mod => mod.Npcs.AddNew("BrokenNpc"), origin: "BrokenMod")
            .WithPlugin("Sound.esp", mod => other = mod.Npcs.AddNew("SoundNpc").FormKey, origin: "SoundMod")
            .BuildScattered()
            .CompiledPlugin();
        using var index = Indexes.Reconciled(fixture);
        var broken = fixture.Plugins.Single(p => p.Name == "Broken.esp");
        var sound = fixture.Plugins.Single(p => p.Name == "Sound.esp");
        var brokenDocument = broken.SourceFileOf(index.DocumentOf(index.ListedIn(broken.Key).Single().FormKey, broken.Key));
        var backup = Path.Combine(Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(brokenDocument).Require(), "Backup")).FullName, Path.GetFileName(brokenDocument));
        File.Copy(brokenDocument, backup);
        sound.HandEdit(index.DocumentOf(other.ToString(), sound.Key), "\"SoundNpc\"", "\"EditedSoundNpc\"");

        index.NextCheckUntil(
            () => index.ReadFromItsPluginFileForItsUnreadableSource(broken.Key),
            "the broken plugin's file read in place of its source");

        Assert.Equal("EditedSoundNpc", index.DocumentOf(other.ToString(), sound.Key).EditorId);
    }

    [Fact]
    public void ADirtyDocumentUnchangedSinceTheLastValidation_IsNotAnnouncedAgain()
    {
        _mod.HandEdit(Npc, "\"FixtureNpc\"", "\"RenamedByHand\"");
        _index.NextCheck();

        var announced = _index.AnnouncedByChecks(_notifications, () => _partner.RenamedByHand(_index));

        Assert.DoesNotContain(announced, Announcements.RowsChanged(_npc));
        Assert.DoesNotContain(announced, Announcements.PluginChanged(_mod));
    }

    [Fact]
    public void AnExteriorCellsDocument_IsADocumentTheRowsWereDerivedFrom_SoAQuietValidationLeavesItsPluginAlone()
    {
        var announced = _index.AnnouncedByChecks(_notifications, () => _partner.RenamedByHand(_index));

        Assert.DoesNotContain(announced, Announcements.PluginChanged(_mod));
    }

    [Theory]
    [InlineData("RenamedByHand.json", "{0}")]
    [InlineData("Backup/copy.json", "Backup/copy.json")]
    public void ACopyOfADocument_IsDiagnosedNamingBothUntilOneOfTheTwoIsDeleted_AndTheRecordSurvives(string copiedTo, string deleted)
    {
        var document = NpcFile;
        Directory.CreateDirectory(AnotherTool.Beside(document, "Backup"));
        var partnerRenamed = _partner.RenamedByHand(_index);
        _index.NextCheckUntil(() => _notifications.Notifications.Any(n => partnerRenamed(n)), "the partner's change");
        var copy = AnotherTool.Beside(document, copiedTo);
        File.Copy(document, copy);

        ValidateUntilSourceUnreadable();

        var problems = _index.Queries.GetProblems().Value().Single(p => PluginAddress.Comparer.Equals(p.Plugin, _mod.Key));
        Assert.Equivalent(
            new[] { Path.GetRelativePath(_mod.ModFolderOf(), document), Path.GetRelativePath(_mod.ModFolderOf(), copy) },
            problems.Problems.Select(p => p.SourceRelativePath),
            strict: true);

        File.Delete(AnotherTool.Beside(document, deleted));
        _index.NextCheckUntil(() => !_index.ReadFromItsPluginFileForItsUnreadableSource(_mod.Key), "the plugin read from its source again");

        Assert.Equal("FixtureNpc", Npc.EditorId);
    }
}

public sealed class ValidateContainerByStampsTests : IDisposable
{
    private readonly IndexedContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private string PlacedRefEditorId =>
        _fixture.Index.DocumentOf(_fixture.TemporaryRef, _fixture.Plugin).EditorId
        ?? throw new InvalidOperationException("Expected the placed reference to carry an EditorID.");

    private void ValidateUntilPlacedRefIsNamed(string editorId) =>
        _fixture.Index.NextCheckUntil(() => _fixture.Index.CopyIn(_fixture.TemporaryRef, _fixture.Plugin)?.EditorId == editorId, $"the placed reference named {editorId}");

    [Fact]
    public void AGitRevertOfAPlacedRefsOwningCellDocument_ReachesTheNextRead()
    {
        var cellDocument = _fixture.Mod.SourceFileContaining(ContainerModPlugin.TemporaryRefEditorId);
        File.WriteAllText(
            cellDocument,
            File.ReadAllText(cellDocument).Replace($"\"{ContainerModPlugin.TemporaryRefEditorId}\"", "\"EditedByHand\"", StringComparison.Ordinal));
        ValidateUntilPlacedRefIsNamed("EditedByHand");

        _fixture.Entry.Git("checkout", "--", Path.GetRelativePath(_fixture.Entry.ModFolderOf(), cellDocument).Replace('\\', '/'));

        ValidateUntilPlacedRefIsNamed(ContainerModPlugin.TemporaryRefEditorId);
        Assert.Equal(ContainerModPlugin.TemporaryRefEditorId, PlacedRefEditorId);
        Assert.Equal(WorkingTreeState.None, _fixture.Index.RowOf(_fixture.TemporaryRef, _fixture.Plugin)?.WorkingTreeState);
        Assert.Equal(WorkingTreeState.None, _fixture.Index.RowOf(_fixture.EmbedCell, _fixture.Plugin)?.WorkingTreeState);
    }

    [Theory]
    [InlineData("wrld", ContainerModPlugin.WorldspaceEditorId)]
    public void AContainerDirectoryDeletedThenWrittenByHandUnderANameWithoutItsFormKey_BringsItsRecordBack(string recordType, string editorId)
    {
        var formKey = _fixture.Index.Queries.GetRecords([recordType], _fixture.Plugin, search: null, limit: 10, offset: 0).Value()
            .Items.Single(row => row.EditorId == editorId).FormKey;
        var document = _fixture.Mod.SourceFileContaining(editorId);
        var directory = Path.GetDirectoryName(document).Require();
        var text = File.ReadAllText(document);
        Directory.Delete(directory, recursive: true);
        _fixture.Index.NextCheckUntil(() => _fixture.Index.CopyIn(formKey, _fixture.Plugin) is null, "the container gone");

        var written = Path.Combine(AnotherTool.Beside(directory, "RenamedByHand"), Path.GetFileName(document));
        Directory.CreateDirectory(Path.GetDirectoryName(written).Require());
        File.WriteAllText(written, text);
        _fixture.Index.NextCheckUntil(() => _fixture.Index.CopyIn(formKey, _fixture.Plugin) is not null, "the container back");

        Assert.Equal(editorId, _fixture.Index.DocumentOf(formKey, _fixture.Plugin).EditorId);
    }
}

public sealed class WorkingTreeChangeTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _base;
    private readonly PluginAddress _baseKey;
    private readonly string _formKey;

    public WorkingTreeChangeTests()
    {
        FormKey fk = default;
        _fixture = new PluginFixtureBuilder("working-tree-change")
            .WithPlugin("Base.esm", mod => fk = mod.Npcs.AddNew("OriginalName").FormKey, origin: "BaseMod")
            .BuildScattered()
            .CompiledPlugin();
        _base = _fixture.Plugins.Single();
        _baseKey = _base.Key;
        _formKey = fk.ToString();
    }

    public void Dispose() => _fixture.Dispose();

    private RecordSummary RowOf(OpenedIndex index) =>
        index.RowOf(_formKey, _baseKey) ?? throw new InvalidOperationException($"Expected {_formKey} to be listed.");

    [Fact]
    public void AnEdit_MakesTheEffectiveDocumentServeTheNewBody()
    {
        using var index = Indexes.Reconciled(_fixture);
        var committed = index.DocumentOf(_formKey, _baseKey);
        var committedBody = index.BodyOf(_formKey, _baseKey);
        var editedBody = committedBody.Replace("OriginalName", "EditedName", StringComparison.Ordinal);
        Assert.NotEqual(committedBody, editedBody);

        index.Edit(_base, committed, editedBody);

        Assert.Equal(editedBody, index.BodyOf(_formKey, _baseKey));
        Assert.Equal("EditedName", index.DocumentOf(_formKey, _baseKey).EditorId);
        Assert.Equal("EditedName", RowOf(index).EditorId);
    }

    [Fact]
    public void EditingBackToTheCommittedBytes_ConvergesToClean()
    {
        using var index = Indexes.Reconciled(_fixture);
        var committed = index.DocumentOf(_formKey, _baseKey);
        var committedBody = index.BodyOf(_formKey, _baseKey);

        index.Edit(_base, committed, committedBody.Replace("OriginalName", "EditedName", StringComparison.Ordinal));
        Assert.Equal(WorkingTreeState.Modified, RowOf(index).WorkingTreeState);

        index.Edit(_base, index.DocumentOf(_formKey, _baseKey), committedBody);

        Assert.Equal(WorkingTreeState.None, RowOf(index).WorkingTreeState);
        Assert.Equal(committedBody, index.BodyOf(_formKey, _baseKey));
    }
}

public sealed class WorkingTreeDeletionTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _base;
    private readonly LoadOrderEntry _winner;
    private readonly PluginAddress _baseKey;
    private readonly PluginAddress _winnerKey;
    private readonly string _npc;
    private readonly string _raceA;
    private readonly string _raceB;

    public WorkingTreeDeletionTests()
    {
        FormKey npc = default, raceA = default, raceB = default;
        _fixture = new PluginFixtureBuilder("working-tree-deletion")
            .WithPlugin("Base.esm", mod =>
            {
                raceA = mod.Races.AddNew("RaceA").FormKey;
                raceB = mod.Races.AddNew("RaceB").FormKey;
                var n = mod.Npcs.AddNew("TestNpc");
                n.Race.SetTo(raceA);
                npc = n.FormKey;
            }, origin: "BaseMod")
            .WithPlugin("Winner.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                var basePlugin = built.Single(m => m.ModKey.FileName == "Base.esm");
                mod.Npcs.Set(basePlugin.Npcs.First(n => n.FormKey == npc).DeepCopy());
            }, origin: "WinnerMod")
            .BuildScattered()
            .CompiledPlugin();
        _base = _fixture.Plugins.Single(p => p.Name == "Base.esm");
        _winner = _fixture.Plugins.Single(p => p.Name == "Winner.esp");
        _baseKey = _base.Key;
        _winnerKey = _winner.Key;
        (_npc, _raceA, _raceB) = (npc.ToString(), raceA.ToString(), raceB.ToString());
    }

    public void Dispose() => _fixture.Dispose();

    private static IEnumerable<(string Plugin, bool IsWinner)> StackOf(OpenedIndex index, string formKey) =>
        index.StackOf(formKey).Select(copy => (copy.Plugin, copy.IsWinner));

    private static bool ReferencedFromBase(OpenedIndex index, string target, string formKey) =>
        index.Queries.GetReferencesInActiveOrCompiledPlugins(target).Value().Any(r => r.FormKey == formKey && r.Plugin == "Base.esm");

    private const string ActivePlugins = "active_plugins";

    private void AwaitBasePromoted(OpenedIndex index) =>
        Waits.Reached(() => StackOf(index, _npc).SequenceEqual([("Base.esm", true)]), "Base.esm winning the stack");

    private OpenedIndex IndexWhoseSweepFailedAfterDeletingTheWinner()
    {
        var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);
        IndexFiles.Execute(_fixture.InstanceRoot, $"ALTER TABLE {ActivePlugins} RENAME TO active_aside");
        _winner.RemoveFromTree(index.DocumentOf(_npc, _winnerKey));
        index.SignalChange();
        Waits.Reached(() => index.Status.State == LoadOrderState.Failed, "the failed sweep's status");
        IndexFiles.Execute(_fixture.InstanceRoot, $"ALTER TABLE active_aside RENAME TO {ActivePlugins}");
        return index;
    }

    [Fact]
    public void AWinnerSweepThatFails_FailsTheStatus_AndStaysOwedUntilALaterCheckLandsIt()
    {
        using var index = IndexWhoseSweepFailedAfterDeletingTheWinner();

        index.SignalChange();

        AwaitBasePromoted(index);
    }

    [Fact]
    public void AWinnerSweepOwed_IsPaidByACheckThatNamesNoHeldPlugin()
    {
        using var index = IndexWhoseSweepFailedAfterDeletingTheWinner();

        index.SignalChange([new PluginAddress("Absent.esp", "AbsentMod")]);

        AwaitBasePromoted(index);
    }

    [Fact]
    public void DeletingTheWinningOverride_PromotesTheNextPluginDown_AtEffective()
    {
        using var index = Indexes.Reconciled(_fixture);
        Assert.Equal("Winner.esp", index.Queries.GetWinner(_npc).Value()?.Plugin);

        index.Delete(_winner, index.DocumentOf(_npc, _winnerKey));

        var effectiveWinner = index.Queries.GetWinner(_npc).Value();
        Assert.NotNull(effectiveWinner);
        Assert.Equal("Base.esm", effectiveWinner.Plugin);
        Assert.True(effectiveWinner.IsWinner);
        Assert.Equal([("Base.esm", true)], StackOf(index, _npc));
    }

    [Fact]
    public void RestoringADeletedOverride_MakesItTheEffectiveWinnerAgain()
    {
        using var index = Indexes.Reconciled(_fixture);
        var winnersBody = index.BodyOf(_npc, _winnerKey);

        index.Delete(_winner, index.DocumentOf(_npc, _winnerKey));
        Assert.Equal("Base.esm", index.Queries.GetWinner(_npc).Value()?.Plugin);

        var edited = winnersBody.Replace("TestNpc", "RestoredByWorkingTree", StringComparison.Ordinal);
        Assert.NotEqual(winnersBody, edited);
        index.Create(_winner, _npc, "npc_", "TestNpc", edited);

        var effectiveWinner = index.Queries.GetWinner(_npc).Value();
        Assert.NotNull(effectiveWinner);
        Assert.Equal("Winner.esp", effectiveWinner.Plugin);
        Assert.True(effectiveWinner.IsWinner);
        Assert.Equal("RestoredByWorkingTree", effectiveWinner.EditorId);

        Assert.Equal([("Base.esm", false), ("Winner.esp", true)], StackOf(index, _npc));
        Assert.NotEqual(WorkingTreeState.None, index.RowOf(_npc, _winnerKey)?.WorkingTreeState);
    }

    [Fact]
    public void EditingAFormLink_MovesTheRecordInTheReferenceGraph()
    {
        using var index = Indexes.Reconciled(_fixture);
        Assert.Contains(index.Queries.GetReferencesInActiveOrCompiledPlugins(_raceA).Value(), r => r.FormKey == _npc);
        Assert.DoesNotContain(index.Queries.GetReferencesInActiveOrCompiledPlugins(_raceB).Value(), r => r.FormKey == _npc);

        var body = index.BodyOf(_npc, _baseKey);
        Assert.Contains(_raceA, body, StringComparison.Ordinal);
        index.Edit(_base, index.DocumentOf(_npc, _baseKey), body.Replace(_raceA, _raceB, StringComparison.Ordinal));

        Assert.False(ReferencedFromBase(index, _raceA, _npc));
        Assert.True(ReferencedFromBase(index, _raceB, _npc));
    }

    [Fact]
    public void DeletingARecord_TakesItsOutgoingReferencesWithIt()
    {
        using var index = Indexes.Reconciled(_fixture);
        Assert.True(ReferencedFromBase(index, _raceA, _npc));

        index.Delete(_base, index.DocumentOf(_npc, _baseKey));

        Assert.False(ReferencedFromBase(index, _raceA, _npc));
    }
}

public sealed class WorkingTreeEmbeddedChildTests : IDisposable
{
    private readonly IndexedContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private void Project(string formKey, string? body) =>
        _fixture.Index.Project(_fixture.Entry, [(formKey, body)]);

    private string CellBody() => _fixture.Entry.SourceTextOf(_fixture.Index.DocumentOf(_fixture.EmbedCell, _fixture.Plugin));

    private string CellBodyAfterCodecRoundTripThrough(Action<JsonArray> changeTemporaryRefs)
    {
        var cell = JsonNode.Parse(CellBody())?.AsObject() ?? throw new InvalidOperationException("Expected the cell's body to be an object.");
        changeTemporaryRefs(cell["Temporary"]?.AsArray() ?? throw new InvalidOperationException("Expected the cell to hold temporary refs."));
        return RecordTextCodec.RoundTrip(cell.ToJsonString(), GameRelease.Fallout4, "cell");
    }

    [Fact]
    public void ApplyingAContainersDocument_WithAChildHeldAtNeitherRef_CreatesTheChildsRowAndPlacement()
    {
        var newRef = FormKey.Factory($"000F10:{ContainerMod.PluginName}");
        var body = CellBodyAfterCodecRoundTripThrough(temporary =>
        {
            var appended = (temporary[0]?.DeepClone().AsObject()) ?? throw new InvalidOperationException("Expected a temporary ref to copy.");
            appended["FormKey"] = newRef.ToString();
            appended["EditorID"] = "AppendedRef";
            temporary.Add(appended);
        });

        Project(_fixture.EmbedCell, body);

        Assert.Equal("AppendedRef", _fixture.Index.DocumentOf(newRef.ToString(), _fixture.Plugin).EditorId);
        Assert.Equal(WorkingTreeState.Added, _fixture.Index.RowOf(newRef.ToString(), _fixture.Plugin)?.WorkingTreeState);
        Assert.Equal("temporary", _fixture.Index.PlacementGroupIn(_fixture.Plugin, _fixture.EmbedCell, newRef.ToString()));
    }

    [Fact]
    public void ApplyingAContainersDocument_WithAChildHeldAtNeitherRef_MakesTheChildsOneCopyItsWinner()
    {
        var newRef = $"000F10:{ContainerMod.PluginName}";
        var body = CellBodyAfterCodecRoundTripThrough(temporary =>
        {
            var appended = (temporary[0]?.DeepClone().AsObject()) ?? throw new InvalidOperationException("Expected a temporary ref to copy.");
            appended["FormKey"] = newRef;
            temporary.Add(appended);
        });

        Project(_fixture.EmbedCell, body);

        Assert.True(_fixture.Index.StackOf(newRef).Single().IsWinner);
    }

    [Fact]
    public void ApplyingAContainersDocument_ThatNoLongerCarriesAChild_RemovesTheChildAtEffective()
    {
        var removed = _fixture.TemporaryRef;
        var body = CellBodyAfterCodecRoundTripThrough(temporary =>
        {
            var target = temporary.Single(placed => placed?["FormKey"]?.GetValue<string>() == removed);
            Assert.True(temporary.Remove(target));
        });

        Project(_fixture.EmbedCell, body);

        Assert.Null(_fixture.Index.CopyIn(removed, _fixture.Plugin));
        Assert.Null(_fixture.Index.PlacementGroupIn(_fixture.Plugin, _fixture.EmbedCell, removed));
        var siblingInTheOtherSlot = _fixture.PersistentRef;
        Assert.NotNull(_fixture.Index.CopyIn(siblingInTheOtherSlot, _fixture.Plugin));
        Assert.Equal("persistent", _fixture.Index.PlacementGroupIn(_fixture.Plugin, _fixture.EmbedCell, siblingInTheOtherSlot));
    }

    [Fact]
    public void DeletingAContainer_TakesEveryEmbeddedDescendantWithIt_TwoLevelsDeep()
    {
        Project(_fixture.Worldspace, null);

        Assert.All(
            new[] { _fixture.Worldspace, _fixture.TopCell, _fixture.TopCellRef }.Select(formKey => _fixture.Index.CopyIn(formKey, _fixture.Plugin)),
            Assert.Null);
        var refInAnotherContainer = _fixture.TemporaryRef;
        Assert.NotNull(_fixture.Index.CopyIn(refInAnotherContainer, _fixture.Plugin));
    }

    [Fact]
    public void ApplyingAContainersDocument_DerivesTheEmbeddedChildsOwnDocument()
    {
        var scaleEditReachingOnlyTemporaryRefBecauseThePlacedRefsCarryDistinctScales =
            CellBody().Replace("\"Scale\": 1.0", "\"Scale\": 2.5", StringComparison.Ordinal);
        Assert.NotEqual(CellBody(), scaleEditReachingOnlyTemporaryRefBecauseThePlacedRefsCarryDistinctScales);

        Project(_fixture.EmbedCell, scaleEditReachingOnlyTemporaryRefBecauseThePlacedRefsCarryDistinctScales);

        Assert.Contains("\"Scale\": 2.5", _fixture.Index.BodyOf(_fixture.TemporaryRef, _fixture.Plugin), StringComparison.Ordinal);
    }

    [Fact]
    public void AChildMovedFromOneContainersDocumentToAnothers_IsHeldByTheOther()
    {
        var moved = _fixture.TemporaryRef;
        JsonNode placed = new JsonObject();
        var leftBody = CellBodyAfterCodecRoundTripThrough(temporary =>
        {
            placed = temporary.Single(p => p?["FormKey"]?.GetValue<string>() == moved).Require();
            Assert.True(temporary.Remove(placed));
        });
        var receiving = JsonNode.Parse(_fixture.Entry.SourceTextOf(_fixture.Index.DocumentOf(_fixture.Cell, _fixture.Plugin))).Require().AsObject();
        receiving["Temporary"] = new JsonArray(placed);
        var receivingBody = RecordTextCodec.RoundTrip(receiving.ToJsonString(), GameRelease.Fallout4, "cell");

        _fixture.Index.Project(_fixture.Entry, [(_fixture.EmbedCell, leftBody), (_fixture.Cell, receivingBody)]);

        Assert.NotNull(_fixture.Index.CopyIn(moved, _fixture.Plugin));
        Assert.Equal("temporary", _fixture.Index.PlacementGroupIn(_fixture.Plugin, _fixture.Cell, moved));
        Assert.Null(_fixture.Index.PlacementGroupIn(_fixture.Plugin, _fixture.EmbedCell, moved));
    }
}

public sealed class WorkingTreeRenamedCellReadsTests : IDisposable
{
    private readonly IndexedContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private void RenameRatherThanDeleteBecauseADeleteTearsDownPlacementAndCellLocationRows(string formKey, string from, string to)
    {
        var before = _fixture.Index.BodyOf(formKey, _fixture.Plugin);
        _fixture.Index.Project(_fixture.Entry, [(formKey, before.Replace(from, to, StringComparison.Ordinal))]);
    }

    [Fact]
    public void AWorldspaceCellRenamedInTheWorkingTree_ListsUnderTheNewEditorId()
    {
        var topCell = _fixture.TopCell;
        RenameRatherThanDeleteBecauseADeleteTearsDownPlacementAndCellLocationRows(topCell, ContainerModPlugin.TopCellEditorId, "RenamedTopCell");

        var effective = _fixture.Index.Queries.GetWorldspaceBlocks(_fixture.Plugin, _fixture.Worldspace).Value()
            .TopCells.Single(c => c.FormKey == topCell);

        Assert.Equal("RenamedTopCell", effective.EditorId);
    }

    [Fact]
    public void AnInteriorCellRenamedInTheWorkingTree_ListsUnderTheNewEditorId()
    {
        var cell = _fixture.Cell;
        RenameRatherThanDeleteBecauseADeleteTearsDownPlacementAndCellLocationRows(cell, ContainerModPlugin.CellEditorId, "RenamedCell");

        var effective = _fixture.Index.Queries.GetInteriorCells(_fixture.Plugin).Value()
            .SelectMany(block => block.SubBlocks).SelectMany(subBlock => subBlock.Cells)
            .Single(c => c.FormKey == cell);

        Assert.Equal("RenamedCell", effective.EditorId);
    }

    [Fact]
    public void APlacedReferenceRenamedInTheWorkingTree_ListsUnderTheNewEditorId()
    {
        var temporaryRef = _fixture.TemporaryRef;
        RenameRatherThanDeleteBecauseADeleteTearsDownPlacementAndCellLocationRows(temporaryRef, ContainerModPlugin.TemporaryRefEditorId, "RenamedTempRef");

        var effective = _fixture.Index.Queries.GetCellChildRecords(_fixture.Plugin, _fixture.EmbedCell).Value()
            .Temporary.Single(p => p.FormKey == temporaryRef);

        Assert.Equal("RenamedTempRef", effective.EditorId);
    }
}

public sealed class MasterNamedInAnotherCaseInATreeTests : IDisposable
{
    private static readonly FormKey MasterRace = new(ModKey.FromFileName("Master.esm"), 0x800);
    private static readonly string AsTheTreeSpellsIt = new FormKey(ModKey.FromFileName("MASTER.ESM"), MasterRace.ID).ToString();

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("master-named-in-another-case-tree")
        .WithPlugin("Master.esm", mod => mod.Races.Add(new Race(MasterRace, Fallout4Release.Fallout4) { EditorID = "MasterRace" }), origin: "MasterMod")
        .WithPlugin("Override.esp", mod =>
            mod.Races.Add(new Race(FormKey.Factory(AsTheTreeSpellsIt), Fallout4Release.Fallout4) { EditorID = "MasterRace" }),
            origin: "OverrideMod")
        .BuildScattered()
        .CompiledPlugin();

    private readonly OpenedIndex _index;

    public MasterNamedInAnotherCaseInATreeTests() => _index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static readonly Dictionary<string, Action<OpenedIndex, LoadOrderEntry, SourceDocument>> Roads = new()
    {
        ["found by the next check"] = (index, plugin, edited) =>
        {
            SourceMods.RepositoryOf(plugin).Put(plugin.Key, edited).Wrote();
            index.NextCheck();
        },
        ["named by the watch"] = (index, plugin, edited) => SavedAndWatched(index, plugin, SourceMods.RepositoryOf(plugin).ChangesToPut(plugin.Key, edited)),
    };

    private static void SavedAndWatched(OpenedIndex index, LoadOrderEntry plugin, Answer<SourceChanges, SourceFailure> changes)
    {
        var made = changes.Value().Under(SourceMods.RepositoryOf(plugin).SourceFolder);
        EditSaving.Save(made.Moves.Select(move => (move.From, move.To)), made.Deletions, made.Documents.Select(document => (document.Path, document.Text)));
        index.SignalChange([new PluginChange(plugin.Key, [
            .. made.Moves.SelectMany(move => new[] { move.From, move.To }), .. made.Deletions, .. made.Documents.Select(document => document.Path)])]);
        Waits.Reached(() => !index.Status.Validating, "the watch's read");
    }

    [Theory]
    [InlineData("found by the next check")]
    [InlineData("named by the watch")]
    public void AnOverrideEditedInTheTree_StaysOneModifiedRowUnderTheLoadOrdersSpelling(string road)
    {
        var plugin = _fixture.Plugins.Single(p => p.Name == "Override.esp");
        var race = _index.DocumentOf(MasterRace.ToString(), plugin.Key);

        Roads[road](_index, plugin, new SourceDocument(
            AsTheTreeSpellsIt, race.RecordType, "EditedRace",
            plugin.SourceTextOf(race).Replace("\"MasterRace\"", "\"EditedRace\"", StringComparison.Ordinal)));

        Assert.Equal(
            [$"{MasterRace} EditedRace"],
            _index.Queries.Selected("SELECT form_key || ' ' || editor_id AS row FROM race WHERE plugin = 'Override.esp'")
                .Select(row => row.GetProperty("row").GetString()));
        Assert.Equal([WorkingTreeState.Modified], _index.Queries.GetWorkingTreeStatesBeneath(plugin.Key).Value().Plugin);
    }

    [Fact]
    public void AnOverrideTakenOutOfTheTree_LeavesTheMastersCopyAlone()
    {
        var plugin = _fixture.Plugins.Single(p => p.Name == "Override.esp");

        SavedAndWatched(_index, plugin, SourceMods.RepositoryOf(plugin).ChangesToRemove(plugin.Key, new RecordIdentity(AsTheTreeSpellsIt, "race", "MasterRace")));

        Assert.Equal(
            ["Master.esm"],
            _index.Queries.Selected("SELECT plugin FROM race").Select(row => row.GetProperty("plugin").GetString()));
    }

    [Fact]
    public void AReopenedIndex_ReadsNoDocumentOfTheTrees()
    {
        _index.Dispose();
        var source = new CountingTreeSource(TestAdapters.Source());

        using var reopened = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, source: source);

        Assert.Equal((0, 0), (source.DocumentReads, source.LocatesAsked));
    }
}
