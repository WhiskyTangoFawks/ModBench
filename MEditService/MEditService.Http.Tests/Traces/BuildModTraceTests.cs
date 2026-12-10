using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using static MEditService.Http.Tests.TestSupport.Wire;
using ModFolder = MEditService.ModFolderAdapter;

namespace MEditService.Http.Tests.Traces;

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class BuildModTraceTests : HostedTests
{
    private const string Plugin = "Built.esp";
    private const string SecondPlugin = "AlsoBuilt.esp";
    private const string Origin = "ModBuildOutcome";
    private const string NonCompiledPlugin = "NonCompiledPlugin.esp";
    private const string NonCompiledPluginOrigin = "NonSourceMod";

    private readonly ScatteredFixtureData _instance = new PluginFixtureBuilder("trace-build-mod")
        .WithPlugin(Plugin, mod => mod.Npcs.AddNew("BuiltNpc"), origin: Origin)
        .WithPlugin(SecondPlugin, mod => mod.Npcs.AddNew("AlsoBuiltNpc"), origin: Origin)
        .WithPlugin(NonCompiledPlugin, mod => mod.Npcs.AddNew("NonCompiledPluginNpc"), origin: NonCompiledPluginOrigin)
        .BuildScattered();

    protected override void DisposeFixtures() => _instance.Dispose();

    private string _builtFolder = string.Empty;

    private async Task LoadedWithOneModFolderAndCompiledPlugin()
    {
        _builtFolder = Path.GetDirectoryName(_instance.Plugins.Single(p => p.Name == Plugin).Path).Require();
        var second = _instance.Plugins.Single(p => p.Name == SecondPlugin);
        var movedTo = Path.Combine(_builtFolder, SecondPlugin);
        File.Move(second.Path, movedTo, overwrite: true);
        (await Client.PutLoadOrder(_instance, _instance.Plugins.Select(p => p == second ? p with { Path = movedTo } : p)))
            .EnsureSuccessStatusCode();
        (await Client.VersionInGit(Origin)).EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task BuildingAMod_CompilesEveryPluginOfItFromItsSourceIntoTheFolderHanded_AndReportsItsProgress()
    {
        await LoadedWithOneModFolderAndCompiledPlugin();
        var formKey = await Client.FirstFormKey(Plugin, Origin);
        var otherFormKey = await Client.FirstFormKey(SecondPlugin, Origin);
        (await Client.Edit(formKey, Plugin, Origin, "HeightMax", 0.75)).EnsureSuccessStatusCode();
        (await Client.Edit(otherFormKey, SecondPlugin, Origin, "HeightMax", 0.5)).EnsureSuccessStatusCode();
        using var stream = await Client.NotificationStream();

        var buildFolder = Path.Combine(Path.GetDirectoryName(_builtFolder).Require(), $"{Origin} build");

        var answer = await Answer(await Client.Build([(Origin, buildFolder)], new { compile = new[] { Plugin, SecondPlugin } }));

        Assert.Empty(answer.GetProperty("refused").EnumerateArray());
        var built = Assert.Single(answer.GetProperty("applied").EnumerateArray());
        Assert.Equal(Origin, built.GetProperty("mod").GetString());
        Assert.Empty(built.GetProperty("refused").EnumerateArray());
        Assert.Equal([SecondPlugin, Plugin], built.GetProperty("made").EnumerateArray().Select(file => file.GetString()).Order());
        Assert.Equal(
            [SecondPlugin, Plugin],
            built.GetProperty("compiled").EnumerateArray().Select(p => p.GetProperty("name").GetString()).Order());
        Assert.Equal(0.75, await HeightMaxInTheBytesAt(Path.Combine(buildFolder, Plugin), formKey), 3);
        Assert.Equal(0.5, await HeightMaxInTheBytesAt(Path.Combine(buildFolder, SecondPlugin), otherFormKey), 3);

        var progress = await stream.EventsUntil(
            "build-progress", e => e.GetProperty("modlistProgress").GetProperty("mod").ValueKind == JsonValueKind.Null);
        Assert.Contains(progress, e => e.GetProperty("modlistProgress").GetProperty("mod").GetString() == Origin);
    }

    [Fact]
    public async Task BuildingAModWithAnArchiveToPack_PacksItsLooseFileAsTheRequestsVariantSays_AndTakesItOut()
    {
        await LoadedWithOneModFolderAndCompiledPlugin();
        Directory.CreateDirectory(Path.Combine(_builtFolder, "meshes"));
        File.WriteAllText(Path.Combine(_builtFolder, "meshes", "a.nif"), "mesh");
        var ba2 = new { ba2 = new { version = 1, compressed = true } };

        var answer = await Answer(await Client.Build(
            [(Origin, _builtFolder)], new { pack = new[] { new { path = "Main.ba2", files = new[] { "meshes/a.nif" } } } }, new { general = ba2, textures = ba2 }));

        var built = Assert.Single(answer.GetProperty("applied").EnumerateArray());
        Assert.Empty(built.GetProperty("archivesRefused").EnumerateArray());
        Assert.False(File.Exists(Path.Combine(_builtFolder, "meshes", "a.nif")));
        Assert.Equal("BTDX", System.Text.Encoding.ASCII.GetString(File.ReadAllBytes(Path.Combine(_builtFolder, "Main.ba2")), 0, 4));
    }

    [Fact]
    public async Task BuildingAModWithAnArchiveToUnpack_WritesTheFileFromTheArchiveOfItsSourceFolderIntoItsFolder()
    {
        await LoadedWithOneModFolderAndCompiledPlugin();
        var refusal = new ModFolder.ArchivePacker(new ModFolder.ModFolderRepository()).Pack(TestMarks.Unheld,
            Client.SourceFolderSentFor(Origin), "Base.ba2", [new ModFolder.ArchiveFile("meshes/a.nif", () => new MemoryStream("mesh"u8.ToArray()))],
            new ModFolder.Ba2Variant(1, ModFolder.Ba2Contents.General, Compressed: false));
        Assert.Null(refusal);

        var answer = await Answer(await Client.Build(
            [(Origin, _builtFolder)], new { unpack = new[] { new { path = "Base.ba2", files = new[] { "meshes/a.nif" } } } }));

        var built = Assert.Single(answer.GetProperty("applied").EnumerateArray());
        Assert.Empty(built.GetProperty("archivesRefused").EnumerateArray());
        Assert.Equal(["meshes/a.nif"], built.GetProperty("made").EnumerateArray().Select(file => file.GetString()));
        Assert.Equal("mesh", File.ReadAllText(Path.Combine(_builtFolder, "meshes", "a.nif")));
    }
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class BuildCommandStepTraceTests : HostedTests
{
    private const string Master = "Base.esm";
    private const string Plugin = "Patch.esp";
    private const string Mod = "NeverBuilt";

    private static readonly FormKey Identical = new(ModKey.FromFileName(Master), 0x800);
    private static readonly FormKey Changed = new(ModKey.FromFileName(Master), 0x801);

    private readonly ScatteredFixtureData _instance = new PluginFixtureBuilder("trace-build-command-step")
        .WithPlugin(Master, mod =>
        {
            mod.MiscItems.Add(new MiscItem(Identical, Fallout4Release.Fallout4) { EditorID = "Identical" });
            mod.MiscItems.Add(new MiscItem(Changed, Fallout4Release.Fallout4) { EditorID = "Changed" });
        })
        .WithPlugin(Plugin, mod =>
        {
            mod.MiscItems.Set(new MiscItem(Identical, Fallout4Release.Fallout4) { EditorID = "Identical" });
            mod.MiscItems.Set(new MiscItem(Changed, Fallout4Release.Fallout4) { EditorID = "ChangedHere" });
        }, origin: Mod)
        .BuildScattered();

    protected override void DisposeFixtures() => _instance.Dispose();

    private string SourceFolder => Path.Combine(_instance.Root, "source", Mod);

    private string BuildFolder => Path.Combine(_instance.Root, "build", Mod);

    private async Task LoadedWithAModNoBuildHasMade()
    {
        var plugin = _instance.Plugins.Single(entry => entry.Name == Plugin);
        Assert.Null(TestAdapters.Source().Init(SourceFolder, []));
        File.Move(plugin.Path, Path.Combine(SourceFolder, Plugin));
        var body = SnapshotPlugins.Body(_instance.DataFolder, _instance.InstanceRoot, _instance.Plugins.Where(entry => entry != plugin));
        body["modSources"] = new[] { new { Mod, ModFolder = Path.GetDirectoryName(plugin.Path), Folder = SourceFolder } };
        (await Client.PutLoadOrderAndAwaitReady(body)).EnsureSuccessStatusCode();
    }

    private async Task<JsonElement> Built(object step)
    {
        var answer = await Answer(await Client.PostAsJsonAsync("/build", new
        {
            mods = new[] { new { name = Mod, sourceFolder = SourceFolder, folder = BuildFolder, step } },
            exclusionMark = ".mohidden",
        }));
        var built = Assert.Single(answer.GetProperty("applied").EnumerateArray());
        Assert.Null(built.GetProperty("failure").GetString());
        return built;
    }

    private async Task<string[]> Overrides()
    {
        var response = await Client.PostAsJsonAsync("/records/select", new
        {
            sql = $"SELECT form_key FROM records WHERE plugin = '{Plugin}' AND origin = '{Mod}' AND lower(form_key_plugin) <> lower(plugin) ORDER BY form_key",
        });
        var lines = (await response.Content.ReadAsStringAsync()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
        return [.. lines.Select(line => JsonDocument.Parse(line).RootElement).Where(sent => sent.TryGetProperty("row", out _))
            .Select(sent => sent.GetProperty("row").GetProperty("form_key").GetString().Require())];
    }

    [Fact]
    public async Task ACommandStepAfterADecompile_ReadsAndCleansItsPluginSource_AndTheCompileAfterBuildsTheCleanedPlugin()
    {
        await LoadedWithAModNoBuildHasMade();
        var plugin = new { name = Plugin, origin = Mod };

        await Built(new { decompile = new[] { Plugin } });
        var overrides = await Overrides();
        var states = await Answer(await Client.PostAsJsonAsync("/records/copy-states", new { formKeys = overrides, plugin }));
        (await Client.PostAsJsonAsync("/records/delete", new { formKey = Identical.ToString(), plugin })).EnsureSuccessStatusCode();
        await Built(new { compile = new[] { Plugin } });

        Assert.Equal(
            [(Identical.ToString(), "IdenticalToMaster"), (Changed.ToString(), "Override")],
            states.EnumerateArray().Select(record => (
                record.GetProperty("formKey").GetString(),
                record.GetProperty("copies").EnumerateArray().Last().GetProperty("conflictThis").GetString())));
        using var compiled = Fallout4Mod.CreateFromBinaryOverlay(new ModPath(ModKey.FromFileName(Plugin), Path.Combine(BuildFolder, Plugin)), Fallout4Release.Fallout4);
        Assert.Equal([Changed], compiled.MiscItems.Select(item => item.FormKey));
    }

    [Fact]
    public async Task AReadBackAfterACommandStep_HoldsWhatItsProgramWroteToPluginSource()
    {
        await LoadedWithAModNoBuildHasMade();
        await Built(new { decompile = new[] { Plugin } });
        File.Delete(Assert.Single(Directory.GetFiles(Path.Combine(SourceFolder, "plugin-source", Plugin), "Identical*", SearchOption.AllDirectories)));

        var readBack = await Answer(await Client.PostAsJsonAsync("/build/read-back-source", new { mod = Mod, sourceFolder = SourceFolder }));

        Assert.Equal(JsonValueKind.Null, readBack.GetProperty("failure").ValueKind);
        Assert.Equal([Changed.ToString()], await Overrides());
    }
}
