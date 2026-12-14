using System.Collections.Concurrent;
using System.Data;
using System.Diagnostics;
using System.Runtime.ExceptionServices;
using DuckDB.NET.Data;
using DuckDB.NET.Native;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Strings;

namespace MEditService.RecordIndex.Store;

/// <summary>The connection, DDL, validate and rebuild of the record index file, every read over it, and
/// every write verb: each transaction boundary, registration and the winner sweep.</summary>
internal sealed class Store : IDisposable
{
    internal const string FilesRelation = "mirror.files";
    internal const string PluginDerivationRelation = $"mirror.{TableDdlBuilder.PluginDerivationTable}";
    internal const string PluginDiagnosisRelation = $"mirror.{TableDdlBuilder.PluginDiagnosisTable}";
    internal const string SequenceRelation = "mirror.sequence";
    internal const string IndexVersionRelation = "mirror.index_version";

    private readonly ILogger _logger;
    private readonly string? _databasePath;
    private readonly string? _instanceRoot;
    private readonly TimeProvider _timeProvider;
    private readonly SchemaReflector _schemaReflector;
    private readonly TableDdlBuilder _ddlBuilder;
    private readonly IPluginAdapter _plugins;
    private readonly IndexWriteGate _gate;
    private readonly FilterInForce _filterInForce;
    private readonly INotificationPublisher? _notifications;
    private readonly long _memoryLimit;
    private readonly Action _onInvalidated;
    private readonly Projection _projection;
    private IReadOnlyDictionary<string, RecordTableSchema>? _schemas;
    private PluginIngest? _pluginIngest;
    private Language _stringsLanguage = Language.English;
    private WorkingTreeOverlay? _workingTreeOverlay;

    private DuckDBConnection? _connection;

    private DuckDBConnection Connection =>
        _connection ?? throw new InvalidOperationException("The store is not open.");

    /// <summary>Replaces <paramref name="table"/> with the rows of <paramref name="select"/>. The filter's matches
    /// live in the store's own tables, not in a read's context.</summary>
    internal void Materialize(string table, string select) =>
        DuckDbSql.Execute(Connection, $"CREATE OR REPLACE TABLE {table} AS ({select}\n)");

    /// <summary>Every read the record index answers.</summary>
    public RelationReads Reads { get; }

    public FilterMatches Filter { get; }

    public GameRelease Release { get; private set; }

    public IReadOnlyDictionary<string, RecordTableSchema> Schemas =>
        _schemas ?? throw new InvalidOperationException("Call Initialize before using the repository.");

    private PluginIngest Ingest =>
        _pluginIngest ?? throw new InvalidOperationException("Call Initialize before using the repository.");

    private WorkingTreeOverlay Overlay =>
        _workingTreeOverlay ?? throw new InvalidOperationException("Call Initialize before using the repository.");

    /// <summary><paramref name="openedPlugins"/> answers <see cref="RelationReads.OpenedPlugins"/>, as the store
    /// holds no header flag, master list or record count. The gate and the filter outlive the store,
    /// which a rebuild swaps beneath them.</summary>
    public Store(
        ILogger logger, string? databasePath, string? instanceRoot, SchemaReflector schemaReflector, TableDdlBuilder ddlBuilder, IPluginAdapter plugins,
        TimeProvider? timeProvider, Func<IReadOnlyDictionary<PluginAddress, PluginContent>> openedPlugins, Func<bool> indexed,
        IndexWriteGate gate, FilterInForce filterInForce, INotificationPublisher? notifications, long memoryLimit, Action onInvalidated)
    {
        _onInvalidated = onInvalidated;
        _memoryLimit = memoryLimit;
        _logger = logger;
        _gate = gate;
        _filterInForce = filterInForce;
        _notifications = notifications;
        _projection = new Projection(this);
        _databasePath = databasePath;
        _instanceRoot = instanceRoot;
        _schemaReflector = schemaReflector;
        _ddlBuilder = ddlBuilder;
        _plugins = plugins;
        _timeProvider = timeProvider ?? TimeProvider.System;
        Reads = new RelationReads(this, openedPlugins, indexed);
        Filter = new FilterMatches(this);
    }

    /// <summary>Opens the file, or the in-memory database when no path was given. Another window
    /// holding the file answers its refusal, leaving the store unopened (ADR-0010). A missing instance root
    /// throws rather than be created.</summary>
    public string? Open()
    {
        if (_databasePath == null)
        {
            _connection = Opened("DataSource=:memory:");
            return null;
        }

        if (!Directory.Exists(_instanceRoot))
            throw new IndexFaultException($"Instance root not found: {_instanceRoot}") { Fault = IndexFault.Refused };
        Directory.CreateDirectory(Path.GetDirectoryName(_databasePath)
            ?? throw new InvalidOperationException($"Expected '{_databasePath}' to name a file in a folder."));
        var refusal = OpenFileStore(_databasePath);
        if (refusal is null) SpoolFile.Sweep(SpoolDirectory);
        return refusal;
    }

    private string? OpenFileStore(string databasePath)
    {
        try
        {
            _connection = OpenFile(databasePath);
            return null;
        }
        catch (Exception ex) when (IsAnotherWriter(ex))
        {
            _logger.LogWarning(ex, "The record index at {Path} is held by another window", databasePath);
            return $"This instance's record index is open in another Modbench window ({databasePath}). Close that window, then refresh.";
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            // Every other exception, not DuckDBException alone: what an unreadable file throws has
            // changed between DuckDB versions, and the answer is the same for all of them.
            _logger.LogWarning(ex, "Could not open the record index at {Path}; rebuilding it from scratch", databasePath);
            File.Delete(databasePath);
            _connection = OpenFile(databasePath);
            return null;
        }
    }

    private string SpoolDirectory => _databasePath is null ? Path.GetTempPath() : Path.GetDirectoryName(_databasePath) ?? throw new InvalidOperationException($"Expected '{_databasePath}' to name a file in a folder.");

    /// <summary>Whether another process holds the file, never answered by rebuilding: deleting an open
    /// file can succeed and destroy a live index. Matched on DuckDB's message, all it offers, which
    /// differs on POSIX and Windows.</summary>
    internal static bool IsAnotherWriter(Exception ex) =>
        ex.Message.Contains("lock on file", StringComparison.OrdinalIgnoreCase)
        || ex.Message.Contains("Conflicting lock", StringComparison.OrdinalIgnoreCase)
        || ex.Message.Contains("is already open in", StringComparison.OrdinalIgnoreCase);

    // DuckDB.NET duplicates in-memory connections only; a file opened again on the same path shares
    // this process's database instance. Either way the read gets its own snapshot.
    public ReadContext OpenRead(CancellationToken cancel = default)
    {
        cancel.ThrowIfCancellationRequested();
        lock (_readsGate)
        {
            if (_closedToReads) throw ClosedToNewReads();
            var connection = _databasePath == null ? OpenedInOneSnapshot(Connection.Duplicate()) : OpenedInOneSnapshot($"DataSource={_databasePath}");
            _readsInFlight++;
            connection.Disposed += (_, _) =>
            {
                lock (_readsGate) { _readsInFlight--; Monitor.PulseAll(_readsGate); }
                RequestCheckpoint();
            };
            return new ReadContext(connection, () => SpoolFile.In(SpoolDirectory), cancel);
        }
    }

    private static IndexNotReadyException ClosedToNewReads() => new("mEdit's record index is closed to new reads while it is replaced.");

    private readonly object _readsGate = new();
    private int _readsInFlight;
    private bool _closedToReads;

    /// <summary>Closes the store to new reads. False when a read is still open once
    /// IndexWriteGate.HoldLimit has passed: a read never disposed would otherwise wedge the closing.
    /// </summary>
    public bool EndReads()
    {
        lock (_readsGate)
        {
            _closedToReads = true;
            var deadline = _timeProvider.GetUtcNow() + IndexWriteGate.HoldLimit;
            var aReadEnded = true;
            while (_readsInFlight > 0 && aReadEnded)
            {
                var remaining = deadline - _timeProvider.GetUtcNow();
                aReadEnded = remaining > TimeSpan.Zero && Monitor.Wait(_readsGate, remaining);
            }
            return _readsInFlight == 0;
        }
    }

    internal bool SharesFileWith(string? instanceRoot) =>
        _databasePath is { } path && instanceRoot is not null
        && string.Equals(path, IndexFile.For(instanceRoot), StringComparison.OrdinalIgnoreCase);

    private static DuckDBConnection OpenedInOneSnapshot(string connectionString) => OpenedInOneSnapshot(new DuckDBConnection(connectionString));

    // Closing the connection rolls the transaction back.
    private static DuckDBConnection OpenedInOneSnapshot(DuckDBConnection connection)
    {
        try
        {
            StoreFaults.Translating(connection.Open);
            DuckDbSql.Execute(connection, "BEGIN TRANSACTION");
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    private static DuckDBConnection Opened(string connectionString) => Opened(new DuckDBConnection(connectionString));

    private static DuckDBConnection Opened(DuckDBConnection connection)
    {
        try
        {
            StoreFaults.Translating(connection.Open);
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    private StoreTransaction BeginTransaction() => new(StoreFaults.Translating(Connection.BeginTransaction), _overtaken.Value);

    // Flow-local, so it guards the one read that set it.
    private readonly AsyncLocal<Func<bool>?> _overtaken = new();

    /// <summary>Until disposed, a transaction <paramref name="overtaken"/> answers true for at its commit rolls back, so a read
    /// commits nothing it read after an own write began. The read learns so from <paramref name="overtaken"/> itself.</summary>
    internal IDisposable GuardedBy(Func<bool> overtaken)
    {
        var outer = _overtaken.Value;
        _overtaken.Value = overtaken;
        return new Restore(() => _overtaken.Value = outer);
    }

    /// <summary>Until disposed, every transaction commits: for a read whose commits all follow its reads.</summary>
    internal IDisposable Unguarded() => GuardedBy(() => false);

    /// <summary>Whether a transaction would roll back now.</summary>
    internal bool Overtaken() => _overtaken.Value?.Invoke() == true;

    private sealed class Restore(Action restore) : IDisposable
    {
        public void Dispose() => restore();
    }

    internal IndexFaultException? Invalidation()
    {
        try
        {
            using var connection = OpenRead();
            connection.Scalar<int>("SELECT 1");
            return null;
        }
        catch (IndexFaultException ex) when (ex.Fault == IndexFault.Invalidated)
        {
            return ex;
        }
    }

    private int _disposed;

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) == 1) return;
        bool closedToReads;
        lock (_readsGate) closedToReads = _closedToReads;
        if (!closedToReads && !EndReads())
        {
            _logger.LogError(
                "The record index at {Path} closes under a read still open after {Seconds}s; the next index opened on it may answer its old rows",
                _databasePath, IndexWriteGate.HoldLimit.TotalSeconds);
        }
        lock (_checkpointLock)
        {
            _closed = true;
            _connection?.Dispose();
        }
        // A creation in hand releases the semaphore before it goes; a waiter leaves at the cancel.
        _closing.Cancel();
        _recordTypeViews.Wait(IndexWriteGate.HoldLimit);
        _recordTypeViews.Dispose();
        _closing.Dispose();
    }

    // DuckDB needs 125 MB a thread to spill, and a join that hashes bodies twice that: on less, a read that
    // outgrows memory fails rather than slows.
    private const long MemoryPerThread = 250_000_000;

    // A sort over large documents needs more memory than their size.
    private const long DocumentBatchesPerMemoryLimit = 32;

    /// <summary>The document bytes a batched read gathers into one query, a record's copies never split between two.</summary>
    internal long DocumentBatchBytes => _memoryLimit / DocumentBatchesPerMemoryLimit;

    private DuckDBConnection OpenFile(string databasePath)
    {
        var connection = Opened($"DataSource={databasePath}");
        var threads = Math.Clamp(_memoryLimit / MemoryPerThread, 1, Environment.ProcessorCount);
        DuckDbSql.Execute(connection, $"SET GLOBAL memory_limit = '{_memoryLimit}B'; SET GLOBAL threads = {threads}");
        return connection;
    }

    /// <summary>Discards a file written under another <see cref="IndexVersion"/> (whole-file rebuild,
    /// never partial), then creates the fixed tables and stamps the version they were built under.</summary>
    public void Initialize(GameRelease release, Func<string, string> contentStamp)
    {
        var indexVersion = IndexVersion.For(_schemaReflector, release);
        DiscardFileWrittenUnderAnotherVersion(indexVersion);
        _schemas = _schemaReflector.GetSchemas(release);
        Release = release;
        _pluginIngest = new PluginIngest(Connection, _logger, release, contentStamp, () => _stringsLanguage, () => Spellings);
        _workingTreeOverlay = new WorkingTreeOverlay(Connection, _logger, _schemas, release, contentStamp, () => _stringsLanguage, () => Spellings);
        TableDdlBuilder.CreateTables(Connection);
        lock (_projectionLock) _sequence = DuckDbSql.Scalar<long>(Connection, $"SELECT value FROM {SequenceRelation}");
        _stringsLanguage = Enum.Parse<Language>(DuckDbSql.ScalarString(Connection, $"SELECT language FROM {TableDdlBuilder.StringsLanguageRelation}")
            ?? throw new InvalidOperationException("The strings language has no row."));
        DuckDbSql.Execute(Connection, $"DELETE FROM {IndexVersionRelation}");
        DuckDbSql.Execute(Connection, $"INSERT INTO {IndexVersionRelation} (value) VALUES ($1)", indexVersion);
    }

    private readonly SemaphoreSlim _recordTypeViews = new(1, 1);
    private readonly CancellationTokenSource _closing = new();
    private volatile bool _recordTypeViewsCreated;

    /// <summary>A read through the SQL door. Its first use creates each record type's view on a connection of its own, so
    /// a SELECT waits on no write, and stops at <paramref name="cancel"/>. Given a build's <paramref name="active"/>
    /// plugins, the read holds its own views over them (<see cref="TableDdlBuilder.BuildSchema"/>).</summary>
    public ReadContext OpenSqlDoorRead(CancellationToken cancel, IReadOnlyList<PluginAddress>? active = null)
    {
        if (!_recordTypeViewsCreated) CreateRecordTypeViews(cancel);
        var read = OpenRead(cancel);
        if (active is null) return read;
        try
        {
            TableDdlBuilder.CreateBuildViews(read, active);
            return read;
        }
        catch
        {
            read.Dispose();
            throw;
        }
    }

    private void CreateRecordTypeViews(CancellationToken cancel)
    {
        WaitForTheRecordTypeViews(cancel);
        try
        {
            if (_recordTypeViewsCreated) return;
            var timer = Stopwatch.StartNew();
            using (var views = OpenRead(cancel))
            {
                foreach (var view in _ddlBuilder.RecordTypeViews(Release)) views.Execute(view);
                views.Execute("COMMIT");
            }
            if (_logger.IsEnabled(LogLevel.Debug))
                _logger.LogDebug("Created the record type views in {ElapsedMs} ms", timer.ElapsedMilliseconds);
            _recordTypeViewsCreated = true;
        }
        finally
        {
            _recordTypeViews.Release();
        }
    }

    // A store that closes beneath a waiter answers it as it answers any read it is closed to.
    private void WaitForTheRecordTypeViews(CancellationToken cancel)
    {
        try
        {
            using var waiting = CancellationTokenSource.CreateLinkedTokenSource(cancel, _closing.Token);
            _recordTypeViews.Wait(waiting.Token);
        }
        catch (OperationCanceledException) when (!cancel.IsCancellationRequested)
        {
            throw ClosedToNewReads();
        }
        catch (ObjectDisposedException)
        {
            throw ClosedToNewReads();
        }
    }

    // ADR-0010, with no in-place migration.
    private void DiscardFileWrittenUnderAnotherVersion(string indexVersion)
    {
        if (_databasePath == null) return;

        string? written;
        try
        {
            // Asked of the catalog first so a never-written file (the ordinary first open) is an
            // answer, not an exception; past this point a file that cannot answer is stale.
            if (!IndexedFilesTableExists()) return;

            written = DuckDbSql.ScalarString(Connection, $"SELECT value FROM {IndexVersionRelation}");
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex,
                "Could not read the record index version at {Path}; rebuilding it from scratch", _databasePath);
            RebuildFile();
            return;
        }

        if (written == indexVersion) return;

        if (_logger.IsEnabled(LogLevel.Information))
        {
            _logger.LogInformation(
                "The record index at {Path} was written under a different codec/schema version; rebuilding it from scratch",
                _databasePath);
        }
        RebuildFile();
    }

    private bool IndexedFilesTableExists()
    {
        return DuckDbSql.Scalar<long>(
            Connection, "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'mirror' AND table_name = 'files'") > 0;
    }

    // Only reachable once the file has already been opened, so it can never race the second-writer
    // case IsAnotherWriter guards. Internal: ADR-0010's rebuild reuses this same
    // delete-and-reopen.
    internal void RebuildFile()
    {
        Connection.Dispose();
        File.Delete(_databasePath
            ?? throw new InvalidOperationException("An in-memory index has no file to rebuild."));
        _connection = OpenFile(_databasePath);
    }

    /// <summary>ADR-0003: unindexes each indexed plugin whose file is gone or differs from its hash.
    /// </summary>
    public void ValidateAgainstDisk() => Commit(_ =>
    {
        foreach (var key in StaleAgainstDisk())
            Unindex(key);
    });

    private List<PluginAddress> StaleAgainstDisk()
    {
        var stale = new List<PluginAddress>();
        if (_databasePath == null) return stale;

        var timer = Stopwatch.StartNew();
        var checkedCount = 0;
        foreach (var (key, filePath, contentHash, stamp) in IndexedFiles())
        {
            checkedCount++;
            if (stamp is not null) _claimed[filePath] = (stamp, contentHash);
            if (!_plugins.Exists(filePath))
            {
                if (_logger.IsEnabled(LogLevel.Information))
                {
                    _logger.LogInformation(
                        "{Plugin} ({Origin}) is absent from disk at {Path}; removing its rows",
                        key.Name, key.Origin, filePath);
                }
                stale.Add(key);
                continue;
            }

            // Taken before the hash, as a claim's is: a write during the hash moves the file past it.
            var now = _plugins.StampOf(filePath);
            if (FileContentHash(filePath) is not { } observed || observed != contentHash)
            {
                if (_logger.IsEnabled(LogLevel.Information))
                {
                    _logger.LogInformation(
                        "{Plugin} ({Origin}) changed on disk since it was indexed; removing its rows so it is re-indexed",
                        key.Name, key.Origin);
                }
                stale.Add(key);
            }
            else if (now is not null && now != stamp)
            {
                Restamp(key, filePath, now, contentHash);
            }
        }

        if (_logger.IsEnabled(LogLevel.Debug))
        {
            _logger.LogDebug("Validated {Count} indexed plugin(s) against disk in {ElapsedMs} ms",
                checkedCount, timer.ElapsedMilliseconds);
        }

        return stale;
    }

    // A hash that confirms a claim under a stamp it does not hold records that stamp, so the next launch reads no byte.
    private void Restamp(PluginAddress key, string filePath, string stamp, string contentHash)
    {
        DuckDbSql.Execute(Connection, $"UPDATE {FilesRelation} SET file_stamp = $3 WHERE plugin = $1 AND origin = $2", key.Name, key.Origin, stamp);
        _claimed[filePath] = (stamp, contentHash);
    }

    private List<(PluginAddress Key, string FilePath, string ContentHash, string? Stamp)> IndexedFiles()
    {
        return DuckDbSql.Rows(
            Connection, $"SELECT plugin, origin, file_path, content_hash, file_stamp FROM {FilesRelation}",
            reader => (reader.GetPluginAddress(), ResolvedFilePath(reader.GetString(2)), reader.GetString(3), reader.GetStringOrNull(4)));
    }

    // The hash each claim took of a file, and the stamp the file had then, so a file whose stamp holds is not read
    // again (ADR-0003).
    private readonly ConcurrentDictionary<string, (string Stamp, string Hash)> _claimed = new(StringComparer.Ordinal);

    // Null when the file is not there or cannot be read (mid-write, permissions) counts as a mismatch: such a file is no
    // evidence its rows are still true. Only one that is there and unread is worth a warning.
    public string? FileContentHash(string filePath)
    {
        if (_claimed.TryGetValue(filePath, out var claimed) && _plugins.StampOf(filePath) == claimed.Stamp) return claimed.Hash;
        var hash = _plugins.HashOf(filePath);
        if (hash == null && _plugins.Exists(filePath)) LogUnreadable(filePath);
        return hash;
    }

    private void LogUnreadable(string filePath)
    {
        if (_logger.IsEnabled(LogLevel.Warning))
            _logger.LogWarning("Could not read {Path} to hash it; treating the record index's rows for it as stale", filePath);
    }

    /// <summary>The disk claim <paramref name="key"/>'s rows carry, or null when nothing backs them.
    /// Validate's non-compiled half asks for both at once: the path to re-hash and the hash the
    /// rows were built under.</summary>
    public (string FilePath, string ContentHash)? IndexedFile(PluginAddress key)
    {
        return DuckDbSql.Rows(
            Connection, $"SELECT file_path, content_hash FROM {FilesRelation} WHERE plugin = $1 AND origin = $2",
            reader => (ResolvedFilePath(reader.GetString(0)), reader.GetString(1)), key.Name, key.Origin) is [var claim] ? claim : null;
    }

    /// <summary><see cref="IndexedFile"/> of each of <paramref name="keys"/> that a claim backs, in one query (ADR-0010).</summary>
    public Dictionary<PluginAddress, (string FilePath, string ContentHash)> IndexedFiles(IReadOnlyCollection<PluginAddress> keys)
    {
        var claims = new Dictionary<PluginAddress, (string FilePath, string ContentHash)>(PluginAddress.Comparer);
        foreach (var (key, claim) in DuckDbSql.Rows(
            Connection, $"""
                SELECT f.plugin, f.origin, f.file_path, f.content_hash
                FROM {FilesRelation} f
                JOIN (SELECT unnest($1::VARCHAR[]) AS plugin, unnest($2::VARCHAR[]) AS origin) asked
                  ON asked.plugin = f.plugin AND asked.origin = f.origin
                """,
            reader => (reader.GetPluginAddress(), (ResolvedFilePath(reader.GetString(2)), reader.GetString(3))),
            keys.Select(key => key.Name).ToList(), keys.Select(key => key.Origin).ToList()))
        {
            claims[key] = claim;
        }
        return claims;
    }

    /// <summary>Every plugin's disk claim and derivation, and the document stamps of those of <paramref name="comparing"/>
    /// derived from their tree, one query each, for a pass that meets the plugins one by one (ADR-0010).</summary>
    internal IndexedStamps IndexedStamps(IEnumerable<PluginAddress> comparing)
    {
        var plugins = new Dictionary<PluginAddress, IndexedPlugin>(PluginAddress.Comparer);
        foreach (var (key, filePath, contentHash, _) in IndexedFiles())
            plugins[key] = new IndexedPlugin((filePath, contentHash), null, null, []);
        foreach (var (key, stamp, namesLanguage, spelledNames) in DuckDbSql.Rows(
            Connection, $"SELECT plugin, origin, derived_from, names_language, spelled_names FROM {PluginDerivationRelation}",
            reader => (Key: reader.GetPluginAddress(), Stamp: reader.GetString(2), Language: reader.GetString(3), Spelled: reader.GetFieldValue<List<string>>(4))))
        {
            if (!Enum.TryParse<DerivedFrom>(stamp, out var derivedFrom))
            {
                _logger.LogWarning("The record index holds an unknown derivation {Derivation} for {Plugin} ({Origin}); treating its rows as derived from none", stamp, key.Name, key.Origin);
                continue;
            }
            plugins[key] = (plugins.TryGetValue(key, out var indexed) ? indexed : new IndexedPlugin(null, null, null, [])) with
            {
                DerivedFrom = derivedFrom,
                NamesLanguage = namesLanguage,
                SpelledNames = spelledNames,
            };
        }
        List<PluginAddress> trees = [.. comparing.Where(key => plugins.GetValueOrDefault(key)?.DerivedFrom == DerivedFrom.SourceTree)];
        return new IndexedStamps(plugins, trees.Count > 0 ? HeldDocumentStamps(trees) : []);
    }

    /// <summary>Which truth <paramref name="key"/>'s rows were derived from, or null when the store
    /// holds no rows for it.</summary>
    public DerivedFrom? DerivationOf(PluginAddress key) =>
        DuckDbSql.ScalarString(Connection,
            $"SELECT derived_from FROM {PluginDerivationRelation} WHERE plugin = $1 AND origin = $2",
            key.Name, key.Origin) is { } stamp && Enum.TryParse<DerivedFrom>(stamp, out var derivedFrom)
            ? derivedFrom
            : null;

    /// <summary>Restates which truth <paramref name="key"/>'s rows read as, and nothing else: a refresh
    /// re-derives the rows in place.</summary>
    public void RestampDerivation(PluginAddress key, DerivedFrom derivedFrom)
    {
        using var tx = BeginTransaction();
        var restamped = DuckDbSql.Execute(
            Connection,
            $"UPDATE {PluginDerivationRelation} SET derived_from = $1 WHERE plugin = $2 AND origin = $3 AND derived_from <> $1",
            derivedFrom.ToString(), key.Name, key.Origin);
        if (restamped > 0) BumpSequence();
        tx.Commit();
    }

    /// <summary>The language the translated texts show in, from the next read on.</summary>
    public void SetStringsLanguage(Language language)
    {
        if (DuckDbSql.Execute(Connection, $"UPDATE {TableDdlBuilder.StringsLanguageRelation} SET language = $1 WHERE language <> $1", language.ToString()) == 0) return;
        _stringsLanguage = language;
        BumpSequence();
    }

    /// <summary>How the FormKeys of the next read spell each plugin name, the load order's names first.</summary>
    public PluginSpellings Spellings { get; set; } = PluginSpellings.AsWritten;

    /// <summary>What <paramref name="key"/>'s rows took their strings from, or null when none.</summary>
    public string? IndexedStringsRead(PluginAddress key) =>
        DuckDbSql.ScalarString(Connection, $"SELECT strings_read FROM {FilesRelation} WHERE plugin = $1 AND origin = $2", key.Name, key.Origin);

    /// <summary>The hash of the file <paramref name="key"/>'s rows were built from, or null when none.</summary>
    public string? IndexedContentHash(PluginAddress key)
    {
        using var connection = OpenRead();
        return connection.ScalarString($"SELECT content_hash FROM {FilesRelation} WHERE plugin = $1 AND origin = $2",
            key.Name, key.Origin);
    }

    // Runs inside an Index() call's transaction. With no file named, or none there (an in-memory mod, a plugin no build has
    // made), no file row vouches for these rows, and the next load re-indexes.
    public void StampPluginFacts(string plugin, string origin, string? filePath, DerivedFrom derivedFrom, string? stringsRead, List<string> spelledNames)
    {
        DeletePluginFacts(plugin, origin);
        DuckDbSql.Execute(Connection, $"""
            INSERT INTO {PluginDerivationRelation} (plugin, origin, derived_from, names_language, spelled_names) VALUES ($1, $2, $3, $4, $5)
            """, plugin, origin, derivedFrom.ToString(), _stringsLanguage.ToString(), spelledNames);
        if (filePath == null || !_plugins.Exists(filePath)) return;
        if (ClaimOf(filePath) is { } claim) StampFileClaim(plugin, origin, filePath, claim, stringsRead);
    }

    // The stamp is taken before the claim's read, so a write during it moves the file past the stamp kept.
    private (FileClaim Claim, string? Stamp)? ClaimOf(string filePath)
    {
        var stamp = _plugins.StampOf(filePath);
        if (_plugins.ClaimOf(filePath, Release).Holds(out var claim, out var unread)) return (claim, stamp);
        _logger.LogWarning(unread.Error, "Could not read {Path} to hash it, so nothing vouches for its rows: {Reason}", filePath, unread.Reason);
        return null;
    }

    private void StampFileClaim(string plugin, string origin, string filePath, (FileClaim Claim, string? Stamp) stamped, string? stringsRead)
    {
        var (claim, stamp) = stamped;
        DuckDbSql.Execute(Connection, $"""
            INSERT INTO {FilesRelation} (plugin, origin, file_path, content_hash, file_stamp, strings_read)
            VALUES ($1, $2, $3, $4, $5, $6)
            """, plugin, origin, StoredFilePath(filePath), claim.Hash, stamp, stringsRead);
        if (stamp is null) _claimed.TryRemove(filePath, out _);
        else _claimed[filePath] = (stamp, claim.Hash);
        StampDiagnoses(plugin, origin, claim);
    }

    /// <summary>Claims the binary now at <paramref name="filePath"/> for rows its tree vouches for: a build rewrites
    /// the binary and moves no row.</summary>
    public void ReclaimTreeBinary(PluginAddress key, string filePath, string? heldContentHash)
    {
        if (heldContentHash is null || FileContentHash(filePath) is not { } now || now == heldContentHash) return;
        if (ClaimOf(filePath) is not { } claim) return;

        using var tx = BeginTransaction();
        DuckDbSql.Execute(Connection, $"DELETE FROM {FilesRelation} WHERE plugin = $1 AND origin = $2", key.Name, key.Origin);
        DuckDbSql.Execute(Connection, $"DELETE FROM {PluginDiagnosisRelation} WHERE plugin = $1 AND origin = $2", key.Name, key.Origin);
        StampFileClaim(key.Name, key.Origin, filePath, claim, stringsRead: null);
        BumpSequence();
        NamePluginFacts(key);
        tx.Commit();
    }

    // A scan that threw is logged and leaves no rows, never a refused ingest.
    private void StampDiagnoses(string plugin, string origin, FileClaim claim)
    {
        if (!claim.Malformations.Holds(out var malformations, out var unscanned))
        {
            _logger.LogWarning(unscanned.Error, "Could not scan {Plugin} ({Origin}) for malformed records: {Reason}", plugin, origin, unscanned.Reason);
            return;
        }

        for (var ordinal = 0; ordinal < malformations.Count; ordinal++)
        {
            var malformation = malformations[ordinal];
            var d = malformation.Diagnosis;
            DuckDbSql.Execute(Connection, $"""
                INSERT INTO {PluginDiagnosisRelation} (plugin, origin, ordinal, anchor, defect_class, tail, message, repairable)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                """, plugin, origin, ordinal, d.Anchor, d.DefectClass, d.Tail, d.Message, malformation.Repairable);
        }
    }

    public void PointFileClaimAt(PluginAddress plugin, string filePath) =>
        DuckDbSql.Execute(Connection, $"UPDATE {FilesRelation} SET file_path = $3 WHERE plugin = $1 AND origin = $2",
            plugin.Name, plugin.Origin, StoredFilePath(filePath));

    // ADR-0012: an absolute path as identity changes when the instance moves.
    private string StoredFilePath(string filePath) =>
        _instanceRoot is null ? Path.GetFullPath(filePath) : RelativeWithin(_instanceRoot, Path.GetFullPath(filePath));

    /// <summary>A place inside <paramref name="folder"/> spelled relative to it, any other place as given.</summary>
    internal static string RelativeWithin(string folder, string place) =>
        Path.GetRelativePath(folder, place) is var relative && !relative.StartsWith("..", StringComparison.Ordinal) && !Path.IsPathRooted(relative)
            ? relative
            : place;

    private string ResolvedFilePath(string stored) =>
        _instanceRoot is null ? stored : Path.GetFullPath(stored, _instanceRoot);

    /// <summary>The file claim, the derivation and the diagnoses go together: every one of them is
    /// about the rows this plugin holds, and Unindex is the verb that drops those.</summary>
    public void DeletePluginFacts(string plugin, string origin)
    {
        DuckDbSql.Execute(Connection, $"DELETE FROM {FilesRelation} WHERE plugin = $1 AND origin = $2", plugin, origin);
        DuckDbSql.Execute(Connection, $"DELETE FROM {PluginDerivationRelation} WHERE plugin = $1 AND origin = $2", plugin, origin);
        DuckDbSql.Execute(Connection, $"DELETE FROM {PluginDiagnosisRelation} WHERE plugin = $1 AND origin = $2", plugin, origin);
    }

    // One advance per logical projection, not per transaction inside it. A whole-plugin
    // ingest is four transactions, so a client awaiting the sequence once could otherwise read an
    // in-between state.
    private readonly Lock _projectionLock = new();

    // Flow-local, so nesting is seen and concurrency is not.
    private readonly AsyncLocal<ProjectionScope?> _openProjection = new();

    internal ProjectionScope BeginProjection()
    {
        var scope = new ProjectionScope(EndProjection, _openProjection.Value);
        _openProjection.Value = scope;
        return scope;
    }

    private const string OutsideCommit = "A row change outside Store.Commit skips the filter and the announcement.";

    private ProjectionScope OpenProjection => _openProjection.Value ?? throw new InvalidOperationException(OutsideCommit);

    private void RequireOpenProjection()
    {
        if (_openProjection.Value is null) throw new InvalidOperationException(OutsideCommit);
    }

    public void BumpSequence()
    {
        var scope = OpenProjection;
        lock (_projectionLock) scope.BumpOwed = true;
    }

    // Outlives the projection that owed it: a failed sweep stands owed for the next commit to land.
    private OwedSweep _owedSweep = OwedSweep.None;

    internal bool SweepOwed
    {
        get { lock (_projectionLock) return _owedSweep.IsOwed; }
    }

    /// <summary>Owed by rows that moved which copy wins only these FormKeys.</summary>
    internal void OweWinnerSweep(IEnumerable<string> formKeys) =>
        Owe(new OwedSweep(new HashSet<string>(formKeys, StringComparer.OrdinalIgnoreCase)));

    private void Owe(OwedSweep owed)
    {
        RequireOpenProjection();
        lock (_projectionLock) _owedSweep = _owedSweep.Union(owed);
    }

    // Outlives the commit that owed it: a refused checkpoint stands owed until a commit lands or the last read ends.
    private bool _checkpointOwed;

    // The checkpoint runs on a connection of its own, so no write waits on it in mEdit; DuckDB may. The close waits for it.
    private readonly Lock _checkpointLock = new();
    private bool _closed;

    private void OweCheckpoint()
    {
        RequireOpenProjection();
        lock (_projectionLock) _checkpointOwed = true;
    }

    // Rows written in bulk bypass the WAL, so DuckDB never counts them toward its threshold: ingests owe a checkpoint at its default.
    private const long IngestedCharsOwingACheckpoint = 16 * 1024 * 1024;
    private long _ingestedCharsUncheckpointed;

    private void OweCheckpointFor(long ingestedChars)
    {
        RequireOpenProjection();
        lock (_projectionLock)
        {
            _ingestedCharsUncheckpointed += ingestedChars;
            if (_ingestedCharsUncheckpointed >= IngestedCharsOwingACheckpoint) _checkpointOwed = true;
        }
    }

    internal void NameRows(PluginAddress key, IEnumerable<string> formKeys) => NameRows(key, formKeys, OpenProjection);

    internal void NameExistence(IEnumerable<string> formKeys)
    {
        var scope = OpenProjection;
        lock (_projectionLock) scope.Existence.UnionWith(formKeys);
    }

    private void NameRows(PluginAddress key, IEnumerable<string> formKeys, ProjectionScope scope)
    {
        lock (_projectionLock)
        {
            if (!scope.NamedRows.TryGetValue(key, out var named)) scope.NamedRows[key] = named = new HashSet<string>(StringComparer.Ordinal);
            named.UnionWith(formKeys);
        }
    }

    /// <summary>A plugin read whole, announced after the outermost projection's advance: a subscriber is never
    /// told of a plugin at a sequence the store has not reached.</summary>
    internal void NameWholePlugin(PluginAddress key)
    {
        var scope = OpenProjection;
        lock (_projectionLock)
        {
            scope.ReadWhole.Add(key);
            scope.Told.Add(key);
        }
    }

    /// <summary>A plugin's own facts changed, its rows named or not: announced as the plugin.</summary>
    internal void NamePluginFacts(PluginAddress key)
    {
        var scope = OpenProjection;
        lock (_projectionLock) scope.Told.Add(key);
    }

    private long Advance() =>
        DuckDbSql.Scalar<long>(Connection, $"UPDATE {SequenceRelation} SET value = value + 1 RETURNING value");

    // A transaction that rolled back inside the scope still leaves the advance owed, so this can
    // over-signal — a re-read finding nothing changed — but never under-signal.

    // The advance runs before the debt is cleared and before a single notification goes out, so a
    // failed UPDATE throws with both still owed rather than losing them silently.
    private void EndProjection(ProjectionScope scope)
    {
        _openProjection.Value = scope.Parent;

        // Held through the announcements, which readers of the sequence also take: the sequence
        // reaches N only once N's announcements are out, so a caller that awaited it finds them.
        lock (_projectionLock)
        {
            // Nested: the debts and the announcements are the enclosing projection's, so a batch
            // stays one sweep and one advance however many whole-plugin projections it contains.
            if (scope.Parent is { } parent)
            {
                parent.BumpOwed |= scope.BumpOwed;
                foreach (var (key, named) in scope.NamedRows) NameRows(key, named, parent);
                parent.ReadWhole.UnionWith(scope.ReadWhole);
                parent.Told.UnionWith(scope.Told);
                parent.Existence.UnionWith(scope.Existence);
                return;
            }

            NameReferrers(scope);
            var advanced = scope.BumpOwed;
            if (advanced)
            {
                _sequence = Advance();
                scope.BumpOwed = false;
            }
            var anythingNamed = scope.Told.Count > 0 || scope.NamedRows.Count > 0;
            if (advanced || anythingNamed) Publish(scope, saysEverything: advanced && !anythingNamed);
            scope.NamedRows.Clear();
            scope.ReadWhole.Clear();
            scope.Told.Clear();
            scope.Existence.Clear();
        }
    }

    // A record gained or lost moves the problems of every record of a compiled plugin that refers to it, whichever plugin holds it.
    private void NameReferrers(ProjectionScope scope)
    {
        var targets = scope.Existence.ToList();
        if (targets.Count == 0) return;
        var sources = DuckDbSql.Rows(
            Connection, $"SELECT DISTINCT plugin FROM {TableDdlBuilder.MirrorSchema}.{TableDdlBuilder.PluginDerivationTable} WHERE derived_from = '{DerivedFrom.SourceTree}'",
            reader => reader.GetString(0));
        // Rows are stored by plugin, so naming the source plugins lets the scan skip the others' rows.
        var referrers = DuckDbSql.Rows(Connection, $"""
            SELECT DISTINCT fr.source_plugin, fr.source_origin, fr.source_form_key
            FROM {TableDdlBuilder.MirrorSchema}.form_references fr
            JOIN {TableDdlBuilder.MirrorSchema}.{TableDdlBuilder.PluginDerivationTable} d
              ON d.plugin = fr.source_plugin AND d.origin = fr.source_origin AND d.derived_from = '{DerivedFrom.SourceTree}'
            WHERE fr.source_plugin IN (SELECT unnest($2::VARCHAR[])) AND fr.target_form_key IN (SELECT unnest($1::VARCHAR[]))
            """, reader => (Plugin: reader.GetPluginAddress(), FormKey: reader.GetString(2)), targets, sources);
        foreach (var plugin in referrers.GroupBy(referrer => referrer.Plugin, PluginAddress.Comparer))
            NameRows(plugin.Key, plugin.Select(referrer => referrer.FormKey), scope);
    }

    // An advance no commit named says everything.
    private void Publish(ProjectionScope scope, bool saysEverything)
    {
        if (_notifications is null) return;
        var sequence = Sequence;
        if (saysEverything) _notifications.Publish(new RecordIndexChangedNotification(sequence));
        foreach (var key in scope.Told) _notifications.Publish(new PluginChangedNotification(key, sequence));
        foreach (var (key, named) in scope.NamedRows.Where(row => !scope.ReadWhole.Contains(row.Key)))
            _notifications.Publish(new RowsChangedNotification(key, [.. named], sequence));
    }

    // Calls back into the store to end the scope rather than holding the store itself: the scope
    // does not own the store's lifetime, so a disposable-typed field here would claim it does.
    internal sealed class ProjectionScope(Action<ProjectionScope> endProjection, ProjectionScope? parent) : IDisposable
    {
        internal ProjectionScope? Parent { get; } = parent;
        internal bool BumpOwed { get; set; }
        internal Dictionary<PluginAddress, HashSet<string>> NamedRows { get; } = new(PluginAddress.Comparer);
        internal HashSet<PluginAddress> ReadWhole { get; } = new(PluginAddress.Comparer);
        internal HashSet<PluginAddress> Told { get; } = new(PluginAddress.Comparer);
        internal HashSet<string> Existence { get; } = new(StringComparer.Ordinal);
        private Action<ProjectionScope>? _endProjection = endProjection;

        // Idempotent: a second Dispose would otherwise re-announce and pop a scope it does not own.
        public void Dispose() => Interlocked.Exchange(ref _endProjection, null)?.Invoke(this);
    }

    // Guarded by _projectionLock: the value mirror.sequence holds.
    private long _sequence;

    /// <summary>One monotonic counter, advanced in the same transaction as any row change.
    /// Zero until the first change lands.</summary>
    public long Sequence
    {
        get { lock (_projectionLock) return _sequence; }
    }

    // Raises the sequence to at least atLeast, never lowers it — Sequence
    // must never regress within one process across a rebuild.
    internal void SeedSequence(long atLeast)
    {
        DuckDbSql.Execute(Connection, $"UPDATE {SequenceRelation} SET value = $1 WHERE value < $1", atLeast);
        lock (_projectionLock) _sequence = Math.Max(_sequence, atLeast);
    }

    /// <summary>The one way the rows change. The outermost commit then lands them, thrown or not: the sweep
    /// they owe, the filter again if a row changed, one advance, their announcements. The first throw reaches
    /// the caller.</summary>
    public T Commit<T>(Func<Projection, T> write)
    {
        try
        {
            return StoreFaults.Translating(() => CommitUntranslated(write));
        }
        finally
        {
            if (_openProjection.Value is null) RequestCheckpoint();
        }
    }

    public void Commit(Action<Projection> write) => Commit(projection =>
    {
        write(projection);
        return true;
    });

    private T CommitUntranslated<T>(Func<Projection, T> write)
    {
        using var held = _gate.Enter();
        using var scope = BeginProjection();
        if (scope.Parent is not null) return write(_projection);

        T written;
        try
        {
            written = write(_projection);
        }
        catch (Exception ex)
        {
            Land(ExceptionDispatchInfo.Capture(ex));
            throw;
        }
        Land(first: null);
        return written;
    }

    // Each step runs whatever threw before it. A later throw is logged rather than rethrown, which
    // would hide the first.
    // The rows a read committed are its own, so their sweep and filter land whatever began since.
    private void Land(ExceptionDispatchInfo? first)
    {
        using var unguarded = Unguarded();
        Action[] steps = [SweepWinners, () => _filterInForce.Reapply(this, OpenProjection.BumpOwed)];
        foreach (var step in steps)
        {
            try
            {
                step();
            }
            catch (Exception ex) when (first is null)
            {
                first = ExceptionDispatchInfo.Capture(ex);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                _logger.LogError(ex, "A commit failed to land after an earlier failure, which is the one rethrown");
            }
        }
        first?.Throw();
    }

    // Until a checkpoint, an ingest's rows and index nodes hold memory no read can evict, and DuckDB's own
    // waits for its WAL threshold (IngestRetentionTests). A CHECKPOINT fails beside an open transaction, so it
    // runs with no read open.
    private void RequestCheckpoint()
    {
        if (CheckpointDue()) Task.Run(PayCheckpoint);
    }

    private bool CheckpointDue()
    {
        lock (_projectionLock)
        {
            if (!_checkpointOwed) return false;
        }
        lock (_readsGate) return _readsInFlight == 0;
    }

    private void PayCheckpoint()
    {
        try
        {
            lock (_checkpointLock)
            {
                if (_closed || !CheckpointDue()) return;
                lock (_projectionLock) (_checkpointOwed, _ingestedCharsUncheckpointed) = (false, 0);
                var timer = Stopwatch.StartNew();
                try
                {
                    using var connection = _databasePath == null ? Opened(Connection.Duplicate()) : Opened($"DataSource={_databasePath}");
                    using var checkpoint = connection.CreateCommand();
                    checkpoint.CommandText = "CHECKPOINT";
                    checkpoint.ExecuteNonQuery();
                }
                catch
                {
                    lock (_projectionLock) _checkpointOwed = true;
                    throw;
                }
                if (_logger.IsEnabled(LogLevel.Debug))
                    _logger.LogDebug("Checkpointed the record index in {ElapsedMs} ms", timer.ElapsedMilliseconds);
            }
        }
        catch (DuckDBException ex) when (ex.ErrorType == DuckDBErrorType.Transaction)
        {
            _logger.LogDebug(ex, "The record index's checkpoint stays owed while a transaction is open");
        }
        catch (DuckDBException ex) when (ex.ErrorType == DuckDBErrorType.Fatal)
        {
            _logger.LogError(ex, "The record index's checkpoint invalidated the database");
            _onInvalidated();
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            _logger.LogError(ex, "The record index's checkpoint failed");
        }
    }

    /// <summary>What one commit owes beyond its rows.</summary>
    internal sealed class Projection(Store store)
    {
        /// <summary>Owed by rows that moved which record wins a FormKey; the outermost commit sweeps
        /// once for all of them.</summary>
        public void OweWinnerSweep(IEnumerable<string> formKeys) => store.OweWinnerSweep(formKeys);

        /// <summary>Names rows changed in a plugin; a commit announces each plugin once, whoever named it.</summary>
        public void NameRows(PluginAddress key, IEnumerable<string> formKeys) => store.NameRows(key, formKeys);

        /// <summary>Records gained or lost: the records that refer to them moved too.</summary>
        public void NameExistence(IEnumerable<string> formKeys) => store.NameExistence(formKeys);

        /// <summary>A plugin's own facts changed, which names the plugin beside any rows named.</summary>
        public void PluginChanged(PluginAddress key) => store.NamePluginFacts(key);

        /// <summary>A whole plugin read again, <paramref name="before"/> being the content its rows held: only the
        /// FormKeys whose rows moved can move a winner.</summary>
        public void PluginReread(PluginAddress key, IReadOnlyDictionary<string, string> before)
        {
            var after = store.EffectiveContentHashes(key);
            OweWinnerSweep(Projector.KeysDiffering(before, after));
            NameExistence(before.Keys.Except(after.Keys).Concat(after.Keys.Except(before.Keys)));
            store.NameWholePlugin(key);
        }
    }

    /// <summary>Indexes a compiled plugin's tree as <see cref="IndexBinary"/> indexes a binary. The tree
    /// is the plugin's truth however many records its binary holds, and it refuses a FormKey two
    /// documents claim before any is indexed.</summary>
    public void IndexTree(IPluginDocuments documents, PluginMetadata registered, string? filePath, CancellationToken token) =>
        Index(documents, registered, filePath, DerivedFrom.SourceTree, stringsRead: null, recordsHeld: null, token);

    /// <summary>A binary whose documents miss one of the <paramref name="recordsHeld"/> records it holds, or that holds one
    /// FormKey in two groups, is not indexed, and the failure says which. xEdit refuses a duplicate FormID to load.</summary>
    public LoadFailure? IndexBinary(
        IPluginDocuments documents, PluginMetadata registered, string? filePath, DerivedFrom derivedFrom, string? stringsRead,
        int recordsHeld, CancellationToken token) =>
        Index(documents, registered, filePath, derivedFrom, stringsRead, recordsHeld, token);

    // Replaces whatever the key held, and stamps the file's hash and diagnosis (ADR-0003); a null
    // path claims no file backs the rows (ADR-0012).
    private LoadFailure? Index(
        IPluginDocuments documents, PluginMetadata registered, string? filePath, DerivedFrom derivedFrom, string? stringsRead, int? recordsHeld,
        CancellationToken token)
    {
        var (plugin, origin) = (registered.Name, registered.Origin);
        var schemas = Schemas;

        // One transaction for the whole reindex so a throw partway leaves the read model intact
        // rather than a partial snapshot.
        using var tx = BeginTransaction();

        // The `registrations` row lands in the same transaction as the rows, which answer nothing
        // without it.
        UpsertRegistration(registered);
        // And the facts about these rows — the disk claim, the derivation, the diagnosis — replaced
        // with them rather than beside them.
        StampPluginFacts(plugin, origin, filePath, derivedFrom, stringsRead, Spellings.Names([plugin, .. registered.Masters]));

        var ingested = StoreFaults.Translating(() => Ingest.IndexPlugin(documents, plugin, origin, schemas, token));
        if (recordsHeld is { } held && BinaryRefused(registered, ingested.Records, held) is { } refused) return refused;
        BumpSequence();
        OweCheckpointFor(ingested.BodyChars);

        var commitTimer = Stopwatch.StartNew();
        tx.Commit();
        if (_logger.IsEnabled(LogLevel.Debug))
        {
            _logger.LogDebug(
                "Index {Plugin}: ingest {IngestMs} ms (prepare {PrepareMs} ms, append {AppendMs} ms), commit {CommitMs} ms",
                plugin, ingested.IngestMs, ingested.PrepareMs, ingested.AppendMs, commitTimer.ElapsedMilliseconds);
        }
        return null;
    }

    // The duplicate first: it is a defect in the bytes, where a shortfall may be mEdit's own.
    private LoadFailure? BinaryRefused(PluginMetadata registered, int read, int held)
    {
        var heldTwice = Ingest.FormKeysHeldTwice(registered.Name, registered.Origin);
        if (heldTwice.Count > 0)
        {
            return new LoadFailure("duplicate FormKey " + string.Join("; ", heldTwice.Select(held =>
                $"{held.FormKey}, in its {Listed([.. held.RecordTypes.Select(Schemas.DisplayNameFor)])} groups")));
        }
        return read < held ? new LoadFailure($"mEdit read {read} of its {held} records") : null;
    }

    private static string Listed(string[] names) =>
        names.Length == 1 ? names[0] : $"{string.Join(", ", names[..^1])} and {names[^1]}";

    /// <summary>ADR-0012's file-gone verb: every trace of <paramref name="key"/> removed, rows and
    /// registration alike, the winners they held swept and the plugin announced. Leaving the load
    /// order is <see cref="Unregister"/>.</summary>
    public void Unindex(PluginAddress key) => Commit(projection =>
    {
        var held = EffectiveContentHashes(key).Keys;
        DeleteEveryTraceOf(key.Name, key.Origin);
        projection.OweWinnerSweep(held);
        projection.NameExistence(held);
        projection.PluginChanged(key);
    });

    // The `registrations` row is dropped last: while it exists this (origin, plugin) is still a
    // known member of the read model, so no read can meet rows that have already gone.
    private void DeleteEveryTraceOf(string plugin, string origin)
    {
        if (_logger.IsEnabled(LogLevel.Information))
        {
            _logger.LogInformation("Unindexing {Plugin} from {Origin}", plugin, origin);
        }
        using var tx = BeginTransaction();

        Ingest.DeleteAllRowsFor(plugin, origin);
        // The plugin's facts go with the rows they describe — Unindex is the file-gone verb, so
        // leaving them behind would leave the files table asserting rows the record index does not hold.
        DeletePluginFacts(plugin, origin);
        DeleteRegistration(plugin, origin);
        BumpSequence();

        tx.Commit();
    }

    // ADR-0013: one row per registered plugin, carrying its load index.
    private void UpsertRegistration(PluginMetadata registered)
    {
        DeleteRegistration(registered.Name, registered.Origin);
        DuckDbSql.Execute(
            Connection,
            $"INSERT INTO {TableDdlBuilder.RegistrationsRelation} (plugin, origin, load_order_idx, is_light) VALUES ($1, $2, $3, $4)",
            registered.Name, registered.Origin, registered.LoadOrderIndex, registered.IsLight);
    }

    /// <summary>Upserts the plugin's <c>registrations</c> row: its indexed facts answer with no re-index
    /// (ADR-0012). Winners stay stale until the next sweep. A row that already says so is left as it is.</summary>
    public void Register(PluginMetadata registered)
    {
        using var tx = BeginTransaction();
        var held = DuckDbSql.Rows(
            Connection, $"SELECT plugin, origin, load_order_idx, is_light FROM {TableDdlBuilder.RegistrationsRelation} WHERE plugin = $1 AND origin = $2",
            reader => (reader.GetPluginAddress(), reader.IsDBNull(2) ? (int?)null : reader.GetInt32(2), reader.GetBoolean(3)),
            registered.Name, registered.Origin);
        if (held is [var row] && row == (registered.Key, registered.LoadOrderIndex, registered.IsLight)) return;

        if (held is [var (spelled, _, _)] && spelled != registered.Key) Respell(registered.Key, registered.Path);
        UpsertRegistration(registered);
        BumpSequence();
        tx.Commit();
    }

    // Every table compares plugin names without case, so rows spelled before a case-only change still
    // belong to the plugin; they are renamed to the file's spelling now, with no re-read.
    private void Respell(PluginAddress now, string path)
    {
        foreach (var (relation, pluginColumn, originColumn) in TableDdlBuilder.MirroredPluginNames)
        {
            DuckDbSql.Execute(Connection, $"""
                UPDATE {relation} SET {pluginColumn} = $1, {originColumn} = $2
                WHERE {pluginColumn} = $1 AND {originColumn} = $2
                """, now.Name, now.Origin);
        }
        PointFileClaimAt(now, path);
    }

    /// <summary>Removes <paramref name="key"/>'s <c>registrations</c> row and nothing else: its rows
    /// remain and answer nothing. Winner state is stale until the next sweep.</summary>
    public void Unregister(PluginAddress key)
    {
        if (_logger.IsEnabled(LogLevel.Information))
        {
            _logger.LogInformation("Unregistering {Plugin} from {Origin}", key.Name, key.Origin);
        }
        using var tx = BeginTransaction();
        DeleteRegistration(key.Name, key.Origin);
        BumpSequence();
        tx.Commit();
    }

    /// <summary>ADR-0013: every plugin the record index currently registers: what a reconcile diffs the
    /// incoming snapshot against, since a freshly opened file still carries the last run's
    /// registrations.</summary>
    public IReadOnlyList<PluginAddress> RegisteredPlugins()
    {
        using var connection = OpenRead();
        return connection.Rows($"SELECT plugin, origin FROM {TableDdlBuilder.RegistrationsRelation}",
            reader => reader.GetPluginAddress());
    }

    private void DeleteRegistration(string plugin, string origin)
    {
        DuckDbSql.Execute(
            Connection, $"DELETE FROM {TableDdlBuilder.RegistrationsRelation} WHERE plugin = $1 AND origin = $2", plugin, origin);
    }

    public void UpdateWinners(IReadOnlyList<RegisteredPlugin> active)
    {
        using var tx = BeginTransaction();
        ReplaceActive(active);
        UpdateWinnersCore(null);
        BumpSequence();
        tx.Commit();
        lock (_projectionLock) _owedSweep = OwedSweep.None;
    }

    // Pays what rows moved since the last sweep: the active plugins are the set that sweep was handed.
    private void SweepWinners()
    {
        OwedSweep owed;
        lock (_projectionLock)
        {
            owed = _owedSweep;
            _owedSweep = OwedSweep.None;
        }
        if (!owed.IsOwed) return;
        var timer = Stopwatch.StartNew();
        try
        {
            using var tx = BeginTransaction();
            UpdateWinnersCore(owed.FormKeys);
            BumpSequence();
            tx.Commit();
        }
        catch
        {
            lock (_projectionLock) _owedSweep = _owedSweep.Union(owed);
            throw;
        }
        AnnounceSwept(owed);
        if (_logger.IsEnabled(LogLevel.Debug))
            _logger.LogDebug("Swept winners in {ElapsedMs} ms", timer.ElapsedMilliseconds);
    }

    // A swept FormKey is shown in every plugin that holds it, with the winner it now has.
    private void AnnounceSwept(OwedSweep owed)
    {
        var held = DuckDbSql.Rows(
            Connection, $"SELECT plugin, origin, form_key FROM {EffectiveRows} WHERE form_key IN (SELECT unnest($1::VARCHAR[]))",
            reader => (Plugin: reader.GetPluginAddress(), FormKey: reader.GetString(2)), owed.FormKeys.ToList());
        foreach (var holder in held.GroupBy(row => row.Plugin))
            NameRows(holder.Key, holder.Select(row => row.FormKey));
    }

    // Replaced whole, never diffed (ADR-0013).
    private void ReplaceActive(IReadOnlyList<RegisteredPlugin> active)
    {
        DuckDbSql.Execute(Connection, $"DELETE FROM {TableDdlBuilder.ActiveRelation}");
        DuckDbSql.Execute(Connection, $"""
            INSERT INTO {TableDdlBuilder.ActiveRelation} (plugin, origin, load_order_idx)
            SELECT unnest($1::VARCHAR[]), unnest($2::VARCHAR[]), unnest($3::INTEGER[])
            """, active.Select(p => p.Name).ToList(), active.Select(p => p.Origin).ToList(), Enumerable.Range(0, active.Count).ToList());
    }

    private void UpdateWinnersCore(IReadOnlyCollection<string>? formKeys)
    {
        object[] keys = formKeys is null ? [] : [formKeys.ToList()];
        string Among(string formKey) => formKeys is null ? "TRUE" : $"{formKey} IN (SELECT unnest($1::VARCHAR[]))";
        DuckDbSql.Execute(Connection, $"DELETE FROM {TableDdlBuilder.WinnersRelation} WHERE {Among("form_key")}", keys);

        DuckDbSql.Execute(Connection, $"""
            INSERT INTO {TableDdlBuilder.WinnersRelation} (form_key, plugin, origin)
            {TableDdlBuilder.WinnersSql(TableDdlBuilder.ActiveRelation, Among("r.form_key"))}
            """, keys);
        OweCheckpoint();
    }

    // --- Working-tree changes ---

    private const string EffectiveRows = $"{TableDdlBuilder.MirrorSchema}.records";

    // One transaction for the batch, so a throw partway leaves no row half-projected. Returns every key whose rows
    // moved, embedded children included.
    public List<string> ProjectDocuments(PluginAddress key, IReadOnlyList<PluginDocument> written, IReadOnlyList<string> gone)
    {
        if (written.Count + gone.Count == 0) return [];

        using var tx = BeginTransaction();
        var (movedKeys, existence) = StoreFaults.Translating(() => Overlay.ProjectDocuments(key, written, gone));
        BumpSequence();
        OweCheckpoint();
        tx.Commit();
        OweWinnerSweep(movedKeys);
        NameExistence(existence);
        return movedKeys;
    }

    /// <summary>Sets each listed row to the state it is now in (ADR-0007), in one advance.</summary>
    public void SetWorkingTreeStates(PluginAddress key, IReadOnlyList<(string FormKey, WorkingTreeState State)> moved)
    {
        using var tx = BeginTransaction();
        DuckDbSql.Execute(Connection, $"""
            UPDATE {EffectiveRows} r SET working_tree_state = m.state
            FROM (SELECT unnest($3::VARCHAR[]) AS form_key, unnest($4::VARCHAR[]) AS state) m
            WHERE r.form_key = m.form_key AND r.plugin = $1 AND r.origin = $2
            """, key.Name, key.Origin, moved.Select(m => m.FormKey).ToList(), moved.Select(m => m.State.Stored()).ToList());
        BumpSequence();
        tx.Commit();
    }

    public Dictionary<string, WorkingTreeState> HeldWorkingTreeStates(PluginAddress key)
    {
        return LastWins(DuckDbSql.Rows(Connection, $"""
            SELECT form_key, working_tree_state FROM {EffectiveRows}
            WHERE plugin = $1 AND origin = $2 AND working_tree_state <> '{WorkingTreeState.None.Stored()}'
            """, reader => KeyValuePair.Create(reader.GetString(0), WorkingTreeStates.FromStored(reader.GetString(1))), key.Name, key.Origin));
    }

    /// <summary>The state of each of <paramref name="formKeys"/> the plugin holds a row for.</summary>
    public Dictionary<string, WorkingTreeState> WorkingTreeStatesOf(PluginAddress key, IReadOnlyCollection<string> formKeys) =>
        LastWins(DuckDbSql.Rows(Connection, $"""
            SELECT form_key, working_tree_state FROM {EffectiveRows}
            WHERE plugin = $1 AND origin = $2 AND form_key IN (SELECT unnest($3::VARCHAR[]))
            """, reader => KeyValuePair.Create(reader.GetString(0), WorkingTreeStates.FromStored(reader.GetString(1))), key.Name, key.Origin, formKeys.ToList()));

    // --- What the rows hold ---

    // The projection reads the plugin's rows whether it is active or not (ADR-0012).
    public Dictionary<string, (string RecordType, string? EditorId, string ContentHash)> StoredRows(
        PluginAddress key, IReadOnlyList<string> formKeys)
    {
        return LastWins(DuckDbSql.Rows(
            Connection, $"""
                SELECT form_key, record_type, editor_id, content_hash FROM {EffectiveRows}
                WHERE plugin = $1 AND origin = $2 AND form_key IN (SELECT unnest($3::VARCHAR[]))
                """,
            reader => KeyValuePair.Create(
                reader.GetString(0), (reader.GetString(1), reader.GetStringOrNull(2), reader.GetString(3))),
            key.Name, key.Origin, formKeys.ToList()));
    }

    public Dictionary<string, string> EffectiveContentHashes(PluginAddress key)
    {
        return LastWins(DuckDbSql.Rows(
            Connection, $"SELECT form_key, content_hash FROM {EffectiveRows} WHERE plugin = $1 AND origin = $2",
            reader => KeyValuePair.Create(reader.GetString(0), reader.GetString(1)), key.Name, key.Origin));
    }

    // One row per source document: every Effective record no document embeds. A worldspace's TopCell
    // is embedded, while an exterior cell has a directory.
    private static readonly string DocumentStamps = $"""
        SELECT r.plugin, r.origin, r.form_key, r.content_hash
        FROM mirror.records r
        JOIN (SELECT unnest($1::VARCHAR[]) AS plugin, unnest($2::VARCHAR[]) AS origin) k
          ON k.plugin = r.plugin AND k.origin = r.origin
        WHERE NOT EXISTS (
            SELECT 1 FROM mirror.holdings h
            WHERE h.child = r.form_key AND h.plugin = r.plugin AND h.origin = r.origin
              AND {HoldingSlots.CarriedInTheParentsDocument("h.slot")})
        """;

    /// <summary>The content stamp of each source document the rows of each of <paramref name="keys"/> were derived
    /// from, by the key of the record it files, in one query (ADR-0010).</summary>
    public Dictionary<PluginAddress, Dictionary<string, string>> HeldDocumentStamps(IReadOnlyCollection<PluginAddress> keys)
    {
        var rows = DuckDbSql.Rows(
            Connection, DocumentStamps, reader => (Key: reader.GetPluginAddress(), Stamp: KeyValuePair.Create(reader.GetString(2), reader.GetString(3))),
            keys.Select(key => key.Name).ToList(), keys.Select(key => key.Origin).ToList())
            .ToLookup(row => row.Key, row => row.Stamp, PluginAddress.Comparer);
        return keys.ToDictionary(key => key, key => LastWins(rows[key]), PluginAddress.Comparer);
    }

    // A plugin can hold one FormKey twice and the rows carry no key, so the last row speaks.
    private static Dictionary<string, T> LastWins<T>(IEnumerable<KeyValuePair<string, T>> rows)
    {
        var byKey = new Dictionary<string, T>(StringComparer.Ordinal);
        foreach (var (key, value) in rows) byKey[key] = value;
        return byKey;
    }

}

internal sealed record IndexedPlugin(
    (string FilePath, string ContentHash)? File, DerivedFrom? DerivedFrom, string? NamesLanguage, IReadOnlyList<string> SpelledNames);

/// <summary>What the store held of each plugin's rows when it was asked: the file they were built from, and the truth.</summary>
internal sealed class IndexedStamps(
    IReadOnlyDictionary<PluginAddress, IndexedPlugin> plugins, IReadOnlyDictionary<PluginAddress, Dictionary<string, string>> documentStamps)
{
    /// <summary>Null when the plugin was not among those whose document stamps were read.</summary>
    public Dictionary<string, string>? DocumentStampsOf(PluginAddress key) => documentStamps.GetValueOrDefault(key);

    public (string FilePath, string ContentHash)? FileOf(PluginAddress key) => plugins.TryGetValue(key, out var indexed) ? indexed.File : null;

    public DerivedFrom? DerivationOf(PluginAddress key) => plugins.TryGetValue(key, out var indexed) ? indexed.DerivedFrom : null;

    public string? NamesLanguageOf(PluginAddress key) => plugins.TryGetValue(key, out var indexed) ? indexed.NamesLanguage : null;

    /// <summary>Whether the plugin's rows spell it or a master otherwise than <paramref name="spellings"/> does.</summary>
    public bool SpelledOtherwise(PluginMetadata plugin, PluginSpellings spellings) =>
        plugins.TryGetValue(plugin.Key, out var indexed) && spellings.Moved(indexed.SpelledNames, [plugin.Name, .. plugin.Masters]);
}
