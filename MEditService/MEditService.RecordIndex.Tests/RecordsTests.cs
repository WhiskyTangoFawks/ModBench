using MEditService.Codec.Schema;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.RecordIndex.Tests;

public partial class CompoundPluginIdentityTests
{
    [Fact]
    public void TwoOrigins_SameFilenameSameFormKey_APluginsRecordCounts_AreOfItsOriginOnly()
    {
        using var fixture = SharedFilenameFixtureWhereDeterministicFormIdAssignmentGivesBothModsTheSameNpcFormKey("identity-count", out _);
        using var index = Indexes.Open(_holder);
        WithWinner(index, fixture, ModA);

        Assert.Equal(1, index.CountOf(ModA, "npc_"));
        Assert.Equal(0, index.CountOf(ModB, "npc_"));
    }
}

public sealed partial class DiagnosedContainerTests
{
    [Fact]
    public void AQuestHoldingATopic_ReportsItsChildren_WhenItsPluginIsNotActive() =>
        Assert.True(SearchedInAPluginThatIsNotActive(Quest).HasContainerChildren);

    [Fact]
    public void ARefusedNavmesh_MarksTheCellAboveIt_WhenItsPluginIsNotActive() =>
        Assert.True(SearchedInAPluginThatIsNotActive(CellFormKey).HasParseFailure);
}

public sealed partial class HandEditsReachTheNextCheckTests
{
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

public sealed partial class InactivePluginProjectionTests
{
    [Theory]
    [InlineData(true, 1)]
    [InlineData(false, 0)]
    public void ASearch_FindsARecordOfAPluginThatIsNotActive_OnlyWhenItSearchesThatPlugin(bool ofThatPlugin, int found)
    {
        Reconcile(active: false);

        var answer = _index.Queries.GetRecords(types: null, ofThatPlugin ? _mod.Key : null, search: "FixtureNpc", limit: 100, offset: 0).Value();

        Assert.Equal(found, answer.Items.Count(item => item.FormKey == _npc));
    }
}

public sealed class IndexVisibilityTests
{
    private const int RecordsPerIngestBatch = 2048;
    private const int NpcCount = RecordsPerIngestBatch + 1;
    private static readonly TimeSpan ReadBound = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan PauseBound = TimeSpan.FromSeconds(30);

    [Fact]
    public async Task AReadDuringIndexing_IsServed_AndNeverSeesAPartiallyIndexedPlugin()
    {
        using var fixture = new PluginFixtureBuilder("idx-vis")
            .WithPlugin("Big.esp", mod =>
            {
                for (int i = 0; i < NpcCount; i++) mod.Npcs.AddNew($"Npc{i:D4}");
            })
            .Build();
        var key = new PluginAddress("Big.esp", PluginOrigin.DataDirectory);
        var holder = new LoadOrderHolder();
        using var ingestPaused = new SemaphoreSlim(0, 1);
        using var ingestResumed = new SemaphoreSlim(0, 1);
        using var index = Indexes.Open(holder, new PartwayAdapter(afterRecords: RecordsPerIngestBatch, () =>
        {
            ingestPaused.Release();
            Waits.Signalled(ingestResumed.Wait, "the ingest's resumption", PauseBound);
        }));

        var reconcile = Task.Run(() => index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4));
        Assert.True(await ingestPaused.WaitAsync(PauseBound), "the ingest never reached the plugin's last record");
        var readMidIngest = Task.Run(() => (Npcs: index.CountOf(key, "npc_"), index.Sequence));
        try
        {
            await readMidIngest.WaitAsync(ReadBound);
        }
        finally
        {
            ingestResumed.Release();
        }
        await reconcile;

        var (npcsMidIngest, sequenceMidIngest) = await readMidIngest;
        Assert.True(npcsMidIngest == 0,
            $"a read made while the plugin was being indexed saw {npcsMidIngest} of its {NpcCount} NPCs");
        Assert.Equal(NpcCount, index.CountOf(key, "npc_"));
        Assert.True(sequenceMidIngest == 0,
            $"a read made while the plugin was being indexed saw sequence {sequenceMidIngest}, though nothing had landed");
    }
}

public sealed partial class ParseFailedRecordTests
{
    [Fact]
    public void TheRecordTypeCounts_MarkOnlyTheSubtreeHoldingTheUnreadableRecord()
    {
        const string pluginName = "PerkBesideNpc.esp";
        using var sources = new ScratchDirectory("medit-parsefail-source-");
        var path = Path.Combine(sources.Path, pluginName);
        var mod = new Fallout4Mod(ModKey.FromFileName(pluginName), Fallout4Release.Fallout4);
        MisshapedPerks.Add(mod, "Unreadable");
        mod.Npcs.AddNew("Readable");
        mod.WriteToBinary(path);
        MisshapedPerks.Misshape(path);
        using var scratch = new Scratch(path, pluginName);

        var counts = scratch.Index.Queries.GetPluginRecordTypes(scratch.Plugin).Value();

        Assert.True(counts.Single(t => t.Type == "perk").HasParseFailure);
        Assert.False(counts.Single(t => t.Type == "npc_").HasParseFailure);
    }

    [Fact]
    public void APluginWhoseGroupCannotBeEnumerated_MarksThatRecordTypeAndItsPlugin_AndKeepsItsOtherRecordTypes()
    {
        using var sources = new ScratchDirectory("medit-parsefail-source-");
        using var scratch = new Scratch(CorruptGroupFixture.BuildWithANpcSignatureMangledSoMutagensLocationScanThrowsBeforeYieldingAnyNpc(sources), CorruptGroupFixture.PluginName);

        var counts = scratch.Index.Queries.GetPluginRecordTypes(scratch.Plugin).Value();

        Assert.True(counts.Single(t => t.Type == "npc_").HasParseFailure);
        Assert.False(counts.Single(t => t.Type == "weap").HasParseFailure);
        Assert.Equal(1, counts.Single(t => t.Type == "weap").Count);
        Assert.True(scratch.Index.PluginResponseOf(scratch.Plugin)?.HasParseFailure);
        Assert.DoesNotContain(scratch.Index.Status.Failures, f => f.Name == CorruptGroupFixture.PluginName);
    }
}

public class PluginDocumentsTests
{
    [Fact]
    public void APluginsDocuments_OfTwoOriginsOfOneFilename_AreScopedToTheOrigin()
    {
        using var fixture = new PluginFixtureBuilder("bulk-read-origins")
            .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("FromModA"), origin: "ModA")
            .WithPlugin("Shared.esp", mod =>
            {
                mod.Npcs.AddNew("FromModB");
                mod.Npcs.AddNew("SecondFromModB");
            }, origin: "ModB")
            .BuildScattered();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        var header = PluginHeader.FormKeyFor(ModKey.FromFileName("Shared.esp"));
        (IReadOnlyList<RecordSummary> Records, string HeaderOrigin) ListedWhileWinning(string origin)
        {
            var plugin = new PluginAddress("Shared.esp", origin);
            index.WithWinner(holder, fixture.DataFolder, fixture.Plugins, origin);
            return (index.ListedIn(plugin), index.DocumentOf(header, plugin).Origin);
        }

        var fromA = ListedWhileWinning("ModA");
        Assert.Empty(index.ListedIn(new PluginAddress("Shared.esp", "ModB")));
        var fromB = ListedWhileWinning("ModB");

        var single = Assert.Single(fromA.Records);
        Assert.Equal("FromModA", single.EditorId);
        Assert.Equal("ModA", single.Origin);
        Assert.Equal(2, fromB.Records.Count);
        Assert.All(fromB.Records, d => Assert.Equal("ModB", d.Origin));

        Assert.Equal("ModA", fromA.HeaderOrigin);
        Assert.Equal("ModB", fromB.HeaderOrigin);
    }
}

public sealed partial class RealDataReadGoldenTests
{
    [Fact]
    public void Listings_AndCounts_MatchGolden()
    {
        var captured = new
        {
            Counts = Types.ToDictionary(t => t, t => _index.CountOf(CutDownPluginFixture.Plugin, t)),
            Listings = Types.ToDictionary(t => t, WholeListing),
            SearchAllTypesTotal = Listing(Types, search: null).Total,
            SearchByEditorId = Listing(Types, "Workshop").Items.OrderBy(r => r.FormKey, StringComparer.Ordinal).Take(20).ToList(),
        };

        Golden.Verify("realdata-listings", captured);
    }
}

public sealed class RecordSummaryContainerChildrenTests
{
    private static readonly PluginAddress Key = new("Dialogue.esp", PluginOrigin.DataDirectory);

    private static RecordSummary SummaryFor(PagedResult<RecordSummary> page, string formKey) =>
        page.Items.Single(i => i.FormKey == formKey);

    [Fact]
    public void ASearch_ReportsChildrenTheRecordFilterHides()
    {
        FormKey quest = default;
        using var fixture = new PluginFixtureBuilder("container-children-search")
            .WithPlugin(Key.Name, mod =>
            {
                var withChildren = mod.Quests.AddNew("QuestWithChildren");
                withChildren.DialogTopics.Add(new DialogTopic(mod) { EditorID = "Topic0" });
                quest = withChildren.FormKey;
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);
        index.SetFilter($"SELECT '{quest}' AS form_key", "filter.sql");

        var page = index.Queries.GetRecords(["qust"], plugin: null, search: "QuestWithChildren", limit: 50, offset: 0).Value();

        Assert.True(SummaryFor(page, quest.ToString()).HasContainerChildren);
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

public sealed partial class SourceIngestTests
{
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
}

public sealed partial class SpatialParseFailurePrefixTests
{
    [Fact]
    public void AnUnreadablePlacedReference_MarksTheGroupOfTheRecordItSitsBeneath_AndNoOther()
    {
        using var world = new SpatialWorld();
        world.MarkUnreadable(world.PlacedFormKey);

        var groups = world.Index.Queries.GetPluginRecordTypes(SpatialWorld.Plugin).Value().ToDictionary(g => g.Type, g => g.HasParseFailure);

        Assert.True(groups["wrld"]);
        Assert.False(groups["cell"]);
    }
}

public sealed partial class WorkingTreeChangeMarkingTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _base;
    private readonly PluginAddress _baseKey;
    private readonly PluginAddress _winnerKey;
    private readonly string _keptNpc;
    private readonly string _soleSourcedNpcWhoseOneEntryIsItsOwnWinner;

    public WorkingTreeChangeMarkingTests()
    {
        FormKey keptFk = default, droppedFk = default;
        _fixture = new PluginFixtureBuilder("recordref-identity")
            .WithPlugin("Base.esm", mod =>
            {
                keptFk = mod.Npcs.AddNew("KeepMe").FormKey;
                droppedFk = mod.Npcs.AddNew("DropMe").FormKey;
            }, origin: "BaseMod")
            .WithPlugin("Winner.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                var basePlugin = built.Single(m => m.ModKey.FileName == "Base.esm");
                mod.Npcs.Set(basePlugin.Npcs.First(n => n.FormKey == keptFk).DeepCopy());
            }, origin: "WinnerMod")
            .BuildScattered()
            .CompiledPlugin();
        _base = _fixture.Plugins.Single(p => p.Name == "Base.esm");
        _baseKey = _base.Key;
        _winnerKey = _fixture.Plugins.Single(p => p.Name == "Winner.esp").Key;
        _keptNpc = keptFk.ToString();
        _soleSourcedNpcWhoseOneEntryIsItsOwnWinner = droppedFk.ToString();
    }

    public void Dispose() => _fixture.Dispose();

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

public sealed partial class WorkingTreeChangeTests
{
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
