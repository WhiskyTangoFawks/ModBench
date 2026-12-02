using System.Globalization;
using System.Text;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.SourceAdapter.Tests;

public sealed partial class SourceRepositoryFileOfARecordTests : IDisposable
{
    private const string PluginName = "Filed.esp";
    private const string Origin = "FiledMod";
    private static readonly PluginAddress Plugin = new(PluginName, Origin);
    private static readonly GameRelease Release = GameRelease.Fallout4;
    private static readonly RecordIdentity Npc = new("000800:Filed.esp", "npc_", "FiledNpc");
    private static readonly RecordIdentity Room = new("000801:Filed.esp", "cell", "FiledRoom");
    private static readonly RecordIdentity Placed = new("000802:Filed.esp", "refr", "FiledRef");
    private static readonly RecordIdentity Header = new("000000:Filed.esp", PluginHeader.RecordType, EditorId: null);

    private static readonly string NpcDocument = Path.Combine(PluginSourceRoot.For(PluginName), "Npcs", "FiledNpc - 000800_Filed.esp.json");
    private static readonly string RoomDocument = PluginSourceRoot.ContainerDocument(
        Path.Combine(PluginSourceRoot.For(PluginName), "Cells", "0", "0", "FiledRoom - 000801_Filed.esp"));
    private static readonly string GroupMetadata = Path.Combine(PluginSourceRoot.For(PluginName), "Cells", "GroupRecordData.json");

    private readonly ScratchDirectory _modFolder = new("medit-file-of-a-record-");

    public SourceRepositoryFileOfARecordTests() => InitFiledIn(_modFolder);

    public void Dispose() => _modFolder.Dispose();

    private static void InitFiledIn(string modFolder) =>
        PluginBaselines.Init(modFolder, [
            new TreeFile(PluginSourceRoot.HeaderDocument(PluginName), "{\"MasterReferences\": []}"u8.ToArray()),
            new TreeFile(NpcDocument, "{\"FormKey\": \"000800:Filed.esp\", \"EditorID\": \"FiledNpc\"}"u8.ToArray()),
            new TreeFile(GroupMetadata, "{}"u8.ToArray()),
            new TreeFile(RoomDocument, RoomText()),
        ]);

    private static byte[] RoomText()
    {
        var room = new Cell(FormKey.Factory(Room.FormKey), Fallout4Release.Fallout4) { EditorID = Room.EditorId };
        room.Temporary.Add(new PlacedObject(FormKey.Factory(Placed.FormKey), Fallout4Release.Fallout4) { EditorID = Placed.EditorId });
        return Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(room, Release));
    }

    private static readonly string RoomRelativePath = Path.Combine(
        "plugin-source", "Filed.esp", "Cells", "0", "0", "FiledRoom - 000801_Filed.esp", "RecordData.json");

    private string NpcFile => Path.Combine(_modFolder, NpcDocument);

    private string RoomFile => Path.Combine(_modFolder, RoomDocument);

    private string HeaderFile => Path.Combine(_modFolder, PluginSourceRoot.HeaderDocument(PluginName));

    private ISourceRepository Repository =>
        TestAdapters.Source().Open(new PluginProvider.FromMod(Origin, _modFolder, _modFolder), Release)
        ?? throw new InvalidOperationException($"Expected '{_modFolder}' to already be a source mod.");

    private static LoadOrderEntry Entry(string modFolder, string origin) =>
        new(PluginName, Path.Combine(modFolder, PluginName), origin, Line: 0, Enabled: true, Winning: true);

    private LoadOrderSnapshot LoadOrder(params LoadOrderEntry[] plugins) =>
        SnapshotPlugins.Snapshot(_modFolder, null, Release, plugins.Length == 0 ? [Entry(_modFolder, Origin)] : plugins);

    private RecordAt RecordOf(string path, LoadOrderSnapshot? loadOrder = null) =>
        Assert.IsType<RecordOfFileAnswer.Holds>(TestAdapters.Source().RecordOfFile(loadOrder ?? LoadOrder(), path)).Record;

    private string WhyRefused(string path, LoadOrderSnapshot? loadOrder = null) =>
        Assert.IsType<RecordOfFileAnswer.Refused>(TestAdapters.Source().RecordOfFile(loadOrder ?? LoadOrder(), path)).Why;

    private string RenameNpcFileByHand()
    {
        var renamed = Path.Combine(Path.GetDirectoryName(NpcFile).Require(), "Named By Hand.json");
        File.Move(NpcFile, renamed);
        return renamed;
    }

    public enum Filed
    {
        Npc,
        Header,
        Room,
        Placed,
    }

    private (RecordIdentity Record, string File, string RelativePath, bool IsContainersDocument) FilingOf(Filed filed) =>
        filed switch
        {
            Filed.Npc => (Npc, NpcFile, Path.Combine("plugin-source", "Filed.esp", "Npcs", "FiledNpc - 000800_Filed.esp.json"), false),
            Filed.Header => (Header, HeaderFile, Path.Combine("plugin-source", "Filed.esp", "RecordData.json"), false),
            Filed.Room => (Room, RoomFile, RoomRelativePath, false),
            Filed.Placed => (Placed, RoomFile, RoomRelativePath, true),
            _ => throw new ArgumentOutOfRangeException(nameof(filed), filed, null),
        };

    [Theory]
    [InlineData(Filed.Npc)]
    [InlineData(Filed.Header)]
    [InlineData(Filed.Room)]
    [InlineData(Filed.Placed)]
    public void ARecord_IsInItsOwnDocument_OrInTheDocumentOfTheRecordCarryingIt(Filed filed)
    {
        var (record, file, relativePath, isContainersDocument) = FilingOf(filed);

        Assert.Equal(new DocumentFile(file, relativePath, isContainersDocument), Repository.DocumentOf(Plugin, record).Value());
    }

    [Fact]
    public void ARecord_IsInItsFile_WhateverItWasRenamedTo()
    {
        var renamed = RenameNpcFileByHand();

        Assert.Equal(renamed, Repository.DocumentOf(Plugin, Npc).Value()?.Path);
    }

    [Fact]
    public void ARecordWhoseFileIsGone_IsInNoFile()
    {
        File.Delete(NpcFile);

        Assert.Null(Repository.DocumentOf(Plugin, Npc).Value()?.Path);
    }

    [Fact]
    public void AnEmbeddedRecordNoDocumentCarries_IsInNoFile_ForAnEmbeddedTypeHasNoFileOfItsOwn()
    {
        Assert.Null(Repository.RelativePathOf(Plugin, new RecordIdentity($"FFFFFF:{PluginName}", "PlacedObject", EditorId: null)).Value());
    }

    [Theory]
    [InlineData(Filed.Npc)]
    [InlineData(Filed.Header)]
    [InlineData(Filed.Room)]
    public void ARecordsOwnDocument_HoldsThatRecord_NotAChildItCarries(Filed filed)
    {
        var (record, file, _, _) = FilingOf(filed);

        Assert.Equal(new RecordAt(Plugin, record.FormKey), RecordOf(file));
    }

    [Fact]
    public void ADocumentHeldUnsaved_HoldsTheRecordItsUnsavedTextDeclares()
    {
        var unsaved = new UnsavedDocuments();
        unsaved.Typed(new DocumentChange(NpcFile, "{\"FormKey\": \"000900:Filed.esp\", \"EditorID\": \"FiledNpc\"}"));

        var answer = new GitSourceAdapter(unsaved, TimeProvider.System).RecordOfFile(LoadOrder(), NpcFile);

        Assert.Equal(new RecordAt(Plugin, "000900:Filed.esp"), Assert.IsType<RecordOfFileAnswer.Holds>(answer).Record);
    }

    [Fact]
    public void ADeletedFileWithAnUnsavedText_IsNoDocument_ForTheTextMakesNoFile()
    {
        var unsaved = new UnsavedDocuments();
        unsaved.Typed(new DocumentChange(NpcFile, "{\"FormKey\": \"000900:Filed.esp\", \"EditorID\": \"FiledNpc\"}"));
        File.Delete(NpcFile);

        var answer = new GitSourceAdapter(unsaved, TimeProvider.System).RecordOfFile(LoadOrder(), NpcFile);

        Assert.IsType<RecordOfFileAnswer.Refused>(answer);
    }

    [Fact]
    public void AFileRenamedByHand_HoldsTheRecordItsTextDeclares()
    {
        var renamed = RenameNpcFileByHand();

        Assert.Equal(new RecordAt(Plugin, Npc.FormKey), RecordOf(renamed));
    }

    [Fact]
    public void AFileInTheSourceOfOneOfTwoPluginsOfOneName_HoldsThatPluginsRecord()
    {
        using var other = new ScratchDirectory("medit-file-of-a-record-other-");
        InitFiledIn(other);

        var record = RecordOf(
            Path.Combine(other, NpcDocument), LoadOrder(Entry(_modFolder, Origin), Entry(other, "OtherMod") with { Winning = false }));

        Assert.Equal(new PluginAddress(PluginName, "OtherMod"), record.Plugin);
    }

    [Fact]
    public void APathUnderNoPluginsSource_IsRefused()
    {
        var document = Path.Combine(_modFolder, "Loose.json");

        Assert.Equal($"{document} is under no compiled plugin's source.", WhyRefused(document));
    }

    [Fact]
    public void ASourceInAModTheLoadOrderDoesNotName_IsRefused()
    {
        using var other = new ScratchDirectory("medit-file-of-a-record-unlisted-");
        InitFiledIn(other);
        var npcFile = Path.Combine(other, NpcDocument);

        Assert.Equal($"{npcFile} is under no compiled plugin's source.", WhyRefused(npcFile));
    }

    [Fact]
    public void ASourceInAModWithNoRepository_IsRefused()
    {
        using var nonSourceMod = new ScratchDirectory("medit-file-of-a-record-nonSourceMod-");
        var npcFile = Path.Combine(nonSourceMod, NpcDocument);
        Directory.CreateDirectory(Path.GetDirectoryName(npcFile).Require());
        File.WriteAllText(npcFile, "{\"FormKey\": \"000800:Filed.esp\", \"EditorID\": \"FiledNpc\"}");

        Assert.Equal(
            $"{npcFile} is under no compiled plugin's source.",
            WhyRefused(npcFile, LoadOrder(Entry(_modFolder, Origin) with { Winning = false }, Entry(nonSourceMod, "NonSourceMod"))));
    }

    [Fact]
    public void AGroupsMetadataFile_HoldsNoRecord()
    {
        Assert.IsType<RecordOfFileAnswer.HoldsNone>(TestAdapters.Source().RecordOfFile(LoadOrder(), Path.Combine(_modFolder, GroupMetadata)));
    }

    [Fact]
    public void AFileThatIsNoJsonDocument_HoldsNoRecord_WhateverItsText()
    {
        var notes = Path.Combine(PluginSourceRoot.For(PluginName), "Npcs", "notes.txt");
        File.WriteAllText(Path.Combine(_modFolder, notes), "{\"FormKey\": \"000900:Filed.esp\"}");

        Assert.IsType<RecordOfFileAnswer.HoldsNone>(TestAdapters.Source().RecordOfFile(LoadOrder(), Path.Combine(_modFolder, notes)));
    }

    public static TheoryData<Action<string>, string> Refusals => new()
    {
        { file => File.WriteAllText(file, "[1, 2]"), "{0} is no record document: its root is not a JSON object." },
        { file => File.WriteAllText(file, "{\"EditorID\": \"FiledNpc\"}"), "{0} declares no FormKey, so it is no record's document." },
        { File.Delete, "{0} is gone." },
    };

    [Theory]
    [MemberData(nameof(Refusals))]
    public void AFileThatHoldsNoRecordDocument_IsRefused_InTheReadersWords(Action<string> made, string why)
    {
        made(NpcFile);

        Assert.Equal(string.Format(CultureInfo.InvariantCulture, why, NpcFile), WhyRefused(NpcFile));
    }

    [Fact, Kind(Kinds.Posix)]
    public void AFileThatCannotBeRead_IsRefused_GivingTheReason()
    {
        FileModes.Set(NpcFile, "000");

        Assert.StartsWith($"{NpcFile} could not be read: ", WhyRefused(NpcFile));
    }
}

public sealed partial class SourceRepositoryPluginNamedInAnotherCaseTests
{
    [Fact]
    public void ADocumentOfTheTree_IsHeldByThePluginAsTheLoadOrderNamesIt()
    {
        var answer = TestAdapters.Source().RecordOfFile(LoadOrderNaming(Recased), Path.Combine(_modFolder, NpcDocument));

        Assert.Equal(new RecordAt(Recased, NpcFormKey), Assert.IsType<RecordOfFileAnswer.Holds>(answer).Record);
    }

    [Fact, Kind(Kinds.Posix)]
    public void ADocumentOfATwinTreeThePluginDoesNotRead_IsRefused()
    {
        MakeTwinOfTheTreeIn(Recased.Name);

        var answer = TestAdapters.Source().RecordOfFile(LoadOrderNaming(AsTreeNamesIt), TwinNpcDocument(Recased.Name));

        Assert.IsType<RecordOfFileAnswer.Refused>(answer);
    }
}
