using System.Net;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;

namespace MEditService.Http.Tests;

[Collection(LoadedApiCollection.Name)]
public sealed class HealthApiTests(LoadedApiFixture<TestPluginFixture> loaded)
{
    private HttpClient Client => loaded.Client;

    [Fact]
    public async Task Health_Is200Ok()
    {
        var response = await Client.GetAsync(new Uri("/health", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("ok", (await response.Body()).GetProperty("status").GetString());
    }
}
