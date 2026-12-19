using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Installs;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using Noggog;
using SkyrimRecords = Mutagen.Bethesda.Skyrim;

namespace MEditService.Codec.Tests;

public sealed class EncodingNormalizationTests
{
    private static readonly ModKey Master = ModKey.FromFileName("Localized.esm");

    private static TranslatedString Named(params (Language Language, string Text)[] texts) =>
        new(Language.English, texts.Select(text => new KeyValuePair<Language, string>(text.Language, text.Text)));

    public static TheoryData<string, TranslatedString, string, bool> StringsOfALocalizedMaster => new()
    {
        { "in several languages", Named((Language.English, "The Big Door"), (Language.French, "La Grande Porte")), "The Big Door", true },
        { "with no text", Named(), "", true },
        { "with text in another language alone", Named((Language.French, "La Grande Porte")), "", false },
    };

    [Theory]
    [MemberData(nameof(StringsOfALocalizedMaster))]
    public void AStringReadFromALocalizedMaster_WrittenIntoAPluginNotLocalized_IsTheStringItsRereadHolds_UnlessItsTextIsLost(
        string _, TranslatedString name, string written, bool same)
    {
        var master = new Fallout4Mod(Master, Fallout4Release.Fallout4) { UsingLocalization = true };
        master.Doors.AddNew("Door").Name = name;

        var (read, reread) = ReadThenRewrittenNotLocalized(master, (patch, door) => patch.Doors.Add((Door)door));

        Assert.Equal((written, same), (((IDoorGetter)reread).Name?.String, Normalized(reread) == Normalized(read)));
    }

    [Fact]
    public void AStructReadFromBytesThatEndAtItsFirstBreak_WrittenAndReread_IsTheStructItsRereadHolds()
    {
        var master = new Fallout4Mod(Master, Fallout4Release.Fallout4);
        master.AddInteriorCells(new Cell(master)
        {
            EditorID = "Lit",
            Flags = Cell.Flag.IsInteriorCell,
            Lighting = new CellLighting { Versioning = CellLighting.VersioningBreaks.Break0 },
        });

        var (read, reread) = ReadThenRewrittenNotLocalized(master, (patch, cell) => patch.AddInteriorCells((Cell)cell));

        Assert.Equal(CellLighting.VersioningBreaks.Break0, ((ICellGetter)NormalizedRecord(read)).Lighting?.Versioning);
        Assert.Equal(Normalized(reread), Normalized(read));
    }

    private static IMajorRecordGetter NormalizedRecord(IMajorRecordGetter record) =>
        GameCodecs.For(GameRelease.Fallout4).NormalizeEncoding(record, localized: false);

    private static string Normalized(IMajorRecordGetter record) => RecordTextCodec.SerializeToText(NormalizedRecord(record), GameRelease.Fallout4);

    private static (IMajorRecordGetter Read, IMajorRecordGetter Reread) ReadThenRewrittenNotLocalized(
        Fallout4Mod master, Action<Fallout4Mod, IMajorRecord> add)
    {
        using var scratch = new ScratchDirectory("medit-encoding-");
        var masterPath = Path.Combine(scratch.Path, Master.FileName);
        master.WriteToBinary(masterPath);
        using var overlay = Fallout4Mod.CreateFromBinaryOverlay(
            new ModPath(Master, masterPath), Fallout4Release.Fallout4,
            new BinaryReadParameters { StringsParam = new StringsReadParameters { StringsFolderOverride = Path.Combine(scratch.Path, "Strings") } });
        var read = overlay.EnumerateMajorRecords().Single().DeepCopy();

        var patch = new Fallout4Mod(ModKey.FromFileName("Patch.esp"), Fallout4Release.Fallout4);
        add(patch, read.DeepCopy());
        var patchPath = Path.Combine(scratch.Path, patch.ModKey.FileName);
        patch.WriteToBinary(patchPath);
        return (read, ModFactory.ImportSetter(new ModPath(patch.ModKey, patchPath), GameRelease.Fallout4).EnumerateMajorRecords().Single());
    }
}

public sealed class DeletedRecordEmptyingTests
{
    private static readonly ModKey Plugin = ModKey.FromFileName("Deleted.esp");

    private static readonly IGameCodec Game = GameCodecs.For(GameRelease.Fallout4);

    private static string Text(IMajorRecordGetter record) => RecordTextCodec.SerializeToText(record, GameRelease.Fallout4);

    [Fact]
    public void ADeletedCompressedCell_KeepsItsHeaderAndItsChildren_AndNotCompressed()
    {
        var reference = new PlacedObject(new FormKey(Plugin, 0x801), Fallout4Release.Fallout4) { EditorID = "KeptReference" };
        var cell = new Cell(new FormKey(Plugin, 0x800), Fallout4Release.Fallout4)
        {
            EditorID = "DeletedCell",
            MajorRecordFlagsRaw = DeletedFlag.Bit | CompressedFlag.Bit,
            VersionControl = 7,
            FormVersion = 100,
        };
        cell.Persistent.Add(reference);

        Game.EmptyIfDeleted(cell);

        var asADeleteLeavesIt = new Cell(cell.FormKey, Fallout4Release.Fallout4) { MajorRecordFlagsRaw = DeletedFlag.Bit, VersionControl = 7, FormVersion = 100 };
        asADeleteLeavesIt.Persistent.Add(reference);
        Assert.Equal(Text(asADeleteLeavesIt), Text(cell));
    }

    [Fact]
    public void ADeletedWorldspace_KeepsItsFields_SinceMutagenWritesItWhole()
    {
        var worldspace = new Worldspace(new FormKey(Plugin, 0x800), Fallout4Release.Fallout4) { EditorID = "DeletedWorld", MajorRecordFlagsRaw = DeletedFlag.Bit };

        Game.EmptyIfDeleted(worldspace);

        Assert.Equal("DeletedWorld", worldspace.EditorID);
    }
}

public sealed class FormatNormalizationTests
{
    private static readonly ModKey Plugin = ModKey.FromFileName("Normalized.esp");

    private static FormLink<IFactionGetter> Faction(uint id) => new(new FormKey(Plugin, id));

    private static Npc NpcInFactions(params (uint Faction, sbyte Rank)[] placements)
    {
        var npc = new Npc(new FormKey(Plugin, 0x800), Fallout4Release.Fallout4) { EditorID = "Ranked" };
        npc.Factions.AddRange(placements.Select(placement => new RankPlacement { Faction = Faction(placement.Faction), Rank = placement.Rank }));
        npc.Keywords = [new FormLink<IKeywordGetter>(new FormKey(Plugin, 0x902)), new FormLink<IKeywordGetter>(new FormKey(Plugin, 0x901))];
        return npc;
    }

    private static T Normalized<T>(T record, GameRelease release = GameRelease.Fallout4)
        where T : class => (T)GameCodecs.For(release).NormalizeFormat((Mutagen.Bethesda.Plugins.Records.IMajorRecordGetter)record);

    [Fact]
    public void AListTheFormatSorts_IsInItsOrder_ByEachOfItsKeysInTurn()
    {
        var normalized = Normalized(NpcInFactions((0x802, 1), (0x801, 2), (0x801, 1)));

        Assert.Equal(
            [(Faction(0x801).FormKey, 1), (Faction(0x801).FormKey, 2), (Faction(0x802).FormKey, 1)],
            normalized.Factions.Select(placement => (placement.Faction.FormKey, (int)placement.Rank)));
    }

    [Fact]
    public void AListTheFormatDoesNotSort_KeepsItsOrder()
    {
        var normalized = Normalized(NpcInFactions((0x802, 1), (0x801, 1)));

        Assert.Equal([0x902u, 0x901u], normalized.Keywords.Require().Select(keyword => keyword.FormKey.ID));
    }

    [Fact]
    public void TheRecordNormalized_IsACopy_AndTheOneGivenKeepsItsOrder()
    {
        var npc = NpcInFactions((0x802, 1), (0x801, 1));

        Assert.NotSame(npc, Normalized(npc));
        Assert.Equal([0x802u, 0x801u], npc.Factions.Select(placement => placement.Faction.FormKey.ID));
    }

    [Fact]
    public void AMemberAGamesCustomizationOmits_IsWhatAFreshObjectHolds()
    {
        var recipe = new ConstructibleObject(new FormKey(Plugin, 0x800), Fallout4Release.Fallout4) { EditorID = "Recipe" };
        recipe.Conditions.Add(new ConditionFloat { Data = new FunctionConditionData(), Unknown1 = new MemorySlice<byte>([1, 2, 3]) });

        Assert.Equal(new ConditionFloat().Unknown1.ToArray(), Normalized(recipe).Conditions.Single().Unknown1.ToArray());
    }

    [Fact]
    public void AMemberTheWholeFormatOmits_IsWhatAFreshObjectHolds()
    {
        var perk = new SkyrimRecords.Perk(new FormKey(Plugin, 0x800), SkyrimRecords.SkyrimRelease.SkyrimSE) { EditorID = "Perk" };
        perk.Conditions.Add(new SkyrimRecords.ConditionFloat
        {
            Data = new SkyrimRecords.GetActorValueConditionData { FirstUnusedStringParameter = "stale", SecondUnusedIntParameter = 7 },
        });

        var data = (SkyrimRecords.GetActorValueConditionData)Normalized(perk, GameRelease.SkyrimSE).Conditions.Single().Data;

        Assert.Equal((null, 0), (data.FirstUnusedStringParameter, data.SecondUnusedIntParameter));
    }

    [Fact]
    public void ARecordTheFormatChangesNothingIn_IsTheRecordItself()
    {
        var keyword = new Keyword(new FormKey(Plugin, 0x800), Fallout4Release.Fallout4) { EditorID = "Plain" };

        Assert.Same(keyword, Normalized(keyword));
    }
}

[Kind(Kinds.Tool)]
public sealed class VanillaMasterFormatTests
{
    public static TheoryData<GameRelease, string> InstalledVanillaMasters()
    {
        var rows = new TheoryData<GameRelease, string>();
        foreach (var release in new[] { GameRelease.Fallout4, GameRelease.SkyrimSE, GameRelease.Starfield })
        {
            if (!new GameLocator().TryGetDataDirectory(release, out var dataDir)) continue;
            foreach (var path in Directory.EnumerateFiles(dataDir.Path, "*.esm")) rows.Add(release, Path.GetFileName(path));
        }
        return rows;
    }

    private static IModDisposeGetter OpenedWithItsMastersStyles(GameRelease release, string fileName)
    {
        Assert.True(new GameLocator().TryGetDataDirectory(release, out var dataDir));
        var styles = new Cache<IModMasterStyledGetter, ModKey>(style => style.ModKey);
        foreach (var master in Directory.EnumerateFiles(dataDir.Path, "*.esm")) styles.Add(KeyedMasterStyle.FromPath(master, release));
        return ModFactory.ImportGetter(
            new ModPath(ModKey.FromFileName(fileName), Path.Combine(dataDir.Path, fileName)), release, new BinaryReadParameters { MasterFlagsLookup = styles });
    }

    [Theory]
    [MemberData(nameof(InstalledVanillaMasters))]
    public void EveryRecordOfAVanillaMaster_ReadsBackFromTheFormatsText_AndTheRecompilesNormalizationLeavesThatTextAsItIs(
        GameRelease release, string fileName)
    {
        using var master = OpenedWithItsMastersStyles(release, fileName);
        var game = GameCodecs.For(release);
        var types = RecordTypes.For(release);

        var differing = master.EnumerateMajorRecords()
            .Select(record => record.DeepCopy())
            .Select(copy => (Record: copy, Text: RecordTextCodec.SerializeToText(copy, release)))
            .Where(written => RecordTextCodec.RoundTrip(written.Text, release, types.RecordTypeOf(written.Record)) != written.Text
                || RecordTextCodec.SerializeToText(game.NormalizeFormat(written.Record), release) != written.Text)
            .Select(written => written.Record.FormKey.ToString())
            .Take(20)
            .ToList();

        Assert.Empty(differing);
    }
}

public sealed class RecordGraphTests
{
    private static readonly RecordGraph StringHolders = new(type => type.GetProperties().Any(p => p.PropertyType == typeof(TranslatedString)));

    [Fact]
    public void ForEach_VisitsAPickedNode_HeldBeneathAnotherPickedNode()
    {
        var quest = new Quest(new FormKey(ModKey.FromFileName("Graph.esp"), 0x800), Fallout4Release.Fallout4)
        {
            Name = "Quest",
            Objectives = [new QuestObjective { DisplayText = "Objective" }],
        };
        var visited = new List<object>();

        StringHolders.ForEach(quest, visited.Add);

        Assert.Equal([quest, quest.Objectives[0]], visited);
    }
}
