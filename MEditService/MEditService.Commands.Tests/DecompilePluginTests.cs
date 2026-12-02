using MEditService.Codec.Serialization;
using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.RecordIndex.Queries;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.Commands.Tests;

public sealed class DecompileChurnTests : TestInstance
{
    private readonly PluginAddress _plugin;
    private readonly FormKey _npc;

    public DecompileChurnTests()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName("ChurnFixture.esp"), Fallout4Release.Fallout4);
        _npc = mod.Npcs.AddNew("ChurnNpc").FormKey;
        _plugin = Add(mod, "FixtureMod");
    }

    private string ModFolder => ModFolderOf(_plugin);

    [Fact]
    public async Task CreateRecord_Compile_Decompile_LeavesAStatusNamingOnlyTheNewRecordsFile()
    {
        var created = CreateHandler.CreateRecordSync(_plugin, "npc_");
        Assert.True(created.Applied, created.Message);
        var newFile = SourceModTree.DocumentFile(ModFolder, _plugin, created.NewFormKey.Require()).Require();

        await CompileHandler.CompileLandedAsync(_plugin);
        await Decompile();

        Assert.Equal([$"?? {ToGitPath(newFile)}"], SourceStatus());
    }

    [Fact]
    public async Task DeleteRecord_Compile_Decompile_LeavesAStatusNamingOnlyTheDeletedRecordsFile()
    {
        var victimFile = SourceModTree.DocumentFile(ModFolder, _plugin, _npc.ToString()).Require();
        var deleted = DeleteHandler.DeleteRecordsSync([new RecordAt(_plugin, _npc.ToString())]);
        Assert.Empty(deleted.Refused);

        await CompileHandler.CompileLandedAsync(_plugin);
        await Decompile();

        Assert.Equal([$" D {ToGitPath(victimFile)}"], SourceStatus());
    }

    private async Task Decompile()
    {
        var result = await TestEditService.DecompileHandler(Holder).DecompileAsync([_plugin], force: true);
        Assert.Empty(result.Value().Refused);
    }

    private string[] SourceStatus() =>
        GitProbe.Run(Path.Combine(ModFolder, ".git"), ModFolder, "status", "--porcelain", "-z", "--untracked-files=all", "--",
                PluginSourceRoot.For(_plugin.Name))
            .Split('\0', StringSplitOptions.RemoveEmptyEntries);

    private static string ToGitPath(string relativePath) => relativePath.Replace('\\', '/');
}

public sealed class DecompilePluginHandlerTests : IDisposable
{
    private const string SourceModName = "SourceMod";
    private const string NonSourceModName = "NonSourceMod";
    private readonly ScratchDirectory _root = new("medit-decompile-");
    private readonly string _sourceMod;
    private readonly string _nonSourceMod;
    private readonly LoadOrderHolder _holder = new();
    private readonly HandedWrites _index = HandedWrites.Create();

    public DecompilePluginHandlerTests()
    {
        _sourceMod = Directory.CreateDirectory(Path.Combine(_root, "mods", SourceModName)).FullName;
        _nonSourceMod = Directory.CreateDirectory(Path.Combine(_root, "mods", NonSourceModName)).FullName;
        WritePlugin(_sourceMod, "First.esp", "FirstNpc");
        WritePlugin(_nonSourceMod, "Other.esp", "OtherNpc");
        var dataFolder = Directory.CreateDirectory(Path.Combine(_root, "Data")).FullName;
        WritePlugin(dataFolder, "Vanilla.esp", "VanillaNpc");
        _holder.Apply(SnapshotPlugins.Snapshot(dataFolder, _root, GameRelease.Fallout4,
        [
            new LoadOrderEntry("First.esp", Path.Combine(_sourceMod, "First.esp"), SourceModName, 0, Enabled: true, Winning: true),
            new LoadOrderEntry("Other.esp", Path.Combine(_nonSourceMod, "Other.esp"), NonSourceModName, 2, Enabled: true, Winning: true),
        ]));
        var committed = TestEditService.VersionInGitHandler(_holder)
            .VersionInGitAsync(ToVersionInGit.In(_holder.Held?.Snapshot, SourceModName))
            .GetAwaiter().GetResult().Value();
        Assert.Equal([CompiledPlugin("First.esp")], Assert.Single(committed.Applied).Plugins);
        WritePlugin(_sourceMod, "Second.esp", "SecondNpc");
        _holder.Apply(SnapshotPlugins.Snapshot(dataFolder, _root, GameRelease.Fallout4,
        [
            new LoadOrderEntry("First.esp", Path.Combine(_sourceMod, "First.esp"), SourceModName, 0, Enabled: true, Winning: true),
            new LoadOrderEntry("Second.esp", Path.Combine(_sourceMod, "Second.esp"), SourceModName, 1, Enabled: true, Winning: true),
            new LoadOrderEntry("Other.esp", Path.Combine(_nonSourceMod, "Other.esp"), NonSourceModName, 2, Enabled: true, Winning: true),
            new LoadOrderEntry("Vanilla.esp", Path.Combine(_root, "Data", "Vanilla.esp"), PluginOrigin.DataDirectory, 3, Enabled: true, Winning: true),
        ]));
    }

    public void Dispose() => _root.Dispose();

    private string Head() =>
        GitProbe.Run(Path.Combine(_sourceMod, ".git"), _sourceMod, "rev-parse", "HEAD").Trim();

    [Fact]
    public async Task Decompile_OfANonCompiledPluginInASourceMod_WritesItsSourceToTheWorkingTree_AndCommitsNothing()
    {
        var headBefore = Head();
        Assert.NotEmpty(headBefore);

        var result = await Decompile(CompiledPlugin("Second.esp"));

        Assert.Equal([CompiledPlugin("Second.esp")], result.Applied);
        Assert.Empty(result.Refused);
        Assert.Contains("SecondNpc", SourceTextOf("Second.esp"), StringComparison.Ordinal);
        Assert.Equal(headBefore, Head());
        WrittenPaths.Cover(result.Written, Path.Combine(_sourceMod, "plugin-source", "Second.esp"), Path.Combine(_sourceMod, ".git"));
        WrittenPaths.Within(result.Written, _sourceMod);
    }

    [Fact]
    public async Task ADecompileWhoseRequestIsCancelled_StillWritesEveryPlugin()
    {
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        await TestEditService.DecompileHandler(_holder, index: _index.Queries)
            .DecompileAsync([CompiledPlugin("First.esp"), CompiledPlugin("Second.esp")], force: true, cancelled.Token);

        Assert.Contains("SecondNpc", SourceTextOf("Second.esp"), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Decompile_HandsTheRecordIndexEachPluginItWroteToReadBack_AndNoneItRefused()
    {
        await Decompile(CompiledPlugin("Second.esp"), CompiledPlugin("Absent.esp"));

        Assert.Equal([HandedPlugin.ReadBackSource(CompiledPlugin("Second.esp"))], Assert.Single(_index.Hands).Require());
    }

    [Fact]
    public async Task Decompile_ParksTheHashOfTheBytesItsSourceWasReadFrom()
    {
        await Decompile(new ReadingAs("READ-FROM"), CompiledPlugin("Second.esp"));

        Assert.Equal(
            ["READ-FROM"],
            TestAdapters.Source().OverFolder(new PluginProvider.FromMod(SourceModName, _sourceMod, _sourceMod), GameRelease.Fallout4).LastWrittenBinarySha256s(CompiledPlugin("Second.esp")).Value());
    }

    [Fact]
    public async Task Decompile_OfACompiledPlugin_ReplacesItsSourceInTheWorkingTree_WithWhatItsBytesHold_DiscardingHandEditsAndStrayDocuments()
    {
        var first = TreeDocuments.Of(Repository, CompiledPlugin("First.esp")).Single(document => document.EditorId == "FirstNpc");
        var identity = new RecordIdentity(first.FormKey, first.RecordType, first.EditorId);
        var stray = TreeTampering.Stray(_sourceMod, CompiledPlugin("First.esp"), identity, "Stray.json", "{}");
        SourceModTree.Overwrite(
            _sourceMod, CompiledPlugin("First.esp"), identity, first.Body.Replace("FirstNpc", "EditedByHand", StringComparison.Ordinal));
        WritePlugin(_sourceMod, "First.esp", "UpgradedNpc");

        var result = await Decompile(force: true, CompiledPlugin("First.esp"));

        Assert.Equal([CompiledPlugin("First.esp")], result.Applied);
        Assert.False(File.Exists(stray));
        var text = SourceTextOf("First.esp");
        Assert.Contains("UpgradedNpc", text, StringComparison.Ordinal);
        Assert.DoesNotContain("EditedByHand", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Decompile_OfAPluginWhoseSourceHasWorkingTreeChanges_RefusesItNamingEachChangedFile_AndWritesNothing()
    {
        var first = TreeDocuments.Of(Repository, CompiledPlugin("First.esp")).Single(document => document.EditorId == "FirstNpc");
        var identity = new RecordIdentity(first.FormKey, first.RecordType, first.EditorId);
        var stray = TreeTampering.Stray(_sourceMod, CompiledPlugin("First.esp"), identity, "Stray.json", "{}");
        SourceModTree.Overwrite(
            _sourceMod, CompiledPlugin("First.esp"), identity, first.Body.Replace("FirstNpc", "EditedByHand", StringComparison.Ordinal));
        WritePlugin(_sourceMod, "First.esp", "UpgradedNpc");

        var result = await Decompile(CompiledPlugin("First.esp"));

        Assert.Empty(result.Applied);
        var refused = Assert.Single(result.Refused);
        Assert.Equal(DecompileRefusal.WorkingTreeChanges, refused.Refusal);
        Assert.Contains("Stray.json", refused.Message, StringComparison.Ordinal);
        Assert.Contains("FirstNpc", refused.Message, StringComparison.Ordinal);
        Assert.Contains("force", refused.Message, StringComparison.Ordinal);
        Assert.True(File.Exists(stray));
    }

    [Fact]
    public async Task Decompile_OfAPluginWhoseWorkingTreeStatusCannotBeRead_RefusesItAsUnreadable_AndWritesNothing()
    {
        var before = SourceTextOf("First.esp");
        File.WriteAllText(Path.Combine(_sourceMod, ".git", "HEAD"), "not a ref");
        WritePlugin(_sourceMod, "First.esp", "UpgradedNpc");

        var result = await Decompile(CompiledPlugin("First.esp"));

        Assert.Empty(result.Applied);
        Assert.Equal(DecompileRefusal.WorkingTreeStatusUnreadable, Assert.Single(result.Refused).Refusal);
        Assert.Equal(before, SourceTextOf("First.esp"));
    }

    [Fact]
    public async Task Decompile_OfAPluginInAModWithNoRepository_RefusesIt_AndWritesNothing()
    {
        var result = await Decompile(new PluginAddress("Other.esp", NonSourceModName));

        Assert.Empty(result.Applied);
        var refused = Assert.Single(result.Refused);
        Assert.Equal(DecompileRefusal.NotInSourceMod, refused.Refusal);
        Assert.Contains("Other.esp", refused.Message, StringComparison.Ordinal);
        Assert.False(TestAdapters.Source().SourceReads(new RegisteredPlugin("Other.esp", NonSourceModName, "", new PluginProvider.FromMod(NonSourceModName, _nonSourceMod, _nonSourceMod), Line: null, PluginStrings.None)));
    }

    [Fact]
    public async Task Decompile_OfAPluginFromNoMod_RefusesItAsFromNoMod_AndWritesNothing()
    {
        var result = await Decompile(new PluginAddress("Vanilla.esp", PluginOrigin.DataDirectory));

        Assert.Empty(result.Applied);
        var refused = Assert.Single(result.Refused);
        Assert.Equal(DecompileRefusal.NotFromAMod, refused.Refusal);
        Assert.Contains("Vanilla.esp", refused.Message, StringComparison.Ordinal);
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task Decompile_OfAPluginWhoseSourceHasTwinFoldersNeitherSpelledAsTheLoadOrderNamesIt_IsRefusedAsAmbiguousSource()
    {
        var sources = Path.Combine(_sourceMod, "plugin-source");
        Directory.Move(Path.Combine(sources, "First.esp"), Path.Combine(sources, "FIRST.ESP"));
        Directory.CreateDirectory(Path.Combine(sources, "first.esp"));

        var result = await Decompile(force: true, CompiledPlugin("First.esp"));

        Assert.Equal(DecompileRefusal.AmbiguousSource, Assert.Single(result.Refused).Refusal);
    }

    [Fact]
    public async Task Decompile_OfASelection_LandsEachPluginOnItsOwn_ANotLoadedOneRefusedByName()
    {
        var result = await Decompile(new PluginAddress("NoSuch.esp", SourceModName), CompiledPlugin("Second.esp"));

        Assert.Equal([CompiledPlugin("Second.esp")], result.Applied);
        var refused = Assert.Single(result.Refused);
        Assert.Equal((new PluginAddress("NoSuch.esp", SourceModName), DecompileRefusal.PluginNotLoaded), (refused.Item, refused.Refusal));
    }

    [Fact]
    public async Task Decompile_OfASelectionNamingAPluginTwice_LandsItOnce()
    {
        var spelledAgain = new PluginAddress("SECOND.ESP", SourceModName);

        var result = await Decompile(CompiledPlugin("Second.esp"), spelledAgain);

        Assert.Empty(result.Refused);
        Assert.Equal([CompiledPlugin("Second.esp")], result.Applied);
    }

    [Fact]
    public async Task Decompile_OfAPluginThatFailsItsRoundTripGate_RefusesIt_AndLeavesItsSourceAsItWas()
    {
        var before = SourceTextOf("First.esp");
        WritePlugin(_sourceMod, "First.esp", "UpgradedNpc");

        var result = await Decompile(new ForgedTreeWriteAdapter(DeserializeThenCorruptTheNpc), CompiledPlugin("First.esp"));

        var refused = Assert.Single(result.Refused);
        Assert.Equal(DecompileRefusal.RoundTripFailed, refused.Refusal);
        Assert.Equal(before, SourceTextOf("First.esp"));
    }

    [Fact]
    public async Task Decompile_OfAMalformedPluginARepairAnswers_RefusesItAsRepairable()
    {
        var path = Path.Combine(_sourceMod, "Malformed.esp");
        DeletedNpcPlugin.WriteHoldingEveryField(path, new FormKey(ModKey.FromFileName("Malformed.esp"), 0x800));
        _holder.Apply(SnapshotPlugins.Snapshot(Path.Combine(_root, "Data"), _root, GameRelease.Fallout4,
            [new LoadOrderEntry("Malformed.esp", path, SourceModName, 0, Enabled: true, Winning: true)]));

        var refused = Assert.Single((await Decompile(CompiledPlugin("Malformed.esp"))).Refused);

        Assert.Equal(DecompileRefusal.MalformedRepairable, refused.Refusal);
    }

    private static async Task<IMod> DeserializeThenCorruptTheNpc(string folder, CancellationToken cancel)
    {
        var deserialized = await Fallout4WholeMod.Deserialize(folder, cancel);
        deserialized.Npcs.First().EditorID += "Corrupted";
        return deserialized;
    }

    private static PluginAddress CompiledPlugin(string plugin) => new(plugin, SourceModName);

    private Task<DecompileResult> Decompile(params PluginAddress[] plugins) =>
        Decompile(force: false, plugins);

    private async Task<DecompileResult> Decompile(bool force, params PluginAddress[] plugins) =>
        (await TestEditService.DecompileHandler(_holder, index: _index.Queries).DecompileAsync(plugins, force)).Value();

    private async Task<DecompileResult> Decompile(IPluginAdapter adapter, params PluginAddress[] plugins) =>
        (await TestEditService.DecompileHandler(_holder, adapter).DecompileAsync(plugins, force: false)).Value();

    private static void WritePlugin(string modFolder, string name, string editorId)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(name), Fallout4Release.Fallout4);
        mod.Npcs.AddNew(editorId);
        mod.WriteToBinary(Path.Combine(modFolder, name));
    }

    private ISourceRepository Repository => TestAdapters.Source().Open(new PluginProvider.FromMod(SourceModName, _sourceMod, _sourceMod), GameRelease.Fallout4).Require();

    private string SourceTextOf(string plugin) => string.Concat(
        TreeDocuments.Of(Repository, CompiledPlugin(plugin)).Select(document => document.Body).Order(StringComparer.Ordinal));
}

public sealed partial class DeletedReferenceDecompileTests : IDisposable
{
    private const string ModName = "FixtureMod";

    private readonly ScratchDirectory _root = new("medit-deleted-reference-decompile-");
    private readonly string _modFolder;
    private readonly LoadOrderHolder _holder = new();

    public DeletedReferenceDecompileTests()
    {
        _modFolder = Directory.CreateDirectory(Path.Combine(_root, "mods", ModName)).FullName;
        var dataFolder = Directory.CreateDirectory(Path.Combine(_root, "Data")).FullName;
        var pluginPath = Path.Combine(_modFolder, "Fixture.esp");
        File.WriteAllBytes(pluginPath, DeletedReferencePlugin.Bytes("Fixture.esp"));
        _holder.Apply(SnapshotPlugins.Snapshot(dataFolder, _root, GameRelease.Fallout4,
            [new LoadOrderEntry("Fixture.esp", pluginPath, ModName, 0, Enabled: true, Winning: true)]));
        TestEditService.VersionInGitHandler(_holder)
            .VersionInGitAsync(ToVersionInGit.In(_holder.Held?.Snapshot, ModName)).GetAwaiter().GetResult().Value();
    }

    public void Dispose() => _root.Dispose();

    private static PluginAddress Fixture => new("Fixture.esp", ModName);

    [Fact]
    public async Task ThePluginCompiledFromThatSource_DecompilesToTheSameSource()
    {
        var before = SourceText();
        Assert.Single((await TestEditService.CompileHandler(_holder).CompileAsync([Fixture])).Value().Applied);

        var decompiled = (await TestEditService.DecompileHandler(_holder).DecompileAsync([Fixture], force: true)).Value();

        Assert.Equal([Fixture], decompiled.Applied);
        Assert.Equal(before, SourceText());
    }

    private string SourceText()
    {
        var repository = TestAdapters.Source().Open(new PluginProvider.FromMod(ModName, _modFolder, _modFolder), GameRelease.Fallout4).Require();
        return string.Concat(TreeDocuments.Of(repository, Fixture).Select(document => document.Body).Order(StringComparer.Ordinal));
    }
}
