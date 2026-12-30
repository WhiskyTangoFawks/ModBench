using System.Collections.Concurrent;
using System.Diagnostics;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests;

public sealed class IndexFileLocationTests
{
    [Fact]
    public void TheIndexFile_LivesInTheInstanceRoot_BesideTheModManagersContent_AndTheSameInstanceSpeltDifferentlyFindsIt()
    {
        using var fixture = new PluginFixtureBuilder("index-file").WithPlugin("A.esp").Build();
        var instance = Directory.CreateDirectory(Path.Combine(fixture.InstanceRoot, "instance")).FullName;
        Directory.CreateDirectory(Path.Combine(instance, "mods"));
        var spelledOtherwise = Path.Combine(instance, "mods", "..") + Path.DirectorySeparatorChar;
        using (Indexes.Reconciled(fixture, instance)) { }

        using var opens = new GatedPluginAdapter();
        using var warm = Indexes.Reconciled(fixture, spelledOtherwise, opens);

        Assert.Equal(0, opens.OpenedTotal);
        Assert.Equal(Path.Combine(instance, "modbench", "index.duckdb"), IndexFiles.In(instance));
    }
}

[Collection(TestPluginFixtureCollection.Name)]
public sealed class InstanceIndexFileTests(TestPluginFixture fixture)
{
    private readonly TestPluginFixture _fixture = fixture;

    [ForeignIndexHolderFact]
    public void ASnapshotOfAnotherInstance_ReleasesTheFirstInstancesIndexFile_ForOneOfItsOwn()
    {
        using var first = new ScratchDirectory("medit-first-instance-");
        using var second = new ScratchDirectory("medit-second-instance-");
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, first);

        index.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, second);

        Assert.Null(Record.Exception(() => ForeignIndexHolder.Hold(IndexFiles.In(first)).Dispose()));
        Assert.Single(Directory.GetFiles(second, "*.duckdb", SearchOption.AllDirectories));
    }
}

public sealed class InvalidatedOnFirstReadTests : IDisposable
{
    private const string Aborted = "Aborted.esp";
    private const string After = "After.esp";

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("invalidated-on-first-read")
        .WithPlugin(Aborted, mod => mod.Npcs.AddNew("AbortedNpc"))
        .WithPlugin(After, mod => mod.Npcs.AddNew("AfterNpc"))
        .Build();

    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;

    public InvalidatedOnFirstReadTests()
    {
        _index = Indexes.Open(_holder, new AbortingDuckDbsCheckpoint(_fixture.InstanceRoot, Aborted, nthRead: 1));
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    [Fact]
    public void AFatalErrorOnAFirstRead_IsRecoveredFrom_AndEveryPluginIsRead()
    {
        _index.Recovered(() => _index.Status.IndexedPlugins.Select(p => p.Name).Order().SequenceEqual([Aborted, After]), "every plugin read");

        Assert.Empty(_index.Status.Failures);
        Assert.Single(_index.ListedIn(_fixture.Plugins.Single(p => p.Name == Aborted).Key));
    }
}

public sealed class InvalidatedTreeIngestTests : IDisposable
{
    private const string PluginName = "Fixture.esp";

    private readonly List<LogEntry> _log = [];
    private readonly ILoggerFactory _loggers;
    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("invalidated-tree-ingest")
        .WithPlugin(PluginName, mod => mod.Npcs.AddNew("FixtureNpc"), origin: "FixtureMod")
        .BuildScattered()
        .CompiledPlugin();
    private readonly LoadOrderHolder _holder = new();
    private readonly AbortingTreeSource _source;
    private readonly OpenedIndex _index;

    public InvalidatedTreeIngestTests()
    {
        _loggers = LoggerFactory.Create(b => b.AddProvider(new CollectingLoggerProvider(_log)));
        _source = new AbortingTreeSource(_fixture.InstanceRoot);
        _index = Indexes.Open(_holder, loggerFactory: _loggers, source: _source);
        _index.Reconcile(_holder, _fixture.DataFolder, [], GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _loggers.Dispose();
        _fixture.Dispose();
    }

    [Fact]
    public void AnIndexFileInvalidatedAsATreeIngestBegins_FailsTheSnapshot_NotTheTreesRead()
    {
        _source.Arm();
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

        Assert.Equal(LoadOrderState.Failed, _index.Status.State);
        lock (_log) Assert.DoesNotContain(_log, entry => entry.Message.Contains("Could not ingest", StringComparison.Ordinal));
    }
}

public sealed class IndexFileAcrossLaunchesTests : InstanceOfModPlugins
{
    [Fact]
    public void AnInstanceMovedToANewPath_KeepsItsModPluginsIndexed()
    {
        var alpha = WriteARealPluginHoldingOneNpcIntoItsOwnModFolder("Alpha.esp", "NpcAlpha", 0);
        using (Launched([alpha])) { }
        var moved = Path.Combine(_root.Path, "moved");
        Directory.Move(_instanceRoot, moved);
        var movedAlpha = alpha with { Path = alpha.Path.Replace(_instanceRoot, moved, StringComparison.Ordinal) };

        using var second = new Launch(_dataFolder, moved, [movedAlpha]);

        Assert.Equal(0, second.Opens.OpenedTotal);
        Assert.NotEmpty(second.Index.ListedIn(movedAlpha.Key));
    }

    [Fact]
    public void APluginRewrittenWithIdenticalBytes_IsNotDropped()
    {
        var alpha = WriteARealPluginHoldingOneNpcIntoItsOwnModFolder("Alpha.esp", "NpcAlpha", 0);
        using (Launched([alpha])) { }

        var bytes = File.ReadAllBytes(alpha.Path);
        File.Delete(alpha.Path);
        File.WriteAllBytes(alpha.Path, bytes);

        using var second = Launched([alpha]);
        Assert.Equal(0, second.Opens.OpenedTotal);
        Assert.NotEmpty(second.Index.ListedIn(alpha.Key));
    }

    [Fact]
    public void AFileWrittenUnderAnotherVersion_RebuildsFromScratch()
    {
        var alpha = WriteARealPluginHoldingOneNpcIntoItsOwnModFolder("Alpha.esp", "NpcAlpha", 0);
        using (Launched([alpha])) { }

        IndexFiles.Execute(_instanceRoot, "UPDATE mirror.index_version SET value = 'written-by-another-build'");

        using var second = Launched([alpha]);
        Assert.Equal(["Alpha.esp"], second.Opens.Opened);
        Assert.NotEmpty(second.Index.ListedIn(alpha.Key));
    }

    [Fact]
    public void AFileThatCannotBeOpened_RebuildsFromScratch()
    {
        var alpha = WriteARealPluginHoldingOneNpcIntoItsOwnModFolder("Alpha.esp", "NpcAlpha", 0);
        using (Launched([alpha])) { }

        File.WriteAllText(IndexFiles.In(_instanceRoot), "this is not a DuckDB database");

        using var second = Launched([alpha]);
        Assert.Equal(["Alpha.esp"], second.Opens.Opened);
        Assert.NotEmpty(second.Index.ListedIn(alpha.Key));
    }
}

public sealed class InvalidatedIndexFileReadTests : PluginBehindAParkingSource
{
    [Fact]
    public void ARead_OfAnIndexFileDuckDbInvalidated_ReopensTheIndex_ReportsItReconcilingMeanwhile_AndAnswersAgain()
    {
        IndexFiles.Invalidate(_fixture.InstanceRoot);
        var statusesBefore = _notifications.Notifications.Count;

        var refused = _index.Queries.GetPlugins().Refused();

        Assert.Equal(IndexRefusal.IndexNotReady, refused.Refusal);
        Assert.Contains("invalidated", refused.Message, StringComparison.Ordinal);
        Waits.Reached(() => _index.Status.State == LoadOrderState.Ready && _index.Queries.GetPlugins().Holds(out _, out _), "the reopened index");
        Assert.Contains(LoadOrderState.Reconciling, _notifications.Notifications.Skip(statusesBefore)
            .OfType<LoadOrderStatusNotification>().Select(n => n.Status.State));
        Assert.NotEmpty(_index.ListedIn(_fixture.Plugins.Single().Key));
    }

    [Fact]
    public async Task ARead_OfAnIndexFileDuckDbInvalidatedMidReconcile_ReopensTheIndex_OnceThatReconcileEnds()
    {
        using var data = new PluginFixtureBuilder("read-meets-invalidation-mid-reconcile")
            .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
            .WithPlugin("B.esp", mod => mod.Npcs.AddNew("FromB"))
            .Build();
        using var gate = new GatedPluginAdapter(gateBefore: "B.esp");
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, gate);
        holder.Apply(SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));
        await gate.WaitUntilParkedAsync();
        IndexFiles.Invalidate(data.InstanceRoot);

        var refused = index.Queries.GetPlugins().Refused();
        gate.Release();

        Assert.Contains("invalidated", refused.Message, StringComparison.Ordinal);
        Waits.Reached(() => index.Status.State == LoadOrderState.Ready, "the reopened index answering Ready");
        Assert.All(data.Plugins, plugin => Assert.NotEmpty(index.ListedIn(plugin.Key)));
    }
}

public sealed class IndexFileHeldElsewhereTests
{
    [ForeignIndexHolderFact]
    public void AnotherWindowHoldsTheInstance_IsAnsweredAsHeldElsewhereStatus_ReadsNothing_MintsNoFile_AndLoadsOnceReleased()
    {
        using var data = new PluginFixtureBuilder("held-elsewhere-door").WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA")).Build();
        var earlierHolder = new LoadOrderHolder();
        using (var earlier = Indexes.Open(earlierHolder))
            earlier.Reconcile(earlierHolder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        var indexFolder = Path.GetDirectoryName(IndexFiles.In(data.InstanceRoot)).Require();
        using var otherWindow = ForeignIndexHolder.Hold(IndexFiles.In(data.InstanceRoot));
        var filesWhileHeld = Directory.GetFiles(indexFolder).Order(StringComparer.Ordinal).ToList();
        var notifications = new InMemoryNotificationPublisher();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, notifications: notifications);

        var version = index.Receive(holder, SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));

        Assert.Equal(LoadOrderState.HeldElsewhere, index.Status.State);
        Assert.Equal(version, index.Status.Version);
        Assert.NotNull(index.Status.Message);
        Assert.Contains("another Modbench window", index.Status.Message, StringComparison.Ordinal);
        var published = Assert.Single(StatusesPublished(notifications));
        Assert.Equal(LoadOrderState.HeldElsewhere, published.Status.State);
        Assert.Equal(index.Status.Message, published.Status.Message);
        Assert.Equal(IndexRefusal.NoLoadOrder, index.Queries.GetPlugins().Refused().Refusal);
        Assert.Equal(filesWhileHeld, Directory.GetFiles(indexFolder).Order(StringComparer.Ordinal));

        otherWindow.Dispose();
        index.NextCheckUntil(() => index.Status.State == LoadOrderState.Ready, "the retried reconcile's ready status");
        Assert.Equal(["FromA"], index.ListedIn(new PluginAddress("A.esp", PluginOrigin.DataDirectory)).Select(row => row.EditorId));
    }

    [ForeignIndexHolderFact]
    public void ARefreshAfterTheOtherWindowCloses_TakesTheRecordIndex_AndClearsTheRefusal()
    {
        using var data = new PluginFixtureBuilder("takeover-door").WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA")).Build();
        var earlierHolder = new LoadOrderHolder();
        using (var earlier = Indexes.Open(earlierHolder))
            earlier.Reconcile(earlierHolder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        using var otherWindow = ForeignIndexHolder.Hold(IndexFiles.In(data.InstanceRoot));
        index.Receive(holder, SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));
        Assert.Equal(LoadOrderState.HeldElsewhere, index.Status.State);
        Assert.Contains("Close that window, then refresh.", index.Status.Message, StringComparison.Ordinal);

        otherWindow.Dispose();
        Assert.Null(index.Queries.RebuildStore(GameRelease.Fallout4, data.InstanceRoot));

        Waits.Reached(() => index.Status.State == LoadOrderState.Ready, "the refresh's ready status");
        Assert.Null(index.Status.Message);
        Assert.Equal(["FromA"], index.ListedIn(new PluginAddress("A.esp", PluginOrigin.DataDirectory)).Select(row => row.EditorId));
    }
}

public sealed class RespelledDataFolderTests
{
    [Fact]
    public void ALocalizedPlugin_IsNotReindexed_WhenTheDataFolderIsSpelledThroughASymlink()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("respelled-data-folder")
            .WithPlugin("A.esp", m =>
            {
                m.Doors.AddNew("MainDoor").Name = new TranslatedString(Language.English, "The Big Door");
                m.UsingLocalization = true;
            })
            .Build();
        using (var cold = Indexes.Open(holder)) cold.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        using var scratch = new ScratchDirectory("respelled-");
        var link = Path.Combine(scratch, "Data");
        Directory.CreateSymbolicLink(link, data.DataFolder);
        try
        {
            var respelled = data.Plugins.Select(p => p with { Path = p.Path.Replace(data.DataFolder, link, StringComparison.Ordinal) }).ToList();
            using var opens = new GatedPluginAdapter();
            using var warm = Indexes.Open(holder, opens);
            warm.Reconcile(holder, link, respelled, GameRelease.Fallout4, data.InstanceRoot);

            Assert.Empty(opens.Opened);
        }
        finally { Directory.Delete(link); }
    }
}

public sealed class InstanceRootIndexFileTests : GatedUnofficialPatch
{
    [Fact]
    public void WithNoInstanceRoot_NothingIsKeptBetweenIndexes()
    {
        Reconcile(instanceRoot: null);
        Assert.Equal(1, _opens.OpenedTotal);
        _index.Dispose();

        using var next = Indexes.Open(_holder, _opens);
        next.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4);

        Assert.Equal(2, _opens.OpenedTotal);
    }

    [Fact]
    public void AnInstanceRootThatIsNotThere_FailsNamingIt_CreatesNothing_AndReopensOnceItReturns()
    {
        var gone = Path.Combine(_fixture.InstanceRoot, "no-such-instance");

        Reconcile(gone);

        Assert.Equal(LoadOrderState.Failed, _index.Status.State);
        Assert.Contains(gone, _index.Status.Message, StringComparison.Ordinal);
        Assert.False(Directory.Exists(gone));

        Directory.CreateDirectory(gone);
        _index.NextCheckUntil(() => _index.Status.State == LoadOrderState.Ready, "the retried reconcile's ready status");

        Assert.NotEmpty(_index.ListedIn(Key));
    }

    [Fact]
    public async Task AnIndexThatFailedToOpen_IsOpenedByTheNextNamedChange()
    {
        var gone = Path.Combine(_fixture.InstanceRoot, "no-such-instance");
        Reconcile(gone);
        Directory.CreateDirectory(gone);

        await _index.NamedChange(Key);

        _index.ReadyWithNoMessage();
    }

    [Fact]
    public void AnIndexThatFailedToOpen_StillAnswersEveryPluginOfTheLoadOrderItHolds_AsPending()
    {
        Reconcile(Path.Combine(_fixture.InstanceRoot, "no-such-instance"));

        var indexing = _index.Queries.GetPluginsIndexing().Value();

        Assert.Equal([("UFO4P.esp", IndexOfPluginState.Pending)], indexing.Select(plugin => (plugin.Name, plugin.State)));
    }

    [Fact, Kind(Kinds.Tool)]
    public void WhileAFatalErrorReopensTheIndexFile_TheStatusAnswersWithoutWaitingForTheRecordFilter()
    {
        using var data = NpcAAndNpcOtherInAespAndNpcBInBespFixture("store-reopen-filter-status");
        var holder = new LoadOrderHolder();
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Open(holder, new AbortingDuckDbsCheckpoint(data.InstanceRoot, "B.esp", nthRead: 2), notifications: notifications);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        index.SetFilter(MatchesNpcA, "npc-a.sql");
        var filtering = Stopwatch.StartNew();
        index.SetFilter(SlowlyMatchesNpcA, "slow.sql");
        var filterTakes = filtering.Elapsed;
        PluginBinaries.Touch(data.Plugins.Single(plugin => plugin.Name == "B.esp").Path);
        var before = notifications.Notifications.Count;

        index.SignalChange();
        var longestRead = Waits.LongestReadUntil(() => index.Status.State, () => notifications.Since(before).Any(n => StatusFailed(n)));

        Assert.True(longestRead < filterTakes / 2, $"The longest status read took {longestRead}; the filter takes {filterTakes}.");
    }
}

public sealed class SpoolFileTests : MadeUpMasterAndLater
{
    [Fact]
    public void AnIndexOpened_RemovesTheSpoolFilesAKilledProcessLeft()
    {
        Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter((Master, () => Items(Master, Records)))).Dispose();
        var left = Path.Combine(Path.GetDirectoryName(IndexFiles.In(_fixture.InstanceRoot)).Require(), "killed.spool");
        File.WriteAllText(left, "rows");

        using var again = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter((Master, () => Items(Master, Records))));

        Assert.False(File.Exists(left));
    }

    [Fact]
    public void ASpoolFileThatCannotBeRemoved_LeavesTheIndexOpenedAndIntact()
    {
        Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter((Master, () => Items(Master, Records)))).Dispose();
        IndexFiles.Execute(_fixture.InstanceRoot, "CREATE TABLE kept_marker (x INTEGER)");
        IndexFiles.Checkpointed(_fixture.InstanceRoot);
        var folder = Path.GetDirectoryName(IndexFiles.In(_fixture.InstanceRoot)).Require();
        var stuck = Directory.CreateDirectory(Path.Combine(folder, "stuck.spool"));
        File.WriteAllText(Path.Combine(stuck.FullName, "held"), "rows");

        using var again = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter((Master, () => Items(Master, Records))));

        Assert.Equal("1", IndexFiles.Rows(_fixture.InstanceRoot, "SELECT count(*) FROM duckdb_tables() WHERE table_name = 'kept_marker'").Single().Single());
    }
}

public sealed class UnreopenableIndexFileTests : IDisposable
{
    private const string Aborted = "Aborted.esp";

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("unreopenable-index-file")
        .WithPlugin(Aborted, mod => mod.Npcs.AddNew("AbortedNpc"))
        .Build();

    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly ILoggerFactory _loggers;
    private readonly string _indexFolder;
    private readonly OpenedIndex _index;
    private ForeignIndexHolder? _otherWindow;
    private bool _indexLocked;
    private readonly ConcurrentQueue<(string Prefix, Action Then)> _whenLogged = [];

    public UnreopenableIndexFileTests()
    {
        _loggers = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider([], entry =>
        {
            foreach (var (prefix, then) in _whenLogged.Where(hook => entry.Message.StartsWith(hook.Prefix, StringComparison.Ordinal))) then();
        })));
        _index = Indexes.Open(_holder, new AbortingDuckDbsCheckpoint(_fixture.InstanceRoot, Aborted, nthRead: 2), _loggers, _notifications);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
        _indexFolder = Path.GetDirectoryName(IndexFiles.In(_fixture.InstanceRoot)) ?? throw new InvalidOperationException("The index file has a folder.");
    }

    public void Dispose()
    {
        _otherWindow?.Dispose();
        if (_indexLocked) UnlockIndex();
        _index.Dispose();
        _fixture.Dispose();
        _loggers.Dispose();
    }

    [Fact, Kind(Kinds.Posix)]
    public void AFatalError_WhoseReopenFails_PublishesAFailedStatusThatSaysSo_NamingTheFatalErrorAndTheIndexFile()
    {
        KeepTheReopenFromOpeningOrReplacingTheFile();
        var before = _notifications.Notifications.Count;

        RewriteAborted();

        NextCheckSaysTheReopenFailed(before);
    }

    [Fact, Kind(Kinds.Posix)]
    public void AStoreInvalidatedBeforeTheCheck_WhoseReopenFails_PublishesAFailedStatusThatSaysSo_NamingTheFatalErrorAndTheIndexFile()
    {
        IndexFiles.Invalidate(_fixture.InstanceRoot);
        KeepTheReopenFromOpeningOrReplacingTheFile();
        var before = _notifications.Notifications.Count;

        NextCheckSaysTheReopenFailed(before);
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task AStoreInvalidatedBeforeANamedChange_WhoseReopenFails_StillFailsTheStatus_AfterTheNextNamedChange()
    {
        ReopenFailsOnANamedChange();
        var before = _notifications.Notifications.Count;

        await NextNamedChange();

        Waits.Reached(() => Told(before).Count > 0, "a status told after the named change");
        Assert.All(Told(before), told => Assert.True(SaysTheReopenFailed(told), $"{told.State}: {told.Message}"));
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task WhileTheNextNamedChangeTriesAFailedReopenAgain_TheStatusStillSaysTheReopenFailed()
    {
        ReopenFailsOnANamedChange();
        var before = _notifications.Notifications.Count;
        List<LoadOrderStatus> asTheStoreOpens = [];
        WhenLogged(Initializing, () =>
        {
            lock (asTheStoreOpens) asTheStoreOpens.Add(_index.Status);
        });

        await NextNamedChange();

        Waits.Reached(() => Told(before).Count > 0, "a status told after the named change");
        LoadOrderStatus opening;
        lock (asTheStoreOpens) opening = Assert.Single(asTheStoreOpens);
        Assert.True(SaysTheReopenFailed(opening), $"{opening.State}: {opening.Message}");
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task ARebuildThatStopsTheRetryOfAFailedReopen_ShowsItsOwnFailure()
    {
        ReopenFailsOnANamedChange();
        UnlockIndex();
        var gone = Path.Combine(_fixture.InstanceRoot, "no-such-instance");
        var stopping = new TaskCompletionSource();
        Task<StoreRebuildRefused?>? rebuild = null;
        WhenLogged("Asked the reconcile in flight to stop", () => stopping.TrySetResult());
        WhenFirstLogged(Initializing, () =>
        {
            Volatile.Write(ref rebuild, Task.Run(() => _index.Queries.RebuildStore(GameRelease.Fallout4, gone)));
            Waits.Signalled(stopping.Task.Wait, "the rebuild asking the retry to stop");
        });

        await NextNamedChange();

        Waits.Reached(() => Volatile.Read(ref rebuild) is not null, "the rebuild");
        Assert.Null(await rebuild.Require());
        Assert.Equal(LoadOrderState.Failed, _index.Status.State);
        Assert.Contains(gone, _index.Status.Message, StringComparison.Ordinal);
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task AReopenThatFailedOnANamedChange_IsTriedAgainByTheNextNamedChange_WhichClearsTheFailure()
    {
        ReopenFailsOnANamedChange();
        UnlockIndex();

        await NextNamedChange();

        _index.ReadyWithNoMessage();
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task AReopenThatFailedDuringACheck_IsTriedAgainByTheNextNamedChange_WhichClearsTheFailure()
    {
        IndexFiles.Invalidate(_fixture.InstanceRoot);
        KeepTheReopenFromOpeningOrReplacingTheFile();
        NextCheckSaysTheReopenFailed(_notifications.Notifications.Count);
        UnlockIndex();

        await NextNamedChange();

        _index.ReadyWithNoMessage();
    }

    [ForeignIndexHolderFact]
    public void AFatalErrorDuringTheCheck_WhoseReopenFindsAnotherWindowHoldingTheFile_IsHeldElsewhere_UntilARefreshOnceThatWindowCloses()
    {
        AnotherWindowTakesTheFileAsTheStoreOpens();
        var before = _notifications.Notifications.Count;

        RewriteAborted();

        NextCheckIsHeldElsewhere(before);
    }

    [ForeignIndexHolderFact]
    public void AStoreInvalidatedBeforeTheCheck_WhoseReopenFindsAnotherWindowHoldingTheFile_IsHeldElsewhere_UntilARefreshOnceThatWindowCloses()
    {
        IndexFiles.Invalidate(_fixture.InstanceRoot);
        AnotherWindowTakesTheFileAsTheStoreOpens();
        var before = _notifications.Notifications.Count;

        NextCheckIsHeldElsewhere(before);
    }

    private void WhenLogged(string prefix, Action then) => _whenLogged.Enqueue((prefix, then));

    private void WhenFirstLogged(string prefix, Action then)
    {
        var ran = 0;
        WhenLogged(prefix, () =>
        {
            if (Interlocked.Exchange(ref ran, 1) == 0) then();
        });
    }

    private void AnotherWindowTakesTheFileAsTheStoreOpens() =>
        WhenFirstLogged(Initializing, () => _otherWindow = ForeignIndexHolder.Hold(IndexFiles.In(_fixture.InstanceRoot)));

    private void KeepTheReopenFromOpeningOrReplacingTheFile()
    {
        FileModes.Set(IndexFiles.In(_fixture.InstanceRoot), "000");
        FileModes.Set(_indexFolder, "500");
        _indexLocked = true;
    }

    private void UnlockIndex()
    {
        FileModes.Set(_indexFolder, "700");
        FileModes.Set(IndexFiles.In(_fixture.InstanceRoot), "600");
        _indexLocked = false;
    }

    private void RewriteAborted()
    {
        var rewritten = new Fallout4Mod(ModKey.FromFileName(Aborted), Fallout4Release.Fallout4);
        rewritten.Npcs.AddNew("RewrittenNpc");
        rewritten.WriteToBinary(_fixture.Plugins.Single().Path);
    }

    private void NextCheckSaysTheReopenFailed(int before) =>
        _index.NextCheckThatMayFailUnsettledUntil(
            () => Told(before).Any(status => SaysTheReopenFailed(status) && status.Message is { } message && message.Contains("FATAL Error", StringComparison.Ordinal)),
            "a Failed status saying the reopen failed, naming the fatal error and the index file");

    private void ReopenFailsOnANamedChange()
    {
        IndexFiles.Invalidate(_fixture.InstanceRoot);
        KeepTheReopenFromOpeningOrReplacingTheFile();
        var before = _notifications.Notifications.Count;
        _index.SignalChange([_fixture.Plugins.Single().Key]);
        Waits.Reached(() => Told(before).Any(SaysTheReopenFailed), "a Failed status saying the reopen failed");
    }

    private const string Initializing = "Initializing record index";

    private Task NextNamedChange() => _index.NamedChange(_fixture.Plugins.Single().Key);

    private List<LoadOrderStatus> Told(int before) =>
        [.. _notifications.Since(before).OfType<LoadOrderStatusNotification>().Select(n => n.Status)];

    private static bool SaysTheReopenFailed(LoadOrderStatus status) =>
        status is { State: LoadOrderState.Failed, Message: { } message }
        && message.Contains("mEdit's record index was not reopened: ", StringComparison.Ordinal)
        && message.Contains("index.duckdb", StringComparison.Ordinal);

    private void NextCheckIsHeldElsewhere(int before)
    {
        LoadOrderStatus? Refused() => _notifications.Since(before).OfType<LoadOrderStatusNotification>()
            .FirstOrDefault(n => n.Status.State is LoadOrderState.HeldElsewhere or LoadOrderState.Failed)?.Status;

        _index.NextCheckThatMayFailUnsettledUntil(() => Refused() is not null, "the reopen's refusal");

        var refused = Refused().Require();
        Assert.Equal(LoadOrderState.HeldElsewhere, refused.State);
        Assert.Contains("another Modbench window", refused.Message, StringComparison.Ordinal);
        Assert.Contains("Close that window, then refresh.", refused.Message, StringComparison.Ordinal);
    }
}

public sealed class ValidateAtLoadTests : IDisposable
{
    private const string PluginName = "Fixture.esp";
    private const string NpcEditorId = "FixtureNpc";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _entry;
    private readonly string _formKey;

    public ValidateAtLoadTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("validate-at-load")
            .WithPlugin(PluginName, mod =>
            {
                npc = mod.Npcs.AddNew(NpcEditorId).FormKey;
                mod.Npcs.AddNew("UneditedNpc");
            }, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        _entry = _fixture.Plugins.Single();
        _formKey = npc.ToString();
    }

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public void AHandEditMadeWhileStopped_IsInTheLoadOrdersAnswer_WithoutReIndexingTheWholePlugin()
    {
        using (var first = Indexes.Reconciled(_fixture, _fixture.InstanceRoot))
        {
            _entry.HandEdit(
                first.DocumentOf(_formKey, _entry.Key), NpcEditorId, "EditedWhileStopped");
        }

        var holder = new LoadOrderHolder();
        var notifications = new InMemoryNotificationPublisher();
        using var restarted = Indexes.Open(holder, notifications: notifications);

        restarted.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

        Assert.Empty(restarted.Status.Failures);
        Assert.Equal("EditedWhileStopped", restarted.DocumentOf(_formKey, _entry.Key).EditorId);
        Assert.Equal([_formKey], Assert.Single(notifications.Notifications.OfType<RowsChangedNotification>()).Keys);
    }
}

public sealed class WarmReconcileTests
{
    [Fact]
    public void ALaunchWithNothingChanged_OpensHashesAndCountsNoPlugin_AndAdvancesTheSequenceOnlyForTheWinnerSweep()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("warm-same")
            .WithPlugin("A.esp", m => m.Npcs.AddNew("NpcA"))
            .WithPlugin("B.esp", m => m.Npcs.AddNew("NpcB"))
            .Build();
        long launched;
        using (var cold = Indexes.Open(holder, new CountingAdapter()))
        {
            cold.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
            launched = cold.Sequence;
        }

        var work = new CountingAdapter();
        using var warm = Indexes.Open(holder, work);
        warm.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        Assert.Empty(work.Opened);
        Assert.Empty(work.Hashed);
        Assert.Empty(work.Counted);
        Assert.Equal(launched + 1, warm.Sequence);
        Assert.Equal(LoadOrderState.Ready, warm.Status.State);
        Assert.Equal(["A.esp", "B.esp"], warm.Status.IndexedPlugins.Select(p => p.Name));
        Assert.True(warm.Status.ConflictsComputed);
        Assert.NotEmpty(warm.ListedIn(new PluginAddress("A.esp", PluginOrigin.DataDirectory)));
    }

    [Fact]
    public void AWarmLoadPastTheTimeArrivalsLandTogether_AdvancesProgressAsEachPluginIsRegistered()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("warm-during")
            .WithPlugin("A.esp").WithPlugin("B.esp").WithPlugin("C.esp")
            .Build();
        using (var cold = Indexes.Open(holder)) cold.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        var observed = new List<int>();
        var watching = new ProgressWatchingAdapter(observed);
        var clock = new LeapingClock();
        using var warm = Indexes.Open(holder, watching, timeProvider: clock);
        watching.Index = warm;

        clock.StartLeaping();
        warm.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        clock.StopLeaping();

        Assert.Equal([0, 1, 2], observed);
    }

    [Fact]
    public void AProfileSwitch_LandsThePluginsIndexedBeforeTogether_WithTheFiltersMatchesInThem()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("warm-switch")
            .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
            .WithPlugin("B.esp", mod => mod.Npcs.AddNew("FromB"))
            .WithPlugin("C.esp", mod => mod.Npcs.AddNew("FromC"))
            .Build();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        index.Reconcile(holder, data.DataFolder, data.Plugins.Take(1).ToList(), GameRelease.Fallout4, data.InstanceRoot);
        index.SetFilter("SELECT form_key FROM \"NPC_\"", "filter.sql");
        var switched = index.Sequence;

        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        Assert.Equal(switched + 2, index.Sequence);
        Assert.Equal(3, index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value().Total);
    }

    [Fact]
    public void ALaunchLandingItsCompiledPluginsLast_ReadsTheirDocumentStampsOnce()
    {
        using var data = new PluginFixtureBuilder("warm-trees-last")
            .WithPlugin("A.esp", m => m.Npcs.AddNew("NpcA"), origin: "ModA")
            .WithPlugin("B.esp", m => m.Npcs.AddNew("NpcB"), origin: "ModB")
            .WithPlugin("C.esp", m => m.Npcs.AddNew("NpcC"), origin: "ModC")
            .WithPlugin("D.esp", m => m.Npcs.AddNew("NpcD"), origin: "ModD")
            .BuildScattered();
        SourceMods.Init(data.Plugins.Single(p => p.Name == "C.esp"));
        SourceMods.Init(data.Plugins.Single(p => p.Name == "D.esp"));
        var trees = TestAdapters.Source(ClockPastEveryWrite);
        using (Indexes.Reconciled(data, data.InstanceRoot, source: trees)) { }

        var clock = new LeapingClock();
        var holder = new LoadOrderHolder();
        using var warm = Indexes.Open(holder, new QueryLoggingAdapter(data.InstanceRoot), timeProvider: clock, source: trees);
        clock.StartLeaping();
        warm.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        clock.StopLeaping();

        Assert.Equal(1, IndexFiles.StartedCount(data.InstanceRoot, "AS plugin, unnest($2::VARCHAR[]) AS origin) k"));
        Assert.Equal(4, warm.Status.IndexedPlugins.Count);
    }

    [Fact]
    public void ACheckAfterAnEdit_ReadsStampsInFewerQueriesThanThereArePlugins()
    {
        var npc = "";
        using var data = new PluginFixtureBuilder("check-stamps-once")
            .WithPlugin("A.esp", m => m.Npcs.AddNew("NpcA"), origin: "ModA")
            .WithPlugin("B.esp", m => npc = m.Npcs.AddNew("NpcB").FormKey.ToString(), origin: "ModB")
            .WithPlugin("C.esp", m => m.Npcs.AddNew("NpcC"), origin: "ModC")
            .WithPlugin("D.esp", m => m.Npcs.AddNew("NpcD"), origin: "ModD")
            .BuildScattered();
        var edited = data.Plugins.Single(p => p.Name == "B.esp");
        SourceMods.Init(edited);
        using var index = Indexes.Reconciled(data, data.InstanceRoot);
        IndexFiles.LogQueries(data.InstanceRoot);

        edited.HandEdit(index.DocumentOf(npc, edited.Key), "\"NpcB\"", "\"EditedB\"");
        index.SignalChange();
        Waits.Reached(() => index.DocumentOf(npc, edited.Key).EditorId == "EditedB", "the edit reaching reads");
        Waits.Reached(() => index.Status.State == LoadOrderState.Ready, "the check ending");

        Assert.True(IndexFiles.StartedCount(data.InstanceRoot, "SELECT plugin, origin, derived_from FROM") < data.Plugins.Count);
    }

    private sealed class QueryLoggingAdapter(string instanceRoot) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        private int _logging;

        public override bool Exists(string pluginPath)
        {
            if (Interlocked.Exchange(ref _logging, 1) == 0) IndexFiles.LogQueries(instanceRoot);
            return base.Exists(pluginPath);
        }
    }

    private static readonly FakeTimeProvider ClockPastEveryWrite = new(TimeProvider.System.GetUtcNow() + TimeSpan.FromHours(1));

    [Fact]
    public void APluginClaimedJustAfterItWasWritten_IsHashedByTheNextLaunchAlone()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("warm-restamped")
            .WithPlugin("A.esp", m => m.Npcs.AddNew("NpcA"))
            .Build();
        var clockStoppedAtTheWrite = new MutagenPluginAdapter(new FakeTimeProvider(TimeProvider.System.GetUtcNow()));
        using (var cold = Indexes.Open(holder, clockStoppedAtTheWrite)) cold.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        var next = new CountingAdapter();
        using (var launch = Indexes.Open(holder, next)) launch.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        var after = new CountingAdapter();
        using (var launch = Indexes.Open(holder, after)) launch.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        Assert.Equal(["A.esp"], next.Hashed.Distinct());
        Assert.Empty(after.Hashed);
    }

    [Fact]
    public async Task APluginReadWholeAgain_SweepsTheWinnersOfItsOwnRecordsAlone()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("whole-read-sweep")
            .WithPlugin("A.esp", m => m.Npcs.AddNew("NpcA"))
            .WithPlugin("B.esp", m => m.Npcs.AddNew("NpcB"))
            .Build();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        var b = data.Plugins.Single(p => p.Name == "B.esp");
        PluginBinaries.Rewrite(b.Path, m => m.Npcs.AddNew("NpcBAgain"));
        IndexFiles.LogQueries(data.InstanceRoot);

        Assert.Null(await index.Queries.Hold([HandedPlugin.ReadBack(b.Key)], CancellationToken.None));

        Assert.Equal(["NpcBAgain"], index.ListedIn(b.Key).Select(r => r.EditorId));
        Assert.True(IndexFiles.Started(data.InstanceRoot, "DELETE FROM winners WHERE form_key IN"));
        Assert.False(IndexFiles.Started(data.InstanceRoot, "DELETE FROM winners WHERE TRUE"));
    }

    [Fact]
    public void ALaunchAfterAPluginChangedOnDisk_HashesIt_AndReadsItAgain()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("warm-rehashed")
            .WithPlugin("A.esp", m => m.Npcs.AddNew("NpcA"))
            .WithPlugin("B.esp", m => m.Npcs.AddNew("NpcB"))
            .Build();
        using (var cold = Indexes.Open(holder, new CountingAdapter())) cold.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        var b = data.Plugins.Single(p => p.Name == "B.esp");
        PluginBinaries.Rewrite(b.Path, m => m.Npcs.AddNew("NpcBAgain"));

        var hashes = new CountingAdapter();
        using var warm = Indexes.Open(holder, hashes);
        warm.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        Assert.Equal(["B.esp"], hashes.Hashed.Distinct());
        Assert.Equal(["NpcBAgain"], warm.ListedIn(b.Key).Select(r => r.EditorId));
    }

    private sealed class CountingAdapter() : DelegatingPluginAdapter(new MutagenPluginAdapter(ClockPastEveryWrite))
    {
        public List<string> Hashed { get; } = [];

        public List<string> Counted { get; } = [];

        public List<string> Opened { get; } = [];

        private static void Add(List<string> work, string path)
        {
            lock (work) work.Add(Path.GetFileName(path));
        }

        public override string? HashOf(string pluginPath)
        {
            Add(Hashed, pluginPath);
            return base.HashOf(pluginPath);
        }

        public override Answer<(int Count, PluginFailure? Unreachable), PluginFailure> CountRecords(
            ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles)
        {
            Add(Counted, modPath.Path);
            return base.CountRecords(modPath, loadOrder, pluginSourceStyles);
        }

        public override Answer<IPluginDocuments, PluginFailure> OpenDocuments(
            ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas, PluginStrings strings,
            IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles)
        {
            Add(Opened, modPath.Path);
            return base.OpenDocuments(modPath, loadOrder, schemas, strings, pluginSourceStyles);
        }
    }

    [Fact]
    public void ALaunchThatReordersThePlugins_CheckpointsOnceForTheWinnerSweep()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("warm-reordered")
            .WithPlugin("A.esp").WithPlugin("B.esp").WithPlugin("C.esp")
            .Build();
        using (var cold = Indexes.Open(holder)) cold.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        var log = new List<LogEntry>();
        using var loggers = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider(log)));

        using (var warm = Indexes.Open(holder, loggerFactory: loggers))
        {
            warm.Reconcile(holder, data.DataFolder, [.. data.Plugins.Select((p, at) => p with { Line = data.Plugins.Count - at })], GameRelease.Fallout4, data.InstanceRoot);
            Waits.Reached(() => { lock (log) return log.Exists(e => e.Message.StartsWith("Checkpointed the record index", StringComparison.Ordinal)); }, "the checkpoint");
        }

        lock (log) Assert.Single(log, e => e.Message.StartsWith("Checkpointed the record index", StringComparison.Ordinal));
    }

    private sealed class ProgressWatchingAdapter(List<int> observed) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public OpenedIndex? Index { get; set; }

        public override Answer<PluginContent, PluginFailure> ReadContent(
            ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles)
        {
            var index = Index
                ?? throw new InvalidOperationException("Expected the adapter's Index to be set before any open.");
            observed.Add(index.Status.IndexedPlugins.Count);
            return base.ReadContent(modPath, loadOrder, strings, pluginSourceStyles);
        }
    }

    [Fact]
    public void APluginTheIndexHasNeverSeen_IsIndexedBesideTheRegisteredOnes()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("warm-new")
            .WithPlugin("A.esp", m => m.Npcs.AddNew("NpcA"))
            .WithPlugin("B.esp", listed: false)
            .Build();
        using (var cold = Indexes.Open(holder)) cold.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        var withB = data.Plugins.Append(new LoadOrderEntry("B.esp", Path.Combine(data.DataFolder, "B.esp"), PluginOrigin.DataDirectory, Line: 99, Enabled: true, Winning: true)).ToList();

        using var opens = new GatedPluginAdapter();
        using var warm = Indexes.Open(holder, opens);
        warm.Reconcile(holder, data.DataFolder, withB, GameRelease.Fallout4, data.InstanceRoot);

        Assert.Equal(["B.esp"], opens.Opened);
        Assert.NotEmpty(warm.ListedIn(new PluginAddress("A.esp", PluginOrigin.DataDirectory)));
        Assert.Equal(LoadOrderState.Ready, warm.Status.State);
    }
}
