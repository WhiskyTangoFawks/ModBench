using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using static MEditService.Http.Tests.TestSupport.QueriedPluginsFixture;

namespace MEditService.Http.Tests;

public sealed partial class QueryRecordIndexApiTests(LoadedApiFixture<QueriedPluginsFixture> loaded)
    : IClassFixture<LoadedApiFixture<QueriedPluginsFixture>>
{
    private HttpClient Client => loaded.Client;

    [Fact]
    public async Task TheOwnersOfARecordNoPluginHolds_AreNone()
    {
        var owners = await Client.GetFromJsonAsync<JsonElement>(new Uri("/records/000FFF:Nowhere.esp/owners", UriKind.Relative));

        Assert.Equal(0, owners.GetArrayLength());
    }

    [Fact]
    public async Task AComparisonOfARecordNoPluginHolds_IsAnsweredWithNothingFound()
    {
        var response = await Client.GetAsync(new Uri("/records/000FFF:Nowhere.esp/compare", UriKind.Relative));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    private async Task<string> FormKeyOf(string type) =>
        (await Client.GetFromJsonAsync<JsonElement>($"/records?plugin={UserPlugin}&origin={UserMod}&type={type}"))
            .GetProperty("items")[0].GetProperty("formKey").GetString().Require();

    private static object CopyIn(string formKey) => new { formKey, plugin = new { name = UserPlugin, origin = UserMod } };

    [Fact]
    public async Task SeveralRecords_AreOneColumnEach_InTheOrderGiven_WithNoConflictState()
    {
        var (keyword, npc) = (await FormKeyOf("kywd"), await FormKeyOf("npc_"));

        var response = await Client.PostAsJsonAsync("/records/compare", new { copies = new[] { CopyIn(keyword), CopyIn(npc) } });

        var answer = (await Wire.Answer(response)).GetProperty("compare");
        var columns = answer.GetProperty("overrides").EnumerateArray().ToList();
        Assert.Equal([keyword, npc], columns.Select(c => c.GetProperty("formKey").GetString()));
        Assert.All(columns, c => Assert.False(c.TryGetProperty("conflictThis", out var state) && state.ValueKind != JsonValueKind.Null));
    }

    [Fact]
    public async Task ManyRecords_AreAnsweredWithEachCopysState_AndNoFields()
    {
        var (keyword, npc) = (await FormKeyOf("kywd"), await FormKeyOf("npc_"));

        var response = await Client.PostAsJsonAsync("/records/copy-states", new { formKeys = new[] { keyword, npc } });

        var records = (await Wire.Answer(response)).EnumerateArray().ToList();
        Assert.Equal([keyword, npc], records.Select(r => r.GetProperty("formKey").GetString()));
        var copy = Assert.Single(records[0].GetProperty("copies").EnumerateArray());
        Assert.Equal((UserPlugin, "OnlyOne"), (copy.GetProperty("plugin").GetProperty("name").GetString(), copy.GetProperty("conflictThis").GetString()));
        Assert.Equal(["conflictThis", "plugin"], copy.EnumerateObject().Select(p => p.Name).Order());
    }

    [Fact]
    public async Task OneRecordWithAPluginsText_IsThatPluginsColumnReadFromIt()
    {
        var response = await Client.PostAsJsonAsync(
            $"/records/{Uri.EscapeDataString(await FormKeyOf("kywd"))}/compare",
            new { plugin = new { name = UserPlugin, origin = UserMod }, documentText = "{ not json" });

        var column = (await Wire.Answer(response)).GetProperty("overrides").EnumerateArray().Single();
        Assert.Equal((UserPlugin, UserMod), (column.GetProperty("plugin").GetString(), column.GetProperty("origin").GetString()));
        Assert.False(string.IsNullOrWhiteSpace(column.GetProperty("parseDiagnosis").GetString()));
    }

    [Fact]
    public async Task OneRecordNoPluginIndexes_WithAText_Is404()
    {
        var response = await Client.PostAsJsonAsync(
            $"/records/{Uri.EscapeDataString("00DEAD:Nowhere.esp")}/compare",
            new { plugin = new { name = UserPlugin, origin = UserMod }, documentText = "{}" });

        await response.AssertIsProblem(HttpStatusCode.NotFound);
    }
}
