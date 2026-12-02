using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.RecordIndex.Tests;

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

public sealed partial class ValidateByStampsTests
{
    [Theory]
    [InlineData("RenamedByHand.json", "{0}")]
    [InlineData("Backup/copy.json", "Backup/copy.json")]
    public void ACopyOfADocument_IsDiagnosedNamingBothUntilOneOfTheTwoIsDeleted_AndTheRecordSurvives(string copiedTo, string deleted)
    {
        var document = NpcFile;
        Directory.CreateDirectory(AnotherTool.Beside(document, "Backup"));
        var partnerRenamed = _partner.RenamedByHand(_index);
        _index.NextCheckUntil(() => _notifications.Notifications.Any(n => partnerRenamed(n)), "the partner's change");
        var copy = AnotherTool.Beside(document, copiedTo);
        File.Copy(document, copy);

        ValidateUntilSourceUnreadable();

        var problems = _index.Queries.GetProblems().Value().Single(p => PluginAddress.Comparer.Equals(p.Plugin, _mod.Key));
        Assert.Equivalent(
            new[] { Path.GetRelativePath(_mod.ModFolderOf(), document), Path.GetRelativePath(_mod.ModFolderOf(), copy) },
            problems.Problems.Select(p => p.SourceRelativePath),
            strict: true);

        File.Delete(AnotherTool.Beside(document, deleted));
        _index.NextCheckUntil(() => !_index.ReadFromItsPluginFileForItsUnreadableSource(_mod.Key), "the plugin read from its source again");

        Assert.Equal("FixtureNpc", Npc.EditorId);
    }
}

public sealed partial class WriteNamingItsFilesTests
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
