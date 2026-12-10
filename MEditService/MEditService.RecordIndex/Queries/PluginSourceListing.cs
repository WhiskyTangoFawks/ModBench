using MEditService.LoadOrder;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Queries;

/// <summary>The plugins each mod source's plugin source holds, built or not, and of each the style its plugin source declares,
/// where masters carry one (ADR-0012). One value, so the plugins never go out ahead of their styles.</summary>
public sealed record PluginSourceListing(IReadOnlyList<RegisteredPlugin> Plugins, IReadOnlyDictionary<PluginAddress, MasterStyle> Styles);
