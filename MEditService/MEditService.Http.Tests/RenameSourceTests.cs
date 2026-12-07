using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.Http.Tests;

public sealed class RenameSourceApiTests : HostedTests
{
    private const string Plugin = "CompiledPlugin.esp";
    private const string Origin = "SourceMod";
    private const string Npc = "CompiledPluginNpc";
    private const string GamePlugin = "Game.esp";

    private readonly ScatteredFixtureData _instance = new PluginFixtureBuilder("api-rename-source")
        .WithPlugin(Plugin, mod => mod.Npcs.AddNew(Npc), origin: Origin)
        .WithPlugin(GamePlugin)
        .BuildScattered();

    protected override void DisposeFixtures() => _instance.Dispose();

    private string ModFolder => OtherTool.ModFolderOf(_instance, Origin);

    private async Task CompiledPlugin()
    {
        (await Client.PutLoadOrder(_instance)).EnsureSuccessStatusCode();
        (await Client.VersionInGit(Origin)).EnsureSuccessStatusCode();
    }

    private Task<HttpResponseMessage> RenameSource(string name, string origin, string newName) =>
        Client.PostAsJsonAsync("/plugins/rename-source-changes", new { origin, name, newName, namedByFileName = true });

    private Task<HttpResponseMessage> MoveLastWritten(string name, string origin, string newName) =>
        Client.PostAsJsonAsync("/plugins/move-last-written", new { origin, name, treeName = name, newName });

    private static async Task<string?> RefusalOf(HttpResponseMessage response, HttpStatusCode status) =>
        (await response.AssertIsProblem(status)).GetProperty("refusal").GetString();

    [Fact]
    public async Task RenamingACompiledPluginsSource_Is200_AnswersTheChanges_AndWritesNothing()
    {
        await CompiledPlugin();

        var response = await RenameSource(Plugin, Origin, "Renamed.esp");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var changes = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.NotEmpty(changes.GetProperty("moves").EnumerateArray());
        Assert.Contains(
            changes.GetProperty("documents").EnumerateArray(),
            document => document.GetProperty("text").GetString().Require().Contains("Renamed.esp", StringComparison.Ordinal));
        Assert.True(Directory.Exists(PluginSourceRoot.In(ModFolder, Plugin)));
        Assert.False(Directory.Exists(PluginSourceRoot.In(ModFolder, "Renamed.esp")));
    }

    [Fact]
    public async Task ARenameWhoseFileWriteFailed_LeavesTheOldFileReadAsAPluginWithNoPluginSource()
    {
        await CompiledPlugin();
        var changes = await (await RenameSource(Plugin, Origin, "Renamed.esp")).Body();

        foreach (var move in changes.GetProperty("moves").EnumerateArray())
            Directory.Move(move.GetProperty("from").GetString().Require(), move.GetProperty("to").GetString().Require());
        foreach (var document in changes.GetProperty("documents").EnumerateArray())
            File.WriteAllText(document.GetProperty("path").GetString().Require(), document.GetProperty("text").GetString());
        await Client.NextCheck(_instance);

        var old = await Client.Plugin(Plugin);
        Assert.Equal(
            (false, JsonValueKind.Null),
            (old.GetProperty("isCompiledPlugin").GetBoolean(), old.GetProperty("pluginSourceUnreadable").ValueKind));
    }

    [Fact]
    public async Task MovingWhatWasLastWritten_Is200_NamingTheRepositoryItWrote()
    {
        await CompiledPlugin();

        var response = await MoveLastWritten(Plugin, Origin, "Renamed.esp");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal([Path.Combine(ModFolder, ".git")], (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("written").EnumerateArray().Select(path => path.GetString()));
    }

    [Fact]
    public async Task MovingWhatWasLastWrittenWhenGitRefuses_Is500()
    {
        await CompiledPlugin();
        GitHooks.Write(ModFolder, "reference-transaction", "[ \"$1\" = prepared ] && exit 1\nexit 0");

        var response = await MoveLastWritten(Plugin, Origin, "Renamed.esp");

        Assert.Equal("WriteFailed", await RefusalOf(response, HttpStatusCode.InternalServerError));
    }

    [Fact]
    public async Task RenamingToANameThatIsNoPluginFile_Is400()
    {
        await CompiledPlugin();

        var response = await RenameSource(Plugin, Origin, "Renamed.txt");

        Assert.Equal("NotAPluginFile", await RefusalOf(response, HttpStatusCode.BadRequest));
    }

    [Fact]
    public async Task RenamingAPluginNotInTheLoadOrder_Is404()
    {
        await CompiledPlugin();

        var response = await RenameSource("NoSuch.esp", Origin, "Renamed.esp");

        Assert.Equal("PluginNotLoaded", await RefusalOf(response, HttpStatusCode.NotFound));
    }

    [Fact]
    public async Task RenamingAPluginInNoMod_Is409()
    {
        await CompiledPlugin();

        var response = await RenameSource(GamePlugin, PluginOrigin.DataDirectory, "Renamed.esp");

        Assert.Equal("NotInAMod", await RefusalOf(response, HttpStatusCode.Conflict));
    }

    [Fact]
    public async Task RenamingASourceHoldingADocumentThatIsNoJson_Is422()
    {
        await CompiledPlugin();
        OtherTool.EditsASourceDocument(ModFolder, Plugin, Npc, "\"broken");

        var response = await RenameSource(Plugin, Origin, "Renamed.esp");

        Assert.Equal("UnreadableSource", await RefusalOf(response, HttpStatusCode.UnprocessableEntity));
    }
}
