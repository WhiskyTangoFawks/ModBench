using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests;

public sealed class OwnWriteWindowTests : IDisposable
{
    private const string Plugin = "Window.esp";

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("own-write-window")
        .WithPlugin(Plugin, mod => mod.TextureSets.AddNew("Namer").Diffuse = @"Decals\Stain_d.dds", origin: "WindowMod")
        .BuildScattered()
        .CompiledPlugin();

    private readonly CountingTreeSource _source = new(TestAdapters.Source());
    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;

    public OwnWriteWindowTests()
    {
        _index = Indexes.Open(_holder, source: _source);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private LoadOrderEntry Entry => _fixture.Plugins.Single();

    [Fact]
    public async Task AReadWhileAnOwnDeletionLands_SeesItWholeOrNotAtAll()
    {
        var namer = Assert.Single(Assert.Single(_index.Queries.GetFilePaths(Entry.Key).Value()).Paths);
        var held = _index.DocumentOf(namer.FormKey, Entry.Key);
        var made = SourceMods.RepositoryOf(Entry).ChangesToRemove(Entry.Key, new RecordIdentity(held.FormKey, held.RecordType, held.EditorId))
            .Value().Under(SourceMods.RepositoryOf(Entry).SourceFolder);
        using var reached = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        _source.BeforeEachNamedRead = () =>
        {
            reached.Set();
            release.Wait();
        };

        EditSaving.Save([], made.Deletions, []);
        var hand = _index.Queries.Hold([new HandedPlugin(Entry.Key, made.Deletions, [])], CancellationToken.None);
        reached.Wait();
        var during = Assert.Single(_index.Queries.GetFilePaths(Entry.Key).Value());
        release.Set();
        await hand;

        Assert.Null(during.Failure);
    }
}
