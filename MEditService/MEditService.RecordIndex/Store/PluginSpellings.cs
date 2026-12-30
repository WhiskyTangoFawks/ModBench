using System.Buffers;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;

namespace MEditService.RecordIndex.Store;

/// <summary>Each plugin name as the load order spells it. Mutagen matches a plugin name without case, so the
/// record index stores a FormKey naming one in the load order's spelling: one record, one FormKey.</summary>
internal sealed class PluginSpellings
{
    public static readonly PluginSpellings AsWritten = new([]);

    private const int IdAndColon = 7;
    private static readonly SearchValues<char> HexDigits = SearchValues.Create("0123456789ABCDEFabcdef");

    private readonly Dictionary<string, string>.AlternateLookup<ReadOnlySpan<char>> _spelled;

    public PluginSpellings(IEnumerable<string> names)
    {
        var spelled = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var name in names) spelled.TryAdd(name, name);
        _spelled = spelled.GetAlternateLookup<ReadOnlySpan<char>>();
    }

    /// <summary>A Plugin Header's key names its plugin too.</summary>
    public string FormKey(string formKey)
    {
        if (PluginHeader.PluginOf(formKey) is { } headed)
            return Respelling(headed) is { } spelled ? PluginHeader.IdentityOf(spelled).FormKey : formKey;
        return IsIdAndColon(formKey, 0) && Respelling(formKey.AsSpan(IdAndColon)) is { } name
            ? string.Concat(formKey.AsSpan(0, IdAndColon), name)
            : formKey;
    }

    public List<string> Names(IEnumerable<string> names) => [.. names.Select(name => Respelling(name) ?? name)];

    /// <summary>Whether a name rows spelled as <paramref name="spelled"/> is spelled otherwise now.</summary>
    public bool Moved(IReadOnlyList<string> spelled, IEnumerable<string> names) =>
        Names(names).Exists(now => spelled.Any(then => then.Equals(now, StringComparison.OrdinalIgnoreCase) && !then.Equals(now, StringComparison.Ordinal)));

    public PluginDocument Of(PluginDocument document) => KeysOf(document) with { Text = Text(document.Text) };

    /// <summary>The document's own key and structure respelled, its text as written.</summary>
    public PluginDocument KeysOf(PluginDocument document) => document with
    {
        FormKey = FormKey(document.FormKey),
        Cell = document.Cell is { ParentWorldspace: { } worldspace } cell ? cell with { ParentWorldspace = FormKey(worldspace) } : document.Cell,
        Contents = document.Contents?.Select(child => child with { FormKey = FormKey(child.FormKey) }).ToList(),
    };

    // A FormKey in a document is a JSON string: a quote, six hex digits, a colon and the plugin name. A respelling
    // changes only case, so the text keeps its length.
    private string Text(string text)
    {
        char[]? respelled = null;
        for (var colon = text.IndexOf(':', IdAndColon); colon >= 0; colon = text.IndexOf(':', colon + 1))
        {
            var start = colon - IdAndColon;
            if (text[start] != '"' || !IsIdAndColon(text, start + 1)) continue;
            var close = text.IndexOf('"', colon + 1);
            if (close < 0) break;
            if (Respelling(text.AsSpan(colon + 1, close - colon - 1)) is not { } name) continue;
            respelled ??= text.ToCharArray();
            name.CopyTo(respelled.AsSpan(colon + 1));
        }
        return respelled is null ? text : new string(respelled);
    }

    private static bool IsIdAndColon(string text, int at) =>
        text.Length > at + IdAndColon && text[at + IdAndColon - 1] == ':' && !text.AsSpan(at, IdAndColon - 1).ContainsAnyExcept(HexDigits);

    private string? Respelling(ReadOnlySpan<char> name) =>
        _spelled.TryGetValue(name, out var spelled) && !name.SequenceEqual(spelled) ? spelled : null;
}
