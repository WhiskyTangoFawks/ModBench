using MEditService.Commands.Tests.TestSupport;
using MEditService.TestSupport;

namespace MEditService.Commands.Tests;

public sealed class OwnWritesHandlerTests
{
    [Fact]
    public async Task AToldWrite_HoldsThePluginsItsPathsTouchAsWritten_UntilItsEndHandsThem()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var file = Path.Combine(mod.ModFolder, mod.DocumentFile(mod.Npc.ToString()).Require());

        var id = mod.OwnWritesHandler.Begin([file]);
        var begun = mod.Index.Steps.Count;
        var ended = await mod.OwnWritesHandler.End(id, CancellationToken.None);

        var plugin = $"{mod.Plugin.Name} ({mod.Plugin.Origin})";
        Assert.Equal((1, true, $"writing {plugin} | hand {plugin} | written {plugin}"), (begun, ended, string.Join(" | ", mod.Index.Steps)));
    }

    [Fact]
    public async Task EndingAWriteNoneBegan_AnswersFalse_AndHandsNothing()
    {
        using var mod = SourceEditFixture.CompiledPlugin();

        Assert.Equal((false, 0), (await mod.OwnWritesHandler.End(Guid.NewGuid(), CancellationToken.None), mod.Index.Steps.Count));
    }
}
