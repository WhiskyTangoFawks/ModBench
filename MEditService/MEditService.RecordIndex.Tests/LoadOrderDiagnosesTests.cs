using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Tests;

public sealed class LoadOrderDiagnosesTests : IDisposable
{
    private const string Malformed = ShortRdatRegionPlugin.FileName;

    private readonly ScratchDirectory _instance = new("medit-malformed-query-");

    public void Dispose() => _instance.Dispose();

    private string DataFolder => Directory.CreateDirectory(Path.Combine(_instance, "Data")).FullName;

    private LoadOrderEntry Plugin(
        string name, string origin = "SomeMod", int? line = 0, bool enabled = true, bool winning = true,
        bool malformed = true)
    {
        var path = Path.Combine(Directory.CreateDirectory(Path.Combine(_instance, "mods", origin)).FullName, name);
        if (malformed) File.WriteAllBytes(path, ShortRdatRegionPlugin.Plugin.Bytes);
        else new Fallout4Mod(ModKey.FromFileName(name), Fallout4Release.Fallout4).WriteToBinary(path);
        return new LoadOrderEntry(name, path, origin, line, enabled, winning);
    }

    private LoadOrderEntry Clean(string name) => Plugin(name, malformed: false);

    private PluginDiagnosisReport[] Diagnose(params LoadOrderEntry[] plugins)
    {
        using var index = Indexes.Reconciled(DataFolder, plugins);
        return [.. index.Queries.GetLoadOrderDiagnoses().Value()];
    }

    [Fact]
    public void AMalformedHeldPlugin_IsReportedWithTheRefusalWording()
    {
        var report = Assert.Single(Diagnose(Plugin(Malformed)));

        Assert.Equal(Malformed, report.Plugin);
        Assert.Equal("SomeMod", report.Origin);
        Assert.Equal(
            $"{ShortRdatRegionPlugin.Anchor} — fixed-size-subrecord-short, repairable (lossless): "
            + "RDAT is 6 bytes; a REGN RDAT is always 8",
            report.Text);
    }

    [Fact]
    public void EachDiagnosis_SaysWhetherARepairAnswersIt()
    {
        var plugin = Plugin(Malformed);
        File.WriteAllBytes(plugin.Path, MalformationFixtures.ShortRegionBesideTwoUnansweredPerks.Bytes);

        Assert.Equal(
            [("PERK", false), ("PERK", false), ("REGN", true)],
            Diagnose(plugin).Select(report => (report.Text[..4], report.Repairable)).Order());
    }

    [Fact]
    public void APluginLoadedWithNoLine_IsNeverReported_ForThoseAreTheProofSetTheTablesWereBuiltFrom()
    {
        var loadedWithNoLine = Plugin(Malformed, origin: "CleanedMasters") with { LoadedWithNoLine = true };

        Assert.Empty(Diagnose(loadedWithNoLine));
    }

    [Fact]
    public void APluginLoadedWithNoLine_IsMatchedIgnoringCase_ForACaseSensitiveFilesystemCanHoldASecondFileDifferingOnlyInCase()
    {
        var master = Plugin(Malformed, origin: "CleanedMasters") with { LoadedWithNoLine = true };
        var upper = master with { Name = Malformed.ToUpperInvariant(), LoadedWithNoLine = false, Enabled = false };

        using var index = Indexes.Reconciled(DataFolder, [upper, master]);

        Assert.Empty(index.Queries.GetLoadOrderDiagnoses().Value());
        Assert.Equal([Malformed.ToUpperInvariant(), Malformed], index.Status.Failures.Select(f => f.Name).Order(StringComparer.Ordinal));
    }

    [Fact]
    public void AUserPluginInTheGameFolder_IsReported_ForWhereTheFileSitsDecidesNothing()
    {
        var placed = Plugin(Malformed, origin: PluginOrigin.DataDirectory);

        Assert.Equal(PluginOrigin.DataDirectory, Assert.Single(Diagnose(placed)).Origin);
    }

    [Theory]
    [InlineData(null, true)]
    [InlineData(0, false)]
    public void APluginThatIsNotActive_IsReported_ForMalformedMeansBytesDepartingFromWhatTheCreationKitWritesActiveOrNot(int? line, bool enabled)
    {
        var inactive = Plugin(Malformed, line: line, enabled: enabled);

        Assert.Equal("SomeMod", Assert.Single(Diagnose(inactive)).Origin);
    }

    [Fact]
    public void ACleanPlugin_IsNotReported()
    {
        Assert.Empty(Diagnose(Clean("Clean.esp")));
    }

    [Fact]
    public void APluginTheLoadOrderNoLongerHolds_IsNotReported()
    {
        var held = Clean("Held.esp");
        var gone = Plugin(Malformed, origin: "RemovedMod");
        var holder = new LoadOrderHolder();
        using var index = Indexes.Open(holder);
        index.Reconcile(holder, DataFolder, [held, gone], GameRelease.Fallout4);
        Assert.Single(index.Queries.GetLoadOrderDiagnoses().Value());

        index.Reconcile(holder, DataFolder, [held], GameRelease.Fallout4);

        Assert.Empty(index.Queries.GetLoadOrderDiagnoses().Value());
    }

    [Fact]
    public void TwoPluginsOfOneName_ReportAgainstTheirOwnOrigins_ForAFilenameIsNotAnIdentity()
    {
        var winner = Plugin(Malformed, origin: "WinningMod", malformed: false);
        var overridden = Plugin(Malformed, origin: "LosingMod", winning: false);

        Assert.Equal("LosingMod", Assert.Single(Diagnose(winner, overridden)).Origin);
    }

    [Fact]
    public void TheDiagnoses_AreOrderedByTheLoadOrder_InactiveAfterEveryActiveOne_ThenByTheRecordOrderTheBinaryProvedThem()
    {
        var disabled = Plugin("Disabled.esp", origin: "DisabledMod", line: 0, enabled: false);
        var second = Plugin("Second.esp", origin: "SecondMod", line: 2);
        var first = Plugin("First.esp", origin: "FirstMod", line: 1, malformed: false);
        var mod = new Fallout4Mod(ModKey.FromFileName(first.Name), Fallout4Release.Fallout4);
        MisshapedPerks.Add(mod, "FirstPerk");
        MisshapedPerks.Add(mod, "SecondPerk");
        mod.WriteToBinary(first.Path);
        MisshapedPerks.Misshape(first.Path);

        var reports = Diagnose(disabled, second, first);

        Assert.Equal(
            [("First.esp", "PERK 00000800 (FirstPerk)"), ("First.esp", "PERK 00000801 (SecondPerk)"),
             ("Second.esp", ShortRdatRegionPlugin.Anchor), ("Disabled.esp", ShortRdatRegionPlugin.Anchor)],
            reports.Select(r => (r.Plugin, r.Text[..r.Text.IndexOf(" — ", StringComparison.Ordinal)])));
    }
}

public sealed class PluginDiagnosisRowTests : IDisposable
{
    private const string MalformedFixture = ShortRdatRegionPlugin.FileName;
    private const string Origin = "ShortRdatMod";

    private readonly ScratchDirectory _dataFolder = new("medit-diagnosis-data-");
    private readonly ScratchDirectory _instanceRoot = new("medit-diagnosis-instance-");
    private readonly string _pluginPath;

    public PluginDiagnosisRowTests()
    {
        var modFolder = Directory.CreateDirectory(Path.Combine(_instanceRoot, "mods", Origin)).FullName;
        _pluginPath = Path.Combine(modFolder, MalformedFixture);
        ShortRdatRegionPlugin.Plugin.WriteInto(modFolder);
    }

    public void Dispose()
    {
        _dataFolder.Dispose();
        _instanceRoot.Dispose();
    }

    private LoadOrderEntry Entry => new(MalformedFixture, _pluginPath, Origin, 0, Enabled: true, Winning: true);

    private OpenedIndex Reconciled(LoadOrderHolder holder, GatedPluginAdapter? opens = null)
    {
        var index = Indexes.Open(holder, opens);
        index.Reconcile(holder, _dataFolder, [Entry], GameRelease.Fallout4, _instanceRoot);
        return index;
    }

    private void RepairOnDiskAsAnotherToolWouldWithTheSameNameAndCleanBytes()
    {
        var clean = new Fallout4Mod(ModKey.FromFileName(MalformedFixture), Fallout4Release.Fallout4);
        clean.Npcs.AddNew("RepairedNpc");
        clean.WriteToBinary(_pluginPath);
    }

    [Fact]
    public void ARepairedBinary_ReDerived_HasNoDiagnosisRow()
    {
        using var index = Reconciled(new LoadOrderHolder());
        Assert.Single(index.Queries.GetLoadOrderDiagnoses().Value());

        RepairOnDiskAsAnotherToolWouldWithTheSameNameAndCleanBytes();
        index.NextCheck();

        Assert.Empty(index.Queries.GetLoadOrderDiagnoses().Value());
    }

    [Fact]
    public void ADiagnosisRow_PersistsAcrossLaunches()
    {
        using (Reconciled(new LoadOrderHolder())) { }

        using var opens = new GatedPluginAdapter();
        using var warm = Reconciled(new LoadOrderHolder(), opens);

        Assert.Equal(0, opens.OpenedTotal);
        Assert.Single(warm.Queries.GetLoadOrderDiagnoses().Value());
    }
}
