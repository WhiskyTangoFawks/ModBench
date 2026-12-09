using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.PluginAdapter.Repair;
using MEditService.RepositoriesLib;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;

namespace MEditService.TestSupport;

/// <summary>Forwards every member to the real adapter so a double states only the verb it cares
/// about: these tests want real plugins read with one seam intercepted, not a fake adapter.</summary>
public abstract class DelegatingPluginAdapter(IPluginAdapter inner) : IPluginAdapter
{
    public virtual Answer<IPluginDocuments, PluginFailure> OpenDocuments(
        ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas,
        PluginStrings strings, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        inner.OpenDocuments(modPath, loadOrder, schemas, strings, pluginSourceStyles);

    public virtual Answer<IPluginRecords, PluginFailure> OpenRecordLookup(
        RegisteredPlugin plugin, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas,
        IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        inner.OpenRecordLookup(plugin, loadOrder, schemas, pluginSourceStyles);

    public virtual Answer<PluginContent, PluginFailure> ReadContent(
        ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        inner.ReadContent(modPath, loadOrder, strings, pluginSourceStyles);

    public virtual Answer<(int Count, PluginFailure? Unreachable), PluginFailure> CountRecords(
        ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        inner.CountRecords(modPath, loadOrder, pluginSourceStyles);

    public virtual bool Exists(string pluginPath) => inner.Exists(pluginPath);
    public virtual string? HeldAt(string pluginPath) => inner.HeldAt(pluginPath);
    public virtual IReadOnlyList<string> SetAsideIn(string folder) => inner.SetAsideIn(folder);

    public virtual IReadOnlyList<string> WrittenByCompile(RegisteredPlugin plugin, IReadOnlyList<string> paths, GameRelease gameRelease) =>
        inner.WrittenByCompile(plugin, paths, gameRelease);

    public virtual string? HashOf(string pluginPath) => inner.HashOf(pluginPath);

    public virtual string? StampOf(string pluginPath) => inner.StampOf(pluginPath);

    public virtual PathAnswer Touching(LoadOrderSnapshot loadOrder, string path) => inner.Touching(loadOrder, path);

    public virtual void KeepStateOf(IReadOnlySet<string> pluginPaths) => inner.KeepStateOf(pluginPaths);

    public virtual Answer<FileClaim, PluginFailure> ClaimOf(string pluginPath, GameRelease gameRelease) => inner.ClaimOf(pluginPath, gameRelease);

    public virtual Answer<string, PluginFailure> SetLoadFlags(OwnWriteMark mark, string pluginPath, IReadOnlyDictionary<string, bool> flags, GameRelease gameRelease) =>
        inner.SetLoadFlags(mark, pluginPath, flags, gameRelease);

    public virtual Answer<IReadOnlyList<RepairPreview>, PluginFailure> RepairsOf(string pluginPath, GameRelease gameRelease) =>
        inner.RepairsOf(pluginPath, gameRelease);

    public virtual Answer<RepairedPlugin, PluginFailure> WriteRepaired(string pluginPath, ScratchPlugin destination, GameRelease gameRelease) =>
        inner.WriteRepaired(pluginPath, destination, gameRelease);

    public virtual Answer<RepairedPlugin, PluginFailure> VerifyRepaired(RepairedPlugin written, GameRelease gameRelease) =>
        inner.VerifyRepaired(written, gameRelease);

    public virtual Answer<IReadOnlyList<TreeFile>, PluginFailure> BaselineOf(
        RegisteredPlugin plugin, RepairedPlugin written, IReadOnlyList<TreeFile> repaired, LoadOrderSnapshot loadOrder) =>
        inner.BaselineOf(plugin, written, repaired, loadOrder);

    public virtual Answer<IReadOnlyList<string>, PluginFailure> StringsPlacesOf(ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings) =>
        inner.StringsPlacesOf(modPath, loadOrder, strings);

    public virtual LinkAnswers LinkTargets(
        LoadOrderSnapshot loadOrder, RegisteredPlugin compiled, IReadOnlyCollection<string> formKeys) =>
        inner.LinkTargets(loadOrder, compiled, formKeys);

    public virtual Task<Answer<CompiledTree, PluginFailure>> ReadTreeAsync(
        IReadOnlyList<TreeFile> files, LoadOrderSnapshot loadOrder, CancellationToken cancel = default) =>
        inner.ReadTreeAsync(files, loadOrder, cancel);

    public virtual Task<Answer<string, PluginFailure>> WriteFromTreeAsync(
        IReadOnlyList<TreeFile> files, ScratchPlugin destination, IReadOnlyList<string> masterOrder, LoadOrderSnapshot loadOrder,
        CancellationToken cancel = default) =>
        inner.WriteFromTreeAsync(files, destination, masterOrder, loadOrder, cancel);

    public virtual Task<Answer<PluginSource, PluginFailure>> ReadSourceOfAsync(
        RegisteredPlugin plugin, LoadOrderSnapshot loadOrder, CancellationToken cancel = default) =>
        inner.ReadSourceOfAsync(plugin, loadOrder, cancel);

    public virtual Answer<PluginDivergence?, PluginFailure> DivergenceFrom(
        string pluginFileName, string pluginFilePath, string recompiledPath, LoadOrderSnapshot loadOrder, PluginStrings strings) =>
        inner.DivergenceFrom(pluginFileName, pluginFilePath, recompiledPath, loadOrder, strings);

    public virtual Task<Answer<PluginByteComparison, PluginFailure>> CompareBytesAsync(
        string originalPath, string recompiledPath, LoadOrderSnapshot loadOrder, CancellationToken cancel = default) =>
        inner.CompareBytesAsync(originalPath, recompiledPath, loadOrder, cancel);

    public virtual Task<Answer<EmptyPluginCreated, PluginFailure>> CreateAndWriteAsync(OwnWriteMark mark,
        ModKey modKey, string folder, GameRelease gameRelease, IReadOnlyCollection<HeaderFlag> flags) =>
        inner.CreateAndWriteAsync(mark, modKey, folder, gameRelease, flags);

    public virtual IReadOnlyList<TreeFile> EmptyTree(ModKey modKey, GameRelease gameRelease, IReadOnlyCollection<HeaderFlag> flags) =>
        inner.EmptyTree(modKey, gameRelease, flags);

    public virtual string PathOfEmpty(ModKey modKey, string folder) => inner.PathOfEmpty(modKey, folder);

    public virtual Answer<EmptyPluginTakeBack, PluginFailure> TakeBackEmpty(OwnWriteMark mark, ModKey modKey, string folder, string written) =>
        inner.TakeBackEmpty(mark, modKey, folder, written);
}
