using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Starfield;

namespace MEditService.Codec.Tests;

public sealed class PluginFlagsTests
{
    private const int BlueprintFlag = 0x800;

    [Theory]
    [InlineData(true, false, BlueprintFlag, "Ships.esp", true)]
    [InlineData(false, false, BlueprintFlag, "Ships.esm", true)]
    [InlineData(false, true, BlueprintFlag, "Ships.esl", true)]
    [InlineData(false, false, BlueprintFlag, "Ships.esl", false)]
    [InlineData(false, false, BlueprintFlag, "Ships.esp", false)]
    [InlineData(true, false, 0, "Ships.esm", false)]
    public void ABlueprintBit_CountsOnlyOnAMaster_FlaggedOrNamedEsm_OrNamedEslInAGameWithLightPlugins(
        bool masterFlagged, bool gameHasLightPlugins, int headerFlags, string fileName, bool expected)
    {
        var mod = new ModFlags(ModKey.FromFileName(fileName)) { IsMaster = masterFlagged, CanBeSmallMaster = gameHasLightPlugins };

        Assert.Equal(expected, PluginFlags.IsBlueprint(mod, fileName, headerFlags, BlueprintFlag));
    }
}

public sealed class FormIdLimitTests
{
    private static readonly ModKey Plugin = ModKey.FromFileName("Light.esl");
    private static readonly ModKey Master = ModKey.FromFileName("Master.esm");
    private static readonly FormIdLimit Light = new("light", 0x800, 0xFFF, ByFlag: true, ByExtension: false);

    private static Fallout4Mod Fallout4(string fileName, Fallout4ModHeader.HeaderFlag flags) =>
        new(ModKey.FromFileName(fileName), Fallout4Release.Fallout4) { ModHeader = { Flags = flags } };

    public static TheoryData<IModGetter, FormIdLimit?> Limits => new()
    {
        { Fallout4("NamedEsl.esl", 0), new FormIdLimit("light", 0x0, 0xFFF, ByFlag: false, ByExtension: true) },
        { Fallout4("Flagged.esp", Fallout4ModHeader.HeaderFlag.Small), new FormIdLimit("light", 0x0, 0xFFF, ByFlag: true, ByExtension: false) },
        {
            Fallout4("FlaggedAndNamedEsl.esl", Fallout4ModHeader.HeaderFlag.Small),
            new FormIdLimit("light", 0x0, 0xFFF, ByFlag: true, ByExtension: true)
        },
        { Fallout4("Neither.esp", 0), null },
        {
            new StarfieldMod(ModKey.FromFileName("Medium.esm"), StarfieldRelease.Starfield) { ModHeader = { Flags = StarfieldModHeader.HeaderFlag.Medium } },
            new FormIdLimit("medium", 0x0, 0xFFFF, ByFlag: true, ByExtension: false)
        },
    };

    [Theory]
    [MemberData(nameof(Limits))]
    public void APluginsLimit_IsSetByItsLightOrMediumFlag_OrByItsEslName(IModGetter mod, FormIdLimit? limit)
    {
        Assert.Equal(limit, PluginFlags.LimitOf(mod, mod.ModKey.FileName));
    }

    [Fact]
    public void OnlyTheNativeFormKeysOutsideTheRange_AreOutside()
    {
        FormKey[] keys =
        [
            new(Plugin, 0x800),
            new(Plugin, 0xFFF),
            new(Plugin, 0x7FF),
            new(Plugin, 0x1000),
            new(Master, 0x1),
        ];

        Assert.Equal([new FormKey(Plugin, 0x7FF), new FormKey(Plugin, 0x1000)], Light.Outside(Plugin, keys));
    }

    [Theory]
    [InlineData(
        "light", 0x0u, 0xFFFu, false, 1,
        "Light.esl is a light plugin but holds native FormID(s) outside the light range (0x0-0xFFF): 001000:Light.esl. " +
        "Clear the light flag, or change the records' FormIDs.")]
    [InlineData(
        "light", 0x0u, 0xFFFu, true, 1,
        "Light.esl is a light plugin but holds native FormID(s) outside the light range (0x0-0xFFF): 001000:Light.esl. " +
        "Clear the light flag, rename the plugin off .esl, or change the records' FormIDs.")]
    [InlineData(
        "medium", 0x0u, 0xFFFFu, false, 1,
        "Light.esl is a medium plugin but holds native FormID(s) outside the medium range (0x0-0xFFFF): 001000:Light.esl. " +
        "Clear the medium flag, or change the records' FormIDs.")]
    [InlineData(
        "light", 0x0u, 0xFFFu, false, 6,
        "Light.esl is a light plugin but holds native FormID(s) outside the light range (0x0-0xFFF): " +
        "001000:Light.esl, 001001:Light.esl, 001002:Light.esl, 001003:Light.esl and 2 more. " +
        "Clear the light flag, or change the records' FormIDs.")]
    public void CompilesRefusal_NamesTheFlagItsRangeTheFirstFourRecordsOutsideIt_AndEveryRemedy(
        string flag, uint min, uint max, bool byExtension, int outside, string refusal)
    {
        var limit = new FormIdLimit(flag, min, max, ByFlag: !byExtension, ByExtension: byExtension);
        FormKey[] keys = [.. Enumerable.Range(0, outside).Select(i => new FormKey(Plugin, (uint)(0x1000 + i)))];

        Assert.Equal(refusal, limit.Refusal(Plugin.FileName, keys));
    }
}

public sealed class CreatablePluginFlagsTests
{
    [Theory]
    [InlineData(GameRelease.Fallout4, ModType.Plugin, "|Master|Small|Master+Small")]
    [InlineData(GameRelease.Fallout4, ModType.Master, "Master|Master+Small")]
    [InlineData(GameRelease.Fallout4, ModType.Light, "Master+Small")]
    [InlineData(GameRelease.Fallout4VR, ModType.Plugin, "|Master")]
    [InlineData(GameRelease.Starfield, ModType.Plugin, "")]
    [InlineData(GameRelease.Starfield, ModType.Master, "Master|Master+Small|Master+Medium")]
    [InlineData(GameRelease.Starfield, ModType.Light, "Master+Small")]
    public void ANewFile_IsOfferedTheCombinationsXEditOffersItsExtensionInTheRelease(GameRelease release, ModType type, string expected)
    {
        var offered = CreatablePluginFlags.Of(release, type).Select(combination => string.Join('+', combination));

        Assert.Equal(expected, string.Join('|', offered));
    }

    [Theory]
    [InlineData("Small", true)]
    [InlineData("small", false)]
    [InlineData("1", false)]
    [InlineData("Bogus", false)]
    public void AFlag_IsKnownByItsNameOnly(string name, bool known)
    {
        Assert.Equal(known, CreatablePluginFlags.Parse([name]) is not null);
    }
}

public sealed class CreatablePluginExtensionsTests
{
    [Theory]
    [InlineData(GameRelease.Fallout4)]
    public void AReleaseWithLightPlugins_NamesEveryExtension(GameRelease release)
    {
        Assert.Equal([".esm", ".esl", ".esp"], CreatablePluginExtensions.Of(release));
    }

    [Theory]
    [InlineData(GameRelease.Oblivion)]
    public void AReleaseWithoutLightPlugins_LeavesOutEsl(GameRelease release)
    {
        Assert.Equal([".esm", ".esp"], CreatablePluginExtensions.Of(release));
    }
}
