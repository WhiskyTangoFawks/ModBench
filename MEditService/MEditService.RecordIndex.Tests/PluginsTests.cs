using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests;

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

public sealed partial class ParseFailedRecordTests
{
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

public sealed partial class SourceIngestContainerTests
{
    [Theory]
    [InlineData("\"PlacedObject\"", "\"PlacedObjekt\"", "a 'PlacedObjekt'")]
    public void AnEmbeddedChildNoTypeResolves_LeavesThePluginSourceUnreadable_NamingTheChild_AndTheBinaryStillAnswersForIt(
        string spelled, string handEdited, string why)
    {
        var file = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        File.WriteAllText(file, WithTemporaryRefEdited(File.ReadAllText(file), spelled, handEdited));

        using var reloaded = Reloaded();

        var child = _fixture.TemporaryRef.ToString();
        Assert.NotNull(reloaded.CopyIn(child, _fixture.Plugin));
        Assert.NotNull(reloaded.RowOf(child, _fixture.Plugin));
        Assert.NotNull(reloaded.PlacementGroupIn(_fixture.Plugin, _fixture.EmbedCell.ToString(), child));
        Assert.True(reloaded.ReadFromItsPluginFileForItsUnreadableSource(_fixture.Plugin));
        Assert.Empty(reloaded.Status.Failures);
        var failure = TheOneSourceProblemOf(reloaded);
        Assert.Equal(Path.GetRelativePath(_fixture.Entry.ModFolderOf(), file), failure.SourceRelativePath);
        Assert.Contains(child, failure.Message, StringComparison.Ordinal);
        Assert.Contains(why, failure.Message, StringComparison.Ordinal);
    }
}

public sealed partial class SourceIngestParityTests
{
    [Fact]
    public void TheCompiledPluginsRow_SaysItReadsFromItsPluginSource()
    {
        Assert.True(fixture.FromSource.ReadFromItsPluginSource(fixture.Plugin));
    }
}

public sealed partial class SourceIngestTests
{
    [Fact]
    public void AnUnreadableSourceTree_ReadsTheBinaryInItsPlace_MarkedAsSuch()
    {
        const string halfWrittenRootHeaderTheWholeModDoorReadsFirst = "{ this is not json";
        File.WriteAllText(RootDocument, halfWrittenRootHeaderTheWholeModDoorReadsFirst);

        using var reloaded = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        Assert.NotNull(reloaded.CopyIn(_npc, Plugin));
        Assert.True(reloaded.ReadFromItsPluginFileForItsUnreadableSource(Plugin));
        Assert.Empty(reloaded.Status.Failures);
    }

    [Fact]
    public void ADirtyFileThatDeclaresNoFormKey_DegradesToTheBinary_NamingTheFile()
    {
        string document;
        using (var live = LaunchedFreshOverTheSameSourceModTreeAndToldNothing()) document = NpcSourceFile(live);
        File.WriteAllText(document, """{"EditorID": "HalfWritten"}""");

        using var reloaded = LaunchedFreshOverTheSameSourceModTreeAndToldNothing();

        Assert.True(reloaded.ReadFromItsPluginFileForItsUnreadableSource(Plugin));
        Assert.Equal(Path.GetRelativePath(ModFolder, document), Assert.Single(SourceFilesTheReadStoppedAt(reloaded)));
    }
}
