using MEditService.Commands.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.Commands.Tests;

public sealed class SpriggitSourceTests
{
    public static TheoryData<GameRelease, string, string> CommittedPlugins()
    {
        var service = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(service, "Directory.Build.props"))) service = Path.GetDirectoryName(service).Require();
        var repository = Path.GetDirectoryName(service).Require();
        return new()
        {
            { GameRelease.Fallout4, Path.Combine(repository, "DevListFallout", "mods"), Path.Combine("MB-DEV Patch A+B", "MBDevPatchAB.esp") },
            { GameRelease.SkyrimSE, Path.Combine(repository, "DevListSkyrim", "mods"), Path.Combine("MB-DEV Patch A+B", "MBDevPatchAB.esp") },
            { GameRelease.Starfield, Path.Combine(repository, "DevListStarfield", "mods"), Path.Combine("MB-DEV SF Patch A+B", "MBDevSfPatchAB.esp") },
        };
    }

    [Theory]
    [MemberData(nameof(CommittedPlugins))]
    public Task ASourceModbenchDecompiles_SpriggitBuildsIntoAPluginModbenchDecompilesToTheSameSource(GameRelease release, string folder, string plugin) =>
        SpriggitBuildsModbenchsSource(release, folder, plugin);

    [Theory]
    [MemberData(nameof(CommittedPlugins))]
    public Task ASourceSpriggitDecompiles_ModbenchBuildsIntoAPluginSpriggitDecompilesToTheSameSource(GameRelease release, string folder, string plugin) =>
        ModbenchBuildsSpriggitsSource(release, folder, plugin);

    internal static TheoryData<GameRelease, string, string> PluginsUnder(params (GameRelease Release, string Folder)[] lists)
    {
        var plugins = new TheoryData<GameRelease, string, string>();
        var paths = lists.SelectMany(list => Directory.EnumerateFiles(list.Folder, "*", SearchOption.AllDirectories)
            .Where(path => Path.GetExtension(path).ToLowerInvariant() is ".esm" or ".esp" or ".esl")
            .Order(StringComparer.Ordinal)
            .Select(path => (list.Release, list.Folder, Path: path)));
        foreach (var (release, folder, path) in paths) plugins.Add(release, folder, Path.GetRelativePath(folder, path));
        return plugins;
    }

    internal static async Task SpriggitBuildsModbenchsSource(GameRelease release, string folder, string plugin)
    {
        using var mod = await PluginOfItsOwnMod.VersionedAsync(release, Path.Combine(folder, plugin), folder);

        File.Delete(mod.PluginPath);
        await Spriggit.BuildAsync(release, mod.Source, mod.DataFolder, mod.PluginPath);
        await mod.DecompileAsync();

        Assert.Empty(mod.SourceChanges());
    }

    internal static async Task ModbenchBuildsSpriggitsSource(GameRelease release, string folder, string plugin)
    {
        using var mod = await PluginOfItsOwnMod.VersionedAsync(release, Path.Combine(folder, plugin), folder);
        await mod.ReplaceSourceAsync(source => Spriggit.DecompileAsync(release, mod.PluginPath, mod.DataFolder, source));
        mod.CommitSource();

        await mod.CompileAsync();
        await mod.ReplaceSourceAsync(source => Spriggit.DecompileAsync(release, mod.PluginPath, mod.DataFolder, source));

        Assert.Empty(mod.SourceChanges());
    }
}

[Kind(Kinds.Tool)]
public sealed class SpriggitSourceSweepTests
{
    public static TheoryData<GameRelease, string, string> ModlistPlugins()
    {
        var game = Environment.GetEnvironmentVariable("MEDIT_SWEEP_GAME");
        var folder = Environment.GetEnvironmentVariable("MEDIT_SWEEP_FOLDER");
        return Enum.TryParse<GameRelease>(game, out var release) && Directory.Exists(folder)
            ? SpriggitSourceTests.PluginsUnder((release, folder))
            : throw new InvalidOperationException("Set MEDIT_SWEEP_GAME to a GameRelease and MEDIT_SWEEP_FOLDER to the folder of a modlist's plugins.");
    }

    [Theory]
    [MemberData(nameof(ModlistPlugins))]
    public Task ASourceModbenchDecompiles_SpriggitBuildsIntoAPluginModbenchDecompilesToTheSameSource(GameRelease release, string folder, string plugin) =>
        SpriggitSourceTests.SpriggitBuildsModbenchsSource(release, folder, plugin);

    [Theory]
    [MemberData(nameof(ModlistPlugins))]
    public Task ASourceSpriggitDecompiles_ModbenchBuildsIntoAPluginSpriggitDecompilesToTheSameSource(GameRelease release, string folder, string plugin) =>
        SpriggitSourceTests.ModbenchBuildsSpriggitsSource(release, folder, plugin);
}
