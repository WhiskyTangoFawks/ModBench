namespace MEditService.LoadOrder;

/// <summary>What the adapter that owns a changed path answers for it.</summary>
public abstract record PathAnswer
{
    private PathAnswer()
    {
    }

    public sealed record Touches(IReadOnlyList<RegisteredPlugin> Plugins) : PathAnswer;

    /// <summary>The record index reads the path for plugins the adapter cannot name.</summary>
    public sealed record Unnamed : PathAnswer;

    /// <summary>The path is not the adapter's, or the record index reads nothing of it.</summary>
    public sealed record Untouched : PathAnswer;

    public static PathAnswer Of(IReadOnlyList<RegisteredPlugin> plugins) => plugins.Count > 0 ? new Touches(plugins) : new Untouched();

    /// <summary>Each plugin <paramref name="touching"/> answers for each of <paramref name="paths"/>, with the path; null when it
    /// cannot name them for one.</summary>
    public static List<(RegisteredPlugin Plugin, string Path)>? TouchedBy(IEnumerable<string> paths, Func<string, PathAnswer> touching)
    {
        List<(RegisteredPlugin Plugin, string Path)> touched = [];
        foreach (var path in paths)
        {
            switch (touching(path))
            {
                case Unnamed: return null;
                case Touches touches: touched.AddRange(touches.Plugins.Select(plugin => (plugin, path))); break;
            }
        }
        return touched;
    }
}
