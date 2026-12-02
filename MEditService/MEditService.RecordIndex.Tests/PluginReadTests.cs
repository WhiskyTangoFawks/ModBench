using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using Noggog;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;
using static Mutagen.Bethesda.Starfield.StarfieldModBinaryTranslationMixIn;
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

public class HeaderIndexingTests
{
    private static object? FieldValueOf(RecordDetail doc, string name) =>
        doc.Fields.Single(f => f.Metadata.Name == name).Value;

    private static PluginFixtureData OnePlugin(string prefix, string name, Action<Fallout4Mod>? configure = null) =>
        new PluginFixtureBuilder(prefix)
            .WithPlugin(name, configure)
            .Build();

    private static List<string> MastersOf(RecordDetail header) =>
        [.. Assert.IsType<JsonElement>(FieldValueOf(header, "MasterReferences")).EnumerateArray()
            .Select(e => e.GetProperty("Master").GetString() ?? "")];

    private static RecordDetail Header(OpenedIndex index, string name) =>
        index.DocumentOf(PluginHeader.FormKeyFor(ModKey.FromFileName(name)), new PluginAddress(name, PluginOrigin.DataDirectory));

    private static IReadOnlyList<RecordSummary> HeaderRows(OpenedIndex index, PluginAddress? plugin = null, string? search = null) =>
        index.Queries.GetRecords([PluginHeader.RecordType], plugin, search, limit: 10, offset: 0).Value().Items;

    [Fact]
    public void AFo4Plugin_HasAHeaderDocument_WithSyntheticFormKeyAndHeaderType()
    {
        using var fixture = OnePlugin("header-row", "HeaderTest.esp");
        using var index = Indexes.Reconciled(fixture);

        var header = Header(index, "HeaderTest.esp");

        Assert.Equal("000000:HeaderTest.esp", header.FormKey);
        Assert.Equal("header", header.RecordType);
        Assert.Null(header.EditorId);
        var row = Assert.Single(HeaderRows(index, new PluginAddress(header.Plugin, header.Origin), header.FormKey));
        Assert.Equal(WorkingTreeState.None, row.WorkingTreeState);
    }

    [Fact]
    public void TheHeaderDocumentsBody_IsTheRootDocument()
    {
        using var fixture = OnePlugin("header-body", "BodyTest.esp", mod => mod.ModHeader.Author = "Vault Dweller");
        using var index = Indexes.Reconciled(fixture);

        var body = index.BodyOf("000000:BodyTest.esp", new PluginAddress("BodyTest.esp", PluginOrigin.DataDirectory));

        Assert.Contains("\"ModKey\": \"BodyTest.esp\"", body, StringComparison.Ordinal);
        Assert.Contains("\"GameRelease\": \"Fallout4\"", body, StringComparison.Ordinal);
        Assert.Contains("\"ModHeader\"", body, StringComparison.Ordinal);
        Assert.Contains("\"Author\": \"Vault Dweller\"", body, StringComparison.Ordinal);

        index.SetFilter("SELECT form_key FROM header WHERE \"Author\" = 'Vault Dweller'", "filter.sql");
        Assert.Single(HeaderRows(index));
        index.SetFilter("SELECT form_key FROM records WHERE record_type = 'header' AND json_extract_string(body, '$.Author') = 'Vault Dweller'", "filter.sql");
        Assert.Empty(HeaderRows(index));
    }

    [Fact]
    public void TheHeadersMastersField_ListsTheMastersItsRecordsRequire_InLoadOrder()
    {
        using var fixture = new PluginFixtureBuilder("header-masters")
            .WithPlugin("Zeta.esm", mod => mod.Npcs.AddNew("ZetaNpc"))
            .WithPlugin("Alpha.esm", mod => mod.Keywords.AddNew("AlphaKeyword"))
            .WithPlugin("MastersTest.esp", (mod, masters) =>
            {
                var overridden = mod.Npcs.GetOrAddAsOverride(masters[0].Npcs.Single());
                overridden.Keywords = [masters[1].Keywords.Single().ToLink()];
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        Assert.Equal(["Zeta.esm", "Alpha.esm"], MastersOf(Header(index, "MastersTest.esp")));
    }

    [Fact]
    public void TheHeadersMastersField_LeavesOutAMasterTheBinaryListsButNoRecordRequires()
    {
        using var fixture = new PluginFixtureBuilder("header-unrequired-master")
            .WithPlugin("Required.esm", mod => mod.Npcs.AddNew("RequiredNpc"))
            .WithPlugin("Unrequired.esm")
            .WithPlugin(
                "MastersTest.esp",
                (mod, masters) =>
                {
                    mod.Npcs.GetOrAddAsOverride(masters[0].Npcs.Single());
                    mod.ModHeader.MasterReferences.Add(new MasterReference { Master = masters[0].ModKey });
                    mod.ModHeader.MasterReferences.Add(new MasterReference { Master = masters[1].ModKey });
                },
                writeParams: new BinaryWriteParameters { MastersListContent = MastersListContentOption.NoCheck })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        Assert.Equal(["Required.esm"], MastersOf(Header(index, "MastersTest.esp")));
    }

    [Fact]
    public void TheHeadersMastersField_FollowsTheWorkingTree_OfACompiledPlugin()
    {
        using var fixture = new PluginFixtureBuilder("header-masters-compiled-plugin")
            .WithPlugin("Kept.esm", mod => mod.Npcs.AddNew("KeptNpc"), origin: "KeptMod")
            .WithPlugin("Dropped.esm", mod => mod.Npcs.AddNew("DroppedNpc"), origin: "DroppedMod")
            .WithPlugin(
                "MastersTest.esp",
                (mod, masters) =>
                {
                    foreach (var master in masters) mod.Npcs.GetOrAddAsOverride(master.Npcs.Single());
                },
                origin: "MastersTestMod")
            .BuildScattered()
            .CompiledPlugin();
        using var index = Indexes.Reconciled(fixture);
        var plugin = fixture.Plugins.Single(p => p.Name == "MastersTest.esp");
        var header = PluginHeader.FormKeyFor(ModKey.FromFileName(plugin.Name));
        Assert.Equal(["Kept.esm", "Dropped.esm"], MastersOf(index.DocumentOf(header, plugin.Key)));

        var droppedOverride = index.ListedIn(plugin.Key).Single(d => d.EditorId == "DroppedNpc");
        index.Delete(plugin, index.DocumentOf(droppedOverride.FormKey, plugin.Key));

        Assert.Equal(["Kept.esm"], MastersOf(index.DocumentOf(header, plugin.Key)));
    }

    [Fact]
    public void TheHeadersMastersField_GainsAMasterAnEditedRecordLinksTo()
    {
        using var fixture = new PluginFixtureBuilder("header-masters-edited")
            .WithPlugin("Kept.esm", mod =>
            {
                mod.Npcs.AddNew("KeptNpc");
                mod.Keywords.AddNew("KeptKeyword");
            }, origin: "KeptMod")
            .WithPlugin("Linked.esm", mod => mod.Keywords.AddNew("LinkedKeyword"), origin: "LinkedMod")
            .WithPlugin(
                "MastersTest.esp",
                (mod, masters) => mod.Npcs.GetOrAddAsOverride(masters[0].Npcs.Single()).Keywords = [masters[0].Keywords.Single().ToLink()],
                origin: "MastersTestMod")
            .BuildScattered()
            .CompiledPlugin();
        using var index = Indexes.Reconciled(fixture);
        var plugin = fixture.Plugins.Single(p => p.Name == "MastersTest.esp");
        var keptKeyword = index.ListedIn(fixture.Plugins.Single(p => p.Name == "Kept.esm").Key).Single(d => d.EditorId == "KeptKeyword");
        var linkedKeyword = index.ListedIn(fixture.Plugins.Single(p => p.Name == "Linked.esm").Key).Single(d => d.EditorId == "LinkedKeyword");
        var npc = index.DocumentOf(index.ListedIn(plugin.Key).Single(d => d.EditorId == "KeptNpc").FormKey, plugin.Key);

        index.Edit(plugin, npc, plugin.SourceTextOf(npc).Replace(keptKeyword.FormKey, linkedKeyword.FormKey, StringComparison.Ordinal));

        Assert.Equal(
            ["Kept.esm", "Linked.esm"],
            MastersOf(index.DocumentOf(PluginHeader.FormKeyFor(ModKey.FromFileName(plugin.Name)), plugin.Key)));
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

public sealed class IndexVisibilityTests
{
    private const int RecordsPerIngestBatch = 2048;
    private const int NpcCount = RecordsPerIngestBatch + 1;
    private static readonly TimeSpan ReadBound = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan PauseBound = TimeSpan.FromSeconds(30);

    [Fact]
    public async Task AReadDuringIndexing_IsServed_AndNeverSeesAPartiallyIndexedPlugin()
    {
        using var fixture = new PluginFixtureBuilder("idx-vis")
            .WithPlugin("Big.esp", mod =>
            {
                for (int i = 0; i < NpcCount; i++) mod.Npcs.AddNew($"Npc{i:D4}");
            })
            .Build();
        var key = new PluginAddress("Big.esp", PluginOrigin.DataDirectory);
        var holder = new LoadOrderHolder();
        using var ingestPaused = new SemaphoreSlim(0, 1);
        using var ingestResumed = new SemaphoreSlim(0, 1);
        using var index = Indexes.Open(holder, new PartwayAdapter(afterRecords: RecordsPerIngestBatch, () =>
        {
            ingestPaused.Release();
            Waits.Signalled(ingestResumed.Wait, "the ingest's resumption", PauseBound);
        }));

        var reconcile = Task.Run(() => index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4));
        Assert.True(await ingestPaused.WaitAsync(PauseBound), "the ingest never reached the plugin's last record");
        var readMidIngest = Task.Run(() => (Npcs: index.CountOf(key, "npc_"), index.Sequence));
        try
        {
            await readMidIngest.WaitAsync(ReadBound);
        }
        finally
        {
            ingestResumed.Release();
        }
        await reconcile;

        var (npcsMidIngest, sequenceMidIngest) = await readMidIngest;
        Assert.True(npcsMidIngest == 0,
            $"a read made while the plugin was being indexed saw {npcsMidIngest} of its {NpcCount} NPCs");
        Assert.Equal(NpcCount, index.CountOf(key, "npc_"));
        Assert.True(sequenceMidIngest == 0,
            $"a read made while the plugin was being indexed saw sequence {sequenceMidIngest}, though nothing had landed");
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

public sealed class ParseFailedRecordTests
{
    private const string Origin = "ParseFailedFixtureMod";
    private static readonly string PerkWhoseEntryPointParameterFlagsMutagenRefuses = MisshapedPerkPlugin.FormKey;
    private const string Diagnosis = "did not have expected parameter type flag";

    [Fact]
    public void AnUnreadableRecord_IsListedAndComparedWithItsDiagnosis_AndTheReadableOnesBesideItCarryNone()
    {
        using var scratch = Scratch.Misshaped();

        var perks = Perks(scratch);
        var readable = perks.Where(r => r.FormKey != PerkWhoseEntryPointParameterFlagsMutagenRefuses).ToList();
        var compared = Assert.Single(scratch.Index.StackOf(PerkWhoseEntryPointParameterFlagsMutagenRefuses));

        Assert.Contains(Diagnosis, perks.Single(r => r.FormKey == PerkWhoseEntryPointParameterFlagsMutagenRefuses).ParseDiagnosis);
        Assert.NotEmpty(readable);
        Assert.All(readable, r => Assert.Null(r.ParseDiagnosis));
        Assert.Equal(MisshapedPerkPlugin.EditorId, compared.EditorId);
        Assert.Contains(Diagnosis, compared.ParseDiagnosis);
        Assert.Null(Assert.Single(scratch.Index.StackOf(readable[0].FormKey)).ParseDiagnosis);
    }

    private static IReadOnlyList<RecordSummary> Perks(Scratch scratch) =>
        scratch.Index.Queries.GetRecords(["perk"], scratch.Plugin, search: null, limit: 1000, offset: 0).Value().Items;

    private static class CorruptGroupFixture
    {
        internal const string PluginName = "CorruptGroup.esp";

        internal static string BuildWithANpcSignatureMangledSoMutagensLocationScanThrowsBeforeYieldingAnyNpc(ScratchDirectory directory)
        {
            var path = Path.Combine(directory.Path, PluginName);
            var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
            mod.Npcs.AddNew("TheNpc");
            mod.Weapons.AddNew("TheWeapon");
            mod.WriteToBinary(path);

            var bytes = File.ReadAllBytes(path);
            var npcSignatureOffsetsTheFirstBeingTheGroupHeadersContainedTypeAndTheSecondTheRecordItself = new List<int>();
            for (var i = 0; i + 4 <= bytes.Length; i++)
            {
                if (bytes[i] == 'N' && bytes[i + 1] == 'P' && bytes[i + 2] == 'C' && bytes[i + 3] == '_')
                    npcSignatureOffsetsTheFirstBeingTheGroupHeadersContainedTypeAndTheSecondTheRecordItself.Add(i);
            }
            bytes[npcSignatureOffsetsTheFirstBeingTheGroupHeadersContainedTypeAndTheSecondTheRecordItself[1]] = (byte)'X';
            File.WriteAllBytes(path, bytes);
            return path;
        }
    }

    private sealed class Scratch : IDisposable
    {
        private readonly ScratchDirectory _dataFolder = new("medit-parsefail-data-");
        private readonly ScratchDirectory _modFolder = new("medit-parsefail-mod-");

        public OpenedIndex Index { get; }
        public PluginAddress Plugin { get; }

        internal static Scratch Misshaped(bool active = true)
        {
            using var sources = new ScratchDirectory("medit-parsefail-source-");
            MisshapedPerkPlugin.Plugin.WriteInto(sources.Path);
            return new Scratch(Path.Combine(sources.Path, MisshapedPerkPlugin.FileName), MisshapedPerkPlugin.FileName, active);
        }

        public Scratch(string sourcePath, string fixtureFileName, bool active = true)
        {
            Plugin = new PluginAddress(fixtureFileName, Origin);
            var pluginPath = Path.Combine(_modFolder, fixtureFileName);
            File.Copy(sourcePath, pluginPath);

            var inputs = new List<LoadOrderEntry>();
            using (var overlay = Fallout4Mod.CreateFromBinaryOverlay(
                new ModPath(ModKey.FromFileName(fixtureFileName), pluginPath), Fallout4Release.Fallout4))
            {
                foreach (var master in overlay.ModHeader.MasterReferences)
                {
                    var emptyStubOfADeclaredMasterBecauseTheIndexNeedsTheNamePresentNotTheContent = Path.Combine(_dataFolder, master.Master.FileName);
                    new Fallout4Mod(master.Master, Fallout4Release.Fallout4).WriteToBinary(emptyStubOfADeclaredMasterBecauseTheIndexNeedsTheNamePresentNotTheContent);
                    inputs.Add(new LoadOrderEntry(master.Master.FileName, emptyStubOfADeclaredMasterBecauseTheIndexNeedsTheNamePresentNotTheContent, "Stubs", inputs.Count, Enabled: true, Winning: true));
                }
            }
            inputs.Add(new LoadOrderEntry(fixtureFileName, pluginPath, Origin, inputs.Count, Enabled: active, Winning: true));

            Index = Indexes.Reconciled(_dataFolder, inputs);
        }

        public void Dispose()
        {
            Index.Dispose();
            _modFolder.Dispose();
            _dataFolder.Dispose();
        }
    }

    [Fact]
    public void TheRecordTypeCounts_MarkOnlyTheSubtreeHoldingTheUnreadableRecord()
    {
        const string pluginName = "PerkBesideNpc.esp";
        using var sources = new ScratchDirectory("medit-parsefail-source-");
        var path = Path.Combine(sources.Path, pluginName);
        var mod = new Fallout4Mod(ModKey.FromFileName(pluginName), Fallout4Release.Fallout4);
        MisshapedPerks.Add(mod, "Unreadable");
        mod.Npcs.AddNew("Readable");
        mod.WriteToBinary(path);
        MisshapedPerks.Misshape(path);
        using var scratch = new Scratch(path, pluginName);

        var counts = scratch.Index.Queries.GetPluginRecordTypes(scratch.Plugin).Value();

        Assert.True(counts.Single(t => t.Type == "perk").HasParseFailure);
        Assert.False(counts.Single(t => t.Type == "npc_").HasParseFailure);
    }

    [Fact]
    public void APluginWhoseGroupCannotBeEnumerated_MarksThatRecordTypeAndItsPlugin_AndKeepsItsOtherRecordTypes()
    {
        using var sources = new ScratchDirectory("medit-parsefail-source-");
        using var scratch = new Scratch(CorruptGroupFixture.BuildWithANpcSignatureMangledSoMutagensLocationScanThrowsBeforeYieldingAnyNpc(sources), CorruptGroupFixture.PluginName);

        var counts = scratch.Index.Queries.GetPluginRecordTypes(scratch.Plugin).Value();

        Assert.True(counts.Single(t => t.Type == "npc_").HasParseFailure);
        Assert.False(counts.Single(t => t.Type == "weap").HasParseFailure);
        Assert.Equal(1, counts.Single(t => t.Type == "weap").Count);
        Assert.True(scratch.Index.PluginResponseOf(scratch.Plugin)?.HasParseFailure);
        Assert.DoesNotContain(scratch.Index.Status.Failures, f => f.Name == CorruptGroupFixture.PluginName);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void OnlyThePluginHoldingTheUnreadableRecord_HasAParseFailure_ActiveOrNot(bool active)
    {
        using var scratch = Scratch.Misshaped(active);

        var plugins = scratch.Index.Queries.GetPlugins().Value();

        Assert.Equal([scratch.Plugin], plugins.Where(p => p.HasParseFailure).Select(p => p.KeyOf()));
        var stubMastersIndexedBesideItSoOnlyHasSomethingToExclude = plugins.Count;
        Assert.True(stubMastersIndexedBesideItSoOnlyHasSomethingToExclude > 1);
    }
}

public sealed class InterruptedPluginReadTests : LongPluginRead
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

[Collection(CutDownPluginCollection.Name)]
public sealed class RealDataReadGoldenTests(CutDownPluginFixture fixture)
{
    private readonly OpenedIndex _index = fixture.Index;
    private const int PerType = 3;
    private const int WholeType = 5000;

    private static readonly string[] Types =
        ["achr", "acti", "armo", "cell", "dial", "dlbr", "fact", "glob", "info", "kywd", "misc", "npc_", "qust", "race", "refr", "scen", "weap", "wrld"];

    private static object Project(RecordDetail d) => new
    {
        d.FormKey,
        d.Plugin,
        d.Origin,
        d.LoadOrderIndex,
        d.IsWinner,
        d.EditorId,
        d.RecordType,
        Fields = d.Fields.ToDictionary(f => f.Metadata.Name, f => f.Value),
        CheckErrors = d.Fields.Where(f => f.CheckError != null).ToDictionary(f => f.Metadata.Name, f => f.CheckError),
    };

    private IReadOnlyList<string> LowestFormKeysOfTheRelationHoldingHeldRecordsToo(string type) =>
        [.. IndexFiles.Rows(fixture.InstanceRoot, $"SELECT form_key FROM records WHERE record_type = '{type}'")
            .Select(row => row[0]).Order(StringComparer.Ordinal).Take(PerType)];

    private PagedResult<RecordSummary> Listing(IReadOnlyList<string> types, string? search)
    {
        var page = _index.Queries.GetRecords(types, CutDownPluginFixture.Plugin, search, WholeType, offset: 0).Value();
        Assert.True(page.Total <= WholeType, $"'{string.Join(", ", types)}' has {page.Total} records, more than the {WholeType} one page lists.");
        return page;
    }

    private object WholeListing(string type)
    {
        var page = Listing([type], search: null);
        return new
        {
            page.Total,
            Sample = page.Items.OrderBy(r => r.FormKey, StringComparer.Ordinal).Take(10).ToList(),
        };
    }

    [Fact]
    public void RecordDetail_ForEveryRecordType_MatchesGolden()
    {
        var captured = Types.ToDictionary(
            type => type,
            type => LowestFormKeysOfTheRelationHoldingHeldRecordsToo(type)
                .SelectMany(fk => _index.CopyIn(fk, CutDownPluginFixture.Plugin) is not { } document ? [] : new[] { Project(document) })
                .ToList());

        Golden.Verify("realdata-record-detail", captured);
    }

    [Fact]
    public void Listings_AndCounts_MatchGolden()
    {
        var captured = new
        {
            Counts = Types.ToDictionary(t => t, t => _index.CountOf(CutDownPluginFixture.Plugin, t)),
            Listings = Types.ToDictionary(t => t, WholeListing),
            SearchAllTypesTotal = Listing(Types, search: null).Total,
            SearchByEditorId = Listing(Types, "Workshop").Items.OrderBy(r => r.FormKey, StringComparer.Ordinal).Take(20).ToList(),
        };

        Golden.Verify("realdata-listings", captured);
    }

    [Fact]
    public void ReferencesAndResolution_MatchGolden()
    {
        var allFormKeys = Types.SelectMany(LowestFormKeysOfTheRelationHoldingHeldRecordsToo)
            .Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToList();
        var linkingNpc = LowestFormKeysOfTheRelationHoldingHeldRecordsToo("npc_")[0];
        var captured = new
        {
            ReferencedBy = allFormKeys
                .Select(fk => (FormKey: fk, Refs: _index.Queries.GetReferencesInActiveOrCompiledPlugins(fk).Value()))
                .Where(r => r.Refs.Count > 0)
                .ToDictionary(r => r.FormKey, r => new
                {
                    Count = r.Refs.Count,
                    Sample = r.Refs
                        .OrderBy(x => x.FormKey, StringComparer.Ordinal)
                        .ThenBy(x => x.FieldPath, StringComparer.Ordinal)
                        .Take(5).ToList(),
                }),
            Resolved = allFormKeys.ToDictionary(fk => fk, fk => _index.ResolutionOf(linkingNpc, CutDownPluginFixture.Plugin, fk)),
        };

        Assert.NotEmpty(captured.ReferencedBy);
        Golden.Verify("realdata-references", captured);
    }

    [Fact]
    public void SpatialReads_MatchGolden()
    {
        var captured = new
        {
            WorldspaceBlocks = LowestFormKeysOfTheRelationHoldingHeldRecordsToo("wrld").ToDictionary(
                fk => fk, fk => _index.Queries.GetWorldspaceBlocks(CutDownPluginFixture.Plugin, fk).Value()),
            InteriorCells = _index.Queries.GetInteriorCells(CutDownPluginFixture.Plugin).Value(),
            CellChildRecords = LowestFormKeysOfTheRelationHoldingHeldRecordsToo("cell").ToDictionary(
                fk => fk, fk =>
                {
                    var refs = _index.Queries.GetCellChildRecords(CutDownPluginFixture.Plugin, fk).Value();
                    return new
                    {
                        Persistent = refs.Persistent.OrderBy(r => r.FormKey, StringComparer.Ordinal).ToList(),
                        Temporary = refs.Temporary.OrderBy(r => r.FormKey, StringComparer.Ordinal).ToList(),
                    };
                }),
        };

        Golden.Verify("realdata-spatial", captured);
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
