using System.Collections.Concurrent;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;

namespace MEditService.Commands.Edits;

/// <summary>Writes Modbench makes to plugin source itself, told before they touch the disk (ADR-0029).</summary>
internal sealed class ToldWrites(ISourceAdapter source, LoadOrderHolder loadOrder, HeldWrites held)
{
    private readonly ConcurrentDictionary<Guid, (HeldWrites.OwnWrite Writing, IReadOnlyList<string> Paths)> _open = new();

    // Ended before their begin arrived, so the begin holds nothing.
    private readonly ConcurrentDictionary<Guid, bool> _endedFirst = new();

    public void Begin(Guid id, IReadOnlyList<string> paths)
    {
        if (_endedFirst.TryRemove(id, out _)) return;
        var writing = held.Writing(Naming(paths));
        if (!_open.TryAdd(id, (writing, paths))) writing.Dispose();
    }

    /// <summary>Answers once the record index holds the write.</summary>
    public async Task<Answer<Guid, OwnWriteRefused>> End(Guid id, CancellationToken cancel)
    {
        if (!_open.TryRemove(id, out var write))
        {
            _endedFirst.TryAdd(id, true);
            return new OwnWriteRefused("No write is open under the identity.");
        }
        await write.Writing.Handed(Naming(write.Paths), cancel).ConfigureAwait(false);
        return id;
    }

    private List<HandedPlugin>? Naming(IReadOnlyList<string> paths) => HandedPlugins.Naming(source, loadOrder.Current, paths, []);
}

/// <summary>Why a told write's end was refused (ADR-0019).</summary>
public sealed record OwnWriteRefused(string Message);
