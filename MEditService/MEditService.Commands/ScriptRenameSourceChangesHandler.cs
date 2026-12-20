using System.Text.Json;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;

namespace MEditService.Commands;

/// <summary>The text each document holds once a script's references follow its rename, each plugin whose source changes,
/// and each reference left behind, saying why.</summary>
public sealed record ScriptRenameSourceChanges(
    IReadOnlyList<DocumentChange> Documents, IReadOnlyList<PluginAddress> Plugins, IReadOnlyList<string> LeftBehind);

/// <summary>Plugin source's part in renaming a Papyrus script: each member that names it takes the new name, as changes
/// VS Code applies and saves (ADR-0028).</summary>
public sealed class ScriptRenameSourceChangesHandler
{
    private readonly ISourceAdapter _source;
    private readonly IQueries _index;

    // Internal so only CommandHandlers.AddCommandHandlers builds one, like every other handler.
    internal ScriptRenameSourceChangesHandler(ISourceAdapter source, IQueries index) => (_source, _index) = (source, index);

    /// <summary>The changes renaming <paramref name="name"/> makes to the files of the copies that name it, over the
    /// unsaved documents mEdit holds, written nowhere (ADR-0001).</summary>
    public Answer<ScriptRenameSourceChanges, IndexRefused> Changes(string name, string newName, CancellationToken cancel) =>
        _index.GetScriptReferences(name, cancel).Then<ScriptRenameSourceChanges>(references => Renamed(name, newName, references, cancel));

    private ScriptRenameSourceChanges Renamed(string name, string newName, MemberReferences references, CancellationToken cancel)
    {
        var texts = new Dictionary<string, string>(StringComparer.Ordinal);
        var spans = new Dictionary<string, List<(int Start, int End)>>(StringComparer.Ordinal);
        var plugins = new List<PluginAddress>();
        var leftBehind = new List<string>();
        foreach (var copy in references.Copies.Where(copy => copy.InPluginSource))
        {
            if (WhyLeftBehind(copy, texts, out var file, cancel) is { } why)
            {
                leftBehind.Add(why);
                continue;
            }
            var naming = DocumentSpans.Read(texts[file]).StringsAt(copy.FormKey, copy.FieldPaths)
                .Where(found => found.Value.Equals(name, StringComparison.OrdinalIgnoreCase)).ToList();
            if (naming.Count < copy.FieldPaths.Count)
            {
                leftBehind.Add($"{Named(copy)}: its plugin source does not name {name} at {string.Join(", ", copy.FieldPaths)}");
                continue;
            }
            spans[file] = [.. spans.GetValueOrDefault(file) ?? [], .. naming.Select(found => (found.Start, found.End))];
            if (!plugins.Contains(copy.Plugin, PluginAddress.Comparer)) plugins.Add(copy.Plugin);
        }
        var spelled = JsonSerializer.Serialize(newName)[1..^1];
        return new(
            [.. spans.Select(file => new DocumentChange(file.Key, Spliced(texts[file.Key], file.Value, spelled)))],
            plugins,
            [.. references.Copies.Where(copy => !copy.InPluginSource).Select(Named), .. references.Unread, .. leftBehind]);
    }

    // Reads the copy's file into texts, once per file.
    private string? WhyLeftBehind(CopyNamingAtMembers copy, Dictionary<string, string> texts, out string file, CancellationToken cancel)
    {
        file = "";
        var document = _index.GetCopyDocument(copy.Plugin, new RecordIdentity(copy.FormKey, copy.RecordType, copy.EditorId), cancel);
        if (!document.Holds(out var held, out var refused)) return refused.Message;
        if (held is null) return $"{copy.Plugin.Name} ({copy.Plugin.Origin}) holds no {copy.FormKey}.";
        if (held.Kind == CopyDocumentKind.Rendered) return $"{Named(copy)}: its plugin source holds no file of it";
        file = held.Location;
        if (texts.ContainsKey(file)) return null;
        try
        {
            texts[file] = _source.TextAt(file);
            return null;
        }
        catch (Exception ex) when (OutOfMemoryOrCancellation.In(ex) is null)
        {
            return $"{Named(copy)}: {ex.Message}";
        }
    }

    private static string Named(CopyNamingAtMembers copy) => $"{copy.FormKey} in {copy.Plugin.Name} ({copy.Plugin.Origin})";

    private static string Spliced(string text, List<(int Start, int End)> spans, string spelled) =>
        spans.OrderByDescending(span => span.Start).Aggregate(text, (after, span) => after[..span.Start] + spelled + after[span.End..]);
}
