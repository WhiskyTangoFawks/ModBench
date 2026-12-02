using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.SourceAdapter.Tests;

public sealed class SourceRepositoryStampsTests : IDisposable
{
    private const string PluginName = "Fixture.esp";
    private const string NpcFormKey = "000800:Fixture.esp";
    private static readonly string NpcBody = RecordTextCodec.SerializeToText(
        new Npc(FormKey.Factory(NpcFormKey), Fallout4Release.Fallout4) { EditorID = "FixtureNpc" }, GameRelease.Fallout4);

    private static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);

    private readonly ScratchDirectory _modFolder = new("medit-stamps-");
    private readonly FakeTimeProvider _clock = new(TimeProvider.System.GetUtcNow());
    private readonly ISourceRepository _repository;

    public SourceRepositoryStampsTests()
    {
        PluginBaselines.Init(_modFolder, [PluginBaselines.MetaFor(PluginName)]);
        _repository = TestAdapters.Source(_clock).Open(TestMod.In(_modFolder), GameRelease.Fallout4).Require();
        _repository.Put(Plugin, new SourceDocument(NpcFormKey, "npc_", "FixtureNpc", NpcBody)).Wrote();
    }

    public void Dispose() => _modFolder.Dispose();

    private string NpcFile =>
        SourceDocumentPath.Of(_modFolder, PluginName, "npc_", NpcFormKey, "FixtureNpc", GameRelease.Fallout4);

    private string RelativeNpcFolder => Path.GetDirectoryName(Path.GetRelativePath(_modFolder, NpcFile)).Require();

    private static string StampOf(string text) => TestAdapters.Source().ContentStamp(text);

    [Fact]
    public void AContentStamp_IsEqualForEqualBytesAndDistinctForDifferentOnes()
    {
        var a = "{\n  \"Value\": 250\n}\n";
        var alsoA = "{\n  \"Value\": 250\n}\n";
        var b = "{\n  \"Value\": 251\n}\n";

        Assert.Equal(TestAdapters.Source().ContentStamp(a), TestAdapters.Source().ContentStamp(alsoA));
        Assert.NotEqual(TestAdapters.Source().ContentStamp(a), TestAdapters.Source().ContentStamp(b));
    }

    [Fact]
    public void EachDocument_IsListedByItsFormKey_WithTheStampOfItsBytes()
    {
        var stamps = _repository.StampsOf(Plugin);

        Assert.Equal(StampOf(NpcBody), stamps.ByFormKey[NpcFormKey]);
        Assert.Empty(stamps.Unreadable);
    }

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);

    [Fact]
    public void TheRepositoryStamp_MovesWithARefMovedAlone()
    {
        Git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-q", "-m", "second");
        var before = _repository.RepositoryStamp();

        Git("update-ref", "refs/heads/main", "HEAD~1");

        Assert.NotEqual(before, _repository.RepositoryStamp());
    }

    [Fact]
    public void TheRepositoryStamp_VouchesOnlyOnceItsFilesHaveSettled()
    {
        Assert.False(_repository.RepositoryStamp().Vouches);

        PastTheSettleWindow();

        Assert.True(_repository.RepositoryStamp().Vouches);
    }

    private void PastTheSettleWindow() => _clock.SetUtcNow(TimeProvider.System.GetUtcNow().AddSeconds(3));

    [Fact]
    public void AFileUnchangedAndSettled_IsNotReadAgain()
    {
        PastTheSettleWindow();
        _repository.StampsOf(Plugin);
        using var denyingSharingSoAnyReadWouldFail = new FileStream(NpcFile, FileMode.Open, FileAccess.Read, FileShare.None);

        var stamps = _repository.StampsOf(Plugin);

        Assert.Empty(stamps.Unreadable);
        Assert.Equal(StampOf(NpcBody), stamps.ByFormKey[NpcFormKey]);
    }

    [Fact]
    public void AFileChangedWithinTheSettleWindow_IsReadAgain()
    {
        _repository.StampsOf(Plugin);
        using var denyingSharingSoAnyReadWouldFail = new FileStream(NpcFile, FileMode.Open, FileAccess.Read, FileShare.None);

        Assert.Single(_repository.StampsOf(Plugin).Unreadable);
    }

    [Fact]
    public void AFileThatIsNotValidUtf8_IsStampedAsTheTextTheIndexStores()
    {
        var file = NpcFile;
        var bytes = File.ReadAllBytes(file);
        bytes[bytes.AsSpan().IndexOf("FixtureNpc"u8) + 1] = 0xFF;
        File.WriteAllBytes(file, bytes);

        Assert.Equal(StampOf(File.ReadAllText(file)), _repository.StampsOf(Plugin).ByFormKey[NpcFormKey]);
    }

    [Fact]
    public void AFileWithAnUnknownField_IsAProblemOnThatFile_AndStillAStampedDocument()
    {
        File.WriteAllText(NpcFile, NpcBody.Replace("\"FormKey\"", "\"NoSuchField\": 1,\n  \"FormKey\"", StringComparison.Ordinal));

        var stamps = _repository.StampsOf(Plugin);

        var problem = Assert.Single(stamps.Problems);
        Assert.Equal((Path.GetRelativePath(_modFolder, NpcFile), NpcFormKey), (problem.SourceRelativePath, problem.FormKey));
        Assert.Contains("NoSuchField", problem.Message, StringComparison.Ordinal);
        Assert.Contains(NpcFormKey, stamps.ByFormKey.Keys);
        Assert.Empty(stamps.Unreadable);
    }

    [Fact]
    public void AMetaOfAnotherVersion_IsAProblemOnItsFile_AsCompileRefusesIt()
    {
        var meta = Path.Combine(PluginSourceRoot.For(PluginName), SpriggitMeta.FileName);
        var path = Path.Combine(_modFolder, meta);
        File.WriteAllText(path, File.ReadAllText(path).Replace(GameCodecs.For(GameRelease.Fallout4).SpriggitVersion, "0.1.0", StringComparison.Ordinal));

        var problem = Assert.Single(_repository.StampsOf(Plugin).Problems);

        Assert.Equal(meta, problem.SourceRelativePath);
        Assert.Equal(Assert.Single(_repository.TreeOf(Plugin).Value().RefusedFiles().Value()).Reason, problem.Message);
    }

    [Fact]
    public void AFlatRecordUnderAnotherLeafName_IsAProblemNamingWhereItBelongs()
    {
        var original = NpcFile;
        var misplaced = Path.Combine(Path.GetDirectoryName(original).Require(), "Renamed.json");
        File.Move(original, misplaced);

        var problem = Assert.Single(_repository.StampsOf(Plugin).Problems);

        Assert.Equal(Path.GetRelativePath(_modFolder, misplaced), problem.SourceRelativePath);
        Assert.Contains($"belongs at {Path.GetRelativePath(_modFolder, original)}", problem.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("SomeCell - 000A00_Fixture.esp/Hand.json")]
    [InlineData("Hand - 000A00_Fixture.esp/RecordData.json")]
    public void AContainersDocumentUnderAnotherName_IsAProblemNamingWhereItBelongs(string heldInItsBlock)
    {
        const string cellFormKey = "000A00:Fixture.esp";
        _repository.Put(Plugin, new SourceDocument(cellFormKey, "cell", "SomeCell", RecordTextCodec.SerializeToText(
            new Cell(FormKey.Factory(cellFormKey), Fallout4Release.Fallout4) { EditorID = "SomeCell" }, GameRelease.Fallout4))).Wrote();
        var original = PluginSourceRoot.ContainerDocument(Directory.GetDirectories(_modFolder, "SomeCell - *", SearchOption.AllDirectories).Single());
        var misplaced = Path.Combine(Path.GetDirectoryName(Path.GetDirectoryName(original)).Require(), heldInItsBlock);
        Directory.CreateDirectory(Path.GetDirectoryName(misplaced).Require());
        File.Move(original, misplaced);

        var problem = Assert.Single(_repository.StampsOf(Plugin).Problems);

        Assert.Equal(Path.GetRelativePath(_modFolder, misplaced), problem.SourceRelativePath);
        Assert.Contains($"belongs at {Path.GetRelativePath(_modFolder, original)}", problem.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ARecordOutsideTheLightRangeOfALightHeader_IsAProblemOnItsFile()
    {
        var light = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4) { IsSmallMaster = true };
        File.WriteAllBytes(Path.Combine(_modFolder, PluginSourceRoot.HeaderDocument(PluginName)), HeaderDocument.Write(light));
        var outside = SourceDocumentPath.Of(_modFolder, PluginName, "npc_", "001000:Fixture.esp", "Far", GameRelease.Fallout4);
        Directory.CreateDirectory(Path.GetDirectoryName(outside).Require());
        File.WriteAllText(outside, RecordTextCodec.SerializeToText(
            new Npc(FormKey.Factory("001000:Fixture.esp"), Fallout4Release.Fallout4) { EditorID = "Far" }, GameRelease.Fallout4));

        var problem = Assert.Single(_repository.StampsOf(Plugin).Problems);

        Assert.Equal(Path.GetRelativePath(_modFolder, outside), problem.SourceRelativePath);
        Assert.Contains("light range", problem.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ATreeWhoseOnlyChangeIsAFileMovedOutOfPlace_IsNotTheSameStamps()
    {
        var placed = _repository.StampsOf(Plugin);
        File.Move(NpcFile, Path.Combine(Path.GetDirectoryName(NpcFile).Require(), "Renamed.json"));

        Assert.NotEqual(placed, _repository.StampsOf(Plugin));
    }

    [Fact]
    public void AFileDeclaringNoFormKey_IsUnreadable()
    {
        File.WriteAllText(Path.Combine(Path.GetDirectoryName(NpcFile).Require(), "Stray - 000A00_Fixture.esp.json"), "{\"EditorID\":\"Stray\"}");

        var stamps = _repository.StampsOf(Plugin);

        var unreadable = Assert.Single(stamps.Unreadable);
        Assert.Equal(Path.Combine(RelativeNpcFolder, "Stray - 000A00_Fixture.esp.json"), unreadable.SourceRelativePath);
    }

    [Fact]
    public void AFileThatIsNotValidJson_IsUnreadableWhereTheReaderStopped()
    {
        File.WriteAllText(NpcFile, "{\n  \"FormKey\": \"000800:Fixture.esp\",\n  \"EditorID\": }");

        var unreadable = Assert.Single(_repository.StampsOf(Plugin).Unreadable);

        Assert.Contains("is no record document", unreadable.Message, StringComparison.Ordinal);
        Assert.Contains("LineNumber: 2", unreadable.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void AFileOfValidJsonWhoseRootIsAnArray_IsUnreadableForItsRootIsNoObject_NotForInvalidJson()
    {
        File.WriteAllText(NpcFile, "[1, 2]");

        var unreadable = Assert.Single(_repository.StampsOf(Plugin).Unreadable);

        Assert.Contains("its root is not a JSON object", unreadable.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("not valid JSON", unreadable.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void AFormKeyTwoDocumentsDeclare_IsClaimedByBoth()
    {
        var file = Path.GetRelativePath(_modFolder, NpcFile);
        var twin = Path.Combine(Path.GetDirectoryName(file).Require(), "Twin - 000800_Fixture.esp.json");
        File.Copy(Path.Combine(_modFolder, file), Path.Combine(_modFolder, twin));

        var claim = Assert.Single(_repository.StampsOf(Plugin).Claimed);

        Assert.Equal(NpcFormKey, claim.FormKey);
        Assert.Equal([file, twin], claim.Documents.Order(StringComparer.Ordinal));
    }

    [Fact]
    public void APluginWithNoTree_HasNoStamps()
    {
        var stamps = _repository.StampsOf(new PluginAddress("Absent.esp", TestMod.Name));

        Assert.Empty(stamps.ByFormKey);
        Assert.Empty(stamps.Unreadable);
        Assert.Empty(stamps.Claimed);
    }
}

public sealed class StampsInALinkedWorktreeTests : SourceModInALinkedWorktree
{
    [Fact]
    public void TheRepositoryStamp_MovesWithARefMovedAloneInTheRepositoryTheWorktreeIsLinkedTo()
    {
        Git("commit", "--allow-empty", "-q", "-m", "second");
        var before = _repository.RepositoryStamp();

        Git("update-ref", "refs/heads/linked", "main");

        Assert.NotEqual(before, _repository.RepositoryStamp());
    }
}

public sealed class StampsOfUnsavedTextTests : SourceModWithUnsavedText
{
    [Fact]
    public void ASettledFile_IsStampedAsTheTextHeldInItsPlace_AndAsItsBytesOnceDropped()
    {
        _clock.SetUtcNow(TimeProvider.System.GetUtcNow().AddSeconds(3));
        Reads.StampsOf(Plugin);

        _unsaved.Typed(new DocumentChange(FileOf(Npc, "npc_"), NpcBody("TypedNpc")));
        var held = Reads.StampsOf(Plugin).ByFormKey[Npc];
        _unsaved.Closed(FileOf(Npc, "npc_"));
        var dropped = Reads.StampsOf(Plugin).ByFormKey[Npc];

        Assert.Equal(TestAdapters.Source().ContentStamp(NpcBody("TypedNpc")), held);
        Assert.Equal(TestAdapters.Source().ContentStamp(NpcBody("VendorNpc")), dropped);
    }

    private ISourceRepositoryReads Reads =>
        _adapter.Over(new RegisteredPlugin(PluginName, TestMod.Name, Path.Combine(_modFolder, PluginName), TestMod.In(_modFolder), Line: null, PluginStrings.None), Release)
            .Require();
}
