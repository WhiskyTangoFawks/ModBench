using MEditService.LoadOrder;

namespace MEditService.TestSupport;

/// <summary>Marks a test writes a plugin file or plugin source under where no record index runs.</summary>
public static class TestMarks
{
    /// <summary>Holds every plugin.</summary>
    public static readonly OwnWriteMark Unheld = new Holding(true);

    /// <summary>Holds no plugin, as a mark for another plugin than the one written.</summary>
    public static readonly OwnWriteMark ForNone = new Holding(false);

    private sealed class Holding(bool every) : OwnWriteMark
    {
        protected override bool Covers(PluginAddress plugin) => every;

        protected override bool CoversFile(string path) => every;

        protected override bool CoversSourceFolder(string sourceFolder) => every;
    }
}
