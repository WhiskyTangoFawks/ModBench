using System.Runtime.CompilerServices;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests;

public sealed class IngestRetentionTests : IDisposable
{
    private const string Plugin = "Streamed.esp";
    private const string Target = "000800:Streamed.esp";
    private const int MegabyteRecordCount = 160;
    private const int MegabyteEditorId = 1 << 20;
    private const int ReferringRecordCount = 6_000;
    private const string MemoryTheIngestsRowsOutgrow = "5MB";

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("streamed-ingest").WithPlugin(Plugin).Build();

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public void APluginsIngest_LetsGoOfARecordItHasWritten_BeforeItReadsThePluginsLast()
    {
        using var documents = new MegabyteRecords();

        using var index = Indexes.Reconciled(_fixture, adapter: new StreamedAdapter(documents));

        Assert.Equal(MegabyteRecordCount, index.Queries.GetReferencesInActiveOrCompiledPlugins(Target).Value().Count);
        Assert.False(documents.FirstHeldAtTheLast);
    }

    [Fact]
    public void AfterAPluginsIngest_AReadAnswersInAMemoryLimitTheIngestsRowsOutgrow()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter((Plugin, ReferringRecords)));
        Waits.Reached(() => index.Status is { State: LoadOrderState.Ready, Validating: false }, "the index at rest");
        IndexFiles.Execute(_fixture.InstanceRoot, $"SET GLOBAL memory_limit = '{MemoryTheIngestsRowsOutgrow}'");

        IReadOnlyList<ReferenceResult>? references = null;
        Waits.Reached(() => index.Queries.GetReferencesInActiveOrCompiledPlugins(Target).Holds(out references, out _), "a read in the memory limit");

        Assert.Equal(ReferringRecordCount, references?.Count);
    }

    private static IEnumerable<PluginDocument> ReferringRecords()
    {
        for (var i = 1; i <= ReferringRecordCount; i++)
        {
            var formKey = $"{0x800 + i:X6}:{Plugin}";
            yield return new PluginDocument("npc_", formKey, $$"""{"FormKey": "{{formKey}}", "Keywords": ["{{Target}}"]}""");
        }
    }

    private sealed class StreamedAdapter(IPluginDocuments documents) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override Answer<IPluginDocuments, PluginFailure> OpenDocuments(
            ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas,
            PluginStrings strings) =>
            RequireExtensions.AnswerOf(() => documents);
    }

    private sealed class MegabyteRecords : IPluginDocuments
    {
        public bool? FirstHeldAtTheLast { get; private set; }

        public PluginDocument Header => new("header", $"000000:{Plugin}", "{}");

        public IReadOnlyList<RecordTypeFailure> Failures => [];

        public IEnumerable<PluginDocument> Records
        {
            get
            {
                var first = new WeakReference(null);
                for (var i = 0; i < MegabyteRecordCount; i++)
                {
                    if (i == MegabyteRecordCount - 1) FirstHeldAtTheLast = IsHeld(first);
                    var document = ReferringUnderAFormKeyBuiltAtRunTime(i);
                    if (i == 0) first.Target = document.FormKey;
                    yield return document;
                }
            }
        }

        private static PluginDocument ReferringUnderAFormKeyBuiltAtRunTime(int i)
        {
            var formKey = $"{0x900 + i:X6}:{Plugin}";
            return new PluginDocument(
                "npc_", formKey,
                $$"""{"FormKey": "{{formKey}}", "EditorID": "{{new string('E', MegabyteEditorId)}}", "Keywords": ["{{Target}}"]}""");
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static bool IsHeld(WeakReference weak)
        {
            GC.Collect();
            GC.WaitForPendingFinalizers();
            GC.Collect();
            return weak.IsAlive;
        }

        public void Dispose()
        {
        }
    }
}

public sealed partial class PersistentIndexTests
{
    [Fact]
    public void TheIndexFile_HoldsDuckDbToAGigabyte_WhateverTheMachineHas()
    {
        var alpha = WriteARealPluginHoldingOneNpcIntoItsOwnModFolder("Alpha.esp", "NpcAlpha", 0);

        using var launched = Launched([alpha]);

        var setting = Assert.Single(launched.Index.Queries.Selected("SELECT current_setting('memory_limit') AS memory_limit"));
        Assert.Equal("953.6 MiB", setting.GetProperty("memory_limit").GetString());
    }
}

public partial class PluginReadInterruptionTests
{
    private const int LongPluginRecords = 400;

    private static PluginFixtureData LongPlugin(string name) =>
        new PluginFixtureBuilder(name)
            .WithPlugin("Long.esp", mod =>
            {
                for (var i = 0; i < LongPluginRecords; i++) mod.Npcs.AddNew($"LongNPC{i}");
            })
            .Build();

    [Fact]
    public async Task DisposingTheIndexWhileItReadsAPlugin_StopsTheReadPartway()
    {
        using var fixture = LongPlugin("read-disposal");
        var log = new List<LogEntry>();
        using var loggers = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider(log)));
        var holder = new LoadOrderHolder();
        var reading = new TaskCompletionSource();
        var askedOnward = 0;
        using var index = Indexes.Open(holder, new PartwayAdapter(afterRecords: 2, () =>
        {
            reading.TrySetResult();
            Waits.Reached(() => { lock (log) return log.Exists(e => e.Message == "Asked the reconcile in flight to stop"); }, "the disposal asking the read to stop");
        }, thenEachRecord: () => askedOnward++), loggerFactory: loggers);
        holder.Apply(SnapshotPlugins.Snapshot(fixture.DataFolder, instanceRoot: null, GameRelease.Fallout4, fixture.Plugins));
        await reading.Task.WaitAsync(TimeSpan.FromSeconds(30));

        await Task.Run(index.Dispose).WaitAsync(Waits.Patience);

        Assert.True(askedOnward < LongPluginRecords - 2, $"The read asked for {askedOnward} records after the disposal began.");
    }

    [Fact]
    public async Task DisposingTheIndexWhileAReadIgnoresIt_WaitsForTheRead_OnlyUntilTheCloseLimit()
    {
        using var fixture = LongPlugin("read-ignores-disposal");
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero));
        var holder = new LoadOrderHolder();
        var reading = new TaskCompletionSource();
        using var stuck = new ManualResetEventSlim();
        using var index = Indexes.Open(holder, new PartwayAdapter(afterRecords: 2, () =>
        {
            reading.TrySetResult();
            Waits.Signalled(stuck.Wait, "the stuck read's release");
        }), timeProvider: clock);
        try
        {
            holder.Apply(SnapshotPlugins.Snapshot(fixture.DataFolder, instanceRoot: null, GameRelease.Fallout4, fixture.Plugins));
            await reading.Task.WaitAsync(TimeSpan.FromSeconds(30));

            var disposing = Task.Run(index.Dispose);

            await Task.Delay(TimeSpan.FromMilliseconds(300));
            Assert.False(disposing.IsCompleted, "the close waiting for the read");
            clock.Advance(TimeSpan.FromSeconds(10));
            await disposing.WaitAsync(Waits.Patience);
        }
        finally
        {
            stuck.Set();
        }
    }
}

public sealed class ReReadMemoryTests : IDisposable
{
    private const string Plugin = "Referring.esp";
    private const int RecordCount = 12_000;
    private const int ReferencesPerRecord = 50;
    private const long MemoryLimit = 32_000_000;

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("re-read-memory").WithPlugin(Plugin).Build();
    private readonly LoadOrderHolder _holder = new();

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public void APluginWhoseReferencesOutgrowDuckDbsMemoryLimit_IsReadAndReadAgainWhole()
    {
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Open(_holder, new LinkingAdapter(Plugin, Records), notifications: notifications, memoryLimit: MemoryLimit);
        index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
        Assert.Equal((LoadOrderState.Ready, null, ""), Answer(index));

        var before = notifications.Notifications.Count;
        var readAgain = Touched(_fixture.Plugins.Single());
        index.NextCheckUntil(
            () => notifications.Since(before).Any(n => readAgain(n) || FailureNamed(Plugin)(n) || StatusFailed(n)),
            "the plugin read again");

        Assert.Equal((LoadOrderState.Ready, null, ""), Answer(index));
        Assert.Equal(ReferencesPerRecord, index.Queries.GetReferencesInActiveOrCompiledPlugins(Target(0)).Value().Count);
    }

    private static (LoadOrderState, string?, string) Answer(OpenedIndex index) =>
        (index.Status.State, index.Status.Message, string.Join("; ", index.Status.Failures.Select(f => f.Reason)));

    private static string Target(int i) => $"{0x800 + i:X6}:{Plugin}";

    private IEnumerable<(string, IEnumerable<string>)> Records()
    {
        for (var i = 0; i < RecordCount; i++)
            yield return ($"{0x800 + RecordCount + i:X6}:{Plugin}", Enumerable.Range(0, ReferencesPerRecord).Select(j => Target((i + j * 7919) % RecordCount)));
    }
}

public sealed class RecordIndexRegistrationTests
{
    [Fact]
    public async Task ALoadOrderSentBeforeTheFirstQuery_IsReconciledOnceTheHostHasStarted()
    {
        var holder = new LoadOrderHolder();
        using var fixture = new PluginFixtureBuilder("registration-startup")
            .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
            .Build();
        await using var provider = Indexes.Container(holder);
        await Assert.Single(provider.GetServices<IHostedService>()).StartAsync(CancellationToken.None);

        var version = holder.Apply(SnapshotPlugins.Snapshot(fixture.DataFolder, null, GameRelease.Fallout4, fixture.Plugins));

        var records = provider.GetRequiredService<IQueries>();
        Waits.Reached(() => records.GetStatus().Version >= version, "the status answering the arrival");
        Assert.Equal(LoadOrderState.Ready, records.GetStatus().State);
    }
}

public sealed partial class StreamedSelectTests
{
    [Theory]
    [InlineData(100_000_000, "1")]
    [InlineData(500_000_000, "2")]
    public void TheRecordIndex_RunsADuckDbThreadPer250MbOfItsMemoryLimit_AndAtLeastOne(long memoryLimit, string threads)
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, memoryLimit: memoryLimit);

        Assert.Equal(threads, index.Queries.Selected("SELECT current_setting('threads')::VARCHAR AS n").Single().GetProperty("n").GetString());
    }
}
