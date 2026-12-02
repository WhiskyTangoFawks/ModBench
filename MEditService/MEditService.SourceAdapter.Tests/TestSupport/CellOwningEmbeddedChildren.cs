using System.Text;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class CellOwningEmbeddedChildren : IDisposable
{
    private const string PluginName = "Splice.esp";
    protected const string DroppedByTheCodec = "\"NoSuchMember\": 5";
    protected static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    protected static readonly GameRelease Release = GameRelease.Fallout4;

    private readonly ScratchDirectory _modFolder = new("medit-splice-");
    private readonly Fallout4Mod _mod = new(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);

    private readonly Cell _cell;
    private protected readonly Landscape _landscape;
    private protected readonly PlacedObject _persistentRef;
    private protected readonly PlacedObject _temporaryRef;

    protected CellOwningEmbeddedChildren()
    {
        _persistentRef = new PlacedObject(_mod) { EditorID = "PersistRef", Position = new P3Float(1f, 2f, 3f), Scale = 4f };
        _temporaryRef = new PlacedObject(_mod) { EditorID = "TempRef", Position = new P3Float(11f, 22f, 33f), Scale = 1f };
        _landscape = new Landscape(_mod) { EditorID = "CellLandscape" };
        _cell = new Cell(_mod) { EditorID = "InteriorCell", WaterHeight = 100f, Landscape = _landscape };
        _cell.Persistent.Add(_persistentRef);
        _cell.Temporary.Add(_temporaryRef);
        _cell.Temporary.Add(new PlacedObject(_mod) { EditorID = "TempRef2", Position = new P3Float(5f, 6f, 7f), Scale = 1f });

        PluginBaselines.Init(
            _modFolder, PristineFiles());
    }

    public virtual void Dispose() => _modFolder.Dispose();

    private TreeFile[] PristineFiles() =>
    [
        new(CellPath, Serialize(_cell)),
    ];

    private static string Root => PluginSourceRoot.For(PluginName);

    protected string CellPath => PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Cells", "0", "0", PluginSourceRoot.Leaf(_cell)));

    protected static byte[] Serialize(IMajorRecordGetter record) =>
        Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(record, Release));

    protected ISourceRepository Repository =>
        TestAdapters.OpenSourceMod(_modFolder, Release);

    protected static RecordIdentity Identity(IMajorRecordGetter record, string recordType) =>
        new(record.FormKey.ToString(), recordType, record.EditorID);

    protected string FullPath(string relativePath) => Path.Combine(_modFolder, relativePath);

    protected void HandEditDroppedMemberBeside(string relativePath, string anchor)
    {
        var text = File.ReadAllText(FullPath(relativePath));
        var line = text.Split('\n').First(l => l.Contains(anchor, StringComparison.Ordinal));
        var indent = new string(' ', line.Length - line.TrimStart().Length);
        File.WriteAllText(
            FullPath(relativePath),
            text.Replace(line, $"{indent}{DroppedByTheCodec},\n{line}", StringComparison.Ordinal));
    }
}
