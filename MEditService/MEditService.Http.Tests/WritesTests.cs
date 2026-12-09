using System.Net.Http.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;

namespace MEditService.Http.Tests;

public sealed class WriteWaitsApiTests : HostedTests
{
    private const string Plugin = "Waited.esp";
    private const string Origin = "WaitedMod";
    private const string OtherPlugin = "Other.esp";
    private const string OtherOrigin = "OtherMod";
    private const string Behind = "mEdit's record index has not read the plugin source mEdit wrote.";
    private static readonly TimeSpan Generous = TimeSpan.FromSeconds(30);

    private readonly TaskCompletionSource<CancellationToken> _writerAwaits = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource<string?> _indexReads = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private volatile bool _setUp;

    protected override MEditHost CreateHost() => new(services => AwaitingQueries.Replace(services, (_, cancel) =>
    {
        if (!_setUp) return Task.FromResult<string?>(null);
        _writerAwaits.TrySetResult(cancel);
        return _indexReads.Task.WaitAsync(cancel);
    }));

    private async Task<ScatteredFixtureData> Loaded(bool versioned = true)
    {
        var fx = Owned(new PluginFixtureBuilder("api-write-waits")
            .WithPlugin(Plugin, mod => mod.Npcs.AddNew("WaitedNpc"), origin: Origin)
            .WithPlugin(OtherPlugin, mod => mod.Npcs.AddNew("OtherNpc"), origin: OtherOrigin)
            .BuildScattered());
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        if (versioned) (await Client.VersionInGit([Origin, OtherOrigin])).EnsureSuccessStatusCode();
        _setUp = true;
        return fx;
    }

    [Fact]
    public async Task AVersionInGit_Answers_OnlyOnceTheRecordIndexHasReadIt()
    {
        await Loaded(versioned: false);

        await AssertTheWriteWaitsForTheIndex(Client.VersionInGit([Origin]));
    }

    private async Task<HttpResponseMessage> AnsweredOnceTheIndexIsBehind(Task<HttpResponseMessage> gesture)
    {
        var cancel = await _writerAwaits.Task.WaitAsync(Generous);
        Assert.True(cancel.CanBeCanceled, "the wait takes the request's token");

        _indexReads.SetResult(Behind);

        return await gesture.WaitAsync(Generous);
    }

    private async Task AssertTheWriteWaitsForTheIndex(Task<HttpResponseMessage> gesture)
    {
        Assert.True((await AnsweredOnceTheIndexIsBehind(gesture)).IsSuccessStatusCode);
        Assert.Contains(Logged, entry => entry.Level == LogLevel.Warning && entry.Message.Contains(Behind, StringComparison.Ordinal));
    }

    private static object Npc(string formKey, string plugin, string origin) => new { formKey, plugin = new { name = plugin, origin } };

    [Fact]
    public async Task AScriptEdit_Answers_OnlyOnceTheRecordIndexHasReadIt()
    {
        await Loaded();
        var formKey = await Client.FirstFormKey(Plugin, Origin);

        await AssertTheWriteWaitsForTheIndex(Client.ScriptEdit(formKey, Plugin, Origin, "HeightMax", 0.75));
    }

    [Fact]
    public async Task AScriptCopy_Answers_OnlyOnceTheRecordIndexHasReadIt()
    {
        await Loaded();
        var formKey = await Client.FirstFormKey(Plugin, Origin);

        await AssertTheWriteWaitsForTheIndex(Client.PostAsJsonAsync(
            "/records/copy", new { record = Npc(formKey, Plugin, Origin), mode = "Override", destination = new { name = OtherPlugin, origin = OtherOrigin } }));
    }

    [Fact]
    public async Task AScriptDelete_Answers_OnlyOnceTheRecordIndexHasReadIt()
    {
        await Loaded();
        var formKey = await Client.FirstFormKey(Plugin, Origin);

        await AssertTheWriteWaitsForTheIndex(Client.PostAsJsonAsync("/records/delete", Npc(formKey, Plugin, Origin)));
    }

    [Fact]
    public async Task ACreateRecord_Answers_OnlyOnceTheRecordIndexHasReadIt()
    {
        await Loaded();

        await AssertTheWriteWaitsForTheIndex(Client.PostAsJsonAsync(
            $"/plugins/{Plugin}/create-record", new { origin = Origin, recordType = "npc_" }));
    }

    [Fact]
    public async Task ADecompile_Answers_OnlyOnceTheRecordIndexHasReadIt()
    {
        await Loaded();

        await AssertTheWriteWaitsForTheIndex(Client.Decompile([(Plugin, Origin)], force: true));
    }

    [Fact]
    public async Task ACompile_Answers_OnlyOnceTheRecordIndexHasReadIt()
    {
        await Loaded();

        await AssertTheWriteWaitsForTheIndex(Client.Compile([(Plugin, Origin)]));
    }

    [Fact]
    public async Task ABuildThatDecompiles_Answers_OnlyOnceTheRecordIndexHasReadIt_StoppingTheBuildWhenItHasNot()
    {
        var fx = await Loaded();
        var folder = Path.GetDirectoryName(fx.Plugins.Single(plugin => plugin.Name == Plugin).Path).Require();

        var answered = await AnsweredOnceTheIndexIsBehind(Client.Build([(Origin, folder)], new { decompile = new[] { Plugin } }));

        var built = (await Wire.Answer(answered)).GetProperty("applied").EnumerateArray().Single();
        Assert.Contains(Behind, built.GetProperty("failure").GetString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task ADecompileAndRepair_Answers_OnlyOnceTheRecordIndexHasReadIt()
    {
        var malformed = MalformationFixtures.ShortRegion.Malformed;
        using var fx = new PluginFixtureBuilder("api-write-waits-repair").WithPlugin(malformed.FileName, origin: "RepairedMod").BuildScattered();
        File.WriteAllBytes(Path.Combine(OtherTool.ModFolderOf(fx, "RepairedMod"), malformed.FileName), malformed.Bytes);
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        _setUp = true;
        var repair = new
        {
            plugin = new { name = malformed.FileName, origin = "RepairedMod" },
            sourceFolder = new { path = Client.SourceFolderSentFor("RepairedMod"), @in = "NewRepository", buildFile = "{}" },
        };

        await AssertTheWriteWaitsForTheIndex(Client.PostAsJsonAsync("/plugins/decompile-and-repair", new { plugins = new[] { repair }, force = false }));
    }

    [Fact]
    public async Task ASetOfPluginFileFlags_Answers_OnlyOnceTheRecordIndexHasReadIt()
    {
        var path = (await Loaded(versioned: false)).Plugins.Single(plugin => plugin.Name == Plugin).Path;

        await AssertTheWriteWaitsForTheIndex(Client.PostAsJsonAsync(
            "/plugin-files/set-flags",
            new { gameRelease = "Fallout4", files = new[] { new { path, flags = new Dictionary<string, bool> { ["Small"] = true } } } }));
    }
}
