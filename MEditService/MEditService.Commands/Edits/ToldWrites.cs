using System.Collections.Concurrent;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;

namespace MEditService.Commands.Edits;

/// <summary>Writes Modbench makes itself to plugin source, or to a folder that holds plugins, told before they touch the disk
/// (ADR-0029).</summary>
internal sealed class ToldWrites(ISourceAdapter source, IPluginAdapter plugins, LoadOrderHolder loadOrder, HeldWrites held)
{
    // A write open under its identity, or null for the end that came before its begin, so a late begin holds nothing.
    private readonly ConcurrentDictionary<Guid, (HeldWrites.OwnWrite Writing, IReadOnlyList<string> Paths)?> _told = new();

    public void Begin(Guid id, IReadOnlyList<string> paths)
    {
        var endedFirst = new KeyValuePair<Guid, (HeldWrites.OwnWrite, IReadOnlyList<string>)?>(id, null);
        if (_told.TryRemove(endedFirst)) return;
        var writing = held.Writing(Naming(paths));
        if (_told.TryAdd(id, (writing, paths))) return;
        // An end that came while this begin named its plugins.
        writing.Dispose();
        _told.TryRemove(endedFirst);
    }

    /// <summary>Answers once the record index holds the write.</summary>
    public async Task<Answer<Guid, OwnWriteRefused>> End(Guid id, CancellationToken cancel)
    {
        // Only a begin takes the end that came first away.
        while (!_told.TryAdd(id, null))
        {
            if (!_told.TryGetValue(id, out var told)) continue;
            if (told is not var (writing, paths)) break;
            if (!_told.TryRemove(KeyValuePair.Create(id, told))) continue;
            // Ended even when its paths cannot be named.
            using (writing) await writing.Handed(Naming(paths), cancel).ConfigureAwait(false);
            return id;
        }
        return new OwnWriteRefused("No write is open under the identity.");
    }

    // A plugin whose source a path is reads the files named; one whose file or strings a path is, or is under, reads back whole.
    private List<HandedPlugin>? Naming(IReadOnlyList<string> paths)
    {
        var snapshot = loadOrder.Current;
        if (HandedPlugins.Naming(source, snapshot, paths, []) is not { } sources) return null;
        List<PluginAddress> files = [];
        foreach (var path in paths)
        {
            switch (plugins.Touching(snapshot, path))
            {
                case PathAnswer.Unnamed: return null;
                case PathAnswer.Touches touches: files.AddRange(touches.Plugins.Select(plugin => plugin.Key)); break;
            }
        }
        return [.. sources, .. HeldWrites.ReadBackOf(files, [])];
    }
}

/// <summary>Why a told write's end was refused (ADR-0019).</summary>
public sealed record OwnWriteRefused(string Message);
