using System.Text.Json;
using System.Text.Json.Nodes;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.Commands.Edits;
using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Strings;
using Noggog;
using static MEditService.Commands.Tests.TestSupport.Envelopes;
using static MEditService.Commands.Tests.TestSupport.LoadOrderOfPlugins;
using Skyrim = Mutagen.Bethesda.Skyrim;

namespace MEditService.Commands.Tests;

public sealed class CopyAsNewContainerTests : IDisposable
{
    private readonly ContainerCopyFixture _fixture = ContainerCopyFixture.Create();

    public void Dispose() => _fixture.Dispose();

    private IReadOnlyList<JsonElement> Responses(string topicFormKey) => Held(topicFormKey, nameof(DialogTopic.Responses));

    private IReadOnlyList<JsonElement> Held(string containerFormKey, string slot)
    {
        var container = SourceModTree.DocumentFile(_fixture.DestinationModFolder, _fixture.DestinationPlugin, containerFormKey).Require();
        var folder = Path.Combine(_fixture.DestinationModFolder, Path.GetDirectoryName(container).Require(), slot);
        return Directory.Exists(folder)
            ? [.. Directory.EnumerateFiles(folder, "*.json", SearchOption.AllDirectories).Order(StringComparer.Ordinal)
                .Select(file => JsonDocument.Parse(File.ReadAllText(file)).RootElement)]
            : [];
    }

    private static string Member(JsonElement response, string name) => response.GetProperty(name).GetString().Require();

    [Fact]
    public void CopyAsNewRecord_OnAResponseLinkingItsSibling_LeavesTheLinkAtTheOriginal()
    {
        var result = _fixture.CopyHandler.CopySync([new RecordAt(_fixture.SourcePlugin, _fixture.Response2.ToString())], CopyMode.New, [_fixture.DestinationPlugin], replace: false);

        result.OnlyLanded();
        var landed = Assert.Single(Responses(_fixture.DialogTopic.ToString()));
        Assert.Equal(_fixture.Response1.ToString(), Member(landed, "PreviousDialog"));
    }

    [Fact]
    public void CopyAsNewRecord_OnAQuest_LandsANewQuestUnderAFreshFormKey_WithoutItsTopics()
    {
        var result = _fixture.CopyHandler.CopySync([new RecordAt(_fixture.SourcePlugin, _fixture.Quest.ToString())], CopyMode.New, [_fixture.DestinationPlugin], replace: false);

        var newFormKey = result.OnlyLanded().Require();
        Assert.EndsWith(ContainerCopyFixture.DestinationPluginName, newFormKey, StringComparison.OrdinalIgnoreCase);

        var document = _fixture.Document(_fixture.DestinationPlugin, newFormKey);
        Assert.NotNull(document);
        Assert.Equal(ContainerCopyFixture.QuestEditorId + "DUPLICATE001", document.EditorId);

        var questText = _fixture.DocumentCarrying(_fixture.DestinationPlugin, ContainerCopyFixture.QuestEditorId + "DUPLICATE001").Body;
        Assert.DoesNotContain(ContainerCopyFixture.DialogTopicEditorId, questText, StringComparison.Ordinal);
        Assert.DoesNotContain(ContainerCopyFixture.SceneEditorId, questText, StringComparison.Ordinal);
    }
}

public sealed class PluginHeaderCopyTests
{
    [Theory]
    [InlineData(CopyMode.Override, true)]
    [InlineData(CopyMode.Override, false)]
    [InlineData(CopyMode.New, true)]
    [InlineData(CopyMode.New, false)]
    public void APluginHeader_IsNeverCopied_WhicheverPluginLoadsFirst(CopyMode mode, bool intoTheEarlier)
    {
        using var two = TwoModReferenceFixture.Create();
        var (from, into) = intoTheEarlier ? (two.ReferencerPlugin, two.TargetPlugin) : (two.TargetPlugin, two.ReferencerPlugin);
        var before = SourceModTree.Records(two.ModFolderOf(into), into);

        var refused = two.CopyHandler.CopySync([new RecordAt(from, PluginHeader.IdentityOf(from.Name).FormKey)], mode, [into], replace: mode == CopyMode.Override).OnlyRefused();

        Assert.StartsWith($"000000:{from.Name} cannot be read", refused.Message, StringComparison.Ordinal);
        Assert.Equal(before, SourceModTree.Records(two.ModFolderOf(into), into));
    }
}

public sealed class CopyAsNewTests
{
    [Fact]
    public void CopyRecordAsNewRecord_AllocatesAFreeFormKey_AndLandsAsAWorkingTreeRecordInTheDestination()
    {
        using var mod = CopyFixture.Create();
        var sourceBefore = mod.SourcePluginBytes();

        var result = mod.CopyHandler.CopySync([new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString())], CopyMode.New, [mod.DestinationPlugin], replace: false);

        var newFormKey = result.OnlyLanded().Require();
        Assert.NotEqual(mod.SourceNpc.ToString(), newFormKey);
        Assert.EndsWith(":" + CopyFixture.DestinationPluginName, newFormKey, StringComparison.Ordinal);

        var document = mod.Document(mod.DestinationPlugin, newFormKey);
        Assert.NotNull(document);
        Assert.Equal(CopyFixture.SourceNpcEditorId + "DUPLICATE001", document.EditorId);

        Assert.Equal(sourceBefore, mod.SourcePluginBytes());
    }

    [Fact]
    public void CopyRecordAsNewRecord_WhenTheDestinationAlreadyHoldsTheDerivedName_InAnyCase_SkipsToTheNextCounter()
    {
        using var mod = CopyFixture.Create();
        Assert.True(mod.EditHandler.Set(
            mod.DestinationPlugin, mod.DestinationNpc.ToString(), "EditorID",
            JsonDocument.Parse("\"SOURCENPCDUPLICATE001\"").RootElement).Applied);

        var result = mod.CopyHandler.CopySync([new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString())], CopyMode.New, [mod.DestinationPlugin], replace: false);

        Assert.Equal(CopyFixture.SourceNpcEditorId + "DUPLICATE002", mod.Document(mod.DestinationPlugin, result.OnlyLanded().Require()).Require().EditorId);
    }

    [Fact]
    public void CopyRecordAsNewRecord_WhenTheSourceHasNoEditorID_TheCopyHasNone()
    {
        using var mod = CopyFixture.Create();

        var result = mod.CopyHandler.CopySync([new RecordAt(mod.SourcePlugin, mod.SourceNpcWithNoEditorId.ToString())], CopyMode.New, [mod.DestinationPlugin], replace: false);

        Assert.Null(mod.Document(mod.DestinationPlugin, result.OnlyLanded().Require()).Require().EditorId);
    }

    [Fact]
    public void CopyRecordAsNewRecord_RemapsASelfReference_OntoTheNewFormKey_NotTheOriginal()
    {
        using var mod = CopyFixture.Create();

        var result = mod.CopyHandler.CopySync([new RecordAt(mod.SourcePlugin, mod.SelfLinkingFaction.ToString())], CopyMode.New, [mod.DestinationPlugin], replace: false);

        var newFormKey = result.OnlyLanded().Require();
        var document = mod.Document(mod.DestinationPlugin, newFormKey);
        Assert.NotNull(document);
        Assert.Contains(newFormKey, document.Body, StringComparison.Ordinal);
        Assert.DoesNotContain(mod.SelfLinkingFaction.ToString(), document.Body, StringComparison.Ordinal);
    }

    public static TheoryData<string, Func<ContainerCopyFixture, FormKey>> CellsAndWorldspaces => new()
    {
        { "a cell", fixture => fixture.InteriorCell },
        { "a worldspace", fixture => fixture.Worldspace },
    };

    [Theory]
    [MemberData(nameof(CellsAndWorldspaces))]
    public void CopyRecordAsNewRecord_Refuses_WhenTheSourceIsACellOrAWorldspace_PermanentlyDisallowed(string _, Func<ContainerCopyFixture, FormKey> source)
    {
        using var fixture = ContainerCopyFixture.Create();

        var result = fixture.CopyHandler.CopySync([new RecordAt(fixture.SourcePlugin, source(fixture).ToString())], CopyMode.New, [fixture.DestinationPlugin], replace: false);
        var refused = result.OnlyRefused();

        Assert.Equal(RecordEditRefusal.CopyAsNewRecordDisallowedForType, refused.Refusal);
    }
}

public sealed class CopyAsOverrideContainerTests
{
    [Fact]
    public void CopyRecordAsOverride_OfAPersistentCellIntoAWorldspaceWhosePersistentCellIsAnother_IsRefusedAsASlotHeldByAnotherRecordAndWritesNothing()
    {
        using var fixture = ContainerCopyFixture.Create();
        fixture.CopyHandler.CopySync([new RecordAt(fixture.SourcePlugin, fixture.Worldspace.ToString())], CopyMode.Override, [fixture.DestinationPlugin], replace: false).OnlyLanded();
        SourceEdits.Rewrite<Worldspace>(
            SourceModTree.Repository(fixture.DestinationModFolder, fixture.DestinationPlugin), fixture.DestinationPlugin,
            new RecordIdentity(fixture.Worldspace.ToString(), "wrld", ContainerCopyFixture.WorldspaceEditorId),
            GameRelease.Fallout4,
            worldspace => worldspace.TopCell = new Cell(FormKey.Factory($"0ABCDE:{ContainerCopyFixture.DestinationPluginName}"), Fallout4Release.Fallout4));
        var before = TreeSnapshot.Of(fixture.DestinationModFolder);

        var result = fixture.CopyHandler.CopySync([new RecordAt(fixture.SourcePlugin, fixture.TopCell.ToString())], CopyMode.Override, [fixture.DestinationPlugin], replace: false);

        var refused = result.OnlyRefused();
        Assert.Equal(RecordEditRefusal.ChildSlotHeldByAnotherRecord, refused.Refusal);
        Assert.Contains("holds another record where the copy puts one", refused.Message, StringComparison.Ordinal);
        Assert.Contains(ContainerCopyFixture.DestinationPluginName, refused.Message, StringComparison.Ordinal);
        Assert.Equal(before, TreeSnapshot.Of(fixture.DestinationModFolder));
    }

    public static TheoryData<string, Func<ContainerCopyFixture, (FormKey Child, FormKey Container)>> ChildrenSelectedBeforeTheirContainers => new()
    {
        { "an exterior cell before its worldspace", f => (f.ExteriorCell, f.Worldspace) },
        { "a topic before its quest", f => (f.DialogTopic, f.Quest) },
    };

    [Theory]
    [MemberData(nameof(ChildrenSelectedBeforeTheirContainers))]
    public void CopyRecordAsOverride_OfAChildSelectedBeforeItsContainer_LandsBoth_ContainerFirst(
        string _, Func<ContainerCopyFixture, (FormKey Child, FormKey Container)> selected)
    {
        using var fixture = ContainerCopyFixture.Create();
        var (child, container) = selected(fixture);

        var result = fixture.CopyHandler.CopySync(
            [new RecordAt(fixture.SourcePlugin, child.ToString()), new RecordAt(fixture.SourcePlugin, container.ToString())],
            CopyMode.Override, [fixture.DestinationPlugin], replace: false);

        Assert.Empty(result.Refused);
        Assert.Equal(2, result.Applied.Count);
        Assert.NotNull(fixture.Document(fixture.DestinationPlugin, container.ToString()));
        Assert.NotNull(fixture.Document(fixture.DestinationPlugin, child.ToString()));
    }

    [Fact]
    public void CopyRecordAsOverride_OnAnInteriorCell_Succeeds_OwnFieldsLand_EmbeddedSlotsEmpty()
    {
        using var fixture = ContainerCopyFixture.Create();

        var result = fixture.CopyHandler.CopySync([new RecordAt(fixture.SourcePlugin, fixture.InteriorCell.ToString())], CopyMode.Override, [fixture.DestinationPlugin], replace: false);

        result.OnlyLanded();

        var document = fixture.Document(fixture.DestinationPlugin, fixture.InteriorCell.ToString());
        Assert.NotNull(document);
        Assert.Equal(ContainerCopyFixture.InteriorCellEditorId, document.EditorId);
        Assert.Contains(
            $"\"WaterHeight\": {ContainerCopyFixture.InteriorCellWaterHeight:0.0}",
            fixture.DocumentCarrying(fixture.DestinationPlugin, ContainerCopyFixture.InteriorCellEditorId).Body,
            StringComparison.Ordinal);

        Assert.Null(fixture.Document(fixture.DestinationPlugin, fixture.PersistentRef.ToString()));
        Assert.Null(fixture.Document(fixture.DestinationPlugin, fixture.TemporaryRef.ToString()));

        var text = fixture.DocumentCarrying(fixture.DestinationPlugin, ContainerCopyFixture.InteriorCellEditorId).Body;
        Assert.DoesNotContain(ContainerCopyFixture.PersistentRefEditorId, text, StringComparison.Ordinal);
        Assert.DoesNotContain(ContainerCopyFixture.TemporaryRefEditorId, text, StringComparison.Ordinal);
    }

    [Fact]
    public void CopyRecordAsOverride_OnAPlacedReference_WhenDestinationAlreadyOverridesTheCell_AppendsWithoutPartialFormingTheCell()
    {
        using var fixture = ContainerCopyFixture.Create();
        var service = fixture.CopyHandler;
        service.CopySync([new RecordAt(fixture.SourcePlugin, fixture.InteriorCell.ToString())], CopyMode.Override, [fixture.DestinationPlugin], replace: false).OnlyLanded();

        var result = service.CopySync([new RecordAt(fixture.SourcePlugin, fixture.PersistentRef.ToString())], CopyMode.Override, [fixture.DestinationPlugin], replace: false);

        result.OnlyLanded();
        var child = fixture.Document(fixture.DestinationPlugin, fixture.PersistentRef.ToString());
        Assert.NotNull(child);
        Assert.Equal(ContainerCopyFixture.PersistentRefEditorId, child.EditorId);

        var cellText = fixture.DocumentCarrying(fixture.DestinationPlugin, ContainerCopyFixture.InteriorCellEditorId).Body;
        Assert.Contains(ContainerCopyFixture.PersistentRefEditorId, cellText, StringComparison.Ordinal);
        Assert.DoesNotContain(ContainerCopyFixture.TemporaryRefEditorId, cellText, StringComparison.Ordinal);

        Assert.False(fixture.Document(fixture.DestinationPlugin, fixture.InteriorCell.ToString()).Require().IsPartialForm());
    }

    [Fact]
    public void CopyRecordAsOverride_OnAGenuineExteriorPlacedReference_CopiesTheWorldspaceAndCellInWithTheirFields_WhenDestinationHasNeither()
    {
        using var fixture = ContainerCopyFixture.Create();

        var result = fixture.CopyHandler.CopySync([new RecordAt(fixture.SourcePlugin, fixture.ExteriorPersistentRef.ToString())], CopyMode.Override, [fixture.DestinationPlugin], replace: false);

        result.OnlyLanded();

        var worldspace = fixture.Document(fixture.DestinationPlugin, fixture.Worldspace.ToString()).Require();
        Assert.True(worldspace.IsPartialForm());
        Assert.Equal(ContainerCopyFixture.WorldspaceEditorId, worldspace.EditorId);

        var cell = fixture.Document(fixture.DestinationPlugin, fixture.ExteriorCell.ToString());
        Assert.NotNull(cell);
        Assert.False(cell.IsPartialForm());
        Assert.Equal(ContainerCopyFixture.ExteriorCellEditorId, cell.EditorId);

        var placed = fixture.Document(fixture.DestinationPlugin, fixture.ExteriorPersistentRef.ToString());
        Assert.NotNull(placed);
        Assert.Equal(ContainerCopyFixture.ExteriorPersistentRefEditorId, placed.EditorId);

        var cellText = fixture.DocumentCarrying(fixture.DestinationPlugin, ContainerCopyFixture.ExteriorPersistentRefEditorId).Body;
        Assert.Contains(ContainerCopyFixture.ExteriorPersistentRefEditorId, cellText, StringComparison.Ordinal);
        Assert.DoesNotContain(ContainerCopyFixture.ExteriorTemporaryRefEditorId, cellText, StringComparison.Ordinal);
        Assert.Null(fixture.Document(fixture.DestinationPlugin, fixture.ExteriorTemporaryRef.ToString()));

        fixture.AssertDestinationCellSitsAt(
            fixture.ExteriorCell.ToString(), ContainerCopyFixture.ExteriorCellEditorId,
            ContainerCopyFixture.ExteriorBlockX, ContainerCopyFixture.ExteriorBlockY, ContainerCopyFixture.ExteriorSubX, ContainerCopyFixture.ExteriorSubY);
        Assert.Contains(
            $"\"{ContainerCopyFixture.ExteriorGridX}, {ContainerCopyFixture.ExteriorGridY}\"",
            cell.Body, StringComparison.Ordinal);
    }

    [Fact]
    public async Task APlacedReferenceCopiedIntoAPluginLackingItsWorldspace_CompilesUnderAnExteriorBlockAndSubBlock()
    {
        using var fixture = ContainerCopyFixture.Create();
        fixture.CopyHandler.CopySync(
            [new RecordAt(fixture.SourcePlugin, fixture.ExteriorPersistentRef.ToString())], CopyMode.Override, [fixture.DestinationPlugin], replace: false)
            .OnlyLanded();

        var compiled = (await fixture.CompileHandler.CompileAsync([fixture.DestinationPlugin])).Value();

        Assert.Empty(compiled.Refused);
        using var written = Fallout4Mod.CreateFromBinaryOverlay(
            Path.Combine(fixture.DestinationModFolder, ContainerCopyFixture.DestinationPluginName), Fallout4Release.Fallout4);
        var block = Assert.Single(Assert.Single(written.Worldspaces).SubCells);
        Assert.Equal(
            (GroupTypeEnum.ExteriorCellBlock, GroupTypeEnum.ExteriorCellSubBlock),
            (block.GroupType, Assert.Single(block.Items).GroupType));
    }

    [Fact]
    public void CopyRecordAsOverride_OnAGenuineExteriorCellItself_CopiesTheWorldspaceInWithItsFields_CellLandsOwnFieldsOnly()
    {
        using var fixture = ContainerCopyFixture.Create();

        var result = fixture.CopyHandler.CopySync([new RecordAt(fixture.SourcePlugin, fixture.ExteriorCell.ToString())], CopyMode.Override, [fixture.DestinationPlugin], replace: false);

        result.OnlyLanded();

        var worldspace = fixture.Document(fixture.DestinationPlugin, fixture.Worldspace.ToString()).Require();
        Assert.True(worldspace.IsPartialForm());
        Assert.Equal(ContainerCopyFixture.WorldspaceEditorId, worldspace.EditorId);

        var cell = fixture.Document(fixture.DestinationPlugin, fixture.ExteriorCell.ToString());
        Assert.NotNull(cell);
        Assert.Equal(ContainerCopyFixture.ExteriorCellEditorId, cell.EditorId);
        Assert.False(cell.IsPartialForm());

        Assert.Null(fixture.Document(fixture.DestinationPlugin, fixture.ExteriorPersistentRef.ToString()));
        Assert.Null(fixture.Document(fixture.DestinationPlugin, fixture.ExteriorTemporaryRef.ToString()));

        fixture.AssertDestinationCellSitsAt(
            fixture.ExteriorCell.ToString(), ContainerCopyFixture.ExteriorCellEditorId,
            ContainerCopyFixture.ExteriorBlockX, ContainerCopyFixture.ExteriorBlockY, ContainerCopyFixture.ExteriorSubX, ContainerCopyFixture.ExteriorSubY);
    }

    private static string DestinationFile(ContainerCopyFixture fixture, FormKey record) =>
        SourceModTree.DocumentFile(fixture.DestinationModFolder, fixture.DestinationPlugin, record.ToString()).Require();

    private static string FolderOf(ContainerCopyFixture fixture, FormKey container, string slot) =>
        Path.Combine(Path.GetDirectoryName(DestinationFile(fixture, container)).Require(), slot) + Path.DirectorySeparatorChar;

    [Fact]
    public void CopyingATopicAsOverride_IntoAPluginLackingItsQuest_CopiesTheQuestIn_AndLandsTheTopicWithEmptyResponses()
    {
        using var fixture = ContainerCopyFixture.Create();

        var result = fixture.CopyHandler.CopySync([new RecordAt(fixture.SourcePlugin, fixture.DialogTopic.ToString())], CopyMode.Override, [fixture.DestinationPlugin], replace: false);

        result.OnlyLanded();
        var copiedQuest = fixture.Document(fixture.DestinationPlugin, fixture.Quest.ToString()).Require();
        Assert.True(copiedQuest.IsPartialForm());
        Assert.Equal(ContainerCopyFixture.QuestEditorId, copiedQuest.EditorId);
        var topic = fixture.Document(fixture.DestinationPlugin, fixture.DialogTopic.ToString());
        Assert.NotNull(topic);
        Assert.Equal(ContainerCopyFixture.DialogTopicEditorId, topic.Require().EditorId);
        Assert.Null(fixture.Document(fixture.DestinationPlugin, fixture.Response1.ToString()));
        Assert.False(JsonDocument.Parse(topic.Body).RootElement.TryGetProperty("Responses", out _));
    }

    public static TheoryData<string, Func<ContainerCopyFixture>> Sources => new()
    {
        { "read from the plugin file", ContainerCopyFixture.Create },
        { "read from the plugin source", ContainerCopyFixture.CreateWithCompiledPluginSource },
    };

    [Theory]
    [MemberData(nameof(Sources))]
    public void CopyingAResponseAsOverride_IntoAPluginLackingItsTopicAndQuest_CopiesBothIn_EachIntoItsContainersFolder(
        string _, Func<ContainerCopyFixture> source)
    {
        using var fixture = source();

        var result = fixture.CopyHandler.CopySync([new RecordAt(fixture.SourcePlugin, fixture.Response2.ToString())], CopyMode.Override, [fixture.DestinationPlugin], replace: false);

        result.OnlyLanded();
        var quest = fixture.Document(fixture.DestinationPlugin, fixture.Quest.ToString());
        Assert.NotNull(quest);
        Assert.True(quest.Require().IsPartialForm());
        Assert.Equal(ContainerCopyFixture.QuestEditorId, quest.EditorId);
        var topic = fixture.Document(fixture.DestinationPlugin, fixture.DialogTopic.ToString());
        Assert.NotNull(topic);
        Assert.True(topic.Require().IsPartialForm());
        Assert.Equal(ContainerCopyFixture.DialogTopicEditorId, topic.EditorId);
        Assert.StartsWith(FolderOf(fixture, fixture.Quest, "DialogTopics"), DestinationFile(fixture, fixture.DialogTopic), StringComparison.Ordinal);
        Assert.StartsWith(FolderOf(fixture, fixture.DialogTopic, "Responses"), DestinationFile(fixture, fixture.Response2), StringComparison.Ordinal);
    }
}

public sealed class CopyAsOverrideLocalizedTests
{
    private const string EnglishName = "The Big Door";
    private const string FrenchName = "La Grande Porte";

    public sealed class LocalizedSourceCopy : TestInstance
    {
        private readonly PluginAddress _source;
        private readonly PluginAddress _destination;

        internal LocalizedSourceCopy(bool destinationLocalized, bool doorNamedInStringsLanguage = true, bool cellNamedInStringsLanguage = true)
            : base(stringsLanguage: Language.French)
        {
            var sourceMod = new Fallout4Mod(ModKey.FromFileName("Localized.esm"), Fallout4Release.Fallout4) { UsingLocalization = true };
            var door = sourceMod.Doors.AddNew("MainDoor");
            door.Name = new TranslatedString(Language.English, [
                new KeyValuePair<Language, string>(Language.English, EnglishName),
                doorNamedInStringsLanguage
                    ? new KeyValuePair<Language, string>(Language.French, FrenchName)
                    : new KeyValuePair<Language, string>(Language.German, "Das Grosse Tor"),
            ]);
            var cell = new Cell(sourceMod)
            {
                EditorID = "MainCell",
                Name = new TranslatedString(Language.English, [
                    new KeyValuePair<Language, string>(Language.English, EnglishName),
                    cellNamedInStringsLanguage
                        ? new KeyValuePair<Language, string>(Language.French, FrenchName)
                        : new KeyValuePair<Language, string>(Language.German, "Die Grosse Zelle"),
                ]),
            };
            var placedObject = new PlacedObject(sourceMod) { EditorID = "MainRef", Position = new P3Float(1f, 2f, 3f), Scale = 1f };
            cell.Persistent.Add(placedObject);
            sourceMod.AddInteriorCells(cell);
            (MainDoor, MainCell, MainRef) = (door.FormKey, cell.FormKey, placedObject.FormKey);
            _source = Add(sourceMod, "LocalizedMod", compiledPlugin: false);

            var destinationMod = new Fallout4Mod(ModKey.FromFileName("Destination.esp"), Fallout4Release.Fallout4)
            {
                UsingLocalization = destinationLocalized,
            };
            if (destinationLocalized) destinationMod.Doors.AddNew("OtherDoor").Name = new TranslatedString(Language.French, "Une Autre Porte");
            _destination = Add(destinationMod, "DestinationMod");
        }

        internal FormKey MainDoor { get; }
        internal FormKey MainCell { get; }
        internal FormKey MainRef { get; }

        internal CopyRecordResult CopyOverride(params FormKey[] records) =>
            CopyHandler.CopySync([.. records.Select(record => new RecordAt(_source, record.ToString()))], CopyMode.Override, [_destination], replace: false);

        internal void DeleteTheSourcesStringsFiles() => Directory.Delete(Path.Combine(ModFolderOf(_source), "Strings"), recursive: true);

        internal SourceDocument? InDestination(FormKey record) => SourceModTree.Document(ModFolderOf(_destination), _destination, record.ToString());
    }

    public static TheoryData<string, bool, Func<LocalizedSourceCopy, (FormKey Copied, FormKey Landed)>> Copies => new()
    {
        { "a record into a plugin that is not localized", false, copy => (copy.MainDoor, copy.MainDoor) },
        { "a child into a plugin that is not localized, its copied-in container", false, copy => (copy.MainRef, copy.MainCell) },
        { "a record into a localized plugin", true, copy => (copy.MainDoor, copy.MainDoor) },
    };

    [Theory]
    [MemberData(nameof(Copies))]
    public void CopyRecordAsOverride_FromALocalizedSource_LandsTheStringsLanguageValueAlone_UnlessTheDestinationIsLocalized(
        string _, bool destinationLocalized, Func<LocalizedSourceCopy, (FormKey Copied, FormKey Landed)> records)
    {
        using var copy = new LocalizedSourceCopy(destinationLocalized);
        var (copied, landed) = records(copy);

        copy.CopyOverride(copied).OnlyLanded();

        var body = copy.InDestination(landed).Require().Body;
        Assert.Equal(
            (true, destinationLocalized, destinationLocalized),
            (body.Contains(FrenchName, StringComparison.Ordinal), body.Contains(EnglishName, StringComparison.Ordinal), body.Contains("\"Values\"", StringComparison.Ordinal)));
    }

    [Fact]
    public void CopyRecordAsOverride_OfAStringWithNoTextInTheStringsLanguage_RefusesNamingTheFieldAndWritesNothing()
    {
        using var copy = new LocalizedSourceCopy(destinationLocalized: false, doorNamedInStringsLanguage: false);

        var refused = Assert.Single(copy.CopyOverride(copy.MainCell, copy.MainDoor).Refused);

        Assert.Equal(RecordEditRefusal.NoTextInStringsLanguage, refused.Refusal);
        Assert.Contains("Name", refused.Message, StringComparison.Ordinal);
        Assert.Contains("French", refused.Message, StringComparison.Ordinal);
        Assert.Null(copy.InDestination(copy.MainDoor));
    }

    [Fact]
    public void CopyRecordAsOverride_OfAChildWhoseContainerHasAStringWithNoTextInTheStringsLanguage_RefusesTheChildAndWritesNothing()
    {
        using var copy = new LocalizedSourceCopy(destinationLocalized: false, cellNamedInStringsLanguage: false);

        var refused = Assert.Single(copy.CopyOverride(copy.MainRef).Refused);

        Assert.Equal(RecordEditRefusal.NoTextInStringsLanguage, refused.Refusal);
        Assert.Null(copy.InDestination(copy.MainCell));
    }

    [Fact]
    public void CopyRecordAsOverride_FromASourceMissingItsStringsFiles_RefusesNamingTheMissingFileAndWritesNothing()
    {
        using var copy = new LocalizedSourceCopy(destinationLocalized: false);
        copy.DeleteTheSourcesStringsFiles();

        var refused = Assert.Single(copy.CopyOverride(copy.MainDoor).Refused);

        Assert.Contains("Localized.esm", refused.Message, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("strings file", refused.Message, StringComparison.Ordinal);
        Assert.Null(copy.InDestination(copy.MainDoor));
    }
}

public sealed class CopyAsOverrideTests
{
    [Fact]
    public void CopyRecordAsOverride_FromANonCompiledPluginSource_LandsUnderTheSameFormKey()
    {
        using var mod = CopyFixture.Create();
        var sourceBefore = mod.SourcePluginBytes();

        var result = mod.CopyHandler.CopySync([new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString())], CopyMode.Override, [mod.DestinationPlugin], replace: false);

        result.OnlyLanded();

        var document = mod.Document(mod.DestinationPlugin, mod.SourceNpc.ToString());
        Assert.NotNull(document);
        Assert.Equal(CopyFixture.SourceNpcEditorId, document.EditorId);

        Assert.Equal(sourceBefore, mod.SourcePluginBytes());
    }

    [Fact]
    public void CopyRecordAsOverride_FromACompiledPluginSource_ReadsItsCurrentDocument()
    {
        using var mod = CopyFixture.Create(initSource: true);
        var original = mod.Document(mod.SourcePlugin, mod.SourceNpc.ToString()).Require();
        mod.Overwrite(mod.SourcePlugin, original with { Body = original.Body.Replace(CopyFixture.SourceNpcEditorId, "MutatedOnDisk") });

        var result = mod.CopyHandler.CopySync([new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString())], CopyMode.Override, [mod.DestinationPlugin], replace: false);

        result.OnlyLanded();
        Assert.Contains(
            "MutatedOnDisk", mod.Document(mod.DestinationPlugin, mod.SourceNpc.ToString()).Require().Body, StringComparison.Ordinal);
    }
}

public sealed class CopyContainerPartialFormTests : IDisposable
{
    private const float WaterHeight = 5f;

    private readonly LoadOrderOfPlugins _plugins = new();

    public void Dispose() => _plugins.Dispose();

    private static Cell Cell(Fallout4Mod mod, string editorId, int flags = 0) =>
        new(mod) { EditorID = editorId, WaterHeight = WaterHeight, MajorRecordFlagsRaw = flags };

    private static PlacedObject Placed(Fallout4Mod mod) =>
        new(mod) { EditorID = "CopiedRef", Position = new P3Float(1f, 2f, 3f), Scale = 1f };

    private JsonObject CopyIn(Fallout4Mod source, FormKey child, FormKey container)
    {
        var destination = Plugin("Dest.esp", _ => { });
        _plugins.Load((source, false), (destination, true));
        _plugins.CopyHandler.CopySync(
            [new RecordAt(Address(source), child.ToString())], CopyMode.Override, [Address(destination)], replace: false).OnlyLanded();
        return JsonNode.Parse(_plugins.Text(destination, container)).Require().AsObject();
    }

    private static (Fallout4Mod Source, FormKey Placed, FormKey Document, FormKey Cell) Interior(string plugin, int flags)
    {
        FormKey cell = default, placed = default;
        var source = Plugin(plugin, mod =>
        {
            var interior = Cell(mod, "InteriorCell", flags);
            var reference = Placed(mod);
            interior.Persistent.Add(reference);
            mod.AddInteriorCells(interior);
            (cell, placed) = (interior.FormKey, reference.FormKey);
        });
        return (source, placed, cell, cell);
    }

    private static (Fallout4Mod Source, FormKey Placed, FormKey Document, FormKey Cell) Exterior(int flags, Func<Cell, IList<IPlaced>> slot)
    {
        FormKey cell = default, placed = default;
        var source = Plugin("Fallout4.esm", mod =>
        {
            var worldspace = new Worldspace(mod) { EditorID = "World" };
            var exterior = Cell(mod, "ExteriorCell", flags);
            exterior.Grid = new CellGrid { Point = new P2Int(2, 3) };
            var reference = Placed(mod);
            slot(exterior).Add(reference);
            worldspace.SubCells.Add(CellBlocks.Exterior(exterior));
            mod.Worldspaces.Add(worldspace);
            (cell, placed) = (exterior.FormKey, reference.FormKey);
        });
        return (source, placed, cell, cell);
    }

    private static (Fallout4Mod Source, FormKey Placed, FormKey Document, FormKey Cell) PersistentCellOfAWorldspace()
    {
        FormKey worldspaceKey = default, placed = default, topCell = default;
        var source = Plugin("Fallout4.esm", mod =>
        {
            var worldspace = new Worldspace(mod) { EditorID = "World" };
            var top = Cell(mod, "TopCell");
            var reference = Placed(mod);
            top.Temporary.Add(reference);
            worldspace.TopCell = top;
            mod.Worldspaces.Add(worldspace);
            (worldspaceKey, placed, topCell) = (worldspace.FormKey, reference.FormKey, top.FormKey);
        });
        return (source, placed, worldspaceKey, topCell);
    }

    public static TheoryData<string, Func<(Fallout4Mod, FormKey, FormKey, FormKey)>, Func<JsonObject, JsonObject>, float?, int?> CopiedInCells => new()
    {
        { "a temporary exterior cell of Fallout4.esm, a full override", () => Exterior(0, cell => cell.Temporary), cell => cell, WaterHeight, null },
        { "a persistent exterior cell of Fallout4.esm, a partial form", () => Exterior(PersistentFlag.Bit, cell => cell.Persistent), cell => cell, null, PartialFormFlag.Bit },
        {
            "a worldspace's persistent cell of Fallout4.esm without the persistent flag, a partial form",
            PersistentCellOfAWorldspace, worldspace => worldspace["TopCell"].Require().AsObject(), null, PartialFormFlag.Bit
        },
        { "an interior cell of Fallout4.esm, a partial form", () => Interior("Fallout4.esm", CompressedFlag.Bit), cell => cell, null, PartialFormFlag.Bit },
        { "an interior cell of another plugin, a full override", () => Interior("DLCRobot.esm", 0), cell => cell, WaterHeight, null },
    };

    [Theory]
    [MemberData(nameof(CopiedInCells))]
    public void ACellCopiedInAroundAChild_IsAPartialForm_OnlyWhereXEditWouldMakeOne(
        string _, Func<(Fallout4Mod, FormKey, FormKey, FormKey)> source, Func<JsonObject, JsonObject> cellIn, float? waterHeight, int? partialFormFlag)
    {
        var (mod, placed, document, cellKey) = source();

        var cell = cellIn(CopyIn(mod, placed, document));

        Assert.Equal(
            (cellKey.ToString(), waterHeight, partialFormFlag),
            (cell["FormKey"]?.GetValue<string>(), cell["WaterHeight"]?.GetValue<float>(), cell["MajorRecordFlagsRaw"]?.GetValue<int>() & PartialFormFlag.Bit));
    }
}

public sealed class CopyContainerVisibleCopyTests : IDisposable
{
    private const float BaseWaterHeight = 5f;
    private const float PartialWaterHeight = 1f;
    private const float LaterWaterHeight = 9f;

    private static readonly FormKey BaseCell = new(ModKey.FromFileName("Base.esm"), 0x800);
    private static readonly FormKey BaseStatic = new(ModKey.FromFileName("Base.esm"), 0x801);
    private static readonly FormKey LaterStatic = new(ModKey.FromFileName("Later.esm"), 0x800);

    private readonly LoadOrderOfPlugins _plugins = new();
    private FormKey _ref;

    public void Dispose() => _plugins.Dispose();

    private static Cell CellOf(FormKey formKey, string editorId, float waterHeight, int flags = 0) =>
        new(formKey, Fallout4Release.Fallout4) { EditorID = editorId, WaterHeight = waterHeight, MajorRecordFlagsRaw = flags };

    private Fallout4Mod SourceWithARefInTheCell(string name, float waterHeight, int flags) => Plugin(name, mod =>
    {
        var cell = CellOf(BaseCell, "SourceCell", waterHeight, flags);
        var placed = new PlacedObject(mod) { EditorID = "CopiedRef", Position = new P3Float(1f, 2f, 3f), Scale = 1f };
        _ref = placed.FormKey;
        cell.Persistent.Add(placed);
        mod.AddInteriorCells(cell);
    });

    private static Fallout4Mod MasteringThrough(string name, FormKey held) =>
        Plugin(name, mod => mod.Statics.Add(new Static(held, Fallout4Release.Fallout4) { EditorID = name + "Static" }));

    private JsonObject DestinationCell(Fallout4Mod destination) =>
        JsonNode.Parse(_plugins.Text(destination, BaseCell)).Require().AsObject();

    private void CopyRefIntoDestination(Fallout4Mod source, Fallout4Mod destination)
    {
        var result = _plugins.CopyHandler.CopySync([new RecordAt(Address(source), _ref.ToString())], CopyMode.Override, [Address(destination)], replace: false);
        result.OnlyLanded();
    }

    [Fact]
    public void ACopiedInContainer_WhoseSourceCopyIsPartialForm_CarriesTheFieldsOfTheDestinationsMasterCopy()
    {
        var destination = MasteringThrough("Dest.esp", BaseStatic);
        var source = SourceWithARefInTheCell("Source.esp", PartialWaterHeight, PartialFormFlag.Bit);
        var master = Plugin("Base.esm", mod =>
        {
            mod.AddInteriorCells(CellOf(BaseCell, "BaseCell", BaseWaterHeight));
            mod.Statics.Add(new Static(BaseStatic, Fallout4Release.Fallout4) { EditorID = "BaseStatic" });
        });
        _plugins.Load((master, false), (source, false), (destination, true));

        CopyRefIntoDestination(source, destination);

        var cell = DestinationCell(destination);
        Assert.Equal("BaseCell", cell["EditorID"].Require().GetValue<string>());
        Assert.Equal(BaseWaterHeight, cell["WaterHeight"].Require().GetValue<float>());
        Assert.False(cell.ContainsKey("MajorRecordFlagsRaw"));
        Assert.Equal(_ref.ToString(), Assert.Single(cell["Persistent"].Require().AsArray()).Require()["FormKey"].Require().GetValue<string>());
    }

    public static TheoryData<string, Func<LoadOrderEntry, LoadOrderEntry>, string, float> DestinationLines => new()
    {
        { "a destination with a line, judged: its master's copy", entry => entry, "LaterCell", LaterWaterHeight },
        { "a destination with no line, not judged: the source's copy", entry => entry with { Line = null }, "SourceCell", BaseWaterHeight },
    };

    [Theory]
    [MemberData(nameof(DestinationLines))]
    public void ACopiedInContainer_CarriesTheFieldsOfADestinationMasterThatLoadsAfterTheSource_OnlyWhereTheDestinationHasALine(
        string _, Func<LoadOrderEntry, LoadOrderEntry> listing, string editorId, float waterHeight)
    {
        var master = Plugin("Later.esm", mod =>
        {
            mod.AddInteriorCells(CellOf(BaseCell, "LaterCell", LaterWaterHeight));
            mod.Statics.Add(new Static(LaterStatic, Fallout4Release.Fallout4) { EditorID = "LaterStatic" });
        });
        var source = SourceWithARefInTheCell("Source.esm", BaseWaterHeight, 0);
        var destination = MasteringThrough("Dest.esp", LaterStatic);
        _plugins.Load((source, false), (master, false), (destination, true));
        _plugins.Relist(Address(destination), listing);

        CopyRefIntoDestination(source, destination);

        var cell = DestinationCell(destination);
        Assert.Equal(
            (editorId, waterHeight),
            (cell["EditorID"].Require().GetValue<string>(), cell["WaterHeight"].Require().GetValue<float>()));
    }

    [Fact]
    public void ACopiedInContainer_IgnoresADestinationMasterThatLoadsBeforeTheSource()
    {
        var master = Plugin("Base.esm", mod =>
        {
            mod.AddInteriorCells(CellOf(BaseCell, "BaseCell", BaseWaterHeight));
            mod.Statics.Add(new Static(BaseStatic, Fallout4Release.Fallout4) { EditorID = "BaseStatic" });
        });
        var source = SourceWithARefInTheCell("Source.esp", PartialWaterHeight, 0);
        var destination = MasteringThrough("Dest.esp", BaseStatic);
        _plugins.Load((master, false), (source, false), (destination, true));

        CopyRefIntoDestination(source, destination);

        var cell = DestinationCell(destination);
        Assert.Equal("SourceCell", cell["EditorID"].Require().GetValue<string>());
        Assert.Equal(PartialWaterHeight, cell["WaterHeight"].Require().GetValue<float>());
    }
}

public sealed class CopyOfAPluginNoBuildHasMadeTests
{
    [Fact]
    public void ACopyOfItsRecord_ReadsItFromItsPluginSource()
    {
        using var unbuilt = new PluginNoBuildHasMade();

        var copied = unbuilt.Service.GetRequiredService<CopyRecordChangesHandler>()
            .CopySync([new RecordAt(unbuilt.Plugin, unbuilt.Race.ToString())], CopyMode.New, [unbuilt.Plugin], replace: false).OnlyLanded().Require();

        Assert.Contains("\"UnbuiltRaceDUPLICATE001\"", SourceModTree.Body(unbuilt.Folder, unbuilt.Plugin, copied), StringComparison.Ordinal);
    }
}

public sealed class CopyOfAPluginWhoseMasterNoBuildHasMadeTests
{
    [Fact]
    public void ACopyOfItsRecord_ReadsItByTheStyleItsMastersPluginSourceDeclares()
    {
        using var instance = new ScratchDirectory("medit-master-unbuilt-copy-");
        var data = Directory.CreateDirectory(Path.Combine(instance.Path, "Data")).FullName;
        var (masterPath, childPath) = LightMasterAndChild.Write(data);
        File.Delete(masterPath);
        var (source, master, index) = LightMasterNoBuildHasMade.In(instance.Path);
        var holder = new LoadOrderHolder();
        holder.Apply(SnapshotPlugins.Snapshot(data, instance.Path, GameRelease.Starfield,
            [new LoadOrderEntry(LightMasterAndChild.Child.FileName, childPath, PluginOrigin.DataDirectory, 0, Enabled: true, Winning: true)],
            modSources: [source]));

        var copied = TestEditService.Over(holder, index: index.Queries).GetRequiredService<CopyRecordChangesHandler>()
            .CopySync(
                [new RecordAt(new PluginAddress(LightMasterAndChild.Child.FileName, PluginOrigin.DataDirectory), LightMasterAndChild.Weapon.ToString())],
                CopyMode.New, [master.Key], replace: false)
            .OnlyLanded().Require();

        Assert.Contains("\"LightWeaponOverrideDUPLICATE001\"", SourceModTree.Body(source.Folder, master.Key, copied), StringComparison.Ordinal);
    }
}

public sealed class CopyRecordChangesHandlerTests
{
    [Fact]
    public void CopyingTwoRecordsIntoTwoDestinations_WhereOneIsNonCompiledPlugin_LandsInTheCompiledPluginOne_AndAnswersPerItem()
    {
        using var mod = CopyFixture.Create();
        var npc = new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString());
        var faction = new RecordAt(mod.SourcePlugin, mod.SelfLinkingFaction.ToString());

        var result = mod.CopyHandler.CopySync([npc, faction], CopyMode.Override, [mod.DestinationPlugin, mod.SourcePlugin], replace: false);

        Assert.Equal(
            [new CopyItem(npc, mod.DestinationPlugin), new CopyItem(faction, mod.DestinationPlugin)],
            result.Applied.Select(applied => new CopyItem(applied.Record, applied.Destination)));
        Assert.Equal(
            [new CopyItem(npc, mod.SourcePlugin), new CopyItem(faction, mod.SourcePlugin)],
            result.Refused.Select(refused => refused.Item));
        Assert.All(result.Refused, refused => Assert.Equal(RecordEditRefusal.PluginNotBuiltPlugin, refused.Refusal));
    }

    [Fact]
    public void Copying_ARecordTheSourcePluginDoesNotHold_IsRefusedAsNotFound()
    {
        using var mod = CopyFixture.Create();

        var result = mod.CopyHandler.CopySync([new RecordAt(mod.SourcePlugin, $"ABCDEF:{CopyFixture.SourcePluginName}")], CopyMode.Override, [mod.DestinationPlugin], replace: false);

        Assert.Equal(RecordEditRefusal.RecordNotFound, result.OnlyRefused().Refusal);
    }

    [Fact]
    public void CopyingAsOverride_OfARecordTheDestinationsTreeUsesButNoRecordAnswersTo_RefusesIt_AndTheOthersLand()
    {
        using var mod = CopyFixture.Create();
        var npc = new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString());
        var faction = new RecordAt(mod.SourcePlugin, mod.SelfLinkingFaction.ToString());
        TreeTampering.NameInAnUnplaceableChild(mod.DestinationModFolder, mod.DestinationPlugin, mod.SourceNpc.ToString());

        var result = mod.CopyHandler.CopySync([npc, faction], CopyMode.Override, [mod.DestinationPlugin], replace: false);

        Assert.Equal([new CopyItem(faction, mod.DestinationPlugin)], result.Applied.Select(applied => new CopyItem(applied.Record, applied.Destination)));
        var refused = Assert.Single(result.Refused);
        Assert.Equal(new CopyItem(npc, mod.DestinationPlugin), refused.Item);
        Assert.Equal(RecordEditRefusal.FormKeyCollision, refused.Refusal);
    }

    [Fact]
    public void CopyingAsOverride_IntoTheRecordsOwnPlugin_WritesNothing_AndIsNoRefusal()
    {
        using var mod = CopyFixture.Create(initSource: true);
        var npc = new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString());
        LeaveTextTheCodecWouldRespell(mod);
        var before = SourceModTree.Records(mod.SourceModFolder, mod.SourcePlugin);

        var result = mod.CopyHandler.CopySync([npc], CopyMode.Override, [mod.SourcePlugin], replace: false);

        Assert.Equal([new CopyItem(npc, mod.SourcePlugin)], result.Applied.Select(applied => new CopyItem(applied.Record, applied.Destination)));
        Assert.Empty(result.Refused);
        Assert.Equal(before, SourceModTree.Records(mod.SourceModFolder, mod.SourcePlugin));
    }

    private static void LeaveTextTheCodecWouldRespell(CopyFixture mod)
    {
        var npc = mod.Document(mod.SourcePlugin, mod.SourceNpc.ToString()).Require();
        mod.Overwrite(mod.SourcePlugin, npc with { Body = npc.Body + "\n\n" });
    }

    [Fact]
    public void ARecordAndADestinationNamedTwice_AreCopiedOnce()
    {
        using var mod = CopyFixture.Create();
        var npc = new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString());
        var sameDestination = new PluginAddress(
            mod.DestinationPlugin.Name.ToUpperInvariant(), mod.DestinationPlugin.Origin);

        var result = mod.CopyHandler.CopySync([npc, npc], CopyMode.New, [mod.DestinationPlugin, sameDestination], replace: false);

        Assert.Single(result.Applied);
        Assert.Empty(result.Refused);
    }

    [Fact]
    public async Task CopyingAsNew_WithReplace_RefusesTheSelection_AndWritesNothing()
    {
        using var mod = CopyFixture.Create();
        var npc = new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString());
        var before = SourceModTree.Records(mod.DestinationModFolder, mod.DestinationPlugin);

        var refusal = (await mod.CopyHandler.CopyRecords([npc], CopyMode.New, [mod.DestinationPlugin], replace: true)).WholeSelectionRefusal();

        Assert.Equal(RecordEditRefusal.InvalidEnvelope, refusal.Refusal);
        Assert.Equal(before, SourceModTree.Records(mod.DestinationModFolder, mod.DestinationPlugin));
    }

    [Fact]
    public void CopyChanges_AnswerTheDestinationsDocuments_AndWriteNothing()
    {
        using var mod = CopyFixture.Create();
        var npc = new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString());
        var before = SourceModTree.Records(mod.DestinationModFolder, mod.DestinationPlugin);

        var result = mod.CopyHandler.CopyChangesSync([npc], CopyMode.Override, [mod.DestinationPlugin], replace: false);

        var changes = Assert.Single(result.Applied);
        Assert.NotEmpty(changes.Documents);
        Assert.All(changes.Documents, document => Assert.StartsWith(mod.DestinationModFolder, document.Path, StringComparison.Ordinal));
        Assert.Equal(before, SourceModTree.Records(mod.DestinationModFolder, mod.DestinationPlugin));
    }

    [Fact]
    public void CopyChanges_OfACompiledPluginSourcesRecord_CarryTheSourcesUnsavedText()
    {
        using var mod = CopyFixture.Create(initSource: true);
        var npc = mod.Document(mod.SourcePlugin, mod.SourceNpc.ToString()).Require();
        var unsaved = new DocumentChange(
            TreeTampering.FileOf(mod.SourceModFolder, mod.SourcePlugin, npc.Identity),
            npc.Body.Replace(CopyFixture.SourceNpcEditorId, "UnsavedNpc", StringComparison.Ordinal));

        mod.Unsaved.Typed(unsaved);

        var result = mod.CopyHandler.CopyChangesSync(
            [new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString())], CopyMode.Override, [mod.DestinationPlugin], replace: false);

        var changes = Assert.Single(result.Applied);
        Assert.Contains(changes.Documents, document => document.Text.Contains("UnsavedNpc", StringComparison.Ordinal));
    }

    [Fact]
    public void CopyingTwoRecordsAsNewIntoOneDestination_DrawsEachItsOwnFormKey_FromTheOnesBeforeIt()
    {
        using var mod = CopyFixture.Create();
        var records = new[] { mod.SourceNpc, mod.SelfLinkingFaction }.Select(key => new RecordAt(mod.SourcePlugin, key.ToString())).ToList();

        var result = mod.CopyHandler.CopyChangesSync(records, CopyMode.New, [mod.DestinationPlugin], replace: false);

        var drawn = result.Applied.Select(applied => applied.NewFormKey).ToList();
        Assert.Equal(2, drawn.Distinct().Count());
    }
}

public sealed class CopyReplaceTests : IDisposable
{
    private readonly ContainerCopyFixture _fixture = ContainerCopyFixture.Create();

    public void Dispose() => _fixture.Dispose();

    private CopyRecordResult CopyAsOverride(bool replace, params FormKey[] records) =>
        _fixture.CopyHandler.CopySync(
            [.. records.Select(record => new RecordAt(_fixture.SourcePlugin, record.ToString()))], CopyMode.Override, [_fixture.DestinationPlugin], replace);

    [Fact]
    public void CopyAsOverride_OnARecordTheDestinationHolds_WithoutReplace_IsRefusedNamingTheDestination_AndWritesNothing()
    {
        var flatNpc = _fixture.FlatNpc.ToString();
        CopyAsOverride(replace: false, _fixture.FlatNpc).OnlyLanded();
        Assert.True(_fixture.EditHandler.Set(_fixture.DestinationPlugin, flatNpc, "HeightMax", Json("0.75")).Applied);
        var held = _fixture.Document(_fixture.DestinationPlugin, flatNpc).Require().Body;

        var refused = CopyAsOverride(replace: false, _fixture.FlatNpc).OnlyRefused();

        Assert.Equal(RecordEditRefusal.DestinationHoldsRecord, refused.Refusal);
        Assert.Contains(ContainerCopyFixture.DestinationPluginName, refused.Message, StringComparison.Ordinal);
        Assert.Equal(held, _fixture.Document(_fixture.DestinationPlugin, flatNpc).Require().Body);
    }

    public static TheoryData<string, Func<ContainerCopyFixture, FormKey[]>, string, string, string> HeldRecords => new()
    {
        { "an interior cell, holding a reference copied in", f => [f.InteriorCell, f.PersistentRef], ContainerCopyFixture.InteriorCellEditorId, "WaterHeight", "7.0" },
        { "a topic in its quest's document, holding a response copied in", f => [f.DialogTopic, f.Response1], ContainerCopyFixture.QuestEditorId, "Priority", "7.0" },
    };

    [Theory]
    [MemberData(nameof(HeldRecords))]
    public void CopyAsOverride_OnARecordTheDestinationHolds_WithReplace_WritesTheSourcesCopyBackInPlace_KeepingWhatItHolds(
        string _, Func<ContainerCopyFixture, FormKey[]> copiedIn, string carrierEditorId, string member, string edit)
    {
        var record = copiedIn(_fixture)[0];
        Assert.Empty(CopyAsOverride(replace: false, copiedIn(_fixture)).Refused);
        var copied = _fixture.DocumentCarrying(_fixture.DestinationPlugin, carrierEditorId).Body;
        var edited = _fixture.EditHandler.Set(_fixture.DestinationPlugin, record.ToString(), member, Json(edit));
        Assert.True(edited.Applied, edited.Message);

        CopyAsOverride(replace: true, record).OnlyLanded();

        Assert.Equal(copied, _fixture.DocumentCarrying(_fixture.DestinationPlugin, carrierEditorId).Body);
    }
}

public sealed class CopyUnderrideTests : IDisposable
{
    private readonly LoadOrderOfPlugins _plugins = new();
    private readonly Fallout4Mod _destination = Plugin("Dest.esp", _ => { });
    private readonly Fallout4Mod _referenced = Plugin("Ref.esp", mod => mod.Keywords.AddNew("RefKeyword"));
    private readonly Fallout4Mod _patch;
    private readonly FormKey _npc;

    public CopyUnderrideTests()
    {
        var game = Plugin("Fallout4.esm", mod => mod.Npcs.AddNew("GameNpc"));
        _npc = game.Npcs.First().FormKey;
        _patch = Plugin("Patch.esp", mod => mod.Npcs.Add(new Npc(_npc, Fallout4Release.Fallout4)
        {
            EditorID = "GameNpc",
            Keywords = [new FormLink<IKeywordGetter>(_referenced.Keywords.First().FormKey)],
        }));
        _plugins.Load((game, false), (_destination, true), (_referenced, false), (_patch, false));
    }

    public void Dispose() => _plugins.Dispose();

    private CopyRecordResult CopyThePatchsNpcIntoTheDestination() =>
        _plugins.CopyHandler.CopySync([new RecordAt(Address(_patch), _npc.ToString())], CopyMode.Override, [Address(_destination)], replace: false);

    [Fact]
    public void CopyingAsOverride_IntoAPluginThatLoadsBeforeAPluginHoldingARecordTheCopyReferences_IsRefused_NamingIt()
    {
        var refused = CopyThePatchsNpcIntoTheDestination().OnlyRefused();

        Assert.Equal(RecordEditRefusal.UnderrideDestination, refused.Refusal);
        Assert.Contains("Ref.esp", refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void APluginHoldingARecordTheCopyReferences_WithNoLine_IsNotJudged()
    {
        _plugins.Relist(Address(_referenced), entry => entry with { Line = null });

        CopyThePatchsNpcIntoTheDestination().OnlyLanded();
    }
}

public sealed class ExteriorCellCopyRollbackTests
{
    [Theory]
    [InlineData(CopyMode.Override, false)]
    [InlineData(CopyMode.Override, true)]
    [InlineData(CopyMode.New, true)]
    public void ACopyThatMintsTheWorldspace_AndFailsOnTheCell_LeavesTheDestinationTreeAsItWas(CopyMode mode, bool ofAPlacedReference)
    {
        using var fixture = ContainerCopyFixture.CreateWithCompiledPluginSource();
        var cell = new RecordIdentity(fixture.ExteriorCell.ToString(), "cell", ContainerCopyFixture.ExteriorCellEditorId);
        TreeTampering.BlockWriteAsPlacedIn(
            fixture.SourceModFolder, fixture.SourcePlugin, cell, fixture.DestinationModFolder, fixture.DestinationPlugin);
        var destinationTree = PluginSourceRoot.In(fixture.DestinationModFolder, fixture.DestinationPlugin.Name);
        var before = TreeSnapshot.Of(destinationTree);

        var copied = ofAPlacedReference ? fixture.ExteriorPersistentRef : fixture.ExteriorCell;
        var result = fixture.CopyHandler.CopySync(
            [new RecordAt(fixture.SourcePlugin, copied.ToString())], mode, [fixture.DestinationPlugin], replace: false);

        Assert.Equal(RecordEditRefusal.SourceAccessFailed, Assert.Single(result.Refused).Refusal);
        Assert.Equal(before, TreeSnapshot.Of(destinationTree));
    }
}

public sealed class LoadOrderReloadedMidCopyTests : IDisposable
{
    private readonly LoadOrderOfPlugins _plugins = new();

    public void Dispose() => _plugins.Dispose();

    [Fact]
    public void CopyingARefWhoseCellTheDestinationLacks_WhenTheLoadOrderIsReplacedOnceTheSourceIsRead_CarriesTheCellTheSourcesLoadOrderShowsIt()
    {
        var cellKey = new FormKey(ModKey.FromFileName("Base.esm"), 0x800);
        var staticKey = new FormKey(ModKey.FromFileName("Base.esm"), 0x801);
        var master = Plugin("Base.esm", mod =>
        {
            mod.AddInteriorCells(new Cell(cellKey, Fallout4Release.Fallout4) { EditorID = "BaseCell" });
            mod.Statics.Add(new Static(staticKey, Fallout4Release.Fallout4) { EditorID = "BaseStatic" });
        });
        var placed = new FormKey(ModKey.FromFileName("Source.esp"), 0x900);
        var source = Plugin("Source.esp", mod =>
        {
            var cell = new Cell(cellKey, Fallout4Release.Fallout4) { EditorID = "SourceCell", MajorRecordFlagsRaw = (int)PartialFormFlag.Bit };
            cell.Persistent.Add(new PlacedObject(placed, Fallout4Release.Fallout4) { EditorID = "CopiedRef" });
            mod.AddInteriorCells(cell);
        });
        var destination = Plugin("Dest.esp", mod => mod.Statics.Add(new Static(staticKey, Fallout4Release.Fallout4) { EditorID = "DestStatic" }));
        _plugins.Load((master, false), (source, false), (destination, true));
        var handler = TestEditService.Over(_plugins.Holder, adapter: new DroppingAPluginOnTheFirstRead(_plugins.Holder, Address(master)))
            .GetRequiredService<CopyRecordChangesHandler>();

        handler.CopySync([new RecordAt(Address(source), placed.ToString())], CopyMode.Override, [Address(destination)], replace: false)
            .OnlyLanded();

        Assert.Equal("BaseCell", JsonNode.Parse(_plugins.Text(destination, cellKey))?["EditorID"]?.GetValue<string>());
    }
}

public sealed class NotActivePluginCopyTests
{
    [Fact]
    public void CopyingAsOverride_IntoTheOverriddenCopyOfAFileName_LandsInThatCopy()
    {
        using var mod = OverriddenAndUnlistedFixture.Create();

        var result = mod.CopyHandler.CopySync(
            [new RecordAt(mod.CopySourcePlugin, mod.CopySourceNpc.ToString())], CopyMode.Override, [mod.OverriddenPlugin], replace: false);

        result.OnlyLanded();
        Assert.NotNull(mod.Document(mod.OverriddenPlugin, mod.CopySourceNpc.ToString()));
    }

    [Fact]
    public void CopyingFromAnOverriddenPlugin_IntoAWinningPlugin_Lands()
    {
        using var mod = OverriddenAndUnlistedFixture.Create();

        var result = mod.CopyHandler.CopySync(
            [new RecordAt(mod.OverriddenPlugin, mod.OverriddenNpc.ToString())], CopyMode.Override, [mod.DestinationPlugin], replace: false);

        result.OnlyLanded();
        Assert.NotNull(mod.Document(mod.DestinationPlugin, mod.OverriddenNpc.ToString()));
    }
}

public sealed class ParseFailedCopyRefusalTests : IDisposable
{
    private static readonly string UnreadablePerk = MisshapedPerkPlugin.FormKey;
    private const string Diagnosis = "did not have expected parameter type flag";

    private readonly LoadOrderOfPlugins _mod = new();
    private readonly PluginAddress _sourcePlugin;
    private readonly PluginAddress _destinationPlugin;

    public ParseFailedCopyRefusalTests()
    {
        var source = Plugin(MisshapedPerkPlugin.FileName, _ => { });
        var destination = Plugin("Destination.esp", _ => { });
        _mod.Load((Plugin("Fallout4.esm", _ => { }), false), (source, false), (destination, true));
        _mod.Rewrite(source, path => File.WriteAllBytes(path, MisshapedPerkPlugin.Plugin.Bytes));
        (_sourcePlugin, _destinationPlugin) = (Address(source), Address(destination));
    }

    public void Dispose() => _mod.Dispose();

    [Fact]
    public void CopyRecordAsOverride_OfAParseFailedRecord_IsRefusedWithItsDiagnosis_AndWritesNothing()
    {
        var result = _mod.CopyHandler.CopySync([new RecordAt(_sourcePlugin, UnreadablePerk)], CopyMode.Override, [_destinationPlugin], replace: false);

        var refused = result.OnlyRefused();
        Assert.Equal(RecordEditRefusal.RecordParseFailed, refused.Refusal);
        Assert.Contains(
            $"{UnreadablePerk} ({MisshapedPerkPlugin.EditorId}) — {PluginDiagnosis.UnknownClass}:", refused.Message, StringComparison.Ordinal);
        Assert.Contains(Diagnosis, refused.Message, StringComparison.Ordinal);
        Assert.Empty(_mod.ChangedFormKeys(_destinationPlugin));
        Assert.Null(_mod.Document(_destinationPlugin, UnreadablePerk));
    }
}

public sealed class ScriptRecordCopyTests
{
    private static RecordEditResult Copy(CopyFixture mod, CopyMode mode, PluginAddress destination) =>
        mod.ScriptCopyHandler.Copy(new RecordAt(mod.SourcePlugin, mod.SourceNpc.ToString()), mode, destination, replace: false, CancellationToken.None)
            .GetAwaiter().GetResult().AsResult();

    [Fact]
    public void ACopyAsOverride_IsWrittenToTheDestinationsTree()
    {
        using var mod = CopyFixture.Create();

        var outcome = Copy(mod, CopyMode.Override, mod.DestinationPlugin);

        Assert.True(outcome.Applied, outcome.Message);
        Assert.Equal(mod.SourceNpc.ToString(), outcome.NewFormKey);
        Assert.NotNull(mod.Document(mod.DestinationPlugin, mod.SourceNpc.ToString()));
    }

    [Fact]
    public void ACopyAsNew_IsWrittenToTheDestinationsTree_AndAnswersTheNewFormKey()
    {
        using var mod = CopyFixture.Create();

        var outcome = Copy(mod, CopyMode.New, mod.DestinationPlugin);

        Assert.True(outcome.Applied, outcome.Message);
        Assert.NotEqual(mod.SourceNpc.ToString(), outcome.NewFormKey.Require());
        Assert.NotNull(mod.Document(mod.DestinationPlugin, outcome.NewFormKey.Require()));
    }

    [Fact]
    public void ACopyIntoANonCompiledPlugin_IsRefused()
    {
        using var mod = CopyFixture.Create();

        var outcome = Copy(mod, CopyMode.New, mod.SourcePlugin);

        Assert.Equal(RecordEditRefusal.PluginNotBuiltPlugin, outcome.Refusal);
    }
}

public sealed class SkyrimInteriorCellCopyTests : TestInstance
{
    private const string MasterName = "Master.esm";
    private const string CompiledPluginName = "CompiledPlugin.esp";

    private readonly FormKey _masterInteriorCell;
    private readonly FormKey _masterPlaced;
    private readonly PluginAddress _compiledPlugin;

    public SkyrimInteriorCellCopyTests()
        : base(GameRelease.SkyrimSE)
    {
        var master = new Skyrim.SkyrimMod(ModKey.FromFileName(MasterName), Skyrim.SkyrimRelease.SkyrimSE);
        var interior = new Skyrim.Cell(master) { EditorID = "MasterInterior", WaterHeight = 5f };
        var placed = new Skyrim.PlacedObject(master) { EditorID = "MasterPlaced", Placement = new Skyrim.Placement { Position = new P3Float(1, 2, 3) } };
        interior.Persistent.Add(placed);
        master.Cells.Records.Add(Interior(interior));
        (_masterInteriorCell, _masterPlaced) = (interior.FormKey, placed.FormKey);
        Add(master, "MasterMod", compiledPlugin: false);

        var compiledPlugin = new Skyrim.SkyrimMod(ModKey.FromFileName(CompiledPluginName), Skyrim.SkyrimRelease.SkyrimSE);
        _compiledPlugin = Add(compiledPlugin, "SourceMod");
    }

    private static Skyrim.CellBlock Interior(Skyrim.Cell cell)
    {
        var subBlock = new Skyrim.CellSubBlock { BlockNumber = 0, GroupType = Skyrim.GroupTypeEnum.InteriorCellSubBlock };
        subBlock.Cells.Add(cell);
        var block = new Skyrim.CellBlock { BlockNumber = 0, GroupType = Skyrim.GroupTypeEnum.InteriorCellBlock };
        block.SubBlocks.Add(subBlock);
        return block;
    }

    [Fact]
    public void AnInteriorCellOfAMasterOtherThanSkyrimEsm_CopiedInAroundAChild_IsAPartialForm()
    {
        CopyHandler.CopySync(
            [new RecordAt(new PluginAddress(MasterName, "MasterMod"), _masterPlaced.ToString())], CopyMode.Override, [_compiledPlugin], replace: false)
            .OnlyLanded();

        var copied = JsonNode.Parse(SourceModTree.Body(ModFolderOf(_compiledPlugin), _compiledPlugin, _masterInteriorCell.ToString())).Require();
        Assert.NotEqual(0, copied["MajorRecordFlagsRaw"].Require().GetValue<int>() & PartialFormFlag.Bit);
        Assert.Null(copied["WaterHeight"]);
    }
}

public sealed class UnreadableCopySourceTests : IDisposable
{
    private readonly ContainerCopyFixture _mod = ContainerCopyFixture.CreateWithCompiledPluginSource();

    public void Dispose() => _mod.Dispose();

    private void MakeNoJsonDocument(FormKey formKey)
    {
        var document = _mod.Document(_mod.SourcePlugin, formKey.ToString()).Require();
        TestAdapters.SourceModOf(TestMod.Of(_mod.SourcePlugin, _mod.SourceModFolder), GameRelease.Fallout4).Require()
            .Put(_mod.SourcePlugin, document with { Body = document.Body.Replace('{', '[') }).Wrote();
    }

    [Fact]
    public void CopyAsOverride_OfARecordTwoDocumentsOfItsSourceClaim_IsRefusedAsAmbiguous_NamingTheClaim_AndWritesNothing()
    {
        var document = _mod.Document(_mod.SourcePlugin, _mod.FlatNpc.ToString()).Require();
        TreeTampering.Duplicate(_mod.SourceModFolder, _mod.SourcePlugin, document.Identity);

        var result = _mod.CopyHandler.CopySync([new RecordAt(_mod.SourcePlugin, _mod.FlatNpc.ToString())], CopyMode.Override, [_mod.DestinationPlugin], replace: false);

        var refused = result.OnlyRefused();
        Assert.Equal(RecordEditRefusal.AmbiguousSourceUnit, refused.Refusal);
        Assert.Contains($"More than one document in this plugin's source tree holds {_mod.FlatNpc}", refused.Message, StringComparison.Ordinal);
        Assert.Empty(_mod.ChangedFormKeys(_mod.DestinationPlugin));
    }

    [Fact]
    public void CopyAsOverride_OfAChildIntoADestinationWhoseContainerDocumentIsNoJsonDocument_IsRefused_AndLeavesItAlone()
    {
        _mod.CopyHandler.CopySync([new RecordAt(_mod.SourcePlugin, _mod.DialogTopic.ToString())], CopyMode.Override, [_mod.DestinationPlugin], replace: false).OnlyLanded();
        var container = _mod.Document(_mod.DestinationPlugin, _mod.Quest.ToString()).Require();
        var file = TreeTampering.FileOf(_mod.DestinationModFolder, _mod.DestinationPlugin, container.Identity);
        var broken = container.Body.Replace('{', '[');
        File.WriteAllText(file, broken);

        var result = _mod.CopyHandler.CopySync([new RecordAt(_mod.SourcePlugin, _mod.Scene.ToString())], CopyMode.Override, [_mod.DestinationPlugin], replace: false);

        var refused = result.OnlyRefused();
        Assert.Equal(RecordEditRefusal.RecordParseFailed, refused.Refusal);
        Assert.Contains($"{ContainerCopyFixture.DestinationPluginName}'s document for {_mod.Quest} is no record document", refused.Message, StringComparison.Ordinal);
        Assert.Equal(broken, File.ReadAllText(file));
    }

    public static TheoryData<Func<ContainerCopyFixture, FormKey>, CopyMode> CopiesReadingTheWorldspace => new()
    {
        { f => f.ExteriorCell, CopyMode.Override },
        { f => f.ExteriorTemporaryRef, CopyMode.New },
    };

    [Theory]
    [MemberData(nameof(CopiesReadingTheWorldspace))]
    public void ACopyReadingAnExteriorCellsWorldspace_WhoseDocumentIsNoJsonDocument_IsRefusedNamingIt_AndWritesNothing(
        Func<ContainerCopyFixture, FormKey> record, CopyMode mode)
    {
        MakeNoJsonDocument(_mod.Worldspace);

        var result = _mod.CopyHandler.CopySync([new RecordAt(_mod.SourcePlugin, record(_mod).ToString())], mode, [_mod.DestinationPlugin], replace: false);

        var refused = result.OnlyRefused();
        Assert.Equal(RecordEditRefusal.RecordParseFailed, refused.Refusal);
        Assert.Contains("' is filed as a record", refused.Message, StringComparison.Ordinal);
        Assert.Empty(_mod.ChangedFormKeys(_mod.DestinationPlugin));
    }
}

public sealed class NoPluginSourceCopyTests
{
    [Fact]
    public void CopyingFromAPlugin_ItsBuiltModsPluginSourceHoldsNoFolderFor_ReadsItsPluginFile()
    {
        using var mod = ContainerCopyFixture.CreateWithCompiledPluginSource();
        Directory.Delete(PluginSourceRoot.In(mod.SourceModFolder, ContainerCopyFixture.SourcePluginName), recursive: true);

        var result = mod.CopyHandler.CopySync([new RecordAt(mod.SourcePlugin, mod.FlatNpc.ToString())], CopyMode.Override, [mod.DestinationPlugin], replace: false);

        result.OnlyLanded();
        Assert.Equal([mod.FlatNpc.ToString()], mod.ChangedFormKeys(mod.DestinationPlugin));
    }
}
