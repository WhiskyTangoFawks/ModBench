using System.Diagnostics;
using MEditService.Codec.Schema;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Store;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Meta;
using Mutagen.Bethesda.Strings;

namespace MEditService.RecordIndex;

/// <summary>Brings the Store to the load order (ADR-0013), and validates each plugin a change names, or every plugin at a
/// check of the disk (ADR-0001). It holds the open plugins, the progress and the scope.</summary>
internal sealed class Indexer : IDisposable
{
    private readonly LoadOrderHolder _holder;
    private readonly IPluginAdapter _adapter;
    private readonly ISourceAdapter _source;
    private readonly StoreFactory _storeFactory;
    private readonly FilterInForce _filter;
    // One per Indexer, never replaced: a reconcile swaps the store beneath it, which is when the
    // ordering matters most.
    private readonly IndexWriteGate _gate = new();
    private readonly ILogger _logger;
    private readonly INotificationPublisher? _notifications;
    private readonly TimeProvider _timeProvider;
    private Language _readLanguage = Language.English;

    internal OwnWrites OwnWrites { get; } = new();

    /// <summary>The registration's door: the Index opens its own store (ADR-0014).</summary>
    public Indexer(
        LoadOrderHolder holder,
        IPluginAdapter adapter,
        ISourceAdapter source,
        SchemaReflector schemaReflector,
        FilterInForce filter,
        long memoryLimit,
        ILoggerFactory? loggerFactory = null,
        INotificationPublisher? notifications = null,
        TimeProvider? timeProvider = null)
    {
        _holder = holder;
        _adapter = adapter;
        _source = source;
        _filter = filter;
        _notifications = notifications;
        _timeProvider = timeProvider ?? TimeProvider.System;
        _logger = loggerFactory?.CreateLogger<Indexer>() ?? NullLogger<Indexer>.Instance;
        _storeFactory = new StoreFactory(
            schemaReflector, new TableDdlBuilder(schemaReflector), adapter, source, _gate, _filter, notifications,
            memoryLimit, AskCheck, loggerFactory?.CreateLogger<StoreFactory>(), timeProvider);
    }

    // Lock order: _lock, then the Store's projection lock, which a projection's announcements run
    // under. An announcement never reads this class's Status or RequireReads, which take _lock.
    // No query runs under _lock.
    private readonly Lock _lock = new();
    // Written under _lock, and detached only under the write gate, so a write handed the store finishes before it closes.
    private volatile OpenScope? _scope;
    // Guarded by _lock. A fault closed the store and no reopen has opened one since, so an open that fails is a
    // failed reopen.
    private bool _reopenOwed;

    // The reconcile's own progress. Guarded by _lock: written by the reconciling thread as each
    // plugin lands, read by whoever asks for Status meanwhile.
    private readonly List<PluginAddress> _indexed = [];
    private readonly Dictionary<PluginAddress, (string? Path, string? Hash)> _failedFileHashes = new(PluginAddress.Comparer);
    private bool _conflictsComputed;
    private bool _validating;
    private int _plannedCount;
    private int _activeCount;
    private (int Planned, int Active)? _closedForRebuild;

    /// <summary>A rebuild has the index closed, and the load order is still the one it holds: no plugin is opened.</summary>
    public bool Rebuilding
    {
        get { lock (_lock) return _closedForRebuild is not null; }
    }
    private IReadOnlyList<PluginLoadFailure> _collisionFailures = [];
    private sealed record Standing(
        long Version, string? HeldElsewhere, string? Failure, Standing? Retried = null)
    {
        public Standing WithoutRefusals() => this with { HeldElsewhere = null, Failure = null };

        public Standing Retrying()
        {
            var cleared = WithoutRefusals();
            return cleared == this ? this : cleared with { Retried = this };
        }
    }

    // Replaced whole under _lock, never edited in place, so a reader sees a version with its own refusals.
    private Standing _standing = new(0, null, null);

    private bool Swap(Func<Standing, Standing> change)
    {
        lock (_lock)
        {
            var next = change(_standing);
            if (next == _standing) return false;
            _standing = next;
            return true;
        }
    }

    private (long Version, LoadOrderState State, string? Message, bool Validating, string Unlisted) _told = (0, LoadOrderState.None, null, false, "");
    // Guarded by _lock.
    private long _publishesBegun;

    // Every site that changes what Status reports calls this after. A status counts as told only once Publish
    // returns. Its status hashes files, so it is never called under _lock. Of two calls that overlap, the later tells.
    private void PublishStatus()
    {
        long telling;
        lock (_lock) telling = ++_publishesBegun;
        var status = Status;
        lock (_lock)
        {
            if (telling != _publishesBegun) return;
            _notifications?.Publish(new LoadOrderStatusNotification(status));
            _told = Told(status);
        }
    }

    // A status whose publish faulted is told by the next attempt's close.
    // A list compares by reference, so the unlisted plugin sources are told by their text.
    private static (long, LoadOrderState, string?, bool, string) Told(LoadOrderStatus status) =>
        (status.Version, status.State, status.Message, status.Validating,
            string.Join("\n", status.UnlistedPluginSources.Select(unlisted => $"{unlisted.Reason}\t{string.Join('\t', unlisted.Paths)}")));

    private bool Untold()
    {
        var status = Status;
        lock (_lock) return _told != Told(status);
    }

    // Two mechanisms, because one is not enough: the token asks the reconcile loop to stop, the
    // exclusive lock waits until it has. Cancelling without draining would let a teardown dispose
    // the store connection mid-write, a native crash.

    // Deliberately not _lock: the reconciling thread takes _lock on every plugin, so a waiter
    // holding it could never be signalled.
    private readonly Lock _exclusive = new();
    // Only disposal stops a plugin read partway, inside the one transaction its rows land in.
    private readonly CancellationTokenSource _disposal = new();

    private bool _reconcileAsked;
    private bool _checkAsked;
    private readonly HashSet<PluginAddress> _named = new(PluginAddress.Comparer);
    private readonly Dictionary<PluginAddress, AskedFiles> _namedFiles = new(PluginAddress.Comparer);
    private readonly List<Hand> _namedHands = [];
    private readonly List<TaskCompletionSource<string?>> _checkHands = [];
    private long _listingsBegun;
    private bool _working;
    private bool _validatingTurn;
    private bool _disposed;
    private CancellationTokenSource? _reconcileCancellation;

    // Guards the fields above. Not _lock, so an arrival never waits on a status read or publish; none
    // of this class's other locks is taken inside it.
    private readonly Lock _turns = new();

    // Guarded by _lock.
    private bool _openedUnchecked;

    // A plugin is read against LoadOrder, not Handed: a master may be a plugin no build has made (ADR-0012).
    private sealed record OpenScope(
        HeldPlugins Held, Store.Store Store, Projector Projector, FailedReads Failed, LoadOrderSnapshot LoadOrder, LoadOrderSnapshot Handed,
        IReadOnlyDictionary<PluginAddress, MasterStyle> PluginSourceStyles);

    // Takes the exclusive right to tear down, waiting out the worker's turn and cancelling its reconcile.
    // Always paired with ExitExclusive in a finally.
    private void EnterExclusive()
    {
        CancelInFlight();
        _exclusive.Enter();
    }

    // Cancel and dispose both happen under _turns, so a token can never be cancelled after it has
    // been disposed.
    private void CancelInFlight()
    {
        lock (_turns)
        {
            if (_reconcileCancellation is not { } inFlight) return;
            inFlight.Cancel();
        }
        _logger.LogDebug("Asked the reconcile in flight to stop");
    }

    private void ExitExclusive() => _exclusive.Exit();

    // A read that ignores cancellation, as a Mutagen read can, would otherwise hold closing mEdit, and
    // the record index file with it, for ever.
    private static readonly TimeSpan CloseLimit = TimeSpan.FromSeconds(10);

    private bool EnterExclusiveWithin(TimeSpan limit)
    {
        CancelInFlight();
        var deadline = _timeProvider.GetUtcNow() + limit;
        while (!_exclusive.TryEnter(SequencePollInterval))
        {
            if (_timeProvider.GetUtcNow() >= deadline) return false;
        }
        return true;
    }

    /// <summary>Throws <see cref="NoLoadOrderException"/>, never null: before the first reconcile
    /// the Index has opened no store to read.</summary>
    public RelationReads RequireReads(CancellationToken cancel, bool inOneSnapshot = false) =>
        RequireScope().Store.Reads.ForCaller(cancel, inOneSnapshot);

    /// <summary>ADR-0029: long work never closes a read model, so a reconcile answers with what the index holds now, and
    /// its announcements say what moved after.</summary>
    public RelationReads RequireWholeSetReads(CancellationToken cancel, bool inOneSnapshot = false)
    {
        var status = Status;
        if (status.State is LoadOrderState.Ready or LoadOrderState.Reconciling && _scope is { } scope)
            return scope.Store.Reads.ForCaller(cancel, inOneSnapshot);
        if (_holder.Held is null) throw new NoLoadOrderException();
        throw new IndexNotReadyException(
            status.Message is { } reason ? $"mEdit's record index is not ready: {reason}" : "mEdit's record index is not ready.");
    }

    /// <summary><paramref name="read"/> over the winners decided for the load order of <paramref name="version"/>, and the
    /// decision it read, as IQueries.GetRecordOwnersForAWrite answers.</summary>
    public (T Answer, long Decision) ReadingDecidedWinners<T>(long version, long? decision, Func<RelationReads, T> read, CancellationToken cancel)
    {
        if (_holder.Held is null) throw new NoLoadOrderException();
        RequireReadyOn(version);
        // A write holds the gate from its rows through their winner sweep, so a read under it meets none half-landed. A
        // reconcile may land writes while this waits for it, so the check runs again under it.
        using var writes = EnterTheWriteGate();
        RequireReadyOn(version);
        // A sweep that failed after its rows committed stays owed while the status still reads Ready.
        if (_scope is not { Store: { SweepOwed: false } store }) throw new IndexNotReadyException(NotReadyOnTheWritesLoadOrder);
        // Under the gate the sequence names one decision of the winners: every write advances it before it lets go.
        if (decision is { } earlier && store.Sequence != earlier)
            throw new IndexNotReadyException("mEdit's record index changed between the write's reads of which copy of each record wins.");
        using var reads = RequireWholeSetReads(cancel, inOneSnapshot: true);
        return (read(reads), store.Sequence);
    }

    private const string NotReadyOnTheWritesLoadOrder = "mEdit's record index is not ready on the load order the write holds.";

    private void RequireReadyOn(long version)
    {
        if (Status is not { State: LoadOrderState.Ready } ready || ready.Version != version)
            throw new IndexNotReadyException(NotReadyOnTheWritesLoadOrder);
    }

    private IndexWriteGate.Holding EnterTheWriteGate()
    {
        try
        {
            return _gate.Enter();
        }
        catch (IndexWriteGateTimeoutException busy)
        {
            throw new IndexNotReadyException(busy.Message);
        }
    }

    // The failure is of the bytes that were there (ADR-0003): a file rewritten since is not yet read again.
    private bool RecordFailedBytesReportingChange(OpenScope scope, PluginAddress key)
    {
        var path = _holder.Held?.Snapshot.Plugins.FirstOrDefault(plugin => PluginAddress.Comparer.Equals(plugin.Key, key))?.Path;
        var hash = path is null ? null : scope.Store.FileContentHash(path);
        lock (_lock)
        {
            var changed = !_failedFileHashes.TryGetValue(key, out var before) || before != (path, hash);
            _failedFileHashes[key] = (path, hash);
            return changed;
        }
    }

    /// <summary>Asked of the files now on disk, not the last snapshot (ADR-0003); a plugin nothing on disk backs is as it was read.</summary>
    public IReadOnlyList<PluginIndexedState> IndexedStates(IReadOnlyCollection<PluginAddress> keys)
    {
        var states = ReadStatesOf(out var scope);
        if (scope is null) throw new NoLoadOrderException();
        var claims = scope.Store.IndexedFiles(keys);
        return [.. keys.Select(key => states.Of(key) switch
        {
            { FileFailures: [_, ..] } failed => new PluginIndexedState(key, PluginIndexing.ReadFailed, failed.Reason),
            { HasRows: false } => new PluginIndexedState(key, PluginIndexing.NotYet),
            _ => new PluginIndexedState(key, !claims.TryGetValue(key, out var claim) || scope.Store.FileContentHash(claim.FilePath) == claim.ContentHash
                ? PluginIndexing.AsOnDisk : PluginIndexing.NotYet),
        })];
    }

    /// <summary>What the holders recorded of each read, for PluginReadStates to decide, over the rows <paramref name="withRows"/>
    /// the asker reads. It hashes files, so it is never taken under _lock.</summary>
    public PluginReadStates ReadStates(IEnumerable<PluginAddress> withRows) => ReadStatesOf(out _, withRows);

    // With no rows named, the rows are this run's landed plugins.
    private PluginReadStates ReadStatesOf(out OpenScope? scope, IEnumerable<PluginAddress>? withRows = null)
    {
        Dictionary<PluginAddress, (string? Path, string? Hash)> failedAt;
        IReadOnlyList<PluginLoadFailure> collisions;
        lock (_lock)
        {
            scope = _scope;
            if (scope is null) return PluginReadStates.None;
            (failedAt, collisions, withRows) = (new(_failedFileHashes, PluginAddress.Comparer), _collisionFailures, withRows ?? [.. _indexed]);
        }
        return new(scope.Held.Failures, failedAt, collisions, withRows, scope.Failed, scope.Store.FileContentHash);
    }

    /// <summary>Each plugin of the load order held, by what the reconcile has done with it.</summary>
    public IReadOnlyList<IndexOfPlugin> IndexOfPlugins()
    {
        var plugins = _holder.Held?.Snapshot.Plugins ?? throw new NoLoadOrderException();
        var states = ReadStatesOf(out _);
        return [.. plugins.Select(plugin => states.Of(plugin.Key) switch
        {
            { FileFailures: [_, ..] } => new IndexOfPlugin(plugin.Name, plugin.Origin, IndexOfPluginState.Failed),
            { HasRows: true } => new IndexOfPlugin(plugin.Name, plugin.Origin, IndexOfPluginState.Indexed),
            _ => new IndexOfPlugin(plugin.Name, plugin.Origin, IndexOfPluginState.Pending),
        })];
    }

    public IReadOnlyList<SourceFileFailure> SourceFileFailures
    {
        get { lock (_lock) return _scope?.Failed.SourceFileFailures ?? []; }
    }

    public IReadOnlyList<(PluginAddress Plugin, string Reason)> UnreadableBinaries
    {
        get { lock (_lock) return _scope?.Failed.UnreadableBinaries ?? []; }
    }

    public IReadOnlyList<(PluginAddress Plugin, FileProblem Problem)> FileProblems
    {
        get { lock (_lock) return _scope?.Failed.FileProblems ?? []; }
    }

    public UnreadableSource? WhyTreeStopped(PluginAddress key)
    {
        lock (_lock) return _scope?.Failed.WhyTreeStopped(key);
    }

    private OpenScope RequireScope()
    {
        lock (_lock) return _scope ?? throw new NoLoadOrderException();
    }

    /// <summary>Assembled from live state rather than cached; its failures are the file failures standing now
    /// (PluginReadStates, ADR-0013), taken just before _lock since they hash files.</summary>
    public LoadOrderStatus Status
    {
        get
        {
            while (true)
            {
                var standing = ReadStatesOf(out var current).FileFailures;
                // Failures hashed from a scope since closed or replaced are not this status's.
                lock (_lock)
                {
                    if (ReferenceEquals(_scope, current)) return StatusOf(current, standing);
                }
            }
        }
    }

    // Under _lock.
    private LoadOrderStatus StatusOf(OpenScope? current, IReadOnlyList<PluginLoadFailure> standing)
    {
        // Whatever this reconcile attempt still holds, usually nothing, since a refused open leaves
        // EnsureScope holding nothing new, with State/Message overlaid rather than
        // discarded, so a mid-reconcile unknown failure keeps reporting what had landed.
        LoadOrderStatus held;
        if (current is null)
        {
            held = _closedForRebuild is { } rebuilding
                ? new LoadOrderStatus(LoadOrderState.Reconciling, rebuilding.Planned, rebuilding.Active, [], false, [], UnlistedPluginSources, Version: _standing.Version)
                : LoadOrderStatus.None with { UnlistedPluginSources = UnlistedPluginSources, Version = _standing.Version };
        }
        else
        {
            var state = _conflictsComputed && !_validating ? LoadOrderState.Ready : LoadOrderState.Reconciling;
            held = new LoadOrderStatus(state, _plannedCount, _activeCount, [.. _indexed], _conflictsComputed, standing, UnlistedPluginSources, Version: _standing.Version, Validating: ValidationAsked());
        }

        var shown = current is null && _standing.Retried is { } retried ? retried : _standing;
        if (shown.HeldElsewhere is { } heldElsewhere)
            return held with { State = LoadOrderState.HeldElsewhere, Message = heldElsewhere };
        if (shown.Failure is { } failure)
            return held with { State = LoadOrderState.Failed, Message = failure };
        return held;
    }

    public long Sequence => _scope?.Store.Sequence ?? 0;

    // Written by the reconcile alone, under the exclusive right.
    private PluginSourceListing _listing = new([], new Dictionary<PluginAddress, MasterStyle>(PluginAddress.Comparer), []);

    /// <summary>What <see cref="IQueries.GetPluginSourceListing"/> answers.</summary>
    public PluginSourceListing PluginSource => Volatile.Read(ref _listing);

    private IReadOnlyList<UnreadableSource> UnlistedPluginSources =>
        [.. PluginSource.Unlisted.Select(unlisted => new UnreadableSource(unlisted.Reason, [_source.PluginSourceIn(unlisted.Source.Folder)]))];

    // Polling, not the notification port: this answers one caller's own bound, not every
    // subscriber, and every write already serializes through IndexWriteGate, so a short poll
    // answers within one interval of landing.
    private static readonly TimeSpan SequencePollInterval = TimeSpan.FromMilliseconds(20);

    /// <summary>Polls <see cref="Sequence"/> until it reaches <paramref name="atLeast"/> or
    /// <paramref name="timeout"/> elapses on the injected clock. True the moment it lands; false,
    /// never a throw, on a timeout: the answer is "not yet".</summary>
    public async Task<bool> AwaitSequenceAsync(long atLeast, TimeSpan timeout)
    {
        var deadline = _timeProvider.GetUtcNow() + timeout;
        while (true)
        {
            if (Sequence >= atLeast) return true;
            var remaining = deadline - _timeProvider.GetUtcNow();
            if (remaining <= TimeSpan.Zero) return false;
            await Task.Delay(remaining < SequencePollInterval ? remaining : SequencePollInterval, _timeProvider).ConfigureAwait(false);
        }
    }

    /// <summary>A read met the store's invalidation: reconciling reopens the store (ADR-0003).</summary>
    public void RecoverFromInvalidation() => AskReconcile();

    // ADR-0013.
    private void AskReconcile()
    {
        lock (_turns)
        {
            _reconcileAsked = true;
            WakeWorker();
        }
    }

    // ADR-0001: the files a change names are read again, a plugin it names with no file is read whole, and a change that
    // names none checks every plugin.
    private void OnChange(IReadOnlyCollection<PluginChange>? changes)
    {
        if (changes is null)
        {
            AskCheck();
            return;
        }
        lock (_turns)
        {
            foreach (var (plugin, files) in changes) Name(plugin, files, []);
            WakeWorker();
        }
    }

    // Guarded by _turns.
    private void Name(PluginAddress plugin, IReadOnlyList<string>? files, IReadOnlyList<WrittenDocument> documents)
    {
        if (files is null)
        {
            _named.Add(plugin);
            return;
        }
        if (!_namedFiles.TryGetValue(plugin, out var asked)) _namedFiles[plugin] = asked = new AskedFiles();
        asked.Add(files, documents);
    }

    public Task<string?> Hold(IReadOnlyList<HandedPlugin>? written, CancellationToken cancel)
    {
        var held = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var plugins = Distinct(written?.Select(handed => handed.Plugin));
        OwnWrites.Handed(plugins);
        held.Task.ContinueWith(_ => OwnWrites.Held(plugins), TaskScheduler.Default);
        lock (_turns)
        {
            if (_disposed) held.SetResult(Closed);
            else if (written is null)
            {
                _checkHands.Add(held);
                AskCheck();
            }
            else
            {
                _namedHands.Add(new Hand(held, written, Interlocked.Read(ref _listingsBegun)));
                foreach (var (plugin, files, documents, _) in written) Name(plugin, files, documents);
                WakeWorker();
            }
        }
        return held.Task.WaitAsync(cancel);
    }

    private sealed record Hand(TaskCompletionSource<string?> Held, IReadOnlyList<HandedPlugin> Plugins, long ListingsBegunWhenHanded);

    public IDisposable Writing(IReadOnlyCollection<PluginAddress>? plugins)
    {
        var writing = Distinct(plugins);
        OwnWrites.Begin(writing);
        return new Written(this, writing);
    }

    // Null names every plugin, as a write that could not name its plugins may touch any.
    private List<PluginAddress> Distinct(IEnumerable<PluginAddress>? plugins) =>
        [.. (plugins ?? (_scope?.LoadOrder ?? _holder.Held?.Snapshot)?.Plugins.Select(plugin => plugin.Key) ?? []).Distinct(PluginAddress.Comparer)];

    // A change named of the plugins waits for the write, and one a read passed by meanwhile is read whole (ADR-0003).
    private sealed class Written(Indexer index, IReadOnlyCollection<PluginAddress> plugins) : IDisposable
    {
        public void Dispose()
        {
            lock (index._turns)
            {
                foreach (var plugin in index.OwnWrites.OnDisk(plugins)) index.Name(plugin, null, []);
                index.WakeWorker();
            }
        }
    }

    private void NameWhole(IReadOnlyList<PluginAddress> plugins)
    {
        if (plugins.Count == 0) return;
        lock (_turns)
        {
            foreach (var plugin in plugins) Name(plugin, null, []);
            WakeWorker();
        }
    }

    // Worker-only: each plugin a read this turn stopped short of, as an own write began on it.
    private readonly HashSet<PluginAddress> _overtaken = new(PluginAddress.Comparer);

    // ADR-0003: a read of a plugin's disk passes it by while an own write is on its way there, and commits nothing it read
    // after one began. False when it did either.
    private bool AsideFromOwnWrites(OpenScope scope, PluginAddress plugin, Action read)
    {
        var since = OwnWrites.Now();
        if (!OwnWrites.ToDisk(plugin))
        {
            using (scope.Store.GuardedBy(() => OwnWrites.Began(plugin, since))) read();
            if (!OwnWrites.Began(plugin, since)) return true;
        }
        _overtaken.Add(plugin);
        return false;
    }

    // A named read an own write overtook is named again with every hand that named it. Its files are then read from disk, as
    // the write may since have handed a newer document.
    private List<Hand> TakeAgain(HashSet<PluginAddress> named, Dictionary<PluginAddress, AskedFiles> files, List<Hand> hands)
    {
        List<Hand> again = [.. hands.Where(hand => hand.Plugins.Any(handed => _overtaken.Contains(handed.Plugin)))];
        if (_overtaken.Count == 0) return again;
        lock (_turns)
        {
            if (_disposed) return [];
            foreach (var plugin in _overtaken.Where(named.Contains)) Name(plugin, null, []);
            foreach (var (plugin, asked) in files.Where(asked => _overtaken.Contains(asked.Key))) Name(plugin, asked.Files, []);
            NameAgain(again);
            WakeWorker();
        }
        _overtaken.Clear();
        return again;
    }

    // ADR-0012: a hand naming a plugin the load order does not hold, such as plugin source written where none was listed, waits
    // for a listing begun after it, and is then named again.
    private List<Hand> UnlistedAgain(IEnumerable<Hand> hands)
    {
        var loadOrder = _scope?.LoadOrder;
        List<Hand> unlisted = [.. hands.Where(hand => hand.ListingsBegunWhenHanded == Interlocked.Read(ref _listingsBegun)
            && hand.Plugins.Any(handed => loadOrder?.Plugin(handed.Plugin) is null))];
        if (unlisted.Count == 0) return unlisted;
        lock (_turns)
        {
            if (_disposed) return [];
            NameAgain(unlisted);
            _reconcileAsked = true;
            WakeWorker();
        }
        return unlisted;
    }

    // Guarded by _turns.
    private void NameAgain(IEnumerable<Hand> hands)
    {
        foreach (var hand in hands)
        {
            _namedHands.Add(hand);
            foreach (var handed in hand.Plugins) Name(handed.Plugin, handed.Files, []);
        }
    }

    private const string Closed = "mEdit's record index closed before it read the plugin source mEdit wrote.";

    private static void Answer(List<TaskCompletionSource<string?>> hands, string? unread)
    {
        foreach (var hand in hands) hand.TrySetResult(unread);
    }

    // A path named without its document is read from its file, so another program's write in the stamp's tick is not
    // taken for mEdit's (ADR-0003).
    private sealed class AskedFiles
    {
        private static readonly StringComparer PathComparer = StringComparer.FromComparison(FilePaths.Comparison);
        private readonly Dictionary<string, WrittenDocument> _documents = new(PathComparer);
        private readonly HashSet<string> _fromFile = new(PathComparer);

        public List<string> Files { get; } = [];

        public IReadOnlyList<WrittenDocument> Handed => [.. _documents.Where(document => !_fromFile.Contains(document.Key)).Select(document => document.Value)];

        public void Add(IReadOnlyList<string> files, IReadOnlyList<WrittenDocument> documents)
        {
            Files.AddRange(files);
            foreach (var document in documents) _documents[Path.GetFullPath(document.Path)] = document;
            _fromFile.UnionWith(files.Select(Path.GetFullPath).Where(path => !documents.Any(document => PathComparer.Equals(Path.GetFullPath(document.Path), path))));
        }
    }

    private void AskCheck()
    {
        lock (_turns)
        {
            _checkAsked = true;
            WakeWorker();
        }
    }

    // Lock order: _lock, then _turns. Nothing holding _turns takes _lock.
    private bool ValidationAsked()
    {
        lock (_turns) return _validatingTurn || _checkAsked || _named.Count > 0 || _namedFiles.Count > 0;
    }

    private void WakeWorker()
    {
        if (_working || _disposed) return;
        _working = true;
        Task.Factory.StartNew(Work, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
    }

    private void Work()
    {
        while (NextTurn() is { } turn)
        {
            TellIfUntold();
            try { turn(); }
            catch (Exception ex) when (!CancelledBy(ex, CancellationToken.None))
            {
                _logger.LogError(ex, "Keeping the record index current failed unexpectedly");
                try { PublishStatus(); }
                catch (Exception publishFault) when (!CancelledBy(publishFault, CancellationToken.None))
                {
                    _logger.LogError(publishFault, "Publishing the status after a failed turn failed");
                }
            }
            lock (_turns) _validatingTurn = false;
            TellIfUntold();
        }
    }

    private void TellIfUntold()
    {
        try { if (Untold()) PublishStatus(); }
        catch (Exception publishFault) when (!CancelledBy(publishFault, CancellationToken.None))
        {
            _logger.LogError(publishFault, "Publishing the status around a turn failed");
        }
    }

    private Action? NextTurn()
    {
        lock (_turns)
        {
            if (_disposed || (!_reconcileAsked && !_checkAsked && _named.Count == 0 && _namedFiles.Count == 0 && _namedHands.Count == 0))
            {
                _working = false;
                return null;
            }
            if (_reconcileAsked || _checkAsked)
            {
                var check = _checkAsked;
                List<TaskCompletionSource<string?>> checking = check ? [.. _checkHands] : [];
                if (check) _checkHands.Clear();
                _validatingTurn = check;
                (_reconcileAsked, _checkAsked) = (false, false);
                return () => ReconcileHeld(check, checking);
            }
            if (TakeNamed(_ => false) is not { } named)
            {
                _working = false;
                return null;
            }
            _validatingTurn = true;
            return named;
        }
    }

    // Guarded by _turns. Leaves the names of plugins still to land or an own write is on its way to, and every hand naming
    // one with each plugin it names.
    private Action? TakeNamed(Func<PluginAddress, bool> stillToLand)
    {
        HashSet<PluginAddress> waiting = new(
            _named.Concat(_namedFiles.Keys).Where(key => stillToLand(key) || OwnWrites.ToDisk(key)), PluginAddress.Comparer);
        List<Hand> handsWaiting;
        int waited;
        do
        {
            waited = waiting.Count;
            handsWaiting = [.. _namedHands.Where(hand => hand.Plugins.Any(handed => waiting.Contains(handed.Plugin)))];
            waiting.UnionWith(handsWaiting.SelectMany(hand => hand.Plugins.Select(handed => handed.Plugin)));
        }
        while (waiting.Count > waited);

        HashSet<PluginAddress> named = new(_named.Where(key => !waiting.Contains(key)), PluginAddress.Comparer);
        Dictionary<PluginAddress, AskedFiles> files = _namedFiles.Where(asked => !waiting.Contains(asked.Key)).ToDictionary(PluginAddress.Comparer);
        List<Hand> hands = [.. _namedHands.Except(handsWaiting)];
        if (named.Count == 0 && files.Count == 0 && hands.Count == 0) return null;
        _named.ExceptWith(named);
        foreach (var key in files.Keys) _namedFiles.Remove(key);
        _namedHands.RemoveAll(hands.Contains);
        return () => ValidateAndPublish(named, files, hands);
    }

    private bool NamedWaits()
    {
        lock (_turns) return _named.Count > 0 || _namedFiles.Count > 0 || _namedHands.Count > 0;
    }

    // ADR-0029: long work lands what was named meanwhile between its steps, except a plugin still to land, and nothing while
    // a newer load order waits. A landing that reopened the store stops the work with its failure.
    private bool LandNamedBetween(OpenScope scope, Func<PluginAddress, bool> stillToLand)
    {
        Action? landing;
        bool validating;
        var newerWaits = !ReferenceEquals(_holder.Held?.Snapshot, scope.Handed);
        lock (_turns)
        {
            if (newerWaits || TakeNamed(stillToLand) is not { } taken) return false;
            landing = taken;
            (validating, _validatingTurn) = (_validatingTurn, true);
        }
        try { landing(); }
        finally { lock (_turns) _validatingTurn = validating; }
        lock (_lock)
        {
            if (!ReferenceEquals(_scope, scope)) throw new IndexFaultException(_standing.Failure ?? NotReopened);
        }
        return true;
    }

    private void ValidateAndPublish(
        HashSet<PluginAddress> named, Dictionary<PluginAddress, AskedFiles> files, List<Hand> hands)
    {
        var moved = false;
        string? unread = Stopped;
        HashSet<PluginAddress> read = new(PluginAddress.Comparer);
        _exclusive.Enter();
        _overtaken.Clear();
        try
        {
            bool opened, failureStands;
            lock (_lock)
            {
                opened = _scope is not null;
                failureStands = _standing.Failure is not null;
            }
            // The next change tries a failure, or a listing, again (plugins.md, States, story 6; ADR-0003).
            if (failureStands || PluginSource.Unlisted.Count > 0) AskReconcile();
            if (!opened) return;
            var failure = ValidationFailure(() => read.UnionWith(ValidateNamed(named, files)), CancellationToken.None, out var mayOwe);
            // A read the gate stopped once, with no failure standing, is owed, not failed: it is read again as an overtaken one is.
            if (mayOwe && !failureStands)
            {
                _overtaken.UnionWith(named.Concat(files.Keys));
                failure = null;
            }
            // Only a check of every plugin clears a failure: one that passes here read only the plugins named.
            if (failure is not null) moved = Swap(standing => standing with { Failure = failure });
            unread = NotReadBecause(failure);
        }
        finally
        {
            var again = TakeAgain(named, files, hands);
            if (unread is null) again.AddRange(UnlistedAgain(hands.Except(again)));
            foreach (var hand in hands.Except(again)) hand.Held.TrySetResult(unread ?? WhyNotHeld(hand.Plugins, read));
            _exclusive.Exit();
        }
        if (moved) PublishStatus();
    }

    private const string Stopped = "mEdit's record index stopped before it read the plugin source mEdit wrote.";

    private static string? NotReadBecause(string? reason) => reason is null ? null : NotReadYet + reason;

    private string? WhyNotHeld(IReadOnlyList<HandedPlugin> plugins, HashSet<PluginAddress> read)
    {
        var states = ReadStatesOf(out var scope);
        if (scope is null) return Stopped;
        List<string> unheld = [.. plugins.DistinctBy(handed => handed.Plugin, PluginAddress.Comparer).Select(handed => WhyNotHeld(scope, states, handed, read)).OfType<string>()];
        return unheld.Count == 0 ? null : NotReadYet + string.Join(" ", unheld);
    }

    private string? WhyNotHeld(OpenScope scope, PluginReadStates states, HandedPlugin handed, HashSet<PluginAddress> read)
    {
        var plugin = handed.Plugin;
        var named = $"{plugin.Name} ({plugin.Origin})";
        var state = states.Of(plugin);
        if (scope.LoadOrder.Plugin(plugin) is not { } registered)
            return state.Reason is { } failed ? $"{named}: {failed}" : $"the load order does not hold {named}.";
        var fromBinary = handed.OfSource && scope.Projector.TruthOf(registered) != DerivedFrom.SourceTree;
        var whySource = fromBinary ? UnreadableSources.WhySourceDoesNotRead(registered, _source, state.TreeStopped)?.Reason : state.TreeStopped?.Reason;
        List<string> reasons = [.. new[] { whySource, state.Reason }.OfType<string>().Distinct(StringComparer.Ordinal)];
        if (reasons.Count > 0) return $"{named}: {string.Join(" ", reasons)}";
        if (fromBinary) return $"the load order names no plugin source of {named}, so its rows are read from its binary.";
        return read.Contains(plugin) ? null : $"{named} was not read.";
    }

    private List<PluginAddress> ValidateNamed(HashSet<PluginAddress> named, Dictionary<PluginAddress, AskedFiles> files)
    {
        var scope = RequireScope();
        List<PluginAddress> readAlone = [.. scope.Held.Plugins
            .Where(plugin => !named.Contains(plugin.Key) && files.TryGetValue(plugin.Key, out var asked) && ReadFiles(scope, plugin, asked))
            .Select(plugin => plugin.Key)];
        named.UnionWith(files.Keys.Where(key => !readAlone.Contains(key, PluginAddress.Comparer)));
        var holding = scope.Held.Plugins.Where(plugin => named.Contains(plugin.Key)).ToList();
        if (holding.Count > 0 || scope.Store.SweepOwed) Validate(scope, holding, CancellationToken.None);
        // A plugin that failed to open is not held: the reconcile opens it again. One with no plugin file joins and leaves when
        // its plugin source does, which the reconcile lists again (ADR-0012).
        if (named.Any(key => scope.Handed.Plugin(key) is null)
            || scope.LoadOrder.Plugins.Any(plugin => named.Contains(plugin.Key) && scope.Held.Find(plugin.Key) is null)) AskReconcile();
        return [.. holding.Select(plugin => plugin.Key), .. readAlone];
    }

    // A read that stands on a failure is cleared only by reading the plugin whole, as is one the named read fails on.
    private bool ReadFiles(OpenScope scope, PluginMetadata plugin, AskedFiles asked)
    {
        if (scope.Held.IsHeldWithAFailure(plugin.Key) || scope.Failed.Holds(plugin.Key)) return false;
        try
        {
            var alone = false;
            return !AsideFromOwnWrites(scope, plugin.Key, () => alone = scope.Projector.ReadFiles(plugin.Registered, asked.Files, asked.Handed))
                || alone;
        }
        catch (Exception ex) when (FailsOnePlugin(ex, CancellationToken.None))
        {
            _logger.LogWarning(ex, "Could not read the files named of {Plugin} ({Origin}), so it is read whole", plugin.Name, plugin.Origin);
            return false;
        }
    }

    // Disposal is read with the exclusive right held, which Dispose takes after setting it, so no
    // reconcile opens a store after Dispose.
    private void ReconcileHeld(bool check, List<TaskCompletionSource<string?>> checking)
    {
        string? unread = Stopped;
        var owed = false;
        try
        {
            unread = Reconcile(() =>
            {
                lock (_turns) return _disposed ? null : _holder.Held;
            }, check, out owed);
        }
        finally
        {
            if (owed) OweCheck(checking);
            else Answer(checking, unread);
        }
    }

    // Each hand of the check waits for the one owed.
    private void OweCheck(List<TaskCompletionSource<string?>> checking)
    {
        lock (_turns)
        {
            if (_disposed)
            {
                Answer(checking, Closed);
                return;
            }
            _checkHands.AddRange(checking);
        }
        AskCheck();
    }

    // ADR-0013's one verb, then, for a check of the disk, every plugin validated. The arrival is read once the
    // exclusive right is held, so a refill reconciles the load order held then. Null reconciles nothing.
    private string? Reconcile(Func<(LoadOrderSnapshot Snapshot, long Version)?> arrival, bool check, out bool owed)
    {
        bool arrived;
        string? refusal;
        owed = false;
        try
        {
            arrived = ReconcileOrRefuse(arrival, check, out refusal, out owed);
        }
        catch (OperationCanceledException ex)
        {
            // Superseded by a rebuild, which publishes the status itself, or by disposal.
            _logger.LogInformation(ex, "Load order reconcile was superseded before it completed");
            return Stopped;
        }
        if (!arrived) return Stopped;
        return NotReadBecause(refusal);
    }

    private const string NotReadYet = "mEdit's record index has not read the plugin source mEdit wrote: ";

    // A superseded reconcile throws and publishes nothing.
    private bool ReconcileOrRefuse(
        Func<(LoadOrderSnapshot Snapshot, long Version)?> arrival, bool check, out string? refusal, out bool owed)
    {
        owed = false;
        _exclusive.Enter();
        var token = CancellationToken.None;
        var superseded = false;
        var progressed = false;
        long version = 0;
        string? heldElsewhere = null;
        string? failure = null;
        refusal = null;
        try
        {
            if (arrival() is not { } resolved) return false;
            var (handed, arrived) = resolved;
            Interlocked.Increment(ref _listingsBegun);
            var listed = ListPluginSource(handed, out var unlisted);
            var listing = new PluginSourceListing(listed, DeclaredStyles(listed, handed.GameRelease), unlisted);
            Volatile.Write(ref _listing, listing);
            var snapshot = handed.WithPluginSource(listing.Plugins);
            version = arrived;
            if (_logger.IsEnabled(LogLevel.Debug))
            {
                _logger.LogDebug("Reconciling load order. DataFolder={DataFolder} Instance={Instance} Plugins={Count} Game={Game}",
                    snapshot.DataFolderPath, snapshot.InstanceRoot, snapshot.Plugins.Count, snapshot.GameRelease);
            }

            // The swap below clears a failure, so validating is what tries it again, and the status says so until it ends.
            bool failureStood;
            lock (_lock) failureStood = _standing.Failure is not null;
            check |= failureStood;
            if (check) lock (_turns) _validatingTurn = true;

            // A fresh attempt starting: the previous attempt's refusals are stale whichever way this one goes.
            // With no store open they show, as Retried, until this attempt opens one or ends (plugins.md, States, story 6).
            progressed = Swap(standing => _scope is null ? standing.Retrying() : standing.WithoutRefusals());
            token = BeginReconcile();
            if (EnsureScope(snapshot, handed, listing.Styles, out heldElsewhere, out failure) is not { } scope)
            {
                // Refused, or failed with a reason: nothing is held here (EnsureScope tore the
                // previous scope down before the open that refused).
                return true;
            }
            progressed |= ReconcileProgressively(scope, snapshot, token);
            lock (_lock) check |= _openedUnchecked;
            if (!check) return true;
            failure = ValidateHeld(token, out var mayOwe);
            // Stopped by the gate once, with no failure standing, the check is owed rather than failed (Usable first).
            if (mayOwe && !failureStood) (failure, owed) = (null, true);
            lock (_lock) _openedUnchecked = false;
            return true;
        }
        catch (Exception ex) when (CancelledBy(ex, token))
        {
            superseded = true;
            throw;
        }
        catch (Exception ex) when (!CancelledBy(ex, token))
        {
            // Every type, out of memory included: nothing above observes a throw, so one left here
            // would leave the status Reconciling for ever (plugins.md, States, story 6).
            _logger.LogError(ex, "Load order reconcile failed");
            failure = FailureAfterReopening(ex);
            return true;
        }
        finally
        {
            EndReconcile();
            refusal = heldElsewhere ?? failure;
            try
            {
                if (!superseded)
                {
                    bool swapped;
                    lock (_lock)
                    {
                        _validating = false;
                        swapped = Swap(standing => standing with
                        {
                            Version = Math.Max(standing.Version, version),
                            Failure = failure ?? standing.Failure,
                            Retried = null,
                        });
                    }
                    if (swapped || progressed || Untold()) PublishStatus();
                }
                else Swap(standing => standing with { Retried = null });
            }
            finally { ExitExclusive(); }
        }
    }

    private bool CancelledBy(Exception ex, CancellationToken token) =>
        ex is OperationCanceledException && (token.IsCancellationRequested || _disposal.IsCancellationRequested);

    // ADR-0003: recovery is not gated. The plugins read before the fatal keep their rows, so the held
    // plugins and the indexed list stay. Runs with the exclusive right held.
    private string FailureAfterReopening(Exception cause)
    {
        if (cause is not IndexFaultException { Fault: IndexFault.Invalidated }) return cause.Message;
        try
        {
            return ReopenStore() is { } notReopened ? NotReopenedAfter(cause, notReopened) : cause.Message;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogError(ex, "Reopening the record index failed");
            return NotReopenedAfter(cause, NotReopenedBecause(ex));
        }
    }

    private const string NotReopened = "mEdit's record index was not reopened";

    private static readonly string NotReopenedUndrained = IndexWriteGate.NotDrained(NotReopened, "It is retried at the next check of the disk.");

    private static string NotReopenedBecause(Exception reason) => $"{NotReopened}: {reason.Message}";

    private static string NotReopenedAfter(Exception cause, string notReopened) => $"{cause.Message} {notReopened}";

    private OpenScope ScopeOn(
        HeldPlugins held, Store.Store store, LoadOrderSnapshot snapshot, LoadOrderSnapshot handed, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        new(held, store, new Projector(store, held.Find, _source, _logger), new FailedReads(store, _source), snapshot, handed, pluginSourceStyles);

    // A mod source that cannot be listed keeps the plugins it was last listed with and fails no index: it is an unreadable
    // plugin source, whose plugin files read from their binaries (plugins.md, A row, Plugin).
    private List<RegisteredPlugin> ListPluginSource(LoadOrderSnapshot handed, out List<UnlistedPluginSource> unlisted)
    {
        List<RegisteredPlugin> listed = [];
        unlisted = [];
        foreach (var source in handed.ModSources)
        {
            if (_source.PluginsWithPluginSourceIn(source.Folder).Holds(out var names, out var failure))
            {
                listed.AddRange(names.Select(source.PluginOf));
                continue;
            }
            _logger.LogWarning("Could not list the plugin source of {Mod}: {Reason}", source.Mod, failure.Reason);
            unlisted.Add(new UnlistedPluginSource(source, failure.Reason));
            listed.AddRange(_listing.Plugins.Where(plugin => string.Equals(plugin.Origin, source.Mod, StringComparison.OrdinalIgnoreCase)));
        }
        return listed;
    }

    // Every listed plugin's style where masters carry one (ADR-0012), since a file can go before the next listing. With no
    // header read, its own read says why.
    private Dictionary<PluginAddress, MasterStyle> DeclaredStyles(IReadOnlyList<RegisteredPlugin> listed, GameRelease release)
    {
        Dictionary<PluginAddress, MasterStyle> styles = new(PluginAddress.Comparer);
        if (!GameConstants.Get(release).SeparateMasterLoadOrders) return styles;
        foreach (var plugin in listed)
        {
            if (_source.HeaderOf(plugin, release).Holds(out var header, out _)) styles[plugin.Key] = header.Style;
        }
        return styles;
    }

    private string? ReopenStore()
    {
        OpenScope? current;
        using (_gate.Enter())
        {
            lock (_lock)
            {
                current = _scope;
                _scope = null;
                _reopenOwed |= current is not null;
            }
        }
        if (current is null) return null;
        if (!_storeFactory.Close(current.Store)) return NotReopenedUndrained;

        var snapshot = current.LoadOrder;
        var held = current.Held;
        // Held to the swap, as EnsureScope holds it.
        using (_gate.Enter())
        {
            var fresh = CreateStore(snapshot, held, out var heldElsewhere);
            if (fresh is null) return $"{NotReopened}: {heldElsewhere}";
            lock (_lock) (_scope, _openedUnchecked, _conflictsComputed, _reopenOwed) = (ScopeOn(held, fresh, snapshot, current.Handed, current.PluginSourceStyles), true, false, false);
        }
        PublishStatus();
        return null;
    }

    // plugins.md, States, story 4.
    private Store.Store? CreateStore(LoadOrderSnapshot snapshot, HeldPlugins held, out string? heldElsewhere)
    {
        _logger.LogDebug("Initializing record index");
        var fresh = _storeFactory.Create(
            snapshot.GameRelease, snapshot.InstanceRoot, () => held.OpenedPlugins,
            () => Status.State == LoadOrderState.Ready, out heldElsewhere);
        var refusal = heldElsewhere;
        if (fresh is null) Swap(standing => standing with { HeldElsewhere = refusal });
        return fresh;
    }

    private bool FailsOnePlugin(Exception ex, CancellationToken token) =>
        ex is not IndexFaultException { Fault: IndexFault.Invalidated } && !CancelledBy(ex, token);

    // A whole read after a validation that ran out of memory would run out again.
    private bool RetriedByAWholeRead(Exception ex, CancellationToken token) =>
        !IndexFaultException.RanOutOfMemory(ex) && FailsOnePlugin(ex, token);

    // Called with the exclusive right held, so no other reconcile can be in flight.
    private CancellationToken BeginReconcile()
    {
        var cts = new CancellationTokenSource();
        lock (_turns) _reconcileCancellation = cts;
        return cts.Token;
    }

    private void EndReconcile()
    {
        lock (_turns)
        {
            var cts = _reconcileCancellation;
            _reconcileCancellation = null;
            cts?.Dispose();
        }
    }

    // ADR-0010.
    // Published before any plugin is opened, which is what makes the reconcile progressive.
    private OpenScope? EnsureScope(
        LoadOrderSnapshot snapshot, LoadOrderSnapshot handed, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles, out string? heldElsewhere,
        out string? failure)
    {
        (heldElsewhere, failure) = (null, null);
        IndexFaultException? invalidation = null;
        if (_scope is { } current && IndexScope.Of(current.Held).Matches(snapshot))
        {
            invalidation = current.Store.Invalidation();
            if (invalidation is null)
            {
                var kept = current with { LoadOrder = snapshot, Handed = handed, PluginSourceStyles = pluginSourceStyles };
                lock (_lock) _scope = kept;
                return kept;
            }
        }
        OpenScope? leaving;
        bool reopening;
        using (_gate.Enter())
        {
            lock (_lock)
            {
                leaving = DetachCurrent();
                _reopenOwed |= invalidation is not null;
                reopening = _reopenOwed;
            }
            _filter.DropWhenOutside(snapshot);
        }
        if (!_storeFactory.Close(leaving?.Store, snapshot.InstanceRoot))
        {
            failure = NotReopenedWith(NotReopenedUndrained);
            return null;
        }

        var createTimer = Stopwatch.StartNew();
        var held = new HeldPlugins(
            _adapter, _source, snapshot.DataFolderPath, snapshot.InstanceRoot, snapshot.GameRelease, _logger);
        Store.Store? fresh = null;
        OpenScope scope;
        try
        {
            // Held from the open, whose commit materializes the filter in force, to the swap: a filter set or
            // cleared meanwhile waits and lands on this store, and the filter's SQL never runs under _lock.
            using var writes = _gate.Enter();
            fresh = CreateStore(snapshot, held, out heldElsewhere);
            if (fresh is null) return null;
            scope = ScopeOn(held, fresh, snapshot, handed, pluginSourceStyles);
            lock (_lock)
            {
                _indexed.Clear();
                _conflictsComputed = false;
                _plannedCount = 0;
                _activeCount = 0;
                _collisionFailures = [];
                _closedForRebuild = null;
                _scope = scope;
                _openedUnchecked = true;
                _reopenOwed = false;
            }
            fresh = null;
        }
        catch (Exception ex) when (reopening && ex is not OperationCanceledException)
        {
            _logger.LogError(ex, "Reopening the record index failed");
            failure = NotReopenedWith(NotReopenedBecause(ex));
            return null;
        }
        finally
        {
            fresh?.Dispose();
        }
        if (_logger.IsEnabled(LogLevel.Debug))
        {
            _logger.LogDebug("Record index initialized in {ElapsedMs} ms", createTimer.ElapsedMilliseconds);
        }
        PublishStatus();
        return scope;

        string NotReopenedWith(string notReopened) => invalidation is null ? notReopened : NotReopenedAfter(invalidation, notReopened);
    }

    // The diff is computed first and without side effects, so a snapshot that moves nothing writes nothing and publishes no status.

    // Registrations the snapshot has stopped naming are dropped before anything new is opened, so a
    // freshly opened index file's last-run rows stop answering as early as possible. False when the
    // snapshot moved nothing.
    private bool ReconcileProgressively(OpenScope scope, LoadOrderSnapshot snapshot, CancellationToken token)
    {
        var (held, store) = (scope.Held, scope.Store);
        FailCollisions(snapshot.CollisionReasons());
        _readLanguage = snapshot.StringsLanguage;
        store.Spellings = new([.. snapshot.Active.Select(plugin => plugin.Name), .. snapshot.Plugins.Select(plugin => plugin.Name)]);
        var resolved = snapshot.Plugins;
        // A hash is kept only for a file the load order names, or the kept hashes grow by every path
        // a session ever read.
        _adapter.KeepStateOf(resolved.Select(r => r.Path).ToHashSet(StringComparer.Ordinal));
        var wanted = resolved.ToDictionary(r => r.Key, PluginAddress.Comparer);
        var open = held.Plugins.ToDictionary(p => p.Key, PluginAddress.Comparer);

        // Registered, held, or held only as a failure row: a plugin the snapshot has stopped naming
        // leaves by every one of those doors, so a stale error row cannot outlive its plugin.
        var leaving = store.RegisteredPlugins()
            .Concat(held.Plugins.Select(p => p.Key))
            .Concat(scope.Failed.Keys)
            .Where(k => !wanted.ContainsKey(k))
            .Distinct(PluginAddress.Comparer)
            .ToList();
        var moved = resolved
            .Select(r => r.Key)
            .Where(key => open.TryGetValue(key, out var h) && (h.Key != key || h.Path != wanted[key].Path || h.Provider != wanted[key].Provider || h.Registration != Registration.In(snapshot, key)))
            .ToList();
        var respelled = resolved.Select(r => r.Key).Where(key => held.IsSpelledOtherwise(key)).ToList();
        var derivations = store.Reads.GetDerivations();
        var stringsReads = store.Reads.GetStringsReads();
        var namesLanguages = store.Reads.GetNamesLanguages();
        var spelled = store.IndexedStamps([]);
        // A plugin's text is read through its strings files, so other ones are a new read of it (ADR-0003). So is a
        // plugin whose rows spell it or a master otherwise than the load order now does.
        var restrung = resolved
            .Where(r => open.TryGetValue(r.Key, out var h)
                && (!h.Strings.Equals(r.Strings)
                    || !StringsStillRead(snapshot, r, derivations.TryGetValue(r.Key, out var d) ? d : null, stringsReads.GetValueOrDefault(r.Key), namesLanguages.GetValueOrDefault(r.Key))
                    || spelled.SpelledOtherwise(h, store.Spellings)))
            .ToList();
        // A plugin in an error state whose bytes have not changed is not arriving: retrying it would
        // pay the failed parse again on every snapshot that merely mentions it.
        var arriving = resolved.Where(r => !open.ContainsKey(r.Key) && !scope.Failed.StillFailing(r)).ToList();
        // ADR-0007: which truth a plugin reads is its folder's answer, and the stamp
        // records the one its rows came from. A repository made or removed moves the first alone, and no
        // load-order difference above names them.
        var reDerived = resolved.Where(r => open.ContainsKey(r.Key) && TruthMoved(scope, r, derivations)).ToList();

        bool conflictsComputed;
        lock (_lock) conflictsComputed = _conflictsComputed;
        if (leaving.Count == 0 && moved.Count == 0 && respelled.Count == 0 && arriving.Count == 0 && reDerived.Count == 0 && restrung.Count == 0
            && conflictsComputed)
        {
            _logger.LogDebug("Load order snapshot is identical to what is held; nothing to reconcile");
            store.Commit(_ => store.SetStringsLanguage(_readLanguage));
            return false;
        }

        lock (_lock)
        {
            _conflictsComputed = false;
            _validating = true;
            _plannedCount = resolved.Count;
            _activeCount = snapshot.Active.Count;
        }
        // Reconciling begins here, with the total known: the first status a subscriber sees for
        // this reconcile.
        PublishStatus();

        store.Commit(_ => store.SetStringsLanguage(_readLanguage));
        if (leaving.Count > 0) store.Commit(_ => leaving.ForEach(store.Unregister));
        foreach (var key in leaving)
        {
            held.Remove(key);
            lock (_lock) _indexed.RemoveAll(i => PluginAddress.Comparer.Equals(new PluginAddress(i.Name, i.Origin), key));
            scope.Failed.Forget(key);
        }
        if (leaving.Count > 0) PublishStatus();

        // ADR-0012.
        if (moved.Count > 0) store.Commit(_ => moved.ForEach(key => store.Register(held.Update(open[key], wanted[key], Registration.In(snapshot, key)))));
        if (respelled.Count > 0)
        {
            foreach (var key in respelled)
            {
                held.RespellFailure(key);
            }
            lock (_lock)
            {
                foreach (var key in respelled)
                {
                    var at = _indexed.FindIndex(i => PluginAddress.Comparer.Equals(i, key));
                    if (at >= 0) _indexed[at] = key;
                }
            }
            PublishStatus();
        }

        HashSet<PluginAddress> toArrive = new(arriving.Select(plugin => plugin.Key), PluginAddress.Comparer);
        ReadEachLandingBetween(scope, reDerived, toArrive.Contains, plugin => ReDerive(scope, plugin, token), token);
        ReadEachLandingBetween(scope, restrung, toArrive.Contains, plugin =>
            ReadOne(scope, plugin, state =>
                held.Open(plugin, Registration.In(snapshot, plugin.Key), snapshot, scope.PluginSourceStyles).Holds(out var metadata, out var failure)
                    ? ReadWhole(scope, metadata, state)
                    : ReadOutcome.Failed(failure), token), token);

        // Two distinct numbers: time to the first queryable plugin (the tree becomes usable) and
        // time to the winner sweep completing. Measured here rather than client-side, where the
        // 500 ms status poll caps the resolution.
        var timer = Stopwatch.StartNew();
        long? firstUsableMs = null;

        // One at a time: opening the whole set first would cost the same total time but make every
        // plugin wait on the slowest before any could be indexed, and bury each open failure.
        var pending = new Queue<RegisteredPlugin>(arriving);
        // Read in the first landing, for every landing: a queued plugin's rows change only when it lands.
        var indexed = new Lazy<Store.IndexedStamps>(() => store.IndexedStamps(arriving.Select(plugin => plugin.Key)));
        while (pending.Count > 0)
        {
            if (LandArrivals(scope, snapshot, pending, indexed, token) > 0) firstUsableMs ??= timer.ElapsedMilliseconds;
            LandNamedBetween(scope, key => pending.Any(plugin => PluginAddress.Comparer.Equals(plugin.Key, key)));
        }

        // The whole-set sweep, and the moment conflict information becomes correct: a plugin that
        // arrived earlier was browsable but its winner state was not yet decided (ADR-0013).
        _logger.LogDebug("Computing winners");
        var winnersTimer = Stopwatch.StartNew();
        store.Commit(_ => store.UpdateWinners(snapshot.Active));
        // Ready itself publishes from the reconcile door, once this version is stamped in.
        lock (_lock) _conflictsComputed = true;

        if (_logger.IsEnabled(LogLevel.Information))
        {
            _logger.LogInformation(
                "Load order reconciled in {TotalMs} ms: {Arrived} arrived, {Moved} moved, {Left} left, {Held} held (first plugin usable after {FirstUsableMs} ms, winner sweep {WinnersMs} ms)",
                timer.ElapsedMilliseconds, arriving.Count, moved.Count, leaving.Count, held.Plugins.Count,
                firstUsableMs, winnersTimer.ElapsedMilliseconds);
        }
        return true;
    }

    // A plugin whose last read failed is the validation's to read again, once what it reads from changes.
    // A plugin with no rows has no truth to move from.
    private static bool TruthMoved(OpenScope scope, RegisteredPlugin plugin, IReadOnlyDictionary<PluginAddress, DerivedFrom> derivations) =>
        derivations.TryGetValue(plugin.Key, out var derivedFrom) && derivedFrom != scope.Projector.TruthOf(plugin)
        && !scope.Failed.Holds(plugin.Key);

    private void ReadEachLandingBetween(
        OpenScope scope, IReadOnlyList<RegisteredPlugin> plugins, Func<PluginAddress, bool> stillToLand, Action<RegisteredPlugin> read,
        CancellationToken token)
    {
        foreach (var plugin in plugins)
        {
            token.ThrowIfCancellationRequested();
            read(plugin);
            LandNamedBetween(scope, stillToLand);
        }
    }

    // A plugin whose folder gained or lost its repository or its tree since it was indexed. Nothing here
    // has compared the two truths, so the plugin is re-derived whole from the one its folder now offers.
    private void ReDerive(OpenScope scope, RegisteredPlugin plugin, CancellationToken token)
    {
        if (scope.Held.Find(plugin.Key) is not { } metadata) return;
        if (_logger.IsEnabled(LogLevel.Information))
        {
            _logger.LogInformation(
                "{Plugin} ({Origin}) now reads as {Truth}; re-deriving it", plugin.Name, plugin.Origin,
                scope.Projector.TruthOf(plugin));
        }
        ReadOne(scope, plugin, state => IndexOnePlugin(scope, metadata, state, token), token);
    }

    // plugins.md, A row, Plugin: one plugin that cannot be read is that row's "Failed to read", never
    // the whole index's failure.
    private void ReadOne(OpenScope scope, RegisteredPlugin plugin, Func<ReadState, ReadOutcome> read, CancellationToken token)
    {
        var started = _timeProvider.GetUtcNow();
        try
        {
            if (!AsideFromOwnWrites(scope, plugin.Key, () =>
                {
                    if (scope.Failed.Read(plugin, read).Failure is { } failure) FailRead(scope, plugin.Key, failure);
                }))
            {
                // Held, it would be validated but not read whole, so never listed: the reconcile its name asks opens it again.
                scope.Held.Remove(plugin.Key);
                NameWhole(OwnWrites.PassBy([plugin.Key]));
            }
        }
        catch (Exception ex) when (FailsOnePlugin(ex, token))
        {
            _logger.LogWarning(ex, "Could not read {Plugin} ({Origin})", plugin.Name, plugin.Origin);
            FailRead(scope, plugin.Key, ReadFailure(LoadFailureReason.Of(ex)));
        }
        finally
        {
            WarnIfSlow("Reading", plugin.Key, started);
        }
    }

    // plugins.md, A row, Plugin: each plugin of a case-only collision is that row's "Failed to read".
    private void FailCollisions(IReadOnlyList<(RegisteredPlugin Plugin, string Reason)> collisions)
    {
        IReadOnlyList<PluginLoadFailure> failures =
            [.. collisions.Select(c => new PluginLoadFailure(c.Plugin.Name, c.Plugin.Origin, c.Reason))];
        lock (_lock) _collisionFailures = failures;
    }

    private static string ReadFailure(string reason) => $"Could not read this plugin ({reason}).";

    // Registers first: the record index's reads are scoped by registration, so validate would otherwise
    // compare an empty row set against a full tree. False falls through to a full index.
    private bool WarmRegister(OpenScope scope, PluginMetadata plugin, ReadState state, Store.IndexedStamps indexed, CancellationToken token)
    {
        scope.Store.Register(plugin);

        // A binary was already hashed against its stored claim when the record index file opened
        // (Store.ValidateAgainstDisk), so a second hash of every binary here would pay that whole cost
        // twice for no new answer.
        var truth = scope.Projector.TruthOf(plugin.Registered);
        var derivedFrom = indexed.DerivationOf(plugin.Key);
        if (!StringsStillRead(scope.LoadOrder, plugin.Registered, derivedFrom, scope.Store.IndexedStringsRead(plugin.Key), indexed.NamesLanguageOf(plugin.Key))
            || indexed.SpelledOtherwise(plugin, scope.Store.Spellings)) return false;
        if (truth != DerivedFrom.SourceTree) return derivedFrom == truth;

        try
        {
            var report = scope.Projector.Validate(plugin.Registered, state, indexed);
            foreach (var failure in report.Failures)
                _logger.LogWarning("Validating {Plugin} at load: {Failure}", plugin.Name, failure);
            return !report.NeedsRebuild;
        }
        catch (Exception ex) when (RetriedByAWholeRead(ex, token))
        {
            // A validation that failed is no evidence the rows are still true: the whole read below
            // re-derives them and reports its own failure.
            _logger.LogWarning(ex, "Validating {Plugin} ({Origin}) at load failed; reading it whole", plugin.Name, plugin.Origin);
            return false;
        }
    }

    // A failure that says what the plugin already said publishes nothing.
    // A read an own write overtook is read again once the write is on disk, so what it met is no failure.
    private void FailRead(OpenScope scope, PluginAddress key, string reason)
    {
        if (scope.Store.Overtaken()) return;
        var bytesChanged = RecordFailedBytesReportingChange(scope, key);
        if (scope.Held.SetFailure(key, reason) || bytesChanged) PublishStatus();
    }

    private void FailRead(OpenScope scope, PluginAddress key, LoadFailure failure) =>
        FailRead(scope, key, ReadFailure(failure.Reason));

    // A landing reapplies the record filter, so arrivals indexed before, and plugins a check validates, land together. A
    // plugin the record index has not read lands alone, so no plugin waits on its read to be listed.
    private static readonly TimeSpan LandTogetherFor = TimeSpan.FromSeconds(0.5);

    private int LandArrivals(
        OpenScope scope, LoadOrderSnapshot snapshot, Queue<RegisteredPlugin> pending, Lazy<Store.IndexedStamps> arrivals, CancellationToken token)
    {
        var landed = new List<PluginMetadata>();
        var until = _timeProvider.GetUtcNow() + LandTogetherFor;
        try
        {
            scope.Store.Commit(projection =>
            {
                var indexed = arrivals.Value;
                var first = true;
                while (pending.TryPeek(out var plugin)
                    && (first || indexed.FileOf(plugin.Key) is not null && _timeProvider.GetUtcNow() < until))
                {
                    token.ThrowIfCancellationRequested();
                    first = false;
                    pending.Dequeue();
                    ReadOne(scope, plugin, state =>
                    {
                        if (!scope.Held.Open(plugin, Registration.In(snapshot, plugin.Key), snapshot, scope.PluginSourceStyles).Holds(out var metadata, out var failure))
                            return ReadOutcome.Failed(failure);
                        var outcome = RegisterWarmOrIndex(scope, metadata, state, indexed, token);
                        if (outcome.Failure is null && !scope.Store.Overtaken())
                        {
                            landed.Add(metadata);
                            projection.PluginChanged(metadata.Key);
                        }
                        return outcome;
                    }, token);
                }
            });
        }
        finally
        {
            ListLanded(landed);
        }
        return landed.Count;
    }

    // ADR-0010: a plugin the store has seen, still matching the disk, is registered, not
    // indexed; ADR-0003 validates a compiled plugin by content on that same warm path.
    private ReadOutcome RegisterWarmOrIndex(OpenScope scope, PluginMetadata plugin, ReadState state, Store.IndexedStamps indexed, CancellationToken token)
    {
        if (indexed.FileOf(plugin.Key) is not null && WarmRegister(scope, plugin, state, indexed, token))
        {
            if (_logger.IsEnabled(LogLevel.Information))
            {
                _logger.LogInformation(
                    "Registering {Plugin}, already indexed and unchanged on disk", plugin.Name);
            }
            return ReadOutcome.Read;
        }

        if (_logger.IsEnabled(LogLevel.Information))
        {
            _logger.LogInformation("Indexing {Plugin}", plugin.Name);
        }
        var indexTimer = Stopwatch.StartNew();
        var outcome = IndexOnePlugin(scope, plugin, state, token);
        if (_logger.IsEnabled(LogLevel.Debug))
        {
            _logger.LogDebug("Indexed {Plugin} in {ElapsedMs} ms", plugin.Name, indexTimer.ElapsedMilliseconds);
        }
        return outcome;
    }

    // ADR-0007; HeldPlugins still reads a compiled plugin's metadata off its binary.

    // One commit for the whole plugin, whichever door it came through.
    private ReadOutcome IndexOnePlugin(OpenScope scope, PluginMetadata plugin, ReadState state, CancellationToken token) =>
        scope.Store.Commit(_ => IndexOnePluginRows(scope, plugin, state, token));

    // plugins.md, A row, Plugin: a tree that fails to read leaves the binary's rows, marked as standing
    // in for it, and answers what stopped it. Only the binary's own failure throws.
    private ReadOutcome IndexOnePluginRows(OpenScope scope, PluginMetadata plugin, ReadState state, CancellationToken token)
    {
        var truth = scope.Projector.TruthOf(plugin.Registered);
        if (truth != DerivedFrom.SourceTree) return IndexFromBinary(scope, plugin, truth);

        ReadOutcome stoppedAt;
        string reason;
        try
        {
            if (_logger.IsEnabled(LogLevel.Information))
            {
                _logger.LogInformation("Ingesting {Plugin} from its source tree", plugin.Name);
            }
            if (scope.Projector.Ingest(plugin, _disposal.Token) is not { } stopped) return ReadOutcome.Read;
            _logger.LogWarning("Could not ingest {Plugin} from its source tree: {Reason}", plugin.Name, stopped.Reason);
            (stoppedAt, reason) = (ReadOutcome.StoppedAt(stopped), stopped.Reason);
        }
        catch (Exception ex) when (FailsOnePlugin(ex, token))
        {
            // Every exception, not a curated set: a third-party deserializer fails in open-ended ways.
            _logger.LogWarning(ex, "Could not ingest {Plugin} from its source tree", plugin.Name);
            (stoppedAt, reason) = (ReadOutcome.StoppedAt(ex), LoadFailureReason.Of(ex));
        }

        // With no file, nothing stands in for the tree (ADR-0012).
        if (!_adapter.Exists(plugin.Path)) return stoppedAt with { Failure = new LoadFailure(reason) };
        var binary = BinaryStandsIn(scope.Store, plugin.Key, state)
            ? ReadOutcome.Read
            : IndexFromBinary(scope, plugin, DerivedFrom.BinaryForUnreadableSource);
        return binary.Failure is null ? stoppedAt : binary;
    }

    // A tree that fails at every snapshot reads its binary once per change of its bytes.
    private static bool BinaryStandsIn(Store.Store store, PluginAddress key, ReadState state) =>
        store.DerivationOf(key) == DerivedFrom.BinaryForUnreadableSource
        && state.Binary is { } binary && store.IndexedContentHash(key) == binary;

    // ADR-0005: the binary reaches the record index as documents, through the adapter's own door,
    // never as a mod this side holds.
    private ReadOutcome IndexFromBinary(OpenScope scope, PluginMetadata plugin, DerivedFrom derivedFrom)
    {
        var modPath = ModPathOf(plugin.Path);
        // Taken before the read, as the binary's hash is: strings changed during it are then read again.
        var stringsRead = plugin.IsLocalized ? StringsReadBy(scope.LoadOrder, plugin.Registered) : null;
        if (!_adapter.CountRecords(modPath, scope.LoadOrder, scope.PluginSourceStyles).Holds(out var counted, out var countFailure))
            return ReadOutcome.Failed(countFailure);
        if (counted.Unreachable is { } stoppedWalk)
        {
            // The ingest walks the same records per type and reports the one it could not finish,
            // so this only keeps a readout from becoming a refusal to read the plugin.
            _logger.LogWarning(stoppedWalk.Error,
                "Could not walk all of {Plugin}'s records for its count; holding it to the {Count} that were reachable: {Reason}",
                plugin.Name, counted.Count, stoppedWalk.Reason);
        }
        if (!_adapter.OpenDocuments(modPath, scope.LoadOrder, scope.Store.Schemas, plugin.Strings, scope.PluginSourceStyles).Holds(out var opened, out var failure))
            return ReadOutcome.Failed(failure);

        using var documents = opened;
        return scope.Store.IndexBinary(documents, plugin, plugin.Path, derivedFrom, stringsRead, counted.Count, _disposal.Token) is { } refused
            ? ReadOutcome.Failed(refused)
            : ReadOutcome.Read;
    }

    private static ModPath ModPathOf(string path) => new(ModKey.FromFileName(Path.GetFileName(path)), path);

    // A binary's rows hold its texts as its strings gave them. A tree's hold every language, and the language its names were
    // derived in is a fact of the plugin.
    private bool StringsStillRead(
        LoadOrderSnapshot loadOrder, RegisteredPlugin plugin, DerivedFrom? derivedFrom, string? read, string? namesLanguage) =>
        derivedFrom switch
        {
            null => true,
            DerivedFrom.SourceTree => namesLanguage == loadOrder.StringsLanguage.ToString(),
            _ => read is null || read == StringsReadBy(loadOrder, plugin),
        };

    // The language a read shows its texts in, and each place it takes its strings from, by the stamp Mod Management
    // handed with it, or why a place could not be read (ADR-0003).
    private string StringsReadBy(LoadOrderSnapshot loadOrder, RegisteredPlugin plugin) =>
        $"{_readLanguage}\n" + (_adapter.StringsPlacesOf(ModPathOf(plugin.Path), loadOrder, plugin.Strings).Holds(out var places, out var failure)
            ? string.Join('\n', places.Select(place => $"{Store.Store.RelativeWithin(loadOrder.DataFolderPath, place)}|{plugin.Strings.StampOf(place) ?? loadOrder.StampOf(place)}"))
            : failure.Reason);

    // ADR-0029: the plugins validated within a landing's time land together until something is named, which then lands
    // between, moving the stamps. A plugin not held failed to open, and the reconcile opens it again once its bytes change.
    private void ValidateIndex(CancellationToken token)
    {
        var scope = RequireScope();
        var plugins = scope.Held.Plugins;
        Store.IndexedStamps? indexed = null;
        var at = 0;
        do
        {
            var until = _timeProvider.GetUtcNow() + LandTogetherFor;
            var landed = new List<PluginMetadata>();
            try
            {
                scope.Store.Commit(_ =>
                {
                    indexed ??= scope.Store.IndexedStamps(plugins.Skip(at).Select(held => held.Key).Where(key => !scope.Projector.Matched(key)));
                    for (var first = true; at < plugins.Count && (first || (_timeProvider.GetUtcNow() < until && !NamedWaits())); first = false)
                    {
                        token.ThrowIfCancellationRequested();
                        if (scope.Held.Find(plugins[at++].Key) is { } plugin && ValidateOne(scope, plugin, indexed, token)) landed.Add(plugin);
                    }
                });
            }
            finally
            {
                ListLanded(landed);
            }
            if (LandNamedBetween(scope, _ => false)) indexed = null;
        }
        while (at < plugins.Count);
    }

    // Each plugin read whole lands in its own transaction, so one read before a throw is listed too:
    // in a finally, after the commit's own finally has landed it.
    private void Validate(OpenScope scope, IEnumerable<PluginMetadata> plugins, CancellationToken token)
    {
        var landed = new List<PluginMetadata>();
        try
        {
            scope.Store.Commit(_ =>
            {
                var indexed = scope.Store.IndexedStamps(plugins.Select(plugin => plugin.Key).Where(key => !scope.Projector.Matched(key)));
                foreach (var plugin in plugins)
                {
                    token.ThrowIfCancellationRequested();
                    if (ValidateOne(scope, plugin, indexed, token)) landed.Add(plugin);
                }
            });
        }
        finally
        {
            ListLanded(landed);
        }
    }

    // Listed only once the commit that read it has landed: Status promises a plugin listed here is
    // wholly queryable, the filter's matches in it included.
    private void ListLanded(List<PluginMetadata> landed)
    {
        bool listed;
        lock (_lock)
        {
            var unlisted = landed.Select(p => p.Key).Where(key => !_indexed.Contains(key, PluginAddress.Comparer)).ToList();
            _indexed.AddRange(unlisted);
            listed = unlisted.Count > 0;
        }
        if (listed) PublishStatus();
    }

    // plugins.md, A row, Plugin, "Failed to read": a plugin that cannot be read is flagged, and the
    // rest are still validated. A failed one is read whole again once what it reads from changed.
    // True when read whole.
    private bool ValidateOne(OpenScope scope, PluginMetadata plugin, Store.IndexedStamps indexed, CancellationToken token)
    {
        var readWhole = false;
        if (AsideFromOwnWrites(scope, plugin.Key, () => readWhole = ValidateRead(scope, plugin, indexed, token))) return readWhole;
        NameWhole(OwnWrites.PassBy([plugin.Key]));
        return false;
    }

    private bool ValidateRead(OpenScope scope, PluginMetadata plugin, Store.IndexedStamps indexed, CancellationToken token)
    {
        var (held, store) = (scope.Held, scope.Store);
        var key = plugin.Key;
        var holdsTree = scope.Projector.TruthOf(plugin.Registered) == DerivedFrom.SourceTree;
        var started = _timeProvider.GetUtcNow();
        try
        {
            if (!holdsTree && !_adapter.Exists(plugin.Path))
            {
                if (indexed.FileOf(key) is not null) store.Unindex(key);
                // With no file, nothing stands in for a plugin source that does not read (ADR-0012).
                else if (_source.HasPluginSource(plugin.Registered))
                    FailRead(scope, key, ReadFailure(UnreadableSources.WhyUnreadable(plugin.Registered, _source, scope.Failed.WhyTreeStopped(key)).Reason));
                return false;
            }

            if (holdsTree) plugin = ReopenHeader(scope, plugin);

            // Rows a failed read left say nothing of what the plugin now reads from.
            if (held.IsHeldWithAFailure(key) || scope.Failed.Holds(key))
            {
                return !scope.Failed.StillFailing(plugin.Registered) && ReindexHeldPlugin(scope, plugin);
            }

            var readWhole = false;
            scope.Failed.Read(plugin.Registered, state =>
            {
                readWhole = MustReadWhole(scope, plugin, holdsTree, state, indexed, token);
                return ReadOutcome.Read;
            });
            return readWhole && ReindexHeldPlugin(scope, plugin);
        }
        catch (Exception ex) when (FailsOnePlugin(ex, token))
        {
            _logger.LogWarning(ex, "Could not validate {Plugin} ({Origin})", key.Name, key.Origin);
            // A re-read that failed has named its own failure.
            if (!held.IsHeldWithAFailure(key)) FailRead(scope, key, ValidationFailure(holdsTree, LoadFailureReason.Of(ex)));
            return false;
        }
        finally
        {
            WarnIfSlow("Checking", key, started);
        }
    }

    private static readonly TimeSpan SlowForOnePlugin = TimeSpan.FromSeconds(10);

    private void WarnIfSlow(string operation, PluginAddress key, DateTimeOffset started)
    {
        var took = _timeProvider.GetUtcNow() - started;
        if (took > SlowForOnePlugin)
            _logger.LogWarning("{Operation} {Plugin} ({Origin}) took {Seconds} s", operation, key.Name, key.Origin, (int)took.TotalSeconds);
    }

    // When the rows cannot be brought true here. A tree that cannot be read is read whole, which reads
    // the binary in its place and names what stopped it.
    private bool MustReadWhole(OpenScope scope, PluginMetadata plugin, bool holdsTree, ReadState state, Store.IndexedStamps indexed, CancellationToken token)
    {
        var key = plugin.Key;
        try
        {
            var report = scope.Projector.Validate(plugin.Registered, state, indexed);
            foreach (var failure in report.Failures)
                _logger.LogWarning("Reconciling {Plugin}: {Failure}", key.Name, failure);

            // Gained records are refreshed by key so the rows that moved are named.
            if (report.NeedsRebuild && report.ChangedKeys.Count > 0 && plugin.Provider is PluginProvider.FromMod)
            {
                if (scope.Projector.RefreshByKeys(plugin.Registered, report.ChangedKeys, []) is not { } stopped) return false;
                _logger.LogWarning("Reconciling {Plugin}: {Failure}; reading it whole", key.Name, stopped.Reason);
                return true;
            }
            // A non-compiled plugin's rows went with its file, and the file is back.
            return report.NeedsRebuild || (!holdsTree && indexed.FileOf(key) is null);
        }
        catch (Exception ex) when (RetriedByAWholeRead(ex, token))
        {
            _logger.LogWarning(ex, "Reconciling {Plugin}: its rows cannot be validated, so it is read whole", key.Name);
            return true;
        }
    }

    // A tree's rows say nothing of its compiled file's header. A file gone or unreadable leaves the header last read,
    // and the next change to the file reads it again.
    private PluginMetadata ReopenHeader(OpenScope scope, PluginMetadata plugin)
    {
        if (!_adapter.Exists(plugin.Path)) return plugin;
        if (!scope.Held.Reopen(plugin.Registered, Registration.In(scope.LoadOrder, plugin.Key), scope.LoadOrder, scope.PluginSourceStyles)
                .Holds(out var reopened, out _)
            || reopened.Content == plugin.Content) return plugin;

        if (_logger.IsEnabled(LogLevel.Information))
        {
            _logger.LogInformation("{Plugin} ({Origin}): header changed, masters now [{Masters}]", plugin.Name, plugin.Origin, string.Join(", ", reopened.Masters));
        }
        scope.Store.Commit(projection => projection.PluginChanged(plugin.Key));
        return reopened;
    }

    private static string ValidationFailure(bool holdsTree, string reason) =>
        $"Could not validate this plugin's {(holdsTree ? "source tree" : "binary")} ({reason}).";

    // A check of the disk that changed the status reads Reconciling until the plugins are validated. The message
    // when validation failed or found the index busy, which the caller makes status data or a check owed.
    private string? ValidateHeld(CancellationToken token, out bool mayOwe) => ValidationFailure(() => ValidateIndex(token), token, out mayOwe);

    // Past, not the gate's own present: the status stands after the write may have ended.
    private static readonly string HeldByAnotherWrite =
        $"Another write held the record index for {IndexWriteGate.HoldLimit.TotalSeconds:0}s, so it was not checked. The next change checks it again.";

    // Worker-only: the last validation found the gate held. One held again by then is stuck, not long, and is reported.
    private bool _gateHeldAtTheLast;

    private string? ValidationFailure(Action validate, CancellationToken token, out bool mayOwe)
    {
        mayOwe = false;
        var heldBefore = _gateHeldAtTheLast;
        _gateHeldAtTheLast = false;
        if (_disposal.IsCancellationRequested) return null;
        lock (_lock)
        {
            if (_scope is null) return null;
        }
        try
        {
            validate();
            return null;
        }
        catch (IndexWriteGateTimeoutException ex)
        {
            // Busy, not broken, yet nothing was checked: a failure that stood stands, as plugins.md, States, story 6 says.
            _logger.LogWarning(ex, "Could not validate the record index while another write held it");
            (mayOwe, _gateHeldAtTheLast) = (!heldBefore, true);
            return HeldByAnotherWrite;
        }
        catch (Exception ex) when (!CancelledBy(ex, token))
        {
            // Every type, out of memory included: the failure becomes status data (plugins.md,
            // States, story 6), and the next check of the disk tries again.
            _logger.LogError(ex, "Validating the record index failed unexpectedly");
            return FailureAfterReopening(ex);
        }
    }

    // ADR-0007: the read a first index runs, so a re-read gives the same rows. A failed read is recorded and
    // rethrown, so it is not read again until that changes. A binary is reopened for its header.
    private bool ReindexHeldPlugin(OpenScope scope, PluginMetadata plugin)
    {
        var key = plugin.Key;
        var readsBinary = scope.Projector.TruthOf(plugin.Registered) != DerivedFrom.SourceTree;
        ReadOutcome outcome;
        try
        {
            outcome = scope.Store.Commit(_ => scope.Failed.Read(plugin.Registered, state =>
            {
                if (!readsBinary) return ReadWhole(scope, plugin, state);
                return scope.Held.Open(plugin.Registered, Registration.In(scope.LoadOrder, key), scope.LoadOrder, scope.PluginSourceStyles)
                    .Holds(out var reopened, out var failure)
                    ? ReadWhole(scope, reopened, state)
                    : ReadOutcome.Failed(failure);
            }));
        }
        catch (Exception ex)
        {
            FailRead(scope, key, ReadFailure(LoadFailureReason.Of(ex)));
            throw;
        }
        if (outcome.Failure is { } failure)
        {
            FailRead(scope, key, failure);
            return false;
        }
        if (!scope.Store.Overtaken() && scope.Held.ClearFailure(key)) PublishStatus();
        return true;
    }

    private ReadOutcome ReadWhole(OpenScope scope, PluginMetadata plugin, ReadState state) => scope.Store.Commit(projection =>
    {
        var before = scope.Store.EffectiveContentHashes(plugin.Key);
        var read = IndexOnePlugin(scope, plugin, state, CancellationToken.None);
        if (read.Failure is null) projection.PluginReread(plugin.Key, before);
        return read;
    });

    /// <summary>Runs <paramref name="write"/> on the store in force inside the write gate, then the scope, so it
    /// races no write and no reconcile closes the store beneath it. With no store, runs
    /// <paramref name="noStore"/> there instead.</summary>
    internal T InForce<T>(Func<GatedStore, T> write, Func<T> noStore)
    {
        using var _ = _gate.Enter();
        return _scope is { } scope ? write(new GatedStore(scope.Store, IndexScope.Of(scope.Held))) : noStore();
    }

    /// <summary>Hands <paramref name="whileClosed"/> the file with the store closed and no reconcile running, then
    /// reconciles the load order held unless it refuses. False, having run nothing, when a read outlived the
    /// close: the store is reconciled back.</summary>
    internal bool WhileClosed(Func<ClosedStore, string?> whileClosed, out string? heldElsewhere)
    {
        heldElsewhere = null;
        string? failure = null;
        EnterExclusive();
        try
        {
            var handedOut = Sequence;
            lock (_lock) _closedForRebuild = _scope is null ? null : (_plannedCount, _activeCount);
            if (!Close())
            {
                lock (_lock) _closedForRebuild = null;
                AskReconcile();
                return false;
            }
            try { heldElsewhere = whileClosed(new ClosedStore(_storeFactory, handedOut)); }
            catch (IndexFaultException ex) { failure = ex.Message; }
            var refusal = heldElsewhere;
            var failed = failure;
            Swap(standing => standing with { HeldElsewhere = refusal, Failure = failed });
            if (refusal is not null || failed is not null) lock (_lock) _closedForRebuild = null;
        }
        finally { ExitExclusive(); }
        if (heldElsewhere is null && failure is null) AskReconcile();
        else PublishStatus();
        return true;
    }

    public void Subscribe()
    {
        _holder.Arrived += OnArrived;
        _source.ChangeSignalled += OnChange;
    }

    private void OnArrived(LoadOrderSnapshot snapshot, long version) => AskReconcile();

    private bool Close()
    {
        // Cancels an in-flight reconcile and waits for it to stop *before* disposing anything,
        // the teardown half of the cancellation. Disposing while the loop still holds the
        // index is a native crash, not a catchable one.
        EnterExclusive();
        bool readsEnded;
        try
        {
            readsEnded = _storeFactory.Close(DetachUnderTheGate()?.Store);
        }
        finally { ExitExclusive(); }

        PublishStatus();
        return readsEnded;
    }

    public void Dispose()
    {
        _holder.Arrived -= OnArrived;
        _source.ChangeSignalled -= OnChange;

        lock (_turns)
        {
            _disposed = true;
            Answer([.. _namedHands.Select(hand => hand.Held), .. _checkHands], Closed);
        }

        _disposal.Cancel();
        if (!EnterExclusiveWithin(CloseLimit))
        {
            _logger.LogWarning(
                "Closed with a read of the record index still running after {Seconds}s; the process's exit releases its file",
                CloseLimit.TotalSeconds);
            return;
        }
        try
        {
            var closing = DetachUnderTheGate();
            lock (_turns)
            {
                // EndReconcile already clears this on every reconcile's own exit path; this is the
                // exclusive-holder's own backstop, not the common case.
                _reconcileCancellation?.Dispose();
                _reconcileCancellation = null;
            }
            closing?.Store.Dispose();
            _storeFactory.Dispose();
        }
        finally { ExitExclusive(); }
        _disposal.Dispose();
    }

    private OpenScope? DetachUnderTheGate()
    {
        using var _ = _gate.Enter();
        lock (_lock) return DetachCurrent();
    }

    // Disposing the scope waits out its reads, so its caller does that outside _lock, which Status takes.
    private OpenScope? DetachCurrent()
    {
        var detached = _scope;
        _scope = null;
        _indexed.Clear();
        _conflictsComputed = false;
        _validating = false;
        _plannedCount = 0;
        _activeCount = 0;
        _collisionFailures = [];
        return detached;
    }
}
