using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class LongPluginRead
{
    protected const int LongPluginRecords = 400;

    private protected static PluginFixtureData LongPlugin(string name) =>
        new PluginFixtureBuilder(name)
            .WithPlugin("Long.esp", mod =>
            {
                for (var i = 0; i < LongPluginRecords; i++) mod.Npcs.AddNew($"LongNPC{i}");
            })
            .Build();
}
