using MEditService.LoadOrder;
using MEditService.TestSupport;
using static MEditService.SourceAdapter.Tests.TestSupport.PluginBaselines;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class SourceModInTheInstanceRepository : IDisposable
{
    protected const string Document = "plugin-source/A.esp/npc_/A.esp/000001.json";
    protected static readonly PluginAddress A = new("A.esp", TestMod.Name);
    private protected readonly ScratchDirectory _instance = new("medit-instance-repository-");
    private protected readonly string _sourceFolder;

    protected SourceModInTheInstanceRepository()
    {
        Git("init", "-q", "-b", "main");
        Git("config", "user.name", "Test");
        Git("config", "user.email", "test@localhost");
        File.WriteAllText(Path.Combine(_instance, "modlist.txt"), "+TestMod\n");
        Git("add", "modlist.txt");
        Git("commit", "-q", "-m", "The modlist");
        _sourceFolder = SourceFolderOf(TestMod.Name);
    }

    public virtual void Dispose() => _instance.Dispose();

    protected static SourceFailure? InitInInstanceRepository(string sourceFolder, bool commit, ModFolderManifest? modFolderManifest = null) =>
        TestAdapters.Source().Init(
            sourceFolder, SourceInits.BuildFile, [OneRecordOf("A.esp")], [], commit, heldIn: SourceModIn.InstanceRepository, modFolderManifest: modFolderManifest);

    protected string SourceFolderOf(string mod) => Path.Combine(_instance, "source", mod);

    protected void StageAnotherChange()
    {
        File.AppendAllText(Path.Combine(_instance, "modlist.txt"), "+Another\n");
        Git("add", "modlist.txt");
    }

    protected static string[] Lines(string text) => text.Split('\n', StringSplitOptions.RemoveEmptyEntries);

    protected string Git(params string[] args) => GitProbe.Run(Path.Combine(_instance, ".git"), _instance, args);
}
