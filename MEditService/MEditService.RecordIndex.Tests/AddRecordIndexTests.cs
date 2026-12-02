using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using static MEditService.RecordIndex.Tests.TestSupport.LongPluginRead;

namespace MEditService.RecordIndex.Tests;

public sealed class IndexFileMemoryLimitTests : InstanceOfModPlugins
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

public sealed class IndexDisposalDuringAReadTests
{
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

public sealed class DuckDbThreadsTests : MadeUpMasterAndLater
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
