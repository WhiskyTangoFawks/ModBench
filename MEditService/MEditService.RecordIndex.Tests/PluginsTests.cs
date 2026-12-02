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
using Mutagen.Bethesda.Plugins.Records;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests;

public sealed partial class AbandonedReadTests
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

public sealed partial class CompiledHeaderFollowsFileTests : IDisposable
{
    private const string Built = "Built.esp";
    private const string Bystander = "Bystander.esp";
    private const string Master = "Base.esm";
    private static readonly TimeSpan Generous = TimeSpan.FromSeconds(30);

    private readonly LoadOrderHolder _holder = new();
    private readonly InMemoryNotificationPublisher _notifications = new();
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _built;
    private readonly LoadOrderEntry _bystander;
    private readonly OpenedIndex _index;

    public CompiledHeaderFollowsFileTests()
    {
        _fixture = new PluginFixtureBuilder("compiled-header-follows-file")
            .WithPlugin(Master, mod => mod.Npcs.AddNew("BaseNpc"), origin: "BaseMod")
            .WithPlugin(Built, mod => mod.Npcs.AddNew("BuiltNpc"), origin: "SourceMod")
            .WithPlugin(Bystander, mod => mod.Npcs.AddNew("BystanderNpc"), origin: "BystanderMod")
            .BuildScattered();
        _built = _fixture.Plugins.Single(p => p.Name == Built);
        _bystander = _fixture.Plugins.Single(p => p.Name == Bystander);
        SourceMods.Init(_built);
        _index = Indexes.Open(_holder, notifications: _notifications);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private IReadOnlyList<string>? MastersOfBuilt() =>
        _index.Queries.GetPlugins().Value().SingleOrDefault(p => p.Name == Built)?.Masters;

    private void WriteBuilt(bool referencingMaster) =>
        PluginBinaries.Rewrite(_built.Path, mod =>
        {
            if (referencingMaster) mod.Npcs.Add(new Npc(FormKey.Factory($"000800:{Master}"), Fallout4Release.Fallout4));
            mod.Npcs.AddNew("BuiltNpc");
        });

    private void ReadWrittenBuilt(IReadOnlyList<string> masters)
    {
        _index.SignalChange([_built.Key]);
        Waits.Reached(() => MastersOfBuilt()?.SequenceEqual(masters) == true, $"the masters [{string.Join(", ", masters)}]");
    }

    private IReadOnlyList<INotification> SignalNamingBuiltAndTheBystanderUntilTheBystanderIsRead()
    {
        PluginBinaries.Touch(_bystander.Path);
        var before = _notifications.Notifications.Count;
        _index.SignalChange([_built.Key, _bystander.Key]);
        Waits.Reached(() => _notifications.Since(before).Any(n => PluginChanged(_bystander)(n)), "the bystander's re-read");
        return [.. _notifications.Since(before)];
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
        Assert.Equal(compiled, _index.PluginResponseOf(new PluginAddress(name, origin))?.IsCompiledPlugin);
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

public sealed partial class InactivePluginProjectionTests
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

public partial class IndexScopeTests
{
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
    [Fact]
    public void APluginWhoseMasterFlagWasSetOnDisk_IsAMasterToGetPlugins_OnceTheNextCheckValidatesIt()
    {
        var holder = new LoadOrderHolder();
        using var data = new PluginFixtureBuilder("master-flag-on-disk").WithPlugin("Patch.esp", m => m.Npcs.AddNew("Npc")).Build();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, data.DataFolder, data.Plugins, GameRelease.Fallout4, data.InstanceRoot);
        Assert.False(index.Queries.GetPlugins().Value().Single().IsMaster);

        var path = Path.Combine(data.DataFolder, "Patch.esp");
        var onDisk = Fallout4Mod.CreateFromBinary(new ModPath(ModKey.FromFileName("Patch.esp"), path), Fallout4Release.Fallout4);
        onDisk.IsMaster = true;
        onDisk.WriteToBinary(path);

        index.NextCheckUntil(() => index.Queries.GetPlugins().Value().Single().IsMaster, "the master flag read from the rewritten header");
    }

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

public sealed partial class LoadOrderIndexingTests
{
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

public sealed class PluginSourceUnreadableTests : IDisposable
{
    private const string PluginName = "Fixture.esp";
    private const string NpcEditorId = "FixtureNpc";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _entry;
    private readonly string _npc;

    public PluginSourceUnreadableTests()
    {
        FormKey npc = default;
        _fixture = new PluginFixtureBuilder("plugin-source-unreadable")
            .WithPlugin(PluginName, mod => npc = mod.Npcs.AddNew(NpcEditorId).FormKey, origin: "FixtureMod")
            .BuildScattered()
            .CompiledPlugin();
        _entry = _fixture.Plugins.Single();
        _npc = npc.ToString();
    }

    public void Dispose() => _fixture.Dispose();

    private PluginAddress Plugin => _entry.Key;

    private string SourceRoot => PluginSourceRoot.In(_entry.ModFolderOf(), PluginName);

    private string NpcDocument => Directory.EnumerateFiles(SourceRoot, "*.json", SearchOption.AllDirectories)
        .Single(file => File.ReadAllText(file).Contains($"\"{_npc}\"", StringComparison.Ordinal));

    private string BackupOfTheNpcDocumentClaimingItsFormKeyAgain()
    {
        var document = NpcDocument;
        var folder = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(document).Require(), "Backup")).FullName;
        var backup = Path.Combine(folder, Path.GetFileName(document));
        File.Copy(document, backup);
        return backup;
    }

    private OpenedIndex Reconciled() => Indexes.Reconciled(_fixture, _fixture.InstanceRoot);

    [Fact]
    public void APluginInASourceModWithNoPluginSource_ReadsItsPluginFile_MarkedAsSuch()
    {
        Directory.Delete(SourceRoot, recursive: true);

        using var index = Reconciled();

        Assert.Equal(NpcEditorId, index.DocumentOf(_npc, Plugin).EditorId);
        Assert.True(index.ReadFromItsPluginFileForItsUnreadableSource(Plugin));
        Assert.Empty(index.Status.Failures);
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task APluginSourceWithTwinFoldersNeitherSpelledAsTheLoadOrderNamesIt_NamesBothFolders_AndSoDoesItsReadBack()
    {
        var sources = Path.GetDirectoryName(SourceRoot).Require();
        Directory.Move(SourceRoot, Path.Combine(sources, PluginName.ToUpperInvariant()));
        Directory.CreateDirectory(Path.Combine(sources, PluginName.ToLowerInvariant()));

        using var index = Reconciled();

        var unreadable = index.PluginResponseOf(Plugin)?.PluginSourceUnreadable.Require();
        Assert.Contains(PluginName.ToUpperInvariant(), unreadable?.Reason, StringComparison.Ordinal);
        Assert.Contains(PluginName.ToLowerInvariant(), unreadable?.Reason, StringComparison.Ordinal);
        Assert.False(unreadable?.DecompileRepairs);
        var unread = await index.Queries.Hold([HandedPlugin.ReadBackSource(Plugin)], CancellationToken.None);
        Assert.Contains(PluginName.ToUpperInvariant(), unread, StringComparison.Ordinal);
        Assert.Contains(PluginName.ToLowerInvariant(), unread, StringComparison.Ordinal);
    }

    [Fact]
    public void APluginSourceThatFailsItsRead_SaysWhichFileStoppedIt()
    {
        var backup = BackupOfTheNpcDocumentClaimingItsFormKeyAgain();

        using var index = Reconciled();

        Assert.Contains(Path.GetFileName(backup), index.PluginResponseOf(Plugin)?.PluginSourceUnreadable?.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void ACopyInAPluginThatIsNotActiveAndWhoseSourceIsUnreadable_IsRenderedFromItsPluginFile()
    {
        Directory.Delete(SourceRoot, recursive: true);
        using var index = Indexes.Reconciled(_fixture.DataFolder, [_entry with { Enabled = false }], _fixture.InstanceRoot);

        var rendered = index.Queries.GetRenderedDocument(Plugin, _npc).Value();

        Assert.Contains(NpcEditorId, rendered?.Text);
    }

    [Fact]
    public void APluginSourceThatFailsOnceRead_ReadsItsPluginFile_NotTheTreesLastRows_AndOnceMendedItsTreeAgain()
    {
        using var index = Reconciled();
        var npc = index.DocumentOf(_npc, Plugin);
        index.Edit(_entry, npc, index.BodyOf(_npc, Plugin).Replace(NpcEditorId, "EditedInTheTree", StringComparison.Ordinal));
        Assert.Equal("EditedInTheTree", index.DocumentOf(_npc, Plugin).EditorId);
        var backup = BackupOfTheNpcDocumentClaimingItsFormKeyAgain();
        index.NextCheckUntil(
            () => index.ReadFromItsPluginFileForItsUnreadableSource(Plugin), "the plugin file read in its place");
        Assert.Equal(NpcEditorId, index.DocumentOf(_npc, Plugin).EditorId);
        Assert.Empty(index.Status.Failures);

        File.Delete(backup);
        index.NextCheckUntil(() => index.ReadFromItsPluginSource(Plugin), "the tree read again");

        Assert.Equal("EditedInTheTree", index.DocumentOf(_npc, Plugin).EditorId);
        Assert.Contains("belongs at", Assert.Single(index.SourceProblems()).Message, StringComparison.Ordinal);
    }

    [Fact]
    public void APluginSourceWrittenWhereThereWasNone_IsReadFromItsTree_AtTheNextCheck()
    {
        var aside = Path.Combine(_fixture.InstanceRoot, "aside");
        Directory.Move(SourceRoot, aside);
        using var index = Reconciled();
        Assert.True(index.ReadFromItsPluginFileForItsUnreadableSource(Plugin));

        Directory.Move(aside, SourceRoot);

        index.NextCheckUntil(() => index.ReadFromItsPluginSource(Plugin), "the tree read");
    }

    [Fact]
    public void APluginSourceRenamedAwayFromItsPluginFile_ReadsThePluginFile_MarkedAsSuch()
    {
        using var index = Reconciled();
        var npc = index.DocumentOf(_npc, Plugin);
        index.Edit(_entry, npc, index.BodyOf(_npc, Plugin).Replace(NpcEditorId, "EditedInTheTree", StringComparison.Ordinal));

        Directory.Move(SourceRoot, PluginSourceRoot.In(_entry.ModFolderOf(), "Renamed.esp"));

        index.NextCheckUntil(
            () => index.ReadFromItsPluginFileForItsUnreadableSource(Plugin), "the plugin file read in its place");
        Assert.Equal(NpcEditorId, index.DocumentOf(_npc, Plugin).EditorId);
    }
}

public sealed partial class RecordQueriesTests
{
    [Fact]
    public void APluginNoTreeBacks_IsNoCompiledPlugin()
    {
        Assert.Equal(new CompiledPluginRow(IsCompiledPlugin: false, PluginSourceUnreadable: false), PluginRowOf(Built(TwoNpcsPlugin())));
    }

    [Fact]
    public void APluginItsModsTreeBacks_IsACompiledPlugin_WhoseSourceReads()
    {
        var fixture = Built(TwoNpcsPlugin());
        SourceMods.Init(fixture.Plugins.Single());

        Assert.Equal(new CompiledPluginRow(IsCompiledPlugin: true, PluginSourceUnreadable: false), PluginRowOf(fixture));
    }

    [Fact]
    public void ACompiledPluginWhoseTreeIsGone_IsACompiledPlugin_WhoseSourceIsUnreadable()
    {
        var fixture = Built(TwoNpcsPlugin());
        var entry = fixture.Plugins.Single();
        SourceMods.Init(entry);
        Directory.Delete(PluginSourceRoot.In(entry.ModFolderOf(), PluginName), recursive: true);

        Assert.Equal(new CompiledPluginRow(IsCompiledPlugin: true, PluginSourceUnreadable: true), PluginRowOf(fixture));
    }

    [Fact]
    public void ACompiledPlugin_IsMarkedPerPlugin_NotPerFilename()
    {
        var fixture = Built(new PluginFixtureBuilder("record-query")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("CompiledPlugin"), origin: "SourceMod")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("NonCompiledPlugin"), origin: "NonSourceMod"));
        SourceMods.Init(fixture.Plugins.Single(p => p.Origin == "SourceMod"));

        var plugins = Reconciled(fixture).Queries.GetPlugins().Value();

        Assert.True(plugins.Single(p => p.Origin == "SourceMod").IsCompiledPlugin);
        Assert.False(plugins.Single(p => p.Origin == "NonSourceMod").IsCompiledPlugin);
    }
}
