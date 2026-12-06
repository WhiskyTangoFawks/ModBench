using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests;

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class SubmoduleFolderMoveTests : PinnedSourceSubmodule
{
    [Fact]
    public void AMovedSubmodule_IsPinnedAtItsNewPath_AndItsGitDirectoryNamesItsNewFolder()
    {
        CommitAtHead(_commits["second"]).Value();
        var moved = Path.Combine(_submodule.Instance, "source", "Renamed");
        Directory.Move(SourceFolder, moved);

        Assert.Null(TestAdapters.Source().FollowSourceFolderMove(TestMarks.Unheld, SourceFolder, moved));

        Assert.Equal($"160000 {_commits["second"]} 0\tsource/Renamed\n", Git(_submodule.Instance, "ls-files", "-s", "--", "source"));
        var gitDir = Path.Combine(_submodule.Instance, ".git", "modules", _submodule.Name);
        Assert.Equal(moved, Path.GetFullPath(GitProbe.Run(gitDir, moved, "config", "core.worktree").Trim(), gitDir));
    }
}

public sealed class SourceFolderMoveInTheInstanceRepositoryTests : SourceModInTheInstanceRepository
{
    [Fact]
    public void AMoveOfASourceFolder_MovesTheFolder_ThenEachOfTheFilesItHoldsThatTheMoveNames()
    {
        Directory.CreateDirectory(_sourceFolder);
        File.WriteAllText(Path.Combine(_sourceFolder, "TestMod.manifest.json"), "{}");
        var renamed = SourceFolderOf("Renamed");

        var changes = TestAdapters.Source().ChangesToMoveSourceFolder(
            _sourceFolder, renamed, [new SourceMove("TestMod.manifest.json", "Renamed.manifest.json"), new SourceMove("absent.json", "other.json")]).Value();

        Assert.Equal(
            [new SourceMove(_sourceFolder, renamed), new SourceMove(Path.Combine(renamed, "TestMod.manifest.json"), Path.Combine(renamed, "Renamed.manifest.json"))],
            changes.Moves);
        Assert.True(Directory.Exists(_sourceFolder));
    }

    [Theory]
    [InlineData("Old Name", "New Name", "!/Old\\ Name.manifest.json", "!/New\\ Name.manifest.json", "\n")]
    [InlineData("Old#[1]!", "New#[1]!", "!/Old\\#\\[1\\]\\!.manifest.json", "!/New\\#\\[1\\]\\!.manifest.json", "\n")]
    [InlineData("Old Name", "New Name", "!/Old\\ Name.manifest.json", "!/New\\ Name.manifest.json", "\r\n")]
    public void AMoveOfASourceFolder_RewritesTheIgnoreListLineThatLetsTheRenamedManifestIn_AndKeepsEveryOtherLine(
        string oldName, string newName, string oldLine, string newLine, string lineEnd)
    {
        string Ignores(string line) => $"*{lineEnd}!/.gitignore\r\n{line}{lineEnd}# mine: {oldLine}\n!/other.json";
        Directory.CreateDirectory(_sourceFolder);
        File.WriteAllText(Path.Combine(_sourceFolder, ".gitignore"), Ignores(oldLine));
        File.WriteAllText(Path.Combine(_sourceFolder, $"{oldName}.manifest.json"), "{}");
        var renamed = SourceFolderOf("Renamed");

        var changes = TestAdapters.Source().ChangesToMoveSourceFolder(
            _sourceFolder, renamed, [new SourceMove($"{oldName}.manifest.json", $"{newName}.manifest.json")]).Value();

        var document = Assert.Single(changes.Documents);
        Assert.Equal(Path.Combine(renamed, ".gitignore"), document.Path);
        Assert.Equal(Ignores(newLine), document.Text);
    }

    [Theory]
    [MemberData(nameof(WithoutTheManifestsLine))]
    public void AMoveOfASourceFolder_ChangesNoIgnoreList_WhenItLacksTheLine_OrThereIsNone(string _, Action<string> ignoreListIn)
    {
        Directory.CreateDirectory(_sourceFolder);
        File.WriteAllText(Path.Combine(_sourceFolder, "TestMod.manifest.json"), "{}");
        ignoreListIn(_sourceFolder);

        var changes = TestAdapters.Source().ChangesToMoveSourceFolder(
            _sourceFolder, SourceFolderOf("Renamed"), [new SourceMove("TestMod.manifest.json", "Renamed.manifest.json")]).Value();

        Assert.Empty(changes.Documents);
    }

    [Fact]
    public void AMovedSourceFolderWithItsIgnoreListRewritten_NoLongerIgnoresItsManifest_AndAddRecordsARename()
    {
        const string Old = "Old Name";
        const string New = "New Name";
        var folder = SourceFolderOf(Old);
        Directory.CreateDirectory(folder);
        File.WriteAllText(Path.Combine(folder, $"{Old}.manifest.json"), "{}");
        File.WriteAllText(Path.Combine(folder, ".gitignore"), "*\n!/Old\\ Name.manifest.json\n");
        Git("add", "-f", "--", $"source/{Old}");
        Git("commit", "-q", "-m", "Source");
        var renamed = SourceFolderOf(New);
        var changes = TestAdapters.Source().ChangesToMoveSourceFolder(folder, renamed, [new SourceMove($"{Old}.manifest.json", $"{New}.manifest.json")]).Value();

        Directory.Move(folder, renamed);
        File.Move(Path.Combine(renamed, $"{Old}.manifest.json"), Path.Combine(renamed, $"{New}.manifest.json"));
        var document = Assert.Single(changes.Documents);
        File.WriteAllText(document.Path, document.Text);

        Assert.False(GitProbe.TryRun(Path.Combine(_instance, ".git"), _instance, out _, "check-ignore", "-q", "--", $"source/{New}/{New}.manifest.json"));
        Git("add", "-A");
        Assert.StartsWith("R", Git("diff", "--cached", "--name-status", "-M").Split('\n').Single(line => line.Contains(".manifest.json")));
    }

    [Fact]
    public void AMoveOfASourceFolderOntoAFolderAlreadyThere_IsTaken_NamingIt()
    {
        Directory.CreateDirectory(_sourceFolder);
        var taken = Directory.CreateDirectory(SourceFolderOf("Taken")).FullName;

        var failure = TestAdapters.Source().ChangesToMoveSourceFolder(_sourceFolder, taken, []).Stopped();

        Assert.Equal($"'{taken}' is already there, so '{_sourceFolder}' was not moved.", Assert.IsType<SourceFailure.Taken>(failure).Reason);
    }

    [Fact]
    public void AMoveOfASourceFolderWhoseFileWouldTakeTheNameOfAnother_IsTaken()
    {
        Directory.CreateDirectory(_sourceFolder);
        File.WriteAllText(Path.Combine(_sourceFolder, "TestMod.manifest.json"), "{}");
        File.WriteAllText(Path.Combine(_sourceFolder, "Renamed.manifest.json"), "{}");

        var failure = TestAdapters.Source().ChangesToMoveSourceFolder(
            _sourceFolder, SourceFolderOf("Renamed"), [new SourceMove("TestMod.manifest.json", "Renamed.manifest.json")]).Stopped();

        Assert.IsType<SourceFailure.Taken>(failure);
    }

    [Fact]
    public void AMovedSourceFolder_IsHeldInTheIndexUnderItsNewPath_StagedAsItWas_SoItIsStillASourceMod()
    {
        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true));
        File.WriteAllText(Path.Combine(_sourceFolder, "build.json"), "staged");
        Git("add", "--", $"source/{TestMod.Name}/build.json");
        StageAnotherChange();
        var held = Git("ls-files", "-s", "--", $"source/{TestMod.Name}").Replace($"\tsource/{TestMod.Name}/", "\tsource/Renamed/", StringComparison.Ordinal);
        var renamed = SourceFolderOf("Renamed");
        Directory.Move(_sourceFolder, renamed);

        var (failure, written) = WrittenFiles.Of(() => TestAdapters.Source().FollowSourceFolderMove(TestMarks.Unheld, _sourceFolder, renamed));

        Assert.Null(failure);
        Assert.Equal([Path.Combine(_instance, ".git")], written);
        Assert.Equal((held, ""), (Git("ls-files", "-s", "--", "source/Renamed"), Git("ls-files", "-s", "--", $"source/{TestMod.Name}")));
        Assert.Contains("modlist.txt", Lines(Git("diff", "--cached", "--name-only")));
        Assert.True(TestAdapters.Source().IsSourceMod(renamed));
    }

    [Fact]
    public void AMovedSourceFolder_KeepsTheBinaryLastWrittenForItsPlugin()
    {
        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true));
        TestAdapters.Source().OverFolder(TestMod.In(_sourceFolder), GameRelease.Fallout4).WriteBinary(TestMarks.Unheld, A, "WRITTEN", () => { }).Value();
        var renamed = SourceFolderOf("Renamed");
        Directory.Move(_sourceFolder, renamed);

        Assert.Null(TestAdapters.Source().FollowSourceFolderMove(TestMarks.Unheld, _sourceFolder, renamed));

        var moved = TestAdapters.Source().OverFolder(new PluginProvider.FromMod("Renamed", renamed, renamed), GameRelease.Fallout4);
        Assert.Equal(["WRITTEN"], moved.LastWrittenBinarySha256s(A with { Origin = "Renamed" }).Value());
    }

    public static TheoryData<string, Action<string>> WithoutTheManifestsLine => new()
    {
        { "no ignore list", _ => { } },
        { "an ignore list without the line", folder => File.WriteAllText(Path.Combine(folder, ".gitignore"), "*\n!/build.json\n") },
    };
}
