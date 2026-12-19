using System.Globalization;
using System.Reflection;
using System.Text.Json;
using System.Text.RegularExpressions;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Strings;
using SkyrimRecords = Mutagen.Bethesda.Skyrim;
using StarfieldRecords = Mutagen.Bethesda.Starfield;

namespace MEditService.Codec.Tests;

public sealed class ConcreteBaseUnionSchemaTests
{
    private static ColumnSpec NpcAdapterColumn(SchemaReflector reflector) =>
        reflector.GetSchemas(GameRelease.Fallout4)["npc_"].RecordColumns
            .Single(c => c.Name == "VirtualMachineAdapter");

    private static IReadOnlyList<FieldMetadata> RequireSubFields(FieldMetadata field) =>
        field.Fields ?? throw new InvalidOperationException($"Expected '{field.Name}' to have sub-fields.");

    private static IReadOnlyList<FieldMetadata> RequireFields(FieldMetadata meta) =>
        meta.Fields ?? throw new InvalidOperationException($"Expected '{meta.Name}' to have fields.");

    private static FieldMetadata RequireElementType(FieldMetadata meta) =>
        meta.ElementType ?? throw new InvalidOperationException($"Expected '{meta.Name}' to have an element type.");

    [Fact]
    public void VirtualMachineAdapterColumn_IsAStructColumn_WithAScriptsSubfield()
    {
        var column = NpcAdapterColumn(SharedSchemaReflector.Instance);

        Assert.Equal("struct", column.ApiType);
        Assert.Contains(RequireSubFields(column.Field), f => f.Name == "Scripts");
    }

    private static FieldMetadata ScriptPropertyElement(ColumnSpec adapter)
    {
        var scripts = RequireFields(adapter.Field).Single(f => f.Name == "Scripts");
        var properties = RequireFields(RequireElementType(scripts)).Single(f => f.Name == "Properties");
        return RequireElementType(properties);
    }

    [Fact]
    public void ScriptProperty_ConcreteType_ListsFourteenLeavesAndTheBaseItself()
    {
        var element = ScriptPropertyElement(NpcAdapterColumn(SharedSchemaReflector.Instance));

        var discriminator = RequireFields(element).Single(f => f.Name == "MutagenObjectType");
        Assert.Equal("enum", discriminator.Type);
        Assert.Equal(
            [
                "ScriptBoolListProperty", "ScriptBoolProperty", "ScriptFloatListProperty", "ScriptFloatProperty",
                "ScriptIntListProperty", "ScriptIntProperty", "ScriptObjectListProperty", "ScriptObjectProperty",
                "ScriptProperty", "ScriptStringListProperty", "ScriptStringProperty", "ScriptStructListProperty",
                "ScriptStructProperty", "ScriptVariableListProperty", "ScriptVariableProperty",
            ],
            discriminator.EnumMembers.Select(m => m.Value).Order(StringComparer.Ordinal));
    }

    [Fact]
    public void ScriptProperty_ObjectLeafAndStructLeaf_ExposeTheirOwnMembers()
    {
        var element = ScriptPropertyElement(NpcAdapterColumn(SharedSchemaReflector.Instance));
        var byName = RequireFields(element).ToDictionary(f => f.Name);

        Assert.Equal("formKey", byName["Object"].Type);
        Assert.Equal("int", byName["Alias"].Type);
        Assert.True(byName["Members"].IsArray);
        var member = RequireFields(RequireElementType(byName["Members"])).ToDictionary(f => f.Name);
        Assert.Equal("string", member["Name"].Type);
        Assert.True(member["Properties"].IsArray);
    }

    [Theory]
    [InlineData("Members")]
    [InlineData("Structs")]
    public void InsideAStructLeaf_NeitherStructLeafIsOfferedAgain(string structLeafList)
    {
        var element = ScriptPropertyElement(NpcAdapterColumn(SharedSchemaReflector.Instance));
        var nestedElement = RequireElementType(RequireFields(element).Single(f => f.Name == structLeafList));
        var nestedProperty = RequireElementType(RequireFields(nestedElement).Single(f => f.Name == (structLeafList == "Members" ? "Properties" : "Members")));

        var kinds = RequireFields(nestedProperty).Single(f => f.Name == "MutagenObjectType")
            .EnumMembers.Select(m => m.Value).ToList();
        Assert.Equal(13, kinds.Count);
        Assert.DoesNotContain("ScriptStructProperty", kinds);
        Assert.DoesNotContain("ScriptStructListProperty", kinds);
        Assert.DoesNotContain(RequireFields(nestedProperty), f => f.Name is "Members" or "Structs");
    }

    [Fact]
    public void LandscapeLayers_AnAlphaLayerElement_ReadsAsAlphaLayerNotAsItsBase()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName("Layers.esp"), Fallout4Release.Fallout4);
        var cell = new Cell(mod.GetNextFormKey("Cell"), Fallout4Release.Fallout4)
        {
            Landscape = new Landscape(mod.GetNextFormKey("Land"), Fallout4Release.Fallout4)
            {
                Layers = [new BaseLayer(), new AlphaLayer { AlphaLayerData = new byte[] { 1, 2 } }],
            },
        };

        var body = RecordTextCodec.SerializeToText(cell, GameRelease.Fallout4);
        using var document = JsonDocument.Parse(body);
        var layers = document.RootElement.GetProperty("Landscape").GetProperty("Layers");

        Assert.Equal("BaseLayer", layers[0].GetProperty(LoquiUnions.UnionTypeDiscriminator).GetString());
        Assert.Equal("AlphaLayer", layers[1].GetProperty(LoquiUnions.UnionTypeDiscriminator).GetString());
        Assert.Equal("0x0102", layers[1].GetProperty("AlphaLayerData").GetString());
    }

    [Fact]
    public void ConcreteBasesWithSubclasses_InThePinnedFallout4Assembly_AreExactlyTheRuledOnSix_SoAMutagenBumpChangingTheCensusFailsHereWhereEachRulingCanBeRevisited()
    {
        var assembly = typeof(Fallout4Mod).Assembly;
        var version = assembly.GetName().Version
            ?? throw new InvalidOperationException("Expected the pinned Fallout4 assembly to report a version.");
        Assert.Equal("0.55.0.0", version.ToString());

        static bool IsLoquiClass(Type t) =>
            t.IsClass && !t.IsAbstract && !t.ContainsGenericParameters && !t.Name.EndsWith("BinaryOverlay", StringComparison.Ordinal)
            && t.GetProperty("StaticRegistration", BindingFlags.Public | BindingFlags.Static) != null;
        var classes = assembly.GetTypes().Where(IsLoquiClass).ToList();
        var concreteBases = classes
            .Where(b => classes.Any(t => t != b && b.IsAssignableFrom(t)))
            .Select(b => b.Name)
            .Order(StringComparer.Ordinal);

        Assert.Equal(
            ["APackageData", "ASceneActionType", "BaseLayer", "ScriptFragments", "ScriptProperty", "SimpleModel"],
            concreteBases);
    }
}

public sealed class UnionMechanismSchemaTests
{
    private static readonly IReadOnlyDictionary<string, RecordTableSchema> Schemas =
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    private static IEnumerable<string> Domain(FieldMetadata meta) => meta.EnumMembers.Select(m => m.Value);

    private static IReadOnlyDictionary<string, FieldMetadata> RequireVariants(FieldMetadata meta) =>
        meta.Variants ?? throw new InvalidOperationException($"Expected '{meta.Name}' to have variants.");

    [Theory]
    [InlineData("gmst")]
    [InlineData("omod")]
    public void ATableOfSeveralRecordClasses_IsOneSparseUnionKeyedByTheDocumentsDiscriminator(string table) =>
        AssertOneSparseUnion([.. Schemas[table].RecordColumns.Select(c => c.Field)]);

    [Theory]
    [InlineData("omod", "Properties.[]")]
    [InlineData("cobj", "Conditions.[].Data")]
    [InlineData("npc_", "VirtualMachineAdapter.Scripts.[].Properties.[]")]
    [InlineData("npc_", "Level")]
    public void AMemberWhoseBaseHasLeaves_IsOneSparseUnionKeyedByTheDocumentsDiscriminator(string table, string path) =>
        AssertOneSparseUnion(SchemaFields.At(GameRelease.Fallout4, table, path).Fields.Require());

    private static void AssertOneSparseUnion(IReadOnlyList<FieldMetadata> fields)
    {
        var discriminator = Assert.Single(fields, f => f.IsDiscriminator);
        Assert.Equal("MutagenObjectType", discriminator.Name);
        Assert.Equal("enum", discriminator.Type);
        Assert.Equal("Kind", discriminator.DisplayLabel);
        var domain = Domain(discriminator).ToList();
        Assert.True(domain.Count > 1, "a union has more than one leaf");
        Assert.Equal(domain.Count, discriminator.EnumMembers.Select(m => m.Label).Distinct(StringComparer.Ordinal).Count());
        Assert.All(discriminator.EnumMembers, m => Assert.False(string.IsNullOrWhiteSpace(m.Label)));

        var varying = fields.Where(f => f.Variants != null).ToList();
        Assert.NotEmpty(varying);
        Assert.All(varying, field =>
        {
            Assert.True(field.AllowsNull, $"{field.Name}: a member some leaf lacks or shapes differently reads as absent through the others");
            var variants = RequireVariants(field);
            Assert.All(variants.Keys, leaf => Assert.Contains(leaf, domain));
            var first = variants.Values.First();
            Assert.Equal((first.Type, first.IsArray, first.LeafTypeName, first.ElementType?.Type), (field.Type, field.IsArray, field.LeafTypeName, field.ElementType?.Type));
        });
    }

    [Fact]
    public void GameSettingData_IsOneScalarWithAVariantPerRecordClass_NotAWidenedText()
    {
        var data = SchemaFields.At(GameRelease.Fallout4, "gmst", "Data");
        var variants = RequireVariants(data);

        Assert.Equal(
            new Dictionary<string, string>
            {
                [nameof(GameSettingFloat)] = "float",
                [nameof(GameSettingInt)] = "int",
                [nameof(GameSettingUInt)] = "int",
                [nameof(GameSettingString)] = "translatedString",
                [nameof(GameSettingBool)] = "bool",
            },
            variants.ToDictionary(v => v.Key, v => v.Value.Type));
        Assert.Contains(data.Type, variants.Values.Select(v => v.Type));
        Assert.NotEqual("string", data.Type);
    }

    [Fact]
    public void AColumnVaryingByRecordClass_IsAbsentNull_BecauseGlobOutputCharIsDeclaredByGlobalFloatAloneSoPuttingFalseBackWouldAnswerItForAGlobalIntRowWithNoSuchMember()
    {
        var outputChar = Schemas["glob"].RecordColumns.Single(c => c.Name == "OutputChar");

        Assert.NotNull(outputChar.Field.Variants);
        Assert.True(outputChar.AbsentIsNull);
    }

    [Fact]
    public void PerkEffectModification_AdvertisesEachLeafsOwnEnumDomain()
    {
        var modification = SchemaFields.At(GameRelease.Fallout4, "perk", "Effects.[].Modification");
        var variants = RequireVariants(modification);

        Assert.Equal(["Set", "Add", "Multiply"], Domain(variants[nameof(PerkEntryPointModifyValue)]));
        Assert.Equal(
            ["AddAVMult", "SetToAVMult", "MultiplyAVMult", "MultiplyOnePlusAVMult"],
            Domain(variants[nameof(PerkEntryPointModifyActorValue)]));
    }

    [Fact]
    public void ObjectModPropertyFunctionType_AdvertisesEachLeafsOwnEnumDomain()
    {
        var functionType = SchemaFields.At(GameRelease.Fallout4, "omod", "Properties.[].FunctionType");
        var variants = RequireVariants(functionType);

        Assert.Equal(["Set", "MultAndAdd", "Add"], Domain(variants["ObjectModFloatProperty<Armor+Property>"]));
        Assert.Equal(["Set", "And", "Or"], Domain(variants["ObjectModBoolProperty<Armor+Property>"]));
        Assert.Equal(["Set", "Remove", "Add"], Domain(variants["ObjectModFormLinkIntProperty<Armor+Property>"]));
    }
}

public sealed class ConditionSchemaTests
{
    private static readonly IReadOnlyDictionary<string, RecordTableSchema> Schemas =
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    private static FieldMetadata ConditionElement(string table = "cobj") =>
        Schemas[table].RecordColumns.Single(c => c.Name == "Conditions").Field.ElementType
            ?? throw new InvalidOperationException($"Expected '{table}.Conditions' to have an element type.");

    private static FieldMetadata Member(FieldMetadata owner, string name) =>
        (owner.Fields ?? throw new InvalidOperationException($"Expected fields to look up member '{name}'."))
            .Single(f => f.Name == name);

    [Theory]
    [InlineData("Conditions.[].MutagenObjectType", new[] { nameof(ConditionFloat), nameof(ConditionGlobal) })]
    [InlineData("Conditions.[].Data.MutagenObjectType", new[] { nameof(GetEventData), nameof(FunctionConditionData) })]
    public void AConditionAndItsData_EachCarryADiscriminatorOverTheirConcreteClasses(string path, string[] leaves)
    {
        var discriminator = SchemaFields.At(GameRelease.Fallout4, "cobj", path);

        Assert.True(discriminator.IsDiscriminator);
        Assert.Equal(leaves, discriminator.EnumMembers.Select(m => m.Value));
    }

    [Fact]
    public void ComparisonValuesGlobalLink_NamesTheGlobTable()
    {
        var variants = Member(ConditionElement(), "ComparisonValue").Variants
            ?? throw new InvalidOperationException("Expected 'ComparisonValue' to carry per-leaf variants.");

        Assert.Equal(["glob"], variants[nameof(ConditionGlobal)].ValidFormKeyTypes);
    }

    [Theory]
    [InlineData("IsSneaking")]
    [InlineData("GetStageDone", "ParameterOneRecord", "ParameterTwoNumber")]
    [InlineData("GetVMQuestVariable", "ParameterOneRecord", "ParameterTwoString")]
    public void ConditionFunction_NamesTheParameterMembersThatFunctionUses(string function, params string[] expected)
    {
        var slots = Member(Member(ConditionElement(), "Data"), "Function").SiblingsInUse;

        Assert.NotNull(slots);
        Assert.Equal(expected, slots[function]);
    }

    [Fact]
    public void ConditionFunction_NamesEveryFunctionTheDomainOffers()
    {
        var function = Member(Member(ConditionElement(), "Data"), "Function");
        var siblingsInUse = function.SiblingsInUse
            ?? throw new InvalidOperationException("Expected 'Function' to carry a siblings-in-use map.");

        Assert.Equal(
            function.EnumMembers.Select(m => m.Value).Order(StringComparer.Ordinal),
            siblingsInUse.Keys.Order(StringComparer.Ordinal));
    }

    [Theory]
    [InlineData(GameRelease.Fallout4, "cobj", "Conditions")]
    [InlineData(GameRelease.SkyrimSE, "perk", "Conditions")]
    [InlineData(GameRelease.Starfield, "qust", "DialogConditions")]
    public void RunOnType_NamesTheReferenceMemberUnderExactlyTheReferenceValue(GameRelease release, string table, string column)
    {
        var condition = SharedSchemaReflector.Instance.GetSchemas(release)[table].RecordColumns.Single(c => c.Name == column).Field.ElementType.Require();
        var runOn = Member(Member(condition, "Data"), "RunOnType");
        var siblingsInUse = runOn.SiblingsInUse;

        Assert.NotNull(siblingsInUse);
        Assert.Equal(
            runOn.EnumMembers.Select(m => m.Value).Order(StringComparer.Ordinal),
            siblingsInUse.Keys.Order(StringComparer.Ordinal));
        Assert.Equal(["Reference"], siblingsInUse["Reference"]);
        Assert.All(siblingsInUse.Where(kv => kv.Key != "Reference"), kv => Assert.Empty(kv.Value));
    }

    [Fact]
    public void AnEnumThatGovernsNothing_CarriesNoMap()
    {
        Assert.Null(Member(ConditionElement(), "CompareOperator").SiblingsInUse);
        Assert.Null(Schemas["npc_"].RecordColumns.Single(c => c.Name == "Aggression").Field.SiblingsInUse);
    }

    [Theory]
    [InlineData("cobj", "Conditions")]
    [InlineData("mesg", "MenuButtons")]
    [InlineData("perk", "Effects")]
    public void EveryConditionBearingColumn_ReachesTheFunctionMemberBelowIt(string table, string column)
    {
        var found = SchemaFields.Below(column, SchemaFields.At(GameRelease.Fallout4, table, column))
            .Where(f => f.Field is { Name: "Function", SiblingsInUse: not null })
            .Select(f => f.Path)
            .ToList();

        Assert.NotEmpty(found);
        Assert.All(found, path => Assert.Matches(@"Data\.Function(<\w+>)?$", path));
    }
}

public sealed class FunctionLeafConditionSchemaTests
{
    private static FieldMetadata Data(GameRelease release, string table, string column) => SchemaFields.At(release, table, $"{column}.[].Data");

    private static FieldMetadata Member(FieldMetadata owner, string name) => owner.Fields.Require().Single(f => f.Name == name);

    private static FieldMetadata SkyrimData() => Data(GameRelease.SkyrimSE, "perk", "Conditions");

    private static FieldMetadata StarfieldData() => Data(GameRelease.Starfield, "qust", "DialogConditions");

    [Theory]
    [InlineData(GameRelease.SkyrimSE, "perk", "Conditions", nameof(SkyrimRecords.GetIsIDConditionData), "GetIsID")]
    [InlineData(GameRelease.SkyrimSE, "perk", "Conditions", nameof(SkyrimRecords.UnknownConditionData), "Unknown")]
    [InlineData(GameRelease.Starfield, "qust", "DialogConditions", nameof(StarfieldRecords.GetIsIDConditionData), "GetIsID")]
    public void TheFunctionRow_IsTheDiscriminatorChoosingTheKind_EachReadAsItsFunctionsName(GameRelease release, string table, string column, string leaf, string label)
    {
        var function = Data(release, table, column).Fields.Require().Single(f => f.IsDiscriminator);

        Assert.Equal("Function", function.DisplayLabel);
        Assert.Equal(label, function.EnumMembers.Single(m => m.Value == leaf).Label);
    }

    [Theory]
    [InlineData(GameRelease.SkyrimSE, "perk", "Conditions")]
    [InlineData(GameRelease.Starfield, "qust", "DialogConditions")]
    public void GetEventDatasOwnFunction_IsItsEventFunction_NotMutagensUnheldFunction(GameRelease release, string table, string column)
    {
        var function = Member(Data(release, table, column), "Function").Variants.Require();

        Assert.Equal(["GetIsID", "IsInList", "GetValue", "HasKeyword", "GetItemValue"], function["GetEventDataConditionData"].EnumMembers.Select(m => m.Value));
    }

    [Theory]
    [InlineData(GameRelease.SkyrimSE, "perk", "Conditions", "Unused")]
    [InlineData(GameRelease.Starfield, "qust", "DialogConditions", "FirstUnusedIntParameter")]
    public void ASlotMutagenNamesUnused_IsNoMember(GameRelease release, string table, string column, string carrier)
    {
        Assert.DoesNotContain(carrier, Data(release, table, column).Fields.Require().Select(f => f.Name));
    }

    [Fact]
    public void ASkyrimConditionsFunctionMember_VariesForTheEventAndUnknownLeavesAlone()
    {
        Assert.Equal(
            [nameof(SkyrimRecords.GetEventDataConditionData), nameof(SkyrimRecords.UnknownConditionData)],
            Member(SkyrimData(), "Function").Variants.Require().Keys.Order(StringComparer.Ordinal));
    }

    [Fact]
    public void TheConditionItself_KeepsAKindRow()
    {
        var kind = SchemaFields.At(GameRelease.SkyrimSE, "perk", "Conditions.[]").Fields.Require().Single(f => f.IsDiscriminator);

        Assert.Equal("Kind", kind.DisplayLabel);
    }

    [Fact]
    public void AParameterTheFunctionUses_IsAMemberOfThatFunctionAlone()
    {
        var actorValue = Member(SkyrimData(), "ActorValue").Variants.Require();

        Assert.Contains(nameof(SkyrimRecords.GetActorValueConditionData), actorValue.Keys);
        Assert.DoesNotContain(nameof(SkyrimRecords.GetIsIDConditionData), actorValue.Keys);
    }

    [Theory]
    [InlineData(nameof(SkyrimRecords.IsLinkedToConditionData), "Target", "Keyword")]
    [InlineData(nameof(SkyrimRecords.GetInCellParamConditionData), "Cell", "Target")]
    [InlineData(nameof(SkyrimRecords.SpellHasKeywordConditionData), "SpellSource", "Keyword")]
    public void AFunctionsParameters_KeepItsOwnOrder(string function, string first, string second)
    {
        var own = SkyrimData().Fields.Require().Where(f => f.Variants?.ContainsKey(function) == true).Select(f => f.Name).ToList();

        Assert.Equal([first, second], own);
    }

    [Fact]
    public void AFormParameterHeldAsALinkOrAnIndex_IsAReferenceToTheRecordsTheFunctionTakes()
    {
        var target = Member(SkyrimData(), "Quest").Variants.Require()[nameof(SkyrimRecords.GetStageConditionData)];

        Assert.Equal("formKey", target.Type);
        Assert.Equal(["qust"], target.ValidFormKeyTypes);
        Assert.Equal(["UseAliases", "UsePackageData"], target.IndexWhen);
    }

    [Theory]
    [InlineData(GameRelease.SkyrimSE, "perk", "Conditions", "Quest", "UseAliases")]
    [InlineData(GameRelease.SkyrimSE, "perk", "Conditions", "Quest", "UsePackageData")]
    [InlineData(GameRelease.Starfield, "qust", "DialogConditions", "FirstParameter", "UseAliases")]
    public void AFormParameter_IsAnIndex_WhileItsConditionSaysItNamesAnAliasOrPackageData(GameRelease release, string table, string column, string parameter, string flag)
    {
        using var owner = JsonDocument.Parse($$"""{"MutagenObjectType":"GetStageConditionData","{{flag}}":true}""");

        var shape = DocumentNodes.VariantFor(Member(Data(release, table, column), parameter), owner.RootElement);

        Assert.Equal("int", shape.Type);
        Assert.Empty(shape.ValidFormKeyTypes);
    }

    [Fact]
    public void AStarfieldFormParameter_IsAReferenceToTheRecordsTheFunctionTakes()
    {
        Assert.Equal(["qust"], Member(StarfieldData(), "FirstParameter").Variants.Require()[nameof(StarfieldRecords.GetStageConditionData)].ValidFormKeyTypes);
    }

    [Theory]
    [InlineData(nameof(StarfieldRecords.GetWantBlockingConditionData), "FirstParameter")]
    [InlineData(nameof(StarfieldRecords.GetStageConditionData), "SecondParameter")]
    public void AnIntegerSlotTheFunctionLeavesUnused_IsNoRowOfThatFunction(string function, string slot)
    {
        Assert.DoesNotContain(function, Member(StarfieldData(), slot).Variants.Require().Keys);
    }

    [Theory]
    [InlineData(nameof(StarfieldRecords.GetVATSValueConditionData), "FirstParameter")]
    [InlineData(nameof(StarfieldRecords.GetStageDoneConditionData), "SecondParameter")]
    public void AnIntegerSlotTheFunctionReads_IsARowOfThatFunction(string function, string slot)
    {
        Assert.Equal("int", Member(StarfieldData(), slot).Variants.Require()[function].Type);
    }
}

public sealed class DocumentWireSchemaTests
{
    private static readonly IReadOnlyDictionary<string, RecordTableSchema> Schemas =
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    private static readonly Regex MutagenPascalCaseWithUnderscoreOnlyWhereMutagenWroteOneAsInEdgeLink_0_1 = new("^[A-Z][A-Za-z0-9_]*$", RegexOptions.Compiled);

    private static readonly string[] LeafKinds =
        ["bool", "int", "float", "string", "translatedString", "hex", "color", "vector", "enum", "flags", "formKey", "struct", "array"];

    private static FieldMetadata Column(string table, string name) =>
        Schemas[table].RecordColumns.Single(c => c.Name == name).Field;

    private static FieldMetadata Member(FieldMetadata owner, string name) => RequireFields(owner).Single(f => f.Name == name);

    private static IReadOnlyList<FieldMetadata> RequireFields(FieldMetadata meta) =>
        meta.Fields ?? throw new InvalidOperationException($"Expected '{meta.Name}' to have fields.");

    private static FieldMetadata RequireElementType(FieldMetadata meta) =>
        meta.ElementType ?? throw new InvalidOperationException($"Expected '{meta.Name}' to have an element type.");

    private static IReadOnlyDictionary<string, FieldMetadata> RequireVariants(FieldMetadata meta) =>
        meta.Variants ?? throw new InvalidOperationException($"Expected '{meta.Name}' to have variants.");

    [Fact]
    public void ALinkTypedByALinkInterface_NamesEveryTableWhoseGetterImplementsIt()
    {
        var types = Column("refr", "Base").ValidFormKeyTypes;

        Assert.Contains("stat", types);
        Assert.Contains("furn", types);
        Assert.DoesNotContain("race", types);
    }

    [Fact]
    public void NoLinkNamesEveryTable_BecauseNoTypesAlreadyMeansAny()
    {
        var tables = Schemas.Values.Count(s => !s.IsHeader);
        var offenders = SchemaFields.All(GameRelease.Fallout4).Where(f => f.Field.ValidFormKeyTypes.Count >= tables).Select(f => f.Path).ToList();

        Assert.Empty(offenders);
        Assert.Empty(SchemaFields.All(GameRelease.Fallout4).First(f => f.Path.EndsWith("Properties[].Object", StringComparison.Ordinal)).Field.ValidFormKeyTypes);
    }

    [Fact]
    public void EveryFieldName_IsAMutagenPropertyName()
    {
        var offenders = SchemaFields.All(GameRelease.Fallout4)
            .Where(f => f.Field.Name.Length > 0 && !MutagenPascalCaseWithUnderscoreOnlyWhereMutagenWroteOneAsInEdgeLink_0_1.IsMatch(f.Field.Name))
            .Select(f => f.Path)
            .ToList();

        Assert.Empty(offenders);
    }

    [Fact]
    public void EveryLeaf_IsNamedByAKindTheDocumentSpells()
    {
        var offenders = SchemaFields.All(GameRelease.Fallout4).Where(f => !LeafKinds.Contains(f.Field.Type)).Select(f => $"{f.Path}: {f.Field.Type}").ToList();

        Assert.Empty(offenders);
    }

    [Theory]
    [InlineData(GameRelease.Fallout4, "npc_", "AggroRadiusBehaviorEnabled", "bool")]
    [InlineData(GameRelease.Fallout4, "imad", "Unknown", "int")]
    [InlineData(GameRelease.Fallout4, "header", "Author", "string")]
    [InlineData(GameRelease.Fallout4, "npc_", "Name", "translatedString")]
    [InlineData(GameRelease.Fallout4, "gras", "Unknown3", "hex")]
    [InlineData(GameRelease.Fallout4, "kywd", "Color", "color")]
    [InlineData(GameRelease.Fallout4, "refr", "Position", "vector")]
    [InlineData(GameRelease.Fallout4, "cont", "ObjectBounds.First", "vector")]
    [InlineData(GameRelease.Fallout4, "cell", "Grid.Point", "vector")]
    [InlineData(GameRelease.Fallout4, "lctn", "WorldspaceCellsAdded.[].Coordinates.[]", "vector")]
    [InlineData(GameRelease.Fallout4, "cont", "Destructible.Stages", "array")]
    [InlineData(GameRelease.Fallout4, "npc_", "Flags", "flags")]
    [InlineData(GameRelease.Fallout4, "npc_", "Aggression", "enum")]
    [InlineData(GameRelease.Fallout4, "npc_", "Weight", "struct")]
    [InlineData(GameRelease.SkyrimSE, "sndr", "SoundFiles.[]", "string")]
    [InlineData(GameRelease.Starfield, "pndt", "OrbitedData.GravityWell", "float")]
    [InlineData(GameRelease.Starfield, "sech", "Markers.[].ECTE", "string")]
    public void ALeaf_IsNamedByTheKindTheCodecSpellsItAs(GameRelease release, string table, string path, string kind) =>
        Assert.Equal(kind, SchemaFields.At(release, table, path).Type);

    [Fact]
    public void EveryDiscriminator_IsTheDocumentsOwnObjectTypeMember_AnEnumOfDistinctLabelledLeavesTitledKind()
    {
        var discriminators = SchemaFields.All(GameRelease.Fallout4).Where(f => f.Field.IsDiscriminator || f.Field.Name == "MutagenObjectType").ToList();

        Assert.NotEmpty(discriminators);
        Assert.All(discriminators, d =>
        {
            Assert.True(d.Field.IsDiscriminator, d.Path);
            Assert.Equal("MutagenObjectType", d.Field.Name);
            Assert.Equal("enum", d.Field.Type);
            Assert.Equal("Kind", d.Field.DisplayLabel);
            Assert.NotEmpty(d.Field.EnumMembers);
            Assert.All(d.Field.EnumMembers, m => Assert.False(string.IsNullOrWhiteSpace(m.Label)));
            Assert.Equal(d.Field.EnumMembers.Count, d.Field.EnumMembers.Select(m => m.Label).Distinct(StringComparer.Ordinal).Count());
        });
    }

    [Fact]
    public void ConditionComparisonValue_IsOneMemberWithAVariantPerLeaf()
    {
        var conditionElement = RequireElementType(Column("cobj", "Conditions"));
        var comparison = Member(conditionElement, "ComparisonValue");
        var variants = RequireVariants(comparison);

        Assert.Equal("float", variants[nameof(ConditionFloat)].Type);
        Assert.Equal("formKey", variants[nameof(ConditionGlobal)].Type);
        Assert.DoesNotContain(RequireFields(conditionElement), f => f.Name.Contains('_'));
    }

    [Fact]
    public void ScriptPropertyData_IsOneMemberWithAVariantPerLeaf()
    {
        var scriptElement = RequireElementType(Member(Column("npc_", "VirtualMachineAdapter"), "Scripts"));
        var property = RequireElementType(Member(scriptElement, "Properties"));
        var data = Member(property, "Data");

        Assert.Equivalent(new Dictionary<string, string>
        {
            [nameof(ScriptIntProperty)] = "int",
            [nameof(ScriptFloatProperty)] = "float",
            [nameof(ScriptBoolProperty)] = "bool",
            [nameof(ScriptStringProperty)] = "string",
            [nameof(ScriptIntListProperty)] = "int[]",
            [nameof(ScriptFloatListProperty)] = "float[]",
            [nameof(ScriptBoolListProperty)] = "bool[]",
            [nameof(ScriptStringListProperty)] = "string[]",
            [nameof(ScriptVariableProperty)] = "int",
            [nameof(ScriptVariableListProperty)] = "int[]",
        }, RequireVariants(data).ToDictionary(v => v.Key, v => v.Value.IsArray ? RequireElementType(v.Value).Type + "[]" : v.Value.Type), strict: true);
        Assert.Single(RequireFields(property), f => f.Name == "Data");
    }

    [Fact]
    public void DamageTypes_IsOneColumnWithAVariantPerRecordClass()
    {
        var damageTypes = Column("dmgt", "DamageTypes");
        var variants = RequireVariants(damageTypes);

        Assert.Equal("struct", RequireElementType(variants[nameof(DamageType)]).Type);
        Assert.Equal("int", RequireElementType(variants[nameof(DamageTypeIndexed)]).Type);
        Assert.DoesNotContain(Schemas["dmgt"].RecordColumns, c => c.Name != "DamageTypes" && c.Name.Contains("Damage", StringComparison.Ordinal));
    }

    [Fact]
    public void AVariantMap_IsKeyedByTheDiscriminatorsOwnDomain()
    {
        var offenders =
            from owner in SchemaFields.All(GameRelease.Fallout4)
            let fields = owner.Field.Fields ?? []
            let domain = fields.SingleOrDefault(f => f.IsDiscriminator)?.EnumMembers.Select(m => m.Value).ToHashSet(StringComparer.Ordinal)
            from field in fields
            let variants = field.Variants
            where variants is not null
            from leaf in domain is null ? ["<no discriminator beside it>"] : variants.Keys.Where(k => !domain.Contains(k))
            select $"{owner.Path}.{field.Name}: {leaf}";

        Assert.Empty(offenders);
    }
}

public class LeafTypeNameSchemaTests
{
    [Theory]
    [InlineData("npc_", "Destructible", nameof(Destructible))]
    [InlineData("acti", "Conditions.[].Data", nameof(ConditionData))]
    [InlineData("npc_", "VirtualMachineAdapter.Scripts.[]", nameof(ScriptEntry))]
    [InlineData("npc_", "VirtualMachineAdapter.Scripts.[].Properties.[].Objects.[]", nameof(ScriptObjectProperty))]
    public void AStructOrANonUnionArrayElement_NamesItsLoquiClass(string table, string path, string loquiClass) =>
        Assert.Equal(loquiClass, SchemaFields.At(GameRelease.Fallout4, table, path).LeafTypeName);

    [Fact]
    public void UnionArrayElement_NamesItsBaseClass_AndKeepsItsDiscriminator_BecauseTheSchemaDeclaredClassAndTheValuesClassAreDifferentFacts()
    {
        var element = SchemaFields.At(GameRelease.Fallout4, "acti", "Conditions.[]");

        Assert.Equal(nameof(Condition), element.LeafTypeName);
        var fields = element.Fields
            ?? throw new InvalidOperationException("Expected the union element to declare fields.");
        Assert.Contains(fields, f => f.IsDiscriminator);
    }

    [Fact]
    public void EveryStructInTheSchema_NamesItsType_BecauseNamingAFewByHandProvesNothingAboutAnElementTheWalkBuildsWithoutAName() =>
        Assert.Empty(PathsWhere(m => m.Type == "struct" && string.IsNullOrEmpty(m.LeafTypeName)));

    [Fact]
    public void NothingButAStruct_NamesAType_SoLeafTypeNameStaysTheAnswerToOneQuestionNotASecondCopyOfType() =>
        Assert.Empty(PathsWhere(m => m.Type != "struct" && m.LeafTypeName != null));

    [Fact]
    public void NoStructIsNamedByItsGetterInterface_BecauseALeafNameIsDrawnFromTheSameVocabularyAsAUnionsDiscriminatorValuesOrTheTwoKeyThePresentationTableDifferently() =>
        Assert.Empty(PathsWhere(m => m.LeafTypeName?.EndsWith("Getter", StringComparison.Ordinal) == true));

    private static List<string> PathsWhere(Func<FieldMetadata, bool> predicate) =>
        [.. SchemaFields.All(GameRelease.Fallout4).Where(f => predicate(f.Field)).Select(f => f.Path)];
}

public sealed class LeafLabelTests
{
    [Theory]
    [InlineData("npc_", "Level", "NpcLevel", "Npc Level")]
    [InlineData("qust", "Aliases.[]", "QuestReferenceAlias", "Reference")]
    [InlineData("mgef", "Archetype", "MagicEffectBoundArchetype", "Bound")]
    public void AUnionsDiscriminatorLabelsALeaf_WithTheWordsItDoesNotShareWithTheBase(string table, string path, string leaf, string label)
    {
        var union = SchemaFields.At(GameRelease.Fallout4, table, path);

        var labels = union.Fields.Require().Single(member => member.Name == "MutagenObjectType").EnumMembers.ToDictionary(m => m.Value, m => m.Label);

        Assert.Equal(label, labels[leaf]);
    }
}

public sealed class DeclaredDefaultTests
{
    [Theory]
    [InlineData("npc_", "VirtualMachineAdapter.ObjectFormat", "2")]
    [InlineData("npc_", "HeightMin", null)]
    [InlineData("npc_", "VirtualMachineAdapter.Scripts.[].Properties.[].Flags", "Edited")]
    [InlineData("cobj", "Conditions.[].Data.RunOnType", "Subject")]
    [InlineData("dial", "Priority", "50")]
    [InlineData("ligh", "Color", "#00000000")]
    [InlineData("mato", "ProjectionVector", "0, 0, 0")]
    [InlineData("race", "Unknown", "0x0000000000000000")]
    public void AFieldsDefault_IsTheOneMutagenDeclaresOrTheCodecsSpellingOfItsZero(string table, string path, string? expected)
    {
        var field = SchemaFields.At(GameRelease.Fallout4, table, path);

        Assert.Equal(expected, field.Default is null ? null : Convert.ToString(field.Default, CultureInfo.InvariantCulture));
    }
}

public sealed class NullableSchemaMemberTests
{
    private static readonly IReadOnlyDictionary<string, RecordTableSchema> Schemas =
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    private static bool IsAFormLinkArray(FieldMetadata field) => field is { Type: "array", ElementType.Type: "formKey" };

    [Theory]
    [InlineData("cont", "Destructible", true)]
    [InlineData("cont", "ObjectBounds", false)]
    [InlineData("npc_", "Name", true)]
    [InlineData("npc_", "HeightMin", false)]
    public void AMember_SaysWhetherAbsenceIsAValue_BecauseOnlyTheGettersOwnAnnotationSaysSinceTheClrTypeIsAReferenceTypeEitherWayForAStructAndCarriesNoDefaultForAString(string table, string column, bool allowsNull)
    {
        Assert.Equal(allowsNull, Schemas[table].RecordColumns.Single(c => c.Name == column).Field.AllowsNull);
    }

    [Fact]
    public void EveryFormLinkArrayElement_AllowsNull_HoweverDeepTheWalkReachedIt_BecauseANullSlotIsAToleratedPlaceholderNotADanglingReference()
    {
        var columns = SchemaFields.Columns(GameRelease.Fallout4).Where(column => IsAFormLinkArray(column.Field)).Select(column => column.Path).ToHashSet(StringComparer.Ordinal);
        var arrays = SchemaFields.All(GameRelease.Fallout4).Where(found => IsAFormLinkArray(found.Field)).ToList();

        Assert.NotEmpty(columns);
        Assert.Contains(arrays, found => !columns.Contains(found.Path));
        Assert.Empty(arrays.Where(found => found.Field.ElementType?.AllowsNull != true).Select(found => found.Path));
    }
}

public class ElementKeyTextTests
{
    [Theory]
    [InlineData("""{"Name":"Ambush","Flags":"Local"}""", "Name", "Ambush")]
    [InlineData("""{"Stage":10,"StageIndex":0}""", "Stage,StageIndex", "10 / 0")]
    [InlineData("""{"Property":{"Name":"","Alias":3}}""", "Property.Alias", "3")]
    [InlineData("""{"on":true}""", "on", "true")]
    [InlineData("""{"Conditions":[{"Value":1},{"Value":2}]}""", "Conditions", """[{"Value":1},{"Value":2}]""")]
    [InlineData("""{"MutagenObjectType":"ScriptIntProperty"}""", "Name", "")]
    [InlineData("""{"Name":null}""", "Name", "")]
    public void AnElementsKey_ReadsAsItsMembersJoinedInTheOrderTheAnnotationListsThem_AnAbsentOrNullOneEmpty(string element, string keyMembers, string text)
    {
        Assert.Equal(text, ElementKey.Of(JsonDocument.Parse(element).RootElement, keyMembers.Split(',')).Text);
    }

    private static readonly FieldMetadata FragmentElement = new("", "struct", false, [], [], Fields:
    [
        new("Stage", "int", false, [], []),
        new("StageIndex", "int", false, [], []),
        new("Flags", "flags", false, [], [new("OnStart", "1"), new("OnCompletion", "2")]),
    ]);

    [Fact]
    public void AnAbsentKeyMember_ReadsAsItsDefault_ForTheCodecOmitsAMemberEqualToItsDefault()
    {
        var omitted = JsonDocument.Parse("""{"Stage":10}""").RootElement;
        var spelled = JsonDocument.Parse("""{"Stage":10,"StageIndex":0}""").RootElement;

        Assert.Equal("10 / 0", ElementKey.Of(omitted, ["Stage", "StageIndex"], FragmentElement).Text);
        Assert.Equal(0, ElementKey.Order.Compare(
            ElementKey.Of(omitted, ["Stage", "StageIndex"], FragmentElement),
            ElementKey.Of(spelled, ["Stage", "StageIndex"], FragmentElement)));
    }

    [Fact]
    public void AnAbsentKeyMember_ReadsAsItsDeclaredDefault()
    {
        var element = new FieldMetadata("", "struct", false, [], [], Fields: [new("Version", "int", false, [], [], Default: 6)]);
        var omitted = JsonDocument.Parse("{}").RootElement;

        Assert.Equal("6", ElementKey.Of(omitted, ["Version"], element).Text);
    }

    [Fact]
    public void AnAbsentNullableKeyMember_KeysApartFromZero()
    {
        var element = new FieldMetadata("", "struct", false, [], [], Fields: [new("Number", "int", false, [], [], AllowsNull: true)]);
        var unset = ElementKey.Of(JsonDocument.Parse("{}").RootElement, ["Number"], element);
        var zero = ElementKey.Of(JsonDocument.Parse("""{"Number":0}""").RootElement, ["Number"], element);

        Assert.NotEqual(0, ElementKey.Order.Compare(unset, zero));
    }

    [Fact]
    public void AFlagsKeyMember_ReadsAsItsNames_AndOrdersByItsBitsAsXEditsWbStructSKDoes()
    {
        var start = JsonDocument.Parse("""{"Flags":["OnStart"]}""").RootElement;
        var completion = JsonDocument.Parse("""{"Flags":["OnCompletion"]}""").RootElement;

        Assert.Equal("OnStart", ElementKey.Of(start, ["Flags"], FragmentElement).Text);
        Assert.True(ElementKey.Order.Compare(
            ElementKey.Of(start, ["Flags"], FragmentElement),
            ElementKey.Of(completion, ["Flags"], FragmentElement)) < 0);
    }
}

public class AssetTypeSchemaTests
{
    [Theory]
    [InlineData(GameRelease.Fallout4, "txst", "Diffuse", "Textures", new[] { ".dds", ".png" })]
    [InlineData(GameRelease.SkyrimSE, "stat", "Model.File", "Meshes", new[] { ".nif", ".bto", ".btr" })]
    [InlineData(GameRelease.SkyrimSE, "sndr", "SoundFiles.[]", "Sound", new[] { ".wav", ".xwm", ".fuz" })]
    public void APathField_NamesItsAssetTypesFolderAndExtensions(GameRelease game, string table, string path, string folder, string[] extensions)
    {
        var assetType = SchemaFields.At(game, table, path).AssetType;

        Assert.NotNull(assetType);
        Assert.Equal(folder, assetType.Folder);
        Assert.Equal(extensions, assetType.Extensions);
    }

    [Fact]
    public void AFieldThatHoldsNoPath_NamesNoAssetType()
    {
        Assert.Null(SchemaFields.At(GameRelease.SkyrimSE, "stat", "EditorID").AssetType);
    }
}

public sealed class TranslatedStringComparisonTests
{
    private static readonly FieldMetadata Name = new("Name", TranslatedStringValues.ApiType, false, [], []);

    private const string Localized = """
        {"TargetLanguage":"English","Values":[
            {"Language":"English","String":"Abraxo Cleaner"},
            {"Language":"French","String":"Nettoyant Abraxo"},
            {"Language":"German","String":"Abraxo-Reiniger"}]}
        """;

    private const string LocalizedWithNoPolish = """
        {"TargetLanguage":"English","Values":[{"Language":"English","String":"Other"},{"Language":"French","String":"Nettoyant Abraxo"}]}
        """;

    private const string HoldingNoText = """{"TargetLanguage":"English"}""";

    private static string NotLocalized(string text) => $$"""{"TargetLanguage":"English","Value":"{{text}}"}""";

    public static TheoryData<string, string, Language, bool> Pairs => new()
    {
        { NotLocalized("Abraxo Cleaner"), Localized, Language.English, true },
        { NotLocalized("Nettoyant Abraxo"), Localized, Language.French, true },
        { NotLocalized("Abraxo"), Localized, Language.English, false },
        { NotLocalized("Nettoyant Abraxo"), Localized, Language.English, false },
        { NotLocalized("Abraxo Cleaner"), Localized, Language.French, false },
        { Localized, LocalizedWithNoPolish, Language.Polish, false },
        { HoldingNoText, NotLocalized(""), Language.English, true },
        { HoldingNoText, NotLocalized("Abraxo"), Language.English, false },
    };

    [Theory]
    [MemberData(nameof(Pairs))]
    public void ATranslatedString_IsTheSameAsAnother_OnlyWhenTheyShowOneTextInTheStringsLanguage_AsXEditComparesThem(
        string a, string b, Language stringsLanguage, bool same)
    {
        var compared = DocumentNodes.SameNode(
            JsonDocument.Parse(a).RootElement, JsonDocument.Parse(b).RootElement, Name, absentMeansDefault: true, stringsLanguage);

        Assert.Equal(same, compared);
    }
}
