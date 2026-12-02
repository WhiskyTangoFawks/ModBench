using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class OneNpcPlugin : IDisposable
{
    private protected readonly PluginFixtureData _fixture = new PluginFixtureBuilder("read-out-of-memory")
        .WithPlugin("Plugin.esp", mod => mod.Npcs.AddNew("Npc")).Build();

    public void Dispose() => _fixture.Dispose();

    protected const string MoreThanAMegabyte = "SELECT n AS form_key FROM range(20000000) t(n) ORDER BY random()";
}
