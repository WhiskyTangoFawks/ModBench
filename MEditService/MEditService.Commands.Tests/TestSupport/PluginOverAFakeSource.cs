using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>One winning plugin whose source a <see cref="FakeSourceAdapter"/> holds, and the handlers over it.</summary>
public abstract class PluginOverAFakeSource
{
    protected static readonly string ModFolder = Path.GetFullPath("/fake/mods/FixtureMod");
    protected static readonly PluginAddress Plugin = new("Fixture.esp", "FixtureMod");

    private protected static IServiceProvider Over(FakeSourceAdapter source)
    {
        var entry = new LoadOrderEntry(Plugin.Name, Path.Combine(ModFolder, Plugin.Name), Plugin.Origin, 0, Enabled: true, Winning: true);
        var holder = new LoadOrderHolder();
        holder.Apply(SnapshotPlugins.Snapshot("/fake/game", null, GameRelease.Fallout4, [entry]));
        return TestEditService.Over(holder, source: source);
    }
}
