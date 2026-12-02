using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class SourceModOfAFlatRecord : IDisposable
{
    protected const string PluginName = "Fixture.esp";
    protected const string NpcFormKey = "000800:Fixture.esp";
    protected const string NpcEditorId = "FixtureNpc";
    protected const string NpcBody = "{\n  \"FormKey\": \"000800:Fixture.esp\",\n  \"EditorID\": \"FixtureNpc\"\n}";

    protected static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    protected static readonly RecordIdentity Npc = new(NpcFormKey, "npc_", NpcEditorId);

    private protected readonly ScratchDirectory _modFolder = new("medit-repository-");

    public virtual void Dispose() => _modFolder.Dispose();

    protected ISourceRepository RequireOpened() =>
        TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    protected string NpcGroupFolder
    {
        get
        {
            var documentPath = SourceDocumentPath.Of(_modFolder, PluginName, "npc_", NpcFormKey, NpcEditorId, GameRelease.Fallout4);
            return Path.GetDirectoryName(documentPath)
                ?? throw new InvalidOperationException($"Expected '{documentPath}' to have a parent directory.");
        }
    }

    protected ISourceRepository Opened()
    {
        PluginBaselines.InitWithNoRecords(_modFolder);
        var repository = RequireOpened();
        repository.Put(Plugin, new SourceDocument(NpcFormKey, "npc_", NpcEditorId, NpcBody)).Wrote();
        return repository;
    }
}
