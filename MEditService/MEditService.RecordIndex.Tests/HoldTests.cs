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
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests;

public sealed class WrittenFilesHoldTests : ContainerModAndAnOverride
{
    private const string NewFormKey = $"000F20:{ContainerMod.PluginName}";

    private static readonly string[] Relations =
    [
        "SELECT * EXCLUDE (copy_id) FROM mirror.records", "SELECT * FROM mirror.form_references", "SELECT * FROM mirror.holdings", "SELECT * FROM mirror.document_names",
        "SELECT * FROM mirror.cell_location", "SELECT * FROM winners",
    ];

    private LoadOrderEntry Overriding => _fixture.Plugins.Single(plugin => plugin.Name == Overrides);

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

    private static readonly Dictionary<string, Func<WrittenFilesHoldTests, (LoadOrderEntry, SourceChanges)>> Writes = new()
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

    private static readonly Dictionary<string, Action<WrittenFilesHoldTests, (LoadOrderEntry, SourceChanges)>> Roads = new()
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
        _clock.StandStill();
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
