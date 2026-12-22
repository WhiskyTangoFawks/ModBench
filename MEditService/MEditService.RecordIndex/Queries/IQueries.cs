using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Queries;

/// <summary>The record index's face (ADR-0014): what the API asks of the read model. A write waits here for the read of its own
/// source writes; no read does.</summary>
public interface IQueries
{
    /// <summary>Every plugin, or only <paramref name="plugins"/> (ADR-0012): the same facts either way.</summary>
    Answer<IReadOnlyList<PluginResponse>, IndexRefused> GetPlugins(IReadOnlyCollection<PluginAddress>? plugins, CancellationToken cancel);

    /// <summary>The <see cref="PluginSourceListing"/> of the last reconcile.</summary>
    PluginSourceListing GetPluginSourceListing();
    // A null plugin browses every plugin.
    Answer<PagedResult<RecordSummary>, IndexRefused> GetRecords(
        IReadOnlyList<string>? types, PluginAddress? plugin, string? search, int limit, int offset, CancellationToken cancel);
    /// <summary>Of each of <paramref name="formKeys"/>, the plugin of its winning copy; with no active plugin holding it, each
    /// compiled plugin that does (ADR-0012). Keyed ignoring case, as the record index matches a FormKey.</summary>
    Answer<IReadOnlyDictionary<string, IReadOnlyList<PluginAddress>>, IndexRefused> GetRecordOwners(
        IReadOnlyCollection<string> formKeys, CancellationToken cancel);

    /// <summary>The same, for a write on load order <paramref name="version"/> that bakes them into a file.</summary>
    IOwnersForAWrite OwnersForAWrite(long version);

    /// <summary>Each of <paramref name="formKeys"/>, once for each spelling asked, with every active plugin that holds a copy of it.</summary>
    Answer<IReadOnlyList<RecordHolders>, IndexRefused> GetRecordHolders(
        IReadOnlyCollection<string> formKeys, CancellationToken cancel);

    Answer<CompareResult?, IndexRefused> GetCompare(string formKey, CopyText? text, CancellationToken cancel);

    Answer<CompareRecordsAnswer, IndexRefused> GetCompareRecords(IReadOnlyList<RecordCopy> copies, CancellationToken cancel);

    // Given a plugin, each stack holds that plugin and its masters; given none, the active load order. In a build, `active` is
    // its active plugins in load order, which take the load order's place (source.md, Build, story 23).
    Answer<IReadOnlyList<RecordCopyStates>, IndexRefused> GetCopyStates(
        IReadOnlyList<string> formKeys, PluginAddress? plugin, IReadOnlyList<PluginAddress>? active, CancellationToken cancel);

    Answer<IReadOnlyList<PluginRecordTypeCount>, IndexRefused> GetPluginRecordTypes(PluginAddress plugin, CancellationToken cancel);
    Answer<WorkingTreeStatesBeneath, IndexRefused> GetWorkingTreeStatesBeneath(PluginAddress plugin, CancellationToken cancel);
    Answer<IReadOnlyList<RecordTypeChoice>, IndexRefused> GetCreatableRecordTypes();
    Answer<IReadOnlyList<string>, IndexRefused> GetCreatablePluginExtensions();
    Answer<IReadOnlyList<IReadOnlyList<string>>, IndexRefused> GetCreatablePluginFlags(string name);
    /// <summary>Each place of the load order, by its origin, whose plugin source holds the plugin <paramref name="name"/> or cannot be
    /// listed to say, so a create there refuses.</summary>
    Answer<IReadOnlyList<PluginSourceHeld>, IndexRefused> GetPlacesHoldingPluginSource(string name);
    // Null when the plugin holds no such record.
    Answer<IReadOnlyList<RecordTypeChoice>?, IndexRefused> GetChildRecordTypes(
        PluginAddress plugin, string formKey, CancellationToken cancel);
    /// <summary>Of <paramref name="copies"/>, in the order asked, each that can hold a child record.</summary>
    Answer<IReadOnlyList<RecordAt>, IndexRefused> GetContainers(IReadOnlyCollection<RecordAt> copies, CancellationToken cancel);
    // `active`: as GetCopyStates.
    Answer<IReadOnlyList<ReferenceResult>, IndexRefused> GetReferencesInActiveOrCompiledPlugins(
        string targetFormKey, IReadOnlyList<PluginAddress>? active, CancellationToken cancel);
    Answer<PlacedReferences, IndexRefused> GetPlacedReferences(string targetFormKey, CancellationToken cancel);
    Answer<PlacedReferences, IndexRefused> GetPlacedPluginNameReferences(string name, CancellationToken cancel);
    Answer<PlacedReferences, IndexRefused> GetPlacedScriptReferences(string name, CancellationToken cancel);
    /// <summary>Each copy, in an active or compiled plugin, that names the file at <paramref name="dataPath"/> in the Data
    /// folder, as Mutagen places the path each asset link holds, placed at its document.</summary>
    Answer<PlacedReferences, IndexRefused> GetPlacedFileReferences(string dataPath, CancellationToken cancel);
    Answer<IReadOnlyList<CopyNaming>, IndexRefused> GetPluginNameReferences(string name, CancellationToken cancel);
    /// <summary>Each copy, in an active plugin with no plugin source, that copies or links the record <paramref name="plugin"/> holds.
    /// No source write of mEdit's changes such a copy.</summary>
    Answer<IReadOnlyList<RecordAt>, IndexRefused> GetCopiesWithNoPluginSourceNaming(PluginAddress plugin, string formKey, CancellationToken cancel);
    Answer<MemberReferences, IndexRefused> GetScriptReferences(string name, CancellationToken cancel);
    // Null when the plugin holds no such record; a source stop when its source tree cannot say.
    Answer<RenderedDocument?, IndexRefused> GetRenderedDocument(PluginAddress plugin, string formKey, CancellationToken cancel);
    // Null when the plugin holds no such record; a source stop when its source tree cannot say.
    Answer<CopyDocument?, IndexRefused> GetCopyDocument(PluginAddress plugin, string formKey, CancellationToken cancel);
    Answer<CopyDocument?, IndexRefused> GetCopyDocument(PluginAddress plugin, RecordIdentity identity, CancellationToken cancel);
    Answer<RecordOfFileAnswer, IndexRefused> GetRecordOfFile(string path);
    /// <summary>The names a document's text holds, and where each sits; with <paramref name="at"/>, those at that offset.
    /// Given the <paramref name="path"/> of a file no plugin's source holds, none.</summary>
    Answer<IReadOnlyList<DocumentName>, IndexRefused> GetPluginSourceNames(string? path, string text, int? at, CancellationToken cancel);

    Answer<IReadOnlyList<WorldspaceSummary>, IndexRefused> GetWorldspaces(PluginAddress plugin, CancellationToken cancel);
    Answer<WorldspaceBlocks, IndexRefused> GetWorldspaceBlocks(
        PluginAddress plugin, string worldspaceFormKey, CancellationToken cancel);
    Answer<CellChildRecords, IndexRefused> GetCellChildRecords(PluginAddress plugin, string cellFormKey, CancellationToken cancel);
    Answer<IReadOnlyList<InteriorCellBlock>, IndexRefused> GetInteriorCells(PluginAddress plugin, CancellationToken cancel);
    Answer<IReadOnlyList<ContainerChildSummary>, IndexRefused> GetContainerChildren(
        PluginAddress plugin, string parentFormKey, CancellationToken cancel);

    Answer<IReadOnlyList<LoadOrderDiagnosis>, IndexRefused> GetLoadOrderDiagnoses(CancellationToken cancel);
    Answer<PluginDependants, IndexRefused> GetDependants(PluginAddress plugin, CancellationToken cancel);
    /// <summary>Each of <paramref name="plugins"/>, as asked and in the order asked, with whether the record index holds it as on disk.</summary>
    Answer<IReadOnlyList<PluginIndexedState>, IndexRefused> GetPluginsIndexedAsOnDisk(IReadOnlyCollection<PluginAddress> plugins);
    Answer<IReadOnlyList<IndexOfPlugin>, IndexRefused> GetPluginsIndexing();
    Answer<IReadOnlyList<PluginProblems>, IndexRefused> GetProblems(PluginAddress? plugin, RecordsAsked? asked, CancellationToken cancel);
    Answer<IReadOnlyList<PluginFilePaths>, IndexRefused> GetFilePaths(PluginAddress? plugin, RecordsAsked? asked, CancellationToken cancel);

    /// <summary>Null once the record index holds each plugin <paramref name="written"/> names, or once a check of the disk has
    /// read it when null; otherwise why not (ADR-0029).</summary>
    Task<string?> Hold(IReadOnlyList<HandedPlugin>? written, CancellationToken cancel);

    /// <summary>A write about to touch <paramref name="plugins"/>, all when null (ADR-0029). Until disposed, their changes wait,
    /// checks pass them by, reads commit nothing, and a copy whose file is gone is written away.</summary>
    IDisposable Writing(IReadOnlyCollection<PluginAddress>? plugins);

    // Answered in every state, "no load order yet" included (ADR-0013).
    LoadOrderStatus GetStatus();
    long GetSequence();
    Task<SequenceAwaitResponse> AwaitSequence(long atLeast, TimeSpan timeout);

    Answer<RecordFilter?, IndexRefused> GetFilter(CancellationToken cancel);
    // Null when the filter was not cleared.
    FilterCleared? GetFilterCleared();
    // Why the SQL cannot be a filter, or no load order to hold it; null once it is in force.
    IndexRefused? SetFilter(string sql, string source);
    void ClearFilter();
    // The rows of one SELECT over the views of every plugin the record index holds, read as they are taken; the filter in force does not narrow them. The caller disposes them.
    // `active`: as GetCopyStates.
    Answer<SelectedRows, IndexRefused> SelectRows(string sql, IReadOnlyList<PluginAddress>? active, CancellationToken cancel);
    // One object per name, in order; refused whole when any name means nothing or more than one thing.
    // `active`: as GetCopyStates; a build's plugins are the only ones a name can mean.
    Answer<IReadOnlyList<NamedObject>, IndexRefused> ResolveNames(
        IReadOnlyList<NameQuery> names, IReadOnlyList<PluginAddress>? active, CancellationToken cancel);
    StoreRebuildRefused? RebuildStore(GameRelease gameRelease, string instanceRoot);
}

/// <summary>A write's asks of who wins: each answers from the winners its first answered from, or is refused once they move or
/// the record index is not Ready on the write's load order.</summary>
public interface IOwnersForAWrite
{
    /// <summary>As <see cref="IQueries.GetRecordOwners"/>.</summary>
    Answer<IReadOnlyDictionary<string, IReadOnlyList<PluginAddress>>, IndexRefused> Ask(IReadOnlyCollection<string> formKeys, CancellationToken cancel);
}
