using MEditService.TestSupport;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class AbandonedRead : IDisposable
{
    private const string Master = "Master.esm";

    private protected readonly PluginFixtureData _fixture = new PluginFixtureBuilder("abandoned-read").WithPlugin(Master).Build();

    public void Dispose() => _fixture.Dispose();

    private protected OpenedIndex Index() => Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter((Master, () => [])));
}
