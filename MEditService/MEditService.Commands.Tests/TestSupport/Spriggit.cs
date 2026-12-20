using System.Collections.Concurrent;
using System.Diagnostics;
using System.Formats.Tar;
using System.Reflection;
using System.Runtime.Loader;
using System.Xml.Linq;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Noggog;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>A game's Spriggit translation package, built from the pinned submodule on the Mutagen this process loads (ADR-0030).
/// It stands in for Spriggit's CLI, which writes the package's plugin unchanged.</summary>
public static class Spriggit
{
    private static readonly ConcurrentDictionary<string, Lazy<(object EntryPoint, Type Contract)>> Packages = new();

    public static Task DecompileAsync(GameRelease release, string pluginPath, string dataFolder, string sourceFolder)
    {
        var game = GameCodecs.For(release);
        return Call(game, "Serialize", method =>
        [
            (ModPath)pluginPath, (DirectoryPath)sourceFolder, (DirectoryPath?)dataFolder, NoKnownMasters(method), release,
            null, null, null, Source(method, game), true, CancellationToken.None,
        ]);
    }

    public static Task BuildAsync(GameRelease release, string sourceFolder, string dataFolder, string pluginPath) =>
        Call(GameCodecs.For(release), "Deserialize", method =>
        [
            sourceFolder, pluginPath, (DirectoryPath?)dataFolder, NoKnownMasters(method),
            null, null, null, CancellationToken.None,
        ]);

    private static Task Call(IGameCodec game, string name, Func<MethodInfo, object?[]> arguments)
    {
        var (entryPoint, contract) = Packages.GetOrAdd(game.SpriggitPackage, package => new(() => Loaded(package, game.SpriggitVersion))).Value;
        var method = contract.GetMethod(name).Require();
        return (Task)method.Invoke(entryPoint, arguments(method)).Require();
    }

    private static Array NoKnownMasters(MethodInfo method) =>
        Array.CreateInstance(method.GetParameters()[3].ParameterType.GetElementType().Require(), 0);

    private static object Source(MethodInfo serialize, IGameCodec game)
    {
        var source = Activator.CreateInstance(serialize.GetParameters()[8].ParameterType).Require();
        source.GetType().GetProperty("PackageName").Require().SetValue(source, game.SpriggitPackage);
        source.GetType().GetProperty("Version").Require().SetValue(source, game.SpriggitVersion);
        return source;
    }

    private static (object, Type) Loaded(string package, string version)
    {
        var dll = Built(package, version);
        var entryPoint = Activator.CreateInstance(new Package(dll).LoadFromAssemblyPath(dll).GetType($"{package}.EntryPoint").Require()).Require();
        return (entryPoint, entryPoint.GetType().GetInterface("IEntryPoint").Require());
    }

    // An assembly this process ships resolves to its copy, so the package runs on Modbench's Mutagen and Mutagen's types cross.
    private sealed class Package(string dll) : AssemblyLoadContext(Path.GetFileName(dll))
    {
        private readonly AssemblyDependencyResolver _resolver = new(dll);

        protected override Assembly? Load(AssemblyName name) =>
            File.Exists(Path.Combine(AppContext.BaseDirectory, $"{name.Name}.dll")) ? null
            : _resolver.ResolveAssemblyToPath(name) is { } path ? LoadFromAssemblyPath(path)
            : null;
    }

    // Kept across runs under a key of everything the build reads. It is built outside Modbench's tree, whose .editorconfig marks Spriggit's sources generated.
    private static string Built(string package, string version)
    {
        var service = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(service, "Directory.Build.props"))) service = Path.GetDirectoryName(service).Require();
        var submodule = Path.Combine(service, "vendor", "Spriggit");
        var gitDir = Path.Combine(submodule, ".git");
        var globalJson = Path.Combine(Path.GetDirectoryName(service).Require(), "global.json");
        var mutagen = VersionOf(typeof(GameRelease).Assembly);
        var noggog = VersionOf(typeof(FilePath).Assembly);
        var commit = GitProbe.Run(gitDir, submodule, "rev-parse", "HEAD").Trim();

        var kept = RunFolder.PathOf($"medit-spriggit-{package}-{version}-{commit}-{mutagen}-{noggog}");
        var dll = Path.Combine(kept, $"{package}.dll");
        if (File.Exists(dll)) return dll;

        using var scratch = RunFolder.Written($"medit-spriggit-{package}", root =>
        {
            var source = Path.Combine(root, "source");
            var archive = Path.Combine(root, "source.tar");
            GitProbe.Run(gitDir, submodule, "archive", "--format=tar", "-o", archive, "HEAD");
            Directory.CreateDirectory(source);
            TarFile.ExtractToDirectory(archive, source, overwriteFiles: false);
            File.Copy(globalJson, Path.Combine(source, "global.json"));
            PinnedTo(Path.Combine(source, "Directory.Packages.props"), mutagen, noggog);

            Dotnet(source,
            [
                "build", Path.Combine(source, "Translation Packages", package, $"{package}.csproj"), "-c", "Release",
                "--artifacts-path", Path.Combine(root, "artifacts"), "-nologo", "-v", "quiet",
                "-p:DisableGitVersionTask=true", $"-p:Version={version}", "-p:GeneratePackageOnBuild=false",
            ]);
        });
        Directory.Move(Path.Combine(scratch.Path, "artifacts", "bin", package, "release"), kept);
        return dll;
    }

    private static void PinnedTo(string packagesProps, string mutagen, string noggog)
    {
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
