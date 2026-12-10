using MEditService.TestSupport;

namespace MEditService.RecordIndex.Tests.TestSupport;

internal static class QuietLogs
{
    /// <summary>Whether nothing was logged for half a second: the store pays its checkpoints off the commit's turn.</summary>
    internal static bool IsQuiet(List<LogEntry> log)
    {
        int before;
        lock (log) before = log.Count;
        Thread.Sleep(TimeSpan.FromMilliseconds(500));
        lock (log) return log.Count == before;
    }
}
