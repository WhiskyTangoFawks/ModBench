using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Tests;

public sealed class OwnWriteWindowTests : IDisposable
{
    private const string Plugin = "Window.esp";
    private const string Beside = "Beside.esp";
    private const string Namer = "Textures/Decals/Stain_d.dds";
    private const string Neighbour = "Textures/Decals/Neighbour_d.dds";
    private const string Written = "Textures/Decals/Written_d.dds";
    private const string Absent = "000ABC:Window.esp";

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("own-write-window")
        .WithPlugin(Plugin, mod =>
        {
            mod.TextureSets.AddNew("Namer").Diffuse = @"Decals\Stain_d.dds";
            mod.TextureSets.AddNew("Neighbour").Diffuse = @"Decals\Neighbour_d.dds";
            mod.Npcs.AddNew("Stray").Race.SetTo(FormKey.Factory(Absent));
        }, origin: "WindowMod")
        .WithPlugin(Beside, mod => mod.TextureSets.AddNew("Beside").Diffuse = @"Decals\Beside_d.dds", origin: "BesideMod")
        .BuildScattered()
        .CompiledPlugin();

    private readonly CountingTreeSource _source = new(TestAdapters.Source());
    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;
    private readonly ManualResetEventSlim _reached = new();
    private readonly ManualResetEventSlim _release = new();

    public OwnWriteWindowTests()
    {
        _index = Indexes.Open(_holder, source: _source);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _release.Set();
        _index.Dispose();
        _fixture.Dispose();
        _reached.Dispose();
        _release.Dispose();
    }

    private LoadOrderEntry Entry => _fixture.Plugins.Single(plugin => plugin.Name == Plugin);

    private PluginFilePaths FilePaths => Assert.Single(_index.Queries.GetFilePaths(Entry.Key).Value());

    private (string? Failure, string Paths) Read => (FilePaths.Failure, string.Join(" ", FilePaths.Paths.Select(path => path.DataPath).Order()));

    private RecordDetail Named(string dataPath) => _index.DocumentOf(Assert.Single(FilePaths.Paths, path => path.DataPath == dataPath).FormKey, Entry.Key);

    private string NamersFile => Entry.SourceFileOf(Named(Namer));

    private string NamerWritten => File.ReadAllText(NamersFile).Replace("Stain_d", "Written_d", StringComparison.Ordinal);

    private IReadOnlyList<string> DeletionOf(params RecordDetail[] records) =>
    [
        .. records.SelectMany(held => SourceMods.RepositoryOf(Entry)
            .ChangesToRemove(Entry.Key, new RecordIdentity(held.FormKey, held.RecordType, held.EditorId))
            .Value().Under(SourceMods.RepositoryOf(Entry).SourceFolder).Deletions),
    ];

    private PluginProblems Problems => Assert.Single(_index.Queries.GetProblems(Entry.Key).Value());

    private RecordDetail Stray => _index.DocumentOf(Assert.Single(Problems.Problems).FormKey.Require(), Entry.Key);

    private static readonly Dictionary<string, Func<OwnWriteWindowTests, string?>> WhatIsWrong = new()
    {
        ["file paths"] = tests => tests.FilePaths.Failure,
        ["problems"] = tests => tests.Problems.Failure,
        ["placed references"] = tests => string.Concat(tests._index.Queries.GetPlacedReferences(Absent).Value().LeftOut),
        ["placed file references"] = tests => string.Concat(tests._index.Queries.GetPlacedFileReferences(Namer).Value().LeftOut),
    };

    public static TheoryData<string> Reads => [.. WhatIsWrong.Keys];

    private IDisposable Writing(bool named = true) => _index.Queries.Writing(named ? [Entry.Key] : null);

    private Task<string?> Hand(IReadOnlyList<string> files) => _index.Queries.Hold([new HandedPlugin(Entry.Key, files, [])], CancellationToken.None);

    private Task<string?> CheckOfTheDisk() => _index.Queries.Hold(null, CancellationToken.None);

    private LoadOrderEntry BesideEntry => _fixture.Plugins.Single(plugin => plugin.Name == Beside);

    private string BesidesFile =>
        BesideEntry.SourceFileOf(_index.DocumentOf(Assert.Single(Assert.Single(_index.Queries.GetFilePaths(BesideEntry.Key).Value()).Paths).FormKey, BesideEntry.Key));

    private Task<string?> HandBeside(string file) => _index.Queries.Hold([new HandedPlugin(BesideEntry.Key, [file], [])], CancellationToken.None);

    private Task<string?> ReadBackBeside() =>
        _index.Queries.Hold([HandedPlugin.ReadBackSource(_fixture.Plugins.Single(plugin => plugin.Name == Beside).Key)], CancellationToken.None);

    private void ParkNamedReads() =>
        _source.BeforeEachNamedRead = () =>
        {
            _reached.Set();
            _release.Wait();
        };

    [Theory]
    [MemberData(nameof(Reads))]
    public void AReadAfterAnOwnDeletionTouchesTheDisk_BeforeItsHand_SeesItWhole(string read)
    {
        var deletions = DeletionOf(Named(Namer), Stray);
        using var writing = Writing();
        EditSaving.Save([], deletions, []);

        Assert.Empty(WhatIsWrong[read](this) ?? "");
    }

    [Fact]
    public async Task AReadWhileAnOwnDeletionLands_SeesItWholeOrNotAtAll()
    {
        var deletions = DeletionOf(Named(Namer));
        ParkNamedReads();

        EditSaving.Save([], deletions, []);
        var hand = Hand(deletions);
        _reached.Wait();
        var during = FilePaths;
        _release.Set();
        await hand;

        Assert.Null(during.Failure);
    }

    [Fact]
    public async Task AReadWhileAWriteNamingNoPluginIsHanded_SeesItWholeOrNotAtAll()
    {
        var deletions = DeletionOf(Named(Namer));
        _source.AfterNextStampsOf(Entry.Key, () =>
        {
            _reached.Set();
            _release.Wait();
        });

        var writing = Writing(named: false);
        EditSaving.Save([], deletions, []);
        var hand = CheckOfTheDisk();
        writing.Dispose();
        _reached.Wait();
        var during = FilePaths;
        _release.Set();
        await hand;

        Assert.Null(during.Failure);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ACheckOfTheDisk_PassesByAPluginAnOwnWriteIsOnItsWayTo_NamedOrNot(bool named)
    {
        var (file, written) = (NamersFile, NamerWritten);
        Task<string?> hand;
        using (Writing(named))
        {
            File.WriteAllText(file, written[..(written.Length / 2)]);
            await CheckOfTheDisk();
            Assert.Equal((null, $"{Neighbour} {Namer}"), Read);
            File.WriteAllText(file, written);
            hand = Hand([file]);
        }
        await hand;

        Assert.Equal((null, $"{Neighbour} {Written}"), Read);
    }

    [Fact]
    public async Task AnotherProgramsWriteToAPluginACheckPassedBy_IsReadOnceTheOwnWriteIsOnDisk()
    {
        var (file, written) = (NamersFile, NamerWritten);
        Task<string?> hand;
        using (Writing())
        {
            File.WriteAllText(file, written);
            Entry.HandEdit(Named(Neighbour), "Neighbour_d", "Outside_d");
            await CheckOfTheDisk();
            hand = Hand([file]);
        }
        await hand;

        Assert.Equal((null, $"Textures/Decals/Outside_d.dds {Written}"), Read);
    }

    [Fact]
    public async Task AChangeNamedOfAPluginAnOwnWriteIsOnItsWayTo_IsReadOnceTheWriteIsOnDisk()
    {
        var (file, written) = (NamersFile, NamerWritten);
        Task<string?> named;
        using (Writing())
        {
            File.WriteAllText(file, written[..(written.Length / 2)]);
            named = Hand([file]);
            await ReadBackBeside();
            Assert.False(named.IsCompleted);
            File.WriteAllText(file, written);
        }

        Assert.Equal((null, null, $"{Neighbour} {Written}"), (await named, Read.Failure, Read.Paths));
    }

    [Fact]
    public void PlacedReferencesAfterAnOwnEditTakesTheReferenceAway_BeforeItsHand_SeeItWhole()
    {
        var file = Entry.SourceFileOf(Stray);
        using var writing = Writing();
        File.WriteAllText(file, File.ReadAllText(file).Replace(Absent, "000ABD:Window.esp", StringComparison.Ordinal));

        Assert.Empty(_index.Queries.GetPlacedReferences(Absent).Value().LeftOut);
    }

    [Fact]
    public async Task ANamedReadAnOwnWriteBeganDuring_CommitsNoneOfIt_AndIsReadAgainOnceTheWriteIsOnDisk()
    {
        var (namer, neighbour) = (NamersFile, Entry.SourceFileOf(Named(Neighbour)));
        var namerWritten = NamerWritten;
        var neighbourWritten = File.ReadAllText(neighbour).Replace("Neighbour_d", "Beside_d", StringComparison.Ordinal);
        var besideFile = BesidesFile;
        ParkNamedReads();
        var named = Hand([namer, neighbour]);
        _reached.Wait();
        var wholeReads = _source.WholeTreeReads;
        using (Writing())
        {
            File.WriteAllText(namer, namerWritten);
            _release.Set();
            await HandBeside(besideFile);
            Assert.Equal((false, (string?)null, $"{Neighbour} {Namer}"), (named.IsCompleted, Read.Failure, Read.Paths));
            File.WriteAllText(neighbour, neighbourWritten);
        }

        Assert.Equal(((string?)null, $"Textures/Decals/Beside_d.dds {Written}", wholeReads), (await named, Read.Paths, _source.WholeTreeReads));
    }

    [Fact]
    public async Task ACheckAnOwnWriteBeganDuring_CommitsNoneOfIt_AndReadsThePluginWholeOnceTheWriteIsOnDisk()
    {
        var (namer, namerWritten) = (NamersFile, NamerWritten);
        Entry.HandEdit(Named(Neighbour), "Neighbour_d", "Outside_d");
        IDisposable? writing = null;
        _source.AfterNextStampsOf(Entry.Key, () =>
        {
            writing = Writing();
            File.WriteAllText(namer, namerWritten);
        });

        await CheckOfTheDisk();

        Assert.Equal((null, $"{Neighbour} {Namer}"), Read);
        var hand = Hand([namer]);
        writing.Require().Dispose();
        await hand;
        Assert.Equal((null, $"Textures/Decals/Outside_d.dds {Written}"), Read);
    }

    [Fact]
    public async Task ACheckAnOwnWriteBeganDuring_AfterItsRowsLanded_LearnsTheirWorkingTreeStatesOnceTheWriteIsOnDisk()
    {
        var namer = NamersFile;
        Entry.HandEdit(Named(Neighbour), "Neighbour_d", "Outside_d");
        IDisposable? writing = null;
        _source.BeforeNextGitStatus = () =>
        {
            writing = Writing();
            File.WriteAllText(namer, File.ReadAllText(namer));
        };

        await CheckOfTheDisk();
        var hand = Hand([namer]);
        writing.Require().Dispose();
        await hand;

        Assert.Equal([WorkingTreeState.Modified], _index.Queries.GetWorkingTreeStatesBeneath(Entry.Key).Value().Plugin);
    }

    [Fact]
    public async Task AReconcileThatMeetsAnOwnWriteOnItsWay_PassesThePluginBy_AndReadsItOnceTheWriteIsOnDisk()
    {
        var (file, written) = (NamersFile, NamerWritten);
        var beside = _fixture.Plugins.Single(plugin => plugin.Name == Beside);
        _index.Reconcile(_holder, _fixture.DataFolder, [beside], GameRelease.Fallout4, _fixture.InstanceRoot);
        Task<string?> hand;
        using (Writing())
        {
            File.WriteAllText(file, written[..(written.Length / 2)]);
            _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
            Assert.Equal((0, false), (_index.Status.Failures.Count, _index.Status.IndexedPlugins.Contains(Entry.Key, PluginAddress.Comparer)));
            File.WriteAllText(file, written);
            hand = Hand([file]);
        }
        await hand;

        Waits.Reached(() => _index.Status.IndexedPlugins.Contains(Entry.Key, PluginAddress.Comparer), "the plugin read once the write is on disk");
        Assert.Equal((null, $"{Neighbour} {Written}"), Read);
    }

    [Fact]
    public async Task AReconcileReadAnOwnWriteBeganDuring_CommitsNoneOfIt_AndReadsThePluginOnceTheWriteIsOnDisk()
    {
        var (file, written) = (NamersFile, NamerWritten);
        _index.Reconcile(_holder, _fixture.DataFolder, [_fixture.Plugins.Single(plugin => plugin.Name == Beside)], GameRelease.Fallout4, _fixture.InstanceRoot);
        File.WriteAllText(file, File.ReadAllText(file).Replace("Stain_d", "Outside_d", StringComparison.Ordinal));
        IDisposable? writing = null;
        _source.AfterNextStampsOf(Entry.Key, () =>
        {
            writing = Writing();
            File.WriteAllText(file, written[..(written.Length / 2)]);
        });

        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

        Assert.Equal((0, false), (_index.Status.Failures.Count, _index.Status.IndexedPlugins.Contains(Entry.Key, PluginAddress.Comparer)));
        File.WriteAllText(file, written);
        var hand = Hand([file]);
        writing.Require().Dispose();
        await hand;
        Waits.Reached(() => _index.Status.IndexedPlugins.Contains(Entry.Key, PluginAddress.Comparer), "the plugin read once the write is on disk");
        Assert.Equal((null, $"{Neighbour} {Written}"), Read);
    }

    [Fact]
    public void APlacedReferenceWhoseFileAnOwnDeletionTakesAsItIsRead_IsReadAsGone()
    {
        var deletions = DeletionOf(Named(Namer));
        using var writing = Writing();
        _source.AfterEachLocate = () => EditSaving.Save([], deletions, []);

        Assert.Empty(_index.Queries.GetPlacedFileReferences(Namer).Value().LeftOut);
    }
}
