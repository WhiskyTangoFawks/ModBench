using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using MEditService.Codec.Serialization;
using MEditService.Http.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Strings;

namespace MEditService.Http.Tests;

public sealed class LoadOrderApiTests : HostedTests
{
    private readonly TestPluginFixture _fixture;

    public LoadOrderApiTests() => _fixture = Owned(TestPluginFixture.Create());

    private Dictionary<string, object> Body() => SnapshotPlugins.Body(_fixture.DataFolder, _fixture.InstanceRoot, _fixture.Plugins);

    [Fact]
    public async Task AModsPluginNamingNoSourceFolder_IsAccepted()
    {
        var body = Body();
        body["plugins"] = _fixture.Plugins.Select(p => new
        {
            p.Name,
            p.Path,
            p.Origin,
            Provider = new { Kind = "Mod", Mod = p.Origin, Folder = Path.GetDirectoryName(p.Path) },
            p.Strings.Archives,
            p.Strings.StringsFiles,
        });

        var response = await Client.PutLoadOrderAndAwaitReady(body);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    private ScatteredFixtureData ALocalizedPlugin() =>
        Owned(new PluginFixtureBuilder("api-localized-strings")
            .WithPlugin("Localized.esp", mod =>
            {
                mod.UsingLocalization = true;
                mod.Activators.AddNew("LocalizedLever").Name = new TranslatedString(
                    Language.English,
                    new KeyValuePair<Language, string>(Language.French, "Levier"),
                    new KeyValuePair<Language, string>(Language.English, "Lever"));
            }, origin: "LocalizedMod")
            .BuildScattered());

    private async Task<string?> TheLocalizedNameReadInFrench(
        ScatteredFixtureData fx, LoadOrderEntry plugin, StampedFile[] gameArchives, StampedFile[] gameStringsFiles)
    {
        var body = SnapshotPlugins.Body(fx.DataFolder, fx.InstanceRoot, [plugin], stringsLanguage: "French");
        body["archives"] = gameArchives;
        body["stringsFiles"] = gameStringsFiles;

        (await Client.PutLoadOrderAndAwaitReady(body)).EnsureSuccessStatusCode();

        var activators = await Client.GetFromJsonAsync<JsonElement>("/records?plugin=Localized.esp&origin=LocalizedMod&type=acti&limit=10");
        return activators.GetProperty("items")[0].GetProperty("fullName").GetString();
    }

    [Fact]
    public async Task TheGamesStringsFilesItNames_AreWhereALocalizedPluginsNamesAreRead()
    {
        var fx = ALocalizedPlugin();
        var plugin = fx.Plugins.Single();

        Assert.Equal("Levier", await TheLocalizedNameReadInFrench(
            fx, plugin with { NamedStrings = new PluginStrings([], []) }, [], [.. plugin.Strings.StringsFiles]));
    }

    private static StampedFile StringsPackedInAnArchive(LoadOrderEntry plugin)
    {
        var archive = Path.Combine(Path.GetDirectoryName(plugin.Path).Require(), "Localized - Main.ba2");
        StringsBa2.Pack(plugin.Strings.StringsFiles.Select(file => file.Path), archive);
        return HandedStrings.Stamped(archive);
    }

    public static TheoryData<string, Func<StampedFile, PluginStrings>, Func<StampedFile, StampedFile[]>> ArchivesNamed => new()
    {
        { "the game's archives", _ => new PluginStrings([], []), archive => [archive] },
        { "the plugin's own archives", archive => new PluginStrings([archive], []), _ => [] },
    };

    [Theory]
    [MemberData(nameof(ArchivesNamed))]
    public async Task AnArchiveItNames_IsWhereALocalizedPluginsNamesAreRead(
        string namedIn, Func<StampedFile, PluginStrings> pluginsOwn, Func<StampedFile, StampedFile[]> theGames)
    {
        var fx = ALocalizedPlugin();
        var plugin = fx.Plugins.Single();
        var archive = StringsPackedInAnArchive(plugin);

        var name = await TheLocalizedNameReadInFrench(fx, plugin with { NamedStrings = pluginsOwn(archive) }, theGames(archive), []);

        Assert.Equal((namedIn, "Levier"), (namedIn, name));
    }

    [Theory]
    [InlineData("active")]
    [InlineData("loadedWithNoLine")]
    [InlineData("archives")]
    [InlineData("listedArchives")]
    [InlineData("stringsFiles")]
    [InlineData("places")]
    [InlineData("modSources")]
    [InlineData("pluginOrder")]
    [InlineData("stringsLanguage")]
    [InlineData("gameRelease")]
    public async Task ALoadOrderLeavingOutAFieldItNeverDefaults_Is400(string omitted)
    {
        var body = Body();
        body.Remove(omitted);

        var response = await Client.PutAsJsonAsync("/load-order", body);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Theory]
    [InlineData("stringsLanguage", "99")]
    [InlineData("stringsLanguage", "Klingon")]
    [InlineData("gameRelease", "NotAGame")]
    public async Task ALoadOrderNamingALanguageOrGameThatIsNone_Is400(string field, string value)
    {
        var body = Body();
        body[field] = value;

        var response = await Client.PutAsJsonAsync("/load-order", body);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    private const string Named = """ "name": "Any.esp", "path": "/data/Any.esp", "origin": "AnyMod" """;

    public static TheoryData<string, string> NotAPluginEntry => new()
    {
        { "a game plugin naming a mod", $$"""{ {{Named}}, "provider": {"kind": "Game", "mod": "ModA"}, "archives": [], "stringsFiles": [] }""" },
        { "a plugin of no mod naming a folder", $$"""{ {{Named}}, "provider": {"kind": "None", "folder": "/mods/ModA"}, "archives": [], "stringsFiles": [] }""" },
        { "a game plugin naming a source folder", $$"""{ {{Named}}, "provider": {"kind": "Game", "sourceFolder": "/source/ModA"}, "archives": [], "stringsFiles": [] }""" },
        { "a mod's plugin naming no folder", $$"""{ {{Named}}, "provider": {"kind": "Mod", "mod": "ModA", "sourceFolder": "/source/ModA"}, "archives": [], "stringsFiles": [] }""" },
        { "a mod's plugin naming no mod", $$"""{ {{Named}}, "provider": {"kind": "Mod", "folder": "/mods/ModA", "sourceFolder": "/source/ModA"}, "archives": [], "stringsFiles": [] }""" },
        { "a mod's plugin naming an empty source folder", $$"""{ {{Named}}, "provider": {"kind": "Mod", "mod": "ModA", "folder": "/mods/ModA", "sourceFolder": ""}, "archives": [], "stringsFiles": [] }""" },
        { "no provider", $$"""{ {{Named}}, "archives": [], "stringsFiles": [] }""" },
        { "no archives", $$"""{ {{Named}}, "provider": {"kind": "Game"}, "stringsFiles": [] }""" },
        { "no strings files", $$"""{ {{Named}}, "provider": {"kind": "Game"}, "archives": [] }""" },
        { "a strings file with no stamp", $$"""{ {{Named}}, "provider": {"kind": "Game"}, "archives": [], "stringsFiles": [{"path": "/data/Strings/A_en.STRINGS"}] }""" },
    };

    [Theory]
    [MemberData(nameof(NotAPluginEntry))]
    public async Task ALoadOrderWithAPluginEntryLackingWhatMakesItAPlugin_Is400(string lacking, string entry)
    {
        var body = Body();
        body["plugins"] = new[] { JsonDocument.Parse(entry).RootElement };
        body["active"] = Array.Empty<object>();
        body["loadedWithNoLine"] = Array.Empty<object>();

        var response = await Client.PutAsJsonAsync("/load-order", body);

        Assert.Equal((lacking, HttpStatusCode.BadRequest), (lacking, response.StatusCode));
    }

    public static TheoryData<string, string> NotAModSource => new()
    {
        { "no mod", """{ "modFolder": "/mods/ModS", "folder": "/source/ModS" }""" },
        { "no mod folder", """{ "mod": "ModS", "folder": "/source/ModS" }""" },
        { "no folder", """{ "mod": "ModS", "modFolder": "/mods/ModS" }""" },
    };

    [Theory]
    [MemberData(nameof(NotAModSource))]
    public async Task ALoadOrderWithAModSourceLackingWhatMakesItOne_Is400(string lacking, string entry)
    {
        var body = Body();
        body["modSources"] = new[] { JsonDocument.Parse(entry).RootElement };

        var response = await Client.PutAsJsonAsync("/load-order", body);

        Assert.Equal((lacking, HttpStatusCode.BadRequest), (lacking, response.StatusCode));
    }
}

public sealed class PluginNoBuildHasMadeApiTests : HostedTests
{
    private const string Mod = "NeverBuilt";
    private static readonly PluginAddress Plugin = new("Unbuilt.esp", Mod);

    private readonly TestPluginFixture _fixture;
    private readonly string _modSource;

    public PluginNoBuildHasMadeApiTests()
    {
        _fixture = Owned(TestPluginFixture.Create());
        _modSource = Directory.CreateDirectory(Path.Combine(_fixture.InstanceRoot, "source", Mod)).FullName;
    }

    private async Task<string> HandedAnNpcOfAPluginNoBuildHasMade()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(Plugin.Name), Fallout4Release.Fallout4);
        var npc = new Npc(mod.GetNextFormKey(), Fallout4Release.Fallout4) { EditorID = "UnbuiltNpc" };
        TestAdapters.Source().Init(_modSource, [(
            (IReadOnlyList<TreeFile>)[
                new TreeFile(DocumentFileNames.Root, HeaderDocument.Write(mod)),
                new TreeFile(Path.Combine("Npcs", $"{PluginSourceRoot.Leaf(npc)}.json"), Encoding.UTF8.GetBytes(RecordTextCodec.SerializeToText(npc, GameRelease.Fallout4))),
            ], Plugin)]);
        var body = SnapshotPlugins.Body(_fixture.DataFolder, _fixture.InstanceRoot, _fixture.Plugins);
        body["modSources"] = new[] { new { Mod, ModFolder = Path.Combine(_fixture.InstanceRoot, "mods", Mod), Folder = _modSource } };
        (await Client.PutLoadOrderAndAwaitReady(body)).EnsureSuccessStatusCode();
        return npc.FormKey.ToString();
    }

    [Fact]
    public async Task APluginNoBuildHasMade_ResolvesAsAPluginOfItsMod()
    {
        await HandedAnNpcOfAPluginNoBuildHasMade();

        var response = await Client.PostAsJsonAsync("/names/resolve", new { names = new[] { new { name = Plugin.Name, origin = Mod } } });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var plugin = Assert.Single((await response.Content.ReadFromJsonAsync<JsonElement>()).EnumerateArray()).GetProperty("plugin");
        Assert.Equal((Plugin.Name, Mod), (plugin.GetProperty("name").GetString(), plugin.GetProperty("origin").GetString()));
    }

    [Fact]
    public async Task AScriptsEditOfItsRecord_WritesItsPluginSource()
    {
        var npc = await HandedAnNpcOfAPluginNoBuildHasMade();

        var response = await Client.ScriptEdit(npc, Plugin.Name, Mod, "EditorID", "Renamed");

        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        Assert.Contains(
            Directory.EnumerateFiles(PluginSourceRoot.In(_modSource, Plugin.Name), "*.json", SearchOption.AllDirectories),
            file => File.ReadAllText(file).Contains("\"Renamed\"", StringComparison.Ordinal));
    }
}
