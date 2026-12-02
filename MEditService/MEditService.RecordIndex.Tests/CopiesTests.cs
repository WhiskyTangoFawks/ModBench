using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.RecordIndex.Tests;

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
