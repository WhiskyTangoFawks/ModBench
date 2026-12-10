using MEditService.RepositoriesLib;

namespace MEditService.SourceAdapter;

/// <summary>A source mod's repository as a submodule of the instance repository (ADR-0022): git holds its remote, its pin
/// and the branch it follows, and git clones it. Modbench moves no commit and no existing branch.</summary>
internal static class Submodules
{
    private const string Origin = "origin";

    /// <summary>For a repository with a remote: whether its working tree holds changes no commit holds, and whether
    /// <c>origin</c>, else the first remote by name, as last fetched, lacks HEAD. None with no repository or no remote.</summary>
    internal static (bool Uncommitted, bool Unpushed)? RemoteOf(string sourceFolder)
    {
        var git = SourceRepositoryGit.Holding(sourceFolder);
        if (!git.Exists) return null;
        var remotes = git.Run("remote").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var remote = remotes.Contains(Origin) ? Origin : remotes.Order(StringComparer.Ordinal).FirstOrDefault();
        return remote is null ? null : (git.HoldsUncommittedChanges(), !git.RemoteHoldsTheSource(remote));
    }

    /// <summary>The commit at HEAD of each of <paramref name="submodules"/>, in their order, in three calls to git for each
    /// repository that holds some, whatever their number.</summary>
    internal static IReadOnlyList<Answer<SubmoduleHead, SourceFailure>> CommitsAtHead(IReadOnlyList<Submodule> submodules, CancellationToken cancel)
    {
        var answers = new Answer<SubmoduleHead, SourceFailure>[submodules.Count];
        foreach (var group in Enumerable.Range(0, submodules.Count).GroupBy(at => SourceRepositoryGit.WorkTreeAbove(submodules[at].Folder)))
        {
            List<Submodule> held = [.. group.Select(at => submodules[at])];
            var heads = group.Key is { } superproject
                ? SourceFailure.Answer(() => HeadsIn(superproject, held, cancel))
                : SourceAnswer.Of<IReadOnlyList<Answer<SubmoduleHead, SourceFailure>>>([.. held.Select(submodule => NoRepository(submodule.Folder))]);
            foreach (var (at, index) in group.Select((at, index) => (at, index)))
                answers[at] = heads.Holds(out var each, out var failure) ? each[index] : failure;
        }
        return answers;
    }

    private static IReadOnlyList<Answer<SubmoduleHead, SourceFailure>> HeadsIn(string superproject, IReadOnlyList<Submodule> submodules, CancellationToken cancel)
    {
        List<Placed> placed = [.. submodules.Select(submodule => new Placed(
            submodule, SourceRepositoryGit.ToGitPath(Path.GetRelativePath(superproject, Path.GetFullPath(submodule.Folder))), HoldsNothing(submodule.Folder)))];
        List<string> empty = [.. placed.Where(each => each.Clones).Select(each => each.Submodule.Folder)];
        var cloneExit = empty.Count == 0 ? 0 : GitCli.UpdateSubmodules(superproject, empty, [.. GitInit.Settings, ("clone.defaultRemoteName", Origin)], cancel);
        var cancelled = cancel.IsCancellationRequested;
        try
        {
            var states = Settle(superproject, placed, cancelled, cloneExit != 0);
            List<Outcome> outcomes = [.. placed.Select(each => OutcomeOf(each, states.GetValueOrDefault(each.Path), cancelled, cloneExit))];
            foreach (var outcome in outcomes.Where(outcome => !outcome.Answer.Holds(out _, out _) && outcome.Placed.Clones && Directory.Exists(outcome.Placed.Submodule.Folder)))
                Empty(outcome.Placed.Submodule.Folder);
            var unlanded = Land(superproject, [.. outcomes.Where(outcome => outcome.Landing is { Branch: not null })]);
            return [.. outcomes.Select(outcome => outcome.Landing is { } landed
                ? new SubmoduleHead(outcome.Placed.Submodule.Pin, unlanded.GetValueOrDefault(outcome.Placed.Path) ?? landed.LeftDetached)
                : outcome.Answer)];
        }
        catch (SourceStopException)
        {
            foreach (var folder in empty.Where(Directory.Exists)) Empty(folder);
            throw;
        }
    }

    /// <summary>A submodule, by its path in the work tree that holds it, and whether git clones it, as its folder holds nothing.</summary>
    private sealed record Placed(Submodule Submodule, string Path, bool Clones);

    /// <summary>What a submodule's repository holds once it is set: its HEAD, its branch, its remote's default branch and each
    /// of its branches and its remote's by its tip; or why its clone failed.</summary>
    private sealed record State(string Status, string Head, string Branch, string OriginHead, IReadOnlyDictionary<string, string> Tips)
    {
        internal string? TipOf(string reference) => Tips.GetValueOrDefault(reference);

        internal bool Holds(string branch) => TipOf($"refs/heads/{branch}") is not null || TipOf($"refs/remotes/{Origin}/{branch}") is not null;

        internal string? RemoteDefaultBranch => OriginHead.Length > 0 ? OriginHead[(Origin.Length + 1)..] : null;

        internal List<string> RemoteBranchesAt(string commit) =>
            [.. Tips.Where(tip => tip.Value == commit && tip.Key.StartsWith($"refs/remotes/{Origin}/", StringComparison.Ordinal))
                .Select(tip => tip.Key[$"refs/remotes/{Origin}/".Length..])];
    }

    /// <summary>Where a submodule detached at its pin lands: on <see cref="Branch"/>, made to track its remote's when
    /// <see cref="Track"/>, or left detached saying why.</summary>
    private sealed record Landing(string? LeftDetached, string? Branch = null, bool Track = false);

    private sealed record Outcome(Placed Placed, Answer<SubmoduleHead, SourceFailure> Answer, Landing? Landing = null);

    // Runs body in each folder of the input's paths that holds a .git, in one call to git, so the shell git runs its
    // aliases with is the one that runs it on every platform. Only the paths named: git submodule foreach walks every
    // submodule of the index, and stops at one .gitmodules does not name.
    private static string EachPath(string fields, string body) => $$"""
        tab=$(printf '\t')
        while IFS="$tab" read -r path {{fields}}; do
          [ -e "$path/.git" ] || continue
          (
            cd "./$path" || exit 0
        {{body}}
          )
        done <<EOF
        $MODBENCH_INPUT
        EOF
        """;

    // Each record of a script's output: width fields, each ended by a NUL.
    private static IEnumerable<string[]> Records(string output, int width) => output.Split('\0').Chunk(width).Where(record => record.Length == width);

    // A clone git stopped before, at another submodule's failure, is checked out first, as git would have.
    private static readonly string s_settle = EachPath("pin mode", $$"""
        fail() { printf '%s\0%s\0\0\0\0\0' "$path" "$1"; exit 0; }
        if [ "$mode" = stopped ]; then
          git cat-file -e "$pin^{commit}" 2>/dev/null || fail lacks
          git checkout -q -f --detach "$pin" || fail "git checkout failed ($?)"
        fi
        if [ "$mode" != present ]; then
        {{string.Concat(GitInit.Settings.Select(setting => $"  git config '{setting.Key}' '{setting.Value}' || fail \"git config failed ($?)\"\n"))}}
        {{string.Concat(GitInit.Identity.Select(setting => $"  git config --get '{setting.Key}' >/dev/null || git config '{setting.Key}' '{setting.Value}' || fail \"git config failed ($?)\"\n"))}}
          git rev-parse -q --verify refs/heads/main >/dev/null || git branch -q --track main {{Origin}}/main 2>/dev/null || fail nomain
        fi
        printf '%s\0ok\0%s\0%s\0%s\0' "$path" "$(git rev-parse -q --verify HEAD)" "$(git branch --show-current)" "$(git symbolic-ref -q --short refs/remotes/{{Origin}}/HEAD)"
        git for-each-ref --format='%(objectname) %(refname)' refs/heads refs/remotes/{{Origin}}
        printf '\0'
        """);

    // Each clone set as init sets a repository, and each submodule's state read.
    private static Dictionary<string, State> Settle(string superproject, IReadOnlyList<Placed> placed, bool cancelled, bool stopped)
    {
        var input = string.Join('\n', placed.Where(each => !(each.Clones && cancelled)).DistinctBy(each => each.Path).Select(each => $"{each.Path}\t{each.Submodule.Pin}\t{Mode(each, stopped)}"));
        return Records(GitCli.RunScript(superproject, s_settle, input), 6).ToDictionary(
            record => record[0],
            record => new State(record[1], record[2], record[3], record[4], record[5].Split('\n', StringSplitOptions.RemoveEmptyEntries)
                .Select(line => line.Split(' ', 2)).ToDictionary(tip => tip[1], tip => tip[0], StringComparer.Ordinal)),
            StringComparer.Ordinal);
    }

    private static string Mode(Placed each, bool stopped)
    {
        if (!each.Clones) return "present";
        return stopped ? "stopped" : "cloned";
    }

    private static Outcome OutcomeOf(Placed each, State? state, bool cancelled, int cloneExit)
    {
        var (submodule, _, cloned) = each;
        if (cloned && cancelled) return new(each, new SourceFailure.GitFailed("the clone was cancelled"));
        if (state is null) return new(each, cloned ? new SourceFailure.GitFailed($"git submodule failed ({cloneExit})") : NoRepository(submodule.Folder));
        switch (state.Status)
        {
            case "lacks": return new(each, new SourceFailure.GitFailed($"its remote holds no commit {submodule.Pin}"));
            case "nomain": return new(each, new SourceFailure.Unreadable("its remote has no main, so it is not a source mod's repository", null));
            case not "ok": return new(each, new SourceFailure.GitFailed(state.Status));
        }
        if (state.Head.Length == 0) return new(each, new SourceFailure.Unreadable($"'{submodule.Folder}' holds no commit.", null));
        var detachedAtThePin = state.Head == submodule.Pin && state.Branch.Length == 0;
        return new(each, new SubmoduleHead(state.Head), detachedAtThePin ? Landed(state, submodule, cloned) : null);
    }

    private static SourceFailure.Unreadable NoRepository(string folder) => new($"'{folder}' holds no repository.", null);

    private static Landing Landed(State state, Submodule submodule, bool cloned)
    {
        if (submodule.Branch is { } followed && state.Holds(followed)) return OnTheBranch(state, followed, submodule.Pin);
        if (!cloned) return new Landing(null);
        if (state.RemoteDefaultBranch is { } fallback) return OnTheBranch(state, fallback, submodule.Pin);
        var atThePin = state.RemoteBranchesAt(submodule.Pin);
        return atThePin.Count == 1
            ? OnTheBranch(state, atThePin[0], submodule.Pin)
            : new Landing("its remote names no default branch and not exactly one of its branches is at the pin, so it is left detached at the pin");
    }

    // The git directory a deinit keeps holds its local branches, and one can hold commits no remote holds.
    private static Landing OnTheBranch(State state, string branch, string pin)
    {
        var local = state.TipOf($"refs/heads/{branch}");
        var tip = local ?? state.TipOf($"refs/remotes/{Origin}/{branch}");
        return tip == pin ? new Landing(null, branch, Track: local is null) : new Landing($"its branch '{branch}' is at {tip}, not at the pin, so it is left detached at the pin");
    }

    private static readonly string s_land = EachPath("branch track", $$"""
        if [ "$track" = 1 ]; then git checkout -q -b "$branch" --track "{{Origin}}/$branch"; else git checkout -q "$branch"; fi || printf '%s\0%s\0' "$path" "$?"
        """);

    // Why each submodule git could not check out on the branch it lands on is left detached.
    private static Dictionary<string, string> Land(string superproject, IReadOnlyList<Outcome> landing)
    {
        if (landing.Count == 0) return [];
        foreach (var folder in landing.Select(each => each.Placed.Submodule.Folder)) WrittenFiles.Name(folder, SourceRepositoryGit.GitDirOf(folder));
        landing = [.. landing.DistinctBy(each => each.Placed.Path)];
        var branchOf = landing.ToDictionary(each => each.Placed.Path, each => each.Landing?.Branch, StringComparer.Ordinal);
        var input = string.Join('\n', landing.Select(each => $"{each.Placed.Path}\t{each.Landing?.Branch}\t{(each.Landing?.Track == true ? 1 : 0)}"));
        return Records(GitCli.RunScript(superproject, s_land, input), 2).ToDictionary(
            record => record[0],
            record => $"its branch '{branchOf[record[0]]}' could not be checked out (git checkout failed ({record[1]})), so it is left detached at the pin",
            StringComparer.Ordinal);
    }

    // A clone of the instance repository leaves an empty folder where each submodule goes.
    private static bool HoldsNothing(string folder) => !Directory.Exists(folder) || !Directory.EnumerateFileSystemEntries(folder).Any();

    // Windows refuses to delete the read-only files git writes.
    private static void Empty(string folder)
    {
        foreach (var file in Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories))
            File.SetAttributes(file, FileAttributes.Normal);
        foreach (var entry in new DirectoryInfo(folder).EnumerateFileSystemInfos())
        {
            if (entry is DirectoryInfo directory) directory.Delete(recursive: true);
            else entry.Delete();
        }
    }
}
