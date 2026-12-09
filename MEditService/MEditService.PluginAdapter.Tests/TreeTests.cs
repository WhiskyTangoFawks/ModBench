using System.Text;
using System.Text.RegularExpressions;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Serialization.Exceptions;
using Mutagen.Bethesda.Strings;
using Noggog.WorkEngine;

namespace MEditService.PluginAdapter.Tests;

public sealed class PluginTreeReadTests
{
    private static readonly IPluginAdapter Adapter = TestAdapters.Mutagen();


    private const string TheAdaptersOwnScratchPrefix = "medit-readtree-";

    [Fact]
    public async Task ReadTree_OfAFileItCannotWrite_Throws_AndLeavesNoScratchFolderBehind()
    {
        var unwritable = new TreeFile(Path.Combine("Tree.esp", new string('n', 300) + ".json"), "{}"u8.ToArray());

        var thrown = await Assert.ThrowsAnyAsync<IOException>(
            () => Adapter.ReadTreeAsync([unwritable], EmptyLoadOrder.Of(GameRelease.Fallout4)));

        AssertScratchFolderGone(thrown.Message);
    }

    [Fact]
    public async Task ReadTree_OfASourceItCannotRead_AnswersTheDiagnosis()
    {
        var unreadable = new TreeFile(Path.Combine("Tree.esp", "RecordData.json"), "{ not json"u8.ToArray());

        var read = await Adapter.ReadTreeAsync([unreadable], EmptyLoadOrder.Of(GameRelease.Fallout4));

        Assert.IsType<PluginFailure.Unparsed>(read.Failure());
    }

    [Fact]
    public async Task ReadTree_OfAHeaderThatNamesAnotherGame_AnswersTheDiagnosisAtTheHeadersFile()
    {
        var skyrim = new TreeFile(Path.Combine("Tree.esp", "RecordData.json"), "{ \"ModKey\": \"Tree.esp\", \"GameRelease\": \"SkyrimSE\" }"u8.ToArray());

        var read = await Adapter.ReadTreeAsync([skyrim], EmptyLoadOrder.Of(GameRelease.Fallout4));

        Assert.Equal(Path.Combine("Tree.esp", "RecordData.json"), Assert.IsType<PluginFailure.Unparsed>(read.Failure()).Diagnosis.Anchor);
    }

    [Fact]
    public async Task ReadTree_ForAGameWithNoRegisteredCodec_Throws_RatherThanBlamingTheSource()
    {
        var header = new TreeFile(Path.Combine("Tree.esp", "RecordData.json"), "{ \"ModKey\": \"Tree.esp\" }"u8.ToArray());

        await Assert.ThrowsAsync<NotSupportedException>(() => Adapter.ReadTreeAsync([header], EmptyLoadOrder.Of(GameRelease.Oblivion)));
    }

    [Fact]
    public async Task ReadTree_OfAMalformedFormKey_ReadsInAScratchFolder_AndRemovesIt()
    {
        var race = string.Empty;
        using var data = new PluginFixtureBuilder("readtree-scratch")
            .WithPlugin("Tree.esp", mod =>
            {
                var treeRace = mod.Races.AddNew("TreeRace");
                race = treeRace.FormKey.ToString();
                mod.Npcs.AddNew("TreeNpc").Race.SetTo(treeRace);
            })
            .Build();
        var files = await ReadTreeFiles(data, "Tree.esp");
        var corrupt = files.Select(file => new TreeFile(file.RelativePath,
            Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(file.Content).Replace(race, "NOT-A-FORMKEY", StringComparison.Ordinal))));

        var read = await Adapter.ReadTreeAsync([.. corrupt], EmptyLoadOrder.Of(GameRelease.Fallout4));

        AssertScratchFolderGone(Assert.IsType<FilePathedException>(read.Failure().Error).Path);
    }

    private static async Task<IReadOnlyList<TreeFile>> ReadTreeFiles(PluginFixtureData data, string pluginName)
    {
        var read = await Adapter.ReadSourceOfAsync(
            new RegisteredPlugin(
                pluginName, PluginOrigin.DataDirectory, Path.Combine(data.DataFolder, pluginName), PluginProvider.Game, Line: null,
                HandedStrings.Of(Path.Combine(data.DataFolder, pluginName))),
            EmptyLoadOrder.Of(GameRelease.Fallout4));
        return read.Answered().Files;
    }

    private static void AssertScratchFolderGone(string textNamingAPathInIt)
    {
        var scratch = Regex.Match(textNamingAPathInIt, Regex.Escape(Path.GetTempPath()) + TheAdaptersOwnScratchPrefix + @"[^/\\]+").Value;
        Assert.NotEmpty(scratch);
        Assert.False(Directory.Exists(scratch));
    }

    [Fact]
    public async Task WriteFromTree_OfAFaceMorphWhoseTailHoldsFloatEpsilonBits_WritesTheSameTail()
    {
        byte[] tail = [1, 0, 0, 0, 2, 0, 0, 0];
        using var data = new PluginFixtureBuilder("writetree-facemorph")
            .WithPlugin("Morph.esp", mod => mod.Npcs.Add(new Npc(mod) { EditorID = "Npc", FaceMorphs = [new NpcFaceMorph { Index = 7, Unknown = tail }] }))
            .Build();
        var files = await ReadTreeFiles(data, "Morph.esp");
        using var recompiled = ScratchPlugin.For("Morph.esp");

        var recompiledPath = (await Adapter.WriteFromTreeAsync(files, recompiled, [], EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();

        using var written = Fallout4Mod.CreateFromBinaryOverlay(recompiledPath, Fallout4Release.Fallout4);
        Assert.Equal(tail, Assert.Single(written.Npcs.Single().FaceMorphs.Require()).Unknown.ToArray());
    }

    [Fact]
    public async Task WriteFromTree_WithAMasterOrder_WritesTheMasterListInThatOrder()
    {
        using var data = new PluginFixtureBuilder("writetree-masters")
            .WithPlugin("AlphaBase.esm", mod => mod.Npcs.AddNew("AlphaNpc"))
            .WithPlugin("BetaBase.esm", mod => mod.Npcs.AddNew("BetaNpc"))
            .WithPlugin("Patch.esp", (mod, built) =>
            {
                foreach (var npc in built.SelectMany(b => b.Npcs))
                    mod.Npcs.GetOrAddAsOverride(npc);
            })
            .Build();
        var files = await ReadTreeFiles(data, "Patch.esp");
        var reversed = new[] { "BetaBase.esm", "AlphaBase.esm" };
        using var recompiled = ScratchPlugin.For("Patch.esp");

        var recompiledPath = (await Adapter.WriteFromTreeAsync(files, recompiled, reversed, EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();

        var written = Adapter.ReadContent(
            new ModPath(ModKey.FromFileName("Patch.esp"), recompiledPath), EmptyLoadOrder.Of(GameRelease.Fallout4), PluginStrings.None, PluginSourceStyles.None).Answered();
        Assert.Equal(reversed, written.Masters);
    }

    [Fact]
    public async Task WriteFromTree_OfANativeFormIdBelowTheHighRange_WithNoMasterItsContentNeeds_KeepsTheFirstOfTheMasterOrderAsItsMaster()
    {
        using var data = new PluginFixtureBuilder("writetree-lower-range")
            .WithPlugin("AlphaBase.esm", mod => mod.Npcs.AddNew("AlphaNpc"))
            .WithPlugin(
                "Lower.esp",
                mod =>
                {
                    mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("AlphaBase.esm") });
                    mod.Npcs.Add(new Npc(new FormKey(mod.ModKey, 0x700), Fallout4Release.Fallout4) { EditorID = "LowerNpc" });
                },
                writeParams: new BinaryWriteParameters { MastersListContent = MastersListContentOption.NoCheck })
            .Build();
        var files = await ReadTreeFiles(data, "Lower.esp");
        using var recompiled = ScratchPlugin.For("Lower.esp");

        var recompiledPath = (await Adapter.WriteFromTreeAsync(files, recompiled, ["AlphaBase.esm"], EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();

        var written = Adapter.ReadContent(
            new ModPath(ModKey.FromFileName("Lower.esp"), recompiledPath), EmptyLoadOrder.Of(GameRelease.Fallout4), PluginStrings.None, PluginSourceStyles.None).Answered();
        Assert.Equal(["AlphaBase.esm"], written.Masters);
    }

    [Fact]
    public async Task WriteFromTree_WritesAGroupsRecordsInTheOrderOfTheirFilesNames()
    {
        var byName = Enumerable.Range(0, 20).Select(i => $"Npc{i:D2}").ToList();
        using var data = new PluginFixtureBuilder("writetree-group-order")
            .WithPlugin("Order.esp", mod =>
            {
                foreach (var editorId in Enumerable.Reverse(byName)) mod.Npcs.AddNew(editorId);
            })
            .Build();
        var files = await ReadTreeFiles(data, "Order.esp");
        using var recompiled = ScratchPlugin.For("Order.esp");

        var recompiledPath = (await Adapter.WriteFromTreeAsync(files, recompiled, [], EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();

        using var written = Fallout4Mod.CreateFromBinaryOverlay(
            new ModPath(ModKey.FromFileName("Order.esp"), recompiledPath), Fallout4Release.Fallout4);
        Assert.Equal(byName, written.Npcs.Select(npc => npc.EditorID));
    }

    [Fact]
    public async Task WriteFromTree_WritesABlockLevelInTheOrderOfItsFoldersNames()
    {
        var byName = Enumerable.Range(0, 10).ToList();
        using var data = new PluginFixtureBuilder("writetree-block-order")
            .WithPlugin("Blocks.esp", mod =>
            {
                foreach (var number in Enumerable.Reverse(byName))
                {
                    var subBlock = new CellSubBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellSubBlock };
                    subBlock.Cells.Add(new Cell(mod) { EditorID = $"Cell{number}" });
                    var block = new CellBlock { BlockNumber = number, GroupType = GroupTypeEnum.InteriorCellBlock };
                    block.SubBlocks.Add(subBlock);
                    mod.Cells.Records.Add(block);
                }
            })
            .Build();
        var files = await ReadTreeFiles(data, "Blocks.esp");
        using var recompiled = ScratchPlugin.For("Blocks.esp");

        var recompiledPath = (await Adapter.WriteFromTreeAsync(files, recompiled, [], EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();

        using var written = Fallout4Mod.CreateFromBinaryOverlay(
            new ModPath(ModKey.FromFileName("Blocks.esp"), recompiledPath), Fallout4Release.Fallout4);
        Assert.Equal(byName, written.Cells.Records.Select(block => block.BlockNumber));
    }

    [Fact]
    public async Task WriteFromTree_DerivesTheNextObjectId_FromTheHighestRecordNotTheOneTheSourceHolds()
    {
        using var data = new PluginFixtureBuilder("writetree-next-object-id")
            .WithPlugin(
                "Counter.esp",
                mod =>
                {
                    mod.Npcs.AddNew("OnlyNpc");
                    mod.ModHeader.Stats.NextFormID = 0x900;
                },
                writeParams: new BinaryWriteParameters { NextFormID = NextFormIDOption.NoCheck })
            .Build();
        var files = await ReadTreeFiles(data, "Counter.esp");
        using var recompiled = ScratchPlugin.For("Counter.esp");

        var recompiledPath = (await Adapter.WriteFromTreeAsync(files, recompiled, [], EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();

        using var written = Fallout4Mod.CreateFromBinaryOverlay(
            new ModPath(ModKey.FromFileName("Counter.esp"), recompiledPath), Fallout4Release.Fallout4);
        Assert.Equal(0x801u, written.ModHeader.Stats.NextFormID);
    }

    [Fact]
    public async Task WriteFromTree_RebuildsTheOverriddenForms_OfASourceHoldingNone()
    {
        var placedKey = default(FormKey);
        using var data = new PluginFixtureBuilder("writetree-overridden-forms")
            .WithPlugin("Base.esm", mod =>
            {
                var cell = new Cell(mod.GetNextFormKey(), Fallout4Release.Fallout4) { EditorID = "HarborCell" };
                var placed = new PlacedObject(mod.GetNextFormKey(), Fallout4Release.Fallout4);
                placedKey = placed.FormKey;
                cell.Temporary.Add(placed);
                mod.AddInteriorCells(cell);
            })
            .WithPlugin("Child.esp", (mod, built) =>
            {
                var baseMod = built.Single();
                var context = baseMod.EnumerateMajorRecordContexts<IPlacedObject, IPlacedObjectGetter>(baseMod.ToImmutableLinkCache()).Single();
                context.GetOrAddAsOverride(mod);
            })
            .Build();
        var files = await ReadTreeFiles(data, "Child.esp");
        using var recompiled = ScratchPlugin.For("Child.esp");

        var recompiledPath = (await Adapter.WriteFromTreeAsync(files, recompiled, ["Base.esm"], EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();

        using var written = Fallout4Mod.CreateFromBinaryOverlay(
            new ModPath(ModKey.FromFileName("Child.esp"), recompiledPath), Fallout4Release.Fallout4);
        Assert.Equal([placedKey], written.ModHeader.OverriddenForms?.Select(link => link.FormKey));
    }

    [Fact]
    public async Task WriteFromTree_OfAStarfieldOverrideOfALightMastersRecord_WritesItUnderThatMastersFormKey()
    {
        using var scratch = new ScratchDirectory("writetree-light-master");
        var loadOrder = LightMasterAndChild.LoadOrderIn(scratch);
        var source = (await Adapter.ReadSourceOfAsync(LightMasterAndChild.ChildIn(loadOrder), loadOrder)).Answered();
        using var recompiled = ScratchPlugin.For(LightMasterAndChild.Child.FileName);

        var recompiledPath = (await Adapter.WriteFromTreeAsync(source.Files, recompiled, source.Masters, loadOrder)).Answered();

        using var written = Adapter.OpenDocuments(
            new ModPath(LightMasterAndChild.Child, recompiledPath), loadOrder, SharedSchemaReflector.Instance.GetSchemas(GameRelease.Starfield),
            PluginStrings.None, PluginSourceStyles.None).Answered();
        Assert.Equal([LightMasterAndChild.Weapon.ToString()], written.Records.Select(record => record.FormKey));
    }

    public static TheoryData<string> NamesThatArePaths => [Path.GetFullPath("Live.esp"), Path.Combine("..", "Live.esp")];

    [Theory]
    [MemberData(nameof(NamesThatArePaths))]
    public void AScratchPlugin_NamedByMoreThanAFileName_IsRefused(string name) =>
        Assert.Throws<ArgumentException>(() => ScratchPlugin.For(name));

    [Fact]
    public async Task WriteFromTree_OfAStarfieldTree_WhoseMasterHeaderDoesNotRead_FailsNamingTheMaster()
    {
        using var scratch = new ScratchDirectory("writetree-unreadable-master");
        var loadOrder = LightMasterAndChild.LoadOrderIn(scratch);
        var source = (await Adapter.ReadSourceOfAsync(LightMasterAndChild.ChildIn(loadOrder), loadOrder)).Answered();
        File.WriteAllBytes(Path.Combine(scratch, LightMasterAndChild.Master.FileName), "not a plugin"u8.ToArray());
        using var recompiled = ScratchPlugin.For(LightMasterAndChild.Child.FileName);

        var written = await Adapter.WriteFromTreeAsync(source.Files, recompiled, source.Masters, loadOrder);

        Assert.Equal(LightMasterAndChild.Master.FileName, Assert.IsType<PluginFailure.MasterUnreadable>(written.Failure()).Master);
    }
}

public sealed class CompiledTreeDropTests
{
    private static readonly IPluginAdapter Adapter = TestAdapters.Mutagen();
    private static readonly ModKey Plugin = ModKey.FromFileName("Drops.esp");

    private static (string FormKey, string Field) Drop(IMajorRecordGetter record, string field) => (record.FormKey.ToString(), field);

    public static TheoryData<string, Func<Fallout4Mod, (string FormKey, string Field)[]>> Drops => new()
    {
        {
            "a collection alias with no member",
            mod =>
            {
                var quest = mod.Quests.AddNew("Quest");
                quest.Aliases = [new QuestReferenceAlias { Name = "Kept" }, new QuestCollectionAlias()];
                return [Drop(quest, "Aliases")];
            }
        },
        {
            "the second of two adjacent collection aliases, which reads back merged into the first",
            mod =>
            {
                var quest = mod.Quests.AddNew("Quest");
                quest.Aliases =
                [
                    new QuestCollectionAlias { Collection = [new CollectionAlias { AliasID = 3 }] },
                    new QuestCollectionAlias { Collection = [new CollectionAlias { AliasID = 4 }] },
                ];
                return [Drop(quest, "Aliases")];
            }
        },
        {
            "every drop of every record",
            mod =>
            {
                var faction = mod.Factions.AddNew("Faction");
                faction.Ranks.Add(new Rank());
                faction.Ranks.Add(new Rank());
                var npc = mod.Npcs.AddNew("Npc");
                npc.Attacks.Add(new Attack());
                return [Drop(faction, "Ranks"), Drop(npc, "Attacks")];
            }
        },
        {
            "a union of a kind Mutagen never reads for its type",
            mod =>
            {
                var faction = mod.Factions.AddNew("Faction");
                faction.VendorLocation = new LocationTargetRadius
                {
                    Radius = 1,
                    Target = new LocationFallback { Type = LocationTargetRadius.LocationType.NearReference, Data = 5 },
                };
                return [Drop(faction, "VendorLocation.Target.MutagenObjectType")];
            }
        },
        {
            "a package data entry with no value, though its other entries survive",
            mod =>
            {
                var package = mod.Packages.AddNew("Package");
                package.Data.Add(3, new APackageData());
                package.Data.Add(5, new PackageDataInt { Data = 7 });
                return [Drop(package, "Data")];
            }
        },
        {
            "a string in a localized plugin whose one text is in a language the read does not give",
            mod =>
            {
                mod.UsingLocalization = true;
                var door = mod.Doors.AddNew("Door");
                door.Name = new TranslatedString(Language.French, "La Porte");
                return [Drop(door, "Name")];
            }
        },
        {
            "a deleted NPC holding a field",
            mod =>
            {
                var npc = new Npc(mod) { EditorID = "Guy", MajorRecordFlagsRaw = (int)DeletedFlag.Bit };
                mod.Npcs.Add(npc);
                return [Drop(npc, "EditorID")];
            }
        },
        {
            "a cell with no children, whose group header fields Mutagen writes only with a child group",
            mod =>
            {
                mod.AddInteriorCells(new Cell(mod)
                {
                    EditorID = "Cell",
                    Timestamp = 1,
                    UnknownGroupData = 2,
                    PersistentTimestamp = 3,
                    PersistentUnknownGroupData = 4,
                    TemporaryTimestamp = 5,
                    TemporaryUnknownGroupData = 6,
                });
                return [];
            }
        },
        {
            "a quest and a topic with no children, whose group header fields Mutagen writes only with a child group",
            mod =>
            {
                var quest = mod.Quests.AddNew("Quest");
                quest.Timestamp = 1;
                quest.Unknown = 2;
                var withTopic = mod.Quests.AddNew("QuestWithTopic");
                withTopic.DialogTopics.Add(new DialogTopic(mod) { Quest = withTopic.ToLink(), Timestamp = 3, Unknown = 4 });
                return [];
            }
        },
        {
            "Mutagen's default location target, which an edit that leaves the target writes",
            mod =>
            {
                mod.Factions.AddNew("Faction").VendorLocation = new LocationTargetRadius { Radius = 1 };
                return [];
            }
        },
        {
            "a package whose data is out of key order, though Mutagen writes it sorted by key",
            mod =>
            {
                var package = mod.Packages.AddNew("Package");
                package.Data.Add(2, new PackageDataInt { Data = 7 });
                package.Data.Add(1, new PackageDataInt());
                return [];
            }
        },
        {
            "a string in a plugin not localized, though its language is not the one Mutagen reads it in",
            mod =>
            {
                mod.Doors.AddNew("Door").Name = new TranslatedString(Language.French, "La Porte");
                return [];
            }
        },
        { "a deleted reference holding only its base record", mod => DeletedReferenceInACell(mod, trap: false) },
        { "a deleted trap holding only its base record", mod => DeletedReferenceInACell(mod, trap: true) },
    };

    private static (string FormKey, string Field)[] DeletedReferenceInACell(Fallout4Mod mod, bool trap)
    {
        var cell = new Cell(mod) { EditorID = "Cell" };
        cell.Persistent.Add(DeletedReference(mod, trap, editorId: null));
        mod.AddInteriorCells(cell);
        return [];
    }

    [Theory]
    [MemberData(nameof(Drops))]
    public async Task DropsIn_NamesEachValueThePluginWrittenFromTheTreeDoesNotHold(string _, Func<Fallout4Mod, (string FormKey, string Field)[]> shape)
    {
        var mod = NewMod();
        var expected = shape(mod);

        var drops = await DropsOf(mod);

        Assert.Equal(expected.Order(), drops.Select(drop => (drop.Record.FormKey, drop.Field)).Order());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DropsIn_OfADeletedReferenceHoldingAFieldBesideItsBaseRecord_NamesTheField(bool trap)
    {
        var mod = NewMod();
        var cell = new Cell(mod) { EditorID = "Cell" };
        var reference = DeletedReference(mod, trap, editorId: "Ref");
        cell.Persistent.Add(reference);
        mod.AddInteriorCells(cell);

        var drops = await DropsOf(mod);

        Assert.Contains((reference.FormKey.ToString(), "EditorID"), drops.Select(drop => (drop.Record.FormKey, drop.Field)));
    }

    [Fact]
    public async Task DropsIn_OfADeletedCompressedCell_AnswersThatThePluginWrittenDoesNotReadBack_NamingTheCell()
    {
        var mod = NewMod();
        var cell = new Cell(mod) { MajorRecordFlagsRaw = (int)DeletedFlag.Bit, IsCompressed = true };
        mod.AddInteriorCells(cell);

        var unread = (await DropsAnswerOf(mod)).Failure();

        Assert.StartsWith($"Cell {cell.FormKey} — ", unread.Reason, StringComparison.Ordinal);
    }

    private static IPlaced DeletedReference(Fallout4Mod mod, bool trap, string? editorId)
    {
        var baseRecord = FormKey.Factory($"000801:{Plugin.FileName}");
        IPlaced reference = trap
            ? new PlacedMissile(mod) { Projectile = new FormLink<IProjectileGetter>(baseRecord) }
            : new PlacedObject(mod) { Base = new FormLinkNullable<IPlaceableObjectGetter>(baseRecord) };
        reference.EditorID = editorId;
        reference.MajorRecordFlagsRaw = (int)DeletedFlag.Bit;
        return reference;
    }

    private static Fallout4Mod NewMod() => new(Plugin, Fallout4Release.Fallout4);

    private static async Task<IReadOnlyList<DroppedValue>> DropsOf(Fallout4Mod mod) => (await DropsAnswerOf(mod)).Answered();

    private static async Task<Answer<IReadOnlyList<DroppedValue>, PluginFailure>> DropsAnswerOf(Fallout4Mod mod)
    {
        using var scratch = new ScratchDirectory("medit-drops-");
        var treeFolder = Directory.CreateDirectory(Path.Combine(scratch.Path, "tree")).FullName;
        await GameCodecs.For(GameRelease.Fallout4).SerializeWholeMod(mod, treeFolder, InlineWorkDropoff.Instance, CancellationToken.None);
        var files = Directory.EnumerateFiles(treeFolder, "*", SearchOption.AllDirectories)
            .Select(file => new TreeFile(Path.GetRelativePath(treeFolder, file), File.ReadAllBytes(file)))
            .ToList();
        var tree = (await Adapter.ReadTreeAsync(files, EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();
        return (await tree.SaveAsync(Path.Combine(scratch.Path, Plugin.FileName), [Plugin.FileName.String], [], tree.DropsIn)).Answered();
    }
}

public sealed class PluginWriterSaveTests
{
    private static async Task RewriteAsync(string pluginPath)
    {
        await TreeSaves.SaveAsync(pluginPath, prep =>
        {
            prep.Commit(TestMarks.Unheld, _ => false);
            return true;
        });
    }

    public static TheoryData<string, uint, uint> GeneratedPluginsWithAStaleHeader => new()
    {
        { StaleHeaderPlugins.SettingsFileName, 5, 0x804 },
        { StaleHeaderPlugins.LightFileName, 4, 0x803 },
        { StaleHeaderPlugins.FullFileName, 12, 0x813 },
    };

    [Theory]
    [MemberData(nameof(GeneratedPluginsWithAStaleHeader))]
    public async Task Save_OfAGeneratedPluginWithAStaleHeader_DerivesItsNextObjectIdAndNumRecordsFromContent(
        string fileName, uint derivedNumRecords, uint derivedNextObjectId)
    {
        using var folder = new ScratchDirectory("pw-save-stale-header");
        var stale = StaleHeaderPlugins.Named(fileName);
        stale.WriteInto(folder);
        var pluginPath = Path.Combine(folder, fileName);
        Assert.Equal((stale.StoredNextObjectId, stale.StoredNumRecords), HeaderStatsOf(pluginPath));

        await RewriteAsync(pluginPath);

        var (nextObjectId, numRecords) = HeaderStatsOf(pluginPath);
        Assert.Equal(derivedNumRecords, numRecords);
        Assert.Equal(derivedNextObjectId, nextObjectId);
    }

    private static (uint NextObjectId, uint NumRecords) HeaderStatsOf(string pluginPath)
    {
        using var plugin = Fallout4Mod.CreateFromBinaryOverlay(new ModPath(ModKey.FromFileName(Path.GetFileName(pluginPath)), pluginPath), Fallout4Release.Fallout4);
        return (plugin.ModHeader.Stats.NextFormID, plugin.ModHeader.Stats.NumRecords);
    }

    [Fact]
    public async Task ACommitOverNoFile_WithAFileAtThePluginsPath_LeavesIt()
    {
        using var data = new PluginFixtureBuilder("pw-save-over-no-file").WithPlugin("TestPlugin.esp").Build();
        var path = Path.Combine(data.DataFolder, "TestPlugin.esp");
        var before = Convert.ToHexString(await File.ReadAllBytesAsync(path));

        var committed = await TreeSaves.SaveAsync(path, prep => prep.CommitOverNoFile(TestMarks.Unheld));

        Assert.Equal(("TestPlugin.esp", before), (committed, Convert.ToHexString(await File.ReadAllBytesAsync(path))));
    }

    [Fact]
    public async Task ACommitReplacing_OfTheFileOfItsNameSpelledOtherwise_LeavesThePluginAloneUnderItsOwnName() =>
        Assert.Equal(((string?)null, "TestPlugin.esp", "TES4"), await CommittedReplacing((path, otherwise) => File.Move(path, otherwise)));

    [Fact]
    public async Task ACommitReplacing_OfItsNameHeldSpelledTwoWays_LeavesThePluginAlone() =>
        Assert.Equal(((string?)null, "TestPlugin.esp", "TES4"), await CommittedReplacing((_, otherwise) => File.WriteAllText(otherwise, "held")));

    [Theory]
    [InlineData("testplugin.ESP")]
    [InlineData("TestPlugin.esp")]
    public async Task ACommitReplacing_UnderAMarkNotHoldingAFileItReplaces_Throws_AndRemovesNothing(string unheld)
    {
        using var data = new PluginFixtureBuilder("pw-save-replacing-unheld").WithPlugin("TestPlugin.esp").Build();
        var path = Path.Combine(data.DataFolder, "TestPlugin.esp");
        var otherwise = Path.GetFullPath(Path.Combine(data.DataFolder, "testplugin.ESP"));

        await Assert.ThrowsAsync<InvalidOperationException>(() => TreeSaves.SaveAsync(path, prep =>
        {
            File.Move(path, otherwise);
            return prep.CommitReplacing(new HoldingAllBut(Path.GetFullPath(Path.Combine(data.DataFolder, unheld))));
        }));

        Assert.True(File.Exists(otherwise));
    }

    private sealed class HoldingAllBut(string unheld) : OwnWriteMark
    {
        protected override bool Covers(PluginAddress plugin) => true;

        protected override bool CoversFile(string path) => path != unheld;

        protected override bool CoversSourceFolder(string sourceFolder) => true;
    }

    private static async Task<(string? Why, string Spellings, string FirstBytes)> CommittedReplacing(Action<string, string> arrange)
    {
        using var data = new PluginFixtureBuilder("pw-save-replacing").WithPlugin("TestPlugin.esp").Build();
        var path = Path.Combine(data.DataFolder, "TestPlugin.esp");
        var why = await TreeSaves.SaveAsync(path, prep =>
        {
            arrange(path, Path.Combine(data.DataFolder, "testplugin.ESP"));
            return prep.CommitReplacing(TestMarks.Unheld);
        });
        return (why, string.Join(", ", FolderEntries.Of(data.DataFolder).Where(entry => string.Equals(entry, "TestPlugin.esp", StringComparison.OrdinalIgnoreCase))),
            System.Text.Encoding.ASCII.GetString((await File.ReadAllBytesAsync(path))[..4]));
    }

    [Fact]
    public async Task ACommitSettingAside_ThatCannotPutThePluginInPlace_PutsTheFileItSetAsideBack_AndSaysWhy()
    {
        using var data = new PluginFixtureBuilder("pw-save-setting-aside").WithPlugin("TestPlugin.esp").Build();
        var path = Path.Combine(data.DataFolder, "TestPlugin.esp");
        var before = Convert.ToHexString(await File.ReadAllBytesAsync(path));
        var entriesBefore = string.Join(", ", FolderEntries.Of(data.DataFolder));

        var why = await TreeSaves.SaveAsync(path, prep =>
        {
            Directory.Delete(Assert.Single(Directory.GetDirectories(data.DataFolder, ".medit_tmp_*")), recursive: true);
            return prep.CommitSettingAside(TestMarks.Unheld);
        });

        Assert.Equal(
            (true, before, entriesBefore),
            (why is not null, Convert.ToHexString(await File.ReadAllBytesAsync(path)), string.Join(", ", FolderEntries.Of(data.DataFolder))));
    }

    [Fact]
    public async Task ASave_RemovesALeftoverOfAWriterThatIsGone()
    {
        using var data = new PluginFixtureBuilder("pw-save-leftover")
            .WithPlugin("TestPlugin.esp")
            .Build();
        var leftover = TempLeftover.DeadWriters(data.DataFolder);

        await RewriteAsync(Path.Combine(data.DataFolder, "TestPlugin.esp"));

        Assert.False(File.Exists(leftover));
    }

    [Fact]
    public async Task Commit_ThatCannotMoveTheNewBinaryIn_LeavesTheOldOne()
    {
        using var data = new PluginFixtureBuilder("pw-commit-keeps-old")
            .WithPlugin("TestPlugin.esp")
            .Build();
        var pluginPath = Path.Combine(data.DataFolder, "TestPlugin.esp");
        var before = File.ReadAllBytes(pluginPath);

        var entriesBefore = FolderEntries.Of(data.DataFolder);

        await TreeSaves.SaveAsync(pluginPath, prep =>
        {
            var added = FolderEntries.TheOneAddedTo(data.DataFolder, entriesBefore);
            File.Delete(Path.Combine(added, "TestPlugin.esp"));

            return Assert.IsType<string>(prep.Commit(TestMarks.Unheld, _ => false));
        });

        Assert.Equal(before, File.ReadAllBytes(pluginPath));
    }

    [Fact]
    public async Task Commit_WithALoadOrder_WritesTheMasterListInThatOrder()
    {
        using var data = new PluginFixtureBuilder("adapter-masters")
            .WithPlugin("AlphaBase.esm", mod => mod.Npcs.AddNew("AlphaNpc"))
            .WithPlugin("BetaBase.esm", mod => mod.Npcs.AddNew("BetaNpc"))
            .WithPlugin("Patch.esp", (mod, built) =>
            {
                foreach (var npc in built.SelectMany(b => b.Npcs))
                    mod.Npcs.GetOrAddAsOverride(npc);
            })
            .Build();
        var patchPath = Path.Combine(data.DataFolder, "Patch.esp");
        var reversed = new[] { "BetaBase.esm", "AlphaBase.esm" };

        using (var natural = Fallout4Mod.CreateFromBinaryOverlay(
            new ModPath(ModKey.FromFileName("Patch.esp"), patchPath), Fallout4Release.Fallout4))
        {
            Assert.NotEqual(reversed, natural.ModHeader.MasterReferences.Select(m => m.Master.FileName.ToString()));
        }

        await TreeSaves.SaveAsync(patchPath, prep =>
        {
            prep.Commit(TestMarks.Unheld, _ => false);
            return true;
        }, reversed);

        using var reread = Fallout4Mod.CreateFromBinaryOverlay(
            new ModPath(ModKey.FromFileName("Patch.esp"), patchPath), Fallout4Release.Fallout4);
        Assert.Equal(reversed, reread.ModHeader.MasterReferences.Select(m => m.Master.FileName.ToString()));
    }

    [Fact]
    public async Task Save_WhoseLoadOrderLacksAMasterTheTreeReferences_FailsNamingIt_AndLeavesTheBinary()
    {
        using var folder = new ScratchDirectory("pw-save-master-not-in-load-order");
        var pluginPath = Path.Combine(folder, "Fixture.esp");
        var mod = new Fallout4Mod(ModKey.FromFileName("Fixture.esp"), Fallout4Release.Fallout4);
        var npc = mod.Npcs.AddNew("Npc");
        npc.Race.SetTo(new FormKey(ModKey.FromFileName("Master.esm"), 0x800));
        npc.Class.SetTo(new FormKey(ModKey.FromFileName("Other.esm"), 0x800));
        mod.WriteToBinary(pluginPath);
        var before = File.ReadAllBytes(pluginPath);
        var adapter = TestAdapters.Mutagen();
        var source = (await adapter.ReadSourceOfAsync(
            new RegisteredPlugin("Fixture.esp", "FixtureMod", pluginPath, new PluginProvider.FromMod("FixtureMod", folder, folder), Line: null, HandedStrings.Of(pluginPath)),
            EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();
        var tree = (await adapter.ReadTreeAsync(source.Files, EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();

        var saved = await tree.SaveAsync(pluginPath, ["Other.esm", "Fixture.esp"], ["Master.esm", "Other.esm"], save =>
        {
            save.Commit(TestMarks.Unheld, _ => false);
            return true;
        });

        Assert.False(saved.Holds(out _, out var failure));
        Assert.Equal("it references Master.esm, which the load order does not hold", Assert.IsType<PluginFailure.MasterNotInLoadOrder>(failure).Reason);
        Assert.Equal(before, File.ReadAllBytes(pluginPath));
    }

    [Fact]
    public async Task ATreeSaved_ReadsTheStylesOfTheMastersItReferencesAlone_SoAnUnrelatedPluginWhoseHeaderDoesNotReadIsNoFailure()
    {
        using var folder = new ScratchDirectory("pw-save-unrelated-unreadable");
        var (masterPath, childPath) = LightMasterAndChild.Write(folder);
        var unrelatedPath = Path.Combine(folder, "Unrelated.esm");
        File.WriteAllBytes(unrelatedPath, "not a plugin"u8.ToArray());
        var loadOrder = SnapshotPlugins.Snapshot(folder, null, GameRelease.Starfield,
        [
            new LoadOrderEntry(LightMasterAndChild.Master.FileName, masterPath, PluginOrigin.DataDirectory, 0, Enabled: true, Winning: true),
            new LoadOrderEntry("Unrelated.esm", unrelatedPath, PluginOrigin.DataDirectory, 1, Enabled: true, Winning: true),
            new LoadOrderEntry(LightMasterAndChild.Child.FileName, childPath, PluginOrigin.DataDirectory, 2, Enabled: true, Winning: true),
        ]);
        var adapter = TestAdapters.Mutagen();
        var source = (await adapter.ReadSourceOfAsync(LightMasterAndChild.ChildIn(loadOrder), loadOrder)).Answered();
        var tree = (await adapter.ReadTreeAsync(source.Files, loadOrder)).Answered();

        (await tree.SaveAsync(childPath, [LightMasterAndChild.Master.FileName, "Unrelated.esm"], [LightMasterAndChild.Master.FileName], save =>
        {
            save.Commit(TestMarks.Unheld, _ => false);
            return true;
        })).Answered();
    }

    public static TheoryData<string, Action<Fallout4Mod, ModKey>> TreesNamingAPluginInAnotherCase => new()
    {
        { "a reference", (mod, spelled) => mod.Npcs.AddNew("Npc").Race.SetTo(new FormKey(spelled, 0x800)) },
        { "an override", (mod, spelled) => mod.Npcs.Add(new Npc(new FormKey(spelled, 0x800), Fallout4Release.Fallout4) { EditorID = "Npc" }) },
    };

    [Theory]
    [MemberData(nameof(TreesNamingAPluginInAnotherCase))]
    public async Task Save_OfATreeNamingAPluginInAnotherCaseThanTheMasterOrder_WritesTheMasterUnderTheMasterOrdersSpelling(
        string _, Action<Fallout4Mod, ModKey> name)
    {
        using var folder = new ScratchDirectory("pw-save-master-case");
        var pluginPath = Path.Combine(folder, "Fixture.esp");
        var mod = new Fallout4Mod(ModKey.FromFileName("Fixture.esp"), Fallout4Release.Fallout4);
        name(mod, ModKey.FromFileName("UPPER.ESP"));
        mod.WriteToBinary(pluginPath);
        var adapter = TestAdapters.Mutagen();
        var source = (await adapter.ReadSourceOfAsync(
            new RegisteredPlugin("Fixture.esp", "FixtureMod", pluginPath, new PluginProvider.FromMod("FixtureMod", folder, folder), Line: null, HandedStrings.Of(pluginPath)),
            EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();
        var tree = (await adapter.ReadTreeAsync(source.Files, EmptyLoadOrder.Of(GameRelease.Fallout4))).Answered();

        (await tree.SaveAsync(pluginPath, ["Upper.esp", "UPPER.ESP", "Fixture.esp"], ["UPPER.ESP"], save =>
        {
            save.Commit(TestMarks.Unheld, _ => false);
            return true;
        })).Answered();

        using var written = Fallout4Mod.CreateFromBinaryOverlay(new ModPath(mod.ModKey, pluginPath), Fallout4Release.Fallout4);
        Assert.Equal(["Upper.esp"], written.ModHeader.MasterReferences.Select(master => master.Master.FileName.String));
    }

    [Fact]
    public async Task Save_OfAStarfieldOverrideOfALightMastersRecord_WritesItUnderThatMastersFormKey_AndDropsNothing()
    {
        using var scratch = new ScratchDirectory("pw-save-light-master");
        var loadOrder = LightMasterAndChild.LoadOrderIn(scratch);
        var child = LightMasterAndChild.ChildIn(loadOrder);
        var adapter = TestAdapters.Mutagen();
        var source = (await adapter.ReadSourceOfAsync(child, loadOrder)).Answered();
        var tree = (await adapter.ReadTreeAsync(source.Files, loadOrder)).Answered();

        var drops = (await tree.SaveAsync(child.Path, source.Masters, source.Masters, save =>
        {
            var dropped = tree.DropsIn(save).Answered();
            save.Commit(TestMarks.Unheld, _ => false);
            return dropped;
        })).Answered();

        Assert.Empty(drops);
        using var written = adapter.OpenDocuments(
            new ModPath(LightMasterAndChild.Child, child.Path), loadOrder, SharedSchemaReflector.Instance.GetSchemas(GameRelease.Starfield),
            PluginStrings.None, PluginSourceStyles.None).Answered();
        Assert.Equal([LightMasterAndChild.Weapon.ToString()], written.Records.Select(record => record.FormKey));
    }

    [Fact]
    public async Task Save_OfAStarfieldTree_WhoseMasterHeaderDoesNotRead_Fails_AndLeavesTheBinary()
    {
        using var scratch = new ScratchDirectory("pw-save-unreadable-master");
        var loadOrder = LightMasterAndChild.LoadOrderIn(scratch);
        var child = LightMasterAndChild.ChildIn(loadOrder);
        var adapter = TestAdapters.Mutagen();
        var source = (await adapter.ReadSourceOfAsync(child, loadOrder)).Answered();
        var tree = (await adapter.ReadTreeAsync(source.Files, loadOrder)).Answered();
        File.WriteAllBytes(Path.Combine(scratch, LightMasterAndChild.Master.FileName), "not a plugin"u8.ToArray());
        var before = File.ReadAllBytes(child.Path);

        var saved = await tree.SaveAsync(child.Path, source.Masters, source.Masters, save =>
        {
            save.Commit(TestMarks.Unheld, _ => false);
            return true;
        });

        Assert.Equal(LightMasterAndChild.Master.FileName, Assert.IsType<PluginFailure.MasterUnreadable>(saved.Failure()).Master);
        Assert.Equal(before, File.ReadAllBytes(child.Path));
    }

    [Fact]
    public async Task TheDropCheck_OfAStarfieldSave_WhoseMasterTurnsUnreadableAfterTheWrite_ReadsTheStylesTheWriteUsed()
    {
        using var scratch = new ScratchDirectory("pw-save-master-turns-unreadable");
        var loadOrder = LightMasterAndChild.LoadOrderIn(scratch);
        var child = LightMasterAndChild.ChildIn(loadOrder);
        var adapter = TestAdapters.Mutagen();
        var source = (await adapter.ReadSourceOfAsync(child, loadOrder)).Answered();
        var tree = (await adapter.ReadTreeAsync(source.Files, loadOrder)).Answered();

        var drops = (await tree.SaveAsync(child.Path, source.Masters, source.Masters, save =>
        {
            File.WriteAllBytes(Path.Combine(scratch, LightMasterAndChild.Master.FileName), "not a plugin"u8.ToArray());
            return tree.DropsIn(save).Answered();
        })).Answered();

        Assert.Empty(drops);
    }
}

public sealed class PluginWriterStringsAtomicityTests : IDisposable
{
    private const string PluginName = "StringsFixture.esp";
    private readonly ScratchDirectory _dataFolder = new("medit-strings-atomicity-");
    private readonly string _pluginPath;
    private readonly string _stringsDir;

    public PluginWriterStringsAtomicityTests()
    {
        _pluginPath = Path.Combine(_dataFolder, PluginName);
        _stringsDir = Path.Combine(_dataFolder, "Strings");

        var original = new Fallout4Mod(ModKey.FromFileName(PluginName), Fallout4Release.Fallout4);
        var book = original.Books.AddNew("TestBook");
        book.Name = new TranslatedString(Language.English, "The Original Title");
        book.Description = new TranslatedString(Language.English, "The original description.");
        original.UsingLocalization = true;
        original.WriteToBinary(_pluginPath);
    }

    public void Dispose() => _dataFolder.Dispose();

    private Task<T> SaveModifiedAsync<T>(Func<PreparedPluginSave, T> land) => TreeSaves.SaveAsync(
        _pluginPath,
        land,
        loadOrder: null,
        ("The Original Title", "The New Title"),
        ("The original description.", "The new description."),
        ("TestBook", "RenamedBook"));

    private static bool IsTheZeroEntryStubTheWriterEmitsForEveryLanguage(string fileName) =>
        fileName.EndsWith(".ILSTRINGS", StringComparison.OrdinalIgnoreCase);

    private Dictionary<string, byte[]> ReadStringsFiles() =>
        Directory.GetFiles(_stringsDir).ToDictionary(f => Path.GetFileName(f), File.ReadAllBytes);

    [Fact]
    public async Task SaveAsync_LocalizedMod_LeavesFinalStringsFilesUntouchedBeforeCommit_AndTheDataFolderAsItWasOnceDisposedUncommitted()
    {
        var originalFiles = ReadStringsFiles();
        var entriesBefore = FolderEntries.Of(_dataFolder);

        var afterPrepare = await SaveModifiedAsync(_ => ReadStringsFiles());

        Assert.Equal(originalFiles, afterPrepare);
        Assert.Equal(entriesBefore, FolderEntries.Of(_dataFolder));
    }

    [Fact]
    public async Task Commit_LocalizedMod_CommitsNewStringsContentAtomically()
    {
        var originalFiles = ReadStringsFiles();
        var entriesBefore = FolderEntries.Of(_dataFolder);

        await SaveModifiedAsync(prep =>
        {
            prep.Commit(TestMarks.Unheld, _ => false);
            return true;
        });

        var afterCommit = ReadStringsFiles();
        Assert.Equal(
            originalFiles.Keys.Order().Select(name => (name, Rewritten: !IsTheZeroEntryStubTheWriterEmitsForEveryLanguage(name))),
            afterCommit.Keys.Order().Select(name => (name, Rewritten: !originalFiles[name].AsSpan().SequenceEqual(afterCommit[name]))));
        Assert.Equal(entriesBefore, FolderEntries.Of(_dataFolder));
    }

    [Fact]
    public async Task Commit_ThatCannotWriteTheStrings_LeavesTheOldBinary()
    {
        var before = File.ReadAllBytes(_pluginPath);

        var entriesBefore = FolderEntries.Of(_dataFolder);

        await SaveModifiedAsync(prep =>
        {
            var added = FolderEntries.TheOneAddedTo(_dataFolder, entriesBefore);
            File.Delete(Directory.GetFiles(Path.Combine(added, "Strings"))[0]);

            return Assert.IsType<string>(prep.Commit(TestMarks.Unheld, _ => false));
        });

        Assert.Equal(before, File.ReadAllBytes(_pluginPath));
    }
}
