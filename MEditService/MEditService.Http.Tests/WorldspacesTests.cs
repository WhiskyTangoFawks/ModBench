using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using static MEditService.Http.Tests.TestSupport.QueriedPluginsFixture;

namespace MEditService.Http.Tests;

[Collection(QueriedApiCollection.Name)]
public sealed class WorldspacesApiTests(LoadedApiFixture<QueriedPluginsFixture> loaded)
{
    [Fact]
    public async Task AWorldspaceAndItsCells_CarryTheirNames()
    {
        var worldspaces = await loaded.Client.GetFromJsonAsync<JsonElement>($"/plugins/{UserPlugin}/worldspaces?origin={UserMod}");
        var interiors = await loaded.Client.GetFromJsonAsync<JsonElement>($"/plugins/{UserPlugin}/interior-cells?origin={UserMod}");

        var worldFk = Uri.EscapeDataString(worldspaces[0].GetProperty("formKey").GetString().Require());
        var blocks = await loaded.Client.GetFromJsonAsync<JsonElement>($"/plugins/{UserPlugin}/worldspaces/{worldFk}/blocks?origin={UserMod}");

        Assert.Equal("Queried World", worldspaces[0].GetProperty("fullName").GetString());
        Assert.Equal(
            "Queried Clearing",
            blocks.GetProperty("blocks")[0].GetProperty("subBlocks")[0].GetProperty("cells")[0].GetProperty("fullName").GetString());
        Assert.Equal("Queried Room", interiors[0].GetProperty("subBlocks")[0].GetProperty("cells")[0].GetProperty("fullName").GetString());
    }

    [Fact]
    public async Task ACellsChildRecordTypes_AreAnsweredWithEachTypesName()
    {
        Assert.Equal(["Landscape", "Navmesh", .. PlacedRecordTables.DisplayNames], await ChildRecordTypeNames(await ExteriorCell()));
    }

    [Fact]
    public async Task OfManyCopies_EachThatCanHoldAChild_IsAnswered()
    {
        var exterior = await ExteriorCell();
        var npc = (await loaded.Client.GetFromJsonAsync<JsonElement>($"/records?plugin={UserPlugin}&origin={UserMod}&type=npc_"))
            .GetProperty("items")[0].GetProperty("formKey").GetString().Require();

        var response = await loaded.Client.PostAsJsonAsync("/records/containers", new { copies = new[] { CopyIn(exterior), CopyIn(npc) } });

        var container = Assert.Single((await Wire.Answer(response)).EnumerateArray());
        Assert.Equal(exterior, container.GetProperty("formKey").GetString());
        Assert.Equal(UserMod, container.GetProperty("plugin").GetProperty("origin").GetString());
    }

    private static object CopyIn(string formKey) => new { formKey, plugin = new { name = UserPlugin, origin = UserMod } };

    private async Task<string> ExteriorCell()
    {
        var worldspaces = await loaded.Client.GetFromJsonAsync<JsonElement>($"/plugins/{UserPlugin}/worldspaces?origin={UserMod}");
        var worldFk = Uri.EscapeDataString(worldspaces[0].GetProperty("formKey").GetString().Require());
        var blocks = await loaded.Client.GetFromJsonAsync<JsonElement>($"/plugins/{UserPlugin}/worldspaces/{worldFk}/blocks?origin={UserMod}");
        return blocks.GetProperty("blocks")[0].GetProperty("subBlocks")[0].GetProperty("cells")[0].GetProperty("formKey").GetString().Require();
    }

    private async Task<IEnumerable<string?>> ChildRecordTypeNames(string formKey)
    {
        var types = await loaded.Client.GetFromJsonAsync<JsonElement>(
            $"/plugins/{UserPlugin}/records/{Uri.EscapeDataString(formKey)}/child-record-types?origin={UserMod}");
        return types.EnumerateArray().Select(t => t.GetProperty("displayName").GetString());
    }
}
