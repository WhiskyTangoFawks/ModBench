using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests.TestSupport;

internal static class FirstAndLaterPlugins
{
    internal static readonly PluginAddress FirstPlugin = new("First.esp", PluginOrigin.DataDirectory);

    internal static ScatteredFixtureData Fixture() =>
        new PluginFixtureBuilder("first-and-later-plugins")
            .WithPlugin("First.esp", mod => mod.Npcs.AddNew("FirstNpc"))
            .WithPlugin("Later.esp")
            .BuildScattered();
}
