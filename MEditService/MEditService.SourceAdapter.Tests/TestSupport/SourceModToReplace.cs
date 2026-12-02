using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class SourceModToReplace : IDisposable
{
    protected const string Plugin = "A.esp";
    protected const string Sha = "ABCDEF0123";
    protected static readonly PluginAddress Address = new(Plugin, "TestMod");
    private protected readonly ScratchDirectory _modFolder = new("medit-replace-source-");

    protected SourceModToReplace() =>
        TestAdapters.Source().Init(_modFolder, [([File("npc_/A.esp/000001.json", "{\"was\":1}")], PluginBaselines.Decompiled(Plugin))]);

    public virtual void Dispose() => _modFolder.Dispose();

    protected ISourceRepository Repository =>
        TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    protected static TreeFile File(string underRoot, string text) =>
        new(underRoot, System.Text.Encoding.UTF8.GetBytes(text));
}
