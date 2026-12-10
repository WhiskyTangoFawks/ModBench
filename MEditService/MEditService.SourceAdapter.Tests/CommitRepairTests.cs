using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests;

public sealed class SourceRepositoryCommitRepairTests : IDisposable
{
    private const string Plugin = "A.esp";
    private const string Was = "plugin-source/A.esp/npc_/A.esp/000001.json";
    private static readonly PluginAddress Address = new(Plugin, "TestMod");
    private static readonly TreeCommit Baseline = new([File("npc_/A.esp/000001.json", "{\"baseline\":1}")], "Decompile A.esp as it was");
    private static readonly TreeCommit Repaired = new([File("npc_/A.esp/000001.json", "{\"repaired\":1}")], "Repair A.esp");
    private readonly ScratchDirectory _modFolder = new("medit-commit-repair-");

    public SourceRepositoryCommitRepairTests() =>
        TestAdapters.Source().Init(_modFolder, [([File("npc_/A.esp/000001.json", "{\"was\":1}")], PluginBaselines.Decompiled(Plugin))]);

    public void Dispose() => _modFolder.Dispose();

    [Fact]
    public void ARepair_CommitsTheBaselineTree_ThenTheRepairedTree_OnTheCheckedOutBranch()
    {
        var before = Head();

        Assert.Null(Repository.CommitRepair(TestMarks.Unheld, Address, Baseline, Repaired));

        Assert.Equal(["Repair A.esp", "Decompile A.esp as it was"], Git("log", "-2", "--format=%s").TrimEnd('\n').Split('\n'));
        Assert.Equal(before, Git("rev-parse", "HEAD~2").Trim());
        Assert.Equal("{\"baseline\":1}", Git("cat-file", "-p", $"HEAD~1:{Was}"));
        Assert.Equal("{\"repaired\":1}", Git("cat-file", "-p", $"HEAD:{Was}"));
        Assert.Empty(Git("status", "--porcelain"));
    }

    [Fact]
    public void ARepairTheBranchAlreadyHolds_CommitsNothing()
    {
        Assert.Null(Repository.CommitRepair(TestMarks.Unheld, Address, Baseline, Repaired));
        var repaired = Head();

        Assert.Null(Repository.CommitRepair(TestMarks.Unheld, Address, Baseline, Repaired));

        Assert.Equal(repaired, Head());
        Assert.Empty(Git("status", "--porcelain"));
    }

    [Fact]
    public void ARepairOverItsBaseline_CommitsOnlyTheRepair()
    {
        Assert.Null(Repository.CommitRepair(TestMarks.Unheld, Address, Baseline, Repaired));
        Git("reset", "-q", "--hard", "HEAD~1");
        var baseline = Head();

        Assert.Null(Repository.CommitRepair(TestMarks.Unheld, Address, Baseline, Repaired));

        Assert.Equal(baseline, Git("rev-parse", "HEAD~1").Trim());
        Assert.Equal("{\"repaired\":1}", Git("cat-file", "-p", $"HEAD:{Was}"));
    }

    [Fact]
    public void ARepair_CommitsARecordFileTheUsersExcludesIgnore()
    {
        System.IO.File.WriteAllText(Path.Combine(Directory.CreateDirectory(Path.Combine(_modFolder, ".git", "info")).FullName, "exclude"), "*.json\n");
        var added = new TreeCommit([File("npc_/A.esp/000001.json", "{\"repaired\":1}"), File("npc_/A.esp/000002.json", "{\"added\":1}")], "Repair A.esp");

        Assert.Null(Repository.CommitRepair(TestMarks.Unheld, Address, Baseline, added));

        Assert.Equal("{\"added\":1}", Git("cat-file", "-p", "HEAD:plugin-source/A.esp/npc_/A.esp/000002.json"));
    }

    [Fact]
    public void ARepair_LeavesWhatIsStagedOutsideThePluginsSource_StagedAndUncommitted()
    {
        var other = Path.Combine(Directory.CreateDirectory(Path.Combine(_modFolder, "plugin-source", "B.esp")).FullName, "b.json");
        System.IO.File.WriteAllText(other, "{}");
        Git("add", "--", other);

        Assert.Null(Repository.CommitRepair(TestMarks.Unheld, Address, Baseline, Repaired));

        Assert.Equal("A  plugin-source/B.esp/b.json", Git("status", "--porcelain").TrimEnd('\n'));
    }

    [Fact]
    public void ARepairWhoseSecondCommitFails_LeavesTheBranchTheIndexAndTheSourceAsTheyWere()
    {
        var before = Head();
        GitHooks.Write(_modFolder, "commit-msg", "grep -q Repair \"$1\" && exit 1\nexit 0");

        Assert.IsType<SourceFailure.GitFailed>(Repository.CommitRepair(TestMarks.Unheld, Address, Baseline, Repaired));

        Assert.Equal(before, Head());
        Assert.Empty(Git("status", "--porcelain"));
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(_modFolder, Was)));
    }

    public static TheoryData<string, string[], string, string?, string> WhatAnotherProgramDidDuringTheRepair => new()
    {
        { "echo theirs > 'ROOT/armo/theirs.txt'", ["npc_/A.esp/000001.json", "armo/A.esp/000003.json"], "armo/theirs.txt", "theirs", "armo — holds something this change did not write" },
        { "echo theirs > 'ROOT/npc_/A.esp/000001.json'", ["npc_/A.esp/000001.json"], "npc_/A.esp/000001.json", "theirs", "000001.json — changed by something else" },
        { "rm 'ROOT/npc_/A.esp/000001.json'", ["npc_/A.esp/000001.json"], "npc_/A.esp/000001.json", null, "000001.json — removed by something else" },
        { "mkdir -p 'ROOT/npc_/A.esp'\necho theirs > 'ROOT/npc_/A.esp/000001.json'", ["armo/A.esp/000003.json"], "npc_/A.esp/000001.json", "theirs", "000001.json — written by something else" },
    };

    [Fact]
    public void AFailedRepair_TakesBackItsOwnFile_FromADirectoryAnotherProgramAlsoWroteInto()
    {
        RepairWhoseFirstCommitRunsThenFails($"echo theirs > '{Path.Combine(Root, "armo", "theirs.txt")}'", [File("npc_/A.esp/000001.json", "{}"), File("armo/A.esp/000003.json", "{}")]);

        Assert.False(System.IO.File.Exists(Path.Combine(Root, "armo", "A.esp", "000003.json")));
    }

    [Theory]
    [MemberData(nameof(WhatAnotherProgramDidDuringTheRepair))]
    public void AFailedRepair_LeavesWhatAnotherProgramDidToAFile_AndNamesIt(string script, string[] written, string path, string? theirs, string named)
    {
        var failure = RepairWhoseFirstCommitRunsThenFails(script.Replace("ROOT", Root, StringComparison.Ordinal), [.. written.Select(file => File(file, "{}"))]);

        Assert.Equal(theirs, TextAt(Path.Combine(Root, path))?.Trim());
        Assert.Contains(named, failure.Reason.Replace('\\', '/'), StringComparison.Ordinal);
    }

    [Fact]
    public void AFailedRepair_PutsBackADirectoryItEmptiedAndAnotherProgramThenFilled_NamingNothing()
    {
        var theirs = Path.Combine(Root, "npc_", "A.esp", "theirs.txt");

        var failure = RepairWhoseFirstCommitRunsThenFails($"echo theirs > '{theirs}'", [File("npc_/A.esp/000002.json", "{}")]);

        Assert.Equal("theirs", System.IO.File.ReadAllText(theirs).Trim());
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(Root, "npc_", "A.esp", "000001.json")));
        Assert.DoesNotContain("Not put back", failure.Reason);
    }

    [Fact]
    public void AFailedRepairWhoseRollbackStepFails_StillPutsBackTheRest_AndKeepsTheCause()
    {
        Repository.ReplaceSourceFrom(TestMarks.Unheld, Address, [File("npc_/A.esp/000001.json", "{\"was\":1}"), File("npc_/A.esp/000002.json", "{\"was\":2}")]).Wrote();
        var first = Path.Combine(Root, "npc_", "A.esp", "000001.json");
        var second = Path.Combine(Root, "npc_", "A.esp", "000002.json");

        var failure = RepairWhoseFirstCommitRunsThenFails($"mkdir -p '{second}'\necho theirs > '{second}/theirs.txt'", [File("armo/A.esp/000003.json", "{}")]);

        Assert.StartsWith("git commit failed (1) Not put back: ", failure.Reason, StringComparison.Ordinal);
        Assert.Contains("000002.json — could not be restored", failure.Reason);
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(first));
    }

    private SourceFailure.GitFailed RepairWhoseFirstCommitRunsThenFails(string script, TreeFile[] files)
    {
        GitHooks.Write(_modFolder, "pre-commit", $"{script}\nexit 1");
        var repair = new TreeCommit(files, "Repair A.esp");
        return Assert.IsType<SourceFailure.GitFailed>(Repository.CommitRepair(TestMarks.Unheld, Address, repair, repair));
    }

    private string Root => PluginSourceRoot.In(_modFolder, Plugin);

    private static string? TextAt(string path) => System.IO.File.Exists(path) ? System.IO.File.ReadAllText(path) : null;

    private string Head() => Git("rev-parse", "HEAD").Trim();

    private ISourceRepository Repository => TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    private static TreeFile File(string underRoot, string text) => new(underRoot, System.Text.Encoding.UTF8.GetBytes(text));

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);
}

public sealed class CommitRepairAfterAnUncommittedInitTests : SourceModWithAnUncommittedInit
{
    [Fact]
    public void ARepair_MakesTheRootCommitOfThePluginsSourceAlone_LeavingTheRestStaged()
    {
        var repaired = new TreeCommit([File("npc_/A.esp/000001.json", "{\"repaired\":1}")], "Repair A.esp");
        var baseline = new TreeCommit([File("npc_/A.esp/000001.json", "{\"baseline\":1}")], "Decompile A.esp as it was");

        Assert.Null(Repository.CommitRepair(TestMarks.Unheld, Address, baseline, repaired));

        Assert.Equal(["Repair A.esp", "Decompile A.esp as it was"], Git("log", "--format=%s").TrimEnd('\n').Split('\n'));
        Assert.Equal("{\"repaired\":1}", Git("cat-file", "-p", $"HEAD:{Was}"));
        Assert.Contains("A  textures/a.dds", Git("status", "--porcelain"), StringComparison.Ordinal);
    }

    [Fact]
    public void ARepairWhoseSecondCommitFails_LeavesNoCommitAndTheFilesStaged()
    {
        GitHooks.Write(_modFolder, "commit-msg", "grep -q Repair \"$1\" && exit 1\nexit 0");
        var repaired = new TreeCommit([File("npc_/A.esp/000001.json", "{\"repaired\":1}")], "Repair A.esp");
        var baseline = new TreeCommit([File("npc_/A.esp/000001.json", "{\"baseline\":1}")], "Decompile A.esp as it was");

        Assert.IsType<SourceFailure.GitFailed>(Repository.CommitRepair(TestMarks.Unheld, Address, baseline, repaired));

        Assert.Equal(string.Empty, Git("for-each-ref", "refs/heads"));
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(_modFolder, Was)));
        Assert.Equal(
            [".gitattributes", ".gitignore", "build.json", Was, "textures/a.dds"],
            Git("ls-files").Split('\n', StringSplitOptions.RemoveEmptyEntries));
    }
}

public sealed class CommitRepairInTheInstanceRepositoryTests : SourceModInTheInstanceRepository
{
    [Fact]
    public void ARepair_CommitsThePluginsSourceAlone_AndWhatElseIsStagedStaysStaged()
    {
        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true));
        StageAnotherChange();
        var repaired = new TreeCommit([new TreeFile("npc_/A.esp/000001.json", "{\"repaired\":1}"u8.ToArray())], "Repair A.esp");
        var baseline = new TreeCommit([new TreeFile("npc_/A.esp/000001.json", "{\"baseline\":1}"u8.ToArray())], "Decompile A.esp as it was");

        Assert.Null(TestAdapters.OpenSourceMod(_sourceFolder, GameRelease.Fallout4).CommitRepair(TestMarks.Unheld, A, baseline, repaired));

        Assert.Equal(["Repair A.esp", "Decompile A.esp as it was"], Lines(Git("log", "-2", "--format=%s")));
        Assert.Equal("{\"repaired\":1}", Git("cat-file", "-p", $"HEAD:source/{TestMod.Name}/{Document}"));
        Assert.Equal(["modlist.txt"], Lines(Git("diff", "--cached", "--name-only")));
    }
}
