using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class PluginBehindAParkingSource : IDisposable
{
    private const string Plugin = "Swapped.esp";

    private protected readonly PluginFixtureData _fixture = new PluginFixtureBuilder("read-meets-swap")
        .WithPlugin(Plugin, mod => mod.Npcs.AddNew("SwappedNpc"))
        .Build();

    private readonly LoadOrderHolder _holder = new();
    private protected readonly ParkingSource _source = new();
    private protected readonly InMemoryNotificationPublisher _notifications = new();
    private protected readonly OpenedIndex _index;

    protected PluginBehindAParkingSource()
    {
        _index = Indexes.Open(_holder, source: _source, notifications: _notifications);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _source.Dispose();
        _fixture.Dispose();
    }
}
