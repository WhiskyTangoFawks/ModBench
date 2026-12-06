using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;

namespace MEditService.Commands;

/// <summary>One diagnosis of a malformed plugin, and the other plugins decompile and repair must be named beside its
/// plugin to take it; null where it refuses the plugin whatever is named (commands.md, No dead entries).</summary>
public sealed record PluginDiagnosisReport(string Plugin, string Origin, string Text, IReadOnlyList<PluginAddress>? RepairedWith);

/// <summary>The malformed-plugin scan as the Problems panel and the Plugins view show it, with what decompile and repair
/// takes (source.md, Decompile and repair).</summary>
public sealed class PluginDiagnoses
{
    private readonly IQueries _queries;
    private readonly LoadOrderHolder _loadOrder;
    private readonly ISourceAdapter _source;

    internal PluginDiagnoses(IQueries queries, LoadOrderHolder loadOrder, ISourceAdapter source) =>
        (_queries, _loadOrder, _source) = (queries, loadOrder, source);

    public Answer<IReadOnlyList<PluginDiagnosisReport>, IndexRefused> Get(CancellationToken cancel)
    {
        if (!_queries.GetLoadOrderDiagnoses(cancel).Holds(out var diagnoses, out var refused)) return refused;
        var byPlugin = diagnoses.ToLookup(diagnosis => new PluginAddress(diagnosis.Plugin, diagnosis.Origin), PluginAddress.Comparer);
        var loadOrder = _loadOrder.Held?.Snapshot;
        var namedWith = byPlugin.ToDictionary(plugin => plugin.Key, plugin => loadOrder is null ? null
            : RepairTarget.NamedWith(loadOrder, plugin.Key, byPlugin, mod => RepairTarget.InSourceMod(_source, mod, madeFolder: null)), PluginAddress.Comparer);
        return diagnoses.Select(diagnosis => new PluginDiagnosisReport(diagnosis.Plugin, diagnosis.Origin, diagnosis.Text,
            namedWith[new(diagnosis.Plugin, diagnosis.Origin)])).ToList();
    }
}
