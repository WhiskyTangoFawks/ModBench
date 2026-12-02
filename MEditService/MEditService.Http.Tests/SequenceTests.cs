using System.Net;
using System.Net.Http.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;

namespace MEditService.Http.Tests;

[Collection(LoadedApiCollection.Name)]
public sealed partial class SuccessStatusApiTests(LoadedApiFixture<TestPluginFixture> loaded)
{
    private HttpClient Client => loaded.Client;

    [Fact]
    public async Task GetSequence_Is200WithTheSequence()
    {
        var response = await Client.GetAsync(new Uri("/load-order/sequence", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(await response.Content.ReadFromJsonAsync<long>() > 0);
    }

    [Fact]
    public async Task AwaitSequence_Is200AnsweringWhetherTheSequenceWasReached()
    {
        var response = await Client.GetAsync(new Uri("/load-order/sequence/await?atLeast=1&timeoutMs=1000", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True((await response.Body()).GetProperty("reached").GetBoolean());
    }
}
