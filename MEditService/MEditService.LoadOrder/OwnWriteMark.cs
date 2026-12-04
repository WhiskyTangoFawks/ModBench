namespace MEditService.LoadOrder;

/// <summary>An own write the record index reads as in flight (ADR-0029). Every write to a plugin file or plugin source takes
/// one and requires it to hold what it writes, so none reaches the disk unmarked or under another plugin's mark.</summary>
public abstract class OwnWriteMark
{
    protected OwnWriteMark()
    {
    }

    public void RequirePlugin(PluginAddress plugin)
    {
        if (!Covers(plugin)) throw Unheld($"{plugin.Name} ({plugin.Origin})");
    }

    /// <summary>Requires the mark to hold the plugin whose file is at the full <paramref name="path"/>, when the load order holds one.</summary>
    public void RequireFile(string path)
    {
        if (!CoversFile(path)) throw Unheld(path);
    }

    /// <summary>Requires the mark to hold every plugin whose plugin source <paramref name="sourceFolder"/> holds.</summary>
    public void RequireSourceFolder(string sourceFolder)
    {
        if (!CoversSourceFolder(sourceFolder)) throw Unheld($"the plugins sourced from {sourceFolder}");
    }

    protected abstract bool Covers(PluginAddress plugin);

    protected abstract bool CoversFile(string path);

    protected abstract bool CoversSourceFolder(string sourceFolder);

    private static InvalidOperationException Unheld(string written) =>
        new($"A write reached {written} under a mark that does not hold it: every own write marks what it writes first (ADR-0029).");
}
