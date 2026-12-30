using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using static MEditService.Http.Tests.TestSupport.QueriedPluginsFixture;

namespace MEditService.Http.Tests;

[Collection(LoadedApiCollection.Name)]
public sealed class SelectRecordsApiTests(LoadedApiFixture<TestPluginFixture> loaded)
{
    private readonly HttpClient _client = loaded.Client;

    private Task<HttpResponseMessage> Select(string sql) => _client.PostAsJsonAsync("/records/select", new { sql });

    private static async Task<string[]> LinesOf(HttpResponseMessage response) =>
        (await response.Content.ReadAsStringAsync()).Split('\n', StringSplitOptions.RemoveEmptyEntries);

    [Fact]
    public async Task PostSelect_SendsEachRowAsALine_ThenTheLineThatEndsThem()
    {
        var response = await Select("SELECT editor_id FROM npc_ WHERE editor_id IN ('TestNPC01', 'TestNPC02') ORDER BY editor_id");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/x-ndjson", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(
            ["""{"row":{"editor_id":"TestNPC01"}}""", """{"row":{"editor_id":"TestNPC02"}}""", """{"end":true}"""],
            await LinesOf(response));
    }

    [Fact]
    public async Task PostSelectInABuild_ReadsThePluginsActiveAsTheBuildsActivePluginsHaveThem()
    {
        var response = await _client.PostAsJsonAsync("/records/select", new { sql = "SELECT DISTINCT is_active FROM npc_", active = Array.Empty<object>() });

        Assert.Equal(["""{"row":{"is_active":false}}""", """{"end":true}"""], await LinesOf(response));
    }

    [Fact]
    public async Task PostSelect_RefusedBeforeItsFirstRow_AnswersTheProblem()
    {
        var response = await Select("SELECT no_such_column FROM npc_");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("SelectRejected", problem.GetProperty("refusal").GetString());
        Assert.Contains("no_such_column", problem.GetProperty("detail").GetString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task PostSelect_StoppedAfterItsFirstRow_SendsTheRefusalAsItsLastLine()
    {
        var response = await Select("SELECT CAST(CASE WHEN n < 1000000 THEN '1' ELSE 'x' END AS INTEGER) AS v FROM range(2000000) t(n)");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var lines = await LinesOf(response);
        Assert.Equal("""{"row":{"v":1}}""", lines[0]);
        using var last = JsonDocument.Parse(lines[^1]);
        Assert.Equal("SelectRejected", last.RootElement.GetProperty("refusal").GetString());
        Assert.False(string.IsNullOrWhiteSpace(last.RootElement.GetProperty("detail").GetString()));
    }
}

[Collection(LoadedApiCollection.Name)]
public sealed class ResolveNamesApiTests(LoadedApiFixture<TestPluginFixture> loaded)
{
    private readonly HttpClient _client = loaded.Client;

    [Fact]
    public async Task PostResolve_AnswersEachNameAsThePluginOrRecordItMeans()
    {
        var response = await _client.PostAsJsonAsync("/names/resolve", new { names = new[] { new { name = TestPluginFixture.PluginName }, new { name = "TestNPC02" } } });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var named = (await response.Content.ReadFromJsonAsync<JsonElement>()).EnumerateArray().ToList();
        Assert.Equal(TestPluginFixture.PluginName, named[0].GetProperty("plugin").GetProperty("name").GetString());
        Assert.Equal("Data/", named[0].GetProperty("plugin").GetProperty("origin").GetString());
        Assert.Equal("TestNPC02", named[1].GetProperty("editorId").GetString());
    }
}

[Collection(QueriedApiCollection.Name)]
public sealed class RecordListingsApiTests(LoadedApiFixture<QueriedPluginsFixture> loaded)
{
    [Theory]
    [InlineData("plugin=Any.esp")]
    [InlineData("origin=AnyMod")]
    public async Task ARecordListNamingOnlyHalfAPluginsAddress_IsRefused(string half)
    {
        var response = await loaded.Client.GetAsync($"/records?{half}&type=npc_");

        var problem = await response.AssertIsProblem(HttpStatusCode.BadRequest);
        Assert.Equal(
            "Name a plugin with both plugin and origin, or neither to browse every plugin.",
            problem.GetProperty("detail").GetString());
    }

    [Fact]
    public async Task AQuestionAboutAPluginsRecords_IsAnsweredWithTheRowsAndThenTheRecord()
    {
        var page = await loaded.Client.GetFromJsonAsync<JsonElement>($"/records?plugin={UserPlugin}&origin={UserMod}&type=npc_&limit=10");

        Assert.Equal(1, page.GetProperty("total").GetInt32());
        var summary = page.GetProperty("items")[0];
        Assert.Equal("QueriedNpc", summary.GetProperty("editorId").GetString());

        var detail = await loaded.Client.Record(summary.GetProperty("formKey").GetString().Require());
        Assert.Equal("QueriedNpc", detail.GetProperty("editorId").GetString());
        var height = detail.GetProperty("fields").EnumerateArray()
            .Single(f => f.GetProperty("metadata").GetProperty("name").GetString() == "HeightMax");
        Assert.Equal(0.5, height.GetProperty("value").GetDouble(), 3);
    }

    [Fact]
    public async Task AContainersChildren_CarryTheirName()
    {
        var quests = await loaded.Client.GetFromJsonAsync<JsonElement>($"/records?plugin={UserPlugin}&origin={UserMod}&type=qust&limit=10");
        var questFk = Uri.EscapeDataString(quests.GetProperty("items")[0].GetProperty("formKey").GetString().Require());

        var children = await loaded.Client.GetFromJsonAsync<JsonElement>($"/plugins/{UserPlugin}/records/{questFk}/children?origin={UserMod}");

        Assert.Equal("Greeting", children[0].GetProperty("fullName").GetString());
    }

    [Theory]
    [InlineData("type=acti&type=kywd", new[] { "QueriedKeyword", "QueriedLever" }, false)]
    [InlineData("", new[] { "QueriedKeyword", "QueriedLever", "QueriedNpc" }, true)]
    public async Task ARecordSearch_NamingSeveralTypesOrNone_ListsTheRecordsOfEachOfThem(
        string types, string[] expectedAmong, bool listsTheNpc)
    {
        var page = await loaded.Client.GetFromJsonAsync<JsonElement>($"/records?plugin={UserPlugin}&origin={UserMod}&limit=50&{types}");

        var listed = EditorIds(page.GetProperty("items")).Order().ToList();
        Assert.All(expectedAmong, id => Assert.Contains(id, listed));
        Assert.Equal(listsTheNpc, listed.Contains("QueriedNpc"));
    }

    [Fact]
    public async Task TheRecordTypesOfARecordThePluginDoesNotHold_AreAnsweredWithNothingFound()
    {
        var response = await loaded.Client.GetAsync($"/plugins/{UserPlugin}/records/000FFF%3ANowhere.esp/child-record-types?origin={UserMod}");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }
}

[Collection(LoadedApiCollection.Name)]
public sealed class CreatableRecordTypesApiTests(LoadedApiFixture<TestPluginFixture> loaded)
{
    [Fact]
    public async Task GetCreatableRecordTypes_Is200_NamingANonPlayerCharacterAmongThem()
    {
        var response = await loaded.Client.GetAsync(new Uri("/record-types/creatable", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains(
            ("npc_", "Non-Player Character"),
            (await response.Body()).EnumerateArray().Select(t => (t.GetProperty("type").GetString(), t.GetProperty("displayName").GetString())));
    }
}
