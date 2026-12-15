using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using static MEditService.Http.Tests.TestSupport.QueriedPluginsFixture;

namespace MEditService.Http.Tests;

[Collection(QueriedApiCollection.Name)]
public sealed class RecordCopiesApiTests(LoadedApiFixture<QueriedPluginsFixture> loaded)
{
    [Fact]
    public async Task TheOwnersOfARecordNoPluginHolds_AreNone()
    {
        var owners = await loaded.Client.GetFromJsonAsync<JsonElement>(new Uri("/records/000FFF:Nowhere.esp/owners", UriKind.Relative));

        Assert.Equal(0, owners.GetArrayLength());
    }

    [Fact]
    public async Task ARecordsHolders_AreAnsweredByPluginAndOrigin()
    {
        var npc = await FormKeyOf("npc_");

        var response = await loaded.Client.PostAsJsonAsync("/records/holders", new { formKeys = new[] { npc } });

        var record = Assert.Single((await Wire.Answer(response)).EnumerateArray());
        Assert.Equal(npc, record.GetProperty("formKey").GetString());
        Assert.Equal(
            [(UserPlugin, UserMod), (ChildPlugin, ChildMod)],
            record.GetProperty("holders").EnumerateArray().Select(h => (h.GetProperty("name").GetString(), h.GetProperty("origin").GetString())));
    }

    [Fact]
    public async Task OfManyCopies_EachThatCanHoldAChild_IsAnswered()
    {
        var (world, npc) = (await FormKeyOf("wrld"), await FormKeyOf("npc_"));

        var response = await loaded.Client.PostAsJsonAsync("/records/containers", new { copies = new[] { CopyIn(world), CopyIn(npc) } });

        var container = Assert.Single((await Wire.Answer(response)).EnumerateArray());
        Assert.Equal(world, container.GetProperty("formKey").GetString());
        Assert.Equal(UserMod, container.GetProperty("plugin").GetProperty("origin").GetString());
    }

    [Fact]
    public async Task AComparisonOfARecordNoPluginHolds_IsAnsweredWithNothingFound()
    {
        var response = await loaded.Client.GetAsync(new Uri("/records/000FFF:Nowhere.esp/compare", UriKind.Relative));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    private async Task<string> FormKeyOf(string type) =>
        (await loaded.Client.GetFromJsonAsync<JsonElement>($"/records?plugin={UserPlugin}&origin={UserMod}&type={type}"))
            .GetProperty("items")[0].GetProperty("formKey").GetString().Require();

    private static object CopyIn(string formKey) => new { formKey, plugin = new { name = UserPlugin, origin = UserMod } };

    [Fact]
    public async Task SeveralRecords_AreOneColumnEach_InTheOrderGiven_WithNoConflictState()
    {
        var (keyword, npc) = (await FormKeyOf("kywd"), await FormKeyOf("npc_"));

        var response = await loaded.Client.PostAsJsonAsync("/records/compare", new { copies = new[] { CopyIn(keyword), CopyIn(npc) } });

        var answer = (await Wire.Answer(response)).GetProperty("compare");
        var columns = answer.GetProperty("overrides").EnumerateArray().ToList();
        Assert.Equal([keyword, npc], columns.Select(c => c.GetProperty("formKey").GetString()));
        Assert.All(columns, c => Assert.False(c.TryGetProperty("conflictThis", out var state) && state.ValueKind != JsonValueKind.Null));
    }

    [Fact]
    public async Task ManyRecords_AreAnsweredWithEachCopysState_AndNoFields()
    {
        var (keyword, npc) = (await FormKeyOf("kywd"), await FormKeyOf("npc_"));

        var response = await loaded.Client.PostAsJsonAsync("/records/copy-states", new { formKeys = new[] { keyword, npc } });

        var records = (await Wire.Answer(response)).EnumerateArray().ToList();
        Assert.Equal([keyword, npc], records.Select(r => r.GetProperty("formKey").GetString()));
        var copy = Assert.Single(records[0].GetProperty("copies").EnumerateArray());
        Assert.Equal((UserPlugin, "OnlyOne"), (copy.GetProperty("plugin").GetProperty("name").GetString(), copy.GetProperty("conflictThis").GetString()));
        Assert.Equal(["conflictThis", "plugin"], copy.EnumerateObject().Select(p => p.Name).Order());
    }

    [Fact]
    public async Task ARecordsCopiesInABuild_AreThoseOfItsActivePlugins()
    {
        var npc = await FormKeyOf("npc_");

        var response = await loaded.Client.PostAsJsonAsync(
            "/records/copy-states", new { formKeys = new[] { npc }, active = new[] { new { name = ChildPlugin, origin = ChildMod } } });

        var copy = Assert.Single(Assert.Single((await Wire.Answer(response)).EnumerateArray()).GetProperty("copies").EnumerateArray());
        Assert.Equal(ChildPlugin, copy.GetProperty("plugin").GetProperty("name").GetString());
    }

    [Fact]
    public async Task OneRecordWithAPluginsText_IsThatPluginsColumnReadFromIt()
    {
        var response = await loaded.Client.PostAsJsonAsync(
            $"/records/{Uri.EscapeDataString(await FormKeyOf("kywd"))}/compare",
            new { plugin = new { name = UserPlugin, origin = UserMod }, documentText = "{ not json" });

        var column = (await Wire.Answer(response)).GetProperty("overrides").EnumerateArray().Single();
        Assert.Equal((UserPlugin, UserMod), (column.GetProperty("plugin").GetString(), column.GetProperty("origin").GetString()));
        Assert.False(string.IsNullOrWhiteSpace(column.GetProperty("parseDiagnosis").GetString()));
    }

    [Fact]
    public async Task OneRecordNoPluginIndexes_WithAText_Is404()
    {
        var response = await loaded.Client.PostAsJsonAsync(
            $"/records/{Uri.EscapeDataString("00DEAD:Nowhere.esp")}/compare",
            new { plugin = new { name = UserPlugin, origin = UserMod }, documentText = "{}" });

        await response.AssertIsProblem(HttpStatusCode.NotFound);
    }
}
