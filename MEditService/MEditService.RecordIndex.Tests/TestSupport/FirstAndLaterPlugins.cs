using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class FirstAndLaterPlugins
{
    private protected static readonly PluginAddress FirstPlugin = new("First.esp", PluginOrigin.DataDirectory);

    private protected static ScatteredFixtureData Fixture() =>
        new PluginFixtureBuilder("whole-set-refusal")
            .WithPlugin("First.esp", mod => mod.Npcs.AddNew("FirstNpc"))
            .WithPlugin("Later.esp")
            .BuildScattered();
}
