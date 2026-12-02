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

public sealed class FilterHierarchyTests
{
    private static readonly PluginAddress Rooms = new("Rooms.esp", "RoomsMod");

    private static ScatteredFixtureData RoomsAndDialogue() =>
        new PluginFixtureBuilder("filter-hierarchy-rooms")
            .WithPlugin(Rooms.Name, mod =>
            {
                var zuluRoom = new Cell(mod) { EditorID = "ZuluRoom" };
                zuluRoom.Temporary.Add(new PlacedObject(mod) { EditorID = "ZuluRef" });
                zuluRoom.Temporary.Add(new PlacedObject(mod) { EditorID = "AlphaRef" });
                mod.AddInteriorCells(zuluRoom, new Cell(mod) { EditorID = "AlphaRoom" });

                var topic = new DialogTopic(mod) { EditorID = "RoomsTopic" };
                topic.Responses.Add(new DialogResponses(mod) { EditorID = "RoomsResponse" });
                var quest = new Quest(mod) { EditorID = "RoomsQuest" };
                quest.DialogTopics.Add(topic);
                mod.Quests.Add(quest);
            }, origin: Rooms.Origin)
            .BuildScattered();

    private static void Filter(OpenedIndex index, string editorId) =>
        index.SetFilter($"SELECT form_key FROM records WHERE editor_id = '{editorId}'", "held.sql");

    private static List<string?> RoomNames(OpenedIndex index, PluginAddress plugin) =>
        [.. index.Queries.GetInteriorCells(plugin).Value()
            .SelectMany(block => block.SubBlocks)
            .SelectMany(subBlock => subBlock.Cells)
            .Select(cell => cell.EditorId)];

    private static ScatteredFixtureData TwoPluginsHoldingTheRoomBase(Action<Fallout4Mod, Fallout4Mod> second, PluginAddress secondPlugin) =>
        new PluginFixtureBuilder("filter-hierarchy-holders")
            .WithPlugin("Base.esm", mod =>
            {
                var room = new Cell(mod) { EditorID = "BaseRoom" };
                room.Temporary.Add(new PlacedObject(mod) { EditorID = "BaseRef" });
                mod.AddInteriorCells(room);
            }, origin: "BaseMod")
            .WithPlugin(secondPlugin.Name, (mod, masters) => second(mod, masters[0]), origin: secondPlugin.Origin)
            .BuildScattered();

    [Fact]
    public void AFilterMatchingAPlacedReference_ListsTheCellHoldingIt_AndOnlyTheMatchBeneathIt()
    {
        using var fixture = RoomsAndDialogue();
        using var index = Indexes.Reconciled(fixture);

        Filter(index, "ZuluRef");

        Assert.Equal(["Cell"], index.Queries.GetPluginRecordTypes(Rooms).Value().Select(t => t.DisplayName));
        Assert.Equal(["ZuluRoom"], RoomNames(index, Rooms));
        var room = index.Queries.GetInteriorCells(Rooms).Value()[0].SubBlocks[0].Cells[0];
        Assert.Equal(["ZuluRef"], index.Queries.GetCellChildRecords(Rooms, room.FormKey).Value().Temporary.Select(r => r.EditorId));
    }

    [Fact]
    public void AFilterMatchingAResponse_ListsTheQuestAndTopicAboveIt()
    {
        using var fixture = RoomsAndDialogue();
        using var index = Indexes.Reconciled(fixture);

        Filter(index, "RoomsResponse");

        Assert.Equal(["Quest"], index.Queries.GetPluginRecordTypes(Rooms).Value().Select(t => t.DisplayName));
        var quest = index.Queries.GetRecords(["qust"], Rooms, search: null, limit: 10, offset: 0).Value().Items.Single();
        Assert.Equal(["RoomsTopic"], index.Queries.GetContainerChildren(Rooms, quest.FormKey).Value().Select(c => c.EditorId));
    }

    [Fact]
    public void AFilter_KeepsOnlyThePluginsHoldingAMatch_NotThoseHoldingOnlyItsHolders()
    {
        using var fixture = TwoPluginsHoldingTheRoomBase((mod, baseMod) =>
        {
            var room = baseMod.Cells.Records[0].SubBlocks[0].Cells[0].DeepCopy();
            room.Temporary.Clear();
            room.Temporary.Add(new PlacedObject(mod) { EditorID = "DressingRef" });
            mod.AddInteriorCells(room);
        }, new PluginAddress("Dressing.esp", "DressingMod"));
        using var index = Indexes.Reconciled(fixture);

        Filter(index, "DressingRef");

        Assert.Equal(
            ["Dressing.esp"],
            index.Queries.GetPlugins().Value().Where(p => p.HasMatchingRecords).Select(p => p.Name));
    }

    [Fact]
    public void AFilter_ListsAHolderOnlyInThePluginWhoseCopyHoldsTheMatch()
    {
        using var fixture = TwoPluginsHoldingTheRoomBase((mod, baseMod) =>
        {
            var room = baseMod.Cells.Records[0].SubBlocks[0].Cells[0].DeepCopy();
            room.Temporary.Clear();
            room.WaterHeight = 10f;
            mod.AddInteriorCells(room);
        }, new PluginAddress("Lighting.esp", "LightingMod"));
        using var index = Indexes.Reconciled(fixture);

        Filter(index, "BaseRef");

        Assert.Equal(["BaseRoom"], RoomNames(index, new PluginAddress("Base.esm", "BaseMod")));
        Assert.Empty(RoomNames(index, new PluginAddress("Lighting.esp", "LightingMod")));
    }
}

public sealed class FilterTests : IClassFixture<SqlDoorFixture>
{
    private static readonly PluginAddress Plugin = new(TestPluginFixture.PluginName, PluginOrigin.DataDirectory);

    private readonly SqlDoorFixture _door;

    public FilterTests(SqlDoorFixture door)
    {
        _door = door;
        _door.Index.ClearFilter();
    }

    private static PagedResult<RecordSummary> NpcListing(OpenedIndex index) =>
        index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 100, offset: 0).Value();

    private static IEnumerable<PluginAddress> PluginsWithMatches(OpenedIndex index) =>
        index.Queries.GetPlugins().Value().Where(row => row.HasMatchingRecords).Select(row => row.KeyOf());

    [Theory]
    [InlineData("SELECT editor_id FROM \"NPC_\"", "Filter SQL must return a form_key")]
    [InlineData("NOT VALID SQL!!!", "syntax error")]
    [InlineData("SELECT form_key FROM \"NPC_\" WHERE CAST(editor_id AS INTEGER) = 1", "Conversion Error")]
    public void AFilterThatCannotRun_IsRefusedWithDuckDbsReason(string sql, string reasonStart)
    {
        var index = _door.Index;

        var refused = index.Queries.SetFilter(sql, "filter.sql");

        Assert.Equal(IndexRefusal.FilterRejected, refused?.Refusal);
        Assert.StartsWith(reasonStart, refused?.Message);
    }

    [Fact]
    public void ARefusedFilter_LeavesTheFilterInForceStanding()
    {
        var index = _door.Index;
        var firstFormKey = NpcListing(index).Items[0].FormKey;
        index.SetFilter($"SELECT '{firstFormKey}' AS form_key", "kept.sql");

        index.Queries.SetFilter("SELECT editor_id FROM \"NPC_\"", "refused.sql");

        Assert.Equal(("kept.sql", 1), (index.Queries.GetFilter().Value()?.Source, NpcListing(index).Total));
    }

    [Fact]
    public void AnActiveFilter_NarrowsTheListingToItsMatches_WhateverExtraColumnsItSelects()
    {
        var index = _door.Index;
        var all = NpcListing(index);
        Assert.Equal(TestPluginFixture.RecordCount, all.Total);

        var firstFormKey = all.Items[0].FormKey;
        index.SetFilter($"SELECT '{firstFormKey}' AS form_key, 'x' AS plugin", "filter.sql");

        var filtered = NpcListing(index);
        Assert.Equal(1, filtered.Total);
        Assert.Equal(firstFormKey, filtered.Items[0].FormKey);
    }

    [Fact]
    public void ClearingTheFilter_RestoresTheFullListing()
    {
        var index = _door.Index;
        var firstFormKey = NpcListing(index).Items[0].FormKey;

        index.SetFilter($"SELECT '{firstFormKey}' AS form_key", "filter.sql");
        index.ClearFilter();

        Assert.Equal(TestPluginFixture.RecordCount, NpcListing(index).Total);
        Assert.Contains(Plugin, PluginsWithMatches(index));
    }

    [Fact]
    public void ASearch_IsNotNarrowedByTheRecordFilter()
    {
        var index = _door.Index;
        index.SetFilter($"SELECT '{_door.Plugin.Npc1FormKey}' AS form_key", "filter.sql");

        var found = index.Queries.GetRecords(["npc_"], plugin: null, search: "TestNPC02", limit: 100, offset: 0).Value();

        Assert.Equal(["TestNPC02"], found.Items.Select(r => r.EditorId));
    }

    [Fact]
    public void AnActiveFilter_NarrowsAPluginsCountToItsMatches()
    {
        var index = _door.Index;
        var firstFormKey = NpcListing(index).Items[0].FormKey;

        index.SetFilter($"SELECT '{firstFormKey}' AS form_key", "filter.sql");

        Assert.Equal(1, index.CountOf(Plugin, "npc_"));
    }

    [Fact]
    public void NoMatchingRecords_FlagsNoPluginAsMatching_ButKeepsEveryPluginListed_ForTheTreeIsAlsoTheLoadOrder()
    {
        var index = _door.Index;
        index.SetFilter("SELECT 'NonExistentFormKey:000000' AS form_key", "filter.sql");

        Assert.Empty(PluginsWithMatches(index));
        Assert.Contains(index.Queries.GetPlugins().Value(), row => row.KeyOf() == Plugin);
    }
}

[Collection(TestPluginFixtureCollection.Name)]
public sealed class FilterScopeTests(TestPluginFixture fixture)
{
    private readonly TestPluginFixture _fixture = fixture;

    public static TheoryData<string, Func<TestPluginFixture, string, LoadOrderSnapshot[]>> ArrivalsOutsideTheFiltersScope => new()
    {
        {
            "another instance",
            (fixture, elsewhere) => [SnapshotPlugins.Snapshot(fixture.DataFolder, elsewhere, GameRelease.Fallout4, fixture.Plugins)]
        },
        {
            "another game release, then this one again",
            (fixture, _) =>
            [
                SnapshotPlugins.Snapshot(fixture.DataFolder, null, GameRelease.SkyrimSE, fixture.Plugins),
                SnapshotPlugins.Snapshot(fixture.DataFolder, null, GameRelease.Fallout4, fixture.Plugins),
            ]
        },
        {
            "another data folder",
            (_, elsewhere) => [SnapshotPlugins.Snapshot(elsewhere, null, GameRelease.Fallout4, [])]
        },
    };

    [Theory]
    [MemberData(nameof(ArrivalsOutsideTheFiltersScope))]
    public void ASnapshotOutsideTheFiltersScope_DropsTheFilter(string _, Func<TestPluginFixture, string, LoadOrderSnapshot[]> arrivals)
    {
        using var elsewhere = new ScratchDirectory("medit-filter-elsewhere-");
        using var index = Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins);
        index.SetFilter("SELECT form_key FROM \"NPC_\"", "filter.sql");

        ReceiveInTurn(index, arrivals(_fixture, elsewhere));

        Assert.Null(index.Queries.GetFilter().Value());
    }

    [Theory]
    [InlineData("NotMatchingYet", "NowMatches", "NowMatches", 0, 1)]
    [InlineData("StillMatches", "StillMatches", "NoLongerMatches", 1, 0)]
    public void ABinaryChangeToARecord_ReappliesTheFilterToIt(
        string editorIdBefore, string editorIdTheFilterMatches, string editorIdAfter, int listedBefore, int listedAfter)
    {
        FormKey npcKey = default;
        using var data = new PluginFixtureBuilder("reindex-filter-reapplied")
            .WithPlugin("Plugin.esp", mod => npcKey = mod.Npcs.AddNew(editorIdBefore).FormKey)
            .Build();
        using var index = Indexes.Reconciled(data);
        index.SetFilter($"SELECT form_key FROM npc_ WHERE editor_id = '{editorIdTheFilterMatches}'", "filter.sql");
        Assert.Equal(listedBefore, NpcsListed(index).Total);

        RenameNpcOnDisk(data, "Plugin.esp", npcKey, editorIdAfter);
        index.NextCheck();

        var listed = NpcsListed(index);
        Assert.Equal(listedAfter, listed.Total);
        Assert.Equal(Enumerable.Repeat(npcKey.ToString(), listedAfter), listed.Items.Select(row => row.FormKey));
    }

    [Fact]
    public void AFilterThatFaultsOnReapply_IsCleared_NamesItsSourceAndReason_AndShowsEveryRecord()
    {
        var holder = new LoadOrderHolder();
        FormKey npcKey = default;
        var data = new PluginFixtureBuilder("reindex-filter-fault")
            .WithPlugin("Plugin.esp", mod =>
            {
                npcKey = mod.Npcs.AddNew("7").FormKey;
                mod.Npcs.AddNew("8");
            })
            .Build();
        using (data)
        {
            var notifications = new InMemoryNotificationPublisher();
            using var index = Indexes.Open(holder, notifications: notifications);

            index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4);
            index.SetFilter("SELECT form_key FROM npc_ WHERE CAST(editor_id AS INTEGER) = 7", "filter.sql");

            RenameNpcOnDisk(data, "Plugin.esp", npcKey, "NotANumber");

            index.NextCheck();

            Assert.Contains(
                index.ListedIn(new PluginAddress("Plugin.esp", PluginOrigin.DataDirectory)),
                row => row.EditorId == "NotANumber");
            Assert.Null(index.Queries.GetFilter().Value());
            Assert.NotEmpty(notifications.Notifications.OfType<RecordIndexChangedNotification>());
            var cleared = Assert.IsType<FilterCleared>(index.Queries.GetFilterCleared());
            Assert.Equal("filter.sql", cleared.Source);
            Assert.Contains("NotANumber", cleared.Reason, StringComparison.Ordinal);
            var listing = NpcsListed(index);
            Assert.Equal(2, listing.Total);

            index.SetFilter("SELECT form_key FROM npc_", "another.sql");
            Assert.Null(index.Queries.GetFilterCleared());
        }
    }

    private static void RenameNpcOnDisk(PluginFixtureData data, string pluginName, FormKey npcKey, string editorId)
    {
        var pluginPath = Path.Combine(data.DataFolder, pluginName);
        var onDisk = Fallout4Mod.CreateFromBinary(
            new ModPath(ModKey.FromFileName(pluginName), pluginPath), Fallout4Release.Fallout4);
        onDisk.Npcs.First(n => n.FormKey == npcKey).EditorID = editorId;
        onDisk.WriteToBinary(pluginPath);
    }

    private static void ReceiveInTurn(OpenedIndex index, LoadOrderSnapshot[] snapshots)
    {
        foreach (var snapshot in snapshots) index.Receive(index.Holder, snapshot);
    }

    private static PagedResult<RecordSummary> NpcsListed(OpenedIndex index) =>
        index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value();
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

public sealed class FilterOutOfMemoryTests : OneNpcPlugin
{
    [Fact]
    public void AFilterWhoseMatchesDuckDbRunsOutOfMemoryFor_IsRefusedSayingSo()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);
        IndexFiles.Checkpointed(_fixture.InstanceRoot);
        IndexFiles.Execute(_fixture.InstanceRoot, "SET GLOBAL memory_limit = '1MB'");

        var refused = index.Queries.SetFilter(MoreThanAMegabyte, "filter.sql");

        Assert.Equal(IndexRefusal.OutOfMemory, refused?.Refusal);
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

public sealed class FilterNarrowingTests : KeptNpcInABaseAndItsWinner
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
