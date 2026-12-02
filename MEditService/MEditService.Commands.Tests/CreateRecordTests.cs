using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.Commands.Edits;
using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Noggog;
using static MEditService.Commands.Tests.TestSupport.LoadOrderOfPlugins;

namespace MEditService.Commands.Tests;

public sealed class CreateCellInWorldspaceTests : IDisposable
{
    private static readonly FormKey World = new(Fallout4Esm, 0x900);
    private static readonly FormKey MasterCell = new(Fallout4Esm, 0x902);
    private static readonly FormKey PartialFormOverride = new(Fallout4Esm, 0x903);

    private readonly LoadOrderOfPlugins _plugins = new();
    private readonly Fallout4Mod _master;
    private readonly Fallout4Mod _edited;
    private readonly FormKey _ownCell;

    public CreateCellInWorldspaceTests()
    {
        _master = Plugin("Fallout4.esm", mod =>
        {
            var world = new Worldspace(World, Fallout4Release.Fallout4) { EditorID = "World" };
            world.SubCells.Add(CellBlocks.Exterior(
                new Cell(MasterCell, Fallout4Release.Fallout4) { EditorID = "MasterCell", Grid = new CellGrid { Point = new P2Int(3, 3) } }));
            world.SubCells.Add(CellBlocks.Exterior(
                new Cell(PartialFormOverride, Fallout4Release.Fallout4) { Grid = new CellGrid { Point = new P2Int(40, 40) } }));
            mod.Worldspaces.Add(world);
        });
        _edited = Plugin("Override.esp", mod =>
        {
            var world = new Worldspace(World, Fallout4Release.Fallout4) { EditorID = "World" };
            var own = new Cell(mod) { EditorID = "OwnCell", Grid = new CellGrid { Point = new P2Int(5, 6) } };
            world.SubCells.Add(CellBlocks.Exterior(own));
            world.SubCells.Add(CellBlocks.Exterior(
                new Cell(PartialFormOverride, Fallout4Release.Fallout4) { MajorRecordFlagsRaw = PartialFormFlag.Bit }));
            mod.Worldspaces.Add(world);
        });
        _ownCell = _edited.Worldspaces[World].SubCells
            .SelectMany(block => block.Items).SelectMany(subBlock => subBlock.Items).Single(cell => cell.EditorID == "OwnCell").FormKey;
        _plugins.Load((_master, false), (_edited, true));
    }

    public void Dispose() => _plugins.Dispose();

    private PluginAddress Edited => Address(_edited);

    private IReadOnlyList<string> Tree => SourceModTree.Records(_plugins.FolderOf(_edited), Edited);

    private RecordEditResult CreateCellAt(int? x, int? y) =>
        _plugins.CreateHandler.CreateRecordSync(Edited, "cell", World.ToString(), new GridPosition(x, y));

    [Fact]
    public void ACellCreatedOnAWorldspace_LandsAtItsGrid_InTheBlockAndSubBlockItFallsIn_UnderTheKeyAfterTheHighestOfThePluginsOwnRecords()
    {
        var result = CreateCellAt(-9, 33);

        Assert.True(result.Applied, result.Message);
        var created = result.NewFormKey.Require();
        Assert.Equal("000801:Override.esp", created);
        var cell = Document.Parse(SourceModTree.Body(_plugins.FolderOf(_edited), Edited, created));
        Assert.Equal((-9, 33), cell.Grid);
        Assert.False(PlacedCell.IsInterior(cell));
        var file = SourceModTree.DocumentFile(_plugins.FolderOf(_edited), Edited, created).Require();
        Assert.Contains(
            Path.DirectorySeparatorChar + Path.Combine("-1, 1", "-2, 4") + Path.DirectorySeparatorChar, file, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(5, 6, "Override.esp already holds the cell 000800:Override.esp", false)]
    [InlineData(40, 40, "Override.esp already holds the cell 000903:Fallout4.esm", false)]
    [InlineData(3, 3, "000902:Fallout4.esm", true)]
    public void ACellCreatedWhereTheCellAtItsGridIsHeld_IsRefusedNamingTheHolder_PointingAtCopyAsOverrideOnlyWhereAMasterHoldsIt_AndWritesNothing(
        int x, int y, string named, bool pointsAtCopy)
    {
        var before = Tree;

        var result = CreateCellAt(x, y);

        Assert.Equal(RecordEditRefusal.ChildSlotHeldByAnotherRecord, result.Refusal);
        Assert.Contains(named, result.Message, StringComparison.Ordinal);
        Assert.Equal(pointsAtCopy, result.Message.Contains("Copying the record as an override", StringComparison.Ordinal));
        Assert.Equal(before, Tree);
    }

    [Fact]
    public void ACellCreatedOnAWorldspaceWithOneCoordinate_IsRefusedAsAMalformedEnvelope_AndWritesNothing()
    {
        var before = Tree;

        var result = CreateCellAt(1, null);

        Assert.Equal(RecordEditRefusal.InvalidEnvelope, result.Refusal);
        Assert.Equal(before, Tree);
    }

    [Fact]
    public void ACellCreatedBesideACellDocumentThatIsNoJson_IsRefusedAsUnreadable_AndWritesNothing()
    {
        _plugins.Respell(_edited, _ownCell, "cell", "{", "[");
        var before = Files;

        var result = CreateCellAt(5, 7);

        Assert.Equal(RecordEditRefusal.RecordParseFailed, result.Refusal);
        Assert.Equal(1, Regex.Count(result.Message, Regex.Escape(World.ToString())));
        Assert.EndsWith("Nothing was written.", result.Message, StringComparison.Ordinal);
        Assert.Equal(before, Files);
    }

    private List<string> Files =>
        [.. Directory.GetFiles(_plugins.FolderOf(_edited), "*", SearchOption.AllDirectories).Order(StringComparer.Ordinal)];
}

public sealed class CreateChildRecordTests : IDisposable
{
    private readonly ContainerModFixture _fixture = new();

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public void AChildCreatedOnItsContainer_LandsInAFileOfItsOwnInTheSlotsFolder_AndLeavesTheContainersFileAsItWas()
    {
        var containerKey = _fixture.Quest.ToString();
        var containerFile = SourceModTree.DocumentFile(_fixture.ModFolder, _fixture.Plugin, containerKey).Require();
        var before = File.ReadAllText(Path.Combine(_fixture.ModFolder, containerFile));

        var result = _fixture.CreateHandler.CreateRecordSync(_fixture.Plugin, "dial", containerKey);

        Assert.True(result.Applied, result.Message);
        var created = SourceModTree.DocumentFile(_fixture.ModFolder, _fixture.Plugin, result.NewFormKey.Require()).Require();
        Assert.StartsWith(Path.Combine(Path.GetDirectoryName(containerFile).Require(), "DialogTopics") + Path.DirectorySeparatorChar, created, StringComparison.Ordinal);
        Assert.Equal(before, File.ReadAllText(Path.Combine(_fixture.ModFolder, containerFile)));
    }

    [Fact]
    public void AChildCreatedOnAnUnsavedContainer_LandsInTheTextItHolds_AndWritesNothing()
    {
        var file = Path.Combine(_fixture.ModFolder, SourceModTree.DocumentFile(_fixture.ModFolder, _fixture.Plugin, _fixture.EmbedCell.ToString()).Require());
        var onDisk = JsonNode.Parse(File.ReadAllText(file)).Require().AsObject();
        onDisk["Temporary"].Require().AsArray().RemoveAt(0);
        var held = onDisk.ToJsonString();
        var before = File.ReadAllText(file);

        _fixture.Unsaved.Typed(new DocumentChange(file, held));

        var (outcome, changes) = _fixture.CreateHandler.CreateRecord(_fixture.Plugin, "navm", _fixture.EmbedCell.ToString());

        Assert.True(outcome.Applied, outcome.Message);
        Assert.Equal(before, File.ReadAllText(file));
        var cell = JsonNode.Parse(Assert.Single(changes.Require().Documents, document => document.Path == file).Text).Require();
        Assert.Empty(cell["Temporary"].Require().AsArray());
        Assert.Equal(outcome.NewFormKey, cell["NavigationMeshes"].Require().AsArray()[^1].Require()["FormKey"].Require().GetValue<string>());
    }

    [Fact]
    public void AChildItsContainerCannotHold_IsRefused_AndTheTreeIsAsItWas()
    {
        var containerKey = _fixture.Quest.ToString();
        var before = SourceModTree.Records(_fixture.ModFolder, _fixture.Plugin);

        var result = _fixture.CreateHandler.CreateRecordSync(_fixture.Plugin, "npc_", containerKey);

        Assert.Equal(RecordEditRefusal.ContainerCannotHoldType, result.Refusal);
        Assert.Contains(containerKey, result.Message, StringComparison.Ordinal);
        Assert.Equal(before, SourceModTree.Records(_fixture.ModFolder, _fixture.Plugin));
    }

    [Fact]
    public void ALandscapeCreatedOnACellHoldingOne_IsRefusedNamingIt_AndTheTreeIsAsItWas()
    {
        using var mod = ExteriorCell(out var cell);
        var held = mod.CreateHandler.CreateRecordSync(mod.Plugin, "land", cell.ToString()).NewFormKey.Require();
        var before = SourceModTree.Records(mod.ModFolder, mod.Plugin);

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "land", cell.ToString());

        Assert.Equal(RecordEditRefusal.ChildSlotHeldByAnotherRecord, result.Refusal);
        Assert.Contains(held, result.Message, StringComparison.Ordinal);
        Assert.Equal(before, SourceModTree.Records(mod.ModFolder, mod.Plugin));
    }

    [Fact]
    public void AChildCreatedOnACellTheTreeHoldsOutsideEveryBlock_IsRefusedAsUnreadable_AndTheTreeIsAsItWas()
    {
        var cell = new RecordIdentity(_fixture.Cell.ToString(), "cell", ContainerModPlugin.CellEditorId);
        var directory = TreeTampering.DirectoryOf(_fixture.ModFolder, _fixture.Plugin, cell);
        var group = Path.GetDirectoryName(Path.GetDirectoryName(Path.GetDirectoryName(directory))).Require();
        Directory.Move(directory, Path.Combine(group, Path.GetFileName(directory)));
        var before = SourceModTree.Records(_fixture.ModFolder, _fixture.Plugin);

        var result = _fixture.CreateHandler.CreateRecordSync(_fixture.Plugin, "navm", cell.FormKey);

        Assert.Equal(RecordEditRefusal.RecordParseFailed, result.Refusal);
        Assert.Equal(before, SourceModTree.Records(_fixture.ModFolder, _fixture.Plugin));
    }

    [Fact]
    public void APlacedRecordCreatedOnACell_LandsInTheGroupTheCodecNames_AsTheCodecMakesIt()
    {
        using var mod = ExteriorCell(out var cell, (_, exterior) => exterior.Grid = new CellGrid { Point = new P2Int(3, -2) });

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "refr", cell.ToString());

        Assert.True(result.Applied, result.Message);
        var created = Assert.Single(JsonNode.Parse(mod.Body(cell)).Require()[PersistentFlag.TemporaryGroup].Require().AsArray()).Require();
        Assert.Equal(result.NewFormKey, created["FormKey"].Require().GetValue<string>());
        Assert.Equal("14336, -6144, 0", created["Position"].Require().GetValue<string>());
    }

    private static SourceModFixture ExteriorCell(out FormKey cell, Action<Fallout4Mod, Cell>? shape = null)
    {
        var cellKey = FormKey.Null;
        var mod = SourceModFixture.CompiledPlugin("Exterior.esp", "ExteriorMod", plugin =>
        {
            var exterior = new Cell(plugin) { EditorID = "ExteriorCell", Grid = new CellGrid() };
            shape?.Invoke(plugin, exterior);
            plugin.Worldspaces.AddNew("World").SubCells.Add(CellBlocks.Exterior(exterior));
            cellKey = exterior.FormKey;
        });
        cell = cellKey;
        return mod;
    }
}

public sealed class CreateRecordChangesHandlerTests
{
    [Fact]
    public void CreateRecord_WritesNothing_AndAnswersTheNewDocumentAlone()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var before = SourceModTree.Records(mod.ModFolder, mod.Plugin);

        var (outcome, changes) = mod.CreateHandler.CreateRecord(mod.Plugin, "npc_");

        Assert.Equal(FirstFreeFormKey, outcome.NewFormKey);
        Assert.Equal(before, SourceModTree.Records(mod.ModFolder, mod.Plugin));
        Assert.Empty(changes.Require().Moves);
        Assert.Empty(changes.Require().Deletions);
        var document = Assert.Single(changes.Require().Documents);
        Assert.Contains(FirstFreeFormKey, document.Text, StringComparison.Ordinal);
    }

    [Fact]
    public void CreateRecord_OnATreeItCannotWrite_RefusesAndLeavesTheTreeAsItWas()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        TreeTampering.BlockWrite(mod.ModFolder, mod.Plugin, new RecordIdentity(FirstFreeFormKey, "npc_", null));
        var before = SourceModTree.Records(mod.ModFolder, mod.Plugin);

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "npc_");

        Assert.Equal(RecordEditRefusal.SourceAccessFailed, result.Refusal);
        Assert.Equal(before, SourceModTree.Records(mod.ModFolder, mod.Plugin));
    }

    [Theory]
    [InlineData("refr", RecordEditRefusal.HeldInAnotherRecordNotYetSupported)]
    [InlineData("not-a-real-type", RecordEditRefusal.RecordTypeNotFound)]
    [InlineData("header", RecordEditRefusal.RecordTypeNotFound)]
    public void CreateRecord_RefusesATypeTheCreatableListLeavesOut(string recordType, RecordEditRefusal refusal)
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        Assert.DoesNotContain(recordType, RecordTypes.For(GameRelease.Fallout4).Creatable);

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, recordType);

        Assert.False(result.Applied);
        Assert.Equal(refusal, result.Refusal);
    }

    [Fact]
    public void CreateRecord_OfACell_CarriesTheIsInteriorCellFlag()
    {
        using var mod = SourceEditFixture.CompiledPlugin();

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "cell");

        var document = mod.Document(result.NewFormKey.Require()).Require();
        var flags = JsonNode.Parse(document.Body).Require()["Flags"].Require().AsArray();
        Assert.Contains(flags, flag => flag?.GetValue<string>() == "IsInteriorCell");
    }

    [Fact]
    public void CreateRecord_NamingAContainerThePluginLacks_RefusesRecordNotFound_NamingIt()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        const string gone = "000FFF:" + SourceEditFixture.PluginName;

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "refr", gone);

        Assert.Equal(RecordEditRefusal.RecordNotFound, result.Refusal);
        Assert.Contains(gone, result.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void CreateRecord_WithAGridPositionAndNoWorldspace_RefusesAsAMalformedEnvelope(bool inACell)
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var container = inACell ? mod.Cell.ToString() : null;

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "cell", container, new GridPosition(0, 0));

        Assert.Equal(RecordEditRefusal.InvalidEnvelope, result.Refusal);
    }

    [Fact]
    public void CreateRecord_TakesTheFormKeyAfterTheHighestOfThePluginsOwnRecords()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        SourceModTree.Seed(mod.ModFolder, mod.Plugin, FirstFreeFormKey);

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "npc_");

        Assert.Equal("000808:Fixture.esp", result.NewFormKey);
    }

    [Fact]
    public void CreateRecord_AllocatesNoHigherBecauseOfAnOverrideOfAMastersRecord()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        const string masterKey = "F00000:Master.esm";
        SourceModTree.Repository(mod.ModFolder, mod.Plugin).Put(
            mod.Plugin,
            new SourceDocument(masterKey, "npc_", "Overridden", $"{{\n  \"FormKey\": \"{masterKey}\",\n  \"EditorID\": \"Overridden\"\n}}")).Wrote();

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "npc_");

        Assert.True(result.Applied, result.Message);
        Assert.NotNull(result.NewFormKey);
        Assert.True(LocalId(result.NewFormKey) < LocalId(masterKey), result.NewFormKey);
    }

    private const string FirstFreeFormKey = "000807:Fixture.esp";

    private static uint LocalId(string formKey) =>
        uint.Parse(formKey[..formKey.IndexOf(':', StringComparison.Ordinal)], NumberStyles.HexNumber, CultureInfo.InvariantCulture);

    [Fact]
    public void CreateRecord_Refuses_WhenPluginIsNonCompiledPlugin()
    {
        using var mod = SourceEditFixture.NonCompiledPlugin();

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "npc_");

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.PluginNotCompiledPlugin, result.Refusal);
    }

    [Fact, Kind(Kinds.Posix)]
    public void CreateRecord_WhenADocumentHoldingTheHighestRecordCannotBeRead_RefusesAndWritesNothing()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var held = Path.Combine(mod.ModFolder, PluginSourceRoot.For(mod.Plugin.Name), "Npcs", "RenamedByHand.json");
        Directory.CreateDirectory(Path.GetDirectoryName(held).Require());
        File.WriteAllText(held, $"{{\"FormKey\": \"{FirstFreeFormKey}\", \"EditorID\": \"Hidden\"}}");
        var before = SourceModTree.Records(mod.ModFolder, mod.Plugin);
        FileModes.Set(held, "000");

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "npc_");

        FileModes.Set(held, "644");
        Assert.Equal(RecordEditRefusal.SourceAccessFailed, result.Refusal);
        Assert.Equal(before, SourceModTree.Records(mod.ModFolder, mod.Plugin));
    }

    public static TheoryData<Func<SourceEditFixture>, string, string> ExhaustedFormKeySpaces() => new()
    {
        {
            SourceEditFixture.CompiledPlugin, "FFFFFF:Fixture.esp",
            "Fixture.esp has no FormKey free after the highest of its own records, up to 0xFFFFFF."
        },
        {
            () => SourceEditFixture.CompiledPluginLight(), "000FFF:Fixture.esp",
            "Fixture.esp has no FormKey free after the highest of its own records, up to 0xFFF, the last a light plugin can " +
            "address. Clear the light flag to draw above it."
        },
    };

    [Theory]
    [MemberData(nameof(ExhaustedFormKeySpaces))]
    public void CreateRecord_WithNoFormKeyFreeAfterTheHighestOfThePluginsOwnRecords_RefusesNamingWhatCouldGiveRoom(
        Func<SourceEditFixture> plugin, string lastFormKey, string message)
    {
        using var mod = plugin();
        SourceModTree.Seed(mod.ModFolder, mod.Plugin, lastFormKey);

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "npc_");

        Assert.Equal(RecordEditRefusal.FormKeySpaceExhausted, result.Refusal);
        Assert.Equal(message, result.Message);
    }

    [Fact]
    public void CreateRecord_OnALightPlugin_AllocatesUpToTheLightCap()
    {
        using var mod = SourceEditFixture.CompiledPluginLight();
        SourceModTree.Seed(mod.ModFolder, mod.Plugin, "000FFE:Fixture.esp");

        var result = mod.CreateHandler.CreateRecordSync(mod.Plugin, "npc_");

        Assert.True(result.Applied, result.Message);
        Assert.Equal("000FFF:Fixture.esp", result.NewFormKey);
    }
}

public sealed class ScriptRecordCreateTests
{
    private static RecordEditResult Create(SourceEditFixture mod) =>
        mod.ScriptCreateHandler.Create(mod.Plugin, "npc_", container: null, position: null, CancellationToken.None).GetAwaiter().GetResult().AsResult();

    private static void AssertHanded(TestInstance mod, PluginAddress plugin, string file)
    {
        var handed = Assert.Single(Assert.Single(mod.Index.Hands).Require());
        var document = Assert.Single(handed.Documents, document => document.Path == file);
        Assert.Equal((plugin, File.ReadAllText(file), FileStamp.Of(file)), (handed.Plugin, document.Text, document.Stamp));
    }

    [Fact]
    public void ACreate_HandsTheRecordIndexTheDocumentItWrote()
    {
        using var mod = SourceEditFixture.CompiledPlugin();

        var outcome = Create(mod);

        AssertHanded(mod, mod.Plugin, Path.Combine(mod.ModFolder, mod.DocumentFile(outcome.NewFormKey.Require()).Require()));
    }
}

public sealed class CreateGatesOverAFakeSourceTests : PluginOverAFakeSource
{
    [Fact]
    public void CreatingARecordInAPlugin_WhoseSourceIsUnreadable_IsRefusedAsPluginSourceUnreadable()
    {
        var source = new FakeSourceAdapter().WithUnreadableSourceMod(ModFolder);

        var result = Over(source).GetRequiredService<CreateRecordChangesHandler>().CreateRecord(Plugin, "npc_").AsResult();

        Assert.Equal(RecordEditRefusal.PluginSourceUnreadable, result.Refusal);
    }
}
