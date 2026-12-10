using System.Collections.Concurrent;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Text;
using MEditService.RepositoriesLib;

namespace MEditService.SourceAdapter;

/// <summary>The git repository holding one source folder (ADR-0007), its own or the instance repository: whether it is a
/// source mod, and what it committed.</summary>
internal abstract class SourceRepositoryGit
{
    private readonly string _sourceFolder;
    private readonly string _workTree;
    private readonly string _gitDir;

    private SourceRepositoryGit(string sourceFolder, string workTree) =>
        (_sourceFolder, _workTree, _gitDir) = (sourceFolder, workTree, GitDirOf(workTree));

    /// <summary>The repository of the source folder's own <c>.git</c>, made yet or not.</summary>
    internal static SourceRepositoryGit Own(string sourceFolder) => new OwnRepository(sourceFolder);

    /// <summary>The instance repository, the nearest one above the source folder, as git finds it. An init there commits
    /// the file <paramref name="besideFolder"/> too.</summary>
    internal static SourceRepositoryGit Above(string sourceFolder, string? besideFolder = null) =>
        new RepositoryAbove(sourceFolder, WorkTreeAbove(sourceFolder) ?? sourceFolder, besideFolder);

    /// <summary>The repository that holds the source folder: its own, else the one above it.</summary>
    internal static SourceRepositoryGit Holding(string sourceFolder) => HoldsGit(sourceFolder) ? Own(sourceFolder) : Above(sourceFolder);

    /// <summary>What git holds of the source folder <paramref name="from"/> follows it to <paramref name="to"/>.</summary>
    internal static void FollowMove(string from, string to)
    {
        ReconnectWorkTree(to);
        if (WorkTreeAbove(to) is { } workTree) new RepositoryAbove(to, workTree, besideFolder: null).TakeOver(ToGitPath(Path.GetRelativePath(workTree, from)));
    }

    // A submodule git checked out names its work tree in its git directory.
    private static void ReconnectWorkTree(string folder)
    {
        if (!File.Exists(Path.Combine(folder, ".git"))) return;
        var gitDir = GitDirOf(folder);
        if (GitCli.TryRun(gitDir, folder, folder, out _, "config", "--get", "core.worktree"))
            GitCli.Run(gitDir, folder, folder, "config", "core.worktree", ToGitPath(Path.GetRelativePath(gitDir, folder)));
    }

    private void TakeOver(string from)
    {
        var to = SourceFolderInWorkTree.TrimEnd('/');
        var entries = new StringBuilder();
        foreach (var entry in Run("ls-files", "-s", "-z", "--full-name", "--", $":(top,literal){from}").Split('\0', StringSplitOptions.RemoveEmptyEntries))
        {
            var (info, path) = (entry[..entry.IndexOf('\t', StringComparison.Ordinal)], entry[(entry.IndexOf('\t', StringComparison.Ordinal) + 1)..]);
            var removed = new string('0', info.Split(' ')[1].Length);
            entries.Append(CultureInfo.InvariantCulture, $"0 {removed}\t{path}\0{info}\t{to}{path[from.Length..]}\0");
        }
        if (entries.Length > 0) GitCli.RunFed(_gitDir, _workTree, _sourceFolder, entries.ToString(), "update-index", "-z", "--index-info");
    }

    private protected abstract string SourceFolderInWorkTree { get; }

    /// <summary>The pathspec that limits an add or a commit to the source folder, and what an init commits beside it.</summary>
    internal abstract string[] FolderPaths { get; }

    /// <summary>Makes the repository ready to take the source folder's files, undone by <paramref name="journal"/>.</summary>
    internal abstract void BeginInit(WriteJournal journal);

    /// <summary>Marks an init that took the source folder's files as finished.</summary>
    internal abstract void FinishInit();

    // The commit a clone builds the source folder from; empty when the repository holds none of it.
    private protected abstract string SourceCommit();

    private sealed class OwnRepository(string sourceFolder) : SourceRepositoryGit(sourceFolder, sourceFolder)
    {
        private protected override string SourceFolderInWorkTree => "";

        internal override string[] FolderPaths => [];

        internal override void BeginInit(WriteJournal journal)
        {
            if (!Exists) journal.RecordUndo(() => { if (Exists) Delete(); }, path: GitDirectory);
            GitInit.CreateRepository(this);
        }

        internal override void FinishInit() => Run("config", $"{InitMarkSection}.{InitMarkKey}", InitDone);

        // The instance repository pins HEAD.
        private protected override string SourceCommit() => "HEAD";
    }

    private sealed class RepositoryAbove(string sourceFolder, string workTree, string? besideFolder) : SourceRepositoryGit(sourceFolder, workTree)
    {
        private string? _sourceFolderInWorkTree;

        private protected override string SourceFolderInWorkTree => _sourceFolderInWorkTree ??= Run("rev-parse", "--show-prefix").Trim();

        internal override string[] FolderPaths =>
            besideFolder is null ? ["--", "."] : ["--", ".", LiteralPathspec(Path.GetRelativePath(_sourceFolder, besideFolder))];

        internal override void BeginInit(WriteJournal journal)
        {
            if (!Exists) throw SourceStopException.Inaccessible($"no repository holds '{_sourceFolder}', so it cannot be put in the instance repository");
            var head = HeadCommit();
            journal.RecordUndo(() => PutBack(head), description: $"what the instance repository holds of '{_sourceFolder}'");
        }

        internal override void FinishInit() { }

        private protected override string SourceCommit() => Run("log", "-1", "--format=%H", "HEAD", "--", ".").Trim();
    }

    /// <summary>True exactly when <paramref name="sourceFolder"/> holds the build file, and either a repository of its own
    /// that <see cref="HoldsRepository"/>, or no <c>.git</c> inside a repository whose index holds that build file.</summary>
    internal static bool HoldsSourceMod(string sourceFolder)
    {
        if (!File.Exists(Path.Combine(sourceFolder, SourceRepositoryLayout.BuildFileName))) return false;
        if (HoldsGit(sourceFolder)) return HoldsRepository(sourceFolder);
        return WorkTreeAbove(sourceFolder) is { } workTree && TracksBuildFile(sourceFolder, workTree);
    }

    /// <summary>True exactly when <paramref name="sourceFolder"/> holds a repository whose <c>main</c> exists, or one init
    /// committed nothing in. Any other <c>.git</c> is <see cref="HoldsAnotherRepository"/>.</summary>
    internal static bool HoldsRepository(string sourceFolder)
    {
        var gitDir = GitDirOf(sourceFolder);
        if (!Directory.Exists(gitDir)) return false;
        var commonDir = CommonDirectoryOf(gitDir);
        return HasMainBranch(commonDir) || InitFinished(commonDir);
    }

    private static bool HoldsGit(string folder)
    {
        var dotGit = Path.Combine(folder, ".git");
        return Directory.Exists(dotGit) || File.Exists(dotGit);
    }

    // Read off the file system, not by running git: every read of a compiled plugin asks this.
    internal static string? WorkTreeAbove(string sourceFolder)
    {
        for (var folder = Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(Path.GetFullPath(sourceFolder))); folder is not null; folder = Path.GetDirectoryName(folder))
        {
            if (HoldsGit(folder)) return folder;
        }
        return null;
    }

    private static readonly ConcurrentDictionary<string, StampGatedMemo<StrongBox<bool>>> s_tracksBuildFile = new(StringComparer.Ordinal);

    // Every read of a compiled plugin asks this, so git is asked again only once the index file changed.
    private static bool TracksBuildFile(string sourceFolder, string workTree)
    {
        var gitDir = GitDirOf(workTree);
        var folder = Path.GetFullPath(sourceFolder);
        var memo = s_tracksBuildFile.GetOrAdd(folder, _ => new StampGatedMemo<StrongBox<bool>>(TimeProvider.System));
        return memo.Of(Path.Combine(gitDir, "index"), () => new StrongBox<bool>(
            GitCli.TryRun(gitDir, workTree, folder, out var listed, "ls-files", "--", LiteralPathspec(SourceRepositoryLayout.BuildFileName)) && listed.Length > 0))
            ?.Value ?? false;
    }

    internal const string InitMarkSection = "medit";
    internal const string InitMarkKey = "init";
    internal const string InitPending = "pending";
    internal const string InitDone = "done";

    /// <summary>A <c>.git</c> with no <c>main</c> and no init mark: someone else's, which init never
    /// writes to (ADR-0003). The mark is a config key set right after <c>git init</c>.</summary>
    internal static bool HoldsAnotherRepository(string sourceFolder)
    {
        var gitDir = GitDirOf(sourceFolder);
        if (!Directory.Exists(gitDir)) return false;
        var commonDir = CommonDirectoryOf(gitDir);
        return !HasMainBranch(commonDir) && !IsMarkedByInit(commonDir);
    }

    /// <summary>Whether <paramref name="fullPath"/> is <paramref name="sourceFolder"/>'s <c>.git</c>, or in the git directory
    /// or common directory it resolves to.</summary>
    internal static bool RepositoryHolds(string sourceFolder, string fullPath)
    {
        var folder = Path.GetFullPath(sourceFolder);
        var gitDir = GitDirOf(folder);
        return new[] { Path.Combine(folder, ".git"), gitDir, CommonDirectoryOf(gitDir) }
            .Any(directory => SourceRepositoryLocator.Overlaps(directory, fullPath));
    }

    // A submodule git checks out holds a .git file naming its git directory, as gitrepository-layout(5) has it.
    internal static string GitDirOf(string workTree)
    {
        const string GitFile = "gitdir: ";
        var dotGit = Path.Combine(workTree, ".git");
        if (!File.Exists(dotGit)) return dotGit;
        var line = File.ReadLines(dotGit).FirstOrDefault() ?? "";
        return line.StartsWith(GitFile, StringComparison.Ordinal) ? Path.GetFullPath(line[GitFile.Length..].Trim(), workTree) : dotGit;
    }

    // A linked worktree keeps its HEAD and index in its own directory, and its refs and config in the one commondir names.
    private static string CommonDirectoryOf(string gitDir)
    {
        var commonDir = Path.Combine(gitDir, "commondir");
        return File.Exists(commonDir) && File.ReadLines(commonDir).FirstOrDefault() is { } line
            ? Path.GetFullPath(line.Trim(), gitDir)
            : gitDir;
    }

    // Whether Modbench's init finished here, with a commit or without. Its mark says "pending" until then, so a crashed
    // init's half-made repository is not mistaken for a made one.
    private static bool InitFinished(string commonDir)
    {
        var config = Path.Combine(commonDir, "config");
        if (!File.Exists(config)) return false;
        var inMark = false;
        foreach (var line in File.ReadLines(config).Select(line => line.Trim()))
        {
            if (line.StartsWith('[')) inMark = line == $"[{InitMarkSection}]";
            else if (inMark && line.Replace(" ", "") == $"{InitMarkKey}={InitDone}") return true;
        }
        return false;
    }

    private static bool IsMarkedByInit(string commonDir)
    {
        var config = Path.Combine(commonDir, "config");
        return File.Exists(config) && File.ReadLines(config).Any(line => line.Trim() == $"[{InitMarkSection}]");
    }

    private static bool HasMainBranch(string commonDir) => RefIsStoredIn(commonDir, "refs/heads/main");

    // Read off the ref store's files, not by running git: every read of a compiled plugin asks this.
    // A loose ref is a file, until git packs it into packed-refs.
    private static bool RefIsStoredIn(string commonDir, string gitRef) =>
        File.Exists(Path.Combine(commonDir, gitRef)) || PackedRefs(commonDir).Contains(gitRef);

    private static HashSet<string> PackedRefs(string commonDir)
    {
        var packedRefs = Path.Combine(commonDir, "packed-refs");
        return File.Exists(packedRefs)
            ? [.. File.ReadLines(packedRefs).Select(line => line.IndexOf(' ', StringComparison.Ordinal) is var at and >= 0 ? line[(at + 1)..] : null).OfType<string>()]
            : [];
    }

    internal string SourceFolder => _sourceFolder;

    internal string GitDirectory => _gitDir;

    internal bool Exists => Directory.Exists(_gitDir);

    // Windows refuses to delete the read-only files git writes.
    internal void Delete()
    {
        foreach (var file in Directory.EnumerateFiles(_gitDir, "*", SearchOption.AllDirectories))
            File.SetAttributes(file, FileAttributes.Normal);
        Directory.Delete(_gitDir, recursive: true);
    }

    // Run in the source folder, so a pathspec is relative to it.
    internal string Run(params string[] args) => GitCli.Run(_gitDir, _workTree, _sourceFolder, args);

    internal void RunFed(string input, params string[] args) => GitCli.RunFed(_gitDir, _workTree, _sourceFolder, input, args);

    internal bool TryRun(out string stdout, params string[] args) => GitCli.TryRun(_gitDir, _workTree, _sourceFolder, out stdout, args);

    /// <summary>The commit at HEAD, or null before the first commit of an init that committed nothing.</summary>
    internal string? HeadCommit()
    {
        if (TryRun(out var head, "rev-parse", "--verify", "--quiet", "HEAD")) return head.Trim();
        if (TryRun(out var branch, "symbolic-ref", "--quiet", "HEAD") && !RefIsStoredIn(CommonDirectoryOf(_gitDir), branch.Trim())) return null;
        throw SourceStopException.GitFailed($"git cannot read HEAD of '{_sourceFolder}'");
    }

    /// <summary>The files whose change moves what git status says of a tree but touches no document: a commit moves
    /// the index and the ref HEAD names.</summary>
    internal IReadOnlyList<string> StateFiles() => [.. HeadFiles(), Path.Combine(_gitDir, "index")];

    /// <summary>The files a commit moves HEAD through: HEAD, the ref it names, the packed refs, and the reftable list.</summary>
    internal IReadOnlyList<string> HeadFiles()
    {
        const string RefPrefix = "ref: ";
        var head = Path.Combine(_gitDir, "HEAD");
        var commonDir = CommonDirectoryOf(_gitDir);
        var named = File.Exists(head) && File.ReadLines(head).FirstOrDefault() is { } line && line.StartsWith(RefPrefix, StringComparison.Ordinal)
            ? Path.Combine(commonDir, line[RefPrefix.Length..].Trim())
            : null;
        return [head, Path.Combine(commonDir, "packed-refs"), Path.Combine(commonDir, "reftable", "tables.list"), .. named is null ? [] : new[] { named }];
    }

    /// <summary>HEAD and the index of <see cref="FolderPaths"/> back at <paramref name="head"/>; with none, the branch is
    /// unborn again and the index holds none of them. A change staged outside them stays staged.</summary>
    internal void PutBack(string? head)
    {
        if (head is null)
        {
            DropBranchAtHead();
            Run(["rm", "-r", "-q", "--cached", "--ignore-unmatch", .. FolderPaths]);
            return;
        }
        Run("reset", "-q", "--soft", head);
        Run(["reset", "-q", head, .. FolderPaths]);
    }

    /// <summary>Before the first commit there is no commit to go back to: the branch HEAD names is dropped.</summary>
    internal void DropBranchAtHead()
    {
        if (TryRun(out var branch, "symbolic-ref", "-q", "HEAD") && CommitOf(branch.Trim()) is not null) Run("update-ref", "-d", branch.Trim());
    }

    internal bool HoldsUncommittedChanges() => Run("status", "--porcelain", "--untracked-files=all", "--", ".").Length > 0;

    /// <summary>Whether <paramref name="remote"/>, as last fetched, holds the commit a clone builds the source folder from:
    /// HEAD of its own repository, which the instance repository pins, or the last commit touching it in the instance repository.</summary>
    internal bool RemoteHoldsTheSource(string remote)
    {
        if (HeadCommit() is null) return true;
        var source = SourceCommit();
        return source.Length == 0 || Run("for-each-ref", "--contains", source, "--format=%(refname)", $"refs/remotes/{remote}/").Length > 0;
    }

    // git speaks forward slashes on every platform, Windows included, while the layout builds
    // its paths with Path.Combine.
    internal static string ToGitPath(string relativePath) => relativePath.Replace('\\', '/');

    // Plugin and asset file names carry brackets and asterisks, which git otherwise reads as a glob.
    internal static string LiteralPathspec(string relativePath) => $":(literal){ToGitPath(relativePath)}";

    /// <summary>One file's text at <paramref name="commit"/>, or null when it holds none; git failing throws. cat-file -p,
    /// not git show, which exits 0 with empty output for a missing glob-shaped path.</summary>
    internal string? ReadCommittedSourceText(string commit, string relativePath)
    {
        var path = ToGitPath(relativePath);
        return Run("ls-tree", "--name-only", commit, "--", path).Length == 0 ? null : Run("cat-file", "-p", $"{commit}:./{path}");
    }

    /// <summary>Each path in the source folder under the plugin's tree that git status names, with its index-column code;
    /// null when git cannot say. It names both ends of a move and every untracked or ignored file.</summary>
    internal IReadOnlyList<(char Code, string Path)>? WorkingTreeStatus(string pluginFileName)
    {
        if (!TryRun(out var stdout,
                "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignored", "--", LiteralPathspec(SourceRepositoryLayout.RootFor(pluginFileName))))
        {
            return null;
        }

        var entries = new List<(char, string)>();
        foreach (var entry in stdout.Split('\0', StringSplitOptions.RemoveEmptyEntries))
        {
            // "XY path", the path from the work tree's root: a shorter entry, or one outside the source folder, is one
            // this parse cannot read.
            if (entry.Length < 4 || !entry[3..].StartsWith(SourceFolderInWorkTree, StringComparison.Ordinal)) return null;
            entries.Add((entry[0], entry[(3 + SourceFolderInWorkTree.Length)..]));
        }
        return entries;
    }

    private string? CommitOf(string gitRef) =>
        TryRun(out var sha, "rev-parse", "--verify", "--quiet", gitRef) ? sha.Trim() : null;
}
