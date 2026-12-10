using MEditService.LoadOrder;
using Mutagen.Bethesda.Plugins;

namespace MEditService.TestSupport;

/// <summary>The styles no plugin source declares, for a read whose masters each have a file.</summary>
public static class PluginSourceStyles
{
    public static readonly IReadOnlyDictionary<PluginAddress, MasterStyle> None = new Dictionary<PluginAddress, MasterStyle>(PluginAddress.Comparer);
}
