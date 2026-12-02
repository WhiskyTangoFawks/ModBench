using System.Reflection;
using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.Codec.Tests;

public sealed class RecordTypesTests
{
    [Fact]
    public async Task ARecordReadLazilyFromAPlugin_BelongsToItsGrupsTable_ThoughItsTableIsBoundToASiblingClass()
    {
        using var scratch = new ScratchDirectory("medit-recordtablename-");
        var mod = new Fallout4Mod(ModKey.FromFileName("Settings.esp"), Fallout4Release.Fallout4);
        mod.GameSettings.Add(new GameSettingInt(mod, "iSetting"));
        mod.GameSettings.Add(new GameSettingFloat(mod, "fSetting"));
        mod.GameSettings.Add(new GameSettingString(mod, "sSetting"));
        var path = Path.Combine(scratch.Path, mod.ModKey.FileName);
        await mod.BeginWrite.ToPath(path).WithNoLoadOrder().WriteAsync();
        using var read = Fallout4Mod.CreateFromBinaryOverlay(new ModPath(mod.ModKey, path), Fallout4Release.Fallout4);

        Assert.All(read.GameSettings, setting => Assert.Equal("gmst", RecordTypes.For(GameRelease.Fallout4).RecordTypeOf(setting)));
    }

    [Fact]
    public void ARecordClassThatInheritsItsGrupSignature_BelongsToThatGrupsTable()
    {
        const string deletedObjectModificationMutagenReadsWhenADeletedOmodHasNoData = "DeletedObjectModification";

        Assert.Equal("omod", RecordTypes.For(GameRelease.Fallout4).RecordTypeNamed(deletedObjectModificationMutagenReadsWhenADeletedOmodHasNoData));
    }

    [Fact]
    public void AClassNoGrupRegisters_NamesNoRecordType()
    {
        Assert.Null(RecordTypes.For(GameRelease.Fallout4).RecordTypeNamed(nameof(Fallout4MajorRecord)));
    }

    [Fact]
    public void ALiveRecordOfAClassNoGrupRegisters_IsRefused_NamingItsClass()
    {
        var record = DispatchProxy.Create<IMajorRecordGetter, RecordOfNoGameClass>();

        var refused = Assert.Throws<InvalidOperationException>(() => RecordTypes.For(GameRelease.Fallout4).RecordTypeOf(record));

        Assert.Contains(record.GetType().Name, refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ANameNoTypeOfTheGameAnswersTo_HoldsNoChildSlots()
    {
        Assert.Empty(RecordTypes.For(GameRelease.Fallout4).ChildSlotsOf("NoSuchRecordType"));
    }

    [Fact]
    public void TheCellAndTheWorldspace_AreTheirTables()
    {
        Assert.Equal("cell", RecordTypes.For(GameRelease.Fallout4).Cell);
        Assert.Equal("wrld", RecordTypes.For(GameRelease.Fallout4).Worldspace);
    }

    [Theory]
    [InlineData("npc_", "Npcs")]
    [InlineData("cell", "Cells")]
    [InlineData("refr", null)]
    public void ARecordTypesGroup_IsTheModsTopLevelGroupHoldingIt_AsMutagenNamesIt_NoneForATypeHeldOnlyInsideAnother(string recordType, string? group)
    {
        Assert.Equal(group, RecordTypes.For(GameRelease.Fallout4).GroupOf(recordType));
    }

    [Theory]
    [InlineData("Npcs", "npc_")]
    [InlineData("Globals", null)]
    public void AGroupOfOneRecordClass_HoldsThatRecordType_AndOneOfSeveralHoldsNoOne_ThoughTheyShareATable(string group, string? recordType)
    {
        Assert.Equal(recordType, RecordTypes.For(GameRelease.Fallout4).OnlyRecordTypeIn(group));
    }

    [Theory]
    [InlineData("npc_", true)]
    [InlineData("cell", true)]
    [InlineData(PluginHeader.RecordType, false)]
    [InlineData("refr", false)]
    [InlineData("info", false)]
    [InlineData("not-a-real-type", false)]
    public void ARecordType_IsCreatable_ExactlyWhenItHasATopLevelGroupOfItsOwn(string recordType, bool creatable)
    {
        var types = RecordTypes.For(GameRelease.Fallout4);

        Assert.Equal(creatable, types.IsCreatable(recordType));
        Assert.Equal(creatable, types.Creatable.Contains(recordType));
    }

    public class RecordOfNoGameClass : DispatchProxy
    {
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) => throw new NotSupportedException();
    }
}

public sealed class RecordTypeAmbiguityTests
{
    private static readonly RecordTypes Dispatch = RecordTypes.For(GameRelease.Fallout4);

    [Fact]
    public void EveryConcreteMajorRecordClass_NamesItsGrupsTable_SweptBecauseARuleReadOffReflectionCanBeQuietlyWrongForAWholeClassOfTypesAndLookRightForTwo()
    {
        var unresolved = ConcreteMajorRecordTypes()
            .Where(t => !string.Equals(Dispatch.RecordTypeNamed(t.Name), SignatureOf(t), StringComparison.OrdinalIgnoreCase))
            .Select(t => t.Name)
            .ToList();

        Assert.NotEmpty(ConcreteMajorRecordTypes());
        Assert.Empty(unresolved);
    }

    [Fact]
    public void EverySchemaTableName_NamesItself()
    {
        const string HeaderTheOneTableWithNoDocumentToReconstituteExcludedByNameNotPredicateSoASecondUnresolvableNameCannotHideBehindARuleThatGrew = "header";
        var tableNames = SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4).Keys
            .Where(n => n != HeaderTheOneTableWithNoDocumentToReconstituteExcludedByNameNotPredicateSoASecondUnresolvableNameCannotHideBehindARuleThatGrew)
            .ToList();

        var unresolved = tableNames.Where(n => Dispatch.RecordTypeNamed(n) != n).ToList();

        Assert.NotEmpty(tableNames);
        Assert.Empty(unresolved);
    }

    [Theory]
    [InlineData("GlobalFloat", true)]
    [InlineData("Weapon", false)]
    [InlineData("PlacedObject", false)]
    public void ARecordIsWrittenNamingItsType_WhenItsPathDoesNotSay(string className, bool expected) =>
        Assert.Equal(expected, NamesItsType(ConcreteMajorRecordTypes().Single(t => t.Name == className)));

    [Fact]
    public void TheAbstractGroupElementRule_AgreesWithSignaturesThatSeveralConcreteTypesShare()
    {
        var bySignature = ConcreteMajorRecordTypes()
            .GroupBy(SignatureOf, StringComparer.OrdinalIgnoreCase)
            .ToList();

        var shared = bySignature.Where(g => g.Count() > 1).Select(g => g.Key).OrderBy(k => k, StringComparer.Ordinal);
        var ambiguous = bySignature
            .Where(g => g.Any(NamesItsType))
            .Select(g => g.Key)
            .OrderBy(k => k, StringComparer.Ordinal);

        Assert.NotEmpty(shared);
        Assert.Equal(shared, ambiguous);
    }

    private static bool NamesItsType(Type recordClass)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName("Ambiguity.esp"), Fallout4Release.Fallout4);
        var record = (IMajorRecordGetter)(System.Activator.CreateInstance(recordClass, mod)
            ?? throw new InvalidOperationException($"Expected '{recordClass.Name}' to construct."));
        using var written = JsonDocument.Parse(RecordTextCodec.SerializeToText(record, GameRelease.Fallout4));
        return written.RootElement.TryGetProperty(LoquiUnions.UnionTypeDiscriminator, out _);
    }

    private static List<Type> ConcreteMajorRecordTypes() =>
        [.. typeof(Fallout4Mod).Assembly.GetTypes()
            .Where(t => !t.IsAbstract && !t.IsInterface)
            .Where(t => typeof(IMajorRecordGetter).IsAssignableFrom(t))
            .Where(t => t.GetField("GrupRecordType", BindingFlags.Public | BindingFlags.Static) is not null)];

    private static string SignatureOf(Type type)
    {
        var field = type.GetField("GrupRecordType", BindingFlags.Public | BindingFlags.Static)
            ?? throw new InvalidOperationException($"Expected '{type.Name}' to declare a static GrupRecordType field.");
        var value = field.GetValue(null)
            ?? throw new InvalidOperationException($"Expected '{type.Name}'.GrupRecordType to have a value.");
        return ((RecordType)value).Type;
    }
}

public sealed class BlockChildMemberNamesTests
{
    [Fact]
    public void ExteriorCellBlockLevels_AreAWorldspacesTwoBlockTypes_OutermostFirst() =>
        Assert.Equal(
            [nameof(WorldspaceBlock), nameof(WorldspaceSubBlock)],
            RecordTypes.For(GameRelease.Fallout4).ExteriorCellBlockLevels);

    [Fact]
    public void InteriorCellBlockLevels_AreTheCellsGroupsTwoBlockTypes_OutermostFirst() =>
        Assert.Equal(
            [nameof(CellBlock), nameof(CellSubBlock)],
            RecordTypes.For(GameRelease.Fallout4).InteriorCellBlockLevels);

    [Fact]
    public void InteriorCellBlockGroupTypes_NameTheGroupTypesOfTheTwoInteriorLevels() =>
        Assert.Equal(
            [GroupTypeEnum.InteriorCellBlock, GroupTypeEnum.InteriorCellSubBlock],
            RecordTypes.InteriorCellBlockGroupTypes.Select(Enum.Parse<GroupTypeEnum>));
}

public sealed class DerivedContainerMembersTests
{
    [Theory]
    [InlineData(GameRelease.Fallout4)]
    [InlineData(GameRelease.SkyrimSE)]
    [InlineData(GameRelease.Starfield)]
    public void TheEmbeddedSlots_AreExactlyACellsOrAWorldspacesMembersTypedAsAMajorRecordOrAListOfThem_SweptThroughTheGetterInterfaceARouteTheDerivationNeverTakes(GameRelease release)
    {
        var expected = Sweep(release, (t, p) => t.Name is "Cell" or "Worldspace" && TypedAsChildMajor(p)).ToList();

        Assert.True(expected.Count > 0, "Expected the sweep to find slots; a sweep that found nothing would agree with an empty derivation.");
        Assert.Equal(expected, DerivedEmbeddedSlots(release).ToList());
    }

    [Theory]
    [InlineData(GameRelease.Fallout4)]
    [InlineData(GameRelease.SkyrimSE)]
    [InlineData(GameRelease.Starfield)]
    public void TheChildFields_AlsoNameTheMembersReachingChildRecordsThroughTheGamesNestedGroups(GameRelease release)
    {
        var module = GameModule(release);
        var expected = Sweep(release, (_, p) => TypedAsChildMajor(p) || ReachesChildMajorThroughAPlainClassLikeAWorldspacesBlocks(p.PropertyType, module, [])).ToList();

        Assert.NotEmpty(expected);
        Assert.Equal(expected, DerivedChildFields(release).Order().ToList());
    }

    [Theory]
    [InlineData(GameRelease.Fallout4)]
    [InlineData(GameRelease.SkyrimSE)]
    [InlineData(GameRelease.Starfield)]
    public void EveryEmbeddedSlotsElement_IsAMajorRecordByMutagensOwnReckoning(GameRelease release)
    {
        var mod = ModFactory.Activator(ModKey.FromFileName("Sweep.esp"), release);
        var nestedGroupsWhichMutagenRefusesToEnumerateAsRecords = DerivedChildFields(release).Except(Sweep(release, (_, p) => TypedAsChildMajor(p))).ToList();

        Assert.NotEmpty(nestedGroupsWhichMutagenRefusesToEnumerateAsRecords);
        Assert.Empty(DerivedEmbeddedSlots(release).Where(slot => !EnumeratesAsMajorRecordsByMutagensOwnRegistration(mod, ElementOf(release, slot.Parent, slot.Member))).Select(slot => slot.Parent + "." + slot.Member));
        Assert.Empty(nestedGroupsWhichMutagenRefusesToEnumerateAsRecords.Where(slot => EnumeratesAsMajorRecordsByMutagensOwnRegistration(mod, ElementOf(release, slot.Parent, slot.Member))).Select(slot => slot.Parent + "." + slot.Member));
    }

    [Fact]
    public void ACell_EmbedsItsPersistentReferences_ByItsClassNameAndByItsTable()
    {
        var fallout4 = RecordTypes.For(GameRelease.Fallout4);

        Assert.True(fallout4.IsEmbeddedSlot("Cell", "Persistent"));
        Assert.True(fallout4.IsEmbeddedSlot("cell", "Persistent"));
    }

    [Theory]
    [InlineData("Quest", "DialogTopics")]
    [InlineData("Quest", "DialogBranches")]
    [InlineData("Quest", "Scenes")]
    [InlineData("DialogTopic", "Responses")]
    public void AQuestsAndATopicsChildren_AreNotEmbedded_SinceTheFormatGivesEachAFileOfItsOwn(string container, string slot)
    {
        var fallout4 = RecordTypes.For(GameRelease.Fallout4);

        Assert.Contains(slot, fallout4.ChildSlotsOf(container));
        Assert.False(fallout4.IsEmbeddedSlot(container, slot));
    }

    private static bool EnumeratesAsMajorRecordsByMutagensOwnRegistration(IMod mod, Type element)
    {
        try
        {
            return mod.EnumerateMajorRecords(element).Count() >= 0;
        }
        catch (ArgumentException)
        {
            return false;
        }
    }

    private static Type ElementOf(GameRelease release, string parent, string slot)
    {
        var property = RecordClasses(release).First(t => t.Name == parent).GetProperty(slot)
            ?? throw new InvalidOperationException($"Expected '{parent}' to declare property '{slot}'.");
        return property.PropertyType.IsGenericType
            ? property.PropertyType.GetGenericArguments()[0]
            : property.PropertyType;
    }

    private static IEnumerable<(string Parent, string Member)> DerivedChildFields(GameRelease release) =>
        RecordClasses(release).SelectMany(t => RecordTypes.For(release).ChildSlotsOf(t.Name).Select(f => (t.Name, f)));

    private static IOrderedEnumerable<(string Parent, string Member)> DerivedEmbeddedSlots(GameRelease release) =>
        Sweep(release, (t, p) => RecordTypes.For(release).IsEmbeddedSlot(t.Name, p.Name));

    private static IOrderedEnumerable<(string Parent, string Member)> Sweep(GameRelease release, Func<Type, PropertyInfo, bool> holdsChildren) =>
        RecordClasses(release)
            .SelectMany(t => t.GetProperties().Where(p => holdsChildren(t, p)).Select(p => (t.Name, p.Name)))
            .Order();

    private static Assembly GameModule(GameRelease release) => Assembly.Load($"Mutagen.Bethesda.{release.ToCategory()}");

    private static IEnumerable<Type> RecordClasses(GameRelease release)
    {
        var module = GameModule(release);
        return module.GetTypes()
            .Where(type => type.IsInterface && typeof(IMajorRecordGetter).IsAssignableFrom(type))
            .Select(getter => ConcreteForByMutagensIStemGetterNamingConvention(module, getter))
            .OfType<Type>()
            .Where(type => type.IsClass && !type.IsAbstract && type.IsPublic);
    }

    private static Type? ConcreteForByMutagensIStemGetterNamingConvention(Assembly module, Type getterType) =>
        getterType.Name is ['I', .. var stem] && stem.EndsWith("Getter", StringComparison.Ordinal)
            ? module.GetType($"{getterType.Namespace}.{stem[..^"Getter".Length]}")
            : null;

    private static bool TypedAsChildMajor(PropertyInfo property) =>
        typeof(IMajorRecordGetter).IsAssignableFrom(property.PropertyType)
        || (property.PropertyType.IsGenericType
            && !IsFormLinkAReferenceNotContainment(property.PropertyType)
            && property.PropertyType.GetGenericArguments().Any(typeof(IMajorRecordGetter).IsAssignableFrom));

    private static bool ReachesChildMajorThroughAPlainClassLikeAWorldspacesBlocks(Type type, Assembly module, HashSet<Type> seen)
    {
        if (!seen.Add(type) || IsFormLinkAReferenceNotContainment(type)) return false;
        if (typeof(IMajorRecordGetter).IsAssignableFrom(type)) return true;
        if (type.IsGenericType) return type.GetGenericArguments().Any(a => ReachesChildMajorThroughAPlainClassLikeAWorldspacesBlocks(a, module, seen));
        return type.Assembly == module
            && type.GetProperties().Any(p => ReachesChildMajorThroughAPlainClassLikeAWorldspacesBlocks(p.PropertyType, module, seen));
    }

    private static bool IsFormLinkAReferenceNotContainment(Type type) =>
        type.IsGenericType && type.GetGenericTypeDefinition().Name.Contains("FormLink", StringComparison.Ordinal);
}
