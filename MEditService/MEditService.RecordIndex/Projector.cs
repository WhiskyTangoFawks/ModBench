using System.Collections.Concurrent;
using System.Diagnostics;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using Microsoft.Extensions.Logging;

namespace MEditService.RecordIndex;

/// <summary>Reads a system of record (a compiled plugin's source tree, or its binary's hash) and writes
/// what differs into the Store.</summary>
internal sealed class Projector(
    Store.Store index, Func<PluginAddress, PluginMetadata?> held, ISourceAdapter source, ILogger logger)
{
    /// <summary>The truth <paramref name="plugin"/> is derived from, as its folder answers now.</summary>
    internal DerivedFrom TruthOf(RegisteredPlugin plugin)
    {
        if (source.SourceReads(plugin)) return DerivedFrom.SourceTree;
        return source.HasPluginSource(plugin) ? DerivedFrom.BinaryForUnreadableSource : DerivedFrom.Binary;
    }

    private ISourceRepositoryReads Over(RegisteredPlugin plugin) =>
        source.Over(plugin, index.Release)
        ?? throw new InvalidOperationException($"'{plugin.Name}' from '{plugin.Origin}' reads a source tree, so a mod provides it.");

    /// <summary>Indexes the whole tree as the plugin, and answers what stopped the tree: "quietly served
    /// the binary instead" is a silent lie. The plugin's binary path only stamps the rows.</summary>
    internal SourceFailure? Ingest(PluginMetadata plugin, CancellationToken cancel = default)
    {
        cancel.ThrowIfCancellationRequested();
        _matched.TryRemove(plugin.Key, out _);

        // Over rather than Open: the documents read the same either way, and a repository verb over an
        // folder that is no source mod answers empty instead of throwing.
        var repository = Over(plugin.Registered);

        var timer = Stopwatch.StartNew();
        var indexMs = 0L;
        if (!repository.ReadPluginSource(plugin.Key, documents =>
            {
                index.IndexTree(documents, plugin, plugin.Path, cancel);
                indexMs = timer.ElapsedMilliseconds;
            }).Holds(out var changes, out var stopped))
        {
            return stopped;
        }
        LearnedFrom(plugin.Key, changes);
        if (logger.IsEnabled(LogLevel.Debug))
        {
            logger.LogDebug(
                "Ingested {Plugin} from source: index {IndexMs} ms, working tree states {StatesMs} ms",
                plugin.Name, indexMs, timer.ElapsedMilliseconds - indexMs);
        }
        return null;
    }

    /// <summary>Sets each of <paramref name="plugin"/>'s rows to how the Source repository says its
    /// record stands against the last commit (ADR-0007). Returns the keys that moved, for the caller
    /// to announce.</summary>
    internal Answer<IReadOnlyList<string>, SourceFailure> LearnWorkingTreeStates(RegisteredPlugin plugin) =>
        Over(plugin).ChangedSinceLastCommit(plugin.Key).Then(changes => SourceAnswer.Of(LearnedFrom(plugin.Key, changes)));

    private IReadOnlyList<string> LearnedFrom(PluginAddress key, IReadOnlyDictionary<string, RecordChange> changes)
    {
        var learned = Spelled(changes.Select(change => KeyValuePair.Create(change.Key, StateOf(change.Value))));
        var differing = KeysDiffering(index.HeldWorkingTreeStates(key), learned).ToList();
        if (differing.Count == 0) return [];

        // A key git names with no row is a document saved since the stamps were read: a later check holds its row and names it.
        var stored = index.EffectiveContentHashes(key);
        var moved = differing
            .Where(stored.ContainsKey)
            .Select(formKey => (FormKey: formKey, State: learned.GetValueOrDefault(formKey)))
            .ToList();
        if (moved.Count == 0) return [];

        index.SetWorkingTreeStates(key, moved);
        return [.. moved.Select(m => m.FormKey)];
    }

    private static WorkingTreeState StateOf(RecordChange change) =>
        change == RecordChange.Added ? WorkingTreeState.Added : WorkingTreeState.Modified;

    /// <summary>Re-derives the rows <paramref name="files"/> of the plugin's tree hold, reading nothing else of it (ADR-0001),
    /// a <paramref name="written"/> document in place of its file. False when the files do not read alone.</summary>
    internal bool ReadFiles(RegisteredPlugin plugin, IReadOnlyList<string> files, IReadOnlyList<WrittenDocument> written) => index.Commit(projection =>
    {
        var key = plugin.Key;
        if (index.DerivationOf(key) != DerivedFrom.SourceTree || TruthOf(plugin) != DerivedFrom.SourceTree) return false;
        var repository = Over(plugin);
        if (!repository.ReadFiles(key, files, written).Holds(out var read, out _) || read is null) return false;
        if (AsRead(key, read)) return true;
        if (!repository.ChangedSinceLastCommitIn(key, files, written).Holds(out var changedIn, out _)) return false;
        var changes = Spelled(changedIn);

        _matched.TryRemove(key, out _);
        // A record whose row says the last commit holds it, which no named file held there, came from a file no change named.
        var addedHere = changes.Where(change => change.Value == RecordChange.Added).Select(change => change.Key).ToList();
        IReadOnlyDictionary<string, RecordChange>? everyChange = null;
        if (index.WorkingTreeStatesOf(key, addedHere).Values.Any(state => state != WorkingTreeState.Added)
            && !repository.ChangedSinceLastCommit(key).Holds(out everyChange, out _)) return false;

        // What it commits is what it read, all of it before an own write began, or nothing.
        if (index.Overtaken()) return false;
        using var asRead = index.Unguarded();
        var touched = index.ProjectDocuments(key, read.Documents, read.Gone);
        var moved = everyChange is null ? SetWorkingTreeStates(key, touched, changes) : LearnedFrom(key, everyChange);
        projection.NameRows(key, [.. touched.Union(moved, StringComparer.Ordinal)]);
        return true;
    });

    // ADR-0003: the content decides, never who wrote it, so the watcher's echo of a write already read costs a read of its files.
    private bool AsRead(PluginAddress key, FilesRead read)
    {
        if (read.Gone.Count > 0) return false;
        var stored = index.StoredRows(key, [.. read.Documents.Select(document => document.FormKey)]);
        return read.Documents.All(document => stored.TryGetValue(document.FormKey, out var row)
            && string.Equals(row.ContentHash, source.ContentStamp(document.Text), StringComparison.Ordinal));
    }

    private List<string> SetWorkingTreeStates(PluginAddress key, IReadOnlyCollection<string> formKeys, Dictionary<string, RecordChange> changes)
    {
        List<(string FormKey, WorkingTreeState State)> moved = [.. index.WorkingTreeStatesOf(key, formKeys)
            .Select(held => (FormKey: held.Key, Held: held.Value, Now: changes.TryGetValue(held.Key, out var change) ? StateOf(change) : WorkingTreeState.None))
            .Where(row => row.Held != row.Now)
            .Select(row => (row.FormKey, row.Now))];
        if (moved.Count > 0) index.SetWorkingTreeStates(key, moved);
        return [.. moved.Select(row => row.FormKey)];
    }

    // The source's keys as the rows spell them.
    private Dictionary<string, T> Spelled<T>(IEnumerable<KeyValuePair<string, T>> bySourceKey)
    {
        var spellings = index.Spellings;
        var byKey = new Dictionary<string, T>(StringComparer.Ordinal);
        foreach (var (key, value) in bySourceKey) byKey[spellings.FormKey(key)] = value;
        return byKey;
    }

    // A key absent from one side reads as that value's default: a clean row, or no row.
    internal static IEnumerable<string> KeysDiffering<T>(
        IReadOnlyDictionary<string, T> before, IReadOnlyDictionary<string, T> after) =>
        before.Keys.Union(after.Keys, StringComparer.Ordinal)
            .Where(formKey => !EqualityComparer<T>.Default.Equals(
                before.GetValueOrDefault(formKey), after.GetValueOrDefault(formKey)));

    /// <summary>Re-derives <paramref name="formKeys"/>' rows from the Source repository, the whole plugin for a key the
    /// record index does not hold, and takes out <paramref name="documentsGone"/>' rows without looking them up. Answers
    /// what stopped the tree.</summary>
    internal SourceFailure? RefreshByKeys(RegisteredPlugin plugin, IReadOnlyList<string> formKeys, IReadOnlyList<string> documentsGone) => index.Commit(projection =>
    {
        var key = plugin.Key;
        _matched.TryRemove(key, out _);

        // The tree is what these rows are re-derived from, so it is what the plugin is derived from
        // (ADR-0007), bytes moved or not: a plugin made compiled after indexing arrives here
        // still stamped from its binary.
        if (source.SourceReads(plugin))
            index.RestampDerivation(key, DerivedFrom.SourceTree);

        // A key the record index does not hold is a record the tree has gained or got back, and no document
        // says where the tree puts it: a new exterior cell's block is a directory, not a field.
        var stored = index.StoredRows(key, formKeys);
        if (formKeys.Any(formKey => !stored.ContainsKey(formKey)))
            return RederiveWholePluginFromSource(projection, plugin, formKeys);

        // One repository for the batch, so its listing memo and embedded-owner map are built once
        // rather than once per key.
        var repository = Over(plugin);
        var deltas = new List<(string FormKey, string? Body)>();
        foreach (var formKey in formKeys)
        {
            if (!ChangedDocument(repository, key, formKey, stored[formKey]).Holds(out var changed, out var stopped)) return stopped;
            if (changed is { } delta) deltas.Add(delta);
        }
        var touched = index.ProjectDocuments(
            key,
            [.. deltas.Select(delta => delta.Body is { } body ? new PluginDocument(stored[delta.FormKey].RecordType, delta.FormKey, body) : null).OfType<PluginDocument>()],
            [.. documentsGone, .. deltas.Where(delta => delta.Body is null).Select(delta => delta.FormKey)]);
        if (!LearnWorkingTreeStates(plugin).Holds(out var moved, out var unlearned)) return unlearned;
        touched.AddRange(moved);

        // Embedded children are named, since a record panel open on a placed ref inside a refreshed
        // cell has no other signal.
        if (touched.Count > 0) projection.NameRows(key, [.. touched.Distinct(StringComparer.Ordinal)]);
        return null;
    });

    // The document to project for one key, or none when the tree holds the bytes the rows came from.
    private Answer<(string FormKey, string? Body)?, SourceFailure> ChangedDocument(
        ISourceRepositoryReads repository, PluginAddress key, string formKey,
        (string RecordType, string? EditorId, string ContentHash) effective)
    {
        var identity = new RecordIdentity(formKey, effective.RecordType, effective.EditorId);
        if (!repository.RecordOf(key, identity).Holds(out var workingTree, out var stopped)) return stopped;
        var workingTreeText = workingTree?.Body;

        // Never exclusive owners of the file: it can be caught mid-save, or hand-edited into
        // something that is not a document. Rows stay as they stand until it reads as one again, and
        // the caller says why.
        if (workingTreeText != null && repository.WhyUnreadable(key, identity, workingTreeText) is { } unreadable) return unreadable;

        return workingTreeText != null
               && string.Equals(source.ContentStamp(workingTreeText), effective.ContentHash, StringComparison.Ordinal)
            ? SourceAnswer.Of<(string FormKey, string? Body)?>(null)
            : SourceAnswer.Of<(string FormKey, string? Body)?>((formKey, workingTreeText));
    }

    // The whole tree, read as one mod: where a record sits is a fact about the tree, not about one
    // document. Idempotent by construction, being the ingest init and a re-index run.
    private SourceFailure? RederiveWholePluginFromSource(
        Store.Store.Projection projection, RegisteredPlugin registered, IReadOnlyList<string> formKeys)
    {
        var key = registered.Key;
        // Nothing to re-derive from: the tree went away between the signal and this line, or the
        // rows came from its binary and a source key is not its to answer for.
        if (!source.SourceReads(registered)) return null;
        if (held(key) is not { } plugin)
        {
            logger.LogWarning(
                "Not re-deriving {Plugin} ({Origin}) from its source tree: it is not held", key.Name, key.Origin);
            return null;
        }

        var before = index.EffectiveContentHashes(key);
        var statesBefore = index.HeldWorkingTreeStates(key);
        if (Ingest(plugin) is { } stopped) return stopped;
        var after = index.EffectiveContentHashes(key);
        var statesAfter = index.HeldWorkingTreeStates(key);

        // The keys asked about, and every row the tree read again moved, gone
        // or gained.
        var moved = KeysDiffering(before, after).Union(KeysDiffering(statesBefore, statesAfter), StringComparer.Ordinal);
        projection.OweWinnerSweep(KeysDiffering(before, after));
        projection.NameExistence(before.Keys.Except(after.Keys).Concat(after.Keys.Except(before.Keys)));
        projection.NameRows(key, [.. formKeys.Union(moved, StringComparer.Ordinal)]);
        return null;
    }


    /// <summary>Compares <paramref name="plugin"/>'s rows against the system of record they
    /// came from, the tree <paramref name="state"/> stamps or else the binary, and refreshes what
    /// differs.</summary>
    internal ValidationReport Validate(RegisteredPlugin plugin, ReadState state, Store.IndexedStamps indexed) =>
        state switch
        {
            // Rows from the tree stand over unsaved text that stops it; the read state says why.
            { Stamps.StoppedOnlyByUnsavedText: true } when indexed.DerivationOf(plugin.Key) == DerivedFrom.SourceTree =>
                ValidationReport.Clean,
            // The re-derivation is what diagnoses the tree on the plugin, as a first ingest would.
            { Stamps: { } stamps } when stamps.Claimed.Count > 0 || stamps.Unreadable.Count > 0 =>
                new ValidationReport(
                    [], NeedsRebuild: true,
                    [.. stamps.Unreadable.Select(file => file.Message), .. stamps.Claimed.Select(claim => claim.Message)]),
            { Stamps: { } stamps } => ValidateAgainstTree(plugin, stamps, indexed),
            _ => ValidateAgainstBinary(plugin, indexed),
        };

    // ADR-0003, asked of one plugin. A binary has no smaller unit, so a mismatch is a
    // rebuild the caller owns.
    private ValidationReport ValidateAgainstBinary(RegisteredPlugin plugin, Store.IndexedStamps indexed)
    {
        // Nothing vouches for these rows (an in-memory mod, or a compiled plugin whose folder went
        // away), so there is nothing to compare them against.
        if (indexed.FileOf(plugin.Key) is not { } claim) return ValidationReport.Clean;

        // Rows stamped from another truth came from a repository or tree that went away outside
        // Modbench (ADR-0007), or arrived, which the caller re-derives.
        if (indexed.DerivationOf(plugin.Key) != TruthOf(plugin))
            return new ValidationReport([], NeedsRebuild: true, []);

        // A file gone hashes as none, so the caller reads the plugin whole from where it is now.
        return index.FileContentHash(claim.FilePath) == claim.ContentHash
            ? ValidationReport.Clean
            : new ValidationReport([], NeedsRebuild: true, []);
    }

    // A commit moves what git status says and touches no document, so the repository stamp counts beside the documents'.
    private readonly ConcurrentDictionary<PluginAddress, (RecordStamps Documents, FilesStamp Repository)> _matched = new(PluginAddress.Comparer);

    /// <summary>Whether the plugin's tree last matched its rows, so a validation with its stamps unchanged reads no row.</summary>
    internal bool Matched(PluginAddress key) => _matched.ContainsKey(key);

    // A plugin's rows against the source documents they came from, by content stamp (ADR-0003).
    private ValidationReport ValidateAgainstTree(RegisteredPlugin plugin, RecordStamps stamps, Store.IndexedStamps indexed)
    {
        var repository = Over(plugin).RepositoryStamp();
        if (repository.Vouches && indexed.DerivationOf(plugin.Key) == DerivedFrom.SourceTree
            && _matched.TryGetValue(plugin.Key, out var last) && last.Documents.Equals(stamps) && last.Repository.Equals(repository))
        {
            index.ReclaimTreeBinary(plugin.Key, plugin.Path, indexed.FileOf(plugin.Key)?.ContentHash);
            return ValidationReport.Clean;
        }
        return Reconcile(plugin, stamps, repository, indexed.DocumentStampsOf(plugin.Key) ?? index.HeldDocumentStamps([plugin.Key])[plugin.Key]);
    }

    // An embedded child's system of record is its owner's document, so a matching document vouches
    // for every row derived from it.
    private ValidationReport Reconcile(
        RegisteredPlugin plugin, RecordStamps stamps, FilesStamp repository, Dictionary<string, string> heldStamps)
    {
        var onDisk = Spelled(stamps.ByFormKey);
        var key = plugin.Key;
        // A document the record index never saw moves which records the plugin has, which only a rebuild
        // expresses; the report names the records gained.
        var gained = onDisk.Keys.Except(heldStamps.Keys, StringComparer.Ordinal).ToList();
        if (gained.Count > 0) return new ValidationReport(gained, NeedsRebuild: true, []);

        // The tree files the records the rows hold, so from here the plugin loads from it (ADR-0007).
        index.RestampDerivation(key, DerivedFrom.SourceTree);

        var drifted = onDisk
            .Where(d => heldStamps.TryGetValue(d.Key, out var stamp) && !string.Equals(d.Value, stamp, StringComparison.Ordinal))
            .Select(d => d.Key)
            .ToList();
        if (drifted.Count > 0 && logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation(
                "Validate found {Count} source document(s) of {Plugin} ({Origin}) disagreeing with the record index; refreshing",
                drifted.Count, key.Name, key.Origin);
        }

        // A held record with no document here is taken out by the refresh, so the rows-changed it
        // publishes names it. A refresh learns the working tree states itself.
        List<string> deleted = [.. heldStamps.Keys.Except(onDisk.Keys, StringComparer.Ordinal)];
        var stale = deleted.Count + drifted.Count;
        var stopped = stale > 0
            ? RefreshByKeys(plugin, drifted, deleted)
            : index.Commit(projection =>
            {
                if (!LearnWorkingTreeStates(plugin).Holds(out var moved, out var unlearned)) return unlearned;
                if (moved.Count > 0) projection.NameRows(key, moved);
                return null;
            });

        // A tree that stopped the refresh is read whole, which reads the binary in its place and says why.
        if (stopped is not null) return new ValidationReport([], NeedsRebuild: true, [stopped.Reason]);
        index.ReclaimTreeBinary(key, plugin.Path, index.IndexedFile(key)?.ContentHash);
        if (stale == 0 && repository.Vouches) _matched[key] = (stamps, repository);
        return ValidationReport.Clean;
    }
}
