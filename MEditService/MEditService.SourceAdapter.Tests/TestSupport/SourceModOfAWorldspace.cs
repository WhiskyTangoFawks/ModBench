using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class SourceModOfAWorldspace : IDisposable
{
    private const GameRelease Release = GameRelease.Fallout4;
    protected const string PluginName = "Vendor.esp";
    protected const string Worldspace = "000800:Vendor.esp";
    protected const string ExteriorCell = "000801:Vendor.esp";

    protected static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);

    private protected readonly ScratchDirectory _modFolder = new("medit-worldspace-");

    public virtual void Dispose() => _modFolder.Dispose();

    protected ISourceRepository Repository => TestAdapters.Source().OverFolder(TestMod.In(_modFolder), Release);

    protected static string Body(string formKey, string? grid = null) =>
        grid == null
            ? $"{{\n  \"FormKey\": \"{formKey}\"\n}}"
            : $"{{\n  \"FormKey\": \"{formKey}\",\n  \"Grid\": {{\n    \"Point\": \"{grid}\"\n  }}\n}}";

    protected SourceDocument InTheTree(string formKey, string recordType, string? grid = null)
    {
        var document = new SourceDocument(formKey, recordType, EditorId: null, Body(formKey, grid));
        Repository.Put(Plugin, document).Wrote();
        return document;
    }
}
