using System.Collections.Concurrent;
using System.Diagnostics;
using System.Formats.Tar;
using System.Reflection;
using System.Xml.Linq;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>A game's Spriggit translation package, built from the pinned submodule on the Mutagen this process loads (ADR-0030).
/// It stands in for Spriggit's CLI, which writes the package's plugin unchanged.</summary>
public static class Spriggit
{
    private static readonly ConcurrentDictionary<string, Lazy<(RunFolder Folder, string Dll)>> Packages = new();

    public static void Decompile(GameRelease release, string pluginPath, string dataFolder, string sourceFolder)
    {
        var game = GameCodecs.For(release);
        Run(game, "serialize", "-i", pluginPath, "-o", sourceFolder, "-d", dataFolder, "-g", release.ToString(), "-p", game.SpriggitPackage, "-v", game.SpriggitVersion);
    }

    public static void Build(GameRelease release, string sourceFolder, string dataFolder, string pluginPath) =>
        Run(GameCodecs.For(release), "deserialize", "-i", sourceFolder, "-o", pluginPath, "-d", dataFolder);

    private static void Run(IGameCodec game, params string[] args)
    {
        var dll = Packages.GetOrAdd(game.SpriggitPackage, package => new(() => Built(package, game.SpriggitVersion))).Value.Dll;
        Dotnet(Path.GetDirectoryName(dll).Require(), [dll, .. args]);
    }

    // Built outside Modbench's tree, whose .editorconfig marks Spriggit's sources generated.
    private static (RunFolder, string) Built(string package, string version)
    {
        var service = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(service, "Directory.Build.props"))) service = Path.GetDirectoryName(service).Require();
        var submodule = Path.Combine(service, "vendor", "Spriggit");
        var globalJson = Path.Combine(Path.GetDirectoryName(service).Require(), "global.json");

        var folder = RunFolder.Written($"medit-spriggit-{package}", root =>
        {
            var source = Path.Combine(root, "source");
            var archive = Path.Combine(root, "source.tar");
            GitProbe.Run(Path.Combine(submodule, ".git"), submodule, "archive", "--format=tar", "-o", archive, "HEAD");
            Directory.CreateDirectory(source);
            TarFile.ExtractToDirectory(archive, source, overwriteFiles: false);
            File.Copy(globalJson, Path.Combine(source, "global.json"));
            PinnedToThisProcess(Path.Combine(source, "Directory.Packages.props"));

            Dotnet(source,
            [
                "build", Path.Combine(source, "Translation Packages", package, $"{package}.csproj"), "-c", "Release",
                "--artifacts-path", Path.Combine(root, "artifacts"), "-nologo", "-v", "quiet",
                "-p:DisableGitVersionTask=true", $"-p:Version={version}", "-p:GeneratePackageOnBuild=false",
            ]);
        });
        return (folder, Path.Combine(folder.Path, "artifacts", "bin", package, "release", $"{package}.dll"));
    }

    private static void PinnedToThisProcess(string packagesProps)
    {
        var mutagen = VersionOf(typeof(GameRelease).Assembly);
        var noggog = VersionOf(typeof(Noggog.FilePath).Assembly);
        var props = XDocument.Load(packagesProps);
        foreach (var pin in props.Descendants("PackageVersion"))
        {
            var id = (string?)pin.Attribute("Include") ?? "";
            var to = id.StartsWith("Mutagen.Bethesda", StringComparison.Ordinal) && !id.StartsWith("Mutagen.Bethesda.Serialization", StringComparison.Ordinal) ? mutagen
                : id == "Noggog.CSharpExt" ? noggog
                : null;
            if (to is null) continue;
            pin.Attribute("Version")?.Remove();
            pin.Elements("Version").Remove();
            pin.SetAttributeValue("Version", $"[{to}]");
        }
        props.Save(packagesProps);
    }

    private static string VersionOf(Assembly assembly) =>
        assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>().Require().InformationalVersion.Split('+')[0];

    private static void Dotnet(string workingDirectory, string[] args)
    {
        var start = new ProcessStartInfo("dotnet") { WorkingDirectory = workingDirectory };
        foreach (var arg in args) start.ArgumentList.Add(arg);
        var (exitCode, stdout, stderr) = ChildProcess.Run(start);
        if (exitCode != 0) throw new InvalidOperationException($"dotnet {string.Join(' ', args)} failed ({exitCode}):\n{stdout}\n{stderr}");
    }
}
