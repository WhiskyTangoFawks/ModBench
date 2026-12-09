namespace MEditService.LoadOrder;

/// <summary>A mod source (ADR-0012): the mod its build makes, by origin, at the mod folder the build writes, and the folder
/// that holds it.</summary>
public sealed record ModSource(string Name, string Folder, string SourceFolder)
{
    /// <summary>The plugin <paramref name="name"/> its build makes, built or not, with no line.</summary>
    public RegisteredPlugin PluginOf(string name) =>
        new(name, Name, Path.Combine(Folder, name), new PluginProvider.FromMod(Name, Folder, SourceFolder), Line: null, PluginStrings.None);
}
