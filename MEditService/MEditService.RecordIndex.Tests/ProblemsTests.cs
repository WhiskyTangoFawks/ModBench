using System.Globalization;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;
using static MEditService.RecordIndex.Tests.TestSupport.Announcements;

namespace MEditService.RecordIndex.Tests;

public sealed class AbandonedProblemsTests : AbandonedPanel
{
    private const string Absent = "000ABC:Absent.esp";

    [Fact]
    public void AProblemsReadWhoseCallerLeftWhilePlacingOnePlugin_Stops()
    {
        Build((mod, _) => mod.Npcs.AddNew("Referrer").Race.SetTo(FormKey.Factory(Absent)), "First.esp", "Second.esp");
        using var left = new CancellationTokenSource();
        var source = new LeavesAtItsFirstRead(TestAdapters.Source(), left, atOver: false);
        using var index = Indexes.Reconciled(Fixture, source: source);
        source.Armed = true;

        Assert.Throws<OperationCanceledException>(() => index.Queries.GetProblems(null, null, left.Token));
    }
}

public sealed class HeldFailureInPanelsTests : IDisposable
{
    private const string Plugin = "Holding.esp";
    private const string StoppedAtFile = "is no record document";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderHolder _holder = new();
    private readonly ThrowingTree _tree = new();
    private readonly OpenedIndex _index;

    public HeldFailureInPanelsTests()
    {
        _fixture = Compiled();
        _index = Indexes.Open(_holder, new FailsToOpen(PluginFailures.Unparsed(), atOpen: _ => true), source: _tree);
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, _fixture.InstanceRoot);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private static ScatteredFixtureData Compiled() => new PluginFixtureBuilder("held-failure-in-panels")
        .WithPlugin(Plugin, mod =>
        {
            mod.TextureSets.AddNew("Holder").Diffuse = @"Decals\Stain_d.dds";
            mod.Npcs.AddNew("Referrer").Race.SetTo(FormKey.Factory("000ABC:Absent.esp"));
        }, origin: "HoldingMod")
        .BuildScattered()
        .CompiledPlugin();

    private static string HolderDocument(ScatteredFixtureData fixture) =>
        Directory.EnumerateFiles(PluginSourceRoot.In(fixture.Plugins.Single().ModFolderOf(), Plugin), "*.json", SearchOption.AllDirectories)
            .First(file => File.ReadAllText(file).Contains("\"Holder\"", StringComparison.Ordinal));

    private LoadOrderEntry Entry => _fixture.Plugins.Single();

    private void FailTheReRead(bool namingAFile)
    {
        var holder = HolderDocument(_fixture);
        if (namingAFile) File.WriteAllText(holder, "not a document");
        else
        {
            File.AppendAllText(holder, "\n");
            _tree.Throwing = true;
        }
        _index.SignalChange([Entry.Key]);
        Waits.Reached(() => _index.Status.Failures.Any(f => f.Name == Plugin), "the plugin's failure");
        _tree.Throwing = false;
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void APluginHeldWithAFailure_IsAnsweredWithItsLastGoodRead_ByBothPanels_AndTheFilesThatStoppedItStayNamed(bool namingAFile)
    {
        FailTheReRead(namingAFile);
        var reason = Assert.Single(_index.Status.Failures).Reason;

        var paths = Assert.Single(_index.Queries.GetFilePaths(null).Value());
        var problems = Assert.Single(_index.Queries.GetProblems().Value());

        Assert.Equal((ProblemsFailureKind.LaterRead, ProblemsFailureKind.LaterRead), (paths.FailureKind, problems.FailureKind));
        Assert.Equal(reason, paths.Failure);
        Assert.Equal(reason, problems.Failure);
        Assert.Single(paths.Paths);
        Assert.NotEmpty(problems.Problems);
        Assert.Equal(namingAFile, paths.Unread.Any(file => file.Contains(StoppedAtFile, StringComparison.Ordinal)));
        Assert.Equal(namingAFile, problems.Problems.Any(problem => problem.Message.Contains(StoppedAtFile, StringComparison.Ordinal)));
        Assert.Contains(problems.Problems, problem => problem.FieldPath == "Race");
    }

    [Fact]
    public void APluginWithNoTreeThatFailedToRead_IsItsFailureInTheProblemsPanel()
    {
        using var fixture = new PluginFixtureBuilder("held-no-tree").WithPlugin("Binary.esp", mod => mod.Npcs.AddNew("Lone")).BuildScattered();
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, new FailsToOpen(PluginFailures.Unparsed(), atOpen: _ => true));
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4, fixture.InstanceRoot);
        Waits.Reached(() => index.Status.Failures.Any(f => f.Name == "Binary.esp"), "the plugin's failure");

        var answer = Assert.Single(index.Queries.GetProblems().Value());

        Assert.Empty(answer.Problems);
        Assert.Equal(index.Status.Failures.Single().Reason, answer.Failure);
        Assert.Null(answer.FailureKind);
    }

    [Fact]
    public void APluginWhoseFirstReadFailed_HasNoLastGoodReadToShow()
    {
        using var fixture = Compiled();
        File.WriteAllText(HolderDocument(fixture), "not a document");
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder, new FailsToOpen(PluginFailures.Unparsed(), atOpen: _ => true));
        index.Reconcile(holder, fixture.DataFolder, fixture.Plugins, GameRelease.Fallout4, fixture.InstanceRoot);
        Waits.Reached(() => index.Status.Failures.Any(f => f.Name == Plugin), "the plugin's failure");

        var problems = Assert.Single(index.Queries.GetProblems().Value());

        Assert.Null(problems.Failure);
        Assert.Contains(problems.Problems, problem => problem.Message.StartsWith("Could not read this plugin", StringComparison.Ordinal));
        Assert.Empty(index.Queries.GetFilePaths(null).Value());
    }

    private sealed class ThrowingTree() : DelegatingSourceAdapter(TestAdapters.Source())
    {
        public volatile bool Throwing;

        public override ISourceRepositoryReads? Over(RegisteredPlugin plugin, GameRelease release) =>
            Throwing ? throw new InvalidOperationException("The tree was made to fail.") : base.Over(plugin, release);
    }
}

public sealed class IngestOnlySourceFileFailureTests : IDisposable
{
    private readonly ContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    [Fact]
    public void ATreeRefusedAtItsFirstRead_NamesTheFileAndItsFormKey_WithTheRefusalsReason()
    {
        var cell = _fixture.SourceFileContaining(ContainerModPlugin.EmbedCellEditorId);
        File.WriteAllText(cell, File.ReadAllText(cell).Replace($"\"{ContainerModPlugin.EmbedCellEditorId}\"", "5", StringComparison.Ordinal));

        using var index = Indexes.Reconciled(_fixture.DataFolder, [_fixture.Entry]);

        var failure = Assert.Single(index.SourceProblems());
        Assert.Equal(
            (Path.GetRelativePath(_fixture.Entry.ModFolderOf(), cell), _fixture.EmbedCell.ToString()),
            (failure.SourceRelativePath, failure.FormKey));
        Assert.Contains("'EditorID' is not a string", failure.Message, StringComparison.Ordinal);
    }
}

public sealed class LightRangeProblemTests : IDisposable
{
    private const string Light = "Light.esp";
    private const uint OutsideTheRange = 0x1000;
    private const string GameReleaseMember = "\"GameRelease\": \"Fallout4\"";

    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _light;
    private readonly string _outside;
    private readonly InMemoryNotificationPublisher _notifications = new();

    public LightRangeProblemTests()
    {
        FormKey outside = default;
        _fixture = new PluginFixtureBuilder("light-range")
            .WithPlugin(Light, mod =>
            {
                _ = mod.Npcs.AddNew("InRange");
                outside = new FormKey(mod.ModKey, OutsideTheRange);
                mod.Npcs.Add(new Npc(outside, Fallout4Release.Fallout4) { EditorID = "OutOfRange" });
            }, origin: "LightMod")
            .BuildScattered()
            .CompiledPlugin();
        _light = _fixture.Plugins.Single();
        _outside = outside.ToString();
    }

    public void Dispose() => _fixture.Dispose();

    private string HeaderFile => Path.Combine(_light.ModFolderOf(), PluginSourceRoot.HeaderDocument(Light));

    private string HeaderFlaggedLightByTheModHeaderItsDefaultsLeaveOut => File.ReadAllText(HeaderFile)
        .Replace(GameReleaseMember, GameReleaseMember + ",\n  \"ModHeader\": {\n    \"Flags\": [\"Small\"]\n  }", StringComparison.Ordinal);

    private static IReadOnlyList<RecordIndex.Queries.SourceProblem> Problems(OpenedIndex index) => index.Queries.GetProblems().Value().Single().Problems;

    private string OutsideFile(OpenedIndex index) =>
        Path.GetRelativePath(_light.ModFolderOf(), _light.SourceFileOf(index.DocumentOf(_outside, _light.Key)));

    [Fact]
    public void AHeaderTypedLight_IsAProblemOnTheRecordsFile_UntilItIsTypedOut_AndThePluginStaysItsSource()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot, notifications: _notifications);
        Assert.Empty(Problems(index));

        var before = _notifications.Notifications.Count;
        index.TypeUnsaved(new DocumentChange(HeaderFile, HeaderFlaggedLightByTheModHeaderItsDefaultsLeaveOut));
        Waits.Reached(() => _notifications.Since(before).Any(n => PluginChanged(_light)(n)), "the problem announced");

        Assert.Equal(OutsideFile(index), Assert.Single(Problems(index)).SourceRelativePath);
        Assert.True(index.ReadFromItsPluginSource(_light.Key));

        before = _notifications.Notifications.Count;
        index.CloseUnsaved(HeaderFile);
        Waits.Reached(() => _notifications.Since(before).Any(n => PluginChanged(_light)(n)), "the problem cleared");

        Assert.Empty(Problems(index));
    }
}

public class MissingReferenceTests
{
    private const string Referrer = "Referrer";
    private static readonly PluginAddress Refers = new("Refers.esp", "RefersMod");

    private static readonly FormKey EngineDefined = FormKey.Factory("000007:Fallout4.esm");
    private static readonly FormKey FirstHeldRangeFormId = FormKey.Factory("000800:Fallout4.esm");

    private static List<(PluginAddress Plugin, SourceProblem Problem)> MissingReferencesOf(ScatteredFixtureData fixture)
    {
        using var index = Indexes.Reconciled(fixture.CompiledPlugin());
        var problems = index.Queries.GetProblems().Value() ?? throw new InvalidOperationException("Expected the record index to be ready.");
        return [.. problems.SelectMany(plugin => plugin.Problems.Select(problem => (plugin.Plugin, problem)))];
    }

    [Fact]
    public void ReportingMissingReferences_ALinkToARecordAnActivePluginHolds_IsNotReported()
    {
        using var fixture = new PluginFixtureBuilder("missing-ref-held")
            .WithPlugin(Refers.Name, mod =>
            {
                var race = mod.Races.AddNew("Held");
                mod.Npcs.AddNew(Referrer).Race.SetTo(race.FormKey);
            }, origin: Refers.Origin)
            .BuildScattered();

        Assert.Empty(MissingReferencesOf(fixture));
    }

    [Fact]
    public void ReportingMissingReferences_AnEngineDefinedFormIdInABaseMaster_IsNotReported_ButTheFirstHeldRangeFormIdIs()
    {
        using var fixture = new PluginFixtureBuilder("missing-ref-engine")
            .WithPlugin(Refers.Name, mod =>
            {
                mod.Npcs.AddNew("Engine").Race.SetTo(EngineDefined);
                mod.Npcs.AddNew("Beyond").Race.SetTo(FirstHeldRangeFormId);
            }, origin: Refers.Origin)
            .BuildScattered();

        var (_, missing) = Assert.Single(MissingReferencesOf(fixture));

        Assert.Equal(FirstHeldRangeFormId.ToString(), missing.TargetFormKey);
    }

    [Fact]
    public void ReportingMissingReferences_ALinkToARecordOnlyAnInactivePluginHolds_IsReported()
    {
        FormKey inactiveRace = default;
        using var fixture = new PluginFixtureBuilder("missing-ref-inactive")
            .WithPlugin("Dormant.esp", mod => inactiveRace = mod.Races.AddNew("Dormant").FormKey, enabled: false, origin: "DormantMod")
            .WithPlugin(Refers.Name, mod =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Dormant.esp") });
                mod.Npcs.AddNew(Referrer).Race.SetTo(inactiveRace);
            }, origin: Refers.Origin)
            .BuildScattered();

        var (_, missing) = Assert.Single(MissingReferencesOf(fixture));

        Assert.Equal(inactiveRace.ToString(), missing.TargetFormKey);
    }
}

public sealed class ProblemsPanelTests : IDisposable
{
    private const string Absent = "000ABC:Absent.esp";

    private sealed record Plugin(string Name, string? RefersTo = Absent, bool Enabled = true, bool CompiledPlugin = true, bool ResponseWithNoneEmotion = false, int MissingKeywords = 0, int PlacedWithMissingBase = 0)
    {
        public string Referrer => $"000800:{Name}";
    }

    private static readonly Plugin Broken = new("Broken.esp");

    private ScatteredFixtureData? _fixture;
    private readonly GatedPluginAdapter _brokensBinaryUnreadable = new(poisonPlugin: Broken.Name);
    private readonly List<GatedPluginAdapter> _poisoned = [];

    public void Dispose()
    {
        _brokensBinaryUnreadable.Dispose();
        _poisoned.ForEach(adapter => adapter.Dispose());
        _fixture?.Dispose();
    }

    private IReadOnlyList<LoadOrderEntry> Build(params Plugin[] plugins)
    {
        var builder = new PluginFixtureBuilder("plugin-problems");
        foreach (var plugin in plugins)
        {
            builder.WithPlugin(plugin.Name, mod =>
            {
                var referrer = mod.Npcs.AddNew("Referrer");
                if (plugin.RefersTo is { } target) referrer.Race.SetTo(FormKey.Factory(target));
                mod.Npcs.AddNew("Other");
                if (plugin.ResponseWithNoneEmotion) AddResponsesWithEmotion(mod, FormKey.None);
                if (plugin.PlacedWithMissingBase > 0) AddPlacedWithBase(mod, [.. Enumerable.Repeat(FormKey.Factory(Absent), plugin.PlacedWithMissingBase)]);
                if (plugin.MissingKeywords > 0)
                {
                    referrer.Keywords = [.. Enumerable.Repeat(new FormLink<IKeywordGetter>(FormKey.Factory(Absent)), plugin.MissingKeywords)];
                }
            }, enabled: plugin.Enabled, origin: $"{Path.GetFileNameWithoutExtension(plugin.Name)}Mod");
        }
        _fixture = builder.BuildScattered();
        foreach (var plugin in plugins.Where(p => p.CompiledPlugin))
            SourceMods.Init(Entry(plugin));
        return _fixture.Plugins;
    }

    private static void AddResponsesWithEmotion(Fallout4Mod mod, params FormKey[] emotions)
    {
        var topic = new DialogTopic(mod.GetNextFormKey(), Fallout4Release.Fallout4);
        foreach (var emotion in emotions)
        {
            var response = new DialogResponse();
            response.Emotion.SetTo(emotion);
            var responses = new DialogResponses(mod.GetNextFormKey(), Fallout4Release.Fallout4);
            responses.Responses.Add(response);
            topic.Responses.Add(responses);
        }
        var quest = new Quest(mod.GetNextFormKey(), Fallout4Release.Fallout4);
        quest.DialogTopics.Add(topic);
        mod.Quests.Add(quest);
    }

    private static void AddPlacedWithBase(Fallout4Mod mod, params FormKey[] bases)
    {
        var cell = new Cell(mod.GetNextFormKey(), Fallout4Release.Fallout4) { Flags = Cell.Flag.IsInteriorCell };
        foreach (var placedBase in bases)
        {
            var placed = new PlacedObject(mod.GetNextFormKey(), Fallout4Release.Fallout4);
            placed.Base.SetTo(placedBase);
            cell.Temporary.Add(placed);
        }
        mod.Cells.Records.Add(new CellBlock { BlockNumber = 0, SubBlocks = [new CellSubBlock { BlockNumber = 0, Cells = [cell] }] });
    }

    private ScatteredFixtureData Fixture => _fixture ?? throw new InvalidOperationException("Build the fixture first.");

    private LoadOrderEntry Entry(Plugin plugin) => Fixture.Plugins.Single(entry => entry.Name == plugin.Name);

    private OpenedIndex Reconciled(params Plugin[] plugins)
    {
        Build(plugins);
        return Indexes.Reconciled(Fixture);
    }

    private static IReadOnlyList<PluginProblems> Ready(OpenedIndex index) =>
        index.Queries.GetProblems().Value();

    private string SourceFileHolding(Plugin plugin, string editorId) =>
        Directory.EnumerateFiles(PluginSourceRoot.In(Entry(plugin).ModFolderOf(), plugin.Name), "*.json", SearchOption.AllDirectories)
            .Single(file => File.ReadAllText(file).Contains($"\"{editorId}\"", StringComparison.Ordinal));

    private string Relative(Plugin plugin, string path) => Path.GetRelativePath(Entry(plugin).ModFolderOf(), path);

    private (string Document, string Backup) BackupClaimingTheFormKeyOf(Plugin plugin, string editorId)
    {
        var document = SourceFileHolding(plugin, editorId);
        var backup = Path.Combine(
            Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(document) ?? "", "Backup")).FullName, Path.GetFileName(document));
        File.Copy(document, backup);
        return (Relative(plugin, document), Relative(plugin, backup));
    }

    private (OpenedIndex Index, string Document, string Backup) BrokenReadFromItsTree_ThenStoppedByAClaimedFormKey()
    {
        Build(Broken);
        var index = Indexes.Reconciled(Fixture, adapter: _brokensBinaryUnreadable);
        var (document, backup) = BackupClaimingTheFormKeyOf(Broken, "Other");
        index.NextCheckThatMayFailUntil(() => index.Status.Failures.Count > 0, "the re-read's failure");
        return (index, document, backup);
    }

    [Fact]
    public void AFileThePluginsReadStoppedAt_IsAProblemOnThatFile_SayingWhy()
    {
        var plugin = new Plugin("Strayed.esp", RefersTo: null);
        Build(plugin);
        var stray = Path.Combine(Path.GetDirectoryName(SourceFileHolding(plugin, "Other")) ?? "", "Stray.json");
        File.WriteAllText(stray, "{}");
        using var index = Indexes.Reconciled(Fixture);

        var answer = Assert.Single(Ready(index));

        var problem = Assert.Single(answer.Problems);
        Assert.Equal(
            ((string?)null, (string?)null, Relative(plugin, stray)),
            (problem.FormKey, problem.TargetFormKey, problem.SourceRelativePath));
        Assert.Contains("declares no FormKey", problem.Message, StringComparison.Ordinal);
        Assert.Equal(Ranges.FirstLine, problem.Range);
        Assert.Null(answer.Failure);
    }

    [Fact]
    public void ARecordWhoseResultTheCallerHolds_AnswersUnchanged_AndLeavesItsProblemsOut()
    {
        var plugin = new Plugin("Refers.esp");
        using var index = Reconciled(plugin);
        var first = Assert.Single(index.Queries.GetProblems(Entry(plugin).Key).Value());
        var referrer = Assert.Single(first.Records ?? [], record => record.FormKey == first.Problems[0].FormKey);

        var again = Assert.Single(index.Queries.GetProblems(Entry(plugin).Key, new RecordsAsked(null, [new KnownResult(Entry(plugin).Key, referrer.FormKey, referrer.ResultId)])).Value());

        Assert.Equal((false, true), (referrer.Unchanged, Assert.Single(again.Records ?? [], record => record.FormKey == referrer.FormKey).Unchanged));
        Assert.Empty(again.Problems);
    }

    [Fact]
    public void AskedForARecord_AnswersTheSameAsTheWholeAnswerDoesOfThatRecord()
    {
        var plugin = new Plugin("Refers.esp");
        using var index = Reconciled(plugin);
        var whole = Assert.Single(index.Queries.GetProblems(Entry(plugin).Key).Value());
        var referrer = whole.Problems[0].FormKey ?? "";

        var keyed = Assert.Single(index.Queries.GetProblems(Entry(plugin).Key, new RecordsAsked([referrer], [])).Value());

        Assert.Equal(whole.Problems.Where(problem => problem.FormKey == referrer), keyed.Problems);
        Assert.Equal(
            (whole.Records ?? []).Where(record => record.FormKey == referrer).Select(record => (record.FormKey, record.ResultId)),
            (keyed.Records ?? []).Where(record => record.FormKey == referrer).Select(record => (record.FormKey, record.ResultId)));
    }

    [Fact]
    public void AskedForARecord_AnswersTheFilesTheReadStoppedAtAsTheWholeAnswerDoes()
    {
        var plugin = new Plugin("Strayed.esp", RefersTo: null);
        Build(plugin);
        File.WriteAllText(Path.Combine(Path.GetDirectoryName(SourceFileHolding(plugin, "Other")) ?? "", "Stray.json"), "{}");
        using var index = Indexes.Reconciled(Fixture);
        var whole = Assert.Single(index.Queries.GetProblems(Entry(plugin).Key).Value());

        var keyed = Assert.Single(index.Queries.GetProblems(Entry(plugin).Key, new RecordsAsked(["000FFF:Strayed.esp"], [])).Value());

        Assert.Equal(whole.Problems, keyed.Problems);
        Assert.Equal((whole.Records ?? []).Select(record => (record.FormKey, record.ResultId)), (keyed.Records ?? []).Where(record => record.FormKey == "").Select(record => (record.FormKey, record.ResultId)));
    }

    [Fact]
    public void AskedForRecords_AnswersTheProblemsOfOnlyThose()
    {
        var plugin = new Plugin("Refers.esp");
        using var index = Reconciled(plugin);
        var named = Assert.Single(index.Queries.GetProblems(Entry(plugin).Key).Value()).Problems[0].FormKey ?? "";
        var other = "000FFF:Refers.esp";

        var asked = Assert.Single(index.Queries.GetProblems(Entry(plugin).Key, new RecordsAsked([other], [])).Value());

        Assert.Empty(asked.Problems);
        Assert.Equal([other, ""], (asked.Records ?? []).Select(record => record.FormKey));
        Assert.NotEmpty(Assert.Single(index.Queries.GetProblems(Entry(plugin).Key, new RecordsAsked([named], [])).Value()).Problems);
    }

    [Fact]
    public void GivenAPlugin_OnlyThatPluginIsAnswered()
    {
        var other = new Plugin("Other.esp");
        using var index = Reconciled(Broken, other);

        var answer = Assert.Single(index.Queries.GetProblems(Entry(other).Key).Value());

        Assert.Equal(Entry(other).Key, answer.Plugin);
    }

    [Fact]
    public void GivenAPluginNameWithAnotherOrigin_NothingIsAnswered()
    {
        using var index = Reconciled(Broken);

        Assert.Empty(index.Queries.GetProblems(new PluginAddress(Broken.Name, "AnotherMod")).Value());
    }

    [Fact]
    public void AProblemWhoseFileCannotBeReadToPlaceIt_StaysOnTheFirstLine_AndItsPluginIsAnsweredWithThePlacementFailure()
    {
        var plugin = new Plugin("Strayed.esp", RefersTo: null);
        Build(plugin);
        var stray = Path.Combine(Path.GetDirectoryName(SourceFileHolding(plugin, "Other")) ?? "", "Stray.json");
        File.WriteAllText(stray, "{\"FormKey\": \"000900:Strayed.esp\", \"NoSuchMember\": 1}");
        using var index = Indexes.Reconciled(Fixture);
        File.Delete(stray);

        var answer = Assert.Single(Ready(index));

        Assert.Equal(Ranges.FirstLine, Assert.Single(answer.Problems).Range);
        Assert.Contains("Stray.json could not be read to place its problems", answer.Failure, StringComparison.Ordinal);
        Assert.Equal(ProblemsFailureKind.Placement, answer.FailureKind);
    }

    [Fact]
    public void AProblemOnAMissingFileNamingNoRecord_StaysOnTheFirstLine_WithNoPlacementFailure()
    {
        var plugin = new Plugin("Unmetered.esp", RefersTo: null);
        Build(plugin);
        File.Delete(Path.Combine(PluginSourceRoot.In(Entry(plugin).ModFolderOf(), plugin.Name), "spriggit-meta.json"));
        using var index = Indexes.Reconciled(Fixture);

        var answer = Assert.Single(Ready(index));

        var problem = Assert.Single(answer.Problems);
        Assert.Equal((Path.Combine(PluginSourceRoot.For(plugin.Name), "spriggit-meta.json"), Ranges.FirstLine), (problem.SourceRelativePath, problem.Range));
        Assert.Null(answer.Failure);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void FilesThatClaimOneFormKey_AreAProblemOnEach_NamingIt_ActiveOrNot(bool enabled)
    {
        var plugin = new Plugin("Twice.esp", RefersTo: null, Enabled: enabled);
        Build(plugin);
        var (document, backup) = BackupClaimingTheFormKeyOf(plugin, "Referrer");
        using var index = Indexes.Reconciled(Fixture);

        var answer = Assert.Single(Ready(index));

        Assert.Equivalent(
            new[] { (plugin.Referrer, document), (plugin.Referrer, backup) },
            answer.Problems.Select(p => (p.FormKey, p.SourceRelativePath)), strict: true);
    }

    [Fact]
    public void APluginWhoseReadStopsAtAFile_IsAnsweredWithThatFile_AndTheLinksItsLastGoodReadLeft()
    {
        var (index, document, backup) = BrokenReadFromItsTree_ThenStoppedByAClaimedFormKey();
        using var _ = index;
        Assert.Null(index.PluginResponseOf(Entry(Broken).Key)?.PluginSourceUnreadable);

        var answer = Assert.Single(Ready(index));

        var referrer = Assert.Single(answer.Problems, problem => problem.TargetFormKey == Absent);
        var header = Assert.Single(answer.Problems, problem => problem.SourceRelativePath.EndsWith("RecordData.json", StringComparison.Ordinal));
        Assert.Equal(Relative(Broken, SourceFileHolding(Broken, "Referrer")), referrer.SourceRelativePath);
        Assert.Equivalent(
            new[] { document, backup },
            answer.Problems.Where(problem => problem != referrer && problem != header).Select(problem => problem.SourceRelativePath), strict: true);
        Assert.Contains("Could not read this plugin", answer.Failure, StringComparison.Ordinal);
    }

    [Fact]
    public void APluginWhoseReadStopsAtAFile_AndWhoseLinksTheTreeCannotPlace_IsAnsweredWithThatFile_AndItsRowsProblem()
    {
        var (index, document, backup) = BrokenReadFromItsTree_ThenStoppedByAClaimedFormKey();
        using var _ = index;

        File.Delete(SourceFileHolding(Broken, "Referrer"));

        var answer = Assert.Single(Ready(index));
        Assert.Equivalent(new[] { Path.GetFileName(document), Path.GetFileName(backup), "RecordData.json", "RecordData.json" }, answer.Problems.Select(p => Path.GetFileName(p.SourceRelativePath)), strict: true);
        Assert.Contains(answer.Problems, problem => problem.Message.Contains(Broken.Referrer, StringComparison.Ordinal));
        Assert.Equal(ProblemsFailureKind.LaterRead, answer.FailureKind);
    }

    [Fact]
    public void AFailedPluginWhoseProblemFileCannotBeReadToPlaceIt_NamesBothFailures()
    {
        var (index, _, backup) = BrokenReadFromItsTree_ThenStoppedByAClaimedFormKey();
        using var _ = index;

        File.Delete(Path.Combine(Entry(Broken).ModFolderOf(), backup));

        var answer = Assert.Single(Ready(index));
        Assert.Contains("Could not read this plugin", answer.Failure, StringComparison.Ordinal);
        Assert.Contains("could not be read to place its problems", answer.Failure, StringComparison.Ordinal);
        Assert.Equal(ProblemsFailureKind.LaterRead, answer.FailureKind);
    }

    [Fact]
    public void APluginWhosePluginSourceIsUnreadable_IsAnsweredWithTheFilesItsReadStoppedAt_AndNoLinkOfItsPluginFile()
    {
        var plugin = new Plugin("FellBack.esp");
        Build(plugin);
        var (document, backup) = BackupClaimingTheFormKeyOf(plugin, "Referrer");
        using var index = Indexes.Reconciled(Fixture);
        Assert.NotNull(index.PluginResponseOf(Entry(plugin).Key)?.PluginSourceUnreadable);

        var answer = Assert.Single(Ready(index));

        Assert.Equal(Entry(plugin).Key, answer.Plugin);
        Assert.Equivalent(new[] { document, backup }, answer.Problems.Select(p => p.SourceRelativePath), strict: true);
        Assert.All(answer.Problems, p => Assert.Null(p.TargetFormKey));
        Assert.Null(answer.Failure);
    }

    [Fact]
    public void APluginItsBuiltModsPluginSourceHoldsNoFolderFor_IsNotAnswered()
    {
        var plugin = new Plugin("NoSource.esp");
        Build(plugin);
        Directory.Delete(PluginSourceRoot.In(Entry(plugin).ModFolderOf(), plugin.Name), recursive: true);
        using var index = Indexes.Reconciled(Fixture);

        Assert.Empty(Ready(index));
    }

    [Fact]
    public void ADialogueResponsesNoneEmotion_IsAValueNotAReference_SoItIsNoProblem()
    {
        using var index = Reconciled(new Plugin("Speaks.esp", RefersTo: null, ResponseWithNoneEmotion: true));

        var answer = Assert.Single(Ready(index));

        Assert.Empty(answer.Problems);
        Assert.Null(answer.Failure);
    }

    [Fact]
    public void AMissingReferenceOfACompiledPlugin_IsAProblemOnTheReferrersFile_NamingItsTarget_WordedAsTheGridWordsIt()
    {
        var plugin = new Plugin("Refers.esp");
        using var index = Reconciled(plugin);

        var answer = Assert.Single(Ready(index));

        var problem = Assert.Single(answer.Problems);
        Assert.Equal(
            ("000800:Refers.esp", Absent, "Race",
             Path.Combine(PluginSourceRoot.For(plugin.Name), "Npcs", "Referrer - 000800_Refers.esp.json"),
             "Race: [000ABC:Absent.esp] <Error: Could not be resolved>"),
            (problem.FormKey, problem.TargetFormKey, problem.FieldPath, problem.SourceRelativePath, problem.Message));
        Assert.Null(answer.Failure);
    }

    private static SourceRange RangeOf(string text, string token)
    {
        var start = text.IndexOf(token, StringComparison.Ordinal);
        SourcePosition At(int offset)
        {
            var before = text[..offset];
            var line = before.Count(c => c == '\n');
            return new(line, offset - (before.LastIndexOf('\n') + 1));
        }
        return new(At(start), At(start + token.Length));
    }

    [Fact]
    public void AMissingReferenceOfACompiledPlugin_CarriesTheRangeOfItsTargetInTheReferrersFile()
    {
        var plugin = new Plugin("Refers.esp");
        using var index = Reconciled(plugin);

        var problem = Assert.Single(Assert.Single(Ready(index)).Problems);

        Assert.Equal(RangeOf(File.ReadAllText(SourceFileHolding(plugin, "Referrer")), $"\"{Absent}\""), problem.Range);
    }

    [Fact]
    public void AMissingReferenceInAnEmbeddedChild_CarriesItsRangeInTheOwnersFile()
    {
        var plugin = new Plugin("Places.esp", RefersTo: null, PlacedWithMissingBase: 1);
        using var index = Reconciled(plugin);

        var problem = Assert.Single(Assert.Single(Ready(index)).Problems);

        var owner = Path.Combine(Entry(plugin).ModFolderOf(), problem.SourceRelativePath);
        Assert.Equal(RangeOf(File.ReadAllText(owner), $"\"{Absent}\""), problem.Range);
    }

    private string TextOf(Plugin plugin, SourceProblem problem) =>
        File.ReadAllText(Path.Combine(Entry(plugin).ModFolderOf(), problem.SourceRelativePath));

    [Fact]
    public void RecordsOfOneFileCitingTheSameMissingRecord_EachCarryTheRangeOfTheirOwnReference()
    {
        var plugin = new Plugin("Places.esp", RefersTo: null, PlacedWithMissingBase: 2);
        using var index = Reconciled(plugin);

        var problems = Assert.Single(Ready(index)).Problems;

        Assert.Equal(2, problems.Count);
        Assert.All(problems, problem =>
        {
            var text = TextOf(plugin, problem);
            var own = RangeOf(text, problem.FormKey ?? "").Start;
            var cited = text.Split('\n').Select((line, number) => (line, number)).Where(l => l.number >= own.Line && l.line.Contains(Absent, StringComparison.Ordinal)).First().number;
            Assert.Equal(cited, problem.Range?.Start.Line);
        });
        Assert.Equal(2, problems.Select(problem => problem.Range?.Start.Line).Distinct().Count());
    }

    [Fact]
    public void LinksAtDifferentElementsOfOneList_EachCarryTheRangeOfTheirOwnElement()
    {
        var plugin = new Plugin("Lists.esp", RefersTo: null, MissingKeywords: 3);
        using var index = Reconciled(plugin);

        var problems = Assert.Single(Ready(index)).Problems.OrderBy(problem => problem.FieldPath, StringComparer.Ordinal).ToList();

        var text = TextOf(plugin, problems[0]);
        var lines = text.Split('\n').Select((line, number) => (line, number)).Where(l => l.line.Contains(Absent, StringComparison.Ordinal)).Select(l => l.number).ToList();
        Assert.Equal(lines, problems.Select(problem => problem.Range?.Start.Line ?? -1).ToList());
        Assert.Equal(3, lines.Count);
    }

    [Fact]
    public void FilesThatClaimOneFormKey_EachCarryTheRangeOfTheFormKeyTheyDeclare()
    {
        var plugin = new Plugin("Twice.esp", RefersTo: null);
        Build(plugin);
        BackupClaimingTheFormKeyOf(plugin, "Referrer");
        using var index = Indexes.Reconciled(Fixture);

        var problems = Assert.Single(Ready(index)).Problems;

        Assert.Equal(2, problems.Count);
        Assert.All(problems, problem => Assert.Equal(RangeOf(TextOf(plugin, problem), $"\"{plugin.Referrer}\""), problem.Range));
    }

    private const string Unreadable = "Unreadable.esp";

    private GatedPluginAdapter Poisoning(string plugin)
    {
        var adapter = new GatedPluginAdapter(poisonPlugin: plugin);
        _poisoned.Add(adapter);
        return adapter;
    }

    private OpenedIndex ReconciledWithPoisoned(string poisoned, params Plugin[] plugins)
    {
        Build(plugins);
        return Indexes.Reconciled(Fixture, adapter: Poisoning(poisoned));
    }

    [Fact]
    public void ALinkIntoAnActivePluginThatCannotBeRead_IsAProblemOnTheReferrersFile_SayingItWasNotChecked_NotThatItIsMissing()
    {
        using var index = ReconciledWithPoisoned(
            Unreadable, new Plugin(Unreadable, CompiledPlugin: false), new Plugin("Refers.esp", RefersTo: $"000800:{Unreadable}"));

        var answer = Assert.Single(Ready(index), p => p.Plugin.Name == "Refers.esp");

        var link = Assert.Single(answer.Problems, p => p.FieldPath == "Race");
        Assert.StartsWith($"Race: {Unreadable} could not be read, so this link was not checked: ", link.Message, StringComparison.Ordinal);
        Assert.Equal(Unreadable, link.UncheckedBecause);
    }

    [Fact]
    public void AMissingLink_IsNotAskedAboutAnUnreadablePlugin_ItDoesNotName()
    {
        using var index = ReconciledWithPoisoned(Unreadable, new Plugin(Unreadable, CompiledPlugin: false), new Plugin("Refers.esp"));

        var answer = Assert.Single(Ready(index), p => p.Plugin.Name == "Refers.esp");

        var link = Assert.Single(answer.Problems, p => p.FieldPath == "Race");
        Assert.Contains("Could not be resolved", link.Message, StringComparison.Ordinal);
        Assert.Null(link.UncheckedBecause);
    }

    public sealed record ExpectedProblem(string? FieldPath, string File, string MessageStart);

    private const string HeaderFile = "RecordData.json";
    private const string ReferrerFile = "Referrer - 000800_Refers.esp.json";

    public static TheoryData<string?, ExpectedProblem[]> ByWhatTheLinksNamed => new()
    {
        {
            "000800:Unreadable.esp",
            [
                new(null, HeaderFile, "Unreadable.esp is in the load order but could not be read, so no link into it was checked: "),
                new("Race", ReferrerFile, "Race: Unreadable.esp could not be read, so this link was not checked: "),
            ]
        },
        { Absent, [new("Race", ReferrerFile, "Race: [000ABC:Absent.esp] <Error: Could not be resolved>")] },
        { null, [] },
    };

    [Theory]
    [MemberData(nameof(ByWhatTheLinksNamed))]
    public void AnActivePluginThatCannotBeRead_IsAProblemOnTheHeaderFile_OnlyOfACompiledPluginWithALinkIntoIt(
        string? refersTo, ExpectedProblem[] expected)
    {
        var plugin = new Plugin("Refers.esp", RefersTo: refersTo);
        using var index = ReconciledWithPoisoned(Unreadable, new Plugin(Unreadable, CompiledPlugin: false), plugin);

        var answer = Assert.Single(Ready(index), p => p.Plugin.Name == "Refers.esp");

        Assert.Collection(
            answer.Problems,
            [.. expected.Select(want => (Action<SourceProblem>)(problem =>
            {
                Assert.Equal(want.FieldPath, problem.FieldPath);
                Assert.StartsWith(want.MessageStart, problem.Message, StringComparison.Ordinal);
                Assert.EndsWith(want.File, problem.SourceRelativePath, StringComparison.Ordinal);
            }))]);
    }

    [Fact]
    public void ACompiledPluginNoModProvides_WhoseLinksAreNotChecked_IsAFailureOfThatPlugin_ForItsHeaderHasNoPlace()
    {
        var plugin = new Plugin("Unprovided.esp", RefersTo: $"000801:{Unreadable}");
        Build(new Plugin(Unreadable, CompiledPlugin: false), plugin);
        var holder = new LoadOrderHolder();
        OpenedIndex? reconciled = null;
        IReadOnlyList<PluginProblems>? answered = null;
        using var loggers = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider([], entry =>
        {
            if (reconciled is { } ready && entry.Message.StartsWith("Reconciling load order", StringComparison.Ordinal))
                answered ??= ready.Queries.GetProblems().Value();
        })));
        using var index = Indexes.Open(holder, adapter: Poisoning(Unreadable), loggerFactory: loggers);
        index.Reconcile(holder, Fixture.DataFolder, Fixture.Plugins, GameRelease.Fallout4);
        reconciled = index;

        index.Reconcile(
            holder, Fixture.DataFolder, [.. Fixture.Plugins.Select(entry => entry.Name == plugin.Name ? entry with { NamedProvider = PluginProvider.NoMod } : entry)], GameRelease.Fallout4);

        Assert.NotNull(answered);
        var unprovided = Assert.Single(answered, p => p.Plugin.Name == "Unprovided.esp");
        Assert.Empty(unprovided.Problems);
        Assert.Equal(ProblemsFailureKind.Placement, unprovided.FailureKind);
    }

    [Fact]
    public void AnInactivePluginThatCannotBeRead_IsNoProblemOnAnyFile_AndLeavesAMissingLinkMissing()
    {
        using var index = ReconciledWithPoisoned(
            Unreadable, new Plugin(Unreadable, Enabled: false, CompiledPlugin: false), new Plugin("Refers.esp", RefersTo: $"000800:{Unreadable}"));

        var answer = Assert.Single(Ready(index), p => p.Plugin.Name == "Refers.esp");

        var link = Assert.Single(answer.Problems);
        Assert.Contains("Could not be resolved", link.Message, StringComparison.Ordinal);
        Assert.Null(link.UncheckedBecause);
    }

    [Fact]
    public void TwoCopiesOfAPluginThatCannotBeRead_AreAnsweredByTheActiveOne()
    {
        var builder = new PluginFixtureBuilder("plugin-problems");
        builder.WithPlugin(Unreadable, mod => mod.Npcs.AddNew("Other"), enabled: false, origin: "InactiveCopy");
        builder.WithPlugin(Unreadable, mod => mod.Npcs.AddNew("Other"), enabled: true, origin: "ActiveCopy");
        builder.WithPlugin("Refers.esp", mod => mod.Npcs.AddNew("Referrer").Race.SetTo(FormKey.Factory($"000800:{Unreadable}")), origin: "RefersMod");
        _fixture = builder.BuildScattered();
        SourceMods.Init(Fixture.Plugins.Single(entry => entry.Name == "Refers.esp"));
        using var index = Indexes.Reconciled(Fixture, adapter: Poisoning(Unreadable));

        var answer = Assert.Single(Ready(index), p => p.Plugin.Name == "Refers.esp");

        var link = Assert.Single(answer.Problems, p => p.FieldPath == "Race");
        Assert.Equal(Unreadable, link.UncheckedBecause);
    }

    [Fact]
    public void APluginWhoseReferrerTheTreeCannotPlace_IsAProblemOnThePluginFile_AndNotOfTheAnswer()
    {
        var gone = new Plugin("Gone.esp");
        var intact = new Plugin("Intact.esp");
        using var index = Reconciled(gone, intact);

        File.Delete(SourceFileHolding(gone, "Referrer"));

        var answer = Ready(index);
        var failed = Assert.Single(answer, p => p.Plugin == Entry(gone).Key);
        Assert.Contains(gone.Referrer, Assert.Single(failed.Problems).Message, StringComparison.Ordinal);
        Assert.Null(failed.Failure);
        Assert.Single(Assert.Single(answer, p => p.Plugin == Entry(intact).Key).Problems);
    }

    [Fact]
    public void APluginWhoseOneRecordCannotBePlaced_KeepsThePlacedRecordsProblems()
    {
        var builder = new PluginFixtureBuilder("plugin-problems-mixed");
        builder.WithPlugin("Mixed.esp", mod =>
        {
            mod.Npcs.AddNew("Placed").Race.SetTo(FormKey.Factory("000ABC:Absent.esp"));
            mod.Npcs.AddNew("Unplaced").Race.SetTo(FormKey.Factory("000ABC:Absent.esp"));
        }, origin: "MixedMod");
        _fixture = builder.BuildScattered();
        SourceMods.Init(Fixture.Plugins.Single());
        using var index = Indexes.Reconciled(Fixture);
        var entry = Fixture.Plugins.Single();
        File.Delete(Directory.EnumerateFiles(PluginSourceRoot.In(entry.ModFolderOf(), entry.Name), "*.json", SearchOption.AllDirectories)
            .Single(file => File.ReadAllText(file).Contains("\"Unplaced\"", StringComparison.Ordinal)));

        var answer = Assert.Single(Ready(index));

        Assert.Null(answer.FailureKind);
        Assert.Null(answer.Failure);
        Assert.Contains("Placed", Assert.Single(answer.Problems, problem => problem.FieldPath == "Race" && problem.SourceRelativePath.Contains("Placed", StringComparison.Ordinal)).SourceRelativePath, StringComparison.Ordinal);
        Assert.Contains(answer.Problems, problem => problem.SourceRelativePath.EndsWith("RecordData.json", StringComparison.Ordinal) && problem.Message.Contains("holds no file", StringComparison.Ordinal));
    }

    [Fact]
    public void APluginWithOneFailedRow_ShowsThatRowsProblemOnThePluginFile()
    {
        var builder = new PluginFixtureBuilder("plugin-problems-one-failed-row");
        var key = string.Empty;
        builder.WithPlugin("Lone.esp", mod =>
        {
            mod.Npcs.AddNew("Placed").Race.SetTo(FormKey.Factory("000ABC:Absent.esp"));
            var unplaced = mod.Npcs.AddNew("LoneUnplaced");
            unplaced.Race.SetTo(FormKey.Factory("000ABC:Absent.esp"));
            key = unplaced.FormKey.ToString();
        }, origin: "LoneMod");
        _fixture = builder.BuildScattered();
        SourceMods.Init(Fixture.Plugins.Single());
        using var index = Indexes.Reconciled(Fixture);
        var entry = Fixture.Plugins.Single();
        DeleteRecordFilesNamed(entry, "\"LoneUnplaced\"");

        var answer = Assert.Single(Ready(index));

        var problem = Assert.Single(answer.Problems, problem => problem.FormKey == key);
        Assert.Equal("Race", problem.FieldPath);
        Assert.EndsWith("RecordData.json", problem.SourceRelativePath, StringComparison.Ordinal);
        Assert.Contains("holds no file for", problem.Message, StringComparison.Ordinal);
        Assert.Null(answer.Failure);
    }

    private static void DeleteRecordFilesNamed(LoadOrderEntry entry, params string[] names)
    {
        foreach (var name in names)
        {
            File.Delete(Directory.EnumerateFiles(PluginSourceRoot.In(entry.ModFolderOf(), entry.Name), "*.json", SearchOption.AllDirectories)
                .Single(file => File.ReadAllText(file).Contains(name, StringComparison.Ordinal)));
        }
    }

    [Fact]
    public void APluginWhoseTwoRecordsCannotBePlaced_NamesEveryFailure()
    {
        var builder = new PluginFixtureBuilder("plugin-problems-two-unplaced");
        var keys = new List<string>();
        builder.WithPlugin("Two.esp", mod =>
        {
            var first = mod.Npcs.AddNew("FirstUnplaced");
            first.Race.SetTo(FormKey.Factory("000ABC:Absent.esp"));
            var second = mod.Npcs.AddNew("SecondUnplaced");
            second.Race.SetTo(FormKey.Factory("000ABC:Absent.esp"));
            keys.AddRange([first.FormKey.ToString(), second.FormKey.ToString()]);
        }, origin: "TwoMod");
        _fixture = builder.BuildScattered();
        SourceMods.Init(Fixture.Plugins.Single());
        using var index = Indexes.Reconciled(Fixture);
        var entry = Fixture.Plugins.Single();
        DeleteRecordFilesNamed(entry, "\"FirstUnplaced\"", "\"SecondUnplaced\"");

        var answer = Assert.Single(Ready(index));

        Assert.Null(answer.FailureKind);
        Assert.All(keys, key => Assert.Contains(answer.Problems, problem => problem.FormKey == key));
    }

    [Fact]
    public void AskedBeforeASnapshotNoModProvidesACompiledPluginIn_IsReconciled_TheProblemsAnswerThatPluginWithAFailure()
    {
        var plugin = new Plugin("Unprovided.esp");
        Build(plugin);
        var holder = new LoadOrderHolder();
        OpenedIndex? reconciled = null;
        IReadOnlyList<PluginProblems>? answered = null;
        using var loggers = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider([], entry =>
        {
            if (reconciled is { } ready && entry.Message.StartsWith("Reconciling load order", StringComparison.Ordinal))
                answered ??= ready.Queries.GetProblems().Value();
        })));
        using var index = Indexes.Open(holder, loggerFactory: loggers);
        index.Reconcile(holder, Fixture.DataFolder, Fixture.Plugins, GameRelease.Fallout4);
        reconciled = index;

        index.Reconcile(
            holder, Fixture.DataFolder, [Entry(plugin) with { NamedProvider = PluginProvider.NoMod }], GameRelease.Fallout4);

        Assert.NotNull(answered);
        var unprovided = Assert.Single(answered);
        Assert.Empty(unprovided.Problems);
        Assert.Contains("no mod folder provides it", unprovided.Failure, StringComparison.Ordinal);
        Assert.Equal(ProblemsFailureKind.Placement, unprovided.FailureKind);
    }

    [Fact]
    public void AnActiveCompiledPluginWithNoMissingReference_IsAnsweredWithNoProblems()
    {
        var plugin = new Plugin("Clean.esp", RefersTo: null);
        using var index = Reconciled(plugin);

        var answer = Assert.Single(Ready(index));

        Assert.Equal(Entry(plugin).Key, answer.Plugin);
        Assert.Empty(answer.Problems);
        Assert.Null(answer.Failure);
    }

    [Fact]
    public void AnActivePluginNoTreeBacks_IsNotAnswered_ForItHasNoSourceFile()
    {
        using var index = Reconciled(new Plugin("Binary.esp", CompiledPlugin: false));

        Assert.Empty(Ready(index));
    }

    [Fact]
    public void AMissingReferenceOfACompiledPluginThatIsNotActive_IsAProblemOnItsFile()
    {
        var dormant = new Plugin("Dormant.esp", Enabled: false);
        using var index = Reconciled(dormant);

        var answer = Assert.Single(Ready(index));

        Assert.Equal(Entry(dormant).Key, answer.Plugin);
        var problem = Assert.Single(answer.Problems);
        Assert.Equal(
            (Absent, Path.Combine(PluginSourceRoot.For(dormant.Name), "Npcs", "Referrer - 000800_Dormant.esp.json")),
            (problem.TargetFormKey, problem.SourceRelativePath));
    }

    [Fact]
    public void AReferenceOfAPluginThatIsNotActive_ToARecordItsOwnHolds_OrAnActivePluginHolds_IsNoProblem()
    {
        var active = new Plugin("Active.esp", RefersTo: null);
        var ownRecord = new Plugin("OwnRecord.esp", Enabled: false, RefersTo: "000801:OwnRecord.esp");
        var activeRecord = new Plugin("ActiveRecord.esp", Enabled: false, RefersTo: "000801:Active.esp");
        using var index = Reconciled(active, ownRecord, activeRecord);

        var answers = Ready(index);

        Assert.Equal(
            [(Entry(active).Key, 0), (Entry(activeRecord).Key, 0), (Entry(ownRecord).Key, 0)],
            answers.Select(answer => (answer.Plugin, answer.Problems.Count)).OrderBy(answer => answer.Plugin.Name, StringComparer.Ordinal));
    }

    [Fact]
    public void AReferenceOfAPluginThatIsNotActive_ToARecordOnlyAnotherInactivePluginHolds_IsAProblem()
    {
        var holder = new Plugin("Holder.esp", RefersTo: null, Enabled: false);
        var referrer = new Plugin("Referrer.esp", Enabled: false, RefersTo: "000801:Holder.esp");
        using var index = Reconciled(holder, referrer);

        var answer = Assert.Single(Ready(index), p => p.Plugin == Entry(referrer).Key);

        Assert.Equal("000801:Holder.esp", Assert.Single(answer.Problems).TargetFormKey);
    }
}

public sealed class ProblemsOutOfMemoryTests : OneNpcPlugin
{
    [Fact]
    public void AReadDuckDbRunsOutOfMemoryFor_IsRefusedSayingSo()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);
        IndexFiles.Checkpointed(_fixture.InstanceRoot);
        IndexFiles.Execute(_fixture.InstanceRoot, "SET GLOBAL memory_limit = '1MB'");

        var refused = index.Queries.GetProblems().Refused();

        Assert.Equal(IndexRefusal.OutOfMemory, refused.Refusal);
        Assert.Matches(@"\AmEdit's record index ran out of memory for this read: Out of Memory Error: [^\n]*\z", refused.Message);
    }
}

public sealed class SourceContentProblemTests : IDisposable
{
    private readonly ContainerMod _fixture = new();

    public void Dispose() => _fixture.Dispose();

    private string NpcFile => _fixture.SourceFileContaining(ContainerMod.NpcEditorId);

    private string Relative(string path) => Path.GetRelativePath(_fixture.Entry.ModFolderOf(), path);

    [Fact]
    public void ASavedFileWithAnUnknownField_IsAProblemOnItsFile_AndThePluginStaysItsSource()
    {
        var file = NpcFile;
        File.WriteAllText(file, File.ReadAllText(file).Replace("\"FormKey\"", "\"NoSuchField\": 1,\n  \"FormKey\"", StringComparison.Ordinal));

        using var index = Indexes.Reconciled(_fixture.DataFolder, [_fixture.Entry]);

        var problem = Assert.Single(index.SourceProblems());
        Assert.Equal((Relative(file), _fixture.Npc.ToString()), (problem.SourceRelativePath, problem.FormKey));
        Assert.Contains("NoSuchField", problem.Message, StringComparison.Ordinal);
        Assert.True(index.ReadFromItsPluginSource(_fixture.Plugin));
    }

    [Theory]
    [InlineData("Renamed.json")]
    [InlineData("../Globals/{0}")]
    public void AFileMisplacedOutsideModbench_IsAProblemOnItsNewPath_AtTheNextCheck_AndPutBackClearsIt(string movedTo)
    {
        using var index = Indexes.Reconciled(_fixture.DataFolder, [_fixture.Entry]);
        var file = NpcFile;
        var moved = Path.GetFullPath(Path.Combine(
            Path.GetDirectoryName(file).Require(), string.Format(CultureInfo.InvariantCulture, movedTo, Path.GetFileName(file))));
        _ = Directory.CreateDirectory(Path.GetDirectoryName(moved).Require());

        File.Move(file, moved);
        index.NextCheckUntil(() => index.SourceProblems().Count > 0, "the problem on the new path");

        Assert.Equal(Relative(moved), Assert.Single(index.SourceProblems()).SourceRelativePath);

        File.Move(moved, file);
        index.NextCheckUntil(() => index.SourceProblems().Count == 0, "the problem cleared");
    }
}

public sealed class BrokenGroupDocumentProblemsTests : ContainerModAndAnOverride
{
    [Fact]
    public void AChangeSignalledNamingAGroupDocumentBrokenByHand_ShowsItsRefusal()
    {
        var block = Directory.GetDirectories(Path.Combine(Container.ModFolderOf(), PluginSourceRoot.For(ContainerMod.PluginName), "Cells")).First();
        var group = Path.Combine(block, "GroupRecordData.json");
        File.WriteAllText(group, "{\"BlockNumber\": \"text\"}");

        _index.SignalChange([new PluginChange(Container.Key, [group])]);
        Waits.Reached(() => !_index.Status.Validating, "the signal's read");

        Assert.Contains(
            Path.GetRelativePath(Container.ModFolderOf(), group),
            _index.Queries.GetProblems().Value().Single(problems => PluginAddress.Comparer.Equals(problems.Plugin, Container.Key)).Problems.Select(problem => problem.SourceRelativePath));
    }
}
