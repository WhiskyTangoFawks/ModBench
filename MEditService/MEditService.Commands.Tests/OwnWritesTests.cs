using MEditService.Commands.Tests.TestSupport;
using MEditService.TestSupport;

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
        var ended = (await end.End(id, CancellationToken.None)).Holds(out _, out _);

        var plugin = $"{mod.Plugin.Name} ({mod.Plugin.Origin})";
        Assert.Equal((1, true, $"writing {plugin} | hand {plugin} | written {plugin}"), (begun, ended, string.Join(" | ", mod.Index.Steps)));
    }

    [Fact]
    public async Task AToldWriteToAPathOfASourceRepositoryNoPluginsTreeHolds_HoldsEveryPluginAsWritten()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var (begin, end) = mod.OwnWrites;
        var id = Guid.NewGuid();

        begin.Begin(id, [Path.Combine(mod.ModFolder, "build.json")]);
        await end.End(id, CancellationToken.None);

        Assert.Equal("writing every plugin | hand every plugin | written every plugin", string.Join(" | ", mod.Index.Steps));
    }

    [Fact]
    public async Task ABeginThatArrivesAfterItsEnd_HoldsNothing()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var file = Path.Combine(mod.ModFolder, mod.DocumentFile(mod.Npc.ToString()).Require());
        var (begin, end) = mod.OwnWrites;
        var id = Guid.NewGuid();

        await end.End(id, CancellationToken.None);
        begin.Begin(id, [file]);

        Assert.Empty(mod.Index.Steps);
    }

    [Fact]
    public async Task EndingAWriteNoneBegan_IsRefused_AndHandsNothing()
    {
        using var mod = SourceEditFixture.CompiledPlugin();

        var ended = await mod.OwnWrites.End.End(Guid.NewGuid(), CancellationToken.None);

        Assert.Equal((false, 0), (ended.Holds(out _, out _), mod.Index.Steps.Count));
    }
}

public sealed class FollowSourceFolderMoveHandlerTests
{
    [Fact]
    public void FollowingAMovedSourceFolder_HoldsThePluginsItSourcesAsWritten_WhileItWrites()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var movedTo = mod.ModFolder + " Moved";
        Directory.Move(mod.ModFolder, movedTo);

        mod.FollowSourceFolderMove.Follow(mod.ModFolder, movedTo);

        var plugin = $"{mod.Plugin.Name} ({mod.Plugin.Origin})";
        Assert.Equal($"writing {plugin} | written {plugin}", string.Join(" | ", mod.Index.Steps));
    }
}
