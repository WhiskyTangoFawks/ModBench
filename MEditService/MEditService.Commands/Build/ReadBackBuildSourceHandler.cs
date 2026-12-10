using MEditService.Commands.Edits;
using MEditService.LoadOrder;
using MEditService.SourceAdapter;

namespace MEditService.Commands.Build;

/// <summary>Null once the record index holds the plugin source read back; otherwise why not.</summary>
public sealed record SourceReadBack(string? Failure);

/// <summary>A build's read-back after its command step: a command step's program writes plugin source no one hands
/// (source.md, Build, stories 18 and 23; ADR-0029).</summary>
public sealed class ReadBackBuildSourceHandler
{
    private readonly LoadOrderHolder _loadOrder;
    private readonly ISourceAdapter _source;
    private readonly HeldWrites _held;

    // Internal so only CommandHandlers.AddCommandHandlers builds one, like every other handler.
    internal ReadBackBuildSourceHandler(LoadOrderHolder loadOrder, ISourceAdapter source, HeldWrites held) =>
        (_loadOrder, _source, _held) = (loadOrder, source, held);

    /// <summary>Answers once the record index holds the plugin source <paramref name="sourceFolder"/> holds now, as <paramref name="mod"/>'s,
    /// and the plugins the load order sources from it, whose source may be gone; otherwise why not.</summary>
    public async Task<SourceReadBack> ReadBackAsync(string mod, string sourceFolder, CancellationToken cancel = default)
    {
        if (!_source.PluginsWithPluginSourceIn(sourceFolder).Holds(out var listed, out var unlisted)) return new SourceReadBack(unlisted.Reason);
        var sourced = _loadOrder.Held is { Snapshot: var loadOrder } ? HandedPlugins.SourcedFrom(loadOrder, sourceFolder) : [];
        return new SourceReadBack(await _held.WhyNotHeld(HeldWrites.ReadBackOf([], [.. listed.Select(plugin => new PluginAddress(plugin, mod)), .. sourced]), cancel));
    }
}
