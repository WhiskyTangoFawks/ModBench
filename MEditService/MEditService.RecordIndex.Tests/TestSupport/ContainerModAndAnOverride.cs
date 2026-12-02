using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class ContainerModAndAnOverride : IDisposable
{
    protected const string Overrides = "Overrides.esp";

    private protected readonly ScatteredFixtureData _fixture;
    private protected readonly ContainerModPlugin.Keys _keys;
    private protected readonly FormKey _npc;
    private protected readonly FormKey _quest;
    private protected readonly FormKey _topic;
    private protected readonly ScratchDirectory _instances = new("medit-write-naming-its-files-");
    private protected readonly CountingTreeSource _source = new(TestAdapters.Source());
    private protected readonly LoadOrderHolder _holder = new();
    private protected readonly OpenedIndex _index;

    protected ContainerModAndAnOverride()
    {
        var (keys, npc, quest, topic) = (default(ContainerModPlugin.Keys), default(FormKey), default(FormKey), default(FormKey));
        _fixture = new PluginFixtureBuilder("write-naming-its-files")
            .WithPlugin(ContainerMod.PluginName, mod =>
            {
                keys = ContainerModPlugin.AddTo(mod);
                npc = mod.Npcs.AddNew(ContainerMod.NpcEditorId).FormKey;
                var owner = mod.Quests.AddNew("FixtureQuest");
                var held = new DialogTopic(mod) { EditorID = "FixtureTopic" };
                owner.DialogTopics.Add(held);
                (quest, topic) = (owner.FormKey, held.FormKey);
            }, origin: ContainerMod.Origin)
            .WithPlugin(Overrides, (mod, _) => mod.Npcs.Add(new Npc(npc, Fallout4Release.Fallout4) { EditorID = "OverriddenNpc" }), origin: "OverridesMod")
            .BuildScattered()
            .CompiledPlugin();
        (_keys, _npc, _quest, _topic) = (keys, npc, quest, topic);
        _index = Indexes.Open(_holder, source: _source);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, Instance("written"));
    }

    public void Dispose()
    {
        _index.Dispose();
        _instances.Dispose();
        _fixture.Dispose();
    }

    private protected LoadOrderEntry Container => _fixture.Plugins.Single(plugin => plugin.Name == ContainerMod.PluginName);

    private protected string Instance(string name) => Directory.CreateDirectory(Path.Combine(_instances, name)).FullName;
}
