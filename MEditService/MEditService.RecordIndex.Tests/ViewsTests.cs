using System.Text.Json;
using System.Text.RegularExpressions;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog;
using DocumentsByFormKey = System.Collections.Generic.Dictionary<string, (string RecordType, string Body)>;

namespace MEditService.RecordIndex.Tests;

[Collection(CutDownPluginCollection.Name)]
public sealed class GeneratedViewTests(CutDownPluginFixture fixture)
{
    private static IReadOnlyDictionary<string, RecordTableSchema> Schemas =>
        SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4);

    private JsonElement[] Selected(string sql) => fixture.Index.Queries.Selected(sql);

    private int Matching(string sql) => Selected(sql).Length;

    private string[] ViewColumnTypes(string table, string column) =>
        [.. Selected($"SELECT data_type FROM view_columns WHERE view_name = '{table}' AND column_name = '{column}'")
            .Select(row => row.GetProperty("data_type").GetString().Require())];

    [Theory]
    [InlineData("npc_", "AggroRadiusBehaviorEnabled", "BOOLEAN")]
    [InlineData("npc_", "XpValueOffset", "BIGINT")]
    [InlineData("imad", "Unknown", "BIGINT")]
    [InlineData("npc_", "HeightMin", "FLOAT")]
    [InlineData("npc_", "Aggression", "VARCHAR")]
    [InlineData("npc_", "Flags", "VARCHAR")]
    [InlineData("npc_", "Race", "VARCHAR")]
    [InlineData("ligh", "Color", "VARCHAR")]
    [InlineData("header", "Author", "VARCHAR")]
    [InlineData("weap", "VersionControl", "BIGINT")]
    [InlineData("glob", "OutputChar", "BOOLEAN")]
    public void AViewColumn_HasTheSqlTypeOfItsLeaf(string table, string column, string expected)
    {
        Assert.Equal([expected], ViewColumnTypes(table, column));
    }

    [Fact]
    public void EveryRecordType_HasAView()
    {
        var views = Selected("SELECT DISTINCT view_name FROM view_columns")
            .Select(row => row.GetProperty("view_name").GetString()).ToHashSet();

        Assert.NotEmpty(Schemas);
        Assert.Empty(Schemas.Keys.Except(views));
    }

    [Fact]
    public void TranslatedStrings_ReadTheirValue_NotTheEnvelope()
    {
        Assert.True(Matching("SELECT form_key FROM \"acti\" WHERE \"Name\" IS NOT NULL") > 0,
            "Positive control: some acti record must carry a Name.");

        Assert.Equal(0, Matching("SELECT form_key FROM \"acti\" WHERE \"Name\" LIKE '%TargetLanguage%'"));
    }

    [Fact]
    public void FlagsEnums_ReadAsJoinedNames_SoAFilterCanMatchOneWithLike()
    {
        var flagName = Selected("SELECT form_key FROM cell")
            .Select(row => fixture.Index.CopyIn(row.GetProperty("form_key").GetString().Require(), CutDownPluginFixture.Plugin)?.Fields.FirstOrDefault(f => f.Metadata.Name == "Flags")?.Value)
            .OfType<JsonElement>()
            .Where(value => value.ValueKind == JsonValueKind.Array && value.GetArrayLength() > 0)
            .Select(value => value[0].GetString())
            .First(name => !string.IsNullOrEmpty(name));

        Assert.True(Matching($"SELECT form_key FROM \"cell\" WHERE \"Flags\" LIKE '%{flagName}%'") > 0,
            $"A flag name must be matchable with LIKE — that is the capability this rendering exists to keep, and '{flagName}' is a name the fixture carries.");

        Assert.Equal(0, Matching("SELECT form_key FROM \"cell\" WHERE \"Flags\" LIKE '%[%' OR \"Flags\" LIKE '%\"%'"));
    }

    [Theory]
    [InlineData("npc_", "Factions")]
    [InlineData("npc_", "Weight")]
    public void AnArrayOrStructMember_HasNoViewColumn(string table, string column)
    {
        Assert.Empty(ViewColumnTypes(table, column));
    }
}

public class ParallelPrepareParityTests
{
    [Fact]
    public void IndexedDocuments_AreByteIdenticalToSequentialCodecOutput()
    {
        using var fixture = new PluginFixtureBuilder("parity")
            .WithPlugin("Parity.esp", mod =>
            {
                var race = mod.Races.AddNew("ParityRace");
                for (var i = 0; i < 300; i++)
                {
                    var npc = mod.Npcs.AddNew($"ParityNpc{i:D3}");
                    npc.Race.SetTo(race.FormKey);
                }
                for (var i = 0; i < 300; i++) mod.Keywords.AddNew($"ParityKeyword{i:D3}");
            }, origin: "ModA")
            .BuildScattered();
        var entry = fixture.Plugins.Single();
        using var index = Indexes.Reconciled(fixture);
        using var mod = Fallout4Mod.CreateFromBinaryOverlay(entry.Path, Fallout4Release.Fallout4);

        var stored = index.Queries.Selected($"SELECT form_key, body FROM records WHERE record_type <> '{PluginHeader.RecordType}'")
            .ToDictionary(row => row.GetProperty("form_key").GetString().Require(), row => row.GetProperty("body").GetString());
        var expected = mod.EnumerateMajorRecords().ToDictionary(
            record => record.FormKey.ToString(),
            record => RecordTextCodec.SerializeToText(record, GameRelease.Fallout4));

        Assert.Equal(expected.Keys.Order(StringComparer.Ordinal), stored.Keys.Order(StringComparer.Ordinal));
        var recordsWhoseStoredBodyDiffers = expected.Where(record => stored[record.Key] != record.Value).Select(record => record.Key).ToList();
        Assert.Empty(recordsWhoseStoredBodyDiffers);
    }
}

public sealed class RecordTypeViewsTests
{
    private static readonly PluginAddress Plugin = new("Lazy.esp", PluginOrigin.DataDirectory);
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan CreationHeldAtMost = TimeSpan.FromMinutes(1);

    [Fact]
    public void EveryTypedRead_AnswersBeforeAnyFilter_AndAFilterNamingARecordTypeStillNarrows()
    {
        FormKey npcKey = default;
        using var fixture = new PluginFixtureBuilder("lazy-views")
            .WithPlugin(Plugin.Name, mod => npcKey = mod.Npcs.AddNew("LazyNpc").FormKey)
            .Build();
        using var index = Indexes.Reconciled(fixture);
        var npc = npcKey.ToString();
        IReadOnlyList<RecordSummary> Listed() =>
            index.Queries.GetRecords(types: null, Plugin, search: null, limit: 10, offset: 0).Value().Items;

        Assert.Equal("LazyNpc", (index.Queries.GetWinner(npc).Value()
            ?? throw new InvalidOperationException($"Expected a document for '{npc}'.")).EditorId);
        Assert.Equal("LazyNpc", index.DocumentOf(npc, Plugin).EditorId);
        Assert.Contains(Listed(), i => i.FormKey == npc);
        Assert.Equal("npc_", index.ResolutionOf(npc, Plugin, npc).RecordType);
        Assert.Contains(index.Queries.GetPluginRecordTypes(Plugin).Value(), c => c.Type == "npc_" && c.Count == 1);

        index.SetFilter("SELECT form_key FROM npc_ WHERE editor_id = 'LazyNpc'", "filter.sql");

        Assert.Contains(Listed(), i => i.FormKey == npc);
        index.SetFilter("SELECT form_key FROM npc_ WHERE editor_id = 'NobodyHere'", "filter.sql");
        Assert.Empty(Listed());
    }

    [Fact]
    public async Task ASelectWaitingWhileAnotherCreatesTheViews_StopsAtItsCancellation()
    {
        using var creation = new FirstSelectParkedCreatingTheViews("lazy-views-cancelled");
        await creation.Parked();
        using var cancel = new CancellationTokenSource();
        var waiting = await creation.SecondSelectSeenWaiting(cancel.Token);

        await cancel.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting.WaitAsync(Patience));
        creation.Release();
        (await creation.Creating).Value().Dispose();
    }

    [Fact]
    public async Task ASelectWaitingWhileAnotherCreatesTheViews_IsNotReadyWhenTheIndexCloses()
    {
        using var creation = new FirstSelectParkedCreatingTheViews("lazy-views-closed");
        await creation.Parked();
        var waiting = await creation.SecondSelectSeenWaiting(CancellationToken.None);

        var closing = Task.Run(creation.Index.Dispose);

        Assert.Equal(IndexRefusal.IndexNotReady, (await waiting.WaitAsync(Patience)).Refused().Refusal);
        creation.Release();
        await closing.WaitAsync(Patience);
    }

    private sealed class FirstSelectParkedCreatingTheViews : IDisposable
    {
        private readonly SemaphoreSlim _parked = new(0);
        private readonly SemaphoreSlim _released = new(0);
        private readonly ILoggerFactory _loggers;
        private readonly PluginFixtureData _fixture;

        public FirstSelectParkedCreatingTheViews(string name)
        {
            _loggers = LoggerFactory.Create(builder => builder.SetMinimumLevel(LogLevel.Debug).AddProvider(new CollectingLoggerProvider([], entry =>
            {
                if (!entry.Message.StartsWith("Created the record type views", StringComparison.Ordinal)) return;
                _parked.Release();
                Waits.Signalled(_released.Wait, "the release of the views' creation", CreationHeldAtMost);
            })));
            _fixture = new PluginFixtureBuilder(name).WithPlugin(Plugin.Name, mod => mod.Npcs.AddNew("LazyNpc")).Build();
            Index = Indexes.Reconciled(_fixture, loggerFactory: _loggers);
            Creating = Task.Run(() => Index.Queries.SelectRows("SELECT 1", CancellationToken.None));
        }

        public OpenedIndex Index { get; }

        public Task<Answer<SelectedRows, IndexRefused>> Creating { get; }

        public async Task Parked() => Assert.True(await _parked.WaitAsync(Patience), "the first SELECT creating the views");

        public async Task<Task<Answer<SelectedRows, IndexRefused>>> SecondSelectSeenWaiting(CancellationToken cancel)
        {
            var waiting = Task.Run(() => Index.Queries.SelectRows("SELECT 1", cancel));
            await Task.Delay(TimeSpan.FromMilliseconds(100), CancellationToken.None);
            Assert.False(waiting.IsCompleted, "The second SELECT answered while the first was creating the views.");
            return waiting;
        }

        public void Release() => _released.Release();

        public void Dispose()
        {
            Release();
            Index.Dispose();
            _fixture.Dispose();
            _loggers.Dispose();
            _parked.Dispose();
            _released.Dispose();
        }
    }
}

[Collection(CutDownPluginCollection.Name)]
public sealed class RecordsDocumentTableTests(CutDownPluginFixture fixture)
{
    private static IModDisposeGetter OpenPlugin() => ModFactory.ImportGetter(
        new ModPath(ModKey.FromFileName(RealDataPlugin.PluginFileName), RealDataPlugin.PluginPath),
        GameRelease.Fallout4);

    private int DocumentsOf(string where) =>
        fixture.Index.Queries.Selected($"SELECT form_key FROM records WHERE {where}").Length;

    [Fact]
    public void EveryIndexedRecordHasOneDocument()
    {
        using var overlay = OpenPlugin();
        const int theHeaderDocumentAddedBackBecauseAModHeaderIsNotAMajorRecordGetter = 1;
        var expectedMeasuredFromTheBinaryBecauseTheCuratedSliceIsRegenerable = overlay.EnumerateMajorRecords().Count()
            + theHeaderDocumentAddedBackBecauseAModHeaderIsNotAMajorRecordGetter;

        var actual = DocumentsOf("TRUE");

        Assert.True(expectedMeasuredFromTheBinaryBecauseTheCuratedSliceIsRegenerable > 0, "The cut-down plugin should contain records of indexed types.");
        Assert.Equal(expectedMeasuredFromTheBinaryBecauseTheCuratedSliceIsRegenerable, actual);
    }
}

public partial class RegistrationScopingTests
{
    [Fact]
    public void APluginThatIsNotActive_IsInNoRelationTheSqlDoorReads()
    {
        using var fx = Build("registration-inactive-door");
        Assert.True(fx.Index.Matching($"SELECT form_key FROM records WHERE {string.Join(" AND ", HoldingBetaInEachRelationAndARecordTypesView)}") > 0);

        fx.Reconcile(fx.WithBetaDisabled);

        Assert.Equal(0, fx.Index.Matching($"SELECT form_key FROM records WHERE {string.Join(" OR ", HoldingBetaInEachRelationAndARecordTypesView)}"));
    }

    [Fact]
    public void ASelect_ReadsADisabledPluginsRecords_EachSayingItsPluginIsNotActive()
    {
        using var fx = Build("registration-select-inactive");
        fx.Reconcile(fx.WithBetaDisabled);

        var rows = fx.Index.Queries.Selected(
            $"SELECT plugin, is_active FROM npc_ WHERE form_key = '{fx.BetaNpcFk}'");

        var row = Assert.Single(rows);
        Assert.Equal(BetaKey.Name, row.GetProperty("plugin").GetString());
        Assert.False(row.GetProperty("is_active").GetBoolean());
        Assert.True(fx.Index.Queries.Selected(
            $"SELECT is_active FROM records WHERE form_key = '{fx.SharedNpcFk}' AND plugin = '{AlphaKey.Name}'").Single()
            .GetProperty("is_active").GetBoolean());
    }

    [Fact]
    public void AFilter_AfterASelect_StillSeesOnlyTheActivePlugins()
    {
        using var fx = Build("registration-select-then-filter");
        fx.Reconcile(fx.WithBetaDisabled);
        fx.Index.Queries.Selected("SELECT form_key FROM records");

        Assert.Equal(0, fx.Index.Matching($"SELECT form_key FROM records WHERE plugin = '{BetaKey.Name}'"));
    }
}

public sealed partial class SourceIngestParityTests(SourceParityFixture fixture) : IClassFixture<SourceParityFixture>
{
    [Fact]
    public void TheSameRecordsExist_CompiledPluginAndNonCompiledPlugin()
    {
        var binary = AllFormKeysInOneUnpagedQuery(fixture.BinaryInstanceRoot).ToHashSet(StringComparer.Ordinal);
        var source = AllFormKeysInOneUnpagedQuery(fixture.SourceInstanceRoot).ToHashSet(StringComparer.Ordinal);

        Assert.True(binary.Count > 2000, $"fixture looks wrong: only {binary.Count} records");
        Assert.True(
            IndexFiles.Rows(fixture.BinaryInstanceRoot, "SELECT form_key FROM records WHERE record_type = 'refr'").Count > 0,
            "fixture holds no placed references, which the tree embeds in their cells");
        Assert.Equal(binary.Count, source.Count);
        Assert.Empty(binary.Except(source, StringComparer.Ordinal));
        Assert.Empty(source.Except(binary, StringComparer.Ordinal));
    }

    [Fact]
    public void EveryRecordsDocument_IsByteIdentical_ExceptOnePinnedOverlayVsDeepParseCellDivergence()
    {
        var binaryDocuments = DocumentsIn(fixture.BinaryInstanceRoot);
        var sourceDocuments = DocumentsIn(fixture.SourceInstanceRoot);

        var mismatched = MismatchedFormKeys(binaryDocuments, sourceDocuments);

        Assert.Equal("cell=1", CountsByRecordType(mismatched, binaryDocuments));

        var binaryBody = binaryDocuments[mismatched[0]].Body;
        var sourceBody = sourceDocuments[mismatched[0]].Body;
        Assert.Contains("\"Break2\"", binaryBody, StringComparison.Ordinal);
        Assert.DoesNotContain("\"Break2\"", sourceBody, StringComparison.Ordinal);
        Assert.Equal(StripVersioningBlock(binaryBody), StripVersioningBlock(sourceBody));
    }

    [Theory]
    [InlineData("holdings")]
    [InlineData("cell_location")]
    [InlineData("form_references")]
    [InlineData("document_names")]
    public void ASideTablesRows_AreIdentical_CompiledPluginAndNonCompiledPlugin(string relation)
    {
        var binary = RowsOf(fixture.BinaryInstanceRoot, relation);
        var source = RowsOf(fixture.SourceInstanceRoot, relation);

        Assert.True(binary.Count > 0, $"the fixture produced no {relation} rows");
        var onlyBinary = binary.Except(source, StringComparer.Ordinal).ToList();
        var onlySource = source.Except(binary, StringComparer.Ordinal).ToList();
        Assert.True(
            binary.SequenceEqual(source, StringComparer.Ordinal),
            $"{relation}: {binary.Count} rows from the plugin file, {source.Count} from plugin source." +
            $"\nOnly plugin file:\n{string.Join('\n', onlyBinary.Take(20))}\nOnly plugin source:\n{string.Join('\n', onlySource.Take(20))}");
    }

    private static IEnumerable<string> AllFormKeysInOneUnpagedQuery(string instanceRoot) =>
        IndexFiles.Rows(instanceRoot, "SELECT form_key FROM records").Select(row => row[0]);

    private static DocumentsByFormKey DocumentsIn(string instanceRoot) =>
        IndexFiles.Rows(instanceRoot, "SELECT form_key, record_type, body FROM records")
            .ToDictionary(row => row[0], row => (row[1], row[2]), StringComparer.Ordinal);

    private static List<string> MismatchedFormKeys(
        DocumentsByFormKey binaryDocuments,
        DocumentsByFormKey sourceDocuments) =>
        [.. binaryDocuments
            .Where(binary => !sourceDocuments.TryGetValue(binary.Key, out var source) || binary.Value.Body != source.Body)
            .Select(binary => binary.Key)];

    private static string CountsByRecordType(
        List<string> formKeys, DocumentsByFormKey documents) =>
        string.Join(", ", formKeys
            .GroupBy(formKey => documents[formKey].RecordType, StringComparer.Ordinal)
            .OrderByDescending(group => group.Count())
            .Select(group => $"{group.Key}={group.Count()}"));

    private static string StripVersioningBlock(string body) =>
        Regex.Replace(body, "\"Versioning\": \\[[^\\]]*\\]", "\"Versioning\": []");

    private static List<string> RowsOf(string instanceRoot, string relation) =>
        [.. IndexFiles.Rows(instanceRoot, relation == "holdings" ? HoldingsWithNoOrderForChildrenFiledByName : $"SELECT * FROM {relation}").Select(row => string.Join(" | ", row))];

    private static readonly string HoldingsWithNoOrderForChildrenFiledByName = $"""
        SELECT plugin, origin, parent, child, slot, CASE WHEN slot IN ({FiledSlots}) THEN NULL ELSE slot_index END
        FROM holdings ORDER BY ALL
        """;

    private static string FiledSlots =>
        string.Join(", ", new[] { "qust", "dial" }.SelectMany(RecordTypes.For(GameRelease.Fallout4).FileSlotsOf).Select(slot => $"'{slot}'"));
}

public sealed class SqlDoorSchemaTests(SqlDoorSchemaTests.TwoCopies copies) : IClassFixture<SqlDoorSchemaTests.TwoCopies>
{
    private static readonly PluginAddress BaseKey = new("Base.esm", PluginOrigin.DataDirectory);
    private static readonly PluginAddress OverKey = new("Over.esp", PluginOrigin.DataDirectory);

    public sealed class TwoCopies : IDisposable
    {
        private readonly PluginFixtureData _fixture;

        public TwoCopies()
        {
            FormKey npc = default;
            _fixture = new PluginFixtureBuilder("sql-door")
                .WithPlugin("Base.esm", mod => npc = mod.Npcs.AddNew("SharedNpc").FormKey)
                .WithPlugin("Over.esp", (mod, built) =>
                {
                    mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                    mod.Npcs.Set(built[0].Npcs.First().DeepCopy());
                })
                .Build();
            Npc = npc.ToString();
            Index = Indexes.Reconciled(_fixture);
        }

        internal OpenedIndex Index { get; }

        internal string Npc { get; }

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }

    private readonly OpenedIndex _index = copies.Index;

    private IReadOnlyList<RecordSummary> Listing() =>
        _index.Queries.GetRecords(["npc_"], plugin: null, search: null, limit: 10, offset: 0).Value().Items;

    [Fact]
    public void ARecordTypeView_ExposesTheIdentityColumns_AndTheDerivedWinnerAndLoadOrder()
    {
        _index.SetFilter("SELECT form_key FROM npc_ WHERE is_winner AND editor_id = 'SharedNpc' AND load_order_idx = 1", "filter.sql");

        var winner = Assert.Single(Listing(), i => i.IsWinner);
        Assert.Equal(OverKey.Name, winner.Plugin);
        Assert.Equal(copies.Npc, winner.FormKey);

        _index.SetFilter("SELECT form_key FROM npc_ WHERE plugin = 'Base.esm' AND NOT is_winner AND load_order_idx = 0", "filter.sql");
        Assert.Contains(Listing(), i => i.Plugin == BaseKey.Name);
    }

    [Fact]
    public void ARecordTypeView_SpellsTheEditorIdOnce_AsEditorId()
    {
        _index.SetFilter("SELECT form_key FROM npc_ WHERE editor_id = 'SharedNpc'", "filter.sql");
        Assert.Equal(2, Listing().Count);

        var unbound = _index.Queries.SetFilter("SELECT form_key FROM npc_ WHERE \"EditorID\" = 'SharedNpc'", "filter.sql");
        Assert.Equal(IndexRefusal.FilterRejected, unbound?.Refusal);
        Assert.Contains("Referenced column \"EditorID\" not found", unbound?.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("records")]
    [InlineData("form_lookup")]
    public void ARelationAReaderAsksTheWinnerOf_ExposesItAndTheLoadOrderIndex(string relation)
    {
        _index.SetFilter($"SELECT form_key FROM {relation} WHERE is_winner AND load_order_idx = 1", "filter.sql");

        Assert.Single(Listing(), i => i.Plugin == OverKey.Name);
    }

    [Theory]
    [InlineData("SELECT child AS form_key FROM holdings WHERE is_winner", "is_winner")]
    [InlineData("SELECT form_key FROM records WHERE copy_id >= 0", "copy_id")]
    public void ARelation_ExposesNoColumnThatIsNotItsOwn(string filter, string column)
    {
        var refused = _index.Queries.SetFilter(filter, "filter.sql");

        Assert.Equal(IndexRefusal.FilterRejected, refused?.Refusal);
        Assert.Contains($"\"{column}\" not found", refused?.Message, StringComparison.Ordinal);
    }
}

public sealed class SqlDoorSealTests(SqlDoorFixture fixture) : IClassFixture<SqlDoorFixture>
{
    [Theory]
    [InlineData("SELECT form_key FROM mirror.records")]
    [InlineData("SELECT form_key FROM main.npc_")]
    [InlineData("SELECT form_key FROM winners")]
    [InlineData("(WITH plugin_records AS (SELECT 1 AS form_key) SELECT form_key FROM plugin_records) UNION ALL SELECT form_key FROM plugin_records")]
    [InlineData("WITH winners AS (SELECT form_key FROM winners) SELECT form_key FROM winners")]
    [InlineData("WITH RECURSIVE winners AS (SELECT form_key FROM winners UNION ALL SELECT form_key FROM winners WHERE false) SELECT form_key FROM winners")]
    [InlineData("SELECT name AS form_key FROM sqlite_master")]
    [InlineData("SELECT form_key FROM records WHERE form_key IN (SELECT form_key FROM mirror.records)")]
    [InlineData("SELECT table_name AS form_key FROM information_schema.tables")]
    [InlineData("SELECT form_key FROM query('SELECT form_key FROM mirror.records')")]
    [InlineData("SELECT form_key FROM query_table('mirror.records')")]
    [InlineData("SELECT table_name AS form_key FROM duckdb_tables()")]
    [InlineData("SELECT form_key FROM records; SELECT form_key FROM mirror.records")]
    public void AFilterThatReachesPastThePublicRelations_IsRefused(string sql) =>
        Assert.False(fixture.Index.Accepts(sql));

    [Fact]
    public void ASelectFromAFile_IsRefused_ForItReadsNoRecordView()
    {
        using var scratch = new ScratchDirectory("sealed-");
        var file = Path.Combine(scratch, "sealed.csv");
        File.WriteAllText(file, "form_key\nsecret\n");

        Assert.False(fixture.Index.Accepts($"SELECT form_key FROM '{file}'"));
        Assert.Contains("file", fixture.Index.Queries.SelectRows($"SELECT form_key FROM '{file}'").Refused().Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void ASelectEndingInASemicolon_IsAnswered()
    {
        Assert.Single(fixture.Index.Queries.Selected("SELECT 1 AS n;"));
    }

    [Theory]
    [InlineData("SELECT form_key FROM records")]
    [InlineData("WITH held AS (SELECT form_key FROM records) SELECT form_key FROM held")]
    [InlineData("WITH a AS (SELECT form_key FROM records), b AS (SELECT form_key FROM a) SELECT form_key FROM b")]
    [InlineData("WITH RECURSIVE r(form_key) AS (SELECT form_key FROM records UNION SELECT form_key FROM r) SELECT form_key FROM r")]
    [InlineData("SELECT form_key FROM records, unnest([1, 2]) AS t(n)")]
    [InlineData("SELECT form_key FROM records WHERE EXISTS (SELECT 1 FROM form_references)")]
    public void AFilterOfThePublicRelations_IsAccepted(string sql) => Assert.True(fixture.Index.Accepts(sql));
}

public sealed class ViewDefaultsTests(ViewDefaultsTests.OneOfEachType built) : IClassFixture<ViewDefaultsTests.OneOfEachType>
{
    public sealed class OneOfEachType : IDisposable
    {
        private readonly PluginFixtureData _fixture = new PluginFixtureBuilder("view-defaults")
            .WithPlugin("Defaults.esp", mod =>
            {
                mod.Quests.AddNew("Quest").DialogTopics.Add(new DialogTopic(mod) { EditorID = "Topic" });
                mod.Npcs.AddNew("Npc");
                mod.Lights.AddNew("Light");
                mod.MaterialObjects.AddNew("Material");
                mod.Messages.AddNew("Message");
                mod.LeveledItems.AddNew("List");
                mod.AcousticSpaces.AddNew("Space");
                mod.Globals.Add(new GlobalInt(mod) { EditorID = "Global" });
            })
            .Build();

        public OneOfEachType() => Index = Indexes.Reconciled(_fixture, _fixture.InstanceRoot);

        internal OpenedIndex Index { get; }

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }

    [Theory]
    [InlineData("dial", "Priority", "50")]
    [InlineData("npc_", "AggroRadiusBehaviorEnabled", "false")]
    [InlineData("npc_", "CalcMinLevel", "0")]
    [InlineData("npc_", "XpValueOffset", "0")]
    [InlineData("npc_", "Aggression", "'Unaggressive'")]
    [InlineData("npc_", "Flags", "''")]
    [InlineData("ligh", "FadeValue", "0")]
    [InlineData("mato", "ProjectionVector", "'0, 0, 0'")]
    [InlineData("mesg", "DisplayTime", "NULL")]
    [InlineData("lvli", "MaxCount", "NULL")]
    [InlineData("aspc", "IsInterior", "NULL")]
    [InlineData("glob", "OutputChar", "NULL")]
    public void AnOmittedMember_ReadsAsItsDefault_OrNullWhereAbsentMeansNull(string table, string column, string viewValue)
    {
        var absent = built.Index.Matching($"SELECT form_key FROM records WHERE record_type = '{table}' AND NOT json_exists(body, '$.{column}')");

        Assert.True(absent > 0, "Positive control: the document must omit the member for this to mean anything.");
        Assert.Equal(absent, built.Index.Matching(
            $"SELECT form_key FROM \"{table}\" WHERE \"{column}\" IS NOT DISTINCT FROM {viewValue}"));
    }
}
