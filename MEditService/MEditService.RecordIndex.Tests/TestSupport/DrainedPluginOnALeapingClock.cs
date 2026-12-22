using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class DrainedPluginOnALeapingClock : IDisposable
{
    private const string Plugin = "Drained.esp";

    protected const string NotReopened =
        "mEdit's record index was not reopened: a read of it was still open after 120s. It is retried at the next check of the disk.";

    private protected readonly PluginFixtureData _fixture = new PluginFixtureBuilder("drained-plugin-on-a-leaping-clock")
        .WithPlugin(Plugin, mod => mod.Npcs.AddNew("DrainedNpc"))
        .Build();

    private protected readonly LoadOrderHolder _holder = new();
    private protected readonly LeapingClock _clock = new();
    private protected readonly OpenedIndex _index;
    private readonly CancellationTokenSource _readLeft = new();

    protected DrainedPluginOnALeapingClock()
    {
        _index = OpenIndex(_holder);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _clock.StopLeaping();
        _readLeft.Cancel();
        _readLeft.Dispose();
        _index.Dispose();
        _fixture.Dispose();
    }

    private protected OpenedIndex OpenIndex(LoadOrderHolder holder, AbortingTreeSource? source = null) =>
        Indexes.Open(holder, new MutagenPluginAdapter(TimeProvider.System), timeProvider: _clock, source: source);

    private protected PluginAddress Key => _fixture.Plugins.Single().Key;

    private protected async Task<Task> AReadOutlivingEveryDrain(OpenedIndex index, string instanceRoot)
    {
        index.Queries.Selected("SELECT 1 AS n");
        IndexFiles.LogQueries(instanceRoot);
        var read = Task.Run(() => index.Queries.SelectRows(AbandonedSelectTests.ForeverSelect, null, _readLeft.Token));
        await Waits.ReachedAsync(() => Task.FromResult(IndexFiles.Started(instanceRoot, AbandonedSelectTests.ForeverSelect)), "the read running");
        _clock.StartLeaping();
        return read;
    }

    private protected async Task ReadEnds(Task read)
    {
        _clock.StopLeaping();
        Assert.False(read.IsCompleted, "The drain ended the read it waits for.");
        await _readLeft.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => read.WaitAsync(Waits.Patience));
    }

    private protected void AwaitNotReopened() =>
        Waits.Reached(() => _index.Status is { State: LoadOrderState.Failed, Message: NotReopened }, "the status saying the record index was not reopened");
}
