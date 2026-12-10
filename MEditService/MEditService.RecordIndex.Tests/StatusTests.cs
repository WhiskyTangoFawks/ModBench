using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using static MEditService.RecordIndex.Tests.TestSupport.FirstAndLaterPlugins;

namespace MEditService.RecordIndex.Tests;

public sealed class ValidatingStatusTests : IDisposable
{
    private readonly PluginFixtureData _fixture;
    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly OpenedIndex _index;

    public ValidatingStatusTests()
    {
        _fixture = new PluginFixtureBuilder("validating-status").WithPlugin("Named.esp").Build();
        _index = Indexes.Open(_holder, notifications: _notifications);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private IEnumerable<LoadOrderStatus> StatusesSince(int count) =>
        _notifications.Notifications.Skip(count).OfType<LoadOrderStatusNotification>().Select(n => n.Status);

    private void AssertValidatingOnceAsked_AndNotOnceDone(Action signal)
    {
        var before = _notifications.Notifications.Count;

        signal();

        Waits.Reached(() => StatusesSince(before).Any(status => status.Validating), "a validating status");
        Waits.Reached(() => !_index.Status.Validating && !StatusesSince(before).Last().Validating, "the validation closing");
        Assert.Equal(LoadOrderState.Ready, _index.Status.State);
    }

    [Fact]
    public void AChangeNamingAPluginThatMovedNothing_PublishesAValidatingStatus_ThenOneThatIsNot() =>
        AssertValidatingOnceAsked_AndNotOnceDone(() => _index.SignalChange([_fixture.Plugins.Single().Key]));

    [Fact]
    public void ACheckOfTheWholeDisk_PublishesAValidatingStatus_ThenOneThatIsNot() =>
        AssertValidatingOnceAsked_AndNotOnceDone(() => _index.SignalChange());

    [Fact]
    public void WithNoChangeAsked_NoStatusIsValidating()
    {
        Assert.False(_index.Status.Validating);
        Assert.DoesNotContain(StatusesSince(0), status => status.Validating);
    }
}

public sealed class ValidationFaultTests : IDisposable
{
    private const string PluginName = "NonCompiledPlugin.esp";
    private const string BystanderName = "Bystander.esp";

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("validation-fault")
        .WithPlugin(PluginName, mod => mod.Npcs.AddNew("NonCompiledPluginNpc"), origin: "NonSourceMod")
        .WithPlugin(BystanderName, mod => mod.Npcs.AddNew("BystanderNpc"), origin: "BystanderMod")
        .BuildScattered();
    private readonly LoadOrderHolder _holder = new();
    private readonly List<LogEntry> _log = [];
    private readonly ILoggerFactory _loggerFactory;
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly OpenedIndex _index;

    public ValidationFaultTests()
    {
        _loggerFactory = LoggerFactory.Create(b => b.AddProvider(new CollectingLoggerProvider(_log)));
        var clock = new FakeTimeProvider(TimeProvider.System.GetUtcNow() + TimeSpan.FromHours(1));
        _index = Indexes.Open(_holder, loggerFactory: _loggerFactory, notifications: _notifications, timeProvider: clock);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _loggerFactory.Dispose();
        _fixture.Dispose();
    }

    private LoadOrderEntry Plugin => _fixture.Plugins.Single(plugin => plugin.Name == PluginName);

    private LoadOrderEntry Bystander => _fixture.Plugins.Single(plugin => plugin.Name == BystanderName);

    private static bool IsPluginChanged(INotification notification) => notification is PluginChangedNotification;

    private void RewriteThePlugin(string editorId) =>
        PluginBinaries.Rewrite(Plugin.Path, mod => mod.Npcs.AddNew(editorId));

    private void ACheckFailed()
    {
        RewriteThePlugin("WrittenByAnotherTool");
        _index.NextCheckThatMayFailUntil(() => _index.Status.State == LoadOrderState.Failed, "the failed status");
    }

    [Theory]
    [InlineData(typeof(InvalidOperationException))]
    [InlineData(typeof(OutOfMemoryException))]
    [InlineData(typeof(OperationCanceledException))]
    public void AValidationThatFaultsOutright_ReachesTheOutput_AndFailsTheStatus(Type thrownType)
    {
        var thrown = Faults.Of(thrownType);
        _notifications.OnPublish = Faults.On(IsPluginChanged, thrown);

        ACheckFailed();

        lock (_log)
            Assert.Contains(_log, e => e.Level == LogLevel.Error && e.Exception?.Message == thrown.Message);
        Assert.Contains(thrown.Message, _index.Status.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void AFailedStatusWhosePublishFaults_IsPublishedOnceItCan()
    {
        var statusFault = Faults.InTurn(typeof(NotSupportedException));
        _notifications.OnPublish = Faults.On(IsPluginChanged, Faults.Of(typeof(InvalidOperationException)))
            + (notification => { if (notification is LoadOrderStatusNotification { Status.State: LoadOrderState.Failed }) statusFault(); });

        RewriteThePlugin("WrittenByAnotherTool");
        _index.SignalChange();

        Waits.Reached(
            () => _notifications.Notifications.OfType<LoadOrderStatusNotification>().Any(n => n.Status.State == LoadOrderState.Failed),
            "the failed status published");
    }

    [Fact]
    public void ACheckThatValidatesCleanly_ClearsTheFailureAnEarlierCheckSet()
    {
        _notifications.FaultsOn = IsPluginChanged;
        ACheckFailed();

        _notifications.FaultsOn = null;
        RewriteThePlugin("WrittenAgainByAnotherTool");

        _index.NextCheckUntil(
            () => _index.ListedIn(Plugin.Key).Any(row => row.EditorId == "WrittenAgainByAnotherTool"), "the second rewrite read");
        Assert.Equal(LoadOrderState.Ready, _index.Status.State);
    }

    [Fact]
    public async Task AFailedCheck_IsTriedAgainByTheNextNamedChange_WhichClearsTheFailure()
    {
        _notifications.FaultsOn = IsPluginChanged;
        ACheckFailed();
        _notifications.FaultsOn = null;

        await _index.NamedChange(Plugin.Key);

        _index.ReadyWithNoMessage();
    }

    private async Task ANamedReadFailed()
    {
        _notifications.FaultsOn = IsPluginChanged;
        RewriteThePlugin("WrittenByAnotherTool");
        await _index.NamedChange(Plugin.Key);
        Assert.Equal(LoadOrderState.Failed, _index.Status.State);
        _notifications.FaultsOn = null;
    }

    private void TheRewriteNoChangeNamedIsRead() =>
        Waits.Reached(() => _index.ListedIn(Plugin.Key).Any(row => row.EditorId == "WrittenUnsignalled"), "the rewrite no change named read");

    private static readonly Dictionary<string, Func<ValidationFaultTests, Task>> NextChanges = new()
    {
        ["the next arrival"] = tests =>
        {
            tests._holder.Apply(tests._holder.Current);
            return Task.CompletedTask;
        },
        ["a named change to another plugin"] = tests => tests._index.NamedChange(tests.Bystander.Key),
    };

    [Theory]
    [InlineData("the next arrival")]
    [InlineData("a named change to another plugin")]
    public async Task AFailedReadOfANamedChange_IsTriedAgainByTheNextChange(string change)
    {
        await ANamedReadFailed();
        RewriteThePlugin("WrittenUnsignalled");

        await NextChanges[change](this);

        TheRewriteNoChangeNamedIsRead();
        _index.ReadyWithNoMessage();
    }

    private static Exception GateTimedOut() =>
        Faults.Of(typeof(IQueries).Assembly.GetType("MEditService.RecordIndex.Store.IndexWriteGateTimeoutException").Require());

    private void ItsCheckFindsTheIndexBusy(Exception gateTimedOut)
    {
        Waits.Reached(() => { lock (_log) return _log.Any(e => e.Exception == gateTimedOut); }, "the check finding the index busy");
        Waits.Reached(() => _index.Status is { Validating: false, State: not LoadOrderState.Reconciling }, "the check's status");
    }

    private static void FailedSayingAnotherWriteHeldTheIndex(LoadOrderStatus status)
    {
        Assert.Equal(LoadOrderState.Failed, status.State);
        Assert.Equal("Another write held the record index for 120s, so it was not checked. The next change checks it again.", status.Message);
    }

    [Fact]
    public void AFailedCheckRetriedByAnArrivalWhileAnotherWriteHoldsTheIndex_StillFails()
    {
        _notifications.FaultsOn = IsPluginChanged;
        ACheckFailed();
        _notifications.FaultsOn = null;
        var gateTimedOut = GateTimedOut();
        _notifications.OnPublish = Faults.On(IsPluginChanged, gateTimedOut);
        RewriteThePlugin("WrittenAgainByAnotherTool");

        _holder.Apply(_holder.Current);

        ItsCheckFindsTheIndexBusy(gateTimedOut);
        FailedSayingAnotherWriteHeldTheIndex(_index.Status);
    }

    private static readonly Dictionary<string, Func<OpenedIndex, LoadOrderEntry, Task<string?>>> Changes = new()
    {
        ["a named change"] = (index, plugin) => index.NamedChange(plugin.Key),
        ["a check of the disk"] = (index, _) => index.Queries.Hold(null, CancellationToken.None),
    };

    [Theory]
    [InlineData("a named change")]
    [InlineData("a check of the disk")]
    public async Task AChangeWhoseReadFindsTheIndexBusy_IsReadOnceTheWriteLetsGo_AndFailsNothing(string change)
    {
        var gateTimedOut = GateTimedOut();
        _notifications.OnPublish = Faults.InTurnOn(IsPluginChanged, gateTimedOut);
        RewriteThePlugin("WrittenByAnotherTool");

        var unread = await Changes[change](_index, Plugin);

        Waits.Reached(() => _index.ListedIn(Plugin.Key).Any(row => row.EditorId == "WrittenByAnotherTool"), "the rewrite read");
        _index.ReadyWithNoMessage();
        Assert.Null(unread);
        lock (_log) Assert.Contains(_log, e => e.Exception == gateTimedOut);
        Assert.DoesNotContain(_notifications.Notifications.OfType<LoadOrderStatusNotification>(), n => n.Status.State == LoadOrderState.Failed);
    }

    [Fact]
    public async Task TwoBusyPeriods_ApartByAReadThatEnded_FailNothing()
    {
        var gateTimedOut = GateTimedOut();
        _notifications.OnPublish = Faults.InTurnOn(IsPluginChanged, gateTimedOut, gateTimedOut);

        RewriteThePlugin("WrittenFirst");
        var first = await _index.NamedChange(Plugin.Key);
        RewriteThePlugin("WrittenSecond");
        var second = await _index.NamedChange(Plugin.Key);

        Assert.Equal<(string?, string?)>((null, null), (first, second));
        lock (_log) Assert.Equal(2, _log.Count(e => e.Exception == gateTimedOut));
        Assert.DoesNotContain(_notifications.Notifications.OfType<LoadOrderStatusNotification>(), n => n.Status.State == LoadOrderState.Failed);
    }

    private Action<INotification> AWriteHoldingTheIndexForEachReadOfAFreshRewrite()
    {
        var gateTimedOut = GateTimedOut();
        var rewrites = 0;
        return notification =>
        {
            if (!IsPluginChanged(notification)) return;
            RewriteThePlugin($"RewrittenWhileHeld{++rewrites}");
            throw gateTimedOut;
        };
    }

    [Theory]
    [InlineData("a named change")]
    [InlineData("a check of the disk")]
    public async Task AChangeWhoseOwedReadFindsTheIndexBusyAgain_Fails_SayingAnotherWriteHeldIt(string change)
    {
        _notifications.OnPublish = AWriteHoldingTheIndexForEachReadOfAFreshRewrite();
        RewriteThePlugin("WrittenByAnotherTool");

        var unread = await Changes[change](_index, Plugin);

        Assert.Contains("Another write held the record index", unread, StringComparison.Ordinal);
        FailedSayingAnotherWriteHeldTheIndex(_index.Status);
    }
}

public sealed class GuardedReadRefusalTests
{
    private static readonly Dictionary<string, Func<IQueries, IndexRefused>> BehindTheWholeSetGuard = new()
    {
        [nameof(IQueries.GetRecordOwners)] = q => q.GetRecordOwners(["000800:First.esp"]).Refused(),
        [nameof(IQueries.GetRecordOwnersForAWrite)] = q => q.GetRecordOwnersForAWrite(1, ["000800:First.esp"]).Refused(),
        [nameof(IQueries.GetRecordHolders)] = q => q.GetRecordHolders(["000800:First.esp"]).Refused(),
        [nameof(IQueries.GetCompareRecords)] = q => q.GetCompareRecords([new RecordCopy("000800:First.esp", FirstPlugin)]).Refused(),
        [nameof(IQueries.GetCopyStates)] = q => q.GetCopyStates(["000800:First.esp"], plugin: null).Refused(),
        [nameof(IQueries.GetPlacedReferences)] = q => q.GetPlacedReferences("000800:First.esp").Refused(),
        [nameof(IQueries.GetLoadOrderDiagnoses)] = q => q.GetLoadOrderDiagnoses().Refused(),
        [nameof(IQueries.GetDependants)] = q => q.GetDependants(FirstPlugin).Refused(),
        [nameof(IQueries.GetProblems)] = q => q.GetProblems().Refused(),
        [nameof(IQueries.GetFilePaths)] = q => q.GetFilePaths(null).Refused(),
        [nameof(IQueries.SelectRows)] = q => q.SelectRows("SELECT form_key FROM npc_").Refused(),
        [nameof(IQueries.ResolveNames)] = q => q.ResolveNames([new NameQuery("Anything")]).Refused(),
    };

    private static readonly Dictionary<string, Func<IQueries, IndexRefused>> BehindTheReadsGuard = new()
    {
        [nameof(IQueries.GetPlugins)] = q => q.GetPlugins().Refused(),
        [nameof(IQueries.GetPluginsIndexing)] = q => q.GetPluginsIndexing().Refused(),
        [nameof(IQueries.GetFilter)] = q => q.GetFilter().Refused(),
        [nameof(IQueries.SetFilter)] = q => q.SetFilter("SELECT form_key FROM \"NPC_\"", "filter.sql")
            ?? throw new InvalidOperationException("Expected the Index to refuse here."),
        [nameof(IQueries.GetInteriorCells)] = q => q.GetInteriorCells(FirstPlugin).Refused(),
        [nameof(IQueries.GetContainerChildren)] = q => q.GetContainerChildren(FirstPlugin, "000800:First.esp").Refused(),
        [nameof(IQueries.GetCreatablePluginExtensions)] = q => q.GetCreatablePluginExtensions().Refused(),
        [nameof(IQueries.GetCreatablePluginFlags)] = q => q.GetCreatablePluginFlags("Any.esp").Refused(),
    };

    private static readonly Dictionary<string, Func<IQueries, IndexRefused>> BehindAGuard =
        BehindTheWholeSetGuard.Concat(BehindTheReadsGuard).ToDictionary();

    public static TheoryData<string> WholeSetGuard => [.. BehindTheWholeSetGuard.Keys];

    public static TheoryData<string> EveryGuard => [.. BehindAGuard.Keys];

    [Theory]
    [MemberData(nameof(EveryGuard))]
    public void WithNoLoadOrder_IsRefused_ForThereIsNothingToRead(string query)
    {
        using var index = Indexes.Open(new LoadOrderHolder());

        var refused = BehindAGuard[query](index.Queries);

        Assert.Equal(IndexRefusal.NoLoadOrder, refused.Refusal);
        Assert.Contains("No load order", refused.Message);
    }

    [Fact]
    public async Task WhileReconciling_AWholeSetReadAnswersWithWhatTheIndexHolds()
    {
        using var fixture = Fixture();
        var holder = new LoadOrderHolder();
        using var gate = new GatedPluginAdapter(gateBefore: "Later.esp");
        using var index = Indexes.Open(holder, gate);
        var load = Task.Run(() => index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4));
        await gate.WaitUntilParkedAsync();

        try
        {
            Assert.Equal(LoadOrderState.Reconciling, index.Status.State);
            Assert.Equal("FirstNpc", Assert.Single(index.Queries.Selected("SELECT editor_id FROM npc_")).GetProperty("editor_id").GetString());
        }
        finally
        {
            gate.Release();
            await load;
        }
    }

    [Theory]
    [MemberData(nameof(WholeSetGuard))]
    public void WhenTheIndexFailed_IsNotReady_ForTheSetWasNeverRead(string query)
    {
        using var fixture = Fixture();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Oblivion);
        Assert.Equal(LoadOrderState.Failed, index.Status.State);

        Assert.Equal(IndexRefusal.IndexNotReady, BehindTheWholeSetGuard[query](index.Queries).Refusal);
    }
}
