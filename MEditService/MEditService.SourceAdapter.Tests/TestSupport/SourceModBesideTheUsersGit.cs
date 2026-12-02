using MEditService.Codec.Serialization;
using MEditService.TestSupport;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class SourceModBesideTheUsersGit
{
    protected const string Plugin = "Test.esp";
    protected const string Document = "plugin-source/Test.esp/npc_/Test.esp/000001.json";

    protected static ScratchDirectory SourceMod()
    {
        var modFolder = new ScratchDirectory("medit-users-git-");
        PluginBaselines.Init(modFolder, [new TreeFile(Document, "{\"a\":1}"u8.ToArray())]);
        return modFolder;
    }

    protected static string IndexOf(string modFolder) => Path.Combine(modFolder, ".git", "index");
}
