using MEditService.LoadOrder;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Queries;

/// <summary>Each plugin source's plugins, built or not, and their declared styles (ADR-0012), in one value so neither goes
/// out ahead of the other. An <see cref="Unlisted"/> source keeps the plugins it was last listed with.</summary>
public sealed record PluginSourceListing(
    IReadOnlyList<RegisteredPlugin> Plugins, IReadOnlyDictionary<PluginAddress, MasterStyle> Styles, IReadOnlyList<UnlistedPluginSource> Unlisted);

/// <summary>A mod source whose plugin source could not be listed, and why.</summary>
public sealed record UnlistedPluginSource(ModSource Source, string Reason);
