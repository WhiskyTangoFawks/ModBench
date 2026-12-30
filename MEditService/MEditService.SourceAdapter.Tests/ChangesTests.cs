using System.Text.Json;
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

public sealed class BlockLevelNameParityTests
{
    private const GameRelease Release = GameRelease.Fallout4;
    private const string Plugin = "Destination.esp";
    private const string WorldspaceFormKey = "000801:Source.esm";
    private const string CellFormKey = "000802:Source.esm";
    private const short BlockX = 0;
    private const short BlockY = -1;
    private const short SubX = 1;
    private const short SubY = -2;
    private const string GridOfThatSubBlock = "9, -9";

    [Fact]
    public async Task TheDirectoriesTheWholeModSerializerWrites_AreNamedAsAPutPlacesThem()
    {
        using var scratch = new ScratchDirectory("medit-block-name-parity-");
        await Fallout4WholeMod.Serialize(OneExteriorCell(), scratch);

        var writtenWorldspace = Directory.EnumerateDirectories(Path.Combine(scratch, "Worldspaces")).Single();
        var writtenBlock = Directory.EnumerateDirectories(writtenWorldspace).Single();
        var writtenSubBlock = Directory.EnumerateDirectories(writtenBlock).Single();
        var writtenCell = Directory.EnumerateDirectories(writtenSubBlock).Single();

        var placedWorldspace = WorldspaceDirectoryAPutOfOneExteriorCellLeaves(scratch);
        var placedBlock = Directory.EnumerateDirectories(placedWorldspace).Single();
        var placedSubBlock = Directory.EnumerateDirectories(placedBlock).Single();
        var placedCell = Directory.EnumerateDirectories(placedSubBlock).Single();

        Assert.Equal(Path.GetFileName(writtenWorldspace), Path.GetFileName(placedWorldspace));
        Assert.Equal(Path.GetFileName(writtenBlock), Path.GetFileName(placedBlock));
        Assert.Equal(Path.GetFileName(writtenSubBlock), Path.GetFileName(placedSubBlock));
        Assert.Equal(Path.GetFileName(writtenCell), Path.GetFileName(placedCell));
    }

    private static string WorldspaceDirectoryAPutOfOneExteriorCellLeaves(string scratch)
    {
        var modFolder = Directory.CreateDirectory(Path.Combine(scratch, "put")).FullName;
        var key = new PluginAddress(Plugin, TestMod.Name);
        var repository = TestAdapters.Source().OverFolder(TestMod.In(modFolder), Release);

        repository.Put(key, new SourceDocument(WorldspaceFormKey, "wrld", null, Body(WorldspaceFormKey))).Wrote();
        repository.PutInWorldspace(
            key,
            new SourceDocument(CellFormKey, "cell", null, GridBody(CellFormKey)),
            WorldspaceFormKey);

        return Directory
            .EnumerateDirectories(Path.Combine(PluginSourceRoot.In(modFolder, Plugin), "Worldspaces"))
            .Single();
    }

    private static string Body(string formKey) => $"{{\n  \"FormKey\": \"{formKey}\"\n}}";

    private static string GridBody(string formKey) =>
        $"{{\n  \"FormKey\": \"{formKey}\",\n  \"Grid\": {{\n    \"Point\": \"{GridOfThatSubBlock}\"\n  }}\n}}";

    private static Fallout4Mod OneExteriorCell()
    {
        var subBlock = new WorldspaceSubBlock { BlockNumberX = SubX, BlockNumberY = SubY };
        subBlock.Items.Add(new Cell(FormKey.Factory(CellFormKey), Fallout4Release.Fallout4));

        var block = new WorldspaceBlock { BlockNumberX = BlockX, BlockNumberY = BlockY };
        block.Items.Add(subBlock);

        var worldspace = new Worldspace(FormKey.Factory(WorldspaceFormKey), Fallout4Release.Fallout4);
        worldspace.SubCells.Add(block);

        var mod = new Fallout4Mod(ModKey.FromFileName(Plugin), Fallout4Release.Fallout4);
        mod.Worldspaces.Add(worldspace);
        return mod;
    }
}

public sealed class EmbeddedChildChangesTheCodecReadsTests : CellOwningEmbeddedChildren
{
    [Fact]
    public void PuttingAnEmbeddedChild_KeepsAMemberOfTheOwnerTheCodecWouldDrop()
    {
        HandEditDroppedMemberBeside(CellPath, "\"WaterHeight\"");

        PutRenamedPersistentRef();

        var cellText = File.ReadAllText(FullPath(CellPath));
        Assert.Contains(DroppedByTheCodec, cellText, StringComparison.Ordinal);
        Assert.Contains("\"RenamedRef\"", cellText, StringComparison.Ordinal);
        Assert.Contains("\"TempRef\"", cellText, StringComparison.Ordinal);
    }

    [Fact]
    public void PuttingAnEmbeddedChild_SpellsItInlineSoTheCodecStillReadsTheOwner()
    {
        PutRenamedPersistentRef();

        var owner = OwnerAsTheCodecReadsIt();

        Assert.Equal(["RenamedRef"], EditorIdsIn(owner, "Persistent"));
    }

    private JsonElement OwnerAsTheCodecReadsIt()
    {
        using var owner = JsonDocument.Parse(RecordTextCodec.RoundTrip(File.ReadAllText(FullPath(CellPath)), Release, "cell"));
        return owner.RootElement.Clone();
    }

    private static string[] EditorIdsIn(JsonElement owner, string slot) =>
        owner.TryGetProperty(slot, out var held)
            ? [.. held.EnumerateArray().Select(placed => placed.GetProperty("EditorID").GetString()
                ?? throw new InvalidOperationException("Expected a placed ref to carry its EditorID."))]
            : [];

    private void PutRenamedPersistentRef()
    {
        var renamed = new PlacedObject(_persistentRef.FormKey, Fallout4Release.Fallout4)
        {
            EditorID = "RenamedRef",
            Position = new P3Float(9f, 9f, 9f),
            Scale = 7f,
        };

        Repository.Put(
            Plugin,
            new SourceDocument(
                _persistentRef.FormKey.ToString(), "refr", "RenamedRef",
                System.Text.Encoding.UTF8.GetString(Serialize(renamed)))).Wrote();
    }

    [Fact]
    public void RemovingTheOnlyChildOfAListSlot_TakesTheSlotWithIt()
    {
        Repository.Remove(Plugin, Identity(_persistentRef, "refr")).Wrote();

        var cellText = File.ReadAllText(FullPath(CellPath));
        Assert.DoesNotContain("\"Persistent\"", cellText, StringComparison.Ordinal);
        Assert.DoesNotContain("\"PersistRef\"", cellText, StringComparison.Ordinal);
        Assert.Contains("\"TempRef\"", cellText, StringComparison.Ordinal);
        Assert.Contains("\"WaterHeight\": 100.0", cellText, StringComparison.Ordinal);
    }

    [Fact]
    public void RemovingAChildInASingleValueSlot_TakesTheSlotWithIt()
    {
        Repository.Remove(Plugin, Identity(_landscape, "land")).Wrote();

        var cellText = File.ReadAllText(FullPath(CellPath));
        Assert.DoesNotContain("\"Landscape\"", cellText, StringComparison.Ordinal);
        Assert.Contains("\"PersistRef\"", cellText, StringComparison.Ordinal);
    }

    [Fact]
    public void RemovingAnEmbeddedChild_LeavesTheOwnerReadableByTheCodec()
    {
        Repository.Remove(Plugin, Identity(_persistentRef, "refr")).Wrote();

        var owner = OwnerAsTheCodecReadsIt();

        Assert.Empty(EditorIdsIn(owner, "Persistent"));
        Assert.Equal(["TempRef", "TempRef2"], EditorIdsIn(owner, "Temporary"));
        Assert.Equal("CellLandscape", owner.GetProperty("Landscape").GetProperty("EditorID").GetString());
    }

    [Fact]
    public void RemovingAnEmbeddedChild_KeepsAMemberOfTheOwnerTheCodecWouldDrop()
    {
        HandEditDroppedMemberBeside(CellPath, "\"WaterHeight\"");

        Repository.Remove(Plugin, Identity(_persistentRef, "refr")).Wrote();

        Assert.Contains(DroppedByTheCodec, File.ReadAllText(FullPath(CellPath)), StringComparison.Ordinal);
    }

    [Fact]
    public void RemovingTheFirstChildOfAListSlot_LeavesTheOwnerSpelledAsTheCodecWould()
    {
        Repository.Remove(Plugin, Identity(_temporaryRef, "refr")).Wrote();

        AssertTheCompileGateWouldNotRespell(CellPath, "cell");
    }

    [Fact]
    public void PuttingAnEmbeddedChild_LeavesTheOwnerSpelledAsTheCodecWould()
    {
        PutRenamedPersistentRef();

        AssertTheCompileGateWouldNotRespell(CellPath, "cell");
    }

    [Fact]
    public void PuttingAnEmbeddedChild_AnswersEvenWhereTheCodecCannotReadASiblingChild()
    {
        var unreadable = File.ReadAllText(FullPath(CellPath))
            .Replace("\"PlacedObject\"", "\"NoSuchPlacedType\"", StringComparison.Ordinal);
        File.WriteAllText(FullPath(CellPath), unreadable);

        PutRenamedPersistentRef();

        var cellText = File.ReadAllText(FullPath(CellPath));
        Assert.Contains("\"RenamedRef\"", cellText, StringComparison.Ordinal);
        Assert.Contains("\"NoSuchPlacedType\"", cellText, StringComparison.Ordinal);
        Assert.Contains("\"TempRef\"", cellText, StringComparison.Ordinal);
    }

    private void AssertTheCompileGateWouldNotRespell(string relativePath, string recordType)
    {
        var text = File.ReadAllText(FullPath(relativePath));
        Assert.Equal(RecordTextCodec.RoundTrip(text, Release, recordType), text);
    }
}

public sealed class FlatRecordChangesTests : SourceModOfAFlatRecord
{
    [Fact, Kind(Kinds.Posix)]
    public async Task PuttingARecordNoDocumentHolds_ReadsNoOtherDocument()
    {
        Opened();
        var pipeWhoseOpenForReadingNeverReturnsUntilSomethingWritesToIt = Path.Combine(NpcGroupFolder, "Unnamed.json");
        MakeFifo(pipeWhoseOpenForReadingNeverReturnsUntilSomethingWritesToIt);

        var put = Task.Run(() => RequireOpened().Put(
            Plugin, new SourceDocument("000A00:Fixture.esp", "npc_", "Created", "{\"FormKey\": \"000A00:Fixture.esp\"}")));

        Assert.True(
            await FinishesUnblocked(put, pipeWhoseOpenForReadingNeverReturnsUntilSomethingWritesToIt),
            "Put opened another document to place a record no document holds.");
    }

    private static async Task<bool> FinishesUnblocked(Task put, string pipe)
    {
        try
        {
            await put.WaitAsync(TimeSpan.FromSeconds(10));
            return true;
        }
        catch (TimeoutException)
        {
            await UnblockEveryReaderByOpeningThePipeReadWriteAndClosingItToGiveEndOfFile(pipe, put);
            await put;
            return false;
        }
    }

    private static Task UnblockEveryReaderByOpeningThePipeReadWriteAndClosingItToGiveEndOfFile(string pipe, Task until) =>
        Waits.ReachedAsync(async () =>
        {
            await using (new FileStream(pipe, FileMode.Open, FileAccess.ReadWrite)) { }
            return until.IsCompleted;
        }, "every reader of the pipe unblocked");

    private static void MakeFifo(string path)
    {
        using var mkfifo = System.Diagnostics.Process.Start(
            new System.Diagnostics.ProcessStartInfo("mkfifo", [path]) { RedirectStandardError = true })
            ?? throw new InvalidOperationException($"Expected 'mkfifo {path}' to start a process.");
        mkfifo.WaitForExit();
        if (mkfifo.ExitCode != 0)
            throw new InvalidOperationException($"mkfifo {path} failed: {mkfifo.StandardError.ReadToEnd()}");
    }

    [Fact]
    public void PuttingARecordTheTreeAlreadyHolds_ReplacesItsText()
    {
        var repository = Opened();

        repository.Put(Plugin, new SourceDocument(NpcFormKey, "npc_", NpcEditorId, "{\"EditorID\": \"FixtureNpc\"}")).Wrote();

        Assert.Equal("{\"EditorID\": \"FixtureNpc\"}", repository.RecordOf(Plugin, Npc).Value()?.Body);
    }

    [Fact]
    public void RemovingARecordTheTreeHolds_DeletesItsFile_AndWritesNothing()
    {
        var repository = Opened();
        var file = Directory.EnumerateFiles(NpcGroupFolder).Single();

        var changes = repository.ChangesToRemove(Plugin, Npc).Value();

        Assert.Equal([Path.GetRelativePath(_modFolder, file)], changes.Deletions);
        Assert.Empty(changes.Moves);
        Assert.Empty(changes.Documents);
        Assert.True(File.Exists(file));
    }

    [Fact, Kind(Kinds.Posix)]
    public void RemovingAFlatRecordWhoseFileCannotBeRead_StillDeletesIt()
    {
        var repository = Opened();
        var file = Directory.EnumerateFiles(NpcGroupFolder).Single();
        FileModes.Set(file, "000");

        repository.Remove(Plugin, Npc).Wrote();

        Assert.Empty(Directory.EnumerateFiles(NpcGroupFolder));
    }

    [Theory]
    [InlineData("weap", "000900:Fixture.esp", "000900:Fixture.esp")]
    [InlineData("refr", "000901:Fixture.esp", "000901:Fixture.esp")]
    [InlineData(PluginHeader.RecordType, "header:Fixture.esp", "000000:Fixture.esp")]
    public void RemovingARecordNoDocumentHolds_IsNotCarried(string recordType, string formKey, string shown)
    {
        var repository = Opened();

        var refused = Assert.IsType<SourceFailure.NotCarried>(
            repository.Remove(Plugin, new RecordIdentity(formKey, recordType, "Absent")).Failed());

        Assert.StartsWith($"No document in Fixture.esp's tree holds {shown}, so there is none to remove.", refused.Reason, StringComparison.Ordinal);
    }

    private static string WithEditorId(string editorId) => NpcBody.Replace(NpcEditorId, editorId, StringComparison.Ordinal);

    private IEnumerable<string> NpcFileNames() =>
        Directory.EnumerateFiles(NpcGroupFolder).Select(Path.GetFileName).OfType<string>();

    private string RunGit(params string[] args) =>
        GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);

    [Theory]
    [InlineData("RenamedNpc")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    public void ANewEditorId_MovesTheFileToTheNameTheLayoutComputes_WholeInIt_WhereTheRecordIsStillFound(string editorId)
    {
        var repository = Opened();

        repository.Put(Plugin, new SourceDocument(NpcFormKey, "npc_", editorId, WithEditorId(editorId))).Wrote();

        Assert.Equal([$"{editorId} - 000800_{PluginName}.json"], NpcFileNames());
        Assert.Equal(WithEditorId(editorId), repository.RecordOf(Plugin, new RecordIdentity(NpcFormKey, "npc_", editorId)).Value()?.Body);
    }

    [Fact]
    public void AnEditorIdTooLongForAFileName_IsRefusedBeforeAnyWrite_NamingTheRecordAndWhy()
    {
        var repository = Opened();
        string[] before = [.. NpcFileNames()];
        var longId = new string('A', 300);

        var refused = repository.Put(Plugin, new SourceDocument(NpcFormKey, "npc_", longId, WithEditorId(longId))).Failed();

        Assert.Equal(
            $"{NpcFormKey} cannot be written: its EditorID {longId} makes a file name of 326 bytes, and a file name holds at most 255.",
            refused.Reason);
        Assert.Equal(before, NpcFileNames());
    }

    private const string CellKey = "000A00:Fixture.esp";

    private static readonly string CellBody = CellBodyNamed("Cell");

    private static string CellBodyNamed(string editorId) => $"{{\n  \"FormKey\": \"{CellKey}\",\n  \"EditorID\": \"{editorId}\"\n}}";

    [Fact]
    public void ANewEditorIdOnACell_MovesItsDirectory_AndKeepsItsBlockFolders()
    {
        var (repository, _, blockFolder) = AContainerPutInItsOwnDirectory();
        var renamed = Path.Combine(blockFolder, $"NewCell - 000A00_{PluginName}");

        repository.Put(Plugin, new SourceDocument(CellKey, "cell", "NewCell", CellBodyNamed("NewCell"))).Wrote();

        Assert.Equal([renamed], Directory.GetDirectories(blockFolder));
        Assert.Equal([PluginSourceRoot.ContainerDocument(renamed)], Directory.GetFiles(renamed));
        Assert.Equal(CellBodyNamed("NewCell"), File.ReadAllText(PluginSourceRoot.ContainerDocument(renamed)));
    }

    private (ISourceRepository Repository, string Directory, string BlockFolder) AContainerPutInItsOwnDirectory(
        string recordType = "cell", string groupFolder = "Cells")
    {
        PluginBaselines.InitWithNoRecords(_modFolder);
        var repository = RequireOpened();
        repository.Put(Plugin, new SourceDocument(CellKey, recordType, "Cell", CellBody)).Wrote();
        var directory = Directory.GetDirectories(Path.Combine(_modFolder, "plugin-source", PluginName, groupFolder), "Cell*", SearchOption.AllDirectories).Single();
        return (repository, directory, Path.GetDirectoryName(directory) ?? throw new InvalidOperationException(directory));
    }

    private static SourceFailure? PutTheContainer(ISourceRepository repository, string recordType = "cell") =>
        repository.Put(Plugin, new SourceDocument(CellKey, recordType, "Cell", CellBody));

    [Theory]
    [InlineData("cell", "Cells")]
    [InlineData("wrld", "Worldspaces")]
    public void AContainerDirectorySomethingElseRenamed_IsMovedByAPutToTheNameTheLayoutComputes(string recordType, string groupFolder)
    {
        var (repository, held, parent) = AContainerPutInItsOwnDirectory(recordType, groupFolder);
        Directory.Move(held, Path.Combine(parent, $"RenamedOutside - 000A00_{PluginName}"));

        PutTheContainer(repository, recordType).Wrote();

        Assert.Equal([Path.Combine(parent, $"Cell - 000A00_{PluginName}")], Directory.GetDirectories(parent));
    }

    [Theory]
    [InlineData("HandName.JSON")]
    [InlineData("RecordData.json")]
    public void ACellDocumentNamedOtherwiseInItsOwnDirectory_IsMovedByAPutToTheLeafName(string heldAs)
    {
        var (repository, directory, _) = AContainerPutInItsOwnDirectory();
        File.Move(PluginSourceRoot.ContainerDocument(directory), Path.Combine(directory, heldAs));

        PutTheContainer(repository).Wrote();

        Assert.Equal([PluginSourceRoot.ContainerDocument(directory)], Directory.GetFiles(directory));
    }

    [Fact]
    public void PuttingACellWhoseDirectoryHoldsTwoDocumentsAndNoneNamedForIt_IsRefusedAsAmbiguous()
    {
        var (repository, directory, _) = AContainerPutInItsOwnDirectory();
        File.Move(PluginSourceRoot.ContainerDocument(directory), Path.Combine(directory, "One.json"));
        File.WriteAllText(Path.Combine(directory, "Two.json"), CellBody);

        Assert.IsType<SourceFailure.Ambiguous>(PutTheContainer(repository).Failed());
    }

    [Fact]
    public void RewritingAFileTheGivenTextWasFoundCarryingUnderANameCarryingNoFormKey_MovesItToTheNameTheLayoutComputes()
    {
        var repository = Opened();
        var handName = Path.Combine(NpcGroupFolder, "HandName.json");
        var layoutName = Path.Combine(NpcGroupFolder, $"{NpcEditorId} - 000800_{PluginName}.json");
        File.Move(layoutName, handName);
        Assert.NotNull(repository.RecordFromText(Plugin, NpcFormKey, NpcBody).Value());

        var changes = repository.ChangesToRewrite(Plugin, new SourceDocument(NpcFormKey, "npc_", NpcEditorId, NpcBody)).Value();

        Assert.Equal([new SourceMove(Path.GetRelativePath(_modFolder, handName), Path.GetRelativePath(_modFolder, layoutName))], changes.Moves);
    }

    [Fact]
    public void PuttingAFileRenamedByHandWhileAnotherHoldsTheLayoutsName_IsRefusedAndLeavesBothFiles()
    {
        var repository = Opened();
        var atLayoutName = Path.Combine(NpcGroupFolder, $"{NpcEditorId} - 000800_{PluginName}.json");
        var renamed = Path.Combine(NpcGroupFolder, $"RenamedOutside - 000800_{PluginName}.json");
        File.Copy(atLayoutName, renamed);
        File.WriteAllText(atLayoutName, NpcBody.Replace("FixtureNpc", "Another", StringComparison.Ordinal));
        var before = (File.ReadAllText(atLayoutName), File.ReadAllText(renamed));

        Assert.IsType<SourceFailure.Ambiguous>(repository.Put(Plugin, new SourceDocument(NpcFormKey, "npc_", NpcEditorId, NpcBody)).Failed());

        Assert.Equal(before, (File.ReadAllText(atLayoutName), File.ReadAllText(renamed)));
    }

    [Theory]
    [InlineData(NpcFormKey, "npc_", NpcEditorId)]
    [InlineData("000900:Fixture.esp", "cell", "FreshCell")]
    public void RewritingARecordNoDocumentHolds_IsRefusedNamingIt(string formKey, string recordType, string editorId)
    {
        var repository = Opened();
        File.Delete(Path.Combine(NpcGroupFolder, $"{NpcEditorId} - 000800_{PluginName}.json"));

        var refusal = Assert.IsType<SourceFailure.NotCarried>(repository.ChangesToRewrite(
            Plugin, new SourceDocument(formKey, recordType, editorId, $"{{\n  \"FormKey\": \"{formKey}\"\n}}")).Stopped());

        Assert.Contains(formKey, refusal.Reason, StringComparison.Ordinal);
        Assert.EndsWith("It was moved or removed outside Modbench. Check the Source Control panel.", refusal.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void PuttingOverADocumentThatIsNotJson_IsRefusedWithAReason_AndLeavesTheFileAsItWas()
    {
        var repository = Opened();
        var file = Path.Combine(NpcGroupFolder, $"{NpcEditorId} - 000800_{PluginName}.json");
        File.WriteAllText(file, "this is not a document");

        var refusal = Assert.IsType<SourceFailure.Unreadable>(repository.Put(Plugin, new SourceDocument(NpcFormKey, "npc_", "RenamedNpc", WithEditorId("RenamedNpc"))).Failed());

        Assert.Contains("not a readable document", refusal.Reason, StringComparison.Ordinal);
        Assert.Equal("this is not a document", File.ReadAllText(file));
        Assert.Equal([Path.GetFileName(file)], NpcFileNames());
    }

    [Fact]
    public void AFileSomethingElseRenamed_IsMovedByAPutToTheNameTheLayoutComputes()
    {
        var repository = Opened();
        var renamed = Path.Combine(NpcGroupFolder, $"RenamedOutside - 000800_{PluginName}.json");
        File.Move(Path.Combine(NpcGroupFolder, $"{NpcEditorId} - 000800_{PluginName}.json"), renamed);

        repository.Put(Plugin, new SourceDocument(NpcFormKey, "npc_", NpcEditorId, NpcBody)).Wrote();

        Assert.Equal([$"{NpcEditorId} - 000800_{PluginName}.json"], NpcFileNames());
    }
}

public sealed class SourceRepositoryPlacementTests : IDisposable
{
    private const GameRelease Release = GameRelease.Fallout4;
    private const string Plugin = "Vendor.esp";
    private const string FormKey = "000800:Vendor.esp";

    private static readonly PluginAddress Key = new(Plugin, TestMod.Name);

    private readonly ScratchDirectory _modFolder = new("medit-placement-");

    public void Dispose() => _modFolder.Dispose();

    private ISourceRepository RepositoryOverATreeWithNoGit => TestAdapters.Source().OverFolder(TestMod.In(_modFolder), Release);

    private IReadOnlyList<string> TreeAfterPutting(string recordType, string? editorId, string formKey = FormKey)
    {
        RepositoryOverATreeWithNoGit
            .Put(Key, new SourceDocument(formKey, recordType, editorId, Body(formKey, editorId))).Wrote();

        return Documents();
    }

    private IReadOnlyList<string> Documents() =>
        Directory.EnumerateFiles(_modFolder, "*.json", SearchOption.AllDirectories)
            .Select(f => Path.GetRelativePath(_modFolder, f))
            .Order(StringComparer.Ordinal)
            .ToList();

    private static string SpelledOutPathUnder(params string[] segments) => Path.Combine(["plugin-source", Plugin, .. segments]);

    private static string Body(string formKey, string? editorId) =>
        editorId == null
            ? $"{{\n  \"FormKey\": \"{formKey}\"\n}}"
            : $"{{\n  \"FormKey\": \"{formKey}\",\n  \"EditorID\": \"{editorId}\"\n}}";

    public enum Placed
    {
        FlatRecord,
        Quest,
        DirectoryPerRecordContainer,
        RecordWithNoEditorId,
    }

    private static (string RecordType, string? EditorId, string Path) PlacementOf(Placed placed) =>
        placed switch
        {
            Placed.FlatRecord => ("npc_", "SomeNpc", SpelledOutPathUnder("Npcs", "SomeNpc - 000800_Vendor.esp.json")),
            Placed.Quest => ("Quest", "SomeQuest", PluginSourceRoot.ContainerDocument(SpelledOutPathUnder("Quests", "SomeQuest - 000800_Vendor.esp"))),
            Placed.DirectoryPerRecordContainer => (
                "wrld", "SomeWorld", PluginSourceRoot.ContainerDocument(SpelledOutPathUnder("Worldspaces", "SomeWorld - 000800_Vendor.esp"))),
            Placed.RecordWithNoEditorId => ("npc_", null, SpelledOutPathUnder("Npcs", "000800_Vendor.esp.json")),
            _ => throw new ArgumentOutOfRangeException(nameof(placed), placed, null),
        };

    [Theory]
    [InlineData(Placed.FlatRecord)]
    [InlineData(Placed.Quest)]
    [InlineData(Placed.DirectoryPerRecordContainer)]
    [InlineData(Placed.RecordWithNoEditorId)]
    public void ARecord_LandsInItsGroupFolder_NamedByItsEditorIdAndFormKey(Placed placed)
    {
        var (recordType, editorId, path) = PlacementOf(placed);

        Assert.Equal([path], TreeAfterPutting(recordType, editorId));
    }

    [Fact]
    public void AnInteriorCell_LandsInTheBlockAndSubBlockItsFormIdGives_MintingBothWithTheirNumbers()
    {
        Assert.Equal(
            [
                SpelledOutPathUnder("Cells", "8", "4", "GroupRecordData.json"),
                PluginSourceRoot.ContainerDocument(SpelledOutPathUnder("Cells", "8", "4", "SomeCell - 000800_Vendor.esp")),
                SpelledOutPathUnder("Cells", "8", "GroupRecordData.json"),
                SpelledOutPathUnder("Cells", "GroupRecordData.json"),
            ],
            TreeAfterPutting("cell", "SomeCell"));

        Assert.Contains("\"BlockNumber\": 8", Text(SpelledOutPathUnder("Cells", "8", "GroupRecordData.json")));
        Assert.Contains("\"BlockNumber\": 4", Text(SpelledOutPathUnder("Cells", "8", "4", "GroupRecordData.json")));
    }

    [Fact]
    public void AnInteriorCell_LandsInTheLevelsItsFormIdGives_NotInOnesTheTreeAlreadyHolds()
    {
        TreeAfterPutting("cell", "SomeCell");

        var tree = TreeAfterPutting("cell", "SameBlockCell", formKey: "000864:Vendor.esp");
        Assert.Contains(
            PluginSourceRoot.ContainerDocument(SpelledOutPathUnder("Cells", "8", "4", "SameBlockCell - 000864_Vendor.esp")), tree);

        tree = TreeAfterPutting("cell", "OtherCell", formKey: "000808:Vendor.esp");
        Assert.Contains(
            PluginSourceRoot.ContainerDocument(SpelledOutPathUnder("Cells", "6", "5", "OtherCell - 000808_Vendor.esp")), tree);
    }

    [Fact]
    public void AnInteriorCellInABlockTheTreeHolds_MintsOnlyItsMissingSubBlock()
    {
        TreeAfterPutting("cell", "SomeCell");
        var standing = Text(SpelledOutPathUnder("Cells", "8", "GroupRecordData.json"));

        var tree = TreeAfterPutting("cell", "OtherCell", formKey: "00080A:Vendor.esp");

        Assert.Contains(
            PluginSourceRoot.ContainerDocument(SpelledOutPathUnder("Cells", "8", "5", "OtherCell - 00080A_Vendor.esp")), tree);
        Assert.Contains("\"BlockNumber\": 5", Text(SpelledOutPathUnder("Cells", "8", "5", "GroupRecordData.json")));
        Assert.Equal(standing, Text(SpelledOutPathUnder("Cells", "8", "GroupRecordData.json")));
    }

    private const string WorldspaceFormKey = FormKey;
    private const string CellFormKey = "000801:Vendor.esp";

    private const string Somewhere = "9, -9";

    private IReadOnlyList<string> TreeAfterPuttingExteriorCell(
        string grid, string? editorId = "SomeCell", string formKey = CellFormKey)
    {
        RepositoryOverATreeWithNoGit.PutInWorldspace(
            Key, new SourceDocument(formKey, "cell", editorId, GridBody(formKey, editorId, grid)), WorldspaceFormKey);

        return Documents();
    }

    private static string GridBody(string formKey, string? editorId, string grid) =>
        $"{{\n  \"FormKey\": \"{formKey}\",\n  \"EditorID\": \"{editorId}\",\n  \"Grid\": {{\n    \"Point\": \"{grid}\"\n  }}\n}}";

    private string Text(string relativePath) => File.ReadAllText(Path.Combine(_modFolder, relativePath));

    [Fact]
    public void AnExteriorCell_LandsUnderTwoBlockLevelsInsideItsWorldspacesOwnDirectory()
    {
        TreeAfterPutting("wrld", "SomeWorld");
        var worldspace = SpelledOutPathUnder("Worldspaces", "SomeWorld - 000800_Vendor.esp");

        Assert.Equal(
            new[]
            {
                PluginSourceRoot.ContainerDocument(worldspace),
                Path.Combine(worldspace, "0, -1", "GroupRecordData.json"),
                Path.Combine(worldspace, "0, -1", "1, -2", "GroupRecordData.json"),
                PluginSourceRoot.ContainerDocument(Path.Combine(worldspace, "0, -1", "1, -2", "SomeCell - 000801_Vendor.esp")),
            }.Order(StringComparer.Ordinal),
            TreeAfterPuttingExteriorCell(Somewhere));
    }

    [Theory]
    [InlineData(GameRelease.Fallout4)]
    [InlineData(GameRelease.SkyrimSE)]
    [InlineData(GameRelease.Starfield)]
    public void AMintedExteriorBlockLevel_CarriesItsGroupType_AndTheNumbersTheGridPlacesItAt(GameRelease release)
    {
        var repository = TestAdapters.Source().OverFolder(TestMod.In(_modFolder), release);
        repository.Put(Key, new SourceDocument(WorldspaceFormKey, "wrld", "SomeWorld", Body(WorldspaceFormKey, "SomeWorld"))).Wrote();
        repository.PutInWorldspace(
            Key, new SourceDocument(CellFormKey, "cell", "SomeCell", GridBody(CellFormKey, "SomeCell", Somewhere)), WorldspaceFormKey);
        var worldspace = SpelledOutPathUnder("Worldspaces", "SomeWorld - 000800_Vendor.esp");

        Assert.Equal(
            "{\n  \"BlockNumberY\": -1,\n  \"GroupType\": \"ExteriorCellBlock\"\n}",
            Text(Path.Combine(worldspace, "0, -1", "GroupRecordData.json")));
        Assert.Equal(
            "{\n  \"BlockNumberY\": -2,\n  \"BlockNumberX\": 1,\n  \"GroupType\": \"ExteriorCellSubBlock\"\n}",
            Text(Path.Combine(worldspace, "0, -1", "1, -2", "GroupRecordData.json")));
    }

    [Fact]
    public void AnExteriorCellsBlockLevels_AreNamedFromItsGrid_ASubBlockEightCellsASideAndABlockFourSubBlocks()
    {
        TreeAfterPutting("wrld", "SomeWorld");

        Assert.Contains(
            PluginSourceRoot.ContainerDocument(SpelledOutPathUnder(
                "Worldspaces", "SomeWorld - 000800_Vendor.esp", "1, -1", "4, -3",
                "SomeCell - 000801_Vendor.esp")),
            TreeAfterPuttingExteriorCell("33, -20"));
    }

    [Fact]
    public void ABlockLevelTheTreeAlreadyHolds_KeepsItsOwnDocument()
    {
        TreeAfterPutting("wrld", "SomeWorld");
        var worldspace = SpelledOutPathUnder("Worldspaces", "SomeWorld - 000800_Vendor.esp");
        var standing = Path.Combine(worldspace, "0, -1", "GroupRecordData.json");
        const string HandWritten = "{\n  \"BlockNumberY\": -1,\n  \"Timestamp\": 7\n}";

        Directory.CreateDirectory(Path.Combine(_modFolder, worldspace, "0, -1"));
        File.WriteAllText(Path.Combine(_modFolder, standing), HandWritten);

        TreeAfterPuttingExteriorCell(Somewhere);

        Assert.Equal(HandWritten, Text(standing));
    }

    [Fact]
    public void ASecondExteriorCell_LandsInsideTheStandingWorldspace_AndLeavesItsOwnDocumentAlone()
    {
        TreeAfterPutting("wrld", "SomeWorld");
        var worldspace = SpelledOutPathUnder("Worldspaces", "SomeWorld - 000800_Vendor.esp");
        var before = Text(PluginSourceRoot.ContainerDocument(worldspace));

        TreeAfterPuttingExteriorCell(Somewhere);
        var tree = TreeAfterPuttingExteriorCell(Somewhere, "OtherCell", "000802:Vendor.esp");

        Assert.Equal(before, Text(PluginSourceRoot.ContainerDocument(worldspace)));
        Assert.Single(Directory.EnumerateDirectories(Path.Combine(_modFolder, SpelledOutPathUnder("Worldspaces"))));
        Assert.Contains(
            PluginSourceRoot.ContainerDocument(Path.Combine(worldspace, "0, -1", "1, -2", "OtherCell - 000802_Vendor.esp")), tree);
        Assert.Contains(
            PluginSourceRoot.ContainerDocument(Path.Combine(worldspace, "0, -1", "1, -2", "SomeCell - 000801_Vendor.esp")), tree);
    }

    [Fact]
    public void AnExteriorCell_WhoseWorldspaceTheTreeDoesNotHold_HasNoPlaceOfItsOwn()
    {
        var refused = Assert.Throws<InvalidOperationException>(() => TreeAfterPuttingExteriorCell(Somewhere));

        Assert.Contains(WorldspaceFormKey, refused.Message, StringComparison.Ordinal);
        Assert.Empty(Documents());
    }

    [Fact]
    public void AnEmbeddedChild_PutWithNoContainerToSpliceItInto_HasNoPlaceOfItsOwn_AndInventsNoFile()
    {
        var refused = Assert.Throws<InvalidOperationException>(
            () => TreeAfterPutting("dial", "SomeTopic", formKey: "000801:Vendor.esp"));

        Assert.Contains("nowhere to write it", refused.Message, StringComparison.Ordinal);
        Assert.Empty(Documents());
    }
}

public sealed class EmbeddedRecordChangesTests : SourceModOfEmbeddedRecords
{
    [Fact]
    public void RekeyingAnEmbeddedChild_RewritesOnlyTheOwnersDocument()
    {
        var before = TreeSnapshot.Of(_modFolder);

        Rekey(Identity(_temporaryRef, "refr"));

        var (gone, appeared) = Difference(before, TreeSnapshot.Of(_modFolder));
        Assert.Single(gone);
        Assert.Single(appeared);
        Assert.StartsWith($"file {InteriorCellPath.Replace('\\', '/')} ", gone[0], StringComparison.Ordinal);
        Assert.StartsWith($"file {InteriorCellPath.Replace('\\', '/')} ", appeared[0], StringComparison.Ordinal);
        Assert.NotNull(Repository.RecordByFormKey(Plugin, FreeFormKey).Value());
        Assert.Null(Repository.RecordByFormKey(Plugin, _temporaryRef.FormKey.ToString()).Value());
    }

    [Fact]
    public void RekeyingAContainer_MovesItsChildRecordsFilesUnderTheNewKey()
    {
        Rekey(Identity(_worldspace, "wrld"));

        var child = Repository.RelativePathOf(Plugin, Identity(_exteriorCell, "cell")).Value();
        Assert.Contains("000F00_Embedded.esp", child, StringComparison.Ordinal);
        Assert.Null(Repository.RelativePathOf(Plugin, Identity(_worldspace, "wrld")).Value());
    }

    [Fact]
    public void RekeyingAContainerOntoADirectoryThatIsThere_IsRefusedAsHavingNowhereToMoveTo()
    {
        var directory = Path.GetDirectoryName(FullPath(Repository.RelativePathOf(Plugin, Identity(_worldspace, "wrld")).Value().Require())).Require();
        Directory.CreateDirectory(directory.Replace(_worldspace.FormKey.ToString().Replace(':', '_'), FreeFormKey.Replace(':', '_'), StringComparison.Ordinal));

        var refused = Assert.IsType<SourceFailure.Inaccessible>(Repository.ChangesToRekey(Plugin, Identity(_worldspace, "wrld"), FreeFormKey).Stopped());

        Assert.Contains("nowhere to move to", refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void RekeyingARecordWithAFileOfItsOwnInItsContainersDirectory_ReplacesThatFileThereUnderTheNewKey()
    {
        var before = TreeSnapshot.Of(_modFolder);

        Rekey(Identity(_response, "info"));

        var (gone, appeared) = Difference(before, TreeSnapshot.Of(_modFolder));
        var responses = Path.Combine(TopicDirectory, "Responses").Replace('\\', '/');
        Assert.StartsWith($"file {ResponsePath(_response).Replace('\\', '/')} ", Assert.Single(gone), StringComparison.Ordinal);
        Assert.StartsWith($"file {responses}/Response - 000F00_Embedded.esp.json ", Assert.Single(appeared), StringComparison.Ordinal);
    }

    [Fact]
    public void RekeyingARecordWithNoGroupFolder_FiledByHandWhereNoContainerHoldsIt_HasNoPlaceInTheTree()
    {
        var stray = new PlacedObject(_mod) { EditorID = "Stray" };
        File.WriteAllBytes(FullPath(Path.Combine(Root, "Worldspaces", PluginSourceRoot.Leaf(stray) + ".json")), Serialize(stray));

        var thrown = Assert.Throws<InvalidOperationException>(() => Repository.ChangesToRekey(Plugin, Identity(stray, "refr"), FreeFormKey));

        Assert.Contains("nowhere to write it", thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ChangingTheFormKeyOfARecordNoDocumentCarries_IsRefusedNamingIt()
    {
        var absent = new SourceDocument("00FFFF:Embedded.esp", "refr", "Absent", "{}");

        var refused = Assert.IsType<SourceFailure.NotCarried>(Repository.ChangesToRekey(Plugin, absent.Identity, FreeFormKey).Stopped());

        Assert.Contains("00FFFF:Embedded.esp", refused.Reason, StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(ChangesToAChildNoTypeHolds))]
    public void AChildItsOwnersTextNamesWhereItsTypeHoldsNone_IsRefusedAsNoDocumentHoldingIt(
        string _, Func<ISourceRepository, SourceDocument, RepositoriesLib.Answer<SourceChanges, SourceFailure>> changesTo)
    {
        var child = WriteAChildInASlotItsOwnerTypeHoldsNone();

        AssertRefusedAsAChildItsOwnersTextDoesNotCarry(Assert.IsType<SourceFailure.NotCarried>(changesTo(Repository, child).Stopped()));
    }

    [Fact]
    public void RemovingAnEmbeddedChild_RewritesItsOwnersDocument_AndWritesNothing()
    {
        var before = File.ReadAllText(FullPath(InteriorCellPath));

        var changes = Repository.ChangesToRemove(Plugin, Identity(_temporaryRef, "refr")).Value();

        var owner = Assert.Single(changes.Documents);
        Assert.Equal(FullPath(InteriorCellPath), Path.Combine(_modFolder, owner.Path));
        Assert.DoesNotContain("\"TempRef\"", owner.Text, StringComparison.Ordinal);
        Assert.Contains("\"PersistRef\"", owner.Text, StringComparison.Ordinal);
        Assert.Empty(changes.Deletions);
        Assert.Equal(before, File.ReadAllText(FullPath(InteriorCellPath)));
    }

    [Theory]
    [InlineData(FiledChild.Topic)]
    [InlineData(FiledChild.Response)]
    public void RemovingAChildWithAFileOfItsOwn_DeletesItsFileOrItsDirectoryAlone(FiledChild child)
    {
        var (record, recordType, _, removed) = Filed(child);

        var changes = Repository.ChangesToRemove(Plugin, Identity(record, recordType)).Value();

        Assert.Equal([removed], changes.Deletions);
        Assert.Empty(changes.Documents);
    }

    [Fact]
    public void PuttingAChildIntoAnEmbeddedContainersSlot_AppendsToItInItsOwnersDocument_AndWritesNothing()
    {
        var before = File.ReadAllText(FullPath(WorldspacePath));

        var changes = Repository.ChangesToPutChild(Plugin, Identity(_worldspace.TopCell.Require(), "cell"), "Temporary", ANewChild(AddedRef(), "refr")).Value();

        var owner = Assert.Single(changes.Documents);
        Assert.Equal(FullPath(WorldspacePath), Path.Combine(_modFolder, owner.Path));
        Assert.Contains("\"AddedRef\"", owner.Text, StringComparison.Ordinal);
        Assert.Empty(changes.Deletions);
        Assert.Equal(before, File.ReadAllText(FullPath(WorldspacePath)));
    }

    [Fact]
    public void PuttingAChildIntoAnEmbeddedContainerWhoseOwnersDocumentAnotherToolRenamed_AppendsToTheRenamedDocument()
    {
        var renamed = Path.Combine(Path.GetDirectoryName(WorldspacePath).Require(), "Renamed by hand.json");
        File.Move(FullPath(WorldspacePath), FullPath(renamed));

        var changes = Repository.ChangesToPutChild(Plugin, Identity(_worldspace.TopCell.Require(), "cell"), "Temporary", ANewChild(AddedRef(), "refr")).Value();

        var owner = Assert.Single(changes.Documents);
        Assert.Equal(renamed, owner.Path);
        Assert.Contains("\"AddedRef\"", owner.Text, StringComparison.Ordinal);
    }

    [Fact]
    public void PuttingAResponseIntoATopic_WritesItsOwnFileInTheTopicsResponsesFolder_AndNoOtherDocument()
    {
        var added = new DialogResponses(_mod) { EditorID = "Response3" };

        var changes = Repository.ChangesToPutChild(Plugin, Identity(_topic, "dial"), "Responses", ANewChild(added, "info")).Value();

        var document = Assert.Single(changes.Documents);
        Assert.Equal((ResponsePath(added), RecordTextCodec.SerializeToText(added, Release)), (document.Path, document.Text));
        Assert.Empty(changes.Deletions);
    }

    [Fact]
    public void PuttingATopicIntoAQuest_WritesItsDocumentInADirectoryOfItsOwnInTheQuestsTopicsFolder()
    {
        var added = new DialogTopic(_mod) { EditorID = "Topic2" };

        var changes = Repository.ChangesToPutChild(Plugin, Identity(_quest, "qust"), "DialogTopics", ANewChild(added, "dial")).Value();

        Assert.Equal(
            PluginSourceRoot.ContainerDocument(Path.Combine(QuestDirectory, "DialogTopics", PluginSourceRoot.Leaf(added))),
            Assert.Single(changes.Documents).Path);
    }

    [Fact]
    public void PuttingAChildIntoASingleSlotThatHoldsARecord_IsRefusedAsTheSlotHeld()
    {
        var other = new Cell(_mod) { EditorID = "OtherTopCell" };

        var stopped = Repository.ChangesToPutChild(Plugin, Identity(_worldspace, "wrld"), "TopCell", ANewChild(other, "cell")).Stopped();

        Assert.IsType<SourceFailure.SlotHeld>(stopped);
    }

    [Fact]
    public void PuttingAChildIntoASlotItsContainersTextNamesTwice_IsUnreadable()
    {
        var text = File.ReadAllText(FullPath(InteriorCellPath));
        File.WriteAllText(FullPath(InteriorCellPath), text.Replace("\"Temporary\": [", "\"Temporary\": [],\n  \"Temporary\": [", StringComparison.Ordinal));
        var added = new PlacedObject(_mod) { EditorID = "AddedRef", Position = new P3Float(1f, 1f, 1f), Scale = 1f };

        var stopped = Repository.ChangesToPutChild(Plugin, Identity(_interiorCell, "cell"), "Temporary", ANewChild(added, "refr")).Stopped();

        Assert.IsType<SourceFailure.Unreadable>(stopped);
    }

    [Fact]
    public void PuttingAChildIntoAContainerNoDocumentHolds_IsNotCarried()
    {
        var added = new DialogResponses(_mod) { EditorID = "Response3" };

        var stopped = Repository.ChangesToPutChild(
            Plugin, new RecordIdentity("00FFFF:Embedded.esp", "dial", "Absent"), "Responses", ANewChild(added, "info")).Stopped();

        Assert.IsType<SourceFailure.NotCarried>(stopped);
    }

    [Fact]
    public void RemovingAKeyASlotNamesButTheRecordDoesNotCarry_SaysTheOwnersTextLacksIt_ForOnlyTheCodecsObjectModelCanSayTheRecordHasNoSuchMember()
    {
        var quest = File.ReadAllText(FullPath(QuestPath));
        File.WriteAllText(
            FullPath(QuestPath),
            quest.TrimEnd().TrimEnd('}') + ",\n  \"Persistent\": [ { \"FormKey\": \"00A001:Embedded.esp\" } ]\n}");

        var refused = Assert.IsType<SourceFailure.NotCarried>(
            Repository.Remove(Plugin, new RecordIdentity("00A001:Embedded.esp", "refr", "Absent")).Failed());

        Assert.StartsWith($"{QuestPath} was found holding 00A001:Embedded.esp, but its own text does not carry it.", refused.Reason, StringComparison.Ordinal);
    }

    private void Rekey(RecordIdentity identity) =>
        Repository.SaveChanges(Repository.ChangesToRekey(Plugin, identity, FreeFormKey)).Wrote();

    private static void AssertRefusedAsAChildItsOwnersTextDoesNotCarry(SourceFailure.NotCarried refused)
    {
        Assert.Contains("its own text does not carry it", refused.Reason, StringComparison.Ordinal);
        Assert.EndsWith(
            "If nothing outside Modbench changed that file, this is a defect — please report it; otherwise relaunch mEdit so the record index re-reads the tree.",
            refused.Reason, StringComparison.Ordinal);
    }

    private static SourceDocument ANewChild(IMajorRecordGetter record, string recordType) =>
        new(record.FormKey.ToString(), recordType, record.EditorID, RecordTextCodec.SerializeToText(record, Release));

    public static TheoryData<string, Func<ISourceRepository, SourceDocument, RepositoriesLib.Answer<SourceChanges, SourceFailure>>> ChangesToAChildNoTypeHolds => new()
    {
        { "a rewrite", (repository, child) => repository.ChangesToRewrite(Plugin, child) },
        { "a rekey", (repository, child) => repository.ChangesToRekey(Plugin, child.Identity, FreeFormKey) },
    };

    private const string FreeFormKey = "000F00:Embedded.esp";

    private static (IReadOnlyList<string> Gone, IReadOnlyList<string> Appeared) Difference(
        IReadOnlyList<string> before, IReadOnlyList<string> after) =>
        ([.. before.Except(after)], [.. after.Except(before)]);
}

public sealed class HeaderRemovalTests : SourceModOfFiledRecords
{
    [Fact]
    public void RemovingTheHeader_TakesItsDocumentAlone()
    {
        Repository.Remove(Plugin, Header).Wrote();

        Assert.False(File.Exists(HeaderFile));
        Assert.True(File.Exists(NpcFile));
        Assert.True(File.Exists(RoomFile));
    }
}

public sealed class ChangesToAPluginNamedInAnotherCaseTests : TreeOfAPluginNamedInAnotherCase
{
    [Fact]
    public void APutForThePluginNamedInAnotherCase_WritesIntoItsTree()
    {
        const string weaponBody = "{\n  \"FormKey\": \"000900:Fixture.esp\",\n  \"EditorID\": \"FixtureWeapon\"\n}";

        Repository.Put(Recased, new SourceDocument("000900:Fixture.esp", "weap", "FixtureWeapon", weaponBody)).Wrote();

        Assert.Contains(weaponBody, TreeDocuments.Of(Repository, AsTreeNamesIt).Select(document => document.Body));
    }

    [Fact]
    public void APutOfARecordWhoseFormKeySpellsThePluginInAnotherCase_RewritesItsDocument()
    {
        const string renamed = "{\n  \"FormKey\": \"000800:FIXTURE.ESP\",\n  \"EditorID\": \"FixtureNpc\",\n  \"Name\": \"Renamed\"\n}";

        Repository.Put(AsTreeNamesIt, new SourceDocument("000800:FIXTURE.ESP", "npc_", "FixtureNpc", renamed)).Wrote();

        var npc = Path.Combine(_modFolder, NpcDocument);
        Assert.Equal([(npc, renamed)], Directory.EnumerateFiles(Path.GetDirectoryName(npc).Require()).Select(file => (file, File.ReadAllText(file))));
    }

    [Fact]
    public void APutOfAContainerWhoseFormKeySpellsThePluginInAnotherCase_RewritesItsDocument()
    {
        Repository.Put(AsTreeNamesIt, new SourceDocument("000A00:Fixture.esp", "cell", "SomeCell", CellBody("000A00:Fixture.esp"))).Wrote();
        var cell = Directory.GetDirectories(_modFolder, "SomeCell - *", SearchOption.AllDirectories).Single();

        Repository.Put(AsTreeNamesIt, new SourceDocument("000A00:FIXTURE.ESP", "cell", "SomeCell", CellBody("000A00:FIXTURE.ESP"))).Wrote();

        Assert.Equal(
            [(cell, CellBody("000A00:FIXTURE.ESP"))],
            Directory.GetDirectories(Path.GetDirectoryName(cell).Require())
                .Select(directory => (directory, File.ReadAllText(PluginSourceRoot.ContainerDocument(directory)))));
    }

    private Npc PutTheNpcRecased()
    {
        var npc = new Npc(FormKey.Factory("000800:FIXTURE.ESP"), Fallout4Release.Fallout4) { EditorID = "FixtureNpc" };
        Repository.Put(AsTreeNamesIt, new SourceDocument(
            "000800:FIXTURE.ESP", "npc_", "FixtureNpc", RecordTextCodec.SerializeToText(npc, GameRelease.Fallout4))).Wrote();
        return npc;
    }

    [Fact]
    public void ADocumentWhoseFormKeySpellsThePluginInAnotherCaseThanItsName_IsNoMisplacedFile()
    {
        PutTheNpcRecased();

        Assert.DoesNotContain(Repository.StampsOf(AsTreeNamesIt).Problems, problem => problem.SourceRelativePath == NpcDocument);
    }

    [Fact]
    public async Task ADocumentWhoseFormKeySpellsThePluginInAnotherCaseThanItsName_IsInPlaceForCompile()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(TreeName), Fallout4Release.Fallout4);
        mod.Npcs.Add(PutTheNpcRecased());
        using var door = new ScratchDirectory("medit-another-case-door-");
        await Fallout4WholeMod.Serialize(mod, door);
        var serialized = Directory.EnumerateFiles(door, "*", SearchOption.AllDirectories)
            .Select(file => new TreeFile(Path.GetRelativePath(door, file), File.ReadAllBytes(file))).ToList();

        var comparison = Repository.TreeOf(AsTreeNamesIt).Value().Compare(serialized).Value();

        Assert.Empty(comparison.Misplaced);
        Assert.DoesNotContain(comparison.Divergences, divergence => divergence.Path.Contains("Npcs", StringComparison.Ordinal));
    }

    [Fact]
    public void TwoDocumentsWhoseNamesSpellOneFormKeysPluginInTwoCases_CollideOnIt() =>
        AssertCollidesWithATwinNamed("Other - 000800_FIXTURE.esp.json");

    [Fact, Kind(Kinds.Posix)]
    public void TwoDocumentsWhoseNamesDifferInCaseAlone_CollideOnTheirFormKey() =>
        AssertCollidesWithATwinNamed("FixtureNpc - 000800_FIXTURE.esp.json");

    [Fact]
    public void TwoDocuments_OneWhoseEditorIdEndsInADash_CollideOnTheirFormKey() =>
        AssertCollidesWithATwinNamed("Other - - 000800_Fixture.esp.json");

    private void AssertCollidesWithATwinNamed(string twin)
    {
        File.WriteAllText(Path.Combine(Path.GetDirectoryName(Path.Combine(_modFolder, NpcDocument)).Require(), twin), NpcBody);

        Assert.Equal(["000800:Fixture.esp"], Repository.TreeOf(AsTreeNamesIt).Value().CollidingFormKeys([FormKey.Factory(NpcFormKey)]).Value());
    }

    private static string CellBody(string formKey) =>
        $"{{\n  \"FormKey\": \"{formKey}\",\n  \"EditorID\": \"SomeCell\"\n}}";
}

public sealed class CellChangesInAWorldspaceTests : SourceModOfAWorldspace
{
    [Fact]
    public void ACellWithNoGrid_HasNoPlaceInAWorldspace_AndInventsNoFile()
    {
        InTheTree(Worldspace, "wrld");
        var before = Documents();

        var refused = Assert.Throws<InvalidOperationException>(
            () => Repository.PutInWorldspace(Plugin, new SourceDocument(ExteriorCell, "cell", null, Body(ExteriorCell)), Worldspace));

        Assert.Contains(ExteriorCell, refused.Message, StringComparison.Ordinal);
        Assert.Equal(before, Documents());
    }

    private IReadOnlyList<string> Documents() =>
        Directory.EnumerateFiles(_modFolder, "*.json", SearchOption.AllDirectories)
            .Where(file => !file.EndsWith("GroupRecordData.json", StringComparison.Ordinal))
            .Select(file => Path.GetRelativePath(_modFolder, file))
            .Order(StringComparer.Ordinal)
            .ToList();
}
