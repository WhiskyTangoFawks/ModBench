using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Archives;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Meta;
using Mutagen.Bethesda.Strings;

namespace MEditService.SourceAdapter;

/// <summary>A plugin file's strings in its folder, by the rule Mod Management finds a mod folder's by: the loose files in
/// its strings folder, and the archives at its root the game loads with it.</summary>
internal static class StringsBeside
{
    internal static PluginStrings Of(string pluginPath, GameRelease release)
    {
        var folder = Path.GetDirectoryName(pluginPath) ?? throw new ArgumentException("A plugin file is in a folder.", nameof(pluginPath));
        if (GameConstants.Get(release).StringsLanguageFormat is not { } format || !Directory.Exists(folder)) return PluginStrings.None;
        var plugin = ModKey.FromFileName(Path.GetFileName(pluginPath));
        return new PluginStrings(
            [.. Directory.EnumerateFiles(folder).Where(file => Archive.IsApplicable(release, plugin, Path.GetFileName(file)))
                .Order(StringComparer.OrdinalIgnoreCase).Select(Stamped)],
            [.. Directory.EnumerateDirectories(folder).Where(IsStringsFolder).SelectMany(Directory.EnumerateFiles)
                .Where(file => IsStringsFileOf(plugin, Path.GetFileName(file), format)).Select(Stamped)]);
    }

    private static bool IsStringsFolder(string folder) => Path.GetFileName(folder).Equals("Strings", StringComparison.OrdinalIgnoreCase);

    private static bool IsStringsFileOf(ModKey plugin, string fileName, StringsLanguageFormat format) =>
        StringsUtility.TryRetrieveInfoFromString(format, fileName, out _, out _, out var modName)
        && modName.Equals(plugin.Name, StringComparison.OrdinalIgnoreCase);

    private static StampedFile Stamped(string path) =>
        new(path, FileStamp.Of(path) is { } stamp ? $"{stamp.Size}:{stamp.Modified}" : "");
}
