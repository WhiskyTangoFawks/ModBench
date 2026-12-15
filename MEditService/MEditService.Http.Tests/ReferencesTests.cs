using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using static MEditService.Http.Tests.TestSupport.QueriedPluginsFixture;

namespace MEditService.Http.Tests;

[Collection(LoadedApiCollection.Name)]
public sealed class ReferenceApiTests(LoadedApiFixture<TestPluginFixture> loaded)
{
    private readonly HttpClient _client = loaded.Client;

    [Theory]
    [InlineData("FFFFFF:Unknown.esp")]
    [InlineData("not-a-formkey")]
    public async Task GetReferences_UnresolvableFormKey_Returns200WithEmptyArray(string rawFormKey)
    {
        var encoded = Uri.EscapeDataString(rawFormKey);

        var resp = await _client.PostAsJsonAsync($"/records/{encoded}/references-in-active-or-compiled-plugins", new { });

        Assert.Equal(HttpStatusCode.OK, resp.StatusCode);
        var results = await resp.Content.ReadFromJsonAsync<JsonElement[]>();
        Assert.NotNull(results);
        Assert.Empty(results);
    }

    [Fact]
    public async Task GetPlacedReferences_UnreferencedFormKey_Returns200PlacingNone()
    {
        var resp = await _client.GetAsync($"/records/{Uri.EscapeDataString("FFFFFF:Unknown.esp")}/placed-references");

        Assert.Equal(HttpStatusCode.OK, resp.StatusCode);
        var placed = await resp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Empty(placed.GetProperty("copies").EnumerateArray());
        Assert.Empty(placed.GetProperty("leftOut").EnumerateArray());
    }
}

[Collection(QueriedApiCollection.Name)]
public sealed class ReferencesInABuildApiTests(LoadedApiFixture<QueriedPluginsFixture> loaded)
{
    public static TheoryData<object[]?, int> BuildsActivePlugins => new()
    {
        { null, 1 },
        { [], 0 },
    };

    [Theory]
    [MemberData(nameof(BuildsActivePlugins))]
    public async Task TheReferencesInABuild_AreOfThePluginsItsActivePluginsHold(object[]? active, int references)
    {
        var lever = (await loaded.Client.GetFromJsonAsync<JsonElement>($"/records?plugin={UserPlugin}&origin={UserMod}&type=acti"))
            .GetProperty("items")[0].GetProperty("formKey").GetString().Require();

        var response = await loaded.Client.PostAsJsonAsync($"/records/{Uri.EscapeDataString(lever)}/references-in-active-or-compiled-plugins", new { active });

        Assert.Equal(references, (await Wire.Answer(response)).GetArrayLength());
    }
}

[Collection(QueriedApiCollection.Name)]
public sealed class ReferencesToANameApiTests(LoadedApiFixture<QueriedPluginsFixture> loaded)
{
    [Fact]
    public async Task TheReferencesToAPluginName_AreEachCopyThatNamesIt()
    {
        var answer = await loaded.Client.GetFromJsonAsync<JsonElement>($"/plugin-names/{UserPlugin}/references");

        Assert.Contains(answer.EnumerateArray(), NamesTheChildsHeader);
    }

    [Fact]
    public async Task ThePlacedReferencesToAPluginName_AreEachCopyThatNamesIt()
    {
        var answer = await loaded.Client.GetFromJsonAsync<JsonElement>($"/plugin-names/{UserPlugin}/placed-references");

        Assert.Contains(answer.GetProperty("copies").EnumerateArray(), NamesTheChildsHeader);
    }

    private static bool NamesTheChildsHeader(JsonElement copy) =>
        copy.GetProperty("formKey").GetString() == $"000000:{ChildPlugin}" && copy.GetProperty("plugin").GetProperty("origin").GetString() == ChildMod;

    [Fact]
    public async Task TheReferencesToAScript_AreEachCopyThatAttachesIt_AtItsFieldPath()
    {
        var answer = await loaded.Client.GetFromJsonAsync<JsonElement>("/script-names/Attached/references");

        Assert.Contains(answer.GetProperty("copies").EnumerateArray(), copy => copy.GetProperty("plugin").GetProperty("origin").GetString() == UserMod
            && copy.GetProperty("fieldPaths").EnumerateArray().Select(path => path.GetString()).SequenceEqual(["VirtualMachineAdapter.Scripts[0].Name"]));
    }

    [Theory]
    [InlineData("/script-names/Attached/placed-references")]
    [InlineData("/file-paths/placed-references?path=Textures/Decals/Stain_d.dds")]
    public async Task ThePlacedReferencesToAScriptOrAFile_AreEachCopyThatNamesItAtItsRanges(string route)
    {
        var answer = await loaded.Client.GetFromJsonAsync<JsonElement>(route);

        Assert.Contains(answer.GetProperty("copies").EnumerateArray(), copy => copy.GetProperty("plugin").GetProperty("origin").GetString() == UserMod
            && copy.GetProperty("ranges").GetArrayLength() == 1);
    }
}
