using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.RecordIndex.Tests;

public sealed class CellLandscapeAndNavmeshChildrenTests : IDisposable
{
    private static readonly PluginAddress Key = new("Land.esp", PluginOrigin.DataDirectory);

    private readonly PluginFixtureData _fixture;
    private readonly OpenedIndex _index;
    private readonly string _landed;
    private readonly string _landOnly;
    private readonly string _bare;
    private readonly string _landscape;
    private readonly string _navmesh;
    private readonly string _raider;

    public CellLandscapeAndNavmeshChildrenTests()
    {
        FormKey landed = default, landOnly = default, bare = default, landscape = default, navmesh = default, raider = default;
        _fixture = new PluginFixtureBuilder("cell-land-navm")
            .WithPlugin(Key.Name, mod =>
            {
                var landedCell = new Cell(mod) { EditorID = "LandedCell" };
                var land = new Landscape(mod);
                var nav = new NavigationMesh(mod);
                var placed = new PlacedObject(mod) { EditorID = "raiderRef" };
                landedCell.Landscape = land;
                landedCell.NavigationMeshes.Add(nav);
                landedCell.Temporary.Add(placed);

                var landOnlyCell = new Cell(mod) { EditorID = "LandOnlyCell", Landscape = new Landscape(mod) };
                var bareCell = new Cell(mod) { EditorID = "BareCell" };
                var sub = new CellSubBlock { BlockNumber = 0 };
                sub.Cells.Add(landedCell);
                sub.Cells.Add(landOnlyCell);
                sub.Cells.Add(bareCell);
                var block = new CellBlock { BlockNumber = 0 };
                block.SubBlocks.Add(sub);
                mod.Cells.Records.Add(block);
                (landed, landOnly, bare, landscape, navmesh, raider) =
                    (landedCell.FormKey, landOnlyCell.FormKey, bareCell.FormKey, land.FormKey, nav.FormKey, placed.FormKey);
            })
            .Build();
        _index = Indexes.Reconciled(_fixture);
        (_landed, _landOnly, _bare, _landscape, _navmesh, _raider) =
            (landed.ToString(), landOnly.ToString(), bare.ToString(), landscape.ToString(), navmesh.ToString(), raider.ToString());
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    [Fact]
    public void ACellsTemporaryChildrenHoldItsLandscapeAndNavmeshesWithItsPlacedObjects()
    {
        var references = _index.Queries.GetCellChildRecords(Key, _landed).Value();

        Assert.Empty(references.Persistent);
        Assert.Equal(
            new[] { (_landscape, "land"), (_navmesh, "navm"), (_raider, "refr") }.OrderBy(c => c.Item1, StringComparer.Ordinal),
            references.Temporary.Select(t => (t.FormKey, t.RecordType)));
    }

    [Fact]
    public void ACellHoldingOnlyALandscapeHasChildren()
    {
        var cells = _index.Queries.GetInteriorCells(Key).Value().SelectMany(block => block.SubBlocks).SelectMany(sub => sub.Cells).ToList();

        Assert.True(cells.Single(c => c.FormKey == _landOnly).HasChildren);
        Assert.False(cells.Single(c => c.FormKey == _bare).HasChildren);
    }

    [Fact]
    public void TwoPluginsSharingAFilenameEachListOnlyTheirOwnLandscapeAndNavmeshes()
    {
        var first = new PluginAddress("Twin.esp", "ModA");
        var second = new PluginAddress("Twin.esp", "ModB");
        string cellKey = "";
        using var plugins = new PluginFixtureBuilder("cell-land-origin")
            .WithPlugin(first.Name, mod => cellKey = TwinCell(mod, withNavmesh: false), origin: first.Origin)
            .WithPlugin(second.Name, mod => TwinCell(mod, withNavmesh: true), origin: second.Origin)
            .BuildScattered();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);

        Assert.Equal(
            ["land"],
            index.WithWinner(holder, plugins.DataFolder, plugins.Plugins, first.Origin)
                .Queries.GetCellChildRecords(first, cellKey).Value().Temporary.Select(t => t.RecordType));
        Assert.Equal(
            ["land", "navm"],
            index.WithWinner(holder, plugins.DataFolder, plugins.Plugins, second.Origin)
                .Queries.GetCellChildRecords(second, cellKey).Value().Temporary.Select(t => t.RecordType));
    }

    private static string TwinCell(Fallout4Mod mod, bool withNavmesh)
    {
        var cell = new Cell(mod) { EditorID = "TwinCell", Landscape = new Landscape(mod) };
        if (withNavmesh) cell.NavigationMeshes.Add(new NavigationMesh(mod));
        var sub = new CellSubBlock { BlockNumber = 0 };
        sub.Cells.Add(cell);
        var block = new CellBlock { BlockNumber = 0 };
        block.SubBlocks.Add(sub);
        mod.Cells.Records.Add(block);
        return cell.FormKey.ToString();
    }
}

public partial class CompoundPluginIdentityTests
{
    [Fact]
    public void TwoOrigins_SameFilenameSameFormKeys_PlacementCellLocationAndFormReferencesPersist_EachNamingItsOrigin_ThroughModAThenModBOnOneIndex()
    {
        using var fixture = StructuralFixture("identity-structural", out var worldspaceKey, out var cellKey, out var placedKey, out var raceKey);
        using var index = Indexes.Open(_holder);
        var (worldspace, cell, placed) = (worldspaceKey.ToString(), cellKey.ToString(), placedKey.ToString());

        bool CellIsLocatedIn(PluginAddress plugin) => index.Queries.GetWorldspaceBlocks(plugin, worldspace).Value().Blocks
            .SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells).Any(c => c.FormKey == cell);

        void AssertOnlyTheWinningOriginHoldsTheRows(PluginAddress winner, PluginAddress other)
        {
            WithWinner(index, fixture, winner);
            Assert.True(CellIsLocatedIn(winner));
            Assert.NotNull(index.PlacementGroupIn(winner, cell, placed));
            Assert.False(CellIsLocatedIn(other));
            Assert.Null(index.PlacementGroupIn(other, cell, placed));
            Assert.False(CellIsLocatedIn(ModC));
            Assert.Null(index.PlacementGroupIn(ModC, cell, placed));
            var reference = Assert.Single(index.Queries.GetReferencesInActiveOrCompiledPlugins(raceKey.ToString()).Value());
            Assert.Equal(("Race", winner.Origin), (reference.FieldPath, reference.Origin));
        }

        AssertOnlyTheWinningOriginHoldsTheRows(winner: ModA, other: ModB);
        AssertOnlyTheWinningOriginHoldsTheRows(winner: ModB, other: ModA);
    }
}

public sealed partial class ContainerOwnDocumentTests
{
    [Fact]
    public void AWorldspaceRereadFromItsTree_StillHoldsTheExteriorCellsItsDocumentDoesNot()
    {
        using var fixture = new Fixture(compiledPlugin: true);
        var file = fixture.Entry.SourceFileOf(fixture.Index.DocumentOf(fixture.ExteriorWorld, Plugin));
        var reread = File.ReadAllText(file).Replace($"\"{SpatialPlugin.WorldspaceEditorId}\"", $"\"{SpatialPlugin.WorldspaceEditorId}\",\n  \"NoSuchMember\": 1", StringComparison.Ordinal);

        fixture.Index.TypeUnsaved(new DocumentChange(file, reread));

        var block = Assert.Single(fixture.Index.Queries.GetWorldspaceBlocks(Plugin, fixture.ExteriorWorld).Value().Blocks);
        Assert.Equal([fixture.ExteriorCell], block.SubBlocks.SelectMany(subBlock => subBlock.Cells).Select(cell => cell.FormKey));
    }
}

public sealed partial class DiagnosedContainerTests : IDisposable
{
    private const string Plugin = "Diagnosed.esp";
    private const string Worldspace = "000900:Diagnosed.esp";
    private const string CellFormKey = "000800:Diagnosed.esp";
    private const string PersistentRef = "000801:Diagnosed.esp";
    private const string TemporaryRef = "000802:Diagnosed.esp";
    private const string Landscape = "000803:Diagnosed.esp";
    private const string Navmesh = "000804:Diagnosed.esp";
    private const string NavmeshDiagnosis = "the codec refused this navmesh";
    private const string Quest = "000805:Diagnosed.esp";
    private const string Topic = "000806:Diagnosed.esp";
    private static readonly PluginAddress Key = new(Plugin, PluginOrigin.DataDirectory);

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("diagnosed-cell").WithPlugin(Plugin).Build();

    public void Dispose() => _fixture.Dispose();

    private OpenedIndex Indexed(string? cellDiagnosis) =>
        Indexes.Reconciled(_fixture, adapter: new StubbedDocumentsAdapter(cellDiagnosis));

    private static (WorldspaceBlockDto Block, WorldspaceSubBlockDto SubBlock, CellSummary Cell) TheCellOf(OpenedIndex index)
    {
        var block = Assert.Single(index.Queries.GetWorldspaceBlocks(Key, Worldspace).Value().Blocks);
        var subBlock = Assert.Single(block.SubBlocks);
        return (block, subBlock, Assert.Single(subBlock.Cells, c => c.FormKey == CellFormKey));
    }

    [Fact]
    public void ACellTheCodecRefuses_StillLandsItsLocation_WithItsGridUnknown()
    {
        using var index = Indexed(cellDiagnosis: "the codec refused this cell");

        var (block, subBlock, cell) = TheCellOf(index);

        Assert.Equal((3, 4, 1, 2), (block.X, block.Y, subBlock.X, subBlock.Y));
        Assert.Null(cell.CellX);
        Assert.Empty(index.Queries.GetInteriorCells(Key).Value());
    }

    [Fact]
    public void ACellTheCodecRefuses_StillListsEachRefItHolds_InItsPlacementGroup()
    {
        using var index = Indexed(cellDiagnosis: "the codec refused this cell");

        Assert.Equal("persistent", index.PlacementGroupIn(Key, CellFormKey, PersistentRef));
        Assert.Equal("temporary", index.PlacementGroupIn(Key, CellFormKey, TemporaryRef));
    }

    [Fact]
    public void ACellTheCodecRefuses_StillListsItsLandscapeAndNavmeshesAmongItsTemporaryChildRecords_EachWithItsOwnDiagnosis()
    {
        using var index = Indexed(cellDiagnosis: "the codec refused this cell");

        var temporary = index.Queries.GetCellChildRecords(Key, CellFormKey).Value().Temporary;

        Assert.Equal(
            [(TemporaryRef, "refr", null), (Landscape, "land", null), (Navmesh, "navm", NavmeshDiagnosis)],
            temporary.Select(t => (t.FormKey, t.RecordType, t.ParseDiagnosis)));
    }

    private RecordSummary SearchedInAPluginThatIsNotActive(string formKey)
    {
        var inactive = _fixture.Plugins.Select(p => p with { Enabled = false }).ToList();
        using var index = Indexes.Reconciled(_fixture.DataFolder, inactive, adapter: new StubbedDocumentsAdapter(null));
        return Assert.Single(index.Queries.GetRecords(types: null, Key, search: formKey, limit: 50, offset: 0).Value().Items);
    }

    [Fact]
    public void ARefusedNavmesh_MarksTheReadableCellAboveIt_WhichCarriesNoDiagnosisOfItsOwn()
    {
        using var index = Indexed(cellDiagnosis: null);

        var (_, _, cell) = TheCellOf(index);

        Assert.True(cell.HasParseFailure);
        Assert.Null(cell.ParseDiagnosis);
    }

    [Fact]
    public void TheSameCellReadable_LandsItsGrid()
    {
        using var index = Indexed(cellDiagnosis: null);

        var (_, _, cell) = TheCellOf(index);

        Assert.Equal<(int?, int?)>((12, -5), (cell.CellX, cell.CellY));
    }

    private sealed class StubbedDocumentsAdapter(string? cellDiagnosis) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override Answer<IPluginDocuments, PluginFailure> OpenDocuments(
            ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas,
            PluginStrings strings) =>
            RequireExtensions.AnswerOf<IPluginDocuments>(() => new StubDocuments(cellDiagnosis));
    }

    private sealed class StubDocuments(string? cellDiagnosis) : IPluginDocuments
    {
        private const string ReadableCell = """
            {
              "FormKey": "000800:Diagnosed.esp",
              "EditorID": "DiagnosedCell",
              "Grid": {
                "Point": "12, -5"
              },
              "Persistent": [
                {
                  "MutagenObjectType": "PlacedObject",
                  "FormKey": "000801:Diagnosed.esp",
                  "Position": "10, 20, 30"
                }
              ],
              "Temporary": [
                {
                  "MutagenObjectType": "PlacedObject",
                  "FormKey": "000802:Diagnosed.esp"
                }
              ],
              "Landscape": {
                "FormKey": "000803:Diagnosed.esp"
              },
              "NavigationMeshes": [
                {
                  "FormKey": "000804:Diagnosed.esp"
                }
              ]
            }
            """;

        private const string RefusedCell = """{"FormKey": "000800:Diagnosed.esp"}""";

        public PluginDocument Header => new("header", $"000000:{Plugin}", "{}");

        public IReadOnlyList<RecordTypeFailure> Failures => [];

        public IEnumerable<PluginDocument> Records =>
        [
            new PluginDocument(
                "cell", CellFormKey,
                cellDiagnosis is null ? ReadableCell : RefusedCell,
                cellDiagnosis,
                new CellStructure(Worldspace, 3, 4, 1, 2, IsInterior: false),
                [
                    new ChildRecord(PersistentRef, "Persistent", 0), new ChildRecord(TemporaryRef, "Temporary", 0),
                    new ChildRecord(Landscape, "Landscape", 0), new ChildRecord(Navmesh, "NavigationMeshes", 0),
                ]),
            new PluginDocument("refr", PersistentRef, $$"""{"FormKey": "{{PersistentRef}}"}"""),
            new PluginDocument("refr", TemporaryRef, $$"""{"FormKey": "{{TemporaryRef}}"}"""),
            new PluginDocument("land", Landscape, $$"""{"FormKey": "{{Landscape}}"}"""),
            new PluginDocument("navm", Navmesh, $$"""{"FormKey": "{{Navmesh}}"}""", NavmeshDiagnosis),
            new PluginDocument(
                "qust", Quest, $$"""{"FormKey": "{{Quest}}"}""", "the codec refused this quest",
                Contents: [new ChildRecord(Topic, "DialogTopics", 0)]),
            new PluginDocument("dial", Topic, $$"""{"FormKey": "{{Topic}}"}"""),
        ];

        public void Dispose()
        {
        }
    }
}

public sealed class FormIdChangeRederivationTests : IDisposable
{
    private readonly IndexedContainerMod _mod = new();
    private OpenedIndex Index => _mod.Index;

    public void Dispose() => _mod.Dispose();

    private IEnumerable<ChildRecordSummary> ChildrenOf(string cellKey)
    {
        var children = Index.Queries.GetCellChildRecords(_mod.Plugin, cellKey).Value();
        return children.Persistent.Concat(children.Temporary);
    }

    private string EmbeddedNavmeshKeyReadFromTheLiveChildRows =>
        ChildrenOf(_mod.EmbedCell).Single(c => c.RecordType == "navm").FormKey;

    private bool HoldsNavmesh(string cellKey, string navmeshKey) =>
        Index.Queries.GetCellChildRecords(_mod.Plugin, cellKey).Value().Temporary
            .Any(c => c.FormKey == navmeshKey && c.RecordType == "navm");

    private void ChangeFormIdWithATwoSidedPutAndRemoveThenNextCheck(string oldFormKey, string newFormKey, string newBody)
    {
        var repository = SourceMods.RepositoryOf(_mod.Entry);
        var current = Index.DocumentOf(oldFormKey, _mod.Plugin);
        repository.Put(_mod.Plugin, new SourceDocument(newFormKey, current.RecordType, current.EditorId, newBody)).Wrote();
        repository.Remove(_mod.Plugin, new RecordIdentity(oldFormKey, current.RecordType, current.EditorId)).Wrote();
        _mod.Index.NextCheck();
    }

    [Fact]
    public void ChangingTheFormIdOfAContainersOwnRecord_RepointsItsChildrensRows_AndTheOldKeyAnswersNothing()
    {
        var oldCellKey = _mod.EmbedCell;
        var navmesh = EmbeddedNavmeshKeyReadFromTheLiveChildRows;
        const string newCellKey = "F00010:ContainerFixture.esp";
        var before = _mod.Entry.SourceTextOf(Index.DocumentOf(oldCellKey, _mod.Plugin));
        var newBody = before.Replace(oldCellKey, newCellKey, StringComparison.Ordinal);
        Assert.NotEqual(before, newBody);

        ChangeFormIdWithATwoSidedPutAndRemoveThenNextCheck(oldCellKey, newCellKey, newBody);

        Assert.True(HoldsNavmesh(newCellKey, navmesh));
        Assert.Equal("temporary", Index.PlacementGroupIn(_mod.Plugin, newCellKey, _mod.TemporaryRef));

        Assert.Null(Index.CopyIn(oldCellKey, _mod.Plugin));
        Assert.Empty(ChildrenOf(oldCellKey));
    }

    [Fact]
    public void ChangingTheFormIdOfAnEmbeddedNavigationMesh_MovesItsChildRow_InFormIdOrderAmongItsCellsTemporaryChildren()
    {
        var cellKey = _mod.EmbedCell;
        var oldNavmeshKey = EmbeddedNavmeshKeyReadFromTheLiveChildRows;
        const string lowerNavmeshKey = "000001:ContainerFixture.esp";
        var document = Index.DocumentOf(cellKey, _mod.Plugin);

        Index.Edit(_mod.Entry, document, _mod.Entry.SourceTextOf(document).Replace(oldNavmeshKey, lowerNavmeshKey, StringComparison.Ordinal));

        Assert.Equal(lowerNavmeshKey, Index.Queries.GetCellChildRecords(_mod.Plugin, cellKey).Value().Temporary[0].FormKey);
        Assert.False(HoldsNavmesh(cellKey, oldNavmeshKey));
    }

    private static void RekeyTheWorldspace(OneExteriorCellWorldspaceFixture fixture, string newWorldspaceKey)
    {
        var current = fixture.Index.DocumentOf(fixture.Worldspace, fixture.Plugin);
        var repository = SourceMods.RepositoryOf(fixture.Entry);
        var identity = new RecordIdentity(fixture.Worldspace, current.RecordType, current.EditorId);
        repository.SaveChanges(repository.ChangesToRekey(fixture.Plugin, identity, newWorldspaceKey)).Wrote();
    }

    private static void RederiveTheWholePluginBecauseParentWorldspaceIsDerivedByWalkingTheWholeBlockTree(OneExteriorCellWorldspaceFixture fixture)
    {
        PluginBinaries.Touch(fixture.Entry.Path);
        fixture.Index.NextCheck();
    }

    [Fact]
    public void ChangingTheFormIdOfAWorldspace_MovesItsExteriorCell_AndTheOldKeyAnswersNothing()
    {
        using var fixture = new OneExteriorCellWorldspaceFixture();
        Assert.Equal([fixture.ExteriorCell], fixture.CellsOf(fixture.Worldspace));
        const string newWorldspaceKey = "F00020:WorldspaceFormId.esp";

        RekeyTheWorldspace(fixture, newWorldspaceKey);
        RederiveTheWholePluginBecauseParentWorldspaceIsDerivedByWalkingTheWholeBlockTree(fixture);

        Assert.Equal([fixture.ExteriorCell], fixture.CellsOf(newWorldspaceKey));
        Assert.Empty(fixture.CellsOf(fixture.Worldspace));
    }

    private sealed class OneExteriorCellWorldspaceFixture : IDisposable
    {
        private const string PluginName = "WorldspaceFormId.esp";
        private const string OriginNamingItsOwnModFolderBecauseInitAppliesToNothingElse = "WorldspaceFormIdMod";
        private readonly ScatteredFixtureData _fixture;

        public LoadOrderEntry Entry { get; }
        public PluginAddress Plugin => Entry.Key;
        public OpenedIndex Index { get; }
        public string Worldspace { get; }
        public string ExteriorCell { get; }

        public OneExteriorCellWorldspaceFixture()
        {
            FormKey worldspace = default, exteriorCell = default;
            _fixture = new PluginFixtureBuilder("worldspace-formid")
                .WithPlugin(PluginName, mod =>
                {
                    var world = new Worldspace(mod) { EditorID = "TestWorld" };
                    var ext = new Cell(mod) { EditorID = "ExtCell", Grid = new CellGrid { Point = new P2Int(3, 4) } };
                    var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
                    subBlock.Items.Add(ext);
                    var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
                    block.Items.Add(subBlock);
                    world.SubCells.Add(block);
                    mod.Worldspaces.Add(world);
                    (worldspace, exteriorCell) = (world.FormKey, ext.FormKey);
                }, origin: OriginNamingItsOwnModFolderBecauseInitAppliesToNothingElse)
                .BuildScattered()
                .CompiledPlugin();
            Entry = _fixture.Plugins.Single();
            (Worldspace, ExteriorCell) = (worldspace.ToString(), exteriorCell.ToString());
            Index = Indexes.Reconciled(_fixture);
        }

        public IEnumerable<string> CellsOf(string worldspace) =>
            Index.Queries.GetWorldspaceBlocks(Plugin, worldspace).Value().Blocks
                .SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells).Select(c => c.FormKey);

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }
}

public sealed class NavigatorFormIdOrderTests : IDisposable
{
    private const string PluginName = "Listed.esp";
    private static readonly PluginAddress Plugin = new(PluginName, PluginOrigin.DataDirectory);

    private readonly ScatteredFixtureData _fixture;
    private readonly OpenedIndex _index;
    private readonly Dictionary<string, string> _formKeys = new(StringComparer.Ordinal);

    public NavigatorFormIdOrderTests()
    {
        _fixture = new PluginFixtureBuilder("navigator-form-id-order")
            .WithPlugin(PluginName, mod =>
            {
                var zuluWorld = new Worldspace(mod) { EditorID = "ZuluWorld" };
                var alphaWorld = new Worldspace(mod) { EditorID = "AlphaWorld" };
                mod.Worldspaces.Add(alphaWorld);
                mod.Worldspaces.Add(zuluWorld);
                _formKeys["ZuluWorld"] = zuluWorld.FormKey.ToString();
                var zuluClearing = new Cell(mod) { EditorID = "ZuluClearing", Grid = new CellGrid { Point = new P2Int(1, 1) } };
                zuluClearing.Temporary.Add(new PlacedObject(mod) { EditorID = "ClearingRef" });
                var alphaClearing = new Cell(mod) { EditorID = "AlphaClearing", Grid = new CellGrid { Point = new P2Int(0, 0) } };
                var exteriorSubBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
                exteriorSubBlock.Items.Add(alphaClearing);
                exteriorSubBlock.Items.Add(zuluClearing);
                var exteriorBlock = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
                exteriorBlock.Items.Add(exteriorSubBlock);
                zuluWorld.SubCells.Add(exteriorBlock);

                var zuluRoom = new Cell(mod) { EditorID = "ZuluRoom" };
                var alphaRoom = new Cell(mod) { EditorID = "AlphaRoom" };
                var zuluRef = new PlacedObject(mod) { EditorID = "ZuluRef" };
                var alphaRef = new PlacedObject(mod) { EditorID = "AlphaRef" };
                zuluRoom.Temporary.Add(alphaRef);
                zuluRoom.Temporary.Add(zuluRef);
                _formKeys["ZuluRoom"] = zuluRoom.FormKey.ToString();
                var roomSubBlock = new CellSubBlock { BlockNumber = 7 };
                roomSubBlock.Cells.Add(alphaRoom);
                roomSubBlock.Cells.Add(zuluRoom);
                var roomBlock = new CellBlock { BlockNumber = 3 };
                roomBlock.SubBlocks.Add(roomSubBlock);

                var otherSubBlock = new CellSubBlock { BlockNumber = 0 };
                otherSubBlock.Cells.Add(new Cell(mod) { EditorID = "OtherRoom" });
                var otherBlock = new CellBlock { BlockNumber = 0 };
                otherBlock.SubBlocks.Add(otherSubBlock);

                mod.Cells.Records.Add(roomBlock);
                mod.Cells.Records.Add(otherBlock);
            })
            .BuildScattered();
        _index = Indexes.Reconciled(_fixture);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private IReadOnlyList<CellSummary> ExteriorCells() =>
        _index.Queries.GetWorldspaceBlocks(Plugin, _formKeys["ZuluWorld"]).Value().Blocks[0].SubBlocks[0].Cells;

    [Fact]
    public void Worldspaces_ListInFormIdOrder_NotEditorIdOrder()
    {
        var result = _index.Queries.GetWorldspaces(Plugin).Value();

        Assert.Equal(["ZuluWorld", "AlphaWorld"], result.Select(w => w.EditorId));
    }

    [Fact]
    public void Worldspaces_SayWhetherAnyCellIsBeneathThem()
    {
        var result = _index.Queries.GetWorldspaces(Plugin).Value();

        Assert.Equal([true, false], result.Select(w => w.HasChildren));
    }

    [Fact]
    public void ASubBlocksCells_ListInFormIdOrder_NotEditorIdOrder()
    {
        Assert.Equal(["ZuluClearing", "AlphaClearing"], ExteriorCells().Select(c => c.EditorId));
    }

    [Fact]
    public void AnExteriorCell_SaysWhetherItHoldsAPlacedReference()
    {
        Assert.Equal([true, false], ExteriorCells().Select(c => c.HasChildren));
    }

    [Fact]
    public void InteriorCells_AnswerAsTheBlocksAndSubBlocksTheFileHoldsThemIn_InFormIdOrder()
    {
        var blocks = _index.Queries.GetInteriorCells(Plugin).Value();

        Assert.Equal([0, 3], blocks.Select(b => b.Number));
        var subBlock = Assert.Single(blocks[1].SubBlocks);
        Assert.Equal(7, subBlock.Number);
        Assert.Equal(["ZuluRoom", "AlphaRoom"], subBlock.Cells.Select(c => c.EditorId));
    }

    [Fact]
    public void ACellsPlacedReferences_ListInFormIdOrder_NotEditorIdOrder()
    {
        var result = _index.Queries.GetCellChildRecords(Plugin, _formKeys["ZuluRoom"]).Value();

        Assert.Equal(["ZuluRef", "AlphaRef"], result.Temporary.Select(r => r.EditorId));
    }
}

public sealed class PlacedReferenceBaseNameTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly OpenedIndex _index;
    private readonly Dictionary<string, string> _roomOf = new(StringComparer.Ordinal);

    public PlacedReferenceBaseNameTests()
    {
        _fixture = new PluginFixtureBuilder("placed-reference-base-name")
            .WithPlugin("Master.esm", mod =>
            {
                var lever = mod.Activators.AddNew("MasterLever");
                PlaceInARoom(mod, lever.ToLink());
            }, origin: "MasterMod")
            .WithPlugin("Patch.esp", (mod, masters) =>
                mod.Activators.GetOrAddAsOverride(masters[0].Activators.First()).EditorID = "PatchLever", origin: "PatchMod")
            .WithPlugin("Other.esp", (mod, masters) =>
                PlaceInARoom(mod, masters[0].Activators.First().ToLink()), origin: "OtherMod")
            .BuildScattered();
        _index = Indexes.Reconciled(_fixture);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private void PlaceInARoom(Fallout4Mod mod, IFormLinkGetter<IPlaceableObjectGetter> baseRecord)
    {
        var placed = new PlacedObject(mod);
        placed.Base.SetTo(baseRecord);
        var room = new Cell(mod) { EditorID = $"{mod.ModKey.Name}Room" };
        room.Temporary.Add(placed);
        mod.AddInteriorCells(room);
        _roomOf[mod.ModKey.FileName] = room.FormKey.ToString();
    }

    [Theory]
    [InlineData("Master.esm", "MasterMod", "MasterLever")]
    [InlineData("Other.esp", "OtherMod", "PatchLever")]
    public void APlacedReferenceNamesItsBase_AsItsOwnPluginHoldsIt_ElseAsTheWinningCopyDoes(
        string plugin, string origin, string expected)
    {
        var placed = _index.Queries.GetCellChildRecords(new PluginAddress(plugin, origin), _roomOf[plugin]).Value();

        Assert.Equal(expected, Assert.Single(placed.Temporary).BaseEditorId);
    }
}

public sealed class PlacedVariantIndexingTests(PlacedVariantIndexingTests.Built built) : IClassFixture<PlacedVariantIndexingTests.Built>
{
    private static readonly string[] VariantTables = ["parw", "pbar", "pbea", "pcon", "pfla", "pgre", "phzd", "pmis"];

    public static TheoryData<string> Variants { get; } = [.. VariantTables];

    private static readonly PluginAddress Key = new("PlacedVariants.esp", PluginOrigin.DataDirectory);

    internal sealed record Placed(FormKey FormKey, string EditorId, FormKey Base, string Group, float X);

    public sealed class Built : IDisposable
    {
        private readonly PluginFixtureData _fixture;

        public Built()
        {
            var placed = new Dictionary<string, Placed>(StringComparer.Ordinal);
            FormKey cell = default, linker = default;
            _fixture = new PluginFixtureBuilder("placed-variants")
                .WithPlugin(Key.Name, mod =>
                {
                    var projectile = mod.Projectiles.AddNew("VariantProjectile");
                    var hazard = mod.Hazards.AddNew("VariantHazard");
                    linker = mod.Npcs.AddNew("Linker").FormKey;
                    var interior = new Cell(mod) { EditorID = "VariantCell" };
                    foreach (var (table, index) in VariantTables.Select((table, index) => (table, index)))
                    {
                        var (record, baseRecord) = Variant(mod, table, projectile, hazard);
                        record.EditorID = $"{table}Ref";
                        ((IPositionRotation)record).Position = new P3Float(index + 1, 0, 0);
                        var persistent = index % 2 == 0;
                        (persistent ? interior.Persistent : interior.Temporary).Add(record);
                        placed[table] = new Placed(
                            record.FormKey, $"{table}Ref", baseRecord, persistent ? "persistent" : "temporary", index + 1);
                    }
                    var sub = new CellSubBlock { BlockNumber = 0 };
                    sub.Cells.Add(interior);
                    var block = new CellBlock { BlockNumber = 0 };
                    block.SubBlocks.Add(sub);
                    mod.Cells.Records.Add(block);
                    cell = interior.FormKey;
                })
                .Build();
            Index = Indexes.Reconciled(_fixture);
            (Cell, Linker, PlacedByTable) = (cell, linker.ToString(), placed);
        }

        public FormKey Cell { get; }
        public string Linker { get; }
        internal IReadOnlyDictionary<string, Placed> PlacedByTable { get; }
        internal OpenedIndex Index { get; }

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }

        private static (APlacedTrap Record, FormKey Base) Variant(Fallout4Mod mod, string table, Projectile projectile, Hazard hazard)
        {
            if (table == "phzd")
            {
                var placedHazard = new PlacedHazard(mod);
                placedHazard.Hazard.SetTo(hazard);
                return (placedHazard, hazard.FormKey);
            }

            APlacedTrap record = table switch
            {
                "parw" => new PlacedArrow(mod) { Projectile = projectile.ToLink() },
                "pbar" => new PlacedBarrier(mod) { Projectile = projectile.ToLink() },
                "pbea" => new PlacedBeam(mod) { Projectile = projectile.ToLink() },
                "pcon" => new PlacedCone(mod) { Projectile = projectile.ToLink() },
                "pfla" => new PlacedFlame(mod) { Projectile = projectile.ToLink() },
                "pgre" => new PlacedTrap(mod) { Projectile = projectile.ToLink() },
                "pmis" => new PlacedMissile(mod) { Projectile = projectile.ToLink() },
                _ => throw new ArgumentOutOfRangeException(nameof(table), table, "no placed variant"),
            };
            return (record, projectile.FormKey);
        }
    }

    private Placed Of(string table) => built.PlacedByTable[table];

    [Theory]
    [MemberData(nameof(Variants))]
    public void AVariant_IsIndexedUnderItsOwnSignature_AsAChildOfItsCell_ReferencingTheRecordItPlaces(string table)
    {
        var formKey = Of(table).FormKey.ToString();
        var resolution = built.Index.ResolutionOf(built.Linker, Key, formKey);
        var children = built.Index.Queries.GetCellChildRecords(Key, built.Cell.ToString()).Value();

        Assert.Equal((table, Of(table).EditorId), (resolution.RecordType, resolution.EditorId));
        Assert.Equal(Of(table).Group, built.Index.PlacementGroupIn(Key, built.Cell.ToString(), formKey));
        Assert.Equal(table, children.Persistent.Concat(children.Temporary).Single(c => c.FormKey == formKey).RecordType);
        Assert.Contains(
            built.Index.Queries.GetReferencesInActiveOrCompiledPlugins(Of(table).Base.ToString()).Value(),
            r => r.FormKey == formKey && r.RecordType == table);
    }
}

public sealed partial class PluginGroupsTests
{
    [Fact]
    public void AWorldspace_CarriesItsName()
    {
        var worldspace = Assert.Single(_queries.GetWorldspaces(OneOfEveryKind).Value());

        Assert.Equal("Group World", worldspace.FullName);
    }

    [Fact]
    public void AnInteriorCell_CarriesItsName()
    {
        var interiors = _queries.GetInteriorCells(OneOfEveryKind).Value();

        Assert.Equal("Group Room", interiors[0].SubBlocks[0].Cells[0].FullName);
    }
}

public sealed partial class SpatialParseFailurePrefixTests
{
    [Fact]
    public void AnUnreadablePlacedReference_MarksItself_ItsCell_AndItsWorldspace()
    {
        using var world = new SpatialWorld();
        world.MarkUnreadable(world.PlacedFormKey);

        var placed = world.Index.Queries.GetCellChildRecords(SpatialWorld.Plugin, world.CellFormKey).Value();
        var cells = world.ExteriorCells();

        Assert.True(placed.Persistent.Single().HasParseFailure);
        Assert.True(cells.Single().HasParseFailure);
        Assert.True(world.Row("wrld").HasParseFailure);
    }

    [Fact]
    public void AnUnreadablePlacedReference_CarriesItsReason_AndItsCellCarriesNone()
    {
        using var world = new SpatialWorld();
        world.MarkUnreadable(world.PlacedFormKey);

        var placed = world.Index.Queries.GetCellChildRecords(SpatialWorld.Plugin, world.CellFormKey).Value();
        var cells = world.ExteriorCells();

        Assert.Equal("could not be read", placed.Persistent.Single().ParseDiagnosis);
        Assert.Null(cells.Single().ParseDiagnosis);
    }

    [Fact]
    public void AnUnreadableExteriorCell_CarriesItsReason()
    {
        using var world = new SpatialWorld();
        world.MarkUnreadable(world.CellFormKey);

        var cells = world.ExteriorCells();

        Assert.Equal("could not be read", cells.Single().ParseDiagnosis);
    }

    [Fact]
    public void AReadableWorldspace_CarriesNoPrefixAnywhere()
    {
        using var world = new SpatialWorld();

        var placed = world.Index.Queries.GetCellChildRecords(SpatialWorld.Plugin, world.CellFormKey).Value();
        var cells = world.ExteriorCells();

        Assert.False(placed.Persistent.Single().HasParseFailure);
        Assert.False(cells.Single().HasParseFailure);
        Assert.False(world.Row("wrld").HasParseFailure);
        Assert.False(world.Row("qust").HasParseFailure);
    }

    [Fact]
    public void AnUnreadableInteriorCell_MarksItsRowInTheInteriorListing()
    {
        using var world = new SpatialWorld();
        world.MarkUnreadable(world.InteriorCellFormKey);

        var interior = world.Index.Queries.GetInteriorCells(SpatialWorld.Plugin).Value()
            .SelectMany(block => block.SubBlocks).SelectMany(subBlock => subBlock.Cells)
            .Single(c => c.FormKey == world.InteriorCellFormKey);
        Assert.True(interior.HasParseFailure);
        Assert.Equal("could not be read", interior.ParseDiagnosis);
    }

    private sealed class SpatialWorld : IDisposable
    {
        internal const string PluginName = "SpatialPrefix.esp";
        internal const string Origin = PluginOrigin.DataDirectory;

        internal static readonly PluginAddress Plugin = new(PluginName, Origin);

        private readonly ScratchDirectory _dataFolder = new("medit-spatial-");
        private readonly string _path;
        private readonly DiagnosingAdapter _adapter = new();

        internal string WorldspaceFormKey { get; }
        internal string CellFormKey { get; }
        internal string PlacedFormKey { get; }
        internal string InteriorCellFormKey { get; }
        internal string ResponseFormKey { get; }
        internal string QuestFormKey { get; }
        internal OpenedIndex Index { get; }

        internal RecordSummary Row(string recordType) =>
            Assert.Single(Index.Queries.GetRecords([recordType], Plugin, search: null, limit: 100, offset: 0).Value().Items);

        internal IReadOnlyList<CellSummary> ExteriorCells() =>
            [.. Index.Queries.GetWorldspaceBlocks(Plugin, WorldspaceFormKey).Value().Blocks
                .SelectMany(block => block.SubBlocks).SelectMany(subBlock => subBlock.Cells)];

        internal SpatialWorld()
        {
            var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
            var wrld = mod.Worldspaces.AddNew("PrefixWorld");
            var cell = new Cell(mod) { EditorID = "PrefixCell", Grid = new CellGrid { Point = new P2Int(1, 1) } };
            var placed = new PlacedObject(mod) { EditorID = "PrefixRef" };
            cell.Persistent.Add(placed);
            var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
            subBlock.Items.Add(cell);
            var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
            block.Items.Add(subBlock);
            wrld.SubCells.Add(block);

            var interior = new Cell(mod) { EditorID = "PrefixInterior" };
            var intSub = new CellSubBlock { BlockNumber = 0 };
            intSub.Cells.Add(interior);
            var intBlock = new CellBlock { BlockNumber = 0 };
            intBlock.SubBlocks.Add(intSub);
            mod.Cells.Records.Add(intBlock);

            var response = new DialogResponses(mod) { EditorID = "PrefixResponse" };
            var topic = new DialogTopic(mod) { EditorID = "PrefixTopic" };
            topic.Responses.Add(response);
            var quest = new Quest(mod) { EditorID = "PrefixQuest" };
            quest.DialogTopics.Add(topic);
            mod.Quests.Add(quest);

            WorldspaceFormKey = wrld.FormKey.ToString();
            ResponseFormKey = response.FormKey.ToString();
            QuestFormKey = quest.FormKey.ToString();
            CellFormKey = cell.FormKey.ToString();
            PlacedFormKey = placed.FormKey.ToString();
            InteriorCellFormKey = interior.FormKey.ToString();

            _path = Path.Combine(_dataFolder, PluginName);
            mod.WriteToBinary(_path);

            Index = Indexes.Reconciled(
                _dataFolder,
                [new LoadOrderEntry(PluginName, _path, Origin, Line: 0, Enabled: true, Winning: true)],
                adapter: _adapter);
        }

        internal void MarkUnreadable(string formKey)
        {
            _adapter.Unreadable = formKey;
            PluginBinaries.Touch(_path);
            Index.NextCheck();
        }

        public void Dispose()
        {
            Index.Dispose();
            _dataFolder.Dispose();
        }
    }
}

public sealed class SpatialWorkingTreeStateTests : IDisposable
{
    private const WorkingTreeState None = WorkingTreeState.None;
    private const WorkingTreeState Modified = WorkingTreeState.Modified;

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _entry;
    private readonly OpenedIndex _index;
    private readonly SpatialPlugin.Records _records;

    public SpatialWorkingTreeStateTests()
    {
        SpatialPlugin.Records records = default;
        _fixture = new PluginFixtureBuilder("spatial-working-tree-state")
            .WithPlugin("Spatial.esp", mod => records = SpatialPlugin.AddTo(mod), origin: "SpatialMod")
            .BuildScattered()
            .CompiledPlugin();
        _records = records;
        _entry = _fixture.Plugins.Single();
        _index = Indexes.Reconciled(_fixture);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static string FormKeyOf(IMajorRecordGetter record) => record.FormKey.ToString();

    private WorkingTreeState[] WorldspaceExteriorInteriorExteriorRefInteriorRefStates()
    {
        var plugin = _entry.Key;
        var queries = _index.Queries;
        static WorkingTreeState StateOf(IEnumerable<(string FormKey, WorkingTreeState State)> rows, string formKey) =>
            rows.Single(r => r.FormKey == formKey).State;
        var worldspaces = queries.GetWorldspaces(plugin).Value().Select(w => (w.FormKey, w.WorkingTreeState));
        var exteriorCells = queries.GetWorldspaceBlocks(plugin, FormKeyOf(_records.Worldspace)).Value()
            .Blocks.SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells).Select(c => (c.FormKey, c.WorkingTreeState));
        var interiorCells = queries.GetInteriorCells(plugin).Value()
            .SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells).Select(c => (c.FormKey, c.WorkingTreeState));
        var exteriorRefs = queries.GetCellChildRecords(plugin, FormKeyOf(_records.ExteriorCell)).Value().Persistent.Select(r => (r.FormKey, r.WorkingTreeState));
        var interiorRefs = queries.GetCellChildRecords(plugin, FormKeyOf(_records.InteriorCell)).Value().Persistent.Select(r => (r.FormKey, r.WorkingTreeState));
        return
        [
            StateOf(worldspaces, FormKeyOf(_records.Worldspace)),
            StateOf(exteriorCells, FormKeyOf(_records.ExteriorCell)),
            StateOf(interiorCells, FormKeyOf(_records.InteriorCell)),
            StateOf(exteriorRefs, FormKeyOf(_records.ExteriorRef)),
            StateOf(interiorRefs, FormKeyOf(_records.InteriorRef)),
        ];
    }

    [Fact]
    public void AnEditedPlacedReference_IsListedAsModified_NeverTheCellHoldingIt()
    {
        _index.RenameEditorId(_entry, _index.DocumentOf(FormKeyOf(_records.InteriorRef), _entry.Key), "Renamed");

        Assert.Equal([None, None, None, None, Modified], WorldspaceExteriorInteriorExteriorRefInteriorRefStates());
    }
}

public sealed class WorkingTreeRenamedCellReadsTests : IDisposable
{
    private readonly IndexedContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private void RenameRatherThanDeleteBecauseADeleteTearsDownPlacementAndCellLocationRows(string formKey, string from, string to)
    {
        var before = _fixture.Index.BodyOf(formKey, _fixture.Plugin);
        _fixture.Index.Project(_fixture.Entry, [(formKey, before.Replace(from, to, StringComparison.Ordinal))]);
    }

    [Fact]
    public void AWorldspaceCellRenamedInTheWorkingTree_ListsUnderTheNewEditorId()
    {
        var topCell = _fixture.TopCell;
        RenameRatherThanDeleteBecauseADeleteTearsDownPlacementAndCellLocationRows(topCell, ContainerModPlugin.TopCellEditorId, "RenamedTopCell");

        var effective = _fixture.Index.Queries.GetWorldspaceBlocks(_fixture.Plugin, _fixture.Worldspace).Value()
            .TopCells.Single(c => c.FormKey == topCell);

        Assert.Equal("RenamedTopCell", effective.EditorId);
    }

    [Fact]
    public void AnInteriorCellRenamedInTheWorkingTree_ListsUnderTheNewEditorId()
    {
        var cell = _fixture.Cell;
        RenameRatherThanDeleteBecauseADeleteTearsDownPlacementAndCellLocationRows(cell, ContainerModPlugin.CellEditorId, "RenamedCell");

        var effective = _fixture.Index.Queries.GetInteriorCells(_fixture.Plugin).Value()
            .SelectMany(block => block.SubBlocks).SelectMany(subBlock => subBlock.Cells)
            .Single(c => c.FormKey == cell);

        Assert.Equal("RenamedCell", effective.EditorId);
    }

    [Fact]
    public void APlacedReferenceRenamedInTheWorkingTree_ListsUnderTheNewEditorId()
    {
        var temporaryRef = _fixture.TemporaryRef;
        RenameRatherThanDeleteBecauseADeleteTearsDownPlacementAndCellLocationRows(temporaryRef, ContainerModPlugin.TemporaryRefEditorId, "RenamedTempRef");

        var effective = _fixture.Index.Queries.GetCellChildRecords(_fixture.Plugin, _fixture.EmbedCell).Value()
            .Temporary.Single(p => p.FormKey == temporaryRef);

        Assert.Equal("RenamedTempRef", effective.EditorId);
    }
}

public sealed class WorldspaceTreeTests : IDisposable
{
    private const string PluginName = "M.esp";
    private static readonly PluginAddress Plugin = new(PluginName, PluginOrigin.DataDirectory);
    private static readonly PluginAddress OtherOrigin = new(PluginName, "ModB");

    private readonly ScatteredFixtureData _fixture;
    private readonly OpenedIndex _index;
    private readonly Dictionary<string, string> _formKeys = new(StringComparer.Ordinal);

    public WorldspaceTreeTests()
    {
        _fixture = new PluginFixtureBuilder("worldspace-query")
            .WithPlugin(PluginName, mod =>
            {
                var grouped = World(mod, "Grouped");
                Place(grouped, (0, 0), (0, 0), Cell(mod, "CellA"));
                Place(grouped, (0, 0), (1, 1), Cell(mod, "CellB"));
                Place(grouped, (1, 0), (0, 0), Cell(mod, "CellC"));

                var scrambled = World(mod, "Scrambled");
                Place(scrambled, (1, 0), (0, 0), Cell(mod, "ScrambledC"));
                Place(scrambled, (0, 0), (1, 1), Cell(mod, "ScrambledA"));
                Place(scrambled, (0, 1), (0, 0), Cell(mod, "ScrambledD"));
                Place(scrambled, (0, 0), (0, 2), Cell(mod, "ScrambledA3"));
                Place(scrambled, (0, 0), (0, 0), Cell(mod, "ScrambledA2"));

                var withTopCell = World(mod, "WithTopCell");
                withTopCell.TopCell = Cell(mod, "TopCell", name: "Sanctuary Hills");
                Place(withTopCell, (0, 0), (0, 0), Cell(mod, "BlockCell", name: "Concord"));

                var bareCell = new Cell(mod);
                var bareRef = new PlacedObject(mod);
                bareCell.Persistent.Add(bareRef);
                Place(World(mod, "Bare"), (0, 0), (0, 0), bareCell);
                _formKeys["BareCell"] = bareCell.FormKey.ToString();
                _formKeys["BareRef"] = bareRef.FormKey.ToString();

                _formKeys["Unnamed"] = World(mod, editorId: null).FormKey.ToString();

                var placedIn = Cell(mod, "PlacedIn");
                var persistentBase = new Static(mod) { EditorID = "PersistentBase" };
                mod.Statics.Add(persistentBase);
                var temporaryBase = mod.Npcs.AddNew("TemporaryBase");
                var persistent = new PlacedObject(mod) { EditorID = "PersistentEditor" };
                persistent.Base.SetTo(persistentBase);
                placedIn.Persistent.Add(persistent);
                var temporary = new PlacedNpc(mod) { EditorID = "TemporaryEditor" };
                temporary.Base.SetTo(temporaryBase);
                placedIn.Temporary.Add(temporary);
                Place(World(mod, "Placing"), (0, 0), (0, 0), placedIn);
                _formKeys["PersistentEditor"] = persistent.FormKey.ToString();
                _formKeys["TemporaryEditor"] = temporary.FormKey.ToString();
                _formKeys["PersistentBase"] = persistentBase.FormKey.ToString();
                _formKeys["TemporaryBase"] = temporaryBase.FormKey.ToString();
                _formKeys["PlacedIn"] = placedIn.FormKey.ToString();
            })
            .BuildScattered();
        _index = Indexes.Reconciled(_fixture);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private Worldspace World(Fallout4Mod mod, string? editorId)
    {
        var world = new Worldspace(mod) { EditorID = editorId };
        mod.Worldspaces.Add(world);
        if (editorId is not null) _formKeys[editorId] = world.FormKey.ToString();
        return world;
    }

    private Cell Cell(Fallout4Mod mod, string editorId, string? name = null)
    {
        var cell = new Cell(mod) { EditorID = editorId, Name = name };
        _formKeys[editorId] = cell.FormKey.ToString();
        return cell;
    }

    private static void Place(Worldspace world, (short X, short Y) block, (short X, short Y) subBlock, Cell cell)
    {
        var held = world.SubCells.FirstOrDefault(b => b.BlockNumberX == block.X && b.BlockNumberY == block.Y);
        if (held is null)
        {
            held = new WorldspaceBlock { BlockNumberX = block.X, BlockNumberY = block.Y };
            world.SubCells.Add(held);
        }
        var heldSub = held.Items.FirstOrDefault(s => s.BlockNumberX == subBlock.X && s.BlockNumberY == subBlock.Y);
        if (heldSub is null)
        {
            heldSub = new WorldspaceSubBlock { BlockNumberX = subBlock.X, BlockNumberY = subBlock.Y };
            held.Items.Add(heldSub);
        }
        heldSub.Items.Add(cell);
    }

    private string FormKeyOf(string editorId) => _formKeys[editorId];

    [Fact]
    public void ACellsChildren_AreSplitIntoPersistentAndTemporary_NamingEachAndItsBase()
    {
        var result = _index.Queries.GetCellChildRecords(Plugin, FormKeyOf("PlacedIn")).Value();

        Assert.Equal(
            new ChildRecordSummary(
                FormKeyOf("PersistentEditor"), "PersistentEditor", FormKeyOf("PersistentBase"), "refr", WorkingTreeState.None,
                BaseEditorId: "PersistentBase"),
            Assert.Single(result.Persistent));
        Assert.Equal(
            new ChildRecordSummary(
                FormKeyOf("TemporaryEditor"), "TemporaryEditor", FormKeyOf("TemporaryBase"), "achr", WorkingTreeState.None,
                BaseEditorId: "TemporaryBase"),
            Assert.Single(result.Temporary));
    }

    [Fact]
    public void AWorldspacesCells_AreGroupedIntoBlocksAndSubBlocks()
    {
        var result = _index.Queries.GetWorldspaceBlocks(Plugin, FormKeyOf("Grouped")).Value();

        Assert.Empty(result.TopCells);
        Assert.Equal(2, result.Blocks.Count);

        var block00 = result.Blocks.Single(b => b is { X: 0, Y: 0 });
        Assert.Equal(2, block00.SubBlocks.Count);
        Assert.Equal("CellA", block00.SubBlocks.Single(s => s is { X: 0, Y: 0 }).Cells.Single().EditorId);
        Assert.Equal("CellB", block00.SubBlocks.Single(s => s is { X: 1, Y: 1 }).Cells.Single().EditorId);
    }

    [Fact]
    public void AWorldspacesBlocksAndSubBlocks_SortAscendingByXThenY_KeepingTwoBlocksSharingXApartByY()
    {
        var result = _index.Queries.GetWorldspaceBlocks(Plugin, FormKeyOf("Scrambled")).Value();

        Assert.Equal([(0, 0), (0, 1), (1, 0)], result.Blocks.Select(b => (b.X, b.Y)));
        Assert.Equal([(0, 0), (0, 2), (1, 1)], result.Blocks[0].SubBlocks.Select(s => (s.X, s.Y)));
    }

    [Fact]
    public void AChildRefWithNoEditorIdOrBase_CarriesNulls()
    {
        var result = _index.Queries.GetCellChildRecords(Plugin, FormKeyOf("BareCell")).Value();

        Assert.Equal(
            new ChildRecordSummary(FormKeyOf("BareRef"), null, null, "refr", WorkingTreeState.None),
            Assert.Single(result.Persistent));
    }

    [Fact]
    public void AWorldspaceCellWithNoEditorIdGridOrFullName_CarriesNulls()
    {
        var result = _index.Queries.GetWorldspaceBlocks(Plugin, FormKeyOf("Bare")).Value();

        var cell = Assert.Single(Assert.Single(Assert.Single(result.Blocks).SubBlocks).Cells);
        Assert.Equal<(string, string?, int?, int?, string?)>(
            (FormKeyOf("BareCell"), null, null, null, null), (cell.FormKey, cell.EditorId, cell.CellX, cell.CellY, cell.FullName));
    }

    [Fact]
    public void AWorldspace_IsListedWithItsEditorId_AnUnnamedOneWithNone()
    {
        var result = _index.Queries.GetWorldspaces(Plugin).Value();

        Assert.Equal("Grouped", result.Single(w => w.FormKey == FormKeyOf("Grouped")).EditorId);
        Assert.Null(result.Single(w => w.FormKey == FormKeyOf("Unnamed")).EditorId);
    }

    [Fact]
    public void AWorldspacesTopCell_IsThePersistentWorldspaceCell_BesideTheBlocks()
    {
        var result = _index.Queries.GetWorldspaceBlocks(Plugin, FormKeyOf("WithTopCell")).Value();

        var topCell = Assert.Single(result.TopCells);
        Assert.Equal("TopCell", topCell.EditorId);
        Assert.True(topCell.IsPersistentWorldspaceCell);
        Assert.Null(topCell.CellX);
        Assert.Null(topCell.CellY);
        Assert.Single(result.Blocks);
    }

    [Fact]
    public void ACellsFullName_IsCarried_ForTopCellsAndBlockCells()
    {
        var result = _index.Queries.GetWorldspaceBlocks(Plugin, FormKeyOf("WithTopCell")).Value();

        Assert.Equal("Sanctuary Hills", result.TopCells[0].FullName);
        Assert.Equal("Concord", result.Blocks[0].SubBlocks[0].Cells[0].FullName);
    }

    private static ScatteredFixtureData TwoOriginsOfOneName() =>
        new PluginFixtureBuilder("worldspace-query-origins")
            .WithPlugin(PluginName, mod => HoldingWorldAndInterior(mod, "InData"))
            .WithPlugin(PluginName, mod => HoldingWorldAndInterior(mod, "InModB"), origin: OtherOrigin.Origin)
            .BuildScattered();

    private static void HoldingWorldAndInterior(Fallout4Mod mod, string editorId)
    {
        Place(mod.Worldspaces.AddNew(editorId), (0, 0), (0, 0), new Cell(mod) { EditorID = editorId });
        var subBlock = new CellSubBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellSubBlock };
        subBlock.Cells.Add(new Cell(mod) { EditorID = editorId });
        var block = new CellBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellBlock };
        block.SubBlocks.Add(subBlock);
        mod.Cells.Records.Add(block);
    }

    [Fact]
    public void TheWorldspacesListed_AreThoseOfTheGivenOrigin()
    {
        using var fixture = TwoOriginsOfOneName();
        using var index = Indexes.Reconciled(fixture);

        Assert.Equal(["InModB"], index.Queries.GetWorldspaces(OtherOrigin).Value().Select(w => w.EditorId));
        Assert.Empty(index.Queries.GetWorldspaces(Plugin).Value());
    }

    [Fact]
    public void AWorldspacesBlocks_HoldTheCellsOfTheGivenOrigin()
    {
        using var fixture = TwoOriginsOfOneName();
        using var index = Indexes.Reconciled(fixture);

        var result = index.Queries.GetWorldspaceBlocks(OtherOrigin, "000800:M.esp").Value();

        Assert.Equal("InModB", Assert.Single(Assert.Single(Assert.Single(result.Blocks).SubBlocks).Cells).EditorId);
        Assert.Empty(index.Queries.GetWorldspaceBlocks(Plugin, "000800:M.esp").Value().Blocks);
    }

    [Fact]
    public void TheInteriorCells_AreThoseOfTheGivenOrigin()
    {
        using var fixture = TwoOriginsOfOneName();
        using var index = Indexes.Reconciled(fixture);

        var result = index.Queries.GetInteriorCells(OtherOrigin).Value();

        Assert.Equal("InModB", Assert.Single(Assert.Single(Assert.Single(result).SubBlocks).Cells).EditorId);
        Assert.Empty(index.Queries.GetInteriorCells(Plugin).Value());
    }

    [Fact]
    public void ACellsParseFailure_RollsUpItsSubBlockAndBlock_SoACollapsedNodeStillShowsTheErrorBeneathIt()
    {
        using var index = Indexes.Reconciled(_fixture, adapter: new DiagnosingAdapter { Unreadable = FormKeyOf("CellA") });

        var result = index.Queries.GetWorldspaceBlocks(Plugin, FormKeyOf("Grouped")).Value();

        var failing = result.Blocks.Single(b => b is { X: 0, Y: 0 });
        Assert.True(failing.HasParseFailure);
        Assert.True(failing.SubBlocks.Single(s => s is { X: 0, Y: 0 }).HasParseFailure);
        Assert.True(failing.SubBlocks.Single(s => s is { X: 0, Y: 0 }).Cells.Single().HasParseFailure);
        Assert.False(failing.SubBlocks.Single(s => s is { X: 1, Y: 1 }).HasParseFailure);

        var clean = result.Blocks.Single(b => b is { X: 1, Y: 0 });
        Assert.False(clean.HasParseFailure);
        Assert.False(clean.SubBlocks.Single().HasParseFailure);
    }

    [Fact]
    public void OnlyTheWorldspaceTheIndexFindsAFailureBeneath_IsMarked()
    {
        using var index = Indexes.Reconciled(_fixture, adapter: new DiagnosingAdapter { Unreadable = FormKeyOf("CellA") });

        var result = index.Queries.GetWorldspaces(Plugin).Value();

        Assert.True(result.Single(w => w.FormKey == FormKeyOf("Grouped")).HasParseFailure);
        Assert.False(result.Single(w => w.FormKey == FormKeyOf("Scrambled")).HasParseFailure);
    }
}
