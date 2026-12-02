using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.RecordIndex.Tests;

public sealed class RecordOwnersTests
{
    private static readonly PluginAddress Base = new("Base.esp", "BaseMod");
    private static readonly PluginAddress Over = new("Over.esp", "OverMod");

    private sealed record Holder(bool Active, bool Compiled);

    private static IReadOnlyList<PluginAddress> OwnersOfTheNpc(Holder @base, Holder over)
    {
        FormKey npc = default;
        using var fixture = new PluginFixtureBuilder("record-owners")
            .WithPlugin(Base.Name, mod => npc = mod.Npcs.AddNew("Shared").FormKey, enabled: @base.Active, origin: Base.Origin)
            .WithPlugin(Over.Name, (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName(Base.Name) });
                mod.Npcs.Set(built.Single(m => m.ModKey.FileName == Base.Name).Npcs.Single().DeepCopy());
            }, enabled: over.Active, origin: Over.Origin)
            .BuildScattered();
        if (@base.Compiled) SourceMods.Init(fixture.Plugins.Single(p => p.Name == Base.Name));
        if (over.Compiled) SourceMods.Init(fixture.Plugins.Single(p => p.Name == Over.Name));
        using var index = Indexes.Reconciled(fixture);
        return index.Queries.GetRecordOwners([npc.ToString()]).Value()[npc.ToString()];
    }

    [Theory]
    [InlineData(true, false, false, true, new[] { "Base.esp" })]
    [InlineData(false, true, false, false, new[] { "Base.esp" })]
    [InlineData(false, true, false, true, new[] { "Base.esp", "Over.esp" })]
    [InlineData(false, false, false, false, new string[0])]
    public void TheOwners_AreTheActiveWinner_ElseEachCompiledHolder(
        bool baseActive, bool baseCompiled, bool overActive, bool overCompiled, string[] owners)
    {
        Assert.Equal(
            owners.Select(name => name == Base.Name ? Base : Over),
            OwnersOfTheNpc(new Holder(baseActive, baseCompiled), new Holder(overActive, overCompiled)));
    }

    [Fact]
    public void OneAskOfManyRecords_AnswersTheOwnersOfEach_AndNoneOfARecordNoPluginHolds()
    {
        FormKey shared = default, alone = default;
        using var fixture = new PluginFixtureBuilder("records-owners")
            .WithPlugin(Base.Name, mod => (shared, alone) = (mod.Npcs.AddNew("Shared").FormKey, mod.Npcs.AddNew("Alone").FormKey), origin: Base.Origin)
            .WithPlugin(Over.Name, (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName(Base.Name) });
                mod.Npcs.Set(built.Single(m => m.ModKey.FileName == Base.Name).Npcs.First().DeepCopy());
            }, origin: Over.Origin)
            .BuildScattered();
        using var index = Indexes.Reconciled(fixture);
        var unheld = $"000FFF:{Base.Name}";

        var owners = index.Queries.GetRecordOwners([shared.ToString(), alone.ToString(), unheld]).Value();

        Assert.Equal(
            new Dictionary<string, IReadOnlyList<PluginAddress>> { [shared.ToString()] = [Over], [alone.ToString()] = [Base], [unheld] = [] },
            owners);
    }

    [Fact]
    public void AFormKeyAskedInAnotherCase_OrTwiceInTwoCases_IsAnsweredItsOwnersOnce()
    {
        FormKey npc = default;
        using var fixture = new PluginFixtureBuilder("records-owners-case")
            .WithPlugin(Base.Name, mod => npc = mod.Npcs.AddNew("Npc").FormKey, origin: Base.Origin)
            .BuildScattered();
        using var index = Indexes.Reconciled(fixture);
        var lower = npc.ToString().ToLowerInvariant();

        var alone = index.Queries.GetRecordOwners([lower]).Value();
        var twice = index.Queries.GetRecordOwners([npc.ToString(), lower]).Value();

        Assert.Equal([Base], alone[lower]);
        Assert.Equal([Base], Assert.Single(twice).Value);
    }
}

public sealed partial class WholeSetRefusalTests
{
    private static readonly PluginAddress FirstPlugin = new("First.esp", PluginOrigin.DataDirectory);

    private static readonly Dictionary<string, Func<IQueries, IndexRefused>> BehindTheWholeSetGuard = new()
    {
        [nameof(IQueries.GetRecordOwners)] = q => q.GetRecordOwners(["000800:First.esp"]).Refused(),
        [nameof(IQueries.GetRecordOwnersForAWrite)] = q => q.GetRecordOwnersForAWrite(1, ["000800:First.esp"]).Refused(),
        [nameof(IQueries.GetCompareRecords)] = q => q.GetCompareRecords([new RecordCopy("000800:First.esp", FirstPlugin)]).Refused(),
        [nameof(IQueries.GetCopyStates)] = q => q.GetCopyStates(["000800:First.esp"], plugin: null).Refused(),
        [nameof(IQueries.GetPlacedReferences)] = q => q.GetPlacedReferences("000800:First.esp").Refused(),
        [nameof(IQueries.GetLoadOrderDiagnoses)] = q => q.GetLoadOrderDiagnoses().Refused(),
        [nameof(IQueries.GetDependants)] = q => q.GetDependants(FirstPlugin).Refused(),
        [nameof(IQueries.GetProblems)] = q => q.GetProblems().Refused(),
        [nameof(IQueries.GetFilePaths)] = q => q.GetFilePaths(null).Refused(),
        [nameof(IQueries.SelectRows)] = q => q.SelectRows("SELECT form_key FROM npc_").Refused(),
        [nameof(IQueries.ResolveNames)] = q => q.ResolveNames([new NameQuery("Anything")]).Refused(),
    };

    private static readonly Dictionary<string, Func<IQueries, IndexRefused>> BehindTheReadsGuard = new()
    {
        [nameof(IQueries.GetPlugins)] = q => q.GetPlugins().Refused(),
        [nameof(IQueries.GetPluginsIndexing)] = q => q.GetPluginsIndexing().Refused(),
        [nameof(IQueries.GetFilter)] = q => q.GetFilter().Refused(),
        [nameof(IQueries.SetFilter)] = q => q.SetFilter("SELECT form_key FROM \"NPC_\"", "filter.sql")
            ?? throw new InvalidOperationException("Expected the Index to refuse here."),
        [nameof(IQueries.GetInteriorCells)] = q => q.GetInteriorCells(FirstPlugin).Refused(),
        [nameof(IQueries.GetContainerChildren)] = q => q.GetContainerChildren(FirstPlugin, "000800:First.esp").Refused(),
        [nameof(IQueries.GetCreatablePluginExtensions)] = q => q.GetCreatablePluginExtensions().Refused(),
        [nameof(IQueries.GetCreatablePluginFlags)] = q => q.GetCreatablePluginFlags("Any.esp").Refused(),
    };

    private static readonly Dictionary<string, Func<IQueries, IndexRefused>> BehindAGuard =
        BehindTheWholeSetGuard.Concat(BehindTheReadsGuard).ToDictionary();

    public static TheoryData<string> WholeSetGuard => [.. BehindTheWholeSetGuard.Keys];

    public static TheoryData<string> EveryGuard => [.. BehindAGuard.Keys];

    [Fact]
    public async Task WhileTheFirstReadFills_TheOwnersForAWrite_AreNotReady_ForNoCopyHasYetBeenDecidedTheWinner()
    {
        using var fixture = Fixture();
        var holder = new LoadOrderHolder();
        using var gate = new GatedPluginAdapter(gateBefore: "Later.esp");
        using var index = Indexes.Open(holder, gate);
        var load = Task.Run(() => index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4));
        await gate.WaitUntilParkedAsync();

        try
        {
            Assert.Equal(IndexRefusal.IndexNotReady, index.Queries.GetRecordOwnersForAWrite(Held(holder), [FirstNpc(index)]).Refused().Refusal);
        }
        finally
        {
            gate.Release();
            await load;
        }
    }

    [Fact]
    public async Task WhileAReconcileOverARead_HasNotDecidedItsWinners_TheOwnersForAWrite_AreNotReady_AndAreOnceItHas()
    {
        using var fixture = Fixture();
        var holder = new LoadOrderHolder();
        using var gate = new GatedPluginAdapter(gateBefore: "Later.esp");
        using var index = Indexes.Open(holder, gate);
        index.Reconcile(holder, fixture.DataFolder, [.. fixture.Plugins.Where(plugin => plugin.Name != "Later.esp")], GameRelease.Fallout4);
        var npc = FirstNpc(index);
        var load = Task.Run(() => index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4));
        await gate.WaitUntilParkedAsync();

        IndexRefusal midway;
        try
        {
            midway = index.Queries.GetRecordOwnersForAWrite(Held(holder), [npc]).Refused().Refusal;
        }
        finally
        {
            gate.Release();
            await load;
        }

        Assert.Equal(IndexRefusal.IndexNotReady, midway);
        Assert.Equal([FirstPlugin], index.Queries.GetRecordOwnersForAWrite(Held(holder), [npc]).Value().Owners[npc]);
    }

    [Fact]
    public void OnReady_TheOwnersForAWrite_OfAnotherLoadOrder_AreNotReady_AndOfTheOneHeld_AreTheWinners()
    {
        using var fixture = Fixture();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4);
        var npc = FirstNpc(index);

        Assert.Equal(IndexRefusal.IndexNotReady, index.Queries.GetRecordOwnersForAWrite(Held(holder) + 1, [npc]).Refused().Refusal);
        Assert.Equal([FirstPlugin], index.Queries.GetRecordOwnersForAWrite(Held(holder), [npc]).Value().Owners[npc]);
    }

    [Fact]
    public async Task WhileARebuildRefillsTheLoadOrderHeld_TheOwnersForAWriteOfIt_AreNotReady()
    {
        using var fixture = Fixture();
        var holder = new LoadOrderHolder();
        using var gate = new GatedPluginAdapter();
        using var index = Indexes.Open(holder, gate);
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4, fixture.InstanceRoot);
        var npc = FirstNpc(index);
        gate.ParkNextOpenOf("Later.esp");

        Assert.Null(index.Queries.RebuildStore(GameRelease.Fallout4, fixture.InstanceRoot));
        await gate.WaitUntilParkedAsync();

        var asked = Task.Run(() => index.Queries.GetRecordOwnersForAWrite(Held(holder), [npc]));
        try
        {
            Waits.Reached(
                () => asked.IsCompleted, "the ask answering while the refill holds its write, inside the gate's 30 seconds", TimeSpan.FromSeconds(10));
        }
        finally
        {
            gate.Release();
            Waits.Reached(() => index.Status.State == LoadOrderState.Ready, "the refill");
        }

        Assert.Equal(IndexRefusal.IndexNotReady, (await asked).Refused().Refusal);
    }

    [Fact]
    public async Task WhileAReReadLandsAPlugin_TheOwnersForAWrite_WaitForItsWinners()
    {
        using var fixture = Fixture();
        var holder = new LoadOrderHolder();
        using var gate = new GatedPluginAdapter();
        using var index = Indexes.Open(holder, gate);
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4);
        var npc = FirstNpc(index);
        var later = fixture.Plugins.Single(plugin => plugin.Name == "Later.esp");
        gate.ParkNextOpenOf(later.Name);
        PluginBinaries.Rewrite(later.Path, mod => mod.Npcs.Add(new Npc(FormKey.Factory(npc), Fallout4Release.Fallout4) { EditorID = "Overridden" }));
        index.SignalChange([later.Key]);
        await gate.WaitUntilParkedAsync();

        var asked = Task.Run(() => index.Queries.GetRecordOwnersForAWrite(Held(holder), [npc]));
        Thread.Sleep(TimeSpan.FromMilliseconds(200));
        var answeredWhileParked = asked.IsCompleted;
        gate.Release();

        Assert.False(answeredWhileParked);
        Assert.Equal([later.Key], (await asked).Value().Owners[npc]);
    }

    [Fact]
    public void AReReadLandingBetweenTwoAsksOfOneWrite_RefusesTheSecond_AsItsWinnersAreAnotherDecision()
    {
        using var fixture = Fixture();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4);
        var npc = FirstNpc(index);
        var first = index.Queries.GetRecordOwnersForAWrite(Held(holder), [npc]).Value().Decision;
        var later = fixture.Plugins.Single(plugin => plugin.Name == "Later.esp");
        PluginBinaries.Rewrite(later.Path, mod => mod.Npcs.Add(new Npc(FormKey.Factory(npc), Fallout4Release.Fallout4) { EditorID = "Overridden" }));

        index.SignalChange([later.Key]);
        Waits.Reached(() => index.Queries.GetRecordOwnersForAWrite(Held(holder), [npc]).Value().Owners[npc].SequenceEqual([later.Key]), "the re-read");

        Assert.Equal(IndexRefusal.IndexNotReady, index.Queries.GetRecordOwnersForAWrite(Held(holder), [npc], first).Refused().Refusal);
    }

    private static long Held(LoadOrderHolder holder) => holder.Held.Require().Version;

    private static string FirstNpc(OpenedIndex index) =>
        Assert.Single(index.Queries.Selected("SELECT form_key FROM npc_")).GetProperty("form_key").GetString().Require();

    private static ScatteredFixtureData Fixture() =>
        new PluginFixtureBuilder("whole-set-refusal")
            .WithPlugin("First.esp", mod => mod.Npcs.AddNew("FirstNpc"))
            .WithPlugin("Later.esp")
            .BuildScattered();
}
