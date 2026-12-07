using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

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
    public async Task AToldWriteOfAModFolder_HoldsThePluginsItHoldsAsWritten_UntilItsEndReadsEachBackWhole()
    {
        using var root = new ScratchDirectory("medit-own-writes-");
        var modFolder = Directory.CreateDirectory(Path.Combine(root, "mods", "Mod")).FullName;
        var path = Path.Combine(modFolder, "Fixture.esp");
        new Fallout4Mod(ModKey.FromFileName("Fixture.esp"), Fallout4Release.Fallout4).WriteToBinary(path);
        var holder = new LoadOrderHolder();
        holder.Apply(SnapshotPlugins.Snapshot(root, root, GameRelease.Fallout4,
            [new LoadOrderEntry("Fixture.esp", path, "Mod", 0, Enabled: true, Winning: true, NamedProvider: new PluginProvider.FromMod("Mod", modFolder, Path.Combine(root, "source", "Mod")))]));
        var index = HandedWrites.Create();
        var services = TestEditService.Over(holder, index: index.Queries);
        var id = Guid.NewGuid();

        services.GetRequiredService<BeginOwnWriteHandler>().Begin(id, [modFolder]);
        await services.GetRequiredService<EndOwnWriteHandler>().End(id, CancellationToken.None);

        Assert.Equal("writing Fixture.esp (Mod) | hand Fixture.esp (Mod) | written Fixture.esp (Mod)", string.Join(" | ", index.Steps));
        Assert.Equal([HandedPlugin.ReadBack(new PluginAddress("Fixture.esp", "Mod"))], Assert.Single(index.Hands).Require());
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
