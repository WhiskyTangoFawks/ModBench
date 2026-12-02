using System.Text;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class SourceModWithAnUncommittedInit : IDisposable
{
    private const string Plugin = "A.esp";
    protected const string Sha = "ABCDEF0123";
    protected const string Compiled = "0123456789";
    protected const string Was = "plugin-source/A.esp/npc_/A.esp/000001.json";
    protected static readonly PluginAddress Address = new(Plugin, "TestMod");
    private protected readonly ScratchDirectory _modFolder = new("medit-uncommitted-init-");

    protected SourceModWithAnUncommittedInit() =>
        Assert.Null(TestAdapters.Source().Init(
            _modFolder, SourceInits.BuildFile, [([File("npc_/A.esp/000001.json", "{\"was\":1}")], PluginBaselines.Decompiled(Plugin, Sha))],
            [new FileToCopy("textures/a.dds", () => new MemoryStream(Encoding.UTF8.GetBytes("texture")))], commit: false));

    public virtual void Dispose() => _modFolder.Dispose();

    protected ISourceRepository Repository => TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    protected static TreeFile File(string underRoot, string text) => new(underRoot, Encoding.UTF8.GetBytes(text));

    protected string Git(params string[] args) => GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);
}
