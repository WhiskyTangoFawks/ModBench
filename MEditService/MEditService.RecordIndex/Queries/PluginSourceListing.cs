using MEditService.LoadOrder;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Queries;

/// <summary>The plugins each mod source's plugin source holds, built or not, and the style it declares of each where masters
/// carry one (ADR-0012). One value, so the plugins never go out ahead of their styles. <see cref="Unlisted"/>: each mod source
/// whose plugin source could not be listed, whose plugins here are those it was last listed with.</summary>
public sealed record PluginSourceListing(
    IReadOnlyList<RegisteredPlugin> Plugins, IReadOnlyDictionary<PluginAddress, MasterStyle> Styles, IReadOnlyList<UnlistedPluginSource> Unlisted);

/// <summary>A mod source whose plugin source could not be listed, and why.</summary>
public sealed record UnlistedPluginSource(ModSource Source, string Reason);
