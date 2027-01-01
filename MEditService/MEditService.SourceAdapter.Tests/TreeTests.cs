using System.Globalization;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.SourceAdapter.Tests;

public sealed class PluginTreeFilesMadeTests
{
    private const string PluginName = "Made.esp";
    private const string CoinFormKey = "000801:Made.esp";
    private static readonly ModKey MadeKey = ModKey.FromFileName(PluginName);
    private static readonly RecordTypes Types = RecordTypes.For(GameRelease.Fallout4);

    private static IReadOnlyList<TreeFile> HeaderOf(IModGetter mod) =>
    [
        new TreeFile(DocumentFileNames.Root, HeaderDocument.Write(mod)),
        SpriggitMeta.Of(GameCodecs.For(GameRelease.Fallout4), mod.ModKey, GameRelease.Fallout4),
    ];

    private static PluginTreeFiles Made(IReadOnlyList<MadeRecord> records) =>
        PluginTreeFiles.Made(PluginName, HeaderOf(new Fallout4Mod(MadeKey, Fallout4Release.Fallout4)), records, GameRelease.Fallout4).Value();

    private static PluginTreeFiles CoinTree() =>
        Made([new MadeRecord(new RecordIdentity(CoinFormKey, "glob", "Coin"), "{\n  \"FormKey\": \"000801:Made.esp\",\n  \"EditorID\": \"Coin\",\n  \"Weight\": 2\n}")]);

    private static RecordIdentity IdentityOf(IMajorRecordGetter record) => new(record.FormKey.ToString(), Types.RecordTypeOf(record), record.EditorID);

    private static MadeRecord OwnFieldsOf(IMajorRecordGetter record, DocumentContainment? container = null, string? worldspace = null) =>
        new(
            IdentityOf(record),
            ContainerDocumentEdits.WithoutChildren(RecordTextCodec.SerializeToText(record, GameRelease.Fallout4), GameRelease.Fallout4, Types.RecordTypeOf(record)),
            container, worldspace);

    private static DocumentContainment In(IMajorRecordGetter container, string slot, string pluginAsWritten = PluginName) =>
        new(KeyIn(container, pluginAsWritten), Types.RecordTypeOf(container), slot);

    private static string KeyIn(IMajorRecordGetter record, string pluginAsWritten) => $"{record.FormKey.ID:X6}:{pluginAsWritten}";

    private static async Task<IReadOnlyList<TreeFile>> DoorTreeOf(Fallout4Mod mod)
    {
        using var folder = new ScratchDirectory("medit-made-door-");
        await Fallout4WholeMod.Serialize(mod, folder);
        return
        [
            .. Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories)
                .Select(file => new TreeFile(Path.GetRelativePath(folder, file), File.ReadAllBytes(file))),
            SpriggitMeta.Of(GameCodecs.For(GameRelease.Fallout4), mod.ModKey, GameRelease.Fallout4),
        ];
    }

    private static void AddInteriorCellInItsFormIdsBlock(Fallout4Mod mod, Cell cell)
    {
        var subBlock = new CellSubBlock { BlockNumber = (int)(cell.FormKey.ID / 10 % 10), GroupType = GroupTypeEnum.InteriorCellSubBlock };
        subBlock.Cells.Add(cell);
        var block = new CellBlock { BlockNumber = (int)(cell.FormKey.ID % 10), GroupType = GroupTypeEnum.InteriorCellBlock };
        block.SubBlocks.Add(subBlock);
        mod.Cells.Records.Add(block);
    }

    [Theory]
    [InlineData(PluginName)]
    [InlineData("mADE.ESP")]
    public async Task RecordsGivenWithTheirContainers_InAnyLetterCase_LandWhereTheWholeModDoorWritesTheModHoldingThem(string pluginAsWritten)
    {
        var mod = new Fallout4Mod(MadeKey, Fallout4Release.Fallout4);
        var npc = mod.Npcs.AddNew("MadeNpc");
        var world = mod.Worldspaces.AddNew("MadeWorld");
        var exterior = new Cell(mod) { EditorID = "MadeExterior", Grid = new CellGrid { Point = new P2Int(9, -1) } };
        var exteriorRef = new PlacedObject(mod) { EditorID = "MadeExteriorRef" };
        exterior.Temporary.Add(exteriorRef);
        var subBlock = new WorldspaceSubBlock { BlockNumberX = 1, BlockNumberY = -1, GroupType = GroupTypeEnum.ExteriorCellSubBlock };
        subBlock.Items.Add(exterior);
        var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = -1, GroupType = GroupTypeEnum.ExteriorCellBlock };
        block.Items.Add(subBlock);
        world.SubCells.Add(block);
        var topCell = new Cell(mod) { EditorID = "MadeTopCell" };
        var persistentRef = new PlacedObject(mod) { EditorID = "MadePersistentRef" };
        topCell.Persistent.Add(persistentRef);
        world.TopCell = topCell;
        var interior = new Cell(mod) { EditorID = "MadeInterior", Flags = Cell.Flag.IsInteriorCell };
        var interiorRef = new PlacedObject(mod) { EditorID = "MadeInteriorRef" };
        interior.Persistent.Add(interiorRef);
        AddInteriorCellInItsFormIdsBlock(mod, interior);
        var quest = mod.Quests.AddNew("MadeQuest");
        var topic = new DialogTopic(mod) { EditorID = "MadeTopic" };
        var response = new DialogResponses(mod);
        topic.Responses.Add(response);
        quest.DialogTopics.Add(topic);

        var made = PluginTreeFiles.Made(
            PluginName, HeaderOf(mod),
            [
                OwnFieldsOf(npc),
                OwnFieldsOf(interiorRef, In(interior, nameof(Cell.Persistent), pluginAsWritten)),
                OwnFieldsOf(interior),
                OwnFieldsOf(exteriorRef, In(exterior, nameof(Cell.Temporary), pluginAsWritten)),
                OwnFieldsOf(exterior, worldspace: KeyIn(world, pluginAsWritten)),
                OwnFieldsOf(persistentRef, In(topCell, nameof(Cell.Persistent), pluginAsWritten)),
                OwnFieldsOf(topCell, In(world, PlacedCell.WorldspacePersistentCellMember, pluginAsWritten)),
                OwnFieldsOf(world),
                OwnFieldsOf(response, In(topic, nameof(DialogTopic.Responses), pluginAsWritten)),
                OwnFieldsOf(topic, In(quest, nameof(Quest.DialogTopics), pluginAsWritten)),
                OwnFieldsOf(quest),
            ],
            GameRelease.Fallout4).Value();

        var comparison = made.Compare(await DoorTreeOf(mod)).Value();
        Assert.Empty((string[])[.. comparison.Divergences.Select(divergence => divergence.ToString()), .. comparison.Misplaced.Select(file => file.ToString())]);
    }

    [Fact]
    public void AChildNoReaderTakes_IsUnreadable()
    {
        var mod = new Fallout4Mod(MadeKey, Fallout4Release.Fallout4);
        var cell = new Cell(mod) { EditorID = "MadeInterior", Flags = Cell.Flag.IsInteriorCell };
        var placed = new PlacedObject(mod);
        var unread = new MadeRecord(IdentityOf(placed), "[]", In(cell, nameof(Cell.Persistent)));

        var made = PluginTreeFiles.Made(PluginName, HeaderOf(mod), [OwnFieldsOf(cell), unread], GameRelease.Fallout4);

        Assert.IsType<SourceFailure.Unreadable>(made.Stopped());
    }

    [Fact]
    public void TwoCellsInAWorldspacesOneSlot_IsTheSlotHeld()
    {
        var mod = new Fallout4Mod(MadeKey, Fallout4Release.Fallout4);
        var world = mod.Worldspaces.AddNew("MadeWorld");
        var slot = In(world, PlacedCell.WorldspacePersistentCellMember);

        var made = PluginTreeFiles.Made(
            PluginName, HeaderOf(mod), [OwnFieldsOf(world), OwnFieldsOf(new Cell(mod), slot), OwnFieldsOf(new Cell(mod), slot)], GameRelease.Fallout4);

        Assert.IsType<SourceFailure.SlotHeld>(made.Stopped());
    }

    [Fact]
    public void ARefusedDocument_IsNamedByTheRecordItHolds()
    {
        var tree = CoinTree();

        var refused = Assert.Single(tree.RefusedFiles().Value());

        Assert.Equal(CoinFormKey, tree.Named(refused.Path));
    }

    [Fact]
    public void ADiagnosisOfARead_NamesTheRecordEachFileItCarriesHolds()
    {
        var coinPath = Path.Combine("Globals", "Coin - 000801_Made.esp.json");
        var read = new PluginDiagnosis(coinPath, PluginDiagnosis.UnknownClass, null, $"Could not read {coinPath}.");

        var named = CoinTree().Named(read).Value();

        Assert.Equal((CoinFormKey, $"Could not read {CoinFormKey}."), (named.Anchor, named.Message));
    }

    [Fact]
    public void ADiagnosisOfARead_NamesAFileTheTreeDoesNotHold_ByItsPathInTheTree()
    {
        var other = Path.Combine("Globals", "Other.json");
        var read = new PluginDiagnosis(other, PluginDiagnosis.UnknownClass, null, $"Could not read {other}.");

        var named = CoinTree().Named(read).Value();

        Assert.Equal((other, $"Could not read {other}."), (named.Anchor, named.Message));
    }

    [Fact]
    public void ARecordOfATreeMadeFromRecords_IsNamedByItself()
    {
        var coin = new RecordIdentity(CoinFormKey, "glob", "Coin");

        Assert.Equal(CoinFormKey, CoinTree().Named(coin).Value());
    }
}

public sealed class SourceRepositoryDivergenceTests : IDisposable
{
    private const string PluginName = "Diverge.esp";
    private const string NpcFormKey = "000800:Diverge.esp";
    private const string NpcBody = "{\n  \"FormKey\": \"000800:Diverge.esp\",\n  \"EditorID\": \"FixtureNpc\"\n}";
    private static readonly byte[] Different = "{}"u8.ToArray();

    private static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    private static readonly RecordIdentity Npc = new(NpcFormKey, "npc_", "FixtureNpc");
    private static readonly TreeFile Extra = new(Path.Combine("npc_", "Extra.json"), Different);

    private readonly ScratchDirectory _modFolder = new("medit-diverge-");

    public SourceRepositoryDivergenceTests()
    {
        PluginBaselines.Init(
            _modFolder,
            [new TreeFile(PluginSourceRoot.HeaderDocument(PluginName), "{\"Author\": \"held\"}"u8.ToArray())]);
        Repository.Put(Plugin, new SourceDocument(NpcFormKey, "npc_", "FixtureNpc", NpcBody)).Wrote();
    }

    public void Dispose() => _modFolder.Dispose();

    private ISourceRepository Repository =>
        TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    private static string HeaderPath => PluginSourceRoot.HeaderDocument(PluginName);

    private static string ExtraPath => Path.Combine(PluginSourceRoot.For(PluginName), Extra.RelativePath);

    private string NpcPath =>
        Repository.RelativePathOf(Plugin, Npc).Value()
            ?? throw new InvalidOperationException($"Expected the tree to hold {NpcFormKey}.");

    private static string DoorPathOf(string modFolderPath) =>
        modFolderPath == HeaderPath ? "RecordData.json" : Path.GetRelativePath(PluginSourceRoot.For(PluginName), modFolderPath);

    private List<TreeFile> Serialized(Func<TreeFile, TreeFile?>? change = null) =>
    [
        .. Repository.TreeOf(Plugin).Value().Files
            .Select(change ?? (file => file))
            .OfType<TreeFile>(),
    ];

    private static Func<TreeFile, TreeFile?> Respelling(string modFolderPath) =>
        file => file.RelativePath == DoorPathOf(modFolderPath) ? file with { Content = Different } : file;

    private static Func<TreeFile, TreeFile?> Omitting(string modFolderPath) =>
        file => file.RelativePath == DoorPathOf(modFolderPath) ? null : file;

    private (SourceDivergenceKind Kind, string Path)[] Divergences(IReadOnlyList<TreeFile> serialized) =>
        [.. Repository.TreeOf(Plugin).Value().Compare(serialized).Value().Divergences.Select(divergence => (divergence.Kind, divergence.Path))];

    [Fact]
    public void ASerializationOfTheSameTree_IsNoDivergence()
    {
        Assert.Empty(Repository.TreeOf(Plugin).Value().Compare(Serialized()).Value().Divergences);
    }

    public enum Serializing
    {
        TheNpcSpelledDifferently,
        TheHeaderSpelledDifferently,
        NoNpc,
        AnExtraDocument,
    }

    private (List<TreeFile> Serialized, (SourceDivergenceKind Kind, string Path) Divergence) SerializationAndDivergence(Serializing serializing) =>
        serializing switch
        {
            Serializing.TheNpcSpelledDifferently => (Serialized(Respelling(NpcPath)), (SourceDivergenceKind.DocumentChanged, NpcPath)),
            Serializing.TheHeaderSpelledDifferently => (Serialized(Respelling(HeaderPath)), (SourceDivergenceKind.HeaderChanged, HeaderPath)),
            Serializing.NoNpc => (Serialized(Omitting(NpcPath)), (SourceDivergenceKind.Unproduced, NpcPath)),
            Serializing.AnExtraDocument => ([.. Serialized(), Extra], (SourceDivergenceKind.DocumentChanged, ExtraPath)),
            _ => throw new ArgumentOutOfRangeException(nameof(serializing), serializing, null),
        };

    [Theory]
    [InlineData(Serializing.TheNpcSpelledDifferently)]
    [InlineData(Serializing.TheHeaderSpelledDifferently)]
    [InlineData(Serializing.NoNpc)]
    [InlineData(Serializing.AnExtraDocument)]
    public void ASerializationThatPartsWaysWithTheDisk_IsOneDivergence_OfItsKind_AtThatDocument(Serializing serializing)
    {
        var (serialized, divergence) = SerializationAndDivergence(serializing);

        Assert.Equal([divergence], Divergences(serialized));
    }

    [Fact]
    public void AChangeAndAnUnproducedDocument_ListTheChangeFirst()
    {
        var serialized = Serialized(file => Respelling(HeaderPath)(file) is { } respelled ? Omitting(NpcPath)(respelled) : null);

        Assert.Equal([(SourceDivergenceKind.HeaderChanged, HeaderPath), (SourceDivergenceKind.Unproduced, NpcPath)], Divergences(serialized));
    }

    [Fact]
    public void SeveralChanges_ListEveryOneInTheOrderTheDoorWrites()
    {
        var respelledHeader = Serialized(Respelling(HeaderPath));

        Assert.Equal(
            [(SourceDivergenceKind.HeaderChanged, HeaderPath), (SourceDivergenceKind.DocumentChanged, ExtraPath)],
            Divergences([.. respelledHeader, Extra]));
        Assert.Equal(
            [(SourceDivergenceKind.DocumentChanged, ExtraPath), (SourceDivergenceKind.HeaderChanged, HeaderPath)],
            Divergences([Extra, .. respelledHeader]));
    }

    [Fact]
    public void ADocumentOfAnotherMeaning_NamesTheFieldThatDiffers()
    {
        var divergence = Assert.Single(Repository.TreeOf(Plugin).Value().Compare(Serialized(Respelling(NpcPath))).Value().Divergences);

        Assert.Equal("FormKey", divergence.Field);
    }

    [Fact]
    public void ADocumentReformattedAndReordered_IsNoDivergence()
    {
        var serialized = Serialized();
        File.WriteAllText(Path.Combine(_modFolder, NpcPath), "{\"EditorID\":\"FixtureNpc\",\n\n\"FormKey\":\"000800:Diverge.esp\"}");

        Assert.Empty(Repository.TreeOf(Plugin).Value().Compare(serialized).Value().Divergences);
    }

    [Fact]
    public void AFileThatCannotBeRead_IsUnreadable_AheadOfAnyChange()
    {
        var npcPath = NpcPath;
        var serialized = Serialized(Respelling(HeaderPath));
        using var held = new FileStream(Path.Combine(_modFolder, npcPath), FileMode.Open, FileAccess.Read, FileShare.None);

        Assert.Equal([(SourceDivergenceKind.Unreadable, npcPath)], Divergences(serialized));
    }

    private string RenameTheNpcFile(out string renamedPath)
    {
        var npcPath = NpcPath;
        renamedPath = Path.Combine(Path.GetDirectoryName(npcPath) ?? string.Empty, "ByHand.json");
        File.Move(Path.Combine(_modFolder, npcPath), Path.Combine(_modFolder, renamedPath));
        return npcPath;
    }

    [Fact]
    public void AFileRenamedByHand_IsMisplaced_NamingWhereItBelongs_AndNoDivergence()
    {
        var serialized = Serialized();
        var npcPath = RenameTheNpcFile(out var renamedPath);

        var comparison = Repository.TreeOf(Plugin).Value().Compare(serialized).Value();

        Assert.Empty(comparison.Divergences);
        Assert.Equal([new MisplacedFile(NpcFormKey, renamedPath, npcPath)], comparison.Misplaced);
    }

    [Fact]
    public void AFileRenamedByHandAndReformatted_IsMisplaced_NotADivergence()
    {
        var serialized = Serialized();
        var npcPath = RenameTheNpcFile(out var renamedPath);
        File.AppendAllText(Path.Combine(_modFolder, renamedPath), " ");

        var comparison = Repository.TreeOf(Plugin).Value().Compare(serialized).Value();

        Assert.Empty(comparison.Divergences);
        Assert.Equal([new MisplacedFile(NpcFormKey, renamedPath, npcPath)], comparison.Misplaced);
    }

    [Fact]
    public void AFileRenamedByHand_HoldingAMemberAtTheDefaultTheCodecLeavesOut_IsMisplaced_NotADivergence()
    {
        var serialized = Serialized();
        var npcPath = RenameTheNpcFile(out var renamedPath);
        File.WriteAllText(Path.Combine(_modFolder, renamedPath), NpcBody.Replace("\n}", ",\n  \"MajorRecordFlagsRaw\": 0\n}", StringComparison.Ordinal));

        var comparison = Repository.TreeOf(Plugin).Value().Compare(serialized).Value();

        Assert.Empty(comparison.Divergences);
        Assert.Equal([new MisplacedFile(NpcFormKey, renamedPath, npcPath)], comparison.Misplaced);
    }

    [Fact]
    public void AContainersDirectoryRenamedByHand_IsMisplaced_NamingWhereItsDocumentBelongs_AndNoDivergence()
    {
        Repository.Put(Plugin, new SourceDocument(CellFormKey, "cell", "Room", CellBody)).Wrote();
        var serialized = Serialized();
        var held = Repository.RelativePathOf(Plugin, new RecordIdentity(CellFormKey, "cell", "Room")).Value().Require();
        var renamed = Path.Combine(Path.GetDirectoryName(Path.GetDirectoryName(held)).Require(), "ByHand", Path.GetFileName(held));
        Directory.Move(Path.Combine(_modFolder, Path.GetDirectoryName(held).Require()), Path.Combine(_modFolder, Path.GetDirectoryName(renamed).Require()));

        var comparison = Repository.TreeOf(Plugin).Value().Compare(serialized).Value();

        Assert.Empty(comparison.Divergences);
        Assert.Equal([new MisplacedFile(CellFormKey, renamed, held)], comparison.Misplaced);
    }

    private const string CellFormKey = "000900:Diverge.esp";
    private const string CellBody = "{\n  \"FormKey\": \"000900:Diverge.esp\",\n  \"EditorID\": \"Room\"\n}";

    [Fact]
    public void AFileRenamedByHandAndChangedInMeaning_IsADivergence_NotAMisplacement()
    {
        var serialized = Serialized();
        var npcPath = RenameTheNpcFile(out var renamedPath);
        File.WriteAllText(Path.Combine(_modFolder, renamedPath), NpcBody.Replace("FixtureNpc", "Renamed", StringComparison.Ordinal));

        var comparison = Repository.TreeOf(Plugin).Value().Compare(serialized).Value();

        Assert.Empty(comparison.Misplaced);
        Assert.Equal(
            [(SourceDivergenceKind.DocumentChanged, npcPath), (SourceDivergenceKind.Unproduced, renamedPath)],
            comparison.Divergences.Select(divergence => (divergence.Kind, divergence.Path)));
    }
}

public sealed class SourceRepositoryLayoutTests
{
    private static readonly GameRelease Release = GameRelease.Fallout4;

    [Theory]
    [InlineData("Vendor.esp", "npc_", "000800:Vendor.esp", "SomeNpc")]
    [InlineData("Vendor.esp", "npc_", "000800:Vendor.esp", null)]
    [InlineData("Vendor.patch.esp", "Keyword", "0012AB:Vendor.patch.esp", "SomeKeyword")]
    [InlineData("Vendor.esp", "npc_", "000800:Master1.esm", "AnOverride")]
    [InlineData("Café.esp", "npc_", "000800:Café.esp", "Né")]
    [InlineData("Плагин.esp", "npc_", "0012AB:Плагин.esp", "Имя")]
    public void ARecordPut_ReadsBackUnderItsPluginAndRecordType(
        string pluginFileName, string recordType, string formKeyString, string? editorId)
    {
        using var modFolder = new ScratchDirectory("medit-layout-roundtrip-");
        PluginBaselines.InitWithNoRecords(modFolder);
        var repository = TestAdapters.OpenSourceMod(modFolder, Release);
        var plugin = new PluginAddress(pluginFileName, TestMod.Name);
        repository.Put(plugin, new SourceDocument(formKeyString, recordType, editorId, "{}")).Wrote();

        var path = Path.GetRelativePath(
            modFolder, Directory.EnumerateFiles(Path.Combine(modFolder, "plugin-source"), "*.json", SearchOption.AllDirectories).Single());

        var segmentsUnderTheOneRootInitAndPutBothWriteTo = path.Split(Path.DirectorySeparatorChar);
        Assert.Equal("plugin-source", segmentsUnderTheOneRootInitAndPutBothWriteTo[0]);
        Assert.Equal(pluginFileName, segmentsUnderTheOneRootInitAndPutBothWriteTo[1]);

        var document = repository.RecordOf(plugin, new RecordIdentity(formKeyString, recordType, editorId)).Value();

        Assert.NotNull(document);
        Assert.Equal(formKeyString, document.FormKey);
        var tableBothSpellingsName = RecordTypes.For(Release).RecordTypeNamed(recordType);
        Assert.NotNull(tableBothSpellingsName);
        Assert.Equal(tableBothSpellingsName, RecordTypes.For(Release).RecordTypeNamed(document.RecordType));
    }

    [Fact]
    public void TheDoorsTree_IsPutUnderTheRootTheNameSpellsVerbatim_NotAModKeysLowercaseExtension()
    {
        using var modFolder = new ScratchDirectory("medit-layout-init-");

        InitMixed(modFolder,
            new TreeFile("RecordData.json", [1]),
            new TreeFile(Path.Combine("npc_", "SomeNpc - 000800_Mixed.ESP.json"), [2]));

        Assert.Equal(
            [Path.Combine("plugin-source", "Mixed.ESP", "RecordData.json"),
             Path.Combine("plugin-source", "Mixed.ESP", "npc_", "SomeNpc - 000800_Mixed.ESP.json")],
            SourceFilesIn(modFolder));
    }

    private static void InitMixed(string modFolder, params TreeFile[] tree) =>
        TestAdapters.Source().Init(modFolder, [(tree, PluginBaselines.Decompiled("Mixed.ESP"))]);

    private static List<string> SourceFilesIn(string modFolder) =>
        [.. Directory.EnumerateFiles(Path.Combine(modFolder, "plugin-source"), "*", SearchOption.AllDirectories)
            .Select(file => Path.GetRelativePath(modFolder, file))
            .Order(StringComparer.Ordinal)];

    public enum Handed
    {
        AContainer,
        AFlatRecord,
    }

    private static string DoorPathOf(Handed handed) =>
        handed switch
        {
            Handed.AContainer => Path.Combine("Worldspaces", "W - 000800_Mixed.ESP", "RecordData.json"),
            Handed.AFlatRecord => Path.Combine("npc_", "SomeNpc - 000800_Mixed.ESP.json"),
            _ => throw new ArgumentOutOfRangeException(nameof(handed), handed, null),
        };

    [Theory]
    [InlineData(Handed.AContainer)]
    [InlineData(Handed.AFlatRecord)]
    public void TheTreeInitWasHanded_IsTheTree_ItsHeaderAndEachDocumentByTheDoorsName(Handed handed)
    {
        using var modFolder = new ScratchDirectory("medit-layout-tree-");
        var door = DoorPathOf(handed);

        InitMixed(modFolder, new TreeFile("RecordData.json", [0]), new TreeFile(door, [1]));

        Assert.Equal(["RecordData.json", door], TreePathsOf(modFolder));
    }

    [Fact]
    public void AContainer_HasTheDoorsName_WhateverItsDirectoryOrFileIsCalled()
    {
        using var modFolder = new ScratchDirectory("medit-layout-tree-");
        InitMixed(modFolder, new TreeFile("RecordData.json", [0]));
        WriteByHand(modFolder, Path.Combine("Worldspaces", "ByHand", "W - 000800_Mixed.ESP.json"));

        Assert.Equal(["RecordData.json", Path.Combine("Worldspaces", "ByHand", "RecordData.json")], TreePathsOf(modFolder));
    }

    [Fact]
    public void ADiagnosisOfAContainer_NamesTheFileHeld_NotTheLeafItWouldBear()
    {
        using var modFolder = new ScratchDirectory("medit-layout-tree-");
        InitMixed(modFolder, new TreeFile("RecordData.json", [0]));
        WriteByHand(modFolder, Path.Combine("Worldspaces", "ByHand", "Hand.json"));
        var read = new PluginDiagnosis(Path.Combine("Worldspaces", "ByHand", "RecordData.json"), PluginDiagnosis.UnknownClass, null, "bad JSON");

        var named = RepositoryOver(modFolder).TreeOf(Mixed).Value().Named(read);

        Assert.Equal(Path.Combine("plugin-source", "Mixed.ESP", "Worldspaces", "ByHand", "Hand.json"), named.Value().Anchor);
    }

    [Fact]
    public void ADiagnosisOfAFileTheLayoutDoesNotRename_NamesItUnderItsSourceRoot()
    {
        using var modFolder = new ScratchDirectory("medit-layout-tree-");
        var flat = Path.Combine("npc_", "SomeNpc - 000800_Mixed.ESP.json");
        InitMixed(modFolder, new TreeFile("RecordData.json", [0]), new TreeFile(flat, [1]));
        var read = new PluginDiagnosis(flat, PluginDiagnosis.UnknownClass, null, "bad JSON");

        var named = RepositoryOver(modFolder).TreeOf(Mixed).Value().Named(read);

        Assert.Equal(Path.Combine("plugin-source", "Mixed.ESP", flat), named.Value().Anchor);
    }

    [Theory]
    [InlineData("from path: RecordData.json, then {0}", "from path: {2}, then {1}")]
    [InlineData("Could not read {0}.", "Could not read {1}.")]
    public void ADiagnosisMessage_NamesEachFileItCarries_AsTheLayoutSpellsIt_NeverAPathInsideAnotherNorASentencesPeriod(
        string message, string named)
    {
        using var modFolder = new ScratchDirectory("medit-layout-tree-");
        var container = Path.Combine("Worldspaces", "W - 000800_Mixed.ESP");
        InitMixed(modFolder, new TreeFile("RecordData.json", [0]), new TreeFile(Path.Combine(container, "RecordData.json"), [1]));
        string[] paths =
        [
            Path.Combine(container, "RecordData.json"),
            Path.Combine("plugin-source", "Mixed.ESP", container, "RecordData.json"),
            Path.Combine("plugin-source", "Mixed.ESP", "RecordData.json"),
        ];
        var read = new PluginDiagnosis(null, PluginDiagnosis.UnknownClass, null, string.Format(CultureInfo.InvariantCulture, message, paths));

        var answered = RepositoryOver(modFolder).TreeOf(Mixed).Value().Named(read);

        Assert.Equal(string.Format(CultureInfo.InvariantCulture, named, paths), answered.Value().Message);
    }

    [Fact]
    public void ADirectoryHoldingTwoDocumentsAndNoneNamedForIt_RefusesTheTree()
    {
        using var modFolder = new ScratchDirectory("medit-layout-tree-");
        InitMixed(modFolder, new TreeFile("RecordData.json", [0]));
        WriteByHand(modFolder, Path.Combine("Worldspaces", "ByHand", "One.json"));
        WriteByHand(modFolder, Path.Combine("Worldspaces", "ByHand", "Two.json"));

        Assert.IsType<SourceFailure.Ambiguous>(RepositoryOver(modFolder).TreeOf(Mixed).Stopped());
    }

    [Fact]
    public void AFlatRecordTheDoorReads_StaysInTheTreeAsItIs()
    {
        using var modFolder = new ScratchDirectory("medit-layout-tree-");
        InitMixed(modFolder, new TreeFile("RecordData.json", [0]));
        var flat = Path.Combine("npc_", "sub", "SomeNpc - 000800_Mixed.ESP.json");
        WriteByHand(modFolder, flat);

        Assert.Equal(["RecordData.json", flat], TreePathsOf(modFolder));
    }

    [Fact]
    public void TheDoorsTreeReadBack_IsThatTree_SoAGateCompilingItCompilesWhatInitWrites()
    {
        var container = Path.Combine("Worldspaces", "W - 000800_Mixed.ESP");
        TreeFile[] tree =
        [
            new("RecordData.json", [1]),
            new(Path.Combine(container, "RecordData.json"), [2]),
            new(Path.Combine(container, "0, 0", "GroupRecordData.json"), [3]),
            new(Path.Combine("npc_", "SomeNpc - 000800_Mixed.ESP.json"), [4]),
        ];

        var readBack = PluginTreeFiles.Made("Mixed.ESP", tree, Release).Value().Files;

        Assert.Equal(
            tree.Select(file => (file.RelativePath, file.Content.Single())),
            readBack.Select(file => (file.RelativePath, file.Content.Single())));
    }

    [Fact]
    public void TheDoorsTreeReadBack_OfAQuestsTopicsResponsesBranchesAndScenesEachInAFileOfItsOwn_IsThatTree()
    {
        var quest = Path.Combine("Quests", "Q - 000800_Mixed.ESP");
        var topic = Path.Combine(quest, "DialogTopics", "T - 000801_Mixed.ESP");
        TreeFile[] tree =
        [
            new("RecordData.json", [1]),
            new(Path.Combine(quest, "RecordData.json"), [2]),
            new(Path.Combine(topic, "RecordData.json"), [3]),
            new(Path.Combine(topic, "Responses", "000802_Mixed.ESP.json"), [4]),
            new(Path.Combine(quest, "DialogBranches", "B - 000803_Mixed.ESP.json"), [5]),
            new(Path.Combine(quest, "Scenes", "S - 000804_Mixed.ESP.json"), [6]),
        ];

        var readBack = PluginTreeFiles.Made("Mixed.ESP", tree, Release).Value().Files;

        Assert.Equal(
            tree.Select(file => (file.RelativePath, file.Content.Single())).Order(),
            readBack.Select(file => (file.RelativePath, file.Content.Single())).Order());
    }

    [Fact]
    public void TheDoorsTreeReadBack_OfASkyrimTopicsResponsesEachInAFileOfItsOwn_IsThatTree()
    {
        var topic = Path.Combine("DialogTopics", "T - 000801_Mixed.ESP");
        TreeFile[] tree =
        [
            new("RecordData.json", [1]),
            new(Path.Combine(topic, "RecordData.json"), [2]),
            new(Path.Combine(topic, "Responses", "000802_Mixed.ESP.json"), [3]),
        ];

        var readBack = PluginTreeFiles.Made("Mixed.ESP", tree, GameRelease.SkyrimSE).Value().Files;

        Assert.Equal(
            tree.Select(file => (file.RelativePath, file.Content.Single())).Order(),
            readBack.Select(file => (file.RelativePath, file.Content.Single())).Order());
    }

    private static readonly PluginAddress Mixed = new("Mixed.ESP", TestMod.Name);

    private static ISourceRepository RepositoryOver(string modFolder) =>
        TestAdapters.OpenSourceMod(modFolder, Release);

    private static List<string> TreePathsOf(string modFolder) =>
        [.. RepositoryOver(modFolder).TreeOf(Mixed).Value().Files.Select(file => file.RelativePath).Order(StringComparer.Ordinal)];

    private static void WriteByHand(string modFolder, string underRoot)
    {
        var path = Path.Combine(modFolder, "plugin-source", "Mixed.ESP", underRoot);
        Directory.CreateDirectory(Path.GetDirectoryName(path).Require());
        File.WriteAllText(path, "{}");
    }
}

public sealed class SourceRepositoryRefusedFilesTests : IDisposable
{
    private const string PluginName = "Refused.esp";
    private static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    private static readonly string HeaderPath = PluginSourceRoot.HeaderDocument(PluginName);
    private static readonly string MetaPath = Path.Combine(PluginSourceRoot.For(PluginName), SpriggitMeta.FileName);
    private static readonly string BlockPath = Path.Combine(PluginSourceRoot.For(PluginName), "Cells", "8", "GroupRecordData.json");

    private readonly ScratchDirectory _modFolder = new("medit-refused-files-");

    public SourceRepositoryRefusedFilesTests()
    {
        PluginBaselines.Init(
            _modFolder,
            [
                new TreeFile(HeaderPath, HeaderDocument.Write(new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4))),
                PluginBaselines.MetaFor(PluginName),
            ]);
        Repository.Put(Plugin, new SourceDocument("000800:Refused.esp", "cell", "Room", "{\n  \"FormKey\": \"000800:Refused.esp\",\n  \"EditorID\": \"Room\"\n}")).Wrote();
    }

    public void Dispose() => _modFolder.Dispose();

    private ISourceRepository Repository => TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    private void Rewrite(string relativePath, string from, string to)
    {
        var path = Path.Combine(_modFolder, relativePath);
        var text = File.ReadAllText(path);
        var edited = text.Replace(from, to, StringComparison.Ordinal);
        Assert.NotEqual(text, edited);
        File.WriteAllText(path, edited);
    }

    [Fact]
    public void ABlockLevelDocumentWithAFieldMisspelled_IsRefusedByItsPathInTheSourceFolder_NamingTheField()
    {
        Rewrite(BlockPath, "BlockNumber", "BlockNumbr");

        var refused = Assert.Single(Repository.TreeOf(Plugin).Value().RefusedFiles().Value());

        Assert.Equal(BlockPath, refused.Path);
        Assert.Contains("BlockNumbr", refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void ARecordDocumentInAnotherTypesFolder_IsRefusedByItsFile_WithoutExceptionText()
    {
        Repository.Put(Plugin, new SourceDocument("000801:Refused.esp", "misc", "Coin", "{\n  \"FormKey\": \"000801:Refused.esp\",\n  \"EditorID\": \"Coin\",\n  \"Weight\": 2\n}")).Wrote();
        var held = SourceDocumentPath.Of(_modFolder, PluginName, "misc", "000801:Refused.esp", "Coin", GameRelease.Fallout4);
        var misfiled = held.Replace("MiscItems", "Globals", StringComparison.Ordinal);
        Assert.NotEqual(held, misfiled);
        _ = Directory.CreateDirectory(Path.GetDirectoryName(misfiled) ?? "");
        File.Move(held, misfiled);

        var refused = Assert.Single(Repository.TreeOf(Plugin).Value().RefusedFiles().Value());

        Assert.Equal(Path.GetRelativePath(_modFolder, misfiled), refused.Path);
        Assert.DoesNotContain("Object reference", refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void AMalformedHeader_IsRefusedByItsFileAsTheLayoutSpellsIt()
    {
        Rewrite(HeaderPath, "\"GameRelease\": \"Fallout4\"", "\"GameRelease\": \"Fallout4\",\n  \"ModHeader\": { \"Stats\": { \"Version\": \"x\" } }");

        var refused = Assert.Single(Repository.TreeOf(Plugin).Value().RefusedFiles().Value());

        Assert.Equal(HeaderPath, refused.Path);
    }

    [Fact]
    public void AMetaOfAnotherVersion_IsRefusedByItsFile_AndHoldsTheOnlyRefusal()
    {
        Rewrite(BlockPath, "BlockNumber", "BlockNumbr");
        Rewrite(MetaPath, GameCodecs.For(GameRelease.Fallout4).SpriggitVersion, "0.1.0");

        var refused = Assert.Single(Repository.TreeOf(Plugin).Value().RefusedFiles().Value());

        Assert.Equal(MetaPath, refused.Path);
    }

    [Fact]
    public void ASourceWithNoMeta_IsRefusedByTheFileItLacks()
    {
        File.Delete(Path.Combine(_modFolder, MetaPath));

        var refused = Assert.Single(Repository.TreeOf(Plugin).Value().RefusedFiles().Value());

        Assert.Equal(MetaPath, refused.Path);
    }
}

public sealed class SourceRepositoryTreeOfTests : IDisposable
{
    private const string PluginName = "TreeOf.esp";
    private const string NpcFormKey = "000800:TreeOf.esp";
    private const string NpcEditorId = "FixtureNpc";
    private const string NpcBody = "{\n  \"FormKey\": \"000800:TreeOf.esp\",\n  \"EditorID\": \"FixtureNpc\"\n}";

    private static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    private static readonly RecordIdentity Npc = new(NpcFormKey, "npc_", NpcEditorId);

    private readonly ScratchDirectory _modFolder = new("medit-treeof-");

    public SourceRepositoryTreeOfTests()
    {
        PluginBaselines.Init(
            _modFolder,
            [new TreeFile(PluginSourceRoot.HeaderDocument(PluginName), "{\"MasterReferences\": []}"u8.ToArray())]);
        Repository.Put(Plugin, new SourceDocument(NpcFormKey, "npc_", NpcEditorId, NpcBody)).Wrote();
        CommitSoBothRefsHoldTheTree();
    }

    private void CommitSoBothRefsHoldTheTree()
    {
        Git("add", "-A");
        Git("commit", "-q", "-m", "the fixture's npc");
    }

    public void Dispose() => _modFolder.Dispose();

    private string Git(params string[] args) =>
        GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);

    private ISourceRepository Repository =>
        TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    private string NpcRelativePath =>
        Repository.RelativePathOf(Plugin, Npc).Value()
            ?? throw new InvalidOperationException($"Expected the tree to hold {NpcFormKey}.");

    private string NpcFullPath => Path.Combine(_modFolder, NpcRelativePath);

    [Fact]
    public void ThePluginsTree_IsEveryFileUnderItsSourceRoot_AsTheDoorNamesIt_WithItsOwnBytes()
    {
        var files = Repository.TreeOf(Plugin).Value().Files;

        var npcDoorPath = Path.Combine("Npcs", "FixtureNpc - 000800_TreeOf.esp.json");
        Assert.Equal([npcDoorPath, "RecordData.json"], [.. files.Select(f => f.RelativePath).Order(StringComparer.Ordinal)]);
        Assert.Equal(File.ReadAllBytes(NpcFullPath), files.Single(f => f.RelativePath == npcDoorPath).Content);
    }

    [Fact]
    public void ThePluginsTree_AfterAPutThroughTheSameSession_IsTheTreeAsItNowStands_NotAMemoOfBeforeTheWrite()
    {
        var session = TestAdapters.Source().WriteSessionOver(TestMod.In(_modFolder), GameRelease.Fallout4, []);
        var repository = session.Repository;
        var before = repository.TreeOf(Plugin).Value().Files.Count;

        session.Atomically(() => session.Apply(repository.ChangesToPut(
            Plugin,
            new SourceDocument(
                "000950:TreeOf.esp", "npc_", "MemoNpc",
                "{\n  \"FormKey\": \"000950:TreeOf.esp\",\n  \"EditorID\": \"MemoNpc\"\n}")))).Wrote();

        Assert.Equal(before + 1, repository.TreeOf(Plugin).Value().Files.Count);
    }

    [Fact]
    public void ATreeWithAFileThatCannotBeRead_IsRefusedNamingThatFile_NotHalfATreeACallerTakesForASmallerOne()
    {
        var npcRelativePath = NpcRelativePath;
        using var held = new FileStream(NpcFullPath, FileMode.Open, FileAccess.Read, FileShare.None);

        var files = Repository.TreeOf(Plugin).Value();

        Assert.Equal(npcRelativePath, files.Unreadable);
        Assert.Empty(files.Files);
    }

    [Fact]
    public void ThePluginsTree_ForAPluginTheTreeHoldsNoSourceFor_IsEmpty()
    {
        var stranger = new PluginAddress("Stranger.esp", Plugin.Origin);

        Assert.Empty(Repository.TreeOf(stranger).Value().Files);
    }
}
