using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using static MEditService.Http.Tests.TestSupport.QueriedPluginsFixture;

namespace MEditService.Http.Tests;

public sealed class NamedPluginsApiTests : HostedTests
{
    [Fact]
    public async Task PluginsNamedByNameAndOrigin_AreTheOnlyPluginsAnswered()
    {
        var fx = Owned(new PluginFixtureBuilder("api-plugin-facts")
            .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("A"), origin: "ModA")
            .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("B"), origin: "ModB")
            .BuildScattered());
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();

        var response = await Client.PostAsJsonAsync("/plugins/facts", new { plugins = new[] { new { name = "Shared.esp", origin = "ModB" } } });

        var answered = Assert.Single((await response.Content.ReadFromJsonAsync<JsonElement>()).EnumerateArray());
        Assert.Equal("ModB", answered.GetProperty("origin").GetString());
    }
}

public sealed class PluginProblemsApiTests : HostedTests
{
    private const string Plugin = "Refers.esp";
    private const string Origin = "ReferringMod";
    private const string Npc = "ReferringNpc";

    private static readonly FormKey AbsentRecord = FormKey.Factory("000ABC:Absent.esp");

    private async Task<ScatteredFixtureData> CompiledPluginLoad()
    {
        var fx = Owned(new PluginFixtureBuilder("api-plugin-problems")
            .WithPlugin(Plugin, mod => mod.Npcs.AddNew(Npc).Race.SetTo(AbsentRecord), origin: Origin)
            .WithPlugin("Plain.esp", mod => mod.Npcs.AddNew("PlainNpc"), origin: "PlainMod")
            .BuildScattered());
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        (await Client.VersionInGit(Origin)).EnsureSuccessStatusCode();
        await Client.NextCheck(fx);
        await Client.PluginReportsCompiledPlugin(Plugin);
        return fx;
    }

    [Fact]
    public async Task GetProblems_ACompiledPluginReferringToAMissingRecord_NamesTheReferrersFileInTheModFolder_WhichSpellsTheTargetAsAnswered()
    {
        var fx = await CompiledPluginLoad();
        var modFolder = Path.GetDirectoryName(fx.Plugins.Single(p => p.Name == Plugin).Path).Require();

        var answer = await Client.Asked("/plugins/problems");

        var plugin = Assert.Single(answer.EnumerateArray());
        Assert.Equal((Plugin, Origin), (plugin.GetProperty("plugin").GetProperty("name").GetString(), plugin.GetProperty("plugin").GetProperty("origin").GetString()));
        var problem = Assert.Single(plugin.GetProperty("problems").EnumerateArray());
        Assert.Equal(await Client.FirstFormKey(Plugin, Origin), problem.GetProperty("formKey").GetString());
        Assert.Equal(AbsentRecord.ToString(), problem.GetProperty("targetFormKey").GetString());
        Assert.Contains(AbsentRecord.ToString(), problem.GetProperty("message").GetString().Require(), StringComparison.Ordinal);
        var file = File.ReadAllText(Path.Combine(modFolder, problem.GetProperty("sourceRelativePath").GetString().Require()));
        Assert.Contains(Npc, file, StringComparison.Ordinal);
        Assert.Contains(JsonSerializer.Serialize(AbsentRecord.ToString()), file, StringComparison.Ordinal);
    }
}

public sealed class PluginFilePathsApiTests : HostedTests
{
    private const string Plugin = "Names.esp";
    private const string Origin = "NamingMod";

    [Fact]
    public async Task GetPluginFilePaths_ACompiledPluginNamingAFile_AnswersItsPathInTheDataFolder_OnTheFileHoldingTheRecord()
    {
        var fx = Owned(new PluginFixtureBuilder("api-plugin-file-paths")
            .WithPlugin(Plugin, mod => mod.TextureSets.AddNew("Holder").Diffuse = @"Decals\Stain_d.dds", origin: Origin)
            .BuildScattered());
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        (await Client.VersionInGit(Origin)).EnsureSuccessStatusCode();
        await Client.NextCheck(fx);
        await Client.PluginReportsCompiledPlugin(Plugin);

        var answer = await Client.Asked($"/plugins/file-paths?plugin={Plugin}&origin={Origin}");

        var plugin = Assert.Single(answer.EnumerateArray());
        Assert.Equal((Plugin, Origin), (plugin.GetProperty("plugin").GetProperty("name").GetString(), plugin.GetProperty("plugin").GetProperty("origin").GetString()));
        var path = Assert.Single(plugin.GetProperty("paths").EnumerateArray());
        Assert.Equal(await Client.FirstFormKey(Plugin, Origin, "txst"), path.GetProperty("formKey").GetString());
        var modFolder = Path.GetDirectoryName(fx.Plugins.Single(p => p.Name == Plugin).Path).Require();
        Assert.True(File.Exists(Path.Combine(modFolder, path.GetProperty("sourceRelativePath").GetString().Require())));
    }
}

public sealed class SpatialWorkingTreeStateApiTests : HostedTests
{
    private const string Plugin = "Spatial.esp";
    private const string Origin = "SpatialMod";

    [Fact]
    public async Task AnEditedPlacedRef_IsBeneathItsPlugin()
    {
        FormKey placedRef = default;
        using var fx = new PluginFixtureBuilder("trace-edit-spatial")
            .WithPlugin(Plugin, mod => placedRef = ContainerModPlugin.AddTo(mod).TemporaryRef, origin: Origin)
            .BuildScattered();
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        (await Client.VersionInGit(Origin)).EnsureSuccessStatusCode();
        await Client.NextCheck(fx);
        await Client.PluginReportsCompiledPlugin(Plugin);

        (await Client.Edit(placedRef.ToString(), Plugin, Origin, "EditorID", "Renamed")).EnsureSuccessStatusCode();
        await Client.NextCheck(fx);

        await Waits.ReachedAsync(
            async () => JsonDocument.Parse(await Client.GetStringAsync($"/plugins/{Plugin}/working-tree-states-beneath?origin={Origin}"))
                .RootElement.GetProperty("plugin").EnumerateArray().Any(state => state.GetString() == "Modified"),
            "the edited ref beneath its plugin");
    }
}

public sealed class AbandonedRequestApiTests : HostedTests
{
    private static readonly TimeSpan Generous = TimeSpan.FromSeconds(30);

    private readonly TaskCompletionSource<CancellationToken> _read = new(TaskCreationOptions.RunContinuationsAsynchronously);

    protected override MEditHost CreateHost() => new(services => ParkingQueries.Replace(services, _read));

    [Fact]
    public async Task ARequestItsCallerAbandoned_CancelsTheReadItIsRunning()
    {
        using var left = new CancellationTokenSource();
        var request = Client.GetAsync("/plugins", left.Token);
        var token = await _read.Task.WaitAsync(Generous);
        Assert.False(token.IsCancellationRequested);

        await left.CancelAsync();

        Waits.Signalled(token.WaitHandle.WaitOne, "the read's cancellation once its caller left", Generous);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => request);
    }
}

[Collection(QueriedApiCollection.Name)]
public sealed class IndexedPluginApiTests(LoadedApiFixture<QueriedPluginsFixture> loaded)
{
    [Fact]
    public async Task AQuestionAboutOnePluginsRecordTypes_IsAnsweredWithEachTypeAndItsName()
    {
        var types = await loaded.Client.GetFromJsonAsync<JsonElement>($"/plugins/{UserPlugin}/record-types?origin={UserMod}");

        var npcs = types.EnumerateArray().Single(t => t.GetProperty("type").GetString() == "npc_");
        Assert.Equal("Non-Player Character", npcs.GetProperty("displayName").GetString());
    }

    [Fact]
    public async Task OfThePluginsAsked_OneTheRecordIndexHasRead_IsIndexedAsOnDisk_AndOneItHoldsNot_IsNotYet()
    {
        var response = await loaded.Client.PostAsJsonAsync("/plugins/indexed-as-on-disk", new
        {
            plugins = new[] { new { name = UserPlugin, origin = UserMod }, new { name = "Absent.esp", origin = UserMod } },
        });

        var indexed = (await response.Content.ReadFromJsonAsync<JsonElement>()).EnumerateArray()
            .Select(plugin => (plugin.GetProperty("plugin").GetProperty("name").GetString(), plugin.GetProperty("state").GetString()));
        Assert.Equal([(UserPlugin, "AsOnDisk"), ("Absent.esp", "NotYet")], indexed);
    }

    [Fact]
    public async Task ThePluginsListingAFileNameAsAMaster_AreItsDependants()
    {
        var answer = await loaded.Client.GetFromJsonAsync<JsonElement>($"/plugins/{UserPlugin}/dependants?origin={UserMod}");

        var dependant = Assert.Single(answer.GetProperty("dependants").EnumerateArray());
        Assert.Equal((ChildPlugin, ChildMod), (dependant.GetProperty("name").GetString(), dependant.GetProperty("origin").GetString()));
    }
}

[Collection(LoadedApiCollection.Name)]
public sealed class PluginDiagnosesApiTests(LoadedApiFixture<TestPluginFixture> loaded)
{
    [Fact]
    public async Task GetPluginDiagnoses_Is200_WithNoReportForAPluginThatReadsWhole()
    {
        var response = await loaded.Client.GetAsync(new Uri("/plugins/diagnoses", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Empty((await response.Body()).EnumerateArray());
    }
}
