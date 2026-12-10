using System.Text.Json;
using MEditService.Codec.Serialization;
using MEditService.Commands.Edits;
using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.RecordIndex.Queries;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Starfield = Mutagen.Bethesda.Starfield;

namespace MEditService.Commands.Tests;

public sealed class AnExternalChangeRefusesNothingTests : IDisposable
{
    private readonly CompileFixture _mod = new();

    public void Dispose() => _mod.Dispose();

    [Fact]
    public async Task Compile_OverAnotherToolsBytes_ReplacesThemWithThePluginItsSourceHolds()
    {
        File.WriteAllBytes(Path.Combine(_mod.ModFolder, CompileFixture.PluginName), "changed-by-xedit"u8.ToArray());

        using var compiled = await _mod.CompiledAsync(_mod.Plugin);

        Assert.Equal(CompileFixture.NpcEditorId, compiled.Npcs.Single(npc => npc.FormKey == _mod.Npc).EditorID);
    }
}

public sealed class CompileDroppedValueTests : IDisposable
{
    private const string Quest = "000801:DocEdit.esp";

    private readonly DocumentEditFixture _fixture = new();

    public CompileDroppedValueTests() =>
        _fixture.Seed(new Quest(DocumentEditFixture.KeyOf(0x801), Fallout4Release.Fallout4) { EditorID = "Quest", Aliases = [new QuestLocationAlias { Name = "OriginalLoc" }] }, "qust");

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public async Task AnEditedValueThePluginWrittenFromTheSourceWouldNotHold_RefusesCompile_NamingTheFileAndTheValue_AndWritesNothing()
    {
        var edited = _fixture.EditHandler.Set(_fixture.Plugin, Quest, "Aliases", JsonDocument.Parse("""[{"MutagenObjectType": "QuestCollectionAlias"}]""").RootElement);
        Assert.True(edited.Applied, edited.Message);
        var pluginPath = Path.Combine(_fixture.ModFolderOf(_fixture.Plugin), _fixture.Plugin.Name);
        var before = await File.ReadAllBytesAsync(pluginPath);

        var answer = (await _fixture.CompileHandler.CompileAsync([_fixture.Plugin])).Value();

        var refused = Assert.Single(answer.Refused);
        Assert.Equal(CompileRefusal.SourceValueDropped, refused.Refusal);
        var file = TreeTampering.FileOf(_fixture.ModFolderOf(_fixture.Plugin), _fixture.Plugin, new RecordIdentity(Quest, "qust", "Quest"));
        Assert.Contains($"would not hold, in {Path.GetRelativePath(_fixture.ModFolderOf(_fixture.Plugin), file)}, 'Aliases'.", refused.Message, StringComparison.Ordinal);
        Assert.Equal(before, await File.ReadAllBytesAsync(pluginPath));
    }
}

public sealed class CompileByMeaningTests : IDisposable
{
    private readonly DocumentEditFixture _fixture = new();

    public void Dispose() => _fixture.Dispose();

    [Theory]
    [MemberData(nameof(HandSpelledDocument.Cases), MemberType = typeof(HandSpelledDocument))]
    public async Task ADocumentSpellingItsRecordOtherwiseThanTheCodec_Compiles_ToTheRecordItMeans(string spelling)
    {
        var document = HandSpelledDocument.Of(spelling, DocumentEditFixture.KeyOf(0x801));
        _fixture.SeedRaw(document.Record.FormKey.ToString(), document.RecordType, document.Record.EditorID, document.Text);

        using var compiled = await _fixture.CompiledAsync(_fixture.Plugin);

        Assert.Equal(document.Meaning(document.Record), document.Meaning(compiled.EnumerateMajorRecords().Single(record => record.FormKey == document.Record.FormKey)));
    }
}

public sealed class CompilePluginHandlerTests : IDisposable
{
    private readonly CompileFixture _mod = new();

    public void Dispose() => _mod.Dispose();

    [Fact]
    public async Task ASelectionNamingAPluginTwice_CompilesItOnce()
    {
        var spelledAgain = new PluginAddress(_mod.Plugin.Name.ToUpperInvariant(), _mod.Plugin.Origin);

        var result = (await _mod.CompileHandler.CompileAsync([_mod.Plugin, spelledAgain])).Value();

        Assert.Empty(result.Refused);
        Assert.Equal([_mod.Plugin.Name], result.Applied.Select(compiled => compiled.Name));
    }

    [Fact]
    public async Task ACompile_HoldsItsPluginAsWrittenFromBeforeItTouchesTheDisk_HandsItToReadBack_AndIsAnsweredOnlyOnceItHas()
    {
        var file = Path.Combine(_mod.ModFolder, _mod.Plugin.Name);
        _mod.Rewrite<Npc>(_mod.Npc, CompileFixture.NpcRecordType, CompileFixture.NpcEditorId, npc => npc.HeightMax = 0.75f);
        var before = File.ReadAllBytes(file);
        byte[]? whenBegun = null;
        _mod.Index.WhenWriting = () => whenBegun = File.ReadAllBytes(file);
        var (handed, held) = (new TaskCompletionSource(), new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously));
        _mod.Index.Answer = _ =>
        {
            handed.SetResult();
            return held.Task;
        };

        var compiling = _mod.CompileHandler.CompileAsync([_mod.Plugin]);

        await handed.Task.WaitAsync(TimeSpan.FromSeconds(30));
        Assert.Equal([HandedPlugin.ReadBack(_mod.Plugin)], Assert.Single(_mod.Index.Hands).Require());
        Assert.False(compiling.IsCompleted);
        held.SetResult(null);
        Assert.Single((await compiling).Value().Applied);
        var plugin = $"{_mod.Plugin.Name} ({_mod.Plugin.Origin})";
        Assert.Equal($"writing {plugin} | hand {plugin} | written {plugin}", string.Join(" | ", _mod.Index.Steps));
        Assert.Equal(before, whenBegun);
        Assert.NotEqual(before, File.ReadAllBytes(file));
    }

    [Fact]
    public async Task ARefusedCompile_HandsTheRecordIndexNothing()
    {
        Directory.Delete(PluginSourceRoot.In(_mod.ModFolder, CompileFixture.PluginName), recursive: true);

        (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

        Assert.Empty(_mod.Index.Hands);
    }

    [Fact]
    public async Task APluginTheLoadOrderDoesNotHold_IsRefusedByType_AndTheOthersCompile()
    {
        var stranger = new PluginAddress("Stranger.esp", CompileFixture.Origin);

        var result = (await _mod.CompileHandler.CompileAsync([stranger, _mod.Plugin])).Value();

        Assert.Equal([_mod.Plugin.Name], result.Applied.Select(compiled => compiled.Name));
        var refused = Assert.Single(result.Refused);
        Assert.Equal((stranger, CompileRefusal.PluginNotInLoadOrder), (refused.Item, refused.Refusal));
        Assert.Equal("Stranger.esp is not in the load order.", refused.Message);
    }

    [Fact]
    public async Task APluginInAModThatIsNotABuiltMod_IsRefusedAsHavingNoPluginSource()
    {
        File.Delete(Path.Combine(_mod.ModFolder, "build.json"));

        var refused = Assert.Single((await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value().Refused);

        Assert.Equal(
            (CompileRefusal.PluginNotBuiltPlugin, $"{CompileFixture.PluginName} has no plugin source, so it cannot be compiled."),
            (refused.Refusal, refused.Message));
    }

    [Fact]
    public async Task APluginItsBuiltModsPluginSourceHoldsNoFolderFor_IsRefusedBeforeAnyWrite_AsHavingNoPluginSource_NamingDecompile()
    {
        var pluginPath = Path.Combine(_mod.ModFolder, CompileFixture.PluginName);
        var before = File.ReadAllBytes(pluginPath);
        Directory.Delete(PluginSourceRoot.In(_mod.ModFolder, CompileFixture.PluginName), recursive: true);

        var result = (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

        var refused = Assert.Single(result.Refused);
        Assert.Equal(CompileRefusal.NoSource, refused.Refusal);
        Assert.Equal($"{CompileFixture.PluginName} has no plugin source, so it cannot be compiled. Decompile it to make its plugin source.", refused.Message);
        Assert.Equal(before, File.ReadAllBytes(pluginPath));
    }

    [Fact]
    public async Task APluginWhoseSourceHoldsADocumentThatDoesNotRead_IsRefusedAsUnreadable_NamingIt()
    {
        var document = TreeTampering.FileOf(_mod.ModFolder, _mod.Plugin, _mod.NpcIdentity);
        File.WriteAllText(document, "no document");

        var refused = Assert.Single((await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value().Refused);

        Assert.Equal(CompileRefusal.PluginSourceUnreadable, refused.Refusal);
        Assert.StartsWith($"{CompileFixture.PluginName}'s plugin source is unreadable, so it cannot be compiled: ", refused.Message, StringComparison.Ordinal);
        Assert.Contains(Path.GetRelativePath(_mod.ModFolder, document), refused.Message, StringComparison.Ordinal);
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task APluginWhoseSourceHasTwinFolders_IsRefusedNamingThem_AsUnreadable()
    {
        var sources = Path.GetDirectoryName(PluginSourceRoot.In(_mod.ModFolder, CompileFixture.PluginName)).Require();
        Directory.Move(Path.Combine(sources, CompileFixture.PluginName), Path.Combine(sources, CompileFixture.PluginName.ToUpperInvariant()));
        Directory.CreateDirectory(Path.Combine(sources, CompileFixture.PluginName.ToLowerInvariant()));

        var result = (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

        var refused = Assert.Single(result.Refused);
        Assert.Equal(CompileRefusal.PluginSourceUnreadable, refused.Refusal);
        Assert.Contains(CompileFixture.PluginName.ToUpperInvariant(), refused.Message, StringComparison.Ordinal);
        Assert.Contains(CompileFixture.PluginName.ToLowerInvariant(), refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ASourceFolderThatHoldsNoFiles_IsRefusedBeforeAnyWrite_AsUnreadable()
    {
        var pluginPath = Path.Combine(_mod.ModFolder, CompileFixture.PluginName);
        var before = File.ReadAllBytes(pluginPath);
        var root = PluginSourceRoot.In(_mod.ModFolder, CompileFixture.PluginName);
        Directory.Delete(root, recursive: true);
        Directory.CreateDirectory(root);

        var result = (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

        Assert.Equal(CompileRefusal.PluginSourceUnreadable, Assert.Single(result.Refused).Refusal);
        Assert.Equal(before, File.ReadAllBytes(pluginPath));
    }
}

public sealed class CompilePluginLinkTests : TestInstance
{
    private const string TargetName = "LinkTarget.esp";
    private const string HostNpcEditorId = "LinkHostNpc";
    private const string TargetKeywordEditorId = "LinkTargetKeyword";
    private const string Dangling = "ABCDEF:LinkTarget.esp";

    private readonly PluginAddress _host;
    private readonly PluginAddress _target;
    private readonly FormKey _npc;
    private readonly FormKey _targetKeyword;

    public CompilePluginLinkTests()
    {
        var target = new Fallout4Mod(ModKey.FromFileName(TargetName), Fallout4Release.Fallout4);
        _targetKeyword = target.Keywords.AddNew(TargetKeywordEditorId).FormKey;
        _target = Add(target, "LinkTargetMod");

        var host = new Fallout4Mod(ModKey.FromFileName("LinkHost.esp"), Fallout4Release.Fallout4);
        host.ModHeader.MasterReferences.Add(new MasterReference { Master = target.ModKey });
        var npc = host.Npcs.AddNew(HostNpcEditorId);
        npc.Keywords = [new FormLink<IKeywordGetter>(_targetKeyword)];
        _npc = npc.FormKey;
        _host = Add(host, "LinkHostMod");
    }

    private void PointTheNpcAt(FormKey keyword) =>
        SourceEdits.Rewrite<Npc>(
            RepositoryOf(_host).Require(), _host, new RecordIdentity(_npc.ToString(), "npc_", HostNpcEditorId),
            GameRelease.Fallout4,
            npc => npc.Keywords = [new FormLink<IKeywordGetter>(keyword)]);

    private async Task<CompileResult> CompileHost() =>
        (await CompileHandler.CompileAsync([_host])).Value();

    private IReadOnlyList<FormKey> KeywordsInTheBinary()
    {
        using var binary = this.Binary(_host);
        return [.. binary.Npcs.Single().Keywords.Require().Select(k => k.FormKey)];
    }

    [Fact]
    public async Task Compile_OfAPluginHoldingADanglingLink_WritesThePlugin_AndNamesTheRecordItsDocumentAndTheMember()
    {
        PointTheNpcAt(FormKey.Factory(Dangling));

        var answer = await CompileHost();

        Assert.Empty(answer.Refused);
        var diagnostics = Assert.Single(answer.Applied).Diagnostics;
        var diagnostic = Assert.Single(diagnostics, d => d.Message.Contains(Dangling, StringComparison.Ordinal));
        Assert.Equal(_npc.ToString(), diagnostic.FormKey);
        Assert.Equal(
            TreeTampering.FileOf(ModFolderOf(_host), _host, new RecordIdentity(_npc.ToString(), "npc_", HostNpcEditorId)),
            Path.Combine(ModFolderOf(_host), diagnostic.SourceRelativePath.Require()));
        Assert.Equal($"Keywords: [0]: [{Dangling}] <Error: Could not be resolved>", diagnostic.Message);
        Assert.Equal([FormKey.Factory(Dangling)], KeywordsInTheBinary());
    }

    [Fact]
    public async Task Compile_WhenALoadOrderFileCannotBeRead_NamesTheFile_AndReportsItsLinksAsUnchecked()
    {
        File.WriteAllText(Path.Combine(ModFolderOf(_target), TargetName), "not a plugin at all");

        var answer = await CompileHost();

        Assert.Empty(answer.Refused);
        var diagnostics = Assert.Single(answer.Applied).Diagnostics;
        var aboutTheFile = Assert.Single(
            diagnostics, d => d.Message.StartsWith(TargetName, StringComparison.Ordinal));
        Assert.Contains("could not be read", aboutTheFile.Message, StringComparison.Ordinal);
        var aboutTheLink = Assert.Single(
            diagnostics, d => d.Message.StartsWith("Keywords:", StringComparison.Ordinal));
        Assert.Equal(_npc.ToString(), aboutTheLink.FormKey);
        Assert.Contains($"{TargetName} could not be read", aboutTheLink.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("Could not be resolved", aboutTheLink.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Compile_WhoseLinksResolve_IsSilentAboutALoadOrderFileThatCannotBeRead_WhenNoLinkNamesIt()
    {
        const string Bystander = "Bystander.esp";
        var bystander = Add(new Fallout4Mod(ModKey.FromFileName(Bystander), Fallout4Release.Fallout4), "BystanderMod");
        File.WriteAllText(Path.Combine(ModFolderOf(bystander), Bystander), "not a plugin at all");

        var answer = await CompileHost();

        Assert.Empty(Assert.Single(answer.Applied).Diagnostics);
    }

    [Fact]
    public async Task Compile_WhenTheLinkCheckItselfFails_StillSucceeds_AndSaysTheCheckDidNotRun()
    {
        var answer = (await CompileServices.Over(LoadOrder, new FaultyLinkAdapter())
            .CompileAsync([_host])).Value();

        Assert.Empty(answer.Refused);
        var diagnostics = Assert.Single(answer.Applied).Diagnostics;
        var diagnostic = Assert.Single(diagnostics);
        Assert.Null(diagnostic.SourceRelativePath);
        Assert.Contains("links could not be checked", diagnostic.Message, StringComparison.Ordinal);
        Assert.Contains(FaultyLinkAdapter.Fault, diagnostic.Message, StringComparison.Ordinal);
        Assert.Equal([_targetKeyword], KeywordsInTheBinary());
    }

    private sealed class FaultyLinkAdapter() : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        internal const string Fault = "the link cache could not be built";

        public override LinkAnswers LinkTargets(
            LoadOrderSnapshot loadOrder,
            RegisteredPlugin compiled,
            IReadOnlyCollection<string> formKeys) =>
            throw new InvalidOperationException(Fault);
    }
}

public sealed class CompilePluginMastersTests : TestInstance
{
    private const string PluginName = "MastersHost.esp";
    private const string BravoName = "Bravo.esm";
    private const string CharlieName = "Charlie.esm";
    private const string DeltaName = "Delta.esm";

    private readonly PluginAddress _plugin;
    private readonly FormKey _npc;
    private readonly FormKey _deltaKeyword;

    public CompilePluginMastersTests()
    {
        var charlie = Master(CharlieName, "CharlieKeyword");
        var bravo = Master(BravoName, "BravoKeyword");
        _deltaKeyword = Master(DeltaName, "DeltaKeyword");

        var mod = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        mod.ModHeader.MasterReferences.AddRange([
            new MasterReference { Master = ModKey.FromFileName(BravoName) },
            new MasterReference { Master = ModKey.FromFileName(CharlieName) },
        ]);
        var npc = mod.Npcs.AddNew("HostNpc");
        npc.Keywords = [new FormLink<IKeywordGetter>(bravo), new FormLink<IKeywordGetter>(charlie)];
        _npc = npc.FormKey;
        _plugin = Add(mod, "MastersMod");
    }

    private FormKey Master(string name, string keywordEditorId)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(name), Fallout4Release.Fallout4);
        var keyword = mod.Keywords.AddNew(keywordEditorId).FormKey;
        Add(mod, PluginOrigin.DataDirectory, compiledPlugin: false);
        return keyword;
    }

    private string BinaryPath => Path.Combine(ModFolderOf(_plugin), PluginName);

    [Fact]
    public async Task Compile_WhenTheLoadOrderLacksAMasterTheSourceReferences_IsRefusedNamingIt_AndLeavesTheBinary()
    {
        var binary = File.ReadAllBytes(BinaryPath);
        var withoutBravo = SnapshotPlugins.Snapshot(DataFolder, instanceRoot: null, GameRelease.Fallout4, Entries.Where(entry => entry.Name != BravoName));

        var answer = (await CompileServices.Over(withoutBravo).CompileAsync([_plugin])).Value();

        var refused = Assert.Single(answer.Refused);
        Assert.Equal(
            (CompileRefusal.MasterNotInLoadOrder, $"{PluginName} could not be compiled: it references {BravoName}, which the load order does not hold"),
            (refused.Refusal, refused.Message));
        Assert.Equal(binary, File.ReadAllBytes(BinaryPath));
    }

    [Fact]
    public async Task Compile_AfterAnEditLinkingAPluginNoMasterNamed_AddsItAsAMaster_InLoadOrder()
    {
        SourceEdits.Rewrite<Npc>(
            RepositoryOf(_plugin).Require(), _plugin, new RecordIdentity(_npc.ToString(), "npc_", "HostNpc"), GameRelease.Fallout4,
            npc => npc.Keywords.Require().Add(new FormLink<IKeywordGetter>(_deltaKeyword)));

        using var compiled = await this.CompiledAsync(_plugin);

        Assert.Equal([CharlieName, BravoName, DeltaName], compiled.MasterReferences.Select(m => m.Master.FileName.String));
    }
}

public sealed class CompilePluginMisplacedFileTests : IDisposable
{
    private readonly CompileFixture _mod = new();

    public void Dispose() => _mod.Dispose();

    private string LayoutPath => Path.GetRelativePath(
        _mod.ModFolder, TreeTampering.FileOf(_mod.ModFolder, _mod.Plugin, _mod.NpcIdentity));

    private string RenameTheNpcFile()
    {
        var file = TreeTampering.FileOf(_mod.ModFolder, _mod.Plugin, _mod.NpcIdentity);
        var renamed = Path.Combine(Path.GetDirectoryName(file) ?? string.Empty, "ByHand.json");
        File.Move(file, renamed);
        return Path.GetRelativePath(_mod.ModFolder, renamed);
    }

    private static bool Misplaces(CompileDiagnostic diagnostic) =>
        diagnostic.Message.Contains("belongs at", StringComparison.Ordinal);

    [Fact]
    public async Task Compile_WithARecordFileRenamedByHand_Succeeds_WithOneDiagnosticOnThatFileNamingWhereItBelongs()
    {
        var belongsAt = LayoutPath;
        var renamed = RenameTheNpcFile();

        var answer = (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

        Assert.Empty(answer.Refused);
        var diagnostics = Assert.Single(answer.Applied).Diagnostics;
        var diagnostic = Assert.Single(diagnostics, Misplaces);
        Assert.Equal(_mod.Npc.ToString(), diagnostic.FormKey);
        Assert.Equal(renamed, diagnostic.SourceRelativePath);
        Assert.Contains(belongsAt, diagnostic.Message, StringComparison.Ordinal);
    }
}

public sealed class CompilePluginRefusalTests : IDisposable
{
    private readonly CompileFixture _mod = new();

    public void Dispose() => _mod.Dispose();

    [Fact]
    public async Task Compile_WithTwoDocumentsClaimingTheSameFormKey_RefusesNamingTheFormKey()
    {
        TreeTampering.Duplicate(_mod.ModFolder, _mod.Plugin, _mod.NpcIdentity);

        var answer = (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

        var refused = Assert.Single(answer.Refused);
        Assert.Contains(_mod.Npc.ToString(), refused.Message);
    }

    [Fact]
    public async Task Compile_WithADocumentItCannotRead_RefusesNamingTheFile()
    {
        var file = TreeTampering.FileOf(_mod.ModFolder, _mod.Plugin, _mod.NpcIdentity);
        using var held = TreeTampering.HoldOpen(_mod.ModFolder, _mod.Plugin, _mod.NpcIdentity);

        var answer = (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

        var refused = Assert.Single(answer.Refused);
        Assert.Contains(Path.GetRelativePath(_mod.ModFolder, file), refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Compile_WithTwoBrokenFiles_RefusesNamingBothAndTheFieldAtFaultInEach()
    {
        var otherIdentity = new RecordIdentity(_mod.OtherNpc.ToString(), CompileFixture.NpcRecordType, CompileFixture.OtherNpcEditorId);
        var npcFile = TreeTampering.FileOf(_mod.ModFolder, _mod.Plugin, _mod.NpcIdentity);
        var otherFile = TreeTampering.FileOf(_mod.ModFolder, _mod.Plugin, otherIdentity);
        _mod.Overwrite(_mod.NpcIdentity, _mod.Document(_mod.Npc.ToString()).Require().Body.Replace("\"Race\"", "\"RaceOld\"", StringComparison.Ordinal));
        _mod.Overwrite(otherIdentity, _mod.Document(_mod.OtherNpc.ToString()).Require().Body.Replace("\"EditorID\"", "\"EditorTypo\"", StringComparison.Ordinal));

        var answer = (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

        var refused = Assert.Single(answer.Refused);
        Assert.Equal(CompileRefusal.SourceRegenerable, refused.Refusal);
        Assert.Contains($"{Path.GetRelativePath(_mod.ModFolder, npcFile)}: RaceOld", refused.Message, StringComparison.Ordinal);
        Assert.Contains($"{Path.GetRelativePath(_mod.ModFolder, otherFile)}: EditorTypo", refused.Message, StringComparison.Ordinal);
        Assert.Empty(answer.Applied);
    }

    [Fact]
    public async Task Compile_WithAContainerDirectoryHoldingTwoDocumentsNoneNamedForIt_IsRefusedAsUnreadable_NamingTheDirectory()
    {
        using var mod = SourceModFixture.CompiledPlugin("Cells.esp", "CellsMod", plugin =>
        {
            var cell = new Cell(plugin) { EditorID = "FixtureCell" };
            cell.Temporary.Add(new PlacedObject(plugin) { EditorID = "FixtureRef" });
            plugin.AddInteriorCells(cell);
        });
        var cell = SourceModTree.DocumentCarrying(mod.ModFolder, mod.Plugin, "FixtureRef");
        var document = TreeTampering.FileOf(mod.ModFolder, mod.Plugin, new RecordIdentity(cell.FormKey, cell.RecordType, cell.EditorId));
        var directory = Path.GetDirectoryName(document).Require();
        File.Copy(document, Path.Combine(directory, "Copy.json"));
        File.Move(document, Path.Combine(directory, "Other.json"));

        var answer = (await mod.CompileHandler.CompileAsync([mod.Plugin])).Value();

        var refused = Assert.Single(answer.Refused);
        Assert.Equal(CompileRefusal.PluginSourceUnreadable, refused.Refusal);
        Assert.StartsWith("Cells.esp's plugin source is unreadable", refused.Message, StringComparison.Ordinal);
        Assert.Contains(Path.GetRelativePath(mod.ModFolder, directory), refused.Message, StringComparison.Ordinal);
    }

    [Fact, Kind(Kinds.Posix)]
    public async Task Compile_WithAFolderOfItsSourceItCannotList_IsRefusedAsUnreadable()
    {
        var folder = Path.GetDirectoryName(TreeTampering.FileOf(_mod.ModFolder, _mod.Plugin, _mod.NpcIdentity)).Require();
        FileModes.Set(folder, "000");
        try
        {
            var answer = (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

            var refused = Assert.Single(answer.Refused);
            Assert.Equal(CompileRefusal.PluginSourceUnreadable, refused.Refusal);
        }
        finally
        {
            FileModes.Set(folder, "700");
        }
    }
}

public sealed class CompilePluginTests : IDisposable
{
    private readonly CompileFixture _mod = new();

    public void Dispose() => _mod.Dispose();

    [Fact]
    public async Task Compile_OfATreeHoldingADocumentTheCodecDoesNotProduce_RefusesNamingIt()
    {
        var stray = TreeTampering.StrayGroupDocument(_mod.ModFolder, _mod.Plugin, _mod.NpcIdentity);

        var answer = (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

        var refused = Assert.Single(answer.Refused);
        Assert.Contains(Path.GetRelativePath(_mod.ModFolder, stray), refused.Message, StringComparison.Ordinal);
        Assert.Equal(CompileRefusal.SourceRegenerable, refused.Refusal);
    }
}

public sealed class CompileWriteTests : IDisposable
{
    private readonly CompileFixture _mod = new();

    public void Dispose() => _mod.Dispose();

    [Fact]
    public async Task Compile_WhoseWriteTheFileSystemRefuses_IsRefusedAsAFailedWrite()
    {
        var pluginPath = Path.Combine(_mod.ModFolder, CompileFixture.PluginName);
        File.Delete(pluginPath);
        File.WriteAllText(Path.Combine(Directory.CreateDirectory(pluginPath).FullName, "held.txt"), "");

        var answer = (await _mod.CompileHandler.CompileAsync([_mod.Plugin])).Value();

        Assert.Equal(CompileRefusal.WriteFailed, Assert.Single(answer.Refused).Refusal);
        Assert.True(Directory.Exists(pluginPath));
    }
}

public sealed class CompilePluginFlagLimitTests : CompiledPluginHeader
{
    [Fact]
    public async Task Compile_WithTheLightFlagAndAnOutOfRangeRecord_IsRefused_NamingTheRecord()
    {
        SourceModTree.Seed(_fixture.ModFolder, _fixture.Plugin, $"001000:{SourceEditFixture.PluginName}");
        Assert.True(Service().Set(_fixture.Plugin, HeaderFormKey, "IsSmallMaster", Json(true)).Applied);

        var answer = (await _fixture.CompileHandler.CompileAsync([_fixture.Plugin])).Value();

        Assert.Empty(answer.Applied);
        var refused = Assert.Single(answer.Refused);
        Assert.Equal(CompileRefusal.FormIdOutsideFlagLimit, refused.Refusal);
        Assert.Contains($"001000:{SourceEditFixture.PluginName}", refused.Message, StringComparison.Ordinal);
    }
}

public sealed class StarfieldGestureTests : TestInstance
{
    private const string LightName = "Light.esm";
    private const string UnrelatedName = "Unrelated.esm";
    private const string CompiledPluginName = "CompiledPlugin.esp";

    private readonly FormKey _weapon;
    private readonly PluginAddress _light;
    private readonly PluginAddress _unrelated;
    private readonly PluginAddress _compiledPlugin;

    public StarfieldGestureTests()
        : base(GameRelease.Starfield)
    {
        var light = new Starfield.StarfieldMod(ModKey.FromFileName(LightName), Starfield.StarfieldRelease.Starfield);
        light.ModHeader.Flags |= Starfield.StarfieldModHeader.HeaderFlag.Light;
        _weapon = light.Weapons.AddNew("LightWeapon").FormKey;
        _light = Add(light, "LightMod", compiledPlugin: false);

        _unrelated = Add(new Starfield.StarfieldMod(ModKey.FromFileName(UnrelatedName), Starfield.StarfieldRelease.Starfield), "UnrelatedMod", compiledPlugin: false);

        var compiledPlugin = new Starfield.StarfieldMod(ModKey.FromFileName(CompiledPluginName), Starfield.StarfieldRelease.Starfield);
        compiledPlugin.Weapons.Add(new Starfield.Weapon(_weapon, Starfield.StarfieldRelease.Starfield) { EditorID = "LightWeaponOverride" });
        compiledPlugin.ModHeader.MasterReferences.Add(new MasterReference { Master = light.ModKey });
        _compiledPlugin = Add(compiledPlugin, "SourceMod");
    }

    private Starfield.IStarfieldModDisposableGetter Compiled() =>
        Starfield.StarfieldMod.CreateFromBinaryOverlay(
            new ModPath(ModKey.FromFileName(CompiledPluginName), Path.Combine(ModFolderOf(_compiledPlugin), CompiledPluginName)), Starfield.StarfieldRelease.Starfield,
            new BinaryReadParameters { MasterFlagsLookup = Added });

    private async Task<Starfield.IStarfieldModDisposableGetter> CompiledAfterAsync()
    {
        await CompileHandler.CompileLandedAsync(_compiledPlugin);
        return Compiled();
    }

    [Fact]
    public async Task ACompile_WhoseLoadOrderHoldsAnUnrelatedPluginWhoseHeaderDoesNotRead_Lands()
    {
        File.WriteAllBytes(Path.Combine(ModFolderOf(_unrelated), UnrelatedName), "not a plugin"u8.ToArray());

        using var compiled = await CompiledAfterAsync();

        Assert.Equal("LightWeaponOverride", compiled.Weapons[_weapon].EditorID);
    }

    [Fact]
    public async Task ACompile_WhoseMasterHeaderDoesNotRead_IsRefusedNamingTheMasterToFixOrRestore()
    {
        File.WriteAllBytes(Path.Combine(ModFolderOf(_light), LightName), "not a plugin"u8.ToArray());

        var refused = Assert.Single((await CompileHandler.CompileAsync([_compiledPlugin])).Value().Refused);

        Assert.Equal(CompileRefusal.MasterUnreadable, refused.Refusal);
        Assert.StartsWith($"{CompiledPluginName} could not be compiled: its master {LightName} could not be read: ", refused.Message, StringComparison.Ordinal);
        Assert.EndsWith($"Fix or restore {LightName}, then compile again.", refused.Message, StringComparison.Ordinal);
    }
}
