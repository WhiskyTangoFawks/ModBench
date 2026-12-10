using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests;

public sealed class AbandonedPluginsReadTests : AbandonedRead
{
    [Fact]
    public void AReadWhoseCallerHasLeft_StartsNoQuery()
    {
        using var index = Index();
        using var left = new CancellationTokenSource();
        left.Cancel();

        Assert.Throws<OperationCanceledException>(() => index.Queries.GetPlugins(null, left.Token));
    }
}

public sealed class BuiltPluginHeaderTests : BuiltPluginBesideABystander
{
    private static readonly TimeSpan Generous = TimeSpan.FromSeconds(30);

    private IReadOnlyList<string>? MastersOfBuilt() =>
        _index.Queries.GetPlugins().Value().SingleOrDefault(p => p.Name == Built)?.Header?.Masters;

    private void ReadWrittenBuilt(IReadOnlyList<string> masters)
    {
        _index.SignalChange([_built.Key]);
        Waits.Reached(() => MastersOfBuilt()?.SequenceEqual(masters) == true, $"the masters [{string.Join(", ", masters)}]");
    }

    [Fact]
    public async Task ABuildReadBack_IsAnsweredOnceTheRecordIndexHoldsItsHeader_AndItsPluginIsAnnounced()
    {
        WriteBuilt(referencingMaster: true);
        var before = _notifications.Notifications.Count;

        Assert.Null(await _index.Queries.Hold([HandedPlugin.ReadBack(_built.Key)], CancellationToken.None).WaitAsync(Generous));

        Assert.Equal([Master], MastersOfBuilt());
        Waits.Reached(() => _notifications.Since(before).Any(n => PluginChanged(_built)(n)), "the built plugin's announcement");
    }

    private static readonly Dictionary<string, Action<string>> BreakingTheCompiledFile = new()
    {
        ["gone"] = File.Delete,
        ["unreadable"] = path => File.WriteAllText(path, "not a plugin"),
    };

    [Theory]
    [InlineData("gone")]
    [InlineData("unreadable")]
    public void ACompiledFileThatIsGoneOrUnreadable_LeavesItsPluginListedWithTheMastersLastRead(string breaking)
    {
        WriteBuilt(referencingMaster: true);
        ReadWrittenBuilt([Master]);
        BreakingTheCompiledFile[breaking](_built.Path);

        SignalNamingBuiltAndTheBystanderUntilTheBystanderIsRead();

        Assert.Equal([Master], MastersOfBuilt());
    }
}

public sealed class CompiledPluginDerivationTests
{
    [Fact]
    public void ACompiledPluginWhoseRepositoryWentAway_ReadsAsNonCompiledPlugin_AfterTheNextCheck()
    {
        using var fixture = new PluginFixtureBuilder("compiled-plugin-derivation")
            .WithPlugin("Fixture.esp", mod => mod.Npcs.AddNew("FixtureNpc"), origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        var mod = fixture.Plugins.Single();
        using var index = Indexes.Reconciled(fixture);
        Assert.True(index.ReadFromItsPluginSource(mod.Key));

        AnotherTool.Delete(Path.Combine(mod.ModFolderOf(), ".git"));

        index.NextCheckUntil(() => !index.ReadFromItsPluginSource(mod.Key), "the plugin reading as non-compiled plugin");
    }
}

public sealed class CompiledPluginReadTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("compiled-plugin-read")
        .WithPlugin("CompiledPlugin.esp", mod => mod.Npcs.AddNew("FromCompiledPlugin"), origin: "SourceMod")
        .WithPlugin("Plain.esp", mod => mod.Npcs.AddNew("FromPlain"), origin: "PlainMod")
        .BuildScattered();

    private readonly LoadOrderHolder _holder = new();
    private readonly OpenedIndex _index;

    public CompiledPluginReadTests()
    {
        SourceMods.Init(_fixture.Plugins.Single(p => p.Name == CompiledPlugin.Name));
        _index = Indexes.Open(_holder);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static readonly PluginAddress CompiledPlugin = new("CompiledPlugin.esp", "SourceMod");

    [Theory]
    [InlineData("CompiledPlugin.esp", "SourceMod", true)]
    [InlineData("Plain.esp", "PlainMod", false)]
    public void APluginRow_SaysWhetherItIsDerivedFromItsSourceTree(string name, string origin, bool compiled)
    {
        Assert.Equal(compiled, _index.PluginResponseOf(new PluginAddress(name, origin))?.HasPluginSource);
    }

    [Fact]
    public void ALoadOrderNamingACompiledPluginInAnotherCase_StillReadsItAsDerivedFromItsTree()
    {
        var recased = new PluginAddress("COMPILEDPLUGIN.ESP", "sourcemod");
        _index.Reconcile(_holder, _fixture.DataFolder,
            [.. _fixture.Plugins.Select(p => p.Name == CompiledPlugin.Name ? p with { Name = recased.Name, Origin = recased.Origin } : p)],
            GameRelease.Fallout4);

        Assert.True(_index.ReadFromItsPluginSource(recased));
    }
}

public sealed class InactivePluginRowTests : CompiledPluginBesideAPartner
{
    [Fact]
    public void APluginRow_IsInTheLoadOrderExactlyWhenItIsActive_AndACompiledPluginStillReadsAsCompiled()
    {
        PluginResponse Row() => Assert.IsType<PluginResponse>(_index.PluginResponseOf(_mod.Key));
        Assert.True(Row().InLoadOrder);
        Assert.NotNull(Row().LoadOrderIndex);

        Reconcile(active: false);

        Assert.False(Row().InLoadOrder);
        Assert.Null(Row().LoadOrderIndex);
        Assert.True(_index.ReadFromItsPluginSource(_mod.Key));
    }
}

[Collection(TestPluginFixtureCollection.Name)]
public sealed class ClosedIndexTests(TestPluginFixture fixture)
{
    private readonly TestPluginFixture _fixture = fixture;

    [Fact]
    public void AClosedIndex_HoldsNoLoadOrder()
    {
        using var index = Indexes.Reconciled(_fixture.DataFolder, _fixture.Plugins);
        index.Dispose();

        Assert.Equal(IndexRefusal.NoLoadOrder, index.Queries.GetPlugins().Refused().Refusal);
    }
}

public sealed class IndexedAsOnDiskTests
{
    private static readonly PluginAddress Patch = new("Patch.esp", PluginOrigin.DataDirectory);

    [Fact]
    public void APluginWhoseMasterFlagWasSetOnDisk_IsAMasterToGetPlugins_OnceTheNextCheckValidatesIt()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("master-flag-on-disk").WithPlugin("Patch.esp", m => m.Npcs.AddNew("Npc")).Build();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        Assert.False(index.Queries.GetPlugins().Value().Single().Header?.IsMaster);

        var path = Path.Combine(data.DataFolder, "Patch.esp");
        var onDisk = Fallout4Mod.CreateFromBinary(new ModPath(ModKey.FromFileName("Patch.esp"), path), Fallout4Release.Fallout4);
        onDisk.IsMaster = true;
        onDisk.WriteToBinary(path);

        index.NextCheckUntil(() => index.Queries.GetPlugins().Value().Single().Header?.IsMaster == true, "the master flag read from the rewritten header");
    }

    [Fact]
    public void APluginRewrittenSinceItWasIndexed_IsNotYet_ThoughItsNameIsIndexed()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("as-on-disk").WithPlugin("Patch.esp", m => m.Npcs.AddNew("Old")).Build();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        Assert.Contains(Patch, index.Status.IndexedPlugins);
        Assert.Equal(PluginIndexing.AsOnDisk, IndexedState(index, Patch).State);

        PluginBinaries.Rewrite(Path.Combine(data.DataFolder, "Patch.esp"), m => m.Npcs.AddNew("New"));

        Assert.Contains(Patch, index.Status.IndexedPlugins);
        Assert.Equal(PluginIndexing.NotYet, IndexedState(index, Patch).State);
    }

    [Fact]
    public void OfThePluginsAsked_OneTheIndexHoldsNoRowsFor_IsNotYet_BesideOneItHolds()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("as-on-disk-none").WithPlugin("Patch.esp").Build();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        var other = new PluginAddress("Other.esp", PluginOrigin.DataDirectory);

        var states = index.Queries.GetPluginsIndexedAsOnDisk([other, Patch]).Value();

        Assert.Equal([(other, PluginIndexing.NotYet), (Patch, PluginIndexing.AsOnDisk)], states.Select(state => (state.Plugin, state.State)));
    }

    [Fact]
    public void EveryPluginsIndexState_NamesAPluginMEditFailedToRead()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("index-of-plugins-failed").WithPlugin("Patch.esp").Build();
        using var index = Indexes.Open(holder, new FailsToRead());
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);

        var plugin = Assert.Single(index.Queries.GetPluginsIndexing().Value());

        Assert.Equal(("Patch.esp", IndexOfPluginState.Failed), (plugin.Name, plugin.State));
    }

    [Fact]
    public void APluginMEditFailedToRead_IsReadFailed_WithItsStatusReason_UntilItIsRewritten()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("as-on-disk-fixed").WithPlugin("Patch.esp", m => m.Npcs.AddNew("Broken")).Build();
        using var index = Indexes.Open(holder, new FailsToRead());
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        var failed = IndexedState(index, Patch);
        Assert.Equal((PluginIndexing.ReadFailed, index.Status.Failures.Single().Reason), (failed.State, failed.Reason));

        PluginBinaries.Rewrite(Path.Combine(data.DataFolder, "Patch.esp"), m => m.Npcs.AddNew("Fixed"));

        Assert.Equal(PluginIndexing.NotYet, IndexedState(index, Patch).State);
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
        Assert.Equal(PluginIndexing.NotYet, IndexedState(index, mod.Key).State);

        index.NextCheckUntil(
            () => IndexedState(index, mod.Key).State == PluginIndexing.AsOnDisk, "the rewritten binary as on disk");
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

        Assert.Equal(PluginIndexing.AsOnDisk, IndexedState(index, mod.Key).State);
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

        Assert.Equal(PluginIndexing.NotYet, IndexedState(index, mod.Key).State);
    }

    private static PluginIndexedState IndexedState(OpenedIndex index, PluginAddress plugin) =>
        Assert.Single(index.Queries.GetPluginsIndexedAsOnDisk([plugin]).Value());

    private sealed class FailsToRead() : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override Answer<PluginContent, PluginFailure> ReadContent(
            ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
            PluginFailures.Unparsed();
    }
}

public class PluginFactsTests
{
    private static readonly PluginAddress ModA = new("Shared.esp", "ModA");
    private static readonly PluginAddress ModB = new("Shared.esp", "ModB");
    private static readonly PluginAddress Other = new("Other.esp", "ModC");

    private static PluginFixtureBuilder Plugins() => new PluginFixtureBuilder("plugin-facts")
        .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("InBoth"), origin: "ModA")
        .WithPlugin("Shared.esp", mod =>
        {
            mod.Npcs.AddNew("InBoth");
            mod.Npcs.AddNew("OnlyInModB");
        }, origin: "ModB")
        .WithPlugin("Other.esp", mod => mod.Npcs.AddNew("Elsewhere"), origin: "ModC");

    public static TheoryData<PluginAddress[], PluginAddress[]> NamedAndAnswered => new()
    {
        { [ModB, Other], [ModB, Other] },
        { [ModA], [ModA] },
        { [], [] },
    };

    [Theory]
    [MemberData(nameof(NamedAndAnswered))]
    public void PluginsNamed_AreTheOnlyPluginsAnswered_EachOfTheOriginAsked(PluginAddress[] named, PluginAddress[] answered)
    {
        using var plugins = Plugins().BuildScattered();
        using var index = Indexes.Reconciled(plugins);

        var facts = index.Queries.GetPlugins(named).Value().Select(row => row.KeyOf());

        Assert.Equal(answered.ToHashSet(), facts.ToHashSet());
    }

    [Fact]
    public void ANamedPluginsFacts_AreTheFactsTheWholeAnswerHoldsForIt()
    {
        using var plugins = Plugins().BuildScattered();
        using var index = Indexes.Reconciled(plugins);
        index.SetFilter("SELECT form_key FROM npc_ WHERE editor_id = 'OnlyInModB'", "filter.sql");

        var named = index.Queries.GetPlugins([ModA, ModB]).Value();

        var whole = index.Queries.GetPlugins().Value().Where(row => named.Any(n => n.KeyOf() == row.KeyOf()));
        Assert.Equal(whole, named);
        Assert.Equal([ModB], named.Where(row => row.HasMatchingRecords).Select(row => row.KeyOf()));
    }

    [Fact]
    public void NoPluginsNamed_AnswerEveryPlugin()
    {
        using var plugins = Plugins().BuildScattered();
        using var index = Indexes.Reconciled(plugins);

        Assert.Equal(3, index.Queries.GetPlugins().Value().Count);
    }

    private static bool IsImmutable(string origin, bool enabled, bool gameProvided)
    {
        using var fixture = new PluginFixtureBuilder("medit-immutable")
            .WithPlugin("A.esp", mod => mod.Npcs.Add(new Npc(mod.GetNextFormKey(), Fallout4Release.Fallout4) { EditorID = "FromA" }), enabled: enabled, origin: origin)
            .BuildScattered();
        var plugins = gameProvided
            ? fixture.Plugins.Select(p => p with { NamedProvider = PluginProvider.Game }).ToList()
            : fixture.Plugins;
        using var index = Indexes.Reconciled(fixture.DataFolder, plugins);

        return index.Queries.GetPlugins().Value().Single().IsImmutable;
    }

    [Theory]
    [InlineData("ModA", true, true, true)]
    [InlineData("ModA", true, false, false)]
    [InlineData("ModA", false, false, false)]
    [InlineData(LoadOrderEntry.OverwriteOrigin, true, false, false)]
    public void OnlyAPluginTheGameProvides_IsImmutable(string origin, bool enabled, bool gameProvided, bool immutable)
    {
        Assert.Equal(immutable, IsImmutable(origin, enabled, gameProvided));
    }
}

[Collection(TwoNpcsCollection.Name)]
public sealed class CompiledPluginRowTests(TwoNpcsAndBuiltPlugins.TwoNpcs shared) : TwoNpcsAndBuiltPlugins(shared)
{
    private sealed record CompiledPluginRow(bool HasPluginSource, bool PluginSourceUnreadable);

    private CompiledPluginRow PluginRowOf(ScatteredFixtureData fixture)
    {
        var plugin = Reconciled(fixture).PluginResponseOf(PluginKey) ?? throw new InvalidOperationException("Expected the plugin's row.");
        return new(plugin.HasPluginSource, plugin.PluginSourceUnreadable is not null);
    }

    [Fact]
    public void APluginNoTreeBacks_IsNoCompiledPlugin()
    {
        Assert.Equal(new CompiledPluginRow(HasPluginSource: false, PluginSourceUnreadable: false), PluginRowOf(Built(TwoNpcsPlugin())));
    }

    [Fact]
    public void APluginItsModsTreeBacks_IsACompiledPlugin_WhoseSourceReads()
    {
        var fixture = Built(TwoNpcsPlugin());
        SourceMods.Init(fixture.Plugins.Single());

        Assert.Equal(new CompiledPluginRow(HasPluginSource: true, PluginSourceUnreadable: false), PluginRowOf(fixture));
    }

    [Fact]
    public void APluginItsBuiltModsPluginSourceHoldsNoFolderFor_HasNoPluginSource()
    {
        var fixture = Built(TwoNpcsPlugin());
        var entry = fixture.Plugins.Single();
        SourceMods.Init(entry);
        Directory.Delete(PluginSourceRoot.In(entry.ModFolderOf(), PluginName), recursive: true);

        Assert.Equal(new CompiledPluginRow(HasPluginSource: false, PluginSourceUnreadable: false), PluginRowOf(fixture));
    }

    [Fact, Kind(Kinds.Posix)]
    public void APluginWhoseFolderInItsPluginSourceDoesNotRead_HasPluginSource_ThatIsUnreadable()
    {
        var fixture = Built(TwoNpcsPlugin());
        var entry = fixture.Plugins.Single();
        SourceMods.Init(entry);
        Directory.Move(PluginSourceRoot.In(entry.ModFolderOf(), PluginName), PluginSourceRoot.In(entry.ModFolderOf(), PluginName.ToUpperInvariant()));
        Directory.CreateDirectory(PluginSourceRoot.In(entry.ModFolderOf(), PluginName.ToLowerInvariant()));

        Assert.Equal(new CompiledPluginRow(HasPluginSource: true, PluginSourceUnreadable: true), PluginRowOf(fixture));
    }

    [Fact]
    public void ACompiledPlugin_IsMarkedPerPlugin_NotPerFilename()
    {
        var fixture = Built(new PluginFixtureBuilder("record-query")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("CompiledPlugin"), origin: "SourceMod")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("NonCompiledPlugin"), origin: "NonSourceMod"));
        SourceMods.Init(fixture.Plugins.Single(p => p.Origin == "SourceMod"));

        var plugins = Reconciled(fixture).Queries.GetPlugins().Value();

        Assert.True(plugins.Single(p => p.Origin == "SourceMod").HasPluginSource);
        Assert.False(plugins.Single(p => p.Origin == "NonSourceMod").HasPluginSource);
    }
}
