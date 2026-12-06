using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.LoadOrder;
using MEditService.SourceAdapter;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Queries;

/// <summary>The Problems panel's source, per compiled plugin, active or not, or one plugin's. A plugin whose read
/// failed is answered with the files that stopped it, and the links of rows its tree gave.</summary>
internal static class ProblemsPanel
{
    public static IReadOnlyList<PluginProblems> Of(
        Indexer index, RelationReads reads, LoadOrderSnapshot snapshot, ISourceAdapter source, Func<PluginAddress, bool> ownWriting, PluginAddress? only,
        RecordsAsked? asked, CancellationToken cancel)
    {
        var keys = RecordResults.KeysOf(asked);
        keys?.Add("");
        bool Asked(string? formKey) => keys is null || keys.Contains(formKey ?? "");
        var derivations = reads.GetDerivations();
        var stopped = index.SourceFileFailures.ToLookup(failure => failure.Plugin, PluginAddress.Comparer);
        var found = index.FileProblems.Where(problem => Asked(problem.Problem.FormKey)).ToLookup(problem => problem.Plugin, PluginAddress.Comparer);
        var unreadable = UnreadableActive(index, snapshot);
        var heldReasons = ReadFailures.HeldReasons(index);
        var linkedPlugins = reads.GetPluginsLinkedBySourcePlugins();
        var held = snapshot.Plugins.ToDictionary(plugin => plugin.Key, PluginAddress.Comparer);
        var missing = reads
            .GetReferencesToMissingRecordsOnFiles(only, keys, plugin => held.GetValueOrDefault(plugin) is { } registered
                ? source.Over(registered, snapshot.GameRelease)
                : null, ownWriting)
            .ToLookup(row => row.Reference.Plugin, PluginAddress.Comparer);
        List<PluginProblems> placed =
        [
            .. snapshot.Plugins
                .Where(plugin => only is not { } one || PluginAddress.Comparer.Equals(plugin.Key, one))
                .Where(plugin => (derivations.TryGetValue(plugin.Key, out var derivedFrom) && derivedFrom.IsSourceMod()) || stopped.Contains(plugin.Key) || heldReasons.ContainsKey(plugin.Key))
                .Select(plugin =>
                {
                    var linkedUnreadable = unreadable
                        .Where(file => !file.Key.Equals(plugin.Name, StringComparison.OrdinalIgnoreCase)
                            && linkedPlugins[plugin.Key].Contains(file.Key, StringComparer.OrdinalIgnoreCase))
                        .ToList();
                    var headerProblems = linkedUnreadable.Count == 0 || !Asked(PluginHeader.IdentityOf(plugin.Name).FormKey.ToString())
                        ? new HeaderProblems([], null)
                        : NoLinkChecked(plugin, linkedUnreadable, source.Over(plugin, snapshot.GameRelease));
                    var heldReason = heldReasons.GetValueOrDefault(plugin.Key);
                    return Placed(plugin, source, ProblemsOf(
                        plugin.Key, snapshot.GameRelease, index.LaterReadFailure(plugin.Key),
                        heldReason, derivations.ContainsKey(plugin.Key), HeaderPathOf(plugin, source.Over(plugin, snapshot.GameRelease)),
                        [.. stopped[plugin.Key].Where(failure => Asked(failure.FormKey)).Select(SourceProblem.StoppedAt), .. Found(found[plugin.Key].Select(held => held.Problem), stopped[plugin.Key]), .. headerProblems.Problems],
                        [.. missing[plugin.Key]], unreadable, headerProblems.PlacementFailure), cancel);
                }),
        ];
        return [.. placed.Select(answer => RecordResults.Of(answer, asked))];
    }

    // A file that cannot be read to place its problems is a failure of the plugin; its problems sit on the first line.
    private static PluginProblems Placed(
        RegisteredPlugin plugin, ISourceAdapter source, PluginProblems answer, CancellationToken cancel)
    {
        var folder = (plugin.Provider as PluginProvider.FromMod)?.SourceFolder;
        var placements = new Dictionary<string, ProblemPlacement?>();
        var unread = new List<string>();
        SourceRange RangeOf(SourceProblem problem)
        {
            var namesNoRecordToFind = (problem.TargetFormKey ?? problem.FormKey) is null;
            if (folder is null || namesNoRecordToFind) return SourceRange.FirstLine;
            var path = problem.SourceRelativePath;
            if (!placements.TryGetValue(path, out var file))
            {
                cancel.ThrowIfCancellationRequested();
                try
                {
                    var text = source.TextOf(folder, path);
                    file = new ProblemPlacement(text);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    unread.Add($"{path} could not be read to place its problems: {ex.Message}");
                }
                placements[path] = file;
            }
            return file?.Of(problem.FormKey, problem.TargetFormKey, problem.FieldPath) ?? SourceRange.FirstLine;
        }
        var placed = answer with { Problems = [.. answer.Problems.Select(problem => problem with { Range = RangeOf(problem) })] };
        return unread.Count > 0 && placed.Failure is null
            ? placed with { Failure = string.Join(" ", unread), FailureKind = ProblemsFailureKind.Placement }
            : placed;
    }

    // Only the load order's active plugins answer a link, and it holds one per file name (ADR-0012).
    private static Dictionary<string, string> UnreadableActive(Indexer index, LoadOrderSnapshot snapshot)
    {
        var active = snapshot.Active.Select(plugin => plugin.Key).ToHashSet(PluginAddress.Comparer);
        return index.UnreadableBinaries
            .Where(file => active.Contains(file.Plugin))
            .ToDictionary(file => file.Plugin.Name, file => file.Reason, StringComparer.OrdinalIgnoreCase);
    }

    // A file the read stopped at is already told by what stopped it.
    private static IEnumerable<SourceProblem> Found(IEnumerable<FileProblem> problems, IEnumerable<SourceFileFailure> stopped) =>
        problems
            .Where(problem => stopped.All(failure => failure.SourceRelativePath != problem.SourceRelativePath))
            .Select(problem => new SourceProblem(problem.FormKey, null, null, problem.SourceRelativePath, problem.Message));

    // A held reason is the plugin file's problem, on the header's line, when its source tree places the header. It is the
    // answer's failure too when its rows are the last good read's, and when no tree places it, it is the failure.
    // A row that fails to place is a problem on the plugin file, naming why, since its file is not known; with no
    // header placed, the failure is the answer's failure. A held reason is the plugin file's problem when a tree places the header.
    private static PluginProblems ProblemsOf(
        PluginAddress plugin, GameRelease release, IReadOnlyList<SourceFileFailure>? laterReadFailure, string? heldFailure, bool hasIndexedRows,
        string? headerPath, List<SourceProblem> stoppedAt, List<MissingReferenceOnFile> rows, IReadOnlyDictionary<string, string> unreadable,
        string? headerPlacementFailure)
    {
        var problems = new List<SourceProblem>(stoppedAt);
        problems.AddRange(rows.Where(row => row.Failure is null).Select(row => Problem(row, release, unreadable)));
        var unfiled = new List<string>();
        if (headerPath is null) unfiled.AddRange(rows.Select(row => row.Failure).OfType<string>());
        else problems.AddRange(rows.Where(row => row.Failure is not null).Select(row => new SourceProblem(
            row.Reference.FormKey, row.Reference.TargetFormKey, row.Reference.FieldPath, headerPath, $"{row.Reference.FieldPath}: {row.Failure}")));
        if (headerPlacementFailure is not null) unfiled.Add(headerPlacementFailure);
        if (heldFailure is not null && headerPath is not null) problems.Add(new SourceProblem(null, null, null, headerPath, heldFailure));

        if (laterReadFailure is { } files) return new(plugin, problems, ReadFailures.LaterRead(files), ProblemsFailureKind.LaterRead);
        if (unfiled.Count > 0) return new(plugin, problems, string.Join(" ", unfiled), ProblemsFailureKind.Placement);
        if (heldFailure is null) return new(plugin, problems);
        if (hasIndexedRows) return new(plugin, problems, heldFailure, ProblemsFailureKind.LaterRead);
        return new(plugin, problems, headerPath is null ? heldFailure : null);
    }

    private static string? HeaderPathOf(RegisteredPlugin plugin, ISourceRepositoryReads? repository) =>
        repository is not null && repository.RelativePathOf(plugin.Key, PluginHeader.IdentityOf(plugin.Name)).Holds(out var placed, out _) ? placed : null;

    private sealed record HeaderProblems(IReadOnlyList<SourceProblem> Problems, string? PlacementFailure);

    // Compile says each unreadable file a link names, as the header's problem.
    private static HeaderProblems NoLinkChecked(
        RegisteredPlugin plugin, IReadOnlyList<KeyValuePair<string, string>> others, ISourceRepositoryReads? repository)
    {
        if (repository is null) return new([], ReadFailures.NoModFolder(plugin.Name));

        var header = PluginHeader.IdentityOf(plugin.Name);
        var path = repository.RelativePathOf(plugin.Key, header).Holds(out var placed, out var failure) && placed is not null
            ? placed
            : throw new InvalidOperationException($"Expected {plugin.Name}'s tree to place its header: {failure?.Reason ?? "it holds none"}");

        return new([.. others.Select(file => new SourceProblem(header.FormKey, null, null, path, UncheckedLinks.NoLinkInto(file.Key, file.Value)))], null);
    }

    private static SourceProblem Problem(MissingReferenceOnFile row, GameRelease release, IReadOnlyDictionary<string, string> unreadable)
    {
        var target = row.Reference.TargetFormKey;
        var notChecked = UncheckedLinks.Of(target, unreadable);
        return new(row.Reference.FormKey,
            target,
            row.Reference.FieldPath,
            row.SourceRelativePath ?? throw new InvalidOperationException($"Expected {row.Reference.FormKey} to be placed."),
            $"{row.Reference.FieldPath}: {notChecked?.Message ?? Unresolved(target, release)}",
            notChecked?.Plugin);
    }

    // The grid's and compile's own wording for a link no record answers, from the same builder.
    private static string Unresolved(string target, GameRelease release)
    {
        var link = new FieldMetadata("", "formKey", IsArray: false, [], []);
        using var value = JsonDocument.Parse(JsonSerializer.Serialize(target));
        return CheckErrorBuilder.Build(link, value.RootElement, _ => null, release, indexed: true)
            ?? throw new InvalidOperationException($"Expected {target}, which no record answers, to be an error.");
    }
}
