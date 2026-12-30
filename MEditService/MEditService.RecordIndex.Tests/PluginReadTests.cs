using System.Runtime.CompilerServices;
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
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using Noggog;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;
using static MEditService.RecordIndex.Tests.TestSupport.LongPluginRead;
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

        Assert.Equal(
            [PluginIndexing.NotYet, PluginIndexing.AsOnDisk],
            _index.Queries.GetPluginsIndexedAsOnDisk([_unnamed.Key, _named.Key]).Value().Select(state => state.State));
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
        Assert.Contains(Diagnosis, failure.Reason);
        Assert.Empty(index.ListedIn(Plugin));
    }

    [Fact]
    public void ABinaryHoldingOneFormKeyInTwoGroups_AnswersItsDiagnosisOnItsRow()
    {
        using var index = Indexes.Reconciled(_fixture);

        Assert.Contains(Diagnosis, index.PluginResponseOf(Plugin)?.ReadState.Reason);
    }

    [Fact]
    public void ABinaryAlsoShortOfRecords_IsDiagnosedWithTheDuplicate()
    {
        using var index = Indexes.Reconciled(_fixture, adapter: new AdapterReadingWithoutTables(table => table == "armo"));

        Assert.Equal($"Could not read this plugin ({Diagnosis}).", Assert.Single(index.Status.Failures, failure => failure.Name == PluginName).Reason);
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
}

public sealed class RecordAtObjectIdZeroTests
{
    [Fact]
    public void APluginWithARecordAtItsOwnObjectId000_Reads_AndShowsThatRecordAndItsPluginHeader_EachItsOwn()
    {
        var plugin = new PluginAddress("Zero.esp", PluginOrigin.DataDirectory);
        using var fixture = new PluginFixtureBuilder("object-id-zero")
            .WithPlugin("Master.esm")
            .WithPlugin(plugin.Name, mod =>
            {
                mod.IsSmallMaster = true;
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Master.esm") });
                mod.Armors.Add(new Armor(new FormKey(mod.ModKey, 0), Fallout4Release.Fallout4) { EditorID = "AtZero" });
                mod.Armors.AddNew("Other");
            }, writeParams: new BinaryWriteParameters { MastersListContent = MastersListContentOption.NoCheck })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        Assert.Empty(index.Status.Failures);
        var header = index.DocumentOf(PluginHeader.FormKeyFor(ModKey.FromFileName(plugin.Name)), plugin);
        var record = index.DocumentOf("000000:Zero.esp", plugin);
        Assert.Equal((PluginHeader.RecordType, "armo", "AtZero"), (header.RecordType, record.RecordType, record.EditorId));
        Assert.Equal(["000000:Zero.esp", "header:Zero.esp"], Found(index, "000000:Zero.esp"));
        Assert.All(["000000:Zero.esp", "000000:zero.ESP"],
            name => Assert.Equal("000000:Zero.esp", Assert.Single(index.Queries.ResolveNames([new NameQuery(name)]).Value()).FormKey));
    }

    [Fact]
    public void ASearchAndANameOfTheFormKeyAPluginHeaderShows_FindTheHeader()
    {
        using var fixture = new PluginFixtureBuilder("header-by-its-form-key").WithPlugin("Plain.esp", mod => mod.Armors.AddNew("Any")).Build();
        using var index = Indexes.Reconciled(fixture);

        Assert.Equal(["header:Plain.esp"], Found(index, "000000:Plain.esp"));
        Assert.Equal("header:Plain.esp", Assert.Single(index.Queries.ResolveNames([new NameQuery("000000:Plain.esp")]).Value()).FormKey);
    }

    private static IEnumerable<string> Found(OpenedIndex index, string search) =>
        index.Queries.GetRecords(types: null, plugin: null, search: search, limit: 10, offset: 0).Value().Items.Select(row => row.FormKey).Order(StringComparer.Ordinal);
}

public sealed class EveryCheckValidatesTests : IDisposable
{
    private const string NonCompiledPlugin = "NonCompiledPlugin.esp";
    private const string CompiledPlugin = "CompiledPlugin.esp";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _nonCompiledPlugin;
    private readonly LoadOrderEntry _compiledPlugin;
    private readonly string _compiledPluginNpc;
    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly MutagenPluginAdapter _adapter;
    private readonly OpenedIndex _index;

    public EveryCheckValidatesTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("every-check-validates")
            .WithPlugin(NonCompiledPlugin, mod => mod.Npcs.AddNew("NonCompiledPluginNpc"), origin: "NonSourceMod")
            .WithPlugin(CompiledPlugin, mod => npc = mod.Npcs.AddNew("CompiledPluginNpc").FormKey, origin: "SourceMod")
            .BuildScattered();
        _nonCompiledPlugin = _fixture.Plugins.Single(p => p.Name == NonCompiledPlugin);
        _compiledPlugin = _fixture.Plugins.Single(p => p.Name == CompiledPlugin);
        _compiledPluginNpc = npc.ToString();
        SourceMods.Init(_compiledPlugin);
        var clock = new FakeTimeProvider(TimeProvider.System.GetUtcNow() + TimeSpan.FromHours(1));
        _adapter = new MutagenPluginAdapter(clock);
        _index = Indexes.Open(_holder, _adapter, notifications: _notifications, timeProvider: clock);
        Reconcile();
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private void Reconcile() =>
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

    private void CheckAnnouncing(Predicate<INotification> announced) => CheckAnnouncing(announced, Indexes.NextCheckUntil);

    private void CheckThatMayFailAnnouncing(Predicate<INotification> announced) => CheckAnnouncing(announced, Indexes.NextCheckThatMayFailUntil);

    private void CheckAnnouncing(Predicate<INotification> announced, Action<OpenedIndex, Func<bool>, string> nextCheck)
    {
        var before = _notifications.Notifications.Count;
        nextCheck(_index, () => _notifications.Since(before).Any(n => announced(n)), "the check's announcement");
    }

    private void HandEditCompiledPlugin(string editorId = "EditedByHand")
    {
        var document = _index.DocumentOf(_compiledPluginNpc, _compiledPlugin.Key);
        _compiledPlugin.HandEdit(document, document.EditorId ?? "", editorId);
    }

    private void RewriteNonCompiledPlugin(string editorId)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(NonCompiledPlugin), Fallout4Release.Fallout4);
        mod.Npcs.AddNew(editorId);
        mod.WriteToBinary(_nonCompiledPlugin.Path);
    }

    [Fact]
    public void AReconcile_KeepsNoHashOfAFileTheLoadOrderNoLongerNames()
    {
        using (new FileStream(_nonCompiledPlugin.Path, FileMode.Open, FileAccess.Read, FileShare.None))
            Assert.NotNull(_adapter.HashOf(_nonCompiledPlugin.Path));

        _index.Reconcile(_holder, _fixture.DataFolder, [_compiledPlugin], GameRelease.Fallout4, _fixture.InstanceRoot);

        using var held = new FileStream(_nonCompiledPlugin.Path, FileMode.Open, FileAccess.Read, FileShare.None);
        Assert.Null(_adapter.HashOf(_nonCompiledPlugin.Path));
    }

    [Fact]
    public void ALoadOrderThatArrives_LeavesAPluginItKeepsAsLastRead_UntilACheck()
    {
        RewriteNonCompiledPlugin("WrittenByAnotherTool");

        _index.Reconcile(_holder, _fixture.DataFolder, [_nonCompiledPlugin], GameRelease.Fallout4, _fixture.InstanceRoot);
        Assert.Contains(_index.ListedIn(_nonCompiledPlugin.Key), row => row.EditorId == "NonCompiledPluginNpc");

        CheckAnnouncing(PluginChanged(_nonCompiledPlugin));
        Assert.Contains(_index.ListedIn(_nonCompiledPlugin.Key), row => row.EditorId == "WrittenByAnotherTool");
    }

    [Fact]
    public void ACheck_TakesEveryRowOfAPluginWhoseRepositoryAndBinaryWent()
    {
        HandEditCompiledPlugin();
        CheckAnnouncing(RowsChanged(_compiledPluginNpc));

        AnotherTool.Delete(Path.Combine(_compiledPlugin.ModFolderOf(), ".git"));
        File.Delete(_compiledPlugin.Path);
        CheckThatMayFailAnnouncing(PluginChanged(_compiledPlugin));

        Assert.Single(_index.Status.Failures, f => f.Name == _compiledPlugin.Name && f.Origin == _compiledPlugin.Origin);
        Assert.Empty(_index.ListedIn(_compiledPlugin.Key));
        Assert.Null(_index.PluginResponseOf(_compiledPlugin.Key).Require().RowsFrom);
    }

    [Fact]
    public void ACheck_ReindexesANonCompiledPluginBinaryThatCameBack()
    {
        var bytes = File.ReadAllBytes(_nonCompiledPlugin.Path);
        File.Delete(_nonCompiledPlugin.Path);
        CheckAnnouncing(PluginChanged(_nonCompiledPlugin));
        Assert.Empty(_index.ListedIn(_nonCompiledPlugin.Key));

        File.WriteAllBytes(_nonCompiledPlugin.Path, bytes);
        CheckAnnouncing(PluginChanged(_nonCompiledPlugin));

        Assert.Contains(_index.ListedIn(_nonCompiledPlugin.Key), row => row.EditorId == "NonCompiledPluginNpc");
    }

    [Fact]
    public void ACheck_OfABinaryWhoseStampHolds_ReadsNothing()
    {
        using var held = new FileStream(_nonCompiledPlugin.Path, FileMode.Open, FileAccess.Read, FileShare.None);
        Assert.IsType<PluginFailure.Inaccessible>(_adapter.ClaimOf(_nonCompiledPlugin.Path, GameRelease.Fallout4).Failure());

        var announced = _index.AnnouncedByChecks(_notifications, () => _compiledPlugin.RenamedByHand(_index));

        Assert.All(announced, n => Assert.IsType<RowsChangedNotification>(n));
        Assert.Empty(_index.Status.Failures);
    }

    [Fact]
    public void ACheck_OfAPluginHeldWithAFailure_PublishesNothingWhileItsBytesStayTheSame()
    {
        File.WriteAllText(_nonCompiledPlugin.Path, "not a plugin");
        CheckThatMayFailAnnouncing(FailureNamed(NonCompiledPlugin));

        var announced = _index.AnnouncedByChecksWhileAFailureStands(_notifications, () => _compiledPlugin.RenamedByHand(_index));

        Assert.All(announced, n => Assert.IsType<RowsChangedNotification>(n));
    }

    [Fact]
    public void ACheck_OfAPluginWithNoTreeInASourceMod_PublishesNothing()
    {
        var loosePath = Path.Combine(_compiledPlugin.ModFolderOf(), "Loose.esp");
        var loose = new Fallout4Mod(ModKey.FromFileName("Loose.esp"), Fallout4Release.Fallout4);
        loose.Npcs.AddNew("LooseNpc");
        loose.WriteToBinary(loosePath);
        LoadOrderEntry[] plugins = [.. _fixture.Plugins, new("Loose.esp", loosePath, _compiledPlugin.Origin, 2, Enabled: true, Winning: true)];
        _index.Reconcile(_holder, _fixture.DataFolder, plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
        Assert.Contains(
            _index.ListedIn(new PluginAddress("Loose.esp", _compiledPlugin.Origin)), row => row.EditorId == "LooseNpc");

        var announced = _index.AnnouncedByChecks(_notifications, () => _compiledPlugin.RenamedByHand(_index));

        Assert.All(announced, n => Assert.IsType<RowsChangedNotification>(n));
    }

    [Fact]
    public void ACheck_OfATreeThatFailedToRead_AndStandsUnchanged_ReadsNothingOfIt()
    {
        var document = _compiledPlugin.SourceFileOf(_index.DocumentOf(_compiledPluginNpc, _compiledPlugin.Key));
        File.Copy(document, Path.Combine(Path.GetDirectoryName(document).Require(), "Backup.json"));
        CheckAnnouncing(PluginChanged(_compiledPlugin));
        Assert.True(_index.ReadFromItsPluginFileForItsUnreadableSource(_compiledPlugin.Key));

        var announced = _index.AnnouncedByChecks(_notifications, () => Touched(_nonCompiledPlugin));

        Assert.All(announced, n => Assert.IsType<PluginChangedNotification>(n));
        Assert.DoesNotContain(announced, PluginChanged(_compiledPlugin));
        Assert.True(_index.ReadFromItsPluginFileForItsUnreadableSource(_compiledPlugin.Key));
    }

    [Fact]
    public void ACheck_ReadsABinaryThatFailedAgain_OnceItsBytesChange()
    {
        File.WriteAllText(_nonCompiledPlugin.Path, "not a plugin");
        CheckThatMayFailAnnouncing(FailureNamed(NonCompiledPlugin));

        RewriteNonCompiledPlugin("FixedByAnotherTool");
        CheckAnnouncing(PluginChanged(_nonCompiledPlugin));

        Assert.Contains(_index.ListedIn(_nonCompiledPlugin.Key), row => row.EditorId == "FixedByAnotherTool");
        Assert.DoesNotContain(_index.Status.Failures, f => f.Name == NonCompiledPlugin);
    }

    [Fact]
    public void ACheck_ReadsAPluginWhoseModGainedARepository_FromItsTree()
    {
        SourceMods.Init(_nonCompiledPlugin);

        _index.NextCheckUntil(
            () => _index.ReadFromItsPluginSource(_nonCompiledPlugin.Key), "the check's re-derivation of the plugin from its tree");
    }

    [Fact]
    public void ASnapshotThatFirstNamesAPluginsSourceFolder_ReadsThePluginFromItsTree()
    {
        var folder = _nonCompiledPlugin.ModFolderOf();
        IReadOnlyList<LoadOrderEntry> NamingSourceFolder(string? sourceFolder) =>
        [
            .. _fixture.Plugins.Select(p => p == _nonCompiledPlugin
                ? p with { NamedProvider = new PluginProvider.FromMod(p.Origin, folder, sourceFolder) }
                : p),
        ];
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, _fixture.DataFolder, NamingSourceFolder(null), GameRelease.Fallout4);
        SourceMods.Init(_nonCompiledPlugin);

        index.Reconcile(holder, _fixture.DataFolder, NamingSourceFolder(folder), GameRelease.Fallout4);

        Assert.True(index.ReadFromItsPluginSource(_nonCompiledPlugin.Key));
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

        Assert.Equal("header:HeaderTest.esp", header.FormKey);
        Assert.Equal("header", header.RecordType);
        Assert.Null(header.EditorId);
        var row = Assert.Single(HeaderRows(index, new PluginAddress(header.Plugin, header.Origin), header.FormKey));
        Assert.Equal(WorkingTreeState.None, row.WorkingTreeState);
        Assert.Equal(header.FormKey, Assert.Single(index.Queries.ResolveNames([new NameQuery(header.FormKey)]).Value()).FormKey);
    }

    [Fact]
    public void AHeadersKey_SpellsItsPluginAsTheLoadOrderDoes_ExtensionIncluded()
    {
        using var fixture = OnePlugin("header-extension", "Upper.ESP");
        using var index = Indexes.Reconciled(fixture);

        Assert.Equal("header:Upper.ESP", Assert.Single(HeaderRows(index)).FormKey);
    }

    [Fact]
    public void TheHeaderDocumentsBody_IsTheRootDocument()
    {
        using var fixture = OnePlugin("header-body", "BodyTest.esp", mod => mod.ModHeader.Author = "Vault Dweller");
        using var index = Indexes.Reconciled(fixture);

        var body = index.BodyOf("header:BodyTest.esp", new PluginAddress("BodyTest.esp", PluginOrigin.DataDirectory));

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
        held.Queries.GetPlugins().Value().Where(row => row.Header is not null).ToDictionary(row => row.KeyOf(), row => row, PluginAddress.Comparer);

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

public sealed class PluginReadStateTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("plugin-read-states")
        .WithPlugin("Dup.esp", mod => mod.Npcs.AddNew("FromDup"), origin: "ModA")
        .WithPlugin("Fine.esp", mod => mod.Npcs.AddNew("FromFine"), origin: "ModA")
        .BuildScattered();

    public void Dispose() => _fixture.Dispose();

    private LoadOrderEntry Named(string name) => _fixture.Plugins.Single(p => p.Name == name);

    private LoadOrderEntry Twin => Named("Dup.esp") with { Name = "dup.esp", Winning = false };

    private void Arrive(OpenedIndex index, params LoadOrderEntry[] plugins) =>
        index.Reconcile(index.Holder, _fixture.DataFolder, plugins, GameRelease.Fallout4, _fixture.InstanceRoot);

    private static IndexOfPluginState ListedState(OpenedIndex index, string name) =>
        index.Queries.GetPluginsIndexing().Value().Single(plugin => plugin.Name == name).State;

    private static PluginIndexing AsOnDisk(OpenedIndex index, LoadOrderEntry plugin) =>
        Assert.Single(index.Queries.GetPluginsIndexedAsOnDisk([plugin.Key]).Value()).State;

    [Fact]
    public void APluginThatFailedToOpen_IsFailedInEveryAnswer()
    {
        File.WriteAllText(Named("Fine.esp").Path, "not a plugin");
        using var index = Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins, _fixture.InstanceRoot);

        Assert.Equal(IndexOfPluginState.Failed, ListedState(index, "Fine.esp"));
        Assert.Equal(PluginIndexing.ReadFailed, AsOnDisk(index, Named("Fine.esp")));
        Assert.Contains(index.Status.Failures, failure => failure.Name == "Fine.esp");
    }

    [Fact]
    public void ALaterReadOfBytesThatAreNoPlugin_IsItsReadState_AndNoWarningInTheLog()
    {
        var log = new List<LogEntry>();
        using var loggers = LoggerFactory.Create(b => b.AddProvider(new CollectingLoggerProvider(log)));
        using var index = Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins, _fixture.InstanceRoot, loggerFactory: loggers);

        File.WriteAllBytes(Named("Fine.esp").Path, [.. Enumerable.Range(0, 200).Select(at => (byte)(at * 37))]);
        index.NextCheckThatMayFailUntil(() => index.Status.Failures.Count > 0, "the later read's failure");

        Assert.Equal(ReadStage.ShowingLastGoodRead, index.PluginResponseOf(Named("Fine.esp").Key)?.ReadState.Stage);
        lock (log) Assert.DoesNotContain(log, entry => entry.Level >= LogLevel.Warning);
    }

    [Fact]
    public void AFailedReadQueriedInOtherCase_IsFailedToo()
    {
        File.WriteAllText(Named("Fine.esp").Path, "not a plugin");
        using var index = Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins, _fixture.InstanceRoot);

        var state = Assert.Single(index.Queries.GetPluginsIndexedAsOnDisk([new PluginAddress("fine.esp", "ModA")]).Value());

        Assert.Equal(PluginIndexing.ReadFailed, state.State);
    }

    [Fact]
    public void ACaseOnlyCollision_IsReadFailedAsOnDisk_AndFailedInStatus()
    {
        using var index = Indexes.Reconciled(_fixture.DataFolder, [Named("Dup.esp"), Named("Fine.esp")], _fixture.InstanceRoot);

        Arrive(index, Named("Dup.esp"), Twin, Named("Fine.esp"));

        Assert.Equal(PluginIndexing.ReadFailed, AsOnDisk(index, Named("Dup.esp")));
        Assert.Contains(index.Status.Failures, failure => failure.Name == "Dup.esp");
    }

    [Fact]
    public async Task ACaseOnlyCollision_IsWhyTheIndexDoesNotHoldItsPlugin()
    {
        using var index = Indexes.Reconciled(_fixture.DataFolder, [Named("Dup.esp"), Named("Fine.esp")], _fixture.InstanceRoot);
        Arrive(index, Named("Dup.esp"), Twin, Named("Fine.esp"));
        var collision = index.Status.Failures.First(failure => failure.Name == "Dup.esp").Reason;

        var why = await index.Queries.Hold([new HandedPlugin(Named("Dup.esp").Key, null, [], OfSource: false)], CancellationToken.None);

        Assert.Contains(collision, why, StringComparison.Ordinal);
    }

    [Fact]
    public void AFailureWhoseBytesChanged_IsPendingUntilItIsReadAgain()
    {
        File.WriteAllText(Named("Fine.esp").Path, "not a plugin");
        using var index = Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins, _fixture.InstanceRoot);
        File.WriteAllText(Named("Fine.esp").Path, "another thing that is not a plugin");

        Assert.Equal(IndexOfPluginState.Pending, ListedState(index, "Fine.esp"));
        Assert.Equal(PluginIndexing.NotYet, AsOnDisk(index, Named("Fine.esp")));
        Assert.DoesNotContain(index.Status.Failures, failure => failure.Name == "Fine.esp");
    }

    [Fact]
    public void AStatusHashingAFailedFile_HoldsBackNoOtherStatus()
    {
        File.WriteAllText(Named("Fine.esp").Path, "not a plugin");
        using var hashes = new HashParksOnce(Named("Fine.esp").Path);
        using var index = Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins, _fixture.InstanceRoot, adapter: hashes);

        hashes.Arm();
        var parked = Task.Run(() => index.Status);
        Waits.Signalled(hashes.Arrived.Wait, "the first status's hash");
        var second = Task.Run(() => index.Status);

        Waits.Signalled(second.Wait, "the second status, while the first one hashes");
        hashes.Released.Release();
        Waits.Signalled(parked.Wait, "the first status");
    }

    [Fact]
    public async Task AStatusPolledWhileItsScopeCloses_AnswersNoFailureOfTheClosedScope()
    {
        File.WriteAllText(Named("Fine.esp").Path, "not a plugin");
        using var hashes = new HashParksOnce(Named("Fine.esp").Path);
        using var index = Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins, _fixture.InstanceRoot, adapter: hashes);
        hashes.Arm();
        var polled = Task.Run(() => index.Status);
        Waits.Signalled(hashes.Arrived.Wait, "the poll's hash of the failed plugin");

        Assert.Null(index.Queries.RebuildStore(GameRelease.Fallout4, Path.Combine(_fixture.InstanceRoot, "no-such-instance")));
        hashes.Released.Release();

        var status = await polled;
        Assert.Equal((LoadOrderState.Failed, 0), (status.State, status.Failures.Count));
    }

    [Fact]
    public async Task AStatusStillHashingWhenANewerOneIsTold_IsNeverToldAfterIt()
    {
        File.WriteAllText(Named("Fine.esp").Path, "not a plugin");
        using var hashes = new HashParksOnce(Named("Fine.esp").Path);
        var told = new InMemoryNotificationPublisher();
        using var index = Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins, _fixture.InstanceRoot, adapter: hashes, notifications: told);
        var answered = index.Status.Version;
        var turnFails = Faults.InTurn(() =>
        {
            hashes.Arm();
            throw Faults.Of(typeof(InvalidOperationException));
        });
        told.OnPublish = notification =>
        {
            if (notification is LoadOrderStatusNotification { Status.Version: var version } && version > answered) turnFails();
        };
        index.Holder.Apply(SnapshotPlugins.Snapshot(_fixture.DataFolder, _fixture.InstanceRoot, GameRelease.Fallout4, [Named("Fine.esp")]));
        Waits.Signalled(hashes.Arrived.Wait, "the failed turn's status, hashing the failed plugin");

        var gone = Path.Combine(_fixture.InstanceRoot, "no-such-instance");
        Assert.Null(index.Queries.RebuildStore(GameRelease.Fallout4, gone));
        var heldWhereTheRetryFailsToo = SnapshotPlugins.Snapshot(_fixture.DataFolder, gone, GameRelease.Fallout4, [Named("Fine.esp")]);
        index.Holder.Apply(heldWhereTheRetryFailsToo);
        var toldBefore = told.Notifications.Count;
        hashes.Released.Release();
        await index.Queries.Hold([new HandedPlugin(Named("Fine.esp").Key, null, [], OfSource: false)], CancellationToken.None);

        Assert.Equal(LoadOrderState.Failed, index.Status.State);
        Assert.DoesNotContain(
            told.Notifications.Skip(toldBefore).OfType<LoadOrderStatusNotification>(), status => status.Status.Failures.Count > 0);
    }

    public enum Outcome { Read, FailedToOpen, ChangedSinceItFailedToOpen, FirstReadFailed, LaterReadFailed }

    private static readonly string CouldNotRead = $"Could not read this plugin ({PluginFailures.Unparsed().Reason}).";

    public static TheoryData<Outcome, PluginRead, bool> ReadOutcomes => new()
    {
        { Outcome.Read, new(ReadStage.Read, null), true },
        { Outcome.FailedToOpen, new(ReadStage.FirstReadFailed, CouldNotRead), false },
        { Outcome.ChangedSinceItFailedToOpen, new(ReadStage.NotReadYet, null), false },
        { Outcome.FirstReadFailed, new(ReadStage.FirstReadFailed, CouldNotRead), true },
        { Outcome.LaterReadFailed, new(ReadStage.ShowingLastGoodRead, CouldNotRead), true },
    };

    [Theory]
    [MemberData(nameof(ReadOutcomes))]
    public void APluginRow_CarriesTheStateOfItsRead_TheReasonForItsFailure_AndAHeaderOnlyWhereOneWasRead(
        Outcome outcome, PluginRead read, bool headerRead)
    {
        using var index = After(outcome);

        var row = Assert.Single(index.Queries.GetPlugins().Value());

        Assert.Equal((read, headerRead), (row.ReadState, row.Header is not null));
    }

    private OpenedIndex After(Outcome outcome) => outcome switch
    {
        Outcome.Read => ReconciledFine(),
        Outcome.FailedToOpen => ReconciledFineHolding("not a plugin"),
        Outcome.ChangedSinceItFailedToOpen => Rewritten(ReconciledFineHolding("not a plugin"), "another thing that is not a plugin"),
        Outcome.FirstReadFailed => ReconciledFine(new FailsToOpen(PluginFailures.Unparsed(), atOpen: _ => true)),
        Outcome.LaterReadFailed => ReadAgainAndFailed(ReconciledFine(new FailsToOpen(PluginFailures.Unparsed(), atOpen: opened => opened > 1))),
        _ => throw new ArgumentOutOfRangeException(nameof(outcome)),
    };

    private OpenedIndex ReconciledFine(IPluginAdapter? adapter = null) =>
        Indexes.Reconciled(_fixture.DataFolder, [Named("Fine.esp")], _fixture.InstanceRoot, adapter: adapter);

    private OpenedIndex ReconciledFineHolding(string bytes)
    {
        File.WriteAllText(Named("Fine.esp").Path, bytes);
        return ReconciledFine();
    }

    private OpenedIndex Rewritten(OpenedIndex index, string bytes)
    {
        File.WriteAllText(Named("Fine.esp").Path, bytes);
        return index;
    }

    private OpenedIndex ReadAgainAndFailed(OpenedIndex index)
    {
        PluginBinaries.Rewrite(Named("Fine.esp").Path, mod => mod.Npcs.AddNew("Rewritten"));
        index.NextCheckThatMayFailUntil(() => index.Status.Failures.Count > 0, "the later read's failure");
        return index;
    }

    private sealed class HashParksOnce(string path) : DelegatingPluginAdapter(TestAdapters.Mutagen()), IDisposable
    {
        private int _armed;

        public SemaphoreSlim Arrived { get; } = new(0, 1);

        public SemaphoreSlim Released { get; } = new(0, 1);

        public void Arm() => Volatile.Write(ref _armed, 1);

        public override string? HashOf(string pluginPath)
        {
            if (pluginPath == path && Interlocked.Exchange(ref _armed, 0) == 1)
            {
                Arrived.Release();
                Waits.Signalled(Released.Wait, "the test's release of the hash");
            }
            return base.HashOf(pluginPath);
        }

        public void Dispose()
        {
            Arrived.Dispose();
            Released.Dispose();
        }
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

public sealed class IngestRetentionTests : IDisposable
{
    private const string Plugin = "Streamed.esp";
    private const string Target = "000800:Streamed.esp";
    private const int MegabyteRecordCount = 160;
    private const int MegabyteEditorId = 1 << 20;
    private const int ReferringRecordCount = 6_000;
    private const string MemoryTheIngestsRowsOutgrow = "5MB";

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("streamed-ingest").WithPlugin(Plugin).Build();

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public void APluginsIngest_LetsGoOfARecordItHasWritten_BeforeItReadsThePluginsLast()
    {
        using var documents = new MegabyteRecords();

        using var index = Indexes.Reconciled(_fixture, adapter: new StreamedAdapter(documents));

        Assert.Equal(MegabyteRecordCount, index.Queries.GetReferencesInActiveOrCompiledPlugins(Target).Value().Count);
        Assert.False(documents.FirstHeldAtTheLast);
    }

    [Fact]
    public void AfterAPluginsIngest_AReadAnswersInAMemoryLimitTheIngestsRowsOutgrow()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter((Plugin, ReferringRecords)));
        Waits.Reached(() => index.Status is { State: LoadOrderState.Ready, Validating: false }, "the index at rest");
        IndexFiles.Execute(_fixture.InstanceRoot, $"SET GLOBAL memory_limit = '{MemoryTheIngestsRowsOutgrow}'");

        IReadOnlyList<ReferenceResult>? references = null;
        Waits.Reached(() => index.Queries.GetReferencesInActiveOrCompiledPlugins(Target).Holds(out references, out _), "a read in the memory limit");

        Assert.Equal(ReferringRecordCount, references?.Count);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(17, 2)]
    public void AColdIndex_Checkpoints_AtMostOncePerBoundItsIngestsCrossAndOnceForTheWinnerSweep(int megabytesInA, int atMost)
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("cold-index").WithPlugin("A.esp").WithPlugin("B.esp").WithPlugin("C.esp").Build();
        var log = new List<LogEntry>();
        using var loggers = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider(log)));
        using var index = Indexes.Open(holder, new MadeUpAdapter(("A.esp", () => MegabyteNpcs(megabytesInA))), loggers);

        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        Waits.Reached(() => index.Status is { State: LoadOrderState.Ready, Validating: false }, "the index at rest");
        Waits.Reached(() => Checkpoints(log) > 0, "a checkpoint");
        Waits.Reached(() => QuietLogs.IsQuiet(log), "no checkpoint after it");

        Assert.True(Checkpoints(log) <= atMost, $"{Checkpoints(log)} checkpoints, where one may pay for several owed");
    }

    [Fact]
    public async Task AnIngestOverTheBound_IsCheckpointedBeforeTheNextPluginLands()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("cold-large").WithPlugin("A.esp").WithPlugin("B.esp").Build();
        var log = new List<LogEntry>();
        using var loggers = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider(log)));
        using var adapter = new GatedPluginAdapter("B.esp", inner: new MadeUpAdapter(("A.esp", () => MegabyteNpcs(17))));
        using var index = Indexes.Open(holder, adapter, loggers);

        var version = holder.Apply(SnapshotPlugins.Snapshot(data.DataFolder, data.InstanceRoot, GameRelease.Fallout4, data.Plugins));
        await adapter.WaitUntilParkedAsync();

        Waits.Reached(() => Checkpoints(log) > 0, "A's checkpoint");
        lock (log) Assert.DoesNotContain(log, e => e.Message == "Computing winners");
        adapter.Release();
        index.AwaitVersion(version);
    }

    private static int Checkpoints(List<LogEntry> log)
    {
        lock (log) return log.Count(e => e.Message.StartsWith("Checkpointed the record index", StringComparison.Ordinal));
    }

    private static IEnumerable<PluginDocument> MegabyteNpcs(int count) =>
        Enumerable.Range(0, count).Select(i => $"{0x800 + i:X6}:A.esp").Select(formKey =>
            new PluginDocument("npc_", formKey, $$"""{"FormKey": "{{formKey}}", "EditorID": "{{new string('E', 1 << 20)}}"}"""));

    private static IEnumerable<PluginDocument> ReferringRecords()
    {
        for (var i = 1; i <= ReferringRecordCount; i++)
        {
            var formKey = $"{0x800 + i:X6}:{Plugin}";
            yield return new PluginDocument("npc_", formKey, $$"""{"FormKey": "{{formKey}}", "Keywords": ["{{Target}}"]}""");
        }
    }

    private sealed class StreamedAdapter(IPluginDocuments documents) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override Answer<IPluginDocuments, PluginFailure> OpenDocuments(
            ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas,
            PluginStrings strings, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
            RequireExtensions.AnswerOf(() => documents);
    }

    private sealed class MegabyteRecords : IPluginDocuments
    {
        public bool? FirstHeldAtTheLast { get; private set; }

        public PluginDocument Header => new("header", $"header:{Plugin}", "{}");

        public IReadOnlyList<RecordTypeFailure> Failures => [];

        public IEnumerable<PluginDocument> Records
        {
            get
            {
                var first = new WeakReference(null);
                for (var i = 0; i < MegabyteRecordCount; i++)
                {
                    if (i == MegabyteRecordCount - 1) FirstHeldAtTheLast = IsHeld(first);
                    var document = ReferringUnderAFormKeyBuiltAtRunTime(i);
                    if (i == 0) first.Target = document.FormKey;
                    yield return document;
                }
            }
        }

        private static PluginDocument ReferringUnderAFormKeyBuiltAtRunTime(int i)
        {
            var formKey = $"{0x900 + i:X6}:{Plugin}";
            return new PluginDocument(
                "npc_", formKey,
                $$"""{"FormKey": "{{formKey}}", "EditorID": "{{new string('E', MegabyteEditorId)}}", "Keywords": ["{{Target}}"]}""");
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static bool IsHeld(WeakReference weak)
        {
            GC.Collect();
            GC.WaitForPendingFinalizers();
            GC.Collect();
            return weak.IsAlive;
        }

        public void Dispose()
        {
        }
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
            PluginStrings strings, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
            modPath.ModKey.FileName == Thrown
                ? RequireExtensions.AnswerOf<IPluginDocuments>(() => new KeptNpcRenamedThenThrown(instanceRoot))
                : base.OpenDocuments(modPath, loadOrder, schemas, strings, pluginSourceStyles);
    }

    private sealed class KeptNpcRenamedThenThrown(string instanceRoot) : IPluginDocuments
    {
        public PluginDocument Header => new("header", $"header:{Thrown}", "{}");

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

public class ParallelPrepareParityTests
{
    [Fact]
    public void IndexedDocuments_AreByteIdenticalToSequentialCodecOutput()
    {
        using var fixture = new PluginFixtureBuilder("parity")
            .WithPlugin("Parity.esp", mod =>
            {
                var race = mod.Races.AddNew("ParityRace");
                for (var i = 0; i < 300; i++)
                {
                    var npc = mod.Npcs.AddNew($"ParityNpc{i:D3}");
                    npc.Race.SetTo(race.FormKey);
                }
                for (var i = 0; i < 300; i++) mod.Keywords.AddNew($"ParityKeyword{i:D3}");
            }, origin: "ModA")
            .BuildScattered();
        var entry = fixture.Plugins.Single();
        using var index = Indexes.Reconciled(fixture);
        using var mod = Fallout4Mod.CreateFromBinaryOverlay(entry.Path, Fallout4Release.Fallout4);

        var stored = index.Queries.Selected($"SELECT form_key, body FROM records WHERE record_type <> '{PluginHeader.RecordType}'")
            .ToDictionary(row => row.GetProperty("form_key").GetString().Require(), row => row.GetProperty("body").GetString());
        var expected = mod.EnumerateMajorRecords().ToDictionary(
            record => record.FormKey.ToString(),
            record => RecordTextCodec.SerializeToText(record, GameRelease.Fallout4));

        Assert.Equal(expected.Keys.Order(StringComparer.Ordinal), stored.Keys.Order(StringComparer.Ordinal));
        var recordsWhoseStoredBodyDiffers = expected.Where(record => stored[record.Key] != record.Value).Select(record => record.Key).ToList();
        Assert.Empty(recordsWhoseStoredBodyDiffers);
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

public sealed class InterruptedPluginReadTests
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

public sealed class PluginReadAgainTests
{
    [Fact]
    public void ReindexingAPlugin_ReplacesEachOfItsRowsRatherThanDuplicating()
    {
        FormKey npc = default, race = default, world = default, cell = default, placed = default;
        using var fixture = new PluginFixtureBuilder("reindex")
            .WithPlugin("Reindex.esp", mod =>
            {
                race = mod.Races.AddNew("TestRace01").FormKey;
                var n = mod.Npcs.AddNew("TestNPC01");
                n.Race.SetTo(race);
                var w = mod.Worldspaces.AddNew("World");
                var c = new Cell(mod) { EditorID = "Cell", Grid = new CellGrid { Point = new P2Int(3, 4) } };
                var p = new PlacedObject(mod) { EditorID = "Placed" };
                c.Persistent.Add(p);
                var sub = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
                sub.Items.Add(c);
                var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
                block.Items.Add(sub);
                w.SubCells.Add(block);
                (npc, world, cell, placed) = (n.FormKey, w.FormKey, c.FormKey, p.FormKey);
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);
        var key = new PluginAddress("Reindex.esp", PluginOrigin.DataDirectory);
        var listed = index.ListedIn(key).Count;

        PluginBinaries.Touch(fixture.Plugins.Single().Path);
        index.NextCheck();

        Assert.Equal(listed, index.ListedIn(key).Count);
        Assert.Single(index.StackOf(PluginHeader.FormKeyFor(ModKey.FromFileName(key.Name))));
        var resolution = index.ResolutionOf(npc.ToString(), key, npc.ToString());
        Assert.Equal(("npc_", "TestNPC01"), (resolution.RecordType, resolution.EditorId));
        Assert.Single(index.Queries.GetReferencesInActiveOrCompiledPlugins(race.ToString()).Value());
        var blocks = index.Queries.GetWorldspaceBlocks(key, world.ToString()).Value();
        Assert.Single(blocks.Blocks.SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells), c => c.FormKey == cell.ToString());
        Assert.Single(index.Queries.GetCellChildRecords(key, cell.ToString()).Value().Persistent, p => p.FormKey == placed.ToString());
    }
}

public sealed class ReReadMemoryTests : IDisposable
{
    private const string Plugin = "Referring.esp";
    private const int RecordCount = 12_000;
    private const int ReferencesPerRecord = 50;
    private const long MemoryLimit = 32_000_000;

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("re-read-memory").WithPlugin(Plugin).Build();
    private readonly LoadOrderHolder _holder = new();

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public void APluginWhoseReferencesOutgrowDuckDbsMemoryLimit_IsReadAndReadAgainWhole()
    {
        var notifications = new InMemoryNotificationPublisher();
        using var index = Indexes.Open(_holder, new LinkingAdapter(Plugin, Records), notifications: notifications, memoryLimit: MemoryLimit);
        index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
        Assert.Equal((LoadOrderState.Ready, null, ""), Answer(index));

        var before = notifications.Notifications.Count;
        var readAgain = Touched(_fixture.Plugins.Single());
        index.NextCheckUntil(
            () => notifications.Since(before).Any(n => readAgain(n) || FailureNamed(Plugin)(n) || StatusFailed(n)),
            "the plugin read again");

        Assert.Equal((LoadOrderState.Ready, null, ""), Answer(index));
        Assert.Equal(ReferencesPerRecord, index.Queries.GetReferencesInActiveOrCompiledPlugins(Target(0)).Value().Count);
    }

    private static (LoadOrderState, string?, string) Answer(OpenedIndex index) =>
        (index.Status.State, index.Status.Message, string.Join("; ", index.Status.Failures.Select(f => f.Reason)));

    private static string Target(int i) => $"{0x800 + i:X6}:{Plugin}";

    private IEnumerable<(string, IEnumerable<string>)> Records()
    {
        for (var i = 0; i < RecordCount; i++)
            yield return ($"{0x800 + RecordCount + i:X6}:{Plugin}", Enumerable.Range(0, ReferencesPerRecord).Select(j => Target((i + j * 7919) % RecordCount)));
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

[Collection(CutDownPluginCollection.Name)]
public sealed class RecordsDocumentTableTests(CutDownPluginFixture fixture)
{
    private static IModDisposeGetter OpenPlugin() => ModFactory.ImportGetter(
        new ModPath(ModKey.FromFileName(RealDataPlugin.PluginFileName), RealDataPlugin.PluginPath),
        GameRelease.Fallout4);

    private int DocumentsOf(string where) =>
        fixture.Index.Queries.Selected($"SELECT form_key FROM records WHERE {where}").Length;

    [Fact]
    public void EveryIndexedRecordHasOneDocument()
    {
        using var overlay = OpenPlugin();
        const int theHeaderDocumentAddedBackBecauseAModHeaderIsNotAMajorRecordGetter = 1;
        var expectedMeasuredFromTheBinaryBecauseTheCuratedSliceIsRegenerable = overlay.EnumerateMajorRecords().Count()
            + theHeaderDocumentAddedBackBecauseAModHeaderIsNotAMajorRecordGetter;

        var actual = DocumentsOf("TRUE");

        Assert.True(expectedMeasuredFromTheBinaryBecauseTheCuratedSliceIsRegenerable > 0, "The cut-down plugin should contain records of indexed types.");
        Assert.Equal(expectedMeasuredFromTheBinaryBecauseTheCuratedSliceIsRegenerable, actual);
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
    public void AReDerivationThatCannotReadTheBinary_IsALaterReadFailureInTheProblemsPanel()
    {
        NonCompiledPluginOverAnUnreadableBinary();

        var answer = Assert.Single(_index.Queries.GetProblems(Entry.Key).Value());

        Assert.Equal(_index.Status.Failures.Single(f => f.Name == PluginName).Reason, answer.Failure);
    }

    [Fact]
    public void ABinaryThatStillFailsToOpenForTheSameReason_OnceItsBytesChangeToAsManyBytes_PublishesStatusWhileTheCheckRuns()
    {
        File.WriteAllText(_pluginPath, "not a plugin");
        Reconcile(Entry);
        var before = _notifications.Notifications.Count;

        File.WriteAllText(_pluginPath, "NOT A PLUGIN");
        _index.NextCheckThatMayFailUntil(() => _index.Status.Failures.Any(f => f.Name == PluginName), "the status naming the failure again");

        Assert.Contains(_notifications.Since(before).OfType<LoadOrderStatusNotification>(),
            n => n.Status.State == LoadOrderState.Reconciling && n.Status.Failures.Any(f => f.Name == PluginName));
    }
}
