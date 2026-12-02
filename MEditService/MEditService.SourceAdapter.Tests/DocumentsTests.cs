using System.Text;
using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.SourceAdapter.Tests;

public sealed partial class SourceRepositoryEmbeddedTests : IDisposable
{
    private const string PluginName = "Embedded.esp";
    private static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    private static readonly GameRelease Release = GameRelease.Fallout4;

    private readonly ScratchDirectory _modFolder = new("medit-embedded-");

    private readonly Fallout4Mod _mod = new(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);

    private readonly Cell _interiorCell;
    private readonly PlacedObject _persistentRef;
    private readonly PlacedObject _temporaryRef;
    private readonly Worldspace _worldspace;
    private readonly PlacedObject _topCellRef;
    private readonly Cell _exteriorCell;
    private readonly PlacedObject _exteriorRef;
    private readonly Quest _quest;
    private readonly DialogTopic _topic;
    private readonly DialogResponses _response;
    private readonly DialogResponses _response2;

    public SourceRepositoryEmbeddedTests()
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

    public void Dispose() => _modFolder.Dispose();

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

    private static string Root => PluginSourceRoot.For(PluginName);

    private string InteriorCellPath =>
        PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Cells", "0", "0", PluginSourceRoot.Leaf(_interiorCell)));

    private string WorldspacePath =>
        PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Worldspaces", PluginSourceRoot.Leaf(_worldspace)));

    private string ExteriorCellPath =>
        PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Worldspaces", PluginSourceRoot.Leaf(_worldspace), "0, 0", "0, 0", PluginSourceRoot.Leaf(_exteriorCell)));

    private string QuestDirectory => Path.Combine(Root, "Quests", PluginSourceRoot.Leaf(_quest));

    private string QuestPath => PluginSourceRoot.ContainerDocument(QuestDirectory);

    private string TopicDirectory => Path.Combine(QuestDirectory, "DialogTopics", PluginSourceRoot.Leaf(_topic));

    private string TopicPath => PluginSourceRoot.ContainerDocument(TopicDirectory);

    private string ResponsePath(DialogResponses response) => Path.Combine(TopicDirectory, "Responses", PluginSourceRoot.Leaf(response) + ".json");

    private static byte[] Serialize(IMajorRecordGetter record) =>
        Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(record, Release));

    private ISourceRepository? _repository;

    private ISourceRepository Repository => _repository ??= TheNextOperation;

    private ISourceRepository TheNextOperation => TestAdapters.OpenSourceMod(_modFolder, Release);

    private static RecordIdentity Identity(IMajorRecordGetter record, string recordType) =>
        new(record.FormKey.ToString(), recordType, record.EditorID);

    private string FullPath(string relativePath) => Path.Combine(_modFolder, relativePath);

    private void MoveTemporaryRef(Cell from, Cell to)
    {
        from.Temporary.Remove(_temporaryRef);
        to.Temporary.Add(_temporaryRef);
        File.WriteAllBytes(FullPath(InteriorCellPath), Serialize(_interiorCell));
        File.WriteAllBytes(FullPath(ExteriorCellPath), Serialize(_exteriorCell));
    }

    private static string? RootFormKeyWhichTellsAChildsOwnTextFromItsOwnersDocument(string body)
    {
        using var document = JsonDocument.Parse(body);
        return document.RootElement.TryGetProperty("FormKey", out var formKey) ? formKey.GetString() : null;
    }

    public enum Child
    {
        PersistentRef,
        TopCellRef,
    }

    private (IMajorRecordGetter Record, string RecordType) Embedded(Child child) =>
        child switch
        {
            Child.PersistentRef => (_persistentRef, "refr"),
            Child.TopCellRef => (_topCellRef, "refr"),
            _ => throw new ArgumentOutOfRangeException(nameof(child), child, null),
        };

    private static string? RootEditorId(string body)
    {
        using var document = JsonDocument.Parse(body);
        return document.RootElement.GetProperty("EditorID").GetString();
    }

    private static RecordIdentity? IdentityIn(ISourceRepository operation, IMajorRecordGetter record) =>
        operation.RecordByFormKey(Plugin, record.FormKey.ToString()).Value()?.Identity;

    [Theory]
    [InlineData(Child.PersistentRef)]
    [InlineData(Child.TopCellRef)]
    public void AnEmbeddedChild_IsItsOwnText_UnderTheTypeItsSlotHoldsAndItsOwnEditorId(Child child)
    {
        var (record, recordType) = Embedded(child);

        var document = Repository.RecordByFormKey(Plugin, record.FormKey.ToString()).Value().Require();

        Assert.Equal(Identity(record, recordType), document.Identity);
        Assert.Equal(Repository.RecordOf(Plugin, Identity(record, recordType)).Value()?.Body, document.Body);
        Assert.Equal(record.FormKey.ToString(), RootFormKeyWhichTellsAChildsOwnTextFromItsOwnersDocument(document.Body));
        Assert.Equal(record.EditorID, RootEditorId(document.Body));
    }

    [Fact]
    public void AnEmbeddedChild_CarriesTheChildrenItEmbeds()
    {
        var topCell = Repository.RecordByFormKey(Plugin, _worldspace.TopCell.Require().FormKey.ToString()).Value()?.Body;

        Assert.Contains("\"TopCellRef\"", topCell, StringComparison.Ordinal);
    }

    public enum FiledChild
    {
        Topic,
        Response,
    }

    private (IMajorRecordGetter Record, string RecordType, string Path, string Removed) Filed(FiledChild child) =>
        child switch
        {
            FiledChild.Topic => (_topic, "dial", TopicPath, TopicDirectory),
            FiledChild.Response => (_response, "info", ResponsePath(_response), ResponsePath(_response)),
            _ => throw new ArgumentOutOfRangeException(nameof(child), child, null),
        };

    [Theory]
    [InlineData(FiledChild.Topic)]
    [InlineData(FiledChild.Response)]
    public void AQuestsTopicAndATopicsResponse_AreEachTheTextOfAFileOfItsOwn_InTheirContainersDirectory(FiledChild child)
    {
        var (record, recordType, path, _) = Filed(child);

        var document = Repository.RecordByFormKey(Plugin, record.FormKey.ToString()).Value().Require();

        Assert.Equal((Identity(record, recordType), File.ReadAllText(FullPath(path))), (document.Identity, document.Body));
        Assert.Equal(path, Repository.RelativePathOf(Plugin, Identity(record, recordType)).Value());
    }

    [Fact]
    public void AKeyNothingCarries_IsNoRecord()
    {
        Assert.Null(Repository.RecordByFormKey(Plugin, "00FFFF:Embedded.esp").Value());
    }

    [Fact]
    public void AKeyWhoseDocumentIsNoRecordDocument_IsRefusedWithTheReadersWords()
    {
        File.WriteAllText(FullPath(Path.Combine(Root, "Quests", "Broken - 000FFF_Embedded.esp.json")), "[1]");

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.RecordByFormKey(Plugin, "000FFF:Embedded.esp").Stopped());

        Assert.Contains("000FFF:Embedded.esp", refused.Reason, StringComparison.Ordinal);
        Assert.Contains("its root is not a JSON object", refused.Reason, StringComparison.Ordinal);
    }

    private void GiveANumberForTheEditorId(string relativePath, string editorId)
    {
        var path = FullPath(relativePath);
        var text = File.ReadAllText(path);
        var edited = text.Replace($"\"EditorID\": \"{editorId}\"", "\"EditorID\": 5", StringComparison.Ordinal);
        Assert.NotEqual(text, edited);
        File.WriteAllText(path, edited);
    }

    [Fact]
    public void ARecordsEditorIdThatIsNoString_RefusesNamingItsFileAndTheField()
    {
        GiveANumberForTheEditorId(QuestPath, "Quest");

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.RecordByFormKey(Plugin, _quest.FormKey.ToString()).Stopped());

        Assert.Equal((QuestPath, _quest.FormKey.ToString()), (refused.File?.SourceRelativePath, refused.File?.FormKey));
        Assert.Contains("its 'EditorID' is not a string", refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void AChildWhoseEditorIdIsNoString_RefusesNamingItsOwnersFileTheChildAndTheField()
    {
        GiveANumberForTheEditorId(InteriorCellPath, "TempRef");

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.RecordByFormKey(Plugin, _temporaryRef.FormKey.ToString()).Stopped());

        Assert.Equal((InteriorCellPath, _temporaryRef.FormKey.ToString()), (refused.File?.SourceRelativePath, refused.File?.FormKey));
        Assert.Contains($"its 'Temporary' names '{_temporaryRef.FormKey}', whose 'EditorID' is not a string", refused.Reason, StringComparison.Ordinal);
    }

    private void TypeTheInteriorCellsRefsAs(string type) =>
        File.WriteAllText(
            FullPath(InteriorCellPath),
            File.ReadAllText(FullPath(InteriorCellPath)).Replace("\"PlacedObject\"", $"\"{type}\"", StringComparison.Ordinal));

    [Fact]
    public void AChildNoTypeResolves_RefusesNamingItsOwnersFileAndWhy()
    {
        TypeTheInteriorCellsRefsAs("PlacedObjekt");

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.RecordByFormKey(Plugin, _temporaryRef.FormKey.ToString()).Stopped());

        Assert.Equal((InteriorCellPath, _temporaryRef.FormKey.ToString()), (refused.File?.SourceRelativePath, refused.File?.FormKey));
        Assert.Contains("a 'PlacedObjekt', and its slot holds no record type of that name", refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void TheTextGivenForAChildsOwner_DeclaringNoFormKey_IsRefusedNamingTheOwnersFileAndWhatItDeclares()
    {
        var text = File.ReadAllText(FullPath(InteriorCellPath))
            .Replace($"\"FormKey\": \"{_interiorCell.FormKey}\"", "\"FormKey\": \"NotAFormKey\"", StringComparison.Ordinal);
        Assert.Contains("NotAFormKey", text, StringComparison.Ordinal);

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.RecordFromText(Plugin, _temporaryRef.FormKey.ToString(), text).Stopped());

        Assert.Equal($"The text given for {InteriorCellPath} declares NotAFormKey, which is no FormKey.", refused.Reason);
    }

    private SourceFailure ReadingTheTree() => Repository.ReadDocuments(Plugin, tree => tree.Records.ToList()).Stopped();

    [Fact]
    public void AChildNoTypeResolves_RefusesTheTreesRead_NamingItsOwnersFileAndTheFirstSuchChild()
    {
        TypeTheInteriorCellsRefsAs("PlacedObjekt");

        var refused = Assert.IsType<SourceFailure.Unreadable>(ReadingTheTree());

        Assert.Equal((InteriorCellPath, _persistentRef.FormKey.ToString()), (refused.File?.SourceRelativePath, refused.File?.FormKey));
        Assert.Contains("a 'PlacedObjekt', and its slot holds no record type of that name", refused.Reason, StringComparison.Ordinal);
    }

    private void SpellTheTemporaryRefAs(string spelled) =>
        File.WriteAllText(
            FullPath(InteriorCellPath),
            File.ReadAllText(FullPath(InteriorCellPath)).Replace(_temporaryRef.FormKey.ToString(), spelled, StringComparison.Ordinal));

    public enum Spelling
    {
        DelimitedWithAnUnderscore,
        ThePluginInAnotherCase,
    }

    private string Spelled(Spelling spelling) =>
        spelling switch
        {
            Spelling.DelimitedWithAnUnderscore => _temporaryRef.FormKey.ToString().Replace(':', '_'),
            Spelling.ThePluginInAnotherCase => _temporaryRef.FormKey.ToString().ToLowerInvariant(),
            _ => throw new ArgumentOutOfRangeException(nameof(spelling), spelling, null),
        };

    [Theory]
    [InlineData(Spelling.DelimitedWithAnUnderscore)]
    [InlineData(Spelling.ThePluginInAnotherCase)]
    public void AChildSpellingItsFormKeyAnotherWay_IsTheRecordTheCanonicalKeyNames(Spelling spelling)
    {
        SpellTheTemporaryRefAs(Spelled(spelling));

        var found = Repository.RecordByFormKey(Plugin, _temporaryRef.FormKey.ToString()).Value();

        Assert.Equal(_temporaryRef.FormKey.ToString(), found?.FormKey, ignoreCase: true);
        Assert.Equal("TempRef", found?.EditorId);
    }

    [Fact]
    public void AChildDeclaringNoFormKey_RefusesTheTreesRead_NamingItsOwnersFileAndWhatItDeclares()
    {
        SpellTheTemporaryRefAs("NotAFormKey");

        var refused = Assert.IsType<SourceFailure.Unreadable>(ReadingTheTree());

        Assert.Equal(InteriorCellPath, refused.File?.SourceRelativePath);
        Assert.Contains("declares NotAFormKey, which is no FormKey", refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void AChildItsOwnersDocumentHoldsTwice_IsRefusedAsAClaimOfThatDocument()
    {
        _interiorCell.Temporary.Add(_temporaryRef);
        File.WriteAllBytes(FullPath(InteriorCellPath), Serialize(_interiorCell));

        var refused = Assert.IsType<SourceFailure.Ambiguous>(Repository.RecordOf(Plugin, Identity(_temporaryRef, "refr")).Stopped());

        Assert.Equal(new ClaimedFormKey(_temporaryRef.FormKey.ToString(), [InteriorCellPath]), refused.Claim);
        Assert.StartsWith($"'{InteriorCellPath}' holds {_temporaryRef.FormKey} more than once.", refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void AContainerOneOfWhoseChildrenCarriesItsFormKey_IsRefusedAsAClaimOfThatDocument()
    {
        var path = FullPath(InteriorCellPath);
        File.WriteAllText(
            path, File.ReadAllText(path).Replace(_temporaryRef.FormKey.ToString(), _interiorCell.FormKey.ToString(), StringComparison.Ordinal));

        var refused = Assert.IsType<SourceFailure.Ambiguous>(Repository.RecordOf(Plugin, Identity(_interiorCell, "cell")).Stopped());

        Assert.Equal(new ClaimedFormKey(_interiorCell.FormKey.ToString(), [InteriorCellPath]), refused.Claim);
    }

    public enum Contained
    {
        APlacedReferenceInItsCell,
        ATopCellInItsWorldspace,
        ATopicInItsQuest,
        AResponseInItsTopic,
        AQuestOfADocumentOfItsOwn,
    }

    private (RecordIdentity Child, DocumentContainment? Container) Containment(Contained contained) =>
        contained switch
        {
            Contained.APlacedReferenceInItsCell => (Identity(_persistentRef, "refr"), new DocumentContainment(_interiorCell.FormKey.ToString(), "cell", "Persistent")),
            Contained.ATopCellInItsWorldspace => (Identity(_worldspace.TopCell.Require(), "cell"), new DocumentContainment(_worldspace.FormKey.ToString(), "wrld", "TopCell")),
            Contained.ATopicInItsQuest => (Identity(_topic, "dial"), new DocumentContainment(_quest.FormKey.ToString(), "qust", "DialogTopics")),
            Contained.AResponseInItsTopic => (Identity(_response, "info"), new DocumentContainment(_topic.FormKey.ToString(), "dial", "Responses")),
            Contained.AQuestOfADocumentOfItsOwn => (Identity(_quest, "qust"), null),
            _ => throw new ArgumentOutOfRangeException(nameof(contained), contained, null),
        };

    [Theory]
    [InlineData(Contained.APlacedReferenceInItsCell)]
    [InlineData(Contained.ATopCellInItsWorldspace)]
    [InlineData(Contained.ATopicInItsQuest)]
    [InlineData(Contained.AResponseInItsTopic)]
    [InlineData(Contained.AQuestOfADocumentOfItsOwn)]
    public void ARecordsContainer_IsTheRecordCarryingItOrWhoseDirectoryHoldsItsSlotsFolder_AndTheSlotItSitsIn(Contained contained)
    {
        var (child, container) = Containment(contained);

        Assert.Equal(container, Repository.ContainerOf(Plugin, child).Value());
    }

    private void GiveTheInteriorCellsDocumentNoFormKey()
    {
        var path = FullPath(InteriorCellPath);
        File.WriteAllText(path, File.ReadAllText(path).Replace(_interiorCell.FormKey.ToString(), "NotAFormKey", StringComparison.Ordinal));
    }

    [Fact]
    public void TheContainerOfAChildWhoseOwnerDocumentNamesNoRecord_IsRefusedWithTheReadersWords()
    {
        GiveTheInteriorCellsDocumentNoFormKey();

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.ContainerOf(Plugin, Identity(_temporaryRef, "refr")).Stopped());

        Assert.Contains("names no document of its own", refused.Reason, StringComparison.Ordinal);
    }

    private const string FreeFormKey = "000F00:Embedded.esp";

    private static (IReadOnlyList<string> Gone, IReadOnlyList<string> Appeared) Difference(
        IReadOnlyList<string> before, IReadOnlyList<string> after) =>
        ([.. before.Except(after)], [.. after.Except(before)]);

    private void Rekey(RecordIdentity identity) =>
        Repository.SaveChanges(Repository.ChangesToRekey(Plugin, identity, FreeFormKey)).Wrote();

    public static TheoryData<string, Func<ISourceRepository, SourceDocument, RepositoriesLib.Answer<SourceChanges, SourceFailure>>> ChangesToAChildNoTypeHolds => new()
    {
        { "a rewrite", (repository, child) => repository.ChangesToRewrite(Plugin, child) },
        { "a rekey", (repository, child) => repository.ChangesToRekey(Plugin, child.Identity, FreeFormKey) },
    };

    private SourceDocument WriteAChildInASlotItsOwnerTypeHoldsNone()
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

    private static void AssertRefusedAsAChildItsOwnersTextDoesNotCarry(SourceFailure.NotCarried refused)
    {
        Assert.Contains("its own text does not carry it", refused.Reason, StringComparison.Ordinal);
        Assert.EndsWith(
            "If nothing outside Modbench changed that file, this is a defect — please report it; otherwise relaunch mEdit so the record index re-reads the tree.",
            refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void EveryChildAskedInOneOperation_IsFound_EmbeddedOrInAFileOfItsOwn()
    {
        var repository = Repository;
        IMajorRecordGetter[] children = [_persistentRef, _temporaryRef, _topCellRef, _exteriorRef, _topic, _response, _response2];

        var named = children.Select(child => repository.RecordByFormKey(Plugin, child.FormKey.ToString()).Value()?.EditorId);

        Assert.Equal(children.Select(child => child.EditorID), named);
    }

    [Fact]
    public void AChildAHandEditMovedToAnotherOwnerWithinOneOperation_IsFoundAtTheNewOwner_NotFromTheMapBuiltBeforeTheMove()
    {
        var repository = Repository;
        Assert.NotNull(repository.RecordOf(Plugin, Identity(_temporaryRef, "refr")).Value());

        MoveTemporaryRef(_interiorCell, _exteriorCell);

        var found = repository.RecordOf(Plugin, Identity(_temporaryRef, "refr")).Value();
        Assert.NotNull(found);
        Assert.Equal(_temporaryRef.FormKey.ToString(), RootFormKeyWhichTellsAChildsOwnTextFromItsOwnersDocument(found.Body));
        Assert.Equal(
            Path.GetRelativePath(_modFolder, FullPath(ExteriorCellPath)),
            repository.RelativePathOf(Plugin, Identity(_temporaryRef, "refr")).Value());
    }

    [Fact]
    public void AChildMovedTwiceWithinOneOperation_IsAbsent_NeverAtTheOwnerThatLostIt()
    {
        var repository = Repository;
        Assert.NotNull(repository.RelativePathOf(Plugin, Identity(_temporaryRef, "refr")).Value());
        MoveTemporaryRef(_interiorCell, _exteriorCell);
        Assert.NotNull(repository.RelativePathOf(Plugin, Identity(_temporaryRef, "refr")).Value());

        MoveTemporaryRef(_exteriorCell, _interiorCell);

        Assert.Null(repository.RelativePathOf(Plugin, Identity(_temporaryRef, "refr")).Value());
    }

    [Fact]
    public void AChildInsideADocumentOfAPathAmbiguousGroup_IsInThatDocument_ThoughGlobalsMapsToFourTypesSoOnlyTheDocumentNamesItsOwn()
    {
        var child = WriteAChildInASlotItsOwnerTypeHoldsNone();

        Assert.Equal(
            Path.Combine(Root, RecordTypes.For(Release).GroupOf("globalfloat").Require(), $"Carrier - 00A000_{PluginName}.json"),
            Repository.RelativePathOf(Plugin, child.Identity).Value());
    }

    private static SourceDocument ANewChild(IMajorRecordGetter record, string recordType) =>
        new(record.FormKey.ToString(), recordType, record.EditorID, RecordTextCodec.SerializeToText(record, Release));

    private PlacedObject AddedRef() => new(_mod) { EditorID = "AddedRef", Position = new P3Float(1f, 1f, 1f), Scale = 1f };

    [Fact]
    public void AKeyADocumentNamesOutsideEveryEmbedSlot_HasNoOwner_ForAFormKeyAnywhereElseIsAReferenceNotAChild()
    {
        var quest = File.ReadAllText(FullPath(QuestPath));
        File.WriteAllText(
            FullPath(QuestPath),
            quest.TrimEnd().TrimEnd('}') + ",\n  \"NotAChild\": { \"FormKey\": \"00A001:Embedded.esp\" }\n}");

        var identity = new RecordIdentity("00A001:Embedded.esp", "refr", "Absent");

        Assert.Null(Repository.RelativePathOf(Plugin, identity).Value());
        Assert.StartsWith(
            "No document in Embedded.esp's tree holds 00A001:Embedded.esp, so there is none to remove.", Repository.Remove(Plugin, identity).Failed().Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void AChildAnotherToolMovedBetweenTwoOperations_IsAtItsNewOwner()
    {
        Assert.NotNull(Repository.RelativePathOf(Plugin, Identity(_temporaryRef, "refr")).Value());

        MoveTemporaryRef(_interiorCell, _exteriorCell);

        Assert.Equal(
            Path.GetRelativePath(_modFolder, FullPath(ExteriorCellPath)),
            TheNextOperation.RelativePathOf(Plugin, Identity(_temporaryRef, "refr")).Value());
    }

    [Fact]
    public void AChildInADocumentAnotherToolAddedBetweenTwoOperations_IsFound()
    {
        var added = new PlacedObject(_mod) { EditorID = "AddedRef", Position = new P3Float(1f, 1f, 1f), Scale = 1f };
        Assert.Null(IdentityIn(Repository, added));

        var cell = new Cell(_mod) { EditorID = "AddedCell" };
        cell.Temporary.Add(added);
        var path = FullPath(PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Cells", "0", "0", PluginSourceRoot.Leaf(cell))));
        Directory.CreateDirectory(Path.GetDirectoryName(path) ?? throw new InvalidOperationException($"Expected '{path}' to have a parent directory."));
        File.WriteAllBytes(path, Serialize(cell));

        Assert.Equal(
            new RecordIdentity(added.FormKey.ToString(), "refr", "AddedRef"),
            TheNextOperation.RecordByFormKey(Plugin, added.FormKey.ToString()).Value()?.Identity);
    }

    [Fact]
    public void AChildAnotherToolRewroteUnderAnotherEditorIdBetweenTwoOperations_HasTheNewEditorId()
    {
        Assert.Equal("TempRef", IdentityIn(Repository, _temporaryRef)?.EditorId);

        _temporaryRef.EditorID = "RewrittenRef";
        File.WriteAllBytes(FullPath(InteriorCellPath), Serialize(_interiorCell));

        Assert.Equal("RewrittenRef", IdentityIn(TheNextOperation, _temporaryRef)?.EditorId);
    }

    [Fact]
    public void AChildWhoseFormKeyAnotherToolWroteThroughAJsonEscape_IsInItsOwner()
    {
        var formKey = _temporaryRef.FormKey.ToString();
        var escaped = $"\"{formKey.Replace(":", "\\u003A", StringComparison.Ordinal)}\"";
        var text = File.ReadAllText(FullPath(InteriorCellPath));
        File.WriteAllText(FullPath(InteriorCellPath), text.Replace($"\"{formKey}\"", escaped, StringComparison.Ordinal));

        Assert.Contains(escaped, File.ReadAllText(FullPath(InteriorCellPath)), StringComparison.Ordinal);
        Assert.Equal(
            Path.GetRelativePath(_modFolder, FullPath(InteriorCellPath)),
            Repository.RelativePathOf(Plugin, Identity(_temporaryRef, "refr")).Value());
    }

    [Fact]
    public void AChild_IsReadFromItsOwnersText_HoweverDeepItNests()
    {
        _topCellRef.EditorID = "Edited";

        var read = Repository.RecordFromText(Plugin, _topCellRef.FormKey.ToString(), RecordTextCodec.SerializeToText(_worldspace, Release)).Value();

        Assert.Equal(new RecordIdentity(_topCellRef.FormKey.ToString(), "refr", "Edited"), read?.Identity);
        Assert.Equal("Edited", RootEditorId(read.Require().Body));
    }

    [Fact]
    public void AChild_IsReadFromItsOwnersText_ThoughTheTextChangedTheOwnersFormKeyToOneNothingHolds()
    {
        _temporaryRef.EditorID = "Edited";
        var text = RecordTextCodec.SerializeToText(_interiorCell, Release)
            .Replace(_interiorCell.FormKey.ToString(), "000FFF:Embedded.esp", StringComparison.Ordinal);

        var read = Repository.RecordFromText(Plugin, _temporaryRef.FormKey.ToString(), text).Value();

        Assert.Equal(new RecordIdentity(_temporaryRef.FormKey.ToString(), "refr", "Edited"), read?.Identity);
    }

    [Fact]
    public void TheTextGivenForAnOwnerThatNoLongerCarriesTheChild_IsRefusedSayingSo()
    {
        _interiorCell.Temporary.Clear();

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.RecordFromText(
            Plugin, _temporaryRef.FormKey.ToString(), RecordTextCodec.SerializeToText(_interiorCell, Release)).Stopped());

        Assert.Equal($"The text given for {InteriorCellPath} does not carry {_temporaryRef.FormKey}.", refused.Reason);
    }

    [Fact]
    public void AChildNoDocumentInTheTreeCarries_IsNoRecord_NotItsOwnersTextReadAsIt()
    {
        var text = File.ReadAllText(FullPath(InteriorCellPath));
        File.Delete(FullPath(InteriorCellPath));

        Assert.Null(Repository.RecordFromText(Plugin, _temporaryRef.FormKey.ToString(), text).Value());
    }

    [Fact]
    public void AChildTwoDocumentsCarry_IsRefusedFromTheTextGivenForEither_NamingBoth()
    {
        _exteriorCell.Temporary.Add(_temporaryRef);
        File.WriteAllBytes(FullPath(ExteriorCellPath), Serialize(_exteriorCell));

        var refused = Assert.IsType<SourceFailure.Ambiguous>(
            Repository.RecordFromText(Plugin, _temporaryRef.FormKey.ToString(), File.ReadAllText(FullPath(InteriorCellPath))).Stopped());

        Assert.Equal(
            new ClaimedFormKey(_temporaryRef.FormKey.ToString(), [InteriorCellPath, ExteriorCellPath]),
            refused.Claim);
    }

    [Fact]
    public void AFileWhosePathAndTextNameNoRecordType_RefusesTheTreesRead_NamingItAndTheFormKeyItDeclares()
    {
        var untyped = Path.Combine(Root, "Untyped", "Gained.json");
        Directory.CreateDirectory(Path.GetDirectoryName(FullPath(untyped)).Require());
        File.WriteAllText(FullPath(untyped), """{"FormKey":"000ABC:Embedded.esp"}""");

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.ReadDocuments(Plugin, tree => tree.Records.ToList()).Stopped());

        Assert.Equal((untyped, "000ABC:Embedded.esp"), (refused.File?.SourceRelativePath, refused.File?.FormKey));
        Assert.Contains("names a record type", refused.Reason, StringComparison.Ordinal);
    }
}

public sealed partial class SourceRepositoryTreeDocumentsTests : IDisposable
{
    private const string PluginName = "Fixture.esp";
    private const string NpcFormKey = "000800:Fixture.esp";
    private const string NpcEditorId = "FixtureNpc";
    private const string NpcBody = "{\n  \"FormKey\": \"000800:Fixture.esp\",\n  \"EditorID\": \"FixtureNpc\"\n}";

    private const string EditedBody = "{\n  \"FormKey\": \"000800:Fixture.esp\",\n  \"EditorID\": \"EditedSinceCompile\"\n}";
    private const string LaterBody = "{\n  \"FormKey\": \"000900:Fixture.esp\",\n  \"EditorID\": \"Later\"\n}";

    private static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    private static readonly GameRelease Release = GameRelease.Fallout4;

    private readonly ScratchDirectory _modFolder = new("medit-tree-documents-");

    public void Dispose() => _modFolder.Dispose();

    private static readonly string NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk =
        Path.Combine("plugin-source", PluginName, "Npcs", $"{NpcEditorId} - 000800_{PluginName}.json");

    private ISourceRepository SourceMod()
    {
        PluginBaselines.Init(
            _modFolder,
            [new TreeFile(NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk, Encoding.UTF8.GetBytes(NpcBody))]);
        return TestAdapters.OpenSourceMod(_modFolder, Release);
    }

    private static (string, string, string?, string) Tuple(SourceDocument document) =>
        (document.FormKey, document.RecordType, document.EditorId, document.Body);

    private static readonly string HeaderRelativePath =
        PluginSourceRoot.HeaderDocument(PluginName);

    private const string HeaderBody = "{\n  \"ModKey\": \"Fixture.esp\",\n  \"MutagenObjectType\": \"Fallout4Mod\"\n}";

    private static string HeaderFormKey => PluginHeader.FormKeyFor(ModKey.FromFileName(PluginName));

    private ISourceRepository SourceModWithHeader()
    {
        PluginBaselines.Init(
            _modFolder,
            [new TreeFile(HeaderRelativePath, Encoding.UTF8.GetBytes(HeaderBody)),
             new TreeFile(NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk, Encoding.UTF8.GetBytes(NpcBody))]);
        return TestAdapters.OpenSourceMod(_modFolder, Release);
    }

    [Fact]
    public void TheTreesDocuments_HoldThePluginHeaderUnderTheFormKeyPluginHeaderComputes()
    {
        var header = TreeDocuments.Of(SourceModWithHeader(), Plugin).SingleOrDefault(d => d.FormKey == HeaderFormKey);

        Assert.NotNull(header);
        Assert.Equal(PluginHeader.RecordType, header.RecordType);
        Assert.Equal(HeaderBody, header.Body);
    }

    [Fact]
    public void TheTreesDocuments_AreEveryDocumentPut()
    {
        var repository = SourceMod();
        var weapon = new SourceDocument("000900:Fixture.esp", "weap", "FixtureWeapon",
            "{\n  \"FormKey\": \"000900:Fixture.esp\",\n  \"EditorID\": \"FixtureWeapon\"\n}");
        var race = new SourceDocument("000A00:Fixture.esp", "race", null,
            "{\n  \"FormKey\": \"000A00:Fixture.esp\"\n}");
        repository.Put(Plugin, weapon).Wrote();
        repository.Put(Plugin, race).Wrote();

        var read = TreeDocuments.Of(repository, Plugin);

        Assert.Equal(
            [(NpcFormKey, "npc_", NpcEditorId, NpcBody), Tuple(weapon), Tuple(race)],
            read.Select(Tuple).OrderBy(t => t.Item1, StringComparer.Ordinal).ToList());
    }

    [Fact]
    public void TheTreesDocuments_DropARecordRemoved()
    {
        var repository = SourceMod();

        repository.Remove(Plugin, new RecordIdentity(NpcFormKey, "npc_", NpcEditorId)).Wrote();

        Assert.Empty(TreeDocuments.Of(repository, Plugin));
    }

    private ISourceRepository SourceModWithNpcDeclaring(string declared)
    {
        var repository = SourceMod();
        var path = Path.Combine(PluginSourceRoot.In(_modFolder, PluginName), "Npcs", Path.GetFileName(NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk));
        File.WriteAllText(path, NpcBody.Replace(NpcFormKey, declared));
        return repository;
    }

    [Fact]
    public void TheTreesDocuments_NameARecordByMutagensSpellingOfItsFormKey_ThoughTheTextDelimitsItWithAnUnderscore()
    {
        var repository = SourceModWithNpcDeclaring("000800_Fixture.esp");

        Assert.Equal([NpcFormKey], TreeDocuments.Of(repository, Plugin).Select(d => d.FormKey).ToList());
        Assert.Equal([NpcFormKey], repository.FormKeysUsed(Plugin).Value().ToList());
    }

    [Fact]
    public void TheTreesDocuments_RefuseADocumentWhoseFormKeyMutagenCannotParse_NamingItAndWhatItDeclares()
    {
        var repository = SourceModWithNpcDeclaring("not-a-formkey");

        var refused = Assert.IsType<SourceFailure.Unreadable>(
            repository.ReadDocuments(Plugin, documents => documents.Records.ToList()).Stopped());

        Assert.Equal(NpcRelativePathSpelledBeforeAnyRepositoryExistsToAsk, refused.File?.SourceRelativePath);
        Assert.Contains("declares not-a-formkey, which is no FormKey", refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void ARecordsDocument_SpellingThePluginInAnotherCase_IsTheRecordTheKeyNames()
    {
        var repository = SourceModWithNpcDeclaring("000800:fixture.esp");

        AssertIsTheNpc(repository.RecordByFormKey(Plugin, NpcFormKey).Value());
    }

    private static void AssertIsTheNpc(SourceDocument? found)
    {
        Assert.Equal(NpcFormKey, found?.FormKey, ignoreCase: true);
        Assert.Equal(("npc_", NpcEditorId), (found?.RecordType, found?.EditorId));
    }

    [Fact]
    public void TheTextGivenForARecord_SpellingThePluginInAnotherCase_IsTheRecordTheKeyNames()
    {
        var repository = SourceMod();

        var found = repository.RecordFromText(Plugin, NpcFormKey, NpcBody.Replace(NpcFormKey, "000800:fixture.esp")).Value();

        AssertIsTheNpc(found);
    }

    [Fact]
    public void TwoDocumentsDeclaringOneFormKey_WithThePluginInDifferentCase_AreRefusedAsAClaimOfBoth()
    {
        var repository = SourceMod();
        var npcsFolder = Path.Combine(PluginSourceRoot.In(_modFolder, PluginName), "Npcs");
        File.WriteAllText(Path.Combine(npcsFolder, "Twin.json"), NpcBody.Replace(NpcFormKey, "000800:fixture.esp"));

        var refused = Assert.IsType<SourceFailure.Ambiguous>(
            repository.ReadDocuments(Plugin, documents => documents.Records.ToList()).Stopped());

        Assert.Equal(2, refused.Claim?.Documents.Count);
        Assert.StartsWith("More than one document in this plugin's source tree holds", refused.Reason, StringComparison.Ordinal);
    }
}

public sealed class SourceRepositoryUnreadableReadsTests : IDisposable
{
    private const string PluginName = "Unreadable.esp";
    private static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    private static readonly GameRelease Release = GameRelease.Fallout4;

    private readonly ScratchDirectory _modFolder = new("medit-unreadable-reads-");
    private readonly Fallout4Mod _mod = new(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);

    public void Dispose() => _modFolder.Dispose();

    private static string Root => PluginSourceRoot.For(PluginName);

    private ISourceRepository SourceMod(params TreeFile[] files)
    {
        PluginBaselines.Init(_modFolder, files);
        return TestAdapters.OpenSourceMod(_modFolder, Release);
    }

    private string Unreadable(string relativePath)
    {
        FileModes.Set(Path.Combine(_modFolder, relativePath), "000");
        return relativePath;
    }

    private (string Path, byte[] Text) CellWithAReference(out PlacedObject reference)
    {
        reference = new PlacedObject(_mod) { EditorID = "Ref" };
        var cell = new Cell(_mod) { EditorID = "Room" };
        cell.Temporary.Add(reference);
        return (
            PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Cells", "0", "0", PluginSourceRoot.Leaf(cell))),
            Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(cell, Release)));
    }

    private static byte[] NpcText(string editorId) =>
        Encoding.UTF8.GetBytes($"{{\"FormKey\": \"000850:{PluginName}\", \"EditorID\": \"{editorId}\"}}");

    private static void AssertStoppedNaming(string relativePath, SourceFailure stopped) =>
        Assert.Contains(relativePath, Assert.IsType<SourceFailure.Inaccessible>(stopped).Reason);

    [Theory, Kind(Kinds.Posix)]
    [InlineData("Hidden - 000850_Unreadable.esp.json")]
    [InlineData("RenamedByHand.json")]
    public void ARecordByFormKey_WhoseDocumentIsUnreadable_NamedForItOrNot_StopsNamingIt(string leaf)
    {
        var npc = Path.Combine(Root, "Npcs", leaf);
        var repository = SourceMod(new TreeFile(npc, NpcText("Hidden")));

        AssertStoppedNaming(Unreadable(npc), repository.RecordByFormKey(Plugin, $"000850:{PluginName}").Stopped());
    }

    [Fact, Kind(Kinds.Posix)]
    public void AnEmbeddedChildByFormKey_WhoseOwnerIsUnreadable_StopsNamingTheOwner()
    {
        var (cellPath, cell) = CellWithAReference(out var reference);
        var repository = SourceMod(new TreeFile(cellPath, cell));

        AssertStoppedNaming(Unreadable(cellPath), repository.RecordByFormKey(Plugin, reference.FormKey.ToString()).Stopped());
    }

    [Fact, Kind(Kinds.Posix)]
    public void AnEmbeddedChildByFormKey_WhoseOwnerTurnsUnreadableAfterTheScan_StopsNamingTheOwner()
    {
        var (cellPath, cell) = CellWithAReference(out var reference);
        var repository = SourceMod(new TreeFile(cellPath, cell));
        Assert.NotNull(repository.RecordByFormKey(Plugin, reference.FormKey.ToString()).Value());

        AssertStoppedNaming(Unreadable(cellPath), repository.RecordByFormKey(Plugin, reference.FormKey.ToString()).Stopped());
    }
}

public sealed class SourceTreeDocumentsTests : IDisposable
{
    private const string PluginName = "TreeDocuments.esp";
    private static readonly PluginAddress Plugin = new(PluginName, TestMod.Name);
    private static readonly GameRelease Release = GameRelease.Fallout4;

    private readonly ScratchDirectory _modFolder = new("medit-treedocuments-");

    private readonly Fallout4Mod _mod = new(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);

    private readonly Cell _interiorCell;
    private readonly PlacedObject _persistentRef;
    private readonly PlacedObject _temporaryRef;
    private readonly Landscape _landscape;
    private readonly Worldspace _worldspace;
    private readonly Cell _topCell;
    private readonly PlacedObject _topCellRef;
    private readonly Quest _quest;
    private readonly DialogTopic _topic;
    private readonly DialogResponses _response;

    private readonly string _interiorCellPath;
    private readonly string _worldspacePath;

    public SourceTreeDocumentsTests()
    {
        _persistentRef = new PlacedObject(_mod) { EditorID = "PersistRef", Position = new P3Float(1f, 2f, 3f), Scale = 4f };
        _temporaryRef = new PlacedObject(_mod) { EditorID = "TempRef", Position = new P3Float(11f, 22f, 33f), Scale = 1f };
        _landscape = new Landscape(_mod) { EditorID = "CellLandscape" };
        _interiorCell = new Cell(_mod) { EditorID = "InteriorCell", WaterHeight = 100f, Landscape = _landscape };
        _interiorCell.Persistent.Add(_persistentRef);
        _interiorCell.Temporary.Add(_temporaryRef);

        _topCellRef = new PlacedObject(_mod) { EditorID = "TopCellRef", Position = new P3Float(7f, 8f, 9f), Scale = 6f };
        _topCell = new Cell(_mod) { EditorID = "TopCell", WaterHeight = 5f };
        _topCell.Temporary.Add(_topCellRef);
        _worldspace = new Worldspace(_mod) { EditorID = "World", TopCell = _topCell };

        _response = new DialogResponses(_mod) { EditorID = "Response" };
        _topic = new DialogTopic(_mod) { EditorID = "Topic" };
        _topic.Responses.Add(_response);
        _quest = new Quest(_mod) { EditorID = "Quest" };
        _quest.DialogTopics.Add(_topic);

        _interiorCellPath = PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Cells", "0", "0", PluginSourceRoot.Leaf(_interiorCell)));
        _worldspacePath = PluginSourceRoot.ContainerDocument(Path.Combine(Root, "Worldspaces", PluginSourceRoot.Leaf(_worldspace)));

        PluginBaselines.Init(
            _modFolder,
            [
                new TreeFile(_interiorCellPath, Serialize(_interiorCell)),
                new TreeFile(_worldspacePath, Serialize(_worldspace)),
                new TreeFile(PluginSourceRoot.ContainerDocument(QuestDirectory), Serialize(_quest)),
                new TreeFile(PluginSourceRoot.ContainerDocument(TopicDirectory), Serialize(_topic)),
                new TreeFile(Path.Combine(TopicDirectory, "Responses", PluginSourceRoot.Leaf(_response) + ".json"), Serialize(_response)),
            ]);
    }

    public void Dispose() => _modFolder.Dispose();

    private static string Root => PluginSourceRoot.For(PluginName);

    private string QuestDirectory => Path.Combine(Root, "Quests", PluginSourceRoot.Leaf(_quest));

    private string TopicDirectory => Path.Combine(QuestDirectory, "DialogTopics", PluginSourceRoot.Leaf(_topic));

    private static byte[] Serialize(IMajorRecordGetter record) =>
        Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(record, Release));

    private ISourceRepository Repository =>
        TestAdapters.OpenSourceMod(_modFolder, Release);

    private Dictionary<string, PluginDocument> Documents() =>
        Repository.ReadDocuments(
                Plugin, tree => tree.Records.ToDictionary(document => document.FormKey, document => document, StringComparer.Ordinal))
            .Value();

    private List<IMajorRecordGetter> EveryEmbeddedChild() =>
        [_persistentRef, _temporaryRef, _landscape, _topCell, _topCellRef];

    [Fact]
    public void AHeaderThatIsNoJsonDocument_IsAnUnreadableFile_ThatDecompileRepairs()
    {
        File.WriteAllText(Path.Combine(_modFolder, PluginSourceRoot.HeaderDocument(PluginName)), "{not json");

        var failure = Assert.IsType<SourceFailure.Unreadable>(Repository.ReadDocuments(Plugin, tree => tree.Header).Stopped());

        Assert.True(failure.DecompileRepairs);
    }

    [Fact]
    public void AnUnreadableFile_EndsItsMessageInOneSentenceEndingPeriod()
    {
        File.WriteAllText(Path.Combine(_modFolder, PluginSourceRoot.HeaderDocument(PluginName)), "{not json");

        var failure = Assert.IsType<SourceFailure.Unreadable>(Repository.ReadDocuments(Plugin, tree => tree.Header).Stopped());

        Assert.Matches(@"[^.]\.\z", failure.Reason);
    }

    [Fact]
    public void EveryRecordTheFixtureEmbedsInAnother_ReadsBackAsItsOwnDocument()
    {
        var documents = Documents();

        Assert.Equal(
            EveryEmbeddedChild().Select(child => child.EditorID),
            EveryEmbeddedChild()
                .Where(child => documents.ContainsKey(child.FormKey.ToString()))
                .Select(child => child.EditorID));
    }

    [Fact]
    public void AQuestsTopicAndTheTopicsResponse_ReadBackFromTheirOwnFiles_EachHeldByItsContainer()
    {
        var documents = Documents();

        Assert.Equal(
            [new ChildRecord(_topic.FormKey.ToString(), "DialogTopics", 0)],
            documents[_quest.FormKey.ToString()].Contents);
        Assert.Equal(
            [new ChildRecord(_response.FormKey.ToString(), "Responses", 0)],
            documents[_topic.FormKey.ToString()].Contents);
        Assert.Equal(("dial", "info"), (documents[_topic.FormKey.ToString()].RecordType, documents[_response.FormKey.ToString()].RecordType));
    }

    [Fact]
    public void AWorldspace_ListsTheTopCellItsDocumentEmbeds_AsItsContents()
    {
        Assert.Equal(
            [new ChildRecord(_topCell.FormKey.ToString(), "TopCell", 0)],
            Documents()[_worldspace.FormKey.ToString()].Contents);
    }

    [Fact]
    public void AChildInASingleValueSlot_IsTheSameBytesTheRepositorysGetAnswers()
    {
        var landscape = _landscape.FormKey.ToString();
        var document = Repository.RecordOf(Plugin, new RecordIdentity(landscape, "land", _landscape.EditorID)).Value()
            ?? throw new InvalidOperationException("Expected the landscape to have a source document.");

        Assert.Equal(document.Body, Documents()[landscape].Text);
    }

    [Fact]
    public void AnInteriorCell_SitsInTheBlockAndSubBlockItsDirectoriesAreNumbered()
    {
        var room = new Cell(_mod) { EditorID = "NumberedRoom" };
        var directory = Path.Combine(_modFolder, Root, "Cells", "3", "7", PluginSourceRoot.Leaf(room));
        Directory.CreateDirectory(directory);
        File.WriteAllBytes(PluginSourceRoot.ContainerDocument(directory), Serialize(room));

        Assert.Equal(CellStructure.Interior(3, 7), Documents()[room.FormKey.ToString()].Cell);
    }

    [Fact]
    public void AMemberNoRecordTypeDeclares_SurvivesAHandEditIntoAnEmbeddedChild()
    {
        var file = Path.Combine(_modFolder, _interiorCellPath);
        File.WriteAllText(
            file,
            File.ReadAllText(file).Replace(
                "\"EditorID\": \"TempRef\"",
                "\"EditorID\": \"TempRef\",\n      \"NoSuchMember\": 5",
                StringComparison.Ordinal));

        Assert.Contains(
            "\"NoSuchMember\": 5",
            Documents()[_temporaryRef.FormKey.ToString()].Text,
            StringComparison.Ordinal);
    }
}

public sealed partial class EmbeddedChildEditTests
{
    [Fact]
    public void AnEmbeddedChildsText_CarriesAMemberOfTheChildTheCodecWouldDrop()
    {
        HandEditDroppedMemberBeside(CellPath, "\"PersistRef\"");

        var body = Repository.RecordOf(Plugin, Identity(_persistentRef, "refr")).Value()?.Body;

        Assert.NotNull(body);
        Assert.Equal(_persistentRef.FormKey.ToString(), RootFormKeyOf(body));
        Assert.Contains(DroppedByTheCodec, body, StringComparison.Ordinal);
    }
}

public sealed partial class SourceRepositoryDocumentTests
{
    [Fact]
    public void AFlatRecordTheTreeHolds_IsItsOwnText()
    {
        var document = Opened().RecordOf(Plugin, Npc).Value();

        Assert.NotNull(document);
        Assert.Equal(NpcBody, document.Body);
        Assert.Equal(NpcFormKey, document.FormKey);
        Assert.Equal("npc_", document.RecordType);
    }

    [Fact]
    public void ARecordNoFileHolds_HasNoText()
    {
        Assert.Null(Opened().RecordOf(Plugin, new RecordIdentity("000801:Fixture.esp", "npc_", "Absent")).Value());
    }

    [Fact]
    public void ARecordTwoFilesInItsGroupFolderClaim_IsRefused_ForAFormKeyIsUniqueInAModSoEitherAnswerIsAGuess()
    {
        var repository = Opened();
        File.WriteAllText(Path.Combine(NpcGroupFolder, $"AnImpostor - 000800_{PluginName}.json"), NpcBody);

        var refusal = Assert.IsType<SourceFailure.Ambiguous>(repository.RecordOf(Plugin, new RecordIdentity(NpcFormKey, "npc_", "NeitherName")).Stopped());

        Assert.Contains(NpcFormKey, refusal.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void TheHeadersText_IsTheRootRecordDocument()
    {
        Init(
            new TreeFile(
                PluginSourceRoot.HeaderDocument(PluginName),
                System.Text.Encoding.UTF8.GetBytes("{\"MasterReferences\": []}")));
        var repository = RequireOpened();

        var header = new RecordIdentity($"000000:{PluginName}", "header", null);

        Assert.Equal("{\"MasterReferences\": []}", repository.RecordOf(Plugin, header).Value()?.Body);
    }

    [Theory]
    [InlineData("this is not a document", $"The source of {NpcFormKey} in {PluginName} ({TestMod.Name}) is not a readable document.")]
    [InlineData(NpcBody, null)]
    public void WhyARecordsTextIsUnreadable_IsThatItIsNoDocument(string text, string? reason)
    {
        Assert.Equal(reason, Opened().WhyUnreadable(Plugin, Npc, text)?.Reason);
    }
}

public sealed partial class SourceRepositoryPluginNamedInAnotherCaseTests
{
    [Fact]
    public void EachDocumentOfTheTree_IsReadForThePluginNamedInAnotherCase()
    {
        Assert.Equal([HeaderBody, NpcBody], TreeDocuments.Of(Repository, Recased).Select(document => document.Body));
    }
}
