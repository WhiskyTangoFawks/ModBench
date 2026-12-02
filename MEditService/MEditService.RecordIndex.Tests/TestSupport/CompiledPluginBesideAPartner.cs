using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class CompiledPluginBesideAPartner : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private protected readonly LoadOrderEntry _mod;
    private protected readonly LoadOrderEntry _partner;
    private protected readonly InMemoryNotificationPublisher _notifications = new();
    private readonly LoadOrderHolder _holder = new();
    private protected readonly OpenedIndex _index;
    private protected readonly string _npc;

    protected CompiledPluginBesideAPartner()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("compiled-plugin-beside-a-partner")
            .WithPlugin("Fixture.esp", mod => npc = mod.Npcs.AddNew("FixtureNpc").FormKey, origin: "FixtureMod")
            .WithPlugin("Partner.esp", mod => mod.Npcs.AddNew("PartnerNpc"), origin: "PartnerMod")
            .BuildScattered()
            .CompiledPlugin();
        _mod = _fixture.Plugins.Single(p => p.Name == "Fixture.esp");
        _partner = _fixture.Plugins.Single(p => p.Name == "Partner.esp");
        _npc = npc.ToString();
        _index = Indexes.Open(_holder, notifications: _notifications);
        Reconcile(active: true);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private protected void Reconcile(bool active) =>
        _index.Reconcile(_holder, _fixture.DataFolder, [_mod with { Enabled = active }, _partner], GameRelease.Fallout4);
}
