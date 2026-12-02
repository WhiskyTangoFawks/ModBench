using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests;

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

public sealed partial class LoadOrderIndexingTests
{
    [Fact]
    public void TheActivePlugins_AreCountedBesideEveryPlugin()
    {
        using var data = new PluginFixtureBuilder("status-active")
            .WithPlugin("A.esp").WithPlugin("B.esp", enabled: false).WithPlugin("C.esp")
            .Build();
        using var index = Indexes.Reconciled(data);

        Assert.Equal(3, index.Status.TotalPlugins);
        Assert.Equal(2, index.Status.ActivePlugins);
    }
}

public partial class PluginReadInterruptionTests
{
    [Fact]
    public void ANewerSnapshotWhileItReadsAPlugin_LetsThatReadFinish()
    {
        using var fixture = LongPlugin("read-newer-snapshot");
        var holder = new LoadOrderHolder();
        var reads = 0;
        var aNewerSnapshotOnTheFirstRead = Faults.InTurn(() => holder.Apply(holder.Current));
        using var index = Indexes.Open(holder, new PartwayAdapter(
            afterRecords: 2,
            () =>
            {
                Interlocked.Increment(ref reads);
                aNewerSnapshotOnTheFirstRead();
            }));

        holder.Apply(SnapshotPlugins.Snapshot(fixture.DataFolder, instanceRoot: null, GameRelease.Fallout4, fixture.Plugins));
        Waits.Reached(
            () => index.Status.State != LoadOrderState.Reconciling && index.Status.IndexedPlugins.Any(p => p.Name == "Long.esp"),
            "Long.esp indexed");

        Assert.Equal(1, reads);
    }

    [Theory]
    [InlineData(typeof(InvalidOperationException))]
    [InlineData(typeof(OperationCanceledException))]
    public void IndexingThatThrowsPartway_CommitsNoPartialRows(Type thrownType)
    {
        using var fixture = new PluginFixtureBuilder("index-atomicity")
            .WithPlugin("Atomic.esp", mod =>
            {
                mod.Npcs.AddNew("AtomicNPC1");
                mod.Npcs.AddNew("AtomicNPC2");
                mod.Npcs.AddNew("AtomicNPC3");
            })
            .Build();
        var key = new PluginAddress("Atomic.esp", PluginOrigin.DataDirectory);
        using var index = Indexes.Reconciled(fixture, adapter: new PartwayAdapter(
            afterRecords: 2, () => throw Faults.Of(thrownType)));

        Assert.Contains(index.Status.Failures, f => f.Name == "Atomic.esp");
        Assert.DoesNotContain(index.Status.IndexedPlugins, p => p.Name == "Atomic.esp");
        Assert.Equal(0, index.CountOf(key, "npc_"));
        Assert.Empty(index.ListedIn(key));
        Assert.Empty(index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value().Items);
    }
}

public sealed partial class SourceIngestTests
{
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
}
