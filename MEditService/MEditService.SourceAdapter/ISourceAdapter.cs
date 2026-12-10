using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter;

/// <summary>What the record index reads of compiled plugins' source trees, and the writes the commands make to them. Each
/// answers the folder as it stands now: another tool can change it.</summary>
public interface ISourceAdapter
{
    bool SourceReads(RegisteredPlugin plugin);

    bool IsSourceMod(RegisteredPlugin plugin);

    /// <summary>True exactly when <paramref name="sourceFolder"/> is a source mod's: it holds the build file, and a
    /// repository of its own whose <c>main</c> exists, or none, in a repository whose index holds the build file.</summary>
    bool IsSourceMod(string sourceFolder);

    /// <summary>Whether the plugin has plugin source, read or not: its mod source's plugin source holds a folder for it, or
    /// cannot be listed to say it holds none (plugins.md, A row, Plugin).</summary>
    bool HasPluginSource(RegisteredPlugin plugin);

    /// <summary>Of <paramref name="places"/>, each whose plugin source holds <paramref name="pluginFileName"/> by the rule of
    /// <see cref="HasPluginSource"/>, compared without case, with or without its plugin file.</summary>
    IReadOnlyList<PluginSourceHeld> PlacesHoldingPluginSourceOf(IReadOnlyList<PluginPlace> places, string pluginFileName);

    /// <summary>The file name of each plugin whose folder the plugin source of <paramref name="modSource"/> holds, read or not;
    /// none for a folder that is no mod source. Why, when it cannot be listed.</summary>
    Answer<IReadOnlyList<string>, SourceFailure> PluginsWithPluginSourceIn(string modSource);

    /// <summary>The plugin source of <paramref name="modSource"/>: the folder <see cref="PluginsWithPluginSourceIn"/> lists, there or
    /// not.</summary>
    string PluginSourceIn(string modSource);

    /// <summary>Why the plugin's source does not read though its mod is a source mod: no folder, twin folders, or an unlistable plugin
    /// source. Null when it reads, and when its mod is not a source mod.</summary>
    SourceFailure? WhySourceDoesNotRead(RegisteredPlugin plugin);

    /// <summary>The plugin's folder in its mod source's plugin source, as the load order spells it, there or not; null when no
    /// mod source provides it.</summary>
    string? PluginSourceFolderOf(RegisteredPlugin plugin);

    /// <summary>The reads over the source folder of the mod providing <paramref name="plugin"/>, tree or not; null
    /// when no source mod provides it. One serves a batch, so what it learns of the tree is learned once.</summary>
    ISourceRepositoryReads? Over(RegisteredPlugin plugin, GameRelease release);

    /// <summary>The reads over <paramref name="plugin"/>'s source tree; null when it has none that reads.</summary>
    ISourceRepositoryReads? TreeOf(RegisteredPlugin plugin, GameRelease release);

    /// <summary>What the header document of <paramref name="plugin"/>'s tree says of it, as its binary's header would; why
    /// not, when the tree does not read or its header document does not.</summary>
    Answer<PluginContent, SourceFailure> HeaderOf(RegisteredPlugin plugin, GameRelease release);

    /// <summary>The repository over <paramref name="provider"/>'s source folder, source mod or not. It refuses a plugin
    /// another mod provides (ADR-0012): a repository knows only its folder.</summary>
    ISourceRepository OverFolder(PluginProvider.FromMod provider, GameRelease release);

    /// <summary>A session over <paramref name="provider"/>'s source folder, reading each of <paramref name="held"/>'s texts in
    /// place of the file at its absolute path.</summary>
    IWriteSession WriteSessionOver(PluginProvider.FromMod provider, GameRelease release, IReadOnlyList<DocumentChange> held);

    /// <summary>The plugins whose plugin source holds <paramref name="path"/>, or plugins it cannot name for a source mod's
    /// build file, repository, or plugin source no plugin's tree holds.</summary>
    PathAnswer Touching(LoadOrderSnapshot loadOrder, string path);

    /// <summary>Relays Mod Management's word that the disk changed to the record index: the plugins its paths touch and the
    /// files of each they name, which it reads again, or null, and it checks every plugin.</summary>
    void SignalChange(IReadOnlyCollection<PluginChange>? changes);

    /// <summary>Raised by each <see cref="SignalChange"/>, with its changes.</summary>
    event Action<IReadOnlyCollection<PluginChange>?>? ChangeSignalled;

    RecordOfFileAnswer RecordOfFile(LoadOrderSnapshot loadOrder, string path);

    /// <summary>The name of the file of a record's own document where no tree has renamed it.</summary>
    string FileNameOf(RecordIdentity identity, GameRelease release);

    /// <summary>A <c>.git</c> with no <c>main</c> that init did not mark as its own: someone else's, which init never
    /// writes to (ADR-0003).</summary>
    bool HoldsAnotherRepository(string sourceFolder);

    /// <summary>Why git cannot be run here, so no repository can be made or written; null when it can.</summary>
    SourceFailure? WhyGitCannotRun();

    /// <summary>The stamp of one document's text, as the UTF-8 the record index stores: every side hashes through here, so a
    /// file that is not valid UTF-8 stamps alike on disk and in the record index.</summary>
    string ContentStamp(string text);

    /// <summary>A source folder in the repository <paramref name="heldIn"/> names, and the mod folder's manifest: one commit,
    /// <c>Init &lt;mod&gt;</c>, of the source folder, and in the instance repository that manifest, then any repair.</summary>
    SourceFailure? Init(OwnWriteMark mark,
        string sourceFolder, byte[] buildFile, IReadOnlyList<(IReadOnlyList<TreeFile> Tree, PluginAddress Plugin)> plugins,
        IReadOnlyList<FileToCopy> assets, bool commit, (PluginAddress Plugin, TreeCommit Commit)? repair, RootFile? manifest, IReadOnlyList<string> ignored,
        SourceModIn heldIn, ModFolderManifest? modFolderManifest);

    /// <summary>The text of the file at <paramref name="path"/> in <paramref name="sourceFolder"/>: the unsaved document
    /// handed in its place, else the file's.</summary>
    string TextOf(string sourceFolder, string path);

    /// <summary>The text of the file at the absolute <paramref name="path"/>: the unsaved document handed in its place, else
    /// the file's.</summary>
    string TextAt(string path);

    /// <summary>Where <paramref name="sourceFolder"/> holds the file at its forward-slash <paramref name="path"/>.</summary>
    string FileIn(string sourceFolder, string path);

    /// <summary>The strings files and archives beside the plugin file at <paramref name="pluginPath"/>, each stamped.</summary>
    Answer<PluginStrings, SourceFailure> StringsBeside(string pluginPath, GameRelease release);

    /// <summary>What a build step reads of <paramref name="read"/>, each a file or a folder in <paramref name="sourceFolder"/>,
    /// as its working tree says now.</summary>
    Answer<SourceToBuild, SourceFailure> SourceToBuild(string sourceFolder, IReadOnlyList<string> read);

    /// <summary>The commit at HEAD of each of <paramref name="submodules"/>, in their order. git first checks out each empty
    /// folder at its pin, on its branch when that branch is at the pin; a failed or cancelled clone leaves its folder empty.</summary>
    IReadOnlyList<Answer<SubmoduleHead, SourceFailure>> CommitsAtHead(OwnWriteMark mark, IReadOnlyList<Submodule> submodules, CancellationToken cancel);

    /// <summary>The source folder <paramref name="sourceFolder"/> moving to <paramref name="movedTo"/>, then each of
    /// <paramref name="files"/> it holds, and its ignore list naming them; written nowhere. <see cref="SourceFailure.Taken"/>
    /// when a name moved to is.</summary>
    Answer<SourceChanges, SourceFailure> ChangesToMoveSourceFolder(string sourceFolder, string movedTo, IReadOnlyList<SourceMove> files);

    /// <summary>What git holds of the source folder <paramref name="sourceFolder"/> follows it to <paramref name="movedTo"/>:
    /// its index entries, staged as they were, and a submodule's work tree.</summary>
    SourceFailure? FollowSourceFolderMove(OwnWriteMark mark, string sourceFolder, string movedTo);
}

/// <summary>A place whose plugin source holds a plugin's, and why it cannot be listed when it cannot (Never silently wrong).</summary>
public sealed record PluginSourceHeld(string Place, string? WhyUnreadable);
