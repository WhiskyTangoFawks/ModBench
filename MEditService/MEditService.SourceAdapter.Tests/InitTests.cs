using System.Text;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using static MEditService.SourceAdapter.Tests.TestSupport.PluginBaselines;

namespace MEditService.SourceAdapter.Tests;

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class SourceFolderLineEndingsTests : IDisposable
{
    private const string Crlf = "{\r\n  \"a\": 1\r\n}\r\n";
    private readonly ScratchDirectory _instance = new("medit-line-endings-");

    public void Dispose() => _instance.Dispose();

    [Theory]
    [InlineData(SourceModIn.NewRepository, "")]
    [InlineData(SourceModIn.InstanceRepository, "source/TestMod/")]
    public void UnderAUserConfigThatConvertsLineEndings_EachFileIsCommittedAsWritten_WithTheAttributesThatSaySo(SourceModIn heldIn, string inRepository)
    {
        var instanceGit = Path.Combine(_instance, ".git");
        GitProbe.Run(instanceGit, _instance, "init", "-q", "-b", "main");
        GitProbe.Run(instanceGit, _instance, "config", "user.name", "Test");
        GitProbe.Run(instanceGit, _instance, "config", "user.email", "test@localhost");
        var sourceFolder = Path.Combine(_instance, "source", TestMod.Name);
        TreeFile[] tree = [new("npc_/A.esp/000001.json", Encoding.UTF8.GetBytes(Crlf))];

        UserGitConfig.With("core.autocrlf", "true", () => Assert.Null(TestAdapters.Source().Init(
            sourceFolder, SourceInits.BuildFile, [(tree, PluginBaselines.Decompiled("A.esp"))],
            [new FileToCopy("readme.txt", () => new MemoryStream(Encoding.UTF8.GetBytes(Crlf)))], commit: true, heldIn: heldIn)));

        var (gitDir, workTree) = heldIn == SourceModIn.NewRepository ? (Path.Combine(sourceFolder, ".git"), sourceFolder) : (instanceGit, _instance);
        string Committed(string path) => GitProbe.Run(gitDir, workTree, "cat-file", "-p", $"HEAD:{inRepository}{path}");
        Assert.Equal([Crlf, Crlf, "* -text\n"], [Committed("plugin-source/A.esp/npc_/A.esp/000001.json"), Committed("readme.txt"), Committed(".gitattributes")]);
    }
}

public sealed partial class SourceModInTheInstanceRepositoryTests : IDisposable
{
    private const string Document = "plugin-source/A.esp/npc_/A.esp/000001.json";
    private static readonly PluginAddress A = new("A.esp", TestMod.Name);
    private readonly ScratchDirectory _instance = new("medit-instance-repository-");
    private readonly string _sourceFolder;

    public SourceModInTheInstanceRepositoryTests()
    {
        Git("init", "-q", "-b", "main");
        Git("config", "user.name", "Test");
        Git("config", "user.email", "test@localhost");
        File.WriteAllText(Path.Combine(_instance, "modlist.txt"), "+TestMod\n");
        Git("add", "modlist.txt");
        Git("commit", "-q", "-m", "The modlist");
        _sourceFolder = SourceFolderOf(TestMod.Name);
    }

    public void Dispose() => _instance.Dispose();

    [Fact]
    public void AnInit_CommitsTheSourceFoldersPathsAlone_AndWhatElseIsStagedStaysStaged()
    {
        StageAnotherChange();

        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true));

        Assert.Equal($"Init {TestMod.Name}", Git("log", "-1", "--format=%s").Trim());
        Assert.Equal(
            [$"source/{TestMod.Name}/.gitattributes", $"source/{TestMod.Name}/.gitignore", $"source/{TestMod.Name}/build.json", $"source/{TestMod.Name}/{Document}"],
            Lines(Git("show", "--name-only", "--format=", "HEAD")));
        Assert.Equal(["modlist.txt"], Lines(Git("diff", "--cached", "--name-only")));
        Assert.False(Path.Exists(Path.Combine(_sourceFolder, ".git")));
    }

    [Fact]
    public void AnInit_CommitsTheModFoldersManifestItIsHanded_AndWhatElseIsStagedStaysStaged()
    {
        CommitTheModFoldersManifest();
        StageAnotherChange();

        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true, new ModFolderManifest(ModFolder, LinkManifest, InInit: true)));

        Assert.Contains(ModFolderManifestPath, Lines(Git("show", "--name-only", "--format=", "HEAD")));
        Assert.Equal(LinkText, Git("cat-file", "-p", $"HEAD:{ModFolderManifestPath}"));
        Assert.Equal(["modlist.txt"], Lines(Git("diff", "--cached", "--name-only")));
    }

    [Fact]
    public void AFailedInit_LeavesTheBranchTheIndexTheFolderAndTheModFoldersManifestAsTheyWere()
    {
        CommitTheModFoldersManifest();
        StageAnotherChange();
        var before = Head();
        GitHooks.Write(_instance, "commit-msg", "exit 1");

        Assert.NotNull(InitInInstanceRepository(_sourceFolder, commit: true, new ModFolderManifest(ModFolder, LinkManifest, InInit: true)));

        Assert.Equal(before, Head());
        Assert.False(Directory.Exists(_sourceFolder));
        Assert.Equal("{}", File.ReadAllText(Path.Combine(ModFolder, LinkManifest.Name)));
        Assert.Equal(["modlist.txt"], Lines(Git("diff", "--cached", "--name-only")));
        Assert.Empty(Git("status", "--porcelain", "--", ModFolderManifestPath));
    }

    [Fact]
    public void AnInit_WritesTheManifestOfAModFolderItIsNotToHold_AndCommitsTheSourceFolderAlone()
    {
        using var outside = new ScratchDirectory("medit-mod-folder-out-of-reach-");
        var before = Head();

        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true, new ModFolderManifest(outside, LinkManifest, InInit: false)));

        Assert.Equal(before, Head("HEAD~1"));
        Assert.All(Lines(Git("show", "--name-only", "--format=", "HEAD")), path => Assert.StartsWith($"source/{TestMod.Name}/", path, StringComparison.Ordinal));
        Assert.Equal(LinkText, File.ReadAllText(Path.Combine(outside, LinkManifest.Name)));
    }

    [Fact]
    public void AnInitInARepositoryOfItsOwn_WritesTheModFoldersManifest_AndCommitsNothingInTheInstanceRepository()
    {
        CommitTheModFoldersManifest();
        var before = Head();

        Assert.Null(TestAdapters.Source().Init(
            _sourceFolder, SourceInits.BuildFile, [OneRecordOf("A.esp")], [], commit: true, modFolderManifest: new ModFolderManifest(ModFolder, LinkManifest, InInit: false)));

        Assert.Equal(before, Head());
        Assert.Equal($" M {ModFolderManifestPath}", Git("status", "--porcelain", "--", ModFolderManifestPath).TrimEnd());
        Assert.Equal(LinkText, File.ReadAllText(Path.Combine(ModFolder, LinkManifest.Name)));
    }

    private const string LinkText = """{"version":1,"packages":[{"kind":"repository","name":"TestMod"}]}""";
    private static readonly RootFile LinkManifest = new($"{TestMod.Name}.manifest.json", System.Text.Encoding.UTF8.GetBytes(LinkText));
    private static readonly string ModFolderManifestPath = $"mods/{TestMod.Name}/{TestMod.Name}.manifest.json";

    private string ModFolder => Path.Combine(_instance, "mods", TestMod.Name);

    private void CommitTheModFoldersManifest()
    {
        Directory.CreateDirectory(ModFolder);
        File.WriteAllText(Path.Combine(ModFolder, LinkManifest.Name), "{}");
        Git("add", ModFolderManifestPath);
        Git("commit", "-q", "-m", "The mod folder's manifest");
    }

    [Fact]
    public void UnderAnIgnoreListThatLetsInTheSourceFolderByItsOwnLine_AnInitThenARepair_CommitsTheSourceFolderAloneAsTheInit_AndNoChangeOfTheIgnoreList()
    {
        CommitAnIgnoreListLettingInTheSourceFolderByItsOwnLine_ThenChangeIt();
        var repair = new TreeCommit([new TreeFile("npc_/A.esp/000001.json", "{\"EditorID\": \"Repaired\"}"u8.ToArray())], "Repair A.esp");

        Assert.Null(TestAdapters.Source().Init(_sourceFolder, SourceInits.BuildFile, [OneRecordOf("A.esp")], [], commit: true, repair: (A, repair), heldIn: SourceModIn.InstanceRepository));

        AssertTheInitAtHoldsTheSourceFolderAlone("HEAD~1");
    }

    private void CommitAnIgnoreListLettingInTheSourceFolderByItsOwnLine_ThenChangeIt()
    {
        File.WriteAllText(Path.Combine(_instance, ".gitignore"), "/*\n!/.gitignore\n!/source/\n/source/*\n!/source/TestMod/\n");
        Git("add", ".gitignore");
        Git("commit", "-q", "-m", "Base");
        File.AppendAllText(Path.Combine(_instance, ".gitignore"), "mine/\n");
    }

    private void AssertTheInitAtHoldsTheSourceFolderAlone(string revision)
    {
        var init = Lines(Git("show", "--name-only", "--format=%s", revision));
        Assert.Equal($"Init {TestMod.Name}", init[0]);
        Assert.NotEmpty(init[1..]);
        Assert.All(init[1..], path => Assert.StartsWith($"source/{TestMod.Name}/", path, StringComparison.Ordinal));
        Assert.Equal(" M .gitignore", Git("status", "--porcelain", "--", ".gitignore").TrimEnd());
        Assert.Equal("/*\n!/.gitignore\n!/source/\n/source/*\n!/source/TestMod/\nmine/\n", File.ReadAllText(Path.Combine(_instance, ".gitignore")));
    }

    [Fact]
    public void AnInitThatCommitsNothing_StagesTheSourceFoldersPaths_AndMovesNoBranch()
    {
        var before = Head();

        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: false));

        Assert.Equal(before, Head());
        Assert.Equal(
            [$"source/{TestMod.Name}/.gitattributes", $"source/{TestMod.Name}/.gitignore", $"source/{TestMod.Name}/build.json", $"source/{TestMod.Name}/{Document}"],
            Lines(Git("diff", "--cached", "--name-only")));
        Assert.True(TestAdapters.Source().IsSourceMod(_sourceFolder));
    }

    [Fact]
    public void AnInitWhereNoRepositoryHoldsTheFolder_IsRefusedNamingWhy_AndWritesNothing()
    {
        using var outside = new ScratchDirectory("medit-no-repository-");
        var sourceFolder = Path.Combine(outside, "source", TestMod.Name);

        var refused = Assert.IsType<SourceFailure.Inaccessible>(InitInInstanceRepository(sourceFolder, commit: true));

        Assert.Contains("no repository holds", refused.Reason, StringComparison.Ordinal);
        Assert.False(Directory.Exists(sourceFolder));
    }

    public static TheoryData<string, Action<string>> WithoutTheManifestsLine => new()
    {
        { "no ignore list", _ => { } },
        { "an ignore list without the line", folder => File.WriteAllText(Path.Combine(folder, ".gitignore"), "*\n!/build.json\n") },
    };

    private static SourceFailure? InitInInstanceRepository(string sourceFolder, bool commit, ModFolderManifest? modFolderManifest = null) =>
        TestAdapters.Source().Init(
            sourceFolder, SourceInits.BuildFile, [OneRecordOf("A.esp")], [], commit, heldIn: SourceModIn.InstanceRepository, modFolderManifest: modFolderManifest);

    private string SourceFolderOf(string mod) => Path.Combine(_instance, "source", mod);

    private void StageAnotherChange()
    {
        File.AppendAllText(Path.Combine(_instance, "modlist.txt"), "+Another\n");
        Git("add", "modlist.txt");
    }

    private string Head(string revision = "HEAD") => Git("rev-parse", revision).Trim();

    private static string[] Lines(string text) => text.Split('\n', StringSplitOptions.RemoveEmptyEntries);

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(_instance, ".git"), _instance, args);
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class SourceRepositoryInitCleanupTests : IDisposable
{
    private const string ModName = "SomeMod";
    private readonly ScratchDirectory _root = new("medit-init-cleanup-");
    private readonly string _modFolder;

    public SourceRepositoryInitCleanupTests() => _modFolder = Directory.CreateDirectory(Path.Combine(_root, ModName)).FullName;

    public void Dispose() => _root.Dispose();

    [Fact]
    public void APluginWhoseFilesCannotAllBeWritten_RefusesTheInit_LeavingNoRepositoryAndNoSourceOfThePluginsAroundIt()
    {
        var failure = TestAdapters.Source().Init(
            _modFolder, [PluginBaselines.OneRecordOf("A.esp"), BaselineWhoseSecondFileNeedsADirectoryTheFirstFileOccupies("Bad.esp"), PluginBaselines.OneRecordOf("C.esp")]);

        Assert.StartsWith("Bad.esp's source could not be written: ", failure.Require().Reason, StringComparison.Ordinal);
        Assert.False(TestAdapters.Source().IsSourceMod(_modFolder));
        Assert.False(Directory.Exists(Path.Combine(_modFolder, ".git")));
        Assert.False(File.Exists(Path.Combine(_modFolder, ".gitignore")));
        Assert.False(Directory.Exists(Path.Combine(_modFolder, "plugin-source")));
    }

    [Fact]
    public void AnAssetThatCannotBeRead_RefusesTheInitNamingIt_LeavingNoRepositoryNoAssetsAndNoSource()
    {
        var failure = TestAdapters.Source().Init(_modFolder, SourceInits.BuildFile, [PluginBaselines.OneRecordOf("A.esp")],
        [
            new FileToCopy("textures/a.dds", () => new MemoryStream("a"u8.ToArray())),
            new FileToCopy("textures/held.dds", () => throw new IOException("textures/held.dds is held by another process")),
        ], commit: true);

        Assert.Contains("textures/held.dds is held by another process", failure.Require().Reason, StringComparison.Ordinal);
        Assert.False(TestAdapters.Source().IsSourceMod(_modFolder));
        Assert.Empty(Directory.EnumerateFileSystemEntries(_modFolder));
    }

    [Fact]
    public void AnInit_TakesBackAnAssetItReplaced_WhenALaterAssetFails()
    {
        var existing = Path.Combine(_modFolder, "a.txt");
        File.WriteAllText(existing, "theirs");

        TestAdapters.Source().Init(_modFolder, SourceInits.BuildFile, [PluginBaselines.OneRecordOf("A.esp")],
        [
            new FileToCopy("a.txt", () => new MemoryStream("ours"u8.ToArray())),
            new FileToCopy("b.txt", () => throw new IOException("b.txt is held by another process")),
        ], commit: true);

        Assert.Equal("theirs", File.ReadAllText(existing));
    }

    [Fact, Kind(Kinds.Posix)]
    public void APluginWhoseFilesCannotBeWritten_LeavesTheHalfMadeRepositoryAsItWas()
    {
        CrashAnInitAfterItMadeTheRepository();
        var before = GitDirContents();

        TestAdapters.Source().Init(
            _modFolder, [BaselineWhoseSecondFileNeedsADirectoryTheFirstFileOccupies("Bad.esp")]);

        Assert.Equal(before, GitDirContents());
    }

    [Fact, Kind(Kinds.Posix)]
    public void AnInitWhoseCommitFails_LeavesTheHalfMadeRepositoryAsItWas()
    {
        CrashAnInitAfterItMadeTheRepository();
        var before = GitDirContents();
        var asset = UnreadableFileTheCommitCannotAdd();
        FileModes.Set(asset, "000");
        try
        {
            InitRefused("A.esp");
        }
        finally
        {
            FileModes.Set(asset, "600");
        }

        Assert.Subset(GitDirContents().ToHashSet(), before.ToHashSet());
    }

    [Fact, Kind(Kinds.Posix)]
    public void AnInitWhoseCommitFails_RestoresTheSourceFileItReplaced()
    {
        var existing = Path.Combine(_modFolder, "plugin-source", "A.esp", "npc_", "A.esp", "000001.json");
        Directory.CreateDirectory(Path.GetDirectoryName(existing).Require());
        File.WriteAllText(existing, "theirs");
        var asset = UnreadableFileTheCommitCannotAdd();
        FileModes.Set(asset, "000");
        try
        {
            InitRefused("A.esp");
        }
        finally
        {
            FileModes.Set(asset, "600");
        }

        Assert.Equal("theirs", File.ReadAllText(existing));
    }

    [Fact]
    public void AnInitWhosePluginWriteThrowsAnythingElse_TakesBackEveryPluginsFiles_AndThrows()
    {
        var nulInPath = new TreeFile("npc_/\0.json", "{}"u8.ToArray());

        Assert.ThrowsAny<ArgumentException>(
            () => TestAdapters.Source().Init(_modFolder, [PluginBaselines.OneRecordOf("A.esp"), ([nulInPath], PluginBaselines.Decompiled("Bad.esp"))]));

        Assert.False(Directory.Exists(Path.Combine(_modFolder, "plugin-source")));
        Assert.False(Directory.Exists(Path.Combine(_modFolder, ".git")));
    }

    [Fact, Kind(Kinds.Posix)]
    public void AnInitWhoseCommitFails_LeavesAFileAnotherProgramPutInADirectoryItMade_AndNamesTheDirectory()
    {
        var theirs = Path.Combine(_modFolder, "plugin-source", "A.esp", "theirs.txt");

        var failure = InitWhoseCommitHookRuns($"echo theirs > '{theirs}'");

        Assert.Equal("theirs", File.ReadAllText(theirs).Trim());
        Assert.Contains("plugin-source/A.esp — holds something this change did not write", failure.Replace('\\', '/'));
        Assert.False(File.Exists(Path.Combine(_modFolder, "plugin-source", "A.esp", "npc_", "A.esp", "000001.json")));
    }

    private string InitWhoseCommitHookRuns(string script)
    {
        CrashAnInitAfterItMadeTheRepository();
        GitHooks.Write(_modFolder, "pre-commit", $"{script}\nexit 1");
        return InitRefused("A.esp");
    }

    private string InitRefused(string plugin) => TestAdapters.Source().Init(_modFolder, [PluginBaselines.OneRecordOf(plugin)]).Require().Reason;

    [Fact, Kind(Kinds.Posix)]
    public void AnInitWhoseCommitFails_TakesBackWhatItMade_AndAnInitAgainCreatesTheRepository()
    {
        var asset = UnreadableFileTheCommitCannotAdd();
        FileModes.Set(asset, "000");
        try
        {
            InitRefused("A.esp");
        }
        finally
        {
            FileModes.Set(asset, "600");
        }
        Assert.False(Directory.Exists(Path.Combine(_modFolder, ".git")));
        Assert.False(File.Exists(Path.Combine(_modFolder, ".gitignore")));
        Assert.Equal([asset], Directory.GetFiles(Path.Combine(_modFolder, "plugin-source"), "*", SearchOption.AllDirectories));
        File.Delete(asset);

        Assert.Null(TestAdapters.Source().Init(_modFolder, [PluginBaselines.OneRecordOf("A.esp")]));

        Assert.Equal(["Init SomeMod"], SubjectsOnMain());
        Assert.True(TestAdapters.Source().IsSourceMod(_modFolder));
        Assert.Equal("main", Git("symbolic-ref", "--short", "HEAD").Trim());
    }

    [Fact]
    public void AnInitIntoARepositoryWithHistoryButNoMain_IsADefect_AndChangesNothingOfIt()
    {
        Git("init", "-q", "-b", "master");
        File.WriteAllText(Path.Combine(_modFolder, ".gitignore"), "theirs\n");
        Git("add", ".gitignore");
        Git("-c", "user.name=Them", "-c", "user.email=them@localhost", "commit", "-q", "-m", "Their own commit");
        var logBefore = Git("log", "--all", "--format=%H %s");
        var configBefore = File.ReadAllBytes(Path.Combine(_modFolder, ".git", "config"));

        Assert.True(TestAdapters.Source().HoldsAnotherRepository(_modFolder));
        Assert.Throws<InvalidOperationException>(
            () => TestAdapters.Source().Init(_modFolder, [PluginBaselines.OneRecordOf("A.esp")]));

        Assert.Equal(logBefore, Git("log", "--all", "--format=%H %s"));
        Assert.Equal("theirs\n", File.ReadAllText(Path.Combine(_modFolder, ".gitignore")));
        Assert.Equal(configBefore, File.ReadAllBytes(Path.Combine(_modFolder, ".git", "config")));
        Assert.False(Directory.Exists(Path.Combine(_modFolder, "plugin-source")));
    }

    [Fact]
    public void AnInitIntoABranchlessRepositoryTheUserMade_IsADefect_AndChangesNothingOfIt()
    {
        Git("init", "-q", "-b", "main");
        var before = GitDirContents();

        Assert.True(TestAdapters.Source().HoldsAnotherRepository(_modFolder));
        Assert.Throws<InvalidOperationException>(
            () => TestAdapters.Source().Init(_modFolder, [PluginBaselines.OneRecordOf("A.esp")]));

        Assert.Equal(before, GitDirContents());
        Assert.False(Directory.Exists(Path.Combine(_modFolder, "plugin-source")));
    }

    [Fact]
    public void AnInitWhosePluginWriteADefectStops_NamesWhatAnotherProgramPutInADirectoryItMade_AndIsNotARefusal()
    {
        var theirs = Path.Combine(_modFolder, "plugin-source", "A.esp", "theirs.txt");
        var files = new FilesThatFailMidway(
            new TreeFile("npc_/A.esp/000001.json", "{}"u8.ToArray()),
            () => File.WriteAllText(theirs, "theirs"));

        var failure = Assert.Throws<AggregateException>(
            () => TestAdapters.Source().Init(_modFolder, [(files, PluginBaselines.Decompiled("A.esp"))]));

        Assert.IsType<InvalidCastException>(failure.InnerException);
        Assert.Contains("plugin-source/A.esp \u2014 holds something this change did not write", failure.Message.Replace('\\', '/'));
        Assert.Equal("theirs", File.ReadAllText(theirs));
    }

    private sealed class FilesThatFailMidway(TreeFile first, Action beforeFailing) : IReadOnlyList<TreeFile>
    {
        public int Count => 2;

        public TreeFile this[int index] => index == 0 ? first : throw new InvalidCastException("defect");

        public IEnumerator<TreeFile> GetEnumerator()
        {
            yield return first;
            beforeFailing();
            throw new InvalidCastException("defect");
        }

        System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => GetEnumerator();
    }

    [Fact, Kind(Kinds.Posix)]
    public void AnInitIntoTheHalfMadeRepositoryOfACrashedInit_Recovers()
    {
        CrashAnInitAfterItMadeTheRepository();

        Assert.False(TestAdapters.Source().HoldsAnotherRepository(_modFolder));
        Assert.Null(TestAdapters.Source().Init(_modFolder, [PluginBaselines.OneRecordOf("A.esp")]));

        Assert.Equal(["Init SomeMod"], SubjectsOnMain());
    }

    private void CrashAnInitAfterItMadeTheRepository()
    {
        using var template = new ScratchDirectory("medit-init-template-");
        GitHooks.Write(template, "pre-commit", "chmod 555 \"$(dirname \"$0\")/..\"\nexit 1");
        var previous = Environment.GetEnvironmentVariable("GIT_TEMPLATE_DIR");
        Environment.SetEnvironmentVariable("GIT_TEMPLATE_DIR", Path.Combine(template, ".git"));
        var gitDir = Path.Combine(_modFolder, ".git");
        try
        {
            Assert.Contains(".git \u2014 could not be restored: ", InitRefused("Crashed.esp"), StringComparison.Ordinal);
            Assert.False(Directory.Exists(Path.Combine(_modFolder, "plugin-source")));
        }
        finally
        {
            Environment.SetEnvironmentVariable("GIT_TEMPLATE_DIR", previous);
            FileModes.Set(gitDir, "755");
        }
        File.Delete(Path.Combine(gitDir, "hooks", "pre-commit"));
    }

    private List<(string Path, string Hash)> GitDirContents() =>
        [.. Directory.EnumerateFiles(Path.Combine(_modFolder, ".git"), "*", SearchOption.AllDirectories)
            .Order(StringComparer.Ordinal)
            .Select(file => (file, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(file)))))];

    private string UnreadableFileTheCommitCannotAdd()
    {
        var path = Path.Combine(_modFolder, "plugin-source", "Other.esp", "Locked.json");
        Directory.CreateDirectory(Path.GetDirectoryName(path).Require());
        File.WriteAllText(path, "{}");
        return path;
    }

    private static (IReadOnlyList<TreeFile> Files, DecompiledPlugin Plugin) BaselineWhoseSecondFileNeedsADirectoryTheFirstFileOccupies(string plugin) =>
        ([
            new TreeFile("npc_", "{}"u8.ToArray()),
            new TreeFile($"npc_/{plugin}/000001.json", "{}"u8.ToArray()),
        ], PluginBaselines.Decompiled(plugin));

    private string[] SubjectsOnMain() =>
        Git("log", "--reverse", "--format=%s", "refs/heads/main").Split('\n', StringSplitOptions.RemoveEmptyEntries);

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class SourceRepositoryInitConfigTests
{
    private static void Init(string modFolder) => Assert.Null(TestAdapters.Source().Init(modFolder, [PluginBaselines.OneRecordOf("Test.esp")]));

    [Theory]
    [InlineData("core.longpaths", "true")]
    [InlineData("core.quotePath", "false")]
    [InlineData("commit.gpgsign", "false")]
    [InlineData("gc.autoDetach", "false")]
    public void AnInit_IsSetAsEveryRepositoryModbenchMakes(string key, string value)
    {
        using var modFolder = new ScratchDirectory("medit-init-config-");

        Init(modFolder);

        Assert.Equal(value, GitProbe.Run(Path.Combine(modFolder, ".git"), modFolder, "config", "--local", "--get", key).Trim());
    }

    [Fact]
    public void AnInitWithNoGlobalIdentityConfigured_StillCommits_WithARepoLocalFallbackIdentity()
    {
        using var modFolder = new ScratchDirectory("medit-init-config-");
        using var emptyHome = new ScratchDirectory("medit-init-config-home-");

        RunWithHomeXdgAndGlobalGitConfigScrubbedAndSystemGitConfigDisabled(emptyHome, () => Init(modFolder));

        var gitDir = Path.Combine(modFolder, ".git");
        var author = GitProbe.Run(gitDir, modFolder, "log", "-1", "--format=%an <%ae>", "main").Trim();
        Assert.Equal("Modbench <modbench@localhost>", author);
    }

    private static void RunWithHomeXdgAndGlobalGitConfigScrubbedAndSystemGitConfigDisabled(string emptyHome, Action body)
    {
        string[] variables = ["HOME", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"];
        var previous = variables.Select(Environment.GetEnvironmentVariable).ToArray();
        try
        {
            Environment.SetEnvironmentVariable("HOME", emptyHome);
            Environment.SetEnvironmentVariable("XDG_CONFIG_HOME", Path.Combine(emptyHome, ".config"));
            Environment.SetEnvironmentVariable("GIT_CONFIG_GLOBAL", Path.Combine(emptyHome, "nonexistent-gitconfig"));
            Environment.SetEnvironmentVariable("GIT_CONFIG_NOSYSTEM", "1");

            body();
        }
        finally
        {
            foreach (var (variable, value) in variables.Zip(previous))
                Environment.SetEnvironmentVariable(variable, value);
        }
    }
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class SourceRepositoryInitGitUnavailableTests
{
    [Fact]
    public void AnInitWithGitNotOnPath_IsRefusedSayingGitIsNotOnPath_AndLeavesTheFolderEmpty()
    {
        using var modFolder = new ScratchDirectory("medit-init-nogit-");

        var failure = GitOffPath.While(() => TestAdapters.Source().Init(modFolder, [PluginBaselines.OneRecordOf("Test.esp")]));

        Assert.Equal(
            "git was not found on PATH. Modbench's source mod features require git to be installed and on PATH.", failure.Require().Reason);
        Assert.Empty(Directory.EnumerateFileSystemEntries(modFolder));
    }
}

public sealed class SourceRepositoryInitGitignoreTests
{
    private static readonly (IReadOnlyList<TreeFile> Tree, DecompiledPlugin Plugin) Plugin = PluginBaselines.OneRecordOf("Test.esp");

    private static string[] CommittedPaths(string sourceFolder) =>
        GitProbe.Run(Path.Combine(sourceFolder, ".git"), sourceFolder, "ls-tree", "-r", "--name-only", "main")
            .Split('\n', StringSplitOptions.RemoveEmptyEntries);

    private static bool Ignored(string sourceFolder, string path) =>
        GitProbe.TryRun(Path.Combine(sourceFolder, ".git"), sourceFolder, out _, "check-ignore", path);

    [Theory]
    [InlineData("Test.esp", true)]
    [InlineData("textures/new.dds", false)]
    [InlineData("build.json", false)]
    [InlineData("docs/build.json", true)]
    [InlineData("My-plugin-source/notes.txt", true)]
    public void APathLaterPut_IsTracked_OnlyAsTheBuildFile_UnderThePluginSource_OrInTheFolderOfAnAsset(string path, bool ignored)
    {
        using var sourceFolder = new ScratchDirectory("medit-init-gitignore-");
        TestAdapters.Source().Init(sourceFolder, SourceInits.BuildFile, [Plugin], [Asset("textures/a.dds")], commit: true);

        Assert.Equal(ignored, Ignored(sourceFolder, path));
    }

    private static FileToCopy Asset(string path) => new(path, () => new MemoryStream("asset"u8.ToArray()));

    [Fact]
    public void AnInitWithAManifest_CommitsItAtTheRoot_ThoughItsNameHoldsGlobCharacters_AndLeavesAFileTheManifestNamesIgnored()
    {
        using var sourceFolder = new ScratchDirectory("medit-init-gitignore-");
        File.WriteAllText(Path.Combine(sourceFolder, "assets.nif"), "a file a package yields");

        TestAdapters.Source().Init(
            sourceFolder, SourceInits.BuildFile, [Plugin], [], true, null, new RootFile("Mod [Patch] #1!.manifest.json", "{}"u8.ToArray()));

        Assert.Equal(
            [".gitattributes", ".gitignore", "Mod [Patch] #1!.manifest.json", "build.json", "plugin-source/Test.esp/npc_/Test.esp/000001.json"],
            CommittedPaths(sourceFolder));
    }

    [Fact]
    public void AnIgnoredPathInTheFolderOfAnAsset_IsIgnored_WhileTheAssetStaysTracked()
    {
        using var sourceFolder = new ScratchDirectory("medit-init-gitignore-");

        TestAdapters.Source().Init(
            sourceFolder, SourceInits.BuildFile, [Plugin], [Asset("textures/a.dds")], true, null,
            new RootFile("Mod.manifest.json", "{}"u8.ToArray()), ["textures/b [1].dds"]);

        Assert.True(Ignored(sourceFolder, "textures/b [1].dds"));
        Assert.False(Ignored(sourceFolder, "textures/a.dds"));
    }
}

public sealed class SourceRepositoryInitTests : IDisposable
{
    private readonly ScratchDirectory _root = new("medit-init-");
    private readonly string _sourceFolder;

    public SourceRepositoryInitTests() => _sourceFolder = Directory.CreateDirectory(Path.Combine(_root, TestMod.Name)).FullName;

    public void Dispose() => _root.Dispose();

    private static readonly PluginAddress A = new("A.esp", TestMod.Name);

    [Fact]
    public void AnInit_IsOneCommitNamedForTheMod_HoldingEveryPluginsSourceTheAssetsAndTheBuildFile()
    {
        TestAdapters.Source().Init(
            _sourceFolder, SourceInits.BuildFile, [OneRecordOf("A.esp"), OneRecordOf("B.esp")], [Asset("textures/a.dds", "texture"), Asset("readme.txt", "readme")], commit: true);

        Assert.Equal([$"Init {TestMod.Name}"], SubjectsOnMain());
        Assert.Equal(
            [".gitattributes", ".gitignore", "build.json", "plugin-source/A.esp/npc_/A.esp/000001.json", "plugin-source/B.esp/npc_/B.esp/000001.json", "readme.txt", "textures/a.dds"],
            PathsIn("main"));
        Assert.Equal("the build file", Git("show", "main:build.json"));
    }

    [Fact]
    public void ARepair_IsTheSecondCommit_HoldingOnlyThatPluginsRepairedTree()
    {
        var repaired = new TreeCommit([new TreeFile("npc_/A.esp/000001.json", "{\"repaired\":1}"u8.ToArray())], "Repair A.esp");

        Assert.Null(TestAdapters.Source().Init(_sourceFolder, SourceInits.BuildFile, [OneRecordOf("A.esp"), OneRecordOf("B.esp")], [], true, (A, repaired)));

        Assert.Equal([$"Init {TestMod.Name}", "Repair A.esp"], SubjectsOnMain());
        Assert.Equal(["plugin-source/A.esp/npc_/A.esp/000001.json"], PathsIn("main"));
        Assert.Equal("{\"repaired\":1}", Git("show", "main:plugin-source/A.esp/npc_/A.esp/000001.json"));
        Assert.Equal(string.Empty, Git("status", "--porcelain"));
    }

    [Fact]
    public void AnInitWhoseRepairCommitFails_LeavesNoRepositoryAndNoFile()
    {
        TreeFile[] secondFileNeedsADirectoryTheFirstOccupies = [new("npc_", "{}"u8.ToArray()), new("npc_/A.esp/000002.json", "{}"u8.ToArray())];

        Assert.NotNull(TestAdapters.Source().Init(
            _sourceFolder, SourceInits.BuildFile, [OneRecordOf("A.esp")], [], true, (A, new TreeCommit(secondFileNeedsADirectoryTheFirstOccupies, "Repair A.esp"))));

        Assert.Empty(Directory.EnumerateFileSystemEntries(_sourceFolder));
    }

    [Fact]
    public void AModWithNoFiles_InitsInASourceFolderThatDoesNotExistYet()
    {
        Directory.Delete(_sourceFolder);

        Assert.Null(TestAdapters.Source().Init(_sourceFolder, SourceInits.BuildFile, [], [], commit: true));

        Assert.Equal([".gitattributes", ".gitignore", "build.json"], PathsIn("main"));
    }

    [Fact]
    public void AnInit_LeavesMainCheckedOut_WithNothingUncommitted()
    {
        TestAdapters.Source().Init(_sourceFolder, [OneRecordOf("A.esp"), OneRecordOf("B.esp")]);

        Assert.Equal(["main"], Git("branch", "--format=%(refname:short)").Split('\n', StringSplitOptions.RemoveEmptyEntries));
        Assert.Equal("main", Git("symbolic-ref", "--short", "HEAD").Trim());
        Assert.Equal(string.Empty, Git("status", "--porcelain"));
    }

    [Fact]
    public void AnInitIntoAModThatAlreadyHasARepository_IsADefect_AndChangesNothingOfIt()
    {
        TestAdapters.Source().Init(_sourceFolder, [OneRecordOf("A.esp")]);
        var mainBefore = Git("rev-parse", "refs/heads/main");

        Assert.Throws<InvalidOperationException>(() => TestAdapters.Source().Init(_sourceFolder, [OneRecordOf("B.esp")]));

        Assert.Equal(mainBefore, Git("rev-parse", "refs/heads/main"));
        Assert.False(Directory.Exists(Path.Combine(_sourceFolder, "plugin-source", "B.esp")));
    }

    private static FileToCopy Asset(string path, string text) => new(path, () => new MemoryStream(Encoding.UTF8.GetBytes(text)));

    private string[] SubjectsOnMain() =>
        Git("log", "--reverse", "--format=%s", "refs/heads/main").Split('\n', StringSplitOptions.RemoveEmptyEntries);

    private string[] PathsIn(string revision) =>
        Git("show", "--name-only", "--format=", revision).Split('\n', StringSplitOptions.RemoveEmptyEntries);

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(_sourceFolder, ".git"), _sourceFolder, args);
}

public sealed partial class SourceRepositoryUncommittedInitTests
{
    [Fact]
    public void TheIndex_HoldsWhatAnInitTracks_AndNothingIsCommitted_YetTheModIsASourceMod()
    {
        Assert.True(TestAdapters.Source().IsSourceMod(_modFolder));
        Assert.Equal(
            [".gitattributes", ".gitignore", "build.json", Was, "textures/a.dds"],
            Git("ls-files").Split('\n', StringSplitOptions.RemoveEmptyEntries));
        Assert.Equal(string.Empty, Git("for-each-ref", "refs/heads"));
    }
}
