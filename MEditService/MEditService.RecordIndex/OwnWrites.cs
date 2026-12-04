using MEditService.LoadOrder;

namespace MEditService.RecordIndex;

/// <summary>Modbench's own writes until the record index holds them (ADR-0029). No read of a plugin's disk meets one half
/// made, which a check would take for another program's (ADR-0003).</summary>
internal sealed class OwnWrites
{
    private readonly Lock _gate = new();
    private readonly Dictionary<PluginAddress, int> _toDisk = new(PluginAddress.Comparer);
    private readonly Dictionary<PluginAddress, int> _reading = new(PluginAddress.Comparer);
    private readonly HashSet<PluginAddress> _passedBy = new(PluginAddress.Comparer);
    private readonly List<(IReadOnlyCollection<PluginAddress> Plugins, TaskCompletionSource Begun)> _waiting = [];
    private readonly Dictionary<PluginAddress, int> _unheld = new(PluginAddress.Comparer);
    // The tick each plugin's own writes last began or were held at, so a read knows of one that came and went during it.
    private readonly Dictionary<PluginAddress, long> _moved = new(PluginAddress.Comparer);
    private long _tick;

    /// <summary>Completes once a write may touch <paramref name="plugins"/>' disk: no read of it runs.</summary>
    public Task Begin(IReadOnlyCollection<PluginAddress> plugins)
    {
        lock (_gate)
        {
            if (!plugins.Any(_reading.ContainsKey))
            {
                Start(plugins);
                return Task.CompletedTask;
            }
            var begun = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            _waiting.Add((plugins, begun));
            return begun.Task;
        }
    }

    /// <summary>Ends a write's way to <paramref name="plugins"/>' disk, and answers each a check passed by meanwhile, now to read.</summary>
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

    /// <summary>A read of <paramref name="plugins"/>' disk, which a write waits out: none is on its way there.</summary>
    public void Reading(IReadOnlyCollection<PluginAddress> plugins)
    {
        lock (_gate) Count(_reading, plugins, 1);
    }

    /// <summary>A check's read of <paramref name="plugin"/>'s disk; false, and passed by, while a write is on its way there.</summary>
    public bool Checking(PluginAddress plugin)
    {
        lock (_gate)
        {
            if (_toDisk.ContainsKey(plugin))
            {
                _passedBy.Add(plugin);
                return false;
            }
            Count(_reading, [plugin], 1);
            return true;
        }
    }

    /// <summary>Ends a read of <paramref name="plugins"/>' disk, and begins each write waiting on it alone.</summary>
    public void Read(IReadOnlyCollection<PluginAddress> plugins)
    {
        lock (_gate)
        {
            Count(_reading, plugins, -1);
            foreach (var write in _waiting.Where(write => !write.Plugins.Any(_reading.ContainsKey)).ToList())
            {
                _waiting.Remove(write);
                Start(write.Plugins);
                write.Begun.SetResult();
            }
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
    public Func<PluginAddress, bool> Since()
    {
        long since;
        lock (_gate) since = _tick;
        return plugin =>
        {
            lock (_gate) return _unheld.ContainsKey(plugin) || _moved.GetValueOrDefault(plugin) > since;
        };
    }

    private void Start(IReadOnlyCollection<PluginAddress> plugins)
    {
        Count(_toDisk, plugins, 1);
        Handed(plugins);
    }

    private void Moved(IReadOnlyCollection<PluginAddress> plugins)
    {
        _tick++;
        foreach (var plugin in plugins) _moved[plugin] = _tick;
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
