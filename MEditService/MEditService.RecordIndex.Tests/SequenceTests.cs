using System.Collections.Concurrent;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using static MEditService.RecordIndex.Tests.TestSupport.LocalizedDoorPlugin;
using static MEditService.RecordIndex.Tests.TestSupport.TwoProvidersOfASharedNpc;

namespace MEditService.RecordIndex.Tests;

public sealed class ReDerivationSequenceTests
{
    [Fact]
    public void AValidationThatReDerivesTwoPluginsWithinTheTimeTheyLandTogether_AdvancesTheSequenceExactlyOnce()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProvidersOfSharedNpcDefinedInAEsmAndOverriddenInBEsp("indexer-one-advance");
        using var indexer = Indexes.Open(holder, timeProvider: new FakeTimeProvider(TimeProvider.System.GetUtcNow()));
        Reconcile(indexer, holder, fx);
        PluginBinaries.Touch(fx.Plugins[0].Path);
        PluginBinaries.Touch(fx.Plugins[1].Path);
        var before = indexer.Sequence;

        indexer.NextCheckUntil(() => indexer.Sequence > before, "the sequence moving");

        Assert.Equal(before + 1, indexer.Sequence);
    }
}

public sealed class StringsLanguageSequenceTests
{
    private sealed class StatusWatchingAdapter : DelegatingPluginAdapter
    {
        public StatusWatchingAdapter() : base(TestAdapters.Mutagen()) { }

        public OpenedIndex? Index { get; set; }
        public ConcurrentQueue<(bool SequenceMoved, LoadOrderState State)> Seen { get; } = new();
        public long Settled { get; set; }

        public override void KeepStateOf(IReadOnlySet<string> pluginPaths)
        {
            Watch();
            base.KeepStateOf(pluginPaths);
        }

        public override Answer<IPluginDocuments, PluginFailure> OpenDocuments(
            ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas, PluginStrings strings,
            IReadOnlyDictionary<PluginAddress, MasterStyle>? pluginSourceStyles = null)
        {
            Watch();
            return base.OpenDocuments(modPath, loadOrder, schemas, strings, pluginSourceStyles);
        }

        private void Watch()
        {
            var index = Index ?? throw new InvalidOperationException("Expected the adapter's Index to be set before any reconcile.");
            Seen.Enqueue((index.Sequence > Settled, index.Status.State));
        }
    }

    [Fact]
    public void AChangeOfTheStringsLanguage_NeverShowsReadyOnceTheSequenceHasMovedAndTheReconcileHasNotCaughtUp()
    {
        using var data = LocalizedDoor("load-order-language-status", out _);
        var holder = new LoadOrderHolder();
        var watching = new StatusWatchingAdapter();
        using var index = Indexes.Open(holder, watching);
        watching.Index = index;
        index.Receive(holder, SnapshotOf(data, data.Plugins, gameReads: []));
        var settled = watching.Settled = index.Sequence;
        watching.Seen.Clear();

        index.Receive(holder, SnapshotOf(data, data.Plugins, gameReads: [], language: Language.German));
        Waits.Reached(() => index.Sequence > settled && index.Status.State == LoadOrderState.Ready, "the reconcile");

        Assert.DoesNotContain((true, LoadOrderState.Ready), watching.Seen.Select(seen => (seen.SequenceMoved, seen.State)));
        Assert.Contains(watching.Seen, seen => seen.SequenceMoved);
    }

    [Fact]
    public void AChangeOfTheStringsLanguage_AdvancesTheSequenceEvenWhereNoPluginIsReadAgain()
    {
        using var fx = new PluginFixtureBuilder("load-order-language-sequence")
            .WithPlugin("Fixture.esp", mod => mod.Doors.AddNew("MainDoor"))
            .BuildScattered();
        using var index = Indexes.Reconciled(fx);
        index.Settled();
        var before = index.Sequence;

        index.Receive(index.Holder, SnapshotPlugins.Snapshot(fx.DataFolder, null, GameRelease.Fallout4, fx.Plugins, stringsLanguage: Language.German));

        Waits.Reached(() => index.Sequence > before, "the sequence moving");
    }
}

public sealed class ProjectionSequenceTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _base;
    private readonly PluginAddress _baseKey;
    private readonly FormKey _npc1;
    private readonly FormKey _npc2;
    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;

    public ProjectionSequenceTests()
    {
        FormKey fk1 = default, fk2 = default;
        _fixture = new PluginFixtureBuilder("projection-sequence")
            .WithPlugin("Base.esm", mod =>
            {
                fk1 = mod.Npcs.AddNew("First").FormKey;
                fk2 = mod.Npcs.AddNew("Second").FormKey;
            }, origin: "BaseMod")
            .BuildScattered()
            .CompiledPlugin();
        _base = _fixture.Plugins.Single(p => p.Name == "Base.esm");
        _baseKey = _base.Key;
        _npc1 = fk1;
        _npc2 = fk2;
        _index = Indexes.Open(_holder);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private void Reconcile(IReadOnlyList<LoadOrderEntry> plugins) =>
        _index.Reconcile(_holder, _fixture.DataFolder, plugins, GameRelease.Fallout4);

    private IReadOnlyList<LoadOrderEntry> LoadOrderOf(string plugins) => new Dictionary<string, IReadOnlyList<LoadOrderEntry>>
    {
        ["none"] = [],
        ["every plugin"] = _fixture.Plugins,
        ["every plugin disabled"] = [.. _fixture.Plugins.Select(p => p with { Enabled = false })],
    }[plugins];

    [Theory]
    [InlineData("none", "every plugin")]
    [InlineData("every plugin", "every plugin disabled")]
    [InlineData("every plugin", "none")]
    public void ALoadOrderThatMovesRows_AdvancesTheSequence(string before, string after)
    {
        Reconcile(LoadOrderOf(before));
        var sequence = _index.Sequence;

        Reconcile(LoadOrderOf(after));

        Assert.True(_index.Sequence > sequence);
    }

    [Fact]
    public void ValidatingTwoChangedDocuments_AdvancesTheSequenceOnce()
    {
        Reconcile(_fixture.Plugins);
        var formKey1 = _npc1.ToString();
        var formKey2 = _npc2.ToString();
        var before = _index.Sequence;

        _index.Project(_base, [
            (formKey1, _index.BodyOf(formKey1, _baseKey).Replace("First", "FirstEdited", StringComparison.Ordinal)),
            (formKey2, _index.BodyOf(formKey2, _baseKey).Replace("Second", "SecondEdited", StringComparison.Ordinal)),
        ]);
        _index.Settled();

        Assert.Equal(before + 1, _index.Sequence);
        Assert.Equal("FirstEdited", _index.DocumentOf(formKey1, _baseKey).EditorId);
        Assert.Equal("SecondEdited", _index.DocumentOf(formKey2, _baseKey).EditorId);
    }
}

[Collection(TwoNpcsCollection.Name)]
public sealed class AwaitedSequenceTests(TwoNpcsAndBuiltPlugins.TwoNpcs shared) : TwoNpcsAndBuiltPlugins(shared)
{
    [Fact]
    public async Task AwaitingASequenceReached_AnswersTheSequenceObserved_NotTheBound()
    {
        var observed = _svc.GetSequence();
        Assert.True(observed > 0, "the reconcile advanced the sequence");

        Assert.Equal(new SequenceAwaitResponse(true, observed), await _svc.AwaitSequence(observed - 1, TimeSpan.FromSeconds(1)));
    }
}

public sealed class SequenceAwaitTests : IDisposable
{
    private static readonly DateTimeOffset Start = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
    private readonly FakeTimeProvider _clock = new(Start);
    private readonly LoadOrderHolder _holder = new();
    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("sequence-await")
        .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
        .Build();
    private readonly OpenedIndex _index;

    public SequenceAwaitTests()
    {
        _index = Indexes.Open(_holder, timeProvider: _clock);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static readonly TimeSpan Generous = TimeSpan.FromSeconds(10);

    [Fact]
    public async Task ASequenceAlreadyReached_IsAnsweredReached_WithTheClockStill()
    {
        var landed = _index.Sequence;

        var pending = _index.Queries.AwaitSequence(landed, TimeSpan.FromDays(1));

        Assert.True((await pending.WaitAsync(Generous)).Reached);
    }

    private static readonly TimeSpan DayLongTimeoutSoAStopwatchAwaitWouldStillBePending = TimeSpan.FromDays(1);

    [Fact]
    public async Task ASequenceNotReached_IsAnsweredNotYet_OnceTheClockPassesTheTimeout()
    {
        var observed = _index.Sequence;
        var pending = _index.Queries.AwaitSequence(observed + 1, DayLongTimeoutSoAStopwatchAwaitWouldStillBePending);

        _clock.SetUtcNow(Start + TimeSpan.FromDays(2));

        Assert.Equal(new SequenceAwaitResponse(false, observed), await pending.WaitAsync(Generous));
    }

    [Fact]
    public async Task ASequenceLandingWhileAwaited_IsAnsweredReached_WithTheClockAdvancedOnlyToWakeThePoll()
    {
        var pending = _index.Queries.AwaitSequence(_index.Sequence + 1, DayLongTimeoutSoAStopwatchAwaitWouldStillBePending);

        var path = _fixture.Plugins.Single().Path;
        PluginBinaries.Touch(path);
        _index.NextCheck();

        _clock.Advance(TimeSpan.FromMilliseconds(50));

        Assert.True((await pending.WaitAsync(Generous)).Reached);
    }
}

public sealed class SequenceTrailsAnnouncementTests : IDisposable
{
    private const string PluginName = "Watched.esp";
    private const string Origin = "WatchedMod";

    private readonly InMemoryNotificationPublisher _notifications = new();
    private volatile TaskCompletionSource _released = Opened();
    private volatile bool _holding;
    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;
    private readonly ScratchDirectory _dataFolder = new("medit-trail-data-");
    private readonly ScratchDirectory _instanceRoot = new("medit-trail-instance-");
    private readonly string _pluginPath;

    public SequenceTrailsAnnouncementTests()
    {
        _notifications.OnPublish = HoldPluginChangedWhileHeld;
        _index = Indexes.Open(_holder, notifications: _notifications);
        var modFolder = Directory.CreateDirectory(Path.Combine(_instanceRoot, "mods", Origin)).FullName;
        _pluginPath = Path.Combine(modFolder, PluginName);
    }

    public void Dispose()
    {
        _released.TrySetResult();
        _index.Dispose();
        _dataFolder.Dispose();
        _instanceRoot.Dispose();
    }

    [Fact]
    public async Task ASequenceBeyondWhatARederivedPluginStartedAt_IsReadOnlyOnceItsAnnouncementIsOut()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        mod.Npcs.AddNew("WatchedNpc");
        mod.WriteToBinary(_pluginPath);
        var entry = new LoadOrderEntry(PluginName, _pluginPath, Origin, 0, Enabled: true, Winning: true);
        _index.Reconcile(_holder, _dataFolder, [entry], GameRelease.Fallout4, _instanceRoot);
        var before = _index.Sequence;
        _released = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _holding = false;

        PluginBinaries.Touch(_pluginPath);
        _index.SignalChange();
        Waits.Reached(() => _holding, "the re-derive's announcement being published");
        var read = Task.Run(() => _index.Sequence);

        await Task.Delay(TimeSpan.FromMilliseconds(300));
        Assert.False(read.IsCompleted);
        _released.TrySetResult();
        Assert.True(await read > before);
    }

    private void HoldPluginChangedWhileHeld(INotification notification)
    {
        if (notification is not PluginChangedNotification) return;
        _holding = true;
        _released.Task.Wait();
    }

    private static TaskCompletionSource Opened()
    {
        var open = new TaskCompletionSource();
        open.SetResult();
        return open;
    }
}
