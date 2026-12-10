namespace MEditService.LoadOrder;

/// <summary>A mod source (ADR-0012) in <paramref name="Folder"/>: the mod its build makes, by origin, at the mod folder
/// <paramref name="ModFolder"/> its build writes.</summary>
public sealed record ModSource(string Mod, string ModFolder, string Folder)
{
    /// <summary>The plugin <paramref name="name"/> its build makes, built or not, with no line.</summary>
    public RegisteredPlugin PluginOf(string name) =>
        new(name, Mod, Path.Combine(ModFolder, name), new PluginProvider.FromMod(Mod, ModFolder, Folder), Line: null, PluginStrings.None);
}
