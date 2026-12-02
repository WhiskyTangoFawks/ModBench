using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class DrainedPluginOnALeapingClock : IDisposable
{
    private const string Plugin = "Drained.esp";

    private const string SlowReadsOwnText = "steps(n)";

    private const string SecondsLongReadOnOneCore =
        $"WITH RECURSIVE {SlowReadsOwnText} AS (SELECT 1 UNION ALL SELECT n + 1 FROM steps WHERE n < 20000) SELECT count(*) AS n FROM steps";

    protected const string NotReopened =
        "mEdit's record index was not reopened: a read of it was still open after 120s. It is retried at the next check of the disk.";

    private protected readonly PluginFixtureData _fixture = new PluginFixtureBuilder("drained-plugin-on-a-leaping-clock")
        .WithPlugin(Plugin, mod => mod.Npcs.AddNew("DrainedNpc"))
        .Build();

    private protected readonly LoadOrderHolder _holder = new();
    private protected readonly LeapingClock _clock = new();
    private protected readonly OpenedIndex _index;

    protected DrainedPluginOnALeapingClock()
    {
        _index = OpenIndex(_holder);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _clock.StopLeaping();
        _index.Dispose();
        _fixture.Dispose();
    }

    private protected OpenedIndex OpenIndex(LoadOrderHolder holder, AbortingTreeSource? source = null) =>
        Indexes.Open(holder, new MutagenPluginAdapter(TimeProvider.System), timeProvider: _clock, source: source);

    private protected PluginAddress Key => _fixture.Plugins.Single().Key;

    private static bool AnswersEveryRow(OpenedIndex index, string sql)
    {
        if (!index.Queries.SelectRows(sql).Holds(out var rows, out _)) return false;
        using (rows) return rows.Rows().All(row => row.Holds(out _, out _));
    }

    private protected async Task<Task<bool>> AReadOutlivingEveryDrain(OpenedIndex index, string instanceRoot)
    {
        index.Queries.Selected("SELECT 1 AS n");
        IndexFiles.LogQueries(instanceRoot);
        var read = Task.Run(() => AnswersEveryRow(index, SecondsLongReadOnOneCore));
        await Waits.ReachedAsync(() => Task.FromResult(read.IsCompleted || IndexFiles.Started(instanceRoot, SlowReadsOwnText)), "the slow read starting");
        Assert.False(read.IsCompleted, "The slow read ended before the drain it is meant to outlive.");
        _clock.StartLeaping();
        return read;
    }

    private protected async Task ReadEnds(Task<bool> read)
    {
        _clock.StopLeaping();
        Assert.True(await read.WaitAsync(Waits.Patience), "The slow read was refused.");
    }

    private protected void AwaitNotReopened() =>
        Waits.Reached(() => _index.Status is { State: LoadOrderState.Failed, Message: NotReopened }, "the status saying the record index was not reopened");
}
