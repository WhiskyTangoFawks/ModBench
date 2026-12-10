using System.Text.Json.Serialization;
using MEditService.LoadOrder;

namespace MEditService.Ports;

/// <summary>Where the Index's reconcile is right now. Reconciling is
/// observable rather than an internal phase: a plugin's records are browsable the moment it is
/// indexed, well before the reconcile finishes.</summary>
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum LoadOrderState
{
    /// <summary>No load order has been received yet, or it was closed.</summary>
    None,

    /// <summary>A snapshot is being reconciled: plugins are still being opened and indexed.
    /// Everything already indexed is queryable and correct *for that plugin*; anything comparing
    /// plugins is not yet settled.</summary>
    Reconciling,

    /// <summary>Every plugin has been indexed and the winner sweep has run.</summary>
    Ready,

    /// <summary>ADR-0010: another Modbench window holds this instance's record index file.
    /// <see cref="LoadOrderStatus.Message"/> names it; nothing here is held.</summary>
    HeldElsewhere,

    /// <summary>Indexing the snapshot failed: the reconcile threw something neither known refusal names.
    /// <see cref="LoadOrderStatus.Message"/> names it (ADR-0019).</summary>
    Failed,
}

/// <summary>Exists so an absent conflict badge is never mistakable for "no conflict": a caller
/// reading <see cref="ConflictsComputed"/> false knows nothing has looked yet, which is a different
/// question from the state being Ready.</summary>
public sealed record LoadOrderStatus(
    LoadOrderState State,
    // Every plugin the snapshot holds, which the reconcile indexes.
    int TotalPlugins,
    int ActivePlugins,
    IReadOnlyList<PluginAddress> IndexedPlugins,
    bool ConflictsComputed,
    IReadOnlyList<PluginLoadFailure> Failures,
    // Each mod source whose plugin source the last listing could not list, on that folder (plugins.md, A row, Plugin).
    IReadOnlyList<UnreadableSource> UnlistablePluginSources,
    // Non-null only for HeldElsewhere or Failed: the ready-to-show reason, carried here because
    // neither ever reaches the put's own response.
    string? Message = null,
    // The Apply this status answers for — a client waits for this to reach its own Apply's
    // version, never for a tick a fast or no-op reconcile can settle before one is subscribed.
    long Version = 0,
    // A change signalled has been asked for and the record index has not yet validated what it names.
    // Reads answer meanwhile: this says only that the rows may be late.
    bool Validating = false)
{
    public static readonly LoadOrderStatus None =
        new(LoadOrderState.None, 0, 0, [], ConflictsComputed: false, [], []);
}
