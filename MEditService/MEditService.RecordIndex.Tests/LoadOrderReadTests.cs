using System.Collections.Concurrent;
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
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using Noggog;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;
using static Mutagen.Bethesda.Skyrim.NpcMixIn;
using static Mutagen.Bethesda.Starfield.StarfieldModBinaryTranslationMixIn;

namespace MEditService.RecordIndex.Tests;

public sealed class CaseOnlyPluginNamesTests : IDisposable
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

    [Fact, Kind(Kinds.Posix)]
    public void AFileRenamedOnDiskOnlyInCase_KeepsItsRowsUnderTheNewSpelling()
    {
        var fine = Named("Fine.esp");
        using var index = Reconciled(fine);
        var renamed = Path.Combine(Path.GetDirectoryName(fine.Path).Require(), "fine.esp");
        File.Move(fine.Path, renamed);

        Arrive(index, fine with { Name = "fine.esp", Path = renamed });

        Assert.Empty(index.Status.Failures);
        var record = index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value().Items.Single();
        Assert.Equal(("fine.esp", "FromFine"), (record.Plugin, record.EditorId));
    }

    [Fact]
    public void ACollidingPair_LeavesTheProblemsAnsweredForTheRest()
    {
        using var index = Reconciled(Named("Dup.esp"), Twin, Named("Fine.esp"));

        Assert.DoesNotContain(index.Queries.GetProblems().Value(), p => p.Plugin.Name.Equals("Dup.esp", StringComparison.OrdinalIgnoreCase));
    }
}

public sealed partial class LoadOrderIndexingTests
{
    private static ScatteredFixtureData TwoProvidersOfSharedNpcDefinedInAEsmAndOverriddenInBEsp(string prefix) =>
        new PluginFixtureBuilder(prefix)
            .WithPlugin("A.esm", mod => mod.Npcs.AddNew("SharedNPC"))
            .WithPlugin("B.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("A.esm") });
                mod.Npcs.Set(built[0].Npcs.First().DeepCopy());
            })
            .BuildScattered();

    private static void Reconcile(OpenedIndex indexer, LoadOrderHolder holder, ScatteredFixtureData fx, IReadOnlyList<LoadOrderEntry>? plugins = null) =>
        indexer.Reconcile(holder, fx.DataFolder, plugins ?? fx.Plugins, GameRelease.Fallout4, fx.InstanceRoot);

    private static string SharedNpc(OpenedIndex indexer) =>
        indexer.Queries.GetRecords(["npc_"], new PluginAddress("A.esm", PluginOrigin.DataDirectory), search: null, limit: 10, offset: 0).Value()
            .Items.Single().FormKey;

    private static string WinnerOf(OpenedIndex indexer, string formKey) =>
        indexer.StackOf(formKey).Single(copy => copy.IsWinner).Plugin;

    private static IReadOnlyDictionary<PluginAddress, PluginResponse> OpenedPlugins(OpenedIndex indexer) =>
        indexer.Queries.GetPlugins().Value().ToDictionary(row => row.KeyOf(), row => row, PluginAddress.Comparer);

    [Fact]
    public void AReDerivationAfterASnapshotMovedTheWinners_TakesItsWinnersFromTheHolder_NotFromThePluginsItHasOpen()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProvidersOfSharedNpcDefinedInAEsmAndOverriddenInBEsp("indexer-winners-from-holder");
        using var indexer = Indexes.Open(holder);
        Reconcile(indexer, holder, fx);
        var npc = SharedNpc(indexer);
        Assert.Equal("B.esp", WinnerOf(indexer, npc));

        var b = fx.Plugins.Single(p => p.Name == "B.esp");
        Reconcile(indexer, holder, fx, [.. fx.Plugins.Select(p => p.Name == "B.esp" ? p with { Winning = false } : p)]);
        PluginBinaries.Touch(b.Path);
        indexer.NextCheck();

        Assert.Equal("A.esm", WinnerOf(indexer, npc));
    }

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

    [Fact]
    public void TheReads_CarryTheHeaderFlagsAndMastersOfThePluginsTheIndexOpened()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProvidersOfSharedNpcDefinedInAEsmAndOverriddenInBEsp("indexer-opened-content");
        using var indexer = Indexes.Open(holder);

        Reconcile(indexer, holder, fx);

        var opened = OpenedPlugins(indexer);
        var patch = opened[fx.Plugins.Single(c => c.Name == "B.esp").Key];
        Assert.Equal(["A.esm"], patch.Masters);
        Assert.False(patch.IsMaster);
        Assert.True(opened[fx.Plugins.Single(c => c.Name == "A.esm").Key].IsMaster);
    }
}

public sealed partial class LoadOrderLocalizedTests
{
    [Fact]
    public void ALocalizedPluginWhoseStringsChangedBetweenSessions_IsReadAgainAtLoad()
    {
        using var data = LocalizedDoor("load-order-localized-sessions", out var doorFormKey);
        var holder = new LoadOrderHolder();
        using (var cold = Indexes.Open(holder)) cold.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        StringsOfADoorNamed("The New Door", Path.Combine(data.DataFolder, "Strings"));

        using var warm = Indexes.Open(holder);
        warm.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        var name = Assert.Single(warm.CopyIn(doorFormKey.ToString(), DataCopy).Require().Fields, f => f.Metadata.Name == "Name");
        Assert.Contains("The New Door", name.Value?.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void ALocalizedPluginWhoseStringsAreRewrittenInPlace_IsReadAgainWithThem()
    {
        using var data = LocalizedDoor("load-order-localized-rewritten", out var doorFormKey);
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        StringsOfADoorNamed("The New Door", Path.Combine(data.DataFolder, "Strings"));

        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        var name = Assert.Single(index.CopyIn(doorFormKey.ToString(), DataCopy).Require().Fields, f => f.Metadata.Name == "Name");
        Assert.Contains("The New Door", name.Value?.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void ALocalizedPluginWhoseStringsTheGameReadsAreRewrittenInPlace_IsReadAgainWithThem()
    {
        using var data = LocalizedDoor("load-order-localized-game-rewritten", out var doorFormKey);
        var translation = StringsMovedIntoATranslation(data);
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Receive(holder, SnapshotOf(data, data.Plugins, translation));
        StringsOfADoorNamed("The New Door", Path.GetDirectoryName(translation[0]).Require());

        index.Receive(holder, SnapshotOf(data, data.Plugins, translation));

        var name = Assert.Single(index.CopyIn(doorFormKey.ToString(), DataCopy).Require().Fields, f => f.Metadata.Name == "Name");
        Assert.Contains("The New Door", name.Value?.ToString(), StringComparison.Ordinal);
    }

    private static void ReceiveInLanguage(OpenedIndex index, LoadOrderHolder holder, PluginFixtureData data, Language language)
    {
        var before = index.Sequence;
        index.Receive(holder, SnapshotOf(data, data.Plugins, gameReads: [], language: language));
        Waits.Reached(() => index.Sequence > before, "the sequence moving");
        Waits.Reached(() => index.Status.State != LoadOrderState.Reconciling, "the reconcile");
    }

    private static PluginFixtureData LocalizedTree()
    {
        var data = new PluginFixtureBuilder("load-order-localized-tree")
            .WithPlugin("Tree.esp", mod =>
            {
                mod.UsingLocalization = true;
                mod.Activators.AddNew("MainLever").Name = new TranslatedString(
                    Language.English,
                    new KeyValuePair<Language, string>(Language.French, "Levier"),
                    new KeyValuePair<Language, string>(Language.English, "Lever"));
            }, origin: "Tree")
            .Build();
        SourceMods.Init(data.Plugins.Single());
        return data;
    }

    private static string? TreeNameIn(OpenedIndex index, LoadOrderHolder holder, PluginFixtureData data, Language language)
    {
        index.Receive(holder, SnapshotOf(data, data.Plugins, gameReads: [], instanceRoot: data.InstanceRoot, language: language));
        return index.Queries.GetRecords(["acti"], data.Plugins.Single().Key, search: null, limit: 10, offset: 0).Value().Items.Single().FullName;
    }

    private sealed class StatusWatchingAdapter : DelegatingPluginAdapter
    {
        public StatusWatchingAdapter() : base(TestAdapters.Mutagen()) { }

        public OpenedIndex? Index { get; set; }
        public ConcurrentQueue<(bool SequenceMoved, LoadOrderState State)> Seen { get; } = new();
        public long Settled { get; set; }

        public override void KeepStateOf(IReadOnlySet<string> pluginPaths)
        {
            Watch();
            base.KeepStateOf(pluginPaths);
        }

        public override Answer<IPluginDocuments, PluginFailure> OpenDocuments(
            ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas, PluginStrings strings)
        {
            Watch();
            return base.OpenDocuments(modPath, loadOrder, schemas, strings);
        }

        private void Watch()
        {
            var index = Index ?? throw new InvalidOperationException("Expected the adapter's Index to be set before any reconcile.");
            Seen.Enqueue((index.Sequence > Settled, index.Status.State));
        }
    }

    private static readonly PluginAddress DataCopy = new("Fixture.esp", PluginOrigin.DataDirectory);

    private static PluginFixtureData LocalizedDoor(
        string name, out FormKey doorFormKey, Func<PluginFixtureBuilder, PluginFixtureBuilder>? withTheRest = null)
    {
        FormKey door = default;
        var builder = new PluginFixtureBuilder(name)
            .WithPlugin("Fixture.esp", mod =>
            {
                var added = mod.Doors.AddNew("MainDoor");
                added.Name = new TranslatedString(Language.English, "The Big Door");
                mod.UsingLocalization = true;
                door = added.FormKey;
            });
        var data = (withTheRest?.Invoke(builder) ?? builder).Build();
        doorFormKey = door;
        return data;
    }

    private static string[] StringsMovedIntoATranslation(PluginFixtureData data)
    {
        var translation = Path.Combine(data.DataFolder, "..", "Translation", "Strings");
        Directory.CreateDirectory(Path.GetDirectoryName(translation).Require());
        Directory.Move(Path.Combine(data.DataFolder, "Strings"), translation);
        return [.. Directory.EnumerateFiles(translation)];
    }

    private static void StringsOfADoorNamed(string doorName, string stringsFolder)
    {
        using var scratch = new ScratchDirectory("load-order-localized-new-strings-");
        var mod = new Mutagen.Bethesda.Fallout4.Fallout4Mod(ModKey.FromFileName("Fixture.esp"), Mutagen.Bethesda.Fallout4.Fallout4Release.Fallout4)
        {
            UsingLocalization = true,
        };
        mod.Doors.AddNew("MainDoor").Name = new TranslatedString(Language.English, doorName);
        ((IModGetter)mod).WriteToBinary(Path.Combine(scratch.Path, "Fixture.esp"));
        foreach (var file in Directory.EnumerateFiles(Path.Combine(scratch.Path, "Strings")))
            File.Copy(file, Path.Combine(stringsFolder, Path.GetFileName(file)), overwrite: true);
    }

    private static LoadOrderSnapshot SnapshotOf(
        PluginFixtureData data, IReadOnlyList<LoadOrderEntry> plugins, string[] gameReads, string? instanceRoot = null,
        Language language = Language.English) =>
        new(data.DataFolder, instanceRoot, GameRelease.Fallout4, SnapshotPlugins.Of(plugins), SnapshotPlugins.Active(plugins),
            SnapshotPlugins.LoadedWithNoLine(plugins), [], [], [.. gameReads.Select(HandedStrings.Stamped)], [], language);

    [Fact]
    public void ComparingCopiesOfARecordWhoseStringsFilesAreMissing_CarriesEachColumnsStringsFileOnItsName()
    {
        var holder = new LoadOrderHolder();
        using (var data = LocalizedDoor("load-order-localized-missing-compare", out var doorFormKey, builder => builder
            .WithPlugin("Other.esp", (mod, built) =>
            {
                mod.UsingLocalization = true;
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = built[0].ModKey });
                var copy = (Mutagen.Bethesda.Fallout4.Door)built[0].Doors.Single().DeepCopy();
                copy.Name = new TranslatedString(Language.English, "The Other Door");
                mod.Doors.Set(copy);
            })))
        {
            Directory.Delete(Path.Combine(data.DataFolder, "Strings"), recursive: true);

            using var index = Indexes.Open(holder);
            index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4);

            var compare = index.Queries.GetCompare(doorFormKey.ToString()).Value().Require();
            var name = Assert.Single(compare.Diffs, diff => diff.FieldName == "Name");
            Assert.Equal(
                ["Fixture_en.STRINGS, Fixture_en.ILSTRINGS, Fixture_en.DLSTRINGS", "Other_en.STRINGS, Other_en.ILSTRINGS, Other_en.DLSTRINGS"],
                name.CheckErrors.Require().OrderBy(entry => entry.Key, StringComparer.Ordinal).Select(entry => entry.Value));
        }
    }

    [Fact]
    public void ALocalizedRecordsListedName_FollowsTheStringsLanguageTheLoadOrderNames()
    {
        using var data = new PluginFixtureBuilder("load-order-localized-listing")
            .WithPlugin("Fixture.esp", mod =>
            {
                mod.UsingLocalization = true;
                mod.Activators.AddNew("MainLever").Name = new TranslatedString(
                    Language.English,
                    new KeyValuePair<Language, string>(Language.French, "Levier"),
                    new KeyValuePair<Language, string>(Language.English, "Lever"));
            })
            .Build();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        string? ListedName() =>
            index.Queries.GetRecords(["acti"], DataCopy, search: null, limit: 10, offset: 0).Value().Items.Single().FullName;
        string? ListedNameIn(Language language)
        {
            ReceiveInLanguage(index, holder, data, language);
            return ListedName();
        }

        var (french, english) = (ListedNameIn(Language.French), ListedNameIn(Language.English));

        Assert.Equal(("Levier", "Lever"), (french, english));
    }

    [Fact]
    public void ATreesListedName_FollowsTheStringsLanguageWhenItMoves()
    {
        using var data = LocalizedTree();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);

        var names = new[] { TreeNameIn(index, holder, data, Language.English), TreeNameIn(index, holder, data, Language.French) };

        Assert.Equal(new[] { "Lever", "Levier" }, names);
    }

    [Fact]
    public void ATreesListedName_FollowsTheStringsLanguageANewSessionNames()
    {
        using var data = LocalizedTree();
        var holder = new LoadOrderHolder();
        using (var cold = Indexes.Open(holder)) TreeNameIn(cold, holder, data, Language.English);
        using var warm = Indexes.Open(holder);

        Assert.Equal("Levier", TreeNameIn(warm, holder, data, Language.French));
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

public class PluginParticipationTests
{
    private static PluginFixtureData SharedNpcFixture(string prefix, out FormKey npcKey, bool pluginBEnabled = true)
    {
        FormKey key = default;
        var fixture = new PluginFixtureBuilder(prefix)
            .WithPlugin("PluginA.esm", mod => key = mod.Npcs.AddNew("SharedNPC").FormKey)
            .WithPlugin("PluginB.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("PluginA.esm") });
                mod.Npcs.Set(built[0].Npcs.First().DeepCopy());
            }, enabled: pluginBEnabled)
            .Build();
        npcKey = key;
        return fixture;
    }

    private static IReadOnlyList<LoadOrderEntry> WithBDisabled(PluginFixtureData fixture) =>
        [.. fixture.Plugins.Select(p => p.Name == "PluginB.esp" ? p with { Enabled = false } : p)];

    private static Dictionary<string, bool> WinnersByPlugin(OpenedIndex index, FormKey npcKey) =>
        index.StackOf(npcKey.ToString()).ToDictionary(o => o.Plugin, o => o.IsWinner);

    [Fact]
    public void DisablingAPluginByReconcile_MatchesIndexingItDisabledFromStart()
    {
        using var fixtureX = SharedNpcFixture("participation-flip-x", out var npcKeyX);
        using var fixtureY = SharedNpcFixture("participation-flip-y", out var npcKeyY, pluginBEnabled: false);

        var holder = new LoadOrderHolder();
        using var flipped = Indexes.Open(holder);
        flipped.Reconcile(holder, fixtureX.DataFolder, fixtureX.Plugins, GameRelease.Fallout4);
        flipped.Reconcile(holder, fixtureX.DataFolder, WithBDisabled(fixtureX), GameRelease.Fallout4);

        using var fromStart = Indexes.Reconciled(fixtureY);

        var flippedWinners = WinnersByPlugin(flipped, npcKeyX);
        var fromStartWinners = WinnersByPlugin(fromStart, npcKeyY);

        Assert.Equal(fromStartWinners, flippedWinners);
        Assert.Equal(new Dictionary<string, bool> { ["PluginA.esm"] = true }, flippedWinners);
    }

    [Fact]
    public void ADisabledPluginsSnapshotArrivingAgain_LeavesTheWinnersAsTheyWere()
    {
        using var fixture = SharedNpcFixture("participation-idempotent", out var npcKey);
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4);

        index.Reconcile(holder, fixture.DataFolder, WithBDisabled(fixture), GameRelease.Fallout4);
        var afterTheFlip = WinnersByPlugin(index, npcKey);

        PluginBinaries.Touch(fixture.Plugins[0].Path);
        index.NextCheck();
        var afterTheSnapshotArrivedAgain = WinnersByPlugin(index, npcKey);

        Assert.Equal(afterTheFlip, afterTheSnapshotArrivedAgain);
    }

    [Fact]
    public void DisabledOnlyFormKey_IsReadNowhere()
    {
        FormKey npcKey = default;
        using var fixture = new PluginFixtureBuilder("participation-lone")
            .WithPlugin("Disabled.esp", mod => npcKey = mod.Npcs.AddNew("OnlyInDisabled").FormKey, enabled: false)
            .Build();
        using var index = Indexes.Reconciled(fixture);

        Assert.Empty(index.StackOf(npcKey.ToString()));
        Assert.Null(index.Queries.GetWinner(npcKey.ToString()).Value());
    }

    [Fact]
    public void DisabledOnlyFormKey_DoesNotResolve()
    {
        FormKey npcKey = default, linker = default;
        using var fixture = new PluginFixtureBuilder("participation-lookup")
            .WithPlugin("Disabled.esp", mod => npcKey = mod.Npcs.AddNew("OnlyInDisabled").FormKey, enabled: false)
            .WithPlugin("Linker.esp", mod => linker = mod.Npcs.AddNew("Linker").FormKey)
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var resolution = index.ResolutionOf(
            linker.ToString(), new PluginAddress("Linker.esp", PluginOrigin.DataDirectory), npcKey.ToString());

        Assert.Equal(FormKeyResolutionState.Unresolved, resolution.State);
    }
}

public sealed class ProgressiveIndexingTests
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

    [Fact]
    public async Task MidLoad_AListingSortsItsRecordsByLoadPosition_WithALightPluginsLast()
    {
        var holder = new LoadOrderHolder();
        using var fx = new PluginFixtureBuilder("sm-progressive-order")
            .WithPlugin("Zulu.esm", mod => mod.Activators.AddNew("CZuluLever"))
            .WithPlugin("Alpha.esl", mod => mod.Activators.AddNew("AAlphaLever"))
            .WithPlugin("Beta.esm", mod => mod.Activators.AddNew("BBetaLever"))
            .WithPlugin("Patch.esp", (mod, masters) =>
            {
                foreach (var master in masters) mod.Activators.GetOrAddAsOverride(master.Activators.Single());
            })
            .WithPlugin("Late.esp")
            .BuildScattered();
        var (index, gate) = OpenGatedIndex(holder, gateBefore: "Late.esp");
        using var _ = index;
        using var __ = gate;

        var load = Task.Run(() => index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4));
        await gate.WaitUntilParkedAsync();

        var patch = fx.Plugins.Single(p => p.Name == "Patch.esp").Key;
        var listed = index.Queries.GetRecords(["acti"], patch, search: null, limit: 10, offset: 0).Value().Items.Select(r => r.EditorId);

        Assert.Equal(["CZuluLever", "BBetaLever", "AAlphaLever"], listed);

        gate.Release();
        await load;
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

public sealed class ReconcileDiffTests
{
    private static (OpenedIndex Index, GatedPluginAdapter Opens) MakeIndex(LoadOrderHolder holder)
    {
        var opens = new GatedPluginAdapter();
        return (Indexes.Open(holder, opens), opens);
    }

    private static ScatteredFixtureData TwoProviders(string prefix) =>
        new PluginFixtureBuilder(prefix)
            .WithPlugin("A.esm", mod => mod.Npcs.AddNew("SharedNPC"))
            .WithPlugin("B.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("A.esm") });
                mod.Npcs.Set(built[0].Npcs.First().DeepCopy());
            })
            .BuildScattered();

    private static PluginAddress Key(ScatteredFixtureData fx, string name) => fx.Plugins.Single(p => p.Name == name).Key;

    private static string SharedNpc(OpenedIndex index, ScatteredFixtureData fx) =>
        index.Queries.GetRecords(["npc_"], Key(fx, "A.esm"), search: null, limit: 10, offset: 0).Value().Items.Single().FormKey;

    private static string WinnerOf(OpenedIndex index, string formKey) =>
        index.StackOf(formKey).Single(copy => copy.IsWinner).Plugin;

    private static IReadOnlyList<(string FormKey, string Body)> Bodies(OpenedIndex index, PluginAddress plugin) =>
        [.. index.ListedIn(plugin).Select(row => (row.FormKey, index.BodyOf(row.FormKey, plugin)))];

    private static IReadOnlyList<LoadOrderEntry> With(IReadOnlyList<LoadOrderEntry> plugins, string name, Func<LoadOrderEntry, LoadOrderEntry> change) =>
        plugins.Select(p => p.Name == name ? change(p) : p).ToList();

    [Fact]
    public void Reorder_OpensNoPlugin_AndWinnersFollowTheNewOrder()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProviders("reconcile-reorder");
        var (index, opens) = MakeIndex(holder);
        using var _ = index;
        using var __ = opens;
        index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);
        var npc = SharedNpc(index, fx);
        Assert.Equal("B.esp", WinnerOf(index, npc));
        var opened = opens.OpenedTotal;
        var sequence = index.Sequence;
        var aKey = Key(fx, "A.esm");
        var bKey = Key(fx, "B.esp");
        var bodiesBefore = (A: Bodies(index, aKey), B: Bodies(index, bKey));

        var swapped = fx.Plugins.Select(p => p with { Line = p.Name == "A.esm" ? 1 : 0 }).ToList();
        index.Reconcile(holder, fx.DataFolder, swapped, GameRelease.Fallout4);

        Assert.Equal(opened, opens.OpenedTotal);
        Assert.Equal("A.esm", WinnerOf(index, npc));
        Assert.True(index.Sequence > sequence, "a reorder is a sweep, and a sweep is a projection");
        Assert.Equal(bodiesBefore.A, Bodies(index, aKey));
        Assert.Equal(bodiesBefore.B, Bodies(index, bKey));
    }

    [Fact]
    public void Disable_OpensNoPlugin_TheDisabledPluginIsReadNowhere_AndTheOtherProviderWins()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProviders("reconcile-disable");
        var (index, opens) = MakeIndex(holder);
        using var _ = index;
        using var __ = opens;
        index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);
        var npc = SharedNpc(index, fx);
        var opened = opens.OpenedTotal;
        var bKey = Key(fx, "B.esp");

        index.Reconcile(holder, fx.DataFolder, With(fx.Plugins, "B.esp", p => p with { Enabled = false }), GameRelease.Fallout4);

        Assert.Equal(opened, opens.OpenedTotal);
        Assert.Empty(index.ListedIn(bKey));
        Assert.NotNull(index.PluginResponseOf(bKey));
        Assert.Equal("A.esm", WinnerOf(index, npc));

        index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);
        Assert.Equal(opened, opens.OpenedTotal);
        Assert.Equal("B.esp", WinnerOf(index, npc));
    }

    [Fact]
    public void OverriddenPlugin_IsHeldBesideTheWinner_NeverWins_AndReprioritisingFlipsTheWinnerWithoutOpeningAPlugin()
    {
        var holder = new LoadOrderHolder();
        using var fx = new PluginFixtureBuilder("reconcile-losing")
            .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("FromModB"), origin: "ModB")
            .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("FromModA"), origin: "ModA")
            .BuildScattered();
        var snapshot = fx.Plugins;
        var (index, opens) = MakeIndex(holder);
        using var _ = index;
        using var __ = opens;

        index.Reconcile(holder, fx.DataFolder, snapshot, GameRelease.Fallout4);

        var modA = new PluginAddress("Shared.esp", "ModA");
        var modB = new PluginAddress("Shared.esp", "ModB");
        var only = Assert.Single(index.StackOf("000800:Shared.esp"));
        Assert.Equal(modA, new PluginAddress(only.Plugin, only.Origin));
        Assert.True(only.IsWinner);
        Assert.NotNull(index.PluginResponseOf(modB));

        var opened = opens.OpenedTotal;
        var flipped = snapshot.Select(p => p with { Winning = p.Origin == "ModB" }).ToList();
        index.Reconcile(holder, fx.DataFolder, flipped, GameRelease.Fallout4);
        only = Assert.Single(index.StackOf("000800:Shared.esp"));
        Assert.Equal(modB, new PluginAddress(only.Plugin, only.Origin));
        Assert.True(only.IsWinner);
        Assert.Equal(opened, opens.OpenedTotal);
    }

    [Fact]
    public void PluginAbsentFromSnapshot_IsUnregistered_AndReturnsWithoutAReindex()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProviders("reconcile-leave");
        var (index, opens) = MakeIndex(holder);
        using var _ = index;
        using var __ = opens;
        index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);
        var npc = SharedNpc(index, fx);
        var opened = opens.OpenedTotal;
        var bKey = Key(fx, "B.esp");

        index.Reconcile(holder, fx.DataFolder, fx.Plugins.Where(p => p.Name != "B.esp").ToList(), GameRelease.Fallout4);

        Assert.Null(index.PluginResponseOf(bKey));
        Assert.Empty(index.ListedIn(bKey));
        Assert.DoesNotContain(index.Status.IndexedPlugins, p => p.Name == "B.esp");
        Assert.Equal("A.esm", WinnerOf(index, npc));

        index.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4);

        Assert.Equal(opened, opens.OpenedTotal);
        Assert.NotNull(index.PluginResponseOf(bKey));
        Assert.Equal("B.esp", WinnerOf(index, npc));
    }

    [Fact]
    public void AfterRestart_ASnapshotWithoutAPlugin_UnregistersIt_AndOneWithItAgainAfterTheNext_RegistersItsRows_WithoutOpeningAPlugin()
    {
        var holder = new LoadOrderHolder();
        using var fx = TwoProviders("reconcile-restart");
        var (first, firstOpens) = MakeIndex(holder);
        using (first)
        using (firstOpens)
        {
            first.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4, fx.InstanceRoot);
        }

        var (second, secondOpens) = MakeIndex(holder);
        using (second)
        using (secondOpens)
        {
            second.Reconcile(holder, fx.DataFolder, fx.Plugins.Where(p => p.Name != "B.esp").ToList(), GameRelease.Fallout4, fx.InstanceRoot);

            Assert.Equal(0, secondOpens.OpenedTotal);
            Assert.Empty(second.ListedIn(Key(fx, "B.esp")));
            Assert.Equal("A.esm", WinnerOf(second, SharedNpc(second, fx)));
        }

        var (third, thirdOpens) = MakeIndex(holder);
        using var _ = third;
        using var __ = thirdOpens;
        third.Reconcile(holder, fx.DataFolder, fx.Plugins, GameRelease.Fallout4, fx.InstanceRoot);

        Assert.Equal(0, thirdOpens.OpenedTotal);
        Assert.Equal("B.esp", WinnerOf(third, SharedNpc(third, fx)));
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

public partial class RegistrationScopingTests
{
    [Theory]
    [InlineData(BetaAbsent)]
    [InlineData(BetaDisabled)]
    public void APluginTheSnapshotLeavesInactive_AnswersNoReadOfARecord_WhileTheOtherProviderStillAnswers(string snapshot)
    {
        using var fx = Build("registration-inactive-reads");
        var index = fx.Index;
        Assert.Equal(fx.BetaRecords, fx.BetaRecordsFound());

        fx.Reconcile(fx.Snapshot(snapshot));

        Assert.Null(index.Queries.GetWinner(fx.BetaNpcFk).Value());
        Assert.Null(index.CopyIn(fx.BetaNpcFk, BetaKey));
        Assert.Null(index.Queries.GetCompare(fx.BetaNpcFk).Value());
        var only = Assert.Single(index.StackOf(fx.SharedNpcFk));
        Assert.Equal(AlphaKey, new PluginAddress(only.Plugin, only.Origin));
        Assert.True(only.IsWinner);
        Assert.DoesNotContain(fx.EveryListedRecord(), r => r.Plugin == BetaKey.Name);
        Assert.Empty(index.Queries.GetPluginRecordTypes(BetaKey).Value());
        Assert.Equal(FormKeyResolutionState.Unresolved, fx.ResolutionOfBetasNpc());
        Assert.Empty(index.Queries.GetReferencesInActiveOrCompiledPlugins(fx.BetaRaceFk).Value());
        Assert.Empty(index.Queries.GetInteriorCells(BetaKey).Value());
        Assert.Null(index.PlacementGroupIn(BetaKey, fx.BetaCellFk, fx.BetaPlacedFk));
        Assert.Empty(index.Queries.GetContainerChildren(BetaKey, fx.BetaQuestFk).Value());
    }

    [Fact]
    public void APluginAbsentThenRestored_AnswersAgainWithoutReindex()
    {
        using var fx = Build("registration-reregister");
        var index = fx.Index;
        fx.Reconcile(fx.WithoutBeta);
        Assert.Empty(fx.BetaRecordsFound());
        var opened = fx.Opens.OpenedTotal;

        fx.Reconcile(fx.Plugins.Plugins);

        Assert.Equal(opened, fx.Opens.OpenedTotal);
        Assert.Equal(fx.BetaRecords, fx.BetaRecordsFound());
        var stack = index.StackOf(fx.SharedNpcFk);
        Assert.Equal(2, stack.Count);
        Assert.True(stack.Single(e => e.Plugin == BetaKey.Name).IsWinner);
        var winner = index.Queries.GetWinner(fx.SharedNpcFk).Value().Require();
        Assert.Equal(BetaKey, new PluginAddress(winner.Plugin, winner.Origin));
        Assert.NotEqual(FormKeyResolutionState.Unresolved, fx.ResolutionOfBetasNpc());
        Assert.NotNull(index.PlacementGroupIn(BetaKey, fx.BetaCellFk, fx.BetaPlacedFk));
        Assert.NotEmpty(index.Queries.GetContainerChildren(BetaKey, fx.BetaQuestFk).Value());
    }

    [Fact]
    public async Task AFileThatWentAway_ReadsNothing_AndItsReturnWithNewBytesIsOpenedOnce()
    {
        using var fx = Build("registration-unindex");
        var betaPath = fx.Plugins.Plugins.Single(p => p.Name == BetaKey.Name).Path;
        var opened = fx.Opens.OpenedTotal;

        File.Delete(betaPath);
        fx.Index.NextCheck();

        Assert.Empty(fx.Index.ListedIn(BetaKey));

        var beta = new Fallout4Mod(ModKey.FromFileName(BetaKey.Name), Fallout4Release.Fallout4);
        beta.Npcs.AddNew("NpcBAgain");
        beta.WriteToBinary(betaPath);
        fx.Reconcile(fx.WithoutBeta);
        fx.Reconcile(fx.Plugins.Plugins);

        Assert.Equal(opened + 1, fx.Opens.OpenedTotal);
        Assert.NotEmpty(fx.Index.ListedIn(BetaKey));
    }
}
