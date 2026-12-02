using System.Net;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;

namespace MEditService.Http.Tests;

[Collection(LoadedApiCollection.Name)]
public sealed class NotificationsApiTests(LoadedApiFixture<TestPluginFixture> loaded)
{
    private HttpClient Client => loaded.Client;

    [Fact]
    public async Task StreamNotifications_Is200AsAnEventStream()
    {
        var response = await Client.GetAsync(new Uri("/notifications/stream", UriKind.Relative), HttpCompletionOption.ResponseHeadersRead);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/event-stream", response.Content.Headers.ContentType?.MediaType);
    }
}
