using System.Text.Json.Serialization;

namespace MEditService.RecordIndex.Queries;

/// <summary>Which truth a plugin's rows were derived from (ADR-0007). A plugin whose plugin source cannot be read is
/// derived from its binary (plugins.md, A row, Plugin).</summary>
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum DerivedFrom
{
    Binary,
    SourceTree,
    BinaryForUnreadableSource,
}

internal static class DerivedFromReads
{
    /// <summary>Whether the plugin had plugin source when the Index read it.</summary>
    public static bool HasPluginSource(this DerivedFrom derivedFrom) =>
        derivedFrom is DerivedFrom.SourceTree or DerivedFrom.BinaryForUnreadableSource;
}
