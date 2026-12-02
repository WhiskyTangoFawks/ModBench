using System.Text.Json.Nodes;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using Noggog;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests;

public sealed partial class CaseOnlyPluginNamesTests
{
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
}

public partial class CompoundPluginIdentityTests
{
    [Fact]
    public void TwoOrigins_SameFilenameSameFormKey_APluginsRecordCounts_AreOfItsOriginOnly()
    {
        using var fixture = SharedFilenameFixtureWhereDeterministicFormIdAssignmentGivesBothModsTheSameNpcFormKey("identity-count", out _);
        using var index = Indexes.Open(_holder);
        WithWinner(index, fixture, ModA);

        Assert.Equal(1, index.CountOf(ModA, "npc_"));
        Assert.Equal(0, index.CountOf(ModB, "npc_"));
    }
}

public sealed partial class DiagnosedContainerTests
{
    [Fact]
    public void AQuestHoldingATopic_ReportsItsChildren_WhenItsPluginIsNotActive() =>
        Assert.True(SearchedInAPluginThatIsNotActive(Quest).HasContainerChildren);

    [Fact]
    public void ARefusedNavmesh_MarksTheCellAboveIt_WhenItsPluginIsNotActive() =>
        Assert.True(SearchedInAPluginThatIsNotActive(CellFormKey).HasParseFailure);
}

public sealed partial class HandEditsReachTheNextCheckTests
{
    [Fact]
    public void ADocumentTheTreeGains_LandsAsARecordListedAsAdded()
    {
        var formKey = "000F00:Fixture.esp";
        var body = _index.BodyOf(_npc, _mod.Key)
            .Replace(_npc, formKey, StringComparison.Ordinal)
            .Replace("\"FixtureNpc\"", "\"HandCreated\"", StringComparison.Ordinal);
        SourceMods.RepositoryOf(_mod).Put(_mod.Key, new SourceDocument(formKey, "npc_", "HandCreated", body)).Wrote();

        _index.NextCheck();

        Assert.Equal("HandCreated", _index.CopyIn(formKey, _mod.Key)?.EditorId);
        var listing = _index.Queries.GetRecords(["npc_"], _mod.Key, search: null, limit: 50, offset: 0).Value();
        Assert.Equal(WorkingTreeState.Added, listing.Items.Single(i => i.FormKey == formKey).WorkingTreeState);
    }
}

public sealed partial class InactivePluginProjectionTests
{
    [Theory]
    [InlineData(true, 1)]
    [InlineData(false, 0)]
    public void ASearch_FindsARecordOfAPluginThatIsNotActive_OnlyWhenItSearchesThatPlugin(bool ofThatPlugin, int found)
    {
        Reconcile(active: false);

        var answer = _index.Queries.GetRecords(types: null, ofThatPlugin ? _mod.Key : null, search: "FixtureNpc", limit: 100, offset: 0).Value();

        Assert.Equal(found, answer.Items.Count(item => item.FormKey == _npc));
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

public sealed partial class LoadOrderLocalizedTests
{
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

public sealed partial class ParseFailedRecordTests
{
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
}

public sealed partial class PluginAddressComparisonTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("plugin-address-comparison")
        .WithPlugin("Cased.esp", mod => mod.Npcs.AddNew("FromCased").Race.SetTo(mod.Races.AddNew("CasedRace")), origin: "CasedMod")
        .BuildScattered();

    private readonly OpenedIndex _index;

    public PluginAddressComparisonTests() => _index = Indexes.Reconciled(_fixture);

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static readonly PluginAddress OtherCase = new("CASED.ESP", "casedmod");

    [Fact]
    public void ThePluginsRecordTypes_AnswerUnderAnotherCase()
    {
        Assert.Equal(1, _index.CountOf(OtherCase, "NPC_"));
    }

    [Fact]
    public void AListingUnderAnotherCase_AnswersThePluginsRows()
    {
        Assert.Equal(["CasedRace", "FromCased"], _index.ListedIn(OtherCase).Select(row => row.EditorId).Order(StringComparer.Ordinal));
    }

    private string UnderAnotherCase(string editorId) =>
        _index.ListedIn(_fixture.Plugins.Single().Key)
            .Single(row => row.EditorId == editorId).FormKey.ToUpperInvariant();

    [Fact]
    public void AnIndexReopenedUnderAnotherCase_HoldsOneCopyOfItsRecord()
    {
        var entry = _fixture.Plugins.Single();
        Indexes.Reconciled(_fixture, _fixture.InstanceRoot).Dispose();

        using var reopened = Indexes.Reconciled(_fixture.DataFolder,
            [entry with { Name = OtherCase.Name, Origin = OtherCase.Origin }], _fixture.InstanceRoot);

        Assert.Equal(1, reopened.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value().Total);
    }
}

public class PluginDocumentsTests
{
    [Fact]
    public void APluginsDocuments_OfTwoOriginsOfOneFilename_AreScopedToTheOrigin()
    {
        using var fixture = new PluginFixtureBuilder("bulk-read-origins")
            .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("FromModA"), origin: "ModA")
            .WithPlugin("Shared.esp", mod =>
            {
                mod.Npcs.AddNew("FromModB");
                mod.Npcs.AddNew("SecondFromModB");
            }, origin: "ModB")
            .BuildScattered();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        var header = PluginHeader.FormKeyFor(ModKey.FromFileName("Shared.esp"));
        (IReadOnlyList<RecordSummary> Records, string HeaderOrigin) ListedWhileWinning(string origin)
        {
            var plugin = new PluginAddress("Shared.esp", origin);
            index.WithWinner(holder, fixture.DataFolder, fixture.Plugins, origin);
            return (index.ListedIn(plugin), index.DocumentOf(header, plugin).Origin);
        }

        var fromA = ListedWhileWinning("ModA");
        Assert.Empty(index.ListedIn(new PluginAddress("Shared.esp", "ModB")));
        var fromB = ListedWhileWinning("ModB");

        var single = Assert.Single(fromA.Records);
        Assert.Equal("FromModA", single.EditorId);
        Assert.Equal("ModA", single.Origin);
        Assert.Equal(2, fromB.Records.Count);
        Assert.All(fromB.Records, d => Assert.Equal("ModB", d.Origin));

        Assert.Equal("ModA", fromA.HeaderOrigin);
        Assert.Equal("ModB", fromB.HeaderOrigin);
    }
}

public sealed partial class PluginGroupsTests(PluginGroupsTests.TwoPlugins shared) : IClassFixture<PluginGroupsTests.TwoPlugins>
{
    private static readonly PluginAddress OneOfEveryKind = new("OneOfEveryKind.esp", "OneOfEveryKindMod");
    private static readonly PluginAddress HeldByAnotherRecord = new("Held.esp", "HeldMod");

    public sealed class TwoPlugins : IDisposable
    {
        private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("plugin-groups")
            .WithPlugin(OneOfEveryKind.Name, mod =>
            {
                mod.Npcs.AddNew("GroupNpc");
                mod.Armors.AddNew("GroupArmor");
                mod.ArmorAddons.AddNew("GroupArmorAddon");
                mod.Keywords.AddNew("GroupKeyword");
                mod.Activators.AddNew("GroupLever");

                var quest = new Quest(mod) { EditorID = "GroupQuest" };
                var topic = new DialogTopic(mod) { EditorID = "GroupTopic", Name = "Greeting" };
                quest.DialogTopics.Add(topic);
                mod.Quests.Add(quest);

                var world = mod.Worldspaces.AddNew("GroupWorld");
                world.Name = "Group World";
                var exterior = new Cell(mod) { Name = "Group Clearing", Grid = new CellGrid { Point = new P2Int(3, -2) } };
                var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = -1 };
                subBlock.Items.Add(exterior);
                var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = -1 };
                block.Items.Add(subBlock);
                world.SubCells.Add(block);

                mod.AddInteriorCells(new Cell(mod) { EditorID = "GroupRoom", Name = "Group Room" });
            }, origin: OneOfEveryKind.Origin)
            .WithPlugin(HeldByAnotherRecord.Name, mod =>
            {
                var topic = new DialogTopic(mod) { EditorID = "HeldTopic" };
                topic.Responses.Add(new DialogResponses(mod) { EditorID = "HeldResponse" });
                var quest = new Quest(mod) { EditorID = "HeldQuest" };
                quest.DialogTopics.Add(topic);
                quest.DialogBranches.Add(new DialogBranch(mod) { EditorID = "HeldBranch" });
                quest.Scenes.Add(new Scene(mod) { EditorID = "HeldScene" });
                mod.Quests.Add(quest);

                var room = new Cell(mod) { EditorID = "HeldRoom" };
                room.Temporary.Add(new PlacedObject(mod) { EditorID = "HeldRef" });
                room.Persistent.Add(new PlacedNpc(mod) { EditorID = "HeldActor" });
                mod.AddInteriorCells(room);
            }, origin: HeldByAnotherRecord.Origin)
            .BuildScattered();

        internal OpenedIndex Index { get; }

        public TwoPlugins() => Index = Indexes.Reconciled(_fixture);

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }

    private readonly IQueries _queries = shared.Index.Queries;

    [Fact]
    public void APluginsRecordTypes_AreInTheOrderOfTheirNames()
    {
        var names = _queries.GetPluginRecordTypes(OneOfEveryKind).Value().Select(t => t.DisplayName);

        Assert.Equal(["Activator", "Armor", "Armor Addon", "Cell", "Keyword", "Non-Player Character", "Quest", "Worldspace"], names);
    }

    [Fact]
    public void TheCellGroup_CountsTheInteriorCellsItLists_AndTheCellsItsListingHolds()
    {
        var group = Assert.Single(_queries.GetPluginRecordTypes(OneOfEveryKind).Value(), t => t.Type == "cell");
        var interiors = _queries.GetInteriorCells(OneOfEveryKind).Value().SelectMany(b => b.SubBlocks).Sum(s => s.Cells.Count);
        var listed = _queries.GetRecords(["cell"], OneOfEveryKind, search: null, limit: 10, offset: 0).Value();

        Assert.Equal((1, 1, 1), (group.Count, interiors, listed.Total));
        Assert.Equal(group.Count, listed.Items.Count);
    }

    [Theory]
    [InlineData("refr")]
    [InlineData("achr")]
    [InlineData("dial")]
    [InlineData("info")]
    [InlineData("dlbr")]
    [InlineData("scen")]
    public void ARecordAnotherRecordHolds_HasNoGroupOfItsOwn_ButASearchFindsIt(string type)
    {
        var group = _queries.GetRecords([type], HeldByAnotherRecord, search: null, limit: 10, offset: 0).Value();
        var found = _queries.GetRecords([type], HeldByAnotherRecord, search: "Held", limit: 10, offset: 0).Value();

        Assert.Equal((0, 1), (group.Total, found.Total));
        Assert.DoesNotContain(_queries.GetPluginRecordTypes(HeldByAnotherRecord).Value(), t => t.Type == type);
    }
}

public sealed partial class ProgressiveIndexingTests
{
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

public sealed partial class RealDataReadGoldenTests
{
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
}

public sealed class RecordListOrderTests
{
    private static readonly PluginAddress Patch = new("Patch.esp", "PatchMod");

    private static List<string?> ActivatorsOfPatch(ScatteredFixtureData fixture)
    {
        using var index = Indexes.Reconciled(fixture);
        return [.. index.Queries.GetRecords(["acti"], Patch, search: null, limit: 10, offset: 0).Value().Items.Select(r => r.EditorId)];
    }

    [Fact]
    public void AGroupsRecords_ListALightMastersRecordsAfterAFullMastersLoadedAfterIt()
    {
        using var fixture = new PluginFixtureBuilder("record-list-light-order")
            .WithPlugin("Light.esl", mod => mod.Activators.AddNew("ALightLever"), origin: "LightMod")
            .WithPlugin("Full.esm", mod => mod.Activators.AddNew("ZFullLever"), origin: "FullMod")
            .WithPlugin("Patch.esp", (mod, masters) =>
            {
                mod.Activators.GetOrAddAsOverride(masters[0].Activators.Single());
                mod.Activators.GetOrAddAsOverride(masters[1].Activators.Single());
            }, origin: Patch.Origin)
            .BuildScattered();

        Assert.Equal(["ZFullLever", "ALightLever"], ActivatorsOfPatch(fixture));
    }

    [Theory]
    [InlineData(false, true, new[] { "ZTwinLever", "ALateLever" })]
    [InlineData(true, false, new[] { "ALateLever", "ZTwinLever" })]
    public void AFilenamesFormIds_SortAsThePluginTheGameLoadsUnderIt_NotAnOverriddenCopy(
        bool winnerIsLight, bool loserIsLight, string[] expected)
    {
        static Action<Fallout4Mod> Twin(bool isLight) => mod =>
        {
            mod.IsSmallMaster = isLight;
            mod.Activators.AddNew("ZTwinLever");
        };
        using var fixture = new PluginFixtureBuilder("record-list-twin-order")
            .WithPlugin("Twin.esp", Twin(loserIsLight), origin: "LoserTwin")
            .WithPlugin("Twin.esp", Twin(winnerIsLight), origin: "WinnerTwin")
            .WithPlugin("Late.esm", mod => mod.Activators.AddNew("ALateLever"), origin: "LateMod")
            .WithPlugin("Patch.esp", (mod, masters) =>
            {
                mod.Activators.GetOrAddAsOverride(masters[1].Activators.Single());
                mod.Activators.GetOrAddAsOverride(masters[2].Activators.Single());
            }, origin: Patch.Origin)
            .BuildScattered();

        Assert.Equal(expected, ActivatorsOfPatch(fixture));
    }
}

public sealed partial class RecordQueriesTests(RecordQueriesTests.TwoNpcs shared) : IClassFixture<RecordQueriesTests.TwoNpcs>, IDisposable
{
    private const string PluginName = "TestPlugin.esp";
    private const string Npc01 = "000800:TestPlugin.esp";
    private static readonly PluginAddress PluginKey = new(PluginName, "TestMod");

    private static PluginFixtureBuilder TwoNpcsPlugin() => new PluginFixtureBuilder("record-query").WithPlugin(PluginName, mod =>
    {
        var npc01 = mod.Npcs.AddNew("TestNPC01");
        const Npc.AggressionType nonDefaultSoTheColumnIsNotSkippedAsAbsent = Npc.AggressionType.Aggressive;
        npc01.Aggression = nonDefaultSoTheColumnIsNotSkippedAsAbsent;
        mod.Npcs.AddNew("TestNPC02");
    }, origin: PluginKey.Origin);

    public sealed class TwoNpcs : IDisposable
    {
        private readonly ScatteredFixtureData _fixture = TwoNpcsPlugin().BuildScattered();

        internal OpenedIndex Index { get; }

        public TwoNpcs() => Index = Indexes.Reconciled(_fixture);

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }

    private readonly IQueries _svc = shared.Index.Queries;
    private readonly List<IDisposable> _built = [];

    public void Dispose()
    {
        foreach (var built in Enumerable.Reverse(_built)) built.Dispose();
    }

    private ScatteredFixtureData Built(PluginFixtureBuilder builder)
    {
        var fixture = builder.BuildScattered();
        _built.Add(fixture);
        return fixture;
    }

    private OpenedIndex Reconciled(ScatteredFixtureData fixture, IPluginAdapter? adapter = null)
    {
        var index = Indexes.Reconciled(fixture, adapter: adapter);
        _built.Add(index);
        return index;
    }

    private OpenedIndex Reconciled(PluginFixtureBuilder builder) => Reconciled(Built(builder));

    private OpenedIndex WithAnUnreadableNpc(string unreadable)
    {
        var dataFolder = new ScratchDirectory("medit-record-query-unreadable-");
        _built.Add(dataFolder);
        var path = Path.Combine(dataFolder, FormKey.Factory(unreadable).ModKey.FileName);
        DeletedNpcPlugin.WriteHoldingFields(path, FormKey.Factory(unreadable));
        var index = Indexes.Reconciled(
            dataFolder,
            [new LoadOrderEntry(Path.GetFileName(path), path, PluginOrigin.DataDirectory, Line: 0, Enabled: true, Winning: true)]);
        _built.Add(index);
        return index;
    }

    private sealed record CompiledPluginRow(bool IsCompiledPlugin, bool PluginSourceUnreadable);

    private CompiledPluginRow PluginRowOf(ScatteredFixtureData fixture)
    {
        var plugin = Reconciled(fixture).PluginResponseOf(PluginKey) ?? throw new InvalidOperationException("Expected the plugin's row.");
        return new(plugin.IsCompiledPlugin, plugin.PluginSourceUnreadable is not null);
    }

    private OpenedIndex PatchOfAGhostMaster() => Reconciled(new PluginFixtureBuilder("record-query")
        .WithPlugin("Patch.esp", mod => mod.Npcs.AddNew("PatchedNpc").Race.SetTo(new FormKey(ModKey.FromFileName("Ghost.esm"), 0x800))));

    [Fact]
    public void AListing_PagesTheRecordsOfTheTypesItNames_ThatMatchTheSearch()
    {
        var index = Reconciled(new PluginFixtureBuilder("record-query").WithPlugin(PluginName, mod =>
        {
            mod.Npcs.AddNew("Npc1");
            mod.Npcs.AddNew("Npc2");
            mod.Npcs.AddNew("Npc3");
            mod.Npcs.AddNew("Npc4");
            mod.Keywords.AddNew("NpcKeyword");
            mod.Npcs.AddNew("Other");
        }));

        var page = index.Queries.GetRecords(types: ["npc_"], plugin: null, search: "Npc", limit: 2, offset: 1).Value();

        Assert.Equal(4, page.Total);
        Assert.Equal(["Npc2", "Npc3"], EditorIds(page));
    }

    [Theory]
    [InlineData("01000800", "Patch.esp")]
    [InlineData("0x01000800", "Patch.esp")]
    [InlineData("FE000800", "Light.esp")]
    [InlineData("00000800", "Base.esm")]
    public void AFormIdSearch_FindsTheFormKeyItNames(string formId, string plugin)
    {
        var index = Reconciled(new PluginFixtureBuilder("record-query")
            .WithPlugin("Base.esm", mod => mod.Npcs.AddNew("BaseNpc"))
            .WithPlugin("Light.esp", mod =>
            {
                mod.ModHeader.Flags = Fallout4ModHeader.HeaderFlag.Small;
                mod.Npcs.AddNew("LightNpc");
            })
            .WithPlugin("Patch.esp", mod => mod.Npcs.AddNew("PatchNpc")));

        var page = index.Queries.GetRecords(types: null, plugin: null, search: formId, limit: 20, offset: 0).Value();

        Assert.Equal([$"000800:{plugin}"], FormKeys(page));
    }

    [Theory]
    [InlineData("FE000800", "000800:L0.esp")]
    [InlineData("FE001800", "000800:L1.esp")]
    [InlineData("FE001FFF", "000FFF:L1.esp")]
    [InlineData("01000800", "000800:F1.esp")]
    public void ALightFormId_DecodesItsIndexAndIdSeparately(string formId, string formKey)
    {
        var index = Roster(("F0.esm", false, true), ("L0.esp", true, true), ("F1.esp", false, true), ("L1.esp", true, true));

        var page = index.Queries.GetRecords(types: null, plugin: null, search: formId, limit: 20, offset: 0).Value();

        Assert.Equal([formKey], FormKeys(page));
    }

    [Fact]
    public void AFormId_CountsOnlyActivePlugins()
    {
        var index = Roster(("F0.esm", false, true), ("Off.esp", false, false), ("F1.esp", false, true));

        var page = index.Queries.GetRecords(types: null, plugin: null, search: "01000800", limit: 20, offset: 0).Value();

        Assert.Equal(["000800:F1.esp"], FormKeys(page));
    }

    [Fact]
    public void FE_IsAFullIndex_WhereNoActivePluginIsLight()
    {
        var fixture = Built(new PluginFixtureBuilder("record-query-full-index")
            .WithPlugin("P254.esp", mod => mod.Npcs.Add(new Npc(new FormKey(mod.ModKey, 0x800), Fallout4Release.Fallout4))));
        fixture.Plugins = [.. Enumerable.Range(0, 254).Select(i => UnwrittenActivePlugin(fixture.DataFolder, i)), fixture.Plugins.Single() with { Line = 254 }];
        var index = Reconciled(fixture);

        var page = index.Queries.GetRecords(types: null, plugin: null, search: "FE000800", limit: 20, offset: 0).Value();

        Assert.Equal(["000800:P254.esp"], FormKeys(page));
    }

    [Fact]
    public void AFormIdNoActivePluginHolds_SearchesAsTyped()
    {
        var index = Reconciled(new PluginFixtureBuilder("record-query").WithPlugin(PluginName, mod => mod.Npcs.AddNew("Npc7F000800")));

        var page = index.Queries.GetRecords(types: null, plugin: null, search: "7F000800", limit: 20, offset: 0).Value();

        Assert.Equal(["Npc7F000800"], EditorIds(page));
    }

    private static LoadOrderEntry UnwrittenActivePlugin(string dataFolder, int line) =>
        new($"P{line:D3}.esp", Path.Combine(dataFolder, $"P{line:D3}.esp"), PluginOrigin.DataDirectory, line, Enabled: true, Winning: true);

    private static IReadOnlyList<string> FormKeys(PagedResult<RecordSummary> page) => [.. page.Items.Select(r => r.FormKey)];

    private static IReadOnlyList<string?> EditorIds(PagedResult<RecordSummary> page) => [.. page.Items.Select(r => r.EditorId)];

    private static readonly uint[] IdsEachPluginHolds = [0x800, 0xFFF];

    private OpenedIndex Roster(params (string Name, bool Light, bool Active)[] plugins)
    {
        var builder = new PluginFixtureBuilder("record-query-roster");
        foreach (var (name, light, active) in plugins)
        {
            builder.WithPlugin(name, mod =>
            {
                if (light) mod.ModHeader.Flags = Fallout4ModHeader.HeaderFlag.Small;
                foreach (var id in IdsEachPluginHolds) mod.Npcs.Add(new Npc(new FormKey(mod.ModKey, id), Fallout4Release.Fallout4));
            }, enabled: active);
        }
        return Reconciled(builder);
    }

    [Fact]
    public void AListingOfNoType_ListsEveryTypeButTheHeader()
    {
        var index = Reconciled(new PluginFixtureBuilder("record-query").WithPlugin(PluginName, mod =>
        {
            mod.Npcs.AddNew("TheNpc");
            mod.Keywords.AddNew("TheKeyword");
        }));

        var page = index.Queries.GetRecords(types: null, plugin: null, search: null, limit: 10, offset: 0).Value();

        Assert.Equal(["TheNpc", "TheKeyword"], EditorIds(page));
    }

    [Theory]
    [InlineData(PluginOrigin.DataDirectory, new[] { "InData" })]
    [InlineData("OtherOrigin", new string[0])]
    public void AListingOfAPlugin_ListsOnlyTheCopiesItsOriginProvides(string origin, string[] expected)
    {
        var index = Reconciled(new PluginFixtureBuilder("record-query")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("InOther"), origin: "OtherOrigin")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("InData"))
            .WithPlugin("Other.esp", mod => mod.Npcs.AddNew("InAnotherFilename")));

        var page = index.Queries.GetRecords(types: ["npc_"], plugin: new PluginAddress(PluginName, origin), search: null, limit: 10, offset: 0).Value();

        Assert.Equal(expected, EditorIds(page));
    }

    [Fact]
    public void AListedRow_CarriesTheFactsTheIndexDerives_ThePageAfterTheTotal()
    {
        var index = Reconciled(new PluginFixtureBuilder("record-query").WithPlugin(PluginName, mod =>
        {
            var holder = new Quest(mod) { EditorID = "Holder", Name = "Full" };
            holder.DialogTopics.Add(new DialogTopic(mod) { EditorID = "Held" });
            mod.Quests.Add(holder);
            mod.Quests.AddNew("Bare");
            mod.Quests.AddNew("BeyondThePage");
        }, origin: PluginKey.Origin));

        var result = index.Queries.GetRecords(types: ["qust"], plugin: null, search: null, limit: 2, offset: 0).Value();

        Assert.Equal(3, result.Total);
        Assert.Equal(
            [
                new RecordSummary(
                    "000800:TestPlugin.esp", PluginName, 0, true, "Holder", PluginKey.Origin, WorkingTreeState.None,
                    HasContainerChildren: true, FullName: "Full"),
                new RecordSummary("000802:TestPlugin.esp", PluginName, 0, true, "Bare", PluginKey.Origin),
            ],
            result.Items);
    }

    private const string NpcWithNoWinnerYet = "000800:Base.esm";
    private static readonly FormKey AbsentFromLater = FormKey.Factory("000FFF:Later.esp");

    private async Task WhileNoCopyIsFlaggedWinner(Action<OpenedIndex> asked, Action<OpenedIndex>? afterwards = null, FormKey? raceOfBase = null)
    {
        var fixture = Built(new PluginFixtureBuilder("record-query")
            .WithPlugin("Base.esm", mod =>
            {
                var npc = mod.Npcs.AddNew("AsTheMasterHasIt");
                if (raceOfBase is { } race) npc.Race.SetTo(race);
            })
            .WithPlugin("Winner.esp", (mod, earlier) => mod.Npcs.Add(earlier[0].Npcs.Single().DeepCopy()))
            .WithPlugin("Next.esp", (mod, earlier) => mod.Npcs.Add(earlier[0].Npcs.Single().DeepCopy()), enabled: false)
            .WithPlugin("Later.esp"));
        var holder = new LoadOrderHolder();
        using var gate = new GatedPluginAdapter();
        using var index = Indexes.Open(holder, gate);
        index.Reconcile(holder, fixture.DataFolder, [.. fixture.Plugins.Where(p => p.Name != "Later.esp")], GameRelease.Fallout4);
        gate.ParkNextOpenOf("Later.esp");
        var winnerDeactivated = fixture.Plugins
            .Select(p => p.Name switch { "Winner.esp" => p with { Enabled = false }, "Next.esp" => p with { Enabled = true }, _ => p })
            .ToList();
        var load = Task.Run(() => index.Reconcile(holder, fixture.DataFolder, winnerDeactivated, GameRelease.Fallout4));
        await gate.WaitUntilParkedAsync();

        try
        {
            asked(index);
        }
        finally
        {
            gate.Release();
            await load;
        }
        afterwards?.Invoke(index);
    }

    private OpenedIndex KeywordReferredToFromBaseAndPatch() => Reconciled(new PluginFixtureBuilder("record-query")
        .WithPlugin("Target.esp", mod => mod.Keywords.AddNew("Target"))
        .WithPlugin("Base.esp", (mod, prev) =>
        {
            var npc = mod.Npcs.AddNew("Referrer");
            npc.Keywords = [prev[0].Keywords.Single().ToLink()];
        })
        .WithPlugin("Patch.esp", (mod, prev) => mod.Npcs.Add(prev[1].Npcs.Single().DeepCopy())));

    private CompareResult Compared(PluginFixtureBuilder plugins, string formKey = "000800:Base.esp") =>
        Reconciled(plugins).Queries.GetCompare(formKey).Value() ?? throw new InvalidOperationException($"Expected a comparison of {formKey}.");

    private static IReadOnlyList<FieldDiff> Children(FieldDiff diff) =>
        diff.Children ?? throw new InvalidOperationException($"Expected \"{diff.FieldName}\" to have children.");

    [Fact]
    public void APluginsRecordTypes_AreEachCounted()
    {
        var result = _svc.GetPluginRecordTypes(PluginKey).Value();

        Assert.Equal(2, Assert.Single(result, r => r.Type == "npc_").Count);
        Assert.All(result, r => Assert.True(r.Count > 0));
    }

    [Fact]
    public void ARecordTypesCount_HoldsNoRecordAnotherOfThePluginsRecordsHolds_WhateverTheCaseThePluginIsAskedIn()
    {
        var index = Reconciled(new PluginFixtureBuilder("record-query").WithPlugin(PluginName, mod =>
        {
            var room = new Cell(mod) { EditorID = "Room" };
            room.Temporary.Add(new PlacedObject(mod) { EditorID = "Chair" });
            room.Temporary.Add(new PlacedObject(mod) { EditorID = "Table" });
            mod.AddInteriorCells(room);
            mod.Statics.AddNew("Rock");
        }, origin: PluginKey.Origin));

        var counts = index.Queries.GetPluginRecordTypes(PluginKey with { Name = PluginName.ToUpperInvariant() }).Value();

        Assert.Equal([("cell", 1), ("stat", 1)], counts.Select(c => (c.Type, c.Count)).Order());
    }

    [Fact]
    public void APluginsRecordType_IsNamedAsXEditNamesIt_WhileTheSignatureStaysTheKey()
    {
        Assert.Equal("Non-Player Character", Assert.Single(_svc.GetPluginRecordTypes(PluginKey).Value(), r => r.Type == "npc_").DisplayName);
    }

    private static PluginFixtureBuilder ManyTypesPlugin() => new PluginFixtureBuilder("record-query").WithPlugin(PluginName, mod =>
    {
        mod.Npcs.AddNew("Npc");
        mod.Quests.AddNew("Quest");
        var subBlock = new CellSubBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellSubBlock };
        subBlock.Cells.Add(new Cell(mod) { EditorID = "Cell" });
        var block = new CellBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellBlock };
        block.SubBlocks.Add(subBlock);
        mod.Cells.Records.Add(block);
        mod.Worldspaces.AddNew("World");
    }, origin: PluginKey.Origin);

    private OpenedIndex ManyTypes() => Reconciled(ManyTypesPlugin());

    [Fact]
    public void APluginsRecordType_IsCreatable_ExactlyWhenTheGameGivesItATopLevelGroup_AHeldTypeWhoseReadFailedIncluded()
    {
        var index = Reconciled(Built(ManyTypesPlugin()), new DiagnosingAdapter { FailedRecordType = "refr" });

        var result = index.Queries.GetPluginRecordTypes(PluginKey).Value();

        Assert.Equal(
            [("cell", true), ("npc_", true), ("qust", true), ("refr", false), ("wrld", true)],
            result.Select(row => (row.Type, row.IsCreatable)).Order());
    }

    [Fact]
    public void APluginsRecordTypes_SayWhichAreContainers_AnEmptyOneIncluded()
    {
        var containers = ManyTypes().Queries.GetPluginRecordTypes(PluginKey).Value().Where(r => r.IsContainer).Select(r => r.Type);

        Assert.Equal(["cell", "qust", "wrld"], containers.Order(StringComparer.Ordinal));
    }

    [Fact]
    public void APluginsRecordTypes_LeaveOutTheHeader_ForItIsReachedOnlyViaOpenHeaderOnThePluginNode()
    {
        Assert.DoesNotContain(_svc.GetPluginRecordTypes(PluginKey).Value(), r => r.Type == PluginHeader.RecordType);
    }

    [Fact]
    public void AnUnknownPlugin_HasNoRecordTypes()
    {
        Assert.Empty(_svc.GetPluginRecordTypes(new PluginAddress("DoesNotExist.esp", PluginOrigin.DataDirectory)).Value());
    }

    private OpenedIndex OneOfEachType() => Reconciled(new PluginFixtureBuilder("record-query").WithPlugin(PluginName, mod =>
    {
        mod.Npcs.AddNew("NpcX");
        mod.Keywords.AddNew("KeywordX");
        mod.Weapons.AddNew("WeaponX");
    }));

    [Fact]
    public void AListingOfSeveralTypes_ListsExactlyThose()
    {
        var page = OneOfEachType().Queries.GetRecords(types: ["npc_", "kywd"], plugin: null, search: "X", limit: 10, offset: 0).Value();

        Assert.Equal(["KeywordX", "NpcX"], EditorIds(page));
    }

    [Fact]
    public void AListingOfAnUnknownTypeAmongKnownOnes_ListsTheKnownOnes()
    {
        var page = OneOfEachType().Queries.GetRecords(types: ["npc_", "xxxx"], plugin: null, search: "X", limit: 10, offset: 0).Value();

        Assert.Equal(["NpcX"], EditorIds(page));
    }

    [Fact]
    public void AListingOfAnUnknownType_IsEmpty()
    {
        var result = _svc.GetRecords(types: ["xxxx"], plugin: null, search: null, limit: 10, offset: 0).Value();

        Assert.Equal(0, result.Total);
        Assert.Empty(result.Items);
    }
}

public sealed partial class RecordReadsTests(SqlDoorFixture door) : IClassFixture<SqlDoorFixture>
{
    private static readonly PluginAddress Plugin = new(TestPluginFixture.PluginName, PluginOrigin.DataDirectory);
    private static readonly PluginAddress UnknownPlugin = new("NonExistent.esp", PluginOrigin.DataDirectory);
    private static readonly SchemaReflector Reflector = SharedSchemaReflector.Instance;

    private readonly TestPluginFixture _fixture = door.Plugin;

    [Fact]
    public void ASearchByFormId_AlsoOffersTheRecordsWhoseEditorIdHoldsItsText()
    {
        using var fixture = new PluginFixtureBuilder("medit-search-formid-text")
            .WithPlugin("Ids.esp", mod =>
            {
                mod.Npcs.AddNew("AtThatFormId");
                mod.Npcs.AddNew("Names00000800");
                mod.Npcs.AddNew("Unrelated");
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var result = index.Queries.GetRecords(["npc_"], plugin: null, search: "00000800", limit: 100, offset: 0).Value();

        Assert.Equal(["AtThatFormId", "Names00000800"], result.Items.Select(r => r.EditorId));
        Assert.Equal(2, result.Total);
    }

    [Theory]
    [InlineData("Gun_", "Gun_Rifle")]
    [InlineData("%", "Full%Auto")]
    [InlineData("\\", "Back\\Slash")]
    public void ASearch_MatchesItsTextLiterally(string search, string found)
    {
        using var fixture = new PluginFixtureBuilder("medit-search-literal")
            .WithPlugin("Literal.esp", mod =>
            {
                foreach (var editorId in new[] { "Gun_Rifle", "GunXRifle", "Full%Auto", "Back\\Slash" })
                    mod.Npcs.AddNew(editorId);
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var result = index.Queries.GetRecords(["npc_"], plugin: null, search: search, limit: 10, offset: 0).Value();

        Assert.Equal([found], result.Items.Select(r => r.EditorId));
    }

    [Theory]
    [InlineData("000800:TestPlugin.esp")]
    [InlineData("000800:testplugin.esp")]
    public void ASearchByFormKey_FindsThatRecord_IgnoringCase_AcrossTypes(string search)
    {
        var index = door.Index;

        var result = index.Queries.GetRecords(["npc_", "weap"], plugin: null, search: search, limit: 100, offset: 0).Value();

        Assert.Equal(["000800:TestPlugin.esp"], result.Items.Select(r => r.FormKey));
        Assert.Equal(1, result.Total);
    }

    [Fact]
    public void ASearchByAMalformedFormKey_FallsBackToEditorIdMatch_FindingNothing()
    {
        var index = door.Index;

        var result = index.Queries.GetRecords(["npc_"], plugin: null, search: "ZZZZZZ:NotAFormKey.esp", limit: 100, offset: 0).Value();

        Assert.Equal(0, result.Total);
    }

    private static PluginFixtureData ZebraBeforeApple() =>
        new PluginFixtureBuilder("medit-sort")
            .WithPlugin("SortTest.esp", mod =>
            {
                mod.Npcs.AddNew("Zebra");
                mod.Npcs.AddNew("Apple");
            })
            .Build();

    [Theory]
    [InlineData(null, new[] { "Zebra", "Apple" })]
    [InlineData("e", new[] { "Apple", "Zebra" })]
    public void AListing_IsInFormIdOrder_AndASearchTermsMatches_AreInEditorIdOrder(string? search, string[] expected)
    {
        using var fixture = ZebraBeforeApple();
        using var index = Indexes.Reconciled(fixture);

        var result = index.Queries.GetRecords(["npc_"], plugin: null, search: search, limit: 10, offset: 0).Value();

        Assert.Equal(expected, result.Items.Select(r => r.EditorId));
    }

    [Fact]
    public void AListing_OrdersARecordWhoseMasterIsNamedInAnotherCase_ByThatMastersPosition()
    {
        using var fixture = new PluginFixtureBuilder("medit-sort-cased-master")
            .WithPlugin("Master.esm", mod => mod.Npcs.AddNew("Mastered"))
            .WithPlugin("Later.esp", mod =>
            {
                mod.Npcs.AddNew("Own");
                mod.Npcs.Set(new Npc(new FormKey(ModKey.FromFileName("MASTER.ESM"), 0x800), Fallout4Release.Fallout4) { EditorID = "Overridden" });
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var result = index.Queries.GetRecords(
            ["npc_"], new PluginAddress("Later.esp", PluginOrigin.DataDirectory), search: null, limit: 10, offset: 0).Value();

        Assert.Equal(["Overridden", "Own"], result.Items.Select(r => r.EditorId));
    }

    [Fact]
    public void AListing_OrdersARecordWhoseFormKeyIsSpelledWithMutagensOtherDelimiter_ByItsMastersPosition()
    {
        using var fixture = new PluginFixtureBuilder("medit-sort-underscore-master")
            .WithPlugin("Master.esm", mod => mod.Npcs.AddNew("Mastered"), origin: "MasterMod")
            .WithPlugin("Later.esp", (mod, masters) =>
            {
                mod.Npcs.AddNew("Own");
                mod.Npcs.GetOrAddAsOverride(masters[0].Npcs.Single());
            }, origin: "LaterMod")
            .BuildScattered()
            .CompiledPlugin();
        using var index = Indexes.Reconciled(fixture);
        var later = fixture.Plugins.Single(p => p.Name == "Later.esp");
        var overridden = index.DocumentOf(index.ListedIn(later.Key).Single(d => d.EditorId == "Mastered").FormKey, later.Key);

        index.Edit(later, overridden, later.SourceTextOf(overridden).Replace("000800:Master.esm", "000800_Master.esm", StringComparison.Ordinal));

        Assert.Equal(["Mastered", "Own"], index.ListedIn(later.Key).Select(r => r.EditorId));
    }

    [Fact]
    public void APluginFilterNamingAnUnknownPlugin_FindsNothingEvenWhenTheSearchMatches()
    {
        var index = door.Index;
        var result = index.Queries.GetRecords(["npc_"], UnknownPlugin, search: "TestNPC", limit: 100, offset: 0).Value();
        Assert.Equal(0, result.Total);
    }

    [Fact]
    public void ARecordWithoutAnEditorId_ReadsANullEditorId()
    {
        FormKey npcFormKey = default;
        using var fixture = new PluginFixtureBuilder("medit-null-edid")
            .WithPlugin("NullEdId.esm", mod =>
            {
                npcFormKey = mod.GetNextFormKey();
                mod.Npcs.Set(new Npc(npcFormKey, Fallout4Release.Fallout4) { EditorID = null });
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var summary = index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 100, offset: 0).Value().Items.Single();
        Assert.Null(summary.EditorId);

        var detail = index.Queries.GetWinner(npcFormKey.ToString()).Value();
        Assert.NotNull(detail);
        Assert.Null(detail.EditorId);
    }

    [Theory]
    [InlineData(0, new[] { "000800:DupEditorId.esp", "000801:DupEditorId.esp" })]
    [InlineData(2, new[] { "000802:DupEditorId.esp", "000803:DupEditorId.esp" })]
    [InlineData(4, new[] { "000804:DupEditorId.esp", "000805:DupEditorId.esp" })]
    [InlineData(6, new[] { "000806:DupEditorId.esp" })]
    public void APageOfRecordsSharingOrLackingAnEditorId_HoldsItsOwnRecords_EveryTimeItIsAsked(int offset, string[] formKeys)
    {
        using var fixture = new PluginFixtureBuilder("medit-dup-edid")
            .WithPlugin("DupEditorId.esp", mod =>
            {
                mod.Npcs.AddNew("Dup");
                mod.Npcs.AddNew("Dup");
                mod.Npcs.AddNew("Dup");
                mod.Npcs.AddNew();
                mod.Npcs.AddNew();
                mod.Npcs.AddNew("UniqueA");
                mod.Npcs.AddNew("UniqueB");
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);
        IEnumerable<string> Page() =>
            index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 2, offset: offset).Value().Items.Select(i => i.FormKey);

        var page = Page().ToList();

        Assert.Equal(formKeys, page);
        Assert.Equal(page, Page());
    }
}

public sealed class RecordSummaryContainerChildrenTests
{
    private static readonly PluginAddress Key = new("Dialogue.esp", PluginOrigin.DataDirectory);

    private static RecordSummary SummaryFor(PagedResult<RecordSummary> page, string formKey) =>
        page.Items.Single(i => i.FormKey == formKey);

    [Fact]
    public void ASearch_ReportsChildrenTheRecordFilterHides()
    {
        FormKey quest = default;
        using var fixture = new PluginFixtureBuilder("container-children-search")
            .WithPlugin(Key.Name, mod =>
            {
                var withChildren = mod.Quests.AddNew("QuestWithChildren");
                withChildren.DialogTopics.Add(new DialogTopic(mod) { EditorID = "Topic0" });
                quest = withChildren.FormKey;
            })
            .Build();
        using var index = Indexes.Reconciled(fixture);
        index.SetFilter($"SELECT '{quest}' AS form_key", "filter.sql");

        var page = index.Queries.GetRecords(["qust"], plugin: null, search: "QuestWithChildren", limit: 50, offset: 0).Value();

        Assert.True(SummaryFor(page, quest.ToString()).HasContainerChildren);
    }
}

public sealed class RecordSummaryWorkingTreeStateTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _base;
    private readonly PluginAddress _baseKey;
    private readonly FormKey _editedFormKey;

    public RecordSummaryWorkingTreeStateTests()
    {
        FormKey edited = default;
        _fixture = new PluginFixtureBuilder("record-summary-working-tree-state")
            .WithPlugin("Base.esm", mod => edited = mod.Npcs.AddNew("EditedOriginal").FormKey, origin: "BaseMod")
            .BuildScattered()
            .CompiledPlugin();
        _base = _fixture.Plugins.Single();
        _baseKey = _base.Key;
        _editedFormKey = edited;
    }

    public void Dispose() => _fixture.Dispose();

    private static RecordSummary SummaryFor(PagedResult<RecordSummary> page, string formKey) =>
        page.Items.Single(i => i.FormKey == formKey);

    private PagedResult<RecordSummary> Listing(OpenedIndex index) =>
        index.Queries.GetRecords(["npc_"], _baseKey, search: null, limit: 50, offset: 0).Value();

    [Fact]
    public void AnEditCommittedOutsideModbench_IsListedUnchanged_OnTheNextCheck()
    {
        using var index = Indexes.Reconciled(_fixture);
        var edited = _editedFormKey.ToString();
        var committed = index.DocumentOf(edited, _baseKey);
        index.Edit(_base, committed, index.BodyOf(edited, _baseKey).Replace("EditedOriginal", "EditedNew", StringComparison.Ordinal));
        Assert.Equal(WorkingTreeState.Modified, SummaryFor(Listing(index), edited).WorkingTreeState);

        _base.Git("add", "-A");
        _base.Git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "outside");
        index.NextCheck();

        Assert.Equal(WorkingTreeState.None, SummaryFor(Listing(index), edited).WorkingTreeState);
    }

    [Fact]
    public void WhileAChangedFileIsHeld_TheBinarysRecordsAreListedUnchanged_AndOnceReleased_ModifiedAgain()
    {
        using var index = Indexes.Reconciled(_fixture);
        var edited = _editedFormKey.ToString();
        var committed = index.DocumentOf(edited, _baseKey);
        index.Edit(_base, committed, index.BodyOf(edited, _baseKey).Replace("EditedOriginal", "EditedNew", StringComparison.Ordinal));
        using (new FileStream(_base.SourceFileOf(committed), FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            index.NextCheckUntil(
                () => index.ReadFromItsPluginFileForItsUnreadableSource(_baseKey), "the binary read in the tree's place");

            Assert.Equal(WorkingTreeState.None, SummaryFor(Listing(index), edited).WorkingTreeState);
        }

        index.NextCheckUntil(() => index.ReadFromItsPluginSource(_baseKey), "the tree read again");

        Assert.Equal(WorkingTreeState.Modified, SummaryFor(Listing(index), edited).WorkingTreeState);
    }
}

public sealed partial class SourceIngestTests
{
    [Fact]
    public void ReconcilingOneEditedRecord_LeavesItsUntouchedSiblingClean()
    {
        using (var live = LaunchedFreshOverTheSameSourceModTreeAndToldNothing())
            _entry.HandEdit(live.DocumentOf(_npc, Plugin), NpcEditorId, "ExternallyRenamed");

        using var reloaded = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        var byFormKey = reloaded.ListedIn(Plugin).ToDictionary(r => r.FormKey, StringComparer.Ordinal);

        Assert.Equal(WorkingTreeState.Modified, byFormKey[_npc].WorkingTreeState);
        Assert.Equal(WorkingTreeState.None, byFormKey[_otherNpc].WorkingTreeState);
        Assert.Equal(WorkingTreeState.None, byFormKey[_race].WorkingTreeState);
    }
}

public sealed partial class SpatialParseFailurePrefixTests
{
    [Fact]
    public void AnUnreadablePlacedReference_MarksTheGroupOfTheRecordItSitsBeneath_AndNoOther()
    {
        using var world = new SpatialWorld();
        world.MarkUnreadable(world.PlacedFormKey);

        var groups = world.Index.Queries.GetPluginRecordTypes(SpatialWorld.Plugin).Value().ToDictionary(g => g.Type, g => g.HasParseFailure);

        Assert.True(groups["wrld"]);
        Assert.False(groups["cell"]);
    }
}

public sealed class SpatialWorkingTreeStateTests : IDisposable
{
    private const WorkingTreeState None = WorkingTreeState.None;
    private const WorkingTreeState Modified = WorkingTreeState.Modified;

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _entry;
    private readonly OpenedIndex _index;
    private readonly SpatialPlugin.Records _records;

    public SpatialWorkingTreeStateTests()
    {
        SpatialPlugin.Records records = default;
        _fixture = new PluginFixtureBuilder("spatial-working-tree-state")
            .WithPlugin("Spatial.esp", mod => records = SpatialPlugin.AddTo(mod), origin: "SpatialMod")
            .BuildScattered()
            .CompiledPlugin();
        _records = records;
        _entry = _fixture.Plugins.Single();
        _index = Indexes.Reconciled(_fixture);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static string FormKeyOf(IMajorRecordGetter record) => record.FormKey.ToString();

    private WorkingTreeState[] WorldspaceExteriorInteriorExteriorRefInteriorRefStates()
    {
        var plugin = _entry.Key;
        var queries = _index.Queries;
        static WorkingTreeState StateOf(IEnumerable<(string FormKey, WorkingTreeState State)> rows, string formKey) =>
            rows.Single(r => r.FormKey == formKey).State;
        var worldspaces = queries.GetWorldspaces(plugin).Value().Select(w => (w.FormKey, w.WorkingTreeState));
        var exteriorCells = queries.GetWorldspaceBlocks(plugin, FormKeyOf(_records.Worldspace)).Value()
            .Blocks.SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells).Select(c => (c.FormKey, c.WorkingTreeState));
        var interiorCells = queries.GetInteriorCells(plugin).Value()
            .SelectMany(b => b.SubBlocks).SelectMany(s => s.Cells).Select(c => (c.FormKey, c.WorkingTreeState));
        var exteriorRefs = queries.GetCellChildRecords(plugin, FormKeyOf(_records.ExteriorCell)).Value().Persistent.Select(r => (r.FormKey, r.WorkingTreeState));
        var interiorRefs = queries.GetCellChildRecords(plugin, FormKeyOf(_records.InteriorCell)).Value().Persistent.Select(r => (r.FormKey, r.WorkingTreeState));
        return
        [
            StateOf(worldspaces, FormKeyOf(_records.Worldspace)),
            StateOf(exteriorCells, FormKeyOf(_records.ExteriorCell)),
            StateOf(interiorCells, FormKeyOf(_records.InteriorCell)),
            StateOf(exteriorRefs, FormKeyOf(_records.ExteriorRef)),
            StateOf(interiorRefs, FormKeyOf(_records.InteriorRef)),
        ];
    }

    [Fact]
    public void AnEditedPlacedReference_IsListedAsModified_NeverTheCellHoldingIt()
    {
        _index.RenameEditorId(_entry, _index.DocumentOf(FormKeyOf(_records.InteriorRef), _entry.Key), "Renamed");

        Assert.Equal([None, None, None, None, Modified], WorldspaceExteriorInteriorExteriorRefInteriorRefStates());
    }
}

public sealed class UnchangedSourceTreeTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _plugin;
    private readonly LoadOrderEntry _marker;
    private readonly string _npc;
    private readonly FakeTimeProvider _clock = new(TimeProvider.System.GetUtcNow());
    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly CountingTreeSource _source;
    private readonly OpenedIndex _index;

    public UnchangedSourceTreeTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("unchanged-source-tree")
            .WithPlugin("Base.esm", mod => npc = mod.Npcs.AddNew("Original").FormKey, origin: "BaseMod")
            .WithPlugin("Marker.esp", mod => mod.Npcs.AddNew("Marker"), origin: "MarkerMod")
            .BuildScattered();
        _plugin = _fixture.Plugins.Single(p => p.Name == "Base.esm");
        _marker = _fixture.Plugins.Single(p => p.Name == "Marker.esp");
        SourceMods.Init(_plugin);
        _npc = npc.ToString();
        _source = new CountingTreeSource(TestAdapters.Source(_clock));
        _index = Indexes.Open(_holder, notifications: _notifications, timeProvider: _clock, source: _source);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private void TimePasses() => _clock.Advance(TimeSpan.FromHours(1));

    private void CheckTheDisk()
    {
        var announced = Touched(_marker);
        var before = _notifications.Notifications.Count;
        _index.NextCheckUntil(() => _notifications.Since(before).Any(n => announced(n)), "the check validated");
    }

    private WorkingTreeState StateOfNpc() =>
        _index.Queries.GetRecords(["npc_"], _plugin.Key, search: null, limit: 50, offset: 0).Value().Items.Single(i => i.FormKey == _npc).WorkingTreeState;

    private void EditNpc() =>
        _index.Edit(_plugin, _index.DocumentOf(_npc, _plugin.Key), _index.BodyOf(_npc, _plugin.Key).Replace("Original", "Edited", StringComparison.Ordinal));

    [Fact]
    public void ATreeWhoseDocumentsAndRepositoryStandAsTheyWere_IsNotAskedWhatChangedSinceItsLastCommit()
    {
        TimePasses();
        CheckTheDisk();
        var asked = _source.GitStatusAsked;

        CheckTheDisk();
        CheckTheDisk();

        Assert.Equal(asked, _source.GitStatusAsked);
    }

    [Fact]
    public void ATreeCommittedOutsideModbench_WithNoDocumentTouched_IsListedUnchanged()
    {
        TimePasses();
        EditNpc();
        CheckTheDisk();
        CheckTheDisk();
        Assert.Equal(WorkingTreeState.Modified, StateOfNpc());

        _plugin.Git("add", "-A");
        _plugin.Git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "outside");
        CheckTheDisk();

        Assert.Equal(WorkingTreeState.None, StateOfNpc());
    }

    [Fact]
    public void ATreeCheckedWhileItsRepositoryWasTooRecentToVouch_IsAskedAgainOnceItHas()
    {
        EditNpc();
        CheckTheDisk();
        CheckTheDisk();
        var asked = _source.GitStatusAsked;

        TimePasses();
        CheckTheDisk();

        Assert.True(_source.GitStatusAsked > asked);
    }

    [Fact]
    public void ATreeWhoseRowsCameFromItsBinary_IsReadFromItsTreeAgain_WhenItsStampsAreAsTheyWere()
    {
        TimePasses();
        var build = Path.Combine(_plugin.ModFolderOf(), "build.json");
        var buildText = File.ReadAllText(build);
        CheckTheDisk();
        File.Delete(build);
        CheckTheDisk();
        Assert.False(_index.ReadFromItsPluginSource(_plugin.Key));

        File.WriteAllText(build, buildText);
        var anotherFileOfTheTree = Path.Combine(_plugin.ModFolderOf(), "plugin-source", _plugin.Name, "notes.txt");
        _index.TypeUnsaved(new DocumentChange(anotherFileOfTheTree, "unsaved"));

        Waits.Reached(() => _index.ReadFromItsPluginSource(_plugin.Key), "the plugin read from its source");
    }

    [Fact]
    public void ATreeWhoseDocumentIsEditedOutsideModbench_IsAskedAgain()
    {
        TimePasses();
        CheckTheDisk();
        CheckTheDisk();
        var asked = _source.GitStatusAsked;

        EditNpc();
        CheckTheDisk();

        Assert.True(_source.GitStatusAsked > asked);
    }
}

public sealed partial class WorkingTreeChangeMarkingTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _base;
    private readonly PluginAddress _baseKey;
    private readonly PluginAddress _winnerKey;
    private readonly string _keptNpc;
    private readonly string _soleSourcedNpcWhoseOneEntryIsItsOwnWinner;

    public WorkingTreeChangeMarkingTests()
    {
        FormKey keptFk = default, droppedFk = default;
        _fixture = new PluginFixtureBuilder("recordref-identity")
            .WithPlugin("Base.esm", mod =>
            {
                keptFk = mod.Npcs.AddNew("KeepMe").FormKey;
                droppedFk = mod.Npcs.AddNew("DropMe").FormKey;
            }, origin: "BaseMod")
            .WithPlugin("Winner.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                var basePlugin = built.Single(m => m.ModKey.FileName == "Base.esm");
                mod.Npcs.Set(basePlugin.Npcs.First(n => n.FormKey == keptFk).DeepCopy());
            }, origin: "WinnerMod")
            .BuildScattered()
            .CompiledPlugin();
        _base = _fixture.Plugins.Single(p => p.Name == "Base.esm");
        _baseKey = _base.Key;
        _winnerKey = _fixture.Plugins.Single(p => p.Name == "Winner.esp").Key;
        _keptNpc = keptFk.ToString();
        _soleSourcedNpcWhoseOneEntryIsItsOwnWinner = droppedFk.ToString();
    }

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public void AWorkingTreeChange_MarksOnlyTheEditedRecord()
    {
        using var index = Indexes.Reconciled(_fixture);
        var before = index.DocumentOf(_keptNpc, _baseKey);
        index.Edit(_base, before, index.BodyOf(_keptNpc, _baseKey).Replace("KeepMe", "RenamedInWorkingTree", StringComparison.Ordinal));

        Assert.Equal(WorkingTreeState.Modified, index.RowOf(_keptNpc, _baseKey)?.WorkingTreeState);
        Assert.Equal(WorkingTreeState.None, index.RowOf(_keptNpc, _winnerKey)?.WorkingTreeState);
        Assert.Equal(WorkingTreeState.None, index.RowOf(_soleSourcedNpcWhoseOneEntryIsItsOwnWinner, _baseKey)?.WorkingTreeState);
    }

    [Fact]
    public void ATreeDocumentDelimitingItsFormKeyWithAnUnderscore_IsTheRecordTheCanonicalKeyNames()
    {
        using var index = Indexes.Reconciled(_fixture);
        var document = Directory.EnumerateFiles(_base.ModFolderOf(), "*.json", SearchOption.AllDirectories)
            .Single(file => File.ReadAllText(file).Contains("\"KeepMe\"", StringComparison.Ordinal));
        File.WriteAllText(
            document,
            File.ReadAllText(document)
                .Replace(_keptNpc, _keptNpc.Replace(':', '_'), StringComparison.Ordinal)
                .Replace("KeepMe", "EditedInTree", StringComparison.Ordinal));

        index.NextCheckUntil(() => index.RowOf(_keptNpc, _baseKey)?.EditorId == "EditedInTree", "the edit read from the tree");

        Assert.Equal(WorkingTreeState.Modified, index.RowOf(_keptNpc, _baseKey)?.WorkingTreeState);
        Assert.Single(index.ListedIn(_baseKey), row => row.EditorId == "EditedInTree");
    }
}

public sealed partial class WorkingTreeChangeTests
{
    [Fact]
    public void EditingBackToTheCommittedBytes_ConvergesToClean()
    {
        using var index = Indexes.Reconciled(_fixture);
        var committed = index.DocumentOf(_formKey, _baseKey);
        var committedBody = index.BodyOf(_formKey, _baseKey);

        index.Edit(_base, committed, committedBody.Replace("OriginalName", "EditedName", StringComparison.Ordinal));
        Assert.Equal(WorkingTreeState.Modified, RowOf(index).WorkingTreeState);

        index.Edit(_base, index.DocumentOf(_formKey, _baseKey), committedBody);

        Assert.Equal(WorkingTreeState.None, RowOf(index).WorkingTreeState);
        Assert.Equal(committedBody, index.BodyOf(_formKey, _baseKey));
    }
}

public sealed class WorkingTreeStatesBeneathTests : IDisposable
{
    private readonly IndexedContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private OpenedIndex Index => _fixture.Index;

    private WorkingTreeStatesBeneath Beneath() => Index.Queries.GetWorkingTreeStatesBeneath(_fixture.Plugin).Value();

    private void AddARefToTheTopCellItsWorldspacesDocumentEmbeds()
    {
        var cell = JsonNode.Parse(_fixture.Entry.SourceTextOf(Index.DocumentOf(_fixture.TopCell, _fixture.Plugin)))?.AsObject()
            ?? throw new InvalidOperationException("Expected the top cell's body to be an object.");
        var temporary = cell["Temporary"]?.AsArray()
            ?? throw new InvalidOperationException("Expected the top cell to hold temporary refs.");
        var added = temporary[0]?.DeepClone().AsObject()
            ?? throw new InvalidOperationException("Expected a temporary ref to copy.");
        added["FormKey"] = FormKey.Factory($"000F10:{ContainerMod.PluginName}").ToString();
        added["EditorID"] = "AddedRef";
        temporary.Add(added);
        Index.Project(_fixture.Entry,
            [(_fixture.TopCell, RecordTextCodec.RoundTrip(cell.ToJsonString(), GameRelease.Fallout4, "cell"))]);
    }

    private void RenameTheNpc() =>
        Index.Edit(_fixture.Entry, Index.DocumentOf(_fixture.Npc, _fixture.Plugin),
            Index.BodyOf(_fixture.Npc, _fixture.Plugin).Replace(ContainerMod.NpcEditorId, "RenamedNpc", StringComparison.Ordinal));

    [Fact]
    public void ARefAddedToACell_IsBeneathTheCellAndEachRowAboveAsAdded_LeavingThemUnmodified()
    {
        AddARefToTheTopCellItsWorldspacesDocumentEmbeds();

        var beneath = Beneath();

        Assert.Equal([WorkingTreeState.Added], beneath.Plugin);
        Assert.Equal([WorkingTreeState.Added], Assert.Single(beneath.RecordTypes, group => group.Key == "wrld").Value);
        Assert.Equal(
            new Dictionary<string, WorkingTreeState[]>
            {
                [_fixture.Worldspace] = [WorkingTreeState.Added],
                [_fixture.TopCell] = [WorkingTreeState.Added],
            },
            beneath.Records.ToDictionary(row => row.Key, row => row.Value.ToArray()));
    }

    [Fact]
    public void ARecordWithNothingBeneathIt_ShowsItsChangeOnlyInItsGroup_AndItsPlugin()
    {
        RenameTheNpc();

        var beneath = Beneath();

        Assert.Equal([WorkingTreeState.Modified], beneath.Plugin);
        Assert.Equal([WorkingTreeState.Modified], Assert.Single(beneath.RecordTypes).Value);
        Assert.Empty(beneath.Records);
    }

    [Fact]
    public void AnEditedInteriorRef_IsBeneathItsCell_ItsGroup_AndItsPlugin()
    {
        Index.Edit(_fixture.Entry, Index.DocumentOf(_fixture.TemporaryRef, _fixture.Plugin),
            Index.BodyOf(_fixture.TemporaryRef, _fixture.Plugin).Replace(ContainerModPlugin.TemporaryRefEditorId, "RenamedRef", StringComparison.Ordinal));

        var beneath = Beneath();

        Assert.Equal([WorkingTreeState.Modified], beneath.Plugin);
        var group = Assert.Single(beneath.RecordTypes);
        Assert.Equal("cell", group.Key);
        Assert.Equal([WorkingTreeState.Modified], group.Value);
        var cell = Assert.Single(beneath.Records);
        Assert.Equal(_fixture.EmbedCell, cell.Key);
        Assert.Equal([WorkingTreeState.Modified], cell.Value);
    }

    [Fact]
    public void AnEditedTopic_IsBeneathItsQuest()
    {
        const string questPlugin = "Quests.esp";
        const string quest = "000800:Quests.esp";
        const string topic = "000801:Quests.esp";
        using var fixture = new PluginFixtureBuilder("working-tree-states-beneath-quest")
            .WithPlugin(questPlugin, mod =>
            {
                var owner = new Quest(FormKey.Factory(quest), Fallout4Release.Fallout4) { EditorID = "OwnerQuest" };
                owner.DialogTopics.Add(new DialogTopic(FormKey.Factory(topic), Fallout4Release.Fallout4) { EditorID = "HeldTopic" });
                mod.Quests.Add(owner);
            }, origin: "QuestMod")
            .BuildScattered()
            .CompiledPlugin();
        var entry = fixture.Plugins.Single();
        using var index = Indexes.Reconciled(fixture);
        index.Edit(entry, index.DocumentOf(topic, entry.Key),
            index.BodyOf(topic, entry.Key).Replace("HeldTopic", "RenamedTopic", StringComparison.Ordinal));

        var beneath = index.Queries.GetWorkingTreeStatesBeneath(entry.Key).Value();

        Assert.Equal([WorkingTreeState.Modified], Assert.Single(beneath.RecordTypes, group => group.Key == "qust").Value);
        Assert.Equal([WorkingTreeState.Modified], Assert.Single(beneath.Records, row => row.Key == quest).Value);
    }

    [Fact]
    public void AChangeInOneOriginsPlugin_IsBeneathNoRowOfAnotherOriginsPluginOfTheSameName()
    {
        const string sharedName = "Shared.esp";
        string placed = "";
        void HoldingAPlacedRef(Fallout4Mod mod)
        {
            var cell = new Cell(mod) { EditorID = "SharedCell" };
            var reference = new PlacedObject(mod) { EditorID = "SharedRef" };
            cell.Persistent.Add(reference);
            var subBlock = new CellSubBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellSubBlock };
            subBlock.Cells.Add(cell);
            var block = new CellBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellBlock };
            block.SubBlocks.Add(subBlock);
            mod.Cells.Records.Add(block);
            placed = reference.FormKey.ToString();
        }
        using var fixture = new PluginFixtureBuilder("working-tree-states-beneath-origins")
            .WithPlugin(sharedName, HoldingAPlacedRef)
            .WithPlugin(sharedName, HoldingAPlacedRef, origin: "SharedMod")
            .BuildScattered();
        var compiledPlugin = fixture.Plugins.Single(p => p.Origin == "SharedMod");
        SourceMods.Init(compiledPlugin);
        using var index = Indexes.Reconciled(fixture);
        index.Edit(compiledPlugin, index.DocumentOf(placed, compiledPlugin.Key),
            index.BodyOf(placed, compiledPlugin.Key).Replace("SharedRef", "RenamedRef", StringComparison.Ordinal));
        Assert.NotEmpty(index.Queries.GetWorkingTreeStatesBeneath(compiledPlugin.Key).Value().Records);

        var otherOrigin = index.Queries.GetWorkingTreeStatesBeneath(new PluginAddress(sharedName, PluginOrigin.DataDirectory)).Value();

        Assert.Empty(otherOrigin.Plugin);
        Assert.Empty(otherOrigin.Records);
    }

    [Fact]
    public void ARecordFilterThatHidesEveryChangedRow_LeavesNothingBeneathAnyRow()
    {
        AddARefToTheTopCellItsWorldspacesDocumentEmbeds();

        Index.SetFilter($"SELECT '{_fixture.Npc}' AS form_key", "npc.sql");
        var beneath = Beneath();

        Assert.Empty(beneath.Plugin);
        Assert.Empty(beneath.RecordTypes);
        Assert.Empty(beneath.Records);
    }
}
