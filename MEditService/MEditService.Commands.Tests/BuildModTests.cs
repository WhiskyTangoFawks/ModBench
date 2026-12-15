using System.Text;
using MEditService.Commands.Build;
using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.ModFolderAdapter;
using MEditService.RecordIndex.Queries;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;

namespace MEditService.Commands.Tests;

public sealed class BuildModHandlerTests : IDisposable
{
    private const string ModName = "Mod";
    private const string Plugin = "Fixture.esp";
    private const string ExclusionMark = ".excluded";
    private const string Remote = "https://example.com/mod.git";

    private static readonly InstanceToBuild NoArchives = new(ExclusionMark, Archives: null);

    private readonly ScratchDirectory _root = new("medit-build-handler-");
    private readonly LoadOrderHolder _holder = new();
    private readonly HandedWrites _index = HandedWrites.Create();

    public void Dispose() => _root.Dispose();

    private string ModFolder => Path.Combine(_root, "mods", ModName);

    private string BuildFolder => Path.Combine(_root, "build", ModName);

    private const string SourceFolderName = "Mod Source";

    private string SourceFolder => Path.Combine(_root, "source", SourceFolderName);

    [Fact]
    public async Task ACopy_WritesEachFileOfAFolderAndAFileItNames_ReplacingOneThatHeldOtherBytes_AndLeavesTheRest()
    {
        WriteSource(("textures/a.dds", "a"), ("textures/deep/b.dds", "b"), ("meshes/c.nif", "c"), ("meshes/d.nif", "d"));
        WriteInFolder("textures/a.dds", "changed in the folder");
        WriteInFolder("notes.txt", "mine");

        var built = await Landed(Copy("textures", "meshes/c.nif"));

        Assert.Equal([("meshes/c.nif", "c"), ("notes.txt", "mine"), ("textures/a.dds", "a"), ("textures/deep/b.dds", "b")], FilesIn(ModFolder));
        Assert.Null(built.Failure);
    }

    [Fact]
    public async Task ACopy_LeavesUnwrittenEachFileAtAPathTheManifestIgnores_OrInAnIgnoredFolder_InAnyCase_AnsweringEach()
    {
        WriteSource(("F4SE/Plugins/Game.mem", "from the source"), ("logs/run.log", "from the source"), ("meshes/c.nif", "c"));
        WriteInFolder("F4SE/Plugins/Game.mem", "the game wrote this");

        var built = await Landed(Copy("F4SE", "logs", "meshes") with { Ignore = ["f4se/plugins/game.mem", "LOGS"] });

        Assert.Equal([("F4SE/Plugins/Game.mem", "the game wrote this"), ("meshes/c.nif", "c")], FilesIn(ModFolder));
        Assert.Equal(["F4SE/Plugins/Game.mem", "logs/run.log"], built.Ignored);
        Assert.Equal(["meshes/c.nif"], built.Made);
    }

    [Fact]
    public async Task APack_LeavesUnpackedAnArchiveAtAPathTheManifestIgnores_AnsweringIt_AndPacksTheRest()
    {
        WriteInFolder("meshes/c.nif", "c");
        WriteInFolder("meshes/d.nif", "d");
        WriteInFolder("Mod - Main.ba2", "the game's own");

        var built = await Landed(Pack(new ArchiveToPack("Mod - Main.ba2", ["meshes/c.nif"]), new ArchiveToPack("Mod - Extra.ba2", ["meshes/d.nif"])) with { Ignore = ["Mod - Main.ba2"] }, Packing);

        Assert.Equal(["Mod - Main.ba2"], built.Ignored);
        Assert.Equal(["Mod - Extra.ba2", "Mod - Main.ba2", "meshes/c.nif"], FilesIn(ModFolder).Select(file => file.Path));
        Assert.Equal("the game's own", File.ReadAllText(Path.Combine(ModFolder, "Mod - Main.ba2")));
        Assert.Equal(["Mod - Extra.ba2"], built.Made);
    }

    [Fact]
    public async Task AnUnpack_WritesEachFileItNamesIntoTheFolder_ByItsPathInTheArchive_AndLeavesTheRest()
    {
        ArchiveInSource("Mod - Main.ba2", ("meshes/c.nif", "c"), ("meshes/d.nif", "d"), ("scripts/a.pex", "a"));

        var built = await Landed(Unpack(new ArchiveToUnpack("Mod - Main.ba2", ["meshes/c.nif", "scripts/a.pex"])));

        Assert.Equal([("meshes/c.nif", "c"), ("scripts/a.pex", "a")], FilesIn(ModFolder));
        Assert.Equal(["meshes/c.nif", "scripts/a.pex"], built.Made);
        Assert.Null(built.Failure);
    }

    [Fact]
    public async Task AnUnpack_LeavesUnwrittenEachFileTheManifestIgnores_AnsweringIt_AndExcludesWhatTheFolderExcludes()
    {
        ArchiveInSource("Mod - Main.ba2", ("meshes/c.nif", "c"), ("meshes/d.nif", "d"), ("logs/run.log", "log"));
        WriteInFolder("logs/run.log", "the game wrote this");

        var built = await Landed(Unpack(new ArchiveToUnpack("Mod - Main.ba2", ["meshes/c.nif", "meshes/d.nif", "logs/run.log"])) with { Ignore = ["logs"], Exclude = ["meshes/d.nif"] });

        Assert.Equal(["logs/run.log"], built.Ignored);
        Assert.Equal([("logs/run.log", "the game wrote this"), ("meshes/c.nif", "c"), ("meshes/d.nif.excluded", "d")], FilesIn(ModFolder));
    }

    [Fact]
    public async Task AnUnpack_WritesNothingOfAnArchiveThatLacksAFile_NamingTheArchiveAsRefused_AndUnpacksTheRest()
    {
        ArchiveInSource("Mod - Main.ba2", ("meshes/c.nif", "c"));
        ArchiveInSource("Mod - Extra.ba2", ("meshes/d.nif", "d"));

        var built = await Landed(Unpack(new ArchiveToUnpack("Mod - Main.ba2", ["meshes/c.nif", "meshes/none.nif"]), new ArchiveToUnpack("Mod - Extra.ba2", ["meshes/d.nif"])));

        var refused = Assert.Single(built.ArchivesRefused);
        Assert.Equal(("Mod - Main.ba2", ArchiveRefusal.FileNotInArchive), (refused.Item, refused.Refusal));
        Assert.Equal([("meshes/d.nif", "d")], FilesIn(ModFolder));
    }

    [Fact]
    public async Task AnUnpack_RefusesTheModNamingAnArchiveTheSourceFolderLacks_WritingNothing()
    {
        WriteSource(("notes.txt", "n"));

        var result = await Build(Unpack(new ArchiveToUnpack("Mod - Main.ba2", ["meshes/c.nif"])));

        var refused = Assert.Single(result.Refused);
        Assert.Equal(BuildRefusal.SourceUnreadable, refused.Refusal);
        Assert.Contains("Mod - Main.ba2", refused.Message);
        Assert.False(Directory.Exists(ModFolder));
    }

    [Fact]
    public async Task ACompile_LeavesUncompiledAPluginTheManifestIgnores_AnsweringIt()
    {
        await InitializedWithALocalizedPlugin();
        File.Delete(Path.Combine(ModFolder, Plugin));

        var built = await Landed(Compile() with { Ignore = [Plugin] });

        Assert.Equal([Plugin], built.Ignored);
        Assert.Empty(built.Compiled);
        Assert.False(File.Exists(Path.Combine(ModFolder, Plugin)));
    }

    [Fact]
    public async Task ACompile_LeavesUnwrittenAStringsFileTheManifestIgnores_WritingThePlugin_AnsweringTheFile()
    {
        await InitializedWithALocalizedPlugin();
        var strings = Directory.GetFiles(Path.Combine(ModFolder, "Strings")).Select(file => $"Strings/{Path.GetFileName(file)}").Order(StringComparer.Ordinal).ToList();
        var kept = Assert.Single(strings, path => path.EndsWith(".STRINGS", StringComparison.OrdinalIgnoreCase));
        Write(BuildFolder, kept, Encoding.UTF8.GetBytes("the game wrote this"));

        var built = await Landed(Compile() with { Folder = BuildFolder, Ignore = [kept] });

        Assert.Equal("the game wrote this", File.ReadAllText(Path.Combine(BuildFolder, kept)));
        Assert.True(File.Exists(Path.Combine(BuildFolder, Plugin)));
        Assert.Equal([kept], built.Ignored);
        Assert.DoesNotContain(kept, built.Made);
    }

    [Fact]
    public async Task ACopyOfAPathTheSourceFolderDoesNotHold_RefusesTheMod_WritingNothing()
    {
        WriteSource(("meshes/c.nif", "c"));

        var refused = Assert.Single((await Build(Copy("meshes", "textures"))).Refused);

        Assert.Equal(
            (BuildRefusal.SourceUnreadable, $"'{SourceFolder}' holds no 'textures' to build from."), (refused.Refusal, refused.Message));
        Assert.False(Directory.Exists(ModFolder));
    }

    [Fact]
    public async Task ABuildFromASharedSource_SaysWhenItsSourceHoldsChangesNoCommitHolds()
    {
        WriteSource(("meshes/c.nif", "c"));
        Shared();
        GitProbe.Run(Path.Combine(SourceFolder, ".git"), SourceFolder, "update-ref", "refs/remotes/origin/main", "HEAD");
        Write(SourceFolder, "meshes/c.nif", Encoding.UTF8.GetBytes("changed"));

        Assert.True((await Landed(Copy("meshes"))).Uncommitted);
    }

    [Fact]
    public async Task ABuildAtACommitItsRemoteDoesNotHold_SaysSo()
    {
        WriteSource(("meshes/c.nif", "c"));
        Shared();

        Assert.True((await Landed(Copy("meshes"))).Unpushed);
    }

    [Fact]
    public async Task ACompileOfTwoPluginsWhoseNamesDifferInCaseAlone_RefusesEachByName()
    {
        WriteSource(("meshes/c.nif", "c"));

        var built = await Landed(new ModToBuild(ModName, SourceFolder, ModFolder, new BuildStep.Compile(["Fixture.esp", "fixture.esp"])));

        Assert.Equal(
            [
                ("Fixture.esp", CompileRefusal.TwinPluginSources,
                    "Fixture.esp cannot be compiled: the plugin sources 'Fixture.esp' and 'fixture.esp' differ only in case, and one mod folder cannot hold them on Windows."),
                ("fixture.esp", CompileRefusal.TwinPluginSources,
                    "fixture.esp cannot be compiled: the plugin sources 'Fixture.esp' and 'fixture.esp' differ only in case, and one mod folder cannot hold them on Windows."),
            ],
            built.Refused.Select(refused => (refused.Item.Name, refused.Refusal, refused.Message)));
        Assert.False(Directory.Exists(ModFolder));
    }

    [Fact]
    public async Task ACompileOfTwinsWithNoPluginSource_RefusesEachOnce_AsTwins()
    {
        await InitializedWithALocalizedPlugin();

        var built = await Landed(new ModToBuild(ModName, SourceFolder, ModFolder, new BuildStep.Compile(["Other.esp", "other.esp"])));

        Assert.Equal(
            [("Other.esp", CompileRefusal.TwinPluginSources), ("other.esp", CompileRefusal.TwinPluginSources)],
            built.Refused.Select(refused => (refused.Item.Name, refused.Refusal)));
    }

    [Fact]
    public async Task ACompileOfAPluginWithNoPluginSource_RefusesIt_NamingTheBuildFileAndThePlugin_AndCompilesTheRest()
    {
        await InitializedWithALocalizedPlugin();

        var built = await Landed(new ModToBuild(ModName, SourceFolder, BuildFolder, new BuildStep.Compile([Plugin, "Other.esp"])));

        var refused = Assert.Single(built.Refused);
        Assert.Equal(
            ("Other.esp", CompileRefusal.NoSource, $"The build file's compile step names Other.esp, and '{SourceFolder}' holds no plugin source for it."),
            (refused.Item.Name, refused.Refusal, refused.Message));
        Assert.Equal([Plugin], built.Compiled.Select(plugin => plugin.Name));
    }

    [Fact]
    public async Task ACopy_WritesAnExcludedFile_AndEachFileOfAnExcludedFolder_UnderTheExclusionMarkHanded()
    {
        WriteSource(("textures/a.dds", "a"), ("textures/b.dds", "b"), ("meshes/deep/c.nif", "c"));

        await Landed(Copy("textures", "meshes") with { Exclude = ["Textures/A.dds", "meshes"] });

        Assert.Equal([("meshes.excluded/deep/c.nif", "c"), ("textures/a.dds.excluded", "a"), ("textures/b.dds", "b")], FilesIn(ModFolder));
    }

    [Fact]
    public async Task APackTakingAFileItsFolderDoesNotHold_RefusesTheMod_WritingNothing()
    {
        WriteInFolder("meshes/c.nif", "c");

        var refused = Assert.Single((await Build(Pack(new ArchiveToPack("Mod - Main.ba2", ["meshes/c.nif", "a.txt"])), Packing)).Refused);

        Assert.Equal(
            (BuildRefusal.ArchiveFileNotInFolder, "'Mod - Main.ba2' takes 'a.txt', which its folder does not hold."),
            (refused.Refusal, refused.Message));
        Assert.Equal([("meshes/c.nif", "c")], FilesIn(ModFolder));
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task AFileThatCannotBeReadAfterTheFirstWrite_LandsTheCopyWithThatFailure()
    {
        WriteSource(("a.txt", "a"), ("z.txt", "z"));
        WriteInFolder("a.txt", "changed in the folder");
        var held = Path.Combine(SourceFolder, "z.txt");
        FileModes.Set(held, "000");
        ModBuilt built;
        try
        {
            built = await Landed(Copy("a.txt", "z.txt"));
        }
        finally
        {
            FileModes.Set(held, "600");
        }

        Assert.StartsWith("The build stopped at its copy, as a file could not be read or written: ", built.Failure, StringComparison.Ordinal);
        Assert.Contains("z.txt", built.Failure, StringComparison.Ordinal);
        Assert.Empty(built.Made);
    }

    [Fact]
    public async Task APack_PacksEachArchiveFromTheLooseFilesInItsFolder_TexturesAsTheTexturesVariant_AndTakesOutEachLooseFileItPacked()
    {
        WriteInFolder("meshes/c.nif", "c");
        WriteInFolder("readme.txt", "loose");
        Write(ModFolder, "textures/a.dds", Dds.Dxt1(8, 8, 1).File);

        var built = await Landed(Pack(new ArchiveToPack("Mod - Main.ba2", ["Meshes/C.nif"]), new ArchiveToPack("Mod - Textures.ba2", ["textures/a.dds"])), Packing);

        Assert.Empty(built.ArchivesRefused);
        Assert.Equal(["Mod - Main.ba2", "Mod - Textures.ba2", "readme.txt"], FilesIn(ModFolder).Select(file => file.Path));
        Assert.Empty(Directory.GetDirectories(ModFolder));
        Assert.Equal(["Mod - Main.ba2", "Mod - Textures.ba2"], built.Made);
        Assert.Equal("GNRL", Encoding.ASCII.GetString(File.ReadAllBytes(Path.Combine(ModFolder, "Mod - Main.ba2")), 8, 4));
        Assert.Equal("DX10", Encoding.ASCII.GetString(File.ReadAllBytes(Path.Combine(ModFolder, "Mod - Textures.ba2")), 8, 4));
    }

    [Fact]
    public async Task AGameWhoseTableNamesNoArchiveVariant_RefusesEachArchive_LeavingItsLooseFiles()
    {
        WriteInFolder("meshes/c.nif", "c");

        var built = await Landed(Pack(new ArchiveToPack("Mod - Main.ba2", ["meshes/c.nif"])));

        var refused = Assert.Single(built.ArchivesRefused);
        Assert.Equal(("Mod - Main.ba2", ArchiveRefusal.VariantNotWritten), (refused.Item, refused.Refusal));
        Assert.Equal([("meshes/c.nif", "c")], FilesIn(ModFolder));
        Assert.Empty(built.Made);
    }

    [Fact]
    public async Task APack_LeavesInItsFolderALooseFileItPacksAtAPathTheManifestIgnores()
    {
        WriteInFolder("meshes/c.nif", "c");
        WriteInFolder("logs/run.log", "the game wrote this");

        await Landed(Pack(new ArchiveToPack("Mod - Main.ba2", ["meshes/c.nif", "logs/run.log"])) with { Ignore = ["logs"] }, Packing);

        Assert.Equal(["Mod - Main.ba2", "logs/run.log"], FilesIn(ModFolder).Select(file => file.Path));
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task APack_WhoseLooseFileCannotBeTakenOut_StopsTheBuild_NamingIt()
    {
        WriteInFolder("meshes/c.nif", "c");
        var held = Path.Combine(ModFolder, "meshes");
        FileModes.Set(held, "500");
        ModBuilt built;
        try
        {
            built = await Landed(Pack(new ArchiveToPack("Mod - Main.ba2", ["meshes/c.nif"])), Packing);
        }
        finally
        {
            FileModes.Set(held, "700");
        }

        Assert.StartsWith("The build stopped at its pack, as a loose file it packed could not be taken out: ", built.Failure, StringComparison.Ordinal);
        Assert.Contains("c.nif", built.Failure, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ACompiledPlugin_AndItsStrings_AreMade()
    {
        await InitializedWithALocalizedPlugin();

        var built = await Landed(Compile() with { Folder = BuildFolder });

        var stringsFiles = Directory.GetFiles(Path.Combine(BuildFolder, "Strings")).Select(file => $"Strings/{Path.GetFileName(file)}");
        Assert.Equal(
            [.. new[] { Plugin }.Concat(stringsFiles).Order(StringComparer.Ordinal)],
            built.Made);
    }

    [Fact]
    public async Task ACompileIntoAFolderOfItsOwn_HoldsNoPluginAsWritten_AndHandsTheRecordIndexNothing()
    {
        await InitializedWithALocalizedPlugin();

        await Landed(Compile() with { Folder = BuildFolder });

        Assert.Equal(("writing  | written ", 0), (string.Join(" | ", _index.Steps), _index.Hands.Count));
    }

    [Fact]
    public async Task AFreshClone_WhoseLoadOrderHoldsNoneOfItsPlugins_CompilesEachPluginFromItsSource()
    {
        await InitializedWithALocalizedPlugin();
        Directory.Delete(ModFolder, recursive: true);
        _holder.Apply(SnapshotPlugins.Snapshot(_root, _root, GameRelease.Fallout4, []));

        var built = await Landed(Compile());

        Assert.Equal([Plugin], built.Compiled.Select(plugin => plugin.Name));
    }

    [Fact]
    public async Task AFreshClone_CompilesAPluginWithTheMasterItsStepCompiles()
    {
        const string master = "Master.esp", dependent = "Dependent.esp";
        var onDisk = await InitializedWithAMasterAndItsDependent(master, dependent);
        Directory.Delete(ModFolder, recursive: true);
        _holder.Apply(SnapshotPlugins.Snapshot(DataFolder, _root, GameRelease.Fallout4, onDisk));

        var built = await Landed(new ModToBuild(ModName, SourceFolder, ModFolder, new BuildStep.Compile([dependent, master])));

        Assert.Empty(built.Refused);
        Assert.Equal([dependent, master], built.Compiled.Select(plugin => plugin.Name).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task AFreshClone_ListsAMasterItsStepCompilesAtItsPlaceInPluginOrder_BeforeAMasterOnDiskThatLoadsLater()
    {
        const string master = "Master.esp", dependent = "Dependent.esp";
        var onDisk = await InitializedWithAMasterAndItsDependent(master, dependent);
        Directory.Delete(ModFolder, recursive: true);
        _holder.Apply(SnapshotPlugins.Snapshot(DataFolder, _root, GameRelease.Fallout4, onDisk, pluginOrder: ["Base.esm", master, dependent, "Later.esp"]));

        await Landed(new ModToBuild(ModName, SourceFolder, ModFolder, new BuildStep.Compile([dependent, master])));

        using var compiled = Fallout4Mod.CreateFromBinaryOverlay(new ModPath(ModKey.FromFileName(dependent), Path.Combine(ModFolder, dependent)), Fallout4Release.Fallout4);
        Assert.Equal(["Base.esm", master, "Later.esp"], compiled.MasterReferences.Select(reference => reference.Master.FileName.String));
    }

    [Fact]
    public async Task ADecompile_ReplacesThePluginSourceOfAPluginInTheSourceFolder_AnsweringWhereItMovedTheOld_AndTheCompileAfterBuildsIt()
    {
        await InitializedWithALocalizedPlugin();
        var replacement = new Fallout4Mod(ModKey.FromFileName(Plugin), Fallout4Release.Fallout4);
        replacement.Doors.AddNew("ReplacingDoor");
        replacement.WriteToBinary(Path.Combine(SourceFolder, Plugin));

        var decompiled = await Landed(new ModToBuild(ModName, SourceFolder, BuildFolder, new BuildStep.Decompile([Plugin])));
        await Landed(Compile() with { Folder = BuildFolder });

        var replaced = Assert.Single(decompiled.Replaced);
        Assert.Equal(($"plugin-source/{Plugin}", Plugin), (replaced.Path, Path.GetFileName(replaced.Aside)));
        using var compiled = Fallout4Mod.CreateFromBinaryOverlay(new ModPath(ModKey.FromFileName(Plugin), Path.Combine(BuildFolder, Plugin)), Fallout4Release.Fallout4);
        Assert.Equal(["ReplacingDoor"], compiled.Doors.Select(door => door.EditorID));
    }

    [Fact]
    public async Task ADecompile_HoldsEachPluginOfTheModAsWrittenFromBeforeItTouchesTheDisk_AndHandsEachItWroteToReadBack()
    {
        await InitializedWithALocalizedPlugin();
        new Fallout4Mod(ModKey.FromFileName(Plugin), Fallout4Release.Fallout4).WriteToBinary(Path.Combine(SourceFolder, Plugin));
        var steps = _index.Steps.Count;
        var tree = Path.Combine(SourceFolder, "plugin-source", Plugin);
        string[] Files() => [.. Directory.EnumerateFiles(tree, "*", SearchOption.AllDirectories).Order(StringComparer.Ordinal)];
        var before = Files();
        string[]? treeWhenBegun = null;
        _index.WhenWriting = () => treeWhenBegun = Files();

        await Landed(new ModToBuild(ModName, SourceFolder, ModFolder, new BuildStep.Decompile([Plugin])));

        Assert.Equal([HandedPlugin.ReadBackSource(new PluginAddress(Plugin, ModName))], Assert.Single(_index.Hands).Require());
        var plugin = $"{Plugin} ({ModName})";
        Assert.Equal($"writing {plugin} | hand {plugin} | written {plugin}", string.Join(" | ", _index.Steps.Skip(steps)));
        Assert.Equal(before, treeWhenBegun);
        Assert.NotEqual(before, Files());
    }

    [Fact]
    public async Task ADecompileTheRecordIndexDoesNotReadBack_StopsTheBuild_SayingWhy()
    {
        await InitializedWithALocalizedPlugin();
        new Fallout4Mod(ModKey.FromFileName(Plugin), Fallout4Release.Fallout4).WriteToBinary(Path.Combine(SourceFolder, Plugin));
        _index.Answer = _ => Task.FromResult<string?>("the record index could not read it.");

        var built = await Landed(Decompile());

        Assert.Equal("The build stopped at its decompile: the record index could not read it.", built.Failure);
    }

    [Fact]
    public async Task ADecompileTheRecordIndexDoesNotReadBack_StopsOnlyTheBuildOfItsOwnMod()
    {
        var other = Another("Other");
        await InitializedWithLocalizedPlugins(new SourceMod(ModName, ModFolder, SourceFolder, Plugin), other);
        new Fallout4Mod(ModKey.FromFileName(Plugin), Fallout4Release.Fallout4).WriteToBinary(Path.Combine(SourceFolder, Plugin));
        new Fallout4Mod(ModKey.FromFileName(other.Plugin), Fallout4Release.Fallout4).WriteToBinary(Path.Combine(other.SourceFolder, other.Plugin));
        Dictionary<string, string> unread = new() { [other.Name] = "it could not read it." };
        _index.Answer = written => Task.FromResult(unread.GetValueOrDefault(Assert.Single(written.Require()).Plugin.Origin));

        var built = await Build(
            [Decompile(), new ModToBuild(other.Name, other.SourceFolder, Path.Combine(_root, "build", other.Name), new BuildStep.Decompile([other.Plugin]))]);

        Assert.Equal<(string, string?)>(
            [(ModName, null), (other.Name, "The build stopped at its decompile: it could not read it.")],
            built.Applied.Select(mod => (mod.Mod, mod.Failure)).Order());
    }

    [Fact]
    public async Task AReadBackAfterACommandStep_HandsEachPluginTheModSourcesPluginSourceHoldsToReadBack_OneTheStepMadeToo()
    {
        await InitializedWithALocalizedPlugin();
        Directory.CreateDirectory(Path.Combine(SourceFolder, "plugin-source", "Made.esp"));

        var unread = await Unread();

        Assert.Null(unread);
        Assert.Equal(
            [HandedPlugin.ReadBackSource(new PluginAddress(Plugin, ModName)), HandedPlugin.ReadBackSource(new PluginAddress("Made.esp", ModName))],
            Assert.Single(_index.Hands).Require());
    }

    [Fact]
    public async Task AReadBackAfterACommandStep_HandsAPluginTheModSourcesWithNoPluginSource_ToReadBackFromItsBinary()
    {
        await InitializedWithALocalizedPlugin();
        var provider = new PluginProvider.FromMod(ModName, ModFolder, SourceFolder);
        _holder.Apply(SnapshotPlugins.Snapshot(DataFolder, _root, GameRelease.Fallout4, [.. new[] { Plugin, "Patch.esp" }.Select((plugin, place) =>
            new LoadOrderEntry(plugin, Path.Combine(ModFolder, plugin), ModName, place, Enabled: true, Winning: true, NamedProvider: provider))]));

        var unread = await Unread();

        Assert.Null(unread);
        Assert.Equal(
            [HandedPlugin.ReadBack(new PluginAddress("Patch.esp", ModName)), HandedPlugin.ReadBackSource(new PluginAddress(Plugin, ModName))],
            Assert.Single(_index.Hands).Require());
    }

    [Fact]
    public async Task AReadBackTheRecordIndexDoesNotHold_AnswersWhy()
    {
        await InitializedWithALocalizedPlugin();
        _index.Answer = _ => Task.FromResult<string?>("the record index could not read it.");

        var unread = await Unread();

        Assert.Equal("the record index could not read it.", unread);
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task AReadBackOfPluginSourceThatCannotBeListed_AnswersWhy_HandingNothing()
    {
        await InitializedWithALocalizedPlugin();
        var sources = Path.Combine(SourceFolder, "plugin-source");
        FileModes.Set(sources, "000");
        try
        {
            var unread = await Unread();

            Assert.Contains(sources, unread, StringComparison.Ordinal);
            Assert.Empty(_index.Hands);
        }
        finally
        {
            FileModes.Set(sources, "700");
        }
    }

    [Fact]
    public async Task ADecompileOfALocalizedPlugin_ReadsItsTextFromTheStringsFilesBesideItInTheSourceFolder()
    {
        await InitializedWithALocalizedPlugin();
        LocalizedInSource("The Other Door");

        await Landed(Decompile());

        Assert.Contains(SourceFilesOf(Plugin), file => File.ReadAllText(file).Contains("The Other Door", StringComparison.Ordinal));
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task ADecompileWhoseStringsFolderCannotBeListed_RefusesTheModAsUnreadable()
    {
        await InitializedWithALocalizedPlugin();
        LocalizedInSource("The Other Door");
        var strings = Path.Combine(SourceFolder, "Strings");
        FileModes.Set(strings, "000");
        BuildResult built;
        try
        {
            built = await Build(Decompile());
        }
        finally
        {
            FileModes.Set(strings, "700");
        }

        Assert.Equal(BuildRefusal.SourceUnreadable, Assert.Single(built.Refused).Refusal);
    }

    [Fact]
    public async Task ADecompileOfALocalizedPluginWhoseStringsTheSourceFolderLacks_IsRefusedNamingOnlyTheSourceFolder_ThoughTheGameLoadsItsOtherCopysStrings()
    {
        await InitializedWithALocalizedPlugin();
        var held = _holder.Require();
        _holder.Apply(new LoadOrderSnapshot(
            held.DataFolderPath, held.InstanceRoot, held.GameRelease, held.Plugins, [.. held.Active.Select(plugin => plugin.Key)], [], [], [],
            [.. Directory.GetFiles(Path.Combine(ModFolder, "Strings")).Select(HandedStrings.Stamped)], [], held.StringsLanguage));
        LocalizedInSource("The Other Door");
        Directory.Delete(Path.Combine(SourceFolder, "Strings"), recursive: true);

        var refused = Assert.Single((await Build(Decompile())).Refused);

        Assert.Equal(BuildRefusal.NotDecompiled, refused.Refusal);
        Assert.EndsWith($"was not found loose or in an archive in {SourceFolder}. Restore the file, then try again.", refused.Message);
    }

    [Fact]
    public async Task ADecompileRefusingItsSecondPlugin_WritesNoPluginSource()
    {
        await InitializedWithALocalizedPlugin();
        var replacement = new Fallout4Mod(ModKey.FromFileName(Plugin), Fallout4Release.Fallout4);
        replacement.Doors.AddNew("ReplacingDoor");
        replacement.WriteToBinary(Path.Combine(SourceFolder, Plugin));
        var before = SourceFilesOf(Plugin);

        var refused = Assert.Single((await Build(new ModToBuild(ModName, SourceFolder, ModFolder, new BuildStep.Decompile([Plugin, "Missing.esp"])))).Refused);

        Assert.Equal((BuildRefusal.NotDecompiled, $"'{SourceFolder}' holds no 'Missing.esp' to decompile."), (refused.Refusal, refused.Message));
        Assert.Equal(before, SourceFilesOf(Plugin));
        Assert.Equal(["plugin-source"], Directory.GetDirectories(SourceFolder).Select(Path.GetFileName).Where(name => name != ".git"));
    }

    [Fact]
    public async Task ACopy_NamesEachFileItWrote()
    {
        WriteSource(("textures/a.dds", "a"), ("meshes/c.nif", "c"));

        var result = await Build(Copy("textures", "meshes/c.nif"));

        WrittenPaths.Cover(result.Written, Path.Combine(ModFolder, "textures", "a.dds"), Path.Combine(ModFolder, "meshes", "c.nif"));
        WrittenPaths.Within(result.Written, Path.Combine(_root, "mods"));
    }

    [Fact]
    public async Task ACompile_WritesThePluginAndItsStringsIntoTheFolderHanded_ThoughTheLoadOrderHoldsThePluginElsewhere_NamingEach()
    {
        await InitializedWithALocalizedPlugin();

        var result = await Build(Compile() with { Folder = BuildFolder });

        WrittenPaths.Cover(result.Written, [Path.Combine(BuildFolder, Plugin), .. Directory.GetFiles(Path.Combine(BuildFolder, "Strings"))]);
        WrittenPaths.Within(result.Written, BuildFolder);
    }

    private string[] SourceFilesOf(string plugin) =>
        [.. Directory.GetFiles(Path.Combine(SourceFolder, "plugin-source", plugin), "*", SearchOption.AllDirectories).Order(StringComparer.Ordinal)];

    private Task InitializedWithALocalizedPlugin() => InitializedWithLocalizedPlugins(new SourceMod(ModName, ModFolder, SourceFolder, Plugin));

    private sealed record SourceMod(string Name, string ModFolder, string SourceFolder, string Plugin);

    private SourceMod Another(string name) =>
        new(name, Path.Combine(_root, "mods", name), Path.Combine(_root, "source", name), $"{name}.esp");

    private async Task InitializedWithLocalizedPlugins(params SourceMod[] mods)
    {
        var entries = mods.Select((mod, place) =>
        {
            var plugin = Path.Combine(Directory.CreateDirectory(mod.ModFolder).FullName, mod.Plugin);
            var written = new Fallout4Mod(ModKey.FromFileName(mod.Plugin), Fallout4Release.Fallout4);
            written.Doors.AddNew("FixtureDoor").Name = new TranslatedString(Language.English, "The Big Door");
            written.UsingLocalization = true;
            written.WriteToBinary(plugin);
            var provider = new PluginProvider.FromMod(mod.Name, mod.ModFolder, mod.SourceFolder);
            return new LoadOrderEntry(mod.Plugin, plugin, mod.Name, place, Enabled: true, Winning: true, NamedProvider: provider);
        }).ToList();
        _holder.Apply(SnapshotPlugins.Snapshot(DataFolder, _root, GameRelease.Fallout4, entries));
        var versioned = (await TestEditService.VersionInGitHandler(_holder).VersionInGitAsync([.. mods.Select(mod => new ModToVersionInGit(
            mod.Name, mod.ModFolder, new SourceFolderContents(mod.SourceFolder, SourceModIn.NewRepository, [], SourceInits.BuildFile), Commit: true))])).Value();
        Assert.Equal(mods.Length, versioned.Applied.Count);
    }

    private string DataFolder => Directory.CreateDirectory(Path.Combine(_root, "Data")).FullName;

    private async Task<IReadOnlyList<LoadOrderEntry>> InitializedWithAMasterAndItsDependent(string master, string dependent)
    {
        LoadOrderEntry InData(Fallout4Mod mod, int line)
        {
            var path = Path.Combine(DataFolder, mod.ModKey.FileName);
            mod.WriteToBinary(path);
            return new LoadOrderEntry(mod.ModKey.FileName, path, PluginOrigin.DataDirectory, line, Enabled: true, Winning: true);
        }

        var baseMod = new Fallout4Mod(ModKey.FromFileName("Base.esm"), Fallout4Release.Fallout4);
        var baseDoor = baseMod.Doors.AddNew("BaseDoor");
        var laterMod = new Fallout4Mod(ModKey.FromFileName("Later.esp"), Fallout4Release.Fallout4);
        var laterDoor = laterMod.Doors.AddNew("LaterDoor");
        LoadOrderEntry[] onDisk = [InData(baseMod, 0), InData(laterMod, 3)];
        Directory.CreateDirectory(ModFolder);
        var masterMod = new Fallout4Mod(ModKey.FromFileName(master), Fallout4Release.Fallout4);
        var door = masterMod.Doors.AddNew("MasterDoor");
        masterMod.WriteToBinary(Path.Combine(ModFolder, master));
        var dependentMod = new Fallout4Mod(ModKey.FromFileName(dependent), Fallout4Release.Fallout4);
        dependentMod.Doors.GetOrAddAsOverride(baseDoor).EditorID = "OverriddenBaseDoor";
        dependentMod.Doors.GetOrAddAsOverride(door).EditorID = "OverriddenDoor";
        dependentMod.Doors.GetOrAddAsOverride(laterDoor).EditorID = "OverriddenLaterDoor";
        dependentMod.WriteToBinary(Path.Combine(ModFolder, dependent));
        var provider = new PluginProvider.FromMod(ModName, ModFolder, SourceFolder);
        _holder.Apply(SnapshotPlugins.Snapshot(DataFolder, _root, GameRelease.Fallout4,
            [.. onDisk, .. new[] { master, dependent }.Select((plugin, place) =>
                new LoadOrderEntry(plugin, Path.Combine(ModFolder, plugin), ModName, place + 1, Enabled: true, Winning: true, NamedProvider: provider))]));
        var versioned = (await TestEditService.VersionInGitHandler(_holder).VersionInGitAsync([new ModToVersionInGit(
            ModName, ModFolder, new SourceFolderContents(SourceFolder, SourceModIn.NewRepository, [], SourceInits.BuildFile), Commit: true)])).Value();
        Assert.Single(versioned.Applied);
        return onDisk;
    }

    private ModToBuild Copy(params string[] paths) => new(ModName, SourceFolder, ModFolder, new BuildStep.Copy(paths));

    private ModToBuild Compile() => new(ModName, SourceFolder, ModFolder, new BuildStep.Compile([Plugin]));

    private ModToBuild Decompile() => new(ModName, SourceFolder, BuildFolder, new BuildStep.Decompile([Plugin]));

    private void LocalizedInSource(string doorName)
    {
        var replacement = new Fallout4Mod(ModKey.FromFileName(Plugin), Fallout4Release.Fallout4) { UsingLocalization = true };
        replacement.Doors.AddNew("ReplacingDoor").Name = new TranslatedString(Language.English, doorName);
        replacement.WriteToBinary(Path.Combine(SourceFolder, Plugin));
    }

    private ModToBuild Unpack(params ArchiveToUnpack[] archives) => new(ModName, SourceFolder, ModFolder, new BuildStep.Unpack(archives));

    private void ArchiveInSource(string path, params (string Path, string Text)[] files)
    {
        var refusal = new ArchivePacker(new ModFolderRepository()).Pack(TestMarks.Unheld,
            SourceFolder, path, [.. files.Select(file => new ArchiveFile(file.Path, () => new MemoryStream(Encoding.UTF8.GetBytes(file.Text))))],
            new Ba2Variant(1, Ba2Contents.General, Compressed: false));
        Assert.Null(refusal);
    }

    private ModToBuild Pack(params ArchiveToPack[] archives) => new(ModName, SourceFolder, ModFolder, new BuildStep.Pack(archives));

    private async Task<ModBuilt> Landed(ModToBuild mod, InstanceToBuild? instance = null)
    {
        var result = await Build(mod, instance);
        Assert.Empty(result.Refused);
        return Assert.Single(result.Applied);
    }

    private Task<BuildResult> Build(ModToBuild mod, InstanceToBuild? instance = null) => Build([mod], instance);

    private async Task<BuildResult> Build(IReadOnlyList<ModToBuild> mods, InstanceToBuild? instance = null)
    {
        if (_holder.Held is null) _holder.Apply(SnapshotPlugins.Snapshot(_root, _root, GameRelease.Fallout4, []));
        return (await TestEditService.BuildModHandler(_holder, index: _index.Queries).BuildAsync(mods, instance ?? NoArchives)).Value();
    }

    private async Task<string?> Unread() =>
        (await TestEditService.Over(_holder, index: _index.Queries).GetRequiredService<ReadBackBuildSourceHandler>().ReadBackAsync(ModName, SourceFolder)).Failure;

    private static readonly InstanceToBuild Packing = new(ExclusionMark, new ArchiveVariants(
        new Ba2Variant(1, Ba2Contents.General, Compressed: false), new Ba2Variant(1, Ba2Contents.Textures, Compressed: false)));

    private void WriteSource(params (string Path, string Text)[] files)
    {
        Directory.CreateDirectory(SourceFolder);
        foreach (var (path, text) in files) Write(SourceFolder, path, Encoding.UTF8.GetBytes(text));
    }

    private void Shared()
    {
        GitProbe.Run(Path.Combine(SourceFolder, ".git"), SourceFolder, "init", "-q", "-b", "main");
        GitProbe.Run(Path.Combine(SourceFolder, ".git"), SourceFolder, "remote", "add", "origin", Remote);
        GitProbe.Run(Path.Combine(SourceFolder, ".git"), SourceFolder, "add", "-A");
        GitProbe.Run(Path.Combine(SourceFolder, ".git"), SourceFolder, "commit", "-q", "-m", "Source");
    }

    private void WriteInFolder(string path, string text) => Write(ModFolder, path, Encoding.UTF8.GetBytes(text));

    private static void Write(string folder, string path, byte[] bytes)
    {
        var file = Path.Combine(folder, path);
        Directory.CreateDirectory(Path.GetDirectoryName(file).Require());
        File.WriteAllBytes(file, bytes);
    }

    private static (string Path, string Text)[] FilesIn(string folder) =>
        [.. Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories)
            .Select(file => (Path.GetRelativePath(folder, file).Replace('\\', '/'), File.ReadAllText(file)))
            .Where(file => file.Item1 != $"{ModName}.manifest.json")
            .OrderBy(file => file.Item1, StringComparer.Ordinal)];
}
