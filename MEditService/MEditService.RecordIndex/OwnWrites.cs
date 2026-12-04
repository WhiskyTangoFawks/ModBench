using MEditService.LoadOrder;

namespace MEditService.RecordIndex;

/// <summary>Modbench's own writes until the record index holds them (ADR-0029). No read of a plugin's disk commits one half
/// made, which a check would take for another program's (ADR-0003).</summary>
internal sealed class OwnWrites
{
    private readonly Lock _gate = new();
    private readonly Dictionary<PluginAddress, int> _toDisk = new(PluginAddress.Comparer);
    private readonly HashSet<PluginAddress> _passedBy = new(PluginAddress.Comparer);
    private readonly Dictionary<PluginAddress, int> _unheld = new(PluginAddress.Comparer);
    private readonly Dictionary<PluginAddress, long> _lastBegun = new(PluginAddress.Comparer);
    private readonly Dictionary<PluginAddress, long> _lastStateChange = new(PluginAddress.Comparer);
    private long _tick;

    /// <summary>A write about to touch <paramref name="plugins"/>' disk.</summary>
    public void Begin(IReadOnlyCollection<PluginAddress> plugins)
    {
        lock (_gate)
        {
            Count(_toDisk, plugins, 1);
            Handed(plugins);
            foreach (var plugin in plugins) _lastBegun[plugin] = _tick;
        }
    }

    /// <summary>Ends a write's way to <paramref name="plugins"/>' disk, and answers each a read passed by meanwhile, now to read whole.</summary>
    public IReadOnlyList<PluginAddress> OnDisk(IReadOnlyCollection<PluginAddress> plugins)
    {
        lock (_gate)
        {
            Count(_toDisk, plugins, -1);
            Held(plugins);
            return [.. plugins.Where(plugin => !_toDisk.ContainsKey(plugin) && _passedBy.Remove(plugin))];
        }
    }

    public bool ToDisk(PluginAddress plugin)
    {
        lock (_gate) return _toDisk.ContainsKey(plugin);
    }

    public long Now()
    {
        lock (_gate) return _tick;
    }

    /// <summary>Whether a write began on <paramref name="plugin"/> after <paramref name="since"/>.</summary>
    public bool Began(PluginAddress plugin, long since)
    {
        lock (_gate) return _lastBegun.GetValueOrDefault(plugin) > since;
    }

    /// <summary>Passes <paramref name="plugins"/> by while a write is on its way to their disk, and answers the rest, now to
    /// read whole.</summary>
    public IReadOnlyList<PluginAddress> PassBy(IReadOnlyCollection<PluginAddress> plugins)
    {
        lock (_gate)
        {
            _passedBy.UnionWith(plugins.Where(_toDisk.ContainsKey));
            return [.. plugins.Where(plugin => !_toDisk.ContainsKey(plugin))];
        }
    }

    /// <summary>A write of <paramref name="plugins"/> the record index does not yet hold.</summary>
    public void Handed(IReadOnlyCollection<PluginAddress> plugins)
    {
        lock (_gate)
        {
            Count(_unheld, plugins, 1);
            StateChanged(plugins);
        }
    }

    public void Held(IReadOnlyCollection<PluginAddress> plugins)
    {
        lock (_gate)
        {
            Count(_unheld, plugins, -1);
            StateChanged(plugins);
        }
    }

    /// <summary>Whether a plugin has had an own write the record index did not hold, at any moment from now.</summary>
    public Func<PluginAddress, bool> WritingFromNow()
    {
        var since = Now();
        return plugin =>
        {
            lock (_gate) return _unheld.ContainsKey(plugin) || _lastStateChange.GetValueOrDefault(plugin) > since;
        };
    }

    private void StateChanged(IReadOnlyCollection<PluginAddress> plugins)
    {
        _tick++;
        foreach (var plugin in plugins) _lastStateChange[plugin] = _tick;
    }

    private static void Count(Dictionary<PluginAddress, int> counts, IEnumerable<PluginAddress> plugins, int by)
    {
        foreach (var plugin in plugins)
        {
            var count = counts.GetValueOrDefault(plugin) + by;
            if (count == 0) counts.Remove(plugin);
            else counts[plugin] = count;
        }
    }
}
