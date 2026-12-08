using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter;

namespace MEditService.RecordIndex.Queries;

/// <summary>The paths and scripts each compiled plugin's source names, with the file holding each naming record, one
/// plugin's records at a time. A record that cannot be read is told as unread, never dropped.</summary>
internal static class FilePathsPanel
{
    public static IReadOnlyList<PluginFilePaths> Of(
        Indexer index, RelationReads reads, LoadOrderSnapshot snapshot, ISourceAdapter source, Func<PluginAddress, bool> ownWriting,
        PluginAddress? only, RecordsAsked? asked, CancellationToken cancel)
    {
        var derivations = reads.GetDerivations();
        var stopped = index.SourceFileFailures.ToLookup(failure => failure.Plugin, PluginAddress.Comparer);
        var states = index.ReadStates();
        var named = reads.GetDocumentNames(only, RecordResults.KeysOf(asked)).ToLookup(found => found.Plugin, found => found.Row, PluginAddress.Comparer);
        (PluginFilePaths, IReadOnlyDictionary<string, List<string>>) Placed(RegisteredPlugin plugin)
        {
            if (derivations[plugin.Key] == DerivedFrom.BinaryForUnreadableSource)
                return (Unplaced(plugin, states.WhyUnreadable(plugin, source).Reason), NoUnread);
            if (source.Over(plugin, snapshot.GameRelease) is not { } repository)
                return (Unplaced(plugin, ReadFailures.NoModFolder(plugin.Name)), NoUnread);
            return PathsOf(plugin, named[plugin.Key], stopped[plugin.Key], repository, ownWriting);
        }

        return
        [
            .. snapshot.Plugins
                .Where(plugin => only is not { } one || PluginAddress.Comparer.Equals(plugin.Key, one))
                .Where(plugin => derivations.TryGetValue(plugin.Key, out var derivedFrom) && derivedFrom.HasPluginSource())
                .Select(plugin =>
                {
                    cancel.ThrowIfCancellationRequested();
                    var (paths, unreadOf) = Placed(plugin);
                    // The rows stand, and the files that stopped the read stay named beside the reason (common.md, States, story 6).
                    var state = states.Of(plugin.Key);
                    return RecordResults.Of(
                        state.Stage == ReadStage.ShowingLastGoodRead ? paths with { Failure = state.Reason, FailureKind = ProblemsFailureKind.LaterRead } : paths,
                        unreadOf, asked);
                }),
        ];
    }

    private static readonly IReadOnlyDictionary<string, List<string>> NoUnread = new Dictionary<string, List<string>>();

    private static (PluginFilePaths Paths, IReadOnlyDictionary<string, List<string>> UnreadOf) PathsOf(
        RegisteredPlugin plugin, IEnumerable<DocumentNameRow> rows, IEnumerable<SourceFileFailure> stoppedAt,
        ISourceRepositoryReads repository, Func<PluginAddress, bool> ownWriting)
    {
        var paths = new List<NamedFilePath>();
        var scripts = new List<NamedScript>();
        var unread = new List<string>(stoppedAt.Select(file => $"{file.SourceRelativePath}: {file.Message}"));
        var unreadOf = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
        foreach (var copy in rows.GroupBy(row => row.FormKey, StringComparer.OrdinalIgnoreCase))
        {
            var named = ReadFailures.Copy(copy.Key, plugin.Key);
            var refused = copy.Where(row => row.Refusal is not null).Select(row => $"{named}: {row.FieldPath}: {row.Refusal}").ToList();
            unread.AddRange(refused);
            if (refused.Count > 0) unreadOf[copy.Key] = refused;
            var first = copy.First();
            if (copy.All(row => row.Refusal is not null)) continue;
            if (!SourceFilePlacement.Places(plugin.Key, new RecordIdentity(first.FormKey, first.RecordType, first.EditorId), repository, ownWriting, out var file, out var failure))
            {
                if (failure is null) continue;
                var line = $"{named}: {failure}";
                unread.Add(line);
                unreadOf[copy.Key] = [.. unreadOf.GetValueOrDefault(copy.Key) ?? [], line];
                continue;
            }
            foreach (var row in copy)
            {
                if (row.Refusal is not null || row.Name is not { } name) continue;
                if (row.Kind == DocumentNameKind.File) paths.Add(new NamedFilePath(row.FormKey, row.FieldPath, file, name));
                else scripts.Add(new NamedScript(row.FormKey, row.FieldPath, file, name));
            }
        }
        return (new(plugin.Key, paths, scripts, unread), unreadOf);
    }

    // A plugin whose records cannot be placed names why on its unread list, as each record that cannot be placed does.
    private static PluginFilePaths Unplaced(RegisteredPlugin plugin, string reason) => new(plugin.Key, [], [], [reason]);
}
