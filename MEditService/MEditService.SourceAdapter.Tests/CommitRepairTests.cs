using System.Text;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests;

public sealed class SourceRepositoryCommitRepairTests : IDisposable
{
    private const string Plugin = "A.esp";
    private const string Sha = "ABCDEF0123";
    private const string Was = "plugin-source/A.esp/npc_/A.esp/000001.json";
    private static readonly PluginAddress Address = new(Plugin, "TestMod");
    private static readonly TreeCommit Baseline = new([File("npc_/A.esp/000001.json", "{\"baseline\":1}")], "Decompile A.esp as it was");
    private static readonly TreeCommit Repaired = new([File("npc_/A.esp/000001.json", "{\"repaired\":1}")], "Repair A.esp");
    private readonly ScratchDirectory _modFolder = new("medit-commit-repair-");

    public SourceRepositoryCommitRepairTests() =>
        TestAdapters.Source().Init(_modFolder, [([File("npc_/A.esp/000001.json", "{\"was\":1}")], PluginBaselines.Decompiled(Plugin))]);

    public void Dispose() => _modFolder.Dispose();

    [Fact]
    public void ARepair_CommitsTheBaselineTree_ThenTheRepairedTree_OnTheCheckedOutBranch_AndParksTheBinary()
    {
        var before = Head();

        Assert.Null(Repository.CommitRepair(Address, Baseline, Repaired, Sha));

        Assert.Equal(["Repair A.esp", "Decompile A.esp as it was"], Git("log", "-2", "--format=%s").TrimEnd('\n').Split('\n'));
        Assert.Equal(before, Git("rev-parse", "HEAD~2").Trim());
        Assert.Equal("{\"baseline\":1}", Git("cat-file", "-p", $"HEAD~1:{Was}"));
        Assert.Equal("{\"repaired\":1}", Git("cat-file", "-p", $"HEAD:{Was}"));
        Assert.Empty(Git("status", "--porcelain"));
        Assert.Equal([Sha], Repository.LastWrittenBinarySha256s(Address).Value());
    }

    [Fact]
    public void ARepairTheBranchAlreadyHolds_CommitsNothing()
    {
        Assert.Null(Repository.CommitRepair(Address, Baseline, Repaired, Sha));
        var repaired = Head();

        Assert.Null(Repository.CommitRepair(Address, Baseline, Repaired, Sha));

        Assert.Equal(repaired, Head());
        Assert.Empty(Git("status", "--porcelain"));
        Assert.Equal([Sha], Repository.LastWrittenBinarySha256s(Address).Value());
    }

    [Fact]
    public void ARepairOverItsBaseline_CommitsOnlyTheRepair()
    {
        Assert.Null(Repository.CommitRepair(Address, Baseline, Repaired, Sha));
        Git("reset", "-q", "--hard", "HEAD~1");
        var baseline = Head();

        Assert.Null(Repository.CommitRepair(Address, Baseline, Repaired, Sha));

        Assert.Equal(baseline, Git("rev-parse", "HEAD~1").Trim());
        Assert.Equal("{\"repaired\":1}", Git("cat-file", "-p", $"HEAD:{Was}"));
    }

    [Fact]
    public void ARepair_LeavesWhatIsStagedOutsideThePluginsSource_StagedAndUncommitted()
    {
        var other = Path.Combine(Directory.CreateDirectory(Path.Combine(_modFolder, "plugin-source", "B.esp")).FullName, "b.json");
        System.IO.File.WriteAllText(other, "{}");
        Git("add", "--", other);

        Assert.Null(Repository.CommitRepair(Address, Baseline, Repaired, Sha));

        Assert.Equal("A  plugin-source/B.esp/b.json", Git("status", "--porcelain").TrimEnd('\n'));
    }

    [Fact]
    public void ARepairWhoseSecondCommitFails_LeavesTheBranchTheIndexAndTheSourceAsTheyWere()
    {
        var before = Head();
        GitHooks.Write(_modFolder, "commit-msg", "grep -q Repair \"$1\" && exit 1\nexit 0");

        Assert.IsType<SourceFailure.GitFailed>(Repository.CommitRepair(Address, Baseline, Repaired, Sha));

        Assert.Equal(before, Head());
        Assert.Empty(Git("status", "--porcelain"));
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(_modFolder, Was)));
        Assert.Empty(Repository.LastWrittenBinarySha256s(Address).Value());
    }

    private string Head() => Git("rev-parse", "HEAD").Trim();

    private ISourceRepository Repository => TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    private static TreeFile File(string underRoot, string text) => new(underRoot, System.Text.Encoding.UTF8.GetBytes(text));

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);
}

public sealed partial class SourceRepositoryUncommittedInitTests : IDisposable
{
    private const string Plugin = "A.esp";
    private const string Sha = "ABCDEF0123";
    private const string Compiled = "0123456789";
    private const string Was = "plugin-source/A.esp/npc_/A.esp/000001.json";
    private static readonly PluginAddress Address = new(Plugin, "TestMod");
    private readonly ScratchDirectory _modFolder = new("medit-uncommitted-init-");

    public SourceRepositoryUncommittedInitTests() =>
        Assert.Null(TestAdapters.Source().Init(
            _modFolder, SourceInits.BuildFile, [([File("npc_/A.esp/000001.json", "{\"was\":1}")], PluginBaselines.Decompiled(Plugin, Sha))],
            [new FileToCopy("textures/a.dds", () => new MemoryStream(Encoding.UTF8.GetBytes("texture")))], commit: false));

    public void Dispose() => _modFolder.Dispose();

    [Fact]
    public void ARepair_MakesTheRootCommitOfThePluginsSourceAlone_LeavingTheRestStaged()
    {
        var repaired = new TreeCommit([File("npc_/A.esp/000001.json", "{\"repaired\":1}")], "Repair A.esp");
        var baseline = new TreeCommit([File("npc_/A.esp/000001.json", "{\"baseline\":1}")], "Decompile A.esp as it was");

        Assert.Null(Repository.CommitRepair(Address, baseline, repaired, Compiled));

        Assert.Equal(["Repair A.esp", "Decompile A.esp as it was"], Git("log", "--format=%s").TrimEnd('\n').Split('\n'));
        Assert.Equal("{\"repaired\":1}", Git("cat-file", "-p", $"HEAD:{Was}"));
        Assert.Equal([Compiled], Repository.LastWrittenBinarySha256s(Address).Value());
        Assert.Contains("A  textures/a.dds", Git("status", "--porcelain"), StringComparison.Ordinal);
    }

    [Fact]
    public void ARepairWhoseSecondCommitFails_LeavesNoCommitAndTheFilesStaged()
    {
        GitHooks.Write(_modFolder, "commit-msg", "grep -q Repair \"$1\" && exit 1\nexit 0");
        var repaired = new TreeCommit([File("npc_/A.esp/000001.json", "{\"repaired\":1}")], "Repair A.esp");
        var baseline = new TreeCommit([File("npc_/A.esp/000001.json", "{\"baseline\":1}")], "Decompile A.esp as it was");

        Assert.IsType<SourceFailure.GitFailed>(Repository.CommitRepair(Address, baseline, repaired, Compiled));

        Assert.Equal(string.Empty, Git("for-each-ref", "refs/heads"));
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(_modFolder, Was)));
        Assert.Equal(
            [".gitattributes", ".gitignore", "build.json", Was, "textures/a.dds"],
            Git("ls-files").Split('\n', StringSplitOptions.RemoveEmptyEntries));
    }

    private ISourceRepository Repository => TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    private static TreeFile File(string underRoot, string text) => new(underRoot, Encoding.UTF8.GetBytes(text));

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);
}

public sealed partial class SourceModInTheInstanceRepositoryTests
{
    [Fact]
    public void ARepair_CommitsThePluginsSourceAlone_AndWhatElseIsStagedStaysStaged()
    {
        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true));
        StageAnotherChange();
        var repaired = new TreeCommit([new TreeFile("npc_/A.esp/000001.json", "{\"repaired\":1}"u8.ToArray())], "Repair A.esp");
        var baseline = new TreeCommit([new TreeFile("npc_/A.esp/000001.json", "{\"baseline\":1}"u8.ToArray())], "Decompile A.esp as it was");

        Assert.Null(TestAdapters.OpenSourceMod(_sourceFolder, GameRelease.Fallout4).CommitRepair(A, baseline, repaired, "ABCDEF"));

        Assert.Equal(["Repair A.esp", "Decompile A.esp as it was"], Lines(Git("log", "-2", "--format=%s")));
        Assert.Equal("{\"repaired\":1}", Git("cat-file", "-p", $"HEAD:source/{TestMod.Name}/{Document}"));
        Assert.Equal(["modlist.txt"], Lines(Git("diff", "--cached", "--name-only")));
    }
}
