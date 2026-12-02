using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class BuiltPluginBesideABystander : IDisposable
{
    protected const string Built = "Built.esp";
    private const string Bystander = "Bystander.esp";
    protected const string Master = "Base.esm";

    private readonly LoadOrderHolder _holder = new();
    private protected readonly InMemoryNotificationPublisher _notifications = new();
    private readonly ScatteredFixtureData _fixture;
    private protected readonly LoadOrderEntry _built;
    private readonly LoadOrderEntry _bystander;
    private protected readonly OpenedIndex _index;

    protected BuiltPluginBesideABystander()
    {
        _fixture = new PluginFixtureBuilder("built-plugin-beside-a-bystander")
            .WithPlugin(Master, mod => mod.Npcs.AddNew("BaseNpc"), origin: "BaseMod")
            .WithPlugin(Built, mod => mod.Npcs.AddNew("BuiltNpc"), origin: "SourceMod")
            .WithPlugin(Bystander, mod => mod.Npcs.AddNew("BystanderNpc"), origin: "BystanderMod")
            .BuildScattered();
        _built = _fixture.Plugins.Single(p => p.Name == Built);
        _bystander = _fixture.Plugins.Single(p => p.Name == Bystander);
        SourceMods.Init(_built);
        _index = Indexes.Open(_holder, notifications: _notifications);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private protected void WriteBuilt(bool referencingMaster) =>
        PluginBinaries.Rewrite(_built.Path, mod =>
        {
            if (referencingMaster) mod.Npcs.Add(new Npc(FormKey.Factory($"000800:{Master}"), Fallout4Release.Fallout4));
            mod.Npcs.AddNew("BuiltNpc");
        });

    private protected IReadOnlyList<INotification> SignalNamingBuiltAndTheBystanderUntilTheBystanderIsRead()
    {
        PluginBinaries.Touch(_bystander.Path);
        var before = _notifications.Notifications.Count;
        _index.SignalChange([_built.Key, _bystander.Key]);
        Waits.Reached(() => _notifications.Since(before).Any(n => PluginChanged(_bystander)(n)), "the bystander's re-read");
        return [.. _notifications.Since(before)];
    }
}
