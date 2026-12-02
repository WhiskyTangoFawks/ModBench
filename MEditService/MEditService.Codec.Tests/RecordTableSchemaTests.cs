using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Fo4 = Mutagen.Bethesda.Fallout4;
using Sf = Mutagen.Bethesda.Starfield;
using Tes5 = Mutagen.Bethesda.Skyrim;

namespace MEditService.Codec.Tests;

public class TemplatedFieldTests
{
    private static readonly FormKey Slotted = FormKey.Factory("000801:Templates.esp");
    private static readonly FormKey Default = FormKey.Factory("000802:Templates.esp");

    private static Fo4.Fallout4Mod Fallout4Mod() => new(ModKey.FromFileName("Templated.esp"), Fo4.Fallout4Release.Fallout4);

    private static readonly Dictionary<string, ResolvedFormKey> Held = new(StringComparer.Ordinal)
    {
        [Slotted.ToString()] = new("npc_", "EncRaider01"),
        [Default.ToString()] = new("lvln", "LCharRaider"),
    };

    private static ResolvedFormKey? Resolve(string formKey) => Held.TryGetValue(formKey, out var held) ? held : null;

    private static IReadOnlyDictionary<string, TemplatedBy>? Templated(GameRelease release, IMajorRecordGetter npc) =>
        SharedSchemaReflector.Instance.GetSchemas(release)["npc_"]
            .TemplatedIn(Document.Parse(RecordTextCodec.SerializeToText(npc, release)), Resolve, release);

    [Fact]
    public void AFlagWithItsOwnTemplate_TemplatesTheMembersItCovers_FromThatTemplate()
    {
        var npc = new Fo4.Npc(Fallout4Mod())
        {
            UseTemplateActors = Fo4.Npc.TemplateActorType.Traits,
            TemplateActors = new Fo4.TemplateActors { TraitTemplate = new FormLink<Fo4.INpcSpawnGetter>(Slotted) },
            DefaultTemplate = new FormLinkNullable<Fo4.INpcSpawnGetter>(Default),
        };

        var race = Templated(GameRelease.Fallout4, npc).Require()["Race"];

        Assert.Equal(("Traits", Slotted.ToString(), "EncRaider01"), (race.Flag, race.Template, race.Resolution.EditorId));
    }

    [Fact]
    public void AFlagWithNoTemplateOfItsOwn_TakesTheDefaultTemplate()
    {
        var npc = new Fo4.Npc(Fallout4Mod())
        {
            UseTemplateActors = Fo4.Npc.TemplateActorType.Factions,
            DefaultTemplate = new FormLinkNullable<Fo4.INpcSpawnGetter>(Default),
        };

        var factions = Templated(GameRelease.Fallout4, npc).Require()["Factions"];

        Assert.Equal((Default.ToString(), "LCharRaider"), (factions.Template, factions.Resolution.EditorId));
    }

    [Fact]
    public void EveryFlagOfSeveralSet_TemplatesItsMembers_FromTheNumberAnEnumWithoutFlagsSpellsThem()
    {
        var npc = new Fo4.Npc(Fallout4Mod())
        {
            UseTemplateActors = (Fo4.Npc.TemplateActorType)((int)Fo4.Npc.TemplateActorType.Traits | (int)Fo4.Npc.TemplateActorType.Factions),
            DefaultTemplate = new FormLinkNullable<Fo4.INpcSpawnGetter>(Default),
        };

        var templated = Templated(GameRelease.Fallout4, npc).Require();

        Assert.Equal(("Traits", "Factions"), (templated["Race"].Flag, templated["Factions"].Flag));
    }

    [Fact]
    public void AFlagSetWithNoTemplateNamedForIt_TemplatesNothing()
    {
        var npc = new Fo4.Npc(Fallout4Mod())
        {
            UseTemplateActors = Fo4.Npc.TemplateActorType.Traits,
            TemplateActors = new Fo4.TemplateActors { StatsTemplate = new FormLink<Fo4.INpcSpawnGetter>(Slotted) },
        };

        Assert.Null(Templated(GameRelease.Fallout4, npc));
    }

    [Fact]
    public void ATemplateSpelledAsTheUnsetLink_IsNoTemplate()
    {
        var npc = new Fo4.Npc(Fallout4Mod())
        {
            UseTemplateActors = Fo4.Npc.TemplateActorType.Traits,
            TemplateActors = new Fo4.TemplateActors { StatsTemplate = new FormLink<Fo4.INpcSpawnGetter>(Slotted) },
        };
        var document = Document.Parse(RecordTextCodec.SerializeToText(npc, GameRelease.Fallout4))
            .With("Null", "TemplateActors", "TraitTemplate")
            .With("Null", "DefaultTemplate");

        Assert.Null(SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4)["npc_"].TemplatedIn(document, Resolve, GameRelease.Fallout4));
    }

    [Fact]
    public void ATemplateNamedWithItsFlagClear_TemplatesNothing()
    {
        var npc = new Fo4.Npc(Fallout4Mod())
        {
            UseTemplateActors = Fo4.Npc.TemplateActorType.Stats,
            DefaultTemplate = new FormLinkNullable<Fo4.INpcSpawnGetter>(Default),
        };

        Assert.DoesNotContain("Race", Templated(GameRelease.Fallout4, npc).Require().Keys);
    }

    [Fact]
    public void AStructMember_IsTemplatedByItsPath()
    {
        var npc = new Tes5.Npc(new Tes5.SkyrimMod(ModKey.FromFileName("Templated.esp"), Tes5.SkyrimRelease.SkyrimSE))
        {
            Configuration = new Tes5.NpcConfiguration { TemplateFlags = Tes5.NpcConfiguration.TemplateFlag.Stats },
            Template = new FormLinkNullable<Tes5.INpcSpawnGetter>(Default),
        };

        var templated = Templated(GameRelease.SkyrimSE, npc).Require();

        Assert.Equal("Stats", templated["Configuration.CalcMinLevel"].Flag);
        Assert.DoesNotContain("Configuration", templated.Keys);
    }

    [Fact]
    public void AFlagCoveringBitsOfAFlagsMember_TemplatesThoseBitsByTheirNames_AndNotTheMember()
    {
        var npc = new Tes5.Npc(new Tes5.SkyrimMod(ModKey.FromFileName("Templated.esp"), Tes5.SkyrimRelease.SkyrimSE))
        {
            Configuration = new Tes5.NpcConfiguration { TemplateFlags = Tes5.NpcConfiguration.TemplateFlag.BaseData | Tes5.NpcConfiguration.TemplateFlag.Traits },
            Template = new FormLinkNullable<Tes5.INpcSpawnGetter>(Default),
        };

        var templated = Templated(GameRelease.SkyrimSE, npc).Require();

        Assert.Equal(
            ("BaseData", "BaseData", "BaseData", "BaseData", "BaseData", "BaseData", "Traits"),
            (templated["Configuration.Flags.Essential"].Flag, templated["Configuration.Flags.Protected"].Flag,
             templated["Configuration.Flags.Respawn"].Flag, templated["Configuration.Flags.Summonable"].Flag,
             templated["Configuration.Flags.SimpleActor"].Flag, templated["Configuration.Flags.DoesntAffectStealthMeter"].Flag,
             templated["Configuration.Flags.Female"].Flag));
        Assert.DoesNotContain("Configuration.Flags", templated.Keys);
        Assert.DoesNotContain("Configuration.Flags.Unique", templated.Keys);
    }

    [Fact]
    public void AStarfieldFlag_TemplatesFromItsOwnTemplate()
    {
        var npc = new Sf.Npc(new Sf.StarfieldMod(ModKey.FromFileName("Templated.esp"), Sf.StarfieldRelease.Starfield))
        {
            UseTemplateActors = Sf.Npc.TemplateActorType.Inventory,
            TemplateActors = new Sf.TemplateActors { InventoryTemplate = new FormLink<Sf.INpcTemplateTargetGetter>(Slotted) },
        };

        Assert.Equal(Slotted.ToString(), Templated(GameRelease.Starfield, npc).Require()["Items"].Template);
    }

    private const int EveryFlag = 0x1FFF;

    public static TheoryData<GameRelease, IMajorRecordGetter, string[]> EveryFlagSetWithATemplate => new()
    {
        {
            GameRelease.Fallout4,
            new Fo4.Npc(Fallout4Mod())
            {
                UseTemplateActors = (Fo4.Npc.TemplateActorType)EveryFlag,
                DefaultTemplate = new FormLinkNullable<Fo4.INpcSpawnGetter>(Default),
            },
            ["UseTemplateActors", "DefaultTemplate", "TemplateActors", "LegendaryTemplate"]
        },
        {
            GameRelease.Starfield,
            new Sf.Npc(new Sf.StarfieldMod(ModKey.FromFileName("Templated.esp"), Sf.StarfieldRelease.Starfield))
            {
                UseTemplateActors = (Sf.Npc.TemplateActorType)EveryFlag,
                DefaultTemplate = new FormLinkNullable<Sf.INpcTemplateTargetGetter>(Default),
            },
            ["UseTemplateActors", "DefaultTemplate", "TemplateActors", "LegendaryTemplate"]
        },
        {
            GameRelease.SkyrimSE,
            new Tes5.Npc(new Tes5.SkyrimMod(ModKey.FromFileName("Templated.esp"), Tes5.SkyrimRelease.SkyrimSE))
            {
                Configuration = new Tes5.NpcConfiguration { TemplateFlags = (Tes5.NpcConfiguration.TemplateFlag)EveryFlag },
                Template = new FormLinkNullable<Tes5.INpcSpawnGetter>(Default),
            },
            ["Configuration.TemplateFlags", "Template"]
        },
    };

    [Theory]
    [MemberData(nameof(EveryFlagSetWithATemplate))]
    public void TheTemplateFlagsAndTheirTemplates_AreNeverTemplated(GameRelease release, IMajorRecordGetter npc, string[] links)
    {
        var templated = Templated(release, npc).Require().Keys;

        Assert.All(templated, member =>
            Assert.DoesNotContain(links, link => link == member || link.StartsWith(member + ".", StringComparison.Ordinal)));
    }
}

public class CheckErrorBuilderTests
{
    private sealed record Case(FieldMetadata Meta, string? Json, Func<string, ResolvedFormKey?> Resolve, string? MissingStringsFile = null);

    private static readonly FieldMetadata RaceLink = new("Race", "formKey", false, ["race"], [], AllowsNull: false);

    private static readonly FieldMetadata TranslatedName = new("Name", "translatedString", false, [], [], AllowsNull: true);

    private static readonly FieldMetadata Factions = new("Factions", "array", true, [], [],
        ElementType: new FieldMetadata("", "struct", false, [], [], Fields: [new FieldMetadata("Faction", "formKey", false, ["fact"], [], AllowsNull: false)]));

    private static readonly Func<string, ResolvedFormKey?> Unresolved = _ => null;

    private static Func<string, ResolvedFormKey?> Resolving(string recordType) => _ => new ResolvedFormKey(recordType, null);

    private static readonly Dictionary<string, Case> Cases = new(StringComparer.Ordinal)
    {
        ["a translated string holding only its target language"] =
            new(TranslatedName, """{"TargetLanguage":"English"}""", Unresolved, "Test_en.STRINGS"),
        ["a translated string holding its text"] =
            new(TranslatedName, """{"TargetLanguage":"English","Value":"A Door"}""", Unresolved, "Test_en.STRINGS"),
        ["a translated string holding its text in every language"] =
            new(TranslatedName, """{"TargetLanguage":"English","Values":[{"Language":"English","String":"A Door"}]}""", Unresolved, "Test_en.STRINGS"),
        ["an absent translated string"] = new(TranslatedName, null, Unresolved, "Test_en.STRINGS"),
        ["a translated string of a plugin missing no strings file"] = new(TranslatedName, """{"TargetLanguage":"English"}""", Unresolved),
        ["a link to a record of its type"] = new(RaceLink, "\"000001:Test.esp\"", Resolving("race")),
        ["a null link that may be null"] = new(RaceLink with { AllowsNull = true }, null, Resolving("race")),
        ["a null link that may not be null"] = new(RaceLink, null, Resolving("race")),
        ["a None link"] = new(RaceLink, "\"None\"", Unresolved),
        ["a dangling link"] = new(RaceLink, "\"000FFF:Test.esp\"", Unresolved),
        ["a link to a record of another type"] =
            new(RaceLink with { ValidFormKeyTypes = ["npc_", "lvln", "kywd"] }, "\"000001:Test.esp\"", Resolving("race")),
        ["a field that is no link"] = new(new FieldMetadata("Height", "float", false, [], []), "1.5", Unresolved),
        ["a list of links, one dangling"] = new(
            new FieldMetadata("Keywords", "array", true, [], [], ElementType: new FieldMetadata("", "formKey", false, ["kywd"], [], AllowsNull: true)),
            """["000001:Test.esp", null, "000FFF:Test.esp"]""",
            key => key == "000001:Test.esp" ? new ResolvedFormKey("kywd", null) : null),
        ["a null link in a list of structs"] = new(Factions, """[{"Faction": null, "Rank": 0}]""", Unresolved),
        ["a link a stored document omits in a list of structs"] = new(Factions, """[{"Rank": 0}]""", Unresolved),
        ["a null link two structs down"] = new(
            new FieldMetadata("links", "array", true, [], [], ElementType: new FieldMetadata("", "struct", false, [], [],
                Fields: [new FieldMetadata("inner", "struct", false, [], [], Fields: [new FieldMetadata("Target", "formKey", false, ["kywd"], [], AllowsNull: false)])])),
            """[{"inner":{"Target":null}}]""",
            Unresolved),
        ["an absent link with a declared default"] = new(
            new FieldMetadata("Owner", "struct", false, [], [], Fields: [new FieldMetadata("Link", "formKey", false, ["npc_"], [], AllowsNull: false, Default: "000001:Test.esp")]),
            "{}",
            key => key == "000001:Test.esp" ? new ResolvedFormKey("race", null) : null),
    };

    private static string? Built(string name)
    {
        var (meta, json, resolve, missingStringsFile) = Cases[name];
        return CheckErrorBuilder.Build(
            meta, json is null ? null : JsonSerializer.Deserialize<JsonElement>(json), resolve, GameRelease.Fallout4,
            indexed: true, missingStringsFile: missingStringsFile);
    }

    [Theory]
    [InlineData("a translated string holding only its target language", "Test_en.STRINGS")]
    [InlineData("a dangling link", "[000FFF:Test.esp] <Error: Could not be resolved>")]
    [InlineData("a link to a record of another type", "Found a RACE reference, expected: KYWD, LVLN, NPC_")]
    [InlineData("a list of links, one dangling", "[2]: [000FFF:Test.esp] <Error: Could not be resolved>")]
    [InlineData("an absent link with a declared default", "Link: Found a RACE reference, expected: NPC_")]
    public void AFieldInError_IsReportedAtItsPath(string name, string expected) =>
        Assert.Equal(expected, Built(name));

    [Theory]
    [InlineData("a translated string holding its text")]
    [InlineData("a translated string holding its text in every language")]
    [InlineData("an absent translated string")]
    [InlineData("a translated string of a plugin missing no strings file")]
    [InlineData("a link to a record of its type")]
    [InlineData("a null link that may be null")]
    [InlineData("a null link that may not be null")]
    [InlineData("a None link")]
    [InlineData("a null link in a list of structs")]
    [InlineData("a link a stored document omits in a list of structs")]
    [InlineData("a null link two structs down")]
    [InlineData("a field that is no link")]
    public void ACleanField_ReportsNothing(string name) =>
        Assert.Null(Built(name));
}
