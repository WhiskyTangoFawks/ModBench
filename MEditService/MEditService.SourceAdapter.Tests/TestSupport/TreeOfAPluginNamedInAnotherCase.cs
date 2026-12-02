using System.Text;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class TreeOfAPluginNamedInAnotherCase : IDisposable
{
    protected const string TreeName = "Fixture.esp";
    protected const string NpcFormKey = "000800:Fixture.esp";
    protected static readonly string NpcBody = RecordTextCodec.SerializeToText(
        new Npc(FormKey.Factory(NpcFormKey), Fallout4Release.Fallout4) { EditorID = "FixtureNpc" }, GameRelease.Fallout4);
    protected static readonly string HeaderBody = Encoding.UTF8.GetString(
        HeaderDocument.Write(new Fallout4Mod(ModKey.FromFileName(TreeName), Fallout4Release.Fallout4)));

    protected static readonly PluginAddress AsTreeNamesIt = new(TreeName, TestMod.Name);
    protected static readonly PluginAddress Recased = new("FIXTURE.ESP", TestMod.Name);

    protected static readonly string NpcDocument = Path.Combine(PluginSourceRoot.For(TreeName), "Npcs", "FixtureNpc - 000800_Fixture.esp.json");

    private protected readonly ScratchDirectory _modFolder = new("medit-another-case-");

    protected TreeOfAPluginNamedInAnotherCase() =>
        PluginBaselines.Init(_modFolder, [
            new TreeFile(PluginSourceRoot.HeaderDocument(TreeName), Encoding.UTF8.GetBytes(HeaderBody)),
            new TreeFile(NpcDocument, Encoding.UTF8.GetBytes(NpcBody)),
        ]);

    public virtual void Dispose() => _modFolder.Dispose();

    protected ISourceRepository Repository => TestAdapters.Source().OverFolder(TestMod.In(_modFolder), GameRelease.Fallout4);

    protected string TwinNpcDocument(string twinName) =>
        Path.Combine(PluginSourceRoot.In(_modFolder, twinName), "Npcs", "TwinNpc - 000801_Fixture.esp.json");

    protected void MakeTwinOfTheTreeIn(string twinName)
    {
        var twinNpc = TwinNpcDocument(twinName);
        Directory.CreateDirectory(Path.GetDirectoryName(twinNpc).Require());
        File.WriteAllText(twinNpc, "{\n  \"FormKey\": \"000801:Fixture.esp\",\n  \"EditorID\": \"TwinNpc\"\n}");
    }
}
