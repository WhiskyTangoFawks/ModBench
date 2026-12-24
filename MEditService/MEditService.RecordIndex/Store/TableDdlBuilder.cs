using DuckDB.NET.Data;
using MEditService.Codec.Schema;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Strings;

namespace MEditService.RecordIndex.Store;

internal sealed class TableDdlBuilder(SchemaReflector reflector)
{
    private readonly SchemaReflector _reflector = reflector;

    // ADR-0012: `mirror` holds every indexed plugin; `main` holds views over it. Every writer and
    // every projection read names `mirror.`, and a write against a view fails loudly.
    internal const string MirrorSchema = "mirror";

    internal const string ActiveSchema = "main";

    /// <summary>The views a SELECT reads: the records of every plugin the record index holds, each row saying whether
    /// its plugin is active. A connection that reads them takes this schema as its search path.</summary>
    internal const string IndexedSchema = "indexed";

    internal const string ViewColumnsView = "view_columns";

    // In a build, a read places each plugin by the build's active plugins (source.md, Build, story 23), in relations in
    // the temporary catalog of its own connection.
    private const string BuildSchema = "temp.main";
    private const string BuildActive = BuildSchema + ".build_active";
    private const string BuildRegistrations = BuildSchema + ".build_registrations";
    private const string BuildWinners = BuildSchema + ".build_winners";
    private const string BuildReranked = BuildSchema + ".build_reranked";

    /// <summary>The views both schemas hold whatever the game; each record type has a view of its own besides.</summary>
    internal static IEnumerable<string> FixedViews => PublicViews.Select(view => view.Table).Append("form_lookup");

    // ADR-0012, and Mutagen's ModKey: a FormKey names its plugin by filename, so it
    // compares ignoring case too.
    internal const string FilenameIdentity = "COLLATE NOCASE";

    // A view over a mirror table carrying a plugin identity: of records, which only the
    // active plugins answer, or of a plugin's own facts, which every registered plugin answers.
    // `registrations` and `mirror.files` have no view.
    private readonly record struct PublicView(
        string Table, string PluginColumn, string OriginColumn, bool HoldsRecords, bool DerivesLoadOrder, bool DerivesWinner, string Columns = "t.*",
        bool LaysInMasters = false);

    // ADR-0012: the views derive `load_order_idx` and `is_winner` by joining
    // `registrations` and `winners`.
    private static readonly PublicView[] PublicViews =
    [
        new("records", "plugin", "origin", HoldsRecords: true, DerivesLoadOrder: true, DerivesWinner: true, Columns: "t.* EXCLUDE (masters, copy_id)", LaysInMasters: true),
        new("form_references", "source_plugin", "source_origin", HoldsRecords: true, DerivesLoadOrder: false, DerivesWinner: false),
        new("holdings", "plugin", "origin", HoldsRecords: true, DerivesLoadOrder: false, DerivesWinner: false),
        new("cell_location", "plugin", "origin", HoldsRecords: true, DerivesLoadOrder: false, DerivesWinner: false),
        new("document_names", "plugin", "origin", HoldsRecords: true, DerivesLoadOrder: false, DerivesWinner: false),
        new("record_type_failure", "plugin", "origin", HoldsRecords: false, DerivesLoadOrder: false, DerivesWinner: false),
        new(PluginDerivationTable, "plugin", "origin", HoldsRecords: false, DerivesLoadOrder: false, DerivesWinner: false, Columns: "t.* EXCLUDE (spelled_names)"),
        new(PluginDiagnosisTable, "plugin", "origin", HoldsRecords: false, DerivesLoadOrder: false, DerivesWinner: false),
    ];

    // The records with each document as stored, for a reader that shows no masters: laying them in costs every view
    // over the records its planning, and a build's SELECT plans a view per record type.
    private static readonly PublicView StoredRecords = PublicViews.Single(relation => relation.LaysInMasters) with { LaysInMasters = false };

    /// <summary>Every mirror table that names a plugin, with the columns that do.</summary>
    internal static IEnumerable<(string Relation, string PluginColumn, string OriginColumn)> MirroredPluginNames =>
        PublicViews
            .Select(view => ($"{MirrorSchema}.\"{view.Table}\"", view.PluginColumn, view.OriginColumn))
            .Append(($"{MirrorSchema}.files", "plugin", "origin"));

    /// <summary>One row per indexed plugin naming which truth its rows came from, its source tree or
    /// its binary: being a compiled plugin as a row, in the mirror because it is the rows' own fact.</summary>
    internal const string PluginDerivationTable = "plugin_derivation";

    /// <summary>The Kind B diagnoses a plugin's binary proved when it was hashed, one row each, in
    /// record order.</summary>
    internal const string PluginDiagnosisTable = "plugin_diagnosis";

    /// <summary>The winners relation, bare — no schema prefix — because it is load-order-derived
    /// state, not a file mirror: it lives in <c>main</c> beside <c>registrations</c>.</summary>
    internal const string WinnersRelation = "winners";

    /// <summary>One row per plugin the snapshot names, carrying its load index, null when it is not
    /// active (ADR-0013). Every public view joins it.</summary>
    internal const string RegistrationsRelation = "registrations";
    internal const string Registrations = ActiveSchema + "." + RegistrationsRelation;
    internal const string StringsLanguageRelation = MirrorSchema + ".strings_language";

    /// <summary>The active plugins with their load index (ADR-0013), which the sweep
    /// orders by. Load-order-owned state, so it lives in <c>main</c>.</summary>
    internal const string ActiveRelation = "active_plugins";

    /// <summary>Of each FormKey <paramref name="where"/> keeps, its copy in the last of the plugins <paramref name="active"/>
    /// places. The (plugin, origin) tiebreak makes a tie deterministic.</summary>
    internal static string WinnersSql(string active, string where = "TRUE", string mirror = MirrorSchema) => $"""
        SELECT r.form_key, r.plugin, r.origin
        FROM {mirror}.records r
        JOIN {active} p
          ON p.plugin = r.plugin AND p.origin = r.origin
        WHERE {where}
        QUALIFY ROW_NUMBER() OVER (
            PARTITION BY r.form_key
            ORDER BY p.load_order_idx DESC, r.plugin, r.origin) = 1
        """;

    /// <summary>The registrations <paramref name="read"/> places each plugin by: given a build's <paramref name="active"/>
    /// plugins in load order, its own over them.</summary>
    internal static string RegistrationsOn(ReadContext read, IReadOnlyList<PluginAddress>? active)
    {
        if (active is null) return Registrations;
        CreateBuildActive(read, active);
        return BuildRegistrations;
    }

    /// <summary>The schema of the views a SELECT on <paramref name="read"/> reads: given a build's <paramref name="active"/>
    /// plugins, <see cref="IndexedSchema"/>'s views with each plugin active, placed and winning as they have it.</summary>
    internal static string ViewsOn(ReadContext read, IReadOnlyList<PluginAddress>? active)
    {
        if (active is null) return IndexedSchema;
        CreateBuildActive(read, active);
        var name = DatabaseOf(read);
        var database = $"\"{name}\"";
        read.Execute($"""
            CREATE TEMP TABLE {BuildReranked} AS
            SELECT DISTINCT r.form_key FROM {database}.{MirrorSchema}.records r
            JOIN ({MovedSql($"{database}.{ActiveSchema}.{ActiveRelation}")}) m ON m.plugin = r.plugin AND m.origin = r.origin
            """);
        read.Execute($"""
            CREATE TEMP TABLE {BuildWinners} AS
            {WinnersSql(BuildActive, $"r.form_key IN (SELECT form_key FROM {BuildReranked})", $"{database}.{MirrorSchema}")}
            """);
        var columns = read.Rows(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_catalog = current_database() AND table_schema = $1 AND table_name <> $2",
            reader => (View: reader.GetString(0), Column: reader.GetString(1)), IndexedSchema, ViewColumnsView);
        foreach (var view in columns.GroupBy(c => c.View, c => c.Column))
        {
            var named = PublicViews.Where(relation => relation.Table == view.Key).Cast<PublicView?>().SingleOrDefault();
            var (plugin, origin) = (named?.PluginColumn ?? "plugin", named?.OriginColumn ?? "origin");
            List<string> replaced = ["(b.load_order_idx IS NOT NULL) AS is_active"];
            if (view.Contains("load_order_idx")) replaced.Add("b.load_order_idx AS load_order_idx");
            if (view.Contains("is_winner"))
                replaced.Add($"""
                    CASE WHEN v.form_key IN (SELECT form_key FROM {BuildReranked})
                    THEN (v.form_key, v.{plugin}, v.{origin}) IN (SELECT (form_key, plugin, origin) FROM {BuildWinners})
                    ELSE v.is_winner END AS is_winner
                    """);
            // A header's masters are in load order, so the build's records lay them in by the build's own.
            var rows = named is { LaysInMasters: true } relation
                ? $"({PublicViewSql(IndexedSchema, relation, RegisteredJoin("t", plugin, origin, BuildRegistrations), BuildRegistrations, $"{database}.")})"
                : $"{database}.{IndexedSchema}.\"{view.Key}\"";
            read.Execute($"""
                CREATE TEMP VIEW {BuildSchema}."{view.Key}" AS
                SELECT v.* REPLACE ({string.Join(", ", replaced)})
                FROM {rows} v
                LEFT JOIN {BuildActive} b ON b.plugin = v.{plugin} AND b.origin = v.{origin}
                """);
        }
        read.Execute($"CREATE TEMP VIEW {BuildSchema}.{ViewColumnsView} AS {ViewColumnsSql($"'{name}'")}");
        return BuildSchema;
    }

    // A record's winner moves only where a plugin holding it is active in one list alone, or holds another place among
    // the plugins active in both. The build reranks those records; every other keeps the load order's winner.
    private static string MovedSql(string live) => $"""
        WITH build_common AS (
            SELECT b.plugin, b.origin, row_number() OVER (ORDER BY b.load_order_idx) AS place
            FROM {BuildActive} b SEMI JOIN {live} l ON l.plugin = b.plugin AND l.origin = b.origin),
        live_common AS (
            SELECT l.plugin, l.origin, row_number() OVER (ORDER BY l.load_order_idx) AS place
            FROM {live} l SEMI JOIN {BuildActive} b ON b.plugin = l.plugin AND b.origin = l.origin)
        SELECT b.plugin, b.origin FROM {BuildActive} b ANTI JOIN {live} l ON l.plugin = b.plugin AND l.origin = b.origin
        UNION ALL
        SELECT l.plugin, l.origin FROM {live} l ANTI JOIN {BuildActive} b ON b.plugin = l.plugin AND b.origin = l.origin
        UNION ALL
        SELECT b.plugin, b.origin FROM build_common b JOIN live_common l ON l.plugin = b.plugin AND l.origin = b.origin
        WHERE l.place <> b.place
        """;

    private static void CreateBuildActive(ReadContext read, IReadOnlyList<PluginAddress> active)
    {
        read.Execute($"""
            CREATE TEMP TABLE {BuildActive} (
                plugin VARCHAR {FilenameIdentity} NOT NULL,
                origin VARCHAR {FilenameIdentity} NOT NULL,
                load_order_idx INTEGER NOT NULL,
                PRIMARY KEY (plugin, origin)
            )
            """);
        read.Execute($"""
            INSERT INTO {BuildActive} (plugin, origin, load_order_idx)
            SELECT unnest($1::VARCHAR[]), unnest($2::VARCHAR[]), unnest($3::INTEGER[])
            """, active.Select(p => p.Name).ToList(), active.Select(p => p.Origin).ToList(), Enumerable.Range(0, active.Count).ToList());
        read.Execute($"""
            CREATE TEMP VIEW {BuildRegistrations} AS
            SELECT r.* REPLACE (b.load_order_idx AS load_order_idx)
            FROM "{DatabaseOf(read)}".{Registrations} r
            LEFT JOIN {BuildActive} b ON b.plugin = r.plugin AND b.origin = r.origin
            """);
    }

    // A temporary view binds in the temporary catalog, so it names the database's relations by its name.
    private static string DatabaseOf(ReadContext read) =>
        read.ScalarString("SELECT current_database()") ?? throw new InvalidOperationException("A connection has a current database.");

    // A LEFT JOIN, never a correlated EXISTS: winners holds at most one row per form_key, so
    // the join cannot duplicate a row, and a hash join beats EXISTS on the full-scan reads that
    // dominate.
    internal static string WinnerJoin(string alias, string pluginColumn, string originColumn) => $"""
        LEFT JOIN {ActiveSchema}.{WinnersRelation} w
               ON w.form_key = {alias}.form_key
              AND w.plugin = {alias}.{pluginColumn}
              AND w.origin = {alias}.{originColumn}
        """;

    // The tables a plugin's rows land in (records, winners, form_references, holdings) take no key or
    // index: DuckDB serves no NOCASE lookup from one, and a re-read's commit pins their entries in memory.
    public static void CreateTables(DuckDBConnection connection)
    {
        DuckDbSql.Execute(connection, $"CREATE SCHEMA IF NOT EXISTS {MirrorSchema}");
        DuckDbSql.Execute(connection, $"CREATE SCHEMA IF NOT EXISTS {IndexedSchema}");
        CreateRecordsTable(connection);
        CreateRegistrationsTable(connection);
        CreateActiveTable(connection);
        CreateWinnersTable(connection);
        CreateFilesTable(connection);
        CreatePluginDerivationTable(connection);
        CreatePluginDiagnosisTable(connection);
        CreateFormReferencesTable(connection);
        CreateHoldingsTable(connection);
        CreateDocumentNamesTable(connection);
        CreateCellLocationTable(connection);
        CreateRecordTypeFailureTable(connection);
        CreateSequenceTable(connection);
        CreateStringsLanguageTable(connection);
        DuckDbSql.Execute(connection, $"CREATE TABLE IF NOT EXISTS {MirrorSchema}.index_version (value VARCHAR NOT NULL)");

        // Views after tables: the public views over every mirror table.
        CreatePublicViews(connection);
    }

    private static void CreateStringsLanguageTable(DuckDBConnection connection)
    {
        DuckDbSql.Execute(connection, $"CREATE TABLE IF NOT EXISTS {StringsLanguageRelation} (language VARCHAR NOT NULL)");
        DuckDbSql.Execute(connection, $"INSERT INTO {StringsLanguageRelation} SELECT '{Language.English}' WHERE NOT EXISTS (SELECT 1 FROM {StringsLanguageRelation})");
    }

    // A plain table, not DuckDB's SEQUENCE — nextval() is not transactional,
    // and this count must roll back with the rows it describes. The seed is a no-op past the first
    // open.
    private static void CreateSequenceTable(DuckDBConnection connection)
    {
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {MirrorSchema}.sequence (
                value BIGINT NOT NULL
            )
            """);
        DuckDbSql.Execute(connection, $"""
            INSERT INTO {MirrorSchema}.sequence (value)
            SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM {MirrorSchema}.sequence)
            """);
    }

    public IEnumerable<string> RecordTypeViews(GameRelease release)
    {
        // The header's columns sit a level deeper in the document ($.ModHeader.Author); that nesting
        // is in the column's own PropertyName, so Projection needs nothing special.
        foreach (var (tableName, schema) in _reflector.GetSchemas(release))
        {
            foreach (var viewSchema in new[] { ActiveSchema, IndexedSchema })
                yield return RecordViewBuilder.BuildViewSql(tableName, schema, viewSchema, PublicViewSql(viewSchema, StoredRecords, ScopeIn(viewSchema, StoredRecords), Registrations));
        }
    }

    /// <summary>A plugin's own facts answer while the snapshot names it.</summary>
    internal static string RegisteredJoin(string alias, string pluginColumn, string originColumn, string registrations = Registrations) => $"""
        JOIN {registrations} p ON p.plugin = {alias}.{pluginColumn} AND p.origin = {alias}.{originColumn}
        """;

    // ADR-0012, through this one predicate. A registration's load index is null when
    // the plugin is not active (ADR-0013).
    internal static string ActiveJoin(string alias, string pluginColumn, string originColumn, string registrations = Registrations) =>
        $"{RegisteredJoin(alias, pluginColumn, originColumn, registrations)} AND p.load_order_idx IS NOT NULL";

    internal const string PluginRecordsView = "plugin_records";

    private static void CreatePublicViews(DuckDBConnection connection)
    {
        foreach (var relation in PublicViews)
        {
            CreatePublicView(connection, ActiveSchema, relation.Table, relation, ScopeIn(ActiveSchema, relation));
            CreatePublicView(connection, IndexedSchema, relation.Table, relation, ScopeIn(IndexedSchema, relation));
        }

        CreatePublicView(connection, ActiveSchema, PluginRecordsView, StoredRecords, ScopeIn(IndexedSchema, StoredRecords));

        // form_key -> (record type, EditorID): the lookup exposes records' identity columns, not its
        // document.
        var lookup = StoredRecords with { Columns = "t.form_key, t.plugin, t.origin, t.record_type, t.editor_id" };
        CreatePublicView(connection, ActiveSchema, "form_lookup", lookup, ScopeIn(ActiveSchema, lookup));
        CreatePublicView(connection, IndexedSchema, "form_lookup", lookup, ScopeIn(IndexedSchema, lookup));

        DuckDbSql.Execute(connection, $"CREATE OR REPLACE VIEW {IndexedSchema}.{ViewColumnsView} AS {ViewColumnsSql("current_database()")}");
    }

    private static string ViewColumnsSql(string database) => $"""
        SELECT table_name AS view_name, column_name, data_type
        FROM information_schema.columns
        WHERE table_catalog = {database} AND table_schema = '{IndexedSchema}' AND table_name <> '{ViewColumnsView}'
        ORDER BY table_name, ordinal_position
        """;

    private static string ScopeIn(string schema, PublicView relation) => relation.HoldsRecords && schema == ActiveSchema
        ? ActiveJoin("t", relation.PluginColumn, relation.OriginColumn)
        : RegisteredJoin("t", relation.PluginColumn, relation.OriginColumn);

    private static void CreatePublicView(
        DuckDBConnection connection, string schema, string view, PublicView relation, string scope) =>
        DuckDbSql.Execute(connection, $"CREATE OR REPLACE VIEW {schema}.\"{view}\" AS {PublicViewSql(schema, relation, scope, Registrations)}");

    private static string PublicViewSql(string schema, PublicView relation, string scope, string registrations, string database = "")
    {
        var loadOrderColumn = relation.DerivesLoadOrder ? ", p.load_order_idx" : "";
        var winnerColumn = "";
        var winnerJoin = "";
        if (relation.DerivesWinner && schema == IndexedSchema)
        {
            // A SELECT's filter can leave the records costed smaller than winners, and a join hashes that side, bodies
            // too. A mark always hashes winners' keys, copied from records, so the row compares them exactly.
            winnerColumn = $", (t.form_key, t.{relation.PluginColumn}, t.{relation.OriginColumn}) IN (SELECT (form_key, plugin, origin) FROM {database}{ActiveSchema}.{WinnersRelation}) AS is_winner";
        }
        else if (relation.DerivesWinner)
        {
            // mEdit's own reads take bodies by key, and a point read through the mark ran three times its budget.
            // Winners joins the bare table, never the scope's join, which the engine would cost above a lone table.
            winnerColumn = ", (w.form_key IS NOT NULL) AS is_winner";
            winnerJoin = WinnerJoin("t", relation.PluginColumn, relation.OriginColumn);
        }
        var activeColumn = schema == IndexedSchema ? ", (p.load_order_idx IS NOT NULL) AS is_active" : "";
        var rows = relation.LaysInMasters
            ? $"({RequiredMasters.LaidInHeaders($"{database}{MirrorSchema}", registrations)})"
            : $"{database}{MirrorSchema}.\"{relation.Table}\"";
        return $"""
            SELECT {relation.Columns}{loadOrderColumn}{winnerColumn}{activeColumn}
            FROM {rows} t
            {winnerJoin}
            {scope}
            """;
    }

    // `body` is VARCHAR, never DuckDB's JSON type, which normalizes what it stores: "the same bytes
    // as the source file" is what lets content_hash stamp them.
    private static void CreateRecordsTable(DuckDBConnection connection) =>
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {MirrorSchema}.records (
                form_key        VARCHAR {FilenameIdentity} NOT NULL,
                plugin          VARCHAR {FilenameIdentity} NOT NULL,
                origin          VARCHAR {FilenameIdentity} NOT NULL DEFAULT '{PluginOrigin.DataDirectory}',
                record_type     VARCHAR NOT NULL,
                editor_id       VARCHAR,
                working_tree_state VARCHAR NOT NULL DEFAULT '{WorkingTreeState.None.Stored()}',
                body            VARCHAR NOT NULL,
                document_length BIGINT NOT NULL,
                copy_id         BIGINT NOT NULL,
                content_hash    VARCHAR NOT NULL,
                parse_diagnosis VARCHAR,
                masters         VARCHAR[] NOT NULL DEFAULT [],
                form_key_plugin VARCHAR {FilenameIdentity},
                full_name       VARCHAR,
                base            VARCHAR
            )
            """);

    // Replaced whole by each sweep, never diffed (ADR-0013), and remembered for
    // the re-sweeps a working-tree write triggers.
    private static void CreateActiveTable(DuckDBConnection connection) =>
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {ActiveRelation} (
                plugin VARCHAR {FilenameIdentity} NOT NULL,
                origin VARCHAR {FilenameIdentity} NOT NULL,
                load_order_idx INTEGER NOT NULL,
                PRIMARY KEY (plugin, origin)
            )
            """);

    private static void CreateWinnersTable(DuckDBConnection connection)
    {
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {WinnersRelation} (
                form_key   VARCHAR {FilenameIdentity} NOT NULL,
                plugin     VARCHAR {FilenameIdentity} NOT NULL,
                origin     VARCHAR {FilenameIdentity} NOT NULL
            )
            """);
    }

    private static void CreateRegistrationsTable(DuckDBConnection connection) =>
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {RegistrationsRelation} (
                plugin VARCHAR {FilenameIdentity} NOT NULL,
                origin VARCHAR {FilenameIdentity} NOT NULL DEFAULT '{PluginOrigin.DataDirectory}',
                load_order_idx INTEGER,
                is_light BOOLEAN NOT NULL,
                PRIMARY KEY (plugin, origin)
            )
            """);

    /// <summary>ADR-0003: what the record index believes is on disk. Apart from
    /// <c>registrations</c>, whose rows come and go with every reconcile, so the first unregister (a
    /// profile switch) keeps the hash.</summary>
    internal static void CreateFilesTable(DuckDBConnection connection) =>
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {MirrorSchema}.files (
                plugin        VARCHAR {FilenameIdentity} NOT NULL,
                origin        VARCHAR {FilenameIdentity} NOT NULL DEFAULT '{PluginOrigin.DataDirectory}',
                file_path     VARCHAR NOT NULL,
                content_hash  VARCHAR NOT NULL,
                file_stamp    VARCHAR,
                strings_read  VARCHAR,
                PRIMARY KEY (plugin, origin)
            )
            """);

    internal static void CreatePluginDerivationTable(DuckDBConnection connection) =>
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {MirrorSchema}.{PluginDerivationTable} (
                plugin       VARCHAR {FilenameIdentity} NOT NULL,
                origin       VARCHAR {FilenameIdentity} NOT NULL DEFAULT '{PluginOrigin.DataDirectory}',
                derived_from VARCHAR NOT NULL,
                names_language VARCHAR NOT NULL,
                spelled_names VARCHAR[] NOT NULL,
                PRIMARY KEY (plugin, origin)
            )
            """);

    internal static void CreatePluginDiagnosisTable(DuckDBConnection connection) =>
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {MirrorSchema}.{PluginDiagnosisTable} (
                plugin       VARCHAR {FilenameIdentity} NOT NULL,
                origin       VARCHAR {FilenameIdentity} NOT NULL DEFAULT '{PluginOrigin.DataDirectory}',
                ordinal      INTEGER NOT NULL,
                anchor       VARCHAR,
                defect_class VARCHAR NOT NULL,
                tail         VARCHAR,
                message      VARCHAR NOT NULL,
                repairable   BOOLEAN NOT NULL
            )
            """);

    internal static void CreateFormReferencesTable(DuckDBConnection connection) =>
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {MirrorSchema}.form_references (
                source_form_key VARCHAR {FilenameIdentity} NOT NULL,
                source_plugin   VARCHAR {FilenameIdentity} NOT NULL,
                source_origin   VARCHAR {FilenameIdentity} NOT NULL DEFAULT '{PluginOrigin.DataDirectory}',
                target_form_key VARCHAR {FilenameIdentity} NOT NULL,
                field_path      VARCHAR NOT NULL,
                record_type     VARCHAR NOT NULL,
                editor_id       VARCHAR
            )
            """);

    // The scripts and files a document names, one row each, and whether the game needs it. A file's name is its Data
    // folder path; a path its asset type cannot hold is named as written, and says why.
    internal static void CreateDocumentNamesTable(DuckDBConnection connection) =>
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {MirrorSchema}.document_names (
                form_key    VARCHAR {FilenameIdentity} NOT NULL,
                plugin      VARCHAR {FilenameIdentity} NOT NULL,
                origin      VARCHAR {FilenameIdentity} NOT NULL DEFAULT '{PluginOrigin.DataDirectory}',
                record_type VARCHAR NOT NULL,
                editor_id   VARCHAR,
                kind        VARCHAR NOT NULL,
                field_path  VARCHAR NOT NULL,
                name        VARCHAR {FilenameIdentity},
                refusal     VARCHAR,
                needed      BOOLEAN NOT NULL
            )
            """);

    // GRUP nesting lives here, not in the record document. One row per record a record holds in
    // the same plugin: a topic in its quest, a placed reference in its cell, a cell in its worldspace.
    internal static void CreateHoldingsTable(DuckDBConnection connection) =>
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {MirrorSchema}.holdings (
                plugin      VARCHAR {FilenameIdentity} NOT NULL,
                origin      VARCHAR {FilenameIdentity} NOT NULL DEFAULT '{PluginOrigin.DataDirectory}',
                parent      VARCHAR {FilenameIdentity} NOT NULL,
                child       VARCHAR {FilenameIdentity} NOT NULL,
                slot        VARCHAR NOT NULL,
                slot_index  INTEGER NOT NULL
            )
            """);

    // A cell's grid and block coordinates. The worldspace holding it is its holdings row; a cell no
    // holding holds is interior.
    internal static void CreateCellLocationTable(DuckDBConnection connection)
    {
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {MirrorSchema}.cell_location (
                cell_form_key    VARCHAR {FilenameIdentity} NOT NULL,
                plugin           VARCHAR {FilenameIdentity} NOT NULL,
                origin           VARCHAR {FilenameIdentity} NOT NULL DEFAULT '{PluginOrigin.DataDirectory}',
                block_x          INTEGER,
                block_y          INTEGER,
                sub_x            INTEGER,
                sub_y            INTEGER,
                grid_x           INTEGER,
                grid_y           INTEGER
            )
            """);
    }

    // A whole record type Mutagen could not finish enumerating: there is no record row to carry the
    // status, because the records it would have carried are the ones that never arrived.
    internal static void CreateRecordTypeFailureTable(DuckDBConnection connection)
    {
        DuckDbSql.Execute(connection, $"""
            CREATE TABLE IF NOT EXISTS {MirrorSchema}.record_type_failure (
                plugin          VARCHAR {FilenameIdentity} NOT NULL,
                origin          VARCHAR {FilenameIdentity} NOT NULL DEFAULT '{PluginOrigin.DataDirectory}',
                record_type     VARCHAR NOT NULL,
                parse_diagnosis VARCHAR NOT NULL
            )
            """);
    }
}
