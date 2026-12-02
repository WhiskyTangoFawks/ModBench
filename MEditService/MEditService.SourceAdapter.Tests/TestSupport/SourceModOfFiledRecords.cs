using System.Text;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class SourceModOfFiledRecords : IDisposable
{
    protected const string PluginName = "Filed.esp";
    protected const string Origin = "FiledMod";
    protected static readonly PluginAddress Plugin = new(PluginName, Origin);
    protected static readonly GameRelease Release = GameRelease.Fallout4;
    protected static readonly RecordIdentity Npc = new("000800:Filed.esp", "npc_", "FiledNpc");
    protected static readonly RecordIdentity Room = new("000801:Filed.esp", "cell", "FiledRoom");
    protected static readonly RecordIdentity Placed = new("000802:Filed.esp", "refr", "FiledRef");
    protected static readonly RecordIdentity Header = new("000000:Filed.esp", PluginHeader.RecordType, EditorId: null);

    protected static readonly string NpcDocument = Path.Combine(PluginSourceRoot.For(PluginName), "Npcs", "FiledNpc - 000800_Filed.esp.json");
    private static readonly string RoomDocument = PluginSourceRoot.ContainerDocument(
        Path.Combine(PluginSourceRoot.For(PluginName), "Cells", "0", "0", "FiledRoom - 000801_Filed.esp"));
    protected static readonly string GroupMetadata = Path.Combine(PluginSourceRoot.For(PluginName), "Cells", "GroupRecordData.json");

    private protected readonly ScratchDirectory _modFolder = new("medit-file-of-a-record-");

    protected SourceModOfFiledRecords() => InitFiledIn(_modFolder);

    public virtual void Dispose() => _modFolder.Dispose();

    protected static void InitFiledIn(string modFolder) =>
        PluginBaselines.Init(modFolder, [
            new TreeFile(PluginSourceRoot.HeaderDocument(PluginName), "{\"MasterReferences\": []}"u8.ToArray()),
            new TreeFile(NpcDocument, "{\"FormKey\": \"000800:Filed.esp\", \"EditorID\": \"FiledNpc\"}"u8.ToArray()),
            new TreeFile(GroupMetadata, "{}"u8.ToArray()),
            new TreeFile(RoomDocument, RoomText()),
        ]);

    private static byte[] RoomText()
    {
        var room = new Cell(FormKey.Factory(Room.FormKey), Fallout4Release.Fallout4) { EditorID = Room.EditorId };
        room.Temporary.Add(new PlacedObject(FormKey.Factory(Placed.FormKey), Fallout4Release.Fallout4) { EditorID = Placed.EditorId });
        return Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(room, Release));
    }

    protected string NpcFile => Path.Combine(_modFolder, NpcDocument);

    protected string RoomFile => Path.Combine(_modFolder, RoomDocument);

    protected string HeaderFile => Path.Combine(_modFolder, PluginSourceRoot.HeaderDocument(PluginName));

    protected ISourceRepository Repository =>
        TestAdapters.Source().Open(new PluginProvider.FromMod(Origin, _modFolder, _modFolder), Release)
        ?? throw new InvalidOperationException($"Expected '{_modFolder}' to already be a source mod.");

    public enum Filed
    {
        Npc,
        Header,
        Room,
        Placed,
    }
}
