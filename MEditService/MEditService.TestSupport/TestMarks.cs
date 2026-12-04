using MEditService.RepositoriesLib;

namespace MEditService.TestSupport;

/// <summary>The mark a test writes a plugin file or plugin source under where no record index runs.</summary>
public static class TestMarks
{
    public static readonly OwnWriteMark Unheld = new Mark();

    private sealed class Mark : OwnWriteMark;
}
