using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;
using static MEditService.RecordIndex.Tests.TestSupport.AlphaAndBetaOverridingIt;

namespace MEditService.RecordIndex.Tests;

public sealed class AbandonedSelectTests : AbandonedRead
{
    internal const string ForeverSelect = "SELECT max(hash(a.range + b.range)) AS v FROM range(1000000) a, range(1000000) b";
    private static readonly TimeSpan WellBeforeTheSelectCouldEnd = TimeSpan.FromSeconds(20);

    [Fact]
    public async Task ASelectWhoseCallerLeftWhileItRuns_Stops()
    {
        using var index = Index();
        IndexFiles.LogQueries(_fixture.InstanceRoot);
        using var left = new CancellationTokenSource();
        var read = Task.Run(() => index.Queries.SelectRows(ForeverSelect, null, left.Token));
        Waits.Reached(() => IndexFiles.Started(_fixture.InstanceRoot, ForeverSelect), "the select running");

        await left.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => read.WaitAsync(WellBeforeTheSelectCouldEnd));
    }

    [Fact]
    public async Task ARowsStreamWhoseCallerLeft_StopsAtItsNextRow()
    {
        using var index = Index();
        using var left = new CancellationTokenSource();
        using var rows = index.Queries.SelectRows("SELECT n FROM range(10000000) t(n)", null, left.Token).Value();
        using var taken = rows.Rows().GetEnumerator();
        Assert.True(taken.MoveNext());

        await left.CancelAsync();

        Assert.Throws<OperationCanceledException>(() => taken.MoveNext());
    }
}

public sealed class CommitLandingTests : IDisposable
{
    private const string Master = "Master.esm";
    private const string Later = "Later.esp";
    private const string Checkpointed = "Checkpointed the record index";

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("commit-landing")
        .WithPlugin(Master).WithPlugin(Later).Build();

    public void Dispose() => _fixture.Dispose();

    private static IEnumerable<PluginDocument> Items(string plugin) => Enumerable.Range(0, 20).Select(i =>
    {
        var formKey = $"{0x800 + i:X6}:{plugin}";
        return new PluginDocument("misc", formKey, $$"""{"FormKey": "{{formKey}}", "EditorID": "Item{{i}}", "Name": "x"}""");
    });

    private static bool Logged(List<LogEntry> log, string start)
    {
        lock (log) return log.Exists(e => e.Message.StartsWith(start, StringComparison.Ordinal));
    }

    [Fact]
    public async Task ACommitWhileAReadIsOpen_ReturnsWithoutACheckpoint_AndTheReadsEndPaysIt()
    {
        var log = new List<LogEntry>();
        using var loggers = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider(log)));
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, new MadeUpAdapter((Master, () => Items(Master)), (Later, () => Items(Later))), loggerFactory: loggers);
        index.Reconcile(holder, _fixture.DataFolder, [_fixture.Plugins[0]], GameRelease.Fallout4, _fixture.InstanceRoot);
        Waits.Reached(() => Logged(log, Checkpointed), "the first load's checkpoint");
        Waits.Reached(() => QuietLogs.IsQuiet(log), "the first load's checkpoints");
        lock (log) log.Clear();
        IndexFiles.LogQueries(_fixture.InstanceRoot);
        using var left = new CancellationTokenSource();
        var slow = Task.Run(() => index.Queries.SelectRows(AbandonedSelectTests.ForeverSelect, null, left.Token));
        InFlight();

        await Task.Run(() => index.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot))
            .WaitAsync(TimeSpan.FromSeconds(30));

        Assert.False(Logged(log, Checkpointed));
        await left.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => slow);
        Waits.Reached(() => Logged(log, Checkpointed), "the checkpoint after the read ended");
    }

    [Fact]
    public async Task AFatalCheckpoint_ReopensTheStore_WithNoReadToMeetIt()
    {
        var notifications = new InMemoryNotificationPublisher();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, new MadeUpAdapter((Master, () => Items(Master)), (Later, () => Items(Later))), notifications: notifications);
        index.Reconcile(holder, _fixture.DataFolder, [_fixture.Plugins[0]], GameRelease.Fallout4, _fixture.InstanceRoot);
        IndexFiles.LogQueries(_fixture.InstanceRoot);
        using var left = new CancellationTokenSource();
        var slow = Task.Run(() => index.Queries.SelectRows(AbandonedSelectTests.ForeverSelect, null, left.Token));
        InFlight();
        index.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
        IndexFiles.Execute(_fixture.InstanceRoot, "SET GLOBAL debug_checkpoint_abort = 'before_header'");
        var before = notifications.Notifications.Count;

        await left.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => slow);

        Waits.Reached(
            () => notifications.Since(before).OfType<LoadOrderStatusNotification>().Any(n => n.Status.State == LoadOrderState.Reconciling),
            "the store reopening", TimeSpan.FromSeconds(30));
        Waits.Reached(() => index.Status.State == LoadOrderState.Ready && index.Queries.GetPlugins().Holds(out _, out _), "the reopened index");
    }

    private void InFlight() =>
        Waits.Reached(() => IndexFiles.Started(_fixture.InstanceRoot, "hash(a.range + b.range)"), "the slow read open");
}

[Collection(CutDownPluginCollection.Name)]
public sealed class GeneratedViewTests(CutDownPluginFixture fixture)
{
    private static IReadOnlyDictionary<string, RecordTableSchema> Schemas =>
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    private JsonElement[] Selected(string sql) => fixture.Index.Queries.Selected(sql);

    private int Matching(string sql) => Selected(sql).Length;

    private string[] ViewColumnTypes(string table, string column) =>
        [.. Selected($"SELECT data_type FROM view_columns WHERE view_name = '{table}' AND column_name = '{column}'")
            .Select(row => row.GetProperty("data_type").GetString().Require())];

    [Theory]
    [InlineData("npc_", "AggroRadiusBehaviorEnabled", "BOOLEAN")]
    [InlineData("npc_", "XpValueOffset", "BIGINT")]
    [InlineData("imad", "Unknown", "BIGINT")]
    [InlineData("npc_", "HeightMin", "FLOAT")]
    [InlineData("npc_", "Aggression", "VARCHAR")]
    [InlineData("npc_", "Flags", "VARCHAR")]
    [InlineData("npc_", "Race", "VARCHAR")]
    [InlineData("ligh", "Color", "VARCHAR")]
    [InlineData("header", "Author", "VARCHAR")]
    [InlineData("weap", "VersionControl", "BIGINT")]
    [InlineData("glob", "OutputChar", "BOOLEAN")]
    public void AViewColumn_HasTheSqlTypeOfItsLeaf(string table, string column, string expected)
    {
        Assert.Equal([expected], ViewColumnTypes(table, column));
    }

    [Fact]
    public void EveryRecordType_HasAView()
    {
        var views = Selected("SELECT DISTINCT view_name FROM view_columns")
            .Select(row => row.GetProperty("view_name").GetString()).ToHashSet();

        Assert.NotEmpty(Schemas);
        Assert.Empty(Schemas.Keys.Except(views));
    }

    [Fact]
    public void TranslatedStrings_ReadTheirValue_NotTheEnvelope()
    {
        Assert.True(Matching("SELECT form_key FROM \"acti\" WHERE \"Name\" IS NOT NULL") > 0,
            "Positive control: some acti record must carry a Name.");

        Assert.Equal(0, Matching("SELECT form_key FROM \"acti\" WHERE \"Name\" LIKE '%TargetLanguage%'"));
    }

    [Fact]
    public void FlagsEnums_ReadAsJoinedNames_SoAFilterCanMatchOneWithLike()
    {
        var flagName = Selected("SELECT form_key FROM cell")
            .Select(row => fixture.Index.CopyIn(row.GetProperty("form_key").GetString().Require(), CutDownPluginFixture.Plugin)?.Fields.FirstOrDefault(f => f.Metadata.Name == "Flags")?.Value)
            .OfType<JsonElement>()
            .Where(value => value.ValueKind == JsonValueKind.Array && value.GetArrayLength() > 0)
            .Select(value => value[0].GetString())
            .First(name => !string.IsNullOrEmpty(name));

        Assert.True(Matching($"SELECT form_key FROM \"cell\" WHERE \"Flags\" LIKE '%{flagName}%'") > 0,
            $"A flag name must be matchable with LIKE — that is the capability this rendering exists to keep, and '{flagName}' is a name the fixture carries.");

        Assert.Equal(0, Matching("SELECT form_key FROM \"cell\" WHERE \"Flags\" LIKE '%[%' OR \"Flags\" LIKE '%\"%'"));
    }

    [Theory]
    [InlineData("npc_", "Factions")]
    [InlineData("npc_", "Weight")]
    public void AnArrayOrStructMember_HasNoViewColumn(string table, string column)
    {
        Assert.Empty(ViewColumnTypes(table, column));
    }
}

public sealed class OtherCaseSqlDoorTests : CasedPlugin
{
    [Fact]
    public void ASqlDoorFilterOnALinkUnderAnotherCase_MatchesTheLinkingRecord()
    {
        Assert.Equal(1, _index.Matching($"SELECT form_key FROM npc_ WHERE \"Race\" = '{UnderAnotherCase("CasedRace")}'"));
    }
}

public sealed class MasterNamedInAnotherCaseTests : IDisposable
{
    private static readonly FormKey MasterRace = new(ModKey.FromFileName("Master.esm"), 0x800);
    private static readonly uint[] HolderAndHeld = [0x801, 0x802, 0x803, 0x804];

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("master-named-in-another-case")
        .WithPlugin("Master.esm", mod => AddRecords(mod, MasterRace.ModKey))
        .WithPlugin("Override.esp", mod => mod.Npcs.AddNew("OverrideNpc").Race.SetTo(AddRecords(mod, ModKey.FromFileName("MASTER.ESM"))))
        .Build();

    private static FormKey AddRecords(Fallout4Mod mod, ModKey master)
    {
        var release = Fallout4Release.Fallout4;
        var race = new FormKey(master, MasterRace.ID);
        mod.Races.Add(new Race(race, release) { EditorID = "MasterRace" });
        var quest = new Quest(new FormKey(master, HolderAndHeld[0]), release) { EditorID = "MasterQuest" };
        quest.DialogTopics.Add(new DialogTopic(new FormKey(master, HolderAndHeld[1]), release) { EditorID = "MasterTopic" });
        mod.Quests.Add(quest);
        var worldspace = new Worldspace(new FormKey(master, HolderAndHeld[2]), release) { EditorID = "MasterWorld" };
        var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
        subBlock.Items.Add(new Cell(new FormKey(master, HolderAndHeld[3]), release) { EditorID = "MasterCell", Grid = new CellGrid { Point = new P2Int(1, 1) } });
        var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
        block.Items.Add(subBlock);
        worldspace.SubCells.Add(block);
        mod.Worldspaces.Add(worldspace);
        return race;
    }

    private readonly OpenedIndex _index;

    public MasterNamedInAnotherCaseTests() => _index = Indexes.Reconciled(_fixture);

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    [Theory]
    [InlineData("SELECT form_key FROM records WHERE editor_id = 'MasterRace'", 2)]
    [InlineData("SELECT form_key FROM race", 2)]
    [InlineData("SELECT target_form_key FROM form_references WHERE source_plugin = 'Override.esp'", 1)]
    [InlineData("SELECT \"Race\" FROM npc_", 1)]
    public void AFormKeyNamingAPluginInAnotherCase_IsSpelledAsTheLoadOrderSpellsThePlugin(string sql, int copies)
    {
        Assert.Equal(
            Enumerable.Repeat(MasterRace.ToString(), copies),
            _index.Queries.Selected(sql).Select(row => row.EnumerateObject().Single().Value.GetString()));
    }

    [Fact]
    public void WhatAnOverrideHolds_IsSpelledAsTheLoadOrderSpellsItsMaster()
    {
        Assert.Equal(
            HolderAndHeld.Select(id => new FormKey(MasterRace.ModKey, id).ToString()),
            _index.Queries.Selected("SELECT DISTINCT unnest([parent, child]) AS held FROM holdings WHERE plugin = 'Override.esp' ORDER BY held")
                .Select(row => row.GetProperty("held").GetString()));
    }
}

public sealed class MasterArrivingAfterItsOverrideTests : IDisposable
{
    private static readonly FormKey MasterRace = new(ModKey.FromFileName("Master.esm"), 0x800);

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("master-arriving-after-its-override")
        .WithPlugin("Master.esm", mod => mod.Races.Add(new Race(MasterRace, Fallout4Release.Fallout4) { EditorID = "MasterRace" }))
        .WithPlugin("Override.esp", mod => mod.Races.Add(
            new Race(new FormKey(ModKey.FromFileName("MASTER.ESM"), MasterRace.ID), Fallout4Release.Fallout4) { EditorID = "MasterRace" }))
        .Build();

    public void Dispose() => _fixture.Dispose();

    private IReadOnlyList<LoadOrderEntry> OverrideAlone => [.. _fixture.Plugins.Where(plugin => plugin.Name == "Override.esp")];

    private static IEnumerable<string?> RaceKeys(OpenedIndex index) =>
        index.Queries.Selected("SELECT form_key FROM race").Select(row => row.GetProperty("form_key").GetString());

    [Fact]
    public void AMasterArrivingAfterItsOverride_RespellsTheOverride()
    {
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, _fixture.DataFolder, OverrideAlone, GameRelease.Fallout4);

        index.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4);

        Assert.Equal([MasterRace.ToString(), MasterRace.ToString()], RaceKeys(index));
    }

    [Fact]
    public void AMasterArrivingWhileTheIndexWasClosed_RespellsTheOverride()
    {
        var closed = new LoadOrderHolder();
        using (var before = Indexes.Open(closed)) before.Reconcile(closed, _fixture.DataFolder, OverrideAlone, GameRelease.Fallout4, _fixture.InstanceRoot);
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);

        index.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

        Assert.Equal([MasterRace.ToString(), MasterRace.ToString()], RaceKeys(index));
    }
}

public sealed class ReadDuringAWriteTests : IDisposable
{
    private const string Written = "B.esp";
    private static readonly TimeSpan Generous = TimeSpan.FromSeconds(10);

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("read-during-a-write")
        .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
        .WithPlugin(Written, mod => mod.Npcs.AddNew("FromB"))
        .Build();

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public async Task ASelect_AnswersWhileAWriteHoldsTheRecordIndex()
    {
        using var adapter = new GatedPluginAdapter();
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, adapter);
        var written = _fixture.Plugins.Single(plugin => plugin.Name == Written);
        adapter.ParkNextOpenOf(Written);
        PluginBinaries.Touch(written.Path);
        index.SignalChange([written.Key]);
        await adapter.WaitUntilParkedAsync();

        try
        {
            var selected = await Task.Run(() => index.Queries.Selected("SELECT editor_id FROM npc_ WHERE editor_id = 'FromA'")).WaitAsync(Generous);
            Assert.Single(selected);
        }
        finally
        {
            adapter.Release();
        }
    }
}

public sealed class SelectOutOfMemoryTests : OneNpcPlugin
{
    [Fact]
    public void ASelectDuckDbRunsOutOfMemoryFor_IsRefusedSayingSo_AndHowToSelectBodies_NotAnsweredAsBadSql()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);
        IndexFiles.Checkpointed(_fixture.InstanceRoot);
        IndexFiles.Execute(_fixture.InstanceRoot, "SET GLOBAL memory_limit = '1MB'");

        var refused = index.Queries.SelectRows(MoreThanAMegabyte).Refused();

        Assert.Equal(IndexRefusal.OutOfMemory, refused.Refusal);
        Assert.EndsWith(" A sort or a join that carries body holds all of it in memory: find the keys on narrow columns, then select body for those keys.", refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ASelectThatRunsOutOfMemoryBeforeItsFirstRow_IsRefusedSayingHowToSelectBodies()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);
        Waits.Reached(() => index.Status is { State: LoadOrderState.Ready, Validating: false }, "the index at rest");
        index.Settled();
        IndexFiles.Checkpointed(_fixture.InstanceRoot);
        using var fullPool = new FilledMemory(IndexFiles.In(_fixture.InstanceRoot));

        var refused = index.Queries.SelectRows("SELECT 1 AS form_key").Refused();

        Assert.Equal(IndexRefusal.OutOfMemory, refused.Refusal);
        Assert.EndsWith(" A sort or a join that carries body holds all of it in memory: find the keys on narrow columns, then select body for those keys.", refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ASelectRefusedForMemory_IsFollowedByASelectThatAnswers_AndByACheckpoint()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);
        IndexFiles.Checkpointed(_fixture.InstanceRoot);
        IndexFiles.Execute(_fixture.InstanceRoot, "SET GLOBAL memory_limit = '1MB'");
        Assert.Equal(IndexRefusal.OutOfMemory, index.Queries.SelectRows(MoreThanAMegabyte).Refused().Refusal);
        IndexFiles.Execute(_fixture.InstanceRoot, "SET GLOBAL memory_limit = '1GB'");

        using var answered = index.Queries.SelectRows("SELECT 1 AS form_key").Value();

        Assert.Single(answered.Rows());
        IndexFiles.Checkpointed(_fixture.InstanceRoot);
    }
}

public sealed class RecordTypeViewsTests
{
    private static readonly PluginAddress Plugin = new("Lazy.esp", PluginOrigin.DataDirectory);
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan CreationHeldAtMost = TimeSpan.FromMinutes(1);

    [Fact]
    public void EveryTypedRead_AnswersBeforeAnyFilter_AndAFilterNamingARecordTypeStillNarrows()
    {
        FormKey npcKey = default;
        using var fixture = new PluginFixtureBuilder("lazy-views")
            .WithPlugin(Plugin.Name, mod => npcKey = mod.Npcs.AddNew("LazyNpc").FormKey)
            .Build();
        using var index = Indexes.Reconciled(fixture);
        var npc = npcKey.ToString();
        IReadOnlyList<RecordSummary> Listed() =>
            index.Queries.GetRecords(types: null, Plugin, search: null, limit: 10, offset: 0).Value().Items;

        Assert.Equal("LazyNpc", (index.Queries.GetWinner(npc).Value()
            ?? throw new InvalidOperationException($"Expected a document for '{npc}'.")).EditorId);
        Assert.Equal("LazyNpc", index.DocumentOf(npc, Plugin).EditorId);
        Assert.Contains(Listed(), i => i.FormKey == npc);
        Assert.Equal("npc_", index.ResolutionOf(npc, Plugin, npc).RecordType);
        Assert.Contains(index.Queries.GetPluginRecordTypes(Plugin).Value(), c => c.Type == "npc_" && c.Count == 1);

        index.SetFilter("SELECT form_key FROM npc_ WHERE editor_id = 'LazyNpc'", "filter.sql");

        Assert.Contains(Listed(), i => i.FormKey == npc);
        index.SetFilter("SELECT form_key FROM npc_ WHERE editor_id = 'NobodyHere'", "filter.sql");
        Assert.Empty(Listed());
    }

    [Fact]
    public async Task ASelectWaitingWhileAnotherCreatesTheViews_StopsAtItsCancellation()
    {
        using var creation = new FirstSelectParkedCreatingTheViews("lazy-views-cancelled");
        await creation.Parked();
        using var cancel = new CancellationTokenSource();
        var waiting = await creation.SecondSelectSeenWaiting(cancel.Token);

        await cancel.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting.WaitAsync(Patience));
        creation.Release();
        (await creation.Creating).Value().Dispose();
    }

    [Fact]
    public async Task ASelectWaitingWhileAnotherCreatesTheViews_IsNotReadyWhenTheIndexCloses()
    {
        using var creation = new FirstSelectParkedCreatingTheViews("lazy-views-closed");
        await creation.Parked();
        var waiting = await creation.SecondSelectSeenWaiting(CancellationToken.None);

        var closing = Task.Run(creation.Index.Dispose);

        Assert.Equal(IndexRefusal.IndexNotReady, (await waiting.WaitAsync(Patience)).Refused().Refusal);
        creation.Release();
        await closing.WaitAsync(Patience);
    }

    private sealed class FirstSelectParkedCreatingTheViews : IDisposable
    {
        private readonly SemaphoreSlim _parked = new(0);
        private readonly SemaphoreSlim _released = new(0);
        private readonly ILoggerFactory _loggers;
        private readonly PluginFixtureData _fixture;

        public FirstSelectParkedCreatingTheViews(string name)
        {
            _loggers = LoggerFactory.Create(builder => builder.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider([], entry =>
            {
                if (!entry.Message.StartsWith("Created the record type views", StringComparison.Ordinal)) return;
                _parked.Release();
                Waits.Signalled(_released.Wait, "the release of the views' creation", CreationHeldAtMost);
            })));
            _fixture = new PluginFixtureBuilder(name).WithPlugin(Plugin.Name, mod => mod.Npcs.AddNew("LazyNpc")).Build();
            Index = Indexes.Reconciled(_fixture, loggerFactory: _loggers);
            Creating = Task.Run(() => Index.Queries.SelectRows("SELECT 1", null, CancellationToken.None));
        }

        public OpenedIndex Index { get; }

        public Task<Answer<SelectedRows, IndexRefused>> Creating { get; }

        public async Task Parked() => Assert.True(await _parked.WaitAsync(Patience), "the first SELECT creating the views");

        public async Task<Task<Answer<SelectedRows, IndexRefused>>> SecondSelectSeenWaiting(CancellationToken cancel)
        {
            var waiting = Task.Run(() => Index.Queries.SelectRows("SELECT 1", null, cancel));
            await Task.Delay(TimeSpan.FromMilliseconds(100), CancellationToken.None);
            Assert.False(waiting.IsCompleted, "The second SELECT answered while the first was creating the views.");
            return waiting;
        }

        public void Release() => _released.Release();

        public void Dispose()
        {
            Release();
            Index.Dispose();
            _fixture.Dispose();
            _loggers.Dispose();
            _parked.Dispose();
            _released.Dispose();
        }
    }
}

public sealed class InactivePluginSqlDoorTests
{
    private static readonly string[] HoldingBetaInEachRelationAndARecordTypesView =
    [
        $"EXISTS (SELECT 1 FROM records WHERE plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM form_lookup WHERE plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM form_references WHERE source_plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM holdings WHERE plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM document_names WHERE plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM cell_location WHERE plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM npc_ WHERE plugin = '{BetaKey.Name}')",
    ];

    [Fact]
    public void APluginThatIsNotActive_IsInNoRelationTheSqlDoorReads()
    {
        using var fx = Build("registration-inactive-door");
        Assert.True(fx.Index.Matching($"SELECT form_key FROM records WHERE {string.Join(" AND ", HoldingBetaInEachRelationAndARecordTypesView)}") > 0);

        fx.Reconcile(fx.WithBetaDisabled);

        Assert.Equal(0, fx.Index.Matching($"SELECT form_key FROM records WHERE {string.Join(" OR ", HoldingBetaInEachRelationAndARecordTypesView)}"));
    }

    [Fact]
    public void ASelect_ReadsADisabledPluginsRecords_EachSayingItsPluginIsNotActive()
    {
        using var fx = Build("registration-select-inactive");
        fx.Reconcile(fx.WithBetaDisabled);

        var rows = fx.Index.Queries.Selected(
            $"SELECT plugin, is_active FROM npc_ WHERE form_key = '{fx.BetaNpcFk}'");

        var row = Assert.Single(rows);
        Assert.Equal(BetaKey.Name, row.GetProperty("plugin").GetString());
        Assert.False(row.GetProperty("is_active").GetBoolean());
        Assert.True(fx.Index.Queries.Selected(
            $"SELECT is_active FROM records WHERE form_key = '{fx.SharedNpcFk}' AND plugin = '{AlphaKey.Name}'").Single()
            .GetProperty("is_active").GetBoolean());
    }

    [Fact]
    public void AFilter_AfterASelect_StillSeesOnlyTheActivePlugins()
    {
        using var fx = Build("registration-select-then-filter");
        fx.Reconcile(fx.WithBetaDisabled);
        fx.Index.Queries.Selected("SELECT form_key FROM records");

        Assert.Equal(0, fx.Index.Matching($"SELECT form_key FROM records WHERE plugin = '{BetaKey.Name}'"));
    }
}

public sealed class BuildSelectTests
{
    private static readonly PluginAddress[] AlphaThenBeta = [AlphaKey, BetaKey];
    private static readonly PluginAddress[] BetaThenAlpha = [BetaKey, AlphaKey];
    private static readonly PluginAddress[] AlphaAlone = [AlphaKey];

    public static TheoryData<PluginAddress[], string, bool, int?, bool> CopiesInABuild => new()
    {
        { AlphaThenBeta, BetaKey.Name, true, 1, true },
        { AlphaThenBeta, AlphaKey.Name, true, 0, false },
        { BetaThenAlpha, AlphaKey.Name, true, 1, true },
        { AlphaAlone, BetaKey.Name, false, null, false },
        { AlphaAlone, AlphaKey.Name, true, 0, true },
    };

    [Theory]
    [MemberData(nameof(CopiesInABuild))]
    public void ASelectInABuild_ReadsEachCopyActive_AtItsPlace_AndTheWinner_AsTheBuildsActivePluginsHaveThem_NotTheLoadOrdersWhichDisablesBeta(
        PluginAddress[] active, string plugin, bool isActive, int? loadOrderIndex, bool isWinner)
    {
        using var fx = Build("build-select");
        fx.Reconcile(fx.WithBetaDisabled);

        var row = fx.Index.Queries.Selected(
            $"SELECT is_active, load_order_idx, is_winner FROM npc_ WHERE form_key = '{fx.SharedNpcFk}' AND plugin = '{plugin}'", active).Single();

        Assert.Equal(
            (isActive, loadOrderIndex, isWinner),
            (row.GetProperty("is_active").GetBoolean(),
                row.GetProperty("load_order_idx").Deserialize<int?>(),
                row.GetProperty("is_winner").GetBoolean()));
    }

    public static TheoryData<PluginAddress[], string, bool> WinnersInABuildOfTheLoadOrdersPlugins => new()
    {
        { BetaThenAlpha, AlphaKey.Name, true },
        { BetaThenAlpha, BetaKey.Name, false },
        { AlphaAlone, AlphaKey.Name, true },
    };

    [Theory]
    [MemberData(nameof(WinnersInABuildOfTheLoadOrdersPlugins))]
    public void ASelectInABuild_ThatReordersOrDropsTheLoadOrdersActivePlugins_ReadsTheWinnerAsTheBuildHasIt(
        PluginAddress[] active, string plugin, bool isWinner)
    {
        using var fx = Build("build-select-reordered");

        var row = fx.Index.Queries.Selected(
            $"SELECT is_winner FROM npc_ WHERE form_key = '{fx.SharedNpcFk}' AND plugin = '{plugin}'", active).Single();

        Assert.Equal(isWinner, row.GetProperty("is_winner").GetBoolean());
    }

    [Fact]
    public void ASelectInABuild_ListsTheColumnsOfEachView()
    {
        using var fx = Build("build-select-columns");

        var columns = fx.Index.Queries.Selected("SELECT view_name, column_name FROM view_columns", AlphaThenBeta)
            .Select(row => (row.GetProperty("view_name").GetString(), row.GetProperty("column_name").GetString()));

        Assert.Contains(("npc_", "is_active"), columns);
    }

    [Fact]
    public void ASelectAfterASelectInABuild_ReadsTheLoadOrdersActivePlugins()
    {
        using var fx = Build("build-select-then-select");
        fx.Reconcile(fx.WithBetaDisabled);
        fx.Index.Queries.Selected("SELECT form_key FROM records", AlphaThenBeta);

        var beta = fx.Index.Queries.Selected($"SELECT is_active, is_winner FROM records WHERE form_key = '{fx.SharedNpcFk}' AND plugin = '{BetaKey.Name}'").Single();

        Assert.Equal((false, false), (beta.GetProperty("is_active").GetBoolean(), beta.GetProperty("is_winner").GetBoolean()));
    }
}

public sealed class HeaderRowMastersTests : IDisposable
{
    private const string Source = "Masters.esp";
    private const string ZetaThenAlpha = """[{"Master":"Zeta.esm","FileSize":0},{"Master":"Alpha.esm","FileSize":0}]""";
    private const string AlphaThenZeta = """[{"Master":"Alpha.esm","FileSize":0},{"Master":"Zeta.esm","FileSize":0}]""";

    private static readonly PluginAddress Zeta = new("Zeta.esm", "ZetaMod");
    private static readonly PluginAddress Alpha = new("Alpha.esm", "AlphaMod");

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("header-row-masters")
        .WithPlugin(Zeta.Name, mod => mod.Npcs.AddNew("ZetaNpc"), origin: Zeta.Origin)
        .WithPlugin(Alpha.Name, mod => mod.Npcs.AddNew("AlphaNpc"), origin: Alpha.Origin)
        .WithPlugin(Source, (mod, masters) =>
        {
            foreach (var master in masters) mod.Npcs.GetOrAddAsOverride(master.Npcs.Single());
        }, origin: "SourceMod")
        .BuildScattered();

    private readonly LoadOrderEntry _source;
    private readonly string _header;

    public HeaderRowMastersTests()
    {
        _source = _fixture.Plugins.Single(plugin => plugin.Name == Source);
        SourceMods.Init(_source);
        _header = _source.SourceFileOf(PluginHeader.IdentityOf(Source));
    }

    public void Dispose() => _fixture.Dispose();

    private OpenedIndex WithHeader(string modHeader)
    {
        File.WriteAllText(_header, $$"""{"ModKey":"{{Source}}","GameRelease":"Fallout4"{{modHeader}}}""");
        return Indexes.Reconciled(_fixture);
    }

    private static string HeaderRow(OpenedIndex index, IReadOnlyList<PluginAddress>? active = null) =>
        index.Queries.Selected($"SELECT body FROM records WHERE record_type = 'header' AND plugin = '{Source}'", active)
            .Single().GetProperty("body").GetString().Require();

    private static void DeleteOverride(OpenedIndex index, LoadOrderEntry plugin, string editorId) =>
        index.Delete(plugin, index.DocumentOf(index.ListedIn(plugin.Key).Single(row => row.EditorId == editorId).FormKey, plugin.Key));

    [Theory]
    [InlineData("", """{"MasterReferences":""" + ZetaThenAlpha + "}")]
    [InlineData(""","ModHeader":{"Flags":["Small"]}""", """{"Flags":["Small"],"MasterReferences":""" + ZetaThenAlpha + "}")]
    [InlineData(""","ModHeader":{"MasterReferences":[{"Master":"Stale.esm"}]}""", """{"MasterReferences":""" + ZetaThenAlpha + "}")]
    public void ASelectOfAPluginSourcesHeader_HoldsTheMastersItsRecordsRequire_InLoadOrder_BesideWhatThePluginSourceSets(string set, string modHeader)
    {
        using var index = WithHeader(set);

        Assert.Equal($$"""{"ModKey":"{{Source}}","GameRelease":"Fallout4","ModHeader":{{modHeader}}}""", HeaderRow(index));
    }

    [Theory]
    [InlineData("")]
    [InlineData(""","ModHeader":{"MasterReferences":[{"Master":"Zeta.esm"}]}""")]
    public void AMasterWhoseLastReferenceAnEditDrops_LeavesTheNextSelectsHeader(string set)
    {
        using var index = WithHeader(set);

        DeleteOverride(index, _source, "ZetaNpc");
        Assert.Contains("""{"MasterReferences":[{"Master":"Alpha.esm","FileSize":0}]}""", HeaderRow(index), StringComparison.Ordinal);

        DeleteOverride(index, _source, "AlphaNpc");
        Assert.DoesNotContain("MasterReferences", HeaderRow(index), StringComparison.Ordinal);
    }

    public static TheoryData<PluginAddress[], string> OrdersInABuild => new()
    {
        { [Alpha, Zeta], AlphaThenZeta },
        { [Alpha], AlphaThenZeta },
        { [Zeta], ZetaThenAlpha },
    };

    [Theory]
    [MemberData(nameof(OrdersInABuild))]
    public void ASelectInABuild_HoldsAHeadersMasters_InTheOrderOfTheBuildsActivePlugins(PluginAddress[] active, string masters)
    {
        using var index = WithHeader("");

        Assert.Contains(masters, HeaderRow(index, active), StringComparison.Ordinal);
    }

    [Fact]
    public void AFilter_ReadsAHeadersMastersAsASelectDoes()
    {
        using var index = WithHeader("");

        index.SetFilter("SELECT form_key FROM records WHERE record_type = 'header' AND contains(body, '\"Master\":\"Zeta.esm\"')", "filter.sql");

        Assert.Equal(Source, Assert.Single(index.Queries.GetRecords([PluginHeader.RecordType], plugin: null, search: null, limit: 10, offset: 0).Value().Items).Plugin);
    }
}

public sealed class PluginFileHeaderRowTests
{
    [Fact]
    public void ASelectOfAHeaderWithNoPluginSource_IsTheHeaderItsPluginFileHolds()
    {
        using var fixture = new PluginFixtureBuilder("header-row-plugin-file")
            .WithPlugin("Unrequired.esm")
            .WithPlugin(
                "Built.esp",
                (mod, masters) => mod.ModHeader.MasterReferences.Add(new MasterReference { Master = masters[0].ModKey }),
                writeParams: new BinaryWriteParameters { MastersListContent = MastersListContentOption.NoCheck })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var body = index.Queries.Selected("SELECT body FROM records WHERE record_type = 'header' AND plugin = 'Built.esp'").Single().GetProperty("body").GetString().Require();

        Assert.Equal(index.BodyOf("000000:Built.esp", new PluginAddress("Built.esp", PluginOrigin.DataDirectory)), body);
        Assert.Equal("""[{"Master":"Unrequired.esm","FileSize":0}]""", JsonSerializer.Serialize(JsonDocument.Parse(body).RootElement.GetProperty("ModHeader").GetProperty("MasterReferences")));
    }
}

public sealed class SelectTests(SqlDoorFixture door) : IClassFixture<SqlDoorFixture>
{
    private OpenedIndex Index => door.Index;

    [Fact]
    public void ASelect_ReturnsEachRowItSelectsWithItsColumnsNamed()
    {
        var index = Index;

        var rows = index.Queries.Selected("SELECT form_key, editor_id FROM npc_ WHERE editor_id = 'TestNPC01'");

        var row = Assert.Single(rows);
        Assert.Equal("TestNPC01", row.GetProperty("editor_id").GetString());
        Assert.Equal(door.Plugin.Npc1FormKey.ToString(), row.GetProperty("form_key").GetString());
    }

    [Fact]
    public void ASelect_NeedsNoFormKeyColumn()
    {
        var index = Index;

        Assert.Equal(TestPluginFixture.RecordCount, index.Queries.Selected("SELECT count(*) AS n FROM npc_").Single().GetProperty("n").GetInt32());
    }

    [Fact]
    public void ASelect_IsNotNarrowedByTheRecordFilterInForce()
    {
        var index = Index;
        index.SetFilter("SELECT 'NonExistentFormKey:000000' AS form_key", "filter.sql");

        Assert.Equal(TestPluginFixture.RecordCount, index.Queries.Selected("SELECT form_key FROM npc_").Length);
    }

    [Fact]
    public void ASelect_LeavesTheRecordFilterInForceStanding()
    {
        var index = Index;
        index.SetFilter("SELECT 'NonExistentFormKey:000000' AS form_key", "kept.sql");

        index.Queries.Selected("SELECT form_key FROM npc_");

        Assert.Equal("kept.sql", index.Queries.GetFilter().Value()?.Source);
    }

    [Theory]
    [InlineData("DROP VIEW npc_", "")]
    [InlineData("SELECT form_key FROM npc_ WHERE no_such_column = 1", "no_such_column")]
    public void ASelectDuckDbOrANonSelectRefuses_IsRefusedSayingWhy(string sql, string reason)
    {
        var index = Index;

        var refused = index.Queries.SelectRows(sql).Refused();

        Assert.Equal(IndexRefusal.SelectRejected, refused.Refusal);
        Assert.Contains(reason, refused.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("SELECT * FROM active_plugins", "active_plugins")]
    [InlineData("SELECT * FROM registrations", "registrations")]
    [InlineData("SELECT * FROM plugin_records", "plugin_records")]
    [InlineData("WITH RECURSIVE sqlite_master AS (SELECT name FROM sqlite_master UNION ALL SELECT name FROM sqlite_master WHERE false) SELECT name FROM sqlite_master", "sqlite_master")]
    [InlineData("SELECT name FROM sqlite_master WHERE name IN (WITH sqlite_master AS (SELECT 'x' AS name) SELECT name FROM sqlite_master)", "sqlite_master")]
    public void ASelectOfAnythingButTheViews_IsRefused_NamingTheRelationAndTheViews(string sql, string relation)
    {
        var index = Index;

        var refused = index.Queries.SelectRows(sql).Refused();

        Assert.Equal(IndexRefusal.SelectRejected, refused.Refusal);
        Assert.Contains($"{relation} is not one", refused.Message, StringComparison.Ordinal);
        Assert.Contains("records, form_references, holdings", refused.Message, StringComparison.Ordinal);
        Assert.Contains("view_columns", refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ASelectOfViewColumns_ListsEachViewWithItsColumns()
    {
        var index = Index;

        var columns = index.Queries.Selected("SELECT view_name, column_name FROM view_columns")
            .Select(row => (row.GetProperty("view_name").GetString(), row.GetProperty("column_name").GetString())).ToList();

        Assert.Contains(("records", "is_active"), columns);
        Assert.Contains(("npc_", "editor_id"), columns);
        Assert.DoesNotContain(columns, column => column.Item1 == "view_columns");
    }
}

public sealed class SqlDoorSchemaTests(SqlDoorSchemaTests.TwoCopies copies) : IClassFixture<SqlDoorSchemaTests.TwoCopies>
{
    private static readonly PluginAddress BaseKey = new("Base.esm", PluginOrigin.DataDirectory);
    private static readonly PluginAddress OverKey = new("Over.esp", PluginOrigin.DataDirectory);

    public sealed class TwoCopies : IDisposable
    {
        private readonly PluginFixtureData _fixture;

        public TwoCopies()
        {
            FormKey npc = default;
            _fixture = new PluginFixtureBuilder("sql-door")
                .WithPlugin("Base.esm", mod => npc = mod.Npcs.AddNew("SharedNpc").FormKey)
                .WithPlugin("Over.esp", (mod, built) =>
                {
                    mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                    mod.Npcs.Set(built[0].Npcs.First().DeepCopy());
                })
                .Build();
            Npc = npc.ToString();
            Index = Indexes.Reconciled(_fixture);
        }

        internal OpenedIndex Index { get; }

        internal string Npc { get; }

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }

    private readonly OpenedIndex _index = copies.Index;

    private IReadOnlyList<RecordSummary> Listing() =>
        _index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value().Items;

    [Fact]
    public void ARecordTypeView_ExposesTheIdentityColumns_AndTheDerivedWinnerAndLoadOrder()
    {
        _index.SetFilter("SELECT form_key FROM npc_ WHERE is_winner AND editor_id = 'SharedNpc' AND load_order_idx = 1", "filter.sql");

        var winner = Assert.Single(Listing(), i => i.IsWinner);
        Assert.Equal(OverKey.Name, winner.Plugin);
        Assert.Equal(copies.Npc, winner.FormKey);

        _index.SetFilter("SELECT form_key FROM npc_ WHERE plugin = 'Base.esm' AND NOT is_winner AND load_order_idx = 0", "filter.sql");
        Assert.Contains(Listing(), i => i.Plugin == BaseKey.Name);
    }

    [Fact]
    public void ARecordTypeView_SpellsTheEditorIdOnce_AsEditorId()
    {
        _index.SetFilter("SELECT form_key FROM npc_ WHERE editor_id = 'SharedNpc'", "filter.sql");
        Assert.Equal(2, Listing().Count);

        var unbound = _index.Queries.SetFilter("SELECT form_key FROM npc_ WHERE \"EditorID\" = 'SharedNpc'", "filter.sql");
        Assert.Equal(IndexRefusal.FilterRejected, unbound?.Refusal);
        Assert.Contains("Referenced column \"EditorID\" not found", unbound?.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("records")]
    [InlineData("form_lookup")]
    public void ARelationAReaderAsksTheWinnerOf_ExposesItAndTheLoadOrderIndex(string relation)
    {
        _index.SetFilter($"SELECT form_key FROM {relation} WHERE is_winner AND load_order_idx = 1", "filter.sql");

        Assert.Single(Listing(), i => i.Plugin == OverKey.Name);
    }

    [Theory]
    [InlineData("SELECT child AS form_key FROM holdings WHERE is_winner", "is_winner")]
    [InlineData("SELECT form_key FROM records WHERE copy_id >= 0", "copy_id")]
    public void ARelation_ExposesNoColumnThatIsNotItsOwn(string filter, string column)
    {
        var refused = _index.Queries.SetFilter(filter, "filter.sql");

        Assert.Equal(IndexRefusal.FilterRejected, refused?.Refusal);
        Assert.Contains($"\"{column}\" not found", refused?.Message, StringComparison.Ordinal);
    }
}

public sealed class SqlDoorSealTests(SqlDoorFixture fixture) : IClassFixture<SqlDoorFixture>
{
    [Theory]
    [InlineData("SELECT form_key FROM mirror.records")]
    [InlineData("SELECT form_key FROM main.npc_")]
    [InlineData("SELECT form_key FROM winners")]
    [InlineData("(WITH plugin_records AS (SELECT 1 AS form_key) SELECT form_key FROM plugin_records) UNION ALL SELECT form_key FROM plugin_records")]
    [InlineData("WITH winners AS (SELECT form_key FROM winners) SELECT form_key FROM winners")]
    [InlineData("WITH RECURSIVE winners AS (SELECT form_key FROM winners UNION ALL SELECT form_key FROM winners WHERE false) SELECT form_key FROM winners")]
    [InlineData("SELECT name AS form_key FROM sqlite_master")]
    [InlineData("SELECT form_key FROM records WHERE form_key IN (SELECT form_key FROM mirror.records)")]
    [InlineData("SELECT table_name AS form_key FROM information_schema.tables")]
    [InlineData("SELECT form_key FROM query('SELECT form_key FROM mirror.records')")]
    [InlineData("SELECT form_key FROM query_table('mirror.records')")]
    [InlineData("SELECT table_name AS form_key FROM duckdb_tables()")]
    [InlineData("SELECT form_key FROM records; SELECT form_key FROM mirror.records")]
    public void AFilterThatReachesPastThePublicRelations_IsRefused(string sql) =>
        Assert.False(fixture.Index.Accepts(sql));

    [Fact]
    public void ASelectFromAFile_IsRefused_ForItReadsNoRecordView()
    {
        using var scratch = new ScratchDirectory("sealed-");
        var file = Path.Combine(scratch, "sealed.csv");
        File.WriteAllText(file, "form_key\nsecret\n");

        Assert.False(fixture.Index.Accepts($"SELECT form_key FROM '{file}'"));
        Assert.Contains("file", fixture.Index.Queries.SelectRows($"SELECT form_key FROM '{file}'").Refused().Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void ASelectEndingInASemicolon_IsAnswered()
    {
        Assert.Single(fixture.Index.Queries.Selected("SELECT 1 AS n;"));
    }

    [Theory]
    [InlineData("SELECT form_key FROM records")]
    [InlineData("WITH held AS (SELECT form_key FROM records) SELECT form_key FROM held")]
    [InlineData("WITH a AS (SELECT form_key FROM records), b AS (SELECT form_key FROM a) SELECT form_key FROM b")]
    [InlineData("WITH RECURSIVE r(form_key) AS (SELECT form_key FROM records UNION SELECT form_key FROM r) SELECT form_key FROM r")]
    [InlineData("SELECT form_key FROM records, unnest([1, 2]) AS t(n)")]
    [InlineData("SELECT form_key FROM records WHERE EXISTS (SELECT 1 FROM form_references)")]
    public void AFilterOfThePublicRelations_IsAccepted(string sql) => Assert.True(fixture.Index.Accepts(sql));
}

public sealed class StreamedRowsTests : MadeUpMasterAndLater
{
    private const long SmallMemoryLimit = 40_000_000;
    private const int BodyLength = 2_000;
    private const int BodyCountAFifthOverTheSmallLimit = 24_000;

    [Fact]
    public async Task ASelectPausedAfterItsFirstRow_HoldsNoWriteBack_AndReadsOnAsTheIndexWasWhenItStarted()
    {
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, new MadeUpAdapter((Master, () => Items(Master, Records)), (Later, () => Items(Later, Records))));
        index.Reconcile(holder, _fixture.DataFolder, [_fixture.Plugins[0]], GameRelease.Fallout4, _fixture.InstanceRoot);
        index.SetFilter("SELECT form_key FROM records", "filter.sql");
        using var rows = index.Queries.SelectRows("SELECT form_key FROM records WHERE record_type = 'misc'").Value();
        using var taken = rows.Rows().GetEnumerator();
        Assert.True(taken.MoveNext());

        await Task.Run(() => index.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot))
            .WaitAsync(TimeSpan.FromSeconds(30));

        var read = 1;
        while (taken.MoveNext()) read++;
        Assert.Equal(Records, read);
    }

    [Fact]
    public void ASelectsRows_AreAllServed_AndNoSpoolFileOutlivesThem()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter((Master, () => Items(Master, Records))));
        var folder = Path.GetDirectoryName(IndexFiles.In(_fixture.InstanceRoot)).Require();

        using (var rows = index.Queries.SelectRows("SELECT form_key FROM records").Value())
            Assert.True(rows.Rows().Count() >= Records);

        Assert.Empty(Directory.GetFiles(folder, "*.spool"));
    }

    [Fact]
    public void ASelectJoiningCopiesToTheirMastersRecordsOfTheSameBody_AnswersInMemoryTheBodiesOutgrow()
    {
        const int copied = 5;
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter(
            (Master, () => Items(Master, BodyCountAFifthOverTheSmallLimit, BodyLength)),
            (Later, () => Items(Master, copied, BodyLength))), memoryLimit: SmallMemoryLimit);

        var rows = index.Queries.Selected($"""
            SELECT c.form_key FROM records c JOIN records m ON m.form_key = c.form_key AND m.plugin = c.form_key_plugin
            WHERE c.plugin = '{Later}' AND c.form_key_plugin <> c.plugin AND c.body = m.body
            """);

        Assert.Equal(copied, rows.Length);
    }

    [Theory]
    [InlineData("SELECT body FROM records")]
    [InlineData("SELECT body FROM records WHERE record_type = 'misc'")]
    public void ASelectWhoseRowsTogetherOutgrowTheMemoryLimit_AnswersEveryRow(string sql)
    {
        using var index = Indexes.Reconciled(
            _fixture, _fixture.InstanceRoot, new MadeUpAdapter((Master, () => Items(Master, BodyCountAFifthOverTheSmallLimit, BodyLength))), memoryLimit: SmallMemoryLimit);

        using var rows = index.Queries.SelectRows(sql).Value();

        Assert.Equal(BodyCountAFifthOverTheSmallLimit, rows.Rows().Count(row => row.Value().Length > BodyLength));
    }

    [Fact]
    public void AFaultAfterTheFirstRow_EndsTheRowsWithARefusalThatStatesWhatDuckDBGave()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter((Master, () => Items(Master, Records))));

        using var rows = index.Queries.SelectRows("SELECT CAST(CASE WHEN n < 100000 THEN '1' ELSE 'x' END AS INTEGER) AS v FROM range(200000) t(n)").Value();

        var read = rows.Rows().ToList();
        Assert.All(read[..^1], row => row.Value());
        Assert.InRange(read.Count - 1, 1, 99_999);
        var refused = read[^1].Refused();
        Assert.Equal(IndexRefusal.SelectRejected, refused.Refusal);
        const string TheFaultsReasonOrOnlyTheInterruptThatFollowsIt = "Could not convert string 'x'|^DuckDB interrupted the SELECT partway, and gave no reason";
        Assert.Matches(TheFaultsReasonOrOnlyTheInterruptThatFollowsIt, refused.Message);
    }
}

public sealed class ViewDefaultsTests(ViewDefaultsTests.OneOfEachType built) : IClassFixture<ViewDefaultsTests.OneOfEachType>
{
    public sealed class OneOfEachType : IDisposable
    {
        private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("view-defaults")
            .WithPlugin("Defaults.esp", mod =>
            {
                mod.Quests.AddNew("Quest").DialogTopics.Add(new DialogTopic(mod) { EditorID = "Topic" });
                mod.Npcs.AddNew("Npc");
                mod.Lights.AddNew("Light");
                mod.MaterialObjects.AddNew("Material");
                mod.Messages.AddNew("Message");
                mod.LeveledItems.AddNew("List");
                mod.AcousticSpaces.AddNew("Space");
                mod.Globals.Add(new GlobalInt(mod) { EditorID = "Global" });
            })
            .Build();

        public OneOfEachType() => Index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);

        internal OpenedIndex Index { get; }

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }

    [Theory]
    [InlineData("dial", "Priority", "50")]
    [InlineData("npc_", "AggroRadiusBehaviorEnabled", "false")]
    [InlineData("npc_", "CalcMinLevel", "0")]
    [InlineData("npc_", "XpValueOffset", "0")]
    [InlineData("npc_", "Aggression", "'Unaggressive'")]
    [InlineData("npc_", "Flags", "''")]
    [InlineData("ligh", "FadeValue", "0")]
    [InlineData("mato", "ProjectionVector", "'0, 0, 0'")]
    [InlineData("mesg", "DisplayTime", "NULL")]
    [InlineData("lvli", "MaxCount", "NULL")]
    [InlineData("aspc", "IsInterior", "NULL")]
    [InlineData("glob", "OutputChar", "NULL")]
    public void AnOmittedMember_ReadsAsItsDefault_OrNullWhereAbsentMeansNull(string table, string column, string viewValue)
    {
        var absent = built.Index.Matching($"SELECT form_key FROM records WHERE record_type = '{table}' AND NOT json_exists(body, '$.{column}')");

        Assert.True(absent > 0, "Positive control: the document must omit the member for this to mean anything.");
        Assert.Equal(absent, built.Index.Matching(
            $"SELECT form_key FROM \"{table}\" WHERE \"{column}\" IS NOT DISTINCT FROM {viewValue}"));
    }
}
