using System.Globalization;
using DuckDB.NET.Data;
using DuckDB.NET.Native;
using MEditService.TestSupport;

namespace MEditService.RecordIndex.Tests.TestSupport;

/// <summary>The one store file a reconcile over an instance leaves on disk (ADR-0010), found rather
/// than computed: where the Index keeps it is the Index's own.</summary>
internal static class IndexFiles
{
    internal static string In(string instanceRoot) =>
        Directory.GetFiles(instanceRoot, "*.duckdb", SearchOption.AllDirectories).Single();

    /// <summary>Runs <paramref name="sql"/> on the open Index's own database, joining it as
    /// <see cref="Rows"/> does.</summary>
    internal static void Execute(string instanceRoot, string sql)
    {
        using var connection = new DuckDBConnection($"DataSource={In(instanceRoot)}");
        connection.Open();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    /// <summary>Returns once the open Index's DuckDB has checkpointed: the store pays its own off the commit's turn.</summary>
    internal static void Checkpointed(string instanceRoot) =>
        Waits.Reached(() =>
        {
            try
            {
                Execute(instanceRoot, "CHECKPOINT");
                return true;
            }
            catch (DuckDBException ex) when (ex.ErrorType == DuckDBErrorType.Transaction)
            {
                return false;
            }
        }, "the record index's checkpoint");

    /// <summary>Leaves DuckDB to abort its next checkpoint: a fatal error that invalidates the index file.</summary>
    internal static void AbortNextCheckpoint(string instanceRoot) =>
        Execute(instanceRoot, "SET GLOBAL checkpoint_threshold = '1KB'; SET GLOBAL debug_checkpoint_abort = 'before_header'");

    /// <summary>Invalidates the open Index's database: a checkpoint aborted by a fatal error.</summary>
    internal static void Invalidate(string instanceRoot)
    {
        Checkpointed(instanceRoot);
        AbortNextCheckpoint(instanceRoot);
        try
        {
            Execute(instanceRoot, "CREATE TABLE aborts_the_checkpoint AS SELECT range AS n FROM range(100000)");
        }
        catch (DuckDBException)
        {
            return;
        }
        throw new InvalidOperationException("Expected the aborted checkpoint to invalidate the database.");
    }

    /// <summary>Has the open Index's DuckDB log each query as it starts.</summary>
    internal static void LogQueries(string instanceRoot) => Execute(instanceRoot, "CALL enable_logging('QueryLog')");

    /// <summary>Whether a query holding <paramref name="fragment"/> has started on the open Index's DuckDB since
    /// <see cref="LogQueries"/>.</summary>
    internal static bool Started(string instanceRoot, string fragment) => StartedCount(instanceRoot, fragment) > 0;

    /// <summary>How many queries holding <paramref name="fragment"/> have started on the open Index's DuckDB since
    /// <see cref="LogQueries"/>.</summary>
    internal static long StartedCount(string instanceRoot, string fragment) => Started(instanceRoot, "contains(message, $1)", fragment);

    /// <summary>How many queries the regular expression <paramref name="pattern"/> matches have started on the open
    /// Index's DuckDB since <see cref="LogQueries"/>.</summary>
    internal static long StartedMatching(string instanceRoot, string pattern) => Started(instanceRoot, "regexp_matches(message, $1)", pattern);

    // DuckDB logs a query twice: as it is prepared, and as it runs.
    private static long Started(string instanceRoot, string holding, string value)
    {
        using var connection = new DuckDBConnection($"DataSource={In(instanceRoot)}");
        connection.Open();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT count(*) // 2 FROM duckdb_logs WHERE type = 'QueryLog' AND {holding}";
        cmd.Parameters.Add(new DuckDBParameter(value));
        return Convert.ToInt64(cmd.ExecuteScalar(), CultureInfo.InvariantCulture);
    }

    /// <summary>Every row <paramref name="sql"/> yields over the public relations, sorted, as text.
    /// DuckDB.NET shares one database per path in a process, so this joins the open Index's own and
    /// leaves its filter alone.</summary>
    internal static List<string[]> Rows(string instanceRoot, string sql)
    {
        using var connection = new DuckDBConnection($"DataSource={In(instanceRoot)}");
        connection.Open();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT * FROM ({sql}) ORDER BY ALL";
        using var reader = cmd.ExecuteReader();
        var rows = new List<string[]>();
        while (reader.Read())
        {
            rows.Add([.. Enumerable.Range(0, reader.FieldCount).Select(i =>
                reader.IsDBNull(i) ? "NULL" : Convert.ToString(reader.GetValue(i), CultureInfo.InvariantCulture) ?? "")]);
        }
        return rows;
    }
}
