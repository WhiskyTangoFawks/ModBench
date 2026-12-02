using System.Text;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class SourceModOfOneNpcAndAHeader : IDisposable
{
    protected const string PluginName = "Fixture.esp";
    protected const string NpcFormKey = "000800:Fixture.esp";
    protected const string NpcEditorId = "FixtureNpc";
    protected const string NpcBody = "{\n  \"FormKey\": \"000800:Fixture.esp\",\n  \"EditorID\": \"FixtureNpc\"\n}";

    protected static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    protected static readonly GameRelease Release = GameRelease.Fallout4;

    private protected readonly ScratchDirectory _modFolder = new("medit-tree-documents-");

    public virtual void Dispose() => _modFolder.Dispose();

    protected static readonly string NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk =
        Path.Combine("plugin-source", PluginName, "Npcs", $"{NpcEditorId} - 000800_{PluginName}.json");

    protected ISourceRepository SourceMod()
    {
        PluginBaselines.Init(
            _modFolder,
            [new TreeFile(NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk, Encoding.UTF8.GetBytes(NpcBody))]);
        return TestAdapters.OpenSourceMod(_modFolder, Release);
    }

    protected ISourceRepository SourceModWithNpcDeclaring(string declared)
    {
        var repository = SourceMod();
        var path = Path.Combine(PluginSourceRoot.In(_modFolder, PluginName), "Npcs", Path.GetFileName(NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk));
        File.WriteAllText(path, NpcBody.Replace(NpcFormKey, declared));
        return repository;
    }
}
