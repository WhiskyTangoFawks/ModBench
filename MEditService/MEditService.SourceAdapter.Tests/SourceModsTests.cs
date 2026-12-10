using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;
using static MEditService.SourceAdapter.Tests.TestSupport.PluginBaselines;

namespace MEditService.SourceAdapter.Tests;

public sealed class ChangedPathTests : IDisposable
{
    private readonly ScratchDirectory _instance = new("medit-changed-path-");

    public ChangedPathTests()
    {
        var mod = SourceFolderOf("Mod");
        RepositoryAt(Path.Combine(mod, ".git"), mod);
        var unbuilt = SourceFolderOf("Unbuilt");
        RepositoryAt(Path.Combine(unbuilt, ".git"), unbuilt);
        PinnedAsASubmodule(SourceFolderOf("Pinned"), Directory.CreateDirectory(Path.Combine(_instance, ".git", "modules", "Pinned")).FullName);
    }

    public void Dispose() => _instance.Dispose();

    private string SourceFolderOf(string mod)
    {
        var folder = Directory.CreateDirectory(Path.Combine(_instance, "source", mod)).FullName;
        File.WriteAllText(Path.Combine(folder, "build.json"), "{}");
        Directory.CreateDirectory(Path.Combine(folder, "plugin-source", $"{mod}.esp"));
        return folder;
    }

    private static void PinnedAsASubmodule(string sourceFolder, string gitDir)
    {
        RepositoryAt(gitDir, sourceFolder);
        File.WriteAllText(Path.Combine(sourceFolder, ".git"), $"gitdir: {Path.GetRelativePath(sourceFolder, gitDir)}\n");
    }

    private static void RepositoryAt(string gitDir, string workTree)
    {
        GitProbe.Run(gitDir, workTree, "init", "-q", "-b", "main");
        GitProbe.Run(gitDir, workTree, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-q", "--allow-empty", "-m", "First");
    }

    private LoadOrderSnapshot LoadOrder => SnapshotPlugins.Snapshot(_instance, _instance, GameRelease.Fallout4,
        [.. new[] { "Mod", "Pinned" }.Select((mod, line) => new LoadOrderEntry(
            $"{mod}.esp", Path.Combine(_instance, "mods", mod, $"{mod}.esp"), mod, line, Enabled: true, Winning: true,
            NamedProvider: new PluginProvider.FromMod(mod, Path.Combine(_instance, "mods", mod), Path.Combine(_instance, "source", mod))))],
        modSources: [.. new[] { "Mod", "Pinned", "Unbuilt" }.Select(mod => new ModSource(mod, Path.Combine(_instance, "mods", mod), Path.Combine(_instance, "source", mod)))]);

    [Theory]
    [InlineData("source/Mod/plugin-source/Mod.esp/Npcs/Npc.json", "Mod.esp")]
    [InlineData("source/Mod/build.json", "unnamed")]
    [InlineData("source/Mod/.git/refs/heads/main", "unnamed")]
    [InlineData("source/Mod/plugin-source/Other.esp/Npcs/Npc.json", "Other.esp")]
    [InlineData("source/Unbuilt/plugin-source/Unbuilt.esp/Npcs/Npc.json", "Unbuilt.esp")]
    [InlineData("source/Unbuilt/plugin-source/Unbuilt.esp", "Unbuilt.esp")]
    [InlineData("source/Unbuilt/build.json", "unnamed")]
    [InlineData("source/Mod/plugin-source/Mod.esp", "Mod.esp")]
    [InlineData("source/Mod", "unnamed")]
    [InlineData(".git/modules", "unnamed")]
    [InlineData("source/Mo", "untouched")]
    [InlineData("source/Mod/textures/mod.dds", "untouched")]
    [InlineData("source/Pinned/.git", "unnamed")]
    [InlineData(".git/modules/Pinned/refs/heads/main", "unnamed")]
    [InlineData(".git/modules/Other/HEAD", "untouched")]
    [InlineData("mods/Mod/Mod.esp", "untouched")]
    public void APath_TouchesThePluginsWhosePluginSourceItIsOrHolds_OrPluginsItCannotNameForWhatASourceModBuildsFrom(string path, string answer)
    {
        Assert.Equal(answer, PathAnswers.Spelled(TestAdapters.Source().Touching(LoadOrder, Path.Combine(_instance, path))));
    }
}

public sealed class SourceModsInALinkedWorktreeTests : SourceModInALinkedWorktree
{
    [Fact]
    public void ASourceFolderLinkedToItsOwnRepository_WhoseMainIsStoredThere_IsASourceMod_AndHoldsNoOneElsesRepository()
    {
        var own = Directory.CreateDirectory(Path.Combine(_linked, "own")).FullName;
        OwnGit(own, "init", "-q", "-b", "main");
        File.WriteAllBytes(Path.Combine(own, "build.json"), SourceInits.BuildFile);
        OwnGit(own, "add", "-A");
        OwnGit(own, "commit", "-q", "-m", "The build file");

        var linked = LinkedTo(own);

        Assert.True(TestAdapters.Source().IsSourceMod(linked));
        Assert.False(TestAdapters.Source().HoldsAnotherRepository(linked));
    }

    [Fact]
    public void ASourceFolderLinkedToTheRepositoryInitMade_WithNoMain_IsASourceMod_AndHoldsNoOneElsesRepository()
    {
        var own = Path.Combine(_linked, "own");
        Assert.Null(TestAdapters.Source().Init(
            own, SourceInits.BuildFile, [OneRecordOf("A.esp")], [], commit: true, heldIn: SourceModIn.NewRepository));
        var linked = LinkedTo(own);

        OwnGit(own, "branch", "-m", "main", "renamed");

        Assert.True(TestAdapters.Source().IsSourceMod(linked));
        Assert.False(TestAdapters.Source().HoldsAnotherRepository(linked));
    }

    private string LinkedTo(string own)
    {
        var tree = Path.Combine(_linked, "own-tree");
        OwnGit(own, "worktree", "add", "-q", "-b", "linked", tree);
        return tree;
    }

    private static string OwnGit(string folder, params string[] args) => GitProbe.Run(Path.Combine(folder, ".git"), folder, args);
}

public sealed class SourceRepositoryIsSourceModTests : IDisposable
{
    private static readonly PluginAddress PluginAt = new("Mine.esp", "Mod");

    private readonly ScratchDirectory _modFolder = new("medit-issourcemod-mod-");

    private readonly ScratchDirectory _sourceFolder = new("medit-issourcemod-source-");

    private RegisteredPlugin Registered => new(PluginAt.Name, PluginAt.Origin, "", new PluginProvider.FromMod("Mod", _modFolder, _sourceFolder), Line: null, PluginStrings.None);

    public void Dispose()
    {
        _modFolder.Dispose();
        _sourceFolder.Dispose();
    }

    public static TheoryData<string, Func<string, string>, bool> Folders => new()
    {
        { "no git directory", source => source, false },
        { "a repository with no main", source => Git(source, "init", "-q", "-b", "main"), false },
        { "a repository with main", CommitOnMain, true },
        { "a repository whose main git packed", source => Git(CommitOnMain(source), "pack-refs", "--all"), true },
        { "a repository with main but no build file", source => { File.Delete(Path.Combine(CommitOnMain(source), "build.json")); return source; }, false },
        { "a folder that does not exist", source => Path.Combine(source, "Gone"), false },
    };

    [Theory]
    [MemberData(nameof(Folders))]
    public void AFolder_IsASourceMod_OnlyWhenItsRepositoryHoldsMainAndTheBuildFile(string _, Func<string, string> made, bool isSourceMod)
    {
        Assert.Equal(isSourceMod, TestAdapters.Source().IsSourceMod(made(_sourceFolder)));
    }

    public static TheoryData<string, Action<string, string>, bool, bool, bool> Plugins => new()
    {
        { "its source folder holds a repository and its tree", (_, source) => MakeTree(CommitOnMain(source)), true, true, true },
        { "its source folder holds a repository and no tree for it", (_, source) => CommitOnMain(source), true, false, false },
        { "its source folder holds a tree and no repository", (_, source) => MakeTree(source), false, false, false },
        { "its mod's own folder holds the repository and the tree", (mod, _) => MakeTree(CommitOnMain(mod)), false, false, false },
    };

    [Theory]
    [MemberData(nameof(Plugins))]
    public void APlugin_IsOfASourceMod_HasPluginSource_AndItsSourceReads_OnlyFromItsModsSourceFolder(
        string _, Action<string, string> made, bool isSourceMod, bool hasPluginSource, bool reads)
    {
        made(_modFolder, _sourceFolder);

        var source = TestAdapters.Source();
        Assert.Equal((isSourceMod, hasPluginSource, reads), (source.IsSourceMod(Registered), source.HasPluginSource(Registered), source.SourceReads(Registered)));
    }

    [Fact]
    public void AModSourcesPluginSource_NamesEachPluginItHoldsAFolderFor()
    {
        CommitOnMain(_sourceFolder);
        Directory.CreateDirectory(Path.Combine(_sourceFolder, "plugin-source", "B.esm"));
        Directory.CreateDirectory(Path.Combine(_sourceFolder, "plugin-source", "A.esp"));
        Directory.CreateDirectory(Path.Combine(_sourceFolder, "plugin-source", "notes"));

        Assert.Equal(["A.esp", "B.esm"], TestAdapters.Source().PluginsWithPluginSourceIn(_sourceFolder).Value());
    }

    [Fact]
    public void ATreesHeaderDocument_SaysWhatItsPluginsHeaderWould()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(PluginAt.Name), Fallout4Release.Fallout4);
        mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Fallout4.esm") });
        TestAdapters.Source().Init(_sourceFolder, [([new TreeFile(DocumentFileNames.Root, HeaderDocument.Write(mod))], PluginAt)]).Wrote();

        Assert.Equal(["Fallout4.esm"], TestAdapters.Source().HeaderOf(Registered, GameRelease.Fallout4).Value().Masters);
    }

    [Fact]
    public void ATreesHeaderDocumentThatDoesNotRead_SaysSo()
    {
        TestAdapters.Source().Init(_sourceFolder, [([new TreeFile(DocumentFileNames.Root, "{ \"ModKey\": 7 }"u8.ToArray())], PluginAt)]).Wrote();

        Assert.Contains($"{PluginAt.Name}'s header document does not read", TestAdapters.Source().HeaderOf(Registered, GameRelease.Fallout4).Stopped().Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void APluginSourceInNoModSource_NamesNoPlugin()
    {
        MakeTree(_sourceFolder);

        Assert.Empty(TestAdapters.Source().PluginsWithPluginSourceIn(_sourceFolder).Value());
    }

    [Fact]
    public void APluginTheGameProvides_IsOfNoSourceMod_AndItsSourceDoesNotRead()
    {
        MakeTree(CommitOnMain(_sourceFolder));
        var plugin = Registered with { Provider = PluginProvider.Game };

        Assert.Equal((false, false), (TestAdapters.Source().IsSourceMod(plugin), TestAdapters.Source().SourceReads(plugin)));
    }

    private static void MakeTree(string folder) => Directory.CreateDirectory(Path.Combine(folder, "plugin-source", PluginAt.Name));

    private static string CommitOnMain(string folder)
    {
        File.WriteAllText(Path.Combine(folder, "build.json"), "{}");
        Git(folder, "init", "-q", "-b", "main");
        return Git(folder, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-q", "--allow-empty", "-m", "First");
    }

    private static string Git(string folder, params string[] args)
    {
        GitProbe.Run(Path.Combine(folder, ".git"), folder, args);
        return folder;
    }
}

public sealed class SourceModsOfAPluginNamedInAnotherCaseTests : TreeOfAPluginNamedInAnotherCase
{
    private RegisteredPlugin Registered(PluginAddress plugin) =>
        new(plugin.Name, plugin.Origin, "", TestMod.In(_modFolder), Line: null, PluginStrings.None);

    [Fact]
    public void ATreeItsFolderSpellsInAnotherCase_Reads()
    {
        Assert.True(TestAdapters.Source().SourceReads(Registered(Recased)));
    }

    [Fact, Kind(Kinds.Posix)]
    public void APluginSourceThatCannotBeListed_DoesNotRead_NotAThrow()
    {
        var sources = Path.Combine(_modFolder, "plugin-source");
        FileModes.Set(sources, "000");
        try
        {
            Assert.False(TestAdapters.Source().SourceReads(Registered(AsTreeNamesIt)));
        }
        finally
        {
            FileModes.Set(sources, "700");
        }
    }

    [Fact, Kind(Kinds.Posix)]
    public void APluginSourceThatCannotBeListed_HoldsPluginSourceForThePlugin_SinceItCannotSayItHoldsNone_AndItsPlaceSaysWhy()
    {
        var sources = Path.Combine(_modFolder, "plugin-source");
        FileModes.Set(sources, "000");
        try
        {
            Assert.True(TestAdapters.Source().HasPluginSource(Registered(AsTreeNamesIt)));
            var held = Assert.Single(TestAdapters.Source().PlacesHoldingPluginSourceOf([new PluginPlace(TestMod.Name, _modFolder, _modFolder)], TreeName));
            Assert.Equal(TestMod.Name, held.Place);
            Assert.Contains(sources, held.WhyUnreadable, StringComparison.Ordinal);
        }
        finally
        {
            FileModes.Set(sources, "700");
        }
    }

    [Fact, Kind(Kinds.Posix)]
    public void APluginSourceThatCannotBeListed_SaysWhyItNamesNoPlugin_NotAThrow()
    {
        var sources = Path.Combine(_modFolder, "plugin-source");
        FileModes.Set(sources, "000");
        try
        {
            Assert.Contains(sources, TestAdapters.Source().PluginsWithPluginSourceIn(_modFolder).Stopped().Reason, StringComparison.Ordinal);
        }
        finally
        {
            FileModes.Set(sources, "700");
        }
    }

    [Fact]
    public void APluginSourceThatIsAFile_DoesNotRead_NotAThrow()
    {
        var sources = Path.Combine(_modFolder, "plugin-source");
        Directory.Delete(sources, recursive: true);
        File.WriteAllText(sources, "");

        Assert.False(TestAdapters.Source().SourceReads(Registered(AsTreeNamesIt)));
    }

    [Fact, Kind(Kinds.Posix)]
    public void APluginWithTwinTreesOneSpelledAsTheLoadOrderNamesIt_ReadsThatOne()
    {
        MakeTwinOfTheTreeIn(Recased.Name);

        Assert.True(TestAdapters.Source().SourceReads(Registered(AsTreeNamesIt)));
        Assert.Equal([HeaderBody, NpcBody], TreeDocuments.Of(Repository, AsTreeNamesIt).Select(document => document.Body));
    }

    [Fact, Kind(Kinds.Posix)]
    public void APluginWithTwinTreesNeitherSpelledAsTheLoadOrderNamesIt_DoesNotRead()
    {
        MakeTwinOfTheTreeIn(Recased.Name);

        Assert.False(TestAdapters.Source().SourceReads(Registered(new PluginAddress("fixture.esp", TestMod.Name))));
    }

    [Fact, Kind(Kinds.Posix)]
    public void APluginWithTwinTreesNeitherSpelledAsTheLoadOrderNamesIt_HasPluginSource()
    {
        MakeTwinOfTheTreeIn(Recased.Name);

        Assert.True(TestAdapters.Source().HasPluginSource(Registered(new PluginAddress("fixture.esp", TestMod.Name))));
    }

    [Fact, Kind(Kinds.Posix)]
    public void TwinTreesNeitherSpelledAsTheLoadOrderNamesIt_AreStillPluginSourceItsModHolds()
    {
        MakeTwinOfTheTreeIn(Recased.Name);

        Assert.Equal([new PluginSourceHeld(TestMod.Name, null)], TestAdapters.Source().PlacesHoldingPluginSourceOf([new PluginPlace(TestMod.Name, _modFolder, _modFolder)], "fixture.esp"));
    }

    [Fact, Kind(Kinds.Posix)]
    public void WhyTwinTreesNeitherSpelledAsTheLoadOrderNamesIt_DoNotRead_NamesBothFolders()
    {
        MakeTwinOfTheTreeIn(Recased.Name);

        var why = Assert.IsType<SourceFailure.TwinFolders>(
            TestAdapters.Source().WhySourceDoesNotRead(Registered(new PluginAddress("fixture.esp", TestMod.Name))));

        Assert.Contains(TreeName, why.Reason, StringComparison.Ordinal);
        Assert.Contains(Recased.Name, why.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void WhyAPluginWithNoFolder_DoesNotRead_SaysSo()
    {
        var why = TestAdapters.Source().WhySourceDoesNotRead(Registered(new PluginAddress("Other.esp", TestMod.Name)));

        var missing = Assert.IsType<SourceFailure.NotCarried>(why);
        Assert.Contains("Other.esp", missing.Reason, StringComparison.Ordinal);
        Assert.True(missing.DecompileRepairs);
    }

    [Fact, Kind(Kinds.Posix)]
    public void WhyAPluginSourceThatCannotBeListed_DoesNotRead_SaysWhyTheSystemGave()
    {
        var sources = Path.Combine(_modFolder, "plugin-source");
        FileModes.Set(sources, "000");
        try
        {
            var why = Assert.IsType<SourceFailure.Inaccessible>(TestAdapters.Source().WhySourceDoesNotRead(Registered(AsTreeNamesIt)));
            Assert.Contains("plugin-source", why.Reason, StringComparison.Ordinal);
            Assert.False(why.DecompileRepairs);
        }
        finally
        {
            FileModes.Set(sources, "700");
        }
    }

    [Fact]
    public void ATreeThatReads_HasNoReasonNotTo()
    {
        Assert.Null(TestAdapters.Source().WhySourceDoesNotRead(Registered(Recased)));
    }
}

public sealed class SourceModsInTheInstanceRepositoryTests : SourceModInTheInstanceRepository
{
    [Fact]
    public void ABuildFileTheInstanceRepositoryDoesNotTrack_IsNoSourceMod_AsASourceModWhoseOwnRepositoryWasDeleted()
    {
        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true));
        Assert.True(TestAdapters.Source().IsSourceMod(_sourceFolder));

        Git("rm", "-r", "-q", "--cached", "--", $"source/{TestMod.Name}");

        Assert.False(TestAdapters.Source().IsSourceMod(_sourceFolder));
    }

    [Fact]
    public void ABuildFileInNoRepository_IsNoSourceMod()
    {
        using var outside = new ScratchDirectory("medit-no-repository-");
        File.WriteAllText(Path.Combine(outside, "build.json"), "{}");

        Assert.False(TestAdapters.Source().IsSourceMod(outside));
    }
}

public sealed class SourceModsWithAnUncommittedInitTests : SourceModWithAnUncommittedInit
{
    [Fact]
    public void ARepositoryWhoseInitMarkIsInAnotherSection_IsNotASourceMod()
    {
        var config = Path.Combine(_modFolder, ".git", "config");
        System.IO.File.WriteAllText(config, System.IO.File.ReadAllText(config).Replace("[medit]", "[other]", StringComparison.Ordinal));

        Assert.False(TestAdapters.Source().IsSourceMod(_modFolder));
    }
}
