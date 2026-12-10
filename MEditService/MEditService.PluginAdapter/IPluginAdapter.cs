using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter.Repair;
using MEditService.RepositoriesLib;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;

namespace MEditService.PluginAdapter;

/// <summary>Bytes to documents and facts and back (ADR-0005). The game release, or the load order
/// that carries it, is a parameter of every verb, and a read or write Mutagen cannot make answers its
/// failure (ADR-0019).</summary>
public interface IPluginAdapter
{
    /// <summary>The plugin as the documents its source tree would hold (ADR-0007), owning the open until
    /// disposed.</summary>
    Answer<IPluginDocuments, PluginFailure> OpenDocuments(
        ModPath modPath,
        LoadOrderSnapshot loadOrder,
        IReadOnlyDictionary<string, RecordTableSchema> schemas,
        PluginStrings strings,
        IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles);

    /// <summary>The same plugin for a caller asking about a handful of records by key rather than
    /// streaming all of them. Owns the open until the result is disposed.</summary>
    Answer<IPluginRecords, PluginFailure> OpenRecordLookup(
        RegisteredPlugin plugin,
        LoadOrderSnapshot loadOrder,
        IReadOnlyDictionary<string, RecordTableSchema> schemas,
        IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles);

    bool Exists(string pluginPath);

    /// <summary>The name of the file in <paramref name="pluginPath"/>'s folder spelled as its name without case, as the game
    /// reads a plugin's name; null when there is none.</summary>
    string? HeldAt(string pluginPath);

    /// <summary>Each file a <see cref="PreparedPluginSave.CommitSettingAside"/> set aside in <paramref name="folder"/> that is there
    /// still, by its forward-slash path in it.</summary>
    IReadOnlyList<string> SetAsideIn(string folder);

    /// <summary>The plugins whose file, or strings named for them, is at <paramref name="path"/>, or plugins it cannot name
    /// for another archive or strings file the game loads.</summary>
    PathAnswer Touching(LoadOrderSnapshot loadOrder, string path);

    /// <summary>Those of <paramref name="paths"/>, forward-slash and relative to the plugin's folder, that compile writes
    /// for <paramref name="plugin"/>: the plugin itself and, when it is localized, its strings.</summary>
    IReadOnlyList<string> WrittenByCompile(RegisteredPlugin plugin, IReadOnlyList<string> paths, GameRelease gameRelease);

    /// <summary>The content hash of the plugin file, kept by its stamp (ADR-0003). Null when the
    /// file cannot be read: no evidence either way, so each caller decides.</summary>
    string? HashOf(string pluginPath);

    /// <summary>The plugin file's size and date modified (ADR-0003). Null when the file system cannot answer, or the
    /// file changed too recently for a later write to move them.</summary>
    string? StampOf(string pluginPath);

    /// <summary>Forgets what is kept of every plugin file but <paramref name="pluginPaths"/>: its hash, and its record facts.</summary>
    void KeepStateOf(IReadOnlySet<string> pluginPaths);

    /// <summary>The hash and malformed-record diagnoses from one fresh read of the file.</summary>
    Answer<FileClaim, PluginFailure> ClaimOf(string pluginPath, GameRelease gameRelease);

    /// <summary>Writes the plugin file in place with each flag set or cleared, every other byte as it was; answers the hash
    /// written. Every name is a load flag of the game.</summary>
    Answer<string, PluginFailure> SetLoadFlags(OwnWriteMark mark, string pluginPath, IReadOnlyDictionary<string, bool> flags, GameRelease gameRelease);

    /// <summary>The malformed-record diagnoses from one fresh read of the file, each with the change that
    /// repairs it, or none.</summary>
    Answer<IReadOnlyList<RepairPreview>, PluginFailure> RepairsOf(string pluginPath, GameRelease gameRelease);

    /// <summary>The plugin with the repair of each malformation it holds written to <paramref name="destination"/>.
    /// Refused, naming every malformation no repair answers. The answer holds what the one read of the
    /// plugin repaired.</summary>
    Answer<RepairedPlugin, PluginFailure> WriteRepaired(string pluginPath, ScratchPlugin destination, GameRelease gameRelease);

    /// <summary>Refused unless the plugin <paramref name="written"/> wrote holds every record of the plugin it was made
    /// from, and differs from it only by the repairs of its malformations.</summary>
    Answer<RepairedPlugin, PluginFailure> VerifyRepaired(RepairedPlugin written, GameRelease gameRelease);

    /// <summary><paramref name="repaired"/>, the source of the plugin <paramref name="written"/> wrote, with each record
    /// its repair rewrote a placeholder naming that record's diagnoses.</summary>
    Answer<IReadOnlyList<TreeFile>, PluginFailure> BaselineOf(
        RegisteredPlugin plugin, RepairedPlugin written, IReadOnlyList<TreeFile> repaired, LoadOrderSnapshot loadOrder);

    /// <summary>The loose strings files and archives a read of the localized plugin under <paramref name="loadOrder"/>
    /// takes its strings from.</summary>
    Answer<IReadOnlyList<string>, PluginFailure> StringsPlacesOf(ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings);

    /// <summary>What a plugin's own binary says about itself, which is what the Index holds for it. Read
    /// from its header, never by a walk of its records.</summary>
    Answer<PluginContent, PluginFailure> ReadContent(
        ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles);

    /// <summary>Every record the plugin holds, counted by a walk of the whole file. <c>Unreachable</c>
    /// stopped the walk, and the count is of the records it reached.</summary>
    Answer<(int Count, PluginFailure? Unreachable), PluginFailure> CountRecords(
        ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles);

    /// <summary>What each of <paramref name="formKeys"/> names in the files the game loads (ADR-0013), or in every
    /// plugin when it does not load <paramref name="compiled"/>, beside the unreadable files (ADR-0005).</summary>
    LinkAnswers LinkTargets(
        LoadOrderSnapshot loadOrder,
        RegisteredPlugin compiled,
        IReadOnlyCollection<string> formKeys);

    /// <summary>One source tree compiled to the mod it describes, which the tree holds so the caller
    /// does not (ADR-0005).</summary>
    Task<Answer<CompiledTree, PluginFailure>> ReadTreeAsync(
        IReadOnlyList<TreeFile> files,
        LoadOrderSnapshot loadOrder,
        CancellationToken cancel = default);

    /// <summary>The tree in <paramref name="files"/> compiled to <paramref name="destination"/>,
    /// its masters in <paramref name="masterOrder"/> (ADR-0008). Answers the path it wrote.</summary>
    Task<Answer<string, PluginFailure>> WriteFromTreeAsync(
        IReadOnlyList<TreeFile> files, ScratchPlugin destination, IReadOnlyList<string> masterOrder, LoadOrderSnapshot loadOrder,
        CancellationToken cancel = default);

    /// <summary>A plugin's binary read as the source tree it would commit.</summary>
    Task<Answer<PluginSource, PluginFailure>> ReadSourceOfAsync(
        RegisteredPlugin plugin, LoadOrderSnapshot loadOrder, CancellationToken cancel = default);

    /// <summary>How the proof's text (ADR-0006), else the plugin at <paramref name="recompiledPath"/>, differs from the
    /// named one as the codec models them; null when both are model-identical. Both plugins are reparsed.</summary>
    Answer<PluginDivergence?, PluginFailure> DivergenceFrom(
        string pluginFileName, string pluginFilePath, string recompiledPath, LoadOrderSnapshot loadOrder, PluginStrings strings);

    /// <summary>How the file at <paramref name="recompiledPath"/> differs at the byte level from the one
    /// at <paramref name="originalPath"/>.</summary>
    Task<Answer<PluginByteComparison, PluginFailure>> CompareBytesAsync(
        string originalPath, string recompiledPath, LoadOrderSnapshot loadOrder, CancellationToken cancel = default);

    /// <summary>A new plugin with no records and no masters, its header flagged as <paramref name="flags"/> say. Written whole
    /// or not at all, into no folder it made, over no file of its name in any case.</summary>
    Task<Answer<EmptyPluginCreated, PluginFailure>> CreateAndWriteAsync(OwnWriteMark mark,
        ModKey modKey, string folder, GameRelease gameRelease, IReadOnlyCollection<HeaderFlag> flags);

    /// <summary>The whole-mod door's tree of a plugin with no records, its header flagged as <paramref name="flags"/> say.</summary>
    IReadOnlyList<TreeFile> EmptyTree(ModKey modKey, GameRelease gameRelease, IReadOnlyCollection<HeaderFlag> flags);

    /// <summary>Where <see cref="CreateAndWriteAsync"/> puts the plugin.</summary>
    string PathOfEmpty(ModKey modKey, string folder);

    /// <summary>Deletes the plugin <see cref="CreateAndWriteAsync"/> wrote, only while it still holds the
    /// bytes that call wrote, as <paramref name="written"/> hashes them (ADR-0003): a file another program changed is left as it is.</summary>
    Answer<EmptyPluginTakeBack, PluginFailure> TakeBackEmpty(OwnWriteMark mark, ModKey modKey, string folder, string written);
}

/// <summary>What <see cref="IPluginAdapter.TakeBackEmpty"/> did.</summary>
public enum EmptyPluginTakeBack
{
    TakenBack,
    Gone,

    /// <summary>The file holds other bytes than the create wrote, or this adapter did not write it, so it stayed.</summary>
    Changed,
}

/// <summary>What <see cref="IPluginAdapter.CreateAndWriteAsync"/> found at the path before it wrote
/// anything, or that it wrote.</summary>
public enum EmptyPluginWrite
{
    Written,
    FolderGone,
    FileExists,
}

public enum UnverifiedReason
{
    AbsentFromRewrite,
    NotComparable,
}

/// <summary>A record whose rewrite the comparison could not prove intact.</summary>
public readonly record struct UnverifiedRecord(UnverifiedReason Reason, string RecordType, FormKey FormKey);

/// <summary>Whether two plugin files hold the same bytes, and if not, what the rewrite empties, drops, lacks or left unread.</summary>
public sealed record PluginByteComparison(
    bool Identical, PluginBinaryWalk.SubrecordLoss? Loss = null, IReadOnlyList<RepairPreview>? LossCauses = null, IReadOnlyList<RepairPreview>? DeletedRecordCauses = null,
    UnverifiedRecord? Unverified = null);

/// <summary>The first record that differs after a round trip, with each malformation of that record.</summary>
public sealed record PluginDivergence(string Description, IReadOnlyList<RepairPreview>? Causes);

/// <summary>What <see cref="IPluginAdapter.CreateAndWriteAsync"/> did: for a plugin it wrote, the hash of those bytes, which
/// the take-back is later handed; for a file at its path, that file's name.</summary>
public readonly record struct EmptyPluginCreated(EmptyPluginWrite Outcome, string Written = "", string Held = "")
{
    public static implicit operator EmptyPluginCreated(EmptyPluginWrite outcome) => new(outcome);
}
