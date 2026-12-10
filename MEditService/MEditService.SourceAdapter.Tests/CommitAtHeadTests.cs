using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;

namespace MEditService.SourceAdapter.Tests;

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class SourceCloneUnderUserGitConfigTests : IDisposable
{
    private readonly ScratchDirectory _root = new("medit-clone-user-config-");

    public void Dispose() => _root.Dispose();

    [Fact]
    public void AClone_UnderAUserConfigThatNamesAnotherDefaultRemote_StillTakesTheRemotesMain()
    {
        using var submodule = new PinnedSubmodule(_root);
        var release = submodule.Commit(("readme.txt", "release"));
        PinnedSubmodule.Git(submodule.Remote, "checkout", "-q", "-b", "edit");
        submodule.Pin(release);

        UserGitConfig.With("clone.defaultRemoteName", "upstream", () =>
            Assert.Single(TestAdapters.Source().CommitsAtHead(TestMarks.Unheld, [new Submodule(submodule.Folder, release, null)], CancellationToken.None)).Value());

        Assert.Equal(release, PinnedSubmodule.Git(submodule.Folder, "rev-parse", "main").Trim());
    }
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class CommitAtHeadOfASubmoduleTests : PinnedSourceSubmodule
{
    [Fact]
    public void AFolderHoldingARepositoryWithNoCommit_IsUnreadable_NamingIt()
    {
        Directory.CreateDirectory(SourceFolder);
        Assert.Null(TestAdapters.Source().Init(SourceFolder, SourceInits.BuildFile, [], [], commit: false));

        var failure = Assert.Single(TestAdapters.Source().CommitsAtHead(TestMarks.Unheld, [new Submodule(SourceFolder, _commits["first"], null)], CancellationToken.None)).Stopped();

        Assert.Equal($"'{SourceFolder}' holds no commit.", Assert.IsType<SourceFailure.Unreadable>(failure).Reason);
    }

    [Fact]
    public void ASubmoduleFolderACloneLeftEmpty_IsCheckedOutByGitAtItsPin_AsASourceMod()
    {
        Directory.CreateDirectory(SourceFolder);

        Assert.Equal(_commits["first"], CommitAtHead(_commits["first"]).Value().Commit);

        Assert.Equal(_commits["first"], Git(SourceFolder, "rev-parse", "HEAD").Trim());
        Assert.True(TestAdapters.Source().IsSourceMod(SourceFolder));
    }

    [Fact]
    public void EachSubmoduleOfAClone_IsSetAsInitSetsARepository()
    {
        using var other = new PinnedSubmodule(_root, "Other");
        _submodule.Pin(_commits["second"]);
        var otherPin = other.Commit(("build.json", "{}"));
        other.Pin(otherPin);

        TestAdapters.Source().CommitsAtHead(
            TestMarks.Unheld, [new Submodule(SourceFolder, _commits["second"], null), new Submodule(other.Folder, otherPin, null)], CancellationToken.None);

        Assert.Equal((("true", "false", "false", "false"), ("true", "false", "false", "false")), (Settings(SourceFolder), Settings(other.Folder)));
    }

    [Fact]
    public void AClone_BesideAGitlinkThatGitmodulesDoesNotName_IsCheckedOutAtItsPin()
    {
        Git(_submodule.Instance, "update-index", "--add", "--cacheinfo", $"160000,{_commits["first"]},unnamed");

        Assert.Equal(_commits["second"], CommitAtHead(_commits["second"]).Value().Commit);
    }

    private static (string, string, string, string) Settings(string folder) =>
        (Setting(folder, "core.longpaths"), Setting(folder, "core.quotePath"), Setting(folder, "commit.gpgsign"), Setting(folder, "gc.autoDetach"));

    private static string Setting(string folder, string key) => Git(folder, "config", "--local", "--get", key).Trim();

    [Theory]
    [InlineData("main")]
    [InlineData("gone")]
    public void AClone_LandsOnTheBranchItFollows_ElseTheRemotesDefaultBranch_WhenThatBranchIsAtThePin(string followed)
    {
        _submodule.Follow(followed);

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal((new SubmoduleHead(_commits["second"]), "main"), (head, Branch()));
    }

    [Fact]
    public void AClone_OfASubmoduleThatFollowsNoBranch_LandsOnTheRemotesDefaultBranch_WhenThatIsAtThePin()
    {
        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal((new SubmoduleHead(_commits["second"]), "main"), (head, Branch()));
    }

    [Fact]
    public void AnAbsentSubmodule_IsClonedAtItsPin_AsASourceMod_DetachedSayingWhy_WhenTheRemotesDefaultBranchIsAtAnotherCommit()
    {
        var head = CommitAtHead(_commits["first"]).Value();

        Assert.Equal(
            (new SubmoduleHead(_commits["first"], $"its branch 'main' is at {_commits["second"]}, not at the pin, so it is left detached at the pin"), "HEAD"),
            (head, Branch()));
        Assert.Equal("first", File.ReadAllText(Path.Combine(SourceFolder, "readme.txt")));
        Assert.True(TestAdapters.Source().IsSourceMod(SourceFolder));
    }

    [Fact]
    public void AClone_FromARemoteWhoseHeadIsUnborn_LandsOnTheOneRemoteBranchAtThePin()
    {
        Git(_submodule.Remote, "symbolic-ref", "HEAD", "refs/heads/unborn");

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal((new SubmoduleHead(_commits["second"]), "main"), (head, Branch()));
    }

    [Fact]
    public void AClone_FromARemoteWhoseHeadIsUnborn_StaysDetached_AndSaysWhy_WhenSeveralRemoteBranchesAreAtThePin()
    {
        Git(_submodule.Remote, "symbolic-ref", "HEAD", "refs/heads/unborn");
        Git(_submodule.Remote, "branch", "other", _commits["second"]);

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal(
            (new SubmoduleHead(_commits["second"], "its remote names no default branch and not exactly one of its branches is at the pin, so it is left detached at the pin"), "HEAD"),
            (head, Branch()));
    }

    [Fact]
    public void APresentSubmoduleDetachedAtThePin_FollowingNoBranch_IsNotMoved()
    {
        CommitAtHead(_commits["second"]).Value();
        Git(SourceFolder, "checkout", "-q", "--detach");

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal((new SubmoduleHead(_commits["second"]), "HEAD"), (head, Branch()));
    }

    [Fact]
    public void AClone_IntoAGitDirectoryADeinitKept_LeavesTheBranchItHolds_AndSaysItIsLeftDetachedAtThePin()
    {
        _submodule.Follow("main");
        CommitAtHead(_commits["second"]).Value();
        Git(SourceFolder, "commit", "-q", "--allow-empty", "-m", "unpushed");
        var unpushed = Git(SourceFolder, "rev-parse", "main").Trim();
        Git(_submodule.Instance, "submodule", "deinit", "-q", "-f", "--", "source/Mod");

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal(
            (new SubmoduleHead(_commits["second"], $"its branch 'main' is at {unpushed}, not at the pin, so it is left detached at the pin"), "HEAD", unpushed),
            (head, Git(SourceFolder, "rev-parse", "--abbrev-ref", "HEAD").Trim(), Git(SourceFolder, "rev-parse", "main").Trim()));
    }

    [Fact]
    public void APresentSubmoduleDetachedAtThePin_LandsOnTheLocalBranchItFollows_WhenThatBranchIsAtThePin()
    {
        ClonedThenDetached();

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal((new SubmoduleHead(_commits["second"]), "main"), (head, Branch()));
    }

    [Fact]
    public void APresentSubmoduleDetachedAtThePin_LandsOnANewBranchTrackingOrigin_WhenNoLocalBranchExists()
    {
        ClonedThenDetached();
        Git(SourceFolder, "branch", "-q", "-D", "main");

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal((new SubmoduleHead(_commits["second"]), "main", "origin"), (head, Branch(), Git(SourceFolder, "config", "branch.main.remote").Trim()));
    }

    [Fact]
    public void APresentSubmoduleDetachedAtThePin_StaysDetached_AndNamesTheBranch_WhenThatBranchIsAtAnotherCommit()
    {
        ClonedThenDetached();
        Git(SourceFolder, "branch", "-q", "-f", "main", _commits["first"]);

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal(
            (new SubmoduleHead(_commits["second"], $"its branch 'main' is at {_commits["first"]}, not at the pin, so it is left detached at the pin"), "HEAD", _commits["first"]),
            (head, Branch(), Git(SourceFolder, "rev-parse", "main").Trim()));
    }

    [Fact]
    public void APresentSubmoduleDetachedAtThePin_StaysDetached_AndSaysWhy_WhenGitCannotCheckOutTheBranch()
    {
        ClonedThenDetached();
        Git(SourceFolder, "worktree", "add", "-q", Path.Combine(_root, "elsewhere"), "main");

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal(
            (new SubmoduleHead(_commits["second"], "its branch 'main' could not be checked out (git checkout failed (128)), so it is left detached at the pin"), "HEAD"),
            (head, Branch()));
    }

    [Fact]
    public void APresentSubmoduleOnABranchAtThePin_IsLeftOnIt()
    {
        _submodule.Follow("main");
        CommitAtHead(_commits["second"]).Value();
        Git(SourceFolder, "checkout", "-q", "-b", "side");

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal((new SubmoduleHead(_commits["second"]), "side"), (head, Branch()));
    }

    [Fact]
    public void APresentSubmoduleAtAnotherCommit_IsNotLandedOnTheBranchItFollows()
    {
        _submodule.Follow("main");
        CommitAtHead(_commits["second"]).Value();
        Git(SourceFolder, "checkout", "-q", "--detach", _commits["first"]);

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal((new SubmoduleHead(_commits["first"]), "HEAD"), (head, Branch()));
    }

    private void ClonedThenDetached()
    {
        _submodule.Follow("main");
        CommitAtHead(_commits["second"]).Value();
        Git(SourceFolder, "checkout", "-q", "--detach");
    }

    private string Branch() => Git(SourceFolder, "rev-parse", "--abbrev-ref", "HEAD").Trim();

    [Fact]
    public void APinItsRemoteLacked_IsClonedByARetry_OnceItsRemoteHoldsIt()
    {
        var developer = Directory.CreateDirectory(Path.Combine(_root, "developer")).FullName;
        Git(developer, "init", "-q", "-b", "main");
        Git(developer, "fetch", "-q", _submodule.Remote, "main");
        Git(developer, "reset", "-q", "--hard", "FETCH_HEAD");
        Git(developer, "commit", "-q", "--allow-empty", "-m", "third");
        var third = Git(developer, "rev-parse", "HEAD").Trim();
        var failed = CommitAtHead(third).Stopped();
        Git(developer, "push", "-q", _submodule.Remote, "HEAD:refs/heads/side");

        Assert.Equal((typeof(SourceFailure.GitFailed), third), (failed.GetType(), CommitAtHead(third).Value().Commit));
    }

    [Fact]
    public void AGitDirectoryAKilledCloneLeftBeforeItsFetch_IsFetchedByARetry()
    {
        var modules = Directory.CreateDirectory(Path.Combine(_submodule.Instance, ".git", "modules", "Mod")).FullName;
        Directory.CreateDirectory(SourceFolder);
        GitProbe.Run(modules, SourceFolder, "init", "-q");
        GitProbe.Run(modules, SourceFolder, "config", "remote.origin.url", _submodule.Remote);
        GitProbe.Run(modules, SourceFolder, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");

        Assert.Equal(_commits["second"], CommitAtHead(_commits["second"]).Value().Commit);
    }

    [Fact]
    public void AClone_OfARemoteWhoseDefaultBranchIsNotMain_HasTheRemotesMain()
    {
        Git(_submodule.Remote, "checkout", "-q", "-b", "edit", _commits["second"]);
        Git(_submodule.Remote, "branch", "-f", "main", _commits["first"]);

        CommitAtHead(_commits["second"]).Value();

        Assert.Equal(_commits["first"], Git(SourceFolder, "rev-parse", "main").Trim());
        Assert.True(TestAdapters.Source().IsSourceMod(SourceFolder));
    }

    [Fact]
    public void AClone_OfARemoteWithNoMain_IsRefused_LeavingTheFolderHoldingNothing()
    {
        Git(_submodule.Remote, "branch", "-m", "main", "trunk");

        var failure = CommitAtHead(_commits["second"]).Stopped();

        Assert.Equal("its remote has no main, so it is not a source mod's repository", failure.Reason);
        Assert.Empty(Directory.EnumerateFileSystemEntries(SourceFolder));
    }

    [Fact]
    public void APinItsRemoteDoesNotHold_Fails_NamingThePin_LeavingTheFolderHoldingNothing_AndTheOthersAreCloned()
    {
        const string Unpushed = "0123456789012345678901234567890123456789";
        _submodule.Pin(Unpushed);
        using var other = new PinnedSubmodule(_root, "Other");
        var otherPin = other.Commit(("build.json", "{}"));
        other.Pin(otherPin);

        var heads = TestAdapters.Source().CommitsAtHead(
            TestMarks.Unheld, [new Submodule(SourceFolder, Unpushed, null), new Submodule(other.Folder, otherPin, null)], CancellationToken.None);

        Assert.Equal($"its remote holds no commit {Unpushed}", Assert.IsType<SourceFailure.GitFailed>(heads[0].Stopped()).Reason);
        Assert.Empty(Directory.EnumerateFileSystemEntries(SourceFolder));
        Assert.Equal((otherPin, "{}"), (heads[1].Value().Commit, File.ReadAllText(Path.Combine(other.Folder, "build.json"))));
    }

    [Fact]
    public void ARemoteThatIsNotThere_Fails_LeavingTheFolderHoldingNothing()
    {
        Git(_submodule.Instance, "config", "-f", ".gitmodules", "submodule.Mod.url", Path.Combine(_root, "gone"));

        var failure = CommitAtHead(_commits["second"]).Stopped();

        Assert.Equal("git submodule failed (1)", Assert.IsType<SourceFailure.GitFailed>(failure).Reason);
        Assert.False(Directory.Exists(SourceFolder) && Directory.EnumerateFileSystemEntries(SourceFolder).Any());
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task ACloneCancelledWhileGitWaits_StopsGit_LeavingTheFolderHoldingNothing()
    {
        var head = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "stalled", ".git")).FullName, "HEAD");
        using (var fifo = System.Diagnostics.Process.Start("mkfifo", head)) await fifo.WaitForExitAsync();
        Git(_submodule.Instance, "config", "-f", ".gitmodules", "submodule.Mod.url", Path.Combine(_root, "stalled"));
        using var cancelling = new CancellationTokenSource();
        var cloning = Task.Run(() => CommitAtHead(_commits["second"], cancelling.Token).Stopped());
        var gitReadingHead = Task.Run(() => new FileStream(head, FileMode.Open, FileAccess.Write));

        Assert.Same(gitReadingHead, await Task.WhenAny(gitReadingHead, cloning).WaitAsync(Waits.Patience));
        SourceFailure failure;
        await using (await gitReadingHead)
        {
            await cancelling.CancelAsync();
            failure = await cloning.WaitAsync(Waits.Patience);
        }

        Assert.Equal("the clone was cancelled", failure.Reason);
        Assert.False(Directory.Exists(SourceFolder) && Directory.EnumerateFileSystemEntries(SourceFolder).Any());
    }

    [Fact]
    public void AFolderThatHoldsFilesButNoRepository_IsUnreadable_NamingIt()
    {
        Directory.CreateDirectory(SourceFolder);
        File.WriteAllText(Path.Combine(SourceFolder, "notes.txt"), "mine");

        var failure = CommitAtHead(_commits["first"]).Stopped();

        Assert.Equal($"'{SourceFolder}' holds no repository.", Assert.IsType<SourceFailure.Unreadable>(failure).Reason);
    }

    [Fact]
    public void AClone_OfASubmoduleWhoseFollowedBranchHoldsOtherCommits_StaysDetached_AndNamesIt_WhateverTheRemotesDefaultHolds()
    {
        _submodule.Follow("dev");
        CommitAtHead(_commits["second"]).Value();
        Git(SourceFolder, "branch", "dev", _commits["first"]);
        Git(_submodule.Instance, "submodule", "deinit", "-q", "-f", "--", "source/Mod");

        var head = CommitAtHead(_commits["second"]).Value();

        Assert.Equal(
            (new SubmoduleHead(_commits["second"], $"its branch 'dev' is at {_commits["first"]}, not at the pin, so it is left detached at the pin"), "HEAD"),
            (head, Branch()));
    }
}
