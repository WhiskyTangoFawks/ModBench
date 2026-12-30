using System.Buffers.Binary;
using System.IO.Compression;
using System.Text.Json.Nodes;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Installs;
using static MEditService.TestSupport.RawPlugin;

namespace MEditService.PluginAdapter.Tests;

public sealed class PluginRepairTests
{
    private const GameRelease Release = GameRelease.Fallout4;

    public static TheoryData<MalformationFixture> Fixtures() => [.. MalformationFixtures.All];

    public static TheoryData<MalformationFixture> RepairedFixtures() => [.. MalformationFixtures.All.Where(f => f.Repaired != null)];

    [Fact]
    public void EveryMalformation_HasAFixture()
    {
        var malformations = typeof(IPluginAdapter).Assembly.GetTypes()
            .Where(type => type.IsClass && type.GetInterfaces().Any(i => i.Name == "IMalformation"))
            .Select(type => type.Name);

        Assert.Equal(malformations.Order(), MalformationFixtures.All.Select(f => f.Malformation).Distinct().Order());
    }

    [Theory]
    [MemberData(nameof(Fixtures))]
    public void RepairsOf_AMalformedRecord_NamesItsDiagnosisAndTheChangeThatRepairsIt_OrNoChangeWhereNoRepairAnswers(MalformationFixture fixture)
    {
        using var folder = new ScratchDirectory("repair-preview");
        var preview = Assert.Single(TestAdapters.Mutagen().RepairsOf(Write(folder, fixture.Malformed), Release).Answered());

        Assert.Equal(fixture.Diagnosis, preview.Diagnosis.Describe());
        Assert.Equal(fixture.Change, preview.Change?.Description);
    }

    [Theory]
    [MemberData(nameof(RepairedFixtures))]
    public void WriteRepaired_AMalformedRecord_WritesThePluginMutagenWroteBeforeTheRecordWasMalformed(MalformationFixture fixture)
    {
        using var folder = new ScratchDirectory("repair-write");
        var malformed = Write(folder, fixture.Malformed);

        using var destination = ScratchPlugin.For("repaired.esp");
        var repaired = RepairEverything(malformed, destination).Answered();

        Assert.Equal(fixture.Repaired, File.ReadAllBytes(repaired.Path));
    }

    [Fact]
    public void WriteRepaired_ACompressedRecordWithTwoEqualShortSubrecords_PreviewsOneDiagnosisThatPadsBoth_AndRecompressesTheRecord()
    {
        using var folder = new ScratchDirectory("repair-compressed");
        var malformed = Write(folder, TwoRegions(DeflatedRecord("REGN", 0x00000800, CompressionLevel.Optimal,
            EditorId("Harbor"), Subrecord("RDAT", new byte[6]), Subrecord("RDAT", new byte[6]))));

        using var destination = ScratchPlugin.For("repaired.esp");
        var repaired = RepairEverything(malformed, destination).Answered();

        Assert.Equal("pads RDAT from 6 to 8 bytes with zeros; pads RDAT from 6 to 8 bytes with zeros", Assert.Single(repaired.Repairs).Change.Description);
        Assert.Equal(TwoRegions(DeflatedRecord("REGN", 0x00000800, CompressionLevel.Optimal,
            EditorId("Harbor"), Subrecord("RDAT", new byte[8]), Subrecord("RDAT", new byte[8]))).Bytes, File.ReadAllBytes(repaired.Path));
    }

    [Fact]
    public void ADiagnosisNoRepairAnswers_IsRefusedInWordsNamingIt()
    {
        using var folder = new ScratchDirectory("repair-unanswered-one");

        using var destination = ScratchPlugin.For("repaired.esp");
        var refused = RepairEverything(Write(folder, MisshapedPerkPlugin.Plugin), destination).Failure();

        Assert.Equal($"no repair answers {MisshapedPerkPlugin.Anchor} — entry-point-parameter-shape: "
            + "entry point 1 (function 14, Multiply 1 + Actor Value Mult) has EPFT 2; vanilla writes EPFT 8", refused.Reason);
    }

    [Fact]
    public void WriteRepaired_APluginWithDiagnosesNoRepairAnswers_IsRefusedNamingEach()
    {
        using var folder = new ScratchDirectory("repair-unanswered");
        var malformed = Write(folder, MalformationFixtures.ShortRegionBesideTwoUnansweredPerks);
        using var destination = ScratchPlugin.For("repaired.esp");

        var refused = RepairEverything(malformed, destination).Failure();

        Assert.Contains("HarborPerkOne", refused.Reason, StringComparison.Ordinal);
        Assert.Contains("HarborPerkTwo", refused.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void VerifyRepaired_ThePluginItsRepairWrote_AnswersIt()
    {
        using var folder = new ScratchDirectory("repair-verified");
        using var destination = ScratchPlugin.For("repaired.esp");
        var written = RepairEverything(Diagnosed(folder, ShortRegion), destination).Answered();

        Assert.Same(written, TestAdapters.Mutagen().VerifyRepaired(written, Release).Answered());
    }

    public static TheoryData<byte[], string> UnplannedRepairs() => new()
    {
        { Plugin(Tes4(), Group("REGN", PaddedRegion)), "the repaired plugin holds 2 records where the plugin holds 3" },
        { TwoRegions(PaddedRegion, CleanRegion([1, 0, 0, 0, 0, 0, 0, 0])).Bytes, "the repaired plugin's REGN 00000801 is not the one its repair planned" },
        { TwoRegions(ShortRegion).Bytes, "the repaired plugin's REGN 00000800 is not the one its repair planned" },
    };

    [Theory]
    [MemberData(nameof(UnplannedRepairs))]
    public void VerifyRepaired_APluginMissingARecordOrChangedOtherThanPlanned_IsRefusedNamingWhereItParts(byte[] repairedBytes, string reason)
    {
        using var folder = new ScratchDirectory("repair-unverified");
        using var destination = ScratchPlugin.For("repaired.esp");
        var written = RepairEverything(Diagnosed(folder, ShortRegion), destination).Answered();
        File.WriteAllBytes(written.Path, repairedBytes);

        Assert.Equal(reason, TestAdapters.Mutagen().VerifyRepaired(written, Release).Failure().Reason);
    }

    [Theory]
    [MemberData(nameof(RepairedFixtures))]
    public async Task BaselineOf_TheRepairedSource_EachMalformedRecordAPlaceholderNamingItsDiagnosis_AllElseAsItIs(MalformationFixture fixture)
    {
        var placeholder = Assert.Single(await PlaceholdersInTheOneChangedFileAsync(fixture.Malformed));

        Assert.Equal(["FormKey", "Malformed"], placeholder.Members);
        Assert.Equal([fixture.Diagnosis], placeholder.Diagnoses);
    }

    [Fact]
    public async Task BaselineOf_TwoMalformedChildrenOfOneContainer_IsAPlaceholderForEach()
    {
        var placeholders = await PlaceholdersInTheOneChangedFileAsync(MalformationFixtures.TwoMiscountedReferencesInOneCell);

        Assert.Collection(placeholders.Select(placeholder => Assert.Single(placeholder.Diagnoses)),
            one => Assert.Contains("HarborWorkshopRefOne", one, StringComparison.Ordinal),
            two => Assert.Contains("HarborWorkshopRefTwo", two, StringComparison.Ordinal));
    }

    private sealed record Placeholder(IReadOnlyList<string> Members, string? Record, IReadOnlyList<string?> Diagnoses)
    {
        internal static Placeholder Of(JsonObject held) => new(
            [.. held.Select(member => member.Key)],
            held["FormKey"]?.GetValue<string>(),
            held["Malformed"] is JsonArray diagnoses ? [.. diagnoses.Select(diagnosis => diagnosis?.GetValue<string>())] : []);
    }

    private static async Task<List<Placeholder>> PlaceholdersInTheOneChangedFileAsync(GeneratedPlugin plugin)
    {
        using var folder = new ScratchDirectory("repair-baseline");
        var adapter = TestAdapters.Mutagen();
        var malformed = Write(folder, plugin);
        using var destination = ScratchPlugin.For(plugin.FileName);
        var written = adapter.WriteRepaired(malformed, destination, Release).Answered();
        var loadOrder = EmptyLoadOrder.Of(Release);
        var repaired = (await adapter.ReadSourceOfAsync(Registered(written.Path), loadOrder)).Answered().Files;

        var baseline = adapter.BaselineOf(Registered(malformed), written, repaired, loadOrder).Answered();

        Assert.Equal(repaired.Select(f => f.RelativePath), baseline.Select(f => f.RelativePath));
        var (changed, asRepaired) = Assert.Single(baseline.Zip(repaired), pair => !pair.First.Content.AsSpan().SequenceEqual(pair.Second.Content));
        var placeholders = Objects(Parsed(changed.Content)).Where(IsPlaceholder).Select(Placeholder.Of).ToList();
        var formKeys = placeholders.Select(placeholder => placeholder.Record).ToHashSet();
        Assert.True(JsonNode.DeepEquals(
            Masked(Parsed(changed.Content), IsPlaceholder),
            Masked(Parsed(asRepaired.Content), held => held["FormKey"] is JsonValue key && formKeys.Contains(key.GetValue<string>()))),
            "the baseline changes more than the malformed records");
        return placeholders;
    }

    private static bool IsPlaceholder(JsonObject held) => held.ContainsKey("Malformed");

    private static JsonNode Parsed(byte[] document) => JsonNode.Parse(document) ?? throw new InvalidOperationException("Expected a JSON document.");

    private static JsonNode Masked(JsonNode node, Func<JsonObject, bool> isRecord) => node switch
    {
        JsonObject held when isRecord(held) => JsonValue.Create(0),
        JsonObject held => new JsonObject(held.Select(member => KeyValuePair.Create(member.Key, member.Value is { } value ? Masked(value, isRecord) : null))),
        JsonArray items => new JsonArray([.. items.Select(item => item is { } value ? Masked(value, isRecord) : null)]),
        _ => node.DeepClone(),
    };

    private static IEnumerable<JsonObject> Objects(JsonNode node) => node switch
    {
        JsonObject held => [held, .. held.Select(member => member.Value).OfType<JsonNode>().SelectMany(Objects)],
        JsonArray items => items.OfType<JsonNode>().SelectMany(Objects),
        _ => [],
    };

    private static RegisteredPlugin Registered(string path)
    {
        var folder = Path.GetDirectoryName(path) ?? throw new ArgumentException("No folder.", nameof(path));
        return new RegisteredPlugin(Path.GetFileName(path), "FixtureMod", path, new PluginProvider.FromMod("FixtureMod", folder, null), Line: null, PluginStrings.None);
    }

    private static byte[] ShortRegion => Record("REGN", 0x00000800, EditorId("Harbor"), Subrecord("RDAT", new byte[6]));

    private static byte[] PaddedRegion => Record("REGN", 0x00000800, EditorId("Harbor"), Subrecord("RDAT", new byte[8]));

    private static byte[] CleanRegion(byte[] rdat) => Record("REGN", 0x00000801, EditorId("Clean"), Subrecord("RDAT", rdat));

    private static GeneratedPlugin TwoRegions(byte[] first, byte[]? second = null) =>
        new("Regions.esp", Plugin(Tes4(), Group("REGN", first, second ?? CleanRegion(new byte[8]))));

    private static string Diagnosed(ScratchDirectory folder, byte[] region) => Write(folder, TwoRegions(region));

    private static RepositoriesLib.Answer<Repair.RepairedPlugin, PluginFailure> RepairEverything(string malformed, ScratchPlugin destination) =>
        TestAdapters.Mutagen().WriteRepaired(malformed, destination, Release);

    private static string Write(ScratchDirectory folder, GeneratedPlugin plugin)
    {
        plugin.WriteInto(folder.Path);
        return Path.Combine(folder.Path, plugin.FileName);
    }
}

public sealed class MalformedRecordDiagnosisTests
{
    [Theory]
    [InlineData(GameRelease.Fallout4, 8, false)]
    [InlineData(GameRelease.Fallout4, 2, true)]
    [InlineData(GameRelease.SkyrimSE, 2, false)]
    [InlineData(GameRelease.SkyrimSE, 8, true)]
    public void EntryPointShape_IsTheGamesOwnVanillaShape_Function14TakesAnActorValueFormInFallout4AndAnIndexInSkyrim(
        GameRelease release, byte epft, bool diagnosed)
    {
        var record = Record("PERK", 0x000A725C,
            Subrecord("PRKE", [2, 0, 0]),
            Subrecord("DATA", [0, 14, 0]),
            Subrecord("EPFT", [epft]),
            Subrecord("EPFD", new byte[8]),
            Subrecord("PRKF", []));

        Assert.Equal(diagnosed, Scan(record, release).Count == 1);
    }

    [Fact]
    public void FixedSize_ASkyrimRegionsShortRdat_IsDiagnosed()
    {
        var record = Record("REGN", 0x00000001, Subrecord("EDID", "ShortRegion\0"u8.ToArray()), Subrecord("RDAT", new byte[6]));

        var d = Assert.Single(Scan(record, GameRelease.SkyrimSE));
        Assert.Equal("fixed-size-subrecord-short", d.DefectClass);
        Assert.Equal("RDAT is 6 bytes; a REGN RDAT is always 8", d.Message);
    }

    private static List<PluginDiagnosis> Scan(byte[] bytes, GameRelease release = GameRelease.Fallout4)
    {
        using var folder = new ScratchDirectory("malformed-scan");
        var path = Path.Combine(folder.Path, "scanned.esp");
        File.WriteAllBytes(path, bytes);
        return [.. TestAdapters.Mutagen().ClaimOf(path, release).Answered().Malformations.Answered().Select(found => found.Diagnosis)];
    }

    [Fact, Kind(Kinds.Tool)]
    public void ACompressedRecordDeclaringALengthItsBytesCannotInflateTo_IsSkippedWithoutAllocatingThatLength()
    {
        const int HalfAGigabyte = 0x20000000;
        var region = DeflatedRecord("REGN", 0x00000001, CompressionLevel.Optimal, Subrecord("RDAT", new byte[6]));
        BinaryPrimitives.WriteInt32LittleEndian(region.AsSpan(24), HalfAGigabyte);
        var allocatedBefore = GC.GetAllocatedBytesForCurrentThread();

        Assert.Empty(Scan(region));
        Assert.InRange(GC.GetAllocatedBytesForCurrentThread() - allocatedBefore, 0, HalfAGigabyte / 8);
    }

    [Fact]
    public void FixedCount_ASkyrimRaceWithThirtyOneNames_IsDiagnosed()
    {
        var names = Enumerable.Range(0, 31).Select(_ => Subrecord("NAME", "Slot\0"u8.ToArray())).ToArray();
        var record = Record("RACE", 0x00000002, [Subrecord("EDID", "ShortRace\0"u8.ToArray()), .. names]);

        var d = Assert.Single(Scan(record, GameRelease.SkyrimSE));
        Assert.Equal("fixed-count-list-wrong-count", d.DefectClass);
        Assert.Equal("RACE 00000002 (ShortRace)", d.Anchor);
        Assert.Equal("repairable (lossless)", d.Tail);
        Assert.Equal("NAME appears 31 times; the Creation Kit always writes 32", d.Message);
    }

    [Fact]
    public void FixedCount_ARaceWithThirtyThreeNames_IsDiagnosedWithNoRepair_SinceNoByteSaysWhichNameAnotherToolAdded()
    {
        var names = Enumerable.Range(0, 33).Select(_ => Subrecord("NAME", "Slot\0"u8.ToArray())).ToArray();
        var record = Record("RACE", 0x00000002, [Subrecord("EDID", "LongRace\0"u8.ToArray()), .. names]);

        var d = Assert.Single(Scan(record));
        Assert.Equal("NAME appears 33 times; the Creation Kit always writes 32", d.Message);
        Assert.Null(d.Tail);
    }

    [Fact]
    public void CkOrder_TwoCombinationsEndingInADanglingObtfAndFull_IsDiagnosedWithNoRepair_SinceTheDanglingPairCouldBeEitherCombinations()
    {
        var record = Record("WEAP", 0x00000006,
            Subrecord("OBTE", U32(2)),
            Subrecord("OBTS", new byte[8]), Subrecord("OBTF", []), Subrecord("FULL", "A\0"u8.ToArray()),
            Subrecord("OBTS", new byte[8]), Subrecord("OBTF", []), Subrecord("FULL", "B\0"u8.ToArray()),
            Subrecord("STOP", []));

        var d = Assert.Single(Scan(record));
        Assert.Equal("subrecord-out-of-ck-order", d.DefectClass);
        Assert.Null(d.Tail);
    }

    public static TheoryData<GameRelease, string, byte[]> CleanShapes => new()
    {
        {
            GameRelease.Fallout4,
            "a vanilla-shaped entry point function 14",
            Record("PERK", 0x00000009,
                Subrecord("EDID", "CleanPerk\0"u8.ToArray()), Subrecord("PRKE", [2, 0, 0]), Subrecord("DATA", [0, 14, 0]),
                Subrecord("EPFT", [8]), Subrecord("EPFD", new byte[8]), Subrecord("PRKF", []))
        },
        {
            GameRelease.Fallout4,
            "an entry point function the shipped game never exercises, so no canonical shape is provable and the table makes no claim",
            Record("PERK", 0x0000000A,
                Subrecord("PRKE", [2, 0, 0]), Subrecord("DATA", [0, 4, 0]), Subrecord("EPFT", [1]), Subrecord("EPFD", new byte[4]), Subrecord("PRKF", []))
        },
        {
            GameRelease.Fallout4,
            "a fixed-size subrecord of its exact length",
            Record("REGN", 0x00000001, Subrecord("EDID", "CleanRegion\0"u8.ToArray()), Subrecord("RDAT", new byte[8]))
        },
        {
            GameRelease.Fallout4,
            "a race with all thirty-two names",
            Record("RACE", 0x00000003, [Subrecord("EDID", "CleanRace\0"u8.ToArray()), .. Enumerable.Repeat(Subrecord("NAME", "Slot\0"u8.ToArray()), 32)])
        },
        {
            GameRelease.Fallout4,
            "a counter below the entries after it, each of which Mutagen reads",
            Record("REFR", 0x00000005, Subrecord("XWPG", U32(1)), Subrecord("XWPN", new byte[12]), Subrecord("XWPN", new byte[12]))
        },
        {
            GameRelease.Fallout4,
            "a counter and the entries it counts agreeing",
            Record("REFR", 0x00000004, Subrecord("XWPG", U32(2)), Subrecord("XWPN", new byte[12]), Subrecord("XWPN", new byte[12]))
        },
        { GameRelease.Fallout4, "an Add Activate Choice entry point with no EPF3", Record("PERK", 0x0000000B, ActivateChoiceWithoutEpf3) },
        { GameRelease.SkyrimSE, "an Add Activate Choice entry point with no EPF3", Record("PERK", 0x0000000B, ActivateChoiceWithoutEpf3) },
        {
            GameRelease.Starfield,
            "an Add Activate Choice entry point with no EPF3",
            Record("PERK", 0x0000000B, [Subrecord("PRRK", []), .. ActivateChoiceWithoutEpf3, Subrecord("PRRF", [])])
        },
        {
            GameRelease.Fallout4,
            "a leading bare OBTS before closed combinations, the vanilla Gauss rifle's shape, proven canonical by the vanilla scan",
            Record("WEAP", 0x00000007,
                Subrecord("OBTE", U32(2)), Subrecord("OBTS", new byte[8]),
                Subrecord("OBTF", []), Subrecord("FULL", "A\0"u8.ToArray()), Subrecord("OBTS", new byte[8]), Subrecord("STOP", []))
        },
        { GameRelease.Fallout4, "a record of a type no table names", Record("MISC", 0x00000008, Subrecord("EDID", "Junk\0"u8.ToArray()), Subrecord("DATA", new byte[8])) },
    };

    private static byte[][] ActivateChoiceWithoutEpf3 =>
    [
        Subrecord("PRKE", [2, 0, 0]), Subrecord("DATA", [0, 9, 0]), Subrecord("EPFT", [4]), Subrecord("EPF2", "Call\0"u8.ToArray()),
        Subrecord("EPFD", new byte[4]), Subrecord("PRKF", []),
    ];

    [Theory]
    [MemberData(nameof(CleanShapes))]
    public void ACleanShape_ReportsNothing(GameRelease release, string _, byte[] record)
    {
        Assert.Empty(Scan(record, release));
    }
}

[Kind(Kinds.Tool)]
public sealed class VanillaMalformedScanProofTests
{
    public static TheoryData<GameRelease, string> InstalledVanillaPlugins()
    {
        var rows = new TheoryData<GameRelease, string>();
        foreach (var release in new[] { GameRelease.Fallout4, GameRelease.SkyrimSE, GameRelease.Starfield })
        {
            if (!new GameLocator().TryGetDataDirectory(release, out var dataDir)) continue;
            foreach (var path in Directory.EnumerateFiles(dataDir.Path).Where(p => Path.GetExtension(p) is ".esm" or ".esp" or ".esl"))
                rows.Add(release, Path.GetFileName(path));
        }
        return rows;
    }

    [Theory]
    [MemberData(nameof(InstalledVanillaPlugins))]
    public void AVanillaPlugin_TripsNoDetector_ElseTheTableRowIsWrongNotTheGame(GameRelease release, string fileName)
    {
        Assert.True(new GameLocator().TryGetDataDirectory(release, out var dataDir));

        var diagnoses = TestAdapters.Mutagen().ClaimOf(Path.Combine(dataDir.Path, fileName), release).Answered().Malformations.Answered();

        Assert.Empty(diagnoses.Select(found => found.Diagnosis.Describe()));
    }
}
