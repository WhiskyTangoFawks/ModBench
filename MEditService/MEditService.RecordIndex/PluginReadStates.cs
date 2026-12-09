using System.Text.Json.Serialization;
using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.SourceAdapter;

namespace MEditService.RecordIndex;

/// <summary>Where a plugin's read stands (common.md, States, stories 1, 2 and 6).</summary>
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum ReadStage { NotReadYet, Read, FirstReadFailed, ShowingLastGoodRead }

/// <summary>A plugin's read state. HasRows: the asker's rows hold it. FileFailures: its file's, open's and case-only
/// collision's. LaterRead: the files a later read stopped at. TreeStopped: why its source was refused.</summary>
internal sealed record PluginReadState(
    bool HasRows, IReadOnlyList<PluginLoadFailure> FileFailures, IReadOnlyList<SourceFileFailure>? LaterRead, UnreadableSource? TreeStopped)
{
    private bool Failed => FileFailures.Count > 0 || LaterRead is not null;

    public ReadStage Stage => (Failed, HasRows) switch
    {
        (true, true) => ReadStage.ShowingLastGoodRead,
        (true, false) => ReadStage.FirstReadFailed,
        (false, true) => ReadStage.Read,
        (false, false) => ReadStage.NotReadYet,
    };

    /// <summary>Every failure that holds, its file's first and then each later-read file's with its path, none dropped
    /// (principles.md, Never silently wrong). Null when none holds.</summary>
    public string? Reason => Failed
        ? string.Join(" ", [
            .. FileFailures.Select(failure => failure.Reason),
            .. (LaterRead ?? []).Select(file => $"{file.SourceRelativePath}: {file.Message}")])
        : null;

    public string? Diagnosis => FileFailures.Any(failure => failure.Diagnosis is not null)
        ? string.Join("\n", FileFailures.Select(failure => failure.Diagnosis).OfType<string>())
        : null;
}

/// <summary>Decides each plugin's read state, reason included, from what the holders recorded (target-architecture.md). A file's
/// failure stands while its file holds the bytes it failed on (ADR-0003).</summary>
internal sealed class PluginReadStates
{
    private readonly HashSet<PluginAddress> _withRows;
    private readonly FailedReads? _failed;

    /// <summary><paramref name="failedAt"/>: the file each open failure was of, and its hash then. <paramref name="withRows"/>:
    /// the plugins the asker's rows hold.</summary>
    public PluginReadStates(
        IReadOnlyList<PluginLoadFailure> openFailures, IReadOnlyDictionary<PluginAddress, (string? Path, string? Hash)> failedAt,
        IReadOnlyList<PluginLoadFailure> collisions, IEnumerable<PluginAddress> withRows, FailedReads? failed, Func<string, string?> hashNow)
    {
        _withRows = new(withRows, PluginAddress.Comparer);
        _failed = failed;
        FileFailures =
        [
            .. openFailures.Where(failure =>
                failedAt.GetValueOrDefault(KeyOf(failure)) is not ({ } path, { } hash) || hashNow(path) == hash),
            .. collisions,
        ];
    }

    public static PluginReadStates None { get; } = new([], new Dictionary<PluginAddress, (string?, string?)>(), [], [], null, _ => null);

    /// <summary>The file failures that stand, every plugin's: the status's.</summary>
    public IReadOnlyList<PluginLoadFailure> FileFailures { get; }

    public PluginReadState Of(PluginAddress key) => new(
        _withRows.Contains(key),
        [.. FileFailures.Where(failure => PluginAddress.Comparer.Equals(KeyOf(failure), key))],
        _failed?.LaterReadFailure(key),
        _failed?.WhyTreeStopped(key));

    /// <summary>Why the plugin's source does not read: as the disk says now, else as its last read found. Null when neither
    /// says.</summary>
    public UnreadableSource? WhySourceDoesNotRead(RegisteredPlugin plugin, ISourceAdapter source) =>
        source.WhySourceDoesNotRead(plugin) is { } failure ? UnreadableSources.Of(failure, plugin, source) : _failed?.WhyTreeStopped(plugin.Key);

    /// <summary>Why the plugin source of a plugin whose rows are its binary's does not read.</summary>
    public UnreadableSource WhyUnreadable(RegisteredPlugin plugin, ISourceAdapter source) =>
        WhySourceDoesNotRead(plugin, source) ?? UnreadableSources.Unknown(plugin, source);

    private static PluginAddress KeyOf(PluginLoadFailure failure) => new(failure.Name, failure.Origin);
}
