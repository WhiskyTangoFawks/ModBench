using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Masters;
using Mutagen.Bethesda.Plugins.Meta;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.PluginAdapter;

/// <summary>Where a game's masters each carry a style (full, medium or light), Mutagen reads or writes no
/// FormID of a plugin without its masters' styles, and only each master's own header says it.</summary>
internal static class MasterStyles
{
    /// <summary>For a read with no load order, or with the one Mod Management handed, which holds no plugin no build has made.</summary>
    internal static readonly IReadOnlyDictionary<PluginAddress, MasterStyle> NoneDeclared = new Dictionary<PluginAddress, MasterStyle>(PluginAddress.Comparer);

    /// <summary>Null for a game whose masters share one style, or with no load order to find them in. A
    /// master whose header does not read fails the read naming that master.</summary>
    internal static IReadOnlyCache<IModMasterStyledGetter, ModKey>? Of(
        ModPath plugin, LoadOrderSnapshot? loadOrder, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles)
    {
        if (loadOrder is null || !AreStyled(loadOrder)) return null;
        var masters = MasterReferenceCollection.FromPath(plugin, loadOrder.GameRelease).Masters.Select(reference => reference.Master);
        return Of(masters, loadOrder, pluginSourceStyles).Holds(out var styles, out var unread) ? styles : throw new PluginFailureException(unread);
    }

    /// <summary>Null for a game whose masters share one style. A master the load order does not hold is
    /// left out, so the read or write names it as missing; one whose header does not read fails the answer.</summary>
    internal static Answer<IReadOnlyCache<IModMasterStyledGetter, ModKey>?, PluginFailure> Of(
        IEnumerable<ModKey> masters, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles)
    {
        if (!AreStyled(loadOrder)) return PluginAnswer.Of<IReadOnlyCache<IModMasterStyledGetter, ModKey>?>(null);
        var styles = new List<IModMasterStyledGetter>();
        foreach (var (master, plugin) in Held(masters, loadOrder))
        {
            // The game reads a built master by its own header, so a declared style stands only for one no build has made (ADR-0012).
            if (!File.Exists(plugin.Path) && pluginSourceStyles.TryGetValue(plugin.Key, out var declared))
            {
                styles.Add(new KeyedMasterStyle(master, declared));
                continue;
            }
            if (!PluginFailure.Answer(() => KeyedMasterStyle.FromPath(new ModPath(master, plugin.Path), loadOrder.GameRelease)).Holds(out var style, out var unread))
                return new PluginFailure.MasterUnreadable(master, unread);
            styles.Add(style);
        }
        return PluginAnswer.Of<IReadOnlyCache<IModMasterStyledGetter, ModKey>?>(Cached(styles));
    }

    /// <summary>What the FormKeys of <paramref name="plugin"/>'s FormIDs depend on besides its own bytes: each master's
    /// style under <paramref name="loadOrder"/>. Empty for a game whose masters share one style.</summary>
    internal static string Fingerprint(ModPath plugin, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        Of(plugin, loadOrder, pluginSourceStyles) is { } styles
            ? string.Join(';', styles.Items.Select(master => $"{master.ModKey}:{master.MasterStyle}").Order(StringComparer.Ordinal))
            : "";

    private static bool AreStyled(LoadOrderSnapshot loadOrder) => GameConstants.Get(loadOrder.GameRelease).SeparateMasterLoadOrders;

    private static IEnumerable<(ModKey Master, RegisteredPlugin Plugin)> Held(IEnumerable<ModKey> masters, LoadOrderSnapshot loadOrder)
    {
        var plugins = CopyOfEachFilename(loadOrder).ToDictionary(plugin => plugin.Name, StringComparer.OrdinalIgnoreCase);
        return masters.Where(master => plugins.ContainsKey(master.FileName.String)).Select(master => (master, plugins[master.FileName.String]));
    }

    private static Cache<IModMasterStyledGetter, ModKey> Cached(IEnumerable<IModMasterStyledGetter> styles)
    {
        var cache = new Cache<IModMasterStyledGetter, ModKey>(master => master.ModKey);
        cache.Set(styles);
        return cache;
    }

    /// <summary>A copy a line names stands for its filename; a plugin with no line is found after them.</summary>
    internal static IEnumerable<RegisteredPlugin> CopyOfEachFilename(LoadOrderSnapshot loadOrder) =>
        loadOrder.JudgedCopies().Concat(loadOrder.InJudgedOrder()).DistinctBy(file => file.Name, StringComparer.OrdinalIgnoreCase);
}
