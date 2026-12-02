using System.Net;

namespace MEditService.Http.Tests;

public sealed partial class SuccessStatusApiTests
{
    [Fact]
    public async Task StreamNotifications_Is200AsAnEventStream()
    {
        var response = await Client.GetAsync(new Uri("/notifications/stream", UriKind.Relative), HttpCompletionOption.ResponseHeadersRead);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/event-stream", response.Content.Headers.ContentType?.MediaType);
    }
}
