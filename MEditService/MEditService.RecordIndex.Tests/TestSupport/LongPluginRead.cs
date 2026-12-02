using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests.TestSupport;

internal static class LongPluginRead
{
    internal const int LongPluginRecords = 400;

    internal static PluginFixtureData LongPlugin(string name) =>
        new PluginFixtureBuilder(name)
            .WithPlugin("Long.esp", mod =>
            {
                for (var i = 0; i < LongPluginRecords; i++) mod.Npcs.AddNew($"LongNPC{i}");
            })
            .Build();
}
