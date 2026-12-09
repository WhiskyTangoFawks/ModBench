using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.Codec.Serialization;

/// <summary>What reading a plugin's header tells of it: its flags, masters and description, and the strings files a
/// localized plugin looked for and did not find. Equal when every fact is, its lists by their items.</summary>
public sealed record PluginContent(
    bool IsLight, bool IsMaster, bool IsBlueprint, IReadOnlyList<string> Masters, bool IsMedium, bool IsLocalized,
    IReadOnlyList<string>? MissingStringsFiles = null, string? Description = null)
{
    /// <summary>What <paramref name="mod"/>'s header says of the plugin <paramref name="fileName"/>.</summary>
    public static PluginContent Of(IModGetter mod, string fileName, bool isBlueprint) =>
        new(
            IsLight: PluginFlags.IsLight(mod, fileName),
            IsMedium: PluginFlags.IsMedium(mod, fileName),
            IsMaster: PluginFlags.IsMaster(mod, fileName),
            IsBlueprint: isBlueprint,
            IsLocalized: mod.UsingLocalization,
            Masters: [.. mod.MasterReferences.Select(reference => reference.Master.FileName.ToString())]);

    /// <summary>The style it takes as a master: medium, light or full.</summary>
    public MasterStyle Style
    {
        get
        {
            if (IsMedium) return MasterStyle.Medium;
            return IsLight ? MasterStyle.Small : MasterStyle.Full;
        }
    }

    public bool Equals(PluginContent? other) =>
        other is not null
        && (IsLight, IsMaster, IsBlueprint, IsMedium, IsLocalized, Description) == (other.IsLight, other.IsMaster, other.IsBlueprint, other.IsMedium, other.IsLocalized, other.Description)
        && Masters.SequenceEqual(other.Masters)
        && (MissingStringsFiles ?? []).SequenceEqual(other.MissingStringsFiles ?? []);

    public override int GetHashCode() => HashCode.Combine(IsLight, IsMaster, IsBlueprint, IsMedium, IsLocalized, Description, Masters.Count);
}
