using System.Text.Json.Nodes;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests;

public sealed class EveryCheckValidatesTests : IDisposable
{
    private const string NonCompiledPlugin = "NonCompiledPlugin.esp";
    private const string CompiledPlugin = "CompiledPlugin.esp";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _nonCompiledPlugin;
    private readonly LoadOrderEntry _compiledPlugin;
    private readonly string _compiledPluginNpc;
    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly MutagenPluginAdapter _adapter;
    private readonly OpenedIndex _index;

    public EveryCheckValidatesTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("every-check-validates")
            .WithPlugin(NonCompiledPlugin, mod => mod.Npcs.AddNew("NonCompiledPluginNpc"), origin: "NonSourceMod")
            .WithPlugin(CompiledPlugin, mod => npc = mod.Npcs.AddNew("CompiledPluginNpc").FormKey, origin: "SourceMod")
            .BuildScattered();
        _nonCompiledPlugin = _fixture.Plugins.Single(p => p.Name == NonCompiledPlugin);
        _compiledPlugin = _fixture.Plugins.Single(p => p.Name == CompiledPlugin);
        _compiledPluginNpc = npc.ToString();
        SourceMods.Init(_compiledPlugin);
        var clock = new FakeTimeProvider(TimeProvider.System.GetUtcNow() + TimeSpan.FromHours(1));
        _adapter = new MutagenPluginAdapter(clock);
        _index = Indexes.Open(_holder, _adapter, notifications: _notifications, timeProvider: clock);
        Reconcile();
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private void Reconcile() =>
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

    private void CheckAnnouncing(Predicate<INotification> announced) => CheckAnnouncing(announced, Indexes.NextCheckUntil);

    private void CheckThatMayFailAnnouncing(Predicate<INotification> announced) => CheckAnnouncing(announced, Indexes.NextCheckThatMayFailUntil);

    private void CheckAnnouncing(Predicate<INotification> announced, Action<OpenedIndex, Func<bool>, string> nextCheck)
    {
        var before = _notifications.Notifications.Count;
        nextCheck(_index, () => _notifications.Since(before).Any(n => announced(n)), "the check's announcement");
    }

    private void HandEditCompiledPlugin(string editorId = "EditedByHand")
    {
        var document = _index.DocumentOf(_compiledPluginNpc, _compiledPlugin.Key);
        _compiledPlugin.HandEdit(document, document.EditorId ?? "", editorId);
    }

    private void RewriteNonCompiledPlugin(string editorId)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(NonCompiledPlugin), Fallout4Release.Fallout4);
        mod.Npcs.AddNew(editorId);
        mod.WriteToBinary(_nonCompiledPlugin.Path);
    }

    [Fact]
    public void AReconcile_KeepsNoHashOfAFileTheLoadOrderNoLongerNames()
    {
        using (new FileStream(_nonCompiledPlugin.Path, FileMode.Open, FileAccess.Read, FileShare.None))
            Assert.NotNull(_adapter.HashOf(_nonCompiledPlugin.Path));

        _index.Reconcile(_holder, _fixture.DataFolder, [_compiledPlugin], GameRelease.Fallout4, _fixture.InstanceRoot);

        using var held = new FileStream(_nonCompiledPlugin.Path, FileMode.Open, FileAccess.Read, FileShare.None);
        Assert.Null(_adapter.HashOf(_nonCompiledPlugin.Path));
    }

    [Fact]
    public void ALoadOrderThatArrives_LeavesAPluginItKeepsAsLastRead_UntilACheck()
    {
        RewriteNonCompiledPlugin("WrittenByAnotherTool");

        _index.Reconcile(_holder, _fixture.DataFolder, [_nonCompiledPlugin], GameRelease.Fallout4, _fixture.InstanceRoot);
        Assert.Contains(_index.ListedIn(_nonCompiledPlugin.Key), row => row.EditorId == "NonCompiledPluginNpc");

        CheckAnnouncing(PluginChanged(_nonCompiledPlugin));
        Assert.Contains(_index.ListedIn(_nonCompiledPlugin.Key), row => row.EditorId == "WrittenByAnotherTool");
    }

    [Fact]
    public void ACheck_TakesEveryRowOfAPluginWhoseRepositoryAndBinaryWent()
    {
        HandEditCompiledPlugin();
        CheckAnnouncing(RowsChanged(_compiledPluginNpc));

        AnotherTool.Delete(Path.Combine(_compiledPlugin.ModFolderOf(), ".git"));
        File.Delete(_compiledPlugin.Path);
        CheckThatMayFailAnnouncing(PluginChanged(_compiledPlugin));

        Assert.Single(_index.Status.Failures, f => f.Name == _compiledPlugin.Name && f.Origin == _compiledPlugin.Origin);
        Assert.Empty(_index.ListedIn(_compiledPlugin.Key));
        Assert.Null(_index.PluginResponseOf(_compiledPlugin.Key).Require().RowsFrom);
    }

    [Fact]
    public void ACheck_ReindexesANonCompiledPluginBinaryThatCameBack()
    {
        var bytes = File.ReadAllBytes(_nonCompiledPlugin.Path);
        File.Delete(_nonCompiledPlugin.Path);
        CheckAnnouncing(PluginChanged(_nonCompiledPlugin));
        Assert.Empty(_index.ListedIn(_nonCompiledPlugin.Key));

        File.WriteAllBytes(_nonCompiledPlugin.Path, bytes);
        CheckAnnouncing(PluginChanged(_nonCompiledPlugin));

        Assert.Contains(_index.ListedIn(_nonCompiledPlugin.Key), row => row.EditorId == "NonCompiledPluginNpc");
    }

    [Fact]
    public void ACheck_OfABinaryWhoseStampHolds_ReadsNothing()
    {
        using var held = new FileStream(_nonCompiledPlugin.Path, FileMode.Open, FileAccess.Read, FileShare.None);
        Assert.IsType<PluginFailure.Inaccessible>(_adapter.ClaimOf(_nonCompiledPlugin.Path, GameRelease.Fallout4).Failure());

        var announced = _index.AnnouncedByChecks(_notifications, () => _compiledPlugin.RenamedByHand(_index));

        Assert.All(announced, n => Assert.IsType<RowsChangedNotification>(n));
        Assert.Empty(_index.Status.Failures);
    }

    [Fact]
    public void ACheck_OfAPluginHeldWithAFailure_PublishesNothingWhileItsBytesStayTheSame()
    {
        File.WriteAllText(_nonCompiledPlugin.Path, "not a plugin");
        CheckThatMayFailAnnouncing(FailureNamed(NonCompiledPlugin));

        var announced = _index.AnnouncedByChecksWhileAFailureStands(_notifications, () => _compiledPlugin.RenamedByHand(_index));

        Assert.All(announced, n => Assert.IsType<RowsChangedNotification>(n));
    }

    [Fact]
    public void ACheck_OfAPluginWithNoTreeInASourceMod_PublishesNothing()
    {
        var loosePath = Path.Combine(_compiledPlugin.ModFolderOf(), "Loose.esp");
        var loose = new Fallout4Mod(ModKey.FromFileName("Loose.esp"), Fallout4Release.Fallout4);
        loose.Npcs.AddNew("LooseNpc");
        loose.WriteToBinary(loosePath);
        LoadOrderEntry[] plugins = [.. _fixture.Plugins, new("Loose.esp", loosePath, _compiledPlugin.Origin, 2, Enabled: true, Winning: true)];
        _index.Reconcile(_holder, _fixture.DataFolder, plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
        Assert.Contains(
            _index.ListedIn(new PluginAddress("Loose.esp", _compiledPlugin.Origin)), row => row.EditorId == "LooseNpc");

        var announced = _index.AnnouncedByChecks(_notifications, () => _compiledPlugin.RenamedByHand(_index));

        Assert.All(announced, n => Assert.IsType<RowsChangedNotification>(n));
    }

    [Fact]
    public void ACheck_OfATreeThatFailedToRead_AndStandsUnchanged_ReadsNothingOfIt()
    {
        var document = _compiledPlugin.SourceFileOf(_index.DocumentOf(_compiledPluginNpc, _compiledPlugin.Key));
        File.Copy(document, Path.Combine(Path.GetDirectoryName(document).Require(), "Backup.json"));
        CheckAnnouncing(PluginChanged(_compiledPlugin));
        Assert.True(_index.ReadFromItsPluginFileForItsUnreadableSource(_compiledPlugin.Key));

        var announced = _index.AnnouncedByChecks(_notifications, () => Touched(_nonCompiledPlugin));

        Assert.All(announced, n => Assert.IsType<PluginChangedNotification>(n));
        Assert.DoesNotContain(announced, PluginChanged(_compiledPlugin));
        Assert.True(_index.ReadFromItsPluginFileForItsUnreadableSource(_compiledPlugin.Key));
    }

    [Fact]
    public void ACheck_ReadsABinaryThatFailedAgain_OnceItsBytesChange()
    {
        File.WriteAllText(_nonCompiledPlugin.Path, "not a plugin");
        CheckThatMayFailAnnouncing(FailureNamed(NonCompiledPlugin));

        RewriteNonCompiledPlugin("FixedByAnotherTool");
        CheckAnnouncing(PluginChanged(_nonCompiledPlugin));

        Assert.Contains(_index.ListedIn(_nonCompiledPlugin.Key), row => row.EditorId == "FixedByAnotherTool");
        Assert.DoesNotContain(_index.Status.Failures, f => f.Name == NonCompiledPlugin);
    }

    [Fact]
    public void ACheck_ReadsAPluginWhoseModGainedARepository_FromItsTree()
    {
        SourceMods.Init(_nonCompiledPlugin);

        _index.NextCheckUntil(
            () => _index.ReadFromItsPluginSource(_nonCompiledPlugin.Key), "the check's re-derivation of the plugin from its tree");
    }

    [Fact]
    public void ASnapshotThatFirstNamesAPluginsSourceFolder_ReadsThePluginFromItsTree()
    {
        var folder = _nonCompiledPlugin.ModFolderOf();
        IReadOnlyList<LoadOrderEntry> NamingSourceFolder(string? sourceFolder) =>
        [
            .. _fixture.Plugins.Select(p => p == _nonCompiledPlugin
                ? p with { NamedProvider = new PluginProvider.FromMod(p.Origin, folder, sourceFolder) }
                : p),
        ];
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, _fixture.DataFolder, NamingSourceFolder(null), GameRelease.Fallout4);
        SourceMods.Init(_nonCompiledPlugin);

        index.Reconcile(holder, _fixture.DataFolder, NamingSourceFolder(folder), GameRelease.Fallout4);

        Assert.True(index.ReadFromItsPluginSource(_nonCompiledPlugin.Key));
    }
}

public sealed class UnsavedDocumentTests : IDisposable
{
    private const string CompiledPlugin = "CompiledPlugin.esp";
    private const string Absent = "000ABC:Absent.esp";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _compiledPlugin;
    private readonly string _npc;
    private readonly string _race;
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly List<LogEntry> _log = [];
    private readonly ILoggerFactory _loggers;
    private readonly OpenedIndex _index;
    private readonly string _file;

    public UnsavedDocumentTests()
    {
        (FormKey npc, FormKey race) = (default, default);
        _fixture = new PluginFixtureBuilder("unsaved-document")
            .WithPlugin(CompiledPlugin, mod =>
            {
                race = mod.Races.AddNew("PresentRace").FormKey;
                var added = mod.Npcs.AddNew("CompiledPluginNpc");
                added.Race.SetTo(race);
                npc = added.FormKey;
            }, origin: "SourceMod")
            .BuildScattered();
        _compiledPlugin = _fixture.Plugins.Single(p => p.Name == CompiledPlugin);
        (_npc, _race) = (npc.ToString(), race.ToString());
        SourceMods.Init(_compiledPlugin);
        _loggers = LoggerFactory.Create(b => b.AddProvider(new CollectingLoggerProvider(_log)));
        _index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, loggerFactory: _loggers, notifications: _notifications);
        _file = _compiledPlugin.SourceFileOf(_index.DocumentOf(_npc, _compiledPlugin.Key));
    }

    public void Dispose()
    {
        _index.Dispose();
        _loggers.Dispose();
        _fixture.Dispose();
    }

    private string Typed(string from, string to) => File.ReadAllText(_file).Replace(from, to, StringComparison.Ordinal);

    private void Hand(params DocumentChange[] documents) => HandUntil(RowsChanged(_npc), documents);

    private void HandUntil(Predicate<INotification> announced, params DocumentChange[] documents)
    {
        var before = _notifications.Notifications.Count;
        if (documents.Length == 0) _index.CloseUnsaved(_file);
        foreach (var document in documents) _index.TypeUnsaved(document);
        Waits.Reached(() => _notifications.Since(before).Any(n => announced(n)), "the hand-over's announcement");
    }

    private string Relative(string path) => Path.GetRelativePath(_compiledPlugin.ModFolderOf(), path);

    private PluginProblems ProblemsOfCompiledPlugin() => _index.Queries.GetProblems().Value().Single(p => p.Plugin.Name == CompiledPlugin);

    private IReadOnlyList<SourceProblem>? LaterReadFailureOfCompiledPlugin() => LaterReadFailureOf(_index);

    private IReadOnlyList<SourceProblem>? LaterReadFailureOf(OpenedIndex index) =>
        (index.PluginResponseOf(_compiledPlugin.Key) ?? throw new InvalidOperationException($"Expected a row for {CompiledPlugin}.")).LaterReadFailure;

    [Fact]
    public void AHandedDocumentsLinkToAMissingRecord_IsAProblemOnItsFile_AtItsRangeInTheHandedText()
    {
        var handed = "\n\n" + Typed(_race, Absent);

        Hand(new DocumentChange(_file, handed));

        var problem = Assert.Single(ProblemsOfCompiledPlugin().Problems, p => p.TargetFormKey == Absent);
        Assert.Equal(Relative(_file), problem.SourceRelativePath);
        var line = handed.Split('\n').ToList().FindIndex(l => l.Contains(Absent, StringComparison.Ordinal));
        Assert.Equal(line, problem.Range?.Start.Line);
        Assert.NotEqual(0, line);
    }

    [Fact]
    public void AHandedDocumentThatDoesNotParse_IsAnsweredAsItsParseError_OnTheFirstLine_AndNoLink()
    {
        var good = "\n\n" + Typed(_race, Absent);
        Hand(new DocumentChange(_file, good));
        Assert.Contains(ProblemsOfCompiledPlugin().Problems, p => p.TargetFormKey == Absent);

        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, good + ",,"));

        var problems = ProblemsOfCompiledPlugin();
        var stop = Assert.Single(problems.Problems);
        Assert.Null(stop.TargetFormKey);
        Assert.Equal(Ranges.FirstLine, stop.Range);
        Assert.Equal(ProblemsFailureKind.LaterRead, problems.FailureKind);
    }

    [Fact]
    public void ADroppedDocument_OfAFileSettledLongAgo_IsReadFromItsFileAgain()
    {
        File.SetLastWriteTimeUtc(_file, new DateTime(2020, 1, 1, 0, 0, 0, DateTimeKind.Utc));
        _index.SignalChange([new PluginChange(_compiledPlugin.Key, [_file])]);
        Hand(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved\"")));

        Hand();

        Assert.Equal("CompiledPluginNpc", _index.DocumentOf(_npc, _compiledPlugin.Key).EditorId);
    }

    [Fact]
    public void AHandedDocumentThatDoesNotRead_LeavesTheLastGoodRows_AndSaysWhy()
    {
        Hand(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved\"")));

        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved")));

        Assert.Equal("TypedUnsaved", _index.DocumentOf(_npc, _compiledPlugin.Key).EditorId);
        Assert.True(_index.ReadFromItsPluginSource(_compiledPlugin.Key));
        var stop = Assert.Single(LaterReadFailureOfCompiledPlugin() ?? []);
        Assert.Equal(Relative(_file), stop.SourceRelativePath);
        Assert.Contains("is no record document", stop.Message, StringComparison.Ordinal);
        var problems = ProblemsOfCompiledPlugin();
        Assert.Contains(stop.Message, problems.Failure, StringComparison.Ordinal);
        Assert.Equal(ProblemsFailureKind.LaterRead, problems.FailureKind);
        Assert.Contains(problems.Problems, problem => problem.SourceRelativePath == stop.SourceRelativePath && problem.Message == stop.Message);
    }

    [Fact]
    public void AFailedReadWhoseReasonChangesAsITypeOn_IsOneLineInTheLog()
    {
        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved")));
        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"CompiledPluginNpc\",,")));

        lock (_log) Assert.Single(_log, entry => entry.Level == LogLevel.Warning && entry.Message.Contains(Relative(_file), StringComparison.Ordinal));
    }

    [Fact]
    public void AHandedDocumentThatReadsAgain_ClearsTheFailure_AndRefreshesItsRecord()
    {
        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved")));

        Hand(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedAgain\"")));

        Assert.Equal("TypedAgain", _index.DocumentOf(_npc, _compiledPlugin.Key).EditorId);
        Assert.Null(ProblemsOfCompiledPlugin().Failure);
        Assert.Null(LaterReadFailureOfCompiledPlugin());
    }

    [Fact]
    public void AHandedDocumentThatDoesNotRead_WhenTheIndexOpens_LeavesTheRowsItHeld()
    {
        _index.Dispose();
        var holder = new LoadOrderHolder();
        using var reopened = Indexes.Open(holder);
        reopened.Unsaved.Typed(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved")));

        reopened.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

        Assert.True(reopened.ReadFromItsPluginSource(_compiledPlugin.Key));
        Assert.Equal(Relative(_file), Assert.Single(LaterReadFailureOf(reopened) ?? []).SourceRelativePath);
    }

    [Fact]
    public void TheSameTextOnDisk_ReadsItsPluginFile()
    {
        File.WriteAllText(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved"));

        _index.NextCheckUntil(() => _index.ReadFromItsPluginFileForItsUnreadableSource(_compiledPlugin.Key), "the binary read in the tree's place");

        Assert.Null(LaterReadFailureOfCompiledPlugin());
    }

    [Fact]
    public void AHandedDocumentClaimingAnotherRecordsFormKey_LeavesTheLastGoodRows_AndSaysWhy()
    {
        Hand(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved\"")));

        HandUntil(PluginChanged(_compiledPlugin), new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved\"").Replace(_npc, _race, StringComparison.Ordinal)));

        Assert.Equal("TypedUnsaved", _index.DocumentOf(_npc, _compiledPlugin.Key).EditorId);
        Assert.True(_index.ReadFromItsPluginSource(_compiledPlugin.Key));
        Assert.Contains(LaterReadFailureOfCompiledPlugin() ?? [], stop => stop.SourceRelativePath == Relative(_file) && stop.FormKey == _race);
    }

    [Fact]
    public async Task ADisposalDuringAHandOver_IsNotLoggedAsAFailure()
    {
        var disposed = false;
        _notifications.OnPublish = notification =>
        {
            if (notification is not RowsChangedNotification || disposed) return;
            disposed = true;
            _index.Dispose();
            throw new OperationCanceledException();
        };

        _index.Unsaved.Typed(new DocumentChange(_file, Typed("\"CompiledPluginNpc\"", "\"TypedUnsaved\"")));
        var holding = _index.Queries.Hold([new HandedPlugin(_compiledPlugin.Key, [_file], [])], CancellationToken.None);
        Waits.Reached(() => disposed, "the disposal");
        await holding.WaitAsync(Waits.Patience);

        lock (_log) Assert.DoesNotContain(_log, entry => entry.Message.Contains("failed unexpectedly", StringComparison.Ordinal));
    }

    [Fact]
    public void AHandOverThatValidatesCleanly_LeavesAFailureTheCheckSet()
    {
        _notifications.FaultsOn = notification => notification is RowsChangedNotification;
        _compiledPlugin.HandEdit(_index.DocumentOf(_npc, _compiledPlugin.Key), "\"CompiledPluginNpc\"", "\"EditedOnDisk\"");
        _index.SignalChange();
        Waits.Reached(() => _index.Status.State == LoadOrderState.Failed, "the check's failed status");

        _notifications.FaultsOn = null;
        Hand(new DocumentChange(_file, Typed("\"EditedOnDisk\"", "\"TypedUnsaved\"")));

        Assert.Equal(LoadOrderState.Failed, _index.Status.State);
    }
}

public sealed partial class WriteNamingItsFilesTests : IDisposable
{
    private const string Overrides = "Overrides.esp";
    private const string NewFormKey = $"000F20:{ContainerMod.PluginName}";

    private static readonly string[] Relations =
    [
        "SELECT * EXCLUDE (copy_id) FROM mirror.records", "SELECT * FROM mirror.form_references", "SELECT * FROM mirror.holdings", "SELECT * FROM mirror.document_names",
        "SELECT * FROM mirror.cell_location", "SELECT * FROM winners",
    ];

    private readonly ScatteredFixtureData _fixture;
    private readonly ContainerModPlugin.Keys _keys;
    private readonly FormKey _npc;
    private readonly FormKey _quest;
    private readonly FormKey _topic;
    private readonly ScratchDirectory _instances = new("medit-write-naming-its-files-");
    private readonly CountingTreeSource _source = new(TestAdapters.Source());
    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;

    public WriteNamingItsFilesTests()
    {
        var (keys, npc, quest, topic) = (default(ContainerModPlugin.Keys), default(FormKey), default(FormKey), default(FormKey));
        _fixture = new PluginFixtureBuilder("write-naming-its-files")
            .WithPlugin(ContainerMod.PluginName, mod =>
            {
                keys = ContainerModPlugin.AddTo(mod);
                npc = mod.Npcs.AddNew(ContainerMod.NpcEditorId).FormKey;
                var owner = mod.Quests.AddNew("FixtureQuest");
                var held = new DialogTopic(mod) { EditorID = "FixtureTopic" };
                owner.DialogTopics.Add(held);
                (quest, topic) = (owner.FormKey, held.FormKey);
            }, origin: ContainerMod.Origin)
            .WithPlugin(Overrides, (mod, _) => mod.Npcs.Add(new Npc(npc, Fallout4Release.Fallout4) { EditorID = "OverriddenNpc" }), origin: "OverridesMod")
            .BuildScattered()
            .CompiledPlugin();
        (_keys, _npc, _quest, _topic) = (keys, npc, quest, topic);
        _index = Indexes.Open(_holder, source: _source);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, Instance("written"));
    }

    public void Dispose()
    {
        _index.Dispose();
        _instances.Dispose();
        _fixture.Dispose();
    }

    private LoadOrderEntry Container => _fixture.Plugins.Single(plugin => plugin.Name == ContainerMod.PluginName);

    private LoadOrderEntry Overriding => _fixture.Plugins.Single(plugin => plugin.Name == Overrides);

    private string Instance(string name) => Directory.CreateDirectory(Path.Combine(_instances, name)).FullName;

    private static ISourceRepository RepositoryOf(LoadOrderEntry entry) => SourceMods.RepositoryOf(entry);

    private RecordDetail Record(FormKey record, LoadOrderEntry? entry = null) => _index.DocumentOf(record.ToString(), (entry ?? Container).Key);

    private RecordIdentity Identity(FormKey record, LoadOrderEntry? entry = null)
    {
        var held = Record(record, entry);
        return new RecordIdentity(held.FormKey, held.RecordType, held.EditorId);
    }

    private SourceDocument Renamed(FormKey record, string editorId)
    {
        var held = Record(record);
        return new SourceDocument(
            held.FormKey, held.RecordType, editorId,
            Container.SourceTextOf(held).Replace($"\"{held.EditorId}\"", $"\"{editorId}\"", StringComparison.Ordinal));
    }

    private SourceDocument Copied(FormKey record, string formKey, string? editorId = null, Action<JsonObject>? shape = null)
    {
        var held = Record(record);
        var text = Container.SourceTextOf(held).Replace(held.FormKey, formKey, StringComparison.Ordinal)
            .Replace($"\"{held.EditorId}\"", $"\"{editorId ?? held.EditorId}\"", StringComparison.Ordinal);
        var document = JsonNode.Parse(text).Require().AsObject();
        shape?.Invoke(document);
        return new SourceDocument(formKey, held.RecordType, editorId ?? held.EditorId, document.ToJsonString());
    }

    private static (LoadOrderEntry Entry, SourceChanges Made) Saved(LoadOrderEntry entry, Answer<SourceChanges, SourceFailure> changes)
    {
        var made = changes.Value().Under(RepositoryOf(entry).SourceFolder);
        EditSaving.Save(made.Moves.Select(move => (move.From, move.To)), made.Deletions, made.Documents.Select(document => (document.Path, document.Text)));
        return (entry, made);
    }

    private static PluginChange Named((LoadOrderEntry Entry, SourceChanges Made) saved) =>
        new(saved.Entry.Key, [
            .. saved.Made.Moves.SelectMany(move => new[] { move.From, move.To }), .. saved.Made.Deletions,
            .. saved.Made.Documents.Select(document => document.Path)]);

    private static HandedPlugin Handed((LoadOrderEntry Entry, SourceChanges Made) saved) =>
        new(saved.Entry.Key, Named(saved).Files.Require(), [.. saved.Made.Documents.Select(document =>
            new WrittenDocument(document.Path, document.Text, FileStamp.Of(document.Path).Require()))]);

    private static HandedPlugin HandedRenamedAgain(HandedPlugin handed, string editorId) =>
        handed with { Documents = [.. handed.Documents.Select(document => document with { Text = document.Text.Replace("RenamedNpc", editorId, StringComparison.Ordinal) })] };

    private Task<string?> Hold(params HandedPlugin[] written) => _index.Queries.Hold(written, CancellationToken.None);

    private (LoadOrderEntry Entry, SourceChanges Made) NpcRenamed() =>
        Saved(Container, RepositoryOf(Container).ChangesToPut(Container.Key, Renamed(_npc, "RenamedNpc")));

    private void Written((LoadOrderEntry Entry, SourceChanges Made) saved)
    {
        Assert.Null(Hold(Handed(saved)).GetAwaiter().GetResult());
        _index.Settled();
    }

    private void Watched((LoadOrderEntry Entry, SourceChanges Made) saved)
    {
        _index.SignalChange([Named(saved)]);
        Waits.Reached(() => !_index.Status.Validating, "the watch's read");
    }

    private static string RowsIn(string instance) =>
        string.Join("\n", Relations.SelectMany(relation => IndexFiles.Rows(instance, relation).Select(row => $"{relation}: {string.Join(" | ", row)}")));

    private void AssertTheRowsAFreshReadHolds()
    {
        var fresh = Instance("fresh");
        using (Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins, fresh))
            Assert.Equal(RowsIn(fresh), RowsIn(Instance("written")));
    }

    private static readonly Dictionary<string, Func<WriteNamingItsFilesTests, (LoadOrderEntry, SourceChanges)>> Writes = new()
    {
        ["a record created"] = test => Saved(test.Container, RepositoryOf(test.Container).ChangesToPut(test.Container.Key, test.Copied(test._npc, NewFormKey, "CreatedNpc"))),
        ["a record deleted"] = test => Saved(test.Container, RepositoryOf(test.Container).ChangesToRemove(test.Container.Key, test.Identity(test._npc))),
        ["a record renamed"] = test => Saved(test.Container, RepositoryOf(test.Container).ChangesToPut(test.Container.Key, test.Renamed(test._npc, "RenamedNpc"))),
        ["an interior cell created"] = test => Saved(test.Container, RepositoryOf(test.Container).ChangesToPut(test.Container.Key, test.Copied(test._keys.Cell, NewFormKey, "CreatedCell"))),
        ["a cell and its references deleted"] = test => Saved(test.Container, RepositoryOf(test.Container).ChangesToRemove(test.Container.Key, test.Identity(test._keys.EmbedCell))),
        ["a reference put in a cell"] = test => Saved(test.Container, RepositoryOf(test.Container).ChangesToPutChild(
            test.Container.Key, test.Identity(test._keys.EmbedCell), "Temporary", test.Copied(test._keys.TemporaryRef, NewFormKey, "PutRef"))),
        ["a reference moved between cells"] = test => Saved(test.Container, SourceAnswer.Of(
            RepositoryOf(test.Container).ChangesToRemove(test.Container.Key, test.Identity(test._keys.TemporaryRef)).Value()
                .Then(RepositoryOf(test.Container).ChangesToPutChild(
                    test.Container.Key, test.Identity(test._keys.Cell), "Temporary", test.Copied(test._keys.TemporaryRef, test._keys.TemporaryRef.ToString())).Value()))),
        ["a topic put in a quest"] = test => Saved(test.Container, RepositoryOf(test.Container).ChangesToPutChild(
            test.Container.Key, test.Identity(test._quest), "DialogTopics", test.Copied(test._topic, NewFormKey, "PutTopic"))),
        ["a topic deleted"] = test => Saved(test.Container, RepositoryOf(test.Container).ChangesToRemove(test.Container.Key, test.Identity(test._topic))),
        ["an exterior cell created"] = test => Saved(test.Container, RepositoryOf(test.Container).ChangesToPutInWorldspace(
            test.Container.Key, test.Copied(test._keys.Cell, NewFormKey, "ExteriorCell", cell => cell["Grid"] = new JsonObject { ["Point"] = "3, 4" }),
            test._keys.Worldspace.ToString())),
        ["an override deleted, so the master's record wins"] = test => Saved(test.Overriding, RepositoryOf(test.Overriding).ChangesToRemove(
            test.Overriding.Key, test.Identity(test._npc, test.Overriding))),
        ["a record copied as an override"] = test => Saved(test.Overriding, RepositoryOf(test.Overriding).ChangesToPut(
            test.Overriding.Key, test.Copied(test._keys.Cell, test._keys.Cell.ToString()))),
    };

    private static readonly Dictionary<string, Action<WriteNamingItsFilesTests, (LoadOrderEntry, SourceChanges)>> Roads = new()
    {
        ["handed by its writer"] = (test, saved) => test.Written(saved),
        ["named by the watch"] = (test, saved) => test.Watched(saved),
    };

    public static TheoryData<string, string> WriteKindsByRoad()
    {
        TheoryData<string, string> table = [];
        foreach (var write in Writes.Keys) table.Add(write, "handed by its writer");
        table.Add("a reference moved between cells", "named by the watch");
        return table;
    }

    [Theory]
    [MemberData(nameof(WriteKindsByRoad))]
    public void AWrite_LeavesTheRowsAFreshReadOfTheTreeHolds(string write, string road)
    {
        Roads[road](this, Writes[write](this));

        AssertTheRowsAFreshReadHolds();
    }

    [Fact]
    public async Task TheRowsHoldTheHandedDocument_NotAReadOfItsFile()
    {
        await Hold(HandedRenamedAgain(Handed(NpcRenamed()), "HandedNpc"));

        Assert.Equal("HandedNpc", Record(_npc).EditorId);
    }

    [Fact]
    public async Task TheWatchNamingAFileWhoseHandedDocumentsStampHasNotSettled_ReadsItAgain()
    {
        var saved = NpcRenamed();
        await Hold(HandedRenamedAgain(Handed(saved), "HandedNpc"));

        _index.SignalChange([Named(saved)]);
        Waits.Reached(() => !_index.Status.Validating, "the watch's read");

        Assert.Equal("RenamedNpc", Record(_npc).EditorId);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AFileTheWatchNamesInTheTurnThatTakesItsHandedDocument_IsReadFromTheFile(bool watchFirst)
    {
        using var held = new FirstNamedReadHeld();
        _source.BeforeEachNamedRead = held.Before;
        _index.SignalChange([Named(Saved(Overriding, RepositoryOf(Overriding).ChangesToRemove(Overriding.Key, Identity(_npc, Overriding))))]);
        held.Reached.Wait();
        var saved = NpcRenamed();

        if (watchFirst) _index.SignalChange([Named(saved)]);
        var hand = Hold(HandedRenamedAgain(Handed(saved), "HandedNpc"));
        if (!watchFirst) _index.SignalChange([Named(saved)]);
        held.Release.Set();
        await hand;

        Assert.Equal("RenamedNpc", Record(_npc).EditorId);
    }

    private sealed class FirstNamedReadHeld : IDisposable
    {
        private int _reads;

        public ManualResetEventSlim Reached { get; } = new();

        public ManualResetEventSlim Release { get; } = new();

        public void Before()
        {
            if (Interlocked.Increment(ref _reads) != 1) return;
            Reached.Set();
            Release.Wait();
        }

        public void Dispose()
        {
            Release.Set();
            Reached.Dispose();
        }
    }

    [Fact]
    public async Task AHand_IsAnsweredOnlyOnceTheRecordIndexHoldsIt()
    {
        using var reading = new ManualResetEventSlim();
        _source.BeforeEachNamedRead = reading.Wait;

        var hand = Hold(Handed(NpcRenamed()));

        Assert.False(hand.IsCompleted);
        reading.Set();
        Assert.Null(await hand);
        Assert.Equal("RenamedNpc", Record(_npc).EditorId);
    }

    [Fact]
    public async Task AHandForAPluginTheLoadOrderDoesNotHold_IsAnsweredWithWhy()
    {
        var unread = await Hold(new HandedPlugin(new PluginAddress("Absent.esp", "AbsentMod"), [], []));

        Assert.Contains("does not hold Absent.esp", unread, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AHandWhosePluginCannotBeRead_IsAnsweredWithWhy()
    {
        var npc = Container.SourceFileOf(Record(_npc));
        File.WriteAllText(npc, "{ not a document");

        var unread = await Hold(new HandedPlugin(Container.Key, [npc], [new WrittenDocument(npc, "{ not a document", FileStamp.Of(npc).Require())]));

        Assert.Contains(ContainerMod.PluginName, unread, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AHandNamingNoPlugin_IsAnsweredOnceACheckOfTheDiskHasReadIt()
    {
        using var reading = new ManualResetEventSlim();
        Container.HandEdit(Record(_keys.Cell), $"\"{ContainerModPlugin.CellEditorId}\"", "\"EditedByHand\"");
        _source.BeforeNextGitStatus = reading.Wait;

        var hand = _index.Queries.Hold(null, CancellationToken.None);

        Assert.False(hand.IsCompleted);
        reading.Set();
        Assert.Null(await hand);
        Assert.Equal("EditedByHand", Record(_keys.Cell).EditorId);
    }

    [Fact]
    public async Task AHandTheRecordIndexTakesAfterItCloses_IsAnsweredThatItClosed()
    {
        var (queries, handed) = (_index.Queries, Handed(NpcRenamed()));
        _index.Dispose();

        Assert.Contains("closed", await queries.Hold([handed], CancellationToken.None), StringComparison.Ordinal);
    }

    [Fact]
    public async Task AHandBeforeAnyLoadOrder_IsAnsweredThatItWasNotRead()
    {
        using var bare = Indexes.Open(new LoadOrderHolder());

        Assert.Contains("stopped", await bare.Queries.Hold([Handed(NpcRenamed())], CancellationToken.None), StringComparison.Ordinal);
    }

    [Fact]
    public void AWriteNamingItsFiles_ReadsThemAlone_AndNoWholeTree()
    {
        var saved = Writes["a reference moved between cells"](this);
        var (named, wholeReads, wholeStatuses) = (_source.NamedReads, _source.WholeTreeReads, _source.GitStatusAsked);

        Written(saved);

        Assert.Equal((named + 1, wholeReads, wholeStatuses), (_source.NamedReads, _source.WholeTreeReads, _source.GitStatusAsked));
    }

    [Fact]
    public void AWriteThatMakesACellsBlock_NamesItsGroupDocument_SoThePluginIsReadWhole()
    {
        var saved = Writes["an interior cell created"](this);
        var wholeReads = _source.WholeTreeReads;

        Written(saved);

        Assert.True(_source.WholeTreeReads > wholeReads);
    }

    [Fact]
    public void AWriteToARecordAnEarlierWriteMoved_LeavesTheRowsAFreshReadOfTheTreeHolds()
    {
        Written(Saved(Container, RepositoryOf(Container).ChangesToPut(Container.Key, Renamed(_npc, "RenamedNpc"))));

        Written(Saved(Container, RepositoryOf(Container).ChangesToPut(Container.Key, Renamed(_npc, "RenamedAgain"))));

        AssertTheRowsAFreshReadHolds();
    }

    [Fact]
    public void AWriteWhoseNamedReadThrows_IsReadWhole()
    {
        _source.FailNextNamedRead();
        var wholeReads = _source.WholeTreeReads;

        Written(Saved(Container, RepositoryOf(Container).ChangesToPut(Container.Key, Renamed(_npc, "RenamedNpc"))));

        Assert.Equal("RenamedNpc", Record(_npc).EditorId);
        Assert.True(_source.WholeTreeReads > wholeReads);
    }

    [Fact]
    public async Task AHandTakenWhileATurnReadsAnotherWritesFiles_IsAnsweredOnlyOnceItsOwnFilesAreRead()
    {
        var deleteOverride = Saved(Overriding, RepositoryOf(Overriding).ChangesToRemove(Overriding.Key, Identity(_npc, Overriding)));
        var renamedNpc = NpcRenamed();
        using var held = new FirstTwoNamedReadsHeld();
        _source.BeforeEachNamedRead = held.Before;
        _index.SignalChange([Named(deleteOverride)]);
        held.FirstReached.Wait();
        var hand = Hold(Handed(renamedNpc));
        held.First.Set();
        held.SecondReached.Wait();

        Assert.False(hand.IsCompleted);
        held.Second.Set();
        Assert.Null(await hand);
        Assert.Equal("RenamedNpc", Record(_npc).EditorId);
    }

    private sealed class FirstTwoNamedReadsHeld : IDisposable
    {
        private readonly CancellationTokenSource _abandoned = new();
        private int _reads = -1;

        public ManualResetEventSlim FirstReached { get; } = new();

        public ManualResetEventSlim First { get; } = new();

        public ManualResetEventSlim SecondReached { get; } = new();

        public ManualResetEventSlim Second { get; } = new();

        public void Before()
        {
            var read = Interlocked.Increment(ref _reads);
            if (read == 0)
            {
                FirstReached.Set();
                First.Wait(_abandoned.Token);
            }
            if (read == 1)
            {
                SecondReached.Set();
                Second.Wait(_abandoned.Token);
            }
        }

        public void Dispose()
        {
            _abandoned.Cancel();
            _abandoned.Dispose();
            FirstReached.Dispose();
            First.Dispose();
            SecondReached.Dispose();
            Second.Dispose();
        }
    }

    [Fact]
    public void AChangeSignalledNamingFilesTheIndexAlreadyRead_ReadsThemAndNothingMore()
    {
        var saved = Saved(Container, RepositoryOf(Container).ChangesToPut(Container.Key, Renamed(_npc, "RenamedNpc")));
        Written(saved);
        var (sequence, named, wholeReads, statuses) = (_index.Sequence, _source.NamedReads, _source.WholeTreeReads, _source.NamedGitStatusAsked);

        _index.SignalChange([Named(saved)]);
        Waits.Reached(() => !_index.Status.Validating, "the signal's read");

        Assert.Equal((sequence, named + 1, wholeReads, statuses), (_index.Sequence, _source.NamedReads, _source.WholeTreeReads, _source.NamedGitStatusAsked));
    }

    [Fact]
    public void AChangeSignalledNamingAFileEditedByHand_ReadsItAlone()
    {
        var cell = Container.SourceFileOf(Record(_keys.Cell));
        Container.HandEdit(Record(_keys.Cell), $"\"{ContainerModPlugin.CellEditorId}\"", "\"EditedByHand\"");
        var wholeReads = _source.WholeTreeReads;

        _index.SignalChange([new PluginChange(Container.Key, [cell])]);
        Waits.Reached(() => Record(_keys.Cell).EditorId == "EditedByHand", "the hand edit read");

        Assert.Equal(wholeReads, _source.WholeTreeReads);
    }
}

public sealed class WriteReadBackTests : IDisposable
{
    private const string CompiledPlugin = "CompiledPlugin.esp";
    private const string OtherPlugin = "Other.esp";
    private const string NotCompiled = "NotCompiled.esp";
    private static readonly TimeSpan Generous = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan WellInsideThePark = TimeSpan.FromSeconds(5);

    private readonly LoadOrderHolder _holder = new();
    private readonly GatedPluginAdapter _gate = new();
    private readonly FailingCheck _checks;
    private readonly ParkingSource _source = new();
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _compiledPlugin;
    private readonly string _npc;
    private readonly OpenedIndex _index;

    public WriteReadBackTests()
    {
        string npc = "";
        _fixture = new PluginFixtureBuilder("write-read-back")
            .WithPlugin(CompiledPlugin, mod => npc = mod.Npcs.AddNew("CompiledPluginNpc").FormKey.ToString(), origin: "SourceMod")
            .WithPlugin(OtherPlugin, mod => mod.Npcs.AddNew("OtherNpc"), origin: "OtherMod")
            .BuildScattered();
        _compiledPlugin = _fixture.Plugins.Single(p => p.Name == CompiledPlugin);
        _npc = npc;
        SourceMods.Init(_compiledPlugin);
        _checks = new FailingCheck(_gate);
        _index = Indexes.Open(_holder, _checks, source: _source);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
        _compiledPlugin.HandEdit(_index.DocumentOf(_npc, _compiledPlugin.Key), "\"CompiledPluginNpc\"", "\"Written\"");
    }

    public void Dispose()
    {
        _index.Dispose();
        _gate.Dispose();
        _source.Dispose();
        _fixture.Dispose();
    }

    private Task<string?> ReadBack(CancellationToken cancel = default) =>
        _index.Queries.Hold([HandedPlugin.ReadBack(_compiledPlugin.Key)], cancel);

    private Task<string?> CheckOfTheDisk() => _index.Queries.Hold(null, CancellationToken.None);

    private async Task<Task<string?>> ReadBackParked(CancellationToken cancel = default)
    {
        _source.ParkNextTreeLookup();
        var hand = ReadBack(cancel);
        await _source.WaitUntilParkedAsync();
        return hand;
    }

    private LoadOrderEntry NotCompiledEntry()
    {
        var path = Path.Combine(_fixture.DataFolder, NotCompiled);
        PluginBinaries.Rewrite(path, mod => mod.Npcs.AddNew("NotCompiledNpc"));
        return new LoadOrderEntry(NotCompiled, path, PluginOrigin.DataDirectory, 1, Enabled: true, Winning: true);
    }

    private async Task WorkerParkedInAReconcile()
    {
        _gate.ParkNextOpenOf(NotCompiled);
        _holder.Apply(SnapshotPlugins.Snapshot(
            _fixture.DataFolder, _fixture.InstanceRoot, GameRelease.Fallout4, [.. _fixture.Plugins, NotCompiledEntry()]));
        await _gate.WaitUntilParkedAsync();
    }

    private async Task AssertHeldAndWritten(Task<string?> hand)
    {
        Assert.Null(await hand.WaitAsync(Generous));
        Assert.Contains("\"Written\"", _index.Queries.GetRenderedDocument(_compiledPlugin.Key, _npc).Value()?.Text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AReadBackOfTheSourceOfAPluginTheLoadOrderNamesNoSourceOf_IsAnsweredThatItsRowsAreItsBinarys()
    {
        var other = _fixture.Plugins.Single(plugin => plugin.Name == OtherPlugin).Key;

        var unread = await _index.Queries.Hold([HandedPlugin.ReadBackSource(other)], CancellationToken.None).WaitAsync(Generous);

        Assert.Contains($"names no plugin source of {OtherPlugin}", unread, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AReadBackOfTheSourceOfAPluginTheLoadOrderNamesASourceOf_IsHeld()
    {
        await AssertHeldAndWritten(_index.Queries.Hold([HandedPlugin.ReadBackSource(_compiledPlugin.Key)], CancellationToken.None));
    }

    [Fact]
    public async Task AnUnnamedWriteThenANamedOne_AreAnsweredOnceTheCheckAndTheReadBackLand()
    {
        await WorkerParkedInAReconcile();
        var check = CheckOfTheDisk();
        var readBack = ReadBack();

        _gate.Release();

        Assert.Null(await check.WaitAsync(Generous));
        await AssertHeldAndWritten(readBack);
    }

    [Fact]
    public async Task AReadBack_IsAnsweredOnlyOnceItsReadLands()
    {
        var hand = await ReadBackParked();

        Assert.False(hand.IsCompleted);
        _source.Release();
        await AssertHeldAndWritten(hand);
    }

    [Fact]
    public async Task AReadBackWhoseCallerCancels_EndsTheWait()
    {
        using var aborted = new CancellationTokenSource();
        var hand = await ReadBackParked(aborted.Token);

        await aborted.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => hand.WaitAsync(WellInsideThePark));
        _source.Release();
    }

    [Fact]
    public async Task AnUnnamedWriteWhoseCheckFails_IsAnsweredWithTheFailure_AndTheNextWaitsForItsOwnCheck()
    {
        _checks.FailNext();
        Assert.Contains("made to fail", await CheckOfTheDisk().WaitAsync(Generous), StringComparison.Ordinal);

        await WorkerParkedInAReconcile();
        var check = CheckOfTheDisk();

        Assert.False(check.IsCompleted);
        _gate.Release();
        await AssertHeldAndWritten(check);
    }

    [Fact]
    public async Task AReadBack_IsNotAnsweredByAnotherWritersFailedCheck()
    {
        _checks.FailNext();
        var others = CheckOfTheDisk();

        var mine = ReadBack();

        Assert.NotNull(await others.WaitAsync(Generous));
        await AssertHeldAndWritten(mine);
    }

    [Fact]
    public async Task AReadBackThatFails_IsAnsweredWithTheFailure_AndTheNextWaitsForItsOwnRead()
    {
        IndexFiles.Invalidate(_fixture.InstanceRoot);
        Assert.StartsWith("mEdit's record index has not read", await ReadBack().WaitAsync(Generous), StringComparison.Ordinal);
        Waits.Reached(() => !_index.Status.Validating, "the failed read back's turn ending");

        var hand = await ReadBackParked();

        Assert.False(hand.IsCompleted);
        _source.Release();
        await AssertHeldAndWritten(hand);
    }

    private sealed class FailingCheck(IPluginAdapter inner) : DelegatingPluginAdapter(inner)
    {
        private int _armed;

        public void FailNext() => Volatile.Write(ref _armed, 1);

        public override void KeepStateOf(IReadOnlySet<string> pluginPaths)
        {
            if (Interlocked.Exchange(ref _armed, 0) == 1) throw new InvalidOperationException("The check of the disk was made to fail.");
            base.KeepStateOf(pluginPaths);
        }
    }
}

public sealed class WritesLandBetweenLongWorkTests : IDisposable
{
    private const string Written = "Written.esp";
    private const string First = "First.esp";
    private const string Second = "Second.esp";
    private const string PutBack = "PutBack.esp";
    private const string Invalidating = "Invalidating.esp";
    private const string Arriving = "Arriving.esp";
    private const string ArrivingNext = "ArrivingNext.esp";
    private static readonly TimeSpan WellInsideThePark = TimeSpan.FromSeconds(10);

    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly GatedPluginAdapter _adapter = new();
    private readonly LoadOrderHolder _holder = new();
    private readonly LeapingClock _clock = new();
    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("writes-land-between")
        .WithPlugin(Written, mod => mod.Npcs.AddNew("WrittenNpc"), origin: "WrittenMod")
        .WithPlugin(First, mod => mod.Npcs.AddNew("FirstNpc"), origin: "FirstMod")
        .WithPlugin(Second, mod => mod.Npcs.AddNew("SecondNpc"), origin: "SecondMod")
        .WithPlugin(PutBack, mod => mod.Npcs.AddNew("PutBackNpc"), origin: "PutBackMod")
        .WithPlugin(Invalidating, mod => mod.Npcs.AddNew("InvalidatingNpc"), origin: "InvalidatingMod")
        .BuildScattered();
    private readonly OpenedIndex _index;

    public WritesLandBetweenLongWorkTests()
    {
        _index = Indexes.Open(
            _holder, new AbortingDuckDbsCheckpoint(_fixture.InstanceRoot, Invalidating, nthRead: 2, _adapter),
            notifications: _notifications, timeProvider: _clock);
        _index.Receive(_holder, Snapshot());
    }

    public void Dispose()
    {
        _clock.StopLeaping();
        _index.Dispose();
        _adapter.Dispose();
        _fixture.Dispose();
    }

    private LoadOrderEntry Plugin(string name) => _fixture.Plugins.Single(plugin => plugin.Name == name);

    private LoadOrderSnapshot Snapshot(params LoadOrderEntry[] plugins) =>
        SnapshotPlugins.Snapshot(_fixture.DataFolder, _fixture.InstanceRoot, GameRelease.Fallout4, plugins.Length > 0 ? plugins : _fixture.Plugins);

    private async Task<Task<string?>> ACheckParkedAt(string plugin)
    {
        PluginBinaries.Touch(Plugin(First).Path);
        PluginBinaries.Touch(Plugin(Second).Path);
        _adapter.ParkNextOpenOf(plugin);
        var check = _index.Queries.Hold(null, CancellationToken.None);
        await _adapter.WaitUntilParkedAsync();
        return check;
    }

    private async Task<long> AReconcileParkedAt(string plugin, params LoadOrderEntry[] plugins)
    {
        _adapter.ParkNextOpenOf(plugin);
        var version = _holder.Apply(Snapshot(plugins));
        await _adapter.WaitUntilParkedAsync();
        return version;
    }

    private LoadOrderEntry NewPlugin(string name, int line)
    {
        var path = Path.Combine(_fixture.DataFolder, name);
        PluginBinaries.Rewrite(path, mod => mod.Npcs.AddNew($"{Path.GetFileNameWithoutExtension(name)}Npc"));
        return new LoadOrderEntry(name, path, PluginOrigin.DataDirectory, line, Enabled: true, Winning: true);
    }

    private Task<string?> Rewrite(string plugin, string editorId)
    {
        PluginBinaries.Rewrite(Plugin(plugin).Path, mod => mod.Npcs.AddNew(editorId));
        return HandWriteOf(Plugin(plugin).Key);
    }

    private Task<string?> HandWriteOf(params PluginAddress[] plugins) =>
        _index.Queries.Hold([.. plugins.Select(HandedPlugin.ReadBack)], CancellationToken.None);

    private async Task MovedOnTo(string plugin)
    {
        _adapter.ParkNextOpenOf(plugin);
        _adapter.Release();
        await _adapter.WaitUntilParkedAsync();
    }

    private IEnumerable<string?> Listed(string plugin) => _index.ListedIn(Plugin(plugin).Key).Select(row => row.EditorId);

    private long AnnouncedAt(int since, string plugin) =>
        _notifications.Since(since).OfType<PluginChangedNotification>().Single(changed => PluginAddress.Comparer.Equals(changed.Plugin, Plugin(plugin).Key)).Sequence;

    [Fact]
    public async Task ACheck_LandsThePluginsItValidatesWithinTheTimeTogether()
    {
        PluginBinaries.Touch(Plugin(First).Path);
        PluginBinaries.Touch(Plugin(Second).Path);
        var before = _notifications.Notifications.Count;

        Assert.Null(await _index.Queries.Hold(null, CancellationToken.None).WaitAsync(WellInsideThePark));

        Assert.Equal(AnnouncedAt(before, First), AnnouncedAt(before, Second));
    }

    [Fact]
    public async Task ACheckPastTheTimePluginsLandTogether_AnnouncesEachPluginAsItLands()
    {
        _clock.StartLeaping();
        var before = _notifications.Notifications.Count;
        var check = await ACheckParkedAt(Second);

        Assert.Contains(_notifications.Since(before), PluginChanged(Plugin(First)));
        _adapter.Release();
        Assert.Null(await check.WaitAsync(WellInsideThePark));
    }

    [Fact]
    public async Task AWriteNamingTwoPlugins_LandsInOneCommit()
    {
        PluginBinaries.Rewrite(Plugin(Written).Path, mod => mod.Npcs.AddNew("Rewritten"));
        PluginBinaries.Rewrite(Plugin(PutBack).Path, mod => mod.Npcs.AddNew("Rewritten"));
        var before = _notifications.Notifications.Count;

        Assert.Null(await HandWriteOf(Plugin(Written).Key, Plugin(PutBack).Key).WaitAsync(WellInsideThePark));

        Assert.Equal(AnnouncedAt(before, Written), AnnouncedAt(before, PutBack));
    }

    [Fact]
    public async Task AFilePutBackAfterAWriteLandedDuringACheck_IsReadAsPutBack()
    {
        _clock.StartLeaping();
        var before = File.ReadAllBytes(Plugin(PutBack).Path);
        var check = await ACheckParkedAt(First);
        var write = Rewrite(PutBack, "Rewritten");
        await MovedOnTo(Second);
        Assert.Null(await write.WaitAsync(WellInsideThePark));

        File.WriteAllBytes(Plugin(PutBack).Path, before);
        _adapter.Release();

        Assert.Null(await check.WaitAsync(WellInsideThePark));
        Assert.Equal(["PutBackNpc"], Listed(PutBack));
    }

    [Fact]
    public async Task ACheckBeneathWhichAWriteReopenedTheIndexFile_StopsWithTheWritesCause_AndTheNextCheckReadsEveryPlugin()
    {
        _clock.StartLeaping();
        var check = await ACheckParkedAt(First);
        var write = Rewrite(Invalidating, "Rewritten");

        _adapter.Release();

        var unread = await write.WaitAsync(WellInsideThePark);
        Assert.StartsWith("mEdit's record index has not read", unread, StringComparison.Ordinal);
        Assert.Equal(unread, await check.WaitAsync(WellInsideThePark));
        Assert.Null(await _index.Queries.Hold(null, CancellationToken.None).WaitAsync(WellInsideThePark));
        Assert.Equal(LoadOrderState.Ready, _index.Status.State);
        Assert.Empty(_index.Status.Failures);
        Assert.Equal(["Rewritten"], Listed(Invalidating));
    }

    [Fact]
    public async Task AWriteHandedWhileANewerLoadOrderWaits_IsHeldAgainstThatLoadOrder()
    {
        _clock.StartLeaping();
        var check = await ACheckParkedAt(First);
        var arriving = NewPlugin(Arriving, 10);
        var version = _holder.Apply(Snapshot([.. _fixture.Plugins, arriving]));
        var write = HandWriteOf(arriving.Key);

        _adapter.Release();

        Assert.Null(await write.WaitAsync(WellInsideThePark));
        Assert.Null(await check.WaitAsync(WellInsideThePark));
        _index.AwaitVersion(version);
    }

    [Fact]
    public async Task AWriteHandedAfterOneNamingAPluginThatFailedToOpen_StillLandsBetweenTheChecksPlugins()
    {
        var unopenable = Path.Combine(_fixture.DataFolder, "Unopenable.esp");
        File.WriteAllText(unopenable, "not a plugin");
        var failing = new LoadOrderEntry("Unopenable.esp", unopenable, PluginOrigin.DataDirectory, 10, Enabled: true, Winning: true);
        _index.Receive(_holder, Snapshot([.. _fixture.Plugins, failing]));
        _clock.StartLeaping();
        PluginBinaries.Touch(Plugin(PutBack).Path);
        var check = await ACheckParkedAt(First);
        var naming = HandWriteOf(failing.Key);
        await MovedOnTo(Second);
        await naming.WaitAsync(WellInsideThePark);
        var write = Rewrite(Written, "Rewritten");

        await MovedOnTo(PutBack);

        Assert.Null(await write.WaitAsync(WellInsideThePark));
        _adapter.Release();
        await check.WaitAsync(WellInsideThePark);
    }

    [Fact]
    public async Task AWriteHandedDuringAReconcile_IsHeldBeforeTheReconcileReadsItsNextArrival()
    {
        var version = await AReconcileParkedAt(Arriving, [.. _fixture.Plugins, NewPlugin(Arriving, 10), NewPlugin(ArrivingNext, 11)]);
        var write = Rewrite(Written, "Rewritten");

        await MovedOnTo(ArrivingNext);

        Assert.Null(await write.WaitAsync(WellInsideThePark));
        Assert.Contains("Rewritten", Listed(Written));
        _adapter.Release();
        _index.AwaitVersion(version);
    }

    [Fact]
    public async Task AWriteNamingAPluginTheReconcileIsStillToLand_IsHeldOnceItLands_AndHoldsBackNoOtherWrite()
    {
        var version = await AReconcileParkedAt(Arriving, [.. _fixture.Plugins, NewPlugin(Arriving, 10), NewPlugin(ArrivingNext, 11)]);
        var waiting = HandWriteOf(new PluginAddress(ArrivingNext, PluginOrigin.DataDirectory));
        var write = Rewrite(Written, "Rewritten");

        await MovedOnTo(ArrivingNext);

        Assert.Null(await write.WaitAsync(WellInsideThePark));
        Assert.False(waiting.IsCompleted);
        _adapter.Release();
        Assert.Null(await waiting.WaitAsync(WellInsideThePark));
        _index.AwaitVersion(version);
    }

    [Fact]
    public async Task AWriteHandedWhileAReconcileReadsPluginsAgainForTheirStrings_IsHeldBeforeItReadsTheNext()
    {
        var version = await AReconcileParkedAt(First, [.. _fixture.Plugins.Select(plugin => plugin.Name is First or Second ? StringsHandedAnew(plugin) : plugin)]);
        var write = Rewrite(Written, "Rewritten");

        await MovedOnTo(Second);

        Assert.Null(await write.WaitAsync(WellInsideThePark));
        _adapter.Release();
        _index.AwaitVersion(version);
    }

    private static LoadOrderEntry StringsHandedAnew(LoadOrderEntry plugin) => plugin with
    {
        NamedStrings = new PluginStrings([], [new StampedFile(
            Path.Combine(Path.GetDirectoryName(plugin.Path).Require(), "Strings", $"{Path.GetFileNameWithoutExtension(plugin.Path)}_en.strings"), "handed anew")]),
    };
}
