using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests;

public sealed class UnsavedDocumentsTests
{
    private static readonly DocumentChange A = new(Path.GetFullPath("A.json"), "a");
    private static readonly DocumentChange B = new(Path.GetFullPath("B.json"), "b");

    private readonly UnsavedDocuments _unsaved = new();

    [Fact]
    public void ADocumentHeld_StandsAlongsideTheOthers_AndReplacesItsOwnEarlierText()
    {
        _unsaved.Hold(A, 1, opened: true, out _);
        _unsaved.Hold(B, 2, opened: true, out _);
        _unsaved.Hold(A with { Text = "typed" }, 3, opened: false, out var changed);

        Assert.True(changed);
        Assert.Equal([A with { Text = "typed" }, B], _unsaved.Current);
    }

    [Fact]
    public void TheTextAlreadyHeld_IsNoChange()
    {
        _unsaved.Hold(A, 1, opened: true, out _);

        _unsaved.Hold(A, 2, opened: false, out var changed);

        Assert.False(changed);
    }

    [Fact]
    public void AChangeOfAnOlderVersion_IsIgnored()
    {
        _unsaved.Hold(A with { Text = "newer" }, 5, opened: true, out _);

        _unsaved.Hold(A, 4, opened: false, out var changed);

        Assert.False(changed);
        Assert.Equal([A with { Text = "newer" }], _unsaved.Current);
    }

    [Fact]
    public void AnOpenOfAnOlderVersion_ReplacesTheDocumentHeld()
    {
        _unsaved.Hold(A with { Text = "before the reload" }, 5, opened: true, out _);

        _unsaved.Hold(A, 1, opened: true, out var changed);

        Assert.True(changed);
        Assert.Equal([A], _unsaved.Current);
    }

    [Fact]
    public void ADocumentDropped_IsHeldNoMore_AndTheOthersStay()
    {
        _unsaved.Hold(A, 1, opened: true, out _);
        _unsaved.Hold(B, 2, opened: true, out _);

        _unsaved.Drop(A.Path, out var changed);

        Assert.True(changed);
        Assert.Equal([B], _unsaved.Current);
    }

    [Fact]
    public void ADocumentNeverHeld_IsNoChangeToDrop()
    {
        _unsaved.Drop(A.Path, out var changed);

        Assert.False(changed);
    }

    [Fact]
    public void ADocumentByARelativePath_IsRefused_AndNothingNewIsHeld()
    {
        _unsaved.Hold(A, 1, opened: true, out _);

        var held = _unsaved.Hold(new DocumentChange("plugin-source/C.json", "c"), 2, opened: true, out var heldChanged);
        var dropped = _unsaved.Drop("plugin-source/C.json", out var droppedChanged);

        Assert.Equal("Name each document by its absolute path.", held?.Message);
        Assert.Equal("Name each document by its absolute path.", dropped?.Message);
        Assert.False(heldChanged || droppedChanged);
        Assert.Equal([A], _unsaved.Current);
    }
}

public sealed class UnsavedTextTests : IDisposable
{
    private const GameRelease Release = GameRelease.Fallout4;
    private const string PluginName = "Vendor.esp";
    private const string Npc = "000800:Vendor.esp";
    private const string Worldspace = "000801:Vendor.esp";
    private const string Cell = "000802:Vendor.esp";

    private static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);

    private readonly ScratchDirectory _modFolder = new("medit-unsaved-");
    private readonly UnsavedDocuments _unsaved = new();
    private readonly FakeTimeProvider _clock = new(TimeProvider.System.GetUtcNow());
    private readonly GitSourceAdapter _adapter;

    public UnsavedTextTests()
    {
        _adapter = new GitSourceAdapter(_unsaved, _clock);
        PluginBaselines.InitWithNoRecords(_modFolder);
        Repository.Put(Plugin, new SourceDocument(Npc, "npc_", "VendorNpc", NpcBody("VendorNpc"))).Wrote();
    }

    public void Dispose() => _modFolder.Dispose();

    private ISourceRepository Repository => TestAdapters.Source().OverFolder(TestMod.In(_modFolder), Release);

    private ISourceRepositoryReads Reads =>
        _adapter.Over(new RegisteredPlugin(PluginName, TestMod.Name, Path.Combine(_modFolder, PluginName), TestMod.In(_modFolder), Line: null, PluginStrings.None), Release)
            .Require();

    private static string NpcBody(string editorId) => $"{{\n  \"FormKey\": \"{Npc}\",\n  \"EditorID\": \"{editorId}\"\n}}";

    private static string CellBody(string grid) => $"{{\n  \"FormKey\": \"{Cell}\",\n  \"Grid\": {{\n    \"Point\": \"{grid}\"\n  }}\n}}";

    private string FileOf(string formKey, string recordType) =>
        Repository.DocumentOf(Plugin, new RecordIdentity(formKey, recordType, null)).Value()?.Path
        ?? throw new InvalidOperationException($"Expected a file to hold {formKey}.");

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

    [Fact]
    public void ThePluginSourceFileText_IsTheUnsavedDocumentHandedInItsPlace_AndTheFilesOnceDropped()
    {
        var path = FileOf(Npc, "npc_");
        var relative = Path.GetRelativePath(_modFolder.Path, path);

        _unsaved.Typed(new DocumentChange(path, NpcBody("TypedNpc")));
        var held = _adapter.TextOf(_modFolder.Path, relative);
        _unsaved.Closed(path);
        var dropped = _adapter.TextOf(_modFolder.Path, relative);

        Assert.Equal(NpcBody("TypedNpc"), held);
        Assert.Contains("VendorNpc", dropped, StringComparison.Ordinal);
    }

    [Fact]
    public void TheCellAtAGrid_InASession_IsTheOneWhoseUnsavedTextNamesTheGrid()
    {
        Repository.Put(Plugin, new SourceDocument(Worldspace, "wrld", null, $"{{\n  \"FormKey\": \"{Worldspace}\"\n}}")).Wrote();
        Repository.PutInWorldspace(Plugin, new SourceDocument(Cell, "cell", null, CellBody("9, -9")), Worldspace);

        var session = TestAdapters.Source().WriteSessionOver(TestMod.In(_modFolder), Release, [new DocumentChange(FileOf(Cell, "cell"), CellBody("10, -9"))]);

        Assert.Equal(Cell, session.Repository.GetCellAt(Plugin, Worldspace, 10, -9).Value()?.FormKey);
    }
}
