using System.Collections.Concurrent;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;
using Skyrim = Mutagen.Bethesda.Skyrim;

namespace MEditService.RecordIndex.Tests;

public sealed class AnotherFilesFailedReadTests : IDisposable
{
    private readonly ScratchDirectory _scratch = new("medit-another-files-failed-read-");
    private readonly LoadOrderHolder _holder = new();

    public void Dispose() => _scratch.Dispose();

    private static bool Failed(OpenedIndex index, ModKey plugin) => index.Status.Failures.Any(f => f.Name == plugin.FileName.String);

    [Fact]
    public void APluginWhoseMasterAnotherProcessHeld_IsReadAgainOnceTheMasterIsFree()
    {
        var loadOrder = LightMasterAndChild.LoadOrderIn(_scratch.Path);
        using var index = Indexes.Open(_holder);
        using (File.Open(Path.Combine(_scratch.Path, LightMasterAndChild.Master.FileName), FileMode.Open, FileAccess.Read, FileShare.None))
        {
            index.Receive(_holder, loadOrder);
            Assert.True(Failed(index, LightMasterAndChild.Child));
        }

        index.NextCheckUntil(() => !Failed(index, LightMasterAndChild.Child), "the plugin read again");
    }

    [Fact]
    public void APluginWhoseMasterTheLoadOrderDidNotHold_IsReadAgainOnceItDoes()
    {
        var (masterPath, childPath) = LightMasterAndChild.Write(_scratch.Path);
        var master = new LoadOrderEntry(LightMasterAndChild.Master.FileName, masterPath, PluginOrigin.DataDirectory, 0, Enabled: true, Winning: true);
        var child = new LoadOrderEntry(LightMasterAndChild.Child.FileName, childPath, PluginOrigin.DataDirectory, 1, Enabled: true, Winning: true);
        using var index = Indexes.Open(_holder);
        index.Reconcile(_holder, _scratch.Path, [child], GameRelease.Starfield);
        Assert.Contains("which the load order does not hold", index.Status.Failures.Single().Reason, StringComparison.Ordinal);

        index.Reconcile(_holder, _scratch.Path, [master, child], GameRelease.Starfield);

        Assert.False(Failed(index, LightMasterAndChild.Child));
    }

    [Fact]
    public void APluginWhoseStringsArchiveWasCorrupt_IsReadAgainOnceTheArchiveIsRepaired()
    {
        var plugin = ModKey.FromFileName("Localized.esp");
        var pluginPath = Path.Combine(_scratch.Path, plugin.FileName);
        var mod = new Skyrim.SkyrimMod(plugin, Skyrim.SkyrimRelease.SkyrimSE) { UsingLocalization = true };
        mod.Doors.AddNew("MainDoor").Name = new TranslatedString(Language.English, "The Big Door");
        ((IModGetter)mod).WriteToBinary(pluginPath);
        var looseStrings = Path.Combine(_scratch.Path, "Strings");
        var archive = Path.Combine(_scratch.Path, "Localized.bsa");
        var repaired = Path.Combine(Directory.CreateDirectory(Path.Combine(_scratch.Path, "Repaired")).FullName, "Localized.bsa");
        StringsArchive.Pack(Directory.EnumerateFiles(looseStrings), repaired);
        Directory.Delete(looseStrings, recursive: true);
        File.WriteAllText(archive, "not an archive");
        using var index = Indexes.Open(_holder);
        index.Reconcile(_holder, _scratch.Path,
            [new LoadOrderEntry(plugin.FileName, pluginPath, PluginOrigin.DataDirectory, 0, Enabled: true, Winning: true)],
            GameRelease.SkyrimSE);
        Assert.True(Failed(index, plugin));

        File.Copy(repaired, archive, overwrite: true);

        index.NextCheckUntil(() => !Failed(index, plugin), "the plugin read again");
    }
}

public sealed partial class CaseOnlyPluginNamesTests : IDisposable
{
    private const string Origin = "ModA";

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("case-only-names")
        .WithPlugin("Dup.esp", mod => mod.Npcs.AddNew("FromDup"), origin: Origin)
        .WithPlugin("Fine.esp", mod => mod.Npcs.AddNew("FromFine"), origin: Origin)
        .BuildScattered();

    public void Dispose() => _fixture.Dispose();

    private LoadOrderEntry Named(string name) => _fixture.Plugins.Single(p => p.Name == name);

    private LoadOrderEntry Inactive(string name) => Named("Dup.esp") with { Name = name, Winning = false };

    private LoadOrderEntry Twin => Inactive("dup.esp");

    private OpenedIndex Reconciled(params LoadOrderEntry[] plugins) =>
        Indexes.Reconciled(_fixture.DataFolder, plugins, _fixture.InstanceRoot);

    private void Arrive(OpenedIndex index, params LoadOrderEntry[] plugins) =>
        index.Reconcile(index.Holder, _fixture.DataFolder, plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

    private static string[] IndexedNames(OpenedIndex index) =>
        [.. index.Queries.GetPlugins().Value().Select(row => row.Name).Order(StringComparer.Ordinal)];

    private static string[] FailedNames(OpenedIndex index) =>
        [.. index.Status.Failures.Select(f => f.Name).Order(StringComparer.Ordinal)];

    [Fact]
    public void ACollisionArrivingAfterOneIndexed_UnregistersIt()
    {
        using var index = Reconciled(Named("Dup.esp"), Named("Fine.esp"));
        Assert.Empty(index.Status.Failures);

        Arrive(index, Named("Dup.esp"), Twin, Named("Fine.esp"));

        Assert.Equal(["Dup.esp", "dup.esp"], FailedNames(index));
        Assert.Equal(["Fine.esp"], IndexedNames(index));
    }

    [Fact]
    public void ACollisionAsTheOnlyChange_IsReported()
    {
        using var index = Reconciled(Named("Fine.esp"));

        Arrive(index, Named("Fine.esp"), Inactive("Dup.esp"), Twin);

        Assert.Equal(["Dup.esp", "dup.esp"], FailedNames(index));
    }

    [Fact]
    public void ACollisionThatEnds_ReadsTheSurvivorAndClearsTheFailures()
    {
        using var index = Reconciled(Named("Dup.esp"), Twin, Named("Fine.esp"));

        Arrive(index, Named("Dup.esp"), Named("Fine.esp"));

        Assert.Empty(index.Status.Failures);
        Assert.Equal(["Dup.esp", "Fine.esp"], IndexedNames(index));
    }

    [Fact]
    public void APluginRespelledOnlyInCase_IsNamedAsSpelledNowEverywhere()
    {
        var fine = Named("Fine.esp");
        using var index = Reconciled(fine);

        Arrive(index, fine with { Name = "fine.esp", Origin = Origin.ToLowerInvariant() });

        var now = new PluginAddress("fine.esp", Origin.ToLowerInvariant());
        Assert.Equal([now], index.Status.IndexedPlugins);
        Assert.Equal([now], index.Queries.GetPlugins().Value().Select(row => row.KeyOf()));
        var record = index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value().Items.Single();
        Assert.Equal(("fine.esp", "moda"), (record.Plugin, record.Origin));
    }

    [Theory]
    [InlineData("fine.esp", Origin)]
    [InlineData("Fine.esp", "moda")]
    public void AFailedPluginRespelledOnlyInCase_IsOneFailureNamedAsSpelledNow(string name, string origin)
    {
        var missing = Named("Fine.esp") with { Path = Path.Combine(_fixture.DataFolder, "Missing.esp") };
        using var index = Reconciled(missing);

        Arrive(index, missing with { Name = name, Origin = origin });

        var failure = Assert.Single(index.Status.Failures);
        Assert.Equal((name, origin), (failure.Name, failure.Origin));
    }
}

public sealed class ChangeNamingPluginsTests : IDisposable
{
    private readonly PluginFixtureData _fixture;
    private readonly LoadOrderEntry _named;
    private readonly LoadOrderEntry _unnamed;
    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly OpenedIndex _index;

    public ChangeNamingPluginsTests()
    {
        _fixture = new PluginFixtureBuilder("change-naming-plugins").WithPlugin("Named.esp").WithPlugin("Unnamed.esp").Build();
        _named = _fixture.Plugins.Single(p => p.Name == "Named.esp");
        _unnamed = _fixture.Plugins.Single(p => p.Name == "Unnamed.esp");
        _index = Indexes.Open(_holder, notifications: _notifications);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private void SignalNamingUntil(Predicate<INotification> announced, params LoadOrderEntry[] plugins)
    {
        var before = _notifications.Notifications.Count;
        _index.SignalChange([.. plugins.Select(plugin => plugin.Key)]);
        Waits.Reached(() => _notifications.Since(before).Any(n => announced(n)), "the re-read's announcement");
    }

    [Fact]
    public void AChangeNamingAPlugin_ReReadsThatPlugin_AndNoOther()
    {
        PluginBinaries.Touch(_unnamed.Path);

        SignalNamingUntil(Touched(_named), _named);
        _index.Settled();

        Assert.Equal(PluginIndexing.NotYet, _index.Queries.GetPluginIndexedAsOnDisk(_unnamed.Key).Value().State);
        Assert.Equal(PluginIndexing.AsOnDisk, _index.Queries.GetPluginIndexedAsOnDisk(_named.Key).Value().State);
    }

    [Fact]
    public void APluginThatFailedToOpen_IsOpenedByAChangeNamingIt_OnceItsBytesAreRestored()
    {
        var bytes = File.ReadAllBytes(_named.Path);
        File.WriteAllText(_named.Path, "not a plugin");
        _index.Reconcile(_holder, _fixture.DataFolder, [_unnamed], GameRelease.Fallout4, _fixture.InstanceRoot);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
        Assert.Contains(_index.Status.Failures, f => f.Name == _named.Name);

        File.WriteAllBytes(_named.Path, bytes);
        _index.SignalChange([_named.Key]);

        Waits.Reached(() => _index.Status is { State: LoadOrderState.Ready, Failures: [] }, "the restored plugin read");
    }
}

public sealed class DuplicateFormKeyTests : IDisposable
{
    private const string PluginName = "Duplicate.esp";
    private const string HeldTwice = "000800:Duplicate.esp";

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("duplicate-formkey")
        .WithPlugin(PluginName, mod =>
        {
            var npc = mod.Npcs.AddNew("TheNpc");
            mod.Weapons.Add(new Weapon(npc.FormKey, Fallout4Release.Fallout4) { EditorID = "TheWeapon" });
            mod.Armors.AddNew("TheArmor");
        }, origin: "DuplicateMod", writeParams: new BinaryWriteParameters { FormIDUniqueness = FormIDUniquenessOption.NoCheck })
        .BuildScattered();

    public void Dispose() => _fixture.Dispose();

    private PluginAddress Plugin => _fixture.Plugins.Single().Key;

    private const string Diagnosis = $"duplicate FormKey {HeldTwice}, in its Non-Player Character and Weapon groups";

    [Fact]
    public void ABinaryHoldingOneFormKeyInTwoGroups_FailsToRead_DiagnosingTheFormKeyAndBothGroups()
    {
        using var index = Indexes.Reconciled(_fixture);

        var failure = Assert.Single(index.Status.Failures, failure => failure.Name == PluginName);
        Assert.Equal(Diagnosis, failure.Diagnosis);
        Assert.Contains(Diagnosis, failure.Reason);
        Assert.Empty(index.ListedIn(Plugin));
    }

    [Fact]
    public void ABinaryAlsoShortOfRecords_IsDiagnosedWithTheDuplicate()
    {
        using var index = Indexes.Reconciled(_fixture, adapter: new AdapterReadingWithoutTables(table => table == "armo"));

        Assert.Equal(Diagnosis, Assert.Single(index.Status.Failures, failure => failure.Name == PluginName).Diagnosis);
    }

    [Fact]
    public void ARefusedReRead_KeepsTheLastGoodRows()
    {
        using var lastGood = new PluginFixtureBuilder("duplicate-reread")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("LastGoodNpc"), origin: "DuplicateMod")
            .BuildScattered();
        using var index = Indexes.Reconciled(lastGood);

        File.Copy(_fixture.Plugins.Single().Path, lastGood.Plugins.Single().Path, overwrite: true);
        index.NextCheckThatMayFailUntil(() => index.Status.Failures.Any(failure => failure.Name == PluginName), "the re-read's failure");

        Assert.Equal(["LastGoodNpc"], index.ListedIn(lastGood.Plugins.Single().Key).Select(row => row.EditorId));
    }

    [Fact]
    public void ABinaryMutagenCannotRead_FailsToRead_WithNoDiagnosis()
    {
        File.WriteAllText(_fixture.Plugins.Single().Path, "not a plugin");

        using var index = Indexes.Reconciled(_fixture);

        Assert.Null(Assert.Single(index.Status.Failures, failure => failure.Name == PluginName).Diagnosis);
    }
}

public sealed class FailedReadStateTests : IDisposable
{
    private const string PluginName = "Plain.esp";
    private const string NpcEditorId = "PlainNpc";

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("failed-read-state")
        .WithPlugin(PluginName, mod => mod.Npcs.AddNew(NpcEditorId), origin: "PlainMod")
        .BuildScattered();
    private (TreeMoment When, Action Act)? _armed;
    private int _treeReads;
    private readonly HookedSource _source;

    private Action<string> _stamping = _ => { };

    public FailedReadStateTests() => _source = new HookedSource(FireIfArmed, text => _stamping(text));

    public void Dispose() => _fixture.Dispose();

    private LoadOrderEntry Plugin => _fixture.Plugins.Single();

    private OpenedIndex Reconciled(IPluginAdapter? adapter = null) =>
        Indexes.Reconciled(_fixture, _fixture.InstanceRoot, adapter, source: _source);

    private RecordSummary TheNpc(OpenedIndex index) =>
        index.ListedIn(Plugin.Key).Single(row => row.EditorId == NpcEditorId);

    private string NpcDocument => Directory.EnumerateFiles(Plugin.ModFolderOf(), "*.json", SearchOption.AllDirectories)
        .Single(file => File.ReadAllText(file).Contains($"\"{NpcEditorId}\"", StringComparison.Ordinal));

    private string StrayDocument => Path.Combine(Path.GetDirectoryName(NpcDocument).Require(), "Stray.json");

    private void ClaimedTwice()
    {
        var document = NpcDocument;
        var backup = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(document).Require(), "Backup")).FullName;
        File.Copy(document, Path.Combine(backup, Path.GetFileName(document)));
    }

    private void Mend()
    {
        foreach (var backup in Directory.EnumerateDirectories(Plugin.ModFolderOf(), "Backup", SearchOption.AllDirectories).ToList())
            Directory.Delete(backup, recursive: true);
    }

    private void Arm(TreeMoment when, Action act) => _armed = (when, act);

    private void FireIfArmed(TreeMoment moment, PluginAddress plugin)
    {
        if (!PluginAddress.Comparer.Equals(plugin, Plugin.Key)) return;
        if (moment == TreeMoment.ReadBegins) Interlocked.Increment(ref _treeReads);
        if (_armed is not { } armed || armed.When != moment) return;
        _armed = null;
        armed.Act();
    }

    private int TreeReads() => Volatile.Read(ref _treeReads);

    private static bool Failed(OpenedIndex index) => index.Status.Failures.Any(f => f.Name == PluginName);

    private bool ReadFromSource(OpenedIndex index) => index.ReadFromItsPluginSource(Plugin.Key);

    private bool SourceUnreadable(OpenedIndex index) => index.ReadFromItsPluginFileForItsUnreadableSource(Plugin.Key);

    private static string Reason(OpenedIndex index) => index.Status.Failures.Single(f => f.Name == PluginName).Reason;

    [Fact]
    public void ABinaryRewrittenDuringAFailedRead_IsReadAgain()
    {
        var adapter = new FailsToOpen(PluginFailures.Unparsed(), atOpen: n => n == 1, () =>
            PluginBinaries.Rewrite(Plugin.Path, mod => mod.Npcs.AddNew("WrittenAfterTheFailure")));

        using var index = Reconciled(adapter);

        Assert.False(Failed(index));
        Assert.Contains(index.ListedIn(Plugin.Key), row => row.EditorId == "WrittenAfterTheFailure");
    }

    [Fact]
    public void ATreeMendedWhileItsBinaryStoodInForIt_IsReadAgain()
    {
        SourceMods.Init(Plugin);
        ClaimedTwice();
        Arm(TreeMoment.ReadEnds, Mend);

        using var index = Reconciled();

        Assert.Null(_armed);
        Assert.False(Failed(index));
        Assert.True(ReadFromSource(index));
    }

    private string GitIndex => Path.Combine(Plugin.ModFolderOf(), ".git", "index");

    private OpenedIndex ATreeWhoseStatusGitCannotReport_OnceARecordChanges()
    {
        SourceMods.Init(Plugin);
        var index = Reconciled();
        var npc = NpcDocument;
        File.Copy(GitIndex, GitIndex + ".good");
        File.WriteAllText(GitIndex, "not an index");
        File.WriteAllText(npc, File.ReadAllText(npc).Replace(NpcEditorId, "RenamedNpc", StringComparison.Ordinal));
        index.NextCheckUntil(() => SourceUnreadable(index), "the binary read in the tree's place");
        return index;
    }

    [Fact]
    public void ATreeWhoseGitIsRepairedOutsideModbench_IsReadFromItsTree_AtTheNextCheck()
    {
        using var index = ATreeWhoseStatusGitCannotReport_OnceARecordChanges();

        File.Move(GitIndex + ".good", GitIndex, overwrite: true);

        index.NextCheckUntil(() => ReadFromSource(index), "the tree read again");
        Assert.Contains(index.ListedIn(Plugin.Key), row => row.EditorId == "RenamedNpc");
    }

    private void TreeReadAgainAtTheNextCheck(OpenedIndex index)
    {
        var readsBefore = TreeReads();
        index.NextCheckUntil(() => TreeReads() > readsBefore, "the tree read again at the next check");
    }

    [Fact]
    public void ABinaryReadThatRanOutOfMemory_BesideAnUnreadableDocument_IsNotReadAgainWhileItsBytesHold()
    {
        SourceMods.Init(Plugin);
        File.WriteAllText(StrayDocument, "{}");
        var binaryReads = 0;
        using var index = Reconciled(new PartwayAdapter(afterRecords: 0, () =>
        {
            Interlocked.Increment(ref binaryReads);
            throw Faults.Of(typeof(OutOfMemoryException));
        }));
        Assert.True(Failed(index));

        index.Reconcile(index.Holder, _fixture.DataFolder, [Plugin with { Origin = Plugin.Origin.ToLowerInvariant() }],
            GameRelease.Fallout4, _fixture.InstanceRoot);

        Assert.Equal(1, Volatile.Read(ref binaryReads));
    }

    [Fact]
    public void ATreeReadAgainAtEveryCheck_ReadsTheBinaryInItsPlaceOncePerChangeOfItsBytes()
    {
        SourceMods.Init(Plugin);
        File.WriteAllText(StrayDocument, "{}");
        using var adapter = new GatedPluginAdapter();
        using var index = Reconciled(adapter);
        Assert.True(SourceUnreadable(index));
        var binaryReads = adapter.OpenedTotal;

        TreeReadAgainAtTheNextCheck(index);
        TreeReadAgainAtTheNextCheck(index);

        Assert.Equal(binaryReads, adapter.OpenedTotal);
        Assert.True(SourceUnreadable(index));
    }

    [Fact]
    public void ATreeUnreadableWhenItsWholeReadBegan_IsReadAgainOnceReadable()
    {
        SourceMods.Init(Plugin);
        using var index = Reconciled();
        var untyped = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(Path.GetDirectoryName(NpcDocument)).Require(), "Untyped")).FullName;
        Arm(TreeMoment.StampsTaken, () => File.WriteAllText(StrayDocument, "{}"));
        File.WriteAllText(Path.Combine(untyped, "Gained.json"), $$"""{"FormKey":"000ABC:{{PluginName}}"}""");
        index.NextCheckUntil(() => SourceUnreadable(index), "the binary read in the tree's place");
        Assert.Null(_armed);
        File.Delete(StrayDocument);
        var readsBefore = TreeReads();

        index.NextCheckUntil(() => TreeReads() > readsBefore, "the tree read again");
    }

    [Fact]
    public void ABinaryHeldByAnotherProcessWhenItIsReadAgain_IsReadAtTheNextCheck()
    {
        using var index = Reconciled(new FailsToOpen(PluginFailures.Inaccessible(), atOpen: n => n == 2));
        PluginBinaries.Rewrite(Plugin.Path, mod => mod.Npcs.AddNew("WrittenBeforeTheHold"));
        index.NextCheckThatMayFailUntil(() => Failed(index), "the held read's failure");

        index.NextCheckUntil(() => !Failed(index), "the binary read again");

        Assert.Contains(index.ListedIn(Plugin.Key), row => row.EditorId == "WrittenBeforeTheHold");
    }

    [Fact]
    public async Task APluginWhoseStringsFileWasMissing_IsReadAgainOnceItArrivesWithItsBytesUnchanged()
    {
        var adapter = new FailsToOpen(await PluginFailures.MissingStringsAsync(), atOpen: n => n == 1);
        using var index = Reconciled(adapter);
        Assert.True(adapter.Failed);

        index.NextCheckUntil(() => !Failed(index), "the plugin read again");

        Assert.Equal(NpcEditorId, TheNpc(index).EditorId);
    }

    [Fact]
    public void ATreeDocumentHeldOnlyWhileTheTreeIsRead_IsReadAgainWithItsBytesUnchanged()
    {
        SourceMods.Init(Plugin);
        var document = NpcDocument;
        Arm(TreeMoment.ReadBegins, () =>
        {
            var hold = File.Open(document, FileMode.Open, FileAccess.Read, FileShare.None);
            Arm(TreeMoment.ReadEnds, hold.Dispose);
        });

        using var index = Reconciled();

        Assert.Equal(2, TreeReads());
        Assert.False(Failed(index));
        Assert.True(ReadFromSource(index));
    }

    [Fact]
    public void ABinaryHeldWhenAWarmLoadOpensIt_KeepsItsLastRead()
    {
        Reconciled().Dispose();

        using var index = Reconciled(new HeldAtFirstRead());

        Assert.Equal(NpcEditorId, TheNpc(index).EditorId);
        Assert.True(Failed(index));
    }

    [Fact]
    public void ABinaryThatHashesButIsHeldWhenItOpens_IsOpenedAtTheNextCheck()
    {
        using var index = Reconciled(new HeldAtFirstRead());
        Assert.True(Failed(index));

        index.NextCheckUntil(() => !Failed(index), "the binary opened again");

        Assert.Equal(NpcEditorId, TheNpc(index).EditorId);
    }

    [Fact]
    public void AValidationThatRunsOutOfMemory_IsThePluginsFailedToRead_WithoutReadingItWhole()
    {
        SourceMods.Init(Plugin);
        using var index = Reconciled();
        var document = NpcDocument;
        File.WriteAllText(document, File.ReadAllText(document).Replace($"\"{NpcEditorId}\"", "\"EditedNpc\"", StringComparison.Ordinal));
        var thrown = Faults.Of(typeof(OutOfMemoryException));
        Arm(TreeMoment.RecordRead, () => throw thrown);
        var readsBefore = TreeReads();

        index.NextCheckThatMayFailUntil(() => Failed(index), "the plugin's failure");

        Assert.StartsWith("Could not validate this plugin's source tree (", Reason(index), StringComparison.Ordinal);
        Assert.Contains(thrown.Message, Reason(index), StringComparison.Ordinal);
        Assert.Equal(NpcEditorId, TheNpc(index).EditorId);
        Assert.Equal(readsBefore, TreeReads());
    }

    [Fact]
    public void AnEditWhoseProjectionRunsOutOfMemoryAfterTheCheckStampedIt_IsThePluginsFailedToRead_WithoutReadingItWhole()
    {
        SourceMods.Init(Plugin);
        using var index = Reconciled();
        var document = NpcDocument;
        File.WriteAllText(document, File.ReadAllText(document).Replace($"\"{NpcEditorId}\"", "\"EditedNpc\"", StringComparison.Ordinal));
        var thrown = Faults.Of(typeof(OutOfMemoryException));
        const int theProjectionsStamp = 2;
        var stampsOfTheEdit = 0;
        _stamping = text =>
        {
            if (text.Contains("\"EditedNpc\"", StringComparison.Ordinal) && Interlocked.Increment(ref stampsOfTheEdit) == theProjectionsStamp)
                throw thrown;
        };
        var readsBefore = TreeReads();

        index.NextCheckThatMayFailUntil(() => Failed(index), "the plugin's failure");

        Assert.Contains(thrown.Message, Reason(index), StringComparison.Ordinal);
        Assert.Equal(readsBefore, TreeReads());
    }

    [Fact]
    public void AWarmLoadWhoseValidationRunsOutOfMemory_IsThePluginsFailedToRead_WithoutReadingItWhole()
    {
        SourceMods.Init(Plugin);
        using (Reconciled()) { }
        var document = NpcDocument;
        File.WriteAllText(document, File.ReadAllText(document).Replace($"\"{NpcEditorId}\"", "\"EditedNpc\"", StringComparison.Ordinal));
        var thrown = Faults.Of(typeof(OutOfMemoryException));
        Arm(TreeMoment.RecordRead, () => throw thrown);
        var readsBefore = TreeReads();

        using var index = Reconciled();

        Assert.Contains(thrown.Message, Reason(index), StringComparison.Ordinal);
        Assert.Equal(readsBefore, TreeReads());
    }

    [Theory]
    [InlineData(typeof(InvalidOperationException), "the codec broke", "the codec broke", true)]
    [InlineData(typeof(InvalidOperationException), "", "could not be read", true)]
    [InlineData(typeof(IOException), "the file is held", "the file is held", false)]
    [InlineData(typeof(UnauthorizedAccessException), "the file is held", "the file is held", false)]
    public void ATreeWhoseReadThrows_SaysWhy_NeverBlank_AndWhetherDecompileRepairsIt(Type thrown, string message, string expected, bool repairs)
    {
        SourceMods.Init(Plugin);
        void Throw()
        {
            Arm(TreeMoment.ReadBegins, Throw);
            throw (Exception)System.Activator.CreateInstance(thrown, message).Require();
        }
        Arm(TreeMoment.ReadBegins, Throw);

        using var index = Reconciled();

        var unreadable = index.PluginResponseOf(Plugin.Key)?.PluginSourceUnreadable.Require();
        Assert.Contains(expected, unreadable?.Reason, StringComparison.Ordinal);
        Assert.Equal(repairs, unreadable?.DecompileRepairs);
    }

    [Fact]
    public void AWarmValidationThatThrows_ReadsThePluginWhole()
    {
        SourceMods.Init(Plugin);
        Reconciled().Dispose();
        var document = NpcDocument;
        File.WriteAllText(document, File.ReadAllText(document).Replace($"\"{NpcEditorId}\"", "\"EditedNpc\"", StringComparison.Ordinal));

        Arm(TreeMoment.RecordRead, () => throw new TimeoutException("the tree could not be compared"));

        using var index = Reconciled();

        Assert.Null(_armed);
        Assert.False(Failed(index));
        Assert.Contains(index.ListedIn(Plugin.Key), row => row.EditorId == "EditedNpc");
    }

    private sealed class HeldAtFirstRead : DelegatingPluginAdapter
    {
        private int _read;

        public HeldAtFirstRead() : base(TestAdapters.Mutagen()) { }

        public override Answer<PluginContent, PluginFailure> ReadContent(
            ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings) =>
            Interlocked.Increment(ref _read) == 1
                ? PluginFailures.Inaccessible()
                : base.ReadContent(modPath, loadOrder, strings);
    }

    private enum TreeMoment { StampsTaken, ReadBegins, ReadEnds, RecordRead }

    private sealed class HookedSource(Action<TreeMoment, PluginAddress> at, Action<string> stamping) : DelegatingSourceAdapter(TestAdapters.Source())
    {
        public override string ContentStamp(string text)
        {
            stamping(text);
            return base.ContentStamp(text);
        }

        public override ISourceRepositoryReads? Over(RegisteredPlugin plugin, GameRelease release) =>
            base.Over(plugin, release) is { } reads ? new HookedRepository(reads, at) : null;

        public override ISourceRepositoryReads? TreeOf(RegisteredPlugin plugin, GameRelease release) =>
            SourceReads(plugin) ? Over(plugin, release) : null;
    }

    private sealed class HookedRepository(ISourceRepositoryReads inner, Action<TreeMoment, PluginAddress> at) : ISourceRepositoryReads
    {
        public RecordStamps StampsOf(PluginAddress plugin)
        {
            var stamps = inner.StampsOf(plugin);
            at(TreeMoment.StampsTaken, plugin);
            return stamps;
        }

        public Answer<T, SourceFailure> ReadDocuments<T>(PluginAddress plugin, Func<IPluginDocuments, T> read)
        {
            at(TreeMoment.ReadBegins, plugin);
            try
            {
                return inner.ReadDocuments(plugin, read);
            }
            finally
            {
                at(TreeMoment.ReadEnds, plugin);
            }
        }

        public Answer<SourceDocument?, SourceFailure> RecordOf(PluginAddress plugin, RecordIdentity identity)
        {
            at(TreeMoment.RecordRead, plugin);
            return inner.RecordOf(plugin, identity);
        }

        public Answer<FilesRead?, SourceFailure> ReadFiles(PluginAddress plugin, IReadOnlyList<string> files, IReadOnlyList<WrittenDocument> written) =>
            inner.ReadFiles(plugin, files, written);

        public Answer<IReadOnlyDictionary<string, RecordChange>, SourceFailure> ChangedSinceLastCommitIn(
            PluginAddress plugin, IReadOnlyList<string> files, IReadOnlyList<WrittenDocument> written) =>
            inner.ChangedSinceLastCommitIn(plugin, files, written);

        public FilesStamp RepositoryStamp() => inner.RepositoryStamp();

        public Answer<IReadOnlyDictionary<string, RecordChange>, SourceFailure> ChangedSinceLastCommit(PluginAddress plugin) =>
            inner.ChangedSinceLastCommit(plugin);

        public Answer<IReadOnlyList<string>, SourceFailure> WorkingTreeChangesOf(PluginAddress plugin) =>
            inner.WorkingTreeChangesOf(plugin);

        public SourceFailure? WhyUnreadable(PluginAddress plugin, RecordIdentity identity, string body) =>
            inner.WhyUnreadable(plugin, identity, body);

        public Answer<SourceDocument?, SourceFailure> RecordFromText(PluginAddress plugin, string formKey, string text) =>
            inner.RecordFromText(plugin, formKey, text);

        public Answer<DocumentFile?, SourceFailure> DocumentOf(PluginAddress plugin, RecordIdentity identity) => inner.DocumentOf(plugin, identity);

        public Answer<string?, SourceFailure> RelativePathOf(PluginAddress plugin, RecordIdentity identity) => inner.RelativePathOf(plugin, identity);

        public Answer<string?, SourceFailure> FileNameOf(PluginAddress plugin, RecordIdentity identity) => inner.FileNameOf(plugin, identity);
    }
}

public sealed class FailedStatusPublicationTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("failed-status")
        .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"), origin: "ModA")
        .WithPlugin("B.esp", mod => mod.Npcs.AddNew("FromB"), origin: "ModB")
        .BuildScattered();

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public async Task AFailedState_IsNeverReadBeforeTheStatusAnsweringItsVersion()
    {
        var faults = new InMemoryNotificationPublisher();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, notifications: faults);
        index.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
        faults.FaultsOn = n => n is PluginChangedNotification;
        PluginBinaries.Rewrite(_fixture.Plugins[0].Path, mod => mod.Npcs.AddNew("WrittenByAnotherTool"));
        var versionAnswered = index.Status.Version;

        var readEarly = await Waits.EverSeenWhile(
            () => index.Status is { State: LoadOrderState.Failed } status && status.Version <= versionAnswered,
            () =>
            {
                holder.Apply(SnapshotPlugins.Snapshot(_fixture.DataFolder, _fixture.InstanceRoot, GameRelease.Fallout4, [_fixture.Plugins[0]]));
                index.SignalChange();
                Waits.Reached(() => index.Status.State == LoadOrderState.Failed, "the check's failure");
            });

        Assert.Equal(LoadOrderState.Failed, index.Status.State);
        Assert.False(readEarly);
    }
}

public sealed class HeldPluginsTests
{
    private static Dictionary<PluginAddress, PluginResponse> Opened(OpenedIndex held) =>
        held.Queries.GetPlugins().Value().ToDictionary(row => row.KeyOf(), row => row, PluginAddress.Comparer);

    [Fact]
    public void AnUnparseableOverriddenPlugin_TheFailureNamesTheOverriddenPluginsOrigin()
    {
        using var fx = new PluginFixtureBuilder("lo-losing-garbage")
            .WithPlugin("Shared.esp", origin: "ModB")
            .WithPlugin("Shared.esp", origin: "ModA")
            .BuildScattered();
        var winner = fx.Plugins.Single(p => p.Origin == "ModA");
        var overridden = fx.Plugins.Single(p => p.Origin == "ModB");
        File.WriteAllBytes(overridden.Path, [0xDE, 0xAD, 0xBE, 0xEF]);

        using var held = Indexes.Reconciled(fx.DataFolder, [winner, overridden]);

        Assert.Equal("ModA", Assert.Single(Opened(held).Keys).Origin);
        var failure = Assert.Single(held.Status.Failures);
        Assert.Equal("Shared.esp", failure.Name);
        Assert.Equal("ModB", failure.Origin);
    }

    [Fact]
    public void AReconcileAfterAFailure_ClearsTheFailure()
    {
        using var data = new PluginFixtureBuilder("lo-recover")
            .WithPlugin("Fixed.esp")
            .Build();
        var resolved = data.Plugins.Single();
        var missing = resolved with { Path = Path.Combine(data.DataFolder, "Elsewhere.esp") };
        var holder = new LoadOrderHolder();
        using var held = Indexes.Open(holder);

        held.Reconcile(holder, data.DataFolder, [missing], GameRelease.Fallout4);
        Assert.Single(held.Status.Failures);

        held.Reconcile(holder, data.DataFolder, [resolved], GameRelease.Fallout4);
        Assert.Empty(held.Status.Failures);
        Assert.Contains(new PluginAddress("Fixed.esp", PluginOrigin.DataDirectory), Opened(held).Keys);
    }
}

public sealed class IncompleteBinaryReadTests : IDisposable
{
    private const string PluginName = "Incomplete.esp";

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("incomplete-read")
        .WithPlugin(PluginName, mod =>
        {
            mod.Npcs.AddNew("TheNpc");
            mod.Weapons.AddNew("TheWeapon");
        }, origin: "IncompleteMod")
        .BuildScattered();

    public void Dispose() => _fixture.Dispose();

    private PluginAddress Plugin => _fixture.Plugins.Single().Key;

    private static readonly AdapterReadingWithoutTables NoNpcTable = new(table => table == "npc_");

    private OpenedIndex Reconciled(IPluginAdapter adapter) =>
        Indexes.Reconciled(_fixture, _fixture.InstanceRoot, adapter);

    private static string? ReasonFor(OpenedIndex index, string plugin) =>
        index.Status.Failures.SingleOrDefault(failure => failure.Name == plugin)?.Reason;

    [Fact]
    public void ABinaryOneOfWhoseRecordTypesDoesNotReachTheIndex_FailsToRead_AndListsNoneOfItsRecords()
    {
        using var index = Reconciled(NoNpcTable);

        Assert.Contains("1 of its 2 records", ReasonFor(index, PluginName));
        Assert.Empty(index.ListedIn(Plugin));
    }

    [Fact]
    public void ABinaryThatFailedToReadWhole_FailsAgainWhenTheIndexFileIsOpenedAgain()
    {
        using (Reconciled(NoNpcTable)) { }

        using var reopened = Reconciled(NoNpcTable);

        Assert.Contains("1 of its 2 records", ReasonFor(reopened, PluginName));
    }
}

public sealed partial class IndexedAsOnDiskTests
{
    private static readonly PluginAddress Patch = new("Patch.esp", PluginOrigin.DataDirectory);

    [Fact]
    public void APluginRewrittenSinceItWasIndexed_IsNotYet_ThoughItsNameIsIndexed()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("as-on-disk").WithPlugin("Patch.esp", m => m.Npcs.AddNew("Old")).Build();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        Assert.Contains(Patch, index.Status.IndexedPlugins);
        Assert.Equal(PluginIndexing.AsOnDisk, index.Queries.GetPluginIndexedAsOnDisk(Patch).Value().State);

        PluginBinaries.Rewrite(Path.Combine(data.DataFolder, "Patch.esp"), m => m.Npcs.AddNew("New"));

        Assert.Contains(Patch, index.Status.IndexedPlugins);
        Assert.Equal(PluginIndexing.NotYet, index.Queries.GetPluginIndexedAsOnDisk(Patch).Value().State);
    }

    [Fact]
    public void APluginTheIndexHoldsNoRowsFor_IsNotYet()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("as-on-disk-none").WithPlugin("Patch.esp").Build();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        Assert.Equal(PluginIndexing.NotYet, index.Queries.GetPluginIndexedAsOnDisk(new PluginAddress("Other.esp", PluginOrigin.DataDirectory)).Value().State);
    }

    [Fact]
    public void EveryPluginsIndexState_NamesAPluginMEditFailedToRead_WithItsReason_AndThatItWasChangedOutside()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("index-of-plugins-changed-outside").WithPlugin("Patch.esp").Build();
        using var index = Indexes.Open(holder, new FailsToRead());
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        index.Queries.SetChangedOutside(Patch.Origin, [Patch.Name]);

        var plugin = Assert.Single(index.Queries.GetPluginsIndexing().Value());

        Assert.Equal(
            ("Patch.esp", IndexOfPluginState.Failed, index.Status.Failures.Single().Reason, true),
            (plugin.Name, plugin.State, plugin.Reason, plugin.ChangedOutside));
    }

    [Fact]
    public void APluginMEditFailedToRead_IsReadFailed_WithItsStatusReason_UntilItIsRewritten()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("as-on-disk-fixed").WithPlugin("Patch.esp", m => m.Npcs.AddNew("Broken")).Build();
        using var index = Indexes.Open(holder, new FailsToRead());
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        var failed = index.Queries.GetPluginIndexedAsOnDisk(Patch).Value();
        Assert.Equal((PluginIndexing.ReadFailed, index.Status.Failures.Single().Reason), (failed.State, failed.Reason));

        PluginBinaries.Rewrite(Path.Combine(data.DataFolder, "Patch.esp"), m => m.Npcs.AddNew("Fixed"));

        Assert.Equal(PluginIndexing.NotYet, index.Queries.GetPluginIndexedAsOnDisk(Patch).Value().State);
    }

    [Fact]
    public void ACompiledPluginABuildRewrote_IsAsOnDisk_OnceTheNextCheckValidatesItsTree()
    {
        using var fixture = new PluginFixtureBuilder("as-on-disk-built")
            .WithPlugin("Fixture.esp", m => m.Npcs.AddNew("FixtureNpc"), origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        var mod = fixture.Plugins.Single();
        using var index = Indexes.Reconciled(fixture);

        PluginBinaries.Touch(mod.Path);
        Assert.Equal(PluginIndexing.NotYet, index.Queries.GetPluginIndexedAsOnDisk(mod.Key).Value().State);

        index.NextCheckUntil(
            () => index.Queries.GetPluginIndexedAsOnDisk(mod.Key).Value().State == PluginIndexing.AsOnDisk, "the rewritten binary as on disk");
    }

    [Fact]
    public void ACompiledPluginABuildRewroteFromAnEditedTree_IsAsOnDisk_OnceTheNextCheckRefreshesTheEdit()
    {
        FormKey npc = default;
        using var fixture = new PluginFixtureBuilder("as-on-disk-built-edited")
            .WithPlugin("Fixture.esp", m => npc = m.Npcs.AddNew("FixtureNpc").FormKey, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        var mod = fixture.Plugins.Single();
        using var index = Indexes.Reconciled(fixture);

        mod.HandEdit(index.DocumentOf(npc.ToString(), mod.Key), "\"FixtureNpc\"", "\"EditedBeforeTheBuild\"");
        PluginBinaries.Touch(mod.Path);
        index.NextCheckUntil(() => index.CopyIn(npc.ToString(), mod.Key)?.EditorId == "EditedBeforeTheBuild", "the edit refreshed");

        Assert.Equal(PluginIndexing.AsOnDisk, index.Queries.GetPluginIndexedAsOnDisk(mod.Key).Value().State);
    }

    [Fact]
    public void ACompiledPluginWithNoBinaryOnDisk_IsNotYet_AfterItsTreeValidates()
    {
        FormKey npc = default;
        using var fixture = new PluginFixtureBuilder("as-on-disk-no-binary")
            .WithPlugin("Fixture.esp", m => npc = m.Npcs.AddNew("FixtureNpc").FormKey, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        var mod = fixture.Plugins.Single();
        using var index = Indexes.Reconciled(fixture);

        mod.HandEdit(index.DocumentOf(npc.ToString(), mod.Key), "\"FixtureNpc\"", "\"EditedMidBuild\"");
        File.Delete(mod.Path);
        index.NextCheckUntil(() => index.CopyIn(npc.ToString(), mod.Key)?.EditorId == "EditedMidBuild", "the edit refreshed");

        Assert.Equal(PluginIndexing.NotYet, index.Queries.GetPluginIndexedAsOnDisk(mod.Key).Value().State);
    }

    private sealed class FailsToRead() : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override Answer<PluginContent, PluginFailure> ReadContent(
            ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings) => PluginFailures.Unparsed();
    }
}

public sealed class InvalidatedOnFirstReadTests : IDisposable
{
    private const string Aborted = "Aborted.esp";
    private const string After = "After.esp";

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("invalidated-on-first-read")
        .WithPlugin(Aborted, mod => mod.Npcs.AddNew("AbortedNpc"))
        .WithPlugin(After, mod => mod.Npcs.AddNew("AfterNpc"))
        .Build();

    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;

    public InvalidatedOnFirstReadTests()
    {
        _index = Indexes.Open(_holder, new AbortingDuckDbsCheckpoint(_fixture.InstanceRoot, Aborted, nthRead: 1));
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    [Fact]
    public void AFatalErrorOnAFirstRead_IsRecoveredFrom_AndEveryPluginIsRead()
    {
        _index.Recovered(() => _index.Status.IndexedPlugins.Select(p => p.Name).Order().SequenceEqual([Aborted, After]), "every plugin read");

        Assert.Empty(_index.Status.Failures);
        Assert.Single(_index.ListedIn(_fixture.Plugins.Single(p => p.Name == Aborted).Key));
    }
}

public sealed class InvalidatedTreeIngestTests : IDisposable
{
    private const string PluginName = "Fixture.esp";

    private readonly List<LogEntry> _log = [];
    private readonly ILoggerFactory _loggers;
    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("invalidated-tree-ingest")
        .WithPlugin(PluginName, mod => mod.Npcs.AddNew("FixtureNpc"), origin: "FixtureMod")
        .BuildScattered()
        .CompiledPlugin();
    private readonly LoadOrderHolder _holder = new();
    private readonly AbortingTreeSource _source;
    private readonly OpenedIndex _index;

    public InvalidatedTreeIngestTests()
    {
        _loggers = LoggerFactory.Create(b => b.AddProvider(new CollectingLoggerProvider(_log)));
        _source = new AbortingTreeSource(_fixture.InstanceRoot);
        _index = Indexes.Open(_holder, loggerFactory: _loggers, source: _source);
        _index.Reconcile(_holder, _fixture.DataFolder, [], GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _loggers.Dispose();
        _fixture.Dispose();
    }

    [Fact]
    public void AnIndexFileInvalidatedAsATreeIngestBegins_FailsTheSnapshot_NotTheTreesRead()
    {
        _source.Arm();
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

        Assert.Equal(LoadOrderState.Failed, _index.Status.State);
        lock (_log) Assert.DoesNotContain(_log, entry => entry.Message.Contains("Could not ingest", StringComparison.Ordinal));
    }
}

public sealed class LandingFaultTests : IDisposable
{
    private const string Kept = "Kept.esp";
    private const string Thrown = "Thrown.esp";
    private const string ItsOwnFault = "Thrown.esp's documents could not be read";

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("landing-fault")
        .WithPlugin(Kept, mod => mod.Npcs.AddNew("7"))
        .WithPlugin(Thrown, mod => mod.Npcs.AddNew("ThrownNpc"))
        .Build();

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public void APluginWhoseReadThrows_IsReportedWithItsOwnFault_ThoughTheFilterReapplyLandingItThrowsToo()
    {
        var holder = new LoadOrderHolder();
        var notifications = new InMemoryNotificationPublisher { FaultsOn = n => n is RecordIndexChangedNotification };
        using var index = Indexes.Open(holder, new FaultingTheFilterThenThrowing(_fixture.InstanceRoot), notifications: notifications);
        index.Reconcile(holder, _fixture.DataFolder, [.. _fixture.Plugins.Where(p => p.Name == Kept)], GameRelease.Fallout4, _fixture.InstanceRoot);
        index.SetFilter("SELECT form_key FROM npc_ WHERE CAST(editor_id AS INTEGER) = 7", "filter.sql");

        index.Reconcile(holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

        var reported = notifications.Notifications.OfType<LoadOrderStatusNotification>()
            .SelectMany(n => n.Status.Failures).Where(f => f.Name == Thrown).Select(f => f.Reason).Distinct().ToList();
        Assert.NotEmpty(reported);
        Assert.All(reported, reason => Assert.Contains(ItsOwnFault, reason, StringComparison.Ordinal));
    }

    private sealed class FaultingTheFilterThenThrowing(string instanceRoot) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override Answer<IPluginDocuments, PluginFailure> OpenDocuments(
            ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas,
            PluginStrings strings) =>
            modPath.ModKey.FileName == Thrown
                ? RequireExtensions.AnswerOf<IPluginDocuments>(() => new KeptNpcRenamedThenThrown(instanceRoot))
                : base.OpenDocuments(modPath, loadOrder, schemas, strings);
    }

    private sealed class KeptNpcRenamedThenThrown(string instanceRoot) : IPluginDocuments
    {
        public PluginDocument Header => new("header", $"000000:{Thrown}", "{}");

        public IReadOnlyList<RecordTypeFailure> Failures => [];

        public IEnumerable<PluginDocument> Records
        {
            get
            {
                IndexFiles.Execute(instanceRoot, $"UPDATE mirror.records SET editor_id = 'NotANumber' WHERE plugin = '{Kept}'");
                throw new InvalidDataException(ItsOwnFault);
            }
        }

        public void Dispose()
        {
        }
    }
}

public sealed partial class LoadOrderIndexingTests
{
    [Fact]
    public void TheActivePlugins_AreCountedBesideEveryPlugin()
    {
        using var data = new PluginFixtureBuilder("status-active")
            .WithPlugin("A.esp").WithPlugin("B.esp", enabled: false).WithPlugin("C.esp")
            .Build();
        using var index = Indexes.Reconciled(data);

        Assert.Equal(3, index.Status.TotalPlugins);
        Assert.Equal(2, index.Status.ActivePlugins);
    }
}

public sealed class MasterStylesIndexTests
{
    [Fact]
    public void APluginWhoseMasterIsLight_IsReadAgainstTheLoadOrdersCopyOfItsMaster()
    {
        using var scratch = new ScratchDirectory("medit-master-styles-");
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);

        index.Receive(holder, LightMasterAndChild.LoadOrderIn(scratch.Path));

        Assert.Empty(index.Status.Failures);
        Assert.Equal(
            [("weap", 1)],
            index.Queries.GetPluginRecordTypes(new PluginAddress(LightMasterAndChild.Child.FileName, PluginOrigin.DataDirectory))
                .Value().Select(t => (t.Type, t.Count)));
    }
}

public partial class PluginReadInterruptionTests
{
    [Fact]
    public void ANewerSnapshotWhileItReadsAPlugin_LetsThatReadFinish()
    {
        using var fixture = LongPlugin("read-newer-snapshot");
        var holder = new LoadOrderHolder();
        var reads = 0;
        var aNewerSnapshotOnTheFirstRead = Faults.InTurn(() => holder.Apply(holder.Current));
        using var index = Indexes.Open(holder, new PartwayAdapter(
            afterRecords: 2,
            () =>
            {
                Interlocked.Increment(ref reads);
                aNewerSnapshotOnTheFirstRead();
            }));

        holder.Apply(SnapshotPlugins.Snapshot(fixture.DataFolder, instanceRoot: null, GameRelease.Fallout4, fixture.Plugins));
        Waits.Reached(
            () => index.Status.State != LoadOrderState.Reconciling && index.Status.IndexedPlugins.Any(p => p.Name == "Long.esp"),
            "Long.esp indexed");

        Assert.Equal(1, reads);
    }

    [Theory]
    [InlineData(typeof(InvalidOperationException))]
    [InlineData(typeof(OperationCanceledException))]
    public void IndexingThatThrowsPartway_CommitsNoPartialRows(Type thrownType)
    {
        using var fixture = new PluginFixtureBuilder("index-atomicity")
            .WithPlugin("Atomic.esp", mod =>
            {
                mod.Npcs.AddNew("AtomicNPC1");
                mod.Npcs.AddNew("AtomicNPC2");
                mod.Npcs.AddNew("AtomicNPC3");
            })
            .Build();
        var key = new PluginAddress("Atomic.esp", PluginOrigin.DataDirectory);
        using var index = Indexes.Reconciled(fixture, adapter: new PartwayAdapter(
            afterRecords: 2, () => throw Faults.Of(thrownType)));

        Assert.Contains(index.Status.Failures, f => f.Name == "Atomic.esp");
        Assert.DoesNotContain(index.Status.IndexedPlugins, p => p.Name == "Atomic.esp");
        Assert.Equal(0, index.CountOf(key, "npc_"));
        Assert.Empty(index.ListedIn(key));
        Assert.Empty(index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value().Items);
    }
}

public sealed partial class ProgressiveIndexingTests
{
    private static (OpenedIndex Index, GatedPluginAdapter Gate) OpenGatedIndex(LoadOrderHolder holder, string gateBefore)
    {
        var gate = new GatedPluginAdapter(gateBefore);
        return (Indexes.Open(holder, gate), gate);
    }

    private static ScatteredFixtureData ThreePlugins(string prefix) =>
        new PluginFixtureBuilder(prefix)
            .WithPlugin("Master.esm")
            .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
            .WithPlugin("B.esp", mod => mod.Npcs.AddNew("FromB"))
            .BuildScattered();

    [Fact]
    public async Task MidLoad_ThePluginsIndexedAnswer_AndTheRestReadPending_UntilTheSweepSettlesTheStatus()
    {
        var holder = new LoadOrderHolder();
        using var fx = ThreePlugins("sm-progressive");
        var (index, gate) = OpenGatedIndex(holder, gateBefore: "B.esp");
        using var _ = index;
        using var __ = gate;
        var a = new PluginAddress("A.esp", PluginOrigin.DataDirectory);
        var b = new PluginAddress("B.esp", PluginOrigin.DataDirectory);

        var load = Task.Run(() => index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4));
        await gate.WaitUntilParkedAsync();

        Assert.Equal((1, 0), (index.CountOf(a, "npc_"), index.CountOf(b, "npc_")));
        Assert.Equal(
            [("Master.esm", IndexOfPluginState.Indexed), ("A.esp", IndexOfPluginState.Indexed), ("B.esp", IndexOfPluginState.Pending)],
            index.Queries.GetPluginsIndexing().Value().Select(plugin => (plugin.Name, plugin.State)));
        var loading = index.Status;
        Assert.Equal(LoadOrderState.Reconciling, loading.State);
        Assert.Equal(3, loading.TotalPlugins);
        Assert.Equal(["Master.esm", "A.esp"], loading.IndexedPlugins.Select(p => p.Name));
        Assert.False(loading.ConflictsComputed);

        gate.Release();
        await load;

        Assert.Equal(1, index.CountOf(b, "npc_"));
        Assert.All(index.Queries.GetPluginsIndexing().Value(), plugin => Assert.Equal(IndexOfPluginState.Indexed, plugin.State));
        var ready = index.Status;
        Assert.Equal(LoadOrderState.Ready, ready.State);
        Assert.Equal(["Master.esm", "A.esp", "B.esp"], ready.IndexedPlugins.Select(p => p.Name));
        Assert.True(ready.ConflictsComputed);
        Assert.Empty(ready.Failures);
    }

    [Fact]
    public async Task APluginThatFailsToRead_IsAFailureWhileTheLoadRuns_AndAfter_AndTheRestLoad()
    {
        var holder = new LoadOrderHolder();
        using var fx = FourPlugins("sm-progressive-failure");

        using var gate = new GatedPluginAdapter(gateBefore: "B.esp", poisonPlugin: "A.esp");
        using var index = Indexes.Open(holder, gate);

        var load = Task.Run(() => index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4));
        await gate.WaitUntilParkedAsync();

        var status = index.Status;
        Assert.Equal(LoadOrderState.Reconciling, status.State);
        var failure = Assert.Single(status.Failures);
        Assert.Equal("A.esp", failure.Name);
        Assert.DoesNotContain(status.IndexedPlugins, p => p.Name == "C.esp");

        gate.Release();
        await load;

        Assert.Contains(index.Status.Failures, f => f.Name == "A.esp");
        Assert.DoesNotContain(index.Status.IndexedPlugins, p => p.Name == "A.esp");
        Assert.Equal(0, index.CountOf(new PluginAddress("A.esp", PluginOrigin.DataDirectory), "npc_"));
        Assert.Equal(1, index.CountOf(new PluginAddress("C.esp", PluginOrigin.DataDirectory), "npc_"));
    }

    private static ScatteredFixtureData FourPlugins(string prefix) =>
        new PluginFixtureBuilder(prefix)
            .WithPlugin("Master.esm")
            .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
            .WithPlugin("B.esp", mod => mod.Npcs.AddNew("FromB"))
            .WithPlugin("C.esp", mod => mod.Npcs.AddNew("FromC"))
            .BuildScattered();

    [Fact]
    public async Task UnloadMidLoad_EntersOnlyAfterTheLoadStops()
    {
        var holder = new LoadOrderHolder();
        using var fx = FourPlugins("sm-progressive-unload");
        var (index, gate) = OpenGatedIndex(holder, gateBefore: "B.esp");
        using var _ = index;
        using var __ = gate;
        var order = new ConcurrentQueue<string>();

        holder.Apply(SnapshotPlugins.Snapshot(fx.DataFolder, null, GameRelease.Fallout4, fx.Plugins));
        await gate.WaitUntilParkedAsync();

        using var unloadAttempting = new ManualResetEventSlim();
        var unload = Task.Run(() =>
        {
            unloadAttempting.Set();
            index.Dispose();
            order.Enqueue("unload-done");
        });
        Waits.Signalled(unloadAttempting.Wait, "the unload's attempt");

        gate.Release();
        order.Enqueue("gate-released");
        await unload;

        Assert.Equal(["gate-released", "unload-done"], order);
        Assert.Equal(IndexRefusal.NoLoadOrder, index.Queries.GetPlugins().Refused().Refusal);
        Assert.Equal(LoadOrderState.None, index.Status.State);
        Assert.DoesNotContain("C.esp", gate.Opened);
    }

    [Fact]
    public async Task ANewPluginInASnapshotArrivingMidReconcile_IsIndexed_AndTheParkedWorkSurvives()
    {
        var holder = new LoadOrderHolder();
        using var fx = new PluginFixtureBuilder("sm-progressive-arriving-plugin")
            .WithPlugin("Master.esm")
            .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
            .WithPlugin("B.esp", mod => mod.Npcs.AddNew("FromB"))
            .WithPlugin("C.esp", mod => mod.Npcs.AddNew("FromC"))
            .WithPlugin("Minted.esp", mod => mod.Npcs.AddNew("FromMinted"))
            .BuildScattered();
        var beforeTheCreate = fx.Plugins.Where(p => p.Name != "Minted.esp").ToList();
        var (index, gate) = OpenGatedIndex(holder, gateBefore: "B.esp");
        using var _ = index;
        using var __ = gate;

        var first = Task.Run(() => index.Reconcile(holder, fx.DataFolder, beforeTheCreate, GameRelease.Fallout4));
        await gate.WaitUntilParkedAsync();

        var second = Task.Run(() => index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4));
        Waits.Reached(() => holder.Current.Plugins.Count == 5, "the arriving snapshot reaching the holder");
        Assert.Equal(LoadOrderState.Reconciling, index.Status.State);
        Assert.Equal(0, index.CountOf(new PluginAddress("Minted.esp", PluginOrigin.DataDirectory), "npc_"));

        gate.Release();
        await first;
        await second;

        Assert.Equal(LoadOrderState.Ready, index.Status.State);
        Assert.True(index.Status.ConflictsComputed);
        Assert.Equal(
            ["Master.esm", "A.esp", "B.esp", "C.esp", "Minted.esp"],
            index.Status.IndexedPlugins.Select(p => p.Name));
        Assert.Equal(["Master.esm", "A.esp", "B.esp", "C.esp", "Minted.esp"], gate.Opened);
        Assert.Equal(1, index.CountOf(new PluginAddress("Minted.esp", PluginOrigin.DataDirectory), "npc_"));
        Assert.Equal(1, index.CountOf(new PluginAddress("A.esp", PluginOrigin.DataDirectory), "npc_"));
    }

    [Fact]
    public async Task ASecondLoadMidLoad_AnswersOnceTheFirstIsReleased_ReadsEachPluginOnce_AndTheResultIsWhollyTheSecond()
    {
        var holder = new LoadOrderHolder();
        using var fx = FourPlugins("sm-progressive-second-load");
        var (index, gate) = OpenGatedIndex(holder, gateBefore: "B.esp");
        using var _ = index;
        using var __ = gate;
        var order = new ConcurrentQueue<string>();

        var first = Task.Run(() => index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4));
        await gate.WaitUntilParkedAsync();

        using var secondAttempting = new ManualResetEventSlim();
        var second = Task.Run(() =>
        {
            secondAttempting.Set();
            index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);
            order.Enqueue("second-done");
        });
        Waits.Signalled(secondAttempting.Wait, "the second reconcile's attempt");

        gate.Release();
        order.Enqueue("gate-released");
        await first;
        await second;

        Assert.Equal(["gate-released", "second-done"], order);
        Assert.Equal(LoadOrderState.Ready, index.Status.State);
        Assert.Equal(["Master.esm", "A.esp", "B.esp", "C.esp"], index.Status.IndexedPlugins.Select(p => p.Name));
        Assert.True(index.Status.ConflictsComputed);
        Assert.Equal(["Master.esm", "A.esp", "B.esp", "C.esp"], gate.Opened);
        Assert.Equal(1, index.CountOf(new PluginAddress("C.esp", PluginOrigin.DataDirectory), "npc_"));
    }
}

public sealed partial class ReadMeetsSwapTests : IDisposable
{
    private const string Plugin = "Swapped.esp";

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("read-meets-swap")
        .WithPlugin(Plugin, mod => mod.Npcs.AddNew("SwappedNpc"))
        .Build();

    private readonly LoadOrderHolder _holder = new();
    private readonly ParkingSource _source = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly OpenedIndex _index;

    public ReadMeetsSwapTests()
    {
        _index = Indexes.Open(_holder, source: _source, notifications: _notifications);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _source.Dispose();
        _fixture.Dispose();
    }

    [Fact]
    public void ARead_OfAnIndexFileDuckDbInvalidated_ReopensTheIndex_ReportsItReconcilingMeanwhile_AndAnswersAgain()
    {
        IndexFiles.Invalidate(_fixture.InstanceRoot);
        var statusesBefore = _notifications.Notifications.Count;

        var refused = _index.Queries.GetPlugins().Refused();

        Assert.Equal(IndexRefusal.IndexNotReady, refused.Refusal);
        Assert.Contains("invalidated", refused.Message, StringComparison.Ordinal);
        Waits.Reached(() => _index.Status.State == LoadOrderState.Ready && _index.Queries.GetPlugins().Holds(out _, out _), "the reopened index");
        Assert.Contains(LoadOrderState.Reconciling, _notifications.Notifications.Skip(statusesBefore)
            .OfType<LoadOrderStatusNotification>().Select(n => n.Status.State));
        Assert.NotEmpty(_index.ListedIn(_fixture.Plugins.Single().Key));
    }

    [Fact]
    public async Task ARead_OfAnIndexFileDuckDbInvalidatedMidReconcile_ReopensTheIndex_OnceThatReconcileEnds()
    {
        using var data = new PluginFixtureBuilder("read-meets-invalidation-mid-reconcile")
            .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
            .WithPlugin("B.esp", mod => mod.Npcs.AddNew("FromB"))
            .Build();
        using var gate = new GatedPluginAdapter(gateBefore: "B.esp");
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, gate);
        holder.Apply(SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));
        await gate.WaitUntilParkedAsync();
        IndexFiles.Invalidate(data.InstanceRoot);

        var refused = index.Queries.GetPlugins().Refused();
        gate.Release();

        Assert.Contains("invalidated", refused.Message, StringComparison.Ordinal);
        Waits.Reached(() => index.Status.State == LoadOrderState.Ready, "the reopened index answering Ready");
        Assert.All(data.Plugins, plugin => Assert.NotEmpty(index.ListedIn(plugin.Key)));
    }
}

public sealed partial class ReadOutlivesTheDrainTests : IDisposable
{
    private const string Plugin = "Drained.esp";

    private const string SlowReadsOwnText = "steps(n)";

    private const string SecondsLongReadOnOneCore =
        $"WITH RECURSIVE {SlowReadsOwnText} AS (SELECT 1 UNION ALL SELECT n + 1 FROM steps WHERE n < 20000) SELECT count(*) AS n FROM steps";

    private const string NotReopened =
        "mEdit's record index was not reopened: a read of it was still open after 120s. It is retried at the next check of the disk.";

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("read-outlives-drain")
        .WithPlugin(Plugin, mod => mod.Npcs.AddNew("DrainedNpc"))
        .Build();

    private readonly LoadOrderHolder _holder = new();
    private readonly LeapingClock _clock = new();
    private readonly OpenedIndex _index;

    public ReadOutlivesTheDrainTests()
    {
        _index = OpenIndex(_holder);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _clock.StopLeaping();
        _index.Dispose();
        _fixture.Dispose();
    }

    private OpenedIndex OpenIndex(LoadOrderHolder holder, AbortingTreeSource? source = null) =>
        Indexes.Open(holder, new MutagenPluginAdapter(TimeProvider.System), timeProvider: _clock, source: source);

    private PluginAddress Key => _fixture.Plugins.Single().Key;

    private static bool AnswersEveryRow(OpenedIndex index, string sql)
    {
        if (!index.Queries.SelectRows(sql).Holds(out var rows, out _)) return false;
        using (rows) return rows.Rows().All(row => row.Holds(out _, out _));
    }

    private async Task<Task<bool>> AReadOutlivingEveryDrain(OpenedIndex index, string instanceRoot)
    {
        index.Queries.Selected("SELECT 1 AS n");
        IndexFiles.LogQueries(instanceRoot);
        var read = Task.Run(() => AnswersEveryRow(index, SecondsLongReadOnOneCore));
        await Waits.ReachedAsync(() => Task.FromResult(read.IsCompleted || IndexFiles.Started(instanceRoot, SlowReadsOwnText)), "the slow read starting");
        Assert.False(read.IsCompleted, "The slow read ended before the drain it is meant to outlive.");
        _clock.StartLeaping();
        return read;
    }

    private async Task ReadEnds(Task<bool> read)
    {
        _clock.StopLeaping();
        Assert.True(await read.WaitAsync(Waits.Patience), "The slow read was refused.");
    }

    private void AwaitNotReopened() =>
        Waits.Reached(() => _index.Status is { State: LoadOrderState.Failed, Message: NotReopened }, "the status saying the record index was not reopened");

    private void ReceiveTheFixture() =>
        _index.Receive(_holder, SnapshotPlugins.Snapshot(_fixture.DataFolder, _fixture.InstanceRoot, GameRelease.Fallout4, _fixture.Plugins));

    [Fact]
    public async Task AnArrivalOnTheSameFile_WhileAReadOutlivesTheDrain_OpensNoStoreBesideIt_UntilTheReadEnds()
    {
        var otherDataFolder = Directory.CreateDirectory(Path.Combine(_fixture.InstanceRoot, "OtherData")).FullName;
        var read = await AReadOutlivingEveryDrain(_index, _fixture.InstanceRoot);

        _index.Receive(_holder, SnapshotPlugins.Snapshot(otherDataFolder, _fixture.InstanceRoot, GameRelease.Fallout4, []));

        AwaitNotReopened();
        await ReadEnds(read);
        ReceiveTheFixture();
        Assert.Equal(LoadOrderState.Ready, _index.Status.State);
        Assert.NotEmpty(_index.ListedIn(Key));
    }

    [Fact]
    public async Task AnArrivalOnAnotherInstance_WhileAReadOutlivesTheDrain_OpensThatInstancesFile()
    {
        using var other = new PluginFixtureBuilder("read-outlives-drain-other").WithPlugin("Other.esp", mod => mod.Npcs.AddNew("OtherNpc")).Build();
        var read = await AReadOutlivingEveryDrain(_index, _fixture.InstanceRoot);

        _index.Receive(_holder, SnapshotPlugins.Snapshot(other.DataFolder, other.InstanceRoot, GameRelease.Fallout4, other.Plugins));

        Assert.Equal(LoadOrderState.Ready, _index.Status.State);
        Assert.NotEmpty(_index.ListedIn(other.Plugins.Single().Key));
        await ReadEnds(read);
    }

    [Fact]
    public async Task AStoreInvalidatedBeforeTheCheck_WhileAReadOutlivesTheDrain_SaysItWasNotReopened_NamingTheFatalError()
    {
        var read = await AReadOutlivingEveryDrain(_index, _fixture.InstanceRoot);
        IndexFiles.Invalidate(_fixture.InstanceRoot);

        _index.NextCheckThatMayFailUnsettledUntil(() => _index.Status.State == LoadOrderState.Failed, "the check's failed status");

        Assert.StartsWith("FATAL Error", _index.Status.Message, StringComparison.Ordinal);
        Assert.EndsWith($" {NotReopened}", _index.Status.Message, StringComparison.Ordinal);
        await ReadEnds(read);
    }

    [Fact]
    public async Task AReopenAfterTheFileIsInvalidated_WhileAReadOutlivesTheDrain_SaysOnceThatItWasNotReopened()
    {
        using var compiled = new PluginFixtureBuilder("read-outlives-drain-reopen")
            .WithPlugin("Tree.esp", mod => mod.Npcs.AddNew("TreeNpc"), origin: "TreeMod")
            .BuildScattered()
            .CompiledPlugin();
        var source = new AbortingTreeSource(compiled.InstanceRoot);
        var holder = new LoadOrderHolder();
        using var index = OpenIndex(holder, source);
        index.Reconcile(holder, compiled.DataFolder, [], GameRelease.Fallout4, compiled.InstanceRoot);
        var read = await AReadOutlivingEveryDrain(index, compiled.InstanceRoot);
        source.Arm();

        index.Reconcile(holder, compiled.DataFolder, compiled.Plugins, GameRelease.Fallout4, compiled.InstanceRoot);

        Assert.Equal(LoadOrderState.Failed, index.Status.State);
        Assert.EndsWith($" {NotReopened}", index.Status.Message);
        _clock.StopLeaping();
        await read.WaitAsync(Waits.Patience);
    }
}

public sealed partial class ReconcileDoorTests
{
    private static async Task ParkedCheckFinding(
        OpenedIndex index, GatedPluginAdapter gate, InMemoryNotificationPublisher notifications, LoadOrderEntry plugin)
    {
        var before = notifications.Notifications.Count;
        gate.ParkNextOpenOf(plugin.Name);
        PluginBinaries.Touch(plugin.Path);
        index.SignalChange();
        await gate.WaitUntilParkedAsync();
        gate.Release();
        Waits.Reached(() => notifications.Since(before).Any(n => Announcements.PluginChanged(plugin)(n)), "the parked check's announcement");
    }

    private static LoadOrderStatusNotification[] StatusesPublished(InMemoryNotificationPublisher notifications) =>
        [.. notifications.Notifications.OfType<LoadOrderStatusNotification>()];

    private static PluginFixtureData AReadThenB() => new PluginFixtureBuilder("cut-short-door")
        .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
        .WithPlugin("B.esp", mod =>
        {
            mod.Npcs.AddNew("FromB1");
            mod.Npcs.AddNew("FromB2");
        })
        .Build();

    private static readonly PluginAddress A = new("A.esp", PluginOrigin.DataDirectory);
    private static readonly PluginAddress B = new("B.esp", PluginOrigin.DataDirectory);

    [Fact]
    public void APluginWhoseReadRunsOutOfMemory_FailsToRead_WhileTheRestLand_AndIsNotReadAgainWhileItsBytesHold()
    {
        using var data = AReadThenB();
        var thrown = Faults.Of(typeof(OutOfMemoryException));
        var readsOfB = 0;
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, new PartwayAdapter(afterRecords: 1, () =>
        {
            Interlocked.Increment(ref readsOfB);
            throw thrown;
        }));
        index.Receive(holder, SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));
        Assert.Equal(LoadOrderState.Ready, index.Status.State);
        Assert.Contains(thrown.Message, Assert.Single(index.Status.Failures, f => f.Name == B.Name).Reason, StringComparison.Ordinal);
        Assert.NotEmpty(index.ListedIn(A));

        var rewrittenA = new Fallout4Mod(ModKey.FromFileName(A.Name), Fallout4Release.Fallout4);
        rewrittenA.Npcs.AddNew("FromARewritten");
        rewrittenA.WriteToBinary(data.Plugins.Single(p => p.Name == A.Name).Path);
        index.NextCheckThatMayFailUntil(() => index.ListedIn(A).Any(row => row.EditorId == "FromARewritten"), "A's rewritten record");

        Assert.Equal(1, Volatile.Read(ref readsOfB));
        Assert.Contains(index.Status.Failures, f => f.Name == B.Name);
    }

    [Fact]
    public void APluginWhoseReadAgainRunsOutOfMemory_FailsToRead()
    {
        using var data = AReadThenB();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, new PartwayAdapter(afterRecords: 1, Faults.InTurn(null, typeof(OutOfMemoryException))));
        index.Receive(holder, SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));

        PluginBinaries.Touch(data.Plugins.Single(p => p.Name == B.Name).Path);
        index.NextCheckThatMayFailUntil(() => index.Status.Failures.Any(f => f.Name == B.Name), "B's failure");

        Assert.Equal(LoadOrderState.Ready, index.Status.State);
        Assert.StartsWith("Could not read this plugin", index.Status.Failures.Single(f => f.Name == B.Name).Reason, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(typeof(InvalidOperationException))]
    [InlineData(typeof(OperationCanceledException))]
    public void APluginWhoseReadWasCutShort_IsReadByTheNextCheck_AndListed(Type thrownType)
    {
        using var data = AReadThenB();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, new PartwayAdapter(afterRecords: 1, Faults.InTurn(thrownType)));
        index.Receive(holder, SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));

        index.NextCheckUntil(() => index.Status.State == LoadOrderState.Ready, "the next check's ready status");

        Assert.Contains(B, index.Status.IndexedPlugins);
        Assert.Equal(2, index.CountOf(B, "npc_"));
    }

    [Fact]
    public void APluginReadAgain_IsListed_ThoughTheIndexFileIsInvalidatedAtTheNextPlugin()
    {
        using var data = new PluginFixtureBuilder("landed-before-throw-door")
            .WithPlugin("B.esp", mod =>
            {
                mod.Npcs.AddNew("FromB1");
                mod.Npcs.AddNew("FromB2");
            })
            .WithPlugin("C.esp", mod =>
            {
                mod.Npcs.AddNew("FromC1");
                mod.Npcs.AddNew("FromC2");
            })
            .Build();
        var holder = new LoadOrderHolder();
        Action failRead = () => throw Faults.Of(typeof(InvalidOperationException));
        Action abortCheckpoint = () => IndexFiles.AbortNextCheckpoint(data.InstanceRoot);
        var readB = failRead;
        var readC = failRead;
        var readCAgain = abortCheckpoint;
        using var index = Indexes.Open(holder, new PartwayAdapter(afterRecords: 1, Faults.InTurn(readB, readC, null, readCAgain)));

        index.Receive(holder, SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));

        index.Recovered(() => index.Status.IndexedPlugins.Contains(B), "the plugin read again listed");
        Assert.Equal(2, index.CountOf(B, "npc_"));
    }

    [Fact]
    public void AFailedReconcile_IsTriedAgain_ByAnEqualSnapshot()
    {
        using var data = new PluginFixtureBuilder("retry-door").WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA")).Build();
        var earlierHolder = new LoadOrderHolder();
        using (var earlier = Indexes.Open(earlierHolder))
            earlier.Reconcile(earlierHolder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        var blocker = Path.GetDirectoryName(IndexFiles.In(data.InstanceRoot))
            ?? throw new InvalidOperationException("The record index file sits in a folder.");
        Directory.Delete(blocker, recursive: true);
        File.WriteAllText(blocker, "not a folder");
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        var snapshot = SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins);
        index.Receive(holder, snapshot);
        Assert.Equal(LoadOrderState.Failed, index.Status.State);

        File.Delete(blocker);
        index.NextCheckUntil(() => index.Status.State == LoadOrderState.Ready, "the retried reconcile's ready status");
        Assert.NotEmpty(index.ListedIn(new PluginAddress("A.esp", PluginOrigin.DataDirectory)));
    }

    [Fact]
    public void AStatusThatFailsToPublish_StrandsNeitherTheReconcileNorTheNext()
    {
        using var data = new PluginFixtureBuilder("publish-fault-door").WithPlugin("A.esp").Build();
        var notifications = new InMemoryNotificationPublisher { FaultsOn = n => n is LoadOrderStatusNotification };
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, notifications: notifications);
        var first = holder.Apply(SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));
        index.AwaitVersion(first);
        notifications.FaultsOn = null;

        var second = holder.Apply(SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, []));

        Waits.Reached(() => index.Status.Version >= second && index.Status.State == LoadOrderState.Ready,
            "the next reconcile answering after a status failed to publish");
    }

    [Fact]
    public void AStatusWhosePublishFailed_IsToldAgainOnceTheFaultLifts_WithNoStatusChange()
    {
        using var data = new PluginFixtureBuilder("retold-door").WithPlugin("A.esp").Build();
        var notifications = new InMemoryNotificationPublisher
        {
            FaultsOn = n => n is LoadOrderStatusNotification { Status.State: LoadOrderState.Ready },
        };
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, notifications: notifications);
        var version = holder.Apply(SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));
        index.AwaitVersion(version);
        Waits.Reached(() => index.Status.State == LoadOrderState.Ready, "the ready state");
        notifications.FaultsOn = null;

        holder.Apply(holder.Current);

        Waits.Reached(() => StatusesPublished(notifications).LastOrDefault()?.Status.State == LoadOrderState.Ready,
            "the ready status being published once the fault lifted");
    }

    [Fact]
    public void AReconcileThatFails_IsAnsweredAsFailedStatus_WithTheReason_NotThrown_AndTriedOncePerEqualSnapshot()
    {
        using var data = new PluginFixtureBuilder("failed-door").WithPlugin("A.esp").Build();
        var notifications = new InMemoryNotificationPublisher();
        var holder = new LoadOrderHolder();
        using var opens = new GatedPluginAdapter();
        using var index = Indexes.Open(holder, opens, notifications: notifications);
        var version = index.Receive(holder, SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Oblivion, data.Plugins));
        Assert.Equal(LoadOrderState.Failed, index.Status.State);
        Assert.Equal(version, index.Status.Version);
        Assert.Contains("Oblivion", index.Status.Message, StringComparison.Ordinal);
        var published = Assert.Single(StatusesPublished(notifications)).Status;
        Assert.Equal((LoadOrderState.Failed, version, index.Status.Message), (published.State, published.Version, published.Message));
        var before = StatusesPublished(notifications).Length;

        index.NextCheckThatMayFailUnsettledUntil(() => StatusesPublished(notifications).Length > before, "the retried reconcile's failed status");
        index.Receive(holder, SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Oblivion, []));

        var retried = StatusesPublished(notifications)[before..];
        Assert.Equal(2, retried.Length);
        Assert.All(retried, n => Assert.Equal(LoadOrderState.Failed, n.Status.State));
        Assert.Equal(0, opens.OpenedTotal);
    }

    [Fact]
    public async Task AnIdenticalResend_AnswersTheVersionAlreadyReady_AndTheChecksAfterAnnounceOnlyWhatChangedOnDisk()
    {
        var holder = new LoadOrderHolder();
        using var fx = new PluginFixtureBuilder("no-op-door").WithPlugin("A.esp").Build();
        var notifications = new InMemoryNotificationPublisher();
        using var gate = new GatedPluginAdapter();
        using var index = Indexes.Open(holder, gate, notifications: notifications);
        var snapshot = SnapshotPlugins.Snapshot(fx.DataFolder, fx.InstanceRoot, GameRelease.Fallout4, fx.Plugins);
        var first = index.Receive(holder, snapshot);
        var before = notifications.Notifications.Count;

        holder.Apply(snapshot);
        await ParkedCheckFinding(index, gate, notifications, fx.Plugins[0]);
        var announced = index.AnnouncedByChecks(notifications, () => Announcements.Touched(fx.Plugins[0]));

        Assert.Equal(LoadOrderState.Ready, index.Status.State);
        Assert.Equal(first, index.Status.Version);
        Assert.All(notifications.Since(before).WithoutValidations(), n => Assert.True(Announcements.PluginChanged(fx.Plugins[0])(n)));
        Assert.Equal(2, announced.Count);
    }

    [Fact]
    public async Task AnArrivalsStatus_IsPublishedBeforeItsVersionIsAnswered()
    {
        var holder = new LoadOrderHolder();
        using var fx = new PluginFixtureBuilder("status-before-version").WithPlugin("A.esp").Build();
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Open(holder, notifications: notifications);
        var answered = index.Status.Version;
        var publishing = false;
        var release = new TaskCompletionSource();
        notifications.OnPublish = n =>
        {
            if (n is not LoadOrderStatusNotification status || status.Status.Version <= answered) return;
            Volatile.Write(ref publishing, true);
            release.Task.Wait();
        };

        try
        {
            var version = holder.Apply(SnapshotPlugins.Snapshot(fx.DataFolder, fx.InstanceRoot, GameRelease.Fallout4, fx.Plugins));
            Waits.Reached(() => Volatile.Read(ref publishing), "the arrival's status being published");
            var read = Task.Run(() => index.Status.Version);

            await Task.Delay(TimeSpan.FromMilliseconds(300));
            Assert.False(read.IsCompleted);
            release.TrySetResult();
            Assert.Equal(version, await read);
        }
        finally
        {
            release.TrySetResult();
        }
    }

    [Fact]
    public async Task AReconcileInFlight_FinishesThroughLaterArrivals_WhichFoldIntoOneMore()
    {
        using var fx = new PluginFixtureBuilder("folded-door")
            .WithPlugin("A.esp", mod => mod.Npcs.AddNew("FromA"))
            .WithPlugin("B.esp", mod => mod.Npcs.AddNew("FromB"))
            .BuildScattered();
        var log = new List<LogEntry>();
        using var loggerFactory = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider(log)));
        int Reconciles()
        {
            lock (log) return log.Count(e => e.Message.StartsWith("Reconciling load order", StringComparison.Ordinal));
        }
        var notifications = new InMemoryNotificationPublisher();
        var holder = new LoadOrderHolder();
        using var gate = new GatedPluginAdapter(gateBefore: "B.esp");
        using var index = Indexes.Open(holder, gate, loggerFactory: loggerFactory, notifications: notifications);
        var first = holder.Apply(SnapshotPlugins.Snapshot(fx.DataFolder, fx.InstanceRoot, GameRelease.Fallout4, fx.Plugins));
        await gate.WaitUntilParkedAsync();

        var second = holder.Apply(SnapshotPlugins.Snapshot(
            fx.DataFolder, fx.InstanceRoot, GameRelease.Fallout4, [fx.Plugins[0] with { Enabled = false }, .. fx.Plugins.Skip(1)]));
        holder.Apply(holder.Current);
        gate.Release();
        index.AwaitVersion(second);
        Waits.Reached(() => index.Status.State == LoadOrderState.Ready, "the reconcile after the arrivals");
        await Task.Delay(TimeSpan.FromMilliseconds(500));

        Assert.Contains(StatusesPublished(notifications), n => n.Status.State == LoadOrderState.Ready && n.Status.Version == first);
        Assert.Equal(2, Reconciles());
        Assert.Equal(second, index.Status.Version);
    }
}

public sealed class SlowPluginWarningTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _plugin;
    private readonly string _npc;
    private readonly FakeTimeProvider _clock = new(TimeProvider.System.GetUtcNow());
    private readonly LoadOrderHolder _holder = new();
    private readonly List<LogEntry> _log = [];
    private readonly ILoggerFactory _loggers;
    private readonly CountingTreeSource _source;
    private readonly OpenedIndex _index;

    public SlowPluginWarningTests()
    {
        string npc = "";
        _fixture = new PluginFixtureBuilder("slow-plugin-warning")
            .WithPlugin("Slow.esp", mod => npc = mod.Npcs.AddNew("SlowNpc").FormKey.ToString(), origin: "SlowMod")
            .BuildScattered();
        _plugin = _fixture.Plugins.Single();
        _npc = npc;
        SourceMods.Init(_plugin);
        _source = new CountingTreeSource(TestAdapters.Source(_clock));
        _loggers = LoggerFactory.Create(b => b.AddProvider(new CollectingLoggerProvider(_log)));
        _index = Indexes.Open(_holder, loggerFactory: _loggers, timeProvider: _clock, source: _source);
    }

    public void Dispose()
    {
        _index.Dispose();
        _loggers.Dispose();
        _fixture.Dispose();
    }

    private void ItsGitStatusTakes(int seconds) => _source.BeforeNextGitStatus = () => _clock.Advance(TimeSpan.FromSeconds(seconds));

    private void Launch() => _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

    private List<string> Warnings()
    {
        lock (_log) return [.. _log.Where(entry => entry.Level == LogLevel.Warning).Select(entry => entry.Message)];
    }

    [Theory]
    [InlineData(9, new string[0])]
    [InlineData(11, new[] { "Reading Slow.esp (SlowMod) took 11 s" })]
    public void AReadOfOnePlugin_IsWarnedOfPastTenSeconds(int seconds, string[] warned)
    {
        ItsGitStatusTakes(seconds);

        Launch();

        Assert.Equal(warned, Warnings());
    }

    [Fact]
    public void ACheckOfOnePlugin_IsWarnedOfPastTenSeconds()
    {
        Launch();
        _plugin.HandEdit(_index.DocumentOf(_npc, _plugin.Key), "\"SlowNpc\"", "\"Edited\"");
        ItsGitStatusTakes(11);

        _index.NextCheckUntil(() => _index.CopyIn(_npc, _plugin.Key)?.EditorId == "Edited", "the edit read");

        Assert.Equal(["Checking Slow.esp (SlowMod) took 11 s"], Warnings());
    }
}

public sealed partial class SourceIngestTests
{
    [Fact]
    public void APluginWhoseBinaryCannotBeOpened_TakesARefreshOfItsSourceWithoutThrowing()
    {
        File.WriteAllText(_entry.Path, "this is not a plugin");
        var partnerPath = Path.Combine(_fixture.DataFolder, "Partner.esp");
        PluginBinaries.Rewrite(partnerPath, mod => mod.Npcs.AddNew("PartnerNpc"));
        using var index = Indexes.Reconciled(
            _fixture.DataFolder,
            [.. _fixture.Plugins, new LoadOrderEntry("Partner.esp", partnerPath, PluginOrigin.DataDirectory, 1, Enabled: true, Winning: true)]);
        Assert.Contains(index.Status.Failures, f => f.Name == PluginName);
        PluginBinaries.Touch(partnerPath);

        index.NextCheckThatMayFail();

        Assert.Equal(LoadOrderState.Ready, index.Status.State);
        Assert.Contains(index.Status.Failures, f => f.Name == PluginName);
    }
}

public sealed class UnreadableBinaryTests : IDisposable
{
    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly OpenedIndex _index;
    private readonly ScratchDirectory _data = new("medit-unreadable-binary-data-");
    private readonly ScratchDirectory _instance = new("medit-unreadable-binary-instance-");
    private string _dataFolder => _data.Path;
    private string _instanceRoot => _instance.Path;
    private const string PluginName = "NonCompiledPlugin.esp";
    private const string Origin = "NonSourceMod";
    private readonly string _modFolder;
    private readonly string _pluginPath;

    public UnreadableBinaryTests()
    {
        _index = Indexes.Open(_holder, notifications: _notifications);
        _modFolder = Directory.CreateDirectory(Path.Combine(_instanceRoot, "mods", Origin)).FullName;
        _pluginPath = Path.Combine(_modFolder, PluginName);
    }

    public void Dispose()
    {
        _index.Dispose();
        _data.Dispose();
        _instance.Dispose();
    }

    private LoadOrderEntry Entry => new(PluginName, _pluginPath, Origin, 0, Enabled: true, Winning: true);

    private string OtherPluginPath => Path.Combine(_dataFolder, "Other.esp");

    private LoadOrderEntry OtherEntry => new("Other.esp", OtherPluginPath, PluginOrigin.DataDirectory, 1, Enabled: true, Winning: true);

    private static void WriteValidPlugin(string path)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        mod.Npcs.AddNew("FreshlyAppearedNpc");
        mod.WriteToBinary(path);
    }

    private void Reconcile(params LoadOrderEntry[] entries) =>
        _index.Reconcile(_holder, _dataFolder, entries, GameRelease.Fallout4, _instanceRoot);

    private void NonCompiledPluginOverAnUnreadableBinary()
    {
        WriteValidPlugin(_pluginPath);
        SourceMods.Init(_pluginPath);
        Reconcile(Entry);
        AnotherTool.Delete(Path.Combine(_modFolder, ".git"));
        File.WriteAllText(_pluginPath, "not a plugin");
        var other = new Fallout4Mod(ModKey.FromFileName("Other.esp"), Fallout4Release.Fallout4);
        other.Npcs.AddNew("OtherNpc");
        other.WriteToBinary(OtherPluginPath);
        Reconcile(Entry, OtherEntry);
    }

    [Fact]
    public void AReDerivationThatCannotReadTheBinary_FailsThatPluginAlone_AndTheRestLand()
    {
        NonCompiledPluginOverAnUnreadableBinary();

        Assert.Equal(LoadOrderState.Ready, _index.Status.State);
        Assert.Contains(_index.Status.Failures, f => f.Name == PluginName && f.Origin == Origin);
        Assert.Contains(_index.ListedIn(new PluginAddress("Other.esp", PluginOrigin.DataDirectory)),
            row => row.EditorId == "OtherNpc");
    }

    [Fact]
    public void ABinaryThatStillFailsToOpen_OnceItsBytesChange_PublishesStatus()
    {
        File.WriteAllText(_pluginPath, "not a plugin");
        Reconcile(Entry);
        var before = _notifications.Notifications.Count;

        File.WriteAllText(_pluginPath, "still not a plugin");
        _index.NextCheckThatMayFailUntil(
            () => _notifications.Since(before).OfType<LoadOrderStatusNotification>().Any(), "the status naming the failure again");

        var published = _notifications.Notifications.Skip(before).OfType<LoadOrderStatusNotification>().Last();
        Assert.Contains(published.Status.Failures, f => f.Name == PluginName);
    }
}

public sealed class ValidatingStatusTests : IDisposable
{
    private readonly PluginFixtureData _fixture;
    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly OpenedIndex _index;

    public ValidatingStatusTests()
    {
        _fixture = new PluginFixtureBuilder("validating-status").WithPlugin("Named.esp").Build();
        _index = Indexes.Open(_holder, notifications: _notifications);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private IEnumerable<LoadOrderStatus> StatusesSince(int count) =>
        _notifications.Notifications.Skip(count).OfType<LoadOrderStatusNotification>().Select(n => n.Status);

    private void AssertValidatingOnceAsked_AndNotOnceDone(Action signal)
    {
        var before = _notifications.Notifications.Count;

        signal();

        Waits.Reached(() => StatusesSince(before).Any(status => status.Validating), "a validating status");
        Waits.Reached(() => !_index.Status.Validating && !StatusesSince(before).Last().Validating, "the validation closing");
        Assert.Equal(LoadOrderState.Ready, _index.Status.State);
    }

    [Fact]
    public void AChangeNamingAPluginThatMovedNothing_PublishesAValidatingStatus_ThenOneThatIsNot() =>
        AssertValidatingOnceAsked_AndNotOnceDone(() => _index.SignalChange([_fixture.Plugins.Single().Key]));

    [Fact]
    public void ACheckOfTheWholeDisk_PublishesAValidatingStatus_ThenOneThatIsNot() =>
        AssertValidatingOnceAsked_AndNotOnceDone(() => _index.SignalChange());

    [Fact]
    public void WithNoChangeAsked_NoStatusIsValidating()
    {
        Assert.False(_index.Status.Validating);
        Assert.DoesNotContain(StatusesSince(0), status => status.Validating);
    }
}

public sealed class ValidationFaultTests : IDisposable
{
    private const string PluginName = "NonCompiledPlugin.esp";

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("validation-fault")
        .WithPlugin(PluginName, mod => mod.Npcs.AddNew("NonCompiledPluginNpc"), origin: "NonSourceMod")
        .BuildScattered();
    private readonly LoadOrderHolder _holder = new();
    private readonly List<LogEntry> _log = [];
    private readonly ILoggerFactory _loggerFactory;
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly OpenedIndex _index;

    public ValidationFaultTests()
    {
        _loggerFactory = LoggerFactory.Create(b => b.AddProvider(new CollectingLoggerProvider(_log)));
        var clock = new FakeTimeProvider(TimeProvider.System.GetUtcNow() + TimeSpan.FromHours(1));
        _index = Indexes.Open(_holder, loggerFactory: _loggerFactory, notifications: _notifications, timeProvider: clock);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _loggerFactory.Dispose();
        _fixture.Dispose();
    }

    private LoadOrderEntry Plugin => _fixture.Plugins.Single();

    private static bool IsPluginChanged(INotification notification) => notification is PluginChangedNotification;

    private void RewriteThePlugin(string editorId) =>
        PluginBinaries.Rewrite(Plugin.Path, mod => mod.Npcs.AddNew(editorId));

    private void ACheckFailed()
    {
        RewriteThePlugin("WrittenByAnotherTool");
        _index.NextCheckThatMayFailUntil(() => _index.Status.State == LoadOrderState.Failed, "the failed status");
    }

    [Theory]
    [InlineData(typeof(InvalidOperationException))]
    [InlineData(typeof(OutOfMemoryException))]
    [InlineData(typeof(OperationCanceledException))]
    public void AValidationThatFaultsOutright_ReachesTheOutput_AndFailsTheStatus(Type thrownType)
    {
        var thrown = Faults.Of(thrownType);
        _notifications.OnPublish = Faults.On(IsPluginChanged, thrown);

        ACheckFailed();

        lock (_log)
            Assert.Contains(_log, e => e.Level == LogLevel.Error && e.Exception?.Message == thrown.Message);
        Assert.Contains(thrown.Message, _index.Status.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void AFailedStatusWhosePublishFaults_IsPublishedOnceItCan()
    {
        var statusFault = Faults.InTurn(typeof(NotSupportedException));
        _notifications.OnPublish = Faults.On(IsPluginChanged, Faults.Of(typeof(InvalidOperationException)))
            + (notification => { if (notification is LoadOrderStatusNotification { Status.State: LoadOrderState.Failed }) statusFault(); });

        RewriteThePlugin("WrittenByAnotherTool");
        _index.SignalChange();

        Waits.Reached(
            () => _notifications.Notifications.OfType<LoadOrderStatusNotification>().Any(n => n.Status.State == LoadOrderState.Failed),
            "the failed status published");
    }

    [Fact]
    public void ACheckThatValidatesCleanly_ClearsTheFailureAnEarlierCheckSet()
    {
        _notifications.FaultsOn = IsPluginChanged;
        ACheckFailed();

        _notifications.FaultsOn = null;
        RewriteThePlugin("WrittenAgainByAnotherTool");

        _index.NextCheckUntil(
            () => _index.ListedIn(Plugin.Key).Any(row => row.EditorId == "WrittenAgainByAnotherTool"), "the second rewrite read");
        Assert.Equal(LoadOrderState.Ready, _index.Status.State);
    }
}

public sealed partial class WholeSetRefusalTests
{
    [Theory]
    [MemberData(nameof(EveryGuard))]
    public void WithNoLoadOrder_IsRefused_ForThereIsNothingToRead(string query)
    {
        using var index = Indexes.Open(new LoadOrderHolder());

        var refused = BehindAGuard[query](index.Queries);

        Assert.Equal(IndexRefusal.NoLoadOrder, refused.Refusal);
        Assert.Contains("No load order", refused.Message);
    }

    [Fact]
    public async Task WhileReconciling_AWholeSetReadAnswersWithWhatTheIndexHolds()
    {
        using var fixture = Fixture();
        var holder = new LoadOrderHolder();
        using var gate = new GatedPluginAdapter(gateBefore: "Later.esp");
        using var index = Indexes.Open(holder, gate);
        var load = Task.Run(() => index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4));
        await gate.WaitUntilParkedAsync();

        try
        {
            Assert.Equal(LoadOrderState.Reconciling, index.Status.State);
            Assert.Equal("FirstNpc", Assert.Single(index.Queries.Selected("SELECT editor_id FROM npc_")).GetProperty("editor_id").GetString());
        }
        finally
        {
            gate.Release();
            await load;
        }
    }

    [Theory]
    [MemberData(nameof(WholeSetGuard))]
    public void WhenTheIndexFailed_IsNotReady_ForTheSetWasNeverRead(string query)
    {
        using var fixture = Fixture();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Oblivion);
        Assert.Equal(LoadOrderState.Failed, index.Status.State);

        Assert.Equal(IndexRefusal.IndexNotReady, BehindTheWholeSetGuard[query](index.Queries).Refusal);
    }
}
