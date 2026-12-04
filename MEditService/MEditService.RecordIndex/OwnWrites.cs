using MEditService.LoadOrder;

namespace MEditService.RecordIndex;

/// <summary>Modbench's own writes until the record index holds them (ADR-0029). No read of a plugin's disk takes one half
/// made, which a check would take for another program's (ADR-0003).</summary>
internal sealed class OwnWrites
{
    private readonly Lock _gate = new();
    private readonly Dictionary<PluginAddress, int> _toDisk = new(PluginAddress.Comparer);
    private readonly HashSet<PluginAddress> _passedBy = new(PluginAddress.Comparer);
    private readonly Dictionary<PluginAddress, int> _unheld = new(PluginAddress.Comparer);
    private readonly Dictionary<PluginAddress, long> _lastBegun = new(PluginAddress.Comparer);
    private readonly Dictionary<PluginAddress, long> _lastBegunOrHeld = new(PluginAddress.Comparer);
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

    /// <summary>False, and the plugin passed by, while a write is on its way to its disk.</summary>
    public bool Checking(PluginAddress plugin)
    {
        lock (_gate)
        {
            if (!_toDisk.ContainsKey(plugin)) return true;
            _passedBy.Add(plugin);
            return false;
        }
    }

    /// <summary>Each of <paramref name="plugins"/> a write began on after <paramref name="since"/>, which a read may have taken
    /// half made: passed by while the write is on its way, else answered to read whole now.</summary>
    public IReadOnlyList<PluginAddress> Overlapped(IReadOnlyCollection<PluginAddress> plugins, long since)
    {
        lock (_gate)
        {
            List<PluginAddress> overlapped = [.. plugins.Where(plugin => _lastBegun.GetValueOrDefault(plugin) > since)];
            _passedBy.UnionWith(overlapped.Where(_toDisk.ContainsKey));
            return [.. overlapped.Where(plugin => !_toDisk.ContainsKey(plugin))];
        }
    }

    /// <summary>A write of <paramref name="plugins"/> the record index does not yet hold.</summary>
    public void Handed(IReadOnlyCollection<PluginAddress> plugins)
    {
        lock (_gate)
        {
            Count(_unheld, plugins, 1);
            Moved(plugins);
        }
    }

    public void Held(IReadOnlyCollection<PluginAddress> plugins)
    {
        lock (_gate)
        {
            Count(_unheld, plugins, -1);
            Moved(plugins);
        }
    }

    /// <summary>Whether a plugin has had an own write the record index did not hold, at any moment from now.</summary>
    public Func<PluginAddress, bool> WritingFromNow()
    {
        var since = Now();
        return plugin =>
        {
            lock (_gate) return _unheld.ContainsKey(plugin) || _lastBegunOrHeld.GetValueOrDefault(plugin) > since;
        };
    }

    private void Moved(IReadOnlyCollection<PluginAddress> plugins)
    {
        _tick++;
        foreach (var plugin in plugins) _lastBegunOrHeld[plugin] = _tick;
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
