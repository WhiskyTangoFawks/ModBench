using System.Collections.Concurrent;
using MEditService.Commands.Edits;
using MEditService.LoadOrder;
using MEditService.SourceAdapter;

namespace MEditService.Commands;

/// <summary>A write Modbench makes to plugin source itself, told before it touches the disk and handed once it has (ADR-0029),
/// as a language client tells its server of the files it will delete.</summary>
public sealed class OwnWritesHandler
{
    private readonly ISourceAdapter _source;
    private readonly LoadOrderHolder _loadOrder;
    private readonly HeldWrites _held;
    private readonly ConcurrentDictionary<Guid, (IDisposable Writing, IReadOnlyList<string> Paths)> _writing = new();

    // Internal so only CommandHandlers.AddCommandHandlers builds one, like every other handler.
    internal OwnWritesHandler(ISourceAdapter source, LoadOrderHolder loadOrder, HeldWrites held) =>
        (_source, _loadOrder, _held) = (source, loadOrder, held);

    /// <summary>A write about to touch the absolute <paramref name="paths"/>, and the identity its end names.</summary>
    public Guid Begin(IReadOnlyList<string> paths)
    {
        var id = Guid.NewGuid();
        _writing[id] = (_held.Writing(HandedPlugins.Naming(_source, _loadOrder.Current, paths, [])), paths);
        return id;
    }

    /// <summary>The write <paramref name="id"/> names is on disk: answers once the record index holds it. False when no such write
    /// is begun.</summary>
    public async Task<bool> End(Guid id, CancellationToken cancel)
    {
        if (!_writing.TryRemove(id, out var write)) return false;
        Task hand;
        using (write.Writing) hand = _held.Hand(HandedPlugins.Naming(_source, _loadOrder.Current, write.Paths, []), cancel);
        await hand.ConfigureAwait(false);
        return true;
    }
}
