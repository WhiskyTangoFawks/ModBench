using System.Net;
using MEditService.Http.Tests.TestSupport;

namespace MEditService.Http.Tests;

public sealed partial class SuccessStatusApiTests
{
    [Fact]
    public async Task Health_Is200Ok()
    {
        var response = await Client.GetAsync(new Uri("/health", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("ok", (await response.Body()).GetProperty("status").GetString());
    }
}
