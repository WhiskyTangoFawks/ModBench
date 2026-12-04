using System.Collections.Concurrent;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.SourceAdapter;
using Microsoft.Extensions.Logging;

namespace MEditService.Commands.Edits;

/// <summary>Writes Modbench makes to plugin source itself, told before they touch the disk (ADR-0029). One whose end does not
/// come within a lease is handed as it stands, saying so, and handed again once it ends.</summary>
internal sealed class ToldWrites(ISourceAdapter source, LoadOrderHolder loadOrder, HeldWrites held, TimeProvider time, ILogger<ToldWrites> logger)
{
    private static readonly TimeSpan Lease = TimeSpan.FromMinutes(1);
    private readonly ConcurrentDictionary<Guid, (IDisposable Writing, IReadOnlyList<string> Paths, ITimer Lease)> _writing = new();
    private readonly ConcurrentDictionary<Guid, IReadOnlyList<string>> _lapsed = new();

    public void Begin(Guid id, IReadOnlyList<string> paths)
    {
        var writing = held.Writing(Naming(paths));
        var lease = time.CreateTimer(state => _ = Lapse(id), null, Lease, Timeout.InfiniteTimeSpan);
        if (_writing.TryAdd(id, (writing, paths, lease))) return;
        lease.Dispose();
        writing.Dispose();
    }

    /// <summary>Answers once the record index holds the write; false when no write <paramref name="id"/> names was begun.</summary>
    public async Task<bool> End(Guid id, CancellationToken cancel)
    {
        if (_writing.TryRemove(id, out var write))
        {
            await write.Lease.DisposeAsync().ConfigureAwait(false);
            await Handed(write.Writing, write.Paths, cancel).ConfigureAwait(false);
            return true;
        }
        if (!_lapsed.TryRemove(id, out var paths)) return false;
        await held.Hand(Naming(paths), cancel).ConfigureAwait(false);
        return true;
    }

    // A writer still writing would hold its plugins from every check meanwhile, and one whose process went, for good.
    private async Task Lapse(Guid id)
    {
        if (!_writing.TryGetValue(id, out var write)) return;
        _lapsed[id] = write.Paths;
        if (!_writing.TryRemove(id, out _))
        {
            _lapsed.TryRemove(id, out _);
            return;
        }
        logger.LogWarning(
            "A write Modbench told did not end within {Lease}: the record index reads {Paths} as they stand now, and again once it ends",
            Lease, write.Paths);
        await Handed(write.Writing, write.Paths, CancellationToken.None).ConfigureAwait(false);
    }

    private async Task Handed(IDisposable writing, IReadOnlyList<string> paths, CancellationToken cancel)
    {
        Task hand;
        using (writing) hand = held.Hand(Naming(paths), cancel);
        await hand.ConfigureAwait(false);
    }

    private List<HandedPlugin>? Naming(IReadOnlyList<string> paths) => HandedPlugins.Naming(source, loadOrder.Current, paths, []);
}
