using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda.Plugins;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary><see cref="LightMasterAndChild"/>'s master as a plugin no build has made: its mod source's plugin source, in
/// <paramref name="Source"/>, declares it a light master, and <paramref name="Index"/> lists it.</summary>
internal sealed record LightMasterNoBuildHasMade(ModSource Source, RegisteredPlugin Master, HandedWrites Index)
{
    internal static LightMasterNoBuildHasMade In(string instance)
    {
        var folder = Directory.CreateDirectory(Path.Combine(instance, "LightMod")).FullName;
        CompiledPluginTemplates.WriteCompiledPlugin(folder, LightMasterAndChild.MasterMod());
        File.Delete(Path.Combine(folder, LightMasterAndChild.Master.FileName));
        var source = new ModSource("LightMod", folder, folder);
        var master = source.PluginOf(LightMasterAndChild.Master.FileName);
        var index = HandedWrites.Create();
        index.Listed.Add(master);
        index.Styles[master.Key] = MasterStyle.Small;
        return new(source, master, index);
    }
}
