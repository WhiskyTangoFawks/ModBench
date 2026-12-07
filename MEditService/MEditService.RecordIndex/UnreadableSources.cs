using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.SourceAdapter;

namespace MEditService.RecordIndex;

/// <summary>Why a plugin's source does not read, on the documents the reason names, else on the plugin's folder in its plugin
/// source.</summary>
internal static class UnreadableSources
{
    private const string Unsaid = "The plugin source could not be read.";

    internal static UnreadableSource Of(SourceFailure failure, RegisteredPlugin plugin, ISourceAdapter source) =>
        At(failure.Reason, plugin, source, [.. SourceFileFailure.Of(plugin.Key, failure).Select(file => file.SourceRelativePath)]);

    internal static UnreadableSource Of(Exception error, RegisteredPlugin plugin, ISourceAdapter source) => At(error.Message, plugin, source, []);

    internal static UnreadableSource Unknown(RegisteredPlugin plugin, ISourceAdapter source) => At(Unsaid, plugin, source, []);

    private static UnreadableSource At(string reason, RegisteredPlugin plugin, ISourceAdapter source, IReadOnlyList<string> named)
    {
        if (plugin.Provider is not PluginProvider.FromMod { SourceFolder: { } sourceFolder } || source.PluginSourceFolderOf(plugin) is not { } folder)
            throw new InvalidOperationException($"Expected a mod source to provide {plugin.Name} ({plugin.Origin}), whose source was read.");
        return new(
            string.IsNullOrWhiteSpace(reason) ? Unsaid : reason,
            named.Count > 0 ? [.. named.Distinct().Select(path => Path.Combine(sourceFolder, path))] : [folder]);
    }
}
