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

public abstract class SourceModOfEmbeddedRecords : IDisposable
{
    protected const string PluginName = "Embedded.esp";
    protected static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    protected static readonly GameRelease Release = GameRelease.Fallout4;

    private protected readonly ScratchDirectory _modFolder = new("medit-embedded-");

    private protected readonly Fallout4Mod _mod = new(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);

    private protected readonly Cell _interiorCell;
    private protected readonly PlacedObject _persistentRef;
    private protected readonly PlacedObject _temporaryRef;
    private protected readonly Worldspace _worldspace;
    private protected readonly PlacedObject _topCellRef;
    private protected readonly Cell _exteriorCell;
    private protected readonly PlacedObject _exteriorRef;
    private protected readonly Quest _quest;
    private protected readonly DialogTopic _topic;
    private protected readonly DialogResponses _response;
    private protected readonly DialogResponses _response2;

    protected SourceModOfEmbeddedRecords()
    {
        _persistentRef = new PlacedObject(_mod) { EditorID = "PersistRef", Position = new P3Float(1f, 2f, 3f), Scale = 4f };
        _temporaryRef = new PlacedObject(_mod) { EditorID = "TempRef", Position = new P3Float(11f, 22f, 33f), Scale = 1f };
        _interiorCell = new Cell(_mod) { EditorID = "InteriorCell", WaterHeight = 100f };
        _interiorCell.Persistent.Add(_persistentRef);
        _interiorCell.Temporary.Add(_temporaryRef);

        _topCellRef = new PlacedObject(_mod) { EditorID = "TopCellRef", Position = new P3Float(7f, 8f, 9f), Scale = 6f };
        var topCell = new Cell(_mod) { EditorID = "TopCell", WaterHeight = 5f };
        topCell.Temporary.Add(_topCellRef);
        _worldspace = new Worldspace(_mod) { EditorID = "World", TopCell = topCell };

        _exteriorRef = new PlacedObject(_mod) { EditorID = "ExteriorRef", Position = new P3Float(4f, 5f, 6f), Scale = 2f };
        _exteriorCell = new Cell(_mod) { EditorID = "ExteriorCell", WaterHeight = 50f };
        _exteriorCell.Temporary.Add(_exteriorRef);

        _response = new DialogResponses(_mod) { EditorID = "Response" };
        _response2 = new DialogResponses(_mod) { EditorID = "Response2" };
        _topic = new DialogTopic(_mod) { EditorID = "Topic" };
        _topic.Responses.Add(_response);
        _topic.Responses.Add(_response2);
        _quest = new Quest(_mod) { EditorID = "Quest" };
        _quest.DialogTopics.Add(_topic);

        PluginBaselines.Init(
            _modFolder, TheDocumentsTheWholeModDoorWritesForThisGraph());
    }

    public virtual void Dispose() => _modFolder.Dispose();

    private TreeFile[] TheDocumentsTheWholeModDoorWritesForThisGraph() =>
    [
        new(InteriorCellPath, Serialize(_interiorCell)),
        new(WorldspacePath, Serialize(_worldspace)),
        new(ExteriorCellPath, Serialize(_exteriorCell)),
        new(QuestPath, Serialize(_quest)),
        new(TopicPath, Serialize(_topic)),
        new(ResponsePath(_response), Serialize(_response)),
        new(ResponsePath(_response2), Serialize(_response2)),
    ];

    protected static string Root => PluginSourceRoot.For(PluginName);

    protected string InteriorCellPath =>
        PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Cells", "0", "0", PluginSourceRoot.Leaf(_interiorCell)));

    protected string WorldspacePath =>
        PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Worldspaces", PluginSourceRoot.Leaf(_worldspace)));

    protected string ExteriorCellPath =>
        PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Worldspaces", PluginSourceRoot.Leaf(_worldspace), "0, 0", "0, 0", PluginSourceRoot.Leaf(_exteriorCell)));

    protected string QuestDirectory => Path.Combine(Root, "Quests", PluginSourceRoot.Leaf(_quest));

    protected string QuestPath => PluginSourceRoot.ContainerDocument(QuestDirectory);

    protected string TopicDirectory => Path.Combine(QuestDirectory, "DialogTopics", PluginSourceRoot.Leaf(_topic));

    private string TopicPath => PluginSourceRoot.ContainerDocument(TopicDirectory);

    protected string ResponsePath(DialogResponses response) => Path.Combine(TopicDirectory, "Responses", PluginSourceRoot.Leaf(response) + ".json");

    protected static byte[] Serialize(IMajorRecordGetter record) =>
        Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(record, Release));

    private ISourceRepository? _repository;

    protected ISourceRepository Repository => _repository ??= TheNextOperation;

    protected ISourceRepository TheNextOperation => TestAdapters.OpenSourceMod(_modFolder, Release);

    protected static RecordIdentity Identity(IMajorRecordGetter record, string recordType) =>
        new(record.FormKey.ToString(), recordType, record.EditorID);

    protected string FullPath(string relativePath) => Path.Combine(_modFolder, relativePath);

    public enum Child
    {
        PersistentRef,
        TopCellRef,
    }

    protected (IMajorRecordGetter Record, string RecordType) Embedded(Child child) =>
        child switch
        {
            Child.PersistentRef => (_persistentRef, "refr"),
            Child.TopCellRef => (_topCellRef, "refr"),
            _ => throw new ArgumentOutOfRangeException(nameof(child), child, null),
        };

    public enum FiledChild
    {
        Topic,
        Response,
    }

    protected (IMajorRecordGetter Record, string RecordType, string Path, string Removed) Filed(FiledChild child) =>
        child switch
        {
            FiledChild.Topic => (_topic, "dial", TopicPath, TopicDirectory),
            FiledChild.Response => (_response, "info", ResponsePath(_response), ResponsePath(_response)),
            _ => throw new ArgumentOutOfRangeException(nameof(child), child, null),
        };

    protected void GiveANumberForTheEditorId(string relativePath, string editorId)
    {
        var path = FullPath(relativePath);
        var text = File.ReadAllText(path);
        var edited = text.Replace($"\"EditorID\": \"{editorId}\"", "\"EditorID\": 5", StringComparison.Ordinal);
        Assert.NotEqual(text, edited);
        File.WriteAllText(path, edited);
    }

    protected static (IReadOnlyList<string> Gone, IReadOnlyList<string> Appeared) Difference(
        IReadOnlyList<string> before, IReadOnlyList<string> after) =>
        ([.. before.Except(after)], [.. after.Except(before)]);

    protected SourceDocument WriteAChildInASlotItsOwnerTypeHoldsNone()
    {
        var folder = RecordTypes.For(Release).GroupOf("globalfloat").Require();
        var carrier = Path.Combine(_modFolder, Root, folder, $"Carrier - 00A000_{PluginName}.json");
        Directory.CreateDirectory(Path.GetDirectoryName(carrier).Require());
        File.WriteAllText(
            carrier,
            "{\n  \"MutagenObjectType\": \"GlobalFloat\",\n  \"FormKey\": \"00A000:Embedded.esp\",\n" +
            "  \"Temporary\": [ { \"FormKey\": \"00A001:Embedded.esp\" } ]\n}");
        return new SourceDocument("00A001:Embedded.esp", "refr", null, "{\n  \"FormKey\": \"00A001:Embedded.esp\"\n}");
    }

    protected PlacedObject AddedRef() => new(_mod) { EditorID = "AddedRef", Position = new P3Float(1f, 1f, 1f), Scale = 1f };
}
