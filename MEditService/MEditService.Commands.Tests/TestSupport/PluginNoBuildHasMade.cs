using MEditService.LoadOrder;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Strings;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>A mod source's plugin source holding a race and an NPC of that race, in a plugin no build has made, and the
/// write side over it, with a record index that lists that plugin.</summary>
public sealed class PluginNoBuildHasMade : IDisposable
{
    private const string Mod = "NeverBuilt";
    private static readonly ModKey Unbuilt = ModKey.FromFileName("Unbuilt.esp");

    private readonly ScratchDirectory _instance = new("medit-unbuilt-");

    public PluginAddress Plugin { get; } = new(Unbuilt.FileName, Mod);

    /// <summary>The mod source's folder, which holds its plugin source.</summary>
    public string Folder { get; }

    public FormKey Race { get; }

    public IServiceProvider Service { get; }

    public PluginNoBuildHasMade()
    {
        var mod = new Fallout4Mod(Unbuilt, Fallout4Release.Fallout4);
        var race = mod.Races.AddNew("UnbuiltRace");
        mod.Npcs.AddNew("UnbuiltNpc").Race.SetTo(race);
        Race = race.FormKey;
        Folder = Directory.CreateDirectory(Path.Combine(_instance, "source", Mod)).FullName;
        CompiledPluginTemplates.WriteCompiledPlugin(Folder, mod);
        File.Delete(Path.Combine(Folder, Unbuilt.FileName));

        var index = HandedWrites.Create();
        Service = TestEditService.Over(new LoadOrderHolder(), index: index.Queries);
        var source = new ModSource(Mod, Path.Combine(_instance, "mods", Mod), Folder);
        index.Listed.Add(source.PluginOf(Unbuilt.FileName));
        Assert.True(Service.GetRequiredService<PutLoadOrderHandler>().Put(
            _instance, _instance, GameRelease.Fallout4, [], [], [], [], [], [], [source], Language.English, [], [])
            .Holds(out _, out _));
    }

    public void Dispose() => _instance.Dispose();
}
