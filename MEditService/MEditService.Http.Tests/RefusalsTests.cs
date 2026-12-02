using System.Net;
using System.Net.Http.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;

namespace MEditService.Http.Tests;

public sealed class ProblemDetailsApiTests(ProblemDetailsApiTests.Unloaded unloaded) : IClassFixture<ProblemDetailsApiTests.Unloaded>
{
    public sealed class Unloaded : IDisposable
    {
        private readonly MEditHost _app = new();

        public Unloaded() => Client = _app.CreateClient();

        public HttpClient Client { get; }

        public void Dispose()
        {
            Client.Dispose();
            _app.Dispose();
        }
    }

    private const string Origin = "NoLoadOrderMod";
    private static readonly object Plugin = new { name = "New.esp", origin = Origin };

    public sealed class Route(string name, Func<HttpClient, Task<HttpResponseMessage>> send)
    {
        public Task<HttpResponseMessage> Send(HttpClient client) => send(client);

        public override string ToString() => name;
    }

    public static TheoryData<Route> NoLoadOrderRoutes =>
    [
        new("GET /plugins", client => client.GetAsync("/plugins")),
        new("POST /version-in-git", client => client.VersionInGit(Origin)),
        new("POST /plugins/decompile", client => client.Decompile([("New.esp", Origin)])),
        new(
            "POST /plugins/decompile-and-repair",
            client => client.PostAsJsonAsync(
                "/plugins/decompile-and-repair", new { plugins = new[] { new { plugin = Plugin, hash = "h" } }, force = false })),
        new("POST /plugins/compile", client => client.Compile([("New.esp", Origin)])),
        new("POST /build", client => client.Build([(Origin, Origin)], new { compile = new[] { "New.esp" } })),
        new(
            "POST /plugins/create",
            client => client.PostAsJsonAsync(
                "/plugins/create", new { origin = Origin, name = "New.esp", folder = Origin, flags = Array.Empty<string>() })),
        new(
            "POST /plugins/rename-source-changes",
            client => client.PostAsJsonAsync("/plugins/rename-source-changes", new { origin = Origin, name = "New.esp", newName = "Renamed.esp" })),
        new(
            "POST /plugins/make-patch",
            client => client.PostAsJsonAsync("/plugins/make-patch", new { origin = Origin, name = "New.esp", records = Array.Empty<object>() })),
        new("POST /plugin-source/names", client => client.PostAsJsonAsync("/plugin-source/names", new { text = "{}" })),
        new(
            "POST /records/delete-changes",
            client => client.PostAsJsonAsync("/records/delete-changes", new { records = new[] { new { formKey = "000800:New.esp", plugin = Plugin } } })),
    ];

    [Theory]
    [MemberData(nameof(NoLoadOrderRoutes))]
    public async Task ARefusalFamily_WithNoLoadOrder_Answers503_WithTheExactNoLoadOrderProblem(Route route)
    {
        var problem = await (await route.Send(unloaded.Client)).AssertIsProblem(HttpStatusCode.ServiceUnavailable);

        Assert.Equal(LoadOrder.NoLoadOrderException.DefaultMessage, problem.GetProperty("detail").GetString());
        Assert.Equal("Service Unavailable", problem.GetProperty("title").GetString());
        Assert.Equal("NoLoadOrder", problem.GetProperty("refusal").GetString());
    }
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class GitMissingApiTests : HostedTests
{
    private const string Plugin = "Editable.esp";
    private const string Origin = "EditableMod";
    private static readonly object Item = new { name = Plugin, origin = Origin };

    public sealed class Route(string gesture, Func<HttpClient, Task<HttpResponseMessage>> send)
    {
        public string Gesture => gesture;

        public Task<HttpResponseMessage> Send(HttpClient client) => send(client);

        public override string ToString() => gesture;
    }

    public static TheoryData<Route> WholeSelections =>
    [
        new("Delete", client => client.PostAsJsonAsync(
            "/records/delete-changes", new { records = new[] { new { formKey = $"000800:{Plugin}", plugin = Item } } })),
        new("Decompile and repair", client => client.PostAsJsonAsync(
            "/plugins/decompile-and-repair", new { plugins = new[] { new { plugin = Item } }, force = false })),
        new("Version in git", client => client.VersionInGit(Origin)),
        new("Decompile", client => client.Decompile([(Plugin, Origin)])),
        new("Compile", client => client.Compile([(Plugin, Origin)])),
        new("Build", client => client.Build([(Origin, Origin)], new { copy = new[] { "a.nif" } })),
    ];

    [Theory]
    [MemberData(nameof(WholeSelections))]
    public async Task AWholeSelection_WithGitMissing_Is500WithTheRefusal_AndIsLogged(Route route)
    {
        using var fx = new PluginFixtureBuilder("api-without-git").WithPlugin(Plugin, origin: Origin).BuildScattered();
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();

        var response = await WithGitMissing(() => route.Send(Client));

        var problem = await response.AssertIsProblem(HttpStatusCode.InternalServerError);
        Assert.Equal("GitUnavailable", problem.GetProperty("refusal").GetString());
        Assert.Contains(Logged, entry => entry.Level == LogLevel.Warning
            && entry.Message.StartsWith($"Refused {route.Gesture}: GitUnavailable", StringComparison.Ordinal));
    }

    private static async Task<HttpResponseMessage> WithGitMissing(Func<Task<HttpResponseMessage>> request)
    {
        var path = Environment.GetEnvironmentVariable("PATH");
        Environment.SetEnvironmentVariable("PATH", string.Empty);
        try
        {
            return await request();
        }
        finally
        {
            Environment.SetEnvironmentVariable("PATH", path);
        }
    }
}

public sealed class RefusalLoggingApiTests : HostedTests
{
    private const string Plugin = "Held.esp";
    private const string Origin = "HeldMod";

    private async Task LoadedAndCompiledPlugin()
    {
        var fx = Owned(new PluginFixtureBuilder("api-refusal-logging")
            .WithPlugin(Plugin, mod => mod.Npcs.AddNew("HeldNpc"), origin: Origin)
            .BuildScattered());
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        (await Client.VersionInGit(Origin)).EnsureSuccessStatusCode();
    }

    private void AssertLoggedOnce(string start, string refusal)
    {
        var logged = Assert.Single(Logged, entry => entry.Message.StartsWith(start, StringComparison.Ordinal));
        Assert.Equal(LogLevel.Warning, logged.Level);
        Assert.Contains(refusal, logged.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AReadTheIndexRefuses_IsLoggedOnce_NamingTheRouteAndWhy()
    {
        await Client.GetAsync(new Uri("/plugins", UriKind.Relative));

        AssertLoggedOnce("GET /plugins refused", "NoLoadOrder");
    }

    [Fact]
    public async Task ARefusedPutLoadOrder_Is400NamingItsRefusal_AndIsLoggedOnce()
    {
        using var scratch = new ScratchDirectory("refusal-logging-");
        var gone = Path.Combine(scratch, "no-such-data-folder");

        var response = await Client.PutAsJsonAsync("/load-order", SnapshotPlugins.Body(gone, gone, []));

        Assert.Equal("DataFolderNotFound", (await response.AssertIsProblem(System.Net.HttpStatusCode.BadRequest)).GetProperty("refusal").GetString());
        AssertLoggedOnce("Refused Put load order", "DataFolderNotFound");
    }

    [Fact]
    public async Task ARefusedDecompileItem_IsLoggedOnce_NamingThePluginAndWhy()
    {
        await LoadedAndCompiledPlugin();

        await Client.Decompile([("NotLoaded.esp", Origin)]);

        AssertLoggedOnce("Refused Decompile of PluginAddress { Name = NotLoaded.esp, Origin = HeldMod }:", "PluginNotLoaded");
    }

    [Fact]
    public async Task ARefusedEdit_IsLoggedOnce_NamingWhy()
    {
        await LoadedAndCompiledPlugin();

        await Client.Edit("000FFF:Held.esp", Plugin, Origin, "EditorID", "Renamed");

        AssertLoggedOnce("Refused Edit", "RecordNotFound");
    }

    [Fact]
    public async Task ARefusedScriptDelete_AnswersItsStatus_AndIsLoggedOnce()
    {
        var response = await Client.PostAsJsonAsync("/records/delete", new { formKey = "000FFF:Held.esp", plugin = new { name = Plugin, origin = Origin } });

        Assert.Equal("NoLoadOrder", (await response.AssertIsProblem(System.Net.HttpStatusCode.ServiceUnavailable)).GetProperty("refusal").GetString());
        AssertLoggedOnce("Refused DeleteRecord", "NoLoadOrder");
    }

    [Fact]
    public async Task ARefusedCreatePlugin_IsLoggedOnce_NamingThePluginAndWhy()
    {
        using var scratch = new ScratchDirectory("refusal-logging-create-");
        await LoadedAndCompiledPlugin();
        OtherTool.WritesTheFile(Path.Combine(scratch, "Taken.esp"), "another tool's file");

        await Client.PostAsJsonAsync("/plugins/create", new { origin = "TakenMod", name = "Taken.esp", folder = scratch.Path, flags = Array.Empty<string>() });

        AssertLoggedOnce("Refused Create plugin of PluginAddress { Name = Taken.esp, Origin = TakenMod }:", "FileExists");
    }
}

public sealed class IndexFailureApiTests : HostedTests
{
    protected override MEditHost CreateHost() => new(services => FailingQueries.Replace(services));

    [Fact]
    public async Task AnUnexpectedFailure_AnswersAProblemThatCarriesNoExceptionText()
    {
        var problem = await (await Client.DeleteAsync("/load-order/filter")).AssertIsProblem(HttpStatusCode.InternalServerError);

        Assert.DoesNotContain("The record index failed.", problem.GetRawText(), StringComparison.Ordinal);
    }
}
