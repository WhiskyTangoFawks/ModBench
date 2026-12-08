using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Archives;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Meta;
using Mutagen.Bethesda.Strings;

namespace MEditService.SourceAdapter;

/// <summary>A plugin file's <see cref="PluginStrings"/> in its folder.</summary>
internal static class StringsBeside
{
    internal static PluginStrings Of(string pluginPath, GameRelease release, TimeProvider time)
    {
        var folder = Path.GetDirectoryName(pluginPath) ?? throw new ArgumentException("A plugin file is in a folder.", nameof(pluginPath));
        if (GameConstants.Get(release).StringsLanguageFormat is not { } format || !Directory.Exists(folder)) return PluginStrings.None;
        var plugin = ModKey.FromFileName(Path.GetFileName(pluginPath));
        return new PluginStrings(
            [.. Directory.EnumerateFiles(folder).Where(file => Archive.IsApplicable(release, plugin, Path.GetFileName(file)))
                .Order(StringComparer.OrdinalIgnoreCase).Select(file => Stamped(file, time))],
            [.. Directory.EnumerateDirectories(folder).Where(IsStringsFolder).SelectMany(Directory.EnumerateFiles)
                .Where(file => IsStringsFileOf(plugin, Path.GetFileName(file), format)).Select(file => Stamped(file, time))]);
    }

    private static bool IsStringsFolder(string folder) => Path.GetFileName(folder).Equals("Strings", StringComparison.OrdinalIgnoreCase);

    private static bool IsStringsFileOf(ModKey plugin, string fileName, StringsLanguageFormat format) =>
        StringsUtility.TryRetrieveInfoFromString(format, fileName, out _, out _, out var modName)
        && modName.Equals(plugin.Name, StringComparison.OrdinalIgnoreCase);

    // A stamp that does not settle matches no other, so the file is listed again (ADR-0003).
    private static StampedFile Stamped(string path, TimeProvider time) =>
        new(path, SettledStamp.Of(path, time) ?? Guid.NewGuid().ToString());
}
