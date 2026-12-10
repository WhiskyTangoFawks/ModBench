using System.Net;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.ModFolderAdapter;
using MEditService.TestSupport;

namespace MEditService.Http.Tests;

[Collection(LoadedApiCollection.Name)]
public sealed class ArchiveContentsApiTests(LoadedApiFixture<TestPluginFixture> loaded) : IDisposable
{
    private readonly ScratchDirectory _root = new("api-archive-contents-");

    public void Dispose() => _root.Dispose();

    [Fact]
    public async Task AnArchive_IsAnsweredWithTheFilesItHolds_AndTheSizeOfEach()
    {
        Assert.Null(new ArchivePacker(new ModFolderRepository()).Pack(TestMarks.Unheld,
            _root, "Mod - Main.ba2", [new ArchiveFile("scripts/a.pex", () => new MemoryStream([1]))], new Ba2Variant(1, Ba2Contents.General, Compressed: false)));
        var archive = Path.Combine(_root, "Mod - Main.ba2");

        var response = await loaded.Client.PostJson("/archives/contents", $$"""{"gameRelease": "Fallout4", "archives": [{{System.Text.Json.JsonSerializer.Serialize(archive)}}]}""");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var contents = Assert.Single((await response.Body()).EnumerateArray());
        Assert.Equal(archive, contents.GetProperty("archive").GetString());
        var file = Assert.Single(contents.GetProperty("files").EnumerateArray());
        Assert.Equal(("scripts/a.pex", 1L), (file.GetProperty("path").GetString(), file.GetProperty("size").GetInt64()));
    }

    [Fact]
    public async Task AFileOfAnArchive_IsAnsweredWithItsBytes_AndAMissingOneIs404()
    {
        Assert.Null(new ArchivePacker(new ModFolderRepository()).Pack(TestMarks.Unheld,
            _root, "Mod - Main.ba2", [new ArchiveFile("scripts/a.pex", () => new MemoryStream([7, 8]))], new Ba2Variant(1, Ba2Contents.General, Compressed: false)));
        var archive = System.Text.Json.JsonSerializer.Serialize(Path.Combine(_root, "Mod - Main.ba2"));

        var found = await loaded.Client.PostJson("/archives/file", $$"""{"gameRelease": "Fallout4", "archive": {{archive}}, "file": "scripts/a.pex"}""");
        var missing = await loaded.Client.PostJson("/archives/file", $$"""{"gameRelease": "Fallout4", "archive": {{archive}}, "file": "scripts/b.pex"}""");

        Assert.Equal(HttpStatusCode.OK, found.StatusCode);
        Assert.Equal<byte[]>([7, 8], await found.Content.ReadAsByteArrayAsync());
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
    }
}

[Collection(LoadedApiCollection.Name)]
public sealed class ArchiveCopiesApiTests(LoadedApiFixture<TestPluginFixture> loaded) : IDisposable
{
    private readonly ScratchDirectory _root = new("api-archive-copies-");

    public void Dispose() => _root.Dispose();

    private const string TheExtensionsDigestOfScript = "Zm84p1xofs8=";

    [Fact]
    public async Task TheCopiesOfAnArchive_AreAnsweredWithTheSizeAndHashOfEach()
    {
        Assert.Null(new ArchivePacker(new ModFolderRepository()).Pack(TestMarks.Unheld,
            _root, "Mod - Main.ba2", [new ArchiveFile("scripts/a.pex", () => new MemoryStream("script"u8.ToArray()))], new Ba2Variant(1, Ba2Contents.General, Compressed: false)));
        var archive = JsonSerializer.Serialize(Path.Combine(_root, "Mod - Main.ba2"));

        var response = await loaded.Client.PostJson("/archives/copies", $$"""{"gameRelease": "Fallout4", "archive": {{archive}}, "files": ["scripts/a.pex"], "hashed": true}""");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var copy = Assert.Single((await response.Body()).EnumerateArray());
        Assert.Equal(("scripts/a.pex", 6L, TheExtensionsDigestOfScript), (copy.GetProperty("file").GetString(), copy.GetProperty("size").GetInt64(), copy.GetProperty("hash").GetString()));
    }

    [Fact]
    public async Task AnArchiveThatCannotBeRead_Is400()
    {
        var archive = Path.Combine(_root, "Mod - Main.ba2");
        await File.WriteAllTextAsync(archive, "BTDX but nothing after it");

        var response = await loaded.Client.PostJson("/archives/copies", $$"""{"gameRelease": "Fallout4", "archive": {{JsonSerializer.Serialize(archive)}}, "files": ["a.nif"]}""");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
