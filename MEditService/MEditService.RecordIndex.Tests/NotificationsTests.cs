using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests;

public sealed partial class CompiledHeaderFollowsFileTests
{
    [Fact]
    public void AHeaderThatReadsTheSame_AnnouncesNothingOfItsPlugin()
    {
        WriteBuilt(referencingMaster: false);

        var announced = SignalNamingBuiltAndTheBystanderUntilTheBystanderIsRead();

        Assert.DoesNotContain(announced, n => PluginChanged(_built)(n));
    }
}

public sealed class CompiledPluginProjectionTests
{
    [Fact]
    public void ARowsChangedNotification_IsPublishedOnceItsRowsLanded_AndNamesTheSequenceItLandedOn()
    {
        FormKey formKey = default;
        using var fixture = new PluginFixtureBuilder("compiled-plugin-projection")
            .WithPlugin("Fixture.esp", mod => formKey = mod.Npcs.AddNew("FixtureNpc").FormKey, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        var mod = fixture.Plugins.Single();
        var npc = formKey.ToString();
        var notifications = new InMemoryNotificationPublisher();
        OpenedIndex? opened = null;
        var seenWhenPublished = new List<(long Sequence, string? EditorId)>();
        notifications.OnPublish = n =>
        {
            if (n is RowsChangedNotification && opened is { } held) seenWhenPublished.Add((held.Sequence, held.CopyIn(npc, mod.Key)?.EditorId));
        };
        using var index = opened = Indexes.Reconciled(fixture, notifications: notifications);
        mod.HandEdit(index.DocumentOf(npc, mod.Key), "\"FixtureNpc\"", "\"RenamedByHand\"");
        PluginBinaries.Touch(mod.Path);

        index.NextCheckUntil(() => notifications.Notifications.Any(Announcements.RowsChanged(npc).Invoke), "the rows changed announcement");

        var landed = notifications.Notifications.OfType<RowsChangedNotification>().Single();
        Assert.Contains(npc, landed.Keys);
        Assert.Equal(index.Sequence, landed.Sequence);
        Assert.Equal((landed.Sequence, "RenamedByHand"), seenWhenPublished.Single());
    }
}

public sealed class EveryChangeIsNamedTests
{
    [Fact]
    public void ARecordWrittenInOnePlugin_IsNamedInEveryOtherPluginThatHoldsIt()
    {
        FormKey npc = default;
        using var fixture = new PluginFixtureBuilder("named-in-every-holder")
            .WithPlugin("Base.esm", mod => npc = mod.Npcs.AddNew("SharedNpc").FormKey, origin: "BaseMod")
            .WithPlugin("Over.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                mod.Npcs.Set(built.Single(m => m.ModKey.FileName == "Base.esm").Npcs.First(n => n.FormKey == npc).DeepCopy());
            }, origin: "OverMod")
            .BuildScattered()
            .CompiledPlugin();
        var (baseEntry, overEntry) = (fixture.Plugins[0], fixture.Plugins[1]);
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Reconciled(fixture, notifications: notifications);
        var formKey = npc.ToString();
        var before = notifications.Notifications.Count;
        overEntry.RenameByHand(index.DocumentOf(formKey, overEntry.Key), "EditedNpc");

        index.NextCheck();

        var named = notifications.Since(before).OfType<RowsChangedNotification>().ToList();
        Assert.Contains(named, n => n.Plugin.Equals(baseEntry.Key) && n.Keys.Contains(formKey));
        Assert.Contains(named, n => n.Plugin.Equals(overEntry.Key) && n.Keys.Contains(formKey));
        Assert.DoesNotContain(notifications.Since(before), n => n is RecordIndexChangedNotification);
    }

    [Fact]
    public void ActivatingAndDeactivatingAPlugin_NamesTheRecordsThatReferToItsRecords_OrSaysEverything()
    {
        FormKey target = default, referrer = default;
        using var fixture = new PluginFixtureBuilder("activation-names-referrers")
            .WithPlugin("Base.esp", mod => target = mod.Npcs.AddNew("Target").FormKey, origin: "BaseMod")
            .WithPlugin("Refers.esp", mod =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esp") });
                var referring = mod.Npcs.AddNew("Referrer");
                referring.Race.SetTo(target.ToLinkGetter<IRaceGetter>());
                referrer = referring.FormKey;
            }, origin: "RefersMod")
            .BuildScattered()
            .CompiledPlugin();
        var (baseEntry, refersEntry) = (fixture.Plugins[0], fixture.Plugins[1]);
        var notifications = new InMemoryNotificationPublisher();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, notifications: notifications);
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4);

        var before = notifications.Notifications.Count;
        index.Reconcile(holder, fixture.DataFolder, [baseEntry with { Enabled = false }, refersEntry], GameRelease.Fallout4);
        var deactivated = notifications.Since(before).ToList();
        before = notifications.Notifications.Count;
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4);
        var activated = notifications.Since(before).ToList();

        Assert.True(NamesTheReferrerOrSaysEverything(deactivated, refersEntry.Key, referrer.ToString()), "deactivated");
        Assert.True(NamesTheReferrerOrSaysEverything(activated, refersEntry.Key, referrer.ToString()), "activated");
    }

    [Fact]
    public void AColdLoad_NamesEachPluginItReadWhole_AndSaysEverythingOnce_AtTheSequenceItLandedOn()
    {
        using var fixture = new PluginFixtureBuilder("cold-load-names-plugins")
            .WithPlugin("One.esp", mod => mod.Npcs.AddNew("OneNpc"), origin: "OneMod")
            .WithPlugin("Two.esp", mod => mod.Npcs.AddNew("TwoNpc"), origin: "TwoMod")
            .BuildScattered()
            .CompiledPlugin();
        var notifications = new InMemoryNotificationPublisher();

        using var index = Indexes.Reconciled(fixture, notifications: notifications);

        Assert.Equal(index.Sequence, Assert.Single(notifications.Notifications.OfType<RecordIndexChangedNotification>()).Sequence);
        Assert.Contains(notifications.Notifications, Announcements.PluginChanged(fixture.Plugins[0]));
        Assert.Contains(notifications.Notifications, Announcements.PluginChanged(fixture.Plugins[1]));
    }

    [Fact]
    public void ABuildRewritingABinaryAlone_NamesItsPlugin_AndSaysNotEverything()
    {
        using var fixture = ACompiledPlugin("build-alone");
        var entry = fixture.Plugins.Single();
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Reconciled(fixture, notifications: notifications);
        var before = notifications.Notifications.Count;

        PluginBinaries.Touch(entry.Path);
        index.NextCheckUntil(() => notifications.Since(before).Any(Announcements.PluginChanged(entry).Invoke), "the rewritten binary named");

        Assert.Contains(notifications.Since(before), Announcements.PluginChanged(entry));
        Assert.DoesNotContain(notifications.Since(before), n => n is RecordIndexChangedNotification);
    }

    [Fact]
    public void ABuildRewritingABinary_IsToldBesideRowsNamedInTheSameCheck()
    {
        using var fixture = ACompiledPlugin("build-beside-rows");
        var entry = fixture.Plugins.Single();
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Reconciled(fixture, notifications: notifications);
        var before = notifications.Notifications.Count;

        PluginBinaries.Touch(entry.Path);
        var rows = entry.RenamedByHand(index);
        index.NextCheckUntil(() => notifications.Since(before).Any(Announcements.PluginChanged(entry).Invoke), "the rewritten binary named");

        Assert.Contains(notifications.Since(before), Announcements.PluginChanged(entry));
        Assert.Contains(notifications.Since(before), n => rows(n));
        Assert.DoesNotContain(notifications.Since(before), n => n is RecordIndexChangedNotification);
    }

    [Fact]
    public void AWholePluginReadAgainWithNoRecordMoved_NamesNoRowOfAnyPlugin()
    {
        using var fixture = TwoPluginsHoldingOneRecord("reread-moves-nothing");
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Reconciled(fixture, notifications: notifications);
        var before = notifications.Notifications.Count;

        PluginBinaries.Touch(fixture.Plugins[1].Path);
        index.NextCheck();

        Assert.Contains(notifications.Since(before), Announcements.PluginChanged(fixture.Plugins[1]));
        Assert.DoesNotContain(notifications.Since(before), n => n is RowsChangedNotification);
    }

    private static ScatteredFixtureData ACompiledPlugin(string name) =>
        new PluginFixtureBuilder(name)
            .WithPlugin("Fixture.esp", mod => mod.Npcs.AddNew("FixtureNpc"), origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();

    private static ScatteredFixtureData TwoPluginsHoldingOneRecord(string name)
    {
        FormKey npc = default;
        return new PluginFixtureBuilder(name)
            .WithPlugin("Base.esm", mod => npc = mod.Npcs.AddNew("SharedNpc").FormKey, origin: "BaseMod")
            .WithPlugin("Over.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                mod.Npcs.Set(built.Single(m => m.ModKey.FileName == "Base.esm").Npcs.First(n => n.FormKey == npc).DeepCopy());
            }, origin: "OverMod")
            .BuildScattered();
    }

    private static bool NamesTheReferrerOrSaysEverything(IEnumerable<INotification> announced, PluginAddress plugin, string formKey) =>
        announced.Any(n => n is RecordIndexChangedNotification
            || n is RowsChangedNotification rows && rows.Plugin.Equals(plugin) && rows.Keys.Contains(formKey));
}

public sealed class IndexAnnouncementTests : IDisposable
{
    private const string PluginName = "Watched.esp";
    private const string Origin = "WatchedMod";
    private static readonly PluginAddress Key = new(PluginName, Origin);

    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;
    private readonly ScratchDirectory _dataFolder = new("medit-announce-data-");
    private readonly ScratchDirectory _instanceRoot = new("medit-announce-instance-");
    private readonly string _pluginPath;

    public IndexAnnouncementTests()
    {
        _index = Indexes.Open(_holder, notifications: _notifications);
        var modFolder = Directory.CreateDirectory(Path.Combine(_instanceRoot, "mods", Origin)).FullName;
        _pluginPath = Path.Combine(modFolder, PluginName);
    }

    public void Dispose()
    {
        _index.Dispose();
        _dataFolder.Dispose();
        _instanceRoot.Dispose();
    }

    private LoadOrderEntry Entry => new(PluginName, _pluginPath, Origin, 0, Enabled: true, Winning: true);

    private static void WriteValidPlugin(string path)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        mod.Npcs.AddNew("WatchedNpc");
        mod.WriteToBinary(path);
    }

    private void ReconcileHeld() => _index.Reconcile(_holder, _dataFolder, [Entry], GameRelease.Fallout4, _instanceRoot);

    [Fact]
    public void ABinaryReDerived_AnnouncesPluginChangedOnce_AtTheSequenceItLandedOn()
    {
        WriteValidPlugin(_pluginPath);
        ReconcileHeld();
        var before = _notifications.Notifications.Count;

        PluginBinaries.Touch(_pluginPath);
        _index.NextCheck();

        var changed = Assert.Single(_notifications.Since(before).OfType<PluginChangedNotification>());
        Assert.Equal(Key, changed.Plugin);
        Assert.Equal(_index.Sequence, changed.Sequence);
    }

    [Fact]
    public void ABinaryGoneWhileTheIndexWasClosed_HasItsRowsRemoved_AndIsAnnouncedAsChanged_WhenTheIndexReopens()
    {
        WriteValidPlugin(_pluginPath);
        ReconcileHeld();
        _index.Dispose();
        File.Delete(_pluginPath);
        var notifications = new InMemoryNotificationPublisher();
        var holder = new LoadOrderHolder();
        using var reopened = Indexes.Open(holder, notifications: notifications);

        reopened.Reconcile(holder, _dataFolder, [Entry], GameRelease.Fallout4, _instanceRoot);

        Assert.Empty(reopened.ListedIn(Key));
        Assert.Contains(notifications.Notifications.OfType<PluginChangedNotification>(), changed => changed.Plugin.Equals(Key));
    }
}

public sealed class RowsChangedNotificationTests
{
    [Fact]
    public void ADeletedRecord_IsAnnouncedWithTheRecordsOfCompiledPluginsThatReferToIt()
    {
        FormKey target = default;
        FormKey referrer = default;
        using var fixture = new PluginFixtureBuilder("rows-changed-referrers")
            .WithPlugin("Fixture.esp", mod =>
            {
                target = mod.Npcs.AddNew("Target").FormKey;
                var referring = mod.Npcs.AddNew("Referrer");
                referring.Race.SetTo(target);
                referrer = referring.FormKey;
                mod.Npcs.AddNew("Bystander");
            }, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        var entry = fixture.Plugins.Single();
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Reconciled(fixture, notifications: notifications);
        File.Delete(entry.SourceFileOf(index.DocumentOf(target.ToString(), entry.Key)));

        index.NextCheck();

        var notification = Assert.Single(notifications.Notifications.OfType<RowsChangedNotification>());
        Assert.Equal(new[] { target.ToString(), referrer.ToString() }.Order(StringComparer.Ordinal), notification.Keys.Order(StringComparer.Ordinal));
    }

    private static (ScatteredFixtureData Fixture, LoadOrderEntry Entry, InMemoryNotificationPublisher Notifications, OpenedIndex Index, FormKey Target, FormKey Referrer) ReferrerOfATarget(string name, string? refersTo = null)
    {
        FormKey target = default, referrer = default;
        var fixture = new PluginFixtureBuilder(name)
            .WithPlugin("Fixture.esp", mod =>
            {
                target = mod.Npcs.AddNew("Target").FormKey;
                var referring = mod.Npcs.AddNew("Referrer");
                referring.Race.SetTo(refersTo is null ? target : FormKey.Factory(refersTo));
                referrer = referring.FormKey;
            }, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        var notifications = new InMemoryNotificationPublisher();
        var index = Indexes.Reconciled(fixture, notifications: notifications);
        return (fixture, fixture.Plugins.Single(), notifications, index, target, referrer);
    }

    [Fact]
    public void AContentEditOfARecord_NamesNoRecordThatReferToIt()
    {
        var (fixture, entry, notifications, index, target, referrer) = ReferrerOfATarget("rows-changed-edit-referrers");
        using var _ = fixture;
        using var __ = index;
        entry.HandEdit(index.DocumentOf(target.ToString(), entry.Key), "\"Target\"", "\"Edited\"");

        index.NextCheck();

        var notification = Assert.Single(notifications.Notifications.OfType<RowsChangedNotification>());
        Assert.Equal([target.ToString()], notification.Keys);
        Assert.DoesNotContain(referrer.ToString(), notification.Keys);
    }

    [Fact]
    public void ARecordAdded_IsAnnouncedWithTheRecordsThatReferToItBeforeItExisted()
    {
        const string Added = "000F00:Fixture.esp";
        var (fixture, entry, notifications, index, target, referrer) = ReferrerOfATarget("rows-changed-add-referrers", Added);
        using var _ = fixture;
        using var __ = index;
        GainACopyOfARecordUnderAFormKeyNeitherRefHolds(entry, index, target.ToString());

        index.NextCheck();

        var notification = Assert.Single(notifications.Notifications.OfType<RowsChangedNotification>());
        Assert.Equal(new[] { Added, referrer.ToString() }.Order(StringComparer.Ordinal), notification.Keys.Order(StringComparer.Ordinal));
    }

    [Fact]
    public void ValidatingAKeyNeitherRefHolds_NamesItAndEveryRowThatMoved_AndNoOtherRow()
    {
        var (fixture, entry, notifications, index, moved, still) = TwoNpcs("rows-changed-gained");
        using var _ = fixture;
        using var __ = index;
        var gained = GainACopyOfARecordUnderAFormKeyNeitherRefHolds(entry, index, moved.ToString());
        entry.RenameByHand(index.DocumentOf(moved.ToString(), entry.Key), "EditedNpc");

        var loaded = notifications.Notifications.Count;

        index.NextCheck();

        var notification = Assert.Single(notifications.Notifications.OfType<RowsChangedNotification>());
        Assert.Equal(entry.Key, notification.Plugin);
        Assert.Equal([moved.ToString(), gained], notification.Keys.Order(StringComparer.Ordinal));
        Assert.DoesNotContain(still.ToString(), notification.Keys);
        Assert.Equal(index.Sequence, notification.Sequence);
        Assert.Empty(notifications.Since(loaded).OfType<PluginChangedNotification>());
        Assert.NotNull(index.CopyIn(gained, entry.Key));
    }

    [Fact]
    public void ADocumentSavedAfterTheCheckReadTheStamps_IsNotNamedUntilACheckHoldsItsRow()
    {
        var source = new CountingTreeSource(TestAdapters.Source());
        var notifications = new InMemoryNotificationPublisher();
        FormKey template = default;
        using var fixture = new PluginFixtureBuilder("rows-changed-saved-mid-check")
            .WithPlugin("Fixture.esp", mod => template = mod.Npcs.AddNew("TemplateNpc").FormKey, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        var entry = fixture.Plugins.Single();
        using var index = Indexes.Reconciled(fixture, notifications: notifications, source: source);
        var gained = $"000F00:{entry.Name}";
        var heldWhenNamed = new System.Collections.Concurrent.ConcurrentQueue<bool>();
        notifications.OnPublish = n =>
        {
            if (Announcements.RowsChanged(gained)(n)) heldWhenNamed.Enqueue(index.CopyIn(gained, entry.Key) is not null);
        };
        source.BeforeNextGitStatus = () => GainACopyOfARecordUnderAFormKeyNeitherRefHolds(entry, index, template.ToString());
        entry.Git("commit", "--allow-empty", "--quiet", "-m", "Moves HEAD, so the next check asks git again");

        var asked = source.GitStatusAsked;
        index.NextCheckUnsettledUntil(() => source.GitStatusAsked > asked, "git asked what the tree changed");
        index.NextCheckUntil(() => !heldWhenNamed.IsEmpty, "the gained record named");

        Assert.All(heldWhenNamed, Assert.True);
    }

    private static (ScatteredFixtureData Fixture, LoadOrderEntry Entry, InMemoryNotificationPublisher Notifications,
        OpenedIndex Index, FormKey Moved, FormKey Still) TwoNpcs(string name)
    {
        FormKey moved = default, still = default;
        var fixture = new PluginFixtureBuilder(name)
            .WithPlugin("Fixture.esp", mod =>
            {
                moved = mod.Npcs.AddNew("MovedNpc").FormKey;
                still = mod.Npcs.AddNew("StillNpc").FormKey;
            }, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        var notifications = new InMemoryNotificationPublisher();
        var index = Indexes.Reconciled(fixture, notifications: notifications);
        return (fixture, fixture.Plugins.Single(), notifications, index, moved, still);
    }

    private static string GainACopyOfARecordUnderAFormKeyNeitherRefHolds(LoadOrderEntry entry, OpenedIndex index, string template)
    {
        var gained = $"000F00:{entry.Name}";
        var document = index.DocumentOf(template, entry.Key);
        SourceMods.RepositoryOf(entry).Put(entry.Key, new SourceDocument(
            gained, document.RecordType, "GainedNpc",
            index.BodyOf(template, entry.Key).Replace(template, gained, StringComparison.Ordinal)
                .Replace($"\"{document.EditorId}\"", "\"GainedNpc\"", StringComparison.Ordinal))).Wrote();
        return gained;
    }

    [Fact]
    public void ProjectingAContainersDocument_NamesTheContainerAndTheEmbeddedChildWhoseRowsChanged_AndNotTheUntouchedSibling()
    {
        var notifications = new InMemoryNotificationPublisher();
        using var fixture = new IndexedContainerMod(notifications);

        var ownersDocumentHoldingTheChildWithNoFileOfItsOwn = fixture.Mod.SourceFileContaining(ContainerModPlugin.TemporaryRefEditorId);
        File.WriteAllText(
            ownersDocumentHoldingTheChildWithNoFileOfItsOwn,
            File.ReadAllText(ownersDocumentHoldingTheChildWithNoFileOfItsOwn).Replace(
                $"\"{ContainerModPlugin.TemporaryRefEditorId}\"", "\"RenamedByHand\"", StringComparison.Ordinal));

        fixture.Index.NextCheck();

        var rowsChanged = notifications.Notifications.OfType<RowsChangedNotification>().Last();
        Assert.Contains(fixture.EmbedCell, rowsChanged.Keys);
        Assert.Contains(fixture.TemporaryRef, rowsChanged.Keys);
        Assert.DoesNotContain(fixture.PersistentRef, rowsChanged.Keys);
    }
}

public sealed partial class SourceIngestParityTests
{
    [Fact]
    public void AFreshlyIngestedRealPlugin_ValidatesClean_AndAnnouncesNothingOfIt()
    {
        using var scratch = new ScratchDirectory("medit-source-parity-validates-");
        var partnerPath = Path.Combine(scratch, "Partner.esp");
        PluginBinaries.Rewrite(partnerPath, mod => mod.Npcs.AddNew("PartnerNpc"));
        var partner = new LoadOrderEntry("Partner.esp", partnerPath, "PartnerMod", 1, Enabled: true, Winning: true);
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Reconciled(
            scratch,
            [
                new LoadOrderEntry(RealDataPlugin.PluginFileName, Path.Combine(fixture.ModFolder, RealDataPlugin.PluginFileName), SourceParityFixture.Origin, 0, Enabled: true, Winning: true),
                partner,
            ],
            Directory.CreateDirectory(Path.Combine(scratch, "instance")).FullName,
            notifications: notifications);

        var announced = index.AnnouncedByChecks(notifications, () => Announcements.Touched(partner));

        Assert.All(announced, n => Assert.True(Announcements.PluginChanged(partner)(n)));
        Assert.Empty(index.Status.Failures);
    }
}

public sealed partial class ValidateByStampsTests
{
    [Fact]
    public void ADirtyDocumentUnchangedSinceTheLastValidation_IsNotAnnouncedAgain()
    {
        _mod.HandEdit(Npc, "\"FixtureNpc\"", "\"RenamedByHand\"");
        _index.NextCheck();

        var announced = _index.AnnouncedByChecks(_notifications, () => _partner.RenamedByHand(_index));

        Assert.DoesNotContain(announced, Announcements.RowsChanged(_npc));
        Assert.DoesNotContain(announced, Announcements.PluginChanged(_mod));
    }

    [Fact]
    public void AnExteriorCellsDocument_IsADocumentTheRowsWereDerivedFrom_SoAQuietValidationLeavesItsPluginAlone()
    {
        var announced = _index.AnnouncedByChecks(_notifications, () => _partner.RenamedByHand(_index));

        Assert.DoesNotContain(announced, Announcements.PluginChanged(_mod));
    }
}
