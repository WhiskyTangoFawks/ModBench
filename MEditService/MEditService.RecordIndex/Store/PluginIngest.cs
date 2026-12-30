using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.ExceptionServices;
using System.Text;
using DuckDB.NET.Data;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.RecordIndex.Queries;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Strings;

namespace MEditService.RecordIndex.Store;

/// <summary>The prepare/append/collectors collaborator of <see cref="Store"/>, which
/// owns the transaction. <c>WorkingTreeOverlay</c> reuses the collectors so an edit's derived rows
/// come from the same code a fresh ingest uses.</summary>
internal sealed class PluginIngest
{
    private readonly Func<string, string> _contentStamp;

    private readonly DuckDBConnection _connection;
    private readonly ILogger _logger;
    private readonly ContainerDocuments _containers;
    private readonly RecordTypes _types;
    private readonly GameRelease _release;
    private readonly Func<Language> _stringsLanguage;
    private readonly Func<PluginSpellings> _spellings;

    public PluginIngest(
        DuckDBConnection connection, ILogger logger, GameRelease release, Func<string, string> contentStamp, Func<Language> stringsLanguage,
        Func<PluginSpellings> spellings)
    {
        _stringsLanguage = stringsLanguage;
        _spellings = spellings;
        _contentStamp = contentStamp;
        _connection = connection;
        _logger = logger;
        _containers = new ContainerDocuments(release);
        _types = RecordTypes.For(release);
        _release = release;
    }

    internal readonly record struct Ingested(int Records, long BodyChars, long IngestMs, long PrepareMs, long AppendMs);

    // Everything the record index derives from one document, computed off the appender thread; only writing
    // it is sequential. ParseDiagnosis is null for a record whose document was produced.
    internal sealed record PreparedRecord(
        string RecordType, string FormKey, string Body, string ContentHash, List<FormReferenceRow> Refs,
        List<string> Masters, List<HoldingRow> Holdings, List<CellLocationRow> CellLocations, List<DocumentNameRow> Names,
        string? EditorId, string? ParseDiagnosis, DerivedColumns.Columns Derived);

    // ADR-0005, from the one stream that carries the documents. A DuckDB appender holds its rows
    // outside DuckDB's memory limit until it is disposed, so each batch disposes its own, inside the
    // caller's transaction.
    public Ingested IndexPlugin(
        IPluginDocuments documents, string plugin, string origin,
        IReadOnlyDictionary<string, RecordTableSchema> schemas, CancellationToken token)
    {
        DeleteAllRowsFor(plugin, origin);
        var timer = Stopwatch.StartNew();
        var counters = new PhaseCounters();
        var records = 0;
        long bodyChars = 0;
        var nextCopyId = DuckDbSql.Scalar<long>(_connection, $"SELECT coalesce(max(copy_id) + 1, 0) FROM {TableDdlBuilder.MirrorSchema}.records");
        foreach (var prepared in Pipelined(Batches(documents.Records, token), batch => Prepared(batch, plugin, schemas, counters), token))
        {
            var appendTimer = Stopwatch.StartNew();
            Append(prepared, plugin, origin, nextCopyId);
            nextCopyId += prepared.Count;
            counters.AppendMs += appendTimer.ElapsedMilliseconds;
            records += prepared.Count;
            bodyChars += prepared.Sum(p => (long)p.Body.Length);
        }

        if (schemas.ContainsKey(PluginHeader.RecordType))
        {
            using var headerAppender = _connection.CreateAppender(TableDdlBuilder.MirrorSchema, "records");
            HeaderIndexer.Index(_spellings().KeysOf(documents.Header), plugin, origin, nextCopyId, headerAppender, _contentStamp);
        }
        WriteTypeFailures(plugin, origin, documents.Failures);
        return new Ingested(records, bodyChars, timer.ElapsedMilliseconds, counters.PrepareMs, counters.AppendMs);
    }

    /// <summary>Each FormKey more than one of the plugin's records holds, with their record types.</summary>
    public List<(string FormKey, string[] RecordTypes)> FormKeysHeldTwice(string plugin, string origin) =>
        DuckDbSql.Rows(_connection, $"""
            SELECT form_key, string_agg(record_type, ',' ORDER BY record_type) FROM {TableDdlBuilder.MirrorSchema}.records
            WHERE plugin = $1 AND origin = $2
            GROUP BY form_key HAVING COUNT(*) > 1
            ORDER BY form_key
            """, reader => (reader.GetString(0), reader.GetString(1).Split(',')), plugin, origin);

    // The inverse of IndexPlugin, table for table, built from the same per-plugin delete helper so a
    // new indexed table cannot be added to one side without the other noticing.
    public void DeleteAllRowsFor(string plugin, string origin)
    {
        DeleteExistingForOrigin("records", plugin, origin);
        DeleteFormReferencesForPlugin(plugin, origin);
        DeleteExistingForOrigin("holdings", plugin, origin);
        DeleteExistingForOrigin("cell_location", plugin, origin);
        DeleteExistingForOrigin("document_names", plugin, origin);
        DeleteExistingForOrigin("record_type_failure", plugin, origin);
    }

    private sealed class PhaseCounters
    {
        public long PrepareMs;
        public long AppendMs;
    }

    // Large enough to keep eight cores busy on cheap records. A master's cell documents run to a
    // megabyte apiece, so a batch also closes at a size.
    private const int PrepareBatchSize = 2048;
    private const long PrepareBatchChars = 16 * 1024 * 1024;

    private static IEnumerable<List<PluginDocument>> Batches(IEnumerable<PluginDocument> documents, CancellationToken token)
    {
        List<PluginDocument> batch = [];
        long chars = 0;
        foreach (var document in documents)
        {
            token.ThrowIfCancellationRequested();
            batch.Add(document);
            chars += document.Text.Length;
            if (batch.Count < PrepareBatchSize && chars < PrepareBatchChars) continue;
            yield return batch;
            batch = [];
            chars = 0;
        }
        if (batch.Count > 0) yield return batch;
    }

    // Reading a batch of documents and preparing one each keep the cores busy. Each stage runs a batch
    // ahead of the next, so the ingest holds at most five.
    private static IEnumerable<List<PreparedRecord>> Pipelined(
        IEnumerable<List<PluginDocument>> batches, Func<List<PluginDocument>, List<PreparedRecord>> prepare, CancellationToken token)
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(token);
        using var read = new BlockingCollection<List<PluginDocument>>(boundedCapacity: 1);
        using var prepared = new BlockingCollection<List<PreparedRecord>>(boundedCapacity: 1);
        ExceptionDispatchInfo? failure = null;
        bool StopsTheOthers(Exception ex)
        {
            if (!stop.IsCancellationRequested) Interlocked.CompareExchange(ref failure, ExceptionDispatchInfo.Capture(ex), null);
            stop.Cancel();
            return false;
        }
        // A stage blocks on its queue for the whole ingest, so it takes a thread of its own rather than
        // one the parallel work inside the stages needs.
        Task Stage(Action work, Action complete) => Task.Factory.StartNew(() =>
        {
            try { work(); }
            catch (Exception ex) when (StopsTheOthers(ex)) { throw; }
            finally { complete(); }
        }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
        var stages = new[]
        {
            Stage(() => { foreach (var batch in batches) read.Add(batch, stop.Token); }, read.CompleteAdding),
            Stage(() => { foreach (var batch in read.GetConsumingEnumerable(stop.Token)) prepared.Add(prepare(batch), stop.Token); }, prepared.CompleteAdding),
        };
        var consumed = prepared.GetConsumingEnumerable(stop.Token).GetEnumerator();
        try
        {
            while (true)
            {
                bool next;
                try { next = consumed.MoveNext(); }
                catch (OperationCanceledException) when (failure is not null) { break; }
                if (!next) break;
                yield return consumed.Current;
            }
        }
        finally
        {
            stop.Cancel();
            SpinWait.SpinUntil(() => stages.All(stage => stage.IsCompleted));
            foreach (var stage in stages) _ = stage.Exception;
            consumed.Dispose();
        }
        failure?.Throw();
    }

    private List<PreparedRecord> Prepared(
        List<PluginDocument> batch, string pluginFileName, IReadOnlyDictionary<string, RecordTableSchema> schemas, PhaseCounters counters)
    {
        // Per-document work is CPU-bound and independent, so it runs in parallel; only the appender
        // writes stay sequential.
        var batchTimer = Stopwatch.StartNew();
        var prepared = InParallel(batch, document => PrepareRecord(document, pluginFileName, schemas[document.RecordType]));
        counters.PrepareMs += batchTimer.ElapsedMilliseconds;
        return prepared;
    }

    /// <summary>In order, in parallel, throwing what <paramref name="select"/> threw rather than PLINQ's wrapper, so a
    /// read that ran out of memory still says so (<see cref="IndexFaultException.RanOutOfMemory"/>).</summary>
    internal static List<TOut> InParallel<TIn, TOut>(IEnumerable<TIn> items, Func<TIn, TOut> select)
    {
        try
        {
            return [.. items.AsParallel().AsOrdered().Select(select)];
        }
        catch (AggregateException ex) when (ex.InnerExceptions.Count > 0)
        {
            ExceptionDispatchInfo.Capture(ex.InnerExceptions[0]).Throw();
            throw;
        }
    }

    private void Append(List<PreparedRecord> prepared, string plugin, string origin, long firstCopyId)
    {
        var copyId = firstCopyId;
        using var records = _connection.CreateAppender(TableDdlBuilder.MirrorSchema, "records");
        using var formReferences = _connection.CreateAppender(TableDdlBuilder.MirrorSchema, "form_references");
        using var holdings = _connection.CreateAppender(TableDdlBuilder.MirrorSchema, "holdings");
        using var cellLocations = _connection.CreateAppender(TableDdlBuilder.MirrorSchema, "cell_location");
        using var names = _connection.CreateAppender(TableDdlBuilder.MirrorSchema, "document_names");
        foreach (var p in prepared)
        {
            if (p.ParseDiagnosis is { } diagnosis && _logger.IsEnabled(LogLevel.Warning))
            {
                _logger.LogWarning(
                    "Could not read {RecordType} record {FormKey} ({EditorID}) from {Plugin}; indexing it with its parse diagnosis: {Diagnosis}",
                    p.RecordType, p.FormKey, p.EditorId, plugin, diagnosis);
            }

            try
            {
                AppendPrepared(records, p, plugin, origin, copyId++);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex,
                    "Failed to append {RecordType} record {FormKey} ({EditorID}) from {Plugin}",
                    p.RecordType, p.FormKey, p.EditorId, plugin);
                throw;
            }
            foreach (var r in p.Refs)
                AppendFormReference(formReferences, r, plugin, origin);
            foreach (var row in p.Holdings)
                AppendHoldingRow(holdings, row, plugin, origin);
            foreach (var row in p.CellLocations)
                AppendCellLocationRow(cellLocations, row, plugin, origin);
            foreach (var row in p.Names)
                AppendDocumentName(names, row, plugin, origin);
            if (_logger.IsEnabled(LogLevel.Trace))
            {
                _logger.LogTrace("Appended {RecordType} record {FormKey} ({EditorID}) from {Plugin}",
                    p.RecordType, p.FormKey, p.EditorId, plugin);
            }
        }
    }

    internal PreparedRecord PrepareRecord(
        PluginDocument written, string pluginFileName, RecordTableSchema schema, List<ContainerDocuments.ChildDocument>? childDocuments = null)
    {
        var document = _spellings().Of(written);
        var root = Document.Parse(document.Text);
        var editorId = root.EditorId.EditorId;

        // ADR-0005: where a cell sits and what a container holds come from the GRUP
        // hierarchy, so a container whose document the codec refused still lists and still holds
        // its children. A refused cell loses only its grid.
        var refused = document.ParseDiagnosis is not null;

        // References are read off the document, never a live object: the document is the model, and
        // what Referenced-By answers is what the source file holds. A refused document holds none.
        List<FormReferenceRow> refs = refused
            ? []
            : Rows(_containers, root, schema, document.FormKey, editorId, document.RecordType);

        if (!refused) childDocuments?.AddRange(_containers.ChildrenOf(document.RecordType, root));
        var filed = (document.Contents ?? []).Where(c => refused || !_types.IsEmbeddedSlot(document.RecordType, c.SlotName));
        var children = filed.Select(c => (c.FormKey, c.SlotName, c.SlotIndex, Child: (Document?)null))
            .Concat(refused
                ? []
                : (childDocuments ?? [.. _containers.ChildrenOf(document.RecordType, root)])
                    .Select(c => (c.FormKey, c.SlotName, c.SlotIndex, Child: (Document?)c.Document)));
        var holdings = new List<HoldingRow>();
        var cellLocations = new List<CellLocationRow>();
        foreach (var (formKey, slot, index, childDocument) in children)
        {
            holdings.Add(new HoldingRow(document.FormKey, formKey, slot, index));
            if (slot == PlacedCell.WorldspacePersistentCellMember && _types.IsWorldspace(document.RecordType))
            {
                cellLocations.Add(CellLocations.Of(formKey, childDocument, structure: null));
            }
        }

        if (document.Cell is { Place: not CellPlace.PersistentWorldspaceCell } structure)
        {
            cellLocations.Add(CellLocations.Of(document.FormKey, refused ? null : root, structure));
            if (structure.ParentWorldspace is { } worldspace)
                holdings.Add(new HoldingRow(worldspace, document.FormKey, HoldingSlots.ExteriorCell, 0));
        }

        // The stamp is the source document's, children and all: it is what validation compares a
        // tree's file against.
        var body = ContainerDocumentEdits.WithChildSlotsCut(document.Text, document.RecordType, _release);
        return new PreparedRecord(
            document.RecordType, document.FormKey, body,
            _contentStamp(written.Text), refs,
            RecordMasters.Of(pluginFileName, document.FormKey, refs.Select(r => r.TargetFormKey)), holdings, cellLocations,
            refused ? [] : NamesIn(body, schema, document.FormKey, document.RecordType, editorId), editorId, document.ParseDiagnosis,
            refused ? default : DerivedColumns.Of(root, _stringsLanguage()));
    }

    private static void AppendPrepared(
        DuckDBAppender documentAppender, PreparedRecord prepared, string plugin, string origin, long copyId)
    {
        var row = documentAppender.CreateRow();
        row.AppendValue(prepared.FormKey);
        row.AppendValue(plugin);
        row.AppendValue(origin);
        row.AppendValue(prepared.RecordType);
        row.AppendValue(prepared.EditorId);
        row.AppendValue(WorkingTreeState.None.Stored());
        row.AppendValue(prepared.Body);
        row.AppendValue((long)Encoding.UTF8.GetByteCount(prepared.Body));
        row.AppendValue(copyId);
        row.AppendValue(prepared.ContentHash);
        row.AppendValue(prepared.ParseDiagnosis);
        row.AppendValue(prepared.Masters);
        row.AppendValue(RecordMasters.PluginNamedBy(prepared.FormKey));
        row.AppendValue(prepared.Derived.FullName);
        row.AppendValue(prepared.Derived.Base);
        row.EndRow();
    }

    private void WriteTypeFailures(string plugin, string origin, IReadOnlyList<RecordTypeFailure> failures)
    {
        if (failures.Count == 0) return;

        using var failureAppender = _connection.CreateAppender(TableDdlBuilder.MirrorSchema, "record_type_failure");
        foreach (var failure in failures)
        {
            _logger.LogWarning(
                "Could not finish enumerating {RecordType} records from {Plugin}: {Diagnosis}",
                failure.RecordType, plugin, failure.Diagnosis);

            var row = failureAppender.CreateRow();
            row.AppendValue(plugin);
            row.AppendValue(origin);
            row.AppendValue(failure.RecordType);
            row.AppendValue(failure.Diagnosis);
            row.EndRow();
        }
    }

    // A container's children are rows of their own, so what a record names is read off its own body.
    private static List<DocumentNameRow> NamesIn(string body, RecordTableSchema schema, string formKey, string recordType, string? editorId)
    {
        var named = NamedInDocument.Of(body, schema.RecordColumns);
        var files = named.Assets;
        return
        [
            .. files.Files.Select(file => new DocumentNameRow(formKey, recordType, editorId, DocumentNameKind.File, file.FieldPath, file.DataPath, null, file.Needed)),
            .. files.Refusals.Select(refused => new DocumentNameRow(formKey, recordType, editorId, DocumentNameKind.File, refused.FieldPath, refused.Given, refused.Reason, true)),
            .. named.Scripts
                .Select(script => new DocumentNameRow(formKey, recordType, editorId, DocumentNameKind.Script, script.FieldPath, script.Name, null, true)),
        ];
    }

    internal static void AppendDocumentName(DuckDBAppender appender, DocumentNameRow r, string plugin, string origin)
    {
        var row = appender.CreateRow();
        row.AppendValue(r.FormKey);
        row.AppendValue(plugin);
        row.AppendValue(origin);
        row.AppendValue(r.RecordType);
        row.AppendValue(r.EditorId);
        row.AppendValue(r.Kind.ToString());
        row.AppendValue(r.FieldPath);
        row.AppendValue(r.Name);
        row.AppendValue(r.Refusal);
        row.AppendValue(r.Needed);
        row.EndRow();
    }

    // The rows a record's own links become: a child it carries inline holds its own. Shared by
    // ingest and the per-record working-tree rederivation.
    internal static List<FormReferenceRow> Rows(
        ContainerDocuments containers, Document root, RecordTableSchema schema,
        string sourceFormKey, string? sourceEditorId, string recordType) =>
        [.. containers.OwnReferences(recordType, FormReferences.Collect(root, schema.RecordColumns))
            .Select(r => new FormReferenceRow(sourceFormKey, r.TargetFormKey, r.FieldPath, recordType, sourceEditorId))];

    // Shared by ingest and the per-record working-tree rederivation so the two paths cannot append
    // different column orders into the same table.
    internal static void AppendFormReference(DuckDBAppender appender, FormReferenceRow r, string plugin, string origin)
    {
        var row = appender.CreateRow();
        row.AppendValue(r.SourceFormKey);
        row.AppendValue(plugin);
        row.AppendValue(origin);
        row.AppendValue(r.TargetFormKey);
        row.AppendValue(r.FieldPath);
        row.AppendValue(r.RecordType);
        row.AppendValue(r.EditorId);
        row.EndRow();
    }

    private void DeleteFormReferencesForPlugin(string plugin, string origin) =>
        DuckDbSql.Execute(_connection,
            "DELETE FROM mirror.form_references WHERE source_plugin = $1 AND source_origin = $2", plugin, origin);

    // ADR-0012. Every reindexed table goes through this.
    private void DeleteExistingForOrigin(string tableName, string plugin, string origin) =>
        DuckDbSql.Execute(_connection, $"DELETE FROM mirror.\"{tableName}\" WHERE plugin = $1 AND origin = $2", plugin, origin);

    internal static void AppendHoldingRow(DuckDBAppender appender, HoldingRow row, string plugin, string origin)
    {
        var r = appender.CreateRow();
        r.AppendValue(plugin);
        r.AppendValue(origin);
        r.AppendValue(row.Parent);
        r.AppendValue(row.Child);
        r.AppendValue(row.Slot);
        r.AppendValue(row.SlotIndex);
        r.EndRow();
    }

    internal static void AppendCellLocationRow(DuckDBAppender appender, CellLocationRow row, string plugin, string origin)
    {
        var r = appender.CreateRow();
        r.AppendValue(row.CellFormKey);
        r.AppendValue(plugin);
        r.AppendValue(origin);
        r.AppendValue(row.BlockX);
        r.AppendValue(row.BlockY);
        r.AppendValue(row.SubX);
        r.AppendValue(row.SubY);
        r.AppendValue(row.GridX);
        r.AppendValue(row.GridY);
        r.EndRow();
    }
}
