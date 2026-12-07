using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.SourceAdapter;

namespace MEditService.RecordIndex;

/// <summary>Builds each <see cref="UnreadableSource"/>.</summary>
internal static class UnreadableSources
{
    private const string Unsaid = "The plugin source could not be read.";

    internal static UnreadableSource Of(SourceFailure failure, RegisteredPlugin plugin, ISourceAdapter source) =>
        At(failure.Reason, plugin, source, [.. SourceFileFailure.Of(plugin.Key, failure).Select(file => file.SourceRelativePath)]);

    internal static UnreadableSource Of(Exception error, RegisteredPlugin plugin, ISourceAdapter source) => At(error.Message, plugin, source, []);

    internal static UnreadableSource Unknown(RegisteredPlugin plugin, ISourceAdapter source) => At(Unsaid, plugin, source, []);

    private static UnreadableSource At(string reason, RegisteredPlugin plugin, ISourceAdapter source, IReadOnlyList<string> named)
    {
        var said = string.IsNullOrWhiteSpace(reason) ? Unsaid : reason;
        if (named.Count > 0 && plugin.Provider is PluginProvider.FromMod { SourceFolder: { } sourceFolder })
            return new(said, [.. named.Select(path => source.FileIn(sourceFolder, path))]);
        return new(said, [source.PluginSourceFolderOf(plugin)
            ?? throw new InvalidOperationException($"Expected a mod source to provide {plugin.Name} ({plugin.Origin}), whose source was read.")]);
    }
}
