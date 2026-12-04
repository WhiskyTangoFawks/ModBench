using MEditService.Commands.Build;
using MEditService.Commands.Edits;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.SourceAdapter;

namespace MEditService.Commands;

/// <summary>A plugin decompile and repair acts on, with its diagnoses, or why it cannot be.</summary>
internal abstract record RepairTarget
{
    internal sealed record Diagnosed(RegisteredPlugin Plugin, PluginProvider.FromMod Mod) : RepairTarget;

    internal sealed record Refused(DecompileAndRepairRefusal Refusal, string Message) : RepairTarget;

    internal static RepairTarget Of(
        PluginRepairer repairer, LoadOrderSnapshot loadOrder, PluginAddress key, IReadOnlySet<PluginAddress> named, Func<PluginProvider.FromMod, bool> inSourceMod)
    {
        if (loadOrder.Plugin(key) is not { } plugin)
        {
            return new Refused(DecompileAndRepairRefusal.PluginNotLoaded,
                $"{key.Name} from '{key.Origin}' is not in the load order, so there is nothing to repair.");
        }
        if (plugin.Provider is not PluginProvider.FromMod mod)
        {
            return new Refused(DecompileAndRepairRefusal.NotFromAMod,
                $"{plugin.Name} comes from the game or from no mod, so no mod can hold its source.");
        }
        if (!repairer.Diagnose(loadOrder, plugin).Holds(out var diagnoses, out var unread))
            return new Refused(DecompileAndRepairRefusal.Unreadable, $"{plugin.Name} could not be read: {unread.Reason}");
        var inSource = inSourceMod(mod);
        var blockers = TakenWith(loadOrder, plugin, mod, inSource, other =>
            !named.Contains(other.Key) && repairer.Diagnose(loadOrder, other).Holds(out var otherDiagnoses, out _) && otherDiagnoses.Count > 0
                ? otherDiagnoses
                : null);
        if (blockers.Count > 0)
        {
            var repairable = blockers.All(blocker => Malformations.RepairClears(blocker.Diagnoses));
            return new Refused(repairable ? DecompileAndRepairRefusal.OtherPluginRepairable : DecompileAndRepairRefusal.OtherPluginRefused,
                $"{mod.Name} is not a source mod, and making a source folder for {plugin.Name} was refused: "
                + string.Join('\n', blockers.Select(blocker => Malformations.CannotBecomeSource(blocker.Plugin.Name, blocker.Diagnoses))));
        }
        if (diagnoses.Count > 0) return new Diagnosed(plugin, mod);
        return new Refused(
            inSource ? DecompileAndRepairRefusal.NotMalformed : DecompileAndRepairRefusal.NotMalformedOutsideSourceMod,
            $"{plugin.Name} is not malformed, so there is nothing to repair.");
    }

    /// <summary>The other plugins decompile and repair must be named beside the plugin <paramref name="key"/> to take it, or null
    /// where it refuses the plugin whatever is named: from no mod, or with a diagnosis no repair answers.</summary>
    internal static IReadOnlyList<PluginAddress>? NamedWith(
        LoadOrderSnapshot loadOrder, PluginAddress key, ILookup<PluginAddress, LoadOrderDiagnosis> diagnoses, Func<PluginProvider.FromMod, bool> inSourceMod)
    {
        if (loadOrder.Plugin(key) is not { Provider: PluginProvider.FromMod mod } plugin || !diagnoses[key].All(diagnosis => diagnosis.Repairable))
            return null;
        return [.. TakenWith(loadOrder, plugin, mod, inSourceMod(mod), other => diagnoses.Contains(other.Key) ? other : null)
            .Select(taken => taken.Plugin.Key)];
    }

    /// <summary>Whether the mod is a source mod, or the folder the request makes for it already is one.</summary>
    internal static bool InSourceMod(ISourceAdapter source, PluginProvider.FromMod mod, string? madeFolder) =>
        (mod.SourceFolder ?? madeFolder) is { } folder && source.IsSourceMod(folder);

    // Outside a source mod, making its source folder decompiles every plugin the mod provides, and a malformed one
    // cannot become source unless it is repaired beside this one.
    private static List<(RegisteredPlugin Plugin, T Diagnoses)> TakenWith<T>(
        LoadOrderSnapshot loadOrder, RegisteredPlugin plugin, PluginProvider.FromMod mod, bool inSourceMod, Func<RegisteredPlugin, T?> malformation)
        where T : class =>
        inSourceMod
            ? []
            : [.. ModInit.ProvidedBy(loadOrder, mod.Name)
                .Where(other => !PluginAddress.Comparer.Equals(other.Key, plugin.Key))
                .SelectMany(other => malformation(other) is { } diagnoses ? [(other, diagnoses)] : Array.Empty<(RegisteredPlugin, T)>())];
}
