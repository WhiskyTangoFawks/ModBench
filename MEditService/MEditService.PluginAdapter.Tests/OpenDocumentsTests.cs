using System.Runtime.CompilerServices;
using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Assets;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Skyrim.Assets;
using Noggog;
using static Mutagen.Bethesda.Skyrim.SkyrimModBinaryTranslationMixIn;
using static Mutagen.Bethesda.Starfield.StarfieldModBinaryTranslationMixIn;
using SkyrimRecords = Mutagen.Bethesda.Skyrim;
using StarfieldRecords = Mutagen.Bethesda.Starfield;

namespace MEditService.PluginAdapter.Tests;

public sealed class PluginDocumentReadTests
{
    private const string PluginName = "Documents.esp";

    private static readonly IPluginAdapter Adapter = TestAdapters.Mutagen();

    private static readonly IReadOnlyDictionary<string, RecordTableSchema> Schemas =
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    private static IPluginDocuments OpenDocuments(string fileName, string path) =>
        Adapter.OpenDocuments(new ModPath(ModKey.FromFileName(fileName), path), EmptyLoadOrder.Of(GameRelease.Fallout4), Schemas, PluginStrings.None, PluginSourceStyles.None).Answered();

    [Theory]
    [InlineData("weap")]
    [InlineData("stat")]
    public void OpenDocuments_SpreadsATopLevelGroupsRecordsAcrossTheStream_AmongTheRecordsOfTheOthers(string recordType)
    {
        using var data = new PluginFixtureBuilder("documents-spread")
            .WithPlugin(PluginName, mod =>
            {
                var cell = new Cell(mod) { EditorID = "SpreadCell" };
                cell.Temporary.AddRange(Enumerable.Range(0, 12).Select(placed => new PlacedObject(mod) { EditorID = $"Placed{placed}" }));
                mod.AddInteriorCells(cell);
                mod.Weapons.Set(Enumerable.Range(0, 4).Select(weapon => new Weapon(mod) { EditorID = $"Weapon{weapon}" }));
                mod.Statics.Set(Enumerable.Range(0, 4).Select(statics => new Static(mod) { EditorID = $"Static{statics}" }));
            })
            .Build();
        var path = Path.Combine(data.DataFolder, PluginName);

        using var documents = OpenDocuments(PluginName, path);
        var positions = documents.Records.Select((document, position) => (document.RecordType, position))
            .Where(d => d.RecordType == recordType).Select(d => d.position).ToList();

        Assert.Equal(4, positions.Count);
        Assert.All(positions.Zip(positions.Skip(1), (before, after) => after - before), gap => Assert.True(gap > 2, $"{recordType} documents at {string.Join(", ", positions)}"));
    }

    [Fact]
    public void OpenDocuments_YieldsThePluginHeaderAsTheWholeModDoorsRootDocument()
    {
        using var data = new PluginFixtureBuilder("documents-header")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("DocumentNpc"))
            .Build();
        var path = Path.Combine(data.DataFolder, PluginName);

        using var documents = OpenDocuments(PluginName, path);

        Assert.Equal(PluginHeader.RecordType, documents.Header.RecordType);
        Assert.Equal($"000000:{PluginName}", documents.Header.FormKey);
        Assert.Contains($"\"ModKey\": \"{PluginName}\"", documents.Header.Text, StringComparison.Ordinal);
        Assert.DoesNotContain(documents.Records, d => d.RecordType == PluginHeader.RecordType);
    }

    [Fact]
    public void OpenDocuments_YieldsARecordTheCodecCannotRead_AsItsIdentityAndItsDiagnosis()
    {
        using var scratch = new ScratchDirectory("documents-unreadable-perk");
        MisshapedPerkPlugin.Plugin.WriteInto(scratch.Path);
        var path = Path.Combine(scratch.Path, MisshapedPerkPlugin.FileName);

        using var documents = OpenDocuments(MisshapedPerkPlugin.FileName, path);
        var perks = documents.Records.Where(d => d.RecordType == "perk").ToList();

        var unreadable = perks.Single(d => d.FormKey == MisshapedPerkPlugin.FormKey);
        Assert.NotNull(unreadable.ParseDiagnosis);
        Assert.Contains("did not have expected parameter type flag", unreadable.ParseDiagnosis);

        using var stub = JsonDocument.Parse(unreadable.Text);
        Assert.Equal(
            ["FormKey", "EditorID"],
            stub.RootElement.EnumerateObject().Select(p => p.Name).ToList());

        Assert.All(perks.Where(d => d.FormKey != MisshapedPerkPlugin.FormKey), d => Assert.Null(d.ParseDiagnosis));
    }

    public static TheoryData<GameRelease, string, byte[], string> Shapes => LosslessShapes.All;

    [Theory]
    [MemberData(nameof(Shapes))]
    public void OpenDocuments_OfAShapeMutagenReadsWithoutLoss_YieldsWhatTheRecordHeld(GameRelease release, string _, byte[] plugin, string held)
    {
        using var scratch = new ScratchDirectory("documents-lossless-shape");
        var path = Path.Combine(scratch.Path, LosslessShapes.Plugin.FileName);
        File.WriteAllBytes(path, plugin);

        using var documents = Adapter.OpenDocuments(
            new ModPath(LosslessShapes.Plugin, path), EmptyLoadOrder.Of(release), SharedSchemaReflector.Instance.GetSchemas(release), PluginStrings.None, PluginSourceStyles.None).Answered();
        var text = string.Concat(documents.Records.Select(document => document.Text));

        Assert.Contains(held, string.Concat(text.Where(c => !char.IsWhiteSpace(c))), StringComparison.Ordinal);
    }

    [Fact]
    public void OpenDocuments_GivesARecordTypeWhoseGroupMutagenCannotEnumerate_ItsDiagnosis()
    {
        using var scratch = new ScratchDirectory("documents-unenumerable-group");
        var path = Path.Combine(scratch.Path, PluginName);
        File.WriteAllBytes(path, RawPlugin.Plugin(RawPlugin.Tes4(),
            RawPlugin.Group("NPC_", RawPlugin.Record("NPC_", 0x800, RawPlugin.EditorId("Npc")), RawPlugin.Misc(0x801, "Stray"))));

        using var documents = OpenDocuments(PluginName, path);

        Assert.Empty(documents.Records);
        var failure = Assert.Single(documents.Failures);
        Assert.Equal("npc_", failure.RecordType);
        Assert.Contains("MISC", failure.Diagnosis, StringComparison.Ordinal);
    }

    [Fact]
    public void OpenDocuments_GivesAContainerWhoseGroupMutagenCannotEnumerate_ItsDiagnosis_AndReadsEveryRecordBeforeItOnce()
    {
        using var data = new PluginFixtureBuilder("documents-unenumerable-container")
            .WithPlugin(PluginName, mod =>
            {
                var cell = new Cell(mod) { EditorID = "BeforeTheQuests" };
                cell.Temporary.AddRange(Enumerable.Range(0, 3).Select(placed => new PlacedObject(mod) { EditorID = $"Placed{placed}" }));
                mod.AddInteriorCells(cell);
            })
            .Build();
        var path = Path.Combine(data.DataFolder, PluginName);
        File.WriteAllBytes(path, RawPlugin.Concat(File.ReadAllBytes(path),
            RawPlugin.Group("QUST", RawPlugin.Record("QUST", 0xA00, RawPlugin.EditorId("Quest")), RawPlugin.Misc(0xA01, "Stray"))));

        using var documents = OpenDocuments(PluginName, path);
        var read = documents.Records.Select(d => d.RecordType).ToList();

        Assert.Equal(["cell", "refr", "refr", "refr"], read.Order(StringComparer.Ordinal));
        Assert.Equal(["dial", "dlbr", "info", "qust", "scen"], documents.Failures.Select(failure => failure.RecordType).Order(StringComparer.Ordinal));
        Assert.All(documents.Failures, failure => Assert.Contains("MISC", failure.Diagnosis, StringComparison.Ordinal));
    }

    [Fact]
    public void OpenDocuments_GivesACellTheBlockCoordinatesItsGrupHierarchyPutsItAt()
    {
        using var data = CellFixture("documents-cell", out var extCellFormKey);
        var path = Path.Combine(data.DataFolder, PluginName);

        using var documents = OpenDocuments(PluginName, path);
        var cell = documents.Records.Single(d => d.RecordType == "cell" && d.FormKey == extCellFormKey);

        Assert.Equal(new CellStructure("000800:Documents.esp", 3, 4, 1, 2, IsInterior: false), cell.Cell);
    }

    [Fact]
    public void OpenDocuments_GivesACellEveryChildRecordItsGrupHolds_BesideItsDocument()
    {
        using var data = CellFixture("documents-contents", out var extCellFormKey);
        var path = Path.Combine(data.DataFolder, PluginName);

        using var documents = OpenDocuments(PluginName, path);
        var cell = documents.Records.Single(d => d.RecordType == "cell" && d.FormKey == extCellFormKey);

        Assert.NotNull(cell.Contents);
        Assert.Equal(
            [
                new ChildRecord("000802:Documents.esp", "Persistent", 0),
                new ChildRecord("000803:Documents.esp", "Temporary", 0),
                new ChildRecord("000804:Documents.esp", "Landscape", 0),
                new ChildRecord("000805:Documents.esp", "NavigationMeshes", 0),
            ],
            cell.Contents.OrderBy(c => c.FormKey, StringComparer.Ordinal));
    }

    [Fact]
    public void OpenDocuments_GivesAQuestEveryChildRecordItsGrupHolds_BesideItsDocument()
    {
        string questFormKey = "", topicFormKey = "";
        using var data = new PluginFixtureBuilder("documents-quest-contents")
            .WithPlugin(PluginName, mod =>
            {
                var quest = mod.Quests.AddNew("DocumentQuest");
                var topic = new DialogTopic(mod) { EditorID = "DocumentTopic" };
                quest.DialogTopics.Add(topic);
                (questFormKey, topicFormKey) = (quest.FormKey.ToString(), topic.FormKey.ToString());
            })
            .Build();
        var path = Path.Combine(data.DataFolder, PluginName);

        using var documents = OpenDocuments(PluginName, path);
        var quest = documents.Records.Single(d => d.RecordType == "qust" && d.FormKey == questFormKey);

        Assert.Equal([new ChildRecord(topicFormKey, "DialogTopics", 0)], quest.Contents ?? []);
    }

    private static PluginFixtureData CellFixture(string prefix, out string extCellFormKey)
    {
        var formKey = string.Empty;
        var data = new PluginFixtureBuilder(prefix)
            .WithPlugin(PluginName, mod =>
            {
                var worldspace = mod.Worldspaces.AddNew("DocumentWorld");
                var cell = new Cell(mod) { EditorID = "DocumentCell" };
                formKey = cell.FormKey.ToString();
                cell.Persistent.Add(new PlacedObject(mod) { EditorID = "kept" });
                cell.Temporary.Add(new PlacedArrow(mod) { EditorID = "arrow" });
                cell.Landscape = new Landscape(mod);
                cell.NavigationMeshes.Add(new NavigationMesh(mod));
                var subBlock = new WorldspaceSubBlock { BlockNumberX = 1, BlockNumberY = 2 };
                subBlock.Items.Add(cell);
                var block = new WorldspaceBlock { BlockNumberX = 3, BlockNumberY = 4 };
                block.Items.Add(subBlock);
                worldspace.SubCells.Add(block);
            })
            .Build();
        extCellFormKey = formKey;
        return data;
    }
}

public sealed class PluginDocumentRetentionTests
{
    private const string PluginName = "Retained.esp";
    private const int EditorIdLength = 60_000;
    private const int BatchCharacters = 16 * 1024 * 1024;

    private static readonly int RecordsPastABatchAndEveryRecordInFlightWhenItCloses =
        BatchCharacters / EditorIdLength + Environment.ProcessorCount + 2;

    private static readonly IReadOnlyDictionary<string, RecordTableSchema> Schemas =
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    [Fact]
    public void OpenDocuments_LetsGoOfADocumentItHasYielded_BeforeItReadsTheLast()
    {
        using var data = new PluginFixtureBuilder("documents-retention")
            .WithPlugin(PluginName, mod => AddNpcsWithLongEditorIds(mod, RecordsPastABatchAndEveryRecordInFlightWhenItCloses))
            .Build();
        using var documents = TestAdapters.Mutagen().OpenDocuments(
            new ModPath(ModKey.FromFileName(PluginName), Path.Combine(data.DataFolder, PluginName)), EmptyLoadOrder.Of(GameRelease.Fallout4), Schemas,
            PluginStrings.None, PluginSourceStyles.None).Answered();

        Assert.False(FirstIsHeldWhenTheLastIsRead(documents.Records));
    }

    private static void AddNpcsWithLongEditorIds(Fallout4Mod mod, int count)
    {
        for (var i = 0; i < count; i++) mod.Npcs.AddNew($"{i:D5}{new string('E', EditorIdLength - 5)}");
    }

    private static bool FirstIsHeldWhenTheLastIsRead(IEnumerable<PluginDocument> documents)
    {
        using var reading = documents.GetEnumerator();
        var first = WeaklyTheFirst(reading);
        var read = 1;
        while (read < RecordsPastABatchAndEveryRecordInFlightWhenItCloses && reading.MoveNext()) read++;
        Assert.Equal(RecordsPastABatchAndEveryRecordInFlightWhenItCloses, read);
        return IsHeld(first);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static WeakReference WeaklyTheFirst(IEnumerator<PluginDocument> reading)
    {
        Assert.True(reading.MoveNext());
        return new WeakReference(reading.Current);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static bool IsHeld(WeakReference weak)
    {
        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();
        return weak.IsAlive;
    }
}

public sealed class DeletedRecordDocumentTests
{
    private const string PluginName = "DeletedNpc.esp";
    private static readonly FormKey Npc = FormKey.Factory("000800:DeletedNpc.esp");

    private static readonly IPluginAdapter Adapter = TestAdapters.Mutagen();

    private static readonly IReadOnlyDictionary<string, RecordTableSchema> Schemas =
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    private static PluginDocument NpcDocumentOf(Action<string> write) => DocumentOf(Npc, write);

    private static PluginDocument DocumentOf(FormKey npc, Action<string> write)
    {
        using var directory = new ScratchDirectory("deleted-record-document-");
        var path = Path.Combine(directory.Path, PluginName);
        write(path);

        using var documents = Adapter.OpenDocuments(
            new ModPath(ModKey.FromFileName(PluginName), path), EmptyLoadOrder.Of(GameRelease.Fallout4), Schemas, PluginStrings.None, PluginSourceStyles.None).Answered();
        return documents.Records.Single(d => d.FormKey == npc.ToString());
    }

    [Theory]
    [InlineData("000800:DeletedNpc.esp")]
    [InlineData("000801:Master.esm", "Master.esm")]
    public void OpenDocuments_YieldsADeletedRecordWithNoSubrecordAsItsHeader_ItsOwnOrAnOverrideOfAMasters(string formKey, params string[] masters)
    {
        var npc = FormKey.Factory(formKey);

        var document = DocumentOf(npc, path => DeletedNpcPlugin.WriteEmpty(path, npc, [.. masters.Select(master => ModKey.FromFileName(master))]));

        Assert.Null(document.ParseDiagnosis);
    }

    [Fact]
    public void OpenDocuments_YieldsADeletedRecordThatStillHoldsFields_AsItsKeyAndEditorId_WithADiagnosisNamingIt()
    {
        var document = NpcDocumentOf(path => DeletedNpcPlugin.WriteHoldingFields(path, Npc));

        Assert.StartsWith("Npc 000800:DeletedNpc.esp (Guy) — ", document.ParseDiagnosis, StringComparison.Ordinal);
        Assert.Equal("{\n  \"FormKey\": \"000800:DeletedNpc.esp\",\n  \"EditorID\": \"Guy\"\n}", document.Text);
    }

    [Fact]
    public void OpenDocuments_YieldsADeletedOverrideOfALightMastersRecordWithNoSubrecordAsItsHeader()
    {
        using var directory = new ScratchDirectory("deleted-light-override-");
        var lightMaster = new StarfieldRecords.StarfieldMod(ModKey.FromFileName("LightNpcs.esm"), StarfieldRecords.StarfieldRelease.Starfield);
        lightMaster.ModHeader.Flags |= StarfieldRecords.StarfieldModHeader.HeaderFlag.Light;
        var overridden = new FormKey(lightMaster.ModKey, 0x801);
        lightMaster.Npcs.Add(new Mutagen.Bethesda.Starfield.Npc(overridden, StarfieldRecords.StarfieldRelease.Starfield) { EditorID = "Guy" });
        var masterPath = Path.Combine(directory.Path, lightMaster.ModKey.FileName);
        lightMaster.WriteToBinary(masterPath);

        var plugin = new StarfieldRecords.StarfieldMod(ModKey.FromFileName(PluginName), StarfieldRecords.StarfieldRelease.Starfield);
        plugin.ModHeader.MasterReferences.Add(new MasterReference { Master = lightMaster.ModKey });
        plugin.Npcs.Add(new Mutagen.Bethesda.Starfield.Npc(overridden, StarfieldRecords.StarfieldRelease.Starfield) { MajorRecordFlagsRaw = 0x20 });
        var path = Path.Combine(directory.Path, PluginName);
        plugin.WriteToBinary(path, new BinaryWriteParameters
        {
            MastersListContent = MastersListContentOption.NoCheck,
            MasterFlagsLookup = new Cache<IModMasterStyledGetter, ModKey>(m => m.ModKey) { lightMaster },
        });
        var loadOrder = SnapshotPlugins.Snapshot(directory.Path, null, GameRelease.Starfield,
        [
            new LoadOrderEntry(lightMaster.ModKey.FileName, masterPath, PluginOrigin.DataDirectory, 0, Enabled: true, Winning: true),
            new LoadOrderEntry(PluginName, path, PluginOrigin.DataDirectory, 1, Enabled: true, Winning: true),
        ]);

        using var documents = Adapter.OpenDocuments(
            new ModPath(plugin.ModKey, path), loadOrder, SharedSchemaReflector.Instance.GetSchemas(GameRelease.Starfield), PluginStrings.None, PluginSourceStyles.None).Answered();

        Assert.Null(documents.Records.Single(d => d.FormKey == overridden.ToString()).ParseDiagnosis);
    }
}

public sealed class SkyrimDocumentReadTests
{
    private const string PluginName = "Skyrim.esp";

    private static readonly IPluginAdapter Adapter = TestAdapters.Mutagen();

    [Fact]
    public void OpenDocuments_ReadsEverySkyrimRecord_EachContainerWithTheChildrenItsGrupHolds()
    {
        using var scratch = new ScratchDirectory("documents-skyrim");
        var mod = new SkyrimRecords.SkyrimMod(ModKey.FromFileName(PluginName), SkyrimRecords.SkyrimRelease.SkyrimSE);
        var quest = mod.Quests.AddNew("SkyrimQuest");
        var topic = mod.DialogTopics.AddNew("SkyrimTopic");
        topic.Quest.SetTo(quest);
        var response = new SkyrimRecords.DialogResponses(mod);
        topic.Responses.Add(response);
        var cell = new SkyrimRecords.Cell(mod) { EditorID = "SkyrimCell" };
        var placed = new SkyrimRecords.PlacedObject(mod);
        cell.Temporary.Add(placed);
        var subBlock = new SkyrimRecords.CellSubBlock { BlockNumber = 0, GroupType = SkyrimRecords.GroupTypeEnum.InteriorCellSubBlock };
        subBlock.Cells.Add(cell);
        var block = new SkyrimRecords.CellBlock { BlockNumber = 0, GroupType = SkyrimRecords.GroupTypeEnum.InteriorCellBlock };
        block.SubBlocks.Add(subBlock);
        mod.Cells.Records.Add(block);
        var textures = mod.TextureSets.AddNew("SkyrimTextures");
        textures.Diffuse = new AssetLink<SkyrimTextureAssetType>(@"textures\skyrim\diffuse.dds");
        var path = Path.Combine(scratch.Path, PluginName);
        mod.WriteToBinary(path);

        using var documents = Adapter.OpenDocuments(
            new ModPath(mod.ModKey, path), EmptyLoadOrder.Of(GameRelease.SkyrimSE), SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE),
            PluginStrings.None, PluginSourceStyles.None).Answered();
        var records = documents.Records.ToList();

        Assert.Equal(
            [.. new[] { quest.FormKey, topic.FormKey, response.FormKey, cell.FormKey, placed.FormKey, textures.FormKey }.Select(k => k.ToString()).Order(StringComparer.Ordinal)],
            records.Select(r => r.FormKey).Order(StringComparer.Ordinal));
        Assert.All(records, r => Assert.Null(r.ParseDiagnosis));
        Assert.Equal([new ChildRecord(response.FormKey.ToString(), "Responses", 0)], records.Single(r => r.FormKey == topic.FormKey.ToString()).Contents ?? []);
        Assert.Equal([new ChildRecord(placed.FormKey.ToString(), "Temporary", 0)], records.Single(r => r.FormKey == cell.FormKey.ToString()).Contents ?? []);
        Assert.Contains(@"textures\\skyrim\\diffuse.dds", records.Single(r => r.FormKey == textures.FormKey.ToString()).Text, StringComparison.Ordinal);
    }
}

public sealed class MasterStylesTests
{
    private static readonly IPluginAdapter Adapter = TestAdapters.Mutagen();

    [Fact]
    public void APluginWhoseMasterIsLight_ReadsItsOverrideAsTheMastersRecord_TheStyleReadOffTheMastersOwnHeader()
    {
        using var scratch = new ScratchDirectory("master-styles");
        var loadOrder = LightMasterAndChild.LoadOrderIn(scratch.Path);

        using var documents = Adapter.OpenDocuments(
            new ModPath(LightMasterAndChild.Child, LightMasterAndChild.ChildIn(loadOrder).Path), loadOrder, SharedSchemaReflector.Instance.GetSchemas(GameRelease.Starfield),
            PluginStrings.None, PluginSourceStyles.None).Answered();

        Assert.Equal([LightMasterAndChild.Weapon.ToString()], documents.Records.Select(r => r.FormKey));
    }

    [Fact]
    public void APluginWhoseMasterHasNoFile_ReadsItsOverrideAsTheMastersRecord_TheStyleItsPluginSourceDeclares()
    {
        using var scratch = new ScratchDirectory("master-styles-no-file");
        var (masterPath, childPath) = LightMasterAndChild.Write(scratch.Path);
        File.Delete(masterPath);

        Assert.Equal([LightMasterAndChild.Weapon.ToString()], RecordsOfTheChild(scratch.Path, childPath, declared: MasterStyle.Small));
    }

    [Fact]
    public void APluginWhoseMasterHasAFile_ReadsItsOverrideAsTheMastersRecord_TheStyleOffTheMastersOwnHeaderOverTheOneDeclared()
    {
        using var scratch = new ScratchDirectory("master-styles-built");
        var (_, childPath) = LightMasterAndChild.Write(scratch.Path);

        Assert.Equal([LightMasterAndChild.Weapon.ToString()], RecordsOfTheChild(scratch.Path, childPath, declared: MasterStyle.Full));
    }

    private static IReadOnlyList<string> RecordsOfTheChild(string folder, string childPath, MasterStyle declared)
    {
        var master = new ModSource("LightMod", folder, folder).PluginOf(LightMasterAndChild.Master.FileName);
        var loadOrder = SnapshotPlugins.Snapshot(folder, null, GameRelease.Starfield,
            [new LoadOrderEntry(LightMasterAndChild.Child.FileName, childPath, PluginOrigin.DataDirectory, 0, Enabled: true, Winning: true)])
            .WithPluginSource([master]);

        using var documents = Adapter.OpenDocuments(
            new ModPath(LightMasterAndChild.Child, childPath), loadOrder, SharedSchemaReflector.Instance.GetSchemas(GameRelease.Starfield), PluginStrings.None,
            new Dictionary<PluginAddress, MasterStyle>(PluginAddress.Comparer) { [master.Key] = declared }).Answered();
        return [.. documents.Records.Select(r => r.FormKey)];
    }

    [Fact]
    public void APluginWhoseMasterTheLoadOrderDoesNotHold_FailsNamingThatMaster()
    {
        using var scratch = new ScratchDirectory("master-styles-missing");
        var (_, childPath) = LightMasterAndChild.Write(scratch.Path);

        var failure = Adapter.OpenDocuments(
            new ModPath(LightMasterAndChild.Child, childPath), EmptyLoadOrder.Of(GameRelease.Starfield),
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.Starfield), PluginStrings.None, PluginSourceStyles.None).Failure();

        Assert.IsType<PluginFailure.MasterNotInLoadOrder>(failure);
        Assert.Contains(LightMasterAndChild.Master.FileName.String, failure.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public void APluginWhoseMasterDoesNotRead_FailsNamingThatMaster_AndWhyItDoesNotRead()
    {
        using var scratch = new ScratchDirectory("master-styles-unreadable");
        var loadOrder = LightMasterAndChild.LoadOrderIn(scratch.Path);
        File.WriteAllBytes(Path.Combine(scratch.Path, LightMasterAndChild.Master.FileName), "not a plugin"u8.ToArray());

        var failure = Adapter.OpenDocuments(
            new ModPath(LightMasterAndChild.Child, LightMasterAndChild.ChildIn(loadOrder).Path), loadOrder,
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.Starfield), PluginStrings.None, PluginSourceStyles.None).Failure();

        Assert.Equal(
            "its master Light.esm could not be read: the plugin — unknown: Could not read enough data to parse a Mod Header from stream.  Position: 0.  12 remaining < 24 expected.",
            failure.Reason);
    }
}
