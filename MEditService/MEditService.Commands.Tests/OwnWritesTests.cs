using MEditService.Commands.Tests.TestSupport;
using MEditService.TestSupport;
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
    public async Task AToldWriteWhoseEndNeverComes_EndsOnItsOwnAfterItsLease()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var file = Path.Combine(mod.ModFolder, mod.DocumentFile(mod.Npc.ToString()).Require());
        var time = new FakeTimeProvider(TimeProvider.System.GetUtcNow());
        var (begin, end) = mod.OwnWritesOn(time);
        var id = Guid.NewGuid();
        begin.Begin(id, [file]);

        time.Advance(TimeSpan.FromMinutes(1));

        var plugin = $"{mod.Plugin.Name} ({mod.Plugin.Origin})";
        Waits.Reached(() => mod.Index.Steps.Count == 3, "the lease ending the write");
        Assert.Equal(($"writing {plugin} | hand {plugin} | written {plugin}", false), (string.Join(" | ", mod.Index.Steps), await end.End(id, CancellationToken.None)));
    }

    [Fact]
    public async Task EndingAWriteNoneBegan_AnswersFalse_AndHandsNothing()
    {
        using var mod = SourceEditFixture.CompiledPlugin();

        Assert.Equal((false, 0), (await mod.OwnWrites.End.End(Guid.NewGuid(), CancellationToken.None), mod.Index.Steps.Count));
    }
}
