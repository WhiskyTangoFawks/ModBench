using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.Commands.Edits;
using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using Noggog;
using static MEditService.Commands.Tests.ExteriorCells;
using static MEditService.Commands.Tests.RawRecordFlags;
using static MEditService.Commands.Tests.TestSupport.Envelopes;
using static MEditService.Commands.Tests.TestSupport.LoadOrderOfPlugins;
using Skyrim = Mutagen.Bethesda.Skyrim;
using Starfield = Mutagen.Bethesda.Starfield;

namespace MEditService.Commands.Tests;

public sealed class DeletedAndPartialFormFlagEditTests : IDisposable
{
    private static readonly ModKey Fallout4Esm = ModKey.FromFileName("Fallout4.esm");

    private readonly DocumentEditFixture _fixture = new();
    private readonly Fallout4Mod _mod = new(DocumentEditFixture.ModKey, Fallout4Release.Fallout4);

    public void Dispose() => _fixture.Dispose();

    private static Cell InteriorCellOfFallout4Esm(int flags = 0) =>
        new(new FormKey(Fallout4Esm, 0x800), Fallout4Release.Fallout4)
        {
            EditorID = "C",
            Flags = Cell.Flag.IsInteriorCell,
            MajorRecordFlagsRaw = flags,
        };

    private static Cell ExteriorCellOfFallout4Esm(int flags) =>
        new(new FormKey(Fallout4Esm, 0x800), Fallout4Release.Fallout4)
        {
            EditorID = "C",
            Grid = new CellGrid { Point = new P2Int(3, -2) },
            MajorRecordFlagsRaw = flags,
        };

    public static TheoryData<string, Func<IMajorRecordGetter>> RecordsThatCannotBePartialForms => new()
    {
        { "a temporary exterior cell", () => ExteriorCellOfFallout4Esm(0) },
        { "a cell another plugin than Fallout4.esm defines", () => new Cell(DocumentEditFixture.KeyOf(0x800), Fallout4Release.Fallout4) { EditorID = "C", Flags = Cell.Flag.IsInteriorCell } },
        { "a cell that says not where it sits", () => new Cell(new FormKey(Fallout4Esm, 0x800), Fallout4Release.Fallout4) { EditorID = "C" } },
    };

    public static TheoryData<Func<IMajorRecordGetter>, string, int, string> RecordsThatCanBePartialForms => new()
    {
        { () => ExteriorCellOfFallout4Esm(Persistent), "cell", Persistent, "Grid" },
        { () => new Quest(DocumentEditFixture.KeyOf(0x800), Fallout4Release.Fallout4) { EditorID = "Q", Filter = "F" }, "qust", 0, "Filter" },
    };

    private static JsonElement Flags(int raw) => JsonDocument.Parse(raw.ToString(CultureInfo.InvariantCulture)).RootElement;

    private (RecordEditResult Result, string? After) WriteFlags(string formKey, int raw) =>
        _fixture.Apply(formKey, SetAt(Flags(raw), Member("MajorRecordFlagsRaw")));

    private JsonObject SetFlags(string formKey, int raw)
    {
        var (result, after) = WriteFlags(formKey, raw);
        Assert.True(result.Applied, result.Message);
        return Parse(after.Require());
    }

    private static JsonObject Parse(string text) => JsonNode.Parse(text).Require().AsObject();

    private static int FlagsOf(JsonObject document) => document["MajorRecordFlagsRaw"].Require().GetValue<int>();

    [Theory]
    [InlineData(PartialForm | Compressed, PartialForm | Compressed | Deleted, Deleted)]
    [InlineData(Compressed, Compressed | Deleted | PartialForm, PartialForm)]
    public void DeletedAndPartialFormExcludeEachOtherAndCompressed_WhateverIsWrittenAfterwards(int held, int written, int kept)
    {
        var formKey = _fixture.Seed(InteriorCellOfFallout4Esm(held), "cell");

        Assert.Equal(kept, FlagsOf(SetFlags(formKey, written)));
    }

    [Fact]
    public void APartialFormMadeOfACopyTheWriteDeletes_WithNoCopyToItsLeft_HoldsNeitherItsEditorIdNorItsFields()
    {
        var cell = InteriorCellOfFallout4Esm();
        cell.WaterHeight = 5f;
        var formKey = _fixture.Seed(cell, "cell");

        var emptied = SetFlags(formKey, Deleted | PartialForm);

        Assert.DoesNotContain(emptied, p => p.Key is "EditorID" or "WaterHeight");
    }

    [Fact]
    public void SettingDeleted_LeavesTheRecordItsHeaderAlone_RemovingItsEditorId()
    {
        var npc = _mod.Npcs.AddNew("Guy");
        npc.HeightMax = 1f;
        npc.VersionControl = 7;
        var formKey = _fixture.Seed(npc, "npc_");
        var headerAlone = new Npc(npc.FormKey, Fallout4Release.Fallout4) { MajorRecordFlagsRaw = Deleted, VersionControl = 7 };

        var deleted = SetFlags(formKey, Deleted);

        Assert.True(
            JsonNode.DeepEquals(Parse(RecordTextCodec.SerializeToText(headerAlone, GameRelease.Fallout4)), deleted),
            deleted.ToJsonString());
    }

    [Fact]
    public void SettingPartialForm_LeavesTheCopyItsHeaderItsEditorIdAndItsChildrenAlone()
    {
        var cell = InteriorCellOfFallout4Esm();
        cell.WaterHeight = 5f;
        cell.VersionControl = 7;
        cell.Landscape = new Landscape(_mod);
        var formKey = _fixture.Seed(cell, "cell");
        var headerAndEditorId = new Cell(cell.FormKey, Fallout4Release.Fallout4)
        {
            EditorID = "C",
            MajorRecordFlagsRaw = PartialForm,
            VersionControl = 7,
            Landscape = cell.Landscape,
        };

        var partial = SetFlags(formKey, PartialForm);

        Assert.True(
            JsonNode.DeepEquals(Parse(RecordTextCodec.SerializeToText(headerAndEditorId, GameRelease.Fallout4)), partial),
            partial.ToJsonString());
    }

    [Fact]
    public void SettingDeleted_OnARecordOfSeveralKinds_KeepsItsKind()
    {
        var global = _mod.Globals.AddNewInt("Gi");
        global.Data = 3;
        var formKey = _fixture.Seed(global, "glob");
        var kind = Parse(_fixture.Document(formKey))["MutagenObjectType"].Require().GetValue<string>();

        var deleted = SetFlags(formKey, Deleted);

        Assert.Equal(kind, deleted["MutagenObjectType"].Require().GetValue<string>());
        Assert.DoesNotContain(deleted, p => p.Key is "EditorID" or "Data");
    }

    [Theory]
    [InlineData(Deleted, Deleted | Persistent)]
    [InlineData(0, PartialForm)]
    public void AWriteThatNeitherEmptiesNorRefills_ChangesOnlyItsBits(int held, int written)
    {
        var npc = _mod.Npcs.AddNew("Guy");
        npc.HeightMax = 0.5f;
        npc.MajorRecordFlagsRaw = held;
        var formKey = _fixture.Seed(npc, "npc_");

        var after = SetFlags(formKey, written);

        Assert.Equal(written, FlagsOf(after));
        Assert.Equal(0.5f, after["HeightMax"].Require().GetValue<float>());
        Assert.Equal("Guy", after["EditorID"].Require().GetValue<string>());
    }

    [Fact]
    public void SettingPersistent_OnADeletedCell_IsRefusedAsPersistentOnDeletedRecord_AndAnswersNoChanges()
    {
        var formKey = _fixture.Seed(InteriorCellOfFallout4Esm(Deleted), "cell");

        var result = _fixture.Refused(formKey, SetAt(Flags(Deleted | Persistent), Member("MajorRecordFlagsRaw")));

        Assert.Equal(RecordEditRefusal.PersistentOnDeletedRecord, result.Refusal);
    }

    [Fact]
    public void ClearingDeleted_WithNoCopyToItsLeft_LeavesItsFieldsEmpty_AndKeepsItsFormVersionVersionStampsAndTheFlagsWritten()
    {
        var npc = _mod.Npcs.AddNew("Guy");
        npc.HeightMax = 0.5f;
        npc.FormVersion = 120;
        npc.VersionControl = 7;
        npc.Version2 = 8;
        npc.MajorRecordFlagsRaw = Deleted | Persistent;
        var formKey = _fixture.Seed(npc, "npc_");

        var undeleted = SetFlags(formKey, Persistent);

        Assert.DoesNotContain(undeleted, p => p.Key is "EditorID" or "HeightMax");
        Assert.Equal(Persistent, FlagsOf(undeleted));
        Assert.Equal(120, undeleted["FormVersion"].Require().GetValue<int>());
        Assert.Equal(7, undeleted["VersionControl"].Require().GetValue<int>());
        Assert.Equal(8, undeleted["Version2"].Require().GetValue<int>());
    }

    [Fact]
    public void AViewOfRecordFlags_IsRefusedAsFieldNotFound_NamingTheFieldThatEditsIt()
    {
        var formKey = _fixture.Seed(InteriorCellOfFallout4Esm(), "cell");

        var result = _fixture.Refused(formKey, SetAt(JsonDocument.Parse("[\"Deleted\"]").RootElement, Member("Fallout4MajorRecordFlags")));

        Assert.Equal(RecordEditRefusal.FieldNotFound, result.Refusal);
        Assert.Equal("'Fallout4MajorRecordFlags' spells MajorRecordFlagsRaw again; edit MajorRecordFlagsRaw.", result.Message);
    }

    [Theory]
    [MemberData(nameof(RecordsThatCannotBePartialForms))]
    public void SettingPartialForm_OnARecordThatCannotBeOne_IsRefusedAsCannotBePartialForm_AndAnswersNoChanges(string description, Func<IMajorRecordGetter> record)
    {
        var formKey = _fixture.Seed(record(), "cell");

        var result = _fixture.Refused(formKey, SetAt(Flags(PartialForm), Member("MajorRecordFlagsRaw")));

        Assert.True(result.Refusal == RecordEditRefusal.CannotBePartialForm, description);
    }

    [Theory]
    [MemberData(nameof(RecordsThatCanBePartialForms))]
    public void SettingPartialForm_OnARecordThatCanBeOne_EmptiesIt(Func<IMajorRecordGetter> record, string recordType, int held, string dropped)
    {
        var formKey = _fixture.Seed(record(), recordType);

        var partial = SetFlags(formKey, held | PartialForm);

        Assert.DoesNotContain(partial, p => p.Key == dropped);
    }
}

public sealed class EditAnsweredAsChangesTests : IDisposable
{
    private readonly SourceEditFixture _mod = SourceEditFixture.CompiledPlugin();

    public void Dispose() => _mod.Dispose();

    private static RecordEditEnvelope Set(string member, string value) => SetAt(Json(value), Member(member));

    private static RecordEditEnvelope Flags(int raw) =>
        SetAt(Json(raw.ToString(CultureInfo.InvariantCulture)), Member("MajorRecordFlagsRaw"));

    private static string TextOf(TestInstance instance, PluginAddress plugin, string formKey) =>
        File.ReadAllText(Path.Combine(instance.ModFolderOf(plugin), SourceModTree.DocumentFile(instance.ModFolderOf(plugin), plugin, formKey).Require()));

    private static (RecordEditResult Outcome, EditRecordChanges? Changes) Changes(
        TestInstance instance, PluginAddress plugin, string formKey, RecordEditEnvelope envelope) =>
        instance.EditChangesHandler.Changes(plugin, formKey, envelope, CancellationToken.None).Seen();

    private static (RecordEditResult Outcome, EditRecordChanges? Changes) ChangesOver(
        TestInstance instance, PluginAddress plugin, string formKey, RecordEditEnvelope envelope, string unsaved)
    {
        var file = Path.Combine(instance.ModFolderOf(plugin), SourceModTree.DocumentFile(instance.ModFolderOf(plugin), plugin, formKey).Require());
        instance.Unsaved.Typed(new DocumentChange(file, unsaved));
        return instance.EditChangesHandler.Changes(plugin, formKey, envelope, CancellationToken.None).Seen();
    }

    [Fact]
    public void AFieldEdit_AnswersTheRecordThePathAndTheRecordsDocumentWithTheNewValue_AndWritesNothing()
    {
        var before = TreeSnapshot.Of(_mod.ModFolder);

        var answer = Changes(_mod, _mod.Plugin, _mod.Npc.ToString(), Set("HeightMax", "0.75"));

        Assert.True(answer.Outcome.Applied, answer.Outcome.Message);
        Assert.Equal((_mod.Npc.ToString(), "HeightMax"), (answer.Changes.Require().FormKey, answer.Changes.Require().Path));
        Assert.Empty(answer.Changes.Require().Moves);
        var document = Assert.Single(answer.Changes.Require().Documents);
        Assert.Equal(Path.Combine(_mod.ModFolder, _mod.DocumentFile(_mod.Npc.ToString()).Require()), document.Path);
        Assert.Contains("0.75", document.Text, StringComparison.Ordinal);
        Assert.Equal(before, TreeSnapshot.Of(_mod.ModFolder));
    }

    [Fact]
    public void AFieldEdit_BuildsOnTheUnsavedText_NotOnTheFile()
    {
        var unsaved = TextOf(_mod, _mod.Plugin, _mod.Npc.ToString())
            .Replace($"\"{SourceEditFixture.NpcEditorId}\"", "\"TypedButUnsaved\"", StringComparison.Ordinal);
        Assert.Contains("TypedButUnsaved", unsaved, StringComparison.Ordinal);

        var answer = ChangesOver(_mod, _mod.Plugin, _mod.Npc.ToString(), Set("HeightMax", "0.75"), unsaved);

        var document = Assert.Single(answer.Changes.Require().Documents);
        Assert.Contains("TypedButUnsaved", document.Text, StringComparison.Ordinal);
        Assert.Contains("0.75", document.Text, StringComparison.Ordinal);
    }

    [Fact]
    public void AFormIdEdit_BuildsOnTheUnsavedText_NotOnTheFile()
    {
        var unsaved = TextOf(_mod, _mod.Plugin, _mod.Npc.ToString())
            .Replace($"\"{SourceEditFixture.NpcEditorId}\"", "\"TypedButUnsaved\"", StringComparison.Ordinal);

        var answer = ChangesOver(_mod, _mod.Plugin, _mod.Npc.ToString(), Set("FormKey", "\"000F00:Fixture.esp\""), unsaved);

        Assert.True(answer.Outcome.Applied, answer.Outcome.Message);
        var document = answer.Changes.Require().Documents.Single(change => change.Text.Contains("000F00:Fixture.esp", StringComparison.Ordinal));
        Assert.Contains("TypedButUnsaved", document.Text, StringComparison.Ordinal);
    }

    [Fact]
    public void AFormIdEdit_OfUnsavedTextTheCodecCannotRead_IsRefusedAsRecordParseFailed()
    {
        var unreadable = TextOf(_mod, _mod.Plugin, _mod.Npc.ToString())
            .Replace($"\"{SourceEditFixture.NpcEditorId}\"", $"\"{SourceEditFixture.NpcEditorId}\", \"HeightMax\": {{ \"x\": 1 }}", StringComparison.Ordinal);

        var answer = ChangesOver(_mod, _mod.Plugin, _mod.Npc.ToString(), Set("FormKey", "\"000F00:Fixture.esp\""), unreadable);

        Assert.Equal(RecordEditRefusal.RecordParseFailed, answer.Outcome.Refusal);
    }

    [Fact]
    public void AnEditThatChangesNothing_AnswersNoChanges()
    {
        var unchanged = Changes(_mod, _mod.Plugin, _mod.Npc.ToString(), Set("EditorID", $"\"{SourceEditFixture.NpcEditorId}\""));

        Assert.True(unchanged.Outcome.Applied, unchanged.Outcome.Message);
        Assert.Empty(unchanged.Changes.Require().Moves);
        Assert.Empty(unchanged.Changes.Require().Documents);
    }

    [Fact]
    public void AnEditorIdEdit_AnswersTheMoveOfTheRecordsFileToItsNewName()
    {
        var answer = Changes(_mod, _mod.Plugin, _mod.Npc.ToString(), Set("EditorID", "\"RenamedNpc\""));

        var move = Assert.Single(answer.Changes.Require().Moves);
        Assert.Equal(Path.Combine(_mod.ModFolder, _mod.DocumentFile(_mod.Npc.ToString()).Require()), move.From);
        Assert.Contains("RenamedNpc", move.To, StringComparison.Ordinal);
        Assert.Equal(move.To, Assert.Single(answer.Changes.Require().Documents).Path);
    }

    [Fact]
    public void AChildRecordsFormIdEdit_ChangesOnlyItsOwnTextInTheUnsavedText_BesideAHandFormattedSiblingTheCodecCannotRead()
    {
        using var world = WorldWithACellAtTheOriginHoldingAMoverAndAWandererNineCellsAway(out var keys);
        var leaving = Path.Combine(world.ModFolder, SourceModTree.DocumentFile(world.ModFolder, world.Plugin, keys["Mover"].ToString()).Require());
        var given = TextOf(world, world.Plugin, keys["Mover"].ToString())
            .Replace("\"EditorID\": \"Wanderer\"", "\"EditorID\":\"Wanderer\", \"Scale\": { \"x\": 1 }", StringComparison.Ordinal);

        var answer = ChangesOver(world, world.Plugin, keys["Mover"].ToString(), Set("FormKey", "\"000F00:World.esp\""), given);

        Assert.True(answer.Outcome.Applied, answer.Outcome.Message);
        Assert.Equal(
            given.Replace($"\"FormKey\": \"{keys["Mover"]}\"", "\"FormKey\": \"000F00:World.esp\"", StringComparison.Ordinal),
            Assert.Single(answer.Changes.Require().Documents, document => document.Path == leaving).Text);
    }

    [Fact]
    public void APlacedRecordCrossingIntoAnotherCell_LeavesTheRestOfTheUnsavedTextAsItWas()
    {
        using var world = WorldWithACellAtTheOriginHoldingAMoverAndAWandererNineCellsAway(out var keys);
        var leaving = Path.Combine(world.ModFolder, SourceModTree.DocumentFile(world.ModFolder, world.Plugin, keys["Mover"].ToString()).Require());
        var held = TextOf(world, world.Plugin, keys["Mover"].ToString());
        var given = HandFormatted(held, "Here");
        var withoutWanderer = JsonNode.Parse(held).Require().AsObject();
        withoutWanderer.Remove("Persistent");

        var answer = ChangesOver(world, world.Plugin, keys["Wanderer"].ToString(), Flags(0), given);

        Assert.True(answer.Outcome.Applied, answer.Outcome.Message);
        Assert.Equal(
            HandFormatted(RecordTextCodec.RoundTrip(withoutWanderer.ToJsonString(), GameRelease.Fallout4, "cell"), "Here"),
            Assert.Single(answer.Changes.Require().Documents, document => document.Path == leaving).Text);
    }

    private static string HandFormatted(string text, string editorId) =>
        text.Replace($"\"EditorID\": \"{editorId}\"", $"\"EditorID\":\"{editorId}\"", StringComparison.Ordinal);

    [Fact]
    public void ThePlacedRecordsGroup_IsTheOneTheUnsavedTextHoldsItIn()
    {
        using var world = WorldWithACellAtTheOriginHoldingAMoverAndAWandererNineCellsAway(out var keys);
        var cell = JsonNode.Parse(TextOf(world, world.Plugin, keys["Mover"].ToString())).Require().AsObject();
        var mover = cell["Temporary"].Require().AsArray()[0].Require().DeepClone();
        cell.Remove("Temporary");
        mover["MajorRecordFlagsRaw"] = Persistent;
        cell["Persistent"].Require().AsArray().Add(mover);

        var answer = ChangesOver(world, world.Plugin, keys["Mover"].ToString(), Flags(0), cell.ToJsonString());

        Assert.True(answer.Outcome.Applied, answer.Outcome.Message);
        var written = JsonNode.Parse(Assert.Single(answer.Changes.Require().Documents).Text).Require();
        Assert.Equal(["Mover"], EditorIdsIn(written, "Temporary"));
        Assert.Equal(["Wanderer"], EditorIdsIn(written, "Persistent"));
    }

    private static List<string> EditorIdsIn(JsonNode cell, string group) =>
        [.. cell[group].Require().AsArray().Select(placed => placed.Require()["EditorID"].Require().GetValue<string>())];

    [Fact]
    public void APersistentCellsPartialForm_IsJudgedByThePluginDefiningIt_NeverByWhereItSits()
    {
        using var world = WorldWithACellAtTheOriginHoldingAMoverAndAWandererNineCellsAway(out var keys, withAPersistentCell: true);

        var answer = Changes(world, world.Plugin, keys["PersistentCell"].ToString(), Flags(PartialForm));

        Assert.Equal(RecordEditRefusal.CannotBePartialForm, answer.Outcome.Refusal);
        Assert.Contains("xEdit makes a cell a Partial Form only where Fallout4.esm defines it", answer.Outcome.Message, StringComparison.Ordinal);
    }

    private static SourceModFixture WorldWithACellAtTheOriginHoldingAMoverAndAWandererNineCellsAway(
        out Dictionary<string, FormKey> keys, bool withAPersistentCell = false)
    {
        var held = new Dictionary<string, FormKey>();
        var fixture = SourceModFixture.CompiledPlugin("World.esp", "WorldMod", mod =>
        {
            var world = new Worldspace(mod) { EditorID = "World" };
            held["World"] = world.FormKey;
            if (withAPersistentCell)
            {
                world.TopCell = new Cell(mod) { EditorID = "PersistentCell" };
                held["PersistentCell"] = world.TopCell.FormKey;
            }
            var here = new Cell(mod) { EditorID = "Here", Grid = new CellGrid { Point = new P2Int(0, 0) } };
            here.Temporary.Add(Placed(mod, held, "Mover", 0, 0.5f));
            here.Persistent.Add(Placed(mod, held, "Wanderer", Persistent, 9.5f));
            world.SubCells.Add(CellBlocks.Exterior(here));
            mod.Worldspaces.Add(world);
        });
        keys = held;
        return fixture;
    }

    private static PlacedObject Placed(Fallout4Mod mod, Dictionary<string, FormKey> keys, string editorId, int flags, float cells)
    {
        var placed = new PlacedObject(mod)
        {
            EditorID = editorId,
            MajorRecordFlagsRaw = flags,
            Position = new P3Float(cells * CellWidth, cells * CellWidth, 0f),
        };
        keys[editorId] = placed.FormKey;
        return placed;
    }
}

public sealed class FieldEditWrittenToItsFileTests : IDisposable
{
    private readonly SourceEditFixture _mod = SourceEditFixture.CompiledPlugin();

    public void Dispose() => _mod.Dispose();

    private string NpcFile => Path.Combine(_mod.ModFolder, _mod.DocumentFile(_mod.Npc.ToString()).Require());

    private Task<Answer<RecordEdited, RecordEditRefused>> EditingHeightMax(CancellationToken cancel = default) =>
        _mod.ScriptEditHandler.Edit(
            _mod.Plugin, _mod.Npc.ToString(), SetAt(JsonDocument.Parse("0.75").RootElement, Member("HeightMax")), cancel);

    private async Task<RecordEditResult> EditHeightMax() => (await EditingHeightMax()).AsResult();

    [Fact]
    public async Task AFieldEdit_IsWrittenToTheRecordsFile()
    {
        var outcome = await EditHeightMax();

        Assert.True(outcome.Applied, outcome.Message);
        Assert.Contains("0.75", File.ReadAllText(NpcFile), StringComparison.Ordinal);
    }

    [Fact]
    public async Task AFieldEdit_HandsTheRecordIndexTheDocumentItWrote_WithTheStampItsFileTook()
    {
        await EditHeightMax();

        var plugin = Assert.Single(Assert.Single(_mod.Index.Hands).Require());
        var document = Assert.Single(plugin.Documents);
        Assert.Equal((_mod.Plugin, NpcFile, File.ReadAllText(NpcFile), FileStamp.Of(NpcFile)), (plugin.Plugin, document.Path, document.Text, document.Stamp));
    }

    [Fact]
    public async Task AFieldEdit_IsAnsweredOnlyOnceTheRecordIndexHoldsIt()
    {
        var held = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        _mod.Index.Answer = _ => held.Task;

        var editing = EditingHeightMax();

        Assert.False(editing.IsCompleted);
        held.SetResult(null);
        Assert.True((await editing).AsResult().Applied);
    }

    [Fact]
    public async Task AFieldEditWhoseCallerStopsWaiting_StopsWaiting_AndLeavesItsWriteOnDisk()
    {
        _mod.Index.Answer = _ => new TaskCompletionSource<string?>().Task;
        using var abandoned = new CancellationTokenSource();

        var editing = EditingHeightMax(abandoned.Token);
        await abandoned.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => editing.WaitAsync(TimeSpan.FromSeconds(30)));
        Assert.Contains("0.75", File.ReadAllText(NpcFile), StringComparison.Ordinal);
    }

    [Fact]
    public async Task AFieldEditTheRecordIndexCouldNotRead_IsAnsweredAsWritten()
    {
        _mod.Index.Answer = _ => Task.FromResult<string?>("The record index could not read it.");

        Assert.True((await EditHeightMax()).Applied);
    }

    [Fact]
    public async Task AFieldEditOfAFileHeldUnsaved_IsRefusedAsUnsavedChanges()
    {
        var saved = File.ReadAllText(NpcFile);
        _mod.Unsaved.Typed(new DocumentChange(NpcFile, saved + " "));

        var outcome = await EditHeightMax();

        Assert.Equal(RecordEditRefusal.UnsavedChanges, outcome.Refusal);
    }
}

public sealed class RecordAtObjectIdZeroTests : IDisposable
{
    private const string AtZero = "000000:Zero.esp";
    private const string Free = "000F00:Zero.esp";

    private readonly Instance _instance = new();

    public void Dispose() => _instance.Dispose();

    [Fact]
    public async Task ItsPluginDecompilesAndCompiles_AndTheRoundTripKeepsIt()
    {
        var source = SourceModTree.Records(_instance.ModFolderOf(_instance.Zero), _instance.Zero);
        Assert.Equal("AtZero", _instance.Document(_instance.Zero, AtZero)?.EditorId);

        using (var compiled = await _instance.CompiledAsync(_instance.Zero))
            Assert.Equal("AtZero", compiled.Keywords.Single(keyword => keyword.FormKey.ToString() == AtZero).EditorID);

        var decompiled = (await TestEditService.DecompileHandler(_instance.Holder).DecompileAsync([_instance.Zero], force: true)).Value();
        Assert.Empty(decompiled.Refused);
        Assert.Equal(source, SourceModTree.Records(_instance.ModFolderOf(_instance.Zero), _instance.Zero));
    }

    [Fact]
    public async Task EditingItsFormId_ToAFreeOne_Lands_ReferencesInPluginSourceFollow_AndThePluginCompiles()
    {
        var result = _instance.EditHandler.SetFormId(_instance.Zero, AtZero, Free);

        Assert.Equal((true, Free), (result.Applied, result.NewFormKey));
        using var zero = await _instance.CompiledAsync(_instance.Zero);
        using var other = await _instance.CompiledAsync(_instance.Other);
        Assert.Equal((Free, "AtZero"), (zero.Keywords.Single().FormKey.ToString(), zero.Keywords.Single().EditorID));
        Assert.Equal(Free, Assert.Single(zero.Npcs.Single().Keywords.Require()).FormKey.ToString());
        Assert.Equal(Free, Assert.Single(other.Npcs.Single().Keywords.Require()).FormKey.ToString());
    }

    // Master.esm is each plugin's first master, so a FormID of the record starts 01 and is not the null one.
    private sealed class Instance : TestInstance, ICompiledPlugins
    {
        internal PluginAddress Zero { get; }
        internal PluginAddress Other { get; }

        internal Instance()
        {
            var master = new Fallout4Mod(ModKey.FromFileName("Master.esm"), Fallout4Release.Fallout4);
            var race = master.Races.AddNew("MasterRace");
            Add(master, PluginOrigin.DataDirectory, compiledPlugin: false);

            var zero = new Fallout4Mod(ModKey.FromFileName("Zero.esp"), Fallout4Release.Fallout4) { IsSmallMaster = true };
            zero.ModHeader.MasterReferences.Add(new MasterReference { Master = master.ModKey });
            var atZero = new Keyword(new FormKey(zero.ModKey, 0), Fallout4Release.Fallout4) { EditorID = "AtZero" };
            zero.Keywords.Add(atZero);
            var npc = zero.Npcs.AddNew("ZeroNpc");
            npc.Race.SetTo(race);
            npc.Keywords = [atZero.ToLink<IKeywordGetter>()];
            Zero = Add(zero, "ZeroMod");

            var other = new Fallout4Mod(ModKey.FromFileName("Other.esp"), Fallout4Release.Fallout4);
            other.ModHeader.MasterReferences.AddRange([new MasterReference { Master = master.ModKey }, new MasterReference { Master = zero.ModKey }]);
            var otherNpc = other.Npcs.AddNew("OtherNpc");
            otherNpc.Race.SetTo(race);
            otherNpc.Keywords = [atZero.ToLink<IKeywordGetter>()];
            Other = Add(other, "OtherMod");
        }
    }
}

public sealed class EmbeddedChildEditTests : IDisposable
{
    private readonly ContainerModFixture _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private string ChildBody() => _fixture.Document(_fixture.TemporaryRef.ToString()).Require().Body;

    private string WorkingTreeCell() => _fixture.Document(_fixture.EmbedCell.ToString()).Require().Body;

    [Fact]
    public void EditingAnEmbeddedChild_RewritesItsOwnersDocument_AndTheChildReadsItBack()
    {
        var (cellBefore, childBefore) = (WorkingTreeCell(), ChildBody());

        var result = _fixture.EditHandler.Set(_fixture.Plugin, _fixture.TemporaryRef.ToString(), "Scale", Json("2.5"));

        Assert.True(result.Applied, result.Message);
        Assert.Equal(["Temporary[0].Scale: 1.0 -> 2.5"], DocumentDiffs.Of(cellBefore, WorkingTreeCell()));
        Assert.Equal(["Scale: 1.0 -> 2.5"], DocumentDiffs.Of(childBefore, ChildBody()));
    }

    [Fact]
    public void AnExteriorTemporaryRefMovedOutsideItsCellsGrid_StaysInItsOwnCellsDocument()
    {
        var outsideGrid = "\"90000, -90000, 0\"";
        var before = _fixture.DocumentCarrying("ExteriorCell").Body;

        var result = _fixture.EditHandler.Set(_fixture.Plugin, _fixture.ExteriorRef.ToString(), "Position", Json(outsideGrid));

        Assert.True(result.Applied, result.Message);
        Assert.Equal(["""Temporary[0].Position: "100, 100, 0" -> "90000, -90000, 0" """.TrimEnd()], DocumentDiffs.Of(before, _fixture.DocumentCarrying("ExteriorCell").Body));
    }
}

public sealed class FormIdEditTests
{
    private const string FreeFormKey = "001000:Fixture.esp";

    [Fact]
    public void EditingTheFormId_OfAnUnflaggedPlugin_MovesTheRecordToTheNewFormKey_PastTheLightRange()
    {
        using var mod = SourceEditFixture.CompiledPlugin();

        var result = mod.EditHandler.SetFormId(mod.Plugin, mod.Npc.ToString(), FreeFormKey);

        Assert.True(result.Applied, result.Message);
        Assert.Equal(FreeFormKey, result.NewFormKey);
        Assert.Null(mod.Document(mod.Npc.ToString()));
        Assert.NotNull(mod.Document(FreeFormKey));
    }

    [Fact]
    public void EditingTheFormId_ToTheOneItHas_IsApplied_AndAnswersNoNewFormKey()
    {
        using var mod = SourceEditFixture.CompiledPlugin();

        var result = mod.EditHandler.SetFormId(mod.Plugin, mod.Npc.ToString(), mod.Npc.ToString());

        Assert.True(result.Applied, result.Message);
        Assert.Null(result.NewFormKey);
    }

    [Fact]
    public void EditingTheFormId_OfTheHeader_RefusesItAsFieldReadOnly_WithItsMessage_AndAnswersNoChanges()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var headerFormKey = PluginHeader.FormKeyFor(ModKey.FromFileName(mod.ActualPluginName));
        var before = SourceModTree.Records(mod.ModFolder, mod.Plugin);

        var result = mod.EditHandler.SetFormId(mod.Plugin, headerFormKey, FreeFormKey);

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.FieldReadOnly, result.Refusal);
        Assert.Equal("FormKey", result.Path);
        Assert.Equal("'FormKey' is read-only: a plugin header's FormID names the plugin itself, not a record in it.", result.Message);
        Assert.Equal(before, SourceModTree.Records(mod.ModFolder, mod.Plugin));
    }

    [Theory]
    [InlineData("\"not-a-formkey\"")]
    [InlineData("2048")]
    public void EditingTheFormId_ToAValueThatIsNoFormKey_RefusesAsTheCodecsRejection_NamingTheField(string json)
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var before = SourceModTree.Records(mod.ModFolder, mod.Plugin);

        var result = mod.EditHandler.Set(mod.Plugin, mod.Npc.ToString(), "FormKey", JsonDocument.Parse(json).RootElement);

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.CodecRejected, result.Refusal);
        Assert.Equal("FormKey", result.Path);
        Assert.Equal(before, SourceModTree.Records(mod.ModFolder, mod.Plugin));
    }

    [Fact]
    public void EditingTheFormId_ToOneAnotherRecordHolds_RefusesItAsTaken()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var before = SourceModTree.Records(mod.ModFolder, mod.Plugin);

        var result = mod.EditHandler.SetFormId(mod.Plugin, mod.Npc.ToString(), mod.OtherNpc.ToString());

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.FormKeyCollision, result.Refusal);
        Assert.Equal(before, SourceModTree.Records(mod.ModFolder, mod.Plugin));
    }

    [Fact]
    public void EditingTheFormId_OnALightPlugin_ToTheTopOfTheLightRange_MovesTheRecord()
    {
        using var mod = SourceEditFixture.CompiledPluginLight();

        var result = mod.EditHandler.SetFormId(mod.Plugin, mod.Npc.ToString(), "000FFF:Fixture.esp");

        Assert.True(result.Applied, result.Message);
        Assert.Equal("000FFF:Fixture.esp", result.NewFormKey);
    }

    [Theory]
    [InlineData("Fixture.esp", "clear the light flag.")]
    [InlineData("Fixture.esl", "clear the light flag and rename the plugin off .esl.")]
    public void EditingTheFormId_OnALightPlugin_PastTheLightRange_IsRefused_NamingEveryWayToLiftTheLimit(string pluginName, string lift)
    {
        using var mod = SourceEditFixture.CompiledPluginLight(pluginName);

        var result = mod.EditHandler.SetFormId(mod.Plugin, mod.Npc.ToString(), $"001000:{pluginName}");

        Assert.Equal(
            (RecordEditRefusal.FormIdOutsideFlagLimit,
             $"001000:{pluginName} exceeds {pluginName}'s light local FormID range — a light plugin can only address local FormIDs " +
             $"up to 0xFFF. Choose a FormID within that range, or {lift}"),
            (result.Refusal, result.Message));
    }

    [Fact]
    public void EditingTheFormId_OnALightPluginWhoseHeaderVersionKeepsItsRangeAbove0x800_RefusesAValueBelowIt()
    {
        using var mod = SourceEditFixture.CompiledPluginLight();
        var headerFile = Path.Combine(mod.ModFolder, PluginSourceRoot.HeaderDocument(mod.Plugin.Name));
        var header = JsonNode.Parse(File.ReadAllText(headerFile)).Require();
        (header["ModHeader"].Require()["Stats"] ??= new JsonObject())["Version"] = 0.95f;
        File.WriteAllText(headerFile, header.ToJsonString());

        var result = mod.EditHandler.SetFormId(mod.Plugin, mod.Npc.ToString(), "000700:Fixture.esp");

        Assert.Equal(
            (RecordEditRefusal.FormIdOutsideFlagLimit,
             "000700:Fixture.esp is below Fixture.esp's light local FormID range, 0x800-0xFFF. Choose a FormID within that range."),
            (result.Refusal, result.Message));
    }

    [Fact]
    public void EditingTheFormId_AfterTheLightFlagIsSetInTheSession_RefusesAValueAboveTheLightRangeImmediately()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        var header = $"header:{SourceEditFixture.PluginName}";
        Assert.True(mod.EditHandler.Set(mod.Plugin, header, "IsSmallMaster", JsonDocument.Parse("true").RootElement).Applied);

        var result = mod.EditHandler.SetFormId(mod.Plugin, mod.Npc.ToString(), "001000:Fixture.esp");

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.FormIdOutsideFlagLimit, result.Refusal);
    }

    [Fact]
    public void EditingTheFormId_Refuses_WhenTheValueNamesADifferentPlugin()
    {
        using var mod = SourceEditFixture.CompiledPlugin();

        var result = mod.EditHandler.SetFormId(mod.Plugin, mod.Npc.ToString(), "900000:SomeOtherPlugin.esp");

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.NotNativeRecord, result.Refusal);
    }

    [Fact]
    public void EditingTheFormId_OfAnOverride_Refuses_NamingItsMaster()
    {
        using var two = TwoModReferenceFixture.Create();
        var before = SourceModTree.Records(two.ReferencerModFolder, two.ReferencerPlugin);

        var result = two.EditHandler.SetFormId(two.ReferencerPlugin, two.Npc.ToString(), "000F00:Winner.esp");

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.NotNativeRecord, result.Refusal);
        Assert.Equal("FormKey", result.Path);
        Assert.Contains("Base.esm", result.Message, StringComparison.Ordinal);
        Assert.Equal(before, SourceModTree.Records(two.ReferencerModFolder, two.ReferencerPlugin));
    }

    [Fact]
    public void EditingTheFormId_LeavesBehindAPluginSourceThatCannotBeRead_NamingWhy_AndStillChangesTheRecord()
    {
        using var two = TwoModReferenceFixture.Create();
        var referencer = two.DocumentCarrying(two.ReferencerPlugin, TwoModReferenceFixture.ReferencerNpcEditorId);
        var referencerFile = SourceModTree.DocumentFile(two.ReferencerModFolder, two.ReferencerPlugin, referencer.FormKey).Require();
        var unreadable = Path.Combine(two.ReferencerModFolder, Path.GetDirectoryName(referencerFile).Require(), "Broken.json");
        File.WriteAllText(unreadable, "{ not json");

        var changes = TargetRaceRekeyed(two);

        var left = Assert.Single(changes.LeftBehind);
        Assert.Equal(two.ReferencerPlugin, left.Plugin);
        Assert.Contains("Broken.json", left.Reason, StringComparison.Ordinal);
        Assert.Equal("000F00:Base.esm", changes.NewFormKey);
        Assert.DoesNotContain(changes.Documents, document => document.Path.StartsWith(two.ReferencerModFolder, StringComparison.Ordinal));
    }

    [Fact]
    public void EditingTheFormId_LeavesBehindAModSourceWhosePluginSourceCouldNotBeListed_NamingIt_AndStillChangesTheRecord()
    {
        using var two = TwoModReferenceFixture.Create();
        var unlisted = Path.Combine(two.DataFolder, "UnlistedMod");
        two.Index.Unlisted.Add(new UnlistedPluginSource(new ModSource("UnlistedMod", unlisted, unlisted), "Access to the path is denied."));

        var changes = TargetRaceRekeyed(two);

        Assert.Equal([new SourceLeftBehind(null, "Access to the path is denied.", "UnlistedMod")], changes.LeftBehind);
        Assert.Equal("000F00:Base.esm", changes.NewFormKey);
    }

    [Fact]
    public async Task AScriptsEditOfTheFormId_CarriesAReferencerInAnotherModsPluginSource()
    {
        using var two = TwoModReferenceFixture.Create();

        var result = (await two.ScriptEditHandler.Edit(two.TargetPlugin, two.TargetRace.ToString(), FormKeySet, CancellationToken.None)).AsResult();

        Assert.True(result.Applied, result.Message);
        Assert.Contains("000F00:Base.esm", two.DocumentCarrying(two.ReferencerPlugin, TwoModReferenceFixture.ReferencerNpcEditorId).Body, StringComparison.Ordinal);
    }

    [Fact]
    public void AFormKeyChange_AnswersTheCopiesWithNoPluginSourceItReads_AsLeftBehind_AndThePluginsItChanges()
    {
        using var two = TwoModReferenceFixture.Create();
        RecordAt binary = new(new PluginAddress("Binary.esp", "BinaryMod"), "000801:Binary.esp");
        two.Index.CopiesWithNoPluginSource[new(two.TargetPlugin, two.TargetRace.ToString())] = new[] { binary };

        Assert.True(two.EditChangesHandler.Changes(two.TargetPlugin, two.TargetRace.ToString(), FormKeySet, CancellationToken.None).Holds(out var changes, out var refused), refused?.Message);

        Assert.Equal([binary], changes.CopiesLeftBehind);
        Assert.Null(changes.CopiesUnread);
        Assert.Equal([two.TargetPlugin, two.ReferencerPlugin], changes.Plugins);
    }

    [Fact]
    public void AFormKeyChange_WhoseCopiesCannotBeRead_Lands_NamingWhy()
    {
        using var two = TwoModReferenceFixture.Create();
        two.Index.CopiesWithNoPluginSource[new(two.TargetPlugin, two.TargetRace.ToString())] =
            new IndexRefused(IndexRefusal.IndexNotReady, "The record index is not ready.");

        Assert.True(two.EditChangesHandler.Changes(two.TargetPlugin, two.TargetRace.ToString(), FormKeySet, CancellationToken.None).Holds(out var changes, out var refused), refused?.Message);

        Assert.Equal(("000F00:Base.esm", "The record index is not ready."), (changes.NewFormKey, changes.CopiesUnread));
    }

    [Fact]
    public void AnEditOfAnotherField_LeavesNoCopyBehind()
    {
        using var two = TwoModReferenceFixture.Create();
        var envelope = Envelopes.SetAt(JsonSerializer.SerializeToElement("Renamed"), Envelopes.Member("EditorID"));
        two.Index.CopiesWithNoPluginSource[new(two.TargetPlugin, two.TargetRace.ToString())] =
            new[] { new RecordAt(new PluginAddress("Binary.esp", "BinaryMod"), "000801:Binary.esp") };

        Assert.True(two.EditChangesHandler.Changes(two.TargetPlugin, two.TargetRace.ToString(), envelope, CancellationToken.None).Holds(out var changes, out var refused), refused?.Message);

        Assert.Null(changes.CopiesUnread);
        Assert.Empty(changes.CopiesLeftBehind);
        Assert.Equal([two.TargetPlugin], changes.Plugins);
    }

    private static readonly RecordEditEnvelope FormKeySet = Envelopes.SetAt(JsonSerializer.SerializeToElement("000F00:Base.esm"), Envelopes.Member("FormKey"));

    private static EditRecordChanges TargetRaceRekeyed(TwoModReferenceFixture two)
    {
        Assert.True(two.EditChangesHandler.Changes(two.TargetPlugin, two.TargetRace.ToString(), FormKeySet, CancellationToken.None).Holds(out var changes, out var refused), refused?.Message);
        return changes;
    }

    [Fact]
    public void EditingTheFormId_CarriesItsOwnLinkAndItsPluginsOtherRecords()
    {
        const string pluginName = "SelfLinked.esp";
        const string newFormKey = "000F00:SelfLinked.esp";
        var race = FormKey.Null;
        using var mod = SourceModFixture.CompiledPlugin(pluginName, "SelfLinkedMod", m =>
        {
            var morphing = m.Races.AddNew("MorphingRace");
            morphing.MorphRace.SetTo(morphing);
            m.Npcs.AddNew("SamePluginNpc").Race.SetTo(morphing);
            race = morphing.FormKey;
        });
        var oldFormKey = race.ToString();
        var before = mod.Body(race);
        var referencerBefore = SourceModTree.DocumentCarrying(mod.ModFolder, mod.Plugin, "SamePluginNpc").Body;

        var result = mod.EditHandler.SetFormId(mod.Plugin, oldFormKey, newFormKey);

        Assert.True(result.Applied, result.Message);
        Assert.Contains($"\"MorphRace\": \"{oldFormKey}\"", before, StringComparison.Ordinal);
        Assert.Contains($"\"Race\": \"{oldFormKey}\"", referencerBefore, StringComparison.Ordinal);
        Assert.Equal(before.Replace(oldFormKey, newFormKey, StringComparison.Ordinal), mod.Body(FormKey.Factory(newFormKey)));
        Assert.Equal(
            referencerBefore.Replace(oldFormKey, newFormKey, StringComparison.Ordinal),
            SourceModTree.DocumentCarrying(mod.ModFolder, mod.Plugin, "SamePluginNpc").Body);
    }

    [Fact]
    public void EditingTheFormId_OnATreeWithNoHeaderDocument_RefusesAsUnreadable_AndWritesNothing()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        File.Delete(Path.Combine(mod.ModFolder, TreeTampering.HeaderDocumentOf(mod.Plugin.Name)));
        var before = SourceModTree.Records(mod.ModFolder, mod.Plugin);

        var result = mod.EditHandler.SetFormId(mod.Plugin, mod.Npc.ToString(), FreeFormKey);

        Assert.Equal(RecordEditRefusal.PluginSourceUnreadable, result.Refusal);
        Assert.Equal(before, SourceModTree.Records(mod.ModFolder, mod.Plugin));
    }

    [Fact]
    public void EditingAPluginItsBuiltModsPluginSourceHoldsNoFolderFor_RefusesAsAPluginWithNoPluginSource()
    {
        using var mod = SourceEditFixture.CompiledPlugin();
        Directory.Delete(PluginSourceRoot.In(mod.ModFolder, mod.Plugin.Name), recursive: true);

        var result = mod.EditHandler.SetFormId(mod.Plugin, mod.Npc.ToString(), FreeFormKey);

        Assert.Equal(RecordEditRefusal.PluginNotBuiltPlugin, result.Refusal);
        Assert.Contains("Decompile it", result.Message, StringComparison.Ordinal);
    }
}

public sealed class HeaderFlagEditTests : CompiledPluginHeader
{
    [Theory]
    [InlineData(false, """["Small"]""", RecordEditRefusal.SyntheticMemberIndirectWrite, true)]
    [InlineData(true, """["Small", "Master"]""", RecordEditRefusal.None, false)]
    public void ARawFlagsWrite_IsRefused_OnlyWhereItChangesTheLightFlag(bool light, string flags, RecordEditRefusal refusal, bool namesTheLightFlag)
    {
        Assert.True(Service().Set(_fixture.Plugin, HeaderFormKey, "IsSmallMaster", Json(light)).Applied);

        var result = Service().Set(_fixture.Plugin, HeaderFormKey, "Flags", JsonDocument.Parse(flags).RootElement);

        Assert.Equal(
            (refusal, namesTheLightFlag),
            (result.Refusal, result.Message?.Contains("IsSmallMaster", StringComparison.Ordinal) == true));
    }
}

public sealed class KnownDefectTests : IDisposable
{
    private readonly DocumentEditFixture _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private string OneSceneWithAnAction()
    {
        var mod = new Fallout4Mod(DocumentEditFixture.ModKey, Fallout4Release.Fallout4);
        var quest = mod.Quests.AddNew("DefectQuest");
        var scene = new Scene(mod) { EditorID = "DefectScene" };
        scene.Actions.Add(new SceneAction { Name = "First" });
        _fixture.Seed(quest, "qust");
        return _fixture.SeedChild(quest, "qust", "Scenes", scene, "scen");
    }

    [Fact]
    public void AWholeElementSpellingTheGovernedMember_IsRefusedByName()
    {
        var formKey = OneSceneWithAnAction();

        var (result, _) = _fixture.Apply(
            formKey, SetAt(Json("""{"Name": "Second", "Type": {}}"""), Member("Actions"), At(0)));

        Assert.Equal(RecordEditRefusal.FieldReadOnly, result.Refusal);
        Assert.Contains("'Type' is read-only", result.Message, StringComparison.Ordinal);
    }
}

public sealed class LoadOrderReloadedMidWalkTests : IDisposable
{
    private static readonly FormKey TheNpc = new(Fallout4Esm, 0x900);

    private readonly LoadOrderOfPlugins _plugins = new();

    public void Dispose() => _plugins.Dispose();

    [Fact]
    public void ClearingDeleted_WhenTheLoadOrderIsReplacedMidWalk_ReadsEveryCopyFromTheSnapshotItWalks()
    {
        var mid = Plugin("Mid.esp", mod => mod.Npcs.Add(new Npc(new FormKey(ModKey.FromFileName("Mid.esp"), 0x950), Fallout4Release.Fallout4)));
        var edited = Plugin("Override.esp", mod =>
        {
            mod.ModHeader.MasterReferences.Add(new MasterReference { Master = mid.ModKey });
            mod.Npcs.Add(new Npc(new FormKey(mid.ModKey, 0x950), Fallout4Release.Fallout4));
            mod.Npcs.Add(new Npc(TheNpc, Fallout4Release.Fallout4) { MajorRecordFlagsRaw = Deleted });
        });
        var master = Plugin("Fallout4.esm", mod => mod.Npcs.Add(new Npc(TheNpc, Fallout4Release.Fallout4) { EditorID = "Guy" }));
        _plugins.Load(
            (master, false),
            (mid, false),
            (edited, true));
        var handler = new TestEditor(
            TestEditService.Over(_plugins.Holder, adapter: new DroppingAPluginOnTheFirstRead(_plugins.Holder, Address(master)))
                .GetRequiredService<EditRecordChangesHandler>());

        var result = handler.Set(Address(edited), TheNpc.ToString(), "MajorRecordFlagsRaw", JsonDocument.Parse("0").RootElement);

        Assert.True(result.Applied, result.Message);
        Assert.Equal("Guy", JsonNode.Parse(_plugins.Text(edited, TheNpc))?["EditorID"]?.GetValue<string>());
    }
}

public sealed class NearestCopyToTheLeftTests : IDisposable
{
    private static readonly FormKey TheNpc = new(Fallout4Esm, 0x900);
    private static readonly FormKey TheCell = new(Fallout4Esm, 0x800);
    private static readonly FormKey TheRef = new(Fallout4Esm, 0x901);

    private readonly LoadOrderOfPlugins _plugins = new();
    private Fallout4Mod? _edited;

    public void Dispose() => _plugins.Dispose();

    private static Action<Fallout4Mod> NpcCopy(int flags, string? editorId = null, float height = 0) => mod =>
        mod.Npcs.Add(new Npc(TheNpc, Fallout4Release.Fallout4)
        {
            EditorID = editorId,
            HeightMax = height,
            MajorRecordFlagsRaw = flags,
            FormVersion = 131,
        });

    private static Action<Fallout4Mod> CellCopy(int flags, string? editorId = null, float? water = null, Action<Cell>? also = null) => mod =>
    {
        var cell = new Cell(TheCell, Fallout4Release.Fallout4)
        {
            EditorID = editorId,
            Flags = Cell.Flag.IsInteriorCell,
            WaterHeight = water,
            MajorRecordFlagsRaw = flags,
        };
        also?.Invoke(cell);
        mod.AddInteriorCells(cell);
    };

    private static Action<Fallout4Mod> Mastering(string master, Action<Fallout4Mod> holds) => mod =>
    {
        mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName(master) });
        mod.Npcs.Add(new Npc(new FormKey(ModKey.FromFileName(master), 0x950), Fallout4Release.Fallout4) { EditorID = "Link" });
        holds(mod);
    };

    private static Action<Cell> Placing(PlacedObject placed) => cell => cell.Temporary.Add(placed);

    private void Load(params (Fallout4Mod Mod, bool CompiledPlugin)[] plugins)
    {
        _plugins.Load(plugins);
        _edited = plugins[^1].Mod;
    }

    private Fallout4Mod Edited => _edited ?? throw new InvalidOperationException("Load the plugins first.");

    private RecordEditResult WriteFlags(FormKey formKey, int raw) =>
        _plugins.EditHandler.Edit(
            Address(Edited), formKey.ToString(),
            SetAt(JsonDocument.Parse(raw.ToString(CultureInfo.InvariantCulture)).RootElement, Member("MajorRecordFlagsRaw")));

    private JsonObject Written(FormKey formKey, int raw)
    {
        var result = WriteFlags(formKey, raw);
        Assert.True(result.Applied, result.Message);
        return JsonNode.Parse(_plugins.Text(Edited, formKey)).Require().AsObject();
    }

    [Fact]
    public void ClearingDeleted_KeepsEachOtherBitTheWriteChanges_AndTakesTheRestFromTheCopyToItsLeft()
    {
        Load(
            (Plugin("Fallout4.esm", NpcCopy(Bit9 | InitiallyDisabled, "Guy")), false),
            (Plugin("Override.esp", NpcCopy(Deleted | Bit9)), true));

        var undeleted = Written(TheNpc, OffLimits);

        Assert.Equal(OffLimits | InitiallyDisabled, undeleted["MajorRecordFlagsRaw"]?.GetValue<int>());
    }

    [Fact]
    public void ClearingDeleted_WhenAnotherDocumentOfItsSourceTreeCannotBeRead_IsRefusedAsRecordParseFailed_NamingTheTreeAndWhatItNeeds_AndAnswersNoChanges()
    {
        var other = new FormKey(ModKey.FromFileName("Override.esp"), 0x951);
        Load(
            (Plugin("Fallout4.esm", NpcCopy(0, "Guy", 0.7f)), false),
            (Plugin("Override.esp", mod =>
            {
                NpcCopy(Deleted)(mod);
                mod.Npcs.Add(new Npc(other, Fallout4Release.Fallout4) { EditorID = "Other" });
            }), true));
        var before = _plugins.Text(Edited, TheNpc);
        _plugins.Respell(Edited, other, "npc_", "{", "[");

        var result = WriteFlags(TheNpc, 0);

        Assert.Equal(RecordEditRefusal.RecordParseFailed, result.Refusal);
        Assert.Contains(
            $"{TheNpc}'s own fields come from its nearest copy to the left that is not Deleted, and the source tree that names Override.esp's masters cannot be read",
            result.Message, StringComparison.Ordinal);
        Assert.Equal(before, _plugins.Text(Edited, TheNpc));
    }

    [Fact]
    public void ClearingDeleted_OnAPlacedRecord_WhoseCopyToItsLeftIsPersistent_MovesItIntoItsCellsPersistentGroup()
    {
        var rock = new PlacedObject(TheRef, Fallout4Release.Fallout4) { EditorID = "Rock", MajorRecordFlagsRaw = Persistent };
        var deleted = new PlacedObject(TheRef, Fallout4Release.Fallout4) { MajorRecordFlagsRaw = Deleted };
        Load(
            (Plugin("Fallout4.esm", CellCopy(0, "Inside", also: cell => cell.Persistent.Add(rock))), false),
            (Plugin("Override.esp", CellCopy(0, "Inside", also: Placing(deleted))), true));

        var undeleted = Written(TheRef, 0);

        var cell = JsonNode.Parse(_plugins.Text(Edited, TheCell)).Require().AsObject();
        Assert.Equal(Persistent, undeleted["MajorRecordFlagsRaw"]?.GetValue<int>());
        Assert.Equal(["Rock"], cell["Persistent"].Require().AsArray().Select(r => r?["EditorID"]?.GetValue<string>()));
        Assert.DoesNotContain(cell, p => p.Key == "Temporary" && p.Value is JsonArray { Count: > 0 });
    }

    [Fact]
    public void ClearingPartialForm_FillsTheCopysOwnFieldsAndEditorId_PassingOverAPartialFormToItsLeft_AndZeroesItsVersionControlInfo()
    {
        Load(
            (Plugin("Fallout4.esm", CellCopy(0, "Inside", 5f, cell => { cell.VersionControl = 3; cell.Version2 = 4; })), false),
            (Plugin("Middle.esp", CellCopy(PartialForm, "Middle", 4f)), true),
            (Plugin("Override.esp", Mastering("Middle.esp", CellCopy(PartialForm, "Mine", 3f, cell => { cell.VersionControl = 7; cell.Version2 = 8; }))), true));

        var whole = Written(TheCell, 0);

        Assert.Equal("Inside", whole["EditorID"]?.GetValue<string>());
        Assert.Equal(5f, whole["WaterHeight"]?.GetValue<float>());
        Assert.Equal(0, whole["VersionControl"]?.GetValue<int>() ?? 0);
        Assert.Equal(0, whole["Version2"]?.GetValue<int>() ?? 0);
    }

    [Fact]
    public void ClearingPartialForm_RemovesAFieldTheCopyToItsLeftLacks()
    {
        Load(
            (Plugin("Fallout4.esm", CellCopy(0, "Inside")), false),
            (Plugin("Override.esp", CellCopy(PartialForm, "Inside", 3f)), true));

        var whole = Written(TheCell, 0);

        Assert.DoesNotContain(whole, p => p.Key == "WaterHeight");
    }

    [Fact]
    public void SettingPartialForm_OnADeletedCopy_TakesItsEditorIdFromTheCopyToItsLeft()
    {
        Load(
            (Plugin("Fallout4.esm", CellCopy(0, "Inside", 5f)), false),
            (Plugin("Override.esp", CellCopy(Deleted)), true));

        var partial = Written(TheCell, PartialForm);

        Assert.Equal("Inside", partial["EditorID"]?.GetValue<string>());
        Assert.DoesNotContain(partial, p => p.Key == "WaterHeight");
    }

    [Theory]
    [InlineData(OffLimits | Compressed, Deleted, PartialForm, OffLimits | PartialForm)]
    [InlineData(OffLimits, 0, Deleted | PartialForm, OffLimits | PartialForm)]
    public void SettingPartialForm_TakesTheRecordFlagsAndFormVersionOfTheCopyToItsLeft_ExceptWhatAPartialFormCannotHold(
        int leftFlags, int ownFlags, int written, int expectedFlags)
    {
        Load(
            (Plugin("Fallout4.esm", CellCopy(leftFlags, "Inside", also: cell => cell.FormVersion = 120)), false),
            (Plugin("Override.esp", CellCopy(ownFlags, also: cell => cell.FormVersion = 131)), true));

        var partial = Written(TheCell, written);

        Assert.Equal(expectedFlags, partial["MajorRecordFlagsRaw"]?.GetValue<int>());
        Assert.Equal(120, partial["FormVersion"]?.GetValue<int>());
    }

    public static TheoryData<Action<NearestCopyToTheLeftTests>, float> NearestCopiesToTheLeftOfADeletedNpc() => new()
    {
        {
            t => t.Load(
                (Plugin("Fallout4.esm", NpcCopy(0, "Guy", 0.7f)), false),
                (Plugin("Middle.esp", NpcCopy(Deleted)), false),
                (Plugin("Override.esp", Mastering("Middle.esp", NpcCopy(Deleted))), true)),
            0.7f
        },
        {
            t => t.Load(
                (Plugin("Fallout4.esm", NpcCopy(0, "Guy", 0.7f)), false),
                (Plugin("Middle.esp", NpcCopy(0, "Guy", 0.9f)), false),
                (Plugin("Override.esp", Mastering("Middle.esp", NpcCopy(Deleted))), true)),
            0.9f
        },
        {
            t =>
            {
                var unlisted = Plugin("Override.esp", Mastering("Middle.esp", NpcCopy(Deleted)));
                t._plugins.Load(
                    (Plugin("Fallout4.esm", NpcCopy(0, "Guy", 0.7f)), false),
                    (Plugin("Middle.esp", NpcCopy(0, "Guy", 0.9f)), false),
                    (unlisted, true));
                t._plugins.Relist(Address(unlisted), entry => entry with { Line = null });
                t._edited = unlisted;
            },
            0.9f
        },
        {
            t => t.Load(
                (Plugin("Fallout4.esm", NpcCopy(0, "Guy", 0.7f)), false),
                (Plugin("Stranger.esp", NpcCopy(0, "Guy", 0.9f)), false),
                (Plugin("Override.esp", NpcCopy(Deleted)), true)),
            0.7f
        },
    };

    [Theory]
    [MemberData(nameof(NearestCopiesToTheLeftOfADeletedNpc))]
    public void ClearingDeleted_TakesTheNearestCopyToItsLeftThatIsNotDeleted(Action<NearestCopyToTheLeftTests> arrange, float expectedHeight)
    {
        arrange(this);

        var undeleted = Written(TheNpc, 0);

        Assert.Equal(expectedHeight, undeleted["HeightMax"]?.GetValue<float>());
    }

    [Fact]
    public void ClearingDeleted_WhenTheNearestCopyToItsLeftCannotBeRead_IsRefusedAsRecordParseFailed_NamingItsPlugin_AndAnswersNoChanges()
    {
        var middle = Plugin("Middle.esp", NpcCopy(0, "Guy", 0.9f));
        Load(
            (Plugin("Fallout4.esm", NpcCopy(0, "Guy", 0.7f)), false),
            (middle, true),
            (Plugin("Override.esp", Mastering("Middle.esp", NpcCopy(Deleted))), true));
        _plugins.Respell(middle, TheNpc, "npc_", "{", "[");
        var before = _plugins.Text(Edited, TheNpc);

        var result = WriteFlags(TheNpc, 0);

        Assert.Equal(RecordEditRefusal.RecordParseFailed, result.Refusal);
        Assert.Contains("Middle.esp's copy of", result.Message, StringComparison.Ordinal);
        Assert.Contains("that is not Deleted", result.Message, StringComparison.Ordinal);
        Assert.Equal(before, _plugins.Text(Edited, TheNpc));
    }

    [Fact]
    public void SettingPartialForm_OnACellThatSaysNotWhereItSits_IsDecidedByTheNearestCopyToItsLeftThatSays()
    {
        Load(
            (Plugin("Fallout4.esm", CellCopy(0, "Inside")), false),
            (Plugin("Middle.esp", CellCopy(PartialForm, "Middle", also: cell => cell.Flags = 0)), false),
            (Plugin("Override.esp", Mastering("Middle.esp", mod => mod.AddInteriorCells(new Cell(TheCell, Fallout4Release.Fallout4) { EditorID = "Inside" }))), true));

        var result = WriteFlags(TheCell, PartialForm);

        Assert.True(result.Applied, result.Message);
    }

    [Fact]
    public void SettingPartialForm_OnACellThatSaysNotWhereItSits_WhenItsCopyToTheLeftCannotBeRead_IsRefusedNamingItsPlugin()
    {
        var middle = Plugin("Middle.esp", CellCopy(0, "Inside", 4f));
        Load(
            (Plugin("Fallout4.esm", CellCopy(0, "Inside")), false),
            (middle, true),
            (Plugin("Override.esp", Mastering("Middle.esp", mod => mod.AddInteriorCells(new Cell(TheCell, Fallout4Release.Fallout4) { EditorID = "Inside" }))), true));
        _plugins.Respell(middle, TheCell, "cell", "\"WaterHeight\": 4.0", "\"WaterHeight\": \"deep\"");

        var result = WriteFlags(TheCell, PartialForm);

        Assert.Equal(RecordEditRefusal.RecordParseFailed, result.Refusal);
        Assert.Contains("Middle.esp's copy of", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void WritesThatReadNoCopyToTheLeft_ApplyWhenTheSourceTreeNamingTheMastersCannotBeRead()
    {
        var rock = new PlacedObject(TheRef, Fallout4Release.Fallout4) { EditorID = "Rock" };
        var other = new FormKey(ModKey.FromFileName("Override.esp"), 0x951);
        Load(
            (Plugin("Fallout4.esm", CellCopy(0, "Inside")), false),
            (Plugin("Override.esp", mod =>
            {
                CellCopy(PartialForm, "Inside", also: cell =>
                {
                    cell.Flags = 0;
                    cell.Temporary.Add(rock);
                })(mod);
                mod.Npcs.Add(new Npc(other, Fallout4Release.Fallout4) { EditorID = "Other" });
            }), true));
        _plugins.Respell(Edited, other, "npc_", "{", "[");

        var placed = WriteFlags(TheRef, InitiallyDisabled);
        var partial = WriteFlags(TheCell, PartialForm | InitiallyDisabled);

        Assert.True(placed.Applied, placed.Message);
        Assert.True(partial.Applied, partial.Message);
    }
}

public sealed class NonCompiledPluginReadOnlyTests
{
    [Fact]
    public void EditingAPluginWithNoModFolder_IsRefused_NamingThePatchPluginPathInstead()
    {
        using var vanilla = SourceModFixture.VanillaMaster(out var vanillaNpc);

        var result = vanilla.EditHandler
            .Set(vanilla.Plugin, vanillaNpc.ToString(), "HeightMax", Json("0.75"));

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.PluginHasNoModFolder, result.Refusal);
        Assert.Contains("patch", result.Message, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("version in git", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void EditingAPluginInOverwrite_IsRefused_NamingOverwriteAsAnOriginNotAMod()
    {
        using var overwrite = SourceModFixture.OverwriteStray(out var strayNpc);

        var result = overwrite.EditHandler
            .Set(overwrite.Plugin, strayNpc.ToString(), "HeightMax", Json("0.75"));

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.PluginHasNoModFolder, result.Refusal);
        Assert.Contains("Overwrite", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("base-game", result.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void EditingAPluginTheLoadOrderDoesNotName_IsRefusedAsNotInTheLoadOrder()
    {
        using var mod = SourceModFixture.VanillaMaster(out var npc);

        var result = mod.EditHandler.Set(new PluginAddress("Ghost.esp", "GhostMod"), npc.ToString(), "HeightMax", Json("0.75"));

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.PluginNotInLoadOrder, result.Refusal);
    }

    [Fact]
    public async Task InitingTheSameModFolder_TurnsTheRefusalIntoAnAcceptedEdit()
    {
        using var mod = SourceEditFixture.NonCompiledPlugin();
        var compiledPlugin = await VersionInGitEveryPluginOf.ModAsync(mod.LoadOrder, SourceEditFixture.ModFolderOrigin);
        Assert.Empty(compiledPlugin.RefusalMessages());

        var result = mod.EditHandler.Set(mod.Plugin, mod.Npc.ToString(), "HeightMax", Json("0.75"));

        Assert.True(result.Applied, result.Message);
        Assert.Equal(RecordEditRefusal.None, result.Refusal);
    }
}

public sealed class NotActivePluginEditTests
{
    private static (PluginAddress Plugin, string Npc) Overridden(OverriddenAndUnlistedFixture mod) =>
        (mod.OverriddenPlugin, mod.OverriddenNpc.ToString());

    private static (PluginAddress Plugin, string Npc) Unlisted(OverriddenAndUnlistedFixture mod) =>
        (mod.UnlistedPlugin, mod.UnlistedNpc.ToString());

    private static (PluginAddress Plugin, string Npc) DisablingTheWinner(OverriddenAndUnlistedFixture mod)
    {
        mod.Relist(mod.WinningPlugin, entry => entry with { Enabled = false });
        return (mod.WinningPlugin, mod.WinningNpc.ToString());
    }

    private static readonly Dictionary<string, Func<OverriddenAndUnlistedFixture, (PluginAddress Plugin, string Npc)>> NotActivePlugin = new()
    {
        ["overridden"] = Overridden,
        ["unlisted"] = Unlisted,
        ["disabled"] = DisablingTheWinner,
    };

    public static TheoryData<string> NotActive => [.. NotActivePlugin.Keys];

    [Theory]
    [MemberData(nameof(NotActive))]
    public void EditingAFieldOfAPluginThatIsNotActive_Lands(string which)
    {
        using var mod = OverriddenAndUnlistedFixture.Create();
        var (plugin, npc) = NotActivePlugin[which](mod);

        var result = mod.EditHandler.Set(plugin, npc, "HeightMax", Json("0.75"));

        Assert.True(result.Applied, result.Message);
        Assert.Equal([npc], mod.ChangedFormKeys(plugin));
    }
}

public sealed class PersistentAcrossCellsTests : IDisposable
{
    private static readonly FormKey World = new(Fallout4Esm, 0x900);
    private static readonly FormKey MasterPersistentCell = new(Fallout4Esm, 0x901);
    private static readonly FormKey MasterGridCell = new(Fallout4Esm, 0x902);
    private static readonly FormKey MiddleStatic = new(ModKey.FromFileName("Middle.esp"), 0x900);

    private readonly LoadOrderOfPlugins _plugins = new();
    private readonly Dictionary<string, FormKey> _keys = [];
    private Fallout4Mod? _master;
    private Fallout4Mod? _edited;

    public void Dispose() => _plugins.Dispose();

    private static Fallout4Mod Master(bool withPersistentCell) => Plugin("Fallout4.esm", mod =>
    {
        var world = new Worldspace(World, Fallout4Release.Fallout4) { EditorID = "World" };
        if (withPersistentCell)
        {
            world.TopCell = new Cell(MasterPersistentCell, Fallout4Release.Fallout4)
            {
                EditorID = "MasterPersistentCell",
                MajorRecordFlagsRaw = Persistent,
                WaterHeight = 5f,
            };
            world.TopCell.Persistent.Add(new PlacedObject(mod) { EditorID = "MastersOwn", MajorRecordFlagsRaw = Persistent });
        }
        var grid = new Cell(MasterGridCell, Fallout4Release.Fallout4)
        {
            EditorID = "MasterGrid",
            WaterHeight = 7f,
            Grid = new CellGrid { Point = new P2Int(3, 3) },
        };
        grid.Temporary.Add(new PlacedObject(mod) { EditorID = "MastersTemp" });
        world.SubCells.Add(CellBlocks.Exterior(grid));
        mod.Worldspaces.Add(world);
    });

    private Fallout4Mod Edited() => Plugin("Override.esp", mod =>
    {
        var world = new Worldspace(World, Fallout4Release.Fallout4) { EditorID = "World" };
        var here = new Cell(mod) { EditorID = "Here", Grid = new CellGrid { Point = new P2Int(0, 0) } };
        here.Temporary.Add(Placed(mod, "Mover", 0, 0.5f));
        here.Persistent.Add(Placed(mod, "Leaver", Persistent, 3.5f));
        here.Persistent.Add(Placed(mod, "Wanderer", Persistent, 9.5f));
        _keys["Here"] = here.FormKey;
        var bystander = new Static(mod) { EditorID = "Bystander" };
        _keys["Bystander"] = bystander.FormKey;
        mod.Statics.Add(bystander);
        world.SubCells.Add(CellBlocks.Exterior(here));
        mod.Worldspaces.Add(world);
    });

    private PlacedObject Placed(Fallout4Mod mod, string editorId, int flags, float cells)
    {
        var placed = new PlacedObject(mod)
        {
            EditorID = editorId,
            MajorRecordFlagsRaw = flags,
            Position = new P3Float(cells * CellWidth, cells * CellWidth, 0f),
        };
        _keys[editorId] = placed.FormKey;
        return placed;
    }

    private void Load(bool masterCompiledPlugin, bool masterHasPersistentCell = true, Fallout4Mod? middle = null)
    {
        _edited = Edited();
        _master = Master(masterHasPersistentCell);
        _plugins.Load([(_master, masterCompiledPlugin), .. middle is null ? [] : new[] { (middle, false) }, (_edited, true)]);
    }

    private Fallout4Mod Override => _edited ?? throw new InvalidOperationException("Load the plugins first.");

    private void SetFlags(string placed, int raw)
    {
        var result = _plugins.EditHandler.Edit(
            Address(Override), _keys[placed].ToString(),
            SetAt(JsonDocument.Parse(raw.ToString(CultureInfo.InvariantCulture)).RootElement, Member("MajorRecordFlagsRaw")));
        Assert.True(result.Applied, result.Message);
    }

    private void SetBase(string placed, FormKey baseRecord)
    {
        var result = _plugins.EditHandler.Edit(
            Address(Override), _keys[placed].ToString(),
            SetAt(JsonSerializer.SerializeToElement(baseRecord.ToString()), Member("Base")));
        Assert.True(result.Applied, result.Message);
    }

    private JsonObject Document(FormKey formKey) => JsonNode.Parse(_plugins.Text(Override, formKey)).Require().AsObject();

    private static List<string> Group(JsonObject cell, string group) =>
        [.. (cell[group] as JsonArray ?? []).Select(placed => placed.Require()["EditorID"].Require().GetValue<string>())];

    private ISourceRepository Tree => TestAdapters.SourceModOf(TestMod.Of(Address(Override), _plugins.FolderOf(Override)), GameRelease.Fallout4).Require();

    private DocumentChange MastersUnsaved(FormKey formKey, string respelled, string with)
    {
        var file = _plugins.DocumentFileOf(_master.Require(), formKey);
        return new DocumentChange(file, File.ReadAllText(file).Replace(respelled, with, StringComparison.Ordinal));
    }

    [Fact]
    public void ClearingPersistent_CopiesTheMastersCellFromItsUnsavedText()
    {
        Load(masterCompiledPlugin: true);

        _plugins.Unsaved.Typed(MastersUnsaved(MasterGridCell, "MasterGrid", "UnsavedGrid"));
        SetFlags("Leaver", 0);

        Assert.Equal("UnsavedGrid", Document(MasterGridCell)["EditorID"].Require().GetValue<string>());
    }

    private sealed class HidingTheRepositoryWhenAMasterIsRead(string modFolder) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override Answer<IPluginRecords, PluginFailure> OpenRecordLookup(
            RegisteredPlugin plugin, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas,
            IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles)
        {
            var repository = Path.Combine(modFolder, ".git");
            if (Directory.Exists(repository)) Directory.Move(repository, Path.Combine(modFolder, ".git-nonCompiledPlugin"));
            return base.OpenRecordLookup(plugin, loadOrder, schemas, pluginSourceStyles);
        }
    }

    [Fact]
    public void ClearingPersistent_WhoseModIsNonCompiledPluginWhileItIsPlanned_AnswersTheChangesUnderTheTreeItRead()
    {
        Load(masterCompiledPlugin: false);
        var modFolder = _plugins.FolderOf(Override);
        var services = TestEditService.Over(_plugins.Holder, adapter: new HidingTheRepositoryWhenAMasterIsRead(modFolder));
        var handler = new TestEditor(services.GetRequiredService<EditRecordChangesHandler>());

        var result = handler.Edit(
            Address(Override), _keys["Leaver"].ToString(), SetAt(JsonDocument.Parse("0").RootElement, Member("MajorRecordFlagsRaw")));

        Assert.True(result.Applied, result.Message);
        Directory.Move(Path.Combine(modFolder, ".git-nonCompiledPlugin"), Path.Combine(modFolder, ".git"));
        Assert.Equal(["Leaver"], Group(Document(MasterGridCell), "Temporary"));
    }

    private static Fallout4Mod MiddleOverridingThePersistentCell() => Plugin("Middle.esp", mod =>
    {
        mod.Statics.Add(new Static(MiddleStatic, Fallout4Release.Fallout4) { EditorID = "MiddleStatic" });
        var world = new Worldspace(World, Fallout4Release.Fallout4)
        {
            EditorID = "World",
            TopCell = new Cell(MasterPersistentCell, Fallout4Release.Fallout4)
            {
                EditorID = "MiddlesPersistentCell",
                MajorRecordFlagsRaw = Persistent,
                WaterHeight = 9f,
            },
        };
        mod.Worldspaces.Add(world);
    });

    [Fact]
    public void SettingPersistent_WhereTheWorldspaceHoldsNoPersistentCell_CopiesItInFromItsMaster()
    {
        Load(masterCompiledPlugin: false);

        SetFlags("Mover", Persistent);

        var persistentCell = Document(World)["TopCell"].Require().AsObject();
        Assert.Equal(MasterPersistentCell.ToString(), persistentCell["FormKey"].Require().GetValue<string>());
        Assert.Equal("MasterPersistentCell", persistentCell["EditorID"].Require().GetValue<string>());
        Assert.Equal(5f, persistentCell["WaterHeight"].Require().GetValue<float>());
        Assert.Equal(["Mover"], Group(persistentCell, "Persistent"));
        Assert.Empty(Group(Document(_keys["Here"]), "Temporary"));
    }

    [Fact]
    public void SettingPersistent_WithNoPersistentCellInAMaster_CreatesOne()
    {
        Load(masterCompiledPlugin: false, masterHasPersistentCell: false);

        SetFlags("Mover", Persistent);

        var persistentCell = Document(World)["TopCell"].Require().AsObject();
        Assert.Equal(Override.ModKey, FormKey.Factory(persistentCell["FormKey"].Require().GetValue<string>()).ModKey);
        Assert.Equal(Persistent, persistentCell["MajorRecordFlagsRaw"].Require().GetValue<int>() & Persistent);
        Assert.Equal(["Mover"], Group(persistentCell, "Persistent"));
        Assert.Empty(Group(Document(_keys["Here"]), "Temporary"));
    }

    [Fact]
    public void ClearingPersistent_WhereThePluginLacksTheCellAtItsPosition_CopiesItInFromItsMaster()
    {
        Load(masterCompiledPlugin: false);

        SetFlags("Leaver", 0);

        var copied = Document(MasterGridCell);
        Assert.Equal("MasterGrid", copied["EditorID"].Require().GetValue<string>());
        Assert.Equal(7f, copied["WaterHeight"].Require().GetValue<float>());
        Assert.Equal(["Leaver"], Group(copied, "Temporary"));
        Assert.Equal(["Wanderer"], Group(Document(_keys["Here"]), "Persistent"));
    }

    [Fact]
    public void ClearingPersistent_WithNoCellAtItsPositionInAMaster_CreatesOneAtItsGrid_AfterTheHighestOfThePluginsOwnRecords()
    {
        Load(masterCompiledPlugin: true);

        SetFlags("Wanderer", 0);

        var created = Tree.GetCellAt(Address(Override), World.ToString(), 9, 9).Value().Require();
        Assert.Equal("000805:Override.esp", created.FormKey);
        Assert.Equal(["Wanderer"], Group(Document(FormKey.Factory(created.FormKey)), "Temporary"));
        Assert.Equal(["Leaver"], Group(Document(_keys["Here"]), "Persistent"));
    }

    [Fact]
    public void SettingPersistent_WhereTheWorkingTreeHasMadeAPluginAMaster_CopiesThePersistentCellInFromIt()
    {
        Load(masterCompiledPlugin: false, middle: MiddleOverridingThePersistentCell());
        SetBase("Mover", MiddleStatic);

        SetFlags("Mover", Persistent);

        var persistentCell = Document(World)["TopCell"].Require().AsObject();
        Assert.Equal("MiddlesPersistentCell", persistentCell["EditorID"].Require().GetValue<string>());
    }

    [Fact]
    public void SettingPersistent_WhenADocumentInThePluginsTreeIsNoJson_IsRefusedAsRecordParseFailed_NamingIt_AndAnswersNoChanges()
    {
        Load(masterCompiledPlugin: true);
        _plugins.Respell(Override, _keys["Bystander"], "stat", "{", "[");
        var before = _plugins.Text(Override, _keys["Here"]);

        var result = _plugins.EditHandler.Edit(
            Address(Override), _keys["Mover"].ToString(),
            SetAt(JsonDocument.Parse(Persistent.ToString(CultureInfo.InvariantCulture)).RootElement, Member("MajorRecordFlagsRaw")));

        Assert.Equal(RecordEditRefusal.RecordParseFailed, result.Refusal);
        Assert.Contains("Statics", result.Message, StringComparison.Ordinal);
        Assert.Contains("moves into is copied in from the nearest of Override.esp's masters to hold it, and the source tree that names Override.esp's masters cannot be read", result.Message, StringComparison.Ordinal);
        Assert.Equal(before, _plugins.Text(Override, _keys["Here"]));
    }
}

public sealed class PersistentFlagEditTests : IDisposable
{
    private readonly SourceModFixture _mod;
    private readonly Dictionary<string, FormKey> _keys = [];

    public PersistentFlagEditTests()
    {
        _mod = SourceModFixture.CompiledPlugin("Persistence.esp", "PersistenceMod", plugin =>
        {
            var inside = NewCell(plugin, "Inside", Cell.Flag.IsInteriorCell);
            inside.Temporary.Add(Placed(plugin, "InsideTemp", 0, 1f, 2f));
            inside.Persistent.Add(Placed(plugin, "InsidePersist", Persistent, 1f, 2f));
            var unmarked = NewCell(plugin, "Unmarked", 0);
            unmarked.Temporary.Add(Placed(plugin, "UnmarkedTemp", 0, 1f, 2f));
            var ruin = NewCell(plugin, "Ruin", Cell.Flag.IsInteriorCell);
            ruin.Temporary.Add(Placed(plugin, "RuinDeleted", Deleted, 1f, 2f));
            plugin.AddInteriorCells(inside, ruin, unmarked);

            var world = new Worldspace(plugin) { EditorID = "World" };
            _keys["World"] = world.FormKey;
            plugin.Worldspaces.Add(world);
            var topCell = NewCell(plugin, "WorldPersistentCell", 0);
            topCell.MajorRecordFlagsRaw = Persistent;
            topCell.Temporary.Add(Placed(plugin, "TopTemp", 0, CellWidth, CellWidth));
            topCell.Persistent.Add(Placed(plugin, "TopPersist", Persistent, CellWidth, CellWidth));
            world.TopCell = topCell;

            var outside = NewCell(plugin, "Outside", 0);
            outside.Grid = new CellGrid { Point = new P2Int(1, 1) };
            outside.Temporary.Add(Placed(plugin, "OutsideTemp", 0, 1.5f * CellWidth, 1.5f * CellWidth));
            outside.Temporary.Add(Placed(plugin, "OutsideStale", Persistent, 1.5f * CellWidth, 1.5f * CellWidth));
            var holding = NewCell(plugin, "Holding", 0);
            holding.Grid = new CellGrid { Point = new P2Int(2, -1) };
            holding.Persistent.Add(Placed(plugin, "HoldingWithin", Persistent, 2.5f * CellWidth, -0.5f * CellWidth));
            holding.Persistent.Add(Placed(plugin, "HoldingBeyond", Persistent, 1.5f * CellWidth, 1.5f * CellWidth));
            world.SubCells.Add(CellBlocks.Exterior(holding));
            world.SubCells.Add(CellBlocks.Exterior(outside));
        });
    }

    public void Dispose() => _mod.Dispose();

    private Cell NewCell(Fallout4Mod plugin, string editorId, Cell.Flag flags)
    {
        var cell = new Cell(plugin) { EditorID = editorId, Flags = flags };
        _keys[editorId] = cell.FormKey;
        return cell;
    }

    private PlacedObject Placed(Fallout4Mod plugin, string editorId, int flags, float x, float y)
    {
        var placed = new PlacedObject(plugin) { EditorID = editorId, MajorRecordFlagsRaw = flags, Scale = 2f, Position = new P3Float(x, y, 0f) };
        _keys[editorId] = placed.FormKey;
        return placed;
    }

    private RecordEditResult SetFlags(string placed, int raw) =>
        _mod.EditHandler.Edit(
            _mod.Plugin, _keys[placed].ToString(),
            SetAt(JsonDocument.Parse(raw.ToString(CultureInfo.InvariantCulture)).RootElement, Member("MajorRecordFlagsRaw")));

    private JsonObject Document(string editorId) =>
        JsonNode.Parse(SourceModTree.Document(_mod.ModFolder, _mod.Plugin, _keys[editorId].ToString()).Require().Body).Require().AsObject();

    private List<string> Group(string cell, string group) =>
        [.. (Document(cell)[group] as JsonArray ?? []).Select(placed => placed.Require()["EditorID"].Require().GetValue<string>())];

    private void AssertOnlyFlagsChanged(JsonObject before, string placed, int flags)
    {
        var after = Document(placed);
        Assert.Equal(flags, after["MajorRecordFlagsRaw"]?.GetValue<int>() ?? 0);
        foreach (var flagMembers in new[] { before, after })
        {
            flagMembers.Remove("MajorRecordFlagsRaw");
            flagMembers.Remove("Fallout4MajorRecordFlags");
        }
        Assert.True(JsonNode.DeepEquals(before, after), after.ToJsonString());
    }

    private void AssertRefusedUnchanged(RecordEditResult result, RecordEditRefusal refusal, string cell, JsonObject before)
    {
        Assert.Equal(refusal, result.Refusal);
        Assert.True(JsonNode.DeepEquals(before, Document(cell)), Document(cell).ToJsonString());
    }

    [Theory]
    [InlineData("InsideTemp", Persistent, "Inside", "Persistent", new[] { "InsideTemp", "InsidePersist" }, "Inside", "Temporary", new string[0])]
    [InlineData("TopTemp", Persistent, "WorldPersistentCell", "Persistent", new[] { "TopTemp", "TopPersist" }, "WorldPersistentCell", "Temporary", new string[0])]
    [InlineData("HoldingWithin", 0, "Holding", "Temporary", new[] { "HoldingWithin" }, "Holding", "Persistent", new[] { "HoldingBeyond" })]
    [InlineData("OutsideTemp", Persistent, "WorldPersistentCell", "Persistent", new[] { "TopPersist", "OutsideTemp" }, "Outside", "Temporary", new[] { "OutsideStale" })]
    [InlineData("TopPersist", 0, "Outside", "Temporary", new[] { "TopPersist", "OutsideTemp", "OutsideStale" }, "WorldPersistentCell", "Persistent", new string[0])]
    public void ChangingPersistent_MovesThePlacedRecordIntoTheGroupItNames_OfTheCellXEditWouldPutItIn(
        string placed, int written, string intoCell, string intoGroup, string[] into, string fromCell, string fromGroup, string[] left)
    {
        var before = Document(placed);

        var result = SetFlags(placed, written);

        Assert.True(result.Applied, result.Message);
        Assert.Equal(into, Group(intoCell, intoGroup));
        Assert.Equal(left, Group(fromCell, fromGroup));
        AssertOnlyFlagsChanged(before, placed, written);
    }

    [Fact]
    public void ClearingPersistent_IntoTheCellAtItsPosition_WhoseDocumentIsNoJson_IsRefusedAsRecordParseFailed_AndAnswersNoChanges()
    {
        File.WriteAllText(
            TreeTampering.FileOf(_mod.ModFolder, _mod.Plugin, new RecordIdentity(_keys["Outside"].ToString(), "cell", "Outside")),
            "this is no JSON");
        var before = Document("Holding");

        var result = SetFlags("HoldingBeyond", 0);

        AssertRefusedUnchanged(result, RecordEditRefusal.RecordParseFailed, "Holding", before);
        Assert.Contains($"the cell {_keys["HoldingBeyond"]} moves into cannot be read", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void SettingPersistent_InACellNoCopyOfWhichSaysWhereItSits_IsRefused()
    {
        var before = Document("Unmarked");

        AssertRefusedUnchanged(SetFlags("UnmarkedTemp", Persistent), RecordEditRefusal.PersistentMoveDestinationUnknown, "Unmarked", before);
    }

    [Theory]
    [InlineData("RuinDeleted", Deleted | Persistent, "Ruin")]
    [InlineData("InsideTemp", Deleted | Persistent, "Inside")]
    public void ChangingPersistent_OnAPlacedRecordDeletedBeforeOrByTheWrite_IsRefused_NamingDeleted(string placed, int written, string cell)
    {
        var before = Document(cell);

        var result = SetFlags(placed, written);

        AssertRefusedUnchanged(result, RecordEditRefusal.PersistentOnDeletedRecord, cell, before);
        Assert.Contains("Deleted", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void AnotherFlag_OnAPlacedRecordAlreadyPersistentInATemporaryGroup_LeavesItWhereItIs()
    {
        var result = SetFlags("OutsideStale", Persistent | InitiallyDisabled);

        Assert.True(result.Applied, result.Message);
        Assert.Equal(["OutsideTemp", "OutsideStale"], Group("Outside", "Temporary"));
        Assert.Equal(Persistent | InitiallyDisabled, Document("OutsideStale")["MajorRecordFlagsRaw"].Require().GetValue<int>());
    }
}

public sealed class PersistentFlagPartialFormCellTests : TestInstance
{
    private const string OverrideOrigin = "OverrideMod";

    private readonly PluginAddress _override;
    private readonly FormKey _cell, _temporary;

    public PersistentFlagPartialFormCellTests()
    {
        var master = new Fallout4Mod(ModKey.FromFileName("Master.esm"), Fallout4Release.Fallout4);
        var masterCell = new Cell(master) { EditorID = "Inside", Flags = Cell.Flag.IsInteriorCell };
        master.AddInteriorCells(masterCell);
        Add(master, "MasterMod", compiledPlugin: false);

        var copy = new Fallout4Mod(ModKey.FromFileName("Override.esp"), Fallout4Release.Fallout4);
        copy.ModHeader.MasterReferences.Add(new MasterReference { Master = master.ModKey });
        var partialCell = new Cell(masterCell.FormKey, Fallout4Release.Fallout4) { EditorID = "Inside", MajorRecordFlagsRaw = PartialForm };
        var temporary = new PlacedObject(copy) { EditorID = "PartialTemp" };
        var persistent = new PlacedObject(copy) { EditorID = "PartialPersist", MajorRecordFlagsRaw = Persistent };
        partialCell.Temporary.Add(temporary);
        partialCell.Persistent.Add(persistent);
        copy.AddInteriorCells(partialCell);
        _override = Add(copy, OverrideOrigin);
        (_cell, _temporary) = (masterCell.FormKey, temporary.FormKey);
    }

    private RecordEditResult SetFlags(FormKey placed, int raw) =>
        EditHandler.Edit(
            _override, placed.ToString(),
            SetAt(JsonDocument.Parse(raw.ToString(CultureInfo.InvariantCulture)).RootElement, Member("MajorRecordFlagsRaw")));

    private List<string> Group(string group)
    {
        var cell = JsonNode.Parse(
            SourceModTree.Document(ModFolderOf(_override), _override, _cell.ToString()).Require().Body).Require();
        return [.. (cell[group] as JsonArray ?? []).Select(placed => placed.Require()["EditorID"].Require().GetValue<string>())];
    }

    [Fact]
    public void SettingPersistent_InAPartialFormCopyOfAnInteriorCell_MovesTheRecordIntoItsPersistentGroup()
    {
        var result = SetFlags(_temporary, Persistent);

        Assert.True(result.Applied, result.Message);
        Assert.Equal(["PartialTemp", "PartialPersist"], Group("Persistent"));
    }
}

public sealed class RulesOfAnEditTests : IDisposable
{
    private readonly DocumentEditFixture _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private readonly Fallout4Mod _mod = new(DocumentEditFixture.ModKey, Fallout4Release.Fallout4);

    private readonly Keyword _keyword;
    private readonly Race _race;
    private readonly Npc _npc;
    private readonly ConstructibleObject _cobj;
    private readonly Quest _quest;

    public RulesOfAnEditTests()
    {
        _keyword = _mod.Keywords.AddNew("Kw");
        _race = _mod.Races.AddNew("Rc");
        _quest = _mod.Quests.AddNew("Qu");

        _npc = _mod.Npcs.AddNew("Guy");
        _npc.Race.SetTo(_race);
        _npc.HeightMax = 1f;
        _npc.Keywords = [_keyword.ToLink<IKeywordGetter>()];
        var adapter = new VirtualMachineAdapter { Version = 6, ObjectFormat = 2 };
        var alpha = new ScriptEntry { Name = "Alpha", Flags = ScriptEntry.Flag.Local };
        alpha.Properties.Add(new ScriptIntProperty { Name = "Count", Flags = ScriptProperty.Flag.Edited, Data = 1 });
        adapter.Scripts.Add(alpha);
        adapter.Scripts.Add(new ScriptEntry { Name = "Beta", Flags = ScriptEntry.Flag.Local });
        _npc.VirtualMachineAdapter = adapter;

        _cobj = _mod.ConstructibleObjects.AddNew("Recipe");
        var stageDone = new FunctionConditionData { Function = Condition.Function.GetStageDone, ParameterTwoNumber = 10 };
        stageDone.ParameterOneRecord.SetTo(_quest.FormKey);
        var onReference = new FunctionConditionData { Function = Condition.Function.GetIsSex, RunOnType = Condition.RunOnType.Reference };
        onReference.Reference.SetTo(_npc.FormKey);
        _cobj.Conditions.Add(new ConditionFloat { CompareOperator = CompareOperator.GreaterThan, ComparisonValue = 2.5f, Data = stageDone });
        _cobj.Conditions.Add(new ConditionFloat { CompareOperator = CompareOperator.EqualTo, ComparisonValue = 1f, Data = onReference });
    }

    private string SeedNpc() => _fixture.Seed(_npc, "npc_");
    private string SeedCobj() => _fixture.Seed(_cobj, "cobj");

    [Fact]
    public void AHeaderMemberTheContentDerives_IsRefusedAsReadOnly_WithItsReason()
    {
        var headerFormKey = PluginHeader.FormKeyFor(_mod.ModKey);
        _fixture.SeedRaw(headerFormKey, PluginHeader.RecordType, null, Encoding.UTF8.GetString(HeaderDocument.Write(_mod)));

        var (result, _) = _fixture.Apply(headerFormKey, SetAt(Json("[]"), Member("MasterReferences")));

        Assert.False(result.Applied);
        Assert.Equal(
            (RecordEditRefusal.FieldReadOnly, "'MasterReferences' is read-only: masters are wholly content-derived at compile time."),
            (result.Refusal, result.Message));
    }

    [Theory]
    [InlineData("frobnicate", "HeightMax", "1")]
    [InlineData("set", "HeightMax", null)]
    [InlineData("remove", "HeightMax", null)]
    [InlineData("move", "Keywords[0]", "1.5")]
    [InlineData("move", "Keywords[0]", "99999999999999999999")]
    public void MalformedEnvelope_IsRefusedAsSuch(string op, string path, string? value)
    {
        var formKey = SeedNpc();

        var (result, _) = _fixture.Apply(formKey, Spelled(op, path, value));

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.InvalidEnvelope, result.Refusal);
    }

    public static TheoryData<string, Func<RulesOfAnEditTests, string>, RecordEditEnvelope, RecordEditRefusal, string, string> Refusals => new()
    {
        {
            "a move to the position the element holds", t => t.SeedCobj(), MoveTo(0, Member("Conditions"), At(0)),
            RecordEditRefusal.InvalidEnvelope, "Conditions[0]", "'Conditions[0]': the element is already at position 0."
        },
        {
            "a move in an array whose order the game does not read",
            t =>
            {
                t._npc.Keywords = [t._keyword.ToLink<IKeywordGetter>(), t._mod.Keywords.AddNew("Kw2").ToLink<IKeywordGetter>()];
                return t.SeedNpc();
            },
            MoveTo(1, Member("Keywords"), At(0)),
            RecordEditRefusal.InvalidEnvelope, "Keywords[0]", "'Keywords' is an array whose order the game does not read"
        },
        {
            "hex of another length",
            t => t._fixture.Seed(new MaterialObject(t._mod) { EditorID = "Mato", DNAMs = [new MemorySlice<byte>([0x01, 0x02, 0x03])] }, "mato"),
            SetAt(Json("\"0x0102\""), Member("DNAMs"), At(0)),
            RecordEditRefusal.HexLengthMismatch, "DNAMs[0]", "holds 3 bytes; a value of 2 bytes"
        },
        {
            "a value the codec cannot hold",
            t => t._fixture.Seed(new MiscItem(t._mod) { EditorID = "Misc", ComponentDisplayIndices = [1] }, "misc"),
            SetAt(Json("[3, 4096]"), Member("ComponentDisplayIndices")),
            RecordEditRefusal.CodecRejected, "ComponentDisplayIndices", "'ComponentDisplayIndices': the codec rejected the document — "
        },
        {
            "a union value naming no leaf", t => t.SeedNpc(), SetAt(Json("""{"Level": 20}"""), Member("Level")),
            RecordEditRefusal.DiscriminatorInvalid, "Level", "MutagenObjectType"
        },
        {
            "an alpha in a color holding none", t => t._fixture.Seed(t._mod.Weather.AddNew("Wt"), "wthr"),
            SetAt(Json("\"#7F102030\""), Member("LightningColor")),
            RecordEditRefusal.AlphaNotHeld, "LightningColor", "'LightningColor' holds no alpha"
        },
        {
            "a member the codec drops", t => t.SeedNpc(), SetAt(Json("""{"Thin": 0.5, "Bogus": 1}"""), Member("Weight")),
            RecordEditRefusal.CodecDroppedValue, "Weight.Bogus", "'Weight.Bogus' was not kept by the codec"
        },
        {
            "a member past its owner's set break",
            t =>
            {
                t._quest.VirtualMachineAdapter = new QuestAdapter { Versioning = QuestAdapter.VersioningBreaks.Break0 };
                return t._fixture.Seed(t._quest, "qust");
            },
            SetAt(Json("\"QuestFragments\""), Member("VirtualMachineAdapter"), Member("Script"), Member("Name")),
            RecordEditRefusal.CodecDroppedValue, "VirtualMachineAdapter.Script",
            "'VirtualMachineAdapter.Script' lies past its owner's Versioning.Break0, which is set, so the record does not hold it and nothing was written."
        },
    };

    [Theory]
    [MemberData(nameof(Refusals))]
    public void AWriteTheRulesOfAnEditRefuse_IsRefusedSayingWhy_AndChangesNothing(
        string _, Func<RulesOfAnEditTests, string> seed, RecordEditEnvelope envelope, RecordEditRefusal refusal, string path, string why)
    {
        var formKey = seed(this);
        var before = _fixture.Document(formKey);

        var (result, after) = _fixture.Apply(formKey, envelope);

        Assert.Equal((refusal, path), (result.Refusal, result.Path));
        Assert.Contains(why, result.Message, StringComparison.Ordinal);
        Assert.Null(after);
        Assert.Equal(before, _fixture.Document(formKey));
    }

    [Fact]
    public void PartialFormRecord_RefusesItsOwnFields_ButNotItsFlagsOrItsEditorId()
    {
        var cell = new Cell(_mod) { EditorID = "C", WaterHeight = 5f, MajorRecordFlagsRaw = PartialFormFlag.Bit };
        var formKey = _fixture.Seed(cell, "cell");
        var before = _fixture.Document(formKey);

        var (result, after) = _fixture.Apply(formKey, SetAt(Json("9.0"), Member("WaterHeight")));
        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.PartialFormFieldReadOnly, result.Refusal);
        Assert.Null(after);
        Assert.Equal(before, _fixture.Document(formKey));

        Assert.True(_fixture.Apply(formKey, SetAt(Json("\"Renamed\""), Member("EditorID"))).Result.Applied);
        Assert.True(_fixture.Apply(formKey, SetAt(Json("0"), Member("MajorRecordFlagsRaw"))).Result.Applied);
    }

    [Fact]
    public void ATemplatedField_IsRefusedNamingItsFlag_WhileAnOwnFieldAndTheFlagStillEdit()
    {
        var template = _mod.Npcs.AddNew("Template");
        var npc = new Npc(_mod)
        {
            EditorID = "Copy",
            HeightMax = 1f,
            UseTemplateActors = Npc.TemplateActorType.Traits,
        };
        npc.DefaultTemplate.SetTo(template.FormKey);
        var formKey = _fixture.Seed(npc, "npc_");
        var before = _fixture.Document(formKey);

        var (result, after) = _fixture.Apply(formKey, SetAt(Json("2.0"), Member("HeightMax")));

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.TemplatedFieldReadOnly, result.Refusal);
        Assert.Contains("HeightMax", result.Message);
        Assert.Contains("Traits", result.Message);
        Assert.Null(after);
        Assert.Equal(before, _fixture.Document(formKey));

        Assert.True(_fixture.Apply(formKey, SetAt(Json("\"Renamed\""), Member("EditorID"))).Result.Applied);
        Assert.True(_fixture.Apply(formKey, SetAt(Json("null"), Member("UseTemplateActors"))).Result.Applied);
        Assert.True(_fixture.Apply(formKey, SetAt(Json("2.0"), Member("HeightMax"))).Result.Applied);
    }

    [Fact]
    public void AChildOfAPartialFormCell_IsEdited()
    {
        var cell = new Cell(_mod) { EditorID = "C", MajorRecordFlagsRaw = PartialFormFlag.Bit };
        var placed = new PlacedObject(_mod) { EditorID = "Ref", Scale = 1f };
        cell.Temporary.Add(placed);
        _fixture.Seed(cell, "cell");

        var (result, _) = _fixture.Apply(placed.FormKey.ToString(), SetAt(Json("2.5"), Member("Scale")));

        Assert.True(result.Applied, result.Message);
    }
}

public sealed class EditFieldRefusalTests : IDisposable
{
    private readonly SourceEditFixture _mod = SourceEditFixture.CompiledPlugin();

    public void Dispose() => _mod.Dispose();

    [Fact]
    public void EditField_WithAnUnknownFieldName_RefusesAsFieldNotFound_AndChangesNoRecord()
    {
        var before = SourceModTree.Records(_mod.ModFolder, _mod.Plugin);

        var result = _mod.EditHandler.Set(_mod.Plugin, _mod.Npc.ToString(), "NoSuchField", Json("1"));

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.FieldNotFound, result.Refusal);
        Assert.Equal(before, SourceModTree.Records(_mod.ModFolder, _mod.Plugin));
    }

    [Fact]
    public void EditField_OfADocumentTheCodecCannotRead_RefusesWithTheCodecsOwnMessage()
    {
        var corrupted = Corrupt("\"MajorRecordFlagsRaw\": \"notanumber\",\n  \"EditorID\"");

        var result = _mod.EditHandler.Set(_mod.Plugin, _mod.Npc.ToString(), "HeightMax", Json("0.75"));

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.RecordParseFailed, result.Refusal);
        Assert.Contains(
            "Unable to cast object of type 'System.String' to type 'System.Int64'",
            result.Message, StringComparison.Ordinal);
        Assert.Equal(corrupted, _mod.Document(_mod.Npc.ToString()).Require().Body);
    }

    [Fact]
    public void EditField_OfADocumentWithADuplicateMember_RefusesRatherThanThrowing()
    {
        var corrupted = Corrupt("\"EditorID\": \"Twice\",\n  \"EditorID\"");

        var result = _mod.EditHandler.Set(_mod.Plugin, _mod.Npc.ToString(), "HeightMax", Json("0.75"));

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.RecordParseFailed, result.Refusal);
        Assert.Equal(corrupted, _mod.Document(_mod.Npc.ToString()).Require().Body);
    }

    private string Corrupt(string replacingEditorIdMember)
    {
        var corrupted = _mod.Document(_mod.Npc.ToString()).Require().Body
            .Replace("\"EditorID\"", replacingEditorIdMember, StringComparison.Ordinal);
        _mod.Overwrite(_mod.NpcIdentity, corrupted);
        return corrupted;
    }

    [Fact]
    public void EditField_OfADocumentThatIsNotJson_RefusesAsParseFailed_NamingTheJsonError_AndLeavesTheUnreadableRecordAsItWas()
    {
        const string garbage = "this is not a document";
        _mod.Overwrite(_mod.NpcIdentity, garbage);
        var unreadableBefore = Unreadable();

        var (result, _) = _mod.EditChangesHandler.Changes(
            _mod.Plugin, _mod.Npc.ToString(), Envelopes.SetAt(Json("0.75"), Envelopes.Member("HeightMax")), CancellationToken.None);

        Assert.False(result.Applied);
        Assert.Equal(RecordEditRefusal.RecordParseFailed, result.Refusal);
        Assert.Contains($"'{garbage}' is an invalid JSON literal", result.Message, StringComparison.Ordinal);
        Assert.Equal(unreadableBefore, Unreadable());
    }

    private string Unreadable() =>
        Assert.IsType<SourceFailure.Unreadable>(_mod.Repository.Require().RecordByFormKey(_mod.Plugin, _mod.Npc.ToString()).Stopped()).Reason;
}

public sealed class RecordRemovedMidEditTests : IDisposable
{
    private static readonly FormKey Npc = new(Fallout4Esm, 0x800);

    private readonly LoadOrderOfPlugins _plugins = new();
    private readonly Fallout4Mod _edited;

    public RecordRemovedMidEditTests()
    {
        var master = Plugin("Fallout4.esm", mod => mod.Npcs.Add(new Npc(Npc, Fallout4Release.Fallout4) { EditorID = "Guy" }));
        _edited = Plugin("Override.esp", mod => mod.Npcs.Add(new Npc(Npc, Fallout4Release.Fallout4) { MajorRecordFlagsRaw = Deleted }));
        _plugins.Load((master, false), (_edited, true));
    }

    public void Dispose() => _plugins.Dispose();

    private sealed class RemovingTheDocumentOnReadingACopyToItsLeft(string document, string modFolder)
        : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        internal IReadOnlyList<string> TreeAsRemoved { get; private set; } = [];

        public override Answer<IPluginRecords, PluginFailure> OpenRecordLookup(
            RegisteredPlugin plugin, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas,
            IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles)
        {
            File.Delete(document);
            TreeAsRemoved = TreeSnapshot.Of(modFolder);
            return base.OpenRecordLookup(plugin, loadOrder, schemas, pluginSourceStyles);
        }
    }

    [Fact]
    public void AnUndeleteWhoseDocumentIsRemovedAfterItIsRead_IsRefusedAsSourceUnitNotFound_AndAnswersNoChanges()
    {
        var edited = Address(_edited);
        var modFolder = _plugins.FolderOf(_edited);
        var remover = new RemovingTheDocumentOnReadingACopyToItsLeft(
            TreeTampering.FileOf(modFolder, edited, new RecordIdentity(Npc.ToString(), "npc_", null)), modFolder);
        var handler = new TestEditor(TestEditService.Over(_plugins.Holder, adapter: remover).GetRequiredService<EditRecordChangesHandler>());

        var result = handler.Set(edited, Npc.ToString(), "MajorRecordFlagsRaw", JsonDocument.Parse("0").RootElement);

        Assert.Equal(RecordEditRefusal.SourceUnitNotFound, result.Refusal);
        Assert.Contains(Npc.ToString(), result.Message, StringComparison.Ordinal);
        Assert.EndsWith("It was moved or removed outside Modbench. Check the Source Control panel.", result.Message, StringComparison.Ordinal);
        Assert.Equal(1, Regex.Count(result.Message, "outside Modbench"));
        Assert.NotEmpty(remover.TreeAsRemoved);
        Assert.Equal(remover.TreeAsRemoved, TreeSnapshot.Of(modFolder));
    }
}

public sealed class SameNamedPluginEditTests : IDisposable
{
    private readonly SameNamedTargetFixture _fx = new();

    public void Dispose() => _fx.Dispose();

    [Fact]
    public void EditingTheFormId_OfTheCopyModOrderResolvesTo_CarriesAnotherPlugin_AndLeavesTheOtherCopyOfItsFileNameAsItWas()
    {
        var losingBefore = SourceModTree.Records(_fx.ModFolderOf(_fx.Losing), _fx.Losing);

        var result = _fx.EditHandler.SetFormId(_fx.Winning, _fx.Race.ToString(), "000F00:Base.esm");

        Assert.True(result.Applied, result.Message);
        Assert.Contains("000F00:Base.esm", _fx.DocumentCarrying(_fx.Referencer, SameNamedTargetFixture.ReferencerNpcEditorId).Body, StringComparison.Ordinal);
        Assert.Equal(losingBefore, SourceModTree.Records(_fx.ModFolderOf(_fx.Losing), _fx.Losing));
    }

    [Fact]
    public void EditingTheFormId_OfACopyModOrderDoesNotResolveTo_CarriesOnlyItsOwnSource()
    {
        var winningBefore = SourceModTree.Records(_fx.ModFolderOf(_fx.Winning), _fx.Winning);
        var referencerBefore = SourceModTree.Records(_fx.ModFolderOf(_fx.Referencer), _fx.Referencer);

        var result = _fx.EditHandler.SetFormId(_fx.Losing, _fx.Race.ToString(), "000F00:Base.esm");

        Assert.True(result.Applied, result.Message);
        Assert.Contains("000F00:Base.esm", _fx.DocumentCarrying(_fx.Losing, SameNamedTargetFixture.BaseNpcEditorId).Body, StringComparison.Ordinal);
        Assert.Equal(winningBefore, SourceModTree.Records(_fx.ModFolderOf(_fx.Winning), _fx.Winning));
        Assert.Equal(referencerBefore, SourceModTree.Records(_fx.ModFolderOf(_fx.Referencer), _fx.Referencer));
    }
}

public sealed class SkyrimTemplatedFieldEditTests() : TestInstance(GameRelease.SkyrimSE)
{
    [Fact]
    public void AWriteThatChangesATemplatedBit_ThroughItsMemberOrItsStruct_IsRefusedNamingTheBit()
    {
        var mod = new Skyrim.SkyrimMod(ModKey.FromFileName("Templated.esp"), Skyrim.SkyrimRelease.SkyrimSE);
        var template = mod.Npcs.AddNew("Template");
        var copy = mod.Npcs.AddNew("Copy");
        copy.Configuration.TemplateFlags = Skyrim.NpcConfiguration.TemplateFlag.BaseData;
        copy.Configuration.Flags = Skyrim.NpcConfiguration.Flag.Essential;
        copy.Template.SetTo(template.FormKey);
        var plugin = Add(mod, "TemplatedMod");
        var configuration = JsonNode.Parse(Document.Parse(RecordTextCodec.SerializeToText(copy, GameRelease.SkyrimSE)).DocumentAt("Configuration").Require().Text).Require();
        configuration["Flags"] = new JsonArray();

        var throughMember = EditHandler.Edit(plugin, copy.FormKey.ToString(), SetAt(Json("[]"), Member("Configuration"), Member("Flags")));
        var throughStruct = EditHandler.Edit(plugin, copy.FormKey.ToString(), SetAt(Json(configuration.ToJsonString()), Member("Configuration")));

        Assert.All([throughMember, throughStruct], result =>
        {
            Assert.Equal(RecordEditRefusal.TemplatedFieldReadOnly, result.Refusal);
            Assert.Contains("Configuration.Flags.Essential", result.Message);
        });
    }
}

public sealed class TranslatedTextEditTests : IDisposable
{
    private readonly DocumentEditFixture _fixture = new(Language.French);

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public async Task AnEditToText_InALocalizedPlugin_IsItsTextInTheStringsLanguage()
    {
        _fixture.Localize();
        var formKey = _fixture.Seed(new Weapon(DocumentEditFixture.KeyOf(0x800), Fallout4Release.Fallout4) { EditorID = "Gun", Name = "10mm" }, "weap");

        var outcome = (await _fixture.ScriptEditHandler.Edit(_fixture.Plugin, formKey, Spelled("set", "Name", "\"Pistolet\""), CancellationToken.None)).AsResult();

        Assert.True(outcome.Applied, outcome.Message);
        var french = JsonNode.Parse(_fixture.Document(formKey)).Require()["Name"].Require()["Values"].Require().AsArray()
            .Single(entry => entry.Require()["Language"].Require().GetValue<string>() == "French");

        Assert.Equal("Pistolet", french.Require()["String"].Require().GetValue<string>());
    }
}

public sealed class EditGatesOverAFakeSourceTests : PluginOverAFakeSource
{
    private static readonly string Npc = $"000800:{Plugin.Name}";

    private static SourceDocument NpcDocument() =>
        new(Npc, "npc_", "FixtureNpc",
            RecordMint.BareDocument(SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4)["npc_"], GameRelease.Fallout4, Npc, "FixtureNpc"));

    private static (RecordEditResult Outcome, EditRecordChanges? Changes) SetHeight(IServiceProvider services, string formKey) =>
        services.GetRequiredService<EditRecordChangesHandler>()
            .Changes(Plugin, formKey, SetAt(JsonDocument.Parse("0.75").RootElement, Member("HeightMax")), CancellationToken.None).Seen();

    [Fact]
    public void EditingAFormKeyNoDocumentHolds_OnANonCompiledPlugin_RefusesAsNonCompiledPlugin_OfferingVersionInGitNotAPatch()
    {
        var result = SetHeight(Over(new FakeSourceAdapter()), $"ABCDEF:{Plugin.Name}").Outcome;

        Assert.Equal(RecordEditRefusal.PluginNotBuiltPlugin, result.Refusal);
        Assert.Contains("version in git on its mod", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("patch", result.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void EditingAPlugin_WhoseSourceIsUnreadable_IsRefused_PointingAtWhyItDoesNotRead()
    {
        var source = new FakeSourceAdapter().WithUnreadableSourceMod(ModFolder);

        var result = SetHeight(Over(source), Npc).Outcome;

        Assert.Equal(RecordEditRefusal.PluginSourceUnreadable, result.Refusal);
        Assert.EndsWith("plugin source is unreadable, so it is read-only until it reads. The Problems panel says why.", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void EditingAFormKeyNoDocumentOfACompiledPlugin_IsRefusedAsRecordNotFound()
    {
        var source = new FakeSourceAdapter().WithSourceMod(ModFolder, NpcDocument());

        var result = SetHeight(Over(source), $"000900:{Plugin.Name}").Outcome;

        Assert.Equal(RecordEditRefusal.RecordNotFound, result.Refusal);
        Assert.Contains($"000900:{Plugin.Name}", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void EditingAField_AnswersTheDocumentRewritten_UnderTheModFolder()
    {
        var source = new FakeSourceAdapter().WithSourceMod(ModFolder, NpcDocument());

        var answered = SetHeight(Over(source), Npc);

        Assert.True(answered.Outcome.Applied, answered.Outcome.Message);
        var written = Assert.Single(answered.Changes.Require().Documents);
        Assert.StartsWith(ModFolder, written.Path, StringComparison.Ordinal);
        Assert.Contains("0.75", written.Text, StringComparison.Ordinal);
    }
}

file static class RawRecordFlags
{
    internal const int Bit9 = 0x0200, Deleted = 0x0020, Persistent = 0x0400, InitiallyDisabled = 0x0800, PartialForm = 0x4000, OffLimits = 0x20000, Compressed = 0x40000;
}

public sealed class EditOfAPluginNoBuildHasMadeTests : IDisposable
{
    private readonly PluginNoBuildHasMade _unbuilt = new();
    private readonly TestEditor _editor;

    public EditOfAPluginNoBuildHasMadeTests() => _editor = new TestEditor(_unbuilt.Service.GetRequiredService<EditRecordChangesHandler>());

    public void Dispose() => _unbuilt.Dispose();

    [Fact]
    public void AnEditOfItsRecord_WritesItsPluginSource()
    {
        var result = _editor.Edit(_unbuilt.Plugin, _unbuilt.Race.ToString(), SetAt(Json("\"Renamed\""), Member("EditorID")));

        Assert.True(result.Applied, result.Message);
        Assert.Contains("\"Renamed\"", SourceModTree.Body(_unbuilt.Folder, _unbuilt.Plugin, _unbuilt.Race.ToString()), StringComparison.Ordinal);
    }

    [Fact]
    public void AFormIdChangeOfItsRecord_CarriesTheLinksItsOtherRecordsHold()
    {
        var result = _editor.SetFormId(_unbuilt.Plugin, _unbuilt.Race.ToString(), "000F00:Unbuilt.esp");

        Assert.True(result.Applied, result.Message);
        Assert.Contains("\"Race\": \"000F00:Unbuilt.esp\"", SourceModTree.DocumentCarrying(_unbuilt.Folder, _unbuilt.Plugin, "UnbuiltNpc").Body, StringComparison.Ordinal);
    }
}

public sealed class EditOverAMasterWhoseMasterNoBuildHasMadeTests
{
    [Fact]
    public async Task ClearingDeleted_TakesTheRestFromThatMaster_ReadByTheStyleItsMastersPluginSourceDeclares()
    {
        using var instance = new ScratchDirectory("medit-master-unbuilt-edit-");
        var data = Directory.CreateDirectory(Path.Combine(instance.Path, "Data")).FullName;
        var editedMod = Directory.CreateDirectory(Path.Combine(instance.Path, "mods", "EditedMod")).FullName;
        var (masterPath, childPath) = LightMasterAndChild.Write(data);
        var plugin = new Starfield.StarfieldMod(ModKey.FromFileName("Edited.esp"), Starfield.StarfieldRelease.Starfield);
        plugin.Weapons.Add(new Starfield.Weapon(LightMasterAndChild.Weapon, Starfield.StarfieldRelease.Starfield) { MajorRecordFlagsRaw = Deleted });
        plugin.Weapons.Add(new Starfield.Weapon(new FormKey(LightMasterAndChild.Child, 0x950), Starfield.StarfieldRelease.Starfield) { EditorID = "Link" });
        var editedPath = Path.Combine(editedMod, plugin.ModKey.FileName);
        ((IModGetter)plugin).WriteToBinary(editedPath, new BinaryWriteParameters
        {
            MasterFlagsLookup = new Cache<IModMasterStyledGetter, ModKey>(mod => mod.ModKey)
            {
                LightMasterAndChild.MasterMod(), new Starfield.StarfieldMod(LightMasterAndChild.Child, Starfield.StarfieldRelease.Starfield),
            },
        });
        var child = new LoadOrderEntry(LightMasterAndChild.Child.FileName, childPath, PluginOrigin.DataDirectory, 1, Enabled: true, Winning: true);
        var edited = new LoadOrderEntry(plugin.ModKey.FileName, editedPath, "EditedMod", 2, Enabled: true, Winning: true);
        Assert.Empty((await VersionInGitEveryPluginOf.ModAsync(
            SnapshotPlugins.Snapshot(data, instance.Path, GameRelease.Starfield,
                [new LoadOrderEntry(LightMasterAndChild.Master.FileName, masterPath, PluginOrigin.DataDirectory, 0, Enabled: true, Winning: true), child, edited]),
            "EditedMod")).RefusalMessages());
        File.Delete(masterPath);
        var (source, _, index) = LightMasterNoBuildHasMade.In(instance.Path);
        var holder = new LoadOrderHolder();
        holder.Apply(SnapshotPlugins.Snapshot(data, instance.Path, GameRelease.Starfield, [child, edited], modSources: [source]));
        var editor = new TestEditor(TestEditService.Over(holder, index: index.Queries).GetRequiredService<EditRecordChangesHandler>());

        var result = editor.Edit(edited.Key, LightMasterAndChild.Weapon.ToString(), SetAt(Json("0"), Member("MajorRecordFlagsRaw")));

        Assert.True(result.Applied, result.Message);
        Assert.Contains("\"LightWeaponOverride\"", SourceModTree.Body(editedMod, edited.Key, LightMasterAndChild.Weapon.ToString()), StringComparison.Ordinal);
    }
}

file static class ExteriorCells
{
    internal const float CellWidth = 4096f;
}
