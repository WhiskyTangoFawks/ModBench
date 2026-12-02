using MEditService.Codec.Schema;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class AlphaAndBetaOverridingIt
{
    private protected static readonly PluginAddress AlphaKey = new("Alpha.esp", "ModA");
    private protected static readonly PluginAddress BetaKey = new("Beta.esp", "ModB");

    private protected sealed class FixtureWithEveryKindOfExtractedRowAndBetaOverridingAlphasNpc : IDisposable
    {
        public FixtureWithEveryKindOfExtractedRowAndBetaOverridingAlphasNpc(string prefix)
        {
            string sharedNpcFk = "";
            (string, string, string, string, string, string, string) betaKeys = ("", "", "", "", "", "", "");
            Plugins = new PluginFixtureBuilder(prefix)
                .WithPlugin(AlphaKey.Name, mod => (_, sharedNpcFk, _, _, _, _, _) = Populate(mod, "A"), origin: AlphaKey.Origin)
                .WithPlugin(BetaKey.Name, (mod, built) =>
                {
                    betaKeys = Populate(mod, "B");
                    var alpha = built[0];
                    mod.ModHeader.MasterReferences.Add(new MasterReference { Master = alpha.ModKey });
                    mod.Npcs.Set(alpha.Npcs.Single(n => n.FormKey.ToString() == sharedNpcFk).DeepCopy());
                }, origin: BetaKey.Origin)
                .BuildScattered();
            (BetaRaceFk, BetaNpcFk, BetaWorldspaceFk, BetaCellFk, BetaPlacedFk, BetaQuestFk, BetaTopicFk) = betaKeys;
            SharedNpcFk = sharedNpcFk;

            Holder = new LoadOrderHolder();
            Opens = new GatedPluginAdapter();
            Index = Indexes.Open(Holder, Opens);
            Index.Reconcile(Holder, Plugins.DataFolder, Plugins.Plugins, GameRelease.Fallout4);

            using var beta = Fallout4Mod.CreateFromBinaryOverlay(
                Plugins.Plugins.Single(p => p.Name == BetaKey.Name).Path, Fallout4Release.Fallout4);
            BetaRecords = [.. beta.EnumerateMajorRecords().Select(r => r.FormKey.ToString())];
        }

        public ScatteredFixtureData Plugins { get; }
        public OpenedIndex Index { get; }
        public GatedPluginAdapter Opens { get; }
        public LoadOrderHolder Holder { get; }
        public string SharedNpcFk { get; }
        public string BetaNpcFk { get; }
        public string BetaRaceFk { get; }
        public string BetaWorldspaceFk { get; }
        public string BetaCellFk { get; }
        public string BetaPlacedFk { get; }
        public string BetaQuestFk { get; }
        public string BetaTopicFk { get; }
        public IReadOnlyList<string> BetaRecords { get; }

        public IEnumerable<string> BetaRecordsFound() => BetaRecords.Where(formKey => Index.RowOf(formKey, BetaKey) is not null);

        public IReadOnlyList<RecordSummary> EveryListedRecord() =>
            Index.Queries.GetRecords(types: null, plugin: null, search: null, limit: 1000, offset: 0).Value().Items;

        public FormKeyResolutionState ResolutionOfBetasNpc() =>
            Index.ResolutionOf(SharedNpcFk, AlphaKey, BetaNpcFk).State;

        public void Reconcile(IReadOnlyList<LoadOrderEntry> snapshot) =>
            Index.Reconcile(Holder, Plugins.DataFolder, snapshot, GameRelease.Fallout4);

        public IReadOnlyList<LoadOrderEntry> WithoutBeta => [.. Plugins.Plugins.Where(p => p.Name != BetaKey.Name)];

        public IReadOnlyList<LoadOrderEntry> WithBetaDisabled =>
            [.. Plugins.Plugins.Select(p => p.Name == BetaKey.Name ? p with { Enabled = false } : p)];

        public IReadOnlyList<LoadOrderEntry> Snapshot(string named) => new Dictionary<string, IReadOnlyList<LoadOrderEntry>>
        {
            [BetaDisabled] = WithBetaDisabled,
            [BetaAbsent] = WithoutBeta,
        }[named];

        public void Dispose()
        {
            Index.Dispose();
            Opens.Dispose();
            Plugins.Dispose();
        }
    }

    private static (string RaceFk, string NpcFk, string WorldspaceFk, string CellFk, string PlacedFk, string QuestFk, string TopicFk)
        Populate(Fallout4Mod mod, string tag)
    {
        var race = mod.Races.AddNew($"Race{tag}");
        var npc = mod.Npcs.AddNew($"Npc{tag}");
        npc.Race.SetTo(race.FormKey);
        npc.VirtualMachineAdapter = new VirtualMachineAdapter { Scripts = [new ScriptEntry { Name = "Attached" }] };

        var wrld = mod.Worldspaces.AddNew($"World{tag}");
        var extCell = new Cell(mod) { EditorID = $"Cell{tag}", Grid = new CellGrid { Point = new P2Int(0, 0) } };
        var placed = new PlacedObject(mod) { EditorID = $"Ref{tag}" };
        extCell.Persistent.Add(placed);
        var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
        subBlock.Items.Add(extCell);
        var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
        block.Items.Add(subBlock);
        wrld.SubCells.Add(block);

        var intCell = new Cell(mod) { EditorID = $"Interior{tag}" };
        var intSub = new CellSubBlock { BlockNumber = 0 };
        intSub.Cells.Add(intCell);
        var intBlock = new CellBlock { BlockNumber = 0 };
        intBlock.SubBlocks.Add(intSub);
        mod.Cells.Records.Add(intBlock);

        var quest = mod.Quests.AddNew($"Quest{tag}");
        var topic = new DialogTopic(mod) { EditorID = $"Topic{tag}" };
        quest.DialogTopics.Add(topic);

        return (race.FormKey.ToString(), npc.FormKey.ToString(), wrld.FormKey.ToString(), extCell.FormKey.ToString(),
            placed.FormKey.ToString(), quest.FormKey.ToString(), topic.FormKey.ToString());
    }

    protected const string BetaDisabled = "Beta disabled";
    protected const string BetaAbsent = "Beta absent";

    private protected static FixtureWithEveryKindOfExtractedRowAndBetaOverridingAlphasNpc Build(string prefix) => new(prefix);
}
