using System.Diagnostics;
using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests;

public sealed class IndexFileLocationTests
{
    [Fact]
    public void TheIndexFile_LivesInTheInstanceRoot_BesideTheModManagersContent_AndTheSameInstanceSpeltDifferentlyFindsIt()
    {
        using var fixture = new PluginFixtureBuilder("index-file").WithPlugin("A.esp").Build();
        var instance = Directory.CreateDirectory(Path.Combine(fixture.InstanceRoot, "instance")).FullName;
        Directory.CreateDirectory(Path.Combine(instance, "mods"));
        var spelledOtherwise = Path.Combine(instance, "mods", "..") + Path.DirectorySeparatorChar;
        using (Indexes.Reconciled(fixture, instance)) { }

        using var opens = new GatedPluginAdapter();
        using var warm = Indexes.Reconciled(fixture, spelledOtherwise, opens);

        Assert.Equal(0, opens.OpenedTotal);
        Assert.Equal(Path.Combine(instance, "modbench", "index.duckdb"), IndexFiles.In(instance));
    }
}

public sealed partial class PersistentIndexTests : IDisposable
{
    private readonly ScratchDirectory _root = new("medit-index-");
    private readonly string _dataFolder;
    private readonly string _instanceRoot;

    public PersistentIndexTests()
    {
        _dataFolder = Directory.CreateDirectory(Path.Combine(_root.Path, "Data")).FullName;
        _instanceRoot = Directory.CreateDirectory(Path.Combine(_root.Path, "instance")).FullName;
    }

    public void Dispose() => _root.Dispose();

    private LoadOrderEntry WriteARealPluginHoldingOneNpcIntoItsOwnModFolder(string name, string editorId, int line)
    {
        var origin = Path.GetFileNameWithoutExtension(name) + "Mod";
        var folder = Directory.CreateDirectory(Path.Combine(_instanceRoot, "mods", origin)).FullName;
        var path = Path.Combine(folder, name);
        var mod = new Fallout4Mod(ModKey.FromFileName(name), Fallout4Release.Fallout4);
        mod.Npcs.AddNew(editorId);
        mod.WriteToBinary(path);
        return new LoadOrderEntry(name, path, origin, line, Enabled: true, Winning: true);
    }

    private sealed class Launch : IDisposable
    {
        public Launch(string dataFolder, string instanceRoot, IReadOnlyList<LoadOrderEntry> plugins)
        {
            var holder = new LoadOrderHolder();
            Opens = new GatedPluginAdapter();
            Index = Indexes.Open(holder, Opens);
            Index.Reconcile(holder, dataFolder, plugins, GameRelease.Fallout4, instanceRoot);
        }

        public OpenedIndex Index { get; }
        public GatedPluginAdapter Opens { get; }

        public void Dispose()
        {
            Index.Dispose();
            Opens.Dispose();
        }
    }

    private Launch Launched(IReadOnlyList<LoadOrderEntry> plugins) => new(_dataFolder, _instanceRoot, plugins);

    [Fact]
    public void AnInstanceMovedToANewPath_KeepsItsModPluginsIndexed()
    {
        var alpha = WriteARealPluginHoldingOneNpcIntoItsOwnModFolder("Alpha.esp", "NpcAlpha", 0);
        using (Launched([alpha])) { }
        var moved = Path.Combine(_root.Path, "moved");
        Directory.Move(_instanceRoot, moved);
        var movedAlpha = alpha with { Path = alpha.Path.Replace(_instanceRoot, moved, StringComparison.Ordinal) };

        using var second = new Launch(_dataFolder, moved, [movedAlpha]);

        Assert.Equal(0, second.Opens.OpenedTotal);
        Assert.NotEmpty(second.Index.ListedIn(movedAlpha.Key));
    }

    [Fact]
    public void APluginRewrittenWithIdenticalBytes_IsNotDropped()
    {
        var alpha = WriteARealPluginHoldingOneNpcIntoItsOwnModFolder("Alpha.esp", "NpcAlpha", 0);
        using (Launched([alpha])) { }

        var bytes = File.ReadAllBytes(alpha.Path);
        File.Delete(alpha.Path);
        File.WriteAllBytes(alpha.Path, bytes);

        using var second = Launched([alpha]);
        Assert.Equal(0, second.Opens.OpenedTotal);
        Assert.NotEmpty(second.Index.ListedIn(alpha.Key));
    }

    [Fact]
    public void AFileWrittenUnderAnotherVersion_RebuildsFromScratch()
    {
        var alpha = WriteARealPluginHoldingOneNpcIntoItsOwnModFolder("Alpha.esp", "NpcAlpha", 0);
        using (Launched([alpha])) { }

        IndexFiles.Execute(_instanceRoot, "UPDATE mirror.index_version SET value = 'written-by-another-build'");

        using var second = Launched([alpha]);
        Assert.Equal(["Alpha.esp"], second.Opens.Opened);
        Assert.NotEmpty(second.Index.ListedIn(alpha.Key));
    }

    [Fact]
    public void AFileThatCannotBeOpened_RebuildsFromScratch()
    {
        var alpha = WriteARealPluginHoldingOneNpcIntoItsOwnModFolder("Alpha.esp", "NpcAlpha", 0);
        using (Launched([alpha])) { }

        File.WriteAllText(IndexFiles.In(_instanceRoot), "this is not a DuckDB database");

        using var second = Launched([alpha]);
        Assert.Equal(["Alpha.esp"], second.Opens.Opened);
        Assert.NotEmpty(second.Index.ListedIn(alpha.Key));
    }
}

public sealed partial class StoreRebuildTests
{
    [Fact]
    public void WithNoInstanceRoot_NothingIsKeptBetweenIndexes()
    {
        Reconcile(instanceRoot: null);
        Assert.Equal(1, _opens.OpenedTotal);
        _index.Dispose();

        using var next = Indexes.Open(_holder, _opens);
        next.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4);

        Assert.Equal(2, _opens.OpenedTotal);
    }

    [Fact]
    public void AnInstanceRootThatIsNotThere_FailsNamingIt_CreatesNothing_AndReopensOnceItReturns()
    {
        var gone = Path.Combine(_fixture.InstanceRoot, "no-such-instance");

        Reconcile(gone);

        Assert.Equal(LoadOrderState.Failed, _index.Status.State);
        Assert.Contains(gone, _index.Status.Message, StringComparison.Ordinal);
        Assert.False(Directory.Exists(gone));

        Directory.CreateDirectory(gone);
        _index.NextCheckUntil(() => _index.Status.State == LoadOrderState.Ready, "the retried reconcile's ready status");

        Assert.NotEmpty(_index.ListedIn(Key));
    }

    [Fact]
    public void AnIndexThatFailedToOpen_StillAnswersEveryPluginOfTheLoadOrderItHolds_AsPending()
    {
        Reconcile(Path.Combine(_fixture.InstanceRoot, "no-such-instance"));

        var indexing = _index.Queries.GetPluginsIndexing().Value();

        Assert.Equal([("UFO4P.esp", IndexOfPluginState.Pending)], indexing.Select(plugin => (plugin.Name, plugin.State)));
    }

    [Fact, Kind(Kinds.Tool)]
    public void WhileAFatalErrorReopensTheIndexFile_TheStatusAnswersWithoutWaitingForTheRecordFilter()
    {
        using var data = NpcAAndNpcOtherInAespAndNpcBInBespFixture("store-reopen-filter-status");
        var holder = new LoadOrderHolder();
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Open(holder, new AbortingDuckDbsCheckpoint(data.InstanceRoot, "B.esp", nthRead: 2), notifications: notifications);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        index.SetFilter(MatchesNpcA, "npc-a.sql");
        var filtering = Stopwatch.StartNew();
        index.SetFilter(SlowlyMatchesNpcA, "slow.sql");
        var filterTakes = filtering.Elapsed;
        PluginBinaries.Touch(data.Plugins.Single(plugin => plugin.Name == "B.esp").Path);
        var before = notifications.Notifications.Count;

        index.SignalChange();
        var longestRead = Waits.LongestReadUntil(() => index.Status.State, () => notifications.Since(before).Any(n => StatusFailed(n)));

        Assert.True(longestRead < filterTakes / 2, $"The longest status read took {longestRead}; the filter takes {filterTakes}.");
    }
}
