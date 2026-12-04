using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.Http.Tests;

public sealed class OwnWritesApiTests : HostedTests
{
    private const string Plugin = "Burst.esp";
    private const string Origin = "BurstMod";
    private static readonly string[] Names = ["One", "Two", "Three", "Four", "Five"];

    private async Task<IReadOnlyList<string>> Loaded()
    {
        var fx = Owned(new PluginFixtureBuilder("api-own-writes")
            .WithPlugin(Plugin, mod =>
            {
                foreach (var name in Names) mod.TextureSets.AddNew(name).Diffuse = $@"Decals\{name}_d.dds";
            }, origin: Origin)
            .BuildScattered());
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        (await Client.VersionInGit(Origin)).EnsureSuccessStatusCode();
        await Client.NextCheck(fx);
        await Client.PluginReportsCompiledPlugin(Plugin);
        return [.. (await FilePaths()).GetProperty("paths").EnumerateArray().Select(path => path.GetProperty("formKey").GetString().Require())];
    }

    private async Task<JsonElement> FilePaths() =>
        Assert.Single((await Client.Asked($"/plugins/file-paths?plugin={Plugin}&origin={Origin}")).EnumerateArray());

    private async Task<string?> FailureReadWhileDeletedAsModbenchDeletes(string formKey)
    {
        var answered = await Client.PostAsJsonAsync("/records/delete-changes", new
        {
            records = new[] { new { formKey, plugin = new { name = Plugin, origin = Origin } } },
        });
        answered.EnsureSuccessStatusCode();
        List<string> deletions = [.. (await answered.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("applied")[0].GetProperty("deletions")
            .EnumerateArray().Select(path => path.GetString().Require())];
        var begun = await Client.PostAsJsonAsync("/own-writes", new { paths = deletions });
        begun.EnsureSuccessStatusCode();
        var id = (await begun.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString();
        EditSaving.Save([], deletions, []);
        var failure = (await FilePaths()).GetProperty("failure").GetString();
        Assert.Equal(HttpStatusCode.NoContent, (await Client.DeleteAsync($"/own-writes/{id}")).StatusCode);
        return failure;
    }

    [Fact]
    public async Task ABurstOfDeletes_ToldBeforeTheyTouchTheDisk_NeverReadsAFileGone()
    {
        var formKeys = await Loaded();

        List<string?> failures = [];
        foreach (var formKey in formKeys) failures.Add(await FailureReadWhileDeletedAsModbenchDeletes(formKey));

        Assert.Equal((Names.Length, "", 0), (failures.Count, string.Concat(failures), (await FilePaths()).GetProperty("paths").GetArrayLength()));
    }

    [Fact]
    public async Task EndingAWriteNoneBegan_IsNotFound() =>
        Assert.Equal(HttpStatusCode.NotFound, (await Client.DeleteAsync($"/own-writes/{Guid.NewGuid()}")).StatusCode);
}
