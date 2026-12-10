using System.Text;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter;

/// <summary>Reads each tree with <paramref name="unsaved"/>'s documents in place of their files, and settles a file's
/// stamp by <paramref name="time"/>.</summary>
public sealed class GitSourceAdapter(UnsavedDocuments unsaved, TimeProvider time) : ISourceAdapter
{
    private readonly SourceTreeMemory _memory = new(time);

    public bool SourceReads(RegisteredPlugin plugin) => SourceRepository.SourceReads(plugin);

    public bool IsSourceMod(RegisteredPlugin plugin) => SourceRepository.IsSourceMod(plugin);

    public bool IsSourceMod(string sourceFolder) => SourceRepository.IsSourceMod(sourceFolder);

    public bool HasPluginSource(RegisteredPlugin plugin) => SourceRepository.HasPluginSource(plugin);

    public IReadOnlyList<PluginSourceHeld> PlacesHoldingPluginSourceOf(IReadOnlyList<PluginPlace> places, string pluginFileName) =>
        [.. places.Select(place => SourceRepository.PluginSourceIn(place, pluginFileName)).OfType<PluginSourceHeld>()];

    public Answer<IReadOnlyList<string>, SourceFailure> PluginsWithPluginSourceIn(string modSource) =>
        SourceFailure.Answer(() => SourceRepository.IsSourceMod(modSource) ? SourceRepositoryLayout.PluginsIn(modSource) : []);

    public string PluginSourceIn(string modSource) => SourceRepositoryLayout.PluginSourceIn(modSource);

    public SourceFailure? WhySourceDoesNotRead(RegisteredPlugin plugin) => SourceRepository.WhySourceDoesNotRead(plugin);

    public string? PluginSourceFolderOf(RegisteredPlugin plugin) =>
        plugin.Provider is PluginProvider.FromMod { SourceFolder: { } sourceFolder } ? SourceRepositoryLayout.RootIn(sourceFolder, plugin.Name) : null;

    public ISourceRepositoryReads? Over(RegisteredPlugin plugin, GameRelease release) =>
        plugin.Provider is PluginProvider.FromMod { SourceFolder: not null } mod ? SourceRepository.Over(mod, release, _memory).Over(Files()) : null;

    public ISourceRepositoryReads? TreeOf(RegisteredPlugin plugin, GameRelease release) =>
        SourceReads(plugin) ? Over(plugin, release) : null;

    public Answer<PluginContent, SourceFailure> HeaderOf(RegisteredPlugin plugin, GameRelease release) =>
        TreeOf(plugin, release) is { } tree
            ? tree.RecordOf(plugin.Key, PluginHeader.IdentityOf(plugin.Name)).Then(header => SourceFailure.Answer(() => ContentOf(plugin, header, release)))
            : WhySourceDoesNotRead(plugin) ?? SourceStopException.NotCarried($"No mod source holds plugin source of {plugin.Name}.").Failure;

    private static PluginContent ContentOf(RegisteredPlugin plugin, SourceDocument? header, GameRelease release)
    {
        if (header is null) throw SourceStopException.NotCarried($"{plugin.Name}'s plugin source holds no header document.");
        try
        {
            return HeaderDocument.ContentOf(Encoding.UTF8.GetBytes(header.Body), release, plugin.Name);
        }
        catch (Exception ex) when (OutOfMemoryOrCancellation.In(ex) is null)
        {
            throw SourceStopException.Unreadable($"{plugin.Name}'s header document does not read: {ex.Message}");
        }
    }

    public ISourceRepository OverFolder(PluginProvider.FromMod provider, GameRelease release) => SourceRepository.Over(provider, release, _memory);

    public IWriteSession WriteSessionOver(PluginProvider.FromMod provider, GameRelease release, IReadOnlyList<DocumentChange> held) =>
        WriteSession.Over(provider, release, held, _memory);

    public PathAnswer Touching(LoadOrderSnapshot loadOrder, string path) => SourceRepository.Touching(loadOrder, Path.GetFullPath(path));

    public void SignalChange(IReadOnlyCollection<PluginChange>? changes) => ChangeSignalled?.Invoke(changes);

    public event Action<IReadOnlyCollection<PluginChange>?>? ChangeSignalled;

    public RecordOfFileAnswer RecordOfFile(LoadOrderSnapshot loadOrder, string path) =>
        SourceRepository.RecordOfFile(loadOrder, path, Files(), _memory);

    public string FileNameOf(RecordIdentity identity, GameRelease release) => SourceRepositoryLayout.DocumentFileNameFor(identity, release);

    public bool HoldsAnotherRepository(string sourceFolder) => SourceRepository.HoldsAnotherRepository(sourceFolder);

    public SourceFailure? WhyGitCannotRun() => SourceRepository.WhyGitCannotRun();

    public string ContentStamp(string text) => SourceTreeMemory.ContentStamp(text);

    public SourceFailure? Init(OwnWriteMark mark,
        string sourceFolder, byte[] buildFile, IReadOnlyList<(IReadOnlyList<TreeFile> Tree, PluginAddress Plugin)> plugins,
        IReadOnlyList<FileToCopy> assets, bool commit, (PluginAddress Plugin, TreeCommit Commit)? repair, RootFile? manifest, IReadOnlyList<string> ignored,
        SourceModIn heldIn, ModFolderManifest? modFolderManifest)
    {
        foreach (var (_, plugin) in plugins) mark.RequirePlugin(plugin);
        if (repair is { Plugin: var repaired }) mark.RequirePlugin(repaired);
        return SourceFailure.Answer(() => GitInit.Init(sourceFolder, buildFile, plugins, assets, commit, repair, manifest, ignored, heldIn, modFolderManifest));
    }

    public string FileIn(string sourceFolder, string path) => Path.Combine(sourceFolder, path);

    public Answer<PluginStrings, SourceFailure> StringsBeside(string pluginPath, GameRelease release) =>
        SourceFailure.Answer(() => SourceAdapter.StringsBeside.Of(pluginPath, release, time));

    public string TextOf(string sourceFolder, string path) => TextAt(FileIn(sourceFolder, path));

    public string TextAt(string path) => Files().ReadAllText(path);

    public Answer<SourceToBuild, SourceFailure> SourceToBuild(string sourceFolder, IReadOnlyList<string> read) =>
        SourceFailure.Answer(() => SourceAdapter.SourceToBuild.In(sourceFolder, read));

    public IReadOnlyList<Answer<SubmoduleHead, SourceFailure>> CommitsAtHead(OwnWriteMark mark, IReadOnlyList<Submodule> submodules, CancellationToken cancel)
    {
        foreach (var submodule in submodules) mark.RequireSourceFolder(submodule.Folder);
        return Submodules.CommitsAtHead(submodules, cancel);
    }

    public Answer<SourceChanges, SourceFailure> ChangesToMoveSourceFolder(string sourceFolder, string movedTo, IReadOnlyList<SourceMove> files) =>
        SourceFailure.Answer(() => SourceFolderMove.Changes(sourceFolder, movedTo, files));

    public SourceFailure? FollowSourceFolderMove(OwnWriteMark mark, string sourceFolder, string movedTo)
    {
        mark.RequireSourceFolder(sourceFolder);
        mark.RequireSourceFolder(movedTo);
        return SourceFailure.Answer(() => SourceRepositoryGit.FollowMove(sourceFolder, movedTo));
    }

    private UnsavedFiles Files() => new(unsaved.Current);
}
