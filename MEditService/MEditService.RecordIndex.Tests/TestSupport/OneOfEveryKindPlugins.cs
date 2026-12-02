using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Noggog;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class OneOfEveryKindPlugins(OneOfEveryKindPlugins.TwoPlugins shared)
{
    private protected static readonly PluginAddress OneOfEveryKind = new("OneOfEveryKind.esp", "OneOfEveryKindMod");
    private protected static readonly PluginAddress HeldByAnotherRecord = new("Held.esp", "HeldMod");

    public sealed class TwoPlugins : IDisposable
    {
        private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("plugin-groups")
            .WithPlugin(OneOfEveryKind.Name, mod =>
            {
                mod.Npcs.AddNew("GroupNpc");
                mod.Armors.AddNew("GroupArmor");
                mod.ArmorAddons.AddNew("GroupArmorAddon");
                mod.Keywords.AddNew("GroupKeyword");
                mod.Activators.AddNew("GroupLever");

                var quest = new Quest(mod) { EditorID = "GroupQuest" };
                var topic = new DialogTopic(mod) { EditorID = "GroupTopic", Name = "Greeting" };
                quest.DialogTopics.Add(topic);
                mod.Quests.Add(quest);

                var world = mod.Worldspaces.AddNew("GroupWorld");
                world.Name = "Group World";
                var exterior = new Cell(mod) { Name = "Group Clearing", Grid = new CellGrid { Point = new P2Int(3, -2) } };
                var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = -1 };
                subBlock.Items.Add(exterior);
                var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = -1 };
                block.Items.Add(subBlock);
                world.SubCells.Add(block);

                mod.AddInteriorCells(new Cell(mod) { EditorID = "GroupRoom", Name = "Group Room" });
            }, origin: OneOfEveryKind.Origin)
            .WithPlugin(HeldByAnotherRecord.Name, mod =>
            {
                var topic = new DialogTopic(mod) { EditorID = "HeldTopic" };
                topic.Responses.Add(new DialogResponses(mod) { EditorID = "HeldResponse" });
                var quest = new Quest(mod) { EditorID = "HeldQuest" };
                quest.DialogTopics.Add(topic);
                quest.DialogBranches.Add(new DialogBranch(mod) { EditorID = "HeldBranch" });
                quest.Scenes.Add(new Scene(mod) { EditorID = "HeldScene" });
                mod.Quests.Add(quest);

                var room = new Cell(mod) { EditorID = "HeldRoom" };
                room.Temporary.Add(new PlacedObject(mod) { EditorID = "HeldRef" });
                room.Persistent.Add(new PlacedNpc(mod) { EditorID = "HeldActor" });
                mod.AddInteriorCells(room);
            }, origin: HeldByAnotherRecord.Origin)
            .BuildScattered();

        internal OpenedIndex Index { get; }

        public TwoPlugins() => Index = Indexes.Reconciled(_fixture);

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }

    private protected readonly IQueries _queries = shared.Index.Queries;
}

[CollectionDefinition(Name)]
public sealed class OneOfEveryKindCollection : ICollectionFixture<OneOfEveryKindPlugins.TwoPlugins>
{
    public const string Name = "OneOfEveryKindPlugins collection";
}
