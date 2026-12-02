using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class SourceModWithUnsavedText : IDisposable
{
    protected const GameRelease Release = GameRelease.Fallout4;
    protected const string PluginName = "Vendor.esp";
    protected const string Npc = "000800:Vendor.esp";

    protected static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);

    private protected readonly ScratchDirectory _modFolder = new("medit-unsaved-");
    private protected readonly UnsavedDocuments _unsaved = new();
    private protected readonly FakeTimeProvider _clock = new(TimeProvider.System.GetUtcNow());
    private protected readonly GitSourceAdapter _adapter;

    protected SourceModWithUnsavedText()
    {
        _adapter = new GitSourceAdapter(_unsaved, _clock);
        PluginBaselines.InitWithNoRecords(_modFolder);
        Repository.Put(Plugin, new SourceDocument(Npc, "npc_", "VendorNpc", NpcBody("VendorNpc"))).Wrote();
    }

    public virtual void Dispose() => _modFolder.Dispose();

    protected ISourceRepository Repository => TestAdapters.Source().OverFolder(TestMod.In(_modFolder), Release);

    protected static string NpcBody(string editorId) => $"{{\n  \"FormKey\": \"{Npc}\",\n  \"EditorID\": \"{editorId}\"\n}}";

    protected string FileOf(string formKey, string recordType) =>
        Repository.DocumentOf(Plugin, new RecordIdentity(formKey, recordType, null)).Value()?.Path
        ?? throw new InvalidOperationException($"Expected a file to hold {formKey}.");
}
