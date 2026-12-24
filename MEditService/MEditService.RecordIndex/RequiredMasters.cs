using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RecordIndex.Store;

namespace MEditService.RecordIndex;

/// <summary>The masters a plugin's content requires (ADR-0008): those of every record it holds. A header's masters
/// field is answered from here.</summary>
internal static class RequiredMasters
{
    // Each record's masters are the codec's answer, stored at ingest. A master no active plugin answers
    // sorts after every one that does.
    private static string InLoadOrder(string plugin, string origin, string mirror, string registrations) => $"""
        SELECT list(master ORDER BY load_order_idx NULLS LAST, name)
        FROM (SELECT lower(required.master) AS name, min(required.master) AS master, min(loaded.load_order_idx) AS load_order_idx
              FROM (SELECT DISTINCT unnest(masters) AS master FROM {mirror}.records WHERE plugin = {plugin} AND origin = {origin}) required
              LEFT JOIN {registrations} loaded ON loaded.plugin = required.master
              GROUP BY name)
        """;

    /// <summary>The records of <paramref name="mirror"/>, the header of each plugin read from its plugin source holding its
    /// masters as a header read from a plugin file holds them.</summary>
    // The headers are a branch of their own, so a SELECT that reads none derives no masters and joins no other body.
    internal static string LaidInHeaders(string mirror, string registrations) => $$"""
        SELECT * FROM {{mirror}}.records WHERE record_type <> '{{PluginHeader.RecordType}}'
        UNION ALL
        SELECT * EXCLUDE (source, required) REPLACE (
            CASE WHEN source IS NOT NULL AND (required IS NOT NULL OR json_exists(body, '$.{{PluginHeader.ModHeaderMember}}.{{PluginHeader.MastersFieldName}}'))
            THEN json_merge_patch(body, json_object('{{PluginHeader.ModHeaderMember}}', json_object('{{PluginHeader.MastersFieldName}}',
                list_transform(required, lambda master: {'Master': master, 'FileSize': 0}))))::VARCHAR
            ELSE body END AS body)
        FROM (SELECT header.*, ({{InLoadOrder("header.source", "header.origin", mirror, registrations)}}) AS required
              FROM (SELECT r.*, d.plugin AS source
                    FROM {{mirror}}.records r
                    LEFT JOIN {{mirror}}.{{TableDdlBuilder.PluginDerivationTable}} d
                           ON d.plugin = r.plugin AND d.origin = r.origin AND d.derived_from = '{{DerivedFrom.SourceTree}}'
                    WHERE r.record_type = '{{PluginHeader.RecordType}}') header)
        """;

    /// <summary><paramref name="fields"/> with the header's masters field answered for
    /// <paramref name="plugin"/>.</summary>
    internal static List<FieldValue> InHeader(
        List<FieldValue> fields, ReadContext context, PluginAddress plugin)
    {
        var at = fields.FindIndex(f => f.Metadata.Name == PluginHeader.MastersFieldName);
        if (at < 0) return fields;
        var masters = Of(context, plugin).Select(master => new { Master = master });
        fields[at] = fields[at] with { Value = JsonSerializer.SerializeToElement(masters) };
        return fields;
    }

    private static List<string> Of(ReadContext context, PluginAddress plugin) =>
        context.Rows($"SELECT unnest(({InLoadOrder("$1", "$2", TableDdlBuilder.MirrorSchema, TableDdlBuilder.Registrations)}))",
            reader => reader.GetString(0), plugin.Name, plugin.Origin);
}
