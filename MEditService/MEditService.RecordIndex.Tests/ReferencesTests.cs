using System.Text.Json.Nodes;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;

namespace MEditService.RecordIndex.Tests;

public sealed partial class AbandonedPanelTests
{
    [Fact]
    public void APlacedReferencesReadWhoseCallerLeftWhilePlacingOneCopy_Stops()
    {
        FormKey target = default;
        Build((mod, _) =>
        {
            target = mod.Keywords.AddNew("Target").FormKey;
            foreach (var name in new[] { "One", "Two" })
                mod.Npcs.AddNew(name).Keywords = [new FormLink<IKeywordGetter>(target)];
        }, "Compiled.esp");
        using var left = new CancellationTokenSource();
        var source = new LeavesAtItsFirstRead(TestAdapters.Source(), left, atOver: false);
        using var index = Indexes.Reconciled(Fixture, source: source);
        source.Armed = true;

        Assert.Throws<OperationCanceledException>(() => index.Queries.GetPlacedReferences(target.ToString(), left.Token));
    }
}

public sealed class ChildRecordReferenceTests : IDisposable
{
    private readonly ScatteredFixtureData _fixture;
    private readonly LoadOrderEntry _plugin;
    private readonly string _quest;
    private readonly string _topic;
    private readonly string _global;
    private readonly string _keyword;

    public ChildRecordReferenceTests()
    {
        FormKey quest = default, topic = default, global = default, keyword = default;
        _fixture = new PluginFixtureBuilder("child-refs")
            .WithPlugin("ChildRefs.esp", mod =>
            {
                var counter = mod.Globals.AddNewFloat("Counter");
                counter.Data = 1f;
                global = counter.FormKey;
                keyword = mod.Keywords.AddNew("TopicKeyword").FormKey;
                var q = mod.Quests.AddNew("Owner");
                q.TextDisplayGlobals.Add(new FormLink<IGlobalGetter>(global));
                var t = new DialogTopic(mod) { EditorID = "Inside" };
                t.Keyword.SetTo(keyword);
                q.DialogTopics.Add(t);
                quest = q.FormKey;
                topic = t.FormKey;
            }, origin: "ChildMod")
            .BuildScattered()
            .CompiledPlugin();
        _plugin = _fixture.Plugins.Single();
        (_quest, _topic, _global, _keyword) = (quest.ToString(), topic.ToString(), global.ToString(), keyword.ToString());
    }

    public void Dispose() => _fixture.Dispose();

    private void AssertEachListsOnlyItsOwn(OpenedIndex index)
    {
        Assert.Equal(_quest, Assert.Single(index.Queries.GetReferencesInActiveOrCompiledPlugins(_global).Value()).FormKey);
        Assert.Equal(_topic, Assert.Single(index.Queries.GetReferencesInActiveOrCompiledPlugins(_keyword).Value()).FormKey);
    }

    [Fact]
    public void AQuestAndTheTopicInsideItEachListWhatTheyReference()
    {
        using var index = Indexes.Reconciled(_fixture);

        AssertEachListsOnlyItsOwn(index);
    }

    [Fact]
    public void AnEditedQuestStillListsOnlyWhatItReferences()
    {
        using var index = Indexes.Reconciled(_fixture);
        var committed = index.DocumentOf(_quest, _plugin.Key);

        index.Edit(_plugin, committed, _plugin.SourceTextOf(committed).Replace("Owner", "OwnerEdited", StringComparison.Ordinal));

        Assert.Equal("OwnerEdited", index.DocumentOf(_quest, _plugin.Key).EditorId);
        AssertEachListsOnlyItsOwn(index);
    }
}

public partial class ConditionReferenceTests
{
    private static List<string> ConditionRefPaths(PluginFixtureData fixture, FormKey source, FormKey target)
    {
        using var index = Indexes.Reconciled(fixture);
        return [.. index.Queries.GetReferencesInActiveOrCompiledPlugins(target.ToString()).Value()
            .Where(r => r.FormKey == source.ToString())
            .Select(r => r.FieldPath)
            .Order(StringComparer.Ordinal)];
    }

    [Fact]
    public void AFormParameterIsAReference_AndANumberParameterSharingItsBytesIsNot()
    {
        FormKey cobj = default, quest = default;
        using var fixture = new PluginFixtureBuilder("cond-refs-parameters")
            .WithPlugin("CondRefs.esp", mod =>
            {
                var q = mod.Quests.AddNew("RefQuest");
                quest = q.FormKey;
                var data = new FunctionConditionData
                {
                    Function = Condition.Function.GetStageDone,
                    ParameterTwoNumber = (int)q.FormKey.ID,
                };
                data.ParameterOneRecord.SetTo(q.FormKey);
                var recipe = mod.ConstructibleObjects.AddNew("RefRecipe");
                cobj = recipe.FormKey;
                recipe.Conditions.Add(new ConditionFloat { ComparisonValue = 1f, Data = data });
            })
            .Build();

        Assert.Equal(
            ["Conditions[0].Data.ParameterOneRecord"],
            ConditionRefPaths(fixture, cobj, quest));
    }

    public static TheoryData<Condition.RunOnType, string[]> RunOns => new()
    {
        { Condition.RunOnType.Reference, ["Conditions[0].Data.Reference"] },
        { Condition.RunOnType.Subject, [] },
    };

    [Theory]
    [MemberData(nameof(RunOns))]
    public void TheRunOnReferenceIsAReferenceOnlyUnderTheReferenceRunOn(
        Condition.RunOnType runOn, string[] expected)
    {
        FormKey cobj = default, quest = default;
        using var fixture = new PluginFixtureBuilder($"cond-refs-runon-{runOn}")
            .WithPlugin("CondRunOn.esp", mod =>
            {
                var q = mod.Quests.AddNew("RunOnQuest");
                quest = q.FormKey;
                var data = new FunctionConditionData { Function = Condition.Function.IsSneaking, RunOnType = runOn };
                data.Reference.SetTo(q.FormKey);
                var recipe = mod.ConstructibleObjects.AddNew("RunOnRecipe");
                cobj = recipe.FormKey;
                recipe.Conditions.Add(new ConditionFloat { ComparisonValue = 1f, Data = data });
            })
            .Build();

        Assert.Equal(expected, ConditionRefPaths(fixture, cobj, quest));
    }
}

public class FileReferencesTests
{
    private static readonly PluginAddress Holding = new("Holding.esp", "ModA");

    [Fact]
    public void ACopyThatNamesAFile_IsPlacedAtTheMemberThatNamesItsPathInTheDataFolder_InAnyCaseAndSeparator()
    {
        string naming = "";
        using var plugins = new PluginFixtureBuilder("file-references")
            .WithPlugin(Holding.Name, mod =>
            {
                var holder = mod.TextureSets.AddNew("Holder");
                holder.Diffuse = @"Decals\Stain_d.dds";
                naming = holder.FormKey.ToString();
                mod.TextureSets.AddNew("SameName").Diffuse = @"Other\Stain_d.dds";
            }, origin: Holding.Origin)
            .BuildScattered();
        using var index = Indexes.Reconciled(plugins);

        var placed = index.Queries.GetPlacedFileReferences("textures/DECALS/stain_d.dds").Value();

        var copy = Assert.Single(placed.Copies);
        Assert.Equal((naming, Holding, CopyDocumentKind.Rendered), (copy.FormKey, copy.Plugin, copy.Document.Kind));
        Assert.Equal(@"Decals\\Stain_d.dds", PlacedText.TextAt(index.Queries.GetRenderedDocument(Holding, naming).Value().Require().Text, Assert.Single(copy.Ranges)));
        Assert.Empty(placed.LeftOut);
    }

    [Fact]
    public void ACopyThatCannotBeRead_IsNamedAsUnread_WhateverMessageMutagenGivesIt_AndTheCopiesBesideItStillAnswer()
    {
        var rootedSoMutagensMessageNamesNoFile = OperatingSystem.IsWindows() ? "C:/Other/Stain_d.dds" : "/Other/Stain_d.dds";
        FormKey naming = default, unreadable = default;
        using var fixture = new PluginFixtureBuilder("file-references-unread")
            .WithPlugin(Holding.Name, mod =>
            {
                var holder = mod.TextureSets.AddNew("Holder");
                holder.Diffuse = @"Decals\Stain_d.dds";
                var misplaced = mod.TextureSets.AddNew("Misplaced");
                misplaced.Diffuse = @"Other\Stain_d.dds";
                (naming, unreadable) = (holder.FormKey, misplaced.FormKey);
            }, origin: Holding.Origin)
            .BuildScattered()
            .CompiledPlugin();
        var entry = fixture.Plugins.Single();
        using (var live = Indexes.Reconciled(fixture.DataFolder, fixture.Plugins))
            entry.HandEdit(live.DocumentOf(unreadable.ToString(), entry.Key), @"Other\\Stain_d.dds", rootedSoMutagensMessageNamesNoFile);
        using var index = Indexes.Reconciled(fixture.DataFolder, fixture.Plugins);

        var placed = index.Queries.GetPlacedFileReferences("Textures/Decals/Stain_d.dds").Value();

        var copy = Assert.Single(placed.Copies);
        Assert.Equal(naming.ToString(), copy.FormKey);
        Assert.Equal(@"Decals\\Stain_d.dds", PlacedText.TextAt(File.ReadAllText(copy.Document.Location), Assert.Single(copy.Ranges)));
        Assert.StartsWith($"{unreadable} in {Holding.Name} ({Holding.Origin}): ", Assert.Single(placed.LeftOut));
    }
}

public sealed class LandscapeAndNavmeshReferenceTests : IDisposable
{
    private readonly PluginFixtureData _fixture;
    private readonly string _door;
    private readonly string _texture;
    private readonly string _navmesh;
    private readonly string _landscape;
    private readonly string _infoMap;

    public LandscapeAndNavmeshReferenceTests()
    {
        FormKey door = default, texture = default, navmesh = default, landscape = default, infoMap = default;
        _fixture = new PluginFixtureBuilder("landscape-navmesh-refs")
            .WithPlugin("Base.esm", mod =>
            {
                var ltex = mod.LandscapeTextures.AddNew("Dirt");
                var cell = new Cell(mod) { EditorID = "NavCell" };
                var placedDoor = new PlacedObject(mod) { EditorID = "CellDoor" };
                cell.Persistent.Add(placedDoor);
                var nav = new NavigationMesh(mod)
                {
                    NavmeshGeometry = new NavmeshGeometry
                    {
                        Parent = new CellNavmeshParent { Parent = cell.ToLink() },
                        DoorTriangles = [new DoorTriangle { Door = placedDoor.ToLink() }],
                    },
                };
                cell.NavigationMeshes.Add(nav);
                var land = new Landscape(mod) { Textures = [ltex.ToLink()] };
                cell.Landscape = land;
                var subBlock = new CellSubBlock { BlockNumber = 0 };
                subBlock.Cells.Add(cell);
                var block = new CellBlock { BlockNumber = 0 };
                block.SubBlocks.Add(subBlock);
                mod.Cells.Records.Add(block);

                var navi = mod.NavigationMeshInfoMaps.AddNew("InfoMap");
                navi.MapInfos.Add(new NavigationMapInfo
                {
                    NavigationMesh = nav.ToLink(),
                    LinkedDoors = [new LinkedDoor { Door = placedDoor.ToLink() }],
                    Parent = new NavigationMapInfoCellParent { Cell = cell.ToLink() },
                });

                (door, texture, navmesh, landscape, infoMap) =
                    (placedDoor.FormKey, ltex.FormKey, nav.FormKey, land.FormKey, navi.FormKey);
            })
            .WithPlugin("Patch.esp", (mod, masters) => mod.Cells.Records.Add(masters[0].Cells.Records[0].DeepCopy()))
            .Build();
        (_door, _texture, _navmesh, _landscape, _infoMap) =
            (door.ToString(), texture.ToString(), navmesh.ToString(), landscape.ToString(), infoMap.ToString());
    }

    public void Dispose() => _fixture.Dispose();

    private static List<(string Referrer, string Plugin)> ReferrersOf(OpenedIndex index, string target) =>
        [.. index.Queries.GetReferencesInActiveOrCompiledPlugins(target).Value().Select(r => (r.FormKey, r.Plugin)).Order()];

    [Fact]
    public void ADoorListsTheNavmeshFromEachPluginThatHoldsIt_AndTheInfoMapThatLinksIt()
    {
        using var index = Indexes.Reconciled(_fixture);

        Assert.Equal(
            [.. new[] { (_navmesh, "Base.esm"), (_navmesh, "Patch.esp"), (_infoMap, "Base.esm") }.Order()],
            ReferrersOf(index, _door));
    }

    [Fact]
    public void ALandscapeTextureListsTheLandscapeFromEachPluginThatHoldsIt()
    {
        using var index = Indexes.Reconciled(_fixture);

        Assert.Equal(
            [.. new[] { (_landscape, "Base.esm"), (_landscape, "Patch.esp") }.Order()],
            ReferrersOf(index, _texture));
    }

    [Fact]
    public void ANavmeshListsTheInfoMapThatMapsIt()
    {
        using var index = Indexes.Reconciled(_fixture);

        Assert.Equal([(_infoMap, "Base.esm")], ReferrersOf(index, _navmesh));
    }
}

public sealed partial class ManyRecordsMemoryTests
{
    [Theory]
    [MemberData(nameof(NameLengths))]
    public void CopiesAttachingAScript_ThatNoSortHoldsAtOnce_AreEachAReference(int[] nameLengths)
    {
        using var index = Reconciled(nameLengths);
        var formKeys = nameLengths.Select((_, i) => FormKeyOf(i)).ToList();

        var answer = index.Queries.GetScriptReferences(Script).Value();

        Assert.Equal(
            [.. formKeys.Select(formKey => (formKey, Copier)), .. formKeys.Select(formKey => (formKey, Mastered))],
            answer.Copies.Select(copy => (copy.FormKey, copy.Plugin)));
        Assert.Empty(answer.Unread);
    }
}

public sealed class PlacedReferencesQueryTests : IDisposable
{
    private static readonly PluginAddress Compiled = new("Compiled.esp", "CompiledMod");
    private static readonly PluginAddress Rendered = new("Rendered.esp", "RenderedMod");

    private readonly ScatteredFixtureData _fixture;
    private readonly string _target;
    private readonly string _npc;
    private readonly string _placed;
    private readonly string _renderedNpc;
    private readonly string _selfReferrer;

    public PlacedReferencesQueryTests()
    {
        FormKey target = default, npc = default, placed = default, renderedNpc = default, selfReferrer = default;
        _fixture = new PluginFixtureBuilder("placed-references")
            .WithPlugin(Compiled.Name, mod =>
            {
                target = mod.Keywords.AddNew("Target").FormKey;
                var referrer = mod.Npcs.AddNew("Referrer");
                referrer.Keywords = [new FormLink<IKeywordGetter>(target), new FormLink<IKeywordGetter>(target)];
                npc = referrer.FormKey;
                var inside = new PlacedObject(mod) { EditorID = "Inside" };
                inside.Base.SetTo(target);
                var cell = new Cell(mod) { EditorID = "Owner", Flags = Cell.Flag.IsInteriorCell };
                cell.Temporary.Add(inside);
                mod.Cells.Records.Add(new CellBlock { BlockNumber = 0, SubBlocks = [new CellSubBlock { BlockNumber = 0, Cells = [cell] }] });
                placed = inside.FormKey;
                var itself = mod.Npcs.AddNew("Itself");
                itself.DefaultTemplate.SetTo(itself.FormKey);
                selfReferrer = itself.FormKey;
            }, origin: Compiled.Origin)
            .WithPlugin(Rendered.Name, (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = built[0].ModKey });
                var referrer = mod.Npcs.AddNew("RenderedReferrer");
                referrer.Keywords = [new FormLink<IKeywordGetter>(target)];
                renderedNpc = referrer.FormKey;
            }, origin: Rendered.Origin)
            .BuildScattered();
        SourceMods.Init(_fixture.Plugins.Single(plugin => plugin.Name == Compiled.Name));
        (_target, _npc, _placed, _renderedNpc, _selfReferrer) = (target.ToString(), npc.ToString(), placed.ToString(), renderedNpc.ToString(), selfReferrer.ToString());
    }

    public void Dispose() => _fixture.Dispose();

    private static PlacedCopy CopyOf(PlacedReferences placed, string formKey) =>
        Assert.Single(placed.Copies, copy => copy.FormKey == formKey);

    private void AssertEachRangeIsTheTarget(string text, PlacedCopy copy) =>
        Assert.All(copy.Ranges, range => Assert.Equal($"\"{_target}\"", PlacedText.TextAt(text, range)));

    [Fact]
    public void ACopyInPluginSource_IsPlacedAtEachPlaceItsFileNamesTheRecord()
    {
        using var index = Indexes.Reconciled(_fixture);

        var placed = CopyOf(index.Queries.GetPlacedReferences(_target).Value(), _npc);

        Assert.Equal(index.Queries.GetCopyDocument(Compiled, _npc).Value(), placed.Document);
        Assert.Equal(2, placed.Ranges.Count);
        AssertEachRangeIsTheTarget(File.ReadAllText(placed.Document.Location), placed);
    }

    [Fact]
    public void ARecordReferencingItself_IsPlacedAtTheFieldThatHoldsTheReference_NeverAtItsOwnFormKey()
    {
        using var index = Indexes.Reconciled(_fixture);

        var placed = CopyOf(index.Queries.GetPlacedReferences(_selfReferrer).Value(), _selfReferrer);

        var line = PlacedText.LineEnd.Split(File.ReadAllText(placed.Document.Location))[Assert.Single(placed.Ranges).Start.Line];
        Assert.Contains($"\"{_selfReferrer}\"", line, StringComparison.Ordinal);
        Assert.DoesNotContain("\"FormKey\"", line, StringComparison.Ordinal);
    }

    [Fact]
    public void AChildCopyInPluginSource_IsPlacedInItsContainersFile()
    {
        using var index = Indexes.Reconciled(_fixture);

        var placed = CopyOf(index.Queries.GetPlacedReferences(_target).Value(), _placed);

        Assert.Equal(new CopyDocument(CopyDocumentKind.ContainersFile, index.Queries.GetCopyDocument(Compiled, _placed).Value().Require().Location), placed.Document);
        Assert.Single(placed.Ranges);
        AssertEachRangeIsTheTarget(File.ReadAllText(placed.Document.Location), placed);
    }

    [Fact]
    public void ACopyWithNoPluginSource_IsPlacedInItsRenderedDocument()
    {
        using var index = Indexes.Reconciled(_fixture);

        var placed = CopyOf(index.Queries.GetPlacedReferences(_target).Value(), _renderedNpc);

        Assert.Equal(index.Queries.GetCopyDocument(Rendered, _renderedNpc).Value(), placed.Document);
        Assert.Single(placed.Ranges);
        AssertEachRangeIsTheTarget(index.Queries.GetRenderedDocument(Rendered, _renderedNpc).Value().Require().Text, placed);
    }

    [Fact]
    public void ACopyWhoseFileIsGone_IsLeftOutNamed()
    {
        using var index = Indexes.Reconciled(_fixture);
        File.Delete(index.Queries.GetCopyDocument(Compiled, _npc).Value().Require().Location);

        var placed = index.Queries.GetPlacedReferences(_target).Value();

        Assert.DoesNotContain(placed.Copies, copy => copy.FormKey == _npc);
        Assert.StartsWith($"{_npc} in {Compiled.Name} ({Compiled.Origin}): ", Assert.Single(placed.LeftOut), StringComparison.Ordinal);
    }

    private static string LeftOut(PlacedReferences placed, string formKey, PluginAddress plugin) =>
        Assert.Single(placed.LeftOut, why => why.StartsWith($"{formKey} in {plugin.Name} ({plugin.Origin}): ", StringComparison.Ordinal));

    [Fact]
    public void ACopyInPluginSource_IsPlacedInItsUnsavedText()
    {
        using var index = Indexes.Reconciled(_fixture);
        var file = index.Queries.GetCopyDocument(Compiled, _npc).Value().Require().Location;
        var onDisk = CopyOf(index.Queries.GetPlacedReferences(_target).Value(), _npc).Ranges.Select(range => range.Start.Line);
        var unsaved = "\n\n" + File.ReadAllText(file);
        index.TypeUnsaved(new DocumentChange(file, unsaved));

        var placed = CopyOf(index.Queries.GetPlacedReferences(_target).Value(), _npc);

        AssertEachRangeIsTheTarget(unsaved, placed);
        Assert.Equal(onDisk.Select(line => line + 2), placed.Ranges.Select(range => range.Start.Line));
    }

    [Theory]
    [InlineData("\r\n")]
    [InlineData("\r")]
    public void ACopyInPluginSource_IsPlacedOnTheLinesVSCodeShows_WhateverEndsThem(string lineEnd)
    {
        using var index = Indexes.Reconciled(_fixture);
        var file = index.Queries.GetCopyDocument(Compiled, _npc).Value().Require().Location;
        var text = PlacedText.LineEnd.Replace(File.ReadAllText(file), lineEnd);
        index.TypeUnsaved(new DocumentChange(file, text));

        var placed = CopyOf(index.Queries.GetPlacedReferences(_target).Value(), _npc);

        Assert.Equal(2, placed.Ranges.Count);
        AssertEachRangeIsTheTarget(text, placed);
    }

    [Fact]
    public void ACopyInPluginSourceWhoseTextNamesTheRecordNowhere_IsLeftOutNamed()
    {
        using var index = Indexes.Reconciled(_fixture);
        var file = index.Queries.GetCopyDocument(Compiled, _npc).Value().Require().Location;
        File.WriteAllText(file, File.ReadAllText(file).Replace(_target, _placed, StringComparison.Ordinal));

        var placed = index.Queries.GetPlacedReferences(_target).Value();

        Assert.DoesNotContain(placed.Copies, copy => copy.FormKey == _npc);
        Assert.EndsWith($"names {_target} nowhere.", LeftOut(placed, _npc, Compiled), StringComparison.Ordinal);
    }

    [Fact]
    public void ACopyInPluginSourceThatTwoFilesClaim_IsLeftOutNamingThem()
    {
        using var index = Indexes.Reconciled(_fixture);
        var file = index.Queries.GetCopyDocument(Compiled, _npc).Value().Require().Location;
        var backup = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(file).Require(), "Backup")).FullName;
        File.Copy(file, Path.Combine(backup, Path.GetFileName(file)));

        var placed = index.Queries.GetPlacedReferences(_target).Value();

        Assert.DoesNotContain(placed.Copies, copy => copy.FormKey == _npc);
        Assert.Contains("Backup", LeftOut(placed, _npc, Compiled), StringComparison.Ordinal);
    }

    [Fact]
    public void ACopyWhoseRenderedDocumentNamesTheRecordNowhere_IsPlacedAtItsOwnFormKey()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);
        IndexFiles.Execute(_fixture.InstanceRoot, $"""
            UPDATE mirror.records SET body = replace(body, '{_target}', '{_npc}'), document_length = strlen(replace(body, '{_target}', '{_npc}'))
            WHERE form_key = '{_renderedNpc}'
            """);

        var placed = CopyOf(index.Queries.GetPlacedReferences(_target).Value(), _renderedNpc);

        var text = index.Queries.GetRenderedDocument(Rendered, _renderedNpc).Value().Require().Text;
        Assert.Equal($"\"{_renderedNpc}\"", PlacedText.TextAt(text, Assert.Single(placed.Ranges)));
    }

    [Fact]
    public void ACopyWhoseRenderedDocumentStatesNoCopy_IsLeftOutNamed()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);
        IndexFiles.Execute(_fixture.InstanceRoot, $"UPDATE mirror.records SET body = '{{}}', document_length = 2 WHERE form_key = '{_renderedNpc}'");

        var placed = index.Queries.GetPlacedReferences(_target).Value();

        Assert.DoesNotContain(placed.Copies, copy => copy.FormKey == _renderedNpc);
        Assert.EndsWith($"states no {_renderedNpc}.", LeftOut(placed, _renderedNpc, Rendered), StringComparison.Ordinal);
    }

    [Fact]
    public void ManyCopiesWithNoPluginSource_AreEachPlacedInTheirOwnPlugin_NeverInAnotherHoldingTheirRecords()
    {
        const int referrers = 100;
        PluginAddress many = new("Many.esp", "ManyMod"), other = new("Other.esp", "OtherMod");
        FormKey target = default;
        using var fixture = new PluginFixtureBuilder("placed-references-many")
            .WithPlugin("Target.esp", mod => target = mod.Keywords.AddNew("Target").FormKey, origin: "TargetMod")
            .WithPlugin(many.Name, (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = built[0].ModKey });
                for (var n = 0; n < referrers; n++) mod.Npcs.AddNew($"Referrer{n}").Keywords = [new FormLink<IKeywordGetter>(target)];
            }, origin: many.Origin)
            .WithPlugin(other.Name, (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = built[1].ModKey });
                foreach (var npc in built[1].Npcs)
                {
                    var unlinked = npc.DeepCopy();
                    unlinked.Keywords = null;
                    mod.Npcs.Set(unlinked);
                }
            }, origin: other.Origin)
            .BuildScattered();
        using var index = Indexes.Reconciled(fixture);

        var placed = index.Queries.GetPlacedReferences(target.ToString()).Value();

        Assert.Empty(placed.LeftOut);
        Assert.Equal(referrers, placed.Copies.Count);
        Assert.All(placed.Copies, copy => Assert.Equal(many, copy.Plugin, PluginAddress.Comparer));
    }

    [Fact]
    public void AReferrerItsPluginHoldsNoCopyOf_IsLeftOutNamed()
    {
        using var index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);
        IndexFiles.Execute(_fixture.InstanceRoot, $"DELETE FROM mirror.records WHERE form_key = '{_renderedNpc}'");

        var placed = index.Queries.GetPlacedReferences(_target).Value();

        Assert.DoesNotContain(placed.Copies, copy => copy.FormKey == _renderedNpc);
        Assert.EndsWith($"{Rendered.Name} holds no copy of it.", LeftOut(placed, _renderedNpc, Rendered), StringComparison.Ordinal);
    }
}

public sealed partial class RealDataReadGoldenTests
{
    [Fact]
    public void ReferencesAndResolution_MatchGolden()
    {
        var allFormKeys = Types.SelectMany(LowestFormKeysOfTheRelationHoldingHeldRecordsToo)
            .Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToList();
        var linkingNpc = LowestFormKeysOfTheRelationHoldingHeldRecordsToo("npc_")[0];
        var captured = new
        {
            ReferencedBy = allFormKeys
                .Select(fk => (FormKey: fk, Refs: _index.Queries.GetReferencesInActiveOrCompiledPlugins(fk).Value()))
                .Where(r => r.Refs.Count > 0)
                .ToDictionary(r => r.FormKey, r => new
                {
                    Count = r.Refs.Count,
                    Sample = r.Refs
                        .OrderBy(x => x.FormKey, StringComparer.Ordinal)
                        .ThenBy(x => x.FieldPath, StringComparer.Ordinal)
                        .Take(5).ToList(),
                }),
            Resolved = allFormKeys.ToDictionary(fk => fk, fk => _index.ResolutionOf(linkingNpc, CutDownPluginFixture.Plugin, fk)),
        };

        Assert.NotEmpty(captured.ReferencedBy);
        Golden.Verify("realdata-references", captured);
    }
}

public sealed partial class RecordQueriesTests
{
    [Fact]
    public void AReference_NamesItsRecordTypeAsXEditDoes()
    {
        var references = KeywordReferredToFromBaseAndPatch().Queries.GetReferencesInActiveOrCompiledPlugins("000800:Target.esp").Value();

        Assert.NotEmpty(references);
        Assert.All(references, reference => Assert.Equal(("npc_", "Non-Player Character"), (reference.RecordType, reference.RecordTypeName)));
    }

    [Fact]
    public void TheReferencesToARecord_AreInLoadOrder()
    {
        var plugins = KeywordReferredToFromBaseAndPatch().Queries.GetReferencesInActiveOrCompiledPlugins("000800:Target.esp").Value().Select(r => r.Plugin);

        Assert.Equal(["Base.esp", "Patch.esp"], plugins);
    }
}

public sealed class ReferencePlacementMemoryTests : IDisposable
{
    private const string Plugin = "Referring.esp";
    private const int Referrers = 200;
    private const int OtherRecords = 10_000;
    private const int LinksPerOtherRecord = 10;
    private const string MemoryThatHoldsNoWholeStore = "16MB";

    private static readonly string PaddingThatMakesTheStoresDocumentsTwiceTheMemory = new('E', 3_000);

    private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("reference-placement-memory").WithPlugin(Plugin).Build();

    public void Dispose() => _fixture.Dispose();

    private static string FormKey(int i) => $"{0x800 + i:X6}:{Plugin}";

    private static readonly string Target = FormKey(0);

    private OpenedIndex Reconciled(Func<IEnumerable<PluginDocument>> records) =>
        Indexes.Reconciled(_fixture, _fixture.InstanceRoot, adapter: new MadeUpAdapter((Plugin, records)));

    [Fact]
    public void AReferrersDocument_NamesItsReference_InMemoryThatHoldsNoWholeStore()
    {
        using var index = Reconciled(Records);
        var referrer = index.Queries.GetReferencesInActiveOrCompiledPlugins(Target).Value()[0];
        IndexFiles.Execute(_fixture.InstanceRoot, $"SET GLOBAL memory_limit = '{MemoryThatHoldsNoWholeStore}'");

        var text = index.Queries.GetRenderedDocument(new(referrer.Plugin, referrer.Origin), referrer.FormKey).Value().Require().Text;

        Assert.Contains(index.Queries.GetPluginSourceNames(null, text, null).Value(),
            name => name is { Kind: DocumentNameKind.Reference } && name.Value == Target && name.Record == referrer.FormKey);
    }

    public static TheoryData<Func<IEnumerable<PluginDocument>>> ReferrersNextToEachOtherAndAmongOtherRecords =>
        [Records, ReferrersAmongOtherRecords];

    [Theory]
    [MemberData(nameof(ReferrersNextToEachOtherAndAmongOtherRecords))]
    public void EachReferrer_IsPlacedInOneReadOfDocumentsThatTestsNoRowAgainstEveryReferrer_InMemoryThatHoldsNoWholeStore(
        Func<IEnumerable<PluginDocument>> records)
    {
        using var index = Reconciled(records);
        IndexFiles.Execute(_fixture.InstanceRoot, $"SET GLOBAL memory_limit = '{MemoryThatHoldsNoWholeStore}'");
        IndexFiles.LogQueries(_fixture.InstanceRoot);

        var placed = index.Queries.GetPlacedReferences(Target).Value();

        Assert.Equal(Referrers, placed.Copies.Count);
        Assert.Equal((1L, 0L), (IndexFiles.StartedCount(_fixture.InstanceRoot, "body"), IndexFiles.StartedMatching(_fixture.InstanceRoot, @"\bbody\b[\s\S]*\bOR\b")));
    }

    private static IEnumerable<PluginDocument> Records()
    {
        yield return Npc(Target, []);
        for (var i = 1; i <= Referrers; i++) yield return Npc(FormKey(i), [Target]);
        for (var i = Referrers + 1; i <= Referrers + OtherRecords; i++) yield return Other(i);
    }

    private const int OtherRecordsBetweenReferrers = OtherRecords / Referrers;

    private static IEnumerable<PluginDocument> ReferrersAmongOtherRecords()
    {
        yield return Npc(Target, []);
        for (var i = 1; i <= Referrers + OtherRecords; i++)
            yield return i % (OtherRecordsBetweenReferrers + 1) == 0 ? Npc(FormKey(i), [Target]) : Other(i);
    }

    private static PluginDocument Other(int i) =>
        Npc(FormKey(i), Enumerable.Range(1, LinksPerOtherRecord).Select(j => FormKey(1 + (i + j) % (Referrers + OtherRecords))),
            PaddingThatMakesTheStoresDocumentsTwiceTheMemory);

    private static PluginDocument Npc(string formKey, IEnumerable<string> links, string shortName = "") =>
        new("npc_", formKey,
            $$"""{"FormKey": "{{formKey}}", "ShortName": "{{shortName}}", "Keywords": [{{string.Join(", ", links.Select(link => $"\"{link}\""))}}]}""");
}

public partial class RegistrationScopingTests
{
    private static readonly PluginAddress AlphaKey = new("Alpha.esp", "ModA");
    private static readonly PluginAddress BetaKey = new("Beta.esp", "ModB");

    private sealed class FixtureWithEveryKindOfExtractedRowAndBetaOverridingAlphasNpc : IDisposable
    {
        public FixtureWithEveryKindOfExtractedRowAndBetaOverridingAlphasNpc(string prefix)
        {
            string sharedNpcFk = "";
            (string, string, string, string, string, string, string) betaKeys = ("", "", "", "", "", "", "");
            Plugins = new PluginFixtureBuilder(prefix)
                .WithPlugin(AlphaKey.Name, mod => (_, sharedNpcFk, _, _, _, _, _) = Populate(mod, "A"), origin: AlphaKey.Origin)
                .WithPlugin(BetaKey.Name, (mod, built) =>
                {
                    betaKeys = Populate(mod, "B");
                    var alpha = built[0];
                    mod.ModHeader.MasterReferences.Add(new MasterReference { Master = alpha.ModKey });
                    mod.Npcs.Set(alpha.Npcs.Single(n => n.FormKey.ToString() == sharedNpcFk).DeepCopy());
                }, origin: BetaKey.Origin)
                .BuildScattered();
            (BetaRaceFk, BetaNpcFk, BetaWorldspaceFk, BetaCellFk, BetaPlacedFk, BetaQuestFk, BetaTopicFk) = betaKeys;
            SharedNpcFk = sharedNpcFk;

            Holder = new LoadOrderHolder();
            Opens = new GatedPluginAdapter();
            Index = Indexes.Open(Holder, Opens);
            Index.Reconcile(Holder, Plugins.DataFolder, Plugins.Plugins, GameRelease.Fallout4);

            using var beta = Fallout4Mod.CreateFromBinaryOverlay(
                Plugins.Plugins.Single(p => p.Name == BetaKey.Name).Path, Fallout4Release.Fallout4);
            BetaRecords = [.. beta.EnumerateMajorRecords().Select(r => r.FormKey.ToString())];
        }

        public ScatteredFixtureData Plugins { get; }
        public OpenedIndex Index { get; }
        public GatedPluginAdapter Opens { get; }
        public LoadOrderHolder Holder { get; }
        public string SharedNpcFk { get; }
        public string BetaNpcFk { get; }
        public string BetaRaceFk { get; }
        public string BetaWorldspaceFk { get; }
        public string BetaCellFk { get; }
        public string BetaPlacedFk { get; }
        public string BetaQuestFk { get; }
        public string BetaTopicFk { get; }
        public IReadOnlyList<string> BetaRecords { get; }

        public IEnumerable<string> BetaRecordsFound() => BetaRecords.Where(formKey => Index.RowOf(formKey, BetaKey) is not null);

        public IReadOnlyList<RecordSummary> EveryListedRecord() =>
            Index.Queries.GetRecords(types: null, plugin: null, search: null, limit: 1000, offset: 0).Value().Items;

        public FormKeyResolutionState ResolutionOfBetasNpc() =>
            Index.ResolutionOf(SharedNpcFk, AlphaKey, BetaNpcFk).State;

        public void Reconcile(IReadOnlyList<LoadOrderEntry> snapshot) =>
            Index.Reconcile(Holder, Plugins.DataFolder, snapshot, GameRelease.Fallout4);

        public IReadOnlyList<LoadOrderEntry> WithoutBeta => [.. Plugins.Plugins.Where(p => p.Name != BetaKey.Name)];

        public IReadOnlyList<LoadOrderEntry> WithBetaDisabled =>
            [.. Plugins.Plugins.Select(p => p.Name == BetaKey.Name ? p with { Enabled = false } : p)];

        public IReadOnlyList<LoadOrderEntry> Snapshot(string named) => new Dictionary<string, IReadOnlyList<LoadOrderEntry>>
        {
            [BetaDisabled] = WithBetaDisabled,
            [BetaAbsent] = WithoutBeta,
        }[named];

        public void Dispose()
        {
            Index.Dispose();
            Opens.Dispose();
            Plugins.Dispose();
        }
    }

    private static (string RaceFk, string NpcFk, string WorldspaceFk, string CellFk, string PlacedFk, string QuestFk, string TopicFk)
        Populate(Fallout4Mod mod, string tag)
    {
        var race = mod.Races.AddNew($"Race{tag}");
        var npc = mod.Npcs.AddNew($"Npc{tag}");
        npc.Race.SetTo(race.FormKey);
        npc.VirtualMachineAdapter = new VirtualMachineAdapter { Scripts = [new ScriptEntry { Name = "Attached" }] };

        var wrld = mod.Worldspaces.AddNew($"World{tag}");
        var extCell = new Cell(mod) { EditorID = $"Cell{tag}", Grid = new CellGrid { Point = new P2Int(0, 0) } };
        var placed = new PlacedObject(mod) { EditorID = $"Ref{tag}" };
        extCell.Persistent.Add(placed);
        var subBlock = new WorldspaceSubBlock { BlockNumberX = 0, BlockNumberY = 0 };
        subBlock.Items.Add(extCell);
        var block = new WorldspaceBlock { BlockNumberX = 0, BlockNumberY = 0 };
        block.Items.Add(subBlock);
        wrld.SubCells.Add(block);

        var intCell = new Cell(mod) { EditorID = $"Interior{tag}" };
        var intSub = new CellSubBlock { BlockNumber = 0 };
        intSub.Cells.Add(intCell);
        var intBlock = new CellBlock { BlockNumber = 0 };
        intBlock.SubBlocks.Add(intSub);
        mod.Cells.Records.Add(intBlock);

        var quest = mod.Quests.AddNew($"Quest{tag}");
        var topic = new DialogTopic(mod) { EditorID = $"Topic{tag}" };
        quest.DialogTopics.Add(topic);

        return (race.FormKey.ToString(), npc.FormKey.ToString(), wrld.FormKey.ToString(), extCell.FormKey.ToString(),
            placed.FormKey.ToString(), quest.FormKey.ToString(), topic.FormKey.ToString());
    }

    private const string BetaDisabled = "Beta disabled";
    private const string BetaAbsent = "Beta absent";

    private static FixtureWithEveryKindOfExtractedRowAndBetaOverridingAlphasNpc Build(string prefix) => new(prefix);

    [Fact]
    public void AReferenceInACompiledPluginThatIsNotActive_IsListedForActiveOrCompiledPlugins()
    {
        using var fx = Build("registration-inactive-compiled-plugin-references");
        SourceMods.Init(fx.Plugins.Plugins.Single(p => p.Name == BetaKey.Name));

        fx.Reconcile(fx.WithBetaDisabled);

        var reference = Assert.Single(fx.Index.Queries.GetReferencesInActiveOrCompiledPlugins(fx.BetaRaceFk).Value(), r => r.FormKey == fx.BetaNpcFk);
        Assert.Equal(BetaKey, new PluginAddress(reference.Plugin, reference.Origin));
    }

    private const string Base = "Base.esm";

    private static ScatteredFixtureData TwoCopiesOfBaseAndAChild(string prefix, out string race, out string childNpc)
    {
        var (raceKey, childKey) = ("", "");
        void Populate(Fallout4Mod mod)
        {
            var added = mod.Races.AddNew("Race");
            mod.Npcs.AddNew("Npc").Race.SetTo(added);
            raceKey = added.FormKey.ToString();
        }
        var plugins = new PluginFixtureBuilder(prefix)
            .WithPlugin(Base, Populate, origin: "LosingMod")
            .WithPlugin(Base, Populate, origin: "WinningMod")
            .WithPlugin("Child.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = built[1].ModKey });
                mod.Races.GetOrAddAsOverride(built[1].Races.Single());
                var npc = mod.Npcs.AddNew("ChildNpc");
                npc.Race.SetTo(FormKey.Factory(raceKey));
                childKey = npc.FormKey.ToString();
            }, origin: "ChildMod")
            .BuildScattered();
        (race, childNpc) = (raceKey, childKey);
        return plugins;
    }

    private static OpenedIndex Indexed(ScatteredFixtureData plugins, LoadOrderHolder holder, GatedPluginAdapter opens)
    {
        var index = Indexes.Open(holder, opens);
        index.Reconcile(holder, plugins.DataFolder, plugins.Plugins, GameRelease.Fallout4);
        return index;
    }

    [Fact]
    public void TheCopiesNamingARecord_InAnActivePluginWithNoPluginSource_AreEachCopyOfIt_AndEachCopyThatLinksIt()
    {
        using var plugins = TwoCopiesOfBaseAndAChild("form-key-copies-with-no-source", out var race, out var childNpc);
        PluginAddress winning = new(Base, "WinningMod"), child = new("Child.esp", "ChildMod");
        using var opens = new GatedPluginAdapter();
        using var index = Indexed(plugins, new LoadOrderHolder(), opens);

        var copies = index.Queries.GetCopiesWithNoPluginSourceNaming(winning, race).Value();

        Assert.Contains(new RecordAt(winning, race), copies);
        Assert.Contains(new RecordAt(child, race), copies);
        Assert.Contains(new RecordAt(child, childNpc), copies);
    }

    [Fact]
    public void TheCopiesNamingARecord_OfACopyModOrderDoesNotResolveItsNameTo_AreNoneElsewhere()
    {
        using var plugins = TwoCopiesOfBaseAndAChild("form-key-copies-same-file-name", out var race, out _);
        PluginAddress losing = new(Base, "LosingMod");
        SourceMods.Init(plugins.Plugins.Single(p => p.Origin == losing.Origin));
        using var opens = new GatedPluginAdapter();
        using var index = Indexed(plugins, new LoadOrderHolder(), opens);

        Assert.Empty(index.Queries.GetCopiesWithNoPluginSourceNaming(losing, race).Value());
    }

    private static IReadOnlyList<CopyNaming> NamingAlpha(FixtureWithEveryKindOfExtractedRowAndBetaOverridingAlphasNpc fx, string name = "Alpha.esp") =>
        fx.Index.Queries.GetPluginNameReferences(name).Value();

    [Fact]
    public void APluginsName_InAnyCase_IsReferencedByItsOwnRecords_AnotherPluginsCopyNamingIt_AndTheHeaderOfAPluginListingItAsMaster()
    {
        using var fx = Build("plugin-name-references");

        var copies = NamingAlpha(fx, "alpha.ESP");

        Assert.Contains(copies, c => c.FormKey == fx.SharedNpcFk && PluginAddress.Comparer.Equals(c.Plugin, AlphaKey));
        Assert.Contains(copies, c => c.FormKey == fx.SharedNpcFk && PluginAddress.Comparer.Equals(c.Plugin, BetaKey));
        Assert.Contains(copies, c => c.FormKey == "000000:Beta.esp" && PluginAddress.Comparer.Equals(c.Plugin, BetaKey));
    }

    [Fact]
    public void ThePluginsOverrideThatLinksToItsOwnRecord_IsAReferenceToIt()
    {
        string overriddenNpc = "";
        using var plugins = new PluginFixtureBuilder("plugin-name-references-own-link")
            .WithPlugin(AlphaKey.Name, mod => overriddenNpc = mod.Npcs.AddNew("Base").FormKey.ToString(), origin: AlphaKey.Origin)
            .WithPlugin(BetaKey.Name, (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = built[0].ModKey });
                var npc = built[0].Npcs.Single().DeepCopy();
                npc.Race.SetTo(mod.Races.AddNew("BetaRace").FormKey);
                mod.Npcs.Set(npc);
            }, origin: BetaKey.Origin)
            .BuildScattered();
        var holder = new LoadOrderHolder();
        using var opens = new GatedPluginAdapter();
        using var index = Indexes.Open(holder, opens);
        index.Reconcile(holder, plugins.DataFolder, plugins.Plugins, GameRelease.Fallout4);

        Assert.Contains(index.Queries.GetPluginNameReferences(BetaKey.Name).Value(),
            c => c.FormKey == overriddenNpc && PluginAddress.Comparer.Equals(c.Plugin, BetaKey));
    }

    [Fact]
    public void ACopyLinkingARecordOfAPlugin_IsPlacedAtThePluginsNameInEachLink()
    {
        string linking = "";
        using var plugins = new PluginFixtureBuilder("placed-plugin-name-links")
            .WithPlugin(AlphaKey.Name, mod => mod.Keywords.AddNew("Linked"), origin: AlphaKey.Origin)
            .WithPlugin(BetaKey.Name, (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = built[0].ModKey });
                var npc = mod.Npcs.AddNew("Linking");
                npc.Keywords = [new FormLink<IKeywordGetter>(built[0].Keywords.Single().FormKey), new FormLink<IKeywordGetter>(built[0].Keywords.Single().FormKey)];
                linking = npc.FormKey.ToString();
            }, origin: BetaKey.Origin)
            .BuildScattered();
        using var index = Indexes.Reconciled(plugins);

        var placed = index.Queries.GetPlacedPluginNameReferences("alpha.ESP").Value();

        var copy = Assert.Single(placed.Copies, c => c.FormKey == linking);
        var text = index.Queries.GetRenderedDocument(BetaKey, linking).Value().Require().Text;
        Assert.Equal(["Alpha.esp", "Alpha.esp"], copy.Ranges.Select(range => PlacedText.TextAt(text, range)));
    }

    [Fact]
    public void AMasterListedByAPluginWithNoPluginSource_IsPlacedAtTheStartOfItsPluginHeader()
    {
        using var fx = Build("placed-plugin-name-master");

        var placed = fx.Index.Queries.GetPlacedPluginNameReferences("Alpha.esp").Value();

        var header = Assert.Single(placed.Copies, c => c.FormKey == "000000:Beta.esp");
        Assert.Equal(new SourceRange(new(0, 0), new(0, 0)), Assert.Single(header.Ranges));
        Assert.Empty(placed.LeftOut);
    }

    [Fact]
    public void ACopyNamingAPlugin_SaysWhetherItsPluginHasPluginSource()
    {
        using var fx = Build("plugin-name-references-in-source");
        SourceMods.Init(fx.Plugins.Plugins.Single(p => p.Name == BetaKey.Name));
        fx.Reconcile(fx.WithBetaDisabled);

        var copies = NamingAlpha(fx);

        Assert.All(copies, c => Assert.Equal(PluginAddress.Comparer.Equals(c.Plugin, BetaKey), c.InPluginSource));
        Assert.Contains(copies, c => c.InPluginSource);
    }

    [Fact]
    public void ACopyInAPluginWhosePluginSourceDoesNotRead_IsInPluginSource_WhichARenameLeavesBehindItself()
    {
        using var fx = Build("plugin-name-references-unreadable-source");
        var beta = fx.Plugins.Plugins.Single(p => p.Name == BetaKey.Name);
        SourceMods.Init(beta);
        Directory.Delete(PluginSourceRoot.In(beta.ModFolderOf(), BetaKey.Name), recursive: true);

        fx.Reconcile(fx.WithBetaDisabled);

        Assert.Contains(NamingAlpha(fx), c => PluginAddress.Comparer.Equals(c.Plugin, BetaKey) && c.InPluginSource);
    }

    [Theory]
    [InlineData(BetaDisabled)]
    [InlineData(BetaAbsent)]
    public void APluginNotCompiledTheSnapshotLeavesInactive_NamesNoPlugin(string snapshot)
    {
        using var fx = Build("plugin-name-references-inactive");

        fx.Reconcile(fx.Snapshot(snapshot));

        Assert.DoesNotContain(NamingAlpha(fx), c => PluginAddress.Comparer.Equals(c.Plugin, BetaKey));
    }

    private static readonly string[] HoldingBetaInEachRelationAndARecordTypesView =
    [
        $"EXISTS (SELECT 1 FROM records WHERE plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM form_lookup WHERE plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM form_references WHERE source_plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM holdings WHERE plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM document_names WHERE plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM cell_location WHERE plugin = '{BetaKey.Name}')",
        $"EXISTS (SELECT 1 FROM npc_ WHERE plugin = '{BetaKey.Name}')",
    ];
}

public sealed class ScriptReferencesTests
{
    private static readonly PluginAddress Holding = new("Holding.esp", "ModA");

    private static Npc Attaching(Fallout4Mod mod, string editorId, ScriptEntry script)
    {
        var npc = mod.Npcs.AddNew(editorId);
        npc.VirtualMachineAdapter = new VirtualMachineAdapter();
        npc.VirtualMachineAdapter.Scripts.Add(script);
        return npc;
    }

    [Fact]
    public void ACopyThatAttachesAScript_IsAReferenceToItsNameInAnyCase_AtTheMemberThatNamesIt()
    {
        string attaching = "";
        using var plugins = new PluginFixtureBuilder("script-references")
            .WithPlugin(Holding.Name, mod =>
            {
                attaching = Attaching(mod, "Holder", new ScriptEntry { Name = "Ns:Attached" }).FormKey.ToString();
                var naming = new ScriptEntry { Name = "Ns:Other" };
                naming.Properties.Add(new ScriptStringProperty { Name = "Names", Data = "Ns:Attached" });
                Attaching(mod, "Other", naming);
            }, origin: Holding.Origin)
            .BuildScattered();
        var holder = new LoadOrderHolder();
        using var opens = new GatedPluginAdapter();
        using var index = Indexes.Open(holder, opens);
        index.Reconcile(holder, plugins.DataFolder, plugins.Plugins, GameRelease.Fallout4);

        var copies = index.Queries.GetScriptReferences("ns:ATTACHED").Value().Copies;

        var copy = Assert.Single(copies);
        Assert.Equal((attaching, Holding, false), (copy.FormKey, copy.Plugin, copy.InPluginSource));
        Assert.Equal(["VirtualMachineAdapter.Scripts[0].Name"], copy.FieldPaths);
    }

    [Fact]
    public void AScriptAttachedByAnEdit_IsAReferenceAtOnce_AndNoneOnceTheEditTakesItOut()
    {
        using var fixture = new IndexedContainerMod();
        var npc = fixture.Index.DocumentOf(fixture.Npc, fixture.Plugin);
        var body = JsonNode.Parse(fixture.Index.BodyOf(fixture.Npc, fixture.Plugin)).Require().AsObject();
        var plain = body.ToJsonString();
        body["VirtualMachineAdapter"] = new JsonObject { ["Scripts"] = new JsonArray(new JsonObject { ["Name"] = "Ns:Edited" }) };

        fixture.Index.Edit(fixture.Entry, npc, body.ToJsonString());
        var attached = fixture.Index.Queries.GetScriptReferences("Ns:Edited").Value().Copies;
        fixture.Index.Edit(fixture.Entry, npc, plain);

        Assert.Equal(["VirtualMachineAdapter.Scripts[0].Name"], Assert.Single(attached).FieldPaths);
        Assert.Empty(fixture.Index.Queries.GetScriptReferences("Ns:Edited").Value().Copies);
    }

    [Fact]
    public void ARecordTheWorkingTreeLoses_IsNoLongerAReferenceToTheScriptItAttached()
    {
        using var fixture = new IndexedContainerMod();
        var npc = fixture.Index.DocumentOf(fixture.Npc, fixture.Plugin);
        var body = JsonNode.Parse(fixture.Index.BodyOf(fixture.Npc, fixture.Plugin)).Require().AsObject();
        body["VirtualMachineAdapter"] = new JsonObject { ["Scripts"] = new JsonArray(new JsonObject { ["Name"] = "Ns:Lost" }) };
        fixture.Index.Edit(fixture.Entry, npc, body.ToJsonString());
        Assert.Single(fixture.Index.Queries.GetScriptReferences("Ns:Lost").Value().Copies);

        fixture.Index.Delete(fixture.Entry, npc);

        Assert.Empty(fixture.Index.Queries.GetScriptReferences("Ns:Lost").Value().Copies);
    }

    [Fact]
    public void ACopyThatAttachesAScript_IsPlacedAtThatScriptsName_NotAtAnotherScriptItAttaches()
    {
        string attaching = "";
        using var plugins = new PluginFixtureBuilder("placed-script-references")
            .WithPlugin(Holding.Name, mod =>
            {
                var npc = Attaching(mod, "Holder", new ScriptEntry { Name = "Ns:Other" });
                npc.VirtualMachineAdapter.Require().Scripts.Add(new ScriptEntry { Name = "Ns:Attached" });
                attaching = npc.FormKey.ToString();
            }, origin: Holding.Origin)
            .BuildScattered();
        using var index = Indexes.Reconciled(plugins);

        var placed = index.Queries.GetPlacedScriptReferences("ns:ATTACHED").Value();

        var copy = Assert.Single(placed.Copies);
        Assert.Equal((attaching, Holding, CopyDocumentKind.Rendered), (copy.FormKey, copy.Plugin, copy.Document.Kind));
        var text = index.Queries.GetRenderedDocument(Holding, attaching).Value().Require().Text;
        Assert.Equal(["Ns:Attached"], copy.Ranges.Select(range => PlacedText.TextAt(text, range)));
        Assert.Empty(placed.LeftOut);
    }
}

public sealed partial class WorkingTreeDeletionTests
{
    [Fact]
    public void EditingAFormLink_MovesTheRecordInTheReferenceGraph()
    {
        using var index = Indexes.Reconciled(_fixture);
        Assert.Contains(index.Queries.GetReferencesInActiveOrCompiledPlugins(_raceA).Value(), r => r.FormKey == _npc);
        Assert.DoesNotContain(index.Queries.GetReferencesInActiveOrCompiledPlugins(_raceB).Value(), r => r.FormKey == _npc);

        var body = index.BodyOf(_npc, _baseKey);
        Assert.Contains(_raceA, body, StringComparison.Ordinal);
        index.Edit(_base, index.DocumentOf(_npc, _baseKey), body.Replace(_raceA, _raceB, StringComparison.Ordinal));

        Assert.False(ReferencedFromBase(index, _raceA, _npc));
        Assert.True(ReferencedFromBase(index, _raceB, _npc));
    }

    [Fact]
    public void DeletingARecord_TakesItsOutgoingReferencesWithIt()
    {
        using var index = Indexes.Reconciled(_fixture);
        Assert.True(ReferencedFromBase(index, _raceA, _npc));

        index.Delete(_base, index.DocumentOf(_npc, _baseKey));

        Assert.False(ReferencedFromBase(index, _raceA, _npc));
    }
}
