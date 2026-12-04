using System.Collections.Concurrent;
using MEditService.LoadOrder;
using MEditService.SourceAdapter;

namespace MEditService.Commands.Edits;

/// <summary>Writes Modbench makes to plugin source itself, told before they touch the disk (ADR-0029). One whose end never
/// comes, as when its process went, ends on its own after a lease.</summary>
internal sealed class ToldWrites(ISourceAdapter source, LoadOrderHolder loadOrder, HeldWrites held, TimeProvider time)
{
    private static readonly TimeSpan Lease = TimeSpan.FromMinutes(1);
    private readonly ConcurrentDictionary<Guid, (IDisposable Writing, IReadOnlyList<string> Paths, ITimer Lease)> _writing = new();

    public void Begin(Guid id, IReadOnlyList<string> paths)
    {
        var writing = held.Writing(HandedPlugins.Naming(source, loadOrder.Current, paths, []));
        var lease = time.CreateTimer(state => _ = End(id, CancellationToken.None), null, Lease, Timeout.InfiniteTimeSpan);
        if (_writing.TryAdd(id, (writing, paths, lease))) return;
        lease.Dispose();
        writing.Dispose();
    }

    /// <summary>Answers once the record index holds the write; false when no write <paramref name="id"/> names is begun.</summary>
    public async Task<bool> End(Guid id, CancellationToken cancel)
    {
        if (!_writing.TryRemove(id, out var write)) return false;
        await write.Lease.DisposeAsync().ConfigureAwait(false);
        Task hand;
        using (write.Writing) hand = held.Hand(HandedPlugins.Naming(source, loadOrder.Current, write.Paths, []), cancel);
        await hand.ConfigureAwait(false);
        return true;
    }
}
