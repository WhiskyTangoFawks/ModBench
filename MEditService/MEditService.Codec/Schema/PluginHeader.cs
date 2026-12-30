using MEditService.Codec.Serialization;
using Mutagen.Bethesda.Plugins;

namespace MEditService.Codec.Schema;

/// <summary>The plugin's own ModHeader as a record type: the name every table and document keys it
/// by, and the key it is filed under in a FormKey's place.</summary>
public static class PluginHeader
{
    public const string RecordType = "header";

    /// <summary>The whole mod's member holding its header, which the header's document is the root of.</summary>
    public const string ModHeaderMember = "ModHeader";

    /// <summary>The header's masters member, reflected as a read-only column: a write to it is refused
    /// (ADR-0008). Never a runtime branch; the missing delegate is the enforcement.</summary>
    public const string MastersFieldName = "MasterReferences";

    /// <summary>Why the header's FormID refuses every write, as its member or as its FormKey.</summary>
    public const string FormIdReadOnly = "a plugin header's FormID names the plugin itself, not a record in it";

    private const string KeyPrefix = "header:";

    /// <summary>No FormKey, so no record holds it: a record may hold any object ID, 000000 included.</summary>
    public static string FormKeyFor(ModKey plugin) => $"{KeyPrefix}{plugin}";

    /// <summary>The plugin whose header <paramref name="key"/> is; null when it is no header's key.</summary>
    public static string? PluginOf(string key) =>
        key.StartsWith(KeyPrefix, StringComparison.OrdinalIgnoreCase) ? key[KeyPrefix.Length..] : null;

    /// <summary>The FormKey the user reads for <paramref name="key"/>: a header's is object ID 0 of its plugin.</summary>
    public static string Shown(string key) => PluginOf(key) is { } plugin ? $"000000:{plugin}" : key;

    /// <summary>Each key the user can read as <paramref name="text"/>, a record's before a header's; none when it is no FormKey.</summary>
    public static IReadOnlyList<string> KeysShownAs(string text)
    {
        if (PluginOf(text) is not null) return [text];
        if (!FormKey.TryFactory(text, out var formKey)) return [];
        return formKey.ID == 0 ? [formKey.ToString(), FormKeyFor(formKey.ModKey)] : [formKey.ToString()];
    }

    public static RecordIdentity IdentityOf(string pluginName) => new($"{KeyPrefix}{pluginName}", RecordType, null);
}
