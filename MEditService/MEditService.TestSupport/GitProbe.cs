using System.Diagnostics;
using System.Text;

namespace MEditService.TestSupport;

/// <summary>A test's own git process wrapper, for a test verifying tracked state directly against
/// the real tree.</summary>
public static class GitProbe
{
    public static string Run(string gitDir, string workTree, params string[] args) =>
        Execute(gitDir, workTree, args, throwOnFailure: true).Stdout;

    /// <summary>Non-throwing: a failing exit code is an expected answer here, not a probe failure.</summary>
    public static bool TryRun(string gitDir, string workTree, out string stdout, params string[] args)
    {
        var (exitCode, output, _) = Execute(gitDir, workTree, args, throwOnFailure: false);
        stdout = output;
        return exitCode == 0;
    }

    private static (int ExitCode, string Stdout, string Stderr) Execute(
        string gitDir, string workTree, string[] args, bool throwOnFailure)
    {
        var psi = new ProcessStartInfo("git")
        {
            RedirectStandardInput = true,
            // Git writes UTF-8; unset, Windows decodes with the console's code page.
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
            WorkingDirectory = workTree,
        };
        foreach (var arg in args) psi.ArgumentList.Add(arg);
        psi.Environment["GIT_DIR"] = gitDir;
        psi.Environment["GIT_WORK_TREE"] = workTree;
        // A test's commit never depends on the identity of the machine it runs on.
        foreach (var role in new[] { "AUTHOR", "COMMITTER" })
        {
            psi.Environment[$"GIT_{role}_NAME"] = "Test";
            psi.Environment[$"GIT_{role}_EMAIL"] = "test@localhost";
        }

        var (exitCode, stdout, stderr) = ChildProcess.Run(psi);
        if (throwOnFailure && exitCode != 0)
        {
            var subcommand = args.Length > 0 ? args[0] : "(no subcommand)";
            throw new InvalidOperationException($"git {subcommand} failed ({exitCode}): {stderr}");
        }
        return (exitCode, stdout, stderr);
    }
}
