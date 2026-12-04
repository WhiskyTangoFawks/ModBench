using MEditService.Commands.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;

namespace MEditService.Commands.Tests;

public sealed class BeginAndEndOwnWriteHandlerTests
{
    [Fact]
    public async Task AToldWrite_HoldsThePluginsItsPathsTouchAsWritten_UntilItsEndHandsThem()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var file = Path.Combine(mod.ModFolder, mod.DocumentFile(mod.Npc.ToString()).Require());
        var (begin, end) = mod.OwnWrites;
        var id = Guid.NewGuid();

        begin.Begin(id, [file]);
        var begun = mod.Index.Steps.Count;
        var ended = await end.End(id, CancellationToken.None);

        var plugin = $"{mod.Plugin.Name} ({mod.Plugin.Origin})";
        Assert.Equal((1, true, $"writing {plugin} | hand {plugin} | written {plugin}"), (begun, ended, string.Join(" | ", mod.Index.Steps)));
    }

    [Fact]
    public async Task AToldWriteWhoseEndDoesNotComeWithinItsLease_IsHandedSayingSo_AndItsLateEndHandsItAgain()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var file = Path.Combine(mod.ModFolder, mod.DocumentFile(mod.Npc.ToString()).Require());
        var time = new FakeTimeProvider(TimeProvider.System.GetUtcNow());
        List<LogEntry> log = [];
        var (begin, end) = mod.OwnWritesOn(time, log);
        var id = Guid.NewGuid();
        begin.Begin(id, [file]);

        time.Advance(TimeSpan.FromMinutes(1));
        Waits.Reached(() => mod.Index.Steps.Count == 3, "the lease handing the write");
        var ended = await end.End(id, CancellationToken.None);

        var plugin = $"{mod.Plugin.Name} ({mod.Plugin.Origin})";
        List<LogEntry> warned;
        lock (log) warned = [.. log.Where(entry => entry.Level == LogLevel.Warning)];
        Assert.Equal(
            ($"writing {plugin} | hand {plugin} | written {plugin} | hand {plugin}", true, 1),
            (string.Join(" | ", mod.Index.Steps), ended, warned.Count(entry => entry.Message.Contains(file, StringComparison.Ordinal))));
    }

    [Fact]
    public async Task EndingAWriteNoneBegan_AnswersFalse_AndHandsNothing()
    {
        using var mod = SourceEditFixture.CompiledPlugin();

        Assert.Equal((false, 0), (await mod.OwnWrites.End.End(Guid.NewGuid(), CancellationToken.None), mod.Index.Steps.Count));
    }
}
