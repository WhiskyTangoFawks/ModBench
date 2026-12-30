using System.Text;
using MEditService.Codec.Serialization;
using MEditService.Commands.Build;
using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;

namespace MEditService.Commands.Tests;

public sealed class VersionInGitHandlerTests : IDisposable
{
    private const string PluginName = "Fixture.esp";
    private const string Origin = "FixtureMod";

    private readonly ScratchDirectory _instanceRoot = new("medit-init-handler-");
    private readonly LoadOrderHolder _holder = new();
    private readonly PluginProvider.FromMod _mod;

    public VersionInGitHandlerTests()
    {
        _mod = new PluginProvider.FromMod(
            Origin,
            Directory.CreateDirectory(Path.Combine(_instanceRoot, "mods", Origin)).FullName,
            SourceFolder);
        var dataFolder = Directory.CreateDirectory(Path.Combine(_instanceRoot, "Data")).FullName;

        var pluginPath = Path.Combine(_mod.Folder, PluginName);
        var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        mod.Npcs.AddNew("FixtureNpc");
        mod.WriteToBinary(pluginPath);

        Snapshot = SnapshotPlugins.Snapshot(dataFolder, _instanceRoot, GameRelease.Fallout4,
            [new LoadOrderEntry(PluginName, pluginPath, Origin, 0, Enabled: true, Winning: true, NamedProvider: _mod)]);
    }

    private LoadOrderSnapshot Snapshot { get; }

    private string SourceFolder => Path.Combine(_instanceRoot, "source", Origin);

    public void Dispose() => _instanceRoot.Dispose();

    [Fact]
    public async Task Init_OverTheHeldLoadOrder_PutsThePluginsSourceInItsSourceFolder_AndWritesNothingInItsModFolder()
    {
        _holder.Apply(Snapshot);
        var handler = TestEditService.VersionInGitHandler(_holder);
        var modFolderBefore = TreeSnapshot.Of(_mod.Folder);

        var result = (await handler.VersionInGitAsync(ToVersionInGit.In(Snapshot, Origin))).Value();

        Assert.Equal([new PluginAddress(PluginName, Origin)], Assert.Single(result.Applied).Plugins);
        Assert.True(TestAdapters.Source().SourceReads(new RegisteredPlugin(PluginName, Origin, "", _mod, Line: null, PluginStrings.None)));
        Assert.Equal(modFolderBefore, TreeSnapshot.Of(_mod.Folder));
    }

    [Fact]
    public async Task Init_NamesEachFileItWroteInTheSourceFolder_AndItsRepository()
    {
        _holder.Apply(Snapshot);

        var result = (await TestEditService.VersionInGitHandler(_holder).VersionInGitAsync(ToVersionInGit.In(Snapshot, Origin))).Value();

        WrittenPaths.Cover(result.Written, [Path.Combine(SourceFolder, ".git"), .. Directory.GetFiles(SourceFolder, "*", SearchOption.AllDirectories).Where(file => !file.Contains($"{Path.DirectorySeparatorChar}.git{Path.DirectorySeparatorChar}", StringComparison.Ordinal))]);
        WrittenPaths.Within(result.Written, Path.Combine(_instanceRoot, "source"));
    }

    [Fact]
    public async Task Init_HoldsEachPluginOfTheModAsWrittenFromBeforeItTouchesTheDisk_AndHandsEachItsSourceFolderHolds_ToReadBack()
    {
        _holder.Apply(Snapshot);
        var index = HandedWrites.Create();
        bool? folderWhenBegun = null;
        index.WhenWriting = () => folderWhenBegun = Directory.Exists(Path.Combine(SourceFolder, ".git"));

        await TestEditService.VersionInGitHandler(_holder, index: index.Queries).VersionInGitAsync(ToVersionInGit.In(Snapshot, Origin));

        Assert.Equal([HandedPlugin.ReadBackSource(new PluginAddress(PluginName, Origin))], Assert.Single(index.Hands).Require());
        var plugin = $"{PluginName} ({Origin})";
        Assert.Equal(((bool?)false, $"writing {plugin} | hand {plugin} | written {plugin}"), (folderWhenBegun, string.Join(" | ", index.Steps)));
    }

    [Fact]
    public async Task Init_WhoseRequestIsCancelled_StillPutsEveryPluginsSourceInItsSourceFolder()
    {
        _holder.Apply(Snapshot);
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        await TestEditService.VersionInGitHandler(_holder).VersionInGitAsync(ToVersionInGit.In(Snapshot, Origin), cancelled.Token);

        Assert.True(TestAdapters.Source().SourceReads(new RegisteredPlugin(PluginName, Origin, "", _mod, Line: null, PluginStrings.None)));
    }

    [Fact]
    public async Task Init_OverAModTwiceUnderDifferentCasing_InitsItOnce()
    {
        _holder.Apply(Snapshot);
        var handler = TestEditService.VersionInGitHandler(_holder);

        var result = (await handler.VersionInGitAsync(ToVersionInGit.In(Snapshot, Origin, Origin.ToUpperInvariant()))).Value();

        Assert.Equal([Origin], result.Applied.Select(mod => mod.Mod));
        Assert.Empty(result.Refused);
    }

    [Fact]
    public async Task Init_OfAModThatProvidesNoPlugin_MakesItASourceModOfItsAssets()
    {
        var settings = Directory.CreateDirectory(Path.Combine(_instanceRoot, "mods", "Settings")).FullName;
        File.WriteAllText(Path.Combine(settings, "Settings.ini"), "[General]");
        var sourceFolder = Path.Combine(_instanceRoot, "source", "Settings");

        var result = await InitWith(new ModToVersionInGit("Settings", settings, new SourceFolderContents(sourceFolder, SourceModIn.NewRepository, ["Settings.ini"], SourceInits.BuildFile), Commit: true));

        Assert.Empty(Assert.Single(result.Applied).Plugins);
        Assert.Equal("[General]", GitProbe.Run(Path.Combine(sourceFolder, ".git"), sourceFolder, "show", "main:Settings.ini"));
    }

    [Fact]
    public async Task Init_CommitsTheAssetsItIsHanded_ReadFromTheModFolder_AndTheBuildFileItIsHanded_AsItsBytes()
    {
        WriteInModFolder("Scripts/Quest.pex", "a script");
        WriteInModFolder("textures/a.dds", "from the pack");
        WriteInModFolder($"{Origin}.manifest.json", "the mod folder's own");
        var modFolderBefore = TreeSnapshot.Of(_mod.Folder);

        Assert.Single((await InitWith(["Scripts/Quest.pex"], "{\"files\": []}")).Applied);

        Assert.Equal(["Scripts/Quest.pex"], CommittedAssets());
        Assert.Equal("{\"files\": []}", GitProbe.Run(Path.Combine(SourceFolder, ".git"), SourceFolder, "show", "main:build.json"));
        Assert.Equal(modFolderBefore, TreeSnapshot.Of(_mod.Folder));
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task Init_OfAnAssetThatCannotBeRead_RefusesTheMod_LeavingNoRepository()
    {
        WriteInModFolder("textures/held.dds", "held");
        var held = Path.Combine(_mod.Folder, "textures", "held.dds");
        FileModes.Set(held, "000");
        try
        {
            var refused = Assert.Single((await InitWith(["textures/held.dds"], "{}")).Refused);

            Assert.Equal(VersionInGitRefusal.CommitFailed, refused.Refusal);
            Assert.Contains("held.dds", refused.Message, StringComparison.Ordinal);
            Assert.False(Directory.Exists(Path.Combine(SourceFolder, ".git")));
        }
        finally
        {
            FileModes.Set(held, "600");
        }
    }

    private Task<VersionInGitResult> InitWith(IReadOnlyList<string> assets, string buildFile) =>
        InitWith(new ModToVersionInGit(Origin, _mod.Folder, new SourceFolderContents(SourceFolder, SourceModIn.NewRepository, assets, Encoding.UTF8.GetBytes(buildFile)), Commit: true));

    private async Task<VersionInGitResult> InitWith(ModToVersionInGit mod)
    {
        _holder.Apply(Snapshot);
        return (await TestEditService.VersionInGitHandler(_holder).VersionInGitAsync([mod])).Value();
    }

    private void WriteInModFolder(string path, string text)
    {
        var file = Path.Combine(_mod.Folder, path);
        Directory.CreateDirectory(Path.GetDirectoryName(file).Require());
        File.WriteAllText(file, text);
    }

    private string[] CommittedAssets() =>
        [.. GitProbe.Run(Path.Combine(SourceFolder, ".git"), SourceFolder, "ls-tree", "-r", "--name-only", "main")
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Where(path => path is not (".gitattributes" or ".gitignore" or "build.json") && !path.StartsWith("plugin-source/", StringComparison.Ordinal))];
}

public sealed class VersionInGitShapeTests : IDisposable
{
    private const string ModName = "TwoPluginMod";
    private readonly ScratchDirectory _root = new("medit-init-shape-");
    private readonly string _modFolder;
    private readonly string _dataFolder;

    public VersionInGitShapeTests()
    {
        _modFolder = Directory.CreateDirectory(Path.Combine(_root, ModName)).FullName;
        _dataFolder = Directory.CreateDirectory(Path.Combine(_root, "Data")).FullName;
    }

    public void Dispose() => _root.Dispose();

    [Fact]
    public async Task Init_IntoAFolderThatHoldsAnotherRepository_RefusesTheMod_AndInitsNothing()
    {
        WritePlugin("First.esp", "FirstNpc");

        var result = await Init(TestAdapters.Mutagen(), new FakeSourceAdapter().HoldingAnotherRepository(_modFolder));

        Assert.Empty(result.Applied);
        var refused = Assert.Single(result.Refused);
        Assert.Equal(
            (ModName, VersionInGitRefusal.AnotherRepository, $"'{_modFolder}' already holds a repository with no main branch, made outside Modbench."),
            (refused.Item, refused.Refusal, refused.Message));
    }

    public static TheoryData<string[], string[], string[], string[]> PluginsFailingTheRoundTripGate() => new()
    {
        { ["First", "Second", "Third"], ["Second"], ["SecondNpc"], [] },
        { ["First", "Second", "Third"], ["First", "Third"], ["First.esp", "Third.esp"], ["Second.esp"] },
    };

    [Theory]
    [MemberData(nameof(PluginsFailingTheRoundTripGate))]
    public async Task Init_OfAModWithPluginsThatFailTheRoundTripGate_RefusesTheWholeMod_NamingEachRefusedPluginAndNoOther_WritingNothing(
        string[] plugins, string[] failing, string[] named, string[] notNamed)
    {
        WritePluginsOf(plugins);
        var source = new FakeSourceAdapter();

        var result = await Init(new RoundTripFailsForEvery([.. failing.Select(plugin => $"{plugin}.esp")]), source);

        Assert.Empty(result.Applied);
        var refused = Assert.Single(result.Refused);
        Assert.Equal((ModName, VersionInGitRefusal.RoundTripFailed), (refused.Item, refused.Refusal));
        Assert.Equal(named, named.Where(name => refused.Message.Contains(name, StringComparison.Ordinal)));
        Assert.DoesNotContain(notNamed, name => refused.Message.Contains(name, StringComparison.Ordinal));
        Assert.False(source.IsSourceMod(_modFolder));
    }

    [Fact]
    public async Task Init_OfAModWhoseEveryPluginIsRefusedForDifferentCauses_RefusesTheModAsPluginsRefused_NamingEachReason()
    {
        WritePlugin("First.esp", "FirstNpc");
        WriteLocalizedPluginWithoutItsStrings("Second.esp");

        var source = new FakeSourceAdapter();

        var result = await Init(new RoundTripFailsForEvery("First.esp"), source);

        var refused = Assert.Single(result.Refused);
        Assert.Equal((ModName, VersionInGitRefusal.PluginsRefused), (refused.Item, refused.Refusal));
        Assert.Contains("FirstNpc", refused.Message, StringComparison.Ordinal);
        Assert.Contains("Second_en.STRINGS", refused.Message, StringComparison.Ordinal);
        Assert.False(source.IsSourceMod(_modFolder));
    }

    private sealed class RoundTripFailsForEvery(params string[] plugins) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override async Task<Answer<string, PluginFailure>> WriteFromTreeAsync(
            IReadOnlyList<TreeFile> files, ScratchPlugin destination,
            IReadOnlyList<string> masterOrder, LoadOrderSnapshot loadOrder, CancellationToken cancel = default)
        {
            var written = await base.WriteFromTreeAsync(files, destination, masterOrder, loadOrder, cancel);
            return written.Holds(out var path, out _) && plugins.Contains(Path.GetFileName(path))
                ? await new ForgedTreeWriteAdapter(DeserializeThenCorruptTheNpc).WriteFromTreeAsync(files, destination, masterOrder, loadOrder, cancel)
                : written;
        }

        private static async Task<IMod> DeserializeThenCorruptTheNpc(string folder, CancellationToken cancel)
        {
            var deserialized = await Fallout4WholeMod.Deserialize(folder, cancel);
            deserialized.Npcs.First().EditorID += "Corrupted";
            return deserialized;
        }
    }

    private void WriteLocalizedPluginWithoutItsStrings(string name)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(name), Fallout4Release.Fallout4);
        mod.Doors.AddNew("MainDoor").Name = new TranslatedString(Language.English, "The Big Door");
        mod.UsingLocalization = true;
        mod.WriteToBinary(Path.Combine(_modFolder, name));
        Directory.Delete(Path.Combine(_modFolder, "Strings"), recursive: true);
    }

    private void WritePluginsOf(IEnumerable<string> plugins)
    {
        foreach (var plugin in plugins) WritePlugin($"{plugin}.esp", $"{plugin}Npc");
    }

    private void WritePlugin(string name, string editorId)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(name), Fallout4Release.Fallout4);
        mod.Npcs.AddNew(editorId);
        mod.WriteToBinary(Path.Combine(_modFolder, name));
    }

    private async Task<VersionInGitResult> Init(IPluginAdapter adapter, ISourceAdapter? source = null) =>
        (await VersionInGitEveryPluginOf.ModAsync(LoadOrder(), ModName, adapter, source: source)).Value();

    private LoadOrderSnapshot LoadOrder()
    {
        var entries = Directory.GetFiles(_modFolder, "*.esp")
            .Order(StringComparer.Ordinal)
            .Select((path, line) => new LoadOrderEntry(Path.GetFileName(path), path, ModName, line, Enabled: true, Winning: true))
            .ToList();
        return SnapshotPlugins.Snapshot(_dataFolder, _dataFolder, GameRelease.Fallout4, entries);
    }

}

public sealed class VersionInGitTests
{
    [Fact]
    public async Task InitMod_RefusesTheWholeMod_WhenOnePluginCannotBeRead_WritingNothing()
    {
        using var modFolder = new ScratchDirectory("medit-init-unopened-");
        using var dataFolder = new ScratchDirectory("medit-init-unopened-data-");
        var pluginPath = Path.Combine(modFolder, "Fixture.esp");
        var mod = new Fallout4Mod(ModKey.FromFileName("Fixture.esp"), Fallout4Release.Fallout4);
        mod.Npcs.AddNew("FirstNpc");
        mod.WriteToBinary(pluginPath);

        var existingFileTheAdapterCannotRead = Path.Combine(modFolder, "Locked.esp");
        new Fallout4Mod(ModKey.FromFileName("Locked.esp"), Fallout4Release.Fallout4).WriteToBinary(existingFileTheAdapterCannotRead);

        var loadOrder = SnapshotPlugins.Snapshot(dataFolder, null, GameRelease.Fallout4,
        [
            new LoadOrderEntry("Fixture.esp", pluginPath, "FixtureMod", 0, Enabled: true, Winning: true),
            new LoadOrderEntry("Locked.esp", existingFileTheAdapterCannotRead, "FixtureMod", 1, Enabled: true, Winning: true),
        ]);

        var result = (await VersionInGitEveryPluginOf.ModAsync(loadOrder, "FixtureMod", new LockedPluginAdapter("Locked.esp"))).Value();

        Assert.Empty(result.Applied);
        var refusal = Assert.Single(result.Refused);
        Assert.Equal(("FixtureMod", VersionInGitRefusal.RoundTripFailed), (refusal.Item, refusal.Refusal));
        Assert.Contains("Locked.esp", refusal.Message, StringComparison.Ordinal);
        Assert.Contains("cannot be read", refusal.Message, StringComparison.Ordinal);
        Assert.False(TestAdapters.Source().IsSourceMod(modFolder));
        Assert.False(Directory.Exists(Path.Combine(modFolder, ".git")));
        Assert.False(Directory.Exists(Path.Combine(modFolder, "plugin-source")));
    }

    private sealed class LockedPluginAdapter(string lockedName) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override Task<Answer<PluginSource, PluginFailure>> ReadSourceOfAsync(
            RegisteredPlugin plugin, LoadOrderSnapshot loadOrder, CancellationToken cancel = default) =>
            plugin.Name.Equals(lockedName, StringComparison.OrdinalIgnoreCase)
                ? Task.FromResult<Answer<PluginSource, PluginFailure>>(PluginFailures.Inaccessible())
                : base.ReadSourceOfAsync(plugin, loadOrder, cancel);
    }

    [Fact]
    public async Task InitMod_OfAPluginInAModWithARepository_RefusesBeforeParsingIt()
    {
        using var modFolder = new ScratchDirectory("medit-initservice-alreadysource-");
        using var dataFolder = new ScratchDirectory("medit-initservice-alreadysource-data-");
        var pluginPath = Path.Combine(modFolder, "Fixture.esp");
        var mod = new Fallout4Mod(ModKey.FromFileName("Fixture.esp"), Fallout4Release.Fallout4);
        mod.Npcs.AddNew("SomeNpc");
        CompiledPluginTemplates.WriteCompiledPlugin(modFolder, mod);

        var loadOrder = SnapshotPlugins.Snapshot(
            dataFolder, dataFolder, GameRelease.Fallout4,
            [new LoadOrderEntry("Fixture.esp", pluginPath, "FixtureMod", Line: 0, Enabled: true, Winning: true)]);

        byte[] notAPluginSoAnyDeepParseFails = [0x00, 0x01, 0x02, 0x03];
        File.WriteAllBytes(pluginPath, notAPluginSoAnyDeepParseFails);
        var result = (await VersionInGitEveryPluginOf.ModAsync(loadOrder, "FixtureMod")).Only();

        Assert.Equal(
            (false, VersionInGitRefusal.AlreadyInitialized, $"'{modFolder.Path}' is already a source mod's source folder."),
            (result.Applied, result.Refusal, result.Message));
    }

    [Fact]
    public async Task InitMod_OfAMod_TakesOnlyThePluginsItProvides_NotAnotherModsPluginOfTheSameFileName()
    {
        using var modA = new ScratchDirectory("medit-initservice-twomods-a-");
        using var modB = new ScratchDirectory("medit-initservice-twomods-b-");
        using var dataFolder = new ScratchDirectory("medit-initservice-twomods-data-");
        var pathA = Path.Combine(modA, "Same.esp");
        var pathB = Path.Combine(modB, "Same.esp");
        foreach (var path in new[] { pathA, pathB })
        {
            var mod = new Fallout4Mod(ModKey.FromFileName("Same.esp"), Fallout4Release.Fallout4);
            mod.Npcs.AddNew("SomeNpc");
            mod.WriteToBinary(path);
        }

        var loadOrder = SnapshotPlugins.Snapshot(dataFolder, null, GameRelease.Fallout4,
        [
            new LoadOrderEntry("Same.esp", pathA, "ModA", Line: 0, Enabled: true, Winning: false),
            new LoadOrderEntry("Same.esp", pathB, "ModB", Line: 1, Enabled: true, Winning: true),
        ]);

        var result = (await VersionInGitEveryPluginOf.ModAsync(loadOrder, "ModA")).Value();

        Assert.Equal([new PluginAddress("Same.esp", "ModA")], Assert.Single(result.Applied).Plugins);
        Assert.True(TestAdapters.Source().IsSourceMod(modA));
        Assert.False(TestAdapters.Source().IsSourceMod(modB));
    }

    [Fact]
    public async Task InitMod_OverTwoPluginsOfOneOrigin_ProgressNamesTheModAndEachPhase_AndEndsAtRest()
    {
        using var modFolder = new ScratchDirectory("medit-initservice-progress-");
        using var dataFolder = new ScratchDirectory("medit-initservice-progress-data-");
        var firstPluginPath = Path.Combine(modFolder, "First.esp");
        var firstMod = new Fallout4Mod(ModKey.FromFileName("First.esp"), Fallout4Release.Fallout4);
        firstMod.Npcs.AddNew("OnlyNpc");
        firstMod.WriteToBinary(firstPluginPath);

        var secondPluginPath = Path.Combine(modFolder, "Second.esp");
        var secondMod = new Fallout4Mod(ModKey.FromFileName("Second.esp"), Fallout4Release.Fallout4);
        secondMod.Npcs.AddNew("SecondNpc");
        secondMod.WriteToBinary(secondPluginPath);

        var loadOrder = SnapshotPlugins.Snapshot(
            dataFolder, dataFolder, GameRelease.Fallout4,
            [
                new LoadOrderEntry("First.esp", firstPluginPath, "FixtureMod", Line: 0, Enabled: true, Winning: true),
                new LoadOrderEntry("Second.esp", secondPluginPath, "FixtureMod", Line: 1, Enabled: true, Winning: true),
            ]);

        var notifications = new InMemoryNotificationPublisher();
        await VersionInGitEveryPluginOf.ModAsync(loadOrder, "FixtureMod", notifications: notifications);

        var observed = notifications.Notifications.OfType<VersionInGitProgressNotification>().ToList();
        Assert.Equal(
            [VersionInGitPhase.Parsing, VersionInGitPhase.Serializing, VersionInGitPhase.Parsing, VersionInGitPhase.Serializing,
             VersionInGitPhase.Committing],
            observed.Select(n => n.Phase).OfType<VersionInGitPhase>());
        Assert.All(observed.Where(n => n.Phase is not null), n => Assert.Equal("FixtureMod", n.Progress.Mod));
        Assert.Equal(new ModlistProgress(null, 0, 0), observed[^1].Progress);
    }

    [Fact]
    public async Task InitMod_LocalizedPluginMissingItsStringsFile_RefusesNamingTheMissingFile_SinceMutagenLookupOfAMissingFileDoesNotThrow()
    {
        using var modFolder = new ScratchDirectory("medit-initservice-localized-missing-");
        using var dataFolder = new ScratchDirectory("medit-initservice-localized-missing-data-");
        var (pluginPath, _) = WriteLocalizedPluginWhoseStringsMutagenWritesBesideIt(modFolder);

        var stringsFolderAsIfItNeverShippedWithTheDownload = Path.Combine(modFolder, "Strings");
        Directory.Delete(stringsFolderAsIfItNeverShippedWithTheDownload, recursive: true);

        var loadOrder = SnapshotPlugins.Snapshot(
            dataFolder, dataFolder, GameRelease.Fallout4,
            [new LoadOrderEntry("Fixture.esp", pluginPath, "FixtureMod", Line: 0, Enabled: true, Winning: true)]);
        var result = (await VersionInGitEveryPluginOf.ModAsync(loadOrder, "FixtureMod")).Only();

        Assert.False(result.Applied);
        Assert.Equal(VersionInGitRefusal.MissingLocalizationStrings, result.Refusal);

        const string stringsFileNamedByIsoLanguageCodeNotByLanguageName = "Fixture_en.STRINGS";
        Assert.Equal(
            $"Fixture.esp is a localized plugin but its strings file '{stringsFileNamedByIsoLanguageCodeNotByLanguageName}' was not found " +
            $"loose or in an archive, among the files the game loads or in {modFolder.Path}. Restore the file, then try again.",
            result.Message);
        Assert.False(TestAdapters.Source().IsSourceMod(modFolder));
    }

    public static TheoryData<string, Action<string>, VersionInGitRefusal, string> PluginsTheGateRefusesNamingARecord => new()
    {
        {
            "record absent from the rewrite",
            path => UnknownGroupPlugin.Write(path, new FormKey(ModKey.FromFileName("Fixture.esp"), 0x800), new FormKey(ModKey.FromFileName("Fixture.esp"), 0x801)),
            VersionInGitRefusal.RoundTripFailed,
            "Fixture.esp does not round-trip through its own source: MISC 000801:Fixture.esp is absent from the rewrite, " +
            "so its records cannot be proven intact."
        },
        {
            "null FormID", WriteNpcWithTheNullFormId, VersionInGitRefusal.RoundTripFailed,
            "Fixture.esp cannot become source: NPC_ 00000000 holds the null FormID, so the plugin is malformed."
        },
    };

    [Theory]
    [MemberData(nameof(PluginsTheGateRefusesNamingARecord))]
    public async Task InitMod_OfAPluginTheGateRefusesNamingARecord_RefusesTheModWithThatCause_CommittingNothing(string _, Action<string> writePlugin, VersionInGitRefusal refusal, string message)
    {
        using var modFolder = new ScratchDirectory("medit-init-gate-refusal-");
        using var dataFolder = new ScratchDirectory("medit-init-gate-refusal-data-");
        var pluginPath = Path.Combine(modFolder, "Fixture.esp");
        writePlugin(pluginPath);

        var loadOrder = SnapshotPlugins.Snapshot(dataFolder, null, GameRelease.Fallout4,
            [new LoadOrderEntry("Fixture.esp", pluginPath, "FixtureMod", 0, Enabled: true, Winning: true)]);
        var result = (await VersionInGitEveryPluginOf.ModAsync(loadOrder, "FixtureMod")).Only();

        Assert.Equal((false, refusal), (result.Applied, result.Refusal));
        Assert.Equal(message, result.Message);
        Assert.False(TestAdapters.Source().IsSourceMod(modFolder));
    }

    [Fact]
    public async Task InitMod_WhoseRewriteHoldsARecordThePluginDoesNot_RefusesNamingThatRecord()
    {
        using var modFolder = new ScratchDirectory("medit-init-extra-record-");
        using var dataFolder = new ScratchDirectory("medit-init-extra-record-data-");
        var plugin = StaleHeaderPlugins.Named(StaleHeaderPlugins.SettingsFileName);
        plugin.WriteInto(modFolder);
        var loadOrder = EmptyMasterStubs.LoadOrderOver(Path.Combine(modFolder, plugin.FileName), "FixtureMod", dataFolder);

        var result = (await VersionInGitEveryPluginOf.ModAsync(loadOrder, "FixtureMod", new ForgedTreeWriteAdapter(DeserializeThenAddAnNpc))).Only();

        Assert.Equal((false, VersionInGitRefusal.RoundTripFailed), (result.Applied, result.Refusal));
        Assert.StartsWith($"{plugin.FileName} does not round-trip through its own source: ", result.Message, StringComparison.Ordinal);
        Assert.Contains("ExtraNpc", result.Message, StringComparison.Ordinal);
    }

    private static async Task<IMod> DeserializeThenAddAnNpc(string folder, CancellationToken cancel)
    {
        var deserialized = await Fallout4WholeMod.Deserialize(folder, cancel);
        deserialized.Npcs.AddNew("ExtraNpc");
        return deserialized;
    }

    private static void WriteNpcWithTheNullFormId(string pluginPath)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName("Fixture.esp"), Fallout4Release.Fallout4);
        mod.Npcs.AddNew("Npc");
        mod.WriteToBinary(pluginPath);
        var bytes = File.ReadAllBytes(pluginPath);
        const int formIdOffset = 12;
        BitConverter.GetBytes(0u).CopyTo(bytes, bytes.AsSpan().LastIndexOf("NPC_"u8) + formIdOffset);
        File.WriteAllBytes(pluginPath, bytes);
    }

    private static (string PluginPath, Door Door) WriteLocalizedPluginWhoseStringsMutagenWritesBesideIt(string modFolder)
    {
        var pluginPath = Path.Combine(modFolder, "Fixture.esp");
        var mod = new Fallout4Mod(ModKey.FromFileName("Fixture.esp"), Fallout4Release.Fallout4);
        var door = mod.Doors.AddNew("MainDoor");
        door.Name = new TranslatedString(Language.English, "The Big Door");
        mod.UsingLocalization = true;
        mod.WriteToBinary(pluginPath);
        return (pluginPath, door);
    }
}

public sealed class MasterPruningRoundTripGateTests
{
    [Fact]
    public async Task VersionInGit_OfAPluginWithAMasterNoRecordUses_AcceptsDespiteThePrunedMaster()
    {
        using var modFolder = new ScratchDirectory("medit-masterprune-");
        using var dataFolder = new ScratchDirectory("medit-masterprune-data-");
        var plugin = UnusedMasterPlugins.Recordless;
        plugin.WriteInto(modFolder);
        var loadOrder = EmptyMasterStubs.LoadOrderOver(Path.Combine(modFolder, plugin.FileName), "UnusedMasterMod", dataFolder);

        var result = (await VersionInGitEveryPluginOf.ModAsync(loadOrder, "UnusedMasterMod")).Only();

        Assert.True(result.Applied, result.Message);
    }
}

public sealed class PluginDiagnosisRoundTripGateTests
{
    [Fact]
    public async Task VersionInGit_OfAMismatchedFnamPlugin_NamesMutagensMishandlingAndNoRecord()
    {
        using var scratch = new RealFixtureScratch(MismatchedFnamPlugin.Plugin);

        var result = await scratch.VersionInGitAsync();

        Assert.False(result.Applied);
        Assert.Equal(VersionInGitRefusal.RoundTripFailed, result.Refusal);
        Assert.Contains("All FNAM strings should be the same", result.Message);
        Assert.Contains("blocked upstream: Mutagen #687", result.Message);
        Assert.Contains("Mutagen mishandles", result.Message);
        Assert.DoesNotContain("EditorID", result.Message);
        Assert.DoesNotContain("FormKey", result.Message);
        Assert.DoesNotContain("malformed", result.Message, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain($"— {PluginDiagnosis.UnknownClass}:", result.Message);
    }

    public static TheoryData<MalformationFixture, VersionInGitRefusal> Malformations() => new()
    {
        { MalformationFixtures.ShortRegion, VersionInGitRefusal.MalformedRepairable },
        { MalformationFixtures.All.Single(f => f.Malformation == "EntryPointParameterOfAnotherType"), VersionInGitRefusal.RoundTripFailed },
    };

    [Theory]
    [MemberData(nameof(Malformations))]
    public async Task VersionInGit_OfAMalformedPlugin_IsRepairableOnlyWhenARepairAnswersIt(MalformationFixture fixture, VersionInGitRefusal refusal)
    {
        using var scratch = new RealFixtureScratch(fixture.Malformed);

        var result = await scratch.VersionInGitAsync();

        Assert.Equal(refusal, result.Refusal);
        Assert.Contains("malformed plugin", result.Message, StringComparison.Ordinal);
        Assert.Contains(fixture.Diagnosis, result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task VersionInGit_WhenMutagenFailsAtOneRecord_NamesThatRecordNotAnotherMalformedOne()
    {
        using var scratch = new RealFixtureScratch(MalformationFixtures.ShortRegionBesideAWrongCountRace);

        var result = await scratch.VersionInGitAsync();

        Assert.Contains("HarborRace", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("HarborRegion", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task VersionInGit_OfAPluginWithTrailingJunkTheMalformationScanCannotWalk_SaysSoAndDoesNotCallThePluginCorrect()
    {
        using var scratch = new RealFixtureScratch(MismatchedFnamPlugin.Plugin);
        File.AppendAllText(Path.Combine(scratch.ModFolder, MismatchedFnamPlugin.Plugin.FileName), "junk");

        var result = await scratch.VersionInGitAsync();

        Assert.Contains("could not be checked for malformations", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("correct plugin", result.Message, StringComparison.OrdinalIgnoreCase);
        Assert.Contains(scratch.Log, entry => entry.Level == LogLevel.Warning && entry.Message.StartsWith("Could not check", StringComparison.Ordinal));
    }

    [Fact]
    public async Task VersionInGit_WhenMutagenFailsAtNoRecordAndAnotherRecordIsMalformed_DoesNotCallThePluginCorrect()
    {
        using var scratch = new RealFixtureScratch(MismatchedFnamPlugin.PluginWithAShortRegion);

        var result = await scratch.VersionInGitAsync();

        Assert.Contains("Mutagen mishandles", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("correct plugin", result.Message, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("HarborRegion", result.Message, StringComparison.Ordinal);
        Assert.Equal(VersionInGitRefusal.RoundTripFailed, result.Refusal);
    }

    [Fact]
    public async Task VersionInGit_WhenNothingClassifiesTheFailureAndAnotherRecordIsMalformed_NamesThatRecord()
    {
        var plugin = new GeneratedPlugin("Unclassified.esp", RawPlugin.Plugin(RawPlugin.Tes4(0x802, 4),
            RawPlugin.Group("MISC", RawPlugin.Record("MISC", 0x00000800, RawPlugin.EditorId("HarborMisc"), RawPlugin.Subrecord("FULL", "x"u8.ToArray()), OverlongSubrecord)),
            RawPlugin.Group("REGN", RawPlugin.Record("REGN", 0x00000801, RawPlugin.EditorId("HarborRegion"), RawPlugin.Subrecord("RDAT", new byte[6])))));
        using var scratch = new RealFixtureScratch(plugin);

        var result = await scratch.VersionInGitAsync();

        Assert.Contains("HarborRegion", result.Message, StringComparison.Ordinal);
        Assert.Equal(VersionInGitRefusal.RoundTripFailed, result.Refusal);
        Assert.Contains("could not be parsed", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("Mutagen mishandles", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("correct plugin", result.Message, StringComparison.OrdinalIgnoreCase);
    }

    private static readonly byte[] OverlongSubrecord = [.. "DATA"u8.ToArray(), 100, 0, 1, 2];

    private sealed class RealFixtureScratch : IDisposable
    {
        private readonly ScratchDirectory _dataFolder = new("medit-diagnosis-data-");
        private readonly LoadOrderSnapshot _loadOrder;
        private const string Origin = "DiagnosisFixtureMod";

        public ScratchDirectory ModFolder { get; } = new("medit-diagnosis-mod-");

        public RealFixtureScratch(GeneratedPlugin plugin)
        {
            plugin.WriteInto(ModFolder);
            var pluginPath = Path.Combine(ModFolder, plugin.FileName);

            _loadOrder = EmptyMasterStubs.LoadOrderOver(pluginPath, Origin, _dataFolder);
        }

        public List<LogEntry> Log { get; } = [];

        public async Task<PluginInitialized> VersionInGitAsync()
        {
            var holder = new LoadOrderHolder();
            holder.Apply(_loadOrder);
            var handler = TestEditService.Over(holder, logging: logging => logging.AddProvider(new CollectingLoggerProvider(Log)))
                .GetRequiredService<VersionInGitHandler>();
            return (await handler.VersionInGitAsync(ToVersionInGit.In(_loadOrder, Origin))).Only();
        }

        public void Dispose()
        {
            ModFolder.Dispose();
            _dataFolder.Dispose();
        }
    }
}

public sealed class SubrecordInventoryRoundTripGateTests
{
    [Fact]
    public async Task VersionInGit_OfAShortRdatRegionPlugin_RefusesNamingTheRegionAndItsDroppedSignatures()
    {
        using var scratch = new ShortRdatScratch();

        var result = await scratch.VersionInGitAsync();

        Assert.False(result.Applied);
        Assert.Equal(VersionInGitRefusal.MalformedRepairable, result.Refusal);

        Assert.Contains("REGN", result.Message);
        Assert.Contains("01000800", result.Message);
        Assert.Contains("RDMP", result.Message);
        Assert.Contains("ANAM", result.Message);
        Assert.Contains("RDMO", result.Message);
        Assert.Contains("RDSA", result.Message);
        Assert.False(TestAdapters.Source().IsSourceMod(scratch.ModFolder));
    }

    private sealed class ShortRdatScratch : IDisposable
    {
        private readonly ScratchDirectory _dataFolder = new("medit-shortrdat-data-");
        private readonly LoadOrderSnapshot _loadOrder;

        public ScratchDirectory ModFolder { get; } = new("medit-shortrdat-");

        public ShortRdatScratch()
        {
            var plugin = ShortRdatRegionPlugin.Plugin;
            plugin.WriteInto(ModFolder);
            var pluginPath = Path.Combine(ModFolder, plugin.FileName);

            _loadOrder = EmptyMasterStubs.LoadOrderOver(pluginPath, "ShortRdatMod", _dataFolder);
        }

        public async Task<PluginInitialized> VersionInGitAsync() =>
            (await VersionInGitEveryPluginOf.ModAsync(_loadOrder, "ShortRdatMod")).Only();

        public void Dispose()
        {
            ModFolder.Dispose();
            _dataFolder.Dispose();
        }
    }
}

public sealed class DeletedRecordVersionInGitTests
{
    private static readonly FormKey Npc = new(ModKey.FromFileName(VersionedDeletedRecord.Fixture.Name), 0x800);

    private static byte[] Written(Action<string> write)
    {
        using var scratch = new ScratchDirectory("medit-deleted-record-plugin-");
        var path = Path.Combine(scratch, VersionedDeletedRecord.Fixture.Name);
        write(path);
        return File.ReadAllBytes(path);
    }

    public static TheoryData<string, Func<byte[]>, Func<byte[]>> DeletedRecordsHoldingFields => new()
    {
        {
            "an NPC",
            () => Written(path => DeletedNpcPlugin.WriteHoldingEveryField(path, Npc)),
            () => Written(path => DeletedNpcPlugin.WriteEmpty(path, Npc))
        },
        {
            "a reference its cell embeds, holding its base record and an EditorID",
            () => DeletedReferencePlugin.Bytes(VersionedDeletedRecord.Fixture.Name, ("EDID", "Reference\0"u8.ToArray())),
            () => DeletedReferencePlugin.Bytes(VersionedDeletedRecord.Fixture.Name)
        },
        {
            "a compressed cell holding a reference",
            () => DeletedCellPlugin.CompressedHoldingFields(VersionedDeletedRecord.Fixture.Name),
            () => DeletedCellPlugin.Empty(VersionedDeletedRecord.Fixture.Name)
        },
    };

    [Theory]
    [MemberData(nameof(DeletedRecordsHoldingFields))]
    public void ADeletedRecordHoldingFields_IsVersionedInGitAsItsHeaderAlone(string _, Func<byte[]> holdingFields, Func<byte[]> asADeleteLeavesIt)
    {
        using var versioned = new VersionedDeletedRecord(holdingFields());
        using var expected = new VersionedDeletedRecord(asADeleteLeavesIt());

        Assert.True(versioned.Refusal.Length == 0, versioned.Refusal);
        Assert.Equal(expected.SourceText(), versioned.SourceText());
    }

    [Fact]
    public void ADeletedReferenceHoldingItsBaseRecord_IsVersionedInGitAsItsHeaderAlone()
    {
        using var versioned = new VersionedDeletedRecord(DeletedReferencePlugin.Bytes(VersionedDeletedRecord.Fixture.Name));
        var text = versioned.SourceText();

        Assert.Contains("HarborCell", text, StringComparison.Ordinal);
        Assert.DoesNotContain("\"Base\"", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ADeletedCompressedCellHoldingFields_CompilesFromItsSource_ToAPluginThatReadsBack()
    {
        using var versioned = new VersionedDeletedRecord(DeletedCellPlugin.CompressedHoldingFields(VersionedDeletedRecord.Fixture.Name));
        Assert.True(versioned.Refusal.Length == 0, versioned.Refusal);

        var compiled = (await TestEditService.CompileHandler(versioned.Holder).CompileAsync([VersionedDeletedRecord.Fixture])).Value();

        Assert.Empty(compiled.Refused);
        Assert.Single(compiled.Applied);
    }
}

public sealed class LosslessShapeVersionInGitTests
{
    public static TheoryData<GameRelease, string, byte[], string> Shapes => LosslessShapes.All;

    [Theory]
    [MemberData(nameof(Shapes))]
    public async Task VersionInGit_OfAShapeMutagenReadsWithoutLoss_LandsASourceThatHoldsWhatTheRecordHeld(GameRelease release, string _, byte[] plugin, string held)
    {
        using var folder = new ScratchDirectory("medit-lossless-shape-");
        var path = Path.Combine(folder, LosslessShapes.Plugin.FileName);
        await File.WriteAllBytesAsync(path, plugin);

        using var versioned = await PluginOfItsOwnMod.VersionedAsync(release, path, folder);

        var source = string.Concat(Directory.EnumerateFiles(versioned.Source, "*", SearchOption.AllDirectories).Select(File.ReadAllText));
        Assert.Contains(held, string.Concat(source.Where(c => !char.IsWhiteSpace(c))), StringComparison.Ordinal);
    }
}
