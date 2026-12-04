using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.Commands.Tests;

public sealed class SetPluginFileFlagsHandlerTests : IDisposable
{
    private readonly ScratchDirectory _scratch = new("set-plugin-file-flags-");

    public void Dispose() => _scratch.Dispose();

    private string PluginHolding(string fileName, uint id)
    {
        var path = Path.Combine(_scratch, fileName);
        var mod = new Fallout4Mod(ModKey.FromFileName(fileName), Fallout4Release.Fallout4);
        mod.Npcs.Add(new Npc(new FormKey(mod.ModKey, id), Fallout4Release.Fallout4));
        mod.WriteToBinary(path);
        return path;
    }

    private static PluginFileFlagsToSet Small(string path) => new(path, new Dictionary<string, bool> { ["Small"] = true });

    [Fact]
    public async Task AFlagWhoseRangeThePluginExceeds_IsRefusedNamingWhy_WhileTheRestAreSet()
    {
        var fits = PluginHolding("Fits.esp", 0x800);
        var exceeds = PluginHolding("Exceeds.esp", 0x1000);
        var exceedsBefore = File.ReadAllBytes(exceeds);

        var result = await TestEditService.SetPluginFileFlagsHandler().Set([Small(exceeds), Small(fits)], GameRelease.Fallout4);

        Assert.Equal([fits], result.Applied.Select(set => set.Path));
        Assert.Equal([fits], result.Written);
        var refused = Assert.Single(result.Refused);
        Assert.Equal((exceeds, PluginFileFlagRefusal.FormIdOutsideFlagLimit), (refused.Item, refused.Refusal));
        Assert.Contains("light range", refused.Message);
        Assert.Equal(exceedsBefore, File.ReadAllBytes(exceeds));
    }

    [Fact]
    public async Task SettingFlags_HoldsThePluginsTheLoadOrderHoldsAsWrittenFromBeforeItTouchesTheDisk_AndHandsOnlyThemToReadBack()
    {
        using var data = new PluginFixtureBuilder("set-plugin-file-flags-held").WithPlugin("Held.esp").Build();
        var holder = new LoadOrderHolder();
        holder.Apply(SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));
        var held = Assert.Single(data.Plugins);
        var index = HandedWrites.Create();
        var before = File.ReadAllBytes(held.Path);
        byte[]? whenBegun = null;
        index.WhenWriting = () => whenBegun = File.ReadAllBytes(held.Path);

        var result = await TestEditService.SetPluginFileFlagsHandler(holder, index.Queries)
            .Set([Small(held.Path), Small(PluginHolding("Loose.esp", 0x800))], GameRelease.Fallout4);

        Assert.Equal(2, result.Applied.Count);
        Assert.Equal([HandedPlugin.ReadBack(held.Key)], Assert.Single(index.Hands).Require());
        var plugin = $"{held.Key.Name} ({held.Key.Origin})";
        Assert.Equal($"writing {plugin} | hand {plugin} | written {plugin}", string.Join(" | ", index.Steps));
        Assert.Equal(before, whenBegun);
    }

    [Fact]
    public async Task AWriteThatReachesAHeldPluginItsGestureDidNotMark_IsRefused_AndLeavesThatPluginAsItWas()
    {
        using var data = new PluginFixtureBuilder("set-plugin-file-flags-marked").WithPlugin("Held.esp").WithPlugin("Other.esp").Build();
        var holder = new LoadOrderHolder();
        holder.Apply(SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));
        var (held, other) = (data.Plugins.Single(plugin => plugin.Name == "Held.esp"), data.Plugins.Single(plugin => plugin.Name == "Other.esp"));
        var otherBefore = File.ReadAllBytes(other.Path);
        var handler = TestEditService.Over(holder, adapter: new WritingTo(other.Path)).GetRequiredService<SetPluginFileFlagsHandler>();

        await Assert.ThrowsAsync<InvalidOperationException>(() => handler.Set([Small(held.Path)], GameRelease.Fallout4));

        Assert.Equal(otherBefore, File.ReadAllBytes(other.Path));
    }

    private sealed class WritingTo(string path) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override Answer<string, PluginFailure> SetLoadFlags(OwnWriteMark mark, string pluginPath, IReadOnlyDictionary<string, bool> flags, GameRelease gameRelease) =>
            base.SetLoadFlags(mark, path, flags, gameRelease);
    }
}
