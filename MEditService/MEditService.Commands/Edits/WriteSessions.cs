using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;

namespace MEditService.Commands.Edits;

/// <summary>One session per mod folder over a request's unsaved texts, so an item of a selection sees what the
/// ones before it changed there.</summary>
internal sealed class WriteSessions(ISourceAdapter source, IReadOnlyList<DocumentChange> unsaved)
{
    private readonly Dictionary<string, IWriteSession> _byFolder = new(StringComparer.Ordinal);

    internal IWriteSession Over(PluginProvider.FromMod mod, GameRelease release)
    {
        if (!_byFolder.TryGetValue(mod.Folder, out var session))
            _byFolder[mod.Folder] = session = source.WriteSessionOver(mod, release, unsaved);
        return session;
    }

    /// <summary>What every session's writes change, with absolute paths.</summary>
    internal SourceChanges Made => _byFolder.Values.Aggregate(SourceChanges.None, (all, session) => all.Then(session.Changes));

    // Each folder writes after the ones before it, and a later folder's failure puts back the earlier ones.
    private SourceFailure? Write(OwnWriteMark mark)
    {
        var changed = _byFolder.Values.Where(Changes).ToList();
        if (changed.Count == 0) return null;
        return changed.SkipLast(1).Reverse().Aggregate<IWriteSession, Func<SourceFailure?>>(
            () => changed[^1].Write(mark), (following, session) => () => session.WriteThen(mark, following))();
    }

    /// <summary>The <paramref name="outcome"/> of a gesture whose changes are in these sessions, once they are written and
    /// <paramref name="held"/> holds the documents handed it; an outcome that changed nothing is not written.</summary>
    internal async Task<RecordEditResult> Handed(
        RecordEditResult outcome, string doing, LoadOrderHolder loadOrder, HeldWrites held, ILogger logger, CancellationToken cancel)
    {
        if (!outcome.Applied || !_byFolder.Values.Any(Changes)) return outcome;
        var made = Made;
        List<string> paths = [.. made.Moves.SelectMany(move => new[] { move.From, move.To }), .. made.Deletions, .. made.Documents.Select(document => document.Path)];
        using var writing = held.Writing(HandedPlugins.Naming(source, loadOrder.Current, paths, []));
        if (Write(writing) is { } failure) return WriteFailure.Refusal(failure, doing, logger);
        await writing.Handed(HandedPlugins.Naming(source, loadOrder.Current, paths, [.. _byFolder.Values.SelectMany(session => session.Written)]), cancel)
            .ConfigureAwait(false);
        return outcome;
    }

    private static bool Changes(IWriteSession session) =>
        session.Changes is { Moves.Count: > 0 } or { Deletions.Count: > 0 } or { Documents.Count: > 0 };
}
