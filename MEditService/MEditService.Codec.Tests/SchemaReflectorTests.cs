using System.Collections.Immutable;
using System.Globalization;
using System.Reflection;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.Codec.Tests.TestSupport;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using Noggog;

namespace MEditService.Codec.Tests;

public class SchemaReflectorTests
{
    private readonly SchemaReflector _reflector = SharedSchemaReflector.Instance;

    [Theory]
    [InlineData(GameRelease.Fallout4, "acti", "Activator")]
    [InlineData(GameRelease.Fallout4, "parw", "Placed Arrow")]
    [InlineData(GameRelease.Fallout4, "idle", "Idle Animation")]
    [InlineData(GameRelease.Starfield, "idle", "Animation")]
    public void ARecordTypesName_IsTheOneItsGamesXEditGivesIt(GameRelease release, string table, string displayName)
    {
        Assert.Equal(displayName, _reflector.GetSchemas(release).DisplayNameFor(table));
    }

    [Fact]
    public void AnObjectModsProperties_CarryEachRecordClassOwnPropertyDomain_BecauseEachClassesPropertiesElementClosesOverItsOwnT()
    {
        var schemas = _reflector.GetSchemas(GameRelease.Fallout4);
        var properties = schemas["omod"].RecordColumns.Single(c => c.Name == "Properties");

        static List<string> PropertyDomain(FieldMetadata variant)
        {
            var elementSpec = variant.ElementType
                ?? throw new InvalidOperationException("Expected a variant to declare an element spec.");
            var subFields = elementSpec.Fields
                ?? throw new InvalidOperationException("Expected a variant's element spec to declare sub-fields.");
            return [.. subFields.Single(f => f.Name == "Property").EnumMembers.Select(m => m.Value)];
        }

        var variants = properties.Field.Variants
            ?? throw new InvalidOperationException("Expected 'Properties' to carry per-class variants.");
        Assert.Contains("BodyPart", PropertyDomain(variants[nameof(ArmorModification)]));
        Assert.Contains("ForcedInventory", PropertyDomain(variants[nameof(NpcModification)]));
        Assert.Contains("AmmoCapacity", PropertyDomain(variants[nameof(WeaponModification)]));
        Assert.DoesNotContain("BodyPart", PropertyDomain(variants[nameof(NpcModification)]));
    }

    [Fact]
    public void AnObjectModPropertyElement_ExposesSevenLeafUnionFields_BecauseTheGetterInterfaceDeclaresOnlyPropertyAndStepAndThePayloadLivesOnTheSevenGenericLeavesNamedAsTheCodecClosesThem()
    {
        var schemas = _reflector.GetSchemas(GameRelease.Fallout4);
        var properties = schemas["omod"].RecordColumns.Single(c => c.Name == "Properties");
        var elementSpec = properties.Field.ElementType
            ?? throw new InvalidOperationException("Expected 'Properties' to declare an element spec.");
        var fields = elementSpec.Fields
            ?? throw new InvalidOperationException("Expected 'Properties' element spec to declare sub-fields.");

        var value = fields.Single(f => f.Name == "Value");
        var value2 = fields.Single(f => f.Name == "Value2");
        var record = fields.Single(f => f.Name == "Record");
        var functionType = fields.Single(f => f.Name == "FunctionType");
        var enumIntValue = fields.Single(f => f.Name == "EnumIntValue");

        var valueVariantsBecauseValueValue2AndFunctionTypeCollideInClrTypeAcrossTheSevenLeaves = value.Variants
            ?? throw new InvalidOperationException("Expected 'Value' to carry per-leaf variants.");
        Assert.Equal("int", valueVariantsBecauseValueValue2AndFunctionTypeCollideInClrTypeAcrossTheSevenLeaves["ObjectModIntProperty<Armor+Property>"].Type);
        Assert.Equal("float", valueVariantsBecauseValueValue2AndFunctionTypeCollideInClrTypeAcrossTheSevenLeaves["ObjectModFloatProperty<Armor+Property>"].Type);
        Assert.Equal("bool", valueVariantsBecauseValueValue2AndFunctionTypeCollideInClrTypeAcrossTheSevenLeaves["ObjectModBoolProperty<Armor+Property>"].Type);
        Assert.NotNull(value2.Variants);
        Assert.NotNull(functionType.Variants);
        Assert.Equal("formKey", record.Type);
        var recordVariantsNamingExactlyTheLeavesDeclaringItBecauseTheyTypeItAlike = record.Variants
            ?? throw new InvalidOperationException("Expected 'Record' to carry per-leaf variants.");
        Assert.Equal(
            ["ObjectModFormLinkFloatProperty<Armor+Property>", "ObjectModFormLinkIntProperty<Armor+Property>"],
            recordVariantsNamingExactlyTheLeavesDeclaringItBecauseTheyTypeItAlike.Keys.Order(StringComparer.Ordinal));
        Assert.All(recordVariantsNamingExactlyTheLeavesDeclaringItBecauseTheyTypeItAlike.Values, v => Assert.Equal("formKey", v.Type));
        Assert.Equal("int", enumIntValue.Type);
        var enumIntValueVariants = enumIntValue.Variants
            ?? throw new InvalidOperationException("Expected 'EnumIntValue' to carry per-leaf variants.");
        Assert.Equal(["ObjectModEnumProperty<Armor+Property>"], enumIntValueVariants.Keys);

        var sparseFieldsDeclaredBySomeLeavesNotAllSoANonDeclaringLeafsRowsLegitimatelyReadNull = new[] { value, value2, record, functionType, enumIntValue };
        var sparseFieldsThatDisallowNull = sparseFieldsDeclaredBySomeLeavesNotAllSoANonDeclaringLeafsRowsLegitimatelyReadNull
            .Where(f => !f.AllowsNull).Select(f => f.Name).ToList();
        Assert.Empty(sparseFieldsThatDisallowNull);

        const string UnusedWhichMutagenNamesAndXEditsWbUnusedNeverRendersAsAFieldBothAgreeItCarriesNoProductVisibleData = "Unused";
        Assert.DoesNotContain(fields, f => f.Name == UnusedWhichMutagenNamesAndXEditsWbUnusedNeverRendersAsAFieldBothAgreeItCarriesNoProductVisibleData);
    }

    [Theory]
    [InlineData(GameRelease.Fallout4)]
    [InlineData(GameRelease.SkyrimSE)]
    [InlineData(GameRelease.Starfield)]
    public void EveryDiscoveredTable_HasANonEmptyDisplayName_DifferentFromItsKeyBecauseRecordDisplayNamesForFallsBackToTheRawSignatureOnALookupMiss(GameRelease release)
    {
        var schemas = _reflector.GetSchemas(release);
        var missing = schemas
            .Where(kv => string.IsNullOrEmpty(schemas.DisplayNameFor(kv.Key)) || schemas.DisplayNameFor(kv.Key) == kv.Key)
            .Select(kv => kv.Key)
            .ToList();
        Assert.Empty(missing);
    }

    [Theory]
    [InlineData("npc_", "Race", false)]
    [InlineData("npc_", "Voice", true)]
    [InlineData("npc_", "Factions.[].Faction", false)]
    public void AFormLinkAllowsNull_ExactlyWhenItsPropertyIsNullable(string table, string path, bool allowsNull) =>
        Assert.Equal(allowsNull, SchemaFields.At(GameRelease.Fallout4, table, path).AllowsNull);

    [Fact]
    public void AnEnumsMembers_AreItsValues_CarryingNoBit()
    {
        var aggression = SchemaFields.At(GameRelease.Fallout4, "npc_", "Aggression");

        Assert.Contains("Unaggressive", aggression.EnumMembers.Select(m => m.Value));
        Assert.All(aggression.EnumMembers, m => Assert.Null(m.BitValue));
    }

    [Theory]
    [InlineData("Race", "race")]
    [InlineData("Keywords.[]", "kywd")]
    public void ALink_NamesTheTablesItMayPointAt_AsDoesEachLinkOfAList(string path, string table)
    {
        var link = SchemaFields.At(GameRelease.Fallout4, "npc_", path);

        Assert.Equal("formKey", link.Type);
        Assert.Contains(table, link.ValidFormKeyTypes);
    }

    [Theory]
    [InlineData("HeightMin", "Weight.Thin", "float")]
    [InlineData("XpValueOffset", "Factions.[].Rank", "int")]
    [InlineData("Race", "Factions.[].Faction", "formKey")]
    [InlineData("Aggression", "FaceTintingLayers.[].DataType", "enum")]
    public void AMemberOfAStructOrAnArrayElement_IsTheKindAColumnOfItsTypeIs(string column, string member, string kind)
    {
        Assert.Equal(kind, SchemaFields.At(GameRelease.Fallout4, "npc_", column).Type);
        Assert.Equal(kind, SchemaFields.At(GameRelease.Fallout4, "npc_", member).Type);
    }

    [Fact]
    public void AFlagsMembers_EachCarryAnAtomicBit_BecauseGetEnumMembersFiltersOutNoneZeroAndCompositeValues()
    {
        var schemas = _reflector.GetSchemas(GameRelease.Fallout4);
        var col = schemas["npc_"].RecordColumns.FirstOrDefault(c => c.Name == "Flags");
        Assert.NotNull(col);
        Assert.NotEmpty(col.Field.EnumMembers);
        Assert.All(col.Field.EnumMembers, m =>
        {
            var bitValue = m.BitValue;
            Assert.NotNull(bitValue);
            long v = long.Parse(bitValue, System.Globalization.CultureInfo.InvariantCulture);
            Assert.True(v > 0 && (v & (v - 1)) == 0, $"Expected a power-of-two bit value, got {m.BitValue}");
        });
    }

    [Theory]
    [InlineData(GameRelease.Fallout4)]
    [InlineData(GameRelease.Starfield)]
    public void ATemplateFlags_ArePlainEnumsInMutagen_SoTheirMembersCarryTheBitsTheDocumentsNumberIsMadeOf(GameRelease release)
    {
        var field = SchemaFields.At(release, "npc_", "UseTemplateActors");
        Assert.Equal("enum", field.Type);
        Assert.Equal(["1", "2", "4"], field.EnumMembers.Take(3).Select(m => m.BitValue));
    }

    [Fact]
    public void ARacesFlags_UlongBackedBitsBeyondJsMaxSafeInteger_SerializedAsStringsSoTheFrontendParsesThemAsBigInt()
    {
        const string LowPriorityPushable2Pow53 = "9007199254740992";
        const string CannotUsePlayableItems2Pow54 = "18014398509481984";
        const string PlayableLowBitSanityCheck = "1";
        var schemas = _reflector.GetSchemas(GameRelease.Fallout4);
        var col = schemas["race"].RecordColumns.Single(c => c.Name == "Flags");
        var bits = col.Field.EnumMembers.Select(m => m.BitValue).ToList();
        Assert.Contains(LowPriorityPushable2Pow53, bits);
        Assert.Contains(CannotUsePlayableItems2Pow54, bits);
        Assert.Contains(PlayableLowBitSanityCheck, bits);
    }

    [Theory]
    [InlineData(GameRelease.Fallout4)]
    [InlineData(GameRelease.SkyrimSE)]
    public void AHeadersFlags_CarryMutagensNamesLabelledWithXEdits_XEditsVocabularyIsTheLabelNeverTheValueSincePresentationNeverRewritesAValue(GameRelease release)
    {
        var schemas = _reflector.GetSchemas(release);
        var col = schemas["header"].RecordColumns.FirstOrDefault(c => c.Name == "Flags");
        Assert.NotNull(col);
        Assert.Equal("flags", col.ApiType);
        Assert.Equal("ESM", col.Field.EnumMembers.Single(m => m.Value == "Master").Label);
        Assert.Equal("ESL", col.Field.EnumMembers.Single(m => m.Value == "Small").Label);
        Assert.Null(col.Field.EnumMembers.Single(m => m.Value == "Localized").Label);
        Assert.DoesNotContain(col.Field.EnumMembers, m => m.Value is "ESM" or "ESL");
    }

    [Fact]
    public void AStarfieldHeadersFlags_CarryMutagensNamesLabelledWithXEdits()
    {
        var flags = _reflector.GetSchemas(GameRelease.Starfield)["header"].RecordColumns.Single(c => c.Name == "Flags").Field;

        Assert.Equal("Small", flags.EnumMembers.Single(m => m.Value == "Light").Label);
        Assert.Equal("Update", flags.EnumMembers.Single(m => m.Value == "Overlay").Label);
        Assert.Null(flags.EnumMembers.Single(m => m.Value == "Master").Label);
        Assert.Null(flags.EnumMembers.Single(m => m.Value == "Medium").Label);
    }

    [Theory]
    [InlineData(GameRelease.Fallout4)]
    [InlineData(GameRelease.Starfield)]
    public void AHeader_PresentsTheLightMasterFlagAsAMemberOfItsOwn(GameRelease release)
    {
        var header = _reflector.GetSchemas(release)["header"];

        Assert.Equal("bool", header.RecordColumns.Single(c => c.Name == "IsSmallMaster").ApiType);
    }

    [Fact]
    public void AHeadersMasters_AreReadOnly_ThroughEveryMemberBelow_AsCompileDerivesThem()
    {
        var masters = SchemaFields.Below("MasterReferences", SchemaFields.At(GameRelease.Fallout4, "header", "MasterReferences")).ToList();

        Assert.Contains(masters, member => member.Path == "MasterReferences[].Master");
        Assert.All(masters, member => Assert.Equal("masters are wholly content-derived at compile time", member.Field.ReadOnlyReason));
    }
}

public class SchemaReflectorAtomicValueTests
{
    [Theory]
    [InlineData("kywd", "Color", true)]
    [InlineData("cell", "Lighting.AmbientColor", true)]
    [InlineData("wthr", "LightningColor", false)]
    [InlineData("lens", "Sprites.[].Data.Tint", false)]
    public void AColorHoldsAlpha_AsMutagensBinaryTranslationKeepsIt(string table, string path, bool holdsAlpha)
    {
        var color = SchemaFields.At(GameRelease.Fallout4, table, path);

        Assert.Equal("color", color.Type);
        Assert.Null(color.Fields);
        Assert.Equal(holdsAlpha, color.HoldsAlpha);
    }
}

public sealed class SchemaReflectorAvailabilityTests
{
    [Fact]
    public void AReleaseWithNoCodec_IsRefusedAsUnsupported_NotAsAMissingFile()
    {
        var ex = Assert.Throws<UnsupportedGameReleaseException>(() => new SchemaReflector().GetSchemas(GameRelease.Oblivion));

        Assert.Equal("mEdit does not support Oblivion: it has no codec to read its plugins.", ex.Message);
    }

    [Fact]
    public void AReleaseWithNoCodec_IsWarnedOfOnce_NotOncePerCall()
    {
        var entries = LoggedWalk.Logging(reflector =>
        {
            Assert.Throws<UnsupportedGameReleaseException>(() => reflector.GetSchemas(GameRelease.Oblivion));
            Assert.Throws<UnsupportedGameReleaseException>(() => reflector.GetSchemas(GameRelease.Oblivion));
        });

        Assert.Single(entries, e =>
            e.Level == LogLevel.Warning && e.Message.Contains("Oblivion", StringComparison.Ordinal) && e.Message.Contains("Mutagen.Bethesda.Oblivion", StringComparison.Ordinal));
    }
}

public sealed class SchemaReflectorLeafCoverageCompletenessTests
{
    private const GameCategory Category = GameCategory.Fallout4;

    private static readonly HashSet<string> HandKeptSkipOfEditorIdTheWritePathOwnsAndGrupTimestampsSoADriftFailsLoud = new(StringComparer.Ordinal)
    {
        "EditorID", "Timestamp", "TemporaryTimestamp", "PersistentTimestamp",
    };

    private static readonly HashSet<string> LoquiSkipProps = new(StringComparer.OrdinalIgnoreCase) { "Registration" };

    private static bool IsAFlagView(ColumnSpec column, string member) =>
        column.Name == "MajorRecordFlagsRaw" && RecordFlagViews.All.Contains(member);

    [Fact]
    public void EveryDirectRecordProperty_IsRepresentedInItsSchemaOrExplicitlyExcluded_ReDerivedFromMutagensReflectionNotTheReflectorsClassificationAcceptingNoGap()
    {
        var schemas = SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);
        Assert.True(schemas.Values.Any(s => OwnersOf(s).Count > 1),
            "Expected a table with several sibling owners; otherwise this is the winner-only sweep it replaced and a sibling's own members go unasked for.");

        var gaps = new List<string>();
        foreach (var schema in schemas.Values)
        {
            if (HasNoClrGetterTypeBecauseModHeaderIsNeverAnIMajorRecordGetter(schema)) continue;
            var slotsHoldingRecordsOfTheirOwn = RecordTypes.For(GameRelease.Fallout4).ChildSlotsOf(schema.TableName);

            foreach (var owner in OwnersOf(schema))
            {
                foreach (var prop in DirectDataProperties(owner, HandKeptSkipOfEditorIdTheWritePathOwnsAndGrupTimestampsSoADriftFailsLoud))
                {
                    if (slotsHoldingRecordsOfTheirOwn.Contains(prop.Name)) continue;
                    if (schema.RecordColumns.Any(c => c.PropertyName == prop.Name || IsAFlagView(c, prop.Name))) continue;
                    gaps.Add($"{owner.Name}.{prop.Name} (missing from '{schema.TableName}' entirely)");
                }
            }
        }

        Assert.True(gaps.Count == 0,
            $"SchemaReflector silently drops: {string.Join(", ", gaps)}. " +
            "Every member is represented, so a gap here is a defect, not a deferral.");
    }

    [Fact]
    public void EveryPropertyBelowEveryColumn_IsRepresentedOrExplicitlyExcluded_AtWhateverDepthTheRecordGraphGoes()
    {
        var schemas = SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

        var gaps = new List<string>();
        foreach (var schema in schemas.Values)
        {
            if (HasNoClrGetterTypeBecauseModHeaderIsNeverAnIMajorRecordGetter(schema)) continue;

            var ownProperties = OwnersOf(schema).SelectMany(o => DirectDataProperties(o, HandKeptSkipOfEditorIdTheWritePathOwnsAndGrupTimestampsSoADriftFailsLoud)).ToList();
            foreach (var column in schema.RecordColumns)
            {
                foreach (var ownerProp in ownProperties.Where(p => p.Name == column.PropertyName))
                    DescendEveryMemberBelowOneColumnStoppingOnReenteringATypeWhichIsThisTestsOwnCycleRule(gaps, $"{schema.TableName}.{column.PropertyName}", ownerProp.PropertyType, column.Field, []);
            }
        }

        Assert.True(gaps.Count == 0,
            $"SchemaReflector silently drops, below an existing column: {string.Join(", ", gaps)}. " +
            "Every member is represented, so a gap here is a defect, not a deferral.");
    }

    private static bool HasNoClrGetterTypeBecauseModHeaderIsNeverAnIMajorRecordGetter(RecordTableSchema schema) => schema.IsHeader;

    private static void DescendEveryMemberBelowOneColumnStoppingOnReenteringATypeWhichIsThisTestsOwnCycleRule(
        List<string> gaps, string path, Type propertyType, FieldMetadata field, ImmutableHashSet<Type> visited)
    {
        var aMemberAKnownDefectLeftOpaqueIsNamedAndDeliberatelyNotExpanded = field is { ReadOnlyReason: not null, Fields: [] };
        if (aMemberAKnownDefectLeftOpaqueIsNamedAndDeliberatelyNotExpanded) return;
        if (NestedGetterType(propertyType) is not { } nestedType) return;
        var aVectorIsOneTextLeafTheCodecSpellsItselfSoHasNoMembersToReach = IsVectorStructType(nestedType);
        if (aVectorIsOneTextLeafTheCodecSpellsItselfSoHasNoMembersToReach || visited.Contains(nestedType)) return;

        var subFields = SubFieldsOfItsOwnItsElementAndEachLeafVariantSinceAMemberTheLeavesShapeDifferentlyHasNoSingleList(field);
        foreach (var nestedProp in DirectDataProperties(nestedType, LoquiSkipProps))
        {
            var reached = subFields.Where(f => f.Name == nestedProp.Name).ToList();
            if (reached.Count == 0)
            {
                gaps.Add($"{path}.{nestedProp.Name} (-> {nestedType.Name}, missing from '{field.Name}''s own sub-fields)");
                continue;
            }

            foreach (var child in reached)
                DescendEveryMemberBelowOneColumnStoppingOnReenteringATypeWhichIsThisTestsOwnCycleRule(gaps, $"{path}.{nestedProp.Name}", nestedProp.PropertyType, child, visited.Add(nestedType));
        }
    }

    private static IReadOnlyList<FieldMetadata> SubFieldsOfItsOwnItsElementAndEachLeafVariantSinceAMemberTheLeavesShapeDifferentlyHasNoSingleList(FieldMetadata field)
    {
        var shapes = field.Variants?.Values.Prepend(field) ?? [field];
        return [.. shapes.SelectMany(s => s.Fields ?? s.ElementType?.Fields ?? [])];
    }

    private static readonly ILookup<string, Type> EveryGetterInterfaceUnderOneGrupSignatureBecauseATablesColumnsAreTheUnionOfItsSiblingsSoADiscoveryWinnerSweepMissesTheRest =
        typeof(INpcGetter).Assembly.GetTypes()
            .Where(t => t is { IsAbstract: false, IsInterface: false }
                && typeof(IFallout4MajorRecordGetter).IsAssignableFrom(t))
            .Select(t => (Grup: t.GetField("GrupRecordType", BindingFlags.Public | BindingFlags.Static), Class: t))
            .SelectMany(x => x.Grup is not { } grup
                ? []
                : new[]
                {
                    (
                        Signature: ((RecordType)RequireGrupValue(grup, x.Class)).Type.ToLowerInvariant(),
                        Getter: RequireGetterType(x.Class)
                    ),
                })
            .ToLookup(x => x.Signature, x => x.Getter, StringComparer.OrdinalIgnoreCase);

    private static object RequireGrupValue(FieldInfo field, Type owner) =>
        field.GetValue(null) ?? throw new InvalidOperationException($"Expected '{owner.Name}'.GrupRecordType to have a value.");

    private static Type RequireGetterType(Type concreteClass) =>
        typeof(INpcGetter).Assembly.GetType($"Mutagen.Bethesda.Fallout4.I{concreteClass.Name}Getter")
            ?? throw new InvalidOperationException($"Expected getter type 'I{concreteClass.Name}Getter' to exist.");

    private static IReadOnlyList<Type> OwnersOf(RecordTableSchema schema) =>
        EveryGetterInterfaceUnderOneGrupSignatureBecauseATablesColumnsAreTheUnionOfItsSiblingsSoADiscoveryWinnerSweepMissesTheRest[schema.TableName] is var siblings && siblings.Any()
            ? [.. siblings]
            : [typeof(IFallout4ModHeaderGetter)];

    private static IEnumerable<PropertyInfo> DirectDataProperties(Type type, HashSet<string> skip)
    {
        return type.GetInterfaces().Append(type)
            .SelectMany(i => i.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            .Where(p => !skip.Contains(p.Name) && IsAShapeSchemaReflectorsDispatchRecognizesReDerivedNotCalledInto(p.PropertyType))
            .GroupBy(p => p.Name, StringComparer.Ordinal)
            .Select(g => g.First());
    }

    private static Type? NestedGetterType(Type propertyType)
    {
        var core = Nullable.GetUnderlyingType(propertyType) ?? propertyType;
        if (core.IsGenericType && core.GetGenericTypeDefinition() == typeof(IReadOnlyList<>))
            core = core.GetGenericArguments()[0];
        if (IsFormLink(core)) return null;
        if (IsLoquiInterface(core)) return core;
        return IsVectorStructType(core) ? core : null;
    }

    private static bool IsAShapeSchemaReflectorsDispatchRecognizesReDerivedNotCalledInto(Type propertyType)
    {
        var core = Nullable.GetUnderlyingType(propertyType) ?? propertyType;
        if (core.IsGenericType && core.GetGenericTypeDefinition() == typeof(IReadOnlyList<>))
            core = core.GetGenericArguments()[0];
        return PrimitiveTypesMirroringLeafClassificationPrimitiveMapKeys.Contains(core)
            || typeof(ITranslatedStringGetter).IsAssignableFrom(core)
            || core.IsEnum
            || IsFormLink(core)
            || IsLoquiInterface(core)
            || IsVectorStructType(core);
    }

    private static readonly HashSet<Type> PrimitiveTypesMirroringLeafClassificationPrimitiveMapKeys =
    [
        typeof(bool), typeof(byte), typeof(sbyte), typeof(short), typeof(ushort),
        typeof(int), typeof(uint), typeof(long), typeof(ulong), typeof(float), typeof(string),
    ];

    private static bool IsFormLink(Type type) => typeof(IFormLinkGetter).IsAssignableFrom(type);

    private static bool IsLoquiInterface(Type type) =>
        type.IsInterface && !IsFormLink(type)
        && type.GetProperty("StaticRegistration", BindingFlags.Public | BindingFlags.Static) != null;

    private static readonly HashSet<Type> VectorStructTypesMirroringSchemaAnnotationsVectorStructTypesInEveryGameOmittingP2DoubleP3DoubleP3IntAndTheWrapperTypesWhichHaveZeroUsagesInFo4 =
    [
        typeof(P3Int16), typeof(P3Float),
        typeof(P2Int), typeof(P2UInt8), typeof(P2Int16),
        typeof(P3UInt8), typeof(P3UInt16), typeof(P2Float),
    ];

    private static bool IsVectorStructType(Type type) =>
        VectorStructTypesMirroringSchemaAnnotationsVectorStructTypesInEveryGameOmittingP2DoubleP3DoubleP3IntAndTheWrapperTypesWhichHaveZeroUsagesInFo4.Contains(type);
}

public class SchemaReflectorTotalClassificationTests
{
    [Theory]
    [InlineData(GameRelease.Fallout4, "SchemaReflector: unclassified")]
    [InlineData(GameRelease.SkyrimSE, "SchemaReflector: unclassified")]
    [InlineData(GameRelease.Starfield, "SchemaReflector: unclassified")]
    [InlineData(GameRelease.Fallout4, "SchemaReflector: declared defaults unavailable")]
    [InlineData(GameRelease.Fallout4, "SchemaReflector: a colour's alpha unavailable")]
    public void TheWalk_ClassifiesEveryPropertyItReaches_AndMutagenAnswersEveryDefaultAndAlphaItAsks(GameRelease release, string refusal)
    {
        var entries = LoggedWalk.Of(release);

        Assert.NotEmpty(entries);
        Assert.DoesNotContain(entries, e => e.Message.StartsWith(refusal, StringComparison.Ordinal));
    }

    [Fact]
    public void GenderedPairs_AreExcludedByName_InEveryPlaceTheWalkMeetsThem()
    {
        var gendered = LoggedWalk.Of(GameRelease.Fallout4)
            .Where(e => e.Message.Contains("IGenderedItemGetter", StringComparison.Ordinal))
            .Select(e => e.Message)
            .Distinct()
            .ToList();

        Assert.Equal(20, gendered.Count);
        Assert.All(gendered, m => Assert.Contains("excluded", m, StringComparison.Ordinal));
    }
}

public class MutagenBuildTests
{
    private static readonly Assembly Mutagen = typeof(IModGetter).Assembly;

    [Fact]
    public void TheMutagenVersion_CarriesTheCommit_AndIsNotTheAssemblyVersion()
    {
        Assert.Contains('+', SchemaReflector.MutagenVersion);
        Assert.NotEqual(Mutagen.GetName().Version?.ToString(), SchemaReflector.MutagenVersion);
    }
}

public sealed class FieldOrderSchemaTests
{
    private static readonly IReadOnlyDictionary<string, RecordTableSchema> Schemas =
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    private static Type RecordClassOf(RecordTableSchema schema) =>
        schema.IsHeader
            ? typeof(Fallout4ModHeader)
            : typeof(Weapon).Assembly.GetTypes().First(type =>
                type is { IsClass: true, IsAbstract: false, IsPublic: true }
                && type.GetField("GrupRecordType", BindingFlags.Public | BindingFlags.Static) is not null
                && RecordTypes.For(GameRelease.Fallout4).RecordTypeNamed(type.Name) == schema.TableName);

    private static Dictionary<string, int> MutagensFieldIndex(Type loquiClass)
    {
        var index = loquiClass.Assembly.GetType($"{loquiClass.FullName}_FieldIndex")
            ?? throw new InvalidOperationException($"Expected Mutagen to generate {loquiClass.Name}_FieldIndex.");
        return Enum.GetNames(index).ToDictionary(n => n, n => Convert.ToInt32(Enum.Parse(index, n), CultureInfo.InvariantCulture), StringComparer.Ordinal);
    }

    private static IEnumerable<string> OutOfOrder(string where, IEnumerable<string> names, Type loquiClass)
    {
        var fieldIndex = MutagensFieldIndex(loquiClass);
        var placed = names.Where(fieldIndex.ContainsKey).ToList();
        return placed.Zip(placed.Skip(1))
            .Where(pair => fieldIndex[pair.First] > fieldIndex[pair.Second])
            .Select(pair => $"{where}: {pair.First} before {pair.Second}");
    }

    [Theory]
    [InlineData("weap")]
    [InlineData("gmst")]
    public void ARecordsFirstField_IsItsEditorID_AsItsFileHoldsItAfterTheHeader(string table)
    {
        var first = Schemas[table].RecordColumns.First(c => !c.Field.IsRecordHeaderMember && !c.Field.IsDiscriminator);

        Assert.Equal("EditorID", first.Name);
    }

    [Fact]
    public void EveryRecordsFields_AreInTheOrderItsFileHoldsThem_AsMutagensFieldIndexNumbersThem()
    {
        var offenders = Schemas.Values
            .SelectMany(schema => OutOfOrder(
                schema.TableName,
                schema.RecordColumns.Where(c => !c.Field.IsRecordHeaderMember).Select(c => c.Name),
                RecordClassOf(schema)))
            .ToList();

        Assert.NotEmpty(Schemas);
        Assert.Empty(offenders);
    }

    [Fact]
    public void EveryStructOfTheGamesOwnClasses_HoldsItsMembersInTheOrderItsFileHoldsThem_AsMutagensFieldIndexNumbersThem()
    {
        var module = typeof(Weapon).Assembly;
        var structs = Schemas.Values
            .SelectMany(schema => schema.RecordColumns.SelectMany(c => SchemaFields.Below(c.Name, c.Field)).Select(found => (schema.TableName, Spec: found.Field)))
            .Where(x => x.Spec.Fields is { Count: > 1 })
            .SelectMany(x => new[] { module.GetType($"{typeof(Weapon).Namespace}.{x.Spec.LeafTypeName}") }.OfType<Type>()
                .Select(loquiClass => (Where: $"{x.TableName} {loquiClass.Name}", Members: x.Spec.Fields ?? [], Class: loquiClass)))
            .ToList();

        var offenders = structs
            .SelectMany(x => OutOfOrder(x.Where, x.Members.Select(f => f.Name), x.Class))
            .Distinct(StringComparer.Ordinal)
            .ToList();

        Assert.NotEmpty(structs);
        Assert.Empty(offenders);
    }
}

public sealed class RecordHeaderSchemaTests
{
    private static RecordTableSchema Schema(string table) =>
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4)[table];

    private static ColumnSpec[] HeaderOf(string table) =>
        [.. Schema(table).RecordColumns.Where(c => c.Field.IsRecordHeaderMember)];

    private static ColumnSpec RecordFlags(string table) =>
        HeaderOf(table).Single(c => c.Name == "MajorRecordFlagsRaw");

    private static long Bit(EnumMember member) =>
        long.Parse(member.BitValue ?? throw new InvalidOperationException($"{member.Value} has no bit."), CultureInfo.InvariantCulture);

    [Theory]
    [InlineData("weap")]
    [InlineData("gmst")]
    public void TheHeaderMembers_AreMutagensMembers_InItsOrder_UnderItsNames_OnceEvenForATableOfSeveralRecordClasses(string table)
    {
        var header = HeaderOf(table);

        Assert.Equal(
            ["MajorRecordFlagsRaw", "FormKey", "VersionControl", "FormVersion", "Version2"],
            header.Select(c => c.Name));
        Assert.All(header, c => Assert.Null(c.Field.DisplayLabel));
    }

    [Fact]
    public void RecordFlags_IsTheRawInteger_NamingTheGamesFlagsAndTheTypesBits_InBitOrder()
    {
        var flags = RecordFlags("cell");

        Assert.Equal("int", flags.ApiType);
        var members = flags.Field.EnumMembers;
        Assert.Contains(new EnumMember("Deleted", "32"), members);
        Assert.Contains(new EnumMember("Persistent", "1024"), members);
        Assert.Contains(new EnumMember("Compressed", "262144"), members);
        Assert.Equal(members.Select(Bit).Order(), members.Select(Bit));
    }

    [Fact]
    public void ABitTheGameAndTheTypeBothName_TakesTheTypesNarrowerName_Once()
    {
        var bit17 = RecordFlags("cell").Field.EnumMembers.Where(m => m.BitValue == "131072").ToList();

        Assert.Equal([new EnumMember("OffLimits", "131072")], bit17);
    }

    [Fact]
    public void ATypesFlagViewWhoseMembersAreNoSingleBits_NamesNoBitOfRecordFlags()
    {
        var names = RecordFlags("misc").Field.EnumMembers.Select(m => m.Value).ToList();

        Assert.DoesNotContain("CalcFromComponents", names);
        Assert.DoesNotContain("PackInUseOnly", names);
        Assert.Contains("Deleted", names);
    }

    [Fact]
    public void APlacedObject_NamesTheBitsEveryBaseTypeNamesAlike()
    {
        var members = RecordFlags("refr").Field.EnumMembers;

        Assert.Contains(new EnumMember("Persistent", "1024"), members);
        Assert.Contains(new EnumMember("MultiBound", "2147483648"), members);
    }

    [Theory]
    [InlineData("16")]
    [InlineData("256")]
    [InlineData("1073741824")]
    public void APlacedObjectsBitNoGameFlagNames_AndNotEveryBaseTypeNamesAlike_IsUnnamed(string bit)
    {
        Assert.DoesNotContain(RecordFlags("refr").Field.EnumMembers, m => m.BitValue == bit);
    }

    [Fact]
    public void AStatic_NamesItsTypesFlags_OverTheGamesNameForTheSameBit()
    {
        var bit15 = RecordFlags("stat").Field.EnumMembers.Where(m => m.BitValue == "32768").ToList();

        Assert.Equal([new EnumMember("HasDistantLod", "32768")], bit15);
    }

    [Fact]
    public void TheDocumentsOtherSpellingsOfTheFlags_AreNoColumns_AndClearWithTheFlags()
    {
        var cell = Document.Parse("""{"Fallout4MajorRecordFlags":0,"IsCompressed":0,"IsDeleted":0,"MajorFlags":0,"WaterHeight":0}""");

        var cleared = cell.WithoutAliasesOf(RecordFlags("cell"));

        Assert.Equal("""{"WaterHeight":0}""", cleared.Text);
        Assert.Empty(Schema("cell").RecordColumns.Select(c => c.Name).Intersect(RecordFlagViews.All));
    }

    [Fact]
    public void TheFormID_IsTheFormKey_AsText()
    {
        var formId = HeaderOf("npc_").Single(c => c.Name == "FormKey");

        Assert.Equal("string", formId.ApiType);
        Assert.Equal("FormKey", formId.PropertyName);
    }

    [Theory]
    [InlineData("npc_", "FormKey")]
    [InlineData("header", "FormID")]
    public void TheOneMemberReadAsTheRecordsFormKey_IsItsFormID(string table, string member)
    {
        Assert.Equal([member], Schema(table).RecordColumns.Where(c => c.Field.IsRecordFormKey).Select(c => c.Name));
    }

    [Theory]
    [InlineData("npc_", "VersionControl")]
    [InlineData("header", "Version")]
    public void TheOneMemberReadAsTheDateUserAndIndexItPacks_IsItsVersionControlInfo1(string table, string member)
    {
        Assert.Equal([member], Schema(table).RecordColumns.Where(c => c.Field.IsVersionControlInfo1).Select(c => c.Name));
    }

    [Fact]
    public void APluginHeader_PresentsItsRecordHeader_ThenItsAuthorAndMasters()
    {
        Assert.Equal(
            ["ModHeader.Flags", "ModHeader.FormID", "ModHeader.Version", "ModHeader.FormVersion", "ModHeader.Version2",
                "ModHeader.Author", "ModHeader.MasterReferences"],
            Schema("header").RecordColumns.Where(c => c.Synthetic == null).Select(c => c.PropertyName));
    }

    [Fact]
    public void APluginHeadersHeaderMembers_AreItsModHeaders_UnderMutagensNames_WithItsFormIdReadOnly()
    {
        var header = HeaderOf("header");

        Assert.Equal(
            ["ModHeader.Flags", "ModHeader.FormID", "ModHeader.Version", "ModHeader.FormVersion", "ModHeader.Version2"],
            header.Select(c => c.PropertyName));
        Assert.All(header, c => Assert.Null(c.Field.DisplayLabel));
        Assert.NotNull(header.Single(c => c.Name == "FormID").Field.ReadOnlyReason);
        Assert.Contains(new EnumMember("Master", "1", "ESM"), header.Single(c => c.Name == "Flags").Field.EnumMembers);
    }
}

public sealed class SchemaAnnotationTests
{
    [Fact]
    public void TheSceneActionTypeKnownDefect_IsNamedInTheSchema_ReadOnlyWithItsReason()
    {
        var type = SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4)["scen"]
            .RecordColumns.Single(c => c.Name == "Actions").Field.ElementType.Require().Fields.Require()
            .Single(f => f.Name == "Type");

        Assert.Equal("ASceneActionType", type.LeafTypeName);
        Assert.Empty(type.Fields.Require());
        Assert.Contains("unimplemented throw upstream", type.ReadOnlyReason, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(GameRelease.Fallout4, "npc_", "Factions", "Faction", null)]
    [InlineData(GameRelease.Fallout4, "npc_", "Items", "Item.Item", "Item.Count,Data.ItemCondition,Data.Owner")]
    [InlineData(GameRelease.Fallout4, "npc_", "ObjectTemplates.[].Properties", "Property", null)]
    [InlineData(GameRelease.Fallout4, "regn", "Sounds.Sounds", "Sound", null)]
    [InlineData(GameRelease.Fallout4, "misc", "Components", null, null)]
    [InlineData(GameRelease.Fallout4, "achr", "LinkedReferences", "KeywordOrReference", null)]
    [InlineData(GameRelease.Fallout4, "refr", "LinkedReferences", null, null)]
    [InlineData(GameRelease.Fallout4, "land", "Layers", "Header.Quadrant,Header.LayerNumber", null)]
    [InlineData(GameRelease.Fallout4, "perk", "Effects", "Rank,Priority", null)]
    [InlineData(GameRelease.SkyrimSE, "lvli", "Entries", "Data.Level,Data.Reference", "Data.Count,ExtraData.ItemCondition,ExtraData.Owner")]
    [InlineData(GameRelease.Starfield, "lvli", "Entries", "Level,Reference", "Count,Data.ItemCondition,Data.Owner")]
    public void AnArrayXEditSorts_AlignsByTheKeyXEditSortsItBy_AndAnyOtherAlignsInSequence(
        GameRelease release, string table, string path, string? keys, string? extendedKeys)
    {
        var array = SchemaFields.At(release, table, path);

        Assert.Equal(keys?.Split(','), array.KeyMembers);
        Assert.Equal(extendedKeys?.Split(','), array.ExtendedKeyMembers);
    }

    [Theory]
    [InlineData(GameRelease.Fallout4, "npc_", "Keywords", false)]
    [InlineData(GameRelease.Fallout4, "npc_", "Factions", false)]
    [InlineData(GameRelease.Fallout4, "lctn", "WorldspaceCellsAdded.[].Coordinates", false)]
    [InlineData(GameRelease.Fallout4, "npc_", "Packages", true)]
    [InlineData(GameRelease.SkyrimSE, "cobj", "Conditions", true)]
    [InlineData(GameRelease.Starfield, "scol", "Parts.[].Placements", false)]
    public void OnlyAnArrayWhoseOrderTheGameReads_TakesMove(GameRelease release, string table, string path, bool takesMove)
    {
        var array = SchemaFields.At(release, table, path);

        Assert.Equal(takesMove, array.TakesMove);
    }

    private static SchemaReflector Fallout4With(Func<SchemaAnnotations, SchemaAnnotations> overlay) =>
        new(annotationsOf: _ => overlay(GameCodecs.For(GameRelease.Fallout4).Annotations));

    public static TheoryData<Func<SchemaAnnotations, SchemaAnnotations>, string> RowsTheWalkNeverMeets => new()
    {
        {
            annotations => annotations with { UnkeyedSortedArrays = [.. annotations.UnkeyedSortedArrays, ("INpcGetter", "Unwalked")] },
            "UnkeyedSortedArrays: INpcGetter.Unwalked"
        },
        {
            annotations => annotations with { KeyedArrays = new(annotations.KeyedArrays) { [("IHeadDataGetter", "HeadParts")] = ["Number"] } },
            "KeyedArrays: IHeadDataGetter.HeadParts"
        },
    };

    [Theory]
    [MemberData(nameof(RowsTheWalkNeverMeets))]
    public void ASortedArrayRowTheWalkNeverMeets_FailsTheSchemaBuild_NamingTheRow(Func<SchemaAnnotations, SchemaAnnotations> overlay, string row)
    {
        var reflector = Fallout4With(overlay);

        var failure = Assert.Throws<InvalidOperationException>(() => reflector.GetSchemas(GameRelease.Fallout4));

        Assert.Contains(row, failure.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(typeof(INpcGetter), "npc_", false)]
    [InlineData(typeof(INpcGetter), "armo", true)]
    public void AFormatSortedList_TakesNoMove_OnlyUnderItsDeclarer(Type declarer, string table, bool takesMove)
    {
        var reflector = Fallout4With(annotations => annotations with
        {
            UnkeyedSortedArrays = [],
            FormatSortedLists = [.. annotations.FormatSortedLists, (declarer, "Keywords")],
        });

        var keywords = reflector.GetSchemas(GameRelease.Fallout4)[table].RecordColumns.Single(column => column.Name == "Keywords").Field;

        Assert.Equal(takesMove, keywords.TakesMove);
    }

    [Fact]
    public void AFormatSortedListWalkedUnderAProperBaseThatKeysIt_BuildsTheSchema_KeyedThere()
    {
        var reflector = Fallout4With(annotations => annotations with
        {
            FormatSortedLists = [.. annotations.FormatSortedLists, (typeof(IPlacedArrowGetter), "LinkedReferences")],
        });

        var linked = reflector.GetSchemas(GameRelease.Fallout4)["parw"].RecordColumns.Single(column => column.Name == "LinkedReferences").Field;

        Assert.Equal(["KeywordOrReference"], linked.KeyMembers);
    }

    [Fact]
    public void AFormatSortedListWalkedUnderAProperBaseThatLeavesItMovable_FailsTheSchemaBuild_NamingBoth()
    {
        var reflector = Fallout4With(annotations => annotations with
        {
            FormatSortedLists = [.. annotations.FormatSortedLists, (typeof(IPlacedArrowGetter), "LocationRefTypes")],
        });

        var failure = Assert.Throws<InvalidOperationException>(() => reflector.GetSchemas(GameRelease.Fallout4));

        Assert.Contains("IPlacedArrowGetter.LocationRefTypes", failure.Message, StringComparison.Ordinal);
        Assert.Contains("IAPlacedTrapGetter.LocationRefTypes", failure.Message, StringComparison.Ordinal);
    }

    private static FieldMetadata QuestAdapterMember(GameRelease release, string path) =>
        path.Split('.').Aggregate(
            SharedSchemaReflector.Instance.GetSchemas(release)["qust"].RecordColumns.Single(c => c.Name == "VirtualMachineAdapter").Field,
            (owner, name) => (owner.ElementType ?? owner).Fields.Require().Single(f => f.Name == name));

    [Theory]
    [InlineData(GameRelease.SkyrimSE, "Fragments", "Stage,StageIndex")]
    [InlineData(GameRelease.SkyrimSE, "Aliases", "Property.Object,Property.Alias")]
    [InlineData(GameRelease.Starfield, "Scripts.Properties.Structs.Members", "Name")]
    [InlineData(GameRelease.Starfield, "Aliases", "Property.Alias")]
    public void AQuestsScriptArray_AlignsByTheKeysXEditSortsItBy(GameRelease release, string path, string keys)
    {
        Assert.Equal(keys.Split(','), QuestAdapterMember(release, path).KeyMembers);
    }

    [Theory]
    [InlineData(GameRelease.SkyrimSE)]
    [InlineData(GameRelease.Starfield)]
    public void AScriptObjectBoundToAnAlias_HoldsNoObject(GameRelease release)
    {
        Assert.True(QuestAdapterMember(release, "Aliases.Property.Object").AllowsNull);
    }
}

public sealed class VersioningBreakSchemaTests
{
    [Theory]
    [InlineData("qust", "VirtualMachineAdapter.Script", "Versioning.Break0")]
    [InlineData("qust", "VirtualMachineAdapter.Scripts", "")]
    [InlineData("qust", "VirtualMachineAdapter.Versioning", "")]
    [InlineData("cell", "Lighting.FarHeightMid", "Versioning.Break0, Versioning.Break1, Versioning.Break2")]
    [InlineData("cell", "Lighting.NearHeightMid", "Versioning.Break0")]
    public void AMember_IsUnheldUnderEachBreakItLiesPast(string table, string path, string breaks)
    {
        Assert.Equal(breaks, string.Join(", ", SchemaFields.At(GameRelease.Fallout4, table, path).UnheldWhen ?? []));
    }
}

public class PartialFormFlagTests
{
    private const int PartialFormBit = 0x0000_4000;

    private static Fallout4Mod MakeMod() => new(ModKey.FromFileName("PartialFormFlag.esp"), Fallout4Release.Fallout4);

    private static readonly Dictionary<string, (Func<IMajorRecordGetter> Record, string Table)> Records = new(StringComparer.Ordinal)
    {
        ["a cell carrying bit 14"] = (() => new Cell(MakeMod()) { EditorID = "SomeCell", MajorRecordFlagsRaw = PartialFormBit }, "cell"),
        ["a cell without bit 14"] = (() => new Cell(MakeMod()) { EditorID = "SomeCell" }, "cell"),
        ["an npc carrying bit 14, which means something else on a type with no Partial Form flag"] =
            (() => new Npc(MakeMod()) { EditorID = "SomeNpc", MajorRecordFlagsRaw = PartialFormBit }, "npc_"),
    };

    [Theory]
    [InlineData("a cell carrying bit 14", true)]
    [InlineData("a cell without bit 14", false)]
    [InlineData("an npc carrying bit 14, which means something else on a type with no Partial Form flag", false)]
    public void ARecord_IsAPartialForm_ExactlyWhenItsTypeDeclaresTheFlagAndItCarriesBit14(string record, bool partialForm)
    {
        var (made, table) = Records[record];
        var document = Document.Parse(RecordTextCodec.SerializeToText(made(), GameRelease.Fallout4));

        Assert.Equal(partialForm, SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4)[table].IsPartialForm(document));
    }

    [Theory]
    [InlineData("cell", true)]
    [InlineData("npc_", false)]
    public void ARecordType_IsPartialFormable_ExactlyWhenItDeclaresThePartialFormFlag(string table, bool partialFormable)
    {
        Assert.Equal(partialFormable, SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4)[table].IsPartialFormable);
    }

    [Fact]
    public void EveryPartialFormableType_NamesBit14OfItsRecordFlags()
    {
        var partialFormable = SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4).Values
            .Where(s => !s.IsHeader && s.IsPartialFormable)
            .ToList();

        Assert.NotEmpty(partialFormable);
        Assert.All(partialFormable, s => Assert.Contains(
            new EnumMember("PartialForm", "16384"),
            s.RecordColumns.Single(c => c.Name == "MajorRecordFlagsRaw").Field.EnumMembers));
    }
}

public sealed class ContainmentReadOnlySchemaTests
{
    private static IReadOnlyDictionary<string, RecordTableSchema> Schemas =>
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    private static ColumnSpec Column(string table, string column) =>
        Schemas[table].RecordColumns.Single(c => c.Name == column);

    [Theory]
    [InlineData(GameRelease.Fallout4)]
    [InlineData(GameRelease.SkyrimSE)]
    [InlineData(GameRelease.Starfield)]
    public void NoContainersColumn_IsAChildSlot_SinceEachChildIsARecordOfItsOwn(GameRelease release)
    {
        var types = RecordTypes.For(release);
        var containers = SharedSchemaReflector.Instance.GetSchemas(release).Values.Where(schema => types.HasChildSlots(schema.TableName)).ToList();
        Assert.Contains(containers, schema => types.IsCell(schema.TableName));

        Assert.Empty(containers.SelectMany(schema => schema.RecordColumns
            .Where(c => types.ChildSlotsOf(schema.TableName).Contains(c.PropertyName))
            .Select(c => $"{schema.TableName}.{c.Name}")));
    }

    [Fact]
    public void EveryMemberBelowAReadOnlyColumn_IsReadOnly_SoNoPathThroughItEndsWritable()
    {
        Assert.NotEmpty(Column("cell", "Grid").Field.Fields ?? []);
        var writable = Schemas.Values
            .SelectMany(schema => schema.RecordColumns
                .Where(c => c.Field.ReadOnlyReason != null)
                .SelectMany(c => SchemaFields.Below($"{schema.TableName}.{c.Name}", c.Field).Where(m => m.Field.ReadOnlyReason == null).Select(m => m.Path)));
        Assert.Empty(writable);
    }

    [Fact]
    public void ACellsGrid_IsReadOnly_AsItsPlaceInTheWorld()
    {
        Assert.Contains(
            "it decides the block and sub-block directories that hold the cell's source",
            Column("cell", "Grid").Field.ReadOnlyReason, StringComparison.Ordinal);
    }

    [Fact]
    public void EveryPlacedRecordsPosition_IsWritable_SinceItsCellComesFromStructureNotFromWhereItSits()
    {
        Assert.Contains("refr", PlacedRecordTables.Names);
        var readOnly = PlacedRecordTables.Fallout4
            .Where(schema => schema.RecordColumns.Single(c => c.Name == "Position").Field.ReadOnlyReason != null)
            .Select(schema => schema.TableName);
        Assert.Empty(readOnly);
    }
}

public class PlacedRotationSchemaTests
{
    [Theory]
    [InlineData(GameRelease.Fallout4, "refr", "Rotation")]
    [InlineData(GameRelease.SkyrimSE, "refr", "Placement.Rotation")]
    [InlineData(GameRelease.Starfield, "refr", "Rotation")]
    public void APlacedReferencesRotation_IsMarked(GameRelease game, string table, string path)
    {
        var rotation = SchemaFields.At(game, table, path);

        Assert.Equal("vector", rotation.Type);
        Assert.True(rotation.IsPlacedRotation);
    }

    [Theory]
    [InlineData(GameRelease.Fallout4, "refr", "Position")]
    [InlineData(GameRelease.Fallout4, "refr", "TeleportDestination.Rotation")]
    [InlineData(GameRelease.Starfield, "trns", "Rotation")]
    public void NoOtherVector_IsMarked(GameRelease game, string table, string path)
    {
        Assert.False(SchemaFields.At(game, table, path).IsPlacedRotation);
    }
}
