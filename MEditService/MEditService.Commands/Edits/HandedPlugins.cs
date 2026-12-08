using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using Mutagen.Bethesda;

namespace MEditService.Commands.Edits;

internal static class HandedPlugins
{
    /// <summary>The plugins whose plugin source <paramref name="folder"/> holds.</summary>
    internal static List<PluginAddress> SourcedFrom(LoadOrderSnapshot loadOrder, string folder) =>
        [.. loadOrder.Plugins
            .Where(plugin => plugin.Provider is PluginProvider.FromMod { SourceFolder: { } sourceFolder }
                && string.Equals(Unslashed(folder), Unslashed(sourceFolder), FilePaths.Comparison))
            .Select(plugin => plugin.Key)];

    private static string Unslashed(string folder) => folder.TrimEnd('/', '\\');

    /// <summary>Each plugin whose tree holds a path, with those paths and the <paramref name="written"/> documents among
    /// them. Null when a path names no plugin, so only a check of the whole disk reads it.</summary>
    internal static List<HandedPlugin>? Naming(
        ISourceAdapter source, LoadOrderSnapshot loadOrder, IEnumerable<string> paths, IReadOnlyList<WrittenDocument> written)
    {
        if (PathAnswer.TouchedBy(paths, path => source.Touching(loadOrder, path)) is not { } touched) return null;
        return [.. touched.GroupBy(named => named.Plugin.Key, named => named.Path, PluginAddress.Comparer).Select(plugin => new HandedPlugin(
            plugin.Key, [.. plugin], [.. written.Where(document => plugin.Contains(document.Path, StringComparer.Ordinal))]))];
    }
}
