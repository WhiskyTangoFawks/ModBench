using System.Collections.Concurrent;
using System.Drawing;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using Noggog;
using static Mutagen.Bethesda.Skyrim.NpcMixIn;
using static Mutagen.Bethesda.Starfield.StarfieldModBinaryTranslationMixIn;
using Fallout4 = Mutagen.Bethesda.Fallout4;
using Skyrim = Mutagen.Bethesda.Skyrim;
using Starfield = Mutagen.Bethesda.Starfield;

namespace MEditService.RecordIndex.Tests;

public class ArrayChildDiffTests
{
    private const char NullSlot = '_';

    private static FormKey Element(char name) => ComparedCopies.InMaster(0x900u + name);

    private static Action<FormList> List(string elements) =>
        list => list.Items.AddRange(elements.Select(name => new FormLink<IFallout4MajorRecordGetter>(name == NullSlot ? FormKey.Null : Element(name))));

    private static Action<FormList> ListOf(int count) =>
        list => list.Items.AddRange(Enumerable.Range(0, count).Select(i => new FormLink<IFallout4MajorRecordGetter>(ComparedCopies.InMaster(0x1000u + (uint)i))));

    private static Action<MiscItem> DisplayIndices(params byte[] indices) => misc => misc.ComponentDisplayIndices = [.. indices];

    private static Action<Quest> Stages(params (ushort Index, byte Unknown)[] stages) =>
        quest => quest.Stages.AddRange(stages.Select(stage => new QuestStage { Index = stage.Index, Unknown = stage.Unknown }));

    private static FieldDiff Row(CompareResult result, string field) => result.Diffs.Single(d => d.FieldName == field);

    private static IReadOnlyList<FieldDiff> RequireChildren(FieldDiff diff) =>
        diff.Children ?? throw new InvalidOperationException($"Expected '{diff.FieldName}' to have children.");

    private static string NameOf(JsonElement element) =>
        element.ValueKind == JsonValueKind.String && FormKey.TryFactory(element.GetString(), out var key) && !key.IsNull
            ? ((char)(key.ID - 0x900)).ToString()
            : element.ToString();

    private static List<string> RowsAsEachColumnsElementOrDashWhereAbsent(CompareResult result, string field, params string[] columns) =>
        [.. RequireChildren(Row(result, field)).Select(row => string.Join(" ",
            columns.Select(c => row.Values[c] is JsonElement e ? NameOf(e) : "-")))];

    [Theory]
    [InlineData(new[] { "xyz", "xz" }, new[] { "x x", "y -", "z z" })]
    [InlineData(new[] { "abc", "axc" }, new[] { "a a", "b -", "- x", "c c" })]
    [InlineData(new[] { "ab", "acb", "abd" }, new[] { "a a a", "- c -", "b b b", "- - d" })]
    [InlineData(new[] { "", "ab" }, new[] { "- a", "- b" })]
    [InlineData(new[] { "aa", "a" }, new[] { "a a", "a -" })]
    public void Array_EachElementIsARowAlignedAgainstEveryColumnBeforeIt_AnAbsenceReadingAsADash(string[] columns, string[] rows)
    {
        var result = ComparedCopies.Of(columns.Select(List).ToArray());

        Assert.Equal(rows, RowsAsEachColumnsElementOrDashWhereAbsent(result, "Items", [.. columns.Select((_, place) => ComparedCopies.PluginAt(place))]));
    }

    public static TheoryData<string, Func<CompareResult>, int?> ArraysAtTheMaximumArrayChildCount => new()
    {
        { "Items", () => ComparedCopies.Of(ListOf(500), ListOf(500)), 500 },
        { "Items", () => ComparedCopies.Of(ListOf(501), ListOf(501)), null },
        { "ComponentDisplayIndices", () => ComparedCopies.Of(DisplayIndices([.. Enumerable.Range(0, 500).Select(i => (byte)i)])), 500 },
    };

    [Theory]
    [MemberData(nameof(ArraysAtTheMaximumArrayChildCount))]
    public void AnArray_HasChildRowsUpToTheMaximumArrayChildCount_AndNoneBeyond(string field, Func<CompareResult> compare, int? children)
    {
        Assert.Equal(children, Row(compare(), field).Children?.Count);
    }

    [Fact]
    public void Array_AnElementInsertedAtTheFront_LeavesTheRestAligned()
    {
        var result = ComparedCopies.Of(List("ab"), List("nab"));

        Assert.Equal(["- n", "a a", "b b"], RowsAsEachColumnsElementOrDashWhereAbsent(result, "Items", "A.esp", "B.esp"));
        var rows = RequireChildren(Row(result, "Items"));
        Assert.Equal(ConflictThis.Override, rows[0].CellStates["B.esp"]);
        Assert.Equal(ConflictThis.IdenticalToMaster, rows[1].CellStates["B.esp"]);
        Assert.Equal(ConflictThis.IdenticalToMaster, rows[2].CellStates["B.esp"]);
    }

    [Fact]
    public void Array_EachRowCarriesTheElementsIndexInEachColumnThatHoldsIt()
    {
        var result = ComparedCopies.Of(List("x_z"), List("_z"));

        Assert.Equal(
            [
                new Dictionary<string, int> { ["A.esp"] = 0 },
                new Dictionary<string, int> { ["A.esp"] = 1, ["B.esp"] = 0 },
                new Dictionary<string, int> { ["A.esp"] = 2, ["B.esp"] = 1 },
            ],
            RequireChildren(Row(result, "Items")).Select(r => r.Indexes));
    }

    [Fact]
    public void KeyedArray_EachRowCarriesTheElementsIndexInItsColumn_NotItsPlaceInKeyOrder()
    {
        var rows = RequireChildren(Row(ComparedCopies.Of(Stages((20, 0), (10, 0))), "Stages"));

        Assert.Equal(["10", "20"], rows.Select(r => r.FieldName));
        Assert.Equal(
            [new Dictionary<string, int> { ["A.esp"] = 1 }, new Dictionary<string, int> { ["A.esp"] = 0 }],
            rows.Select(r => r.Indexes));
    }

    private static ScriptEntry Script(string name, params (string Name, int Data)[] properties) =>
        new() { Name = name, Properties = [.. properties.Select(p => new ScriptIntProperty { Name = p.Name, Data = p.Data })] };

    private static Action<Npc> Scripts(params ScriptEntry[] scripts) =>
        npc => npc.VirtualMachineAdapter = new VirtualMachineAdapter { Version = 6, ObjectFormat = 2, Scripts = [.. scripts] };

    [Fact]
    public void KeyedArrays_DifferingOnlyInOrderAtAnyDepth_AreIdenticalToMasterAtEveryRow()
    {
        var result = ComparedCopies.Of(
            Scripts(Script("A", ("x", 1), ("y", 2)), Script("B")),
            Scripts(Script("B"), Script("A", ("y", 2), ("x", 1))));

        var adapter = Row(result, "VirtualMachineAdapter");
        Assert.Equal(ConflictThis.IdenticalToMaster, adapter.CellStates["B.esp"]);
        Assert.Equal(ConflictThis.IdenticalToMaster, RequireChildren(adapter).Single(c => c.FieldName == "Scripts").CellStates["B.esp"]);
        Assert.Equal(ConflictAll.NoConflict, result.ConflictAll);
    }

    [Fact]
    public void KeyedArray_AnElementsMemberTheOverridesDisagreeOn_IsAConflictAtThatMember_NotJustAtTheArrayRow()
    {
        var result = ComparedCopies.Of(
            Scripts(Script("A", ("x", 1))),
            Scripts(Script("A", ("x", 5))),
            Scripts(Script("A", ("x", 10))));

        var scripts = RequireChildren(Row(result, "VirtualMachineAdapter")).Single(c => c.FieldName == "Scripts");
        var script = RequireChildren(scripts).Single(c => c.FieldName == "A");
        var properties = RequireChildren(script).Single(c => c.FieldName == "Properties");
        var data = RequireChildren(RequireChildren(properties).Single(c => c.FieldName == "x")).Single(c => c.FieldName == "Data");
        Assert.Equal(ConflictThis.ConflictLoses, data.CellStates["B.esp"]);
        Assert.Equal(ConflictThis.ConflictWins, data.CellStates["C.esp"]);
    }

    [Fact]
    public void KeyedArray_AChangedElement_IsAnOverrideAtTheArrayRow()
    {
        var result = ComparedCopies.Of(
            Scripts(Script("A", ("x", 1)), Script("B")),
            Scripts(Script("B"), Script("A", ("x", 9))));

        var scripts = RequireChildren(Row(result, "VirtualMachineAdapter")).Single(c => c.FieldName == "Scripts");
        Assert.Equal(ConflictThis.Override, scripts.CellStates["B.esp"]);
    }

    [Fact]
    public void KeyedArray_TwoElementsSharingAKey_EachTakeARow_AlignedByTheirTurnAtThatKey()
    {
        var result = ComparedCopies.Of(Stages((10, 1), (20, 2)), Stages((20, 2), (10, 1), (10, 3)));

        var rows = RequireChildren(Row(result, "Stages"));
        Assert.Equal(["10", "10", "20"], rows.Select(r => r.FieldName));
        Assert.Equal(
            [
                new Dictionary<string, int> { ["A.esp"] = 0, ["B.esp"] = 1 },
                new Dictionary<string, int> { ["B.esp"] = 2 },
                new Dictionary<string, int> { ["A.esp"] = 1, ["B.esp"] = 0 },
            ],
            rows.Select(r => r.Indexes));
    }

    [Fact]
    public void Array_RowsAreLabelledByTheirPlaceInTheAlignment()
    {
        var result = ComparedCopies.Of(List("a"), List("na"));

        Assert.Equal(["[0]", "[1]"], RequireChildren(Row(result, "Items")).Select(c => c.FieldName));
    }

    [Fact]
    public void LinkArray_NullSlotInOneColumnOnly_IsNotReadAsThatColumnsDefault_ForTheCodecOmitsAMemberEqualToItsDefaultButNeverAnElement()
    {
        var slot = RequireChildren(Row(ComparedCopies.Of(List("k"), List("k_")), "Items"))[1];

        Assert.Equal(ConflictThis.Override, slot.CellStates["B.esp"]);
    }

    [Fact]
    public void UnsortedArray_TrailingZeroElementInOneColumn_IsNotReadAsTheOtherColumnsAbsence()
    {
        var third = RequireChildren(Row(ComparedCopies.Of(DisplayIndices(1, 2), DisplayIndices(1, 2, 0)), "ComponentDisplayIndices"))[2];

        Assert.Equal(ConflictThis.Override, third.CellStates["B.esp"]);
    }

    [Fact]
    public void UnsortedArray_RaggedLengths_ChildCountIsMax_ShortPluginGetsNullForMissingIndex()
    {
        var children = RequireChildren(Row(ComparedCopies.Of(List("xyz"), List("xy")), "Items"));

        Assert.Equal(["[0]", "[1]", "[2]"], children.Select(c => c.FieldName));
        Assert.Null(children[2].Values["B.esp"]);
    }

    [Fact]
    public void UnsortedArray_AnElementTheShortPluginLacks_IsAnOverrideOfTheMastersElement()
    {
        var children = RequireChildren(Row(ComparedCopies.Of(List("xyz"), List("xy")), "Items"));

        Assert.Equal(ConflictThis.Override, children[2].CellStates["B.esp"]);
    }

    [Fact]
    public void StructTypedArrayElement_WithAChangedMember_IsTheMastersElementThenTheOverrides()
    {
        static Action<MiscItem> Components(params uint[] counts) =>
            misc => misc.Components = [.. counts.Select(count => new MiscItemComponent { Component = new FormLink<IComponentGetter>(Element('c')), Count = count })];

        var components = RequireChildren(Row(ComparedCopies.Of(Components(1, 2), Components(1, 9)), "Components"));

        Assert.Equal(3, components.Count);
        Assert.All(components, element => Assert.Contains(RequireChildren(element), c => c.FieldName == "Count"));
        var overridesCount = RequireChildren(components[2]).Single(c => c.FieldName == "Count");
        Assert.Null(overridesCount.Values["A.esp"]);
        Assert.Equal(ConflictThis.Override, overridesCount.CellStates["B.esp"]);
    }

    [Fact]
    public void StructField_NestedStruct_RecursesIntoSubSubFields()
    {
        static Action<Npc> Health(int health) => npc => npc.Destructible = new Destructible { Data = new DestructableData { Health = health } };

        var destructible = Row(ComparedCopies.Of(Health(1), Health(2)), "Destructible");

        var data = RequireChildren(destructible).Single(c => c.FieldName == "Data");
        Assert.Contains(RequireChildren(data), c => c.FieldName == "Health");
    }

    [Fact]
    public void StructField_AllSubFieldValuesAbsentFromJson_ReturnsNullChildren()
    {
        static void Defaulted(Npc npc) => npc.Weight = new NpcWeight();

        Assert.Null(Row(ComparedCopies.Of<Npc>(Defaulted, Defaulted), "Weight").Children);
    }

    [Fact]
    public void LinkArray_AnEmptyArray_HasNoChildren()
    {
        var result = ComparedCopies.Spelled("B.esp", document => document["Items"] = new JsonArray(), List(""), List(""));

        Assert.Null(Row(result, "Items").Children);
    }
}

public sealed class ColorAlphaConflictTests
{
    private static readonly Color Rgb102030 = Color.FromArgb(0, 0x10, 0x20, 0x30);

    private static Action<Weather> Lightning(Color color) => weather => weather.LightningColor = color;

    private static Action<Keyword> Tint(Color color) => keyword => keyword.Color = color;

    private static ConflictThis OverrideState(CompareResult result, string member) =>
        result.Diffs.Single(d => d.FieldName == member).CellStates["B.esp"];

    private static readonly Dictionary<string, (Func<CompareResult> Compared, string Member, ConflictThis State)> Colors = new()
    {
        ["a color holding no alpha, whose document spells it without one, is identical to its master"] = (
            () => ComparedCopies.Spelled("B.esp", document => document["LightningColor"] = "#102030", Lightning(Rgb102030), Lightning(Rgb102030)),
            "LightningColor", ConflictThis.IdenticalToMaster),
        ["a color holding no alpha, whose document spells one, is identical to its master"] = (
            () => ComparedCopies.Spelled("B.esp", document => document["LightningColor"] = "#7F102030", Lightning(Rgb102030), Lightning(Rgb102030)),
            "LightningColor", ConflictThis.IdenticalToMaster),
        ["a color holding no alpha, absent against its default's rgb spelled without alpha, is identical to its master"] = (
            () => ComparedCopies.Spelled<Weather>("B.esp", document => document["LightningColor"] = "#000000", _ => { }, _ => { }),
            "LightningColor", ConflictThis.IdenticalToMaster),
        ["a color holding no alpha that differs in its rgb overrides"] = (
            () => ComparedCopies.Of(Lightning(Rgb102030), Lightning(Color.FromArgb(0, 0x10, 0x20, 0x31))),
            "LightningColor", ConflictThis.Override),
        ["a color holding alpha that differs in its alpha overrides"] = (
            () => ComparedCopies.Of(Tint(Rgb102030), Tint(Color.FromArgb(0x7F, Rgb102030))),
            "Color", ConflictThis.Override),
        ["a color holding alpha, spelled with and without an opaque alpha, is identical to its master"] = (
            () => ComparedCopies.Spelled("B.esp", document => document["Color"] = "#102030", Tint(Color.FromArgb(0xFF, Rgb102030)), Tint(Color.FromArgb(0xFF, Rgb102030))),
            "Color", ConflictThis.IdenticalToMaster),
    };

    public static TheoryData<string> ColorRules => [.. Colors.Keys];

    [Theory]
    [MemberData(nameof(ColorRules))]
    public void AColorsCopies_ConflictOnlyInWhatTheColorHolds(string rule)
    {
        var (compared, member, state) = Colors[rule];

        Assert.Equal(state, OverrideState(compared(), member));
    }

    [Fact]
    public void AStructHoldingAColorWithNoAlpha_ThatDiffersOnlyInThatAlpha_IsIdenticalToMaster()
    {
        var cell = ComparedCopies.InMaster(0x800);
        var placed = ComparedCopies.InMaster(0x801);
        using var fixture = new PluginFixtureBuilder("medit-primitive-color")
            .WithPlugin("A.esp", mod => mod.AddInteriorCells(CellHolding(cell, placed)))
            .WithPlugin("B.esp", mod => mod.AddInteriorCells(CellHolding(cell, placed)))
            .Build();
        using var index = Indexes.Reconciled(fixture);
        var edited = new PluginAddress("B.esp", PluginOrigin.DataDirectory);
        var document = JsonNode.Parse(index.BodyOf(placed.ToString(), edited)) as JsonObject
            ?? throw new InvalidOperationException("Expected the placed object's document to be an object.");
        document["Primitive"] = new JsonObject { ["Color"] = "#102030" };

        var result = index.Queries.GetCompare(placed.ToString(), new CopyText(edited, document.ToJsonString())).Value()
            ?? throw new InvalidOperationException("Expected the placed object to compare.");

        Assert.Equal(ConflictThis.IdenticalToMaster, OverrideState(result, "Primitive"));
    }

    private static Cell CellHolding(FormKey cell, FormKey placed)
    {
        var interior = new Cell(cell, Fallout4Release.Fallout4);
        interior.Temporary.Add(new PlacedObject(placed, Fallout4Release.Fallout4) { Primitive = new PlacedPrimitive { Color = Rgb102030 } });
        return interior;
    }
}

public sealed class CompareFromContainerTextTests : IDisposable
{
    private static readonly PluginAddress Plugin = new("Tree.esp", "TreeMod");

    private readonly ScatteredFixtureData _fixture;
    private readonly OpenedIndex _index;
    private readonly Cell _room;
    private readonly PlacedObject _placed;
    private readonly List<LogEntry> _log = [];
    private readonly ILoggerFactory _loggerFactory;

    public CompareFromContainerTextTests()
    {
        Cell? room = null;
        PlacedObject? placed = null;
        _fixture = new PluginFixtureBuilder("medit-compare-container-text")
            .WithPlugin(Plugin.Name, mod =>
            {
                placed = new PlacedObject(mod) { EditorID = "Placed", Scale = 1f };
                room = new Cell(mod) { EditorID = "Room" };
                room.Temporary.Add(placed);
                mod.AddInteriorCells(room);
            }, origin: Plugin.Origin)
            .BuildScattered()
            .CompiledPlugin();
        (_room, _placed) = (room.Require(), placed.Require());
        _loggerFactory = LoggerFactory.Create(b => b.AddProvider(new CollectingLoggerProvider(_log)));
        _index = Indexes.Reconciled(_fixture, loggerFactory: _loggerFactory);
    }

    public void Dispose()
    {
        _index.Dispose();
        _loggerFactory.Dispose();
        _fixture.Dispose();
    }

    private static string TextOf(IMajorRecordGetter record) => RecordTextCodec.SerializeToText(record, GameRelease.Fallout4);

    private string RoomDocument =>
        _index.Queries.GetCopyDocument(Plugin, _room.FormKey.ToString()).Value()?.Location
            ?? throw new InvalidOperationException("Expected the room's document in the tree.");

    private CompareOverride ColumnReadFrom(IMajorRecordGetter record, string text) =>
        (_index.Queries.GetCompare(record.FormKey.ToString(), new CopyText(Plugin, text)).Value()
            ?? throw new InvalidOperationException("Expected the record to compare.")).Overrides.Single();

    private void AnotherRoomCarryingThePlacedObject()
    {
        var otherRoom = new Cell(new FormKey(_room.FormKey.ModKey, 0xA00), Fallout4Release.Fallout4) { EditorID = "OtherRoom" };
        otherRoom.Temporary.Add(_placed);
        var block = Path.GetDirectoryName(Path.GetDirectoryName(RoomDocument)).Require();
        var otherDocument = PluginSourceRoot.ContainerDocument(Path.Combine(block, PluginSourceRoot.Leaf(otherRoom)));
        Directory.CreateDirectory(Path.GetDirectoryName(otherDocument).Require());
        File.WriteAllText(otherDocument, TextOf(otherRoom));
    }

    [Fact]
    public void ARecordsColumn_IsReadFromItsOwnText()
    {
        _room.EditorID = "EditedRoom";

        var column = ColumnReadFrom(_room, TextOf(_room));

        Assert.Equal(("EditedRoom", null), (column.EditorId, column.ParseDiagnosis));
    }

    [Fact]
    public void AChildsColumn_IsReadFromItsContainersText()
    {
        _placed.EditorID = "Edited";
        _placed.Scale = 2.5f;

        var compare = _index.Queries.GetCompare(_placed.FormKey.ToString(), new CopyText(Plugin, TextOf(_room))).Value()
            ?? throw new InvalidOperationException("Expected the child to compare.");

        Assert.Equal(("Edited", null), (compare.Overrides.Single().EditorId, compare.Overrides.Single().ParseDiagnosis));
        Assert.Equal("2.5", compare.Diffs.Single(d => d.FieldName == "Scale").Values["Tree.esp|TreeMod"]?.ToString());
    }

    [Fact]
    public void AChildNoDocumentInTheTreeCarries_IsAColumnSayingSo_NotItsContainerReadAsIt()
    {
        File.Delete(RoomDocument);

        var column = ColumnReadFrom(_placed, TextOf(_room));

        Assert.Equal(
            (_placed.FormKey.ToString(), (string?)null, $"No document in Tree.esp's source tree carries {_placed.FormKey}."),
            (column.FormKey, column.EditorId, column.ParseDiagnosis));
    }

    [Fact]
    public void AChildTheTreeRefusesToRead_IsAColumnWithTheRefusal_NamedOnTheOutputWithItsCause()
    {
        AnotherRoomCarryingThePlacedObject();
        lock (_log) _log.Clear();

        var column = ColumnReadFrom(_placed, TextOf(_room));

        Assert.Contains("OtherRoom - 000A00_Tree.esp", column.ParseDiagnosis, StringComparison.Ordinal);
        LogEntry warning;
        lock (_log) warning = Assert.Single(_log, e => e.Level == LogLevel.Warning);
        Assert.Contains(_placed.FormKey.ToString(), warning.Message, StringComparison.Ordinal);
        Assert.Contains(column.ParseDiagnosis.Require(), warning.Message, StringComparison.Ordinal);
    }
}

public sealed class CompareFromTextTests : IDisposable
{
    private static readonly PluginAddress BasePlugin = new("Base.esm", PluginOrigin.DataDirectory);
    private static readonly PluginAddress ModPlugin = new("Mod.esp", PluginOrigin.DataDirectory);
    private static readonly PluginAddress GapPlugin = new("Gap.esp", PluginOrigin.DataDirectory);
    private static readonly PluginAddress InactivePlugin = new("Off.esp", PluginOrigin.DataDirectory);
    private static readonly ModKey Base = ModKey.FromFileName(BasePlugin.Name);
    private static readonly FormKey Chest = new(Base, 0x800);

    private static readonly Container OtherChest = new(new FormKey(ModKey.FromFileName(ModPlugin.Name), 0x800), Fallout4Release.Fallout4)
    {
        EditorID = "Other",
        Name = "Other",
        Items = [Entry(new FormKey(Base, 0x901))],
    };

    private readonly PluginFixtureData _fixture;
    private readonly OpenedIndex _index;

    public CompareFromTextTests()
    {
        _fixture = new PluginFixtureBuilder("medit-compare-from-text")
            .WithPlugin(BasePlugin.Name, mod => mod.Containers.Add(ChestCopy()))
            .WithPlugin(GapPlugin.Name)
            .WithPlugin(ModPlugin.Name, mod => mod.Containers.Add(ChestCopy()))
            .Build();
        _index = Indexes.Reconciled(_fixture);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static Container ChestCopy() =>
        new(Chest, Fallout4Release.Fallout4) { EditorID = "Chest", Name = "Chest", Items = [Entry(new FormKey(Base, 0x900))] };

    private static ContainerEntry Entry(FormKey item) =>
        new() { Item = new ContainerItem { Item = new FormLink<IItemGetter>(item), Count = 1 } };

    private static string OtherChestText => RecordTextCodec.SerializeToText(OtherChest, GameRelease.Fallout4);

    private CompareResult Compare(PluginAddress plugin, string text) =>
        _index.Queries.GetCompare(Chest.ToString(), new CopyText(plugin, text)).Value()
        ?? throw new InvalidOperationException("Expected the record to compare.");

    private static PluginAddress AddressOf(CompareOverride column) => new(column.Plugin, column.Origin);

    private static IEnumerable<FieldDiff> Flatten(IEnumerable<FieldDiff> diffs) =>
        diffs.SelectMany(d => new[] { d }.Concat(Flatten(d.Children ?? [])));

    private static IEnumerable<(string Field, string Winner, string States)> StatesOf(IEnumerable<FieldDiff> diffs) =>
        Flatten(diffs).Select(d => (d.FieldName, d.WinnerColumn, string.Join(",", d.CellStates.OrderBy(c => c.Key).Select(c => $"{c.Key}={c.Value}"))));

    [Fact]
    public void ThePluginsColumnReadsTheText_AndTheConflictStatesFollowIt()
    {
        var compare = Compare(ModPlugin, OtherChestText);

        Assert.Equal([BasePlugin, ModPlugin], compare.Overrides.Select(AddressOf));
        Assert.NotEqual(ConflictAll.NoConflict, compare.ConflictAll);
        var items = compare.Diffs.Single(d => d.FieldName == "Items");
        Assert.NotEqual(items.Values[BasePlugin.Name]?.ToString(), items.Values[ModPlugin.Name]?.ToString());
    }

    [Fact]
    public void ACopyWhosePluginIsNotActive_IsAColumnOutsideTheComparison_TheActiveCopiesClassifyAsWithoutIt()
    {
        var without = _index.Queries.GetCompare(Chest.ToString()).Value() ?? throw new InvalidOperationException("Expected the record to compare.");

        var compare = Compare(InactivePlugin, OtherChestText);

        Assert.Equal([BasePlugin, ModPlugin, InactivePlugin], compare.Overrides.Select(AddressOf));
        var items = compare.Diffs.Single(d => d.FieldName == "Items");
        var ownElement = Assert.Single(items.Children ?? [], r => r.Values[InactivePlugin.Name] is not null);
        Assert.Null(ownElement.Values[BasePlugin.Name]);
        Assert.Contains("000901", ownElement.Values[InactivePlugin.Name]?.ToString(), StringComparison.Ordinal);
        Assert.All(Flatten(compare.Diffs), d => Assert.DoesNotContain(InactivePlugin.Name, d.CellStates.Keys));
        Assert.Null(compare.Overrides[^1].ConflictThis);
        Assert.Equal(without.ConflictAll, compare.ConflictAll);
        Assert.Equal(
            without.Overrides.Select(o => o.ConflictThis), compare.Overrides.Take(2).Select(o => o.ConflictThis));
        Assert.Equal(StatesOf(without.Diffs).Where(r => r.States != ""), StatesOf(compare.Diffs).Where(r => r.States != ""));
    }

    [Fact]
    public void AnOverriddenCopy_IsAColumnJustBeforeThePluginThatOverridesIt_OutsideTheComparison()
    {
        var overridden = new PluginAddress(ModPlugin.Name, "OtherMod");
        var without = _index.Queries.GetCompare(Chest.ToString()).Value() ?? throw new InvalidOperationException("Expected the record to compare.");

        var compare = Compare(overridden, OtherChestText);

        Assert.Equal([BasePlugin, overridden, ModPlugin], compare.Overrides.Select(AddressOf));
        Assert.Null(compare.Overrides[1].ConflictThis);
        Assert.Equal(without.ConflictAll, compare.ConflictAll);
        Assert.All(Flatten(compare.Diffs), d => Assert.DoesNotContain(overridden.Origin, d.WinnerColumn, StringComparison.Ordinal));
        Assert.All(Flatten(compare.Diffs), d => Assert.DoesNotContain(d.CellStates.Keys, key => key.Contains(overridden.Origin, StringComparison.Ordinal)));
    }

    [Fact]
    public void AnOverriddenCopy_HasNoLoadIndex_ThePluginThatOverridesItKeepsItsOwn()
    {
        var compare = Compare(new PluginAddress(ModPlugin.Name, "OtherMod"), OtherChestText);

        Assert.Equal(["00", null, "02"], compare.Overrides.Select(o => o.LoadIndex));
    }

    [Fact]
    public void AnOverriddenCopy_WhoseOverriderHoldsNoCopy_IsAColumnWhereTheOverriderWouldBe()
    {
        var overridden = new PluginAddress(GapPlugin.Name, "OtherMod");

        var compare = Compare(overridden, OtherChestText);

        Assert.Equal([BasePlugin, overridden, ModPlugin], compare.Overrides.Select(AddressOf));
    }

    [Fact]
    public void ACopyWhosePluginIsNotActive_HasNoLoadIndex_TheActiveColumnsKeepTheirs()
    {
        var compare = Compare(InactivePlugin, OtherChestText);

        Assert.Equal(["00", "02"], compare.Overrides.Take(2).Select(o => o.LoadIndex));
        Assert.Null(compare.Overrides[^1].LoadIndex);
    }

    [Fact]
    public void ACopyComparedAlone_IsItsOwnColumnOnly_WithNoConflictState()
    {
        var compare = _index.Queries.GetCompare(Chest.ToString(), new CopyText(InactivePlugin, OtherChestText, Alone: true)).Value()
            ?? throw new InvalidOperationException("Expected the record to compare.");

        Assert.Equal([InactivePlugin], compare.Overrides.Select(AddressOf));
        Assert.Null(compare.Overrides[0].ConflictThis);
        Assert.Equal(ConflictAll.NoConflict, compare.ConflictAll);
        Assert.All(Flatten(compare.Diffs), d => Assert.Empty(d.CellStates));
        Assert.Contains("000901", compare.Diffs.Single(d => d.FieldName == "Items").Children?.Single().Values[InactivePlugin.Name]?.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void TextThatIsNoRecordDocument_IsAColumnThatCouldNotBeParsed_InTheReadersWords()
    {
        var compare = Compare(ModPlugin, "{ not json");

        var column = compare.Overrides.Single(o => AddressOf(o) == ModPlugin);
        Assert.StartsWith("'n' is an invalid start of a property name.", column.ParseDiagnosis, StringComparison.Ordinal);
        Assert.All(compare.Overrides.Where(o => o != column), o => Assert.Null(o.ParseDiagnosis));
    }

    [Fact]
    public void ATextForAFormKeyNoPluginIndexes_HasNoComparison()
    {
        Assert.Null(_index.Queries.GetCompare("00DEAD:Nowhere.esp", new CopyText(ModPlugin, "{}")).Value());
    }
}

public sealed class CompareGoldenTests(CompareGoldenFixture fixture) : IClassFixture<CompareGoldenFixture>
{
    private OpenedIndex Index => fixture.Index;

    private CompareResult Compare(FormKey formKey) => Index.Queries.GetCompare(formKey.ToString()).Value().Require();

    private static object PluginWithoutItsPerRunTempPath(PluginResponse p) => new
    {
        p.Name,
        p.LoadOrderIndex,
        p.IsLight,
        p.IsMaster,
        p.Masters,
        p.IsImmutable,
        p.Origin,
        p.InLoadOrder,
        p.HasMatchingRecords,
    };

    private static object Project(CompareResult compare) => new
    {
        compare.ConflictAll,
        Overrides = compare.Overrides.Select(o => new
        {
            o.FormKey,
            o.Plugin,
            o.Origin,
            o.LoadIndex,
            o.IsWinner,
            o.EditorId,
            o.RecordType,
            o.ConflictThis,
            o.IsPartialForm,
            Fields = o.Fields.ToDictionary(f => f.Metadata.Name, f => f.Value),
        }).ToList(),
        Diffs = compare.Diffs.Where(DiffersSomewhere).ToList(),
        DiffFieldCount = compare.Diffs.Count,
    };

    private static bool DiffersSomewhere(FieldDiff diff) =>
        diff.CellStates.Values.Any(state => state is not (ConflictThis.OnlyOne or ConflictThis.IdenticalToMaster or ConflictThis.Master));

    [Fact]
    public void AComparisonAcrossThreePlugins_MatchesItsGolden()
    {
        var captured = new Dictionary<string, object?>
        {
            ["conflicted-npc"] = Project(Compare(CompareGoldenFixture.ConflictedNpc)),
            ["unchanged-weapon"] = Project(Compare(CompareGoldenFixture.UnchangedWeapon)),
            ["sole-npc"] = Project(Compare(CompareGoldenFixture.SoleNpc)),
            ["injected-npc"] = Project(Compare(CompareGoldenFixture.InjectedNpc)),
            ["conflicted-conditions"] = Project(Compare(CompareGoldenFixture.ConflictedRecipe)),
        };

        Golden.Verify("compare-three-plugins", captured);
    }

    [Fact]
    public void WinnerAndListings_MatchGolden()
    {
        var perPluginTypes = new[] { "Base.esm", "Mid.esp", "Top.esp" }.ToDictionary(
            name => name,
            name => Index.Queries.GetPluginRecordTypes(new PluginAddress(name, PluginOrigin.DataDirectory)).Value());

        var winningRecords = new[]
        {
            CompareGoldenFixture.ConflictedNpc, CompareGoldenFixture.UnchangedWeapon, CompareGoldenFixture.SoleNpc,
            CompareGoldenFixture.InjectedNpc, CompareGoldenFixture.ConflictedRecipe,
        }.ToDictionary(
            fk => fk.ToString(),
            fk =>
            {
                var d = Index.Queries.GetWinner(fk.ToString()).Value().Require();
                return new { d.Plugin, d.Origin, d.IsWinner, d.EditorId, d.RecordType };
            });

        var captured = new
        {
            Plugins = Index.Queries.GetPlugins().Value().Select(PluginWithoutItsPerRunTempPath).ToList(),
            PerPluginTypes = perPluginTypes,
            WinningRecords = winningRecords,
            AllNpcs = Index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 50, offset: 0).Value().Items
                .OrderBy(r => r.FormKey, StringComparer.Ordinal).ThenBy(r => r.Plugin, StringComparer.Ordinal).ToList(),
            References = Index.Queries.GetReferencesInActiveOrCompiledPlugins(new FormKey(ModKey.FromFileName("Base.esm"), 0x900).ToString()).Value()
                .OrderBy(r => r.FormKey, StringComparer.Ordinal).ToList(),
        };

        Golden.Verify("compare-load-order-listings", captured);
    }
}

public sealed class CompareRecordsTests : IDisposable
{
    private static readonly PluginAddress BasePlugin = new("Base.esm", PluginOrigin.DataDirectory);
    private static readonly PluginAddress ModPlugin = new("Mod.esp", PluginOrigin.DataDirectory);
    private static readonly PluginAddress InactivePlugin = new("Off.esp", PluginOrigin.DataDirectory);

    private readonly PluginFixtureData _fixture;
    private readonly OpenedIndex _index;
    private readonly Container _chest;
    private readonly Container _otherChest;
    private readonly Weapon _sword;
    private readonly Weapon _dagger;

    public CompareRecordsTests()
    {
        Container? chest = null;
        Container? otherChest = null;
        Weapon? sword = null;
        Weapon? dagger = null;
        _fixture = new PluginFixtureBuilder("medit-compare-records")
            .WithPlugin(BasePlugin.Name, mod =>
            {
                chest = new Container(mod) { EditorID = "Chest", Name = "Chest", Items = [Entry(new FormKey(mod.ModKey, 0x900))] };
                mod.Containers.Add(chest);
            })
            .WithPlugin(ModPlugin.Name, mod =>
            {
                otherChest = new Container(mod) { EditorID = "Other", Name = "Other", FormVersion = 121, Items = [Entry(new FormKey(ModKey.FromFileName(BasePlugin.Name), 0x901))] };
                sword = new Weapon(mod) { EditorID = "Sword", Name = "Sword" };
                mod.Containers.Add(otherChest);
                mod.Weapons.Add(sword);
            })
            .WithPlugin(InactivePlugin.Name, mod =>
            {
                dagger = new Weapon(mod) { EditorID = "Dagger", Name = "Dagger" };
                mod.Weapons.Add(dagger);
            }, enabled: false)
            .Build();
        _index = Indexes.Reconciled(_fixture);
        (_chest, _otherChest, _sword, _dagger) = (chest.Require(), otherChest.Require(), sword.Require(), dagger.Require());
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static ContainerEntry Entry(FormKey item) =>
        new() { Item = new ContainerItem { Item = new FormLink<IItemGetter>(item), Count = 1 } };

    private static RecordCopy Copy(IMajorRecordGetter record, PluginAddress plugin, string? text = null) =>
        new(record.FormKey.ToString(), plugin, text);

    private CompareResult Compare(params RecordCopy[] copies) =>
        _index.Queries.GetCompareRecords(copies).Compared();

    private static string Column(CompareResult compare, int index) =>
        compare.Overrides[index].Column ?? throw new InvalidOperationException("Expected the column to be named.");

    private static FieldDiff Row(CompareResult compare, string field) => compare.Diffs.Single(d => d.FieldName == field);

    private static IEnumerable<FieldDiff> Flatten(IEnumerable<FieldDiff> diffs) =>
        diffs.SelectMany(d => new[] { d }.Concat(Flatten(d.Children ?? [])));

    [Fact]
    public void EachCopyIsAColumn_InTheOrderGiven()
    {
        var compare = Compare(Copy(_otherChest, ModPlugin), Copy(_chest, BasePlugin));

        Assert.Equal([ModPlugin, BasePlugin], compare.Overrides.Select(o => new PluginAddress(o.Plugin, o.Origin)));
        Assert.Equal([_otherChest.FormKey.ToString(), _chest.FormKey.ToString()], compare.Overrides.Select(o => o.FormKey));
    }

    [Fact]
    public void TwoCopiesFromOnePlugin_AreTwoColumns_EachCarryingItsOwnCells()
    {
        var compare = Compare(Copy(_otherChest, ModPlugin), Copy(_sword, ModPlugin));

        Assert.Equal(2, compare.Overrides.Select(o => o.Column).Distinct().Count());
        var items = compare.Diffs.Single(d => d.FieldName == "Items");
        Assert.NotNull(items.Values[Column(compare, 0)]);
        Assert.Null(items.Values[Column(compare, 1)]);
    }

    [Fact]
    public void TheSameCopyTwice_IsTwoColumns()
    {
        var compare = Compare(Copy(_chest, BasePlugin), Copy(_chest, BasePlugin));

        Assert.Equal(2, compare.Overrides.Select(o => o.Column).Distinct().Count());
    }

    [Fact]
    public void RecordsOfDifferentTypes_HaveARowForEveryFieldAnyColumnHolds_EmptyWhereTheColumnLacksIt()
    {
        var compare = Compare(Copy(_sword, ModPlugin), Copy(_chest, BasePlugin));

        var rows = compare.Diffs.ToDictionary(d => d.FieldName);
        Assert.Equal(["EditorID", "FormKey", "FormVersion", "Items", "MajorRecordFlagsRaw", "Name", "Version2", "VersionControl"], rows.Keys.Order());
        Assert.Null(rows["Items"].Values[Column(compare, 0)]);
        Assert.NotNull(rows["Items"].Values[Column(compare, 1)]);
        Assert.NotNull(rows["Name"].Values[Column(compare, 0)]);
        Assert.NotNull(rows["Name"].Values[Column(compare, 1)]);
    }

    [Fact]
    public void CopiesThatDiffer_TakeNoCellState_AndNoCopyState()
    {
        var compare = Compare(Copy(_chest, BasePlugin), Copy(_otherChest, ModPlugin));

        Assert.All(compare.Overrides, o => Assert.Null(o.ConflictThis));
        Assert.All(Flatten(compare.Diffs), d => Assert.Empty(d.CellStates));
    }

    [Fact]
    public void ARowWhereTheCopiesAgree_IsNoConflict_AndWhereTheyDiffer_IsConflictBenign()
    {
        var compare = Compare(Copy(_chest, BasePlugin), Copy(_chest, BasePlugin), Copy(_otherChest, ModPlugin));

        var rows = compare.Diffs.ToDictionary(d => d.FieldName);
        Assert.Equal(ConflictAll.NoConflict, rows["FormVersion"].ConflictAll);
        Assert.Equal(ConflictAll.ConflictBenign, rows["EditorID"].ConflictAll);
        Assert.Equal(ConflictAll.ConflictBenign, rows["Items"].ConflictAll);
        Assert.Equal(ConflictAll.ConflictBenign, compare.ConflictAll);
    }

    [Fact]
    public void ACellIsMasterInTheFocusedColumn_OverrideWhereItsValueIsTheSame_AndConflictLosesWhereItDiffers()
    {
        var compare = Compare(Copy(_chest, BasePlugin), Copy(_chest, BasePlugin), Copy(_otherChest, ModPlugin));
        var (first, second, third) = (Column(compare, 0), Column(compare, 1), Column(compare, 2));

        var byFocus = Row(compare, "EditorID").CellStatesByFocus.Require();

        Assert.Equal(
            new Dictionary<string, ConflictThis> { [first] = ConflictThis.Master, [second] = ConflictThis.Override, [third] = ConflictThis.ConflictLoses },
            byFocus[first]);
        Assert.Equal(
            new Dictionary<string, ConflictThis> { [first] = ConflictThis.ConflictLoses, [second] = ConflictThis.ConflictLoses, [third] = ConflictThis.Master },
            byFocus[third]);
    }

    [Fact]
    public void AnAbsentValueIsAnEmptyKey_OverrideAgainstAbsent_ConflictLosesAgainstAPresentValue()
    {
        var compare = Compare(Copy(_chest, BasePlugin), Copy(_sword, ModPlugin), Copy(_sword, ModPlugin));
        var (chest, sword, otherSword) = (Column(compare, 0), Column(compare, 1), Column(compare, 2));

        var focusedOnSword = Row(compare, "Items").CellStatesByFocus.Require()[sword];

        Assert.Equal(ConflictThis.ConflictLoses, focusedOnSword[chest]);
        Assert.Equal(ConflictThis.Override, focusedOnSword[otherSword]);
    }

    [Theory]
    [InlineData(0, 1, 2)]
    [InlineData(2, 0, 1)]
    [InlineData(1, 2, 0)]
    public void AnAbsentValueIsOverrideAgainstEveryValueTheCodecOmits_WhateverTheColumnOrder(int absent, int zero, int zeroPointZero)
    {
        var text = RecordTextCodec.SerializeToText(_chest, GameRelease.Fallout4);
        string? SpelledAs(string? spelling) => spelling is null ? text : text.Replace("\"EditorID\": \"Chest\",", $"\"EditorID\": \"Chest\", \"Version2\": {spelling},");
        var spellings = new string?[3];
        (spellings[absent], spellings[zero], spellings[zeroPointZero]) = (null, "0", "0.0");

        var compare = Compare([.. spellings.Select(spelling => Copy(_chest, BasePlugin, SpelledAs(spelling)))]);

        var byFocus = Row(compare, "Version2").CellStatesByFocus.Require();
        Assert.Equal(ConflictThis.Override, byFocus[Column(compare, zeroPointZero)][Column(compare, absent)]);
        Assert.Equal(ConflictThis.Override, byFocus[Column(compare, zero)][Column(compare, absent)]);
        Assert.Equal(ConflictThis.ConflictLoses, byFocus[Column(compare, zero)][Column(compare, zeroPointZero)]);
    }

    [Fact]
    public void AFieldTheGameIgnoresStillTakesStatesInACompare_ForXEditsPaintRecoloursEveryCell()
    {
        var compare = Compare(Copy(_chest, BasePlugin), Copy(_chest, BasePlugin));

        var byFocus = Row(compare, "FormVersion").CellStatesByFocus.Require();

        Assert.Equal(ConflictThis.Override, byFocus[Column(compare, 0)][Column(compare, 1)]);
    }

    [Fact]
    public void AFieldTheGameIgnores_IsNoConflict_ThoughTheCopiesDiffer()
    {
        var compare = Compare(Copy(_chest, BasePlugin), Copy(_otherChest, ModPlugin));

        Assert.Equal(ConflictAll.NoConflict, Row(compare, "FormVersion").ConflictAll);
    }

    [Fact]
    public void ACopyWithText_IsAColumnReadFromIt_EvenWhenItsPluginIsNotActive()
    {
        var edited = RecordTextCodec.SerializeToText(_otherChest, GameRelease.Fallout4);

        var compare = Compare(Copy(_chest, InactivePlugin, edited), Copy(_chest, BasePlugin));

        Assert.Equal([InactivePlugin.Name, BasePlugin.Name], compare.Overrides.Select(o => o.Plugin));
        var items = compare.Diffs.Single(d => d.FieldName == "Items");
        Assert.NotEqual(items.Values[Column(compare, 0)]?.ToString(), items.Values[Column(compare, 1)]?.ToString());
    }

    [Fact]
    public void CopiesNoPluginHolds_AndNoTextGives_AreAnsweredWithNothingCompared_NamingEachOne()
    {
        var sword = Copy(_sword, BasePlugin);
        var chestInMod = Copy(_chest, ModPlugin);
        var answer = _index.Queries.GetCompareRecords([Copy(_chest, BasePlugin), sword, chestInMod]).Value();

        Assert.Equal([sword, chestInMod], answer.Missing.Select(m => new RecordCopy(m.FormKey, m.Plugin)));
    }

    [Fact]
    public void ARecordNoPluginHolds_IsNamedGone_ApartFromACopyMissingOnlyFromItsPlugin()
    {
        var nowhere = new RecordCopy("00DEAD:Nowhere.esp", ModPlugin);
        var swordInBase = Copy(_sword, BasePlugin);

        var answer = _index.Queries.GetCompareRecords([Copy(_chest, BasePlugin), swordInBase, nowhere]).Value();

        Assert.Equal(
            [(nowhere.FormKey, CopyMissingReason.RecordGone), (swordInBase.FormKey, CopyMissingReason.NotInPlugin)],
            answer.Missing
                .OrderBy(m => m.Reason == CopyMissingReason.NotInPlugin).Select(m => (m.FormKey, m.Reason)));
    }

    [Fact]
    public void ARecordOnlyADisabledPluginHolds_IsNotGone()
    {
        var answer = _index.Queries.GetCompareRecords([Copy(_dagger, BasePlugin)]).Value();

        Assert.Equal(CopyMissingReason.NotInPlugin, Assert.Single(answer.Missing).Reason);
    }

    [Fact]
    public void TheRecordTypeNameIsTheFirstCopys()
    {
        Assert.Equal("Weapon", Compare(Copy(_sword, ModPlugin), Copy(_chest, BasePlugin)).RecordTypeName);
    }
}

public partial class CompoundPluginIdentityTests
{
    private readonly LoadOrderHolder _holder = new();

    private OpenedIndex WithWinner(OpenedIndex index, ScatteredFixtureData fixture, PluginAddress winner) =>
        index.WithWinner(_holder, fixture.DataFolder, fixture.Plugins, winner.Origin);

    private static readonly PluginAddress ModA = new("Shared.esp", "ModA");
    private static readonly PluginAddress ModB = new("Shared.esp", "ModB");
    private static readonly PluginAddress ModC = new("Shared.esp", "ModC");

    private static ScatteredFixtureData SharedFilenameFixtureWhereDeterministicFormIdAssignmentGivesBothModsTheSameNpcFormKey(string prefix, out FormKey npcKey, bool modBEnabled = true, int modBLine = 1)
    {
        FormKey key = default;
        var fixture = new PluginFixtureBuilder(prefix)
            .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("FromModB"), origin: "ModB", enabled: modBEnabled)
            .WithPlugin("Shared.esp", mod => key = mod.Npcs.AddNew("FromModA").FormKey, origin: "ModA")
            .BuildScattered();
        npcKey = key;
        fixture.Plugins = [.. fixture.Plugins.Select(p => p.Origin == "ModB" ? p with { Line = modBLine } : p)];
        return fixture;
    }

    [Fact]
    public void TwoOrigins_SameFilenameSameFormKey_IndexBothWithoutCollidingOnDelete()
    {
        using var fixture = SharedFilenameFixtureWhereDeterministicFormIdAssignmentGivesBothModsTheSameNpcFormKey("identity-both", out var npcKey);
        using var index = Indexes.Open(_holder);

        string? EditorIdWhileWinning(PluginAddress winner) =>
            Assert.Single(WithWinner(index, fixture, winner).StackOf(npcKey.ToString())).EditorId;

        Assert.Equal("FromModA", EditorIdWhileWinning(ModA));
        Assert.Equal("FromModB", EditorIdWhileWinning(ModB));
    }

    [Fact]
    public void TwoOrigins_SameFilenameSameFormKey_ARecordReadOfOneOrigin_IsThatOriginsCopy()
    {
        using var fixture = SharedFilenameFixtureWhereDeterministicFormIdAssignmentGivesBothModsTheSameNpcFormKey("identity-get", out var npcKey);
        using var index = Indexes.Reconciled(fixture);

        var record = index.DocumentOf(npcKey.ToString(), ModA);

        Assert.Equal("FromModA", record.EditorId);
        Assert.Equal("ModA", record.Origin);
    }

    [Fact]
    public void TwoOrigins_SameFilenameSameFormKey_NonParticipatingOriginNeverWinsViaOtherOriginsParticipation()
    {
        const int modBLineLaterThanModAWhereAFilenameOnlyJoinWouldPickIt = 5;
        using var fixture = SharedFilenameFixtureWhereDeterministicFormIdAssignmentGivesBothModsTheSameNpcFormKey(
            "identity-winner", out var npcKey, modBEnabled: false, modBLine: modBLineLaterThanModAWhereAFilenameOnlyJoinWouldPickIt);
        using var index = Indexes.Reconciled(fixture);

        var only = Assert.Single(index.StackOf(npcKey.ToString()));

        Assert.Equal("FromModA", only.EditorId);
        Assert.True(only.IsWinner);
    }

    private static void PopulateStructuralInTheSameBuildOrderSoCorrespondingRecordsLandOnIdenticalFormKeys(Fallout4Mod mod, string suffix, out FormKey worldspaceKey, out FormKey cellKey, out FormKey placedKey, out FormKey npcKey, out FormKey raceKey)
    {
        var wrld = mod.Worldspaces.AddNew($"World{suffix}");
        var cell = new Cell(mod) { EditorID = $"Cell{suffix}", Grid = new CellGrid { Point = new P2Int(0, 0) } };
        var placed = new PlacedObject(mod) { EditorID = $"Placed{suffix}", Position = new P3Float(1f, 2f, 3f) };
        cell.Persistent.Add(placed);
        var sub = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
        sub.Items.Add(cell);
        var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
        block.Items.Add(sub);
        wrld.SubCells.Add(block);

        var race = mod.Races.AddNew($"Race{suffix}");
        var npc = mod.Npcs.AddNew($"Npc{suffix}");
        npc.Race.SetTo(race.FormKey);

        (worldspaceKey, cellKey, placedKey, npcKey, raceKey) = (wrld.FormKey, cell.FormKey, placed.FormKey, npc.FormKey, race.FormKey);
    }

    private static ScatteredFixtureData StructuralFixture(
        string prefix, out FormKey worldspaceKey, out FormKey cellKey, out FormKey placedKey, out FormKey raceKey)
    {
        FormKey worldspaceA = default, cellA = default, placedA = default, npcA = default, raceA = default;
        FormKey worldspaceB = default, cellB = default, placedB = default, npcB = default, raceB = default;
        var fixture = new PluginFixtureBuilder(prefix)
            .WithPlugin("Shared.esp", mod => PopulateStructuralInTheSameBuildOrderSoCorrespondingRecordsLandOnIdenticalFormKeys(mod, "A", out worldspaceA, out cellA, out placedA, out npcA, out raceA), origin: "ModA")
            .WithPlugin("Shared.esp", mod => PopulateStructuralInTheSameBuildOrderSoCorrespondingRecordsLandOnIdenticalFormKeys(mod, "B", out worldspaceB, out cellB, out placedB, out npcB, out raceB), origin: "ModB")
            .BuildScattered();

        Assert.Equal(worldspaceA, worldspaceB);
        Assert.Equal(cellA, cellB);
        Assert.Equal(placedA, placedB);
        Assert.Equal(npcA, npcB);
        Assert.Equal(raceA, raceB);
        (worldspaceKey, cellKey, placedKey, raceKey) = (worldspaceA, cellA, placedA, raceA);
        return fixture;
    }
}

public partial class ConditionReferenceTests
{
    [Fact]
    public void AnIdleMemberIsNotFlaggedAsABrokenLink()
    {
        FormKey cobj = default;
        using var fixture = new PluginFixtureBuilder("cond-refs-checkerror")
            .WithPlugin("CondCheck.esp", mod =>
            {
                var data = new FunctionConditionData
                {
                    Function = Condition.Function.IsSneaking,
                    RunOnType = Condition.RunOnType.Subject,
                };
                var recipe = mod.ConstructibleObjects.AddNew("CheckRecipe");
                cobj = recipe.FormKey;
                recipe.Conditions.Add(new ConditionFloat { ComparisonValue = 1f, Data = data });
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var document = index.DocumentOf(cobj.ToString(), new PluginAddress("CondCheck.esp", PluginOrigin.DataDirectory));
        var conditions = document.Fields.Single(f => f.Metadata.Name == "Conditions");

        Assert.Null(conditions.CheckError);
    }
}

public class ConflictByCompareTests
{
    private static readonly FormKey GoodRecord = ComparedCopies.InMaster(0x900);
    private static readonly FormKey Dangling = ComparedCopies.InMaster(0xEEE);

    private static Action<Keyword> Notes(string? notes, string? displayName = null) =>
        keyword =>
        {
            keyword.Notes = notes;
            keyword.DisplayName = displayName;
        };

    private static Action<Npc> Weight(float thin, float muscular) =>
        npc => npc.Weight = new NpcWeight { Thin = thin, Muscular = muscular };

    private static Action<FormList> Items(params FormKey[] items) =>
        list => list.Items.AddRange(items.Select(item => new FormLink<IFallout4MajorRecordGetter>(item)));

    private static FormKey Link(uint id) => ComparedCopies.InMaster(id);

    private static FieldDiff Row(CompareResult result, string field) => result.Diffs.Single(d => d.FieldName == field);

    private static IReadOnlyList<FieldDiff> RequireChildren(FieldDiff diff) =>
        diff.Children ?? throw new InvalidOperationException($"Expected '{diff.FieldName}' to have children.");

    private static IReadOnlyDictionary<string, FormKeyResolution> RequireResolutions(FieldDiff diff) =>
        diff.Resolutions ?? throw new InvalidOperationException($"Expected '{diff.FieldName}' to have resolutions.");

    private static IReadOnlyDictionary<string, string> RequireCheckErrors(FieldDiff diff) =>
        diff.CheckErrors ?? throw new InvalidOperationException($"Expected '{diff.FieldName}' to have check errors.");

    private static string? Text(object? value) => value is JsonElement element ? element.ToString() : null;

    [Theory]
    [InlineData("XpValueOffset", "0", ConflictThis.IdenticalToMaster)]
    [InlineData("XpValueOffset", "5", ConflictThis.Override)]
    [InlineData("NoSlowApproach", "false", ConflictThis.IdenticalToMaster)]
    [InlineData("NoSlowApproach", "true", ConflictThis.Override)]
    [InlineData("Flags", "[]", ConflictThis.IdenticalToMaster)]
    [InlineData("Flags", "[\"Essential\"]", ConflictThis.Override)]
    [InlineData("Race", "\"Null\"", ConflictThis.IdenticalToMaster)]
    [InlineData("Race", "\"000900:A.esp\"", ConflictThis.Override)]
    [InlineData("ObjectBounds", "{}", ConflictThis.IdenticalToMaster)]
    public void AbsentAgainstAnExplicitValue_IsAConflictOnlyWhenTheValueIsNotTheDefault_ForTheCodecOmitsAMemberEqualToItsDefault(
        string member, string json, ConflictThis overridesState)
    {
        var result = ComparedCopies.Spelled<Npc>("B.esp", document => document[member] = JsonNode.Parse(json), _ => { }, _ => { });

        Assert.Equal(overridesState, Row(result, member).CellStates["B.esp"]);
    }

    [Fact]
    public void ACompareOfOneRecordsCopies_CarriesNoStatesByFocus()
    {
        var result = ComparedCopies.Of(Notes("SomeNotes"));

        Assert.All(result.Diffs, d => Assert.Null(d.CellStatesByFocus));
    }

    [Fact]
    public void SinglePluginShowsEveryNonNullField()
    {
        var result = ComparedCopies.Of(Notes("SomeNotes", "SomeName"));

        Assert.Equal(ConflictAll.OnlyOne, result.ConflictAll);
        Assert.Equal(ConflictThis.OnlyOne, Assert.Single(result.Overrides).ConflictThis);
        Assert.Contains(result.Diffs, d => d.FieldName == "Notes");
        Assert.Contains(result.Diffs, d => d.FieldName == "DisplayName");
        Assert.DoesNotContain(result.Diffs, d => d.FieldName == "AttractionRule");

        var notes = Row(result, "Notes");
        Assert.Equal("SomeNotes", Text(notes.Values["A.esp"]));
        Assert.Equal("A.esp", notes.WinnerColumn);
    }

    [Theory]
    [InlineData("ModA", "Shared.esp|ModA", "ModB", "Shared.esp|ModB")]
    [InlineData(PluginOrigin.DataDirectory, "Shared.esp", "Data", "Shared.esp|Data")]
    [InlineData(LoadOrderEntry.OverwriteOrigin, "Shared.esp|overwrite/", "overwrite", "Shared.esp|overwrite")]
    public void TwoPluginsOfOneFilename_AreTwoColumns_EachHoldingItsOwnValue_WhereBarePluginKeysWouldCollide(
        string losingOrigin, string losingColumn, string winningOrigin, string winningColumn)
    {
        Keyword? losing = null;
        using var fixture = new PluginFixtureBuilder("medit-one-filename-two-columns")
            .WithPlugin("Shared.esp", mod => losing = SharedKeyword(mod, "FromLosing"), origin: losingOrigin)
            .WithPlugin("Shared.esp", mod => SharedKeyword(mod, "FromWinning"), origin: winningOrigin)
            .BuildScattered();
        using var index = Indexes.Reconciled(fixture);
        var losingCopy = losing ?? throw new InvalidOperationException("The losing plugin was not built.");
        var losingText = new CopyText(new PluginAddress("Shared.esp", losingOrigin), RecordTextCodec.SerializeToText(losingCopy, GameRelease.Fallout4));

        var result = index.Queries.GetCompare(losingCopy.FormKey.ToString(), losingText).Value()
            ?? throw new InvalidOperationException("Expected the record to compare.");

        var notes = Row(result, "Notes");
        Assert.Equal("FromLosing", Text(notes.Values[losingColumn]));
        Assert.Equal("FromWinning", Text(notes.Values[winningColumn]));
    }

    private static Keyword SharedKeyword(Fallout4Mod mod, string notes)
    {
        var keyword = new Keyword(new FormKey(mod.ModKey, 0x800), Fallout4Release.Fallout4) { Notes = notes };
        mod.Keywords.Add(keyword);
        return keyword;
    }

    private static string PluginStates(CompareResult result) =>
        string.Join(",", result.Overrides.Select(o => o.ConflictThis?.ToString() ?? "-"));

    private static string CellStates(FieldDiff row, int copies) =>
        string.Join(",", Enumerable.Range(0, copies).Select(place =>
            row.CellStates.TryGetValue(ComparedCopies.PluginAt(place), out var state) ? state.ToString() : "-"));

    [Theory]
    [InlineData(new[] { "Alice", "Alice" }, ConflictAll.NoConflict, "Master,IdenticalToMaster", "-,IdenticalToMaster")]
    [InlineData(new[] { "Alice", "Bob" }, ConflictAll.Override, "Master,Override", "-,Override")]
    [InlineData(new[] { "Alice", "Bob", "Charlie" }, ConflictAll.Conflict, "Master,ConflictLoses,ConflictWins", "-,ConflictLoses,ConflictWins")]
    [InlineData(new[] { "Alice", "Bob", "Alice", "Charlie" }, ConflictAll.Conflict, "Master,ConflictLoses,IdenticalToMaster,ConflictWins", "-,ConflictLoses,IdenticalToMaster,ConflictWins")]
    [InlineData(new[] { "Alice", "Bob", "Alice" }, ConflictAll.Conflict, "Master,ConflictLoses,IdenticalToMasterWinsConflict", "-,ConflictLoses,IdenticalToMasterWinsConflict")]
    [InlineData(new[] { "Alice", null, "Alice" }, ConflictAll.Conflict, "Master,ConflictLoses,IdenticalToMasterWinsConflict", "-,ConflictLoses,IdenticalToMasterWinsConflict")]
    [InlineData(new[] { "Alice", "Bob", null }, ConflictAll.Conflict, "Master,ConflictLoses,ConflictWins", "-,ConflictLoses,ConflictWins")]
    [InlineData(new[] { "Alice", "Bob", "Bob" }, ConflictAll.Override, "Master,Override,Override", "-,Override,Override")]
    [InlineData(new[] { "Alice", null, "Charlie" }, ConflictAll.Conflict, "Master,ConflictLoses,ConflictWins", "-,ConflictLoses,ConflictWins")]
    [InlineData(new string?[] { null, "Bob", "Charlie" }, ConflictAll.Conflict, "Master,ConflictLoses,ConflictWins", "-,ConflictLoses,ConflictWins")]
    [InlineData(new[] { "Alice", null }, ConflictAll.Override, "Master,Override", "-,Override")]
    [InlineData(new string?[] { null, null, "Bob" }, ConflictAll.Override, "Master,IdenticalToMaster,Override", "-,IdenticalToMaster,Override")]
    [InlineData(new[] { "Alice", "Alice", null }, ConflictAll.Override, "Master,IdenticalToMaster,Override", "-,IdenticalToMaster,Override")]
    [InlineData(new[] { "Alice", "Alice", "Bob" }, ConflictAll.Override, "Master,IdenticalToMaster,Override", "-,IdenticalToMaster,Override")]
    public void TheNotesOfEachCopy_ClassifyTheRecordEachColumnAndTheNotesRow(
        string?[] notes, ConflictAll conflictAll, string pluginStates, string notesCellStates)
    {
        var result = ComparedCopies.Of(notes.Select(n => Notes(n)).ToArray());

        Assert.Equal(conflictAll, result.ConflictAll);
        Assert.Equal(pluginStates, PluginStates(result));
        var row = Row(result, "Notes");
        Assert.Equal(conflictAll, row.ConflictAll);
        Assert.Equal(notesCellStates, CellStates(row, notes.Length));
    }

    [Theory]
    [InlineData(new[] { "Alice", "Bob", "Bob" }, new[] { "1", "5", "10" }, ConflictAll.Conflict, "Master,ConflictLoses,ConflictWins")]
    [InlineData(new[] { "Alice", "Bob", null, "Dave" }, new[] { "1", "1", "5", "5" }, ConflictAll.Conflict, "Master,ConflictLoses,ConflictLoses,ConflictWins")]
    [InlineData(new[] { "Alice", "Bob", "Alice" }, new[] { "1", "5", "5" }, ConflictAll.Conflict, "Master,ConflictLoses,IdenticalToMasterWinsConflict")]
    [InlineData(new[] { "Alice", "Bob", "Charlie" }, new[] { "1", "5", "5" }, ConflictAll.Conflict, "Master,ConflictLoses,ConflictWins")]
    [InlineData(new[] { "Alice", null, "Charlie" }, new[] { "1", "5", "5" }, ConflictAll.Conflict, "Master,ConflictLoses,ConflictWins")]
    [InlineData(new[] { "Alice", null }, new[] { "1", "5" }, ConflictAll.Override, "Master,Override")]
    [InlineData(new[] { "Alice", "Bob" }, new[] { "5", "5" }, ConflictAll.Override, "Master,Override")]
    [InlineData(new[] { "Alice", "Bob" }, new[] { "1", "5" }, ConflictAll.Override, "Master,Override")]
    [InlineData(new string?[] { null, "Bob", "Charlie" }, new[] { "1", "5", "5" }, ConflictAll.Conflict, "Master,ConflictLoses,ConflictWins")]
    public void TheNotesAndDisplayNameOfEachCopy_ClassifyEachColumnOnTheFieldsItContests(
        string?[] notes, string?[] displayNames, ConflictAll conflictAll, string pluginStates)
    {
        var result = ComparedCopies.Of(notes.Zip(displayNames, (n, d) => Notes(n, d)).ToArray());

        Assert.Equal(conflictAll, result.ConflictAll);
        Assert.Equal(pluginStates, PluginStates(result));
    }

    [Theory]
    [InlineData(new[] { 1, 2, 3 }, new[] { 1, 2, 3 }, ConflictAll.NoConflict, ConflictThis.IdenticalToMaster)]
    [InlineData(new[] { 1, 2, 3 }, new[] { 4, 5, 6 }, ConflictAll.Override, ConflictThis.Override)]
    [InlineData(new[] { 1, 2, 3 }, new[] { 3, 1, 2 }, ConflictAll.Override, ConflictThis.Override)]
    [InlineData(new[] { 1 }, new[] { 1, 2 }, ConflictAll.Override, ConflictThis.Override)]
    [InlineData(new[] { 1, 2 }, new[] { 1, 3 }, ConflictAll.Override, ConflictThis.Override)]
    public void ALinkArray_ComparesByItsElementsInOrder(int[] master, int[] overriding, ConflictAll conflictAll, ConflictThis overridesCell)
    {
        var result = ComparedCopies.Of(Items(master.Select(id => Link((uint)id)).ToArray()), Items(overriding.Select(id => Link((uint)id)).ToArray()));

        Assert.Equal(conflictAll, result.ConflictAll);
        Assert.Equal(overridesCell, Row(result, "Items").CellStates["B.esp"]);
    }

    [Theory]
    [InlineData(new[] { 10f, 15f }, ConflictAll.Override, "Override", "IdenticalToMaster")]
    [InlineData(new[] { 10f, 10f }, ConflictAll.NoConflict, "IdenticalToMaster", "IdenticalToMaster")]
    [InlineData(new[] { 1f, 5f, 10f }, ConflictAll.Conflict, "ConflictLoses,ConflictWins", "IdenticalToMaster,IdenticalToMaster")]
    public void AStructsSubFieldsAreClassifiedEachOnItsOwn_TheStructAggregatingItsChildren(
        float[] thins, ConflictAll weightAll, string thinCellStates, string muscularCellStates)
    {
        var weight = Row(ComparedCopies.Of(thins.Select(thin => Weight(thin, 20)).ToArray()), "Weight");

        var thin = RequireChildren(weight).Single(c => c.FieldName == "Thin");
        var muscular = RequireChildren(weight).Single(c => c.FieldName == "Muscular");
        Assert.Equal(weightAll, weight.ConflictAll);
        Assert.Equal(weightAll, thin.ConflictAll);
        Assert.Equal(ConflictAll.NoConflict, muscular.ConflictAll);
        Assert.Equal("-," + thinCellStates, CellStates(thin, thins.Length));
        Assert.Equal("-," + muscularCellStates, CellStates(muscular, thins.Length));
    }

    [Fact]
    public void ColumnWithAnEmptyDocumentDropsEveryFieldAndIsAnOverride()
    {
        var result = ComparedCopies.Spelled("B.esp", document => document.Clear(), Notes("Alice"), Notes("Alice"));

        Assert.Equal("Master,Override", PluginStates(result));
    }

    [Fact]
    public void RecordWideWinnerDroppingAField_WinsIt_ItsValueAbsent()
    {
        var result = ComparedCopies.Of(Notes("Alice", "1"), Notes("Bob"));

        var displayName = Row(result, "DisplayName");
        Assert.Equal("B.esp", displayName.WinnerColumn);
        Assert.Null(displayName.Values[displayName.WinnerColumn]);
    }

    [Fact]
    public void TwoSiblingFields_OnlyOneDiffers_OnlyThatFieldsConflictAllIsNonNoConflict_NotTheRecordWideValueStampedOnEveryRow()
    {
        var result = ComparedCopies.Of(Notes("Alice", "5"), Notes("Bob", "5"));

        Assert.Equal(ConflictAll.Override, Row(result, "Notes").ConflictAll);
        Assert.Equal(ConflictAll.NoConflict, Row(result, "DisplayName").ConflictAll);
    }

    [Fact]
    public void NestedStructInsideTheOverridesElement_GrandchildConflictAggregatesTwoLevelsUp()
    {
        static Action<Container> Holding(int count) =>
            container => container.Items = [new ContainerEntry { Item = new ContainerItem { Item = new FormLink<IItemGetter>(Link(1)), Count = count } }];

        var items = Row(ComparedCopies.Of(Holding(1), Holding(2)), "Items");

        var element = Assert.Single(RequireChildren(items));
        var item = RequireChildren(element).Single(c => c.FieldName == "Item");
        var count = RequireChildren(item).Single(c => c.FieldName == "Count");
        Assert.Equal(ConflictAll.Override, count.ConflictAll);
        Assert.Equal(ConflictAll.Override, item.ConflictAll);
        Assert.Equal(ConflictAll.Override, element.ConflictAll);
        Assert.Equal(ConflictAll.Override, items.ConflictAll);
    }

    [Fact]
    public void NonStructFieldHasNoChildren()
    {
        Assert.Null(Row(ComparedCopies.Of(Notes("Alice"), Notes("Bob")), "Notes").Children);
    }

    [Fact]
    public void StructField_WinnerMissingField_ChildrenBuiltFromOtherPlugins()
    {
        var weight = Row(ComparedCopies.Of(Weight(1, 0), Weight(5, 0), _ => { }), "Weight");

        Assert.Contains(RequireChildren(weight), c => c.FieldName == "Thin");
    }

    public static TheoryData<Func<CompareResult>> ASubFieldAbsentFromTheOverride => new()
    {
        () => ComparedCopies.Of(Weight(10, 20), Weight(15, 0)),
        () => ComparedCopies.Spelled(
            "B.esp", document => document["Weight"] = JsonNode.Parse("""{"Thin":15,"Muscular":null}"""), Weight(10, 20), Weight(10, 20)),
    };

    [Theory]
    [MemberData(nameof(ASubFieldAbsentFromTheOverride))]
    public void StructField_ASubFieldAbsentFromAColumn_IsAnOverrideOfTheMastersValue(Func<CompareResult> compare)
    {
        var muscular = RequireChildren(Row(compare(), "Weight")).Single(c => c.FieldName == "Muscular");

        Assert.Equal("-,Override", CellStates(muscular, 2));
    }

    [Fact]
    public void StructField_ArraySubFieldIncluded_ProducesChildRows()
    {
        static Action<Npc> Destructible(int health, params byte[] stages) =>
            npc => npc.Destructible = new Destructible
            {
                Data = new DestructableData { Health = health },
                Stages = [.. stages.Select(index => new DestructionStage { Index = index })],
            };

        var destructible = Row(ComparedCopies.Of(Destructible(10, 1, 2), Destructible(15, 3, 4)), "Destructible");

        Assert.Contains(RequireChildren(destructible), c => c.FieldName == "Data");
        Assert.Equal(4, RequireChildren(RequireChildren(destructible).Single(c => c.FieldName == "Stages")).Count);
    }

    [Fact]
    public void StructField_SubFieldWinnerIsTheHighestLoadOrderPluginWithAValue_NotTheLowest()
    {
        var thin = RequireChildren(Row(ComparedCopies.Of(Weight(1, 0), Weight(5, 0)), "Weight")).Single(c => c.FieldName == "Thin");

        Assert.Equal("B.esp", thin.WinnerColumn);
        Assert.Equal(5f, Assert.IsType<JsonElement>(thin.Values[thin.WinnerColumn]).GetSingle());
    }

    [Fact]
    public void ScalarFormKeyField_PopulatesResolutionPerPlugin()
    {
        var result = ComparedCopies.Beside<Npc>(
            mod => mod.Races.Add(new Race(GoodRecord, Fallout4Release.Fallout4) { EditorID = "GoodRace" }),
            npc => npc.Race.SetTo(GoodRecord),
            npc => npc.Race.SetTo(Dangling));

        var race = RequireResolutions(Row(result, "Race"));
        Assert.Equal(FormKeyResolutionState.ResolvedValidType, race["A.esp"].State);
        Assert.Equal("GoodRace", race["A.esp"].EditorId);
        Assert.Equal(FormKeyResolutionState.Unresolved, race["B.esp"].State);
    }

    [Fact]
    public void ANoneLink_IsAValue_ItHasNoResolutionAndNoCheckError()
    {
        var result = ComparedCopies.Spelled<Npc>(
            "B.esp",
            document => document["Race"] = "None",
            npc => npc.Race.SetTo(GoodRecord),
            npc => npc.Race.SetTo(GoodRecord));

        var race = Row(result, "Race");
        Assert.False(RequireResolutions(race).ContainsKey("B.esp"));
    }

    [Fact]
    public void LinkArray_SiblingLeavesResolveIndependently_ParentCarriesNoResolutions()
    {
        var result = ComparedCopies.Beside(
            mod => mod.Keywords.Add(new Keyword(GoodRecord, Fallout4Release.Fallout4) { EditorID = "GoodKeyword" }),
            Items(GoodRecord, Dangling));

        var items = Row(result, "Items");
        Assert.Null(items.Resolutions);
        Assert.Equal(FormKeyResolutionState.ResolvedValidType, RequireResolutions(RequireChildren(items)[0])["A.esp"].State);
        Assert.Equal(FormKeyResolutionState.Unresolved, RequireResolutions(RequireChildren(items)[1])["A.esp"].State);
    }

    private static Action<MiscItem> Model(FormKey materialSwap) =>
        misc => misc.Model = new Model { File = "Clutter\\Thing.nif", MaterialSwap = new FormLinkNullable<IMaterialSwapGetter>(materialSwap) };

    [Fact]
    public void StructFormKeySubField_ReportsItsOwnCheckErrorAndTheParentReportsTheSubtreePathed()
    {
        var result = ComparedCopies.Beside(
            mod => mod.MaterialSwaps.Add(new MaterialSwap(GoodRecord, Fallout4Release.Fallout4) { EditorID = "GoodSwap" }),
            Model(GoodRecord),
            Model(Dangling));

        var model = Row(result, "Model");
        var checkErrors = RequireCheckErrors(model);
        Assert.Equal("MaterialSwap: [000EEE:A.esp] <Error: Could not be resolved>", checkErrors["B.esp"]);
        Assert.False(checkErrors.ContainsKey("A.esp"));
        Assert.Equal(
            "[000EEE:A.esp] <Error: Could not be resolved>",
            RequireCheckErrors(RequireChildren(model).Single(c => c.FieldName == "MaterialSwap"))["B.esp"]);
        Assert.Null(RequireChildren(model).Single(c => c.FieldName == "File").CheckErrors);
    }

    [Fact]
    public void StructFormKeySubField_ResolvesIndependentlyOfSiblingStructField_ANonFormKeySiblingGetsNoResolutions()
    {
        var model = Row(ComparedCopies.Of(Model(Dangling)), "Model");

        Assert.Equal(
            FormKeyResolutionState.Unresolved,
            RequireResolutions(RequireChildren(model).Single(c => c.FieldName == "MaterialSwap"))["A.esp"].State);
        Assert.Null(RequireChildren(model).Single(c => c.FieldName == "File").Resolutions);
    }

    private static void Scripted(Npc npc) => npc.VirtualMachineAdapter = new VirtualMachineAdapter();

    [Theory]
    [InlineData("""{"ObjectFormat":2}""", ConflictThis.IdenticalToMaster)]
    [InlineData("""{"ObjectFormat":2.0}""", ConflictThis.IdenticalToMaster)]
    [InlineData("""{"ObjectFormat":0}""", ConflictThis.Override)]
    public void AbsentObjectFormatIsTheDeclaredTwo_NotZero(string spelled, ConflictThis expected)
    {
        var result = ComparedCopies.Spelled<Npc>(
            "B.esp", document => document["VirtualMachineAdapter"] = JsonNode.Parse(spelled), Scripted, Scripted);

        var objectFormat = RequireChildren(Row(result, "VirtualMachineAdapter")).Single(c => c.FieldName == "ObjectFormat");
        Assert.Equal(expected, objectFormat.CellStates["B.esp"]);
    }

    private static void Stamped(Keyword keyword)
    {
        keyword.Notes = "Unchanged";
        keyword.VersionControl = 1;
        keyword.FormVersion = 120;
        keyword.Version2 = 1;
    }

    private static void WithDifferingStamps(Keyword keyword)
    {
        keyword.Notes = "Unchanged";
        keyword.VersionControl = 2;
        keyword.FormVersion = 121;
        keyword.Version2 = 3;
    }

    [Theory]
    [InlineData("VersionControl")]
    [InlineData("FormVersion")]
    [InlineData("Version2")]
    public void AVersionStampTheCopiesDifferIn_IsNoConflict(string stamp)
    {
        var diff = Row(ComparedCopies.Of<Keyword>(Stamped, WithDifferingStamps), stamp);

        Assert.Equal(ConflictAll.NoConflict, diff.ConflictAll);
        Assert.Empty(diff.CellStates);
        Assert.Equal(2, diff.Values.Count(v => v.Value != null));
    }

    [Theory]
    [InlineData("Unchanged", ConflictAll.NoConflict, ConflictThis.IdenticalToMaster)]
    [InlineData("Changed", ConflictAll.Override, ConflictThis.Override)]
    public void CopiesDifferingInTheVersionStamps_ConflictOnTheRecordAndThePlugin_OnlyAsAnotherFieldDiffers(
        string notes, ConflictAll record, ConflictThis plugin)
    {
        var compare = ComparedCopies.Of<Keyword>(Stamped, keyword =>
        {
            WithDifferingStamps(keyword);
            keyword.Notes = notes;
        });

        Assert.Equal((record, plugin), (compare.ConflictAll, compare.Overrides.Single(o => o.Plugin == "B.esp").ConflictThis));
    }

    private static readonly FormKey Holder = ComparedCopies.InMaster(0x800);
    private static readonly FormKey Child = ComparedCopies.InMaster(0x801);

    public enum Held { PlacedReference, Navmesh }

    private static void AddContainerHoldingChildNamed(Fallout4Mod mod, Held held, string childEditorId)
    {
        switch (held)
        {
            case Held.PlacedReference:
                var room = new Cell(Holder, Fallout4Release.Fallout4) { EditorID = "Room" };
                room.Temporary.Add(new PlacedObject(Child, Fallout4Release.Fallout4) { EditorID = childEditorId });
                mod.AddInteriorCells(room);
                break;
            case Held.Navmesh:
                var navigated = new Cell(Holder, Fallout4Release.Fallout4) { EditorID = "Room" };
                navigated.NavigationMeshes.Add(new NavigationMesh(Child, Fallout4Release.Fallout4) { EditorID = childEditorId });
                mod.AddInteriorCells(navigated);
                break;
        }
    }

    private static (ConflictThis? Holder, ConflictThis? Child) OverridersConflicts(Held held)
    {
        using var fixture = new PluginFixtureBuilder("container-conflict")
            .WithPlugin("A.esp", mod => AddContainerHoldingChildNamed(mod, held, "HeldByA"))
            .WithPlugin("B.esp", mod => AddContainerHoldingChildNamed(mod, held, "HeldByB"))
            .Build();
        using var index = Indexes.Reconciled(fixture);

        return (Overriders(Holder), Overriders(Child));

        ConflictThis? Overriders(FormKey formKey) =>
            (index.Queries.GetCompare(formKey.ToString()).Value()
                ?? throw new InvalidOperationException($"Expected {formKey} to compare.")).Overrides.Single(o => o.Plugin == "B.esp").ConflictThis;
    }

    [Theory]
    [InlineData(Held.PlacedReference)]
    [InlineData(Held.Navmesh)]
    public void TwoCopiesOfAContainer_DifferingOnlyInsideAChild_AreIdentical_AndTheChildShowsTheDifference(Held held)
    {
        Assert.Equal((ConflictThis.IdenticalToMaster, ConflictThis.Override), OverridersConflicts(held));
    }
}

public sealed partial class ContainerOwnDocumentTests
{
    private const string PluginName = "Containers.esp";
    private const string Origin = "ContainersMod";
    private static readonly PluginAddress Plugin = new(PluginName, Origin);

    private sealed class Fixture : IDisposable
    {
        private readonly ScatteredFixtureData _data;

        public Fixture(bool compiledPlugin)
        {
            ContainerModPlugin.Keys keys = default;
            FormKey quest = default, topic = default, response = default, exteriorWorld = default, exteriorCell = default, exteriorRef = default;
            _data = new PluginFixtureBuilder("container-own-document")
                .WithPlugin(PluginName, mod =>
                {
                    keys = ContainerModPlugin.AddTo(mod);
                    var q = mod.Quests.AddNew("OwnQuest");
                    var t = new DialogTopic(mod) { EditorID = "OwnTopic" };
                    var r = new DialogResponses(mod) { EditorID = "OwnResponse" };
                    t.Responses.Add(r);
                    q.DialogTopics.Add(t);
                    (quest, topic, response) = (q.FormKey, t.FormKey, r.FormKey);
                    var spatial = SpatialPlugin.AddTo(mod);
                    (exteriorWorld, exteriorCell, exteriorRef) = (spatial.Worldspace.FormKey, spatial.ExteriorCell.FormKey, spatial.ExteriorRef.FormKey);
                }, origin: Origin)
                .BuildScattered();
            if (compiledPlugin) _data.CompiledPlugin();
            (Keys, Quest, Topic, Response) = (keys, quest.ToString(), topic.ToString(), response.ToString());
            (ExteriorWorld, ExteriorCell, ExteriorRef) = (exteriorWorld.ToString(), exteriorCell.ToString(), exteriorRef.ToString());
            Index = Indexes.Reconciled(_data);
        }

        public ContainerModPlugin.Keys Keys { get; }
        public string Quest { get; }
        public string Topic { get; }
        public string Response { get; }
        public string ExteriorWorld { get; }
        public string ExteriorCell { get; }
        public string ExteriorRef { get; }
        public OpenedIndex Index { get; }
        public LoadOrderEntry Entry => _data.Plugins.Single();

        public JsonElement Stored(string formKey) =>
            JsonDocument.Parse(Index.Queries.GetRenderedDocument(Plugin, formKey).Value()?.Text
                ?? throw new InvalidOperationException($"Expected the record index to store {formKey}.")).RootElement;

        public string RenderedFileName(string formKey) =>
            Index.Queries.GetRenderedDocument(Plugin, formKey).Value().Require().FileName;

        public string FileNameOf(string formKey) => Path.GetFileName(Entry.SourceFileOf(Index.DocumentOf(formKey, Plugin)));

        public List<string> Children(string formKey) =>
            [.. Index.Queries.GetContainerChildren(Plugin, formKey).Value().Select(c => c.FormKey)];

        public void Dispose()
        {
            Index.Dispose();
            _data.Dispose();
        }
    }

    private static List<string> MembersOf(JsonElement document) => [.. document.EnumerateObject().Select(p => p.Name)];

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void AContainersStoredDocument_HoldsItsOwnFields_AndNoneOfItsChildren(bool compiledPlugin)
    {
        using var fixture = new Fixture(compiledPlugin);
        var keys = fixture.Keys;

        Assert.Equal(
            [
                ("OwnQuest", false), ("OwnTopic", false),
                (ContainerModPlugin.EmbedCellEditorId, false), (ContainerModPlugin.WorldspaceEditorId, false),
                (ContainerModPlugin.TopCellEditorId, false),
            ],
            new[] { fixture.Quest, fixture.Topic, keys.EmbedCell.ToString(), keys.Worldspace.ToString(), keys.TopCell.ToString() }
                .Select(fixture.Stored)
                .Select(d => (d.GetProperty("EditorID").GetString(), MembersOf(d).Intersect(
                    ["DialogTopics", "Responses", "Persistent", "Temporary", "NavigationMeshes", "Landscape", "TopCell", "SubCells"]).Any())));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void EachChild_IsStoredAsItsOwnRecord_AndItsContainerStillHoldsIt(bool compiledPlugin)
    {
        using var fixture = new Fixture(compiledPlugin);
        var keys = fixture.Keys;

        Assert.Equal(
            [
                "OwnTopic", "OwnResponse", ContainerModPlugin.TemporaryRefEditorId, ContainerModPlugin.PersistentRefEditorId,
                ContainerModPlugin.NavmeshEditorId, ContainerModPlugin.LandscapeEditorId, ContainerModPlugin.TopCellEditorId,
                ContainerModPlugin.TopCellRefEditorId,
            ],
            new[] { keys.TemporaryRef, keys.PersistentRef, keys.Navmesh, keys.Landscape, keys.TopCell, keys.TopCellRef }
                .Select(formKey => formKey.ToString())
                .Prepend(fixture.Response)
                .Prepend(fixture.Topic)
                .Select(formKey => fixture.Stored(formKey).GetProperty("EditorID").GetString()));
        Assert.Equal([fixture.Topic], fixture.Children(fixture.Quest));
        Assert.Equal([fixture.Response], fixture.Children(fixture.Topic));
        var held = fixture.Index.Queries.GetCellChildRecords(Plugin, keys.EmbedCell.ToString()).Value();
        Assert.Equal(
            new[] { keys.PersistentRef, keys.TemporaryRef, keys.Navmesh, keys.Landscape }.Select(formKey => formKey.ToString()),
            held.Persistent.Concat(held.Temporary).Select(c => c.FormKey));
    }

    [Fact]
    public void AnEmbeddedChildsRenderedDocument_IsNamedAsTheDocumentCarryingIt()
    {
        using var fixture = new Fixture(compiledPlugin: true);
        var keys = fixture.Keys;

        Assert.Equal(
            new[] { keys.EmbedCell, keys.Worldspace, keys.Worldspace }.Select(carrier => carrier.ToString()).Append(fixture.ExteriorCell).Select(fixture.FileNameOf),
            new[] { keys.TemporaryRef, keys.TopCell, keys.TopCellRef }.Select(child => child.ToString()).Append(fixture.ExteriorRef).Select(fixture.RenderedFileName));
    }

    [Fact]
    public void AContainerEditedInItsTree_IsStoredWithItsOwnFieldsOnly()
    {
        using var fixture = new Fixture(compiledPlugin: true);
        var cell = fixture.Keys.EmbedCell.ToString();
        fixture.Entry.HandEdit(
            fixture.Index.DocumentOf(cell, Plugin), $"\"{ContainerModPlugin.EmbedCellEditorId}\"", "\"EditedCell\"");

        fixture.Index.NextCheck();

        var stored = fixture.Stored(cell);
        Assert.Equal(["FormKey", "EditorID", "WaterHeight"], MembersOf(stored));
        Assert.Equal("EditedCell", stored.GetProperty("EditorID").GetString());
        Assert.Equal(ContainerModPlugin.TemporaryRefEditorId, fixture.Stored(fixture.Keys.TemporaryRef.ToString()).GetProperty("EditorID").GetString());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void AContainersFields_AreItsOwn_WithNoRowForAChildSlot(bool compiledPlugin)
    {
        using var fixture = new Fixture(compiledPlugin);
        var cell = fixture.Keys.EmbedCell.ToString();
        string[] childSlots = ["Persistent", "Temporary", "NavigationMeshes", "Landscape", "DialogTopics", "Scenes", "DialogBranches"];

        var fields = new[] { cell, fixture.Quest }
            .Select(formKey => fixture.Index.DocumentOf(formKey, Plugin).Fields.Select(f => f.Metadata.Name).ToList())
            .ToList();

        Assert.All(fields, names => Assert.Contains("EditorID", names));
        Assert.All(fields, names => Assert.Empty(names.Intersect(childSlots)));
    }

    [Fact]
    public void ACompiledPluginContainersFields_ReadFromItsWholeFile_AreItsOwn()
    {
        using var fixture = new Fixture(compiledPlugin: true);
        var cell = fixture.Keys.EmbedCell.ToString();
        var file = fixture.Entry.SourceFileOf(fixture.Index.DocumentOf(cell, Plugin));

        var fields = fixture.Index.Queries.GetCompare(cell, new CopyText(Plugin, File.ReadAllText(file))).Value()?.Overrides.Single().Fields
            ?? throw new InvalidOperationException("Expected the cell to compare.");

        Assert.Contains(ContainerModPlugin.TemporaryRefEditorId, File.ReadAllText(file), StringComparison.Ordinal);
        Assert.Empty(fields.Select(f => f.Metadata.Name).Intersect(["Persistent", "Temporary", "NavigationMeshes", "Landscape"]));
    }
}

public sealed class CopyDocumentQueryTests : IDisposable
{
    private const string Npc = "000800:Filed.esp";
    private const string PlacedRef = "000901:Filed.esp";
    private static readonly PluginAddress Plugin = new("Filed.esp", "FiledMod");

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("copy-document-query")
        .WithPlugin(Plugin.Name, mod =>
        {
            mod.Npcs.AddNew("FiledNpc");
            mod.ModHeader.Stats.NextFormID = 0x900;
            var cell = new Cell(mod) { EditorID = "FiledCell" };
            cell.Temporary.Add(new PlacedObject(mod) { EditorID = "FiledRef" });
            var subBlock = new CellSubBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellSubBlock };
            subBlock.Cells.Add(cell);
            var block = new CellBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellBlock };
            block.SubBlocks.Add(subBlock);
            mod.Cells.Records.Add(block);
        }, origin: Plugin.Origin)
        .BuildScattered();

    public void Dispose() => _fixture.Dispose();

    private LoadOrderEntry Entry => _fixture.Plugins.Single();

    private string NpcFile =>
        Path.Combine(PluginSourceRoot.In(Entry.ModFolderOf(), Plugin.Name), "Npcs", "FiledNpc - 000800_Filed.esp.json");

    private string CellFile => PluginSourceRoot.ContainerDocument(Directory.EnumerateDirectories(
        PluginSourceRoot.In(Entry.ModFolderOf(), Plugin.Name), "FiledCell - *", SearchOption.AllDirectories).Single());

    private OpenedIndex Reconciled() => Indexes.Reconciled(_fixture);

    [Fact]
    public void ACompiledPluginCopy_IsItsFile()
    {
        SourceMods.Init(Entry);
        using var index = Reconciled();

        Assert.Equal(new CopyDocument(CopyDocumentKind.OwnFile, NpcFile), index.Queries.GetCopyDocument(Plugin, Npc).Value());
    }

    [Fact]
    public void ACompiledPluginChildCopy_IsInItsContainersFile()
    {
        SourceMods.Init(Entry);
        using var index = Reconciled();

        Assert.Equal(new CopyDocument(CopyDocumentKind.ContainersFile, CellFile), index.Queries.GetCopyDocument(Plugin, PlacedRef).Value());
    }

    [Fact]
    public void ACompiledPluginCopyInAPluginThatIsNotActive_IsItsFile()
    {
        SourceMods.Init(Entry);
        using var index = Indexes.Reconciled(_fixture.DataFolder, [Entry with { Enabled = false }]);

        Assert.Equal(new CopyDocument(CopyDocumentKind.OwnFile, NpcFile), index.Queries.GetCopyDocument(Plugin, Npc).Value());
    }

    [Fact]
    public void ACompiledPluginCopyWhoseFileIsGone_HasNoAnswer()
    {
        SourceMods.Init(Entry);
        using var index = Reconciled();

        File.Delete(NpcFile);

        Assert.Null(index.Queries.GetCopyDocument(Plugin, Npc).Value());
    }

    [Fact]
    public void ANonCompiledPluginCopy_IsRenderedUnderTheLayoutsName()
    {
        using var index = Reconciled();

        Assert.Equal(new CopyDocument(CopyDocumentKind.Rendered, "FiledNpc - 000800_Filed.esp.json"), index.Queries.GetCopyDocument(Plugin, Npc).Value());
    }

    [Fact]
    public void ACopyInASourceModWithNoSourceForItsPlugin_IsRenderedUnderTheLayoutsName()
    {
        SourceMods.Init(Entry);
        Directory.Delete(PluginSourceRoot.In(Entry.ModFolderOf(), Plugin.Name), recursive: true);
        using var index = Reconciled();

        Assert.Equal(new CopyDocument(CopyDocumentKind.Rendered, "FiledNpc - 000800_Filed.esp.json"), index.Queries.GetCopyDocument(Plugin, Npc).Value());
    }

    [Fact]
    public void ACopyThePluginDoesNotHold_HasNoAnswer()
    {
        using var index = Reconciled();

        Assert.Null(index.Queries.GetCopyDocument(Plugin with { Origin = "AnotherMod" }, Npc).Value());
    }
}

public sealed class CopyStatesTests(CopyStatesTests.FourPlugins plugins) : IClassFixture<CopyStatesTests.FourPlugins>
{
    private static readonly PluginAddress First = new("A.esp", PluginOrigin.DataDirectory);
    private static readonly PluginAddress Second = new("B.esp", PluginOrigin.DataDirectory);
    private static readonly PluginAddress Third = new("C.esp", PluginOrigin.DataDirectory);
    private static readonly PluginAddress Inactive = new("Off.esp", PluginOrigin.DataDirectory);
    private static readonly FormKey Item = new(ModKey.FromFileName(First.Name), 0x800);
    private static readonly FormKey OtherItem = new(ModKey.FromFileName(First.Name), 0x801);
    private static readonly FormKey ChangedTwice = new(ModKey.FromFileName(First.Name), 0x802);

    public sealed class FourPlugins : IDisposable
    {
        private readonly PluginFixtureData _fixture = Fixture();

        public FourPlugins() => Index = Indexes.Reconciled(_fixture);

        internal OpenedIndex Index { get; }

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }

    private readonly OpenedIndex _index = plugins.Index;

    private static MiscItem Named(FormKey key, string name) => new(key, Fallout4Release.Fallout4) { EditorID = $"E{key.ID:X}", Name = name };

    private static PluginFixtureData Fixture() =>
        new PluginFixtureBuilder("medit-copy-states")
            .WithPlugin(First.Name, mod =>
            {
                mod.MiscItems.Add(Named(Item, "Item"));
                mod.MiscItems.Add(Named(OtherItem, "Other"));
                mod.MiscItems.Add(Named(ChangedTwice, "Item"));
            })
            .WithPlugin(Second.Name, mod =>
            {
                mod.MiscItems.Set(Named(Item, "Changed"));
                mod.MiscItems.Set(Named(OtherItem, "Other"));
                mod.MiscItems.Set(Named(ChangedTwice, "Changed"));
            })
            .WithPlugin(Third.Name, mod =>
            {
                mod.MiscItems.Set(Named(Item, "Item"));
                mod.MiscItems.Set(Named(ChangedTwice, "Changed"));
            })
            .WithPlugin(Inactive.Name, _ => { }, enabled: false)
            .Build();

    private static Dictionary<PluginAddress, ConflictThis?> StatesOf(OpenedIndex index, FormKey record, PluginAddress? plugin = null) =>
        index.Queries.GetCopyStates([record.ToString()], plugin).Value().Single().Copies.ToDictionary(c => c.Plugin, c => c.ConflictThis);

    [Fact]
    public void ACopyIdenticalToTheMaster_OverAModOutsideTheStack_IsIdenticalToMaster()
    {
        var states = StatesOf(_index, Item, Third);

        Assert.Equal([First, Third], states.Keys);
        Assert.Equal(ConflictThis.IdenticalToMaster, states[Third]);
    }

    [Fact]
    public void ACopyIdenticalToTheMaster_OverAModInTheStack_IsIdenticalToMasterWinsConflict_AsXEditSetsIt()
    {
        Assert.Equal(ConflictThis.IdenticalToMasterWinsConflict, StatesOf(_index, Item)[Third]);
    }

    [Fact]
    public void ACopyIdenticalToThePreviousOverride_ButNotToTheMaster_IsAnOverride()
    {
        Assert.Equal(ConflictThis.Override, StatesOf(_index, ChangedTwice)[Third]);
    }

    [Fact]
    public void AGivenPlugin_IsJudgedWithItsMastersAlone()
    {
        var states = StatesOf(_index, Item, Second);

        Assert.Equal([First, Second], states.Keys);
        Assert.Equal(ConflictThis.Override, states[Second]);
    }

    [Fact]
    public void AGivenPlugin_IsJudgedWithTheMastersOfItsMasters()
    {
        var master = new PluginAddress("Master.esp", PluginOrigin.DataDirectory);
        var middle = new PluginAddress("Middle.esp", PluginOrigin.DataDirectory);
        var judged = new PluginAddress("Judged.esp", PluginOrigin.DataDirectory);
        var inMiddle = new FormKey(ModKey.FromFileName(middle.Name), 0x900);
        using var fixture = new PluginFixtureBuilder("medit-copy-states-transitive")
            .WithPlugin(First.Name, mod => mod.MiscItems.Add(Named(Item, "Item")))
            .WithPlugin(master.Name, mod => mod.MiscItems.Set(Named(Item, "Changed")))
            .WithPlugin(middle.Name, mod => mod.FormLists.Add(new FormList(mod, "Lists") { Items = [new FormLink<IFallout4MajorRecordGetter>(new FormKey(ModKey.FromFileName(master.Name), 0x900))] }))
            .WithPlugin(judged.Name, mod =>
            {
                mod.MiscItems.Set(Named(Item, "Item"));
                mod.FormLists.Add(new FormList(mod, "Lists") { Items = [new FormLink<IFallout4MajorRecordGetter>(inMiddle)] });
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var states = StatesOf(index, Item, judged);

        Assert.Equal(
            [(First, ConflictThis.Master), (master, ConflictThis.ConflictLoses), (judged, ConflictThis.IdenticalToMasterWinsConflict)],
            states.Select(state => (state.Key, state.Value)));
    }

    [Fact]
    public void ASourceOnlyPlugin_IsJudgedWithTheMastersItsRecordsReference()
    {
        var edited = new PluginAddress("Edited.esp", "EditedMod");
        using var fixture = new PluginFixtureBuilder("medit-copy-states-source-only")
            .WithPlugin(First.Name, mod => mod.MiscItems.Add(Named(Item, "Item")))
            .WithPlugin(Second.Name, mod => mod.MiscItems.Set(Named(Item, "Changed")))
            .WithPlugin(edited.Name, mod => mod.MiscItems.Add(Named(new FormKey(ModKey.FromFileName(edited.Name), 0x800), "Own")), origin: edited.Origin)
            .BuildScattered();
        var entry = fixture.Plugins.Single(p => p.Key == edited);
        SourceMods.Init(entry);
        using var index = Indexes.Reconciled(fixture);
        index.Create(entry, Item.ToString(), "misc", "E800", index.BodyOf(Item.ToString(), First));

        var states = StatesOf(index, Item, edited);

        Assert.Equal([First, edited], states.Keys);
        Assert.Equal(ConflictThis.IdenticalToMaster, states[edited]);
    }

    [Fact]
    public void ACopyNotLocalized_HoldingTheMastersTextInTheStringsLanguage_IsIdenticalToMaster_AsXEditJudgesIt()
    {
        using var copies = new LocalizedCopies();

        var states = StatesOf(copies.Index, LocalizedCopies.Item, LocalizedCopies.Copy);

        Assert.Equal(ConflictThis.IdenticalToMaster, states[LocalizedCopies.Copy]);
    }

    [Fact]
    public void WithNoPlugin_EveryActivePluginHoldingTheRecordIsJudged()
    {
        Assert.Equal([First, Second, Third], StatesOf(_index, Item).Keys);
    }

    [Fact]
    public void ManyRecordsInOneCall_AreAnsweredEachAsItIsAlone()
    {
        var answer = _index.Queries.GetCopyStates([Item.ToString(), OtherItem.ToString()], plugin: null).Value();

        Assert.Equal([Item.ToString(), OtherItem.ToString()], answer.Select(r => r.FormKey));
        Assert.Equal(StatesOf(_index, Item), answer[0].Copies.ToDictionary(c => c.Plugin, c => c.ConflictThis));
        Assert.Equal(StatesOf(_index, OtherItem), answer[1].Copies.ToDictionary(c => c.Plugin, c => c.ConflictThis));
    }

    [Fact]
    public void APluginNotActive_IsRefused_ForItHasNoMastersInTheLoadOrder()
    {
        var refused = _index.Queries.GetCopyStates([Item.ToString()], Inactive).Refused();

        Assert.Equal(IndexRefusal.NameRefused, refused.Refusal);
    }

    [Fact]
    public void ACopyNotLocalized_HoldingTheMastersTextsInTheStringsLanguage_IsIdenticalToMaster_InTheConflictView()
    {
        using var copies = new LocalizedCopies();

        var compare = copies.Index.Queries.GetCompare(LocalizedCopies.Message.ToString()).Value().Require();

        Assert.Equal(ConflictThis.IdenticalToMaster, compare.Overrides.Single(o => o.Plugin == LocalizedCopies.Copy.Name).ConflictThis);
    }

    [Fact]
    public void ACopyNotLocalized_HoldingTheMastersTextsInTheStringsLanguage_ComparesWithItsMasterWithNoConflict()
    {
        using var copies = new LocalizedCopies();
        var message = LocalizedCopies.Message.ToString();

        var compared = copies.Index.Queries.GetCompareRecords(
            [new RecordCopy(message, LocalizedCopies.Master), new RecordCopy(message, LocalizedCopies.Copy)]).Compared();

        Assert.Equal(ConflictAll.NoConflict, compared.ConflictAll);
    }
}

public sealed class DocumentFromTextTests
{
    [Fact]
    public void TextWhoseEditorIdIsNoString_IsACopyThatCouldNotBeParsed_NamingTheField()
    {
        FormKey npc = default;
        using var fixture = new PluginFixtureBuilder("document-from-text-editor-id")
            .WithPlugin("Fixture.esp", mod => npc = mod.Npcs.AddNew("FixtureNpc").FormKey, origin: "FixtureMod")
            .BuildScattered();
        using var index = Indexes.Reconciled(fixture);
        var text = index.BodyOf(npc.ToString(), fixture.Plugins.Single().Key)
            .Replace("\"FixtureNpc\"", "5", StringComparison.Ordinal);

        var copy = index.Queries.GetCompareRecords([new RecordCopy(npc.ToString(), new PluginAddress("Elsewhere.esp", PluginOrigin.DataDirectory), text)])
            .Compared().Overrides.Single();

        Assert.Contains("'EditorID'", copy.ParseDiagnosis, StringComparison.Ordinal);
        Assert.Null(copy.EditorId);
    }
}

public class FormLookupTests
{
    private static (string? RecordType, string? EditorId) Resolved(OpenedIndex index, FormKey npc, PluginAddress plugin, string target)
    {
        var resolution = index.ResolutionOf(npc.ToString(), plugin, target);
        return (resolution.RecordType, resolution.EditorId);
    }

    [Fact]
    public void TwoRecords_ResolveEachAndTheHeader()
    {
        FormKey npc = default, race = default;
        using var fixture = new PluginFixtureBuilder("form-lookup-population")
            .WithPlugin("Lookup.esp", mod =>
            {
                npc = mod.Npcs.AddNew("TestNPC01").FormKey;
                race = mod.Races.AddNew("TestRace01").FormKey;
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);
        var key = new PluginAddress("Lookup.esp", PluginOrigin.DataDirectory);

        Assert.Equal(("npc_", "TestNPC01"), Resolved(index, npc, key, npc.ToString()));
        Assert.Equal(("race", "TestRace01"), Resolved(index, npc, key, race.ToString()));
        Assert.Equal<(string?, string?)>(
            (PluginHeader.RecordType, null),
            Resolved(index, npc, key, PluginHeader.FormKeyFor(ModKey.FromFileName("Lookup.esp"))));
        Assert.Equal(2, index.ListedIn(key).Count);
    }

    [Fact]
    public void ReindexingAPlugin_ReplacesEachOfItsRowsRatherThanDuplicating()
    {
        FormKey npc = default, race = default, world = default, cell = default, placed = default;
        using var fixture = new PluginFixtureBuilder("reindex")
            .WithPlugin("Reindex.esp", mod =>
            {
                race = mod.Races.AddNew("TestRace01").FormKey;
                var n = mod.Npcs.AddNew("TestNPC01");
                n.Race.SetTo(race);
                var w = mod.Worldspaces.AddNew("World");
                var c = new Cell(mod) { EditorID = "Cell", Grid = new CellGrid { Point = new P2Int(3, 4) } };
                var p = new PlacedObject(mod) { EditorID = "Placed" };
                c.Persistent.Add(p);
                var sub = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
                sub.Items.Add(c);
                var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
                block.Items.Add(sub);
                w.SubCells.Add(block);
                (npc, world, cell, placed) = (n.FormKey, w.FormKey, c.FormKey, p.FormKey);
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);
        var key = new PluginAddress("Reindex.esp", PluginOrigin.DataDirectory);
        var listed = index.ListedIn(key).Count;

        PluginBinaries.Touch(fixture.Plugins.Single().Path);
        index.NextCheck();

        Assert.Equal(listed, index.ListedIn(key).Count);
        Assert.Single(index.StackOf(PluginHeader.FormKeyFor(ModKey.FromFileName(key.Name))));
        Assert.Equal(("npc_", "TestNPC01"), Resolved(index, npc, key, npc.ToString()));
        Assert.Single(index.Queries.GetReferencesInActiveOrCompiledPlugins(race.ToString()).Value());
        var blocks = index.Queries.GetWorldspaceBlocks(key, world.ToString()).Value();
        Assert.Single(blocks.Blocks.SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells), c => c.FormKey == cell.ToString());
        Assert.Single(index.Queries.GetCellChildRecords(key, cell.ToString()).Value().Persistent, p => p.FormKey == placed.ToString());
    }
}

public sealed partial class HandEditsReachTheNextCheckTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _mod;
    private readonly OpenedIndex _index;
    private readonly string _npc;

    public HandEditsReachTheNextCheckTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("refresh-by-keys")
            .WithPlugin("Fixture.esp", mod => npc = mod.Npcs.AddNew("FixtureNpc").FormKey, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        _mod = _fixture.Plugins.Single();
        _npc = npc.ToString();
        _index = Indexes.Reconciled(_fixture);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    [Fact]
    public void AHandEdit_LeavesTheServedDocumentUnchanged_UntilTheNextCheck()
    {
        var before = _index.BodyOf(_npc, _mod.Key);

        _mod.HandEdit(_index.DocumentOf(_npc, _mod.Key), "\"FixtureNpc\"", "\"RenamedByHand\"");

        Assert.Equal(before, _index.BodyOf(_npc, _mod.Key));
        Assert.Equal("FixtureNpc", _index.CopyIn(_npc, _mod.Key)?.EditorId);

        _index.NextCheck();

        Assert.Equal("RenamedByHand", _index.CopyIn(_npc, _mod.Key)?.EditorId);
    }
}

public class HardcodedFormKeyResolutionTests
{
    [Fact]
    public void AFieldReferencingTheEngineHardcodedPlayerFormKey_HasNoCheckError()
    {
        FormKey npcKey = default;
        using var fixture = new PluginFixtureBuilder("hardcoded-formkey")
            .WithPlugin("Hardcoded.esp", mod =>
            {
                var npc = mod.Npcs.AddNew("PlayerReferencer");
                var playerHardcodedByTheEngineAndAbsentFromFormLookup = new FormKey(ModKey.FromFileName("Fallout4.esm"), 0x000007);
                npc.Race.SetTo(playerHardcodedByTheEngineAndAbsentFromFormLookup);
                npcKey = npc.FormKey;
            }, origin: "ModA")
            .BuildScattered();
        using var index = Indexes.Reconciled(fixture);
        var key = new PluginAddress("Hardcoded.esp", "ModA");

        var doc = index.DocumentOf(npcKey.ToString(), key);

        var raceField = doc.Fields.Single(f => f.Metadata.Name.Equals("Race", StringComparison.OrdinalIgnoreCase));
        Assert.Null(raceField.CheckError);
    }
}

public class HeaderIndexingTests
{
    private static object? FieldValueOf(RecordDetail doc, string name) =>
        doc.Fields.Single(f => f.Metadata.Name == name).Value;

    private static PluginFixtureData OnePlugin(string prefix, string name, Action<Fallout4Mod>? configure = null) =>
        new PluginFixtureBuilder(prefix)
            .WithPlugin(name, configure)
            .Build();

    private static List<string> MastersOf(RecordDetail header) =>
        [.. Assert.IsType<JsonElement>(FieldValueOf(header, "MasterReferences")).EnumerateArray()
            .Select(e => e.GetProperty("Master").GetString() ?? "")];

    private static RecordDetail Header(OpenedIndex index, string name) =>
        index.DocumentOf(PluginHeader.FormKeyFor(ModKey.FromFileName(name)), new PluginAddress(name, PluginOrigin.DataDirectory));

    private static IReadOnlyList<RecordSummary> HeaderRows(OpenedIndex index, PluginAddress? plugin = null, string? search = null) =>
        index.Queries.GetRecords([PluginHeader.RecordType], plugin, search, limit: 10, offset: 0).Value().Items;

    [Fact]
    public void AFo4Plugin_HasAHeaderDocument_WithSyntheticFormKeyAndHeaderType()
    {
        using var fixture = OnePlugin("header-row", "HeaderTest.esp");
        using var index = Indexes.Reconciled(fixture);

        var header = Header(index, "HeaderTest.esp");

        Assert.Equal("000000:HeaderTest.esp", header.FormKey);
        Assert.Equal("header", header.RecordType);
        Assert.Null(header.EditorId);
        var row = Assert.Single(HeaderRows(index, new PluginAddress(header.Plugin, header.Origin), header.FormKey));
        Assert.Equal(WorkingTreeState.None, row.WorkingTreeState);
    }

    [Fact]
    public void TheHeaderDocumentsBody_IsTheRootDocument()
    {
        using var fixture = OnePlugin("header-body", "BodyTest.esp", mod => mod.ModHeader.Author = "Vault Dweller");
        using var index = Indexes.Reconciled(fixture);

        var body = index.BodyOf("000000:BodyTest.esp", new PluginAddress("BodyTest.esp", PluginOrigin.DataDirectory));

        Assert.Contains("\"ModKey\": \"BodyTest.esp\"", body, StringComparison.Ordinal);
        Assert.Contains("\"GameRelease\": \"Fallout4\"", body, StringComparison.Ordinal);
        Assert.Contains("\"ModHeader\"", body, StringComparison.Ordinal);
        Assert.Contains("\"Author\": \"Vault Dweller\"", body, StringComparison.Ordinal);

        index.SetFilter("SELECT form_key FROM header WHERE \"Author\" = 'Vault Dweller'", "filter.sql");
        Assert.Single(HeaderRows(index));
        index.SetFilter("SELECT form_key FROM records WHERE record_type = 'header' AND json_extract_string(body, '$.Author') = 'Vault Dweller'", "filter.sql");
        Assert.Empty(HeaderRows(index));
    }

    [Fact]
    public void TheHeadersMastersField_ListsTheMastersItsRecordsRequire_InLoadOrder()
    {
        using var fixture = new PluginFixtureBuilder("header-masters")
            .WithPlugin("Zeta.esm", mod => mod.Npcs.AddNew("ZetaNpc"))
            .WithPlugin("Alpha.esm", mod => mod.Keywords.AddNew("AlphaKeyword"))
            .WithPlugin("MastersTest.esp", (mod, masters) =>
            {
                var overridden = mod.Npcs.GetOrAddAsOverride(masters[0].Npcs.Single());
                overridden.Keywords = [masters[1].Keywords.Single().ToLink()];
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        Assert.Equal(["Zeta.esm", "Alpha.esm"], MastersOf(Header(index, "MastersTest.esp")));
    }

    [Fact]
    public void TheHeadersMastersField_LeavesOutAMasterTheBinaryListsButNoRecordRequires()
    {
        using var fixture = new PluginFixtureBuilder("header-unrequired-master")
            .WithPlugin("Required.esm", mod => mod.Npcs.AddNew("RequiredNpc"))
            .WithPlugin("Unrequired.esm")
            .WithPlugin(
                "MastersTest.esp",
                (mod, masters) =>
                {
                    mod.Npcs.GetOrAddAsOverride(masters[0].Npcs.Single());
                    mod.ModHeader.MasterReferences.Add(new MasterReference { Master = masters[0].ModKey });
                    mod.ModHeader.MasterReferences.Add(new MasterReference { Master = masters[1].ModKey });
                },
                writeParams: new BinaryWriteParameters { MastersListContent = MastersListContentOption.NoCheck })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        Assert.Equal(["Required.esm"], MastersOf(Header(index, "MastersTest.esp")));
    }

    [Fact]
    public void TheHeadersMastersField_FollowsTheWorkingTree_OfACompiledPlugin()
    {
        using var fixture = new PluginFixtureBuilder("header-masters-compiled-plugin")
            .WithPlugin("Kept.esm", mod => mod.Npcs.AddNew("KeptNpc"), origin: "KeptMod")
            .WithPlugin("Dropped.esm", mod => mod.Npcs.AddNew("DroppedNpc"), origin: "DroppedMod")
            .WithPlugin(
                "MastersTest.esp",
                (mod, masters) =>
                {
                    foreach (var master in masters) mod.Npcs.GetOrAddAsOverride(master.Npcs.Single());
                },
                origin: "MastersTestMod")
            .BuildScattered()
            .CompiledPlugin();
        using var index = Indexes.Reconciled(fixture);
        var plugin = fixture.Plugins.Single(p => p.Name == "MastersTest.esp");
        var header = PluginHeader.FormKeyFor(ModKey.FromFileName(plugin.Name));
        Assert.Equal(["Kept.esm", "Dropped.esm"], MastersOf(index.DocumentOf(header, plugin.Key)));

        var droppedOverride = index.ListedIn(plugin.Key).Single(d => d.EditorId == "DroppedNpc");
        index.Delete(plugin, index.DocumentOf(droppedOverride.FormKey, plugin.Key));

        Assert.Equal(["Kept.esm"], MastersOf(index.DocumentOf(header, plugin.Key)));
    }

    [Fact]
    public void TheHeadersMastersField_GainsAMasterAnEditedRecordLinksTo()
    {
        using var fixture = new PluginFixtureBuilder("header-masters-edited")
            .WithPlugin("Kept.esm", mod =>
            {
                mod.Npcs.AddNew("KeptNpc");
                mod.Keywords.AddNew("KeptKeyword");
            }, origin: "KeptMod")
            .WithPlugin("Linked.esm", mod => mod.Keywords.AddNew("LinkedKeyword"), origin: "LinkedMod")
            .WithPlugin(
                "MastersTest.esp",
                (mod, masters) => mod.Npcs.GetOrAddAsOverride(masters[0].Npcs.Single()).Keywords = [masters[0].Keywords.Single().ToLink()],
                origin: "MastersTestMod")
            .BuildScattered()
            .CompiledPlugin();
        using var index = Indexes.Reconciled(fixture);
        var plugin = fixture.Plugins.Single(p => p.Name == "MastersTest.esp");
        var keptKeyword = index.ListedIn(fixture.Plugins.Single(p => p.Name == "Kept.esm").Key).Single(d => d.EditorId == "KeptKeyword");
        var linkedKeyword = index.ListedIn(fixture.Plugins.Single(p => p.Name == "Linked.esm").Key).Single(d => d.EditorId == "LinkedKeyword");
        var npc = index.DocumentOf(index.ListedIn(plugin.Key).Single(d => d.EditorId == "KeptNpc").FormKey, plugin.Key);

        index.Edit(plugin, npc, plugin.SourceTextOf(npc).Replace(keptKeyword.FormKey, linkedKeyword.FormKey, StringComparison.Ordinal));

        Assert.Equal(
            ["Kept.esm", "Linked.esm"],
            MastersOf(index.DocumentOf(PluginHeader.FormKeyFor(ModKey.FromFileName(plugin.Name)), plugin.Key)));
    }
}

public sealed partial class InactivePluginProjectionTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _mod;
    private readonly LoadOrderEntry _partner;
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;
    private readonly string _npc;

    public InactivePluginProjectionTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("inactive-projection")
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

    private void Reconcile(bool active) =>
        _index.Reconcile(_holder, _fixture.DataFolder, [_mod with { Enabled = active }, _partner], GameRelease.Fallout4);

    [Fact]
    public void AHandEditWhileNotActive_IsProjectedOnce_AndIsTheRecordTheReadsSeeOnceActive()
    {
        var document = _index.DocumentOf(_npc, _mod.Key);
        Reconcile(active: false);
        _mod.HandEdit(document, "\"FixtureNpc\"", "\"RenamedByHand\"");
        _index.NextCheck();

        var announced = _index.AnnouncedByChecks(_notifications, () => _partner.RenamedByHand(_index));
        Reconcile(active: true);

        Assert.DoesNotContain(announced, Announcements.RowsChanged(_npc));
        Assert.DoesNotContain(announced, Announcements.PluginChanged(_mod));
        Assert.Equal("RenamedByHand", _index.CopyIn(_npc, _mod.Key)?.EditorId);
    }

    [Fact]
    public void ACopyGivenAsText_ReadsWhenOnlyAPluginThatIsNotActiveHoldsItsRecord()
    {
        var text = _index.BodyOf(_npc, _mod.Key);
        Reconcile(active: false);

        Assert.Null(_index.CopyIn(_npc, _mod.Key));
        Assert.NotNull(_index.Queries.GetCompare(_npc, new CopyText(_mod.Key, text)).Value());
    }
}

public sealed class KeyedArrayCompareTests(KeyedArrayCopies copies) : IClassFixture<KeyedArrayCopies>
{
    internal const string BasePlugin = "Base.esm";
    internal const string TopPlugin = "Top.esp";

    private static readonly ModKey Base = ModKey.FromFileName(BasePlugin);
    private static readonly ModKey Top = ModKey.FromFileName(TopPlugin);
    private static readonly FormKey FactionKey = new(Base, 0x801);
    private static readonly FormKey MiscItemKey = new(Base, 0x803);
    private static readonly FormKey ContainerKey = new(Base, 0x810);
    private static readonly FormKey LeveledPackInKey = new(Base, 0x820);
    private static readonly FormKey A = new(Base, 0x900);
    private static readonly FormKey B = new(Base, 0x901);

    internal static void Hold(Fallout4.Fallout4Mod mod, bool reversed)
    {
        mod.Factions.Add(Faction(reversed));
        mod.Containers.Add(Container(reversed));
        mod.MiscItems.Add(MiscItem(reversed));
    }

    private static IEnumerable<T> InOrder<T>(bool reversed, params T[] items) => reversed ? items.Reverse() : items;

    private static Fallout4.Faction Faction(bool reversed) => new(FactionKey, Fallout4.Fallout4Release.Fallout4)
    {
        Relations = [.. InOrder(reversed,
            new Fallout4.Relation { Target = new FormLink<Fallout4.IRelatableGetter>(A), Modifier = 1 },
            new Fallout4.Relation { Target = new FormLink<Fallout4.IRelatableGetter>(B), Modifier = 2 })],
        Ranks = [.. InOrder(reversed, new Fallout4.Rank { Number = 1, Insignia = "a" }, new Fallout4.Rank { Number = 2, Insignia = "b" })],
    };

    private static Fallout4.Container Container(bool reversed) => new(ContainerKey, Fallout4.Fallout4Release.Fallout4)
    {
        Items = [.. InOrder(reversed,
            ItemEntry(A, 1),
            ItemEntry(A, 2),
            ItemEntry(A, 2, new Fallout4.ExtraData { ItemCondition = 0.5f }),
            ItemEntry(A, 2, new Fallout4.ExtraData
            {
                ItemCondition = 0.5f,
                Owner = new Fallout4.NpcOwner { Npc = new FormLink<Fallout4.INpcGetter>(A), Global = new FormLink<Fallout4.IGlobalGetter>(B) },
            }),
            ItemEntry(A, 2, new Fallout4.ExtraData
            {
                ItemCondition = 0.5f,
                Owner = new Fallout4.FactionOwner { Faction = new FormLink<Fallout4.IFactionGetter>(A), RequiredRank = 1 },
            }),
            ItemEntry(B, 1))],
    };

    private static Fallout4.ContainerEntry ItemEntry(FormKey item, int count, Fallout4.ExtraData? data = null) =>
        new() { Item = new Fallout4.ContainerItem { Item = new FormLink<Fallout4.IItemGetter>(item), Count = count }, Data = data };

    private static Fallout4.MiscItem MiscItem(bool reversed) => new(MiscItemKey, Fallout4.Fallout4Release.Fallout4)
    {
        Components = [.. InOrder(reversed,
            new Fallout4.MiscItemComponent { Component = new FormLink<Fallout4.IComponentGetter>(A), Count = 1 },
            new Fallout4.MiscItemComponent { Component = new FormLink<Fallout4.IComponentGetter>(B), Count = 2 })],
        ComponentDisplayIndices = [0, 1],
    };

    internal static IReadOnlyList<LoadOrderEntry> WriteStarfieldPlugins(string folder)
    {
        var master = new Starfield.StarfieldMod(Base, Starfield.StarfieldRelease.Starfield);
        master.LeveledPackIns.Add(LeveledPackIn(reversed: false));
        var basePath = Path.Combine(folder, Base.FileName);
        master.WriteToBinary(basePath);

        var top = new Starfield.StarfieldMod(Top, Starfield.StarfieldRelease.Starfield);
        top.ModHeader.MasterReferences.Add(new MasterReference { Master = Base });
        top.LeveledPackIns.Add(LeveledPackIn(reversed: true));
        var topPath = Path.Combine(folder, Top.FileName);
        top.WriteToBinary(topPath, new BinaryWriteParameters
        {
            MastersListContent = MastersListContentOption.NoCheck,
            MasterFlagsLookup = new Cache<IModMasterStyledGetter, ModKey>(m => m.ModKey) { master },
        });
        return
        [
            new LoadOrderEntry(Base.FileName, basePath, PluginOrigin.DataDirectory, 0, Enabled: true, Winning: true),
            new LoadOrderEntry(Top.FileName, topPath, PluginOrigin.DataDirectory, 1, Enabled: true, Winning: true),
        ];
    }

    private static Starfield.LeveledPackIn LeveledPackIn(bool reversed) => new(LeveledPackInKey, Starfield.StarfieldRelease.Starfield)
    {
        Entries = [.. InOrder(reversed, EntryHeldWhen(1), EntryHeldWhen(2))],
    };

    private static Starfield.LeveledPackInEntry EntryHeldWhen(float comparison)
    {
        var entry = new Starfield.LeveledPackInEntry { Level = 1, Count = 1 };
        entry.Reference.SetTo(A);
        entry.Conditions.Add(new Starfield.ConditionFloat { Data = new Starfield.GetIsIDConditionData(), ComparisonValue = comparison });
        return entry;
    }

    private static readonly Dictionary<string, (Func<KeyedArrayCopies, OpenedIndex> Index, FormKey Record, string[] Arrays, ConflictThis TopCopy, ConflictAll TopCopyAll)> Alignments = new()
    {
        ["an array keyed by one member aligns its elements by that key"] =
            (c => c.Fallout4Index, FactionKey, ["Relations", "Ranks"], ConflictThis.IdenticalToMaster, ConflictAll.NoConflict),
        ["elements sharing a key align in the order their extended key sorts them"] =
            (c => c.Fallout4Index, ContainerKey, ["Items"], ConflictThis.IdenticalToMaster, ConflictAll.NoConflict),
        ["elements sharing a key align in the order an array member of their extended key sorts them"] =
            (c => c.StarfieldIndex, LeveledPackInKey, ["Entries"], ConflictThis.IdenticalToMaster, ConflictAll.NoConflict),
        ["an array xEdit leaves unsorted aligns in sequence"] =
            (c => c.Fallout4Index, MiscItemKey, ["Components"], ConflictThis.Override, ConflictAll.Override),
    };

    public static TheoryData<string> AlignmentPaths => [.. Alignments.Keys];

    [Theory]
    [MemberData(nameof(AlignmentPaths))]
    public void ACopyHoldingItsArraysInAnotherOrder_ReadsAsXEditsAlignmentDoes(string path)
    {
        var (index, record, arrays, topCopy, topCopyAll) = Alignments[path];
        var compare = index(copies).Queries.GetCompare(record.ToString()).Value()
            ?? throw new InvalidOperationException($"Expected {record} to resolve to a compare result.");

        var diffs = compare.Diffs.Where(d => arrays.Contains(d.FieldName)).ToList();
        Assert.Equal(arrays.Order(), diffs.Select(d => d.FieldName).Order());
        Assert.All(diffs, d => Assert.Equal((topCopy, topCopyAll), (d.CellStates[TopPlugin], d.ConflictAll)));
    }
}

public sealed class KeyedArrayCopies : IDisposable
{
    private readonly PluginFixtureData _fallout4Plugins;
    private readonly ScratchDirectory _starfieldPlugins = new("medit-starfield-keyed-arrays-");

    public KeyedArrayCopies()
    {
        _fallout4Plugins = new PluginFixtureBuilder("medit-keyed-array-compare")
            .WithPlugin(KeyedArrayCompareTests.BasePlugin, mod => KeyedArrayCompareTests.Hold(mod, reversed: false))
            .WithPlugin(KeyedArrayCompareTests.TopPlugin, mod => KeyedArrayCompareTests.Hold(mod, reversed: true))
            .Build();
        Fallout4Index = Indexes.Reconciled(_fallout4Plugins);

        var holder = new LoadOrderHolder();
        StarfieldIndex = Indexes.Open(holder);
        StarfieldIndex.Reconcile(holder, _starfieldPlugins.Path, KeyedArrayCompareTests.WriteStarfieldPlugins(_starfieldPlugins.Path), GameRelease.Starfield);
    }

    internal OpenedIndex Fallout4Index { get; }

    internal OpenedIndex StarfieldIndex { get; }

    public void Dispose()
    {
        Fallout4Index.Dispose();
        StarfieldIndex.Dispose();
        _fallout4Plugins.Dispose();
        _starfieldPlugins.Dispose();
    }
}

public sealed class LinkResolutionTests
{
    private static readonly PluginAddress OverKey = new("Over.esp", PluginOrigin.DataDirectory);
    private const string ExpectedKeywordErrors =
        "[1]: [FFFFFF:BASE.esm] <Error: Could not be resolved>; [2]: Found a RACE reference, expected: KYWD";

    [Theory]
    [InlineData(0)]
    [InlineData(300)]
    public void ALinkResolvesToItsWinnerByFilenameIgnoringCase_ADanglingOneDoesNot_AndAWrongTypeIsNamed_HoweverManyLinksTheRecordCarries(int moreKeywords)
    {
        var masterInAnotherCase = ModKey.FromFileName("BASE.ESM");
        FormKey npc = default;
        var linkedKeyword = "";
        var dangling = new FormKey(masterInAnotherCase, 0xFFFFFF).ToString();
        var linkedRace = "";
        using var fixture = new PluginFixtureBuilder($"link-resolution-{moreKeywords}")
            .WithPlugin("Base.esm", mod =>
            {
                mod.Keywords.AddNew("LinkedKeyword");
                mod.Races.AddNew("LinkedRace");
                for (var i = 0; i < moreKeywords; i++) mod.Keywords.AddNew($"MoreKeyword{i}");
            })
            .WithPlugin("Patch.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = built[0].ModKey });
                mod.Keywords.GetOrAddAsOverride(built[0].Keywords.First()).EditorID = "WinningKeyword";
            })
            .WithPlugin("Over.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = masterInAnotherCase });
                var keywords = built[0].Keywords.Select(k => new FormKey(masterInAnotherCase, k.FormKey.ID)).ToList();
                linkedKeyword = keywords[0].ToString();
                linkedRace = new FormKey(masterInAnotherCase, built[0].Races.First().FormKey.ID).ToString();
                var linker = mod.Npcs.AddNew("Linker");
                npc = linker.FormKey;
                linker.Keywords =
                [
                    new FormLink<IKeywordGetter>(keywords[0]),
                    new FormLink<IKeywordGetter>(FormKey.Factory(dangling)),
                    new FormLink<IKeywordGetter>(FormKey.Factory(linkedRace)),
                    .. keywords.Skip(1).Select(k => new FormLink<IKeywordGetter>(k)),
                ];
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);
        var linker = npc.ToString();
        Assert.Contains(linkedKeyword, index.BodyOf(linker, OverKey), StringComparison.Ordinal);

        Assert.Equal(ExpectedKeywordErrors, KeywordErrors(index.DocumentOf(linker, OverKey)));
        Assert.Equal(ExpectedKeywordErrors, KeywordErrors(Assert.Single(index.StackOf(linker))));
        Assert.Equal(ExpectedKeywordErrors, KeywordErrors(index.Queries.GetWinner(linker).Value()
            ?? throw new InvalidOperationException("Expected the linker to have a winner.")));

        Assert.Equal(
            new FormKeyResolution(FormKeyResolutionState.ResolvedWrongType, "kywd", "WinningKeyword"),
            index.ResolutionOf(linker, OverKey, linkedKeyword));
        Assert.Equal(FormKeyResolutionState.Unresolved, index.ResolutionOf(linker, OverKey, dangling).State);
        Assert.Equal(
            new FormKeyResolution(FormKeyResolutionState.ResolvedValidType, "race", "LinkedRace"),
            index.ResolutionOf(linker, OverKey, linkedRace));
    }

    private static string? KeywordErrors(RecordDetail document) =>
        document.Fields.Single(f => f.Metadata.Name == "Keywords").CheckError;
}

public sealed class LoadOrderFormIdKeyOrderTests
{
    private const string BasePlugin = "Base.esm";
    private const string LightPlugin = "Light.esl";
    private const string TopPlugin = "Top.esp";

    private static readonly FormKey ContainerKey = new(ModKey.FromFileName(BasePlugin), 0x800);

    private static readonly FormKey InBase = new(ModKey.FromFileName(BasePlugin), 0x900);
    private static readonly FormKey InLight = new(ModKey.FromFileName(LightPlugin), 0x801);
    private static readonly FormKey InTop = new(ModKey.FromFileName(TopPlugin), 0x800);
    private static readonly FormKey InUnloaded = new(ModKey.FromFileName("Unloaded.esp"), 0x700);
    private static readonly FormKey InOtherUnloaded = new(ModKey.FromFileName("Other.esp"), 0x600);
    private static readonly FormKey InLightBeyondItsSpace = new(ModKey.FromFileName(LightPlugin), 0x1001);

    private sealed record Placed(string Plugin, params Func<ContainerEntry>[] Items);

    private static CompareResult CompareOf(params Placed[] placed)
    {
        var builder = new PluginFixtureBuilder("medit-load-order-formid");
        foreach (var plugin in placed)
        {
            builder.WithPlugin(plugin.Plugin, mod => mod.Containers.Set(
                new Container(ContainerKey, Fallout4Release.Fallout4) { Items = [.. plugin.Items.Select(entry => entry())] }));
        }
        using var fixture = builder.Build();
        using var index = Indexes.Reconciled(fixture);
        return index.Queries.GetCompare(ContainerKey.ToString()).Value()
            ?? throw new InvalidOperationException($"Expected {ContainerKey} to resolve to a compare result.");
    }

    private static IReadOnlyList<FieldDiff> ItemRows(Func<ContainerEntry>[] inLight, Func<ContainerEntry>[] inTop) =>
        CompareOf(new Placed(BasePlugin), new Placed(LightPlugin, inLight), new Placed(TopPlugin, inTop))
            .Diffs.Single(d => d.FieldName == "Items").Children ?? [];

    private static Func<ContainerEntry> Entry(FormKey item, FormKey? owner = null) => () => new()
    {
        Item = new ContainerItem { Item = new FormLink<IItemGetter>(item), Count = 1 },
        Data = owner is { } npc ? new ExtraData { Owner = new NpcOwner { Npc = new FormLink<INpcGetter>(npc) } } : null,
    };

    [Fact]
    public void AKeyedArraysRows_ReadInTheLoadOrderFormIdOrderOfTheirKeys_FullPluginsBeforeLightOnes()
    {
        var rows = ItemRows([], [Entry(InTop), Entry(InLight), Entry(InBase)]);

        Assert.Equal([InBase.ToString(), InTop.ToString(), InLight.ToString()], rows.Select(r => r.FieldName));
    }

    [Fact]
    public void KeysOfPluginsTheGameDoesNotLoad_ReadAfterEveryLoadedOne_InTheOrderOfTheirText()
    {
        var rows = ItemRows([], [Entry(InUnloaded), Entry(InTop), Entry(InOtherUnloaded), Entry(InBase)]);

        Assert.Equal(
            [InBase.ToString(), InTop.ToString(), InOtherUnloaded.ToString(), InUnloaded.ToString()], rows.Select(r => r.FieldName));
    }

    [Fact]
    public void EntriesAtOneKey_PairInTheLoadOrderFormIdOrderOfTheirOwners()
    {
        var ownedInBase = Entry(InBase, owner: InBase);
        var ownedInLight = Entry(InBase, owner: InLight);

        var rows = ItemRows([ownedInLight, ownedInBase], [ownedInBase]);

        var paired = rows.Single(r => r.Indexes?.ContainsKey(TopPlugin) == true);
        Assert.Equal(1, paired.Indexes?[LightPlugin]);
    }

    [Fact]
    public void AKeyBeyondItsPluginsSpace_HasNoLoadOrderFormId_AndNeverTakesAnotherRecordsPlace()
    {
        var rows = ItemRows([], [Entry(InLightBeyondItsSpace), Entry(InLight)]);

        Assert.Equal([InLight.ToString(), InLightBeyondItsSpace.ToString()], rows.Select(r => r.FieldName));
    }

    [Fact]
    public void EachColumnsLoadIndex_CountsAmongItsOwnKind_AFullOneInHex_ALightOneAfterFE()
    {
        var compare = CompareOf(new Placed(BasePlugin), new Placed(LightPlugin), new Placed(TopPlugin));

        Assert.Equal(["00", "FE:000", "01"], compare.Overrides.Select(o => o.LoadIndex));
    }
}

public sealed partial class LoadOrderIndexingTests
{
    private static ScatteredFixtureData TwoProvidersOfSharedNpcDefinedInAEsmAndOverriddenInBEsp(string prefix) =>
        new PluginFixtureBuilder(prefix)
            .WithPlugin("A.esm", mod => mod.Npcs.AddNew("SharedNPC"))
            .WithPlugin("B.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("A.esm") });
                mod.Npcs.Set(built[0].Npcs.First().DeepCopy());
            })
            .BuildScattered();

    private static void Reconcile(OpenedIndex indexer, LoadOrderHolder holder, ScatteredFixtureData fx, IReadOnlyList<LoadOrderEntry>? plugins = null) =>
        indexer.Reconcile(holder, fx.DataFolder, plugins ?? fx.Plugins, GameRelease.Fallout4, fx.InstanceRoot);

    private static string SharedNpc(OpenedIndex indexer) =>
        indexer.Queries.GetRecords(["npc_"], new PluginAddress("A.esm", PluginOrigin.DataDirectory), search: null, limit: 10, offset: 0).Value()
            .Items.Single().FormKey;

    private static string WinnerOf(OpenedIndex indexer, string formKey) =>
        indexer.StackOf(formKey).Single(copy => copy.IsWinner).Plugin;

    private static IReadOnlyDictionary<PluginAddress, PluginResponse> OpenedPlugins(OpenedIndex indexer) =>
        indexer.Queries.GetPlugins().Value().ToDictionary(row => row.KeyOf(), row => row, PluginAddress.Comparer);

    [Fact]
    public void AReDerivationAfterASnapshotMovedTheWinners_TakesItsWinnersFromTheHolder_NotFromThePluginsItHasOpen()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProvidersOfSharedNpcDefinedInAEsmAndOverriddenInBEsp("indexer-winners-from-holder");
        using var indexer = Indexes.Open(holder);
        Reconcile(indexer, holder, fx);
        var npc = SharedNpc(indexer);
        Assert.Equal("B.esp", WinnerOf(indexer, npc));

        var b = fx.Plugins.Single(p => p.Name == "B.esp");
        Reconcile(indexer, holder, fx, [.. fx.Plugins.Select(p => p.Name == "B.esp" ? p with { Winning = false } : p)]);
        PluginBinaries.Touch(b.Path);
        indexer.NextCheck();

        Assert.Equal("A.esm", WinnerOf(indexer, npc));
    }
}

public sealed partial class LoadOrderLocalizedTests
{
    [Fact]
    public void ALocalizedPluginWhoseStringsChangedBetweenSessions_IsReadAgainAtLoad()
    {
        using var data = LocalizedDoor("load-order-localized-sessions", out var doorFormKey);
        var holder = new LoadOrderHolder();
        using (var cold = Indexes.Open(holder)) cold.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        StringsOfADoorNamed("The New Door", Path.Combine(data.DataFolder, "Strings"));

        using var warm = Indexes.Open(holder);
        warm.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        var name = Assert.Single(warm.CopyIn(doorFormKey.ToString(), DataCopy).Require().Fields, f => f.Metadata.Name == "Name");
        Assert.Contains("The New Door", name.Value?.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void ALocalizedPluginWhoseStringsAreRewrittenInPlace_IsReadAgainWithThem()
    {
        using var data = LocalizedDoor("load-order-localized-rewritten", out var doorFormKey);
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        StringsOfADoorNamed("The New Door", Path.Combine(data.DataFolder, "Strings"));

        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        var name = Assert.Single(index.CopyIn(doorFormKey.ToString(), DataCopy).Require().Fields, f => f.Metadata.Name == "Name");
        Assert.Contains("The New Door", name.Value?.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void ALocalizedPluginWhoseStringsTheGameReadsAreRewrittenInPlace_IsReadAgainWithThem()
    {
        using var data = LocalizedDoor("load-order-localized-game-rewritten", out var doorFormKey);
        var translation = StringsMovedIntoATranslation(data);
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Receive(holder, SnapshotOf(data, data.Plugins, translation));
        StringsOfADoorNamed("The New Door", Path.GetDirectoryName(translation[0]).Require());

        index.Receive(holder, SnapshotOf(data, data.Plugins, translation));

        var name = Assert.Single(index.CopyIn(doorFormKey.ToString(), DataCopy).Require().Fields, f => f.Metadata.Name == "Name");
        Assert.Contains("The New Door", name.Value?.ToString(), StringComparison.Ordinal);
    }

    private static void ReceiveInLanguage(OpenedIndex index, LoadOrderHolder holder, PluginFixtureData data, Language language)
    {
        var before = index.Sequence;
        index.Receive(holder, SnapshotOf(data, data.Plugins, gameReads: [], language: language));
        Waits.Reached(() => index.Sequence > before, "the sequence moving");
        Waits.Reached(() => index.Status.State != LoadOrderState.Reconciling, "the reconcile");
    }

    private static PluginFixtureData LocalizedTree()
    {
        var data = new PluginFixtureBuilder("load-order-localized-tree")
            .WithPlugin("Tree.esp", mod =>
            {
                mod.UsingLocalization = true;
                mod.Activators.AddNew("MainLever").Name = new TranslatedString(
                    Language.English,
                    new KeyValuePair<Language, string>(Language.French, "Levier"),
                    new KeyValuePair<Language, string>(Language.English, "Lever"));
            }, origin: "Tree")
            .Build();
        SourceMods.Init(data.Plugins.Single());
        return data;
    }

    private static string? TreeNameIn(OpenedIndex index, LoadOrderHolder holder, PluginFixtureData data, Language language)
    {
        index.Receive(holder, SnapshotOf(data, data.Plugins, gameReads: [], instanceRoot: data.InstanceRoot, language: language));
        return index.Queries.GetRecords(["acti"], data.Plugins.Single().Key, search: null, limit: 10, offset: 0).Value().Items.Single().FullName;
    }

    private sealed class StatusWatchingAdapter : DelegatingPluginAdapter
    {
        public StatusWatchingAdapter() : base(TestAdapters.Mutagen()) { }

        public OpenedIndex? Index { get; set; }
        public ConcurrentQueue<(bool SequenceMoved, LoadOrderState State)> Seen { get; } = new();
        public long Settled { get; set; }

        public override void KeepStateOf(IReadOnlySet<string> pluginPaths)
        {
            Watch();
            base.KeepStateOf(pluginPaths);
        }

        public override Answer<IPluginDocuments, PluginFailure> OpenDocuments(
            ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas, PluginStrings strings)
        {
            Watch();
            return base.OpenDocuments(modPath, loadOrder, schemas, strings);
        }

        private void Watch()
        {
            var index = Index ?? throw new InvalidOperationException("Expected the adapter's Index to be set before any reconcile.");
            Seen.Enqueue((index.Sequence > Settled, index.Status.State));
        }
    }

    private static readonly PluginAddress DataCopy = new("Fixture.esp", PluginOrigin.DataDirectory);

    private static PluginFixtureData LocalizedDoor(
        string name, out FormKey doorFormKey, Func<PluginFixtureBuilder, PluginFixtureBuilder>? withTheRest = null)
    {
        FormKey door = default;
        var builder = new PluginFixtureBuilder(name)
            .WithPlugin("Fixture.esp", mod =>
            {
                var added = mod.Doors.AddNew("MainDoor");
                added.Name = new TranslatedString(Language.English, "The Big Door");
                mod.UsingLocalization = true;
                door = added.FormKey;
            });
        var data = (withTheRest?.Invoke(builder) ?? builder).Build();
        doorFormKey = door;
        return data;
    }

    private static string[] StringsMovedIntoATranslation(PluginFixtureData data)
    {
        var translation = Path.Combine(data.DataFolder, "..", "Translation", "Strings");
        Directory.CreateDirectory(Path.GetDirectoryName(translation).Require());
        Directory.Move(Path.Combine(data.DataFolder, "Strings"), translation);
        return [.. Directory.EnumerateFiles(translation)];
    }

    private static void StringsOfADoorNamed(string doorName, string stringsFolder)
    {
        using var scratch = new ScratchDirectory("load-order-localized-new-strings-");
        var mod = new Mutagen.Bethesda.Fallout4.Fallout4Mod(ModKey.FromFileName("Fixture.esp"), Mutagen.Bethesda.Fallout4.Fallout4Release.Fallout4)
        {
            UsingLocalization = true,
        };
        mod.Doors.AddNew("MainDoor").Name = new TranslatedString(Language.English, doorName);
        ((IModGetter)mod).WriteToBinary(Path.Combine(scratch.Path, "Fixture.esp"));
        foreach (var file in Directory.EnumerateFiles(Path.Combine(scratch.Path, "Strings")))
            File.Copy(file, Path.Combine(stringsFolder, Path.GetFileName(file)), overwrite: true);
    }

    private static LoadOrderSnapshot SnapshotOf(
        PluginFixtureData data, IReadOnlyList<LoadOrderEntry> plugins, string[] gameReads, string? instanceRoot = null,
        Language language = Language.English) =>
        new(data.DataFolder, instanceRoot, GameRelease.Fallout4, SnapshotPlugins.Of(plugins), SnapshotPlugins.Active(plugins),
            SnapshotPlugins.LoadedWithNoLine(plugins), [], [], [.. gameReads.Select(HandedStrings.Stamped)], [], language);

    [Fact]
    public void ComparingCopiesOfARecordWhoseStringsFilesAreMissing_CarriesEachColumnsStringsFileOnItsName()
    {
        var holder = new LoadOrderHolder();
        using (var data = LocalizedDoor("load-order-localized-missing-compare", out var doorFormKey, builder => builder
            .WithPlugin("Other.esp", (mod, built) =>
            {
                mod.UsingLocalization = true;
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = built[0].ModKey });
                var copy = (Mutagen.Bethesda.Fallout4.Door)built[0].Doors.Single().DeepCopy();
                copy.Name = new TranslatedString(Language.English, "The Other Door");
                mod.Doors.Set(copy);
            })))
        {
            Directory.Delete(Path.Combine(data.DataFolder, "Strings"), recursive: true);

            using var index = Indexes.Open(holder);
            index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4);

            var compare = index.Queries.GetCompare(doorFormKey.ToString()).Value().Require();
            var name = Assert.Single(compare.Diffs, diff => diff.FieldName == "Name");
            Assert.Equal(
                ["Fixture_en.STRINGS, Fixture_en.ILSTRINGS, Fixture_en.DLSTRINGS", "Other_en.STRINGS, Other_en.ILSTRINGS, Other_en.DLSTRINGS"],
                name.CheckErrors.Require().OrderBy(entry => entry.Key, StringComparer.Ordinal).Select(entry => entry.Value));
        }
    }
}

public sealed partial class ManyRecordsMemoryTests : IDisposable
{
    private const string Master = "Master.esm";
    private const string Copies = "Copies.esp";
    private const string Script = "Ns:Attached";
    private const long MemoryLimit = 128_000_000;
    private const int Records = 400;
    private const int UnspillableNameLength = 100_000;
    private const int AnEighthOfMemoryNameLength = 8_000_000;

    private static readonly PluginAddress Mastered = new(Master, PluginOrigin.DataDirectory);
    private static readonly PluginAddress Copier = new(Copies, PluginOrigin.DataDirectory);

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("many-records-memory")
        .WithPlugin(Master).WithPlugin(Copies).Build();

    public void Dispose() => _fixture.Dispose();

    private static string FormKeyOf(int i) => $"{0x800 + i:X6}:{Master}";

    private static IEnumerable<PluginDocument> Items(IReadOnlyList<int> nameLengths, char letter) => nameLengths.Select((nameLength, i) =>
        new PluginDocument("misc", FormKeyOf(i), $$$"""
            {"FormKey": "{{{FormKeyOf(i)}}}", "EditorID": "Item{{{i}}}", "Name": "{{{new string(letter, nameLength)}}}",
             "VirtualMachineAdapter": {"Scripts": [{"Name": "{{{Script}}}"}]}}
            """));

    private OpenedIndex Reconciled(params int[] nameLengths) =>
        Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter(
            (Master, () => Items(nameLengths, 'x')),
            (Copies, () => Items(nameLengths, 'y'))), memoryLimit: MemoryLimit);

    public static TheoryData<int[]> NameLengths => new()
    {
        Enumerable.Repeat(UnspillableNameLength, Records).ToArray(),
        new[] { AnEighthOfMemoryNameLength, UnspillableNameLength, AnEighthOfMemoryNameLength },
    };

    [Theory]
    [MemberData(nameof(NameLengths))]
    public void RecordsWhoseCopiesNoSortHoldsAtOnce_AreEachAnsweredWhole(int[] nameLengths)
    {
        using var index = Reconciled(nameLengths);
        var formKeys = nameLengths.Select((_, i) => FormKeyOf(i)).ToList();

        var answer = index.Queries.GetCopyStates(formKeys, Copier).Value();

        Assert.Equal(formKeys, answer.Select(record => record.FormKey));
        Assert.All(answer, record => Assert.Equal(
            [(Mastered, ConflictThis.Master), (Copier, ConflictThis.Override)],
            record.Copies.Select(copy => (copy.Plugin, copy.ConflictThis))));
    }
}

public sealed partial class ParseFailedRecordTests
{
    private const string Origin = "ParseFailedFixtureMod";
    private static readonly string PerkWhoseEntryPointParameterFlagsMutagenRefuses = MisshapedPerkPlugin.FormKey;
    private const string Diagnosis = "did not have expected parameter type flag";

    [Fact]
    public void AnUnreadableRecord_IsListedAndComparedWithItsDiagnosis_AndTheReadableOnesBesideItCarryNone()
    {
        using var scratch = Scratch.Misshaped();

        var perks = Perks(scratch);
        var readable = perks.Where(r => r.FormKey != PerkWhoseEntryPointParameterFlagsMutagenRefuses).ToList();
        var compared = Assert.Single(scratch.Index.StackOf(PerkWhoseEntryPointParameterFlagsMutagenRefuses));

        Assert.Contains(Diagnosis, perks.Single(r => r.FormKey == PerkWhoseEntryPointParameterFlagsMutagenRefuses).ParseDiagnosis);
        Assert.NotEmpty(readable);
        Assert.All(readable, r => Assert.Null(r.ParseDiagnosis));
        Assert.Equal(MisshapedPerkPlugin.EditorId, compared.EditorId);
        Assert.Contains(Diagnosis, compared.ParseDiagnosis);
        Assert.Null(Assert.Single(scratch.Index.StackOf(readable[0].FormKey)).ParseDiagnosis);
    }

    private static IReadOnlyList<RecordSummary> Perks(Scratch scratch) =>
        scratch.Index.Queries.GetRecords(["perk"], scratch.Plugin, search: null, limit: 1000, offset: 0).Value().Items;

    private static class CorruptGroupFixture
    {
        internal const string PluginName = "CorruptGroup.esp";

        internal static string BuildWithANpcSignatureMangledSoMutagensLocationScanThrowsBeforeYieldingAnyNpc(ScratchDirectory directory)
        {
            var path = Path.Combine(directory.Path, PluginName);
            var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
            mod.Npcs.AddNew("TheNpc");
            mod.Weapons.AddNew("TheWeapon");
            mod.WriteToBinary(path);

            var bytes = File.ReadAllBytes(path);
            var npcSignatureOffsetsTheFirstBeingTheGroupHeadersContainedTypeAndTheSecondTheRecordItself = new List<int>();
            for (var i = 0; i + 4 <= bytes.Length; i++)
            {
                if (bytes[i] == 'N' && bytes[i + 1] == 'P' && bytes[i + 2] == 'C' && bytes[i + 3] == '_')
                    npcSignatureOffsetsTheFirstBeingTheGroupHeadersContainedTypeAndTheSecondTheRecordItself.Add(i);
            }
            bytes[npcSignatureOffsetsTheFirstBeingTheGroupHeadersContainedTypeAndTheSecondTheRecordItself[1]] = (byte)'X';
            File.WriteAllBytes(path, bytes);
            return path;
        }
    }

    private sealed class Scratch : IDisposable
    {
        private readonly ScratchDirectory _dataFolder = new("medit-parsefail-data-");
        private readonly ScratchDirectory _modFolder = new("medit-parsefail-mod-");

        public OpenedIndex Index { get; }
        public PluginAddress Plugin { get; }

        internal static Scratch Misshaped(bool active = true)
        {
            using var sources = new ScratchDirectory("medit-parsefail-source-");
            MisshapedPerkPlugin.Plugin.WriteInto(sources.Path);
            return new Scratch(Path.Combine(sources.Path, MisshapedPerkPlugin.FileName), MisshapedPerkPlugin.FileName, active);
        }

        public Scratch(string sourcePath, string fixtureFileName, bool active = true)
        {
            Plugin = new PluginAddress(fixtureFileName, Origin);
            var pluginPath = Path.Combine(_modFolder, fixtureFileName);
            File.Copy(sourcePath, pluginPath);

            var inputs = new List<LoadOrderEntry>();
            using (var overlay = Fallout4Mod.CreateFromBinaryOverlay(
                new ModPath(ModKey.FromFileName(fixtureFileName), pluginPath), Fallout4Release.Fallout4))
            {
                foreach (var master in overlay.ModHeader.MasterReferences)
                {
                    var emptyStubOfADeclaredMasterBecauseTheIndexNeedsTheNamePresentNotTheContent = Path.Combine(_dataFolder, master.Master.FileName);
                    new Fallout4Mod(master.Master, Fallout4Release.Fallout4).WriteToBinary(emptyStubOfADeclaredMasterBecauseTheIndexNeedsTheNamePresentNotTheContent);
                    inputs.Add(new LoadOrderEntry(master.Master.FileName, emptyStubOfADeclaredMasterBecauseTheIndexNeedsTheNamePresentNotTheContent, "Stubs", inputs.Count, Enabled: true, Winning: true));
                }
            }
            inputs.Add(new LoadOrderEntry(fixtureFileName, pluginPath, Origin, inputs.Count, Enabled: active, Winning: true));

            Index = Indexes.Reconciled(_dataFolder, inputs);
        }

        public void Dispose()
        {
            Index.Dispose();
            _modFolder.Dispose();
            _dataFolder.Dispose();
        }
    }
}

public sealed class PartialFormCompareTests(PartialFormCompareTests.ThreeCopies copies) : IClassFixture<PartialFormCompareTests.ThreeCopies>
{
    private const int PartialFormBit = 0x0000_4000;
    private const float MasterWaterHeight = 100f;
    private const float OverrideOwnWaterHeightDifferingSoTheExclusionIsPartialFormsNotAgreement = 999f;

    public sealed class ThreeCopies : IDisposable
    {
        private readonly PluginFixtureData _fixture;

        public ThreeCopies()
        {
            Cell? baseCell = null;
            Cell? contestedCell = null;
            PlacedObject? refr = null;
            _fixture = new PluginFixtureBuilder("medit-partial-form-compare")
                .WithPlugin("Base.esm", mod =>
                {
                    var template = mod.LightingTemplates.AddNew("Template");
                    baseCell = new Cell(mod) { EditorID = "TestCell", WaterHeight = MasterWaterHeight };
                    baseCell.LightingTemplate.SetTo(template);
                    contestedCell = new Cell(mod) { EditorID = "ContestedCell", WaterHeight = 1f };
                    mod.AddInteriorCells(baseCell, contestedCell);
                })
                .WithPlugin("Partial.esp", mod =>
                {
                    var partial = PartialCopyOf(baseCell.Require());
                    refr = new PlacedObject(mod) { EditorID = "TestRef", Scale = 1f };
                    partial.Temporary.Add(refr);
                    mod.AddInteriorCells(partial, PartialCopyOf(contestedCell.Require()));
                })
                .WithPlugin("Top.esp", mod =>
                {
                    var winner = contestedCell.Require().DeepCopy();
                    winner.WaterHeight = 5f;
                    mod.AddInteriorCells(winner);
                })
                .Build();
            Index = Indexes.Reconciled(_fixture);
            (CellKey, ContestedCellKey, RefKey) = (baseCell.Require().FormKey, contestedCell.Require().FormKey, refr.Require().FormKey);
        }

        internal OpenedIndex Index { get; }

        internal FormKey CellKey { get; }

        internal FormKey ContestedCellKey { get; }

        internal FormKey RefKey { get; }

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }

    private readonly OpenedIndex _index = copies.Index;
    private readonly FormKey _cellKey = copies.CellKey;
    private readonly FormKey _contestedCellKey = copies.ContestedCellKey;
    private readonly FormKey _refKey = copies.RefKey;

    private static Cell PartialCopyOf(Cell cell)
    {
        var copy = cell.DeepCopy();
        copy.MajorRecordFlagsRaw |= PartialFormBit;
        copy.WaterHeight = OverrideOwnWaterHeightDifferingSoTheExclusionIsPartialFormsNotAgreement;
        return copy;
    }

    private CompareResult Compare(FormKey record) =>
        _index.Queries.GetCompare(record.ToString()).Value() ?? throw new InvalidOperationException($"Expected {record} to compare.");

    [Theory]
    [InlineData("Base.esm", false)]
    [InlineData("Partial.esp", true)]
    public void AColumn_IsPartialForm_ExactlyWhenItsCopyCarriesThePartialFormFlag(string plugin, bool partialForm)
    {
        Assert.Equal(partialForm, Compare(_cellKey).Overrides.Single(o => o.Plugin == plugin).IsPartialForm);
    }

    [Fact]
    public void APartialFormCopysOwnField_HasNoCellStateInItsColumn_AndNoConflict()
    {
        var waterHeight = Compare(_cellKey).Diffs.Single(d => d.FieldName == "WaterHeight");

        Assert.Equal(ConflictAll.NoConflict, waterHeight.ConflictAll);
        Assert.DoesNotContain("Partial.esp", waterHeight.CellStates.Keys);
    }

    [Fact]
    public void APartialFormCopysOwnField_ShowsItsValue_ThoughTheGameIgnoresIt()
    {
        var waterHeight = Compare(_cellKey).Diffs.Single(d => d.FieldName == "WaterHeight");

        Assert.Equal(
            OverrideOwnWaterHeightDifferingSoTheExclusionIsPartialFormsNotAgreement,
            Assert.IsType<JsonElement>(waterHeight.Values["Partial.esp"]).GetSingle());
    }

    [Fact]
    public void APartialFormCopysOwnField_IsWonByTheMaster_NotByTheRecordWideWinnerTheCopyIs()
    {
        var waterHeight = Compare(_cellKey).Diffs.Single(d => d.FieldName == "WaterHeight");

        Assert.Equal("Base.esm", waterHeight.WinnerColumn);
        Assert.Equal(MasterWaterHeight, Assert.IsType<JsonElement>(waterHeight.Values["Base.esm"]).GetSingle());
    }

    [Fact]
    public void ARecordComparedWithItsPartialFormCopy_IsNoConflictOnTheCopysOwnField_ThoughItsValueDiffers()
    {
        var copies = new[] { "Base.esm", "Partial.esp" }
            .Select(plugin => new RecordCopy(_cellKey.ToString(), new PluginAddress(plugin, PluginOrigin.DataDirectory)))
            .ToList();

        var waterHeight = _index.Queries.GetCompareRecords(copies).Compared().Diffs.Single(d => d.FieldName == "WaterHeight");

        Assert.Equal(ConflictAll.NoConflict, waterHeight.ConflictAll);
    }

    [Fact]
    public void APartialFormCopysOwnField_NeitherWinsNorLoses_BetweenTheMasterAndALaterCopy()
    {
        var waterHeight = Compare(_contestedCellKey).Diffs.Single(d => d.FieldName == "WaterHeight");

        Assert.DoesNotContain("Partial.esp", waterHeight.CellStates.Keys);
        Assert.Equal(ConflictThis.Override, waterHeight.CellStates["Top.esp"]);
    }

    [Fact]
    public void APartialFormCopy_ReportsNoUnsetLinkCheckError_ForAnExclusionIsNotTheRecordSayingTheLinkIsUnset()
    {
        Assert.Null(Compare(_cellKey).Diffs.Single(d => d.FieldName == "LightingTemplate").CheckErrors);
    }

    [Fact]
    public void APartialFormCopysEditorID_TakesPartInTheComparison_AsItsOwnFieldsDoNot()
    {
        var editorId = Compare(_cellKey).Diffs.Single(d => d.FieldName == "EditorID");

        Assert.Equal(ConflictThis.IdenticalToMaster, editorId.CellStates["Partial.esp"]);
        Assert.Equal("TestCell", Assert.IsType<JsonElement>(editorId.Values["Partial.esp"]).GetString());
    }

    [Fact]
    public void ARefAPartialFormCopyIntroduces_IsItsOnlyCopy()
    {
        var compare = Compare(_refKey);

        Assert.Equal(ConflictAll.OnlyOne, compare.ConflictAll);
        Assert.Equal("Partial.esp", Assert.Single(compare.Overrides).Plugin);
    }

    private static Dictionary<string, FieldDiff> PartialFormOverride() =>
        ComparedCopies.Of<Worldspace>(
                world => world.LodWaterHeight = MasterWaterHeight,
                world =>
                {
                    world.MajorRecordFlagsRaw |= PartialFormBit;
                    world.LodWaterHeight = OverrideOwnWaterHeightDifferingSoTheExclusionIsPartialFormsNotAgreement;
                })
            .Diffs.ToDictionary(d => d.FieldName, StringComparer.Ordinal);

    [Fact]
    public void APartialFormCopysHeaderMembers_TakePart_WhereItsOwnFieldsDoNot()
    {
        var diffs = PartialFormOverride();

        var flags = diffs["MajorRecordFlagsRaw"];
        Assert.Equal(PartialFormBit, Assert.IsType<JsonElement>(flags.Values["B.esp"]).GetInt32());
        Assert.Equal(ConflictThis.Override, flags.CellStates["B.esp"]);
        Assert.DoesNotContain("B.esp", diffs["LodWaterHeight"].CellStates.Keys);
    }

    [Fact]
    public void AHeaderMemberNoCopySpells_StillHasItsRow()
    {
        var version2 = PartialFormOverride()["Version2"];

        Assert.Equal(2, version2.Values.Count);
        Assert.All(version2.Values.Values, Assert.Null);
    }
}

public sealed partial class PluginAddressComparisonTests
{
    [Fact]
    public void APointReadUnderAnotherCase_AnswersTheRecord()
    {
        Assert.Equal("FromCased", _index.Queries.GetWinner(UnderAnotherCase("FromCased")).Value()?.EditorId);
    }

    [Fact]
    public void ACopyReadUnderAnotherCase_AnswersThePluginsCopy()
    {
        Assert.Equal("FromCased", _index.CopyIn(UnderAnotherCase("FromCased"), OtherCase)?.EditorId);
    }

    [Fact]
    public void AnOverrideStackUnderAnotherCase_HoldsThePluginsCopy()
    {
        Assert.Single(_index.StackOf(UnderAnotherCase("FromCased")));
    }
}

public class PluginParticipationTests
{
    private static PluginFixtureData SharedNpcFixture(string prefix, out FormKey npcKey, bool pluginBEnabled = true)
    {
        FormKey key = default;
        var fixture = new PluginFixtureBuilder(prefix)
            .WithPlugin("PluginA.esm", mod => key = mod.Npcs.AddNew("SharedNPC").FormKey)
            .WithPlugin("PluginB.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("PluginA.esm") });
                mod.Npcs.Set(built[0].Npcs.First().DeepCopy());
            }, enabled: pluginBEnabled)
            .Build();
        npcKey = key;
        return fixture;
    }

    private static IReadOnlyList<LoadOrderEntry> WithBDisabled(PluginFixtureData fixture) =>
        [.. fixture.Plugins.Select(p => p.Name == "PluginB.esp" ? p with { Enabled = false } : p)];

    private static Dictionary<string, bool> WinnersByPlugin(OpenedIndex index, FormKey npcKey) =>
        index.StackOf(npcKey.ToString()).ToDictionary(o => o.Plugin, o => o.IsWinner);

    [Fact]
    public void DisablingAPluginByReconcile_MatchesIndexingItDisabledFromStart()
    {
        using var fixtureX = SharedNpcFixture("participation-flip-x", out var npcKeyX);
        using var fixtureY = SharedNpcFixture("participation-flip-y", out var npcKeyY, pluginBEnabled: false);

        var holder = new LoadOrderHolder();
        using var flipped = Indexes.Open(holder);
        flipped.Reconcile(holder, fixtureX.DataFolder, fixtureX.Plugins, GameRelease.Fallout4);
        flipped.Reconcile(holder, fixtureX.DataFolder, WithBDisabled(fixtureX), GameRelease.Fallout4);

        using var fromStart = Indexes.Reconciled(fixtureY);

        var flippedWinners = WinnersByPlugin(flipped, npcKeyX);
        var fromStartWinners = WinnersByPlugin(fromStart, npcKeyY);

        Assert.Equal(fromStartWinners, flippedWinners);
        Assert.Equal(new Dictionary<string, bool> { ["PluginA.esm"] = true }, flippedWinners);
    }

    [Fact]
    public void ADisabledPluginsSnapshotArrivingAgain_LeavesTheWinnersAsTheyWere()
    {
        using var fixture = SharedNpcFixture("participation-idempotent", out var npcKey);
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4);

        index.Reconcile(holder, fixture.DataFolder, WithBDisabled(fixture), GameRelease.Fallout4);
        var afterTheFlip = WinnersByPlugin(index, npcKey);

        PluginBinaries.Touch(fixture.Plugins[0].Path);
        index.NextCheck();
        var afterTheSnapshotArrivedAgain = WinnersByPlugin(index, npcKey);

        Assert.Equal(afterTheFlip, afterTheSnapshotArrivedAgain);
    }

    [Fact]
    public void DisabledOnlyFormKey_IsReadNowhere()
    {
        FormKey npcKey = default;
        using var fixture = new PluginFixtureBuilder("participation-lone")
            .WithPlugin("Disabled.esp", mod => npcKey = mod.Npcs.AddNew("OnlyInDisabled").FormKey, enabled: false)
            .Build();
        using var index = Indexes.Reconciled(fixture);

        Assert.Empty(index.StackOf(npcKey.ToString()));
        Assert.Null(index.Queries.GetWinner(npcKey.ToString()).Value());
    }

    [Fact]
    public void DisabledOnlyFormKey_DoesNotResolve()
    {
        FormKey npcKey = default, linker = default;
        using var fixture = new PluginFixtureBuilder("participation-lookup")
            .WithPlugin("Disabled.esp", mod => npcKey = mod.Npcs.AddNew("OnlyInDisabled").FormKey, enabled: false)
            .WithPlugin("Linker.esp", mod => linker = mod.Npcs.AddNew("Linker").FormKey)
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var resolution = index.ResolutionOf(
            linker.ToString(), new PluginAddress("Linker.esp", PluginOrigin.DataDirectory), npcKey.ToString());

        Assert.Equal(FormKeyResolutionState.Unresolved, resolution.State);
    }
}

[Collection(CutDownPluginCollection.Name)]
public sealed partial class RealDataReadGoldenTests(CutDownPluginFixture fixture)
{
    private readonly OpenedIndex _index = fixture.Index;
    private const int PerType = 3;
    private const int WholeType = 5000;

    private static readonly string[] Types =
        ["achr", "acti", "armo", "cell", "dial", "dlbr", "fact", "glob", "info", "kywd", "misc", "npc_", "qust", "race", "refr", "scen", "weap", "wrld"];

    private static object Project(RecordDetail d) => new
    {
        d.FormKey,
        d.Plugin,
        d.Origin,
        d.LoadOrderIndex,
        d.IsWinner,
        d.EditorId,
        d.RecordType,
        Fields = d.Fields.ToDictionary(f => f.Metadata.Name, f => f.Value),
        CheckErrors = d.Fields.Where(f => f.CheckError != null).ToDictionary(f => f.Metadata.Name, f => f.CheckError),
    };

    private IReadOnlyList<string> LowestFormKeysOfTheRelationHoldingHeldRecordsToo(string type) =>
        [.. IndexFiles.Rows(fixture.InstanceRoot, $"SELECT form_key FROM records WHERE record_type = '{type}'")
            .Select(row => row[0]).Order(StringComparer.Ordinal).Take(PerType)];

    private PagedResult<RecordSummary> Listing(IReadOnlyList<string> types, string? search)
    {
        var page = _index.Queries.GetRecords(types, CutDownPluginFixture.Plugin, search, WholeType, offset: 0).Value();
        Assert.True(page.Total <= WholeType, $"'{string.Join(", ", types)}' has {page.Total} records, more than the {WholeType} one page lists.");
        return page;
    }

    private object WholeListing(string type)
    {
        var page = Listing([type], search: null);
        return new
        {
            page.Total,
            Sample = page.Items.OrderBy(r => r.FormKey, StringComparer.Ordinal).Take(10).ToList(),
        };
    }

    [Fact]
    public void RecordDetail_ForEveryRecordType_MatchesGolden()
    {
        var captured = Types.ToDictionary(
            type => type,
            type => LowestFormKeysOfTheRelationHoldingHeldRecordsToo(type)
                .SelectMany(fk => _index.CopyIn(fk, CutDownPluginFixture.Plugin) is not { } document ? [] : new[] { Project(document) })
                .ToList());

        Golden.Verify("realdata-record-detail", captured);
    }
}

public sealed class ReconcileDiffTests
{
    private static (OpenedIndex Index, GatedPluginAdapter Opens) MakeIndex(LoadOrderHolder holder)
    {
        var opens = new GatedPluginAdapter();
        return (Indexes.Open(holder, opens), opens);
    }

    private static ScatteredFixtureData TwoProviders(string prefix) =>
        new PluginFixtureBuilder(prefix)
            .WithPlugin("A.esm", mod => mod.Npcs.AddNew("SharedNPC"))
            .WithPlugin("B.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("A.esm") });
                mod.Npcs.Set(built[0].Npcs.First().DeepCopy());
            })
            .BuildScattered();

    private static PluginAddress Key(ScatteredFixtureData fx, string name) => fx.Plugins.Single(p => p.Name == name).Key;

    private static string SharedNpc(OpenedIndex index, ScatteredFixtureData fx) =>
        index.Queries.GetRecords(["npc_"], Key(fx, "A.esm"), search: null, limit: 10, offset: 0).Value().Items.Single().FormKey;

    private static string WinnerOf(OpenedIndex index, string formKey) =>
        index.StackOf(formKey).Single(copy => copy.IsWinner).Plugin;

    private static IReadOnlyList<(string FormKey, string Body)> Bodies(OpenedIndex index, PluginAddress plugin) =>
        [.. index.ListedIn(plugin).Select(row => (row.FormKey, index.BodyOf(row.FormKey, plugin)))];

    private static IReadOnlyList<LoadOrderEntry> With(IReadOnlyList<LoadOrderEntry> plugins, string name, Func<LoadOrderEntry, LoadOrderEntry> change) =>
        plugins.Select(p => p.Name == name ? change(p) : p).ToList();

    [Fact]
    public void Reorder_OpensNoPlugin_AndWinnersFollowTheNewOrder()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProviders("reconcile-reorder");
        var (index, opens) = MakeIndex(holder);
        using var _ = index;
        using var __ = opens;
        index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);
        var npc = SharedNpc(index, fx);
        Assert.Equal("B.esp", WinnerOf(index, npc));
        var opened = opens.OpenedTotal;
        var sequence = index.Sequence;
        var aKey = Key(fx, "A.esm");
        var bKey = Key(fx, "B.esp");
        var bodiesBefore = (A: Bodies(index, aKey), B: Bodies(index, bKey));

        var swapped = fx.Plugins.Select(p => p with { Line = p.Name == "A.esm" ? 1 : 0 }).ToList();
        index.Reconcile(holder, fx.DataFolder, swapped, GameRelease.Fallout4);

        Assert.Equal(opened, opens.OpenedTotal);
        Assert.Equal("A.esm", WinnerOf(index, npc));
        Assert.True(index.Sequence > sequence, "a reorder is a sweep, and a sweep is a projection");
        Assert.Equal(bodiesBefore.A, Bodies(index, aKey));
        Assert.Equal(bodiesBefore.B, Bodies(index, bKey));
    }

    [Fact]
    public void Disable_OpensNoPlugin_TheDisabledPluginIsReadNowhere_AndTheOtherProviderWins()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProviders("reconcile-disable");
        var (index, opens) = MakeIndex(holder);
        using var _ = index;
        using var __ = opens;
        index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);
        var npc = SharedNpc(index, fx);
        var opened = opens.OpenedTotal;
        var bKey = Key(fx, "B.esp");

        index.Reconcile(holder, fx.DataFolder, With(fx.Plugins, "B.esp", p => p with { Enabled = false }), GameRelease.Fallout4);

        Assert.Equal(opened, opens.OpenedTotal);
        Assert.Empty(index.ListedIn(bKey));
        Assert.NotNull(index.PluginResponseOf(bKey));
        Assert.Equal("A.esm", WinnerOf(index, npc));

        index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);
        Assert.Equal(opened, opens.OpenedTotal);
        Assert.Equal("B.esp", WinnerOf(index, npc));
    }

    [Fact]
    public void OverriddenPlugin_IsHeldBesideTheWinner_NeverWins_AndReprioritisingFlipsTheWinnerWithoutOpeningAPlugin()
    {
        var holder = new LoadOrderHolder();
        using var fx = new PluginFixtureBuilder("reconcile-losing")
            .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("FromModB"), origin: "ModB")
            .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("FromModA"), origin: "ModA")
            .BuildScattered();
        var snapshot = fx.Plugins;
        var (index, opens) = MakeIndex(holder);
        using var _ = index;
        using var __ = opens;

        index.Reconcile(holder, fx.DataFolder, snapshot, GameRelease.Fallout4);

        var modA = new PluginAddress("Shared.esp", "ModA");
        var modB = new PluginAddress("Shared.esp", "ModB");
        var only = Assert.Single(index.StackOf("000800:Shared.esp"));
        Assert.Equal(modA, new PluginAddress(only.Plugin, only.Origin));
        Assert.True(only.IsWinner);
        Assert.NotNull(index.PluginResponseOf(modB));

        var opened = opens.OpenedTotal;
        var flipped = snapshot.Select(p => p with { Winning = p.Origin == "ModB" }).ToList();
        index.Reconcile(holder, fx.DataFolder, flipped, GameRelease.Fallout4);
        only = Assert.Single(index.StackOf("000800:Shared.esp"));
        Assert.Equal(modB, new PluginAddress(only.Plugin, only.Origin));
        Assert.True(only.IsWinner);
        Assert.Equal(opened, opens.OpenedTotal);
    }

    [Fact]
    public void PluginAbsentFromSnapshot_IsUnregistered_AndReturnsWithoutAReindex()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProviders("reconcile-leave");
        var (index, opens) = MakeIndex(holder);
        using var _ = index;
        using var __ = opens;
        index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);
        var npc = SharedNpc(index, fx);
        var opened = opens.OpenedTotal;
        var bKey = Key(fx, "B.esp");

        index.Reconcile(holder, fx.DataFolder, fx.Plugins.Where(p => p.Name != "B.esp").ToList(), GameRelease.Fallout4);

        Assert.Null(index.PluginResponseOf(bKey));
        Assert.Empty(index.ListedIn(bKey));
        Assert.DoesNotContain(index.Status.IndexedPlugins, p => p.Name == "B.esp");
        Assert.Equal("A.esm", WinnerOf(index, npc));

        index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);

        Assert.Equal(opened, opens.OpenedTotal);
        Assert.NotNull(index.PluginResponseOf(bKey));
        Assert.Equal("B.esp", WinnerOf(index, npc));
    }

    [Fact]
    public void AfterRestart_ASnapshotWithoutAPlugin_UnregistersIt_AndOneWithItAgainAfterTheNext_RegistersItsRows_WithoutOpeningAPlugin()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProviders("reconcile-restart");
        var (first, firstOpens) = MakeIndex(holder);
        using (first)
        using (firstOpens)
        {
            first.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4, fx.InstanceRoot);
        }

        var (second, secondOpens) = MakeIndex(holder);
        using (second)
        using (secondOpens)
        {
            second.Reconcile(holder, fx.DataFolder, fx.Plugins.Where(p => p.Name != "B.esp").ToList(), GameRelease.Fallout4, fx.InstanceRoot);

            Assert.Equal(0, secondOpens.OpenedTotal);
            Assert.Empty(second.ListedIn(Key(fx, "B.esp")));
            Assert.Equal("A.esm", WinnerOf(second, SharedNpc(second, fx)));
        }

        var (third, thirdOpens) = MakeIndex(holder);
        using var _ = third;
        using var __ = thirdOpens;
        third.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4, fx.InstanceRoot);

        Assert.Equal(0, thirdOpens.OpenedTotal);
        Assert.Equal("B.esp", WinnerOf(third, SharedNpc(third, fx)));
    }
}

public sealed partial class RecordQueriesTests
{
    [Fact]
    public void AReferenceIntoAnAbsentMaster_ReadsUnresolved_RatherThanErroring()
    {
        var detail = PatchOfAGhostMaster().Queries.GetWinner("000800:Patch.esp").Value();

        Assert.NotNull(detail);
        var raceField = Assert.Single(detail.Fields, f => f.Metadata.Name == "Race");
        var raceValue = raceField.Value;
        Assert.NotNull(raceValue);
        Assert.Contains("Ghost.esm", raceValue.ToString());
        Assert.Contains("Could not be resolved", raceField.CheckError);
    }

    [Fact]
    public void ARecord_IsTheCopyTheLastActivePluginHolds()
    {
        var index = Reconciled(new PluginFixtureBuilder("record-query")
            .WithPlugin("Base.esm", mod => mod.Npcs.AddNew("AsTheMasterHasIt"))
            .WithPlugin("Patch.esp", (mod, earlier) =>
            {
                var patched = earlier[0].Npcs.Single().DeepCopy();
                patched.EditorID = "AsThePatchHasIt";
                mod.Npcs.Add(patched);
            }));

        var detail = index.Queries.GetWinner("000800:Base.esm").Value();

        Assert.NotNull(detail);
        Assert.Equal(("Patch.esp", "AsThePatchHasIt", true), (detail.Plugin, detail.EditorId, detail.IsWinner));
    }

    [Fact]
    public async Task ALinkIntoAPluginNotYetIndexed_IsMarkedDanglingOnlyOnceTheIndexIsReady()
    {
        static List<string?> DanglingMarks(OpenedIndex index)
        {
            var compare = index.Queries.GetCompare(NpcWithNoWinnerYet).Value() ?? throw new InvalidOperationException("Expected the record to compare.");
            return [
                .. compare.Overrides.SelectMany(o => o.Fields).Where(f => f.Metadata.Name == "Race").Select(f => f.CheckError),
                .. compare.Diffs.Single(d => d.FieldName == "Race").CheckErrors?.Values ?? []];
        }

        List<string?> whileIndexing = [];
        await WhileNoCopyIsFlaggedWinner(
            index => whileIndexing = DanglingMarks(index),
            index => Assert.All(DanglingMarks(index), mark => Assert.Contains("Could not be resolved", mark, StringComparison.Ordinal)),
            raceOfBase: AbsentFromLater);

        Assert.All(whileIndexing, Assert.Null);
        Assert.NotEmpty(whileIndexing);
    }

    [Fact]
    public async Task BeforeTheWinnerSweep_AComparisonAnswersEveryCopy_WithNoneFlaggedWinner()
    {
        await WhileNoCopyIsFlaggedWinner(index =>
        {
            var compare = index.Queries.GetCompare(NpcWithNoWinnerYet).Value();

            Assert.NotNull(compare);
            Assert.Equal(["Base.esm", "Next.esp"], compare.Overrides.Select(o => o.Plugin));
            Assert.DoesNotContain(compare.Overrides, o => o.IsWinner);
        });
    }

    [Fact]
    public void AColumn_CarriesTheDiagnosisTheDocumentArrivedWith_ForTheRecordEditorRendersTheColumnReadOnlyFromItAlone()
    {
        const string unreadable = "000800:Unreadable.esp";
        var index = WithAnUnreadableNpc(unreadable);
        var diagnosis = index.RowOf(unreadable, new PluginAddress("Unreadable.esp", PluginOrigin.DataDirectory))?.ParseDiagnosis;
        Assert.NotNull(diagnosis);

        var compare = index.Queries.GetCompare(unreadable).Value();

        Assert.NotNull(compare);
        Assert.Equal(diagnosis, Assert.Single(compare.Overrides).ParseDiagnosis);
    }

    [Fact]
    public void AComparison_CarriesTheLoadOrdersStringsLanguage()
    {
        var fixture = Built(TwoNpcsPlugin());
        var index = Reconciled(fixture);

        index.Receive(index.Holder, SnapshotPlugins.Snapshot(fixture.DataFolder, null, GameRelease.Fallout4, fixture.Plugins, stringsLanguage: Language.German));
        index.Settled();

        Assert.Equal("German", index.Queries.GetCompare(Npc01).Value()?.StringsLanguage);
    }

    [Fact]
    public void AComparison_NamesTheRecordTypeAsXEditDoes()
    {
        Assert.Equal("Non-Player Character", _svc.GetCompare(Npc01).Value()?.RecordTypeName);
    }

    [Theory]
    [InlineData(LoadOrderEntry.OverwriteOrigin, true)]
    [InlineData("TestMod", false)]
    public void AColumn_IsInOverwrite_ExactlyWhenNoModProvidesItsPlugin(string origin, bool inOverwrite)
    {
        var index = Reconciled(new PluginFixtureBuilder("record-query").WithPlugin(PluginName, mod => mod.Npcs.AddNew("TestNPC"), origin: origin));

        var compare = index.Queries.GetCompare(Npc01).Value();

        Assert.NotNull(compare);
        Assert.Equal(inOverwrite, Assert.Single(compare.Overrides).IsInOverwrite);
    }

    [Fact]
    public void AConditionsFormParameter_ResolvesItsEditorId_AsTheParameterOneRecordResolutionInItsColumn()
    {
        var compare = Compared(new PluginFixtureBuilder("record-query")
            .WithPlugin("Base.esp", mod =>
            {
                var quest = mod.Quests.AddNew("SomeQuest");
                var conditionData = new FunctionConditionData { Function = Condition.Function.GetStageDone };
                conditionData.ParameterOneRecord.SetTo(quest.FormKey);
                mod.ConstructibleObjects.AddNew("Recipe").Conditions.Add(new ConditionFloat
                {
                    CompareOperator = CompareOperator.EqualTo,
                    ComparisonValue = 1f,
                    Data = conditionData,
                });
            }), "000801:Base.esp");

        var conditions = Assert.Single(compare.Diffs, d => d.FieldName == "Conditions");
        var condition = Assert.Single(Children(conditions));
        var data0 = Assert.Single(Children(condition), c => c.FieldName == "Data");
        var param = Assert.Single(Children(data0), c => c.FieldName == "ParameterOneRecord");
        var resolutions = param.Resolutions;
        Assert.NotNull(resolutions);
        var paramResolution = resolutions["Base.esp"];
        Assert.Equal(FormKeyResolutionState.ResolvedValidType, paramResolution.State);
        Assert.Equal("SomeQuest", paramResolution.EditorId);
    }

    [Fact]
    public void AnUnknownFormKey_HasNoComparison()
    {
        Assert.Null(_svc.GetCompare("FFFFFF:Unknown.esp").Value());
    }
}

public sealed partial class RecordReadsTests
{
    [Fact]
    public void ADocument_HasAFieldForEveryColumnInItsSchema()
    {
        var index = door.Index;
        var formKey = _fixture.Npc1FormKey.ToString();
        var schema = Reflector.GetSchemas(GameRelease.Fallout4)["npc_"];

        var record = index.Queries.GetWinner(formKey).Value();

        Assert.NotNull(record);
        Assert.NotEmpty(schema.RecordColumns);
        var fieldNames = record.Fields.Select(f => f.Metadata.Name).ToHashSet();
        Assert.All(schema.RecordColumns, col => Assert.Contains(col.Name, fieldNames));
    }

    [Theory]
    [InlineData("ModA")]
    [InlineData("ModB")]
    public void AnOverrideStack_OfAFilenameInTwoOrigins_HoldsOnlyTheWinningOrigin(string winner)
    {
        FormKey npcFormKey = default;
        using var fixture = new PluginFixtureBuilder("medit-two-origins")
            .WithPlugin("Shared.esp", mod => npcFormKey = mod.Npcs.AddNew("SharedNpc").FormKey, origin: "ModA")
            .WithPlugin("Shared.esp", (mod, built) => mod.Npcs.Set(built[0].Npcs.First().DeepCopy()), origin: "ModB")
            .BuildScattered();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);

        var stack = index.WithWinner(holder, fixture.DataFolder, fixture.Plugins, winner).StackOf(npcFormKey.ToString());

        Assert.Equal(winner, Assert.Single(stack).Origin);
    }

    [Fact]
    public void ABitmaskAboveTheSafeInteger_SerializesAsMemberNames()
    {
        const long combined = 9007199254740993;
        FormKey raceFormKey = default;
        using var fixture = new PluginFixtureBuilder("medit-bitmask")
            .WithPlugin("Flags.esp", mod =>
            {
                var race = mod.Races.AddNew("HighBitRace");
                race.Flags = (Race.Flag)(ulong)combined;
                raceFormKey = race.FormKey;
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var record = index.Queries.GetWinner(raceFormKey.ToString()).Value();

        Assert.NotNull(record);
        var flags = record.Fields.Single(f => f.Metadata.Name == "Flags");
        Assert.Equal("flags", flags.Metadata.Type);
        var names = Assert.IsType<JsonElement>(flags.Value).EnumerateArray().Select(e => e.GetString()).ToList();
        Assert.Equal([nameof(Race.Flag.Playable), nameof(Race.Flag.LowPriorityPushable)], names);
    }

    [Theory]
    [InlineData("FFFFFF:Unknown.esp")]
    [InlineData("' OR '1'='1")]
    public void AFormKeyInNoPlugin_ReadsNoDocument(string formKey)
    {
        var index = door.Index;

        Assert.Null(index.Queries.GetWinner(formKey).Value());
    }

    [Fact]
    public void AnUnknownFormKey_ResolvesToNothing()
    {
        var index = door.Index;
        var link = index.ResolutionOf(_fixture.Npc1FormKey.ToString(), Plugin, "FFFFFF:Unknown.esp");

        Assert.Equal(new FormKeyResolution(FormKeyResolutionState.Unresolved, null, null), link);
    }

    [Fact]
    public void AnArrayField_ReadsAsAJsonArray()
    {
        FormKey npcFormKey = default;
        using var fixture = new PluginFixtureBuilder("medit-array")
            .WithPlugin("ArrayTest.esm", mod =>
            {
                var npc = mod.Npcs.AddNew("KeywordedNPC");
                npcFormKey = npc.FormKey;
                npc.Keywords =
                [
                    new FormLink<IKeywordGetter>(FormKey.Factory("000001:ArrayTest.esm")),
                    new FormLink<IKeywordGetter>(FormKey.Factory("000002:ArrayTest.esm")),
                ];
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var record = index.Queries.GetWinner(npcFormKey.ToString()).Value();

        Assert.NotNull(record);
        var keywordsField = record.Fields.FirstOrDefault(f => f.Metadata.Name == "Keywords");
        Assert.NotNull(keywordsField);
        Assert.Equal(
            ["000001:ArrayTest.esm", "000002:ArrayTest.esm"],
            Assert.IsType<JsonElement>(keywordsField.Value).EnumerateArray().Select(e => e.GetString()));
    }

    [Fact]
    public void AnUnsetFormLinkField_ReadsNull()
    {
        var index = door.Index;

        var record = index.Queries.GetWinner(_fixture.Npc1FormKey.ToString()).Value();

        Assert.NotNull(record);
        var combatStyle = Assert.Single(record.Fields, f => f.Metadata.Name == "CombatStyle");
        Assert.Equal(("formKey", null), (combatStyle.Metadata.Type, combatStyle.Value));
    }

    [Fact]
    public void AHeaderMemberTheDocumentOmits_ReadsNull_InTheComparedColumn()
    {
        var index = door.Index;

        var compare = index.Queries.GetCompare(_fixture.Npc1FormKey.ToString()).Value();

        Assert.NotNull(compare);
        var only = Assert.Single(compare.Overrides);
        Assert.Equal((TestPluginFixture.PluginName, "TestNPC01"), (only.Plugin, only.EditorId));
        Assert.Null(Assert.Single(only.Fields, f => f.Metadata.Name == "MajorRecordFlagsRaw").Value);
    }

    [Theory]
    [InlineData("000800:Checked.esm", null)]
    [InlineData("FFFFFF:Checked.esm", "[0]: [FFFFFF:Checked.esm] <Error: Could not be resolved>")]
    public void AKeywordReference_FlagsCheckErrorOnTheKeywordsFieldOnlyWhereItDoesNotResolve(string linked, string? checkError)
    {
        FormKey npcFormKey = default;
        using var fixture = new PluginFixtureBuilder("medit-checkerror")
            .WithPlugin("Checked.esm", mod =>
            {
                mod.Keywords.AddNew("TestKeyword");
                var npc = mod.Npcs.AddNew("RefNPC");
                npcFormKey = npc.FormKey;
                npc.Keywords = [new FormLink<IKeywordGetter>(FormKey.Factory(linked))];
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var record = index.Queries.GetWinner(npcFormKey.ToString()).Value();

        Assert.NotNull(record);
        Assert.Equal(checkError, Assert.Single(record.Fields, f => f.Metadata.Name == "Keywords").CheckError);
    }

    [Fact]
    public void ASharedKeywordReference_HasNoCheckErrorInAnyOverride()
    {
        FormKey npcFormKey = default;
        using var fixture = new PluginFixtureBuilder("medit-checkerror-shared")
            .WithPlugin("Base.esm", mod =>
            {
                var keyword = mod.Keywords.AddNew("SharedKw");
                var npc = mod.Npcs.AddNew("SharedNPC");
                npcFormKey = npc.FormKey;
                npc.Keywords = [new FormLink<IKeywordGetter>(keyword.FormKey)];
            })
            .WithPlugin("Patch.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                mod.Npcs.Set(built[0].Npcs.First().DeepCopy());
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var overrides = index.StackOf(npcFormKey.ToString());

        Assert.Equal(2, overrides.Count);
        var baseKw = overrides[0].Fields.FirstOrDefault(f => f.Metadata.Name == "Keywords");
        var patchKw = overrides[1].Fields.FirstOrDefault(f => f.Metadata.Name == "Keywords");
        Assert.NotNull(baseKw);
        Assert.NotNull(patchKw);
        Assert.Null(baseKw.CheckError);
        Assert.Null(patchKw.CheckError);
    }
}

public partial class RegistrationScopingTests
{
    [Theory]
    [InlineData(BetaAbsent)]
    [InlineData(BetaDisabled)]
    public void APluginTheSnapshotLeavesInactive_AnswersNoReadOfARecord_WhileTheOtherProviderStillAnswers(string snapshot)
    {
        using var fx = Build("registration-inactive-reads");
        var index = fx.Index;
        Assert.Equal(fx.BetaRecords, fx.BetaRecordsFound());

        fx.Reconcile(fx.Snapshot(snapshot));

        Assert.Null(index.Queries.GetWinner(fx.BetaNpcFk).Value());
        Assert.Null(index.CopyIn(fx.BetaNpcFk, BetaKey));
        Assert.Null(index.Queries.GetCompare(fx.BetaNpcFk).Value());
        var only = Assert.Single(index.StackOf(fx.SharedNpcFk));
        Assert.Equal(AlphaKey, new PluginAddress(only.Plugin, only.Origin));
        Assert.True(only.IsWinner);
        Assert.DoesNotContain(fx.EveryListedRecord(), r => r.Plugin == BetaKey.Name);
        Assert.Empty(index.Queries.GetPluginRecordTypes(BetaKey).Value());
        Assert.Equal(FormKeyResolutionState.Unresolved, fx.ResolutionOfBetasNpc());
        Assert.Empty(index.Queries.GetReferencesInActiveOrCompiledPlugins(fx.BetaRaceFk).Value());
        Assert.Empty(index.Queries.GetInteriorCells(BetaKey).Value());
        Assert.Null(index.PlacementGroupIn(BetaKey, fx.BetaCellFk, fx.BetaPlacedFk));
        Assert.Empty(index.Queries.GetContainerChildren(BetaKey, fx.BetaQuestFk).Value());
    }

    [Fact]
    public void APluginAbsentThenRestored_AnswersAgainWithoutReindex()
    {
        using var fx = Build("registration-reregister");
        var index = fx.Index;
        fx.Reconcile(fx.WithoutBeta);
        Assert.Empty(fx.BetaRecordsFound());
        var opened = fx.Opens.OpenedTotal;

        fx.Reconcile(fx.Plugins.Plugins);

        Assert.Equal(opened, fx.Opens.OpenedTotal);
        Assert.Equal(fx.BetaRecords, fx.BetaRecordsFound());
        var stack = index.StackOf(fx.SharedNpcFk);
        Assert.Equal(2, stack.Count);
        Assert.True(stack.Single(e => e.Plugin == BetaKey.Name).IsWinner);
        var winner = index.Queries.GetWinner(fx.SharedNpcFk).Value().Require();
        Assert.Equal(BetaKey, new PluginAddress(winner.Plugin, winner.Origin));
        Assert.NotEqual(FormKeyResolutionState.Unresolved, fx.ResolutionOfBetasNpc());
        Assert.NotNull(index.PlacementGroupIn(BetaKey, fx.BetaCellFk, fx.BetaPlacedFk));
        Assert.NotEmpty(index.Queries.GetContainerChildren(BetaKey, fx.BetaQuestFk).Value());
    }

    [Fact]
    public async Task AFileThatWentAway_ReadsNothing_AndItsReturnWithNewBytesIsOpenedOnce()
    {
        using var fx = Build("registration-unindex");
        var betaPath = fx.Plugins.Plugins.Single(p => p.Name == BetaKey.Name).Path;
        var opened = fx.Opens.OpenedTotal;

        File.Delete(betaPath);
        fx.Index.NextCheck();

        Assert.Empty(fx.Index.ListedIn(BetaKey));

        var beta = new Fallout4Mod(ModKey.FromFileName(BetaKey.Name), Fallout4Release.Fallout4);
        beta.Npcs.AddNew("NpcBAgain");
        beta.WriteToBinary(betaPath);
        fx.Reconcile(fx.WithoutBeta);
        fx.Reconcile(fx.Plugins.Plugins);

        Assert.Equal(opened + 1, fx.Opens.OpenedTotal);
        Assert.NotEmpty(fx.Index.ListedIn(BetaKey));
    }
}

public sealed class RenderedDocumentQueryTests : IDisposable
{
    private const string Npc = "000800:Shared.esp";
    private const string OnlyInModA = "000801:Shared.esp";
    private const string PlacedRef = "000901:Shared.esp";
    private static readonly PluginAddress ModA = new("Shared.esp", "ModA");
    private static readonly PluginAddress ModB = new("Shared.esp", "ModB");

    private readonly ScatteredFixtureData _twoPluginsOfOneName;
    private readonly OpenedIndex _index;

    public RenderedDocumentQueryTests()
    {
        _twoPluginsOfOneName = new PluginFixtureBuilder("rendered-document")
            .WithPlugin(ModA.Name, mod =>
            {
                mod.Npcs.AddNew("SharedNpc").Name = "held by ModA";
                mod.Npcs.AddNew("OnlyInModA");
            }, origin: ModA.Origin)
            .WithPlugin(ModB.Name, mod =>
            {
                mod.Npcs.AddNew("SharedNpc").Name = "held by ModB";
                mod.ModHeader.Stats.NextFormID = 0x900;
                var cell = new Cell(mod) { EditorID = "SharedCell" };
                cell.Temporary.Add(new PlacedObject(mod) { EditorID = "SharedRef" });
                var subBlock = new CellSubBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellSubBlock };
                subBlock.Cells.Add(cell);
                var block = new CellBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellBlock };
                block.SubBlocks.Add(subBlock);
                mod.Cells.Records.Add(block);
            }, origin: ModB.Origin)
            .BuildScattered();
        _index = Indexes.Reconciled(_twoPluginsOfOneName);
    }

    public void Dispose()
    {
        _index.Dispose();
        _twoPluginsOfOneName.Dispose();
    }

    [Fact]
    public void APlacedReference_IsNamedByItsOwnEditorId()
    {
        Assert.Equal("SharedRef - 000901_Shared.esp.json", _index.Queries.GetRenderedDocument(ModB, PlacedRef).Value()?.FileName);
    }

    [Fact]
    public void ACopy_RendersAsTheDocumentItsPluginHolds_NotAnotherOfTheSameName()
    {
        var text = _index.Queries.GetRenderedDocument(ModB, Npc).Value()?.Text;

        Assert.Contains("held by ModB", text, StringComparison.Ordinal);
        Assert.DoesNotContain("held by ModA", text, StringComparison.Ordinal);
        Assert.Contains("held by ModA", _index.Queries.GetRenderedDocument(ModA, Npc).Value()?.Text, StringComparison.Ordinal);
    }

    [Fact]
    public void ACopyThePluginDoesNotHold_HasNoRendering()
    {
        Assert.Null(_index.Queries.GetRenderedDocument(ModB, OnlyInModA).Value());
    }

    [Fact]
    public void ACopyMEditCouldNotParse_RendersWhatCouldBeStored()
    {
        const string unreadable = "000800:DeletedNpc.esp";
        using var dataFolder = new ScratchDirectory("medit-rendered-unreadable-");
        var path = Path.Combine(dataFolder, "DeletedNpc.esp");
        DeletedNpcPlugin.WriteHoldingFields(path, FormKey.Factory(unreadable));
        var plugin = new PluginAddress("DeletedNpc.esp", PluginOrigin.DataDirectory);
        using var index = Indexes.Reconciled(
            dataFolder, [new LoadOrderEntry(plugin.Name, path, plugin.Origin, Line: 0, Enabled: true, Winning: true)]);
        Assert.NotNull(index.RowOf(unreadable, plugin)?.ParseDiagnosis);

        var text = index.Queries.GetRenderedDocument(plugin, unreadable).Value()?.Text;

        Assert.Contains(unreadable, text, StringComparison.Ordinal);
        Assert.Contains("\"Guy\"", text, StringComparison.Ordinal);
    }
}

public sealed class SkyrimTemplatedConflictTests : IDisposable
{
    private const string Base = "Base.esp";
    private const string Top = "Top.esp";

    private readonly ScratchDirectory _scratch = new("medit-skyrim-templated-conflict-");
    private readonly OpenedIndex _index;
    private readonly FormKey _npcKey;

    public SkyrimTemplatedConflictTests()
    {
        var holder = new LoadOrderHolder();
        var baseMod = new Skyrim.SkyrimMod(ModKey.FromFileName(Base), Skyrim.SkyrimRelease.SkyrimSE);
        var template = baseMod.Npcs.AddNew("Template");
        var npc = baseMod.Npcs.AddNew("Raider");
        npc.Configuration.MagickaOffset = 1;
        npc.Configuration.TemplateFlags = Skyrim.NpcConfiguration.TemplateFlag.Stats | Skyrim.NpcConfiguration.TemplateFlag.BaseData;
        var topMod = new Skyrim.SkyrimMod(ModKey.FromFileName(Top), Skyrim.SkyrimRelease.SkyrimSE);
        var copy = npc.DeepCopy();
        copy.Configuration.MagickaOffset = 50;
        copy.Configuration.TemplateFlags = Skyrim.NpcConfiguration.TemplateFlag.Stats | Skyrim.NpcConfiguration.TemplateFlag.BaseData;
        copy.Configuration.Flags = Skyrim.NpcConfiguration.Flag.Essential;
        copy.Template.SetTo(template.FormKey);
        topMod.Npcs.Add(copy);
        _npcKey = npc.FormKey;
        _index = Indexes.Open(holder);
        _index.Reconcile(holder, _scratch.Path, [Entry(baseMod, 0), Entry(topMod, 1)], GameRelease.SkyrimSE);
    }

    public void Dispose()
    {
        _index.Dispose();
        _scratch.Dispose();
    }

    private LoadOrderEntry Entry(Skyrim.SkyrimMod mod, int index)
    {
        var path = Path.Combine(_scratch.Path, mod.ModKey.FileName);
        ((IModGetter)mod).WriteToBinary(path);
        return new LoadOrderEntry(mod.ModKey.FileName, path, PluginOrigin.DataDirectory, index, Enabled: true, Winning: true);
    }

    private FieldDiff Row(string field) =>
        (_index.Queries.GetCompare(_npcKey.ToString()).Value() ?? throw new InvalidOperationException($"Expected {_npcKey} to compare."))
            .Diffs.Single(d => d.FieldName == field);

    [Fact]
    public void AStructWhoseOnlyDifferencesAreATemplatedMemberAndATemplatedBit_IsNoConflict_AsTheyAre()
    {
        var configuration = Row("Configuration");

        Assert.Equal(ConflictThis.IdenticalToMaster, configuration.CellStates[Top]);
        Assert.Equal(ConflictAll.NoConflict, configuration.ConflictAll);
    }

    [Fact]
    public void AFlagsRowWhoseOnlyDifferenceIsATemplatedBit_IsNoConflict_AsTheBitIs()
    {
        var flags = Assert.Single(Row("Configuration").Children.Require(), d => d.FieldName == "Flags");

        Assert.Equal(ConflictThis.IdenticalToMaster, flags.CellStates[Top]);
        Assert.Equal(ConflictAll.NoConflict, flags.ConflictAll);
    }

    [Fact]
    public void TheRowNamingTheTemplate_KeepsItsConflictColour()
    {
        Assert.NotEqual(ConflictAll.NoConflict, Row("Template").ConflictAll);
    }
}

public sealed partial class SourceIngestContainerTests : IDisposable
{
    private readonly ContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private OpenedIndex Reloaded() => Indexes.Reconciled(_fixture.DataFolder, [_fixture.Entry]);

    private SourceProblem TheOneSourceProblemOf(OpenedIndex index)
    {
        var problems = index.Queries.GetProblems().Value() ?? throw new InvalidOperationException("Expected the record index to be ready.");
        return Assert.Single(Assert.Single(problems, p => PluginAddress.Comparer.Equals(p.Plugin, _fixture.Plugin)).Problems);
    }

    [Fact]
    public void AnExternallyEditedContainer_ServesItsEdit_ThroughStructuralDiff()
    {
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        File.WriteAllText(
            file,
            File.ReadAllText(file).Replace(ContainerModPlugin.EmbedCellEditorId, "RenamedCell", StringComparison.Ordinal));

        using var reloaded = Reloaded();

        Assert.Empty(reloaded.Status.Failures);
        Assert.Equal("RenamedCell", reloaded.DocumentOf(_fixture.EmbedCell.ToString(), _fixture.Plugin).EditorId);
    }

    [Fact]
    public void AnEmbeddedChildEditedInPlace_ServesItsEdit()
    {
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        File.WriteAllText(
            file,
            File.ReadAllText(file).Replace(
                $"\"EditorID\": \"{ContainerModPlugin.TemporaryRefEditorId}\"",
                "\"EditorID\": \"RenamedTempRef\"", StringComparison.Ordinal));

        using var reloaded = Reloaded();

        Assert.Empty(reloaded.Status.Failures);
        Assert.Equal("RenamedTempRef", reloaded.DocumentOf(_fixture.TemporaryRef.ToString(), _fixture.Plugin).EditorId);
    }

    [Fact]
    public void AnEmbeddedChildAddedInTheWorkingTree_AnswersOnlyAtEffective()
    {
        var newFormKey = $"000900:{ContainerMod.PluginName}";
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        var original = File.ReadAllText(file);
        var temporaryChild = ObjectEnclosingTheLineNaming(original, ContainerModPlugin.TemporaryRefEditorId);
        var withNewChild = original.Replace(
            temporaryChild,
            temporaryChild + ",\n" + temporaryChild
                .Replace(_fixture.TemporaryRef.ToString(), newFormKey, StringComparison.Ordinal)
                .Replace(ContainerModPlugin.TemporaryRefEditorId, "BrandNewRef", StringComparison.Ordinal),
            StringComparison.Ordinal);
        Assert.NotEqual(original, withNewChild);
        File.WriteAllText(file, withNewChild);

        using var reloaded = Reloaded();

        Assert.Empty(reloaded.Status.Failures);
        Assert.Equal("BrandNewRef", reloaded.DocumentOf(newFormKey, _fixture.Plugin).EditorId);
        Assert.Equal(WorkingTreeState.Added, reloaded.RowOf(newFormKey, _fixture.Plugin)?.WorkingTreeState);
    }

    [Fact]
    public void AnEmbeddedChildDeletedInTheWorkingTree_IsAbsentAtEffective()
    {
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        var original = File.ReadAllText(file);
        var persistentChild = ObjectEnclosingTheLineNaming(original, ContainerModPlugin.PersistentRefEditorId);
        var withoutPersistentChild = original.Replace(persistentChild, string.Empty, StringComparison.Ordinal);
        Assert.NotEqual(original, withoutPersistentChild);
        File.WriteAllText(file, withoutPersistentChild);

        using var reloaded = Reloaded();

        Assert.Empty(reloaded.Status.Failures);
        Assert.Null(reloaded.CopyIn(_fixture.PersistentRef.ToString(), _fixture.Plugin));
        Assert.NotNull(reloaded.CopyIn(_fixture.TemporaryRef.ToString(), _fixture.Plugin));
    }

    [Fact]
    public void AChildCommittedNamingATypeTheGameLacks_ThenFixedInTheWorkingTree_ReadsFine()
    {
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        var fixedText = File.ReadAllText(file);
        File.WriteAllText(file, WithTemporaryRefMisspelt(fixedText));
        _fixture.Entry.Git("add", "-A");
        _fixture.Entry.Git("commit", "-q", "-m", "a hand edit committed");
        File.WriteAllText(file, fixedText);

        using var reloaded = Reloaded();

        Assert.Empty(reloaded.Status.Failures);
        Assert.NotNull(reloaded.CopyIn(_fixture.TemporaryRef.ToString(), _fixture.Plugin));
    }

    private static string WithTemporaryRefMisspelt(string cellDocument) =>
        WithTemporaryRefEdited(cellDocument, "\"PlacedObject\"", "\"PlacedObjekt\"");

    private static string WithTemporaryRefEdited(string cellDocument, string from, string to)
    {
        var temporaryChild = ObjectEnclosingTheLineNaming(cellDocument, ContainerModPlugin.TemporaryRefEditorId);
        var edited = cellDocument.Replace(
            temporaryChild, temporaryChild.Replace(from, to, StringComparison.Ordinal), StringComparison.Ordinal);
        Assert.NotEqual(cellDocument, edited);
        return edited;
    }

    private static string ObjectEnclosingTheLineNaming(string document, string editorId)
    {
        var at = document.IndexOf($"\"{editorId}\"", StringComparison.Ordinal);
        Assert.True(at >= 0, $"The container's document holds no child named '{editorId}'.");
        var start = document.LastIndexOf('{', at);
        var depth = 0;
        for (var i = start; i < document.Length; i++)
        {
            if (document[i] == '{') depth++;
            else if (document[i] == '}' && --depth == 0) return document[start..(i + 1)];
        }
        throw new InvalidOperationException($"The child named '{editorId}' has no closing brace.");
    }
}

public sealed partial class SourceIngestParityTests
{
    [Fact]
    public void TheHeaderRow_IsByteIdentical_CompiledPluginAndNonCompiledPlugin_AndToTheTreesOwnFile()
    {
        var headerFormKey = PluginHeader.FormKeyFor(ModKey.FromFileName(RealDataPlugin.PluginFileName));

        Assert.Equal(PluginHeader.RecordType, fixture.FromBinary.DocumentOf(headerFormKey, fixture.Plugin).RecordType);
        Assert.Equal(PluginHeader.RecordType, fixture.FromSource.DocumentOf(headerFormKey, fixture.Plugin).RecordType);

        var binaryBody = fixture.FromBinary.BodyOf(headerFormKey, fixture.Plugin);
        var sourceBody = fixture.FromSource.BodyOf(headerFormKey, fixture.Plugin);
        Assert.Contains("\"ModHeader\"", binaryBody, StringComparison.Ordinal);

        Assert.Equal(binaryBody, sourceBody);

        var headerFile = Path.Combine(fixture.ModFolder, PluginSourceRoot.HeaderDocument(RealDataPlugin.PluginFileName));
        Assert.True(File.Exists(headerFile), $"expected the compiled plugin tree to hold {headerFile}");
        Assert.Equal(File.ReadAllBytes(headerFile), Encoding.UTF8.GetBytes(sourceBody));
    }
}

public sealed partial class SourceIngestTests : IDisposable
{
    private const string PluginName = "Fixture.esp";
    private const string NpcEditorId = "FixtureNpc";
    private const float BaselineHeightMax = 0.5f;

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _entry;
    private readonly string _npc;
    private readonly string _otherNpc;
    private readonly string _race;

    public SourceIngestTests()
    {
        FormKey npc = default, otherNpc = default, race = default;
        _fixture = new PluginFixtureBuilder("source-ingest")
            .WithPlugin(PluginName, mod =>
            {
                var theRace = mod.Races.AddNew("FixtureRace");
                var theNpc = mod.Npcs.AddNew(NpcEditorId);
                theNpc.Race.SetTo(theRace);
                theNpc.HeightMax = BaselineHeightMax;
                otherNpc = mod.Npcs.AddNew("UntouchedNpc").FormKey;
                (npc, race) = (theNpc.FormKey, theRace.FormKey);
            }, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        _entry = _fixture.Plugins.Single();
        (_npc, _otherNpc, _race) = (npc.ToString(), otherNpc.ToString(), race.ToString());
    }

    public void Dispose() => _fixture.Dispose();

    private PluginAddress Plugin => _entry.Key;

    private string ModFolder => _entry.ModFolderOf();

    private OpenedIndex LaunchedFreshOverTheSameSourceModTreeAndToldNothing() => Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins);

    private string NpcSourceFile(OpenedIndex index) =>
        _entry.SourceFileOf(index.DocumentOf(_npc, Plugin));

    private IEnumerable<string> SourceFilesTheReadStoppedAt(OpenedIndex index) =>
        (index.Queries.GetProblems().Value() ?? throw new InvalidOperationException("Expected the record index to be ready."))
            .Single(p => PluginAddress.Comparer.Equals(p.Plugin, Plugin)).Problems.Select(p => p.SourceRelativePath);

    private string RootDocument => Path.Combine(ModFolder, PluginSourceRoot.HeaderDocument(PluginName));

    [Fact]
    public void AnUncommittedEdit_IsServedFromTheWorkingTree()
    {
        using (var live = LaunchedFreshOverTheSameSourceModTreeAndToldNothing())
            _entry.HandEdit(live.DocumentOf(_npc, Plugin), NpcEditorId, "ExternallyRenamed");

        using var reloaded = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        Assert.Equal("ExternallyRenamed", reloaded.DocumentOf(_npc, Plugin).EditorId);
    }

    [Fact]
    public void AnUncommittedHeaderEdit_IsServedFromTheWorkingTree()
    {
        var headerFormKey = PluginHeader.FormKeyFor(ModKey.FromFileName(PluginName));

        var editedThroughTheWholeModDoorBecauseItsReaderIsNotAGenericJsonParser = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        editedThroughTheWholeModDoorBecauseItsReaderIsNotAGenericJsonParser.ModHeader.Author = "RenamedByHand";
        File.WriteAllBytes(RootDocument, HeaderDocument.Write(editedThroughTheWholeModDoorBecauseItsReaderIsNotAGenericJsonParser));

        using var reloaded = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        Assert.Contains("RenamedByHand", reloaded.BodyOf(headerFormKey, Plugin), StringComparison.Ordinal);
    }

    [Fact]
    public async Task ABinaryChangeOnACompiledPlugin_ReDerivesFromItsSourceTree_UnderALiveLoadOrder()
    {
        using var index = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        var before = index.DocumentOf(_npc, Plugin);
        Assert.Equal(NpcEditorId, before.EditorId);

        _entry.HandEdit(before, NpcEditorId, "ExternallyRenamed");

        PluginBinaries.Touch(_entry.Path);
        index.NextCheck();

        Assert.Equal("ExternallyRenamed", index.DocumentOf(_npc, Plugin).EditorId);
    }

    [Fact]
    public void AnUnreadableSourceDocument_AtValidation_ReadsTheBinaryInPlaceOfTheSourceDerivedRows()
    {
        using var index = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();
        var document = index.DocumentOf(_npc, Plugin);
        index.Edit(_entry, document, index.BodyOf(_npc, Plugin).Replace("\"HeightMax\": 0.5", "\"HeightMax\": 0.75", StringComparison.Ordinal));
        const float editedHeightMaxTheBinaryNeverHeldSoOnlySourceDerivedRowsCanAnswerIt = 0.75f;
        Assert.Equal(editedHeightMaxTheBinaryNeverHeldSoOnlySourceDerivedRowsCanAnswerIt, HeightMaxOf(index.DocumentOf(_npc, Plugin)));

        File.WriteAllText(RootDocument, "{ this is not json");

        index.NextCheckUntil(
            () => index.ReadFromItsPluginFileForItsUnreadableSource(Plugin), "the binary read in the tree's place");

        Assert.Equal(BaselineHeightMax, HeightMaxOf(index.DocumentOf(_npc, Plugin)));
        Assert.Empty(index.Status.Failures);
    }

    private static float HeightMaxOf(RecordDetail document) =>
        Assert.IsType<JsonElement>(document.Fields.Single(f => f.Metadata.Name == "HeightMax").Value).GetSingle();
}

public sealed class TemplatedCompareTests : IDisposable
{
    private readonly PluginFixtureData _fixture;
    private readonly OpenedIndex _index;
    private readonly FormKey _npcKey;
    private readonly FormKey _templateKey;

    public TemplatedCompareTests()
    {
        Npc? npc = null;
        Npc? template = null;
        _fixture = new PluginFixtureBuilder("medit-templated-compare")
            .WithPlugin("Base.esm", mod =>
            {
                template = mod.Npcs.AddNew("EncRaider01");
                npc = mod.Npcs.AddNew("RaiderTemplated");
                npc.UseTemplateActors = Npc.TemplateActorType.Traits;
                npc.DefaultTemplate.SetTo(template.FormKey);
            })
            .WithPlugin("Untemplated.esp", mod =>
            {
                var copy = npc.Require().DeepCopy();
                copy.UseTemplateActors = 0;
                mod.Npcs.Add(copy);
            })
            .Build();
        _index = Indexes.Reconciled(_fixture);
        (_npcKey, _templateKey) = (npc.Require().FormKey, template.Require().FormKey);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private CompareOverride Column(string plugin) =>
        (_index.Queries.GetCompare(_npcKey.ToString()).Value() ?? throw new InvalidOperationException($"Expected {_npcKey} to compare."))
            .Overrides.Single(o => o.Plugin == plugin);

    [Fact]
    public void ACopysTemplatedField_ComesWithItsFlagAndTheTemplateAsAReferenceReads()
    {
        var race = Column("Base.esm").Templated.Require()["Race"];

        Assert.Equal(("Traits", _templateKey.ToString(), "EncRaider01"), (race.Flag, race.Template, race.Resolution.EditorId));
    }

    [Fact]
    public void ACopyThatClearsTheFlag_HasNoTemplatedField()
    {
        Assert.Null(Column("Untemplated.esp").Templated);
    }
}

public sealed class TemplatedConflictTests : IDisposable
{
    private readonly PluginFixtureData _fixture;
    private readonly OpenedIndex _index;
    private readonly FormKey _lastTemplatedKey;
    private readonly FormKey _middleTemplatedKey;
    private readonly FormKey _factionsTemplatedKey;

    public TemplatedConflictTests()
    {
        Npc? lastTemplated = null;
        Npc? middleTemplated = null;
        Race? first = null;
        Race? second = null;
        Race? third = null;
        Npc? template = null;
        Npc? factionsTemplated = null;
        Faction? faction = null;
        _fixture = new PluginFixtureBuilder("medit-templated-conflict")
            .WithPlugin("Base.esm", mod =>
            {
                template = mod.Npcs.AddNew("Template");
                (first, second, third) = (mod.Races.AddNew("First"), mod.Races.AddNew("Second"), mod.Races.AddNew("Third"));
                lastTemplated = mod.Npcs.AddNew("LastTemplated");
                lastTemplated.Race.SetTo(first.FormKey);
                lastTemplated.VirtualMachineAdapter = new VirtualMachineAdapter { Scripts = [new ScriptEntry { Name = "Base" }] };
                middleTemplated = mod.Npcs.AddNew("MiddleTemplated");
                middleTemplated.Race.SetTo(first.FormKey);
                faction = mod.Factions.AddNew("Guild");
                factionsTemplated = mod.Npcs.AddNew("FactionsTemplated");
            })
            .WithPlugin("Middle.esp", mod =>
            {
                var copy = middleTemplated.Require().DeepCopy();
                copy.UseTemplateActors = Npc.TemplateActorType.Traits;
                copy.DefaultTemplate.SetTo(template.Require().FormKey);
                copy.Race.SetTo(second.Require().FormKey);
                mod.Npcs.Add(copy);
            })
            .WithPlugin("Top.esp", mod =>
            {
                var copy = middleTemplated.Require().DeepCopy();
                copy.Race.SetTo(third.Require().FormKey);
                mod.Npcs.Add(copy);
                var last = lastTemplated.Require().DeepCopy();
                last.UseTemplateActors = Npc.TemplateActorType.Traits | Npc.TemplateActorType.Script;
                last.DefaultTemplate.SetTo(template.Require().FormKey);
                last.Race.SetTo(second.Require().FormKey);
                last.VirtualMachineAdapter = new VirtualMachineAdapter { Scripts = [new ScriptEntry { Name = "Top" }] };
                mod.Npcs.Add(last);
                var factions = factionsTemplated.Require().DeepCopy();
                factions.UseTemplateActors = Npc.TemplateActorType.Factions;
                factions.DefaultTemplate.SetTo(template.Require().FormKey);
                factions.Factions.Add(new RankPlacement { Faction = new FormLink<IFactionGetter>(faction.Require().FormKey), Rank = 1 });
                mod.Npcs.Add(factions);
            })
            .Build();
        _index = Indexes.Reconciled(_fixture);
        (_lastTemplatedKey, _middleTemplatedKey, _factionsTemplatedKey) =
            (lastTemplated.Require().FormKey, middleTemplated.Require().FormKey, factionsTemplated.Require().FormKey);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private FieldDiff Row(FormKey record, string field = "Race") =>
        (_index.Queries.GetCompare(record.ToString()).Value() ?? throw new InvalidOperationException($"Expected {record} to compare."))
            .Diffs.Single(d => d.FieldName == field);

    [Fact]
    public void AFieldTheLastCopyTemplates_HasNoWinner_AndNoConflictColour()
    {
        var race = Row(_lastTemplatedKey);

        Assert.True(race.NoWinner);
        Assert.Empty(race.CellStates);
        Assert.Equal(ConflictAll.NoConflict, race.ConflictAll);
    }

    [Fact]
    public void AFieldAnEarlierCopyTemplates_TakesNoPartInTheComparison_AndTheLastCopyWinsIt()
    {
        var race = Row(_middleTemplatedKey);

        Assert.False(race.NoWinner);
        Assert.Equal("Top.esp", race.WinnerColumn);
        Assert.DoesNotContain("Middle.esp", race.CellStates.Keys);
        Assert.Equal(ConflictThis.Override, race.CellStates["Top.esp"]);
    }

    [Fact]
    public void TheRowsUnderATemplatedField_HaveNoWinnerEither()
    {
        var factions = Row(_factionsTemplatedKey, "Factions");

        var element = Assert.Single(factions.Children.Require());
        Assert.True(element.NoWinner);
        Assert.Empty(element.CellStates);
    }

    [Fact]
    public void TheMembersOfATemplatedStruct_HaveNoWinnerEither()
    {
        var scripts = Assert.Single(Row(_lastTemplatedKey, "VirtualMachineAdapter").Children.Require(), d => d.FieldName == "Scripts");

        Assert.True(scripts.NoWinner);
        Assert.Empty(scripts.CellStates);
    }

    [Fact]
    public void ATemplatedField_IsNoConflictInARecordComparedWithItsUntemplatedCopy_ThoughTheValuesDiffer()
    {
        var copies = new[] { "Base.esm", "Middle.esp" }
            .Select(plugin => new RecordCopy(_middleTemplatedKey.ToString(), new PluginAddress(plugin, PluginOrigin.DataDirectory)))
            .ToList();

        var race = _index.Queries.GetCompareRecords(copies).Compared().Diffs.Single(d => d.FieldName == "Race");

        Assert.Equal(ConflictAll.NoConflict, race.ConflictAll);
        var focusStates = race.CellStatesByFocus.Require().Values;
        Assert.All(focusStates, states => Assert.DoesNotContain(states.Keys, column => column.Contains("Middle.esp", StringComparison.Ordinal)));
    }
}

public sealed partial class ValidateByStampsTests : IDisposable
{
    private readonly FakeTimeProvider _clock = new(TimeProvider.System.GetUtcNow());
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _mod;
    private readonly LoadOrderEntry _partner;
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly CountingTreeSource _source;
    private readonly OpenedIndex _index;
    private readonly string _npc;

    public ValidateByStampsTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("validate-by-stamps")
            .WithPlugin("Fixture.esp", mod =>
            {
                npc = mod.Npcs.AddNew("FixtureNpc").FormKey;
                var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
                subBlock.Items.Add(new Cell(mod) { EditorID = "ExteriorCell", Grid = new CellGrid { Point = new P2Int(3, 4) } });
                var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
                block.Items.Add(subBlock);
                var world = new Worldspace(mod) { EditorID = "FixtureWorld" };
                world.SubCells.Add(block);
                mod.Worldspaces.Add(world);
            }, origin: "FixtureMod")
            .WithPlugin("Partner.esp", mod => mod.Npcs.AddNew("PartnerNpc"), origin: "PartnerMod")
            .BuildScattered()
            .CompiledPlugin();
        _mod = _fixture.Plugins.Single(p => p.Name == "Fixture.esp");
        _partner = _fixture.Plugins.Single(p => p.Name == "Partner.esp");
        _npc = npc.ToString();
        _source = new CountingTreeSource(TestAdapters.Source(_clock));
        _index = Indexes.Reconciled(_fixture, notifications: _notifications, source: _source);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private RecordDetail Npc => _index.DocumentOf(_npc, _mod.Key);

    private WorkingTreeState NpcState =>
        _index.RowOf(_npc, _mod.Key)?.WorkingTreeState ?? throw new InvalidOperationException($"Expected {_npc} to be listed.");

    private void ValidateUntilEditorId(string editorId) =>
        _index.NextCheckUntil(() => NpcNamed(editorId), $"the record named {editorId}");

    private bool NpcNamed(string editorId) =>
        _index.Queries.GetCompareRecords([new RecordCopy(_npc, _mod.Key)]).Holds(out var answer, out _)
        && answer.Compare is { } compare
        && compare.Overrides.Single().EditorId == editorId;

    private void ValidateUntilSourceUnreadable() =>
        _index.NextCheckUntil(() => _index.ReadFromItsPluginFileForItsUnreadableSource(_mod.Key), "the plugin file read in place of its source");

    private string NpcFile => _mod.SourceFileOf(Npc);

    [Fact]
    public void AHandEditOfTheSameLengthThatKeepsTheModificationTime_IsStillFound()
    {
        var file = NpcFile;
        var modified = File.GetLastWriteTimeUtc(file);
        File.WriteAllText(file, File.ReadAllText(file).Replace("\"FixtureNpc\"", "\"FixtureNpX\"", StringComparison.Ordinal));
        File.SetLastWriteTimeUtc(file, modified);

        ValidateUntilEditorId("FixtureNpX");

        Assert.Equal("FixtureNpX", Npc.EditorId);
    }

    [Theory]
    [InlineData("{0}")]
    [InlineData("RenamedByHand.json")]
    public void ADeletedDocumentWrittenBackByHand_ComesBack(string writtenTo)
    {
        var file = NpcFile;
        var text = File.ReadAllText(file);
        File.Delete(file);
        _index.NextCheckUntil(() => _index.CopyIn(_npc, _mod.Key) is null, "the record gone");
        File.WriteAllText(AnotherTool.Beside(file, writtenTo), text);

        ValidateUntilEditorId("FixtureNpc");

        Assert.Equal("FixtureNpc", Npc.EditorId);
        Assert.Equal(WorkingTreeState.None, NpcState);
    }

    [Fact]
    public void ADocumentDeletedByHand_LosesItsRows_WithoutItsRecordLookedForInTheTree()
    {
        File.Delete(NpcFile);
        var locatesBefore = _source.LocatesAsked;

        _index.NextCheckUntil(() => _index.CopyIn(_npc, _mod.Key) is null, "the record gone");

        Assert.Equal(locatesBefore, _source.LocatesAsked);
    }

    [Fact]
    public void AnUncommittedDocumentDeletedByHand_LosesItsRows()
    {
        const string created = "000900:Fixture.esp";
        _index.Create(_mod, created, "npc_", "CreatedNpc",
            _index.BodyOf(_npc, _mod.Key)
                .Replace(_npc, created, StringComparison.Ordinal)
                .Replace("\"FixtureNpc\"", "\"CreatedNpc\"", StringComparison.Ordinal));
        File.Delete(_mod.SourceFileOf(_index.DocumentOf(created, _mod.Key)));

        _index.NextCheck();

        Assert.Null(_index.CopyIn(created, _mod.Key));
    }

    [Fact]
    public void ADocumentThatCouldNotBeRead_IsRefreshedByTheNextValidation()
    {
        _mod.HandEdit(Npc, "\"FixtureNpc\"", "\"RenamedByHand\"");
        _index.NextCheck();
        Assert.Equal(WorkingTreeState.Modified, NpcState);
        using (new FileStream(NpcFile, FileMode.Open, FileAccess.Read, FileShare.None))
            ValidateUntilSourceUnreadable();
        Assert.Equal("FixtureNpc", Npc.EditorId);

        _index.NextCheck();

        Assert.Equal("RenamedByHand", Npc.EditorId);
    }

    [Fact]
    public void ATreeThatReturns_ReplacesTheBinarysRows()
    {
        _mod.HandEdit(Npc, "\"FixtureNpc\"", "\"RenamedByHand\"");
        _index.NextCheck();
        var treeThatLeavesAndReturns = PluginSourceRoot.In(_mod.ModFolderOf(), _mod.Name);
        Directory.Move(treeThatLeavesAndReturns, treeThatLeavesAndReturns + ".away");
        ValidateUntilEditorId("FixtureNpc");
        Directory.Move(treeThatLeavesAndReturns + ".away", treeThatLeavesAndReturns);

        ValidateUntilEditorId("RenamedByHand");

        Assert.Equal("RenamedByHand", Npc.EditorId);
    }

    [Theory]
    [InlineData("RenamedByHand.json")]
    public void ADocumentMovedByHand_KeepsItsRecord_AndAnnouncesNoChangeToIt(string movedTo)
    {
        var document = NpcFile;
        File.Move(document, AnotherTool.Beside(document, movedTo));

        var announced = _index.AnnouncedByChecks(_notifications, () => _partner.RenamedByHand(_index));

        Assert.Equal("FixtureNpc", Npc.EditorId);
        Assert.DoesNotContain(announced, Announcements.RowsChanged(_npc));
    }

    [Fact]
    public void ValidatingEveryPlugin_WhenOnePluginsTreeCannotBeRead_StillValidatesTheOthers()
    {
        FormKey other = default;
        using var fixture = new PluginFixtureBuilder("validate-two-compiled-plugin")
            .WithPlugin("Broken.esp", mod => mod.Npcs.AddNew("BrokenNpc"), origin: "BrokenMod")
            .WithPlugin("Sound.esp", mod => other = mod.Npcs.AddNew("SoundNpc").FormKey, origin: "SoundMod")
            .BuildScattered()
            .CompiledPlugin();
        using var index = Indexes.Reconciled(fixture);
        var broken = fixture.Plugins.Single(p => p.Name == "Broken.esp");
        var sound = fixture.Plugins.Single(p => p.Name == "Sound.esp");
        var brokenDocument = broken.SourceFileOf(index.DocumentOf(index.ListedIn(broken.Key).Single().FormKey, broken.Key));
        var backup = Path.Combine(Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(brokenDocument).Require(), "Backup")).FullName, Path.GetFileName(brokenDocument));
        File.Copy(brokenDocument, backup);
        sound.HandEdit(index.DocumentOf(other.ToString(), sound.Key), "\"SoundNpc\"", "\"EditedSoundNpc\"");

        index.NextCheckUntil(
            () => index.ReadFromItsPluginFileForItsUnreadableSource(broken.Key),
            "the broken plugin's file read in place of its source");

        Assert.Equal("EditedSoundNpc", index.DocumentOf(other.ToString(), sound.Key).EditorId);
    }
}

public sealed class ValidateContainerByStampsTests : IDisposable
{
    private readonly IndexedContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private string PlacedRefEditorId =>
        _fixture.Index.DocumentOf(_fixture.TemporaryRef, _fixture.Plugin).EditorId
        ?? throw new InvalidOperationException("Expected the placed reference to carry an EditorID.");

    private void ValidateUntilPlacedRefIsNamed(string editorId) =>
        _fixture.Index.NextCheckUntil(() => _fixture.Index.CopyIn(_fixture.TemporaryRef, _fixture.Plugin)?.EditorId == editorId, $"the placed reference named {editorId}");

    [Fact]
    public void AGitRevertOfAPlacedRefsOwningCellDocument_ReachesTheNextRead()
    {
        var cellDocument = _fixture.Mod.SourceFileContaining(ContainerModPlugin.TemporaryRefEditorId);
        File.WriteAllText(
            cellDocument,
            File.ReadAllText(cellDocument).Replace($"\"{ContainerModPlugin.TemporaryRefEditorId}\"", "\"EditedByHand\"", StringComparison.Ordinal));
        ValidateUntilPlacedRefIsNamed("EditedByHand");

        _fixture.Entry.Git("checkout", "--", Path.GetRelativePath(_fixture.Entry.ModFolderOf(), cellDocument).Replace('\\', '/'));

        ValidateUntilPlacedRefIsNamed(ContainerModPlugin.TemporaryRefEditorId);
        Assert.Equal(ContainerModPlugin.TemporaryRefEditorId, PlacedRefEditorId);
        Assert.Equal(WorkingTreeState.None, _fixture.Index.RowOf(_fixture.TemporaryRef, _fixture.Plugin)?.WorkingTreeState);
        Assert.Equal(WorkingTreeState.None, _fixture.Index.RowOf(_fixture.EmbedCell, _fixture.Plugin)?.WorkingTreeState);
    }

    [Theory]
    [InlineData("wrld", ContainerModPlugin.WorldspaceEditorId)]
    public void AContainerDirectoryDeletedThenWrittenByHandUnderANameWithoutItsFormKey_BringsItsRecordBack(string recordType, string editorId)
    {
        var formKey = _fixture.Index.Queries.GetRecords([recordType], _fixture.Plugin, search: null, limit: 10, offset: 0).Value()
            .Items.Single(row => row.EditorId == editorId).FormKey;
        var document = _fixture.Mod.SourceFileContaining(editorId);
        var directory = Path.GetDirectoryName(document).Require();
        var text = File.ReadAllText(document);
        Directory.Delete(directory, recursive: true);
        _fixture.Index.NextCheckUntil(() => _fixture.Index.CopyIn(formKey, _fixture.Plugin) is null, "the container gone");

        var written = Path.Combine(AnotherTool.Beside(directory, "RenamedByHand"), Path.GetFileName(document));
        Directory.CreateDirectory(Path.GetDirectoryName(written).Require());
        File.WriteAllText(written, text);
        _fixture.Index.NextCheckUntil(() => _fixture.Index.CopyIn(formKey, _fixture.Plugin) is not null, "the container back");

        Assert.Equal(editorId, _fixture.Index.DocumentOf(formKey, _fixture.Plugin).EditorId);
    }
}

public sealed class VmadCompareTests : IDisposable
{
    private const string Field = "VirtualMachineAdapter";

    private readonly PluginFixtureData _fixture;
    private readonly OpenedIndex _index;
    private readonly string _scriptedNpc;
    private readonly string _scriptedQuest;
    private readonly string _breakQuest;

    public VmadCompareTests()
    {
        string? scriptedNpc = null;
        string? scriptedQuest = null;
        string? breakQuest = null;
        _fixture = new PluginFixtureBuilder("medit-vmad-compare")
            .WithPlugin("Base.esm", mod =>
            {
                var npc = mod.Npcs.AddNew("ScriptedNPC");
                var adapter = new VirtualMachineAdapter { Version = 6, ObjectFormat = 2 };
                adapter.Scripts.Add(NamedScript("Ambush", "Radius", 10));
                adapter.Scripts.Add(NamedScript("Guard", "Radius", 20));
                npc.VirtualMachineAdapter = adapter;
                scriptedNpc = npc.FormKey.ToString();

                var quest = mod.Quests.AddNew("ScriptedQuest");
                quest.VirtualMachineAdapter = QuestAdapterWith(aliasLevel: 1);
                scriptedQuest = quest.FormKey.ToString();

                var fragmentQuest = mod.Quests.AddNew("FragmentQuest");
                fragmentQuest.VirtualMachineAdapter = new QuestAdapter { Version = 6, ObjectFormat = 2 };
                breakQuest = fragmentQuest.FormKey.ToString();
            })
            .WithPlugin("Top.esp", (mod, built) =>
            {
                var npcKeepingOnlyGuardMastersAmbushAbsentNotRenamed = built[0].Npcs.First().DeepCopy();
                var adapter = new VirtualMachineAdapter { Version = 6, ObjectFormat = 2 };
                adapter.Scripts.Add(NamedScript("Guard", "Radius", 20));
                npcKeepingOnlyGuardMastersAmbushAbsentNotRenamed.VirtualMachineAdapter = adapter;
                mod.Npcs.Set(npcKeepingOnlyGuardMastersAmbushAbsentNotRenamed);

                var questDisagreeingOnlyInAnAliasScriptsOwnProperty = built[0].Quests.Single(q => q.EditorID == "ScriptedQuest").DeepCopy();
                questDisagreeingOnlyInAnAliasScriptsOwnProperty.VirtualMachineAdapter = QuestAdapterWith(aliasLevel: 2);
                mod.Quests.Set(questDisagreeingOnlyInAnAliasScriptsOwnProperty);

                var questWhoseAdapterEndsAtItsBreak = built[0].Quests.Single(q => q.EditorID == "FragmentQuest").DeepCopy();
                questWhoseAdapterEndsAtItsBreak.VirtualMachineAdapter = new QuestAdapter { Version = 6, ObjectFormat = 2, Versioning = QuestAdapter.VersioningBreaks.Break0 };
                mod.Quests.Set(questWhoseAdapterEndsAtItsBreak);
            })
            .Build();
        _index = Indexes.Reconciled(_fixture);
        (_scriptedNpc, _scriptedQuest, _breakQuest) = (scriptedNpc.Require(), scriptedQuest.Require(), breakQuest.Require());
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static ScriptEntry NamedScript(string name, string property, int value)
    {
        var script = new ScriptEntry { Name = name, Flags = ScriptEntry.Flag.Local };
        script.Properties.Add(new ScriptIntProperty { Name = property, Flags = ScriptProperty.Flag.Edited, Data = value });
        return script;
    }

    private static QuestAdapter QuestAdapterWith(int aliasLevel)
    {
        var adapter = new QuestAdapter { Version = 6, ObjectFormat = 2 };
        var alias = new QuestFragmentAlias { Version = 6, ObjectFormat = 2 };
        alias.Property.Alias = 0;
        alias.Scripts.Add(NamedScript("AliasScript", "Level", aliasLevel));
        adapter.Aliases.Add(alias);
        return adapter;
    }

    private static IReadOnlyList<FieldDiff> Children(FieldDiff diff) =>
        diff.Children ?? throw new InvalidOperationException($"Expected \"{diff.FieldName}\" to have children.");

    private static FieldDiff Child(FieldDiff diff, string name) =>
        Children(diff).Single(c => c.FieldName == name);

    private FieldDiff Adapter(string record)
    {
        var compare = _index.Queries.GetCompare(record).Value()
            ?? throw new InvalidOperationException($"Expected {record} to resolve to a compare result.");
        return compare.Diffs.Single(d => d.FieldName == Field);
    }

    [Fact]
    public void ScriptsPresentInOneOverrideOnly_AlignByName_NotPositionallyAgainstTheOtherOverridesFirstScript()
    {
        var scripts = Child(Adapter(_scriptedNpc), "Scripts");

        Assert.Equal(["Ambush", "Guard"], Children(scripts).Select(c => c.FieldName));
        var ambush = Child(scripts, "Ambush");
        Assert.NotNull(ambush.Values["Base.esm"]);
        Assert.Null(ambush.Values["Top.esp"]);
        var guard = Child(scripts, "Guard");
        var guardBase = guard.Values["Base.esm"];
        var guardTop = guard.Values["Top.esp"];
        Assert.NotNull(guardBase);
        Assert.NotNull(guardTop);
        Assert.Equal(guardBase.ToString(), guardTop.ToString());
    }

    [Fact]
    public void AConflictConfinedToAnAliasScript_IsReportedAtThatMember_UnderTheAliasNumberScriptNameAndPropertyNameKeys()
    {
        var adapter = Adapter(_scriptedQuest);

        var properties = Child(Child(Child(Child(Child(adapter, "Aliases"), "0"), "Scripts"), "AliasScript"), "Properties");
        var row = Child(Child(properties, "Level"), "Data");
        Assert.Equal(ConflictThis.Override, row.CellStates["Top.esp"]);
        Assert.Equal("Top.esp", row.WinnerColumn);
    }

    [Fact]
    public void AConflictConfinedToAnAliasScript_LeavesTheAdaptersSiblingMembersIdenticalAndTheEmptyListsBothDocumentsOmitAsNoRows()
    {
        var adapter = Adapter(_scriptedQuest);

        Assert.Equal(ConflictThis.IdenticalToMaster, Child(adapter, "Script").CellStates["Top.esp"]);
        Assert.DoesNotContain(Children(adapter), c => c.FieldName is "Scripts" or "Fragments");
    }

    [Fact]
    public void AMemberAnOverridesBreakLeavesUnheld_DiffersFromTheMastersDefault_AndReadsAsNothingThere()
    {
        var extraBindDataVersion = Child(Adapter(_breakQuest), "ExtraBindDataVersion");

        Assert.Null(extraBindDataVersion.Values["Base.esm"]);
        Assert.Null(extraBindDataVersion.Values["Top.esp"]);
        Assert.Equal(ConflictThis.Override, extraBindDataVersion.CellStates["Top.esp"]);
    }

    [Fact]
    public void AMemberAnOverridesBreakLeavesUnheld_ReadsAsNothingThere_ThoughItsDocumentSpellsIt()
    {
        var top = new LoadOrder.PluginAddress("Top.esp", LoadOrder.PluginOrigin.DataDirectory);
        Assert.Contains("\"Script\"", _index.Queries.GetRenderedDocument(top, _breakQuest).Value().Require().Text, StringComparison.Ordinal);

        Assert.All(Children(Adapter(_breakQuest)).Where(c => c.FieldName == "Script"), script => Assert.Null(script.Values["Top.esp"]));
    }
}

public sealed class WinnerSelectionTests : IDisposable
{
    private static readonly PluginAddress BaseKey = new("Base.esm", "BaseMod");
    private static readonly PluginAddress OverKey = new("Over.esp", "OverMod");

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;
    private readonly string _npc;

    public WinnerSelectionTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("winners-derived-table")
            .WithPlugin("Base.esm", mod => npc = mod.Npcs.AddNew("TestNpc").FormKey, origin: BaseKey.Origin)
            .WithPlugin("Over.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                var basePlugin = built.Single(m => m.ModKey.FileName == "Base.esm");
                mod.Npcs.Set(basePlugin.Npcs.First(n => n.FormKey == npc).DeepCopy());
            }, origin: OverKey.Origin)
            .BuildScattered();
        _npc = npc.ToString();
        _index = Indexes.Open(_holder);
        Reconcile(_fixture.Plugins);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private void Reconcile(IReadOnlyList<LoadOrderEntry> plugins) =>
        _index.Reconcile(_holder, _fixture.DataFolder, plugins, GameRelease.Fallout4);

    private PluginAddress? WinnerOf(string formKey) =>
        _index.Queries.GetWinner(formKey).Value() is { } winner ? new PluginAddress(winner.Plugin, winner.Origin) : null;

    [Fact]
    public void TheLatestParticipatingPlugin_IsTheWinner_OncePerFormKey_AndAgainAfterAReconcileOfTheSameSnapshot()
    {
        Assert.Equal(OverKey, WinnerOf(_npc));

        Assert.Single(_index.StackOf(_npc), copy => copy.IsWinner);

        static string HeaderFormKeyOf(PluginAddress plugin) => PluginHeader.FormKeyFor(ModKey.FromFileName(plugin.Name));
        PluginAddress?[] headerWinners =
            [WinnerOf(HeaderFormKeyOf(BaseKey)), WinnerOf(HeaderFormKeyOf(OverKey))];
        Assert.Equal<PluginAddress?>(
            [BaseKey, OverKey], headerWinners);

        PluginBinaries.Touch(_fixture.Plugins.Single(p => p.Name == OverKey.Name).Path);
        _index.NextCheck();
        Assert.Equal(OverKey, WinnerOf(_npc));
        Assert.Single(_index.StackOf(_npc), copy => copy.IsWinner);
    }
}

public sealed partial class WorkingTreeChangeTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _base;
    private readonly PluginAddress _baseKey;
    private readonly string _formKey;

    public WorkingTreeChangeTests()
    {
        FormKey fk = default;
        _fixture = new PluginFixtureBuilder("working-tree-change")
            .WithPlugin("Base.esm", mod => fk = mod.Npcs.AddNew("OriginalName").FormKey, origin: "BaseMod")
            .BuildScattered()
            .CompiledPlugin();
        _base = _fixture.Plugins.Single();
        _baseKey = _base.Key;
        _formKey = fk.ToString();
    }

    public void Dispose() => _fixture.Dispose();

    private RecordSummary RowOf(OpenedIndex index) =>
        index.RowOf(_formKey, _baseKey) ?? throw new InvalidOperationException($"Expected {_formKey} to be listed.");

    [Fact]
    public void AnEdit_MakesTheEffectiveDocumentServeTheNewBody()
    {
        using var index = Indexes.Reconciled(_fixture);
        var committed = index.DocumentOf(_formKey, _baseKey);
        var committedBody = index.BodyOf(_formKey, _baseKey);
        var editedBody = committedBody.Replace("OriginalName", "EditedName", StringComparison.Ordinal);
        Assert.NotEqual(committedBody, editedBody);

        index.Edit(_base, committed, editedBody);

        Assert.Equal(editedBody, index.BodyOf(_formKey, _baseKey));
        Assert.Equal("EditedName", index.DocumentOf(_formKey, _baseKey).EditorId);
        Assert.Equal("EditedName", RowOf(index).EditorId);
    }
}

public sealed partial class WorkingTreeDeletionTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _base;
    private readonly LoadOrderEntry _winner;
    private readonly PluginAddress _baseKey;
    private readonly PluginAddress _winnerKey;
    private readonly string _npc;
    private readonly string _raceA;
    private readonly string _raceB;

    public WorkingTreeDeletionTests()
    {
        FormKey npc = default, raceA = default, raceB = default;
        _fixture = new PluginFixtureBuilder("working-tree-deletion")
            .WithPlugin("Base.esm", mod =>
            {
                raceA = mod.Races.AddNew("RaceA").FormKey;
                raceB = mod.Races.AddNew("RaceB").FormKey;
                var n = mod.Npcs.AddNew("TestNpc");
                n.Race.SetTo(raceA);
                npc = n.FormKey;
            }, origin: "BaseMod")
            .WithPlugin("Winner.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                var basePlugin = built.Single(m => m.ModKey.FileName == "Base.esm");
                mod.Npcs.Set(basePlugin.Npcs.First(n => n.FormKey == npc).DeepCopy());
            }, origin: "WinnerMod")
            .BuildScattered()
            .CompiledPlugin();
        _base = _fixture.Plugins.Single(p => p.Name == "Base.esm");
        _winner = _fixture.Plugins.Single(p => p.Name == "Winner.esp");
        _baseKey = _base.Key;
        _winnerKey = _winner.Key;
        (_npc, _raceA, _raceB) = (npc.ToString(), raceA.ToString(), raceB.ToString());
    }

    public void Dispose() => _fixture.Dispose();

    private static IEnumerable<(string Plugin, bool IsWinner)> StackOf(OpenedIndex index, string formKey) =>
        index.StackOf(formKey).Select(copy => (copy.Plugin, copy.IsWinner));

    private static bool ReferencedFromBase(OpenedIndex index, string target, string formKey) =>
        index.Queries.GetReferencesInActiveOrCompiledPlugins(target).Value().Any(r => r.FormKey == formKey && r.Plugin == "Base.esm");

    private const string ActivePlugins = "active_plugins";

    private void AwaitBasePromoted(OpenedIndex index) =>
        Waits.Reached(() => StackOf(index, _npc).SequenceEqual([("Base.esm", true)]), "Base.esm winning the stack");

    private OpenedIndex IndexWhoseSweepFailedAfterDeletingTheWinner()
    {
        var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);
        IndexFiles.Execute(_fixture.InstanceRoot, $"ALTER TABLE {ActivePlugins} RENAME TO active_aside");
        _winner.RemoveFromTree(index.DocumentOf(_npc, _winnerKey));
        index.SignalChange();
        Waits.Reached(() => index.Status.State == LoadOrderState.Failed, "the failed sweep's status");
        IndexFiles.Execute(_fixture.InstanceRoot, $"ALTER TABLE active_aside RENAME TO {ActivePlugins}");
        return index;
    }

    [Fact]
    public void AWinnerSweepThatFails_FailsTheStatus_AndStaysOwedUntilALaterCheckLandsIt()
    {
        using var index = IndexWhoseSweepFailedAfterDeletingTheWinner();

        index.SignalChange();

        AwaitBasePromoted(index);
    }

    [Fact]
    public void AWinnerSweepOwed_IsPaidByACheckThatNamesNoHeldPlugin()
    {
        using var index = IndexWhoseSweepFailedAfterDeletingTheWinner();

        index.SignalChange([new PluginAddress("Absent.esp", "AbsentMod")]);

        AwaitBasePromoted(index);
    }

    [Fact]
    public void DeletingTheWinningOverride_PromotesTheNextPluginDown_AtEffective()
    {
        using var index = Indexes.Reconciled(_fixture);
        Assert.Equal("Winner.esp", index.Queries.GetWinner(_npc).Value()?.Plugin);

        index.Delete(_winner, index.DocumentOf(_npc, _winnerKey));

        var effectiveWinner = index.Queries.GetWinner(_npc).Value();
        Assert.NotNull(effectiveWinner);
        Assert.Equal("Base.esm", effectiveWinner.Plugin);
        Assert.True(effectiveWinner.IsWinner);
        Assert.Equal([("Base.esm", true)], StackOf(index, _npc));
    }

    [Fact]
    public void RestoringADeletedOverride_MakesItTheEffectiveWinnerAgain()
    {
        using var index = Indexes.Reconciled(_fixture);
        var winnersBody = index.BodyOf(_npc, _winnerKey);

        index.Delete(_winner, index.DocumentOf(_npc, _winnerKey));
        Assert.Equal("Base.esm", index.Queries.GetWinner(_npc).Value()?.Plugin);

        var edited = winnersBody.Replace("TestNpc", "RestoredByWorkingTree", StringComparison.Ordinal);
        Assert.NotEqual(winnersBody, edited);
        index.Create(_winner, _npc, "npc_", "TestNpc", edited);

        var effectiveWinner = index.Queries.GetWinner(_npc).Value();
        Assert.NotNull(effectiveWinner);
        Assert.Equal("Winner.esp", effectiveWinner.Plugin);
        Assert.True(effectiveWinner.IsWinner);
        Assert.Equal("RestoredByWorkingTree", effectiveWinner.EditorId);

        Assert.Equal([("Base.esm", false), ("Winner.esp", true)], StackOf(index, _npc));
        Assert.NotEqual(WorkingTreeState.None, index.RowOf(_npc, _winnerKey)?.WorkingTreeState);
    }
}

public sealed partial class WorkingTreeEmbeddedChildTests : IDisposable
{
    private readonly IndexedContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private void Project(string formKey, string? body) =>
        _fixture.Index.Project(_fixture.Entry, [(formKey, body)]);

    private string CellBody() => _fixture.Entry.SourceTextOf(_fixture.Index.DocumentOf(_fixture.EmbedCell, _fixture.Plugin));

    private string CellBodyAfterCodecRoundTripThrough(Action<JsonArray> changeTemporaryRefs)
    {
        var cell = JsonNode.Parse(CellBody())?.AsObject() ?? throw new InvalidOperationException("Expected the cell's body to be an object.");
        changeTemporaryRefs(cell["Temporary"]?.AsArray() ?? throw new InvalidOperationException("Expected the cell to hold temporary refs."));
        return RecordTextCodec.RoundTrip(cell.ToJsonString(), GameRelease.Fallout4, "cell");
    }

    [Fact]
    public void ApplyingAContainersDocument_WithAChildHeldAtNeitherRef_CreatesTheChildsRowAndPlacement()
    {
        var newRef = FormKey.Factory($"000F10:{ContainerMod.PluginName}");
        var body = CellBodyAfterCodecRoundTripThrough(temporary =>
        {
            var appended = (temporary[0]?.DeepClone().AsObject()) ?? throw new InvalidOperationException("Expected a temporary ref to copy.");
            appended["FormKey"] = newRef.ToString();
            appended["EditorID"] = "AppendedRef";
            temporary.Add(appended);
        });

        Project(_fixture.EmbedCell, body);

        Assert.Equal("AppendedRef", _fixture.Index.DocumentOf(newRef.ToString(), _fixture.Plugin).EditorId);
        Assert.Equal(WorkingTreeState.Added, _fixture.Index.RowOf(newRef.ToString(), _fixture.Plugin)?.WorkingTreeState);
        Assert.Equal("temporary", _fixture.Index.PlacementGroupIn(_fixture.Plugin, _fixture.EmbedCell, newRef.ToString()));
    }

    [Fact]
    public void ApplyingAContainersDocument_WithAChildHeldAtNeitherRef_MakesTheChildsOneCopyItsWinner()
    {
        var newRef = $"000F10:{ContainerMod.PluginName}";
        var body = CellBodyAfterCodecRoundTripThrough(temporary =>
        {
            var appended = (temporary[0]?.DeepClone().AsObject()) ?? throw new InvalidOperationException("Expected a temporary ref to copy.");
            appended["FormKey"] = newRef;
            temporary.Add(appended);
        });

        Project(_fixture.EmbedCell, body);

        Assert.True(_fixture.Index.StackOf(newRef).Single().IsWinner);
    }

    [Fact]
    public void ApplyingAContainersDocument_ThatNoLongerCarriesAChild_RemovesTheChildAtEffective()
    {
        var removed = _fixture.TemporaryRef;
        var body = CellBodyAfterCodecRoundTripThrough(temporary =>
        {
            var target = temporary.Single(placed => placed?["FormKey"]?.GetValue<string>() == removed);
            Assert.True(temporary.Remove(target));
        });

        Project(_fixture.EmbedCell, body);

        Assert.Null(_fixture.Index.CopyIn(removed, _fixture.Plugin));
        Assert.Null(_fixture.Index.PlacementGroupIn(_fixture.Plugin, _fixture.EmbedCell, removed));
        var siblingInTheOtherSlot = _fixture.PersistentRef;
        Assert.NotNull(_fixture.Index.CopyIn(siblingInTheOtherSlot, _fixture.Plugin));
        Assert.Equal("persistent", _fixture.Index.PlacementGroupIn(_fixture.Plugin, _fixture.EmbedCell, siblingInTheOtherSlot));
    }

    [Fact]
    public void DeletingAContainer_TakesEveryEmbeddedDescendantWithIt_TwoLevelsDeep()
    {
        Project(_fixture.Worldspace, null);

        Assert.All(
            new[] { _fixture.Worldspace, _fixture.TopCell, _fixture.TopCellRef }.Select(formKey => _fixture.Index.CopyIn(formKey, _fixture.Plugin)),
            Assert.Null);
        var refInAnotherContainer = _fixture.TemporaryRef;
        Assert.NotNull(_fixture.Index.CopyIn(refInAnotherContainer, _fixture.Plugin));
    }

    [Fact]
    public void ApplyingAContainersDocument_DerivesTheEmbeddedChildsOwnDocument()
    {
        var scaleEditReachingOnlyTemporaryRefBecauseThePlacedRefsCarryDistinctScales =
            CellBody().Replace("\"Scale\": 1.0", "\"Scale\": 2.5", StringComparison.Ordinal);
        Assert.NotEqual(CellBody(), scaleEditReachingOnlyTemporaryRefBecauseThePlacedRefsCarryDistinctScales);

        Project(_fixture.EmbedCell, scaleEditReachingOnlyTemporaryRefBecauseThePlacedRefsCarryDistinctScales);

        Assert.Contains("\"Scale\": 2.5", _fixture.Index.BodyOf(_fixture.TemporaryRef, _fixture.Plugin), StringComparison.Ordinal);
    }
}

public sealed class WrittenDocumentBatchTests : IDisposable
{
    private const long MemoryLimit = 64_000_000;
    private const int MoreThanHalfABatch = 1_500_000;
    private const string Added = "000F00:ContainerFixture.esp";

    private readonly ContainerMod _mod = new();
    private readonly ScratchDirectory _instance = new("medit-written-document-batch-");

    public void Dispose()
    {
        _instance.Dispose();
        _mod.Dispose();
    }

    [Fact]
    public void ADocumentAWriteGrowsAndOneItAdds_AreReadInABatchEach()
    {
        using var index = Indexes.Reconciled(_mod.DataFolder, [_mod.Entry], _instance, memoryLimit: MemoryLimit);
        var npc = _mod.Npc.ToString();
        var grown = Named(index.BodyOf(npc, _mod.Plugin));
        var added = grown.Replace(npc, Added, StringComparison.Ordinal).Replace($"\"{ContainerMod.NpcEditorId}\"", "\"Added\"", StringComparison.Ordinal);
        var repository = SourceMods.RepositoryOf(_mod.Entry);
        repository.Put(_mod.Plugin, new SourceDocument(npc, "npc_", ContainerMod.NpcEditorId, grown)).Wrote();
        repository.Put(_mod.Plugin, new SourceDocument(Added, "npc_", "Added", added)).Wrote();

        index.SignalChange([new PluginChange(_mod.Plugin, [
            _mod.Entry.SourceFileOf(new RecordIdentity(npc, "npc_", ContainerMod.NpcEditorId)),
            _mod.Entry.SourceFileOf(new RecordIdentity(Added, "npc_", "Added"))])]);
        Waits.Reached(() => index.CopyIn(Added, _mod.Plugin) is not null && !index.Status.Validating, "the watch's read");
        IndexFiles.LogQueries(_instance);

        Assert.Equal(2, index.Queries.GetCopyStates([npc, Added], _mod.Plugin).Value().Count);
        Assert.Equal(2L, IndexFiles.StartedCount(_instance, "body"));
    }

    private static string Named(string body)
    {
        var document = JsonNode.Parse(body).Require().AsObject();
        document["Name"] = new string('x', MoreThanHalfABatch);
        return document.ToJsonString();
    }
}
