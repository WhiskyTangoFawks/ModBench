using System.Collections.Concurrent;
using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.RecordIndex.Tests;

public sealed class FilterBeforeAnnouncementTests : IDisposable
{
    private const string Resident = "Resident.esp";
    private const string Arriving = "Arriving.esp";
    private const string CompiledPlugin = "CompiledPlugin.esp";

    private readonly ScatteredFixtureData _fixture;
    private readonly string _compiledPluginNpc;
    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly ConcurrentQueue<int> _listed = new();
    private Predicate<INotification> _announces = _ => false;
    private readonly ILoggerFactory _loggers;
    private readonly OpenedIndex _index;
    private string? _failingAt;
    private volatile bool _failed;

    public FilterBeforeAnnouncementTests()
    {
        var compiledPluginNpc = "";
        _fixture = new PluginFixtureBuilder("filter-before-announcement")
            .WithPlugin(Resident, mod => mod.Npcs.AddNew("ResidentNpc"))
            .WithPlugin(CompiledPlugin, mod => compiledPluginNpc = mod.Npcs.AddNew("CompiledPluginNpc").FormKey.ToString(), origin: "SourceMod")
            .WithPlugin(Arriving, mod => mod.Npcs.AddNew("ArrivingNpc"))
            .BuildScattered();
        _compiledPluginNpc = compiledPluginNpc;
        SourceMods.Init(Entry(CompiledPlugin));
        _loggers = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider([], entry =>
        {
            if (_failingAt is not { } logged || !entry.Message.StartsWith(logged, StringComparison.Ordinal)) return;
            _failed = true;
            throw new IOException($"failed at \"{logged}\"");
        })));
        _index = Indexes.Open(_holder, loggerFactory: _loggers, notifications: _notifications);
        _notifications.OnPublish = ListNpcsWhenAnnounced;
    }

    public void Dispose()
    {
        _index.Dispose();
        _loggers.Dispose();
        _fixture.Dispose();
    }

    private void ListNpcsWhenAnnounced(INotification notification)
    {
        if (_announces(notification))
            _listed.Enqueue(_index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value().Total);
    }

    private LoadOrderEntry Entry(string name) => _fixture.Plugins.Single(p => p.Name == name);

    private void Reconcile(params string[] names) =>
        _index.Reconcile(_holder, _fixture.DataFolder, [.. _fixture.Plugins.Where(p => names.Contains(p.Name))], GameRelease.Fallout4);

    private void CompiledPluginNpcEditedWhileOutOfTheLoadOrder_ToMatchTheFilter()
    {
        Reconcile(Resident, CompiledPlugin);
        var document = _index.DocumentOf(_compiledPluginNpc, Entry(CompiledPlugin).Key);
        _index.SetFilter("SELECT form_key FROM npc_ WHERE editor_id = 'EditedWhileAway'", "filter.sql");
        Reconcile(Resident);
        Entry(CompiledPlugin).HandEdit(document, "\"CompiledPluginNpc\"", "\"EditedWhileAway\"");
        _announces = n => n is RowsChangedNotification rows && rows.Keys.Contains(_compiledPluginNpc);
    }

    private void AssertEveryAnnouncementFoundTheOneMatch()
    {
        Assert.NotEmpty(_listed);
        Assert.All(_listed, listed => Assert.Equal(1, listed));
    }

    [Fact]
    public void AnArrivingPlugin_IsAnnouncedAsIndexed_OnlyOnceTheRecordFilterHoldsItsMatches()
    {
        Reconcile(Resident);
        _index.SetFilter("SELECT form_key FROM npc_ WHERE editor_id = 'ArrivingNpc'", "filter.sql");
        var arriving = Entry(Arriving).Key;
        _announces = n =>
            n is LoadOrderStatusNotification status && status.Status.IndexedPlugins.Contains(arriving, PluginAddress.Comparer);

        Reconcile(Resident, Arriving);

        AssertEveryAnnouncementFoundTheOneMatch();
    }

    [Fact]
    public void ACompiledPluginEditedWhileOutOfTheLoadOrder_AnnouncesItsRowsOnReturn_OnlyOnceTheRecordFilterHoldsThem()
    {
        CompiledPluginNpcEditedWhileOutOfTheLoadOrder_ToMatchTheFilter();

        Reconcile(Resident, CompiledPlugin);

        AssertEveryAnnouncementFoundTheOneMatch();
    }

    [Fact]
    public void ARefreshThatLandsBeforeItsPluginsReadFails_IsAnnouncedOnlyOnceTheRecordFilterHoldsIt()
    {
        CompiledPluginNpcEditedWhileOutOfTheLoadOrder_ToMatchTheFilter();
        _failingAt = $"Registering {CompiledPlugin}";

        Reconcile(Resident, CompiledPlugin);

        Assert.True(_failed);
        AssertEveryAnnouncementFoundTheOneMatch();
    }

    [Fact]
    public void AWinnerSweepThatFails_StillLeavesTheRecordFilterHoldingThePluginItAnnounces()
    {
        Reconcile(Resident, CompiledPlugin);
        _index.SetFilter("SELECT form_key FROM npc_ WHERE editor_id = 'RenamedOnDisk'", "filter.sql");
        var resident = Entry(Resident);
        var renamed = new Fallout4Mod(ModKey.FromFileName(Resident), Fallout4Release.Fallout4);
        renamed.Npcs.AddNew("RenamedOnDisk");
        renamed.WriteToBinary(resident.Path);
        _announces = n => n is PluginChangedNotification changed && changed.Plugin.Equals(resident.Key);
        _failingAt = "Swept winners";

        _index.NextCheckThatMayFailUnsettledUntil(() => !_listed.IsEmpty, "the plugin's announcement");

        Assert.True(_failed);
        AssertEveryAnnouncementFoundTheOneMatch();
    }
}

public sealed class IndexWriteOrderTests : IDisposable
{
    private const string PluginName = "Fixture.esp";

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("index-write-order")
        .WithPlugin(PluginName, mod => mod.Npcs.AddNew("FixtureNpc"), origin: "FixtureMod")
        .BuildScattered();
    private readonly GatedPluginAdapter _adapter = new();
    private readonly OpenedIndex _index;

    public IndexWriteOrderTests() => _index = Indexes.Reconciled(_fixture, adapter: _adapter);

    public void Dispose()
    {
        _index.Dispose();
        _adapter.Dispose();
        _fixture.Dispose();
    }

    private LoadOrderEntry Plugin => _fixture.Plugins.Single();

    [Fact]
    public async Task AFilterSetWhileAReDerivationIsInFlight_TakesEffectOnlyAfterItLands()
    {
        PluginBinaries.Touch(Plugin.Path);
        _adapter.ParkNextOpenOf(PluginName);
        var revalidation = Task.Run(_index.NextCheck);
        await _adapter.WaitUntilParkedAsync();

        var filter = Task.Run(() => _index.SetFilter("SELECT form_key FROM \"NPC_\"", "filter.sql"));

        Assert.NotSame(filter, await Task.WhenAny(filter, Task.Delay(TimeSpan.FromMilliseconds(100))));
        _adapter.Release();
        await Task.WhenAll(revalidation, filter).WaitAsync(Waits.Patience);
        Assert.Equal("filter.sql", _index.Queries.GetFilter().Value()?.Source);
    }
}

public sealed class RecordFilterNarrowsSpatialReadsTests
{
    [Fact]
    public void AFilterMatchingNoSpatialRecord_ListsNoWorldspaceNorCell_AndCountsNeither()
    {
        using var world = new FilteredWorld();

        world.Filter("SELECT form_key FROM npc_");

        Assert.Empty(world.Worldspaces());
        Assert.Empty(world.ExteriorCells());
        Assert.Empty(world.InteriorCells());
        Assert.DoesNotContain(world.RecordTypes(), c => c.Type is "wrld" or "cell");
    }

    [Fact]
    public void AFilterMatchingAPlacedReference_KeepsTheCellAndWorldspaceHoldingIt_AndNoInteriorCell()
    {
        using var world = new FilteredWorld();

        world.Filter("SELECT form_key FROM records WHERE editor_id = 'FilterRef'");

        Assert.Equal(world.WorldspaceFormKey, Assert.Single(world.Worldspaces()).FormKey);
        Assert.Equal(world.ExteriorCellFormKey, Assert.Single(world.ExteriorCells()).FormKey);
        Assert.Empty(world.InteriorCells());
    }

    [Fact]
    public void AFilterMatchingOneInteriorCell_ListsThatCellAlone_AndCountsIt()
    {
        using var world = new FilteredWorld();

        world.Filter("SELECT form_key FROM records WHERE editor_id = 'FilterInterior'");

        Assert.Equal(world.InteriorCellFormKey, Assert.Single(world.InteriorCells()).FormKey);
        Assert.Empty(world.Worldspaces());
        Assert.Equal(1, Assert.Single(world.RecordTypes(), c => c.Type == "cell").Count);
    }

    private sealed class FilteredWorld : IDisposable
    {
        private const string PluginName = "FilteredWorld.esp";

        internal static readonly PluginAddress Plugin = new(PluginName, PluginOrigin.DataDirectory);

        private readonly ScratchDirectory _dataFolder = new("medit-filtered-world-");
        private readonly OpenedIndex _index;

        internal string WorldspaceFormKey { get; }
        internal string ExteriorCellFormKey { get; }
        internal string InteriorCellFormKey { get; }

        internal FilteredWorld()
        {
            var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
            mod.Npcs.AddNew("FilterNpc");

            var wrld = mod.Worldspaces.AddNew("FilterWorld");
            var exterior = new Cell(mod) { EditorID = "FilterExterior", Grid = new CellGrid { Point = new P2Int(1, 1) } };
            exterior.Persistent.Add(new PlacedObject(mod) { EditorID = "FilterRef" });
            var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
            subBlock.Items.Add(exterior);
            var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
            block.Items.Add(subBlock);
            wrld.SubCells.Add(block);

            var interior = new Cell(mod) { EditorID = "FilterInterior" };
            mod.Cells.Records.Add(InteriorBlock(0, interior));
            mod.Cells.Records.Add(InteriorBlock(1, new Cell(mod) { EditorID = "OtherInterior" }));

            WorldspaceFormKey = wrld.FormKey.ToString();
            ExteriorCellFormKey = exterior.FormKey.ToString();
            InteriorCellFormKey = interior.FormKey.ToString();

            var path = Path.Combine(_dataFolder, PluginName);
            mod.WriteToBinary(path);
            _index = Indexes.Reconciled(
                _dataFolder,
                [new LoadOrderEntry(PluginName, path, Plugin.Origin, Line: 0, Enabled: true, Winning: true)]);
        }

        private static CellBlock InteriorBlock(int number, Cell cell)
        {
            var subBlock = new CellSubBlock { BlockNumber = number };
            subBlock.Cells.Add(cell);
            var block = new CellBlock { BlockNumber = number };
            block.SubBlocks.Add(subBlock);
            return block;
        }

        internal void Filter(string sql) => _index.SetFilter(sql, "filter.sql");

        internal IReadOnlyList<WorldspaceSummary> Worldspaces() => _index.Queries.GetWorldspaces(Plugin).Value();

        internal IEnumerable<CellSummary> ExteriorCells()
        {
            var blocks = _index.Queries.GetWorldspaceBlocks(Plugin, WorldspaceFormKey).Value();
            return blocks.TopCells.Concat(blocks.Blocks.SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells));
        }

        internal IEnumerable<CellSummary> InteriorCells() =>
            _index.Queries.GetInteriorCells(Plugin).Value().SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells);

        internal IReadOnlyList<PluginRecordTypeCount> RecordTypes() => _index.Queries.GetPluginRecordTypes(Plugin).Value();

        public void Dispose()
        {
            _index.Dispose();
            _dataFolder.Dispose();
        }
    }
}

public sealed partial class WorkingTreeChangeMarkingTests
{
    [Fact]
    public void AnActiveFilter_NarrowsTheListingToTheFormKeysItNames()
    {
        using var index = Indexes.Reconciled(_fixture);
        var filterNarrowingToKeepMesTwoOverrideRowsOfTheFixturesThree = $"SELECT '{_keptNpc}' AS form_key";
        index.SetFilter(filterNarrowingToKeepMesTwoOverrideRowsOfTheFixturesThree, "filter.sql");

        var listing = index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value();

        Assert.Equal(2, listing.Total);
        Assert.All(listing.Items, i => Assert.Equal(_keptNpc, i.FormKey));
    }
}
