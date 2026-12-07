using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.Http.Tests;

public sealed class CreatePluginApiTests : HostedTests
{
    private const string Held = "Held.esp";
    private const string Origin = "CreatedIntoMod";
    private const string Npc = "HeldNpc";

    private static ScatteredFixtureData OneMod() =>
        new PluginFixtureBuilder("api-create-plugin")
            .WithPlugin(Held, mod => mod.Npcs.AddNew(Npc), origin: Origin)
            .BuildScattered();

    private async Task<ScatteredFixtureData> Loaded()
    {
        var fx = OneMod();
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        return fx;
    }

    private Task<HttpResponseMessage> Create(string name, string folder, string origin = Origin) =>
        Client.PostAsJsonAsync("/plugins/create", new { origin, name, folder, flags = Array.Empty<string>() });

    private static string NewModFolder(ScatteredFixtureData fx, string name) =>
        Directory.CreateDirectory(Path.Combine(fx.Root, name)).FullName;

    private Task<HttpResponseMessage> PutWithPlaces(ScatteredFixtureData fx, IEnumerable<LoadOrderEntry> plugins, params object[] places) =>
        Client.PutLoadOrderAndAwaitReady(SnapshotPlugins.Body(fx.DataFolder, fx.InstanceRoot, plugins, places: places));

    private Task<HttpResponseMessage> CreateInMod(string origin, string name) =>
        Client.PostAsJsonAsync("/plugins/create-in-mod", new { origin, name, flags = Array.Empty<string>() });

    [Fact]
    public async Task CreatingAPluginInAPlaceTheSnapshotNamesWithNoPlugin_WritesItInThatPlacesFolder()
    {
        var fx = Owned(OneMod());
        var emptyFolder = NewModFolder(fx, "mod-empty");
        (await PutWithPlaces(fx, fx.Plugins, new { name = "EmptyMod", folder = emptyFolder })).EnsureSuccessStatusCode();

        var created = await CreateInMod("EmptyMod", "Patch.esp");

        Assert.Equal(HttpStatusCode.OK, created.StatusCode);
        Assert.True(File.Exists(Path.Combine(emptyFolder, "Patch.esp")));
    }

    [Fact]
    public async Task ThePlacesHoldingPluginSource_NameASourceModWhosePluginSourceHoldsThePlugin_ThoughItsBinaryIsGone()
    {
        var fx = Owned(OneMod());
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        (await Client.VersionInGit(Origin)).EnsureSuccessStatusCode();
        var modFolder = Path.GetDirectoryName(fx.Plugins.Single(plugin => plugin.Origin == Origin).Path) ?? throw new InvalidOperationException("A mod plugin has a folder.");
        File.Delete(Path.Combine(modFolder, Held));
        (await PutWithPlaces(
            fx, fx.Plugins.Where(plugin => plugin.Origin != Origin), new { name = Origin, folder = modFolder, sourceFolder = modFolder })).EnsureSuccessStatusCode();

        var held = await Client.GetFromJsonAsync<PluginSourceHeld[]>($"/plugins/places-holding-plugin-source?name={Held}");

        Assert.Equal([new PluginSourceHeld(Origin, null)], held.Require());
    }

    [Fact]
    public async Task CreatingAPluginWithAnInvalidExtension_Is400_AndWritesNothing()
    {
        var fx = Owned(await Loaded());
        var modFolder = OtherTool.ModFolderOf(fx, Origin);

        var created = await Create("Mod.txt", modFolder);

        Assert.Equal(HttpStatusCode.BadRequest, created.StatusCode);
        var problem = await created.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Contains("extension", problem.GetProperty("detail").GetString().Require(), StringComparison.Ordinal);
        Assert.False(File.Exists(Path.Combine(modFolder, "Mod.txt")));
    }
}

[Collection(LoadedApiCollection.Name)]
public sealed class CreatablePluginApiTests(LoadedApiFixture<TestPluginFixture> loaded)
{
    [Fact]
    public async Task GetCreatablePluginExtensions_Is200_NamingTheHeldReleasesExtensions()
    {
        var response = await loaded.Client.GetAsync(new Uri("/plugins/creatable-extensions", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal([".esm", ".esl", ".esp"], (await response.Body()).EnumerateArray().Select(e => e.GetString()));
    }

    [Fact]
    public async Task GetCreatablePluginFlags_Is200_NamingTheCombinationsOfTheExtension()
    {
        var response = await loaded.Client.GetAsync(new Uri("/plugins/creatable-flags?name=Any.esl", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(["Master", "Small"], Assert.Single((await response.Body()).EnumerateArray()).EnumerateArray().Select(e => e.GetString()));
    }
}
