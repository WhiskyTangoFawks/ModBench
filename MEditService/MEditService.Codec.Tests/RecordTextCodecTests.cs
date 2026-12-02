using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.Codec.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using Noggog;

namespace MEditService.Codec.Tests;

public class RecordTextCodecTests
{
    private static readonly ModKey TestPlugin = ModKey.FromFileName("Test.esp");

    private static readonly Fallout4Mod Mod = new(TestPlugin, Fallout4Release.Fallout4);

    private static Weapon MakeWeapon() =>
        new(new FormKey(TestPlugin, 0x800), Fallout4Release.Fallout4)
        {
            VersionControl = 12345,
            EditorID = "TestWeapon",
            Name = "Test Weapon Name",
            Value = 250,
            Weight = 12.5f,
            BaseDamage = 42,
            Keywords = [new FormLink<IKeywordGetter>(new FormKey(TestPlugin, 0x801))],
            ObjectBounds = new ObjectBounds
            {
                First = new P3Int16(1, 2, 3),
                Second = new P3Int16(4, 5, 6),
            },
        };

    private static Cell MakeCell() =>
        new(new FormKey(TestPlugin, 0x901), Fallout4Release.Fallout4) { EditorID = "TestCell" };

    private static Cell CellHoldingAChildInEverySlot()
    {
        var cell = new Cell(Mod) { EditorID = "TestCell", Grid = new CellGrid { Point = new P2Int(1, 2) } };
        cell.Persistent.Add(new PlacedObject(Mod) { EditorID = "PersistentRef" });
        cell.Temporary.Add(new PlacedObject(Mod) { EditorID = "TemporaryRef" });
        cell.NavigationMeshes.Add(new NavigationMesh(Mod));
        cell.Landscape = new Landscape(Mod);
        return cell;
    }

    private static Worldspace WorldspaceHoldingATopCellAndABlock()
    {
        var worldspace = new Worldspace(Mod) { EditorID = "TestWorld", TopCell = new Cell(Mod) { EditorID = "TopCell" } };
        worldspace.SubCells.Add(new WorldspaceBlock());
        return worldspace;
    }

    private static Quest QuestHoldingEveryChild()
    {
        var quest = new Quest(Mod) { EditorID = "TestQuest" };
        quest.DialogBranches.Add(new DialogBranch(Mod));
        var topic = new DialogTopic(Mod);
        topic.Responses.Add(new DialogResponses(Mod));
        quest.DialogTopics.Add(topic);
        quest.Scenes.Add(new Scene(Mod));
        return quest;
    }

    private static DialogTopic TopicHoldingAResponse()
    {
        var topic = new DialogTopic(Mod) { EditorID = "TestDialogTopic" };
        topic.Responses.Add(new DialogResponses(Mod));
        return topic;
    }

    private static readonly Dictionary<string, Func<(GameRelease Release, IMajorRecordGetter Record, string RecordType)>> Records = new(StringComparer.Ordinal)
    {
        ["a weapon"] = () => (GameRelease.Fallout4, MakeWeapon(), "weap"),
        ["a cell under its class's name"] = () => (GameRelease.Fallout4, MakeCell(), "Cell"),
        ["a cell holding a child in every slot"] = () => (GameRelease.Fallout4, CellHoldingAChildInEverySlot(), "Cell"),
        ["a worldspace holding a top cell and a block"] = () => (GameRelease.Fallout4, WorldspaceHoldingATopCellAndABlock(), "wrld"),
        ["a quest holding every child"] = () => (GameRelease.Fallout4, QuestHoldingEveryChild(), "qust"),
        ["a topic holding a response"] = () => (GameRelease.Fallout4, TopicHoldingAResponse(), "dial"),
        ["a Skyrim recipe conditioned on alias 0"] = () => (GameRelease.SkyrimSE, AliasIndexRoundTripTests.RecipeWithAnAliasCondition(0), "cobj"),
    };

    [Theory]
    [InlineData("a weapon")]
    [InlineData("a cell under its class's name")]
    [InlineData("a cell holding a child in every slot")]
    [InlineData("a worldspace holding a top cell and a block")]
    [InlineData("a quest holding every child")]
    [InlineData("a topic holding a response")]
    [InlineData("a Skyrim recipe conditioned on alias 0")]
    public void ARecordsText_ReadsBackUnchanged_FromTheRecordTypeItIsStoredUnder(string record)
    {
        var (release, made, recordType) = Records[record]();
        var text = RecordTextCodec.SerializeToText(made, release);

        Assert.Equal(text, RecordTextCodec.RoundTrip(text, release, recordType));
    }

    [Fact]
    public async Task AnInteriorCell_ReadsBackFieldFaithful_ThroughTheWholeModDoor()
    {
        var cell = MakeCell();
        var mod = new Fallout4Mod(TestPlugin, Fallout4Release.Fallout4);
        var subBlock = new CellSubBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellSubBlock };
        subBlock.Cells.Add(cell);
        var block = new CellBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellBlock };
        block.SubBlocks.Add(subBlock);
        mod.Cells.Records.Add(block);

        var leaves = MaskInspector.Leaves(cell.GetEqualsMask(await ReadBack.ThroughTheWholeModDoor<ICellGetter>(mod, cell))).ToList();

        Assert.NotEmpty(leaves);
        Assert.Empty(leaves.Where(l => !l.Value).Select(l => l.Path));
    }

    private static readonly Dictionary<string, Func<IMajorRecordGetter>> RecordClasses = new(StringComparer.Ordinal)
    {
        ["a string game setting"] = () => new GameSettingString(Mod) { EditorID = "sTest", Data = "hello" },
        ["a float global"] = () => new GlobalFloat(Mod) { EditorID = "TestGlobFloat", Data = 1.25f },
        ["an armor mod"] = () => new ArmorModification(Mod) { EditorID = "ArmorMod", Properties = [new ObjectModIntProperty<Armor.Property> { Property = Armor.Property.BodyPart, Step = 1f }] },
        ["a damage type of structs"] = () => new DamageType(Mod)
        {
            EditorID = "PlainDamageType",
            DamageTypes = [new DamageTypeItem { ActorValue = new FormLink<IActorValueInformationGetter>(FormKey.Factory("000001:Test.esp")) }],
        },
        ["a damage type of indices"] = () => new DamageTypeIndexed(Mod) { EditorID = "IndexedDamageType", DamageTypes = [7, 11] },
    };

    [Theory]
    [InlineData("a string game setting", "gmst", "Data.Value", "\"hello\"")]
    [InlineData("a float global", "glob", "Data", "1.25")]
    [InlineData("an armor mod", "omod", "Properties.0.Property", "\"BodyPart\"")]
    [InlineData("a damage type of structs", "dmgt", "DamageTypes.0.ActorValue", "\"000001:Test.esp\"")]
    [InlineData("a damage type of indices", "dmgt", "DamageTypes", "[7,11]")]
    public void EachRecordClassOfATable_ReadsBackItsOwnData_ThroughTheTablesOneColumn(string record, string table, string path, string value)
    {
        var made = RecordClasses[record]();

        var read = path.Split('.').Aggregate(
            ReadBack.Of(made, GameRelease.Fallout4, table),
            (node, hop) => int.TryParse(hop, out var index) ? node[index] : node.GetProperty(hop));

        Assert.Equal(made.GetType().Name, ReadBack.Of(made, GameRelease.Fallout4, table).GetProperty(LoquiUnions.UnionTypeDiscriminator).GetString());
        Assert.Equal(value, JsonSerializer.Serialize(read));
    }

    [Fact]
    public async Task AFixedWeapon_IsWrittenAsThePinnedGoldenBytes()
    {
        var actual = Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(MakeWeapon(), GameRelease.Fallout4));

        var golden = await File.ReadAllBytesAsync(
            Path.Combine(AppContext.BaseDirectory, "TestData", "weapon-dispatch-golden.json"));
        Assert.Equal(golden, actual);
    }

    [Fact]
    public void ATranslatedStringNestedInARecord_CollapsesToItsStringsLanguageValue_AsDoesTheRecordsOwn()
    {
        var weapon = MakeWeapon();
        weapon.Name = new TranslatedString(Language.French,
        [
            new KeyValuePair<Language, string>(Language.English, "Weapon"),
            new KeyValuePair<Language, string>(Language.French, "Arme"),
        ]);
        weapon.ObjectTemplates =
        [
            new ObjectTemplate<Weapon.Property>
            {
                Name = new TranslatedString(Language.English,
                [
                    new KeyValuePair<Language, string>(Language.English, "Mod English"),
                    new KeyValuePair<Language, string>(Language.French, "Modele"),
                ]),
            },
        ];
        var text = RecordTextCodec.SerializeToText(weapon, GameRelease.Fallout4);

        var collapsed = TranslatedStringValues.InLanguage(text, Language.French, GameRelease.Fallout4, "WEAP").Text;

        Assert.Contains("\"Values\"", text, StringComparison.Ordinal);
        Assert.DoesNotContain("\"Values\"", collapsed, StringComparison.Ordinal);
        Assert.Contains("Arme", collapsed, StringComparison.Ordinal);
        Assert.Contains("Modele", collapsed, StringComparison.Ordinal);
        Assert.DoesNotContain("Mod English", collapsed, StringComparison.Ordinal);
        Assert.DoesNotContain("French", collapsed, StringComparison.Ordinal);
    }

    [Fact]
    public void AStringWithNoTextInTheStringsLanguage_IsReportedByItsPath_AndLeftAsItIs()
    {
        var weapon = MakeWeapon();
        weapon.Name = new TranslatedString(Language.English,
        [
            new KeyValuePair<Language, string>(Language.English, "Weapon"),
            new KeyValuePair<Language, string>(Language.German, "Waffe"),
        ]);
        weapon.ObjectTemplates =
        [
            new ObjectTemplate<Weapon.Property>
            {
                Name = new TranslatedString(Language.English,
                [
                    new KeyValuePair<Language, string>(Language.English, "Mod English"),
                    new KeyValuePair<Language, string>(Language.French, "Modele"),
                ]),
            },
        ];
        var text = RecordTextCodec.SerializeToText(weapon, GameRelease.Fallout4);

        var collapsed = TranslatedStringValues.InLanguage(text, Language.French, GameRelease.Fallout4, "WEAP");

        Assert.Equal(["Name"], collapsed.Unresolved);
        Assert.Contains("Weapon", collapsed.Text, StringComparison.Ordinal);
        Assert.Contains("Modele", collapsed.Text, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("")]
    [InlineData(",\"Values\":[]")]
    public void AStringHoldingNoTextInAnyLanguage_CollapsesToTheEmptyText_ThatANonLocalizedPluginWritesForIt(string emptyValues)
    {
        var weapon = MakeWeapon();
        weapon.Name = new TranslatedString(Language.English);
        var text = RecordTextCodec.SerializeToText(weapon, GameRelease.Fallout4)
            .Replace("\"TargetLanguage\": \"English\"", "\"TargetLanguage\": \"English\"" + emptyValues, StringComparison.Ordinal);

        var collapsed = TranslatedStringValues.InLanguage(text, Language.English, GameRelease.Fallout4, "WEAP");

        Assert.Empty(collapsed.Unresolved);
        using var doc = JsonDocument.Parse(collapsed.Text);
        Assert.Equal("", doc.RootElement.GetProperty("Name").GetProperty("Value").GetString());
    }

    [Fact]
    public void ATranslatedStringsLanguages_AreWrittenInLanguageOrder_WhateverOrderTheModelHoldsThem()
    {
        var weapon = MakeWeapon();
        weapon.Name = new TranslatedString(Language.English,
        [
            new KeyValuePair<Language, string>(Language.French, "Arme"),
            new KeyValuePair<Language, string>(Language.English, "Weapon"),
            new KeyValuePair<Language, string>(Language.German, "Waffe"),
        ]);

        using var doc = JsonDocument.Parse(RecordTextCodec.SerializeToText(weapon, GameRelease.Fallout4));

        Assert.Equal(
            ["English", "German", "French"],
            doc.RootElement.GetProperty("Name").GetProperty("Values").EnumerateArray().Select(value => value.GetProperty("Language").GetString()));
    }
}

public sealed class RecordTextCodecRefusalTests : IAsyncLifetime, IDisposable
{
    private readonly ScratchDirectory _tree = new("medit-refusal-tree-");

    private const GameRelease Release = GameRelease.Fallout4;

    private static string WeaponText()
    {
        var weapon = new Weapon(new FormKey(ModKey.FromFileName("Refusal.esp"), 0x800), Fallout4Release.Fallout4)
        {
            EditorID = "Gun",
            Name = "A gun",
            Weight = 2.5f,
            Keywords = [new FormLink<IKeywordGetter>(new FormKey(ModKey.FromFileName("Fallout4.esm"), 0x12))],
        };
        return RecordTextCodec.SerializeToText(weapon, Release);
    }

    private static string Edited(string text, Action<JsonObject> edit)
    {
        var root = JsonNode.Parse(text)?.AsObject() ?? throw new InvalidOperationException("Expected a document's root to be an object.");
        edit(root);
        return root.ToJsonString(new JsonSerializerOptions { WriteIndented = true });
    }

    private static string? Why(string text) => RecordTextCodec.WhyNotARecord(text, Release, "weap");

    private static readonly Dictionary<string, Action<JsonObject>> Edits = new(StringComparer.Ordinal)
    {
        ["none"] = _ => { },
        ["its members reordered"] = root =>
        {
            var value = root["EditorID"];
            _ = root.Remove("EditorID");
            root["EditorID"] = value;
        },
        ["a field left out"] = root => root.Remove("Name"),
        ["a float spelled with more digits than its precision"] = root => root["Weight"] = JsonNode.Parse("2.5000000000001"),
        ["a field misspelled"] = root =>
        {
            var value = root["EditorID"];
            _ = root.Remove("EditorID");
            root["EditorId"] = value;
        },
        ["a number quoted"] = root => root["Weight"] = "2.5",
        ["an unknown field"] = root => root["Bogus"] = 1,
        ["a malformed FormKey"] = root => root["FormKey"] = "not a form key",
    };

    [Theory]
    [InlineData("none")]
    [InlineData("its members reordered")]
    [InlineData("a field left out")]
    [InlineData("a float spelled with more digits than its precision")]
    public void ADocumentTheCodecWrote_IsStillTheRecord_AfterAnEditThatKeepsItsMeaning(string edit)
    {
        Assert.Null(Why(Edited(WeaponText(), Edits[edit])));
    }

    [Theory]
    [InlineData("a field misspelled", "EditorId")]
    [InlineData("a number quoted", "Weight")]
    [InlineData("an unknown field", "Bogus")]
    [InlineData("a malformed FormKey", "FormKey")]
    public void ADocumentEditedOutOfTheCodecsShape_IsRefused_NamingTheField(string edit, string field)
    {
        Assert.StartsWith(field, Why(Edited(WeaponText(), Edits[edit])), StringComparison.Ordinal);
    }

    private static readonly ModKey Refusal = ModKey.FromFileName("Refusal.esp");

    private static readonly Dictionary<string, (Func<IMajorRecordGetter> Record, string Table)> Holders = new(StringComparer.Ordinal)
    {
        ["an npc"] = (() => new Npc(new FormKey(Refusal, 0x801), Fallout4Release.Fallout4) { EditorID = "Guy" }, "npc_"),
        ["an armor mod"] = (() => new ArmorModification(new FormKey(Refusal, 0x802), Fallout4Release.Fallout4)
        {
            EditorID = "ArmorMod",
            Properties = [new ObjectModIntProperty<Armor.Property> { Property = Armor.Property.BodyPart, Step = 1f }],
        }, "omod"),
        ["a misc item"] = (() => new MiscItem(new FormKey(Refusal, 0x804), Fallout4Release.Fallout4) { EditorID = "Misc", ComponentDisplayIndices = [1] }, "misc"),
        ["a material object"] = (() => new MaterialObject(new FormKey(Refusal, 0x806), Fallout4Release.Fallout4) { EditorID = "Mato", DNAMs = [new MemorySlice<byte>([0x01, 0x02])] }, "mato"),
        ["a faction"] = (() => new Faction(new FormKey(Refusal, 0x80A), Fallout4Release.Fallout4)
        {
            EditorID = "Faction",
            VendorLocation = new LocationTargetRadius { Radius = 1, Target = new LocationFallback() },
        }, "fact"),
    };

    [Theory]
    [InlineData("an npc", "Aggression", "\"NotARealAggressionLevel\"")]
    [InlineData("an npc", "Race", "\"not-a-formkey\"")]
    [InlineData("an npc", "Weight", "0.5")]
    [InlineData("an npc", "EnergyLevel", "256")]
    [InlineData("an npc", "AggroRadiusWarn", "-1")]
    [InlineData("an armor mod", "Properties", """[{"MutagenObjectType":"ObjectModIntProperty<Armor+Property>","Property":"BodyPart","Step":1.0,"Value":"not-a-number","Value2":7,"FunctionType":"Set"}]""")]
    [InlineData("a misc item", "ComponentDisplayIndices", "[3, 4096]")]
    [InlineData("a material object", "DNAMs", """["0xAAZZ"]""")]
    [InlineData("a faction", "VendorLocation", """{"Radius": 99, "Target": {"MutagenObjectType": "LocationFallback", "Type": "NearSelf", "Data": "not-a-number"}}""")]
    public void AValueTheMembersTypeCannotHold_IsRefused_NamingTheMember(string holder, string member, string value)
    {
        var (record, table) = Holders[holder];

        var why = RecordTextCodec.WhyNotARecord(Edited(RecordTextCodec.SerializeToText(record(), Release), root => root[member] = JsonNode.Parse(value)), Release, table);

        Assert.StartsWith(member, why, StringComparison.Ordinal);
    }

    private const int FlagsThatWriteEveryView = 0x40420;

    private static string? WhyNotARecordOfNpcWithTheViews(string[] held, Action<JsonObject>? edited = null)
    {
        var npc = new Npc(new FormKey(Refusal, 0x801), Fallout4Release.Fallout4) { EditorID = "Guy", MajorRecordFlagsRaw = FlagsThatWriteEveryView };
        var text = Edited(RecordTextCodec.SerializeToText(npc, Release), root =>
        {
            Assert.All(RecordFlagViews.All, view => Assert.NotNull(root[view]));
            foreach (var view in RecordFlagViews.All.Except(held)) _ = root.Remove(view);
            edited?.Invoke(root);
        });
        return RecordTextCodec.WhyNotARecord(text, Release, "npc_");
    }

    [Theory]
    [InlineData]
    [InlineData("Fallout4MajorRecordFlags", "MajorFlags", "IsCompressed")]
    [InlineData("Fallout4MajorRecordFlags", "IsCompressed", "IsDeleted", "MajorFlags")]
    public void ARawFlagsValue_WithAnyOrAllOfItsAgreeingViewsHeld_IsTheRecord(params string[] held)
    {
        Assert.Null(WhyNotARecordOfNpcWithTheViews(held));
    }

    [Fact]
    public void ARawFlagsValue_ThatDisagreesWithAViewTheDocumentHolds_IsRefused_NamingTheRawMember()
    {
        var why = WhyNotARecordOfNpcWithTheViews(["MajorFlags"], root => root["MajorRecordFlagsRaw"] = FlagsThatWriteEveryView + 0x800);

        Assert.StartsWith("MajorRecordFlagsRaw", why, StringComparison.Ordinal);
    }

    [Fact]
    public void AHeldFlagsView_EditedWhileTheRawValueIsNot_IsRefused_NamingTheView()
    {
        var why = WhyNotARecordOfNpcWithTheViews(["IsDeleted"], root => root["IsDeleted"] = false);

        Assert.StartsWith("IsDeleted", why, StringComparison.Ordinal);
    }

    [Fact]
    public void ANumberWhereATranslatedStringBelongs_IsRefused()
    {
        Assert.Equal("Name holds a value of the wrong type.", Why(Edited(WeaponText(), root => root["Name"] = 5)));
    }

    private static readonly Dictionary<string, Func<string>> DocumentsOf = new(StringComparer.Ordinal)
    {
        ["weap"] = WeaponText,
        [PluginHeader.RecordType] = HeaderTextHoldingAModHeader,
    };

    private static string HeaderTextHoldingAModHeader() => Encoding.UTF8.GetString(HeaderDocument.Write(
        new Fallout4Mod(ModKey.FromFileName("Fresh.esp"), Fallout4Release.Fallout4) { ModHeader = { Author = new string('a', 200), Stats = { Version = 0.95f } } }));

    [Theory]
    [InlineData("weap")]
    [InlineData(PluginHeader.RecordType)]
    public void ATruncatedDocument_IsRefused_WhereTheReaderStopped(string recordType)
    {
        var text = DocumentsOf[recordType]();

        Assert.StartsWith("Expected end of string, but instead reached end of data", RecordTextCodec.WhyNotARecord(text[..(text.Length / 2)], Release, recordType), StringComparison.Ordinal);
    }

    [Fact]
    public void TextAfterTheClosingBrace_IsRefused()
    {
        Assert.Contains("is invalid after a single JSON value", Why(WeaponText() + "\n{}"), StringComparison.Ordinal);
    }

    [Fact]
    public void ANullWeight_IsRefused_NamingTheField_NotTheRecordType()
    {
        var why = Why(Edited(WeaponText(), root => root["Weight"] = null));

        Assert.Equal("Weight holds a value of the wrong type.", why);
    }

    [Fact]
    public void TwoFieldsOfTheWrongType_AreRefused_NamingBoth()
    {
        var why = Why(Edited(WeaponText(), root =>
        {
            root["Weight"] = true;
            root["Keywords"] = new JsonArray(true);
        }));

        Assert.Equal("Keywords[0]: Unable to cast object of type 'System.Boolean' to type 'System.String'.; Weight holds a value of the wrong type.", why);
    }

    [Fact]
    public void ACellWhoseChildSlotHoldsNoChild_IsTheCellWithTheSlotLeftOut()
    {
        var cell = RecordTextCodec.SerializeToText(
            new Cell(new FormKey(ModKey.FromFileName("Refusal.esp"), 0x801), Fallout4Release.Fallout4) { EditorID = "Room" },
            Release);

        Assert.Null(RecordTextCodec.WhyNotARecord(Edited(cell, root => root["Persistent"] = new JsonArray()), Release, "cell"));
    }

    private static string NpcWithTheListsTheFormatSorts()
    {
        static FormKey Of(uint id) => new(ModKey.FromFileName("Fallout4.esm"), id);
        var npc = new Npc(new FormKey(Refusal, 0x801), Fallout4Release.Fallout4)
        {
            EditorID = "Guy",
            ActorEffect = [new FormLink<ISpellRecordGetter>(Of(0x11)), new FormLink<ISpellRecordGetter>(Of(0x12))],
            Factions =
            [
                new RankPlacement { Faction = new FormLink<IFactionGetter>(Of(0x13)), Rank = 0 },
                new RankPlacement { Faction = new FormLink<IFactionGetter>(Of(0x14)), Rank = 1 },
            ],
            VirtualMachineAdapter = new VirtualMachineAdapter
            {
                Scripts =
                [
                    new ScriptEntry { Name = "Only", Properties = [new ScriptIntProperty { Name = "A", Data = 1 }, new ScriptIntProperty { Name = "B", Data = 2 }] },
                ],
            },
        };
        return RecordTextCodec.SerializeToText(npc, Release);
    }

    private static readonly Dictionary<string, Func<JsonObject, JsonArray>> SortedLists = new(StringComparer.Ordinal)
    {
        ["ActorEffect"] = root => root["ActorEffect"].Require().AsArray(),
        ["Factions"] = root => root["Factions"].Require().AsArray(),
        ["a script's Properties"] = root => root["VirtualMachineAdapter"].Require()["Scripts"].Require()[0].Require()["Properties"].Require().AsArray(),
    };

    [Theory]
    [InlineData("ActorEffect")]
    [InlineData("Factions")]
    [InlineData("a script's Properties")]
    public void AListTheFormatSorts_LeftOutOfItsOrder_IsStillTheRecord(string list)
    {
        var text = NpcWithTheListsTheFormatSorts();

        Assert.Null(RecordTextCodec.WhyNotARecord(JsonReversal.WithReversed(text, SortedLists[list]), Release, "npc_"));
    }

    [Fact]
    public void AFlagsListInAnotherOrder_IsStillTheRecord()
    {
        var cell = RecordTextCodec.SerializeToText(
            new Cell(new FormKey(Refusal, 0x801), Fallout4Release.Fallout4) { Flags = Cell.Flag.IsInteriorCell | Cell.Flag.HasWater },
            Release);

        Assert.Null(RecordTextCodec.WhyNotARecord(JsonReversal.WithReversed(cell, root => root["Flags"].Require().AsArray()), Release, "cell"));
    }

    [Fact]
    public void AnElementOfAListTheFormatSorts_HoldingAMemberTheCodecDrops_IsRefused_NamingTheElementsMember()
    {
        var reversed = JsonReversal.WithReversed(NpcWithTheListsTheFormatSorts(), SortedLists["Factions"]);

        var why = RecordTextCodec.WhyNotARecord(Edited(reversed, root => SortedLists["Factions"](root)[0].Require()["Bogus"] = 1), Release, "npc_");

        Assert.Equal("Factions[0].Bogus does not match what the current codec would produce from it.", why);
    }

    [Fact]
    public void ABlockLevelDocumentTheCodecWrote_IsTheLevel()
    {
        var level = RecordTypes.For(Release).InteriorCellBlockLevels[0];
        var document = RecordTextCodec.BlankDocument(level, Release, Document.Empty.With(3, RecordTypes.BlockNumberMember));

        Assert.Null(RecordTextCodec.WhyNotABlockLevel(document, Release, level));
    }

    [Fact]
    public void ABlockLevelDocumentWithAValueOfTheWrongType_IsRefused_NamingTheField()
    {
        var level = RecordTypes.For(Release).InteriorCellBlockLevels[0];
        var document = RecordTextCodec.BlankDocument(level, Release, Document.Empty.With(3, RecordTypes.BlockNumberMember));

        Assert.StartsWith("BlockNumber", RecordTextCodec.WhyNotABlockLevel(Edited(document, root => root["BlockNumber"] = "text"), Release, level), StringComparison.Ordinal);
    }

    [Fact]
    public void ABlockLevelDocumentWithAnUnknownField_IsRefused_NamingIt()
    {
        var level = RecordTypes.For(Release).InteriorCellBlockLevels[0];
        var document = RecordTextCodec.BlankDocument(level, Release, Document.Empty.With(3, RecordTypes.BlockNumberMember));

        Assert.Contains("Bogus", RecordTextCodec.WhyNotABlockLevel(Edited(document, root => root["Bogus"] = 1), Release, level), StringComparison.Ordinal);
    }

    [Fact]
    public void AnEnumValueThatDoesNotExist_IsRefused_NamingTheField()
    {
        var cell = RecordTextCodec.SerializeToText(
            new Cell(new FormKey(ModKey.FromFileName("Refusal.esp"), 0x801), Fallout4Release.Fallout4) { Flags = Cell.Flag.IsInteriorCell },
            Release);

        var why = RecordTextCodec.WhyNotARecord(Edited(cell, root => root["Flags"] = new JsonArray("NoSuchFlag")), Release, "cell");

        Assert.StartsWith("Flags", why, StringComparison.Ordinal);
    }

    [Fact]
    public void ASyntaxError_IsRefused_WithItsLineAndPosition()
    {
        var why = Why(WeaponText().Replace("\"Weight\"", "\"Weight\" 1 ", StringComparison.Ordinal));

        Assert.Contains("LineNumber", why, StringComparison.Ordinal);
    }

    [Fact]
    public void AHeaderWithAValueOfTheWrongType_IsRefused_NamingTheMember()
    {
        Assert.Equal("ModHeader.Stats.Version: The input string 'x' was not in a correct format.", RecordTextCodec.WhyNotARecord(Edited(HeaderTextHoldingAModHeader(), root => root["ModHeader"].Require()["Stats"].Require()["Version"] = "x"), Release, PluginHeader.RecordType));
    }

    [Theory]
    [InlineData("RecordData.json", PluginHeader.RecordType)]
    [InlineData("Globals/Gl - 000801_Fresh.esp.json", "glob")]
    [InlineData("Worldspaces/Wrld - 000802_Fresh.esp/RecordData.json", "wrld")]
    [InlineData("Worldspaces/Wrld - 000802_Fresh.esp/0, 0/0, 0/Outside - 000804_Fresh.esp/RecordData.json", "cell")]
    [InlineData("Cells/0/0/Inside - 000805_Fresh.esp/RecordData.json", "cell")]
    public async Task EveryDocumentOfAFreshlyDecompiledPlugin_IsARecord(string relativePath, string recordType)
    {
        var text = await File.ReadAllTextAsync(Path.Combine(_tree.Path, relativePath));

        Assert.Null(RecordTextCodec.WhyNotARecord(text, Release, recordType));
    }

    public async Task InitializeAsync()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName("Fresh.esp"), Fallout4Release.Fallout4);
        mod.Weapons.AddNew().EditorID = "Gun";
        mod.Globals.Add(new GlobalFloat(mod) { EditorID = "Gl", Data = 2.5f });
        var worldspace = new Worldspace(mod) { EditorID = "Wrld", TopCell = new Cell(mod) { EditorID = "Top" } };
        var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0, GroupType = GroupTypeEnum.ExteriorCellSubBlock };
        subBlock.Items.Add(new Cell(mod) { EditorID = "Outside", Grid = new CellGrid { Point = new P2Int(1, 2) } });
        var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0, GroupType = GroupTypeEnum.ExteriorCellBlock };
        block.Items.Add(subBlock);
        worldspace.SubCells.Add(block);
        mod.Worldspaces.Add(worldspace);
        var inside = new Cell(mod) { EditorID = "Inside" };
        inside.Temporary.Add(new PlacedObject(mod) { EditorID = "Ref" });
        mod.AddInteriorCells(inside);
        await Fallout4WholeMod.Serialize(mod, _tree.Path);
    }

    public Task DisposeAsync() => Task.CompletedTask;

    public void Dispose() => _tree.Dispose();
}

public sealed class RecordTextCodecBlankDocumentTests
{
    [Fact]
    public void AContainerLevelsBlankDocument_IsSpelledByTheCodec_NotByTheIdentityGiven_BecauseTheCodecMintsTheDocumentOfAnEmptyInstanceSoNothingOutsideItConstructsAContainerLevel()
    {
        var document = RecordTextCodec.BlankDocument(
            nameof(WorldspaceBlock), GameRelease.Fallout4,
            Document.Empty.With(3, "BlockNumberX").With(-2, "BlockNumberY"));

        Assert.Equal("{\n  \"BlockNumberY\": -2,\n  \"BlockNumberX\": 3\n}", document);
    }

    [Fact]
    public void AContainerLevelsBlankDocument_ReadsBackAsItself()
    {
        var document = RecordTextCodec.BlankDocument(
            nameof(WorldspaceBlock), GameRelease.Fallout4,
            Document.Empty.With(3, "BlockNumberX").With(-2, "BlockNumberY"));

        var readBackAndWritten = RecordTextCodec.BlankDocument(
            nameof(WorldspaceBlock), GameRelease.Fallout4, Document.Parse(document));

        Assert.Equal(document, readBackAndWritten);
    }

    [Fact]
    public void ABlankDocumentGivenNoIdentity_NamesNoMemberAtAll()
    {
        var document = RecordTextCodec.BlankDocument(nameof(WorldspaceSubBlock), GameRelease.Fallout4, Document.Empty);

        using var parsed = JsonDocument.Parse(document);
        Assert.Empty(parsed.RootElement.EnumerateObject());
    }

    [Fact]
    public void AContainerRecordsBlankDocument_IsItsFormKeyAlone_AndReadsBackAsItself()
    {
        var identity = Document.Empty.With("000802:Source.esm", "FormKey");

        var document = RecordTextCodec.BlankDocument("cell", GameRelease.Fallout4, identity);

        Assert.Equal("{\n  \"FormKey\": \"000802:Source.esm\"\n}", document);
        Assert.Equal(
            document,
            RecordTextCodec.BlankDocument(
                "cell", GameRelease.Fallout4, Document.Parse(document)));
    }
}

public class RecordTextCodecDispatchTests
{
    [Fact]
    public void TextNamingAnUnknownType_IsRefusedNamingTheMember_NotABareNullReferenceExceptionBecauseARecordTypeTheSchemaDoesNotKnowMeansExpectTheDocumentToNameItself()
    {
        var globalFloatNotAnNpcBecauseOnlyPathAmbiguousTypesSelfDescribeSoAnNpcDocumentHasNoDiscriminatorToCorrupt =
            new GlobalFloat(new FormKey(ModKey.FromFileName("Test.esp"), 0x902), Fallout4Release.Fallout4) { EditorID = "TestGlobal", Data = 1.5f };
        var text = RecordTextCodec.SerializeToText(globalFloatNotAnNpcBecauseOnlyPathAmbiguousTypesSelfDescribeSoAnNpcDocumentHasNoDiscriminatorToCorrupt, GameRelease.Fallout4);

        Assert.Contains("\"MutagenObjectType\": \"GlobalFloat\"", text, StringComparison.Ordinal);
        var corrupted =
            text.Replace("\"MutagenObjectType\": \"GlobalFloat\"", "\"MutagenObjectType\": \"NotARecordType\"", StringComparison.Ordinal);

        var ex = Assert.Throws<NotSupportedException>(
            () => RecordTextCodec.RoundTrip(corrupted, GameRelease.Fallout4, "glob"));

        const string TheMemberNameNotTheOffendingValueBecauseTheKernelDiscardsItOnThisRouteSoRequiringItWouldPinAnUpstreamDetail = "MutagenObjectType";
        Assert.Contains(TheMemberNameNotTheOffendingValueBecauseTheKernelDiscardsItOnThisRouteSoRequiringItWouldPinAnUpstreamDetail, ex.Message, StringComparison.Ordinal);
    }
}

public sealed class RecordTextCodecEmbedTests
{
    private static readonly Fallout4Mod Mod = new(ModKey.FromFileName("Embed.esp"), Fallout4Release.Fallout4);


    private static string[] EditorIds(JsonElement slot) =>
        [.. slot.EnumerateArray().Select(e => e.GetProperty("EditorID").GetString()
            ?? throw new InvalidOperationException("Expected a placed child to carry its EditorID."))];

    private static Cell MakePopulatedCell()
    {
        var cell = new Cell(Mod) { EditorID = "EmbedCell", Grid = new CellGrid { Point = new P2Int(1, 2) } };
        cell.Persistent.Add(new PlacedObject(Mod) { EditorID = "PersistentRef" });
        cell.Temporary.Add(new PlacedObject(Mod) { EditorID = "TemporaryRef" });
        cell.NavigationMeshes.Add(new NavigationMesh(Mod) { EditorID = "CellNavmesh" });
        cell.Landscape = new Landscape(Mod) { EditorID = "CellLandscape" };
        return cell;
    }

    [Fact]
    public void APopulatedCellsText_EmbedsEveryChildSlot()
    {
        var text = RecordTextCodec.SerializeToText(MakePopulatedCell(), GameRelease.Fallout4);

        using var doc = JsonDocument.Parse(text);
        var root = doc.RootElement;

        Assert.Equal(
            ["PersistentRef"],
            root.GetProperty("Persistent").EnumerateArray().Select(e => JsonStrings.Of(e.GetProperty("EditorID"))).ToArray());
        Assert.Equal(
            ["TemporaryRef"],
            root.GetProperty("Temporary").EnumerateArray().Select(e => JsonStrings.Of(e.GetProperty("EditorID"))).ToArray());
        Assert.Equal(
            ["CellNavmesh"],
            root.GetProperty("NavigationMeshes").EnumerateArray().Select(e => JsonStrings.Of(e.GetProperty("EditorID"))).ToArray());
        Assert.Equal("CellLandscape", root.GetProperty("Landscape").GetProperty("EditorID").GetString());
    }

    [Fact]
    public void AnEmbeddedCellsText_ReadsBackChildFaithful_WithTheParentsOwnFieldsUntouchedSoEmbedsChildrenNeverReadsAsSerializesChildrenInsteadOfItself()
    {

        var roundTripped = ReadBack.Of(MakePopulatedCell(), GameRelease.Fallout4, "cell");

        Assert.Equal(["PersistentRef"], EditorIds(roundTripped.GetProperty("Persistent")));
        Assert.Equal(["TemporaryRef"], EditorIds(roundTripped.GetProperty("Temporary")));
        Assert.Equal(["CellNavmesh"], EditorIds(roundTripped.GetProperty("NavigationMeshes")));
        Assert.Equal("CellLandscape", roundTripped.GetProperty("Landscape").GetProperty("EditorID").GetString());

        Assert.Equal("EmbedCell", roundTripped.GetProperty("EditorID").GetString());
        Assert.Equal("1, 2", roundTripped.GetProperty("Grid").GetProperty("Point").GetString());
    }

    [Fact]
    public void AWorldspacesText_EmbedsItsTopCell()
    {
        var worldspace = new Worldspace(Mod)
        {
            EditorID = "EmbedWorldspace",
            TopCell = new Cell(Mod) { EditorID = "EmbedTopCell" },
        };

        var text = RecordTextCodec.SerializeToText(worldspace, GameRelease.Fallout4);

        using var doc = JsonDocument.Parse(text);
        Assert.Equal("EmbedTopCell", doc.RootElement.GetProperty("TopCell").GetProperty("EditorID").GetString());
    }
}

public class RecordTextCodecInMemoryTests
{
    [Fact]
    public void WritingAPopulatedContainersText_TouchesNoFilesystem_ThroughTheWorkingDirectoryWhereChildPathsLandBecauseTheyAreRelativeToAnEmptyStreamPackageFolder()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName("InMemory.esp"), Fallout4Release.Fallout4);
        var topic = new DialogTopic(mod) { EditorID = "Topic" };
        topic.Responses.Add(new DialogResponses(mod));
        var quest = new Quest(mod) { EditorID = "Quest", DialogTopics = [topic] };

        var workingDirectory = Directory.GetCurrentDirectory();
        var before = Directory.GetDirectories(workingDirectory).ToHashSet(StringComparer.Ordinal);

        var text = RecordTextCodec.SerializeToText(quest, GameRelease.Fallout4);

        Assert.NotEmpty(text);
        Assert.Equal(before, Directory.GetDirectories(workingDirectory).ToHashSet(StringComparer.Ordinal));
    }
}

public class RecordTextCodecRealDataTests
{
    private const string AffectedWeaponEditorId = "VRWorkshopShared_AlienBlaster_NonPlayable";

    private static readonly ModPath Plugin = new(ModKey.FromFileName(RealDataPlugin.PluginFileName), RealDataPlugin.PluginPath);

    private static IFallout4ModGetter DeepParsed() => (IFallout4ModGetter)ModFactory.ImportSetter(Plugin, GameRelease.Fallout4);

    private static JsonElement DocumentOf(IMajorRecordGetter record)
    {
        using var document = JsonDocument.Parse(RecordTextCodec.SerializeToText(record, GameRelease.Fallout4));
        return document.RootElement.Clone();
    }

    private static string? LeafOf(JsonElement union) => union.GetProperty(LoquiUnions.UnionTypeDiscriminator).GetString();

    [Fact]
    public void OverlayAndDeepParse_SerializeToIdenticalText_OnARealWeaponWhoseObjectTemplatesTheOverlayMustNotSplit()
    {
        using var overlayImport = ModFactory.ImportGetter(Plugin, GameRelease.Fallout4);
        var overlayWeapon = ((IFallout4ModGetter)overlayImport).Weapons.Single(w => w.EditorID == AffectedWeaponEditorId);
        var deepParsedWeapon = DeepParsed().Weapons.Single(w => w.EditorID == AffectedWeaponEditorId);
        Assert.NotEmpty(deepParsedWeapon.ObjectTemplates.Require());
        Assert.Equal(deepParsedWeapon.ObjectTemplates.Require().Count, overlayWeapon.ObjectTemplates?.Count);

        var deepParsedText = RecordTextCodec.SerializeToText(deepParsedWeapon, GameRelease.Fallout4);

        Assert.Equal(deepParsedText, RecordTextCodec.SerializeToText(overlayWeapon, GameRelease.Fallout4));
        Assert.Equal(deepParsedText, RecordTextCodec.RoundTrip(deepParsedText, GameRelease.Fallout4, "weap"));
    }

    [Fact]
    public async Task ARealWeapon_ReadsBackFieldFaithful()
    {
        var deepParsed = DeepParsed();
        var weapon = deepParsed.Weapons.Single(w => w.EditorID == AffectedWeaponEditorId);
        var mod = new Fallout4Mod(deepParsed.ModKey, Fallout4Release.Fallout4);
        mod.Weapons.Add(weapon.DeepCopy());

        var readBack = await ReadBack.ThroughTheWholeModDoor<IWeaponGetter>(mod, weapon);

        var leaves = MaskInspector.Leaves(weapon.GetEqualsMask(readBack)).ToList();
        Assert.NotEmpty(leaves);
        Assert.Empty(leaves.Where(l => !l.Value).Select(l => l.Path));
    }

    [Fact]
    public void EveryRecordOfTheRealPlugin_AndItsHeader_ReadBackToTheTextTheCodecWroteForThem()
    {
        var mod = DeepParsed();
        var types = RecordTypes.For(GameRelease.Fallout4);
        var records = mod.EnumerateMajorRecords().ToList();
        Assert.True(records.Count > 3000, $"Expected the whole cut-down plugin to be read; got {records.Count} records.");

        var header = Encoding.UTF8.GetString(HeaderDocument.Write(mod));
        var divergent = records
            .Select(record => (Where: $"{types.RecordTypeOf(record)} {record.FormKey}", Text: RecordTextCodec.SerializeToText(record, GameRelease.Fallout4), RecordType: types.RecordTypeOf(record)))
            .Select(written => (written.Where, written.Text, Read: RecordTextCodec.RoundTrip(written.Text, GameRelease.Fallout4, written.RecordType)))
            .Append((Where: "header", Text: header, Read: Encoding.UTF8.GetString(HeaderDocument.Write(HeaderDocument.Read(Encoding.UTF8.GetBytes(header), GameRelease.Fallout4)))))
            .Where(round => round.Read != round.Text)
            .Select(round => $"{round.Where}: {Golden.FirstDifference(round.Text, round.Read)}")
            .ToList();

        Assert.Empty(divergent);
    }

    [Fact]
    public void EveryRealNpcsLevel_IsWrittenNamingItsLeaf()
    {
        var leaves = DeepParsed().Npcs.Select(npc => LeafOf(DocumentOf(npc).GetProperty("Level"))).Distinct().ToList();

        Assert.Equal([nameof(NpcLevel)], leaves);
    }

    [Fact]
    public void ARealQuestsAliases_AreWrittenEachNamingItsLeaf()
    {
        var quest = DeepParsed().Quests.Single(q => q.EditorID == "DialogueConcordArea");

        var leaves = DocumentOf(quest).GetProperty("Aliases").EnumerateArray().Select(LeafOf).ToHashSet();

        Assert.Contains(nameof(QuestReferenceAlias), leaves);
        Assert.Contains(nameof(QuestLocationAlias), leaves);
    }

    [Fact]
    public void ARealRecordsScripts_AreWrittenInItsAdapter()
    {
        var record = DeepParsed().EnumerateMajorRecords().Single(r => r.FormKey == FormKey.Factory("2499C4:Fallout4.esm"));

        var scripts = DocumentOf(record).GetProperty("VirtualMachineAdapter").GetProperty("Scripts").EnumerateArray().Select(s => s.GetProperty("Name").GetString()).ToList();

        Assert.Equal(2, scripts.Count);
        Assert.Contains("RadroachLegendaryScript", scripts);
    }
}

public sealed class DiscriminatorPolicyTests
{
    private static readonly Fallout4Mod Mod = new(ModKey.FromFileName("Discriminator.esp"), Fallout4Release.Fallout4);

    private const string Discriminator = "MutagenObjectType";

    private static GlobalFloat MakeGlobalFloat() =>
        new(Mod) { EditorID = "PolicyGlobal", Data = 2.5f };

    [Theory]
    [InlineData("glob")]
    [InlineData("globalfloat")]
    [InlineData(null)]
    public void AGlobalFloatsText_ReadsBackAGlobalFloat_UnderTheGrupSignatureIngestStoresTheLowercasedClrNameTracksSourcePathFallsBackToAndNoRecordType(string? recordType)
    {
        var text = RecordTextCodec.SerializeToText(MakeGlobalFloat(), GameRelease.Fallout4);

        using var roundTripped = JsonDocument.Parse(RecordTextCodec.RoundTrip(text, GameRelease.Fallout4, recordType));

        Assert.Equal("GlobalFloat", roundTripped.RootElement.GetProperty(Discriminator).GetString());
        Assert.Equal(2.5f, roundTripped.RootElement.GetProperty("Data").GetSingle());
    }

    [Fact]
    public void ACellsChildren_AreWrittenNamingTheirTypes_ThoughTheCellIsNot()
    {
        var cell = new Cell(Mod) { EditorID = "DiscriminatorCell" };
        cell.Persistent.Add(new PlacedObject(Mod) { EditorID = "PersistentRef" });

        var text = RecordTextCodec.SerializeToText(cell, GameRelease.Fallout4);

        using var doc = JsonDocument.Parse(text);
        Assert.False(doc.RootElement.TryGetProperty(Discriminator, out _), "CELL's group element is concrete.");
        var child = doc.RootElement.GetProperty("Persistent").EnumerateArray().Single();
        Assert.Equal("PlacedObject", child.GetProperty(Discriminator).GetString());
    }
}

public sealed class RegionDataDocumentTests
{

    private static Region RegionWithEveryDataEntry() =>
        new(new FormKey(ModKey.FromFileName("Test.esp"), 0x800), Fallout4Release.Fallout4)
        {
            Objects = new RegionObjects { LodDisplayDistanceMultiplier = 1, OcclusionAccuracyDist = 11 },
            Weather = new RegionWeather { LodDisplayDistanceMultiplier = 2, OcclusionAccuracyDist = 12 },
            Map = new RegionMap { LodDisplayDistanceMultiplier = 3, OcclusionAccuracyDist = 13 },
            Land = new RegionLand { LodDisplayDistanceMultiplier = 4, OcclusionAccuracyDist = 14 },
            Grasses = new RegionGrasses { LodDisplayDistanceMultiplier = 5, OcclusionAccuracyDist = 15 },
            Sounds = new RegionSounds { LodDisplayDistanceMultiplier = 6, OcclusionAccuracyDist = 16 },
        };

    [Fact]
    public void ARegionsDataEntries_ReadBackWithTheirLodAndOcclusionValues()
    {
        var read = ReadBack.Of(RegionWithEveryDataEntry(), GameRelease.Fallout4, "regn");

        Assert.Equal(
            [(1f, 11f), (2f, 12f), (3f, 13f), (4f, 14f), (5f, 15f), (6f, 16f)],
            new[] { "Objects", "Weather", "Map", "Land", "Grasses", "Sounds" }
                .Select(entry => read.GetProperty(entry))
                .Select(d => (d.GetProperty("LodDisplayDistanceMultiplier").GetSingle(), d.GetProperty("OcclusionAccuracyDist").GetSingle())));
    }
}

public sealed class VersioningBreakDocumentTests
{
    private static Fallout4Mod NewMod() => new(ModKey.FromFileName("Breaks.esp"), Fallout4Release.Fallout4);

    internal static Quest QuestWithAdapter(Fallout4Mod mod, QuestAdapter.VersioningBreaks versioning)
    {
        var quest = mod.Quests.AddNew("BreakQuest");
        var adapter = new QuestAdapter { Versioning = versioning };
        adapter.Scripts.Add(new ScriptEntry { Name = "QuestScript" });
        quest.VirtualMachineAdapter = adapter;
        return quest;
    }

    [Fact]
    public void AQuestAdapterReadFromBytesThatEndAtItsBreak_ReadsBackAsTheDocumentItsCodecWrote()
    {
        var mod = NewMod();
        QuestWithAdapter(mod, QuestAdapter.VersioningBreaks.Break0);
        using var scratch = new ScratchDirectory("medit-versioning-break-");
        var path = Path.Combine(scratch.Path, mod.ModKey.FileName);
        mod.WriteToBinary(path);
        using var overlay = Fallout4Mod.CreateFromBinaryOverlay(path, Fallout4Release.Fallout4);

        var text = RecordTextCodec.SerializeToText(overlay.Quests.Single(), GameRelease.Fallout4);

        Assert.Equal(text, RecordTextCodec.RoundTrip(text, GameRelease.Fallout4, "qust"));
    }
}

public sealed class DocumentShapeParityTests
{
    private static Fallout4Mod NewMod() => new(ModKey.FromFileName("Parity.esp"), Fallout4Release.Fallout4);

    [Fact]
    public async Task PerRecordCodecBytes_ForAnEmbeddedCell_EqualTheWholeModPathsFileForIt_WithZeroNormalizationOnLinuxWhereThatDoorIndentsWithEnvironmentNewLine()
    {
        var mod = NewMod();
        var cell = new Cell(mod) { EditorID = "ParityCell" };
        cell.Persistent.Add(new PlacedObject(mod) { EditorID = "Parity_Persistent" });
        cell.Temporary.Add(new PlacedObject(mod) { EditorID = "Parity_Temporary" });
        cell.NavigationMeshes.Add(new NavigationMesh(mod) { EditorID = "Parity_Navmesh" });
        cell.Landscape = new Landscape(mod) { EditorID = "Parity_Landscape" };

        var subBlock = new CellSubBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellSubBlock };
        subBlock.Cells.Add(cell);
        var block = new CellBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellBlock };
        block.SubBlocks.Add(subBlock);
        mod.Cells.Records.Add(block);

        await AssertTheCodecAndTheWholeModDoorWriteOneText(mod, cell, "ParityCell");
    }

    [Fact]
    public async Task PerRecordCodecBytes_ForAQuest_EqualTheWholeModPathsFileForIt_WithZeroNormalizationOnLinuxWhereThatDoorIndentsWithEnvironmentNewLine()
    {
        var mod = NewMod();
        var quest = MakePopulatedQuest(mod);
        mod.Quests.Add(quest);

        await AssertTheCodecAndTheWholeModDoorWriteOneText(mod, quest, "ParityQuest");
    }

    [Fact]
    public async Task PerRecordCodecBytes_ForAQuestWhoseAdapterEndsAtItsBreak_EqualTheWholeModPathsFileForIt()
    {
        var mod = NewMod();
        var quest = VersioningBreakDocumentTests.QuestWithAdapter(mod, QuestAdapter.VersioningBreaks.Break0);

        await AssertTheCodecAndTheWholeModDoorWriteOneText(mod, quest, "BreakQuest");
    }

    [Fact]
    public void AQuestsText_CarriesNeitherItsTopicNorTheTopicsResponse_WhichAreFilesOfTheirOwn()
    {
        var text = RecordTextCodec.SerializeToText(MakePopulatedQuest(NewMod()), GameRelease.Fallout4);

        Assert.Contains("ParityQuest", text, StringComparison.Ordinal);
        Assert.DoesNotContain("ParityTopic", text, StringComparison.Ordinal);
        Assert.DoesNotContain("ParityResponse", text, StringComparison.Ordinal);
    }

    private static Quest MakePopulatedQuest(Fallout4Mod mod)
    {
        var quest = new Quest(mod) { EditorID = "ParityQuest", Name = "Parity Quest" };
        var topic = new DialogTopic(mod) { EditorID = "ParityTopic" };
        topic.Responses.Add(new DialogResponses(mod) { EditorID = "ParityResponse" });
        quest.DialogTopics.Add(topic);
        return quest;
    }

    private static async Task AssertTheCodecAndTheWholeModDoorWriteOneText(
        Fallout4Mod mod, Mutagen.Bethesda.Plugins.Records.IMajorRecordGetter record, string editorId)
    {
        using var dir = new ScratchDirectory("medit-parity-");
        await Fallout4WholeMod.Serialize(mod, dir.Path);

        var directoryPerRecordContainersRecordDataJsonOrAFlatRecordsOwnFile = Directory.EnumerateDirectories(dir.Path, $"*{editorId}*", SearchOption.AllDirectories)
            .Select(d => Path.Combine(d, "RecordData.json"))
            .Concat(Directory.EnumerateFiles(dir.Path, $"*{editorId}*.json", SearchOption.AllDirectories));
        var wholeModFile = Assert.Single(directoryPerRecordContainersRecordDataJsonOrAFlatRecordsOwnFile);
        Assert.True(File.Exists(wholeModFile), $"Expected the whole-mod door to write {wholeModFile}.");

        var wholeModBytesLessTheCarriageReturnsItsPlatformNewlineCarriesOnWindows =
            (await File.ReadAllBytesAsync(wholeModFile)).Where(b => b != (byte)'\r').ToArray();
        var codecText = RecordTextCodec.SerializeToText(record, GameRelease.Fallout4);

        Assert.Equal(System.Text.Encoding.UTF8.GetString(wholeModBytesLessTheCarriageReturnsItsPlatformNewlineCarriesOnWindows), codecText);
        Assert.Equal(wholeModBytesLessTheCarriageReturnsItsPlatformNewlineCarriesOnWindows, System.Text.Encoding.UTF8.GetBytes(codecText));
    }
}
