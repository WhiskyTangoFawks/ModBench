using System.Security.Cryptography;
using System.Text;
using MEditService.Codec.Schema;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex;

/// <summary>The shape a persistent file's rows were written under (ADR-0010). Four
/// parts: format version, game release, Mutagen build, and a digest of the reflected
/// schema.</summary>
internal static class IndexVersion
{
    // Bump on any change to TableDdlBuilder's fixed tables, the codec's conventions or the database's storage format:
    // CREATE TABLE IF NOT EXISTS leaves an existing file's old column list in place, and an open its old storage
    // format, so nothing else catches those.
    private const int FormatVersion = 33;

    public static string For(SchemaReflector reflector, GameRelease release)
    {
        return $"{FormatVersion}|{release}|{SchemaReflector.MutagenVersion}|{SchemaDigest(reflector, release)}";
    }

    // Table name, column name and SQL type of every reflected column, in a deterministic order —
    // what the generated views' column types are built from.
    private static string SchemaDigest(SchemaReflector reflector, GameRelease release)
    {
        var sb = new StringBuilder();
        foreach (var (table, schema) in reflector.GetSchemas(release).OrderBy(s => s.Key, StringComparer.Ordinal))
        {
            sb.Append(table).Append('{');
            foreach (var column in schema.RecordColumns.OrderBy(c => c.Name, StringComparer.Ordinal))
                sb.Append(column.Name).Append(':').Append(RecordViewBuilder.SqlType(column)).Append(',');
            sb.Append('}');
        }

        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(sb.ToString())))[..16];
    }
}
