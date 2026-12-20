using System.Reflection;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Mutagen.Bethesda.Plugins;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>The record index the handlers read and hand their writes to: it keeps each hand and answers it as
/// <see cref="Answer"/> does, and answers each read it serves from its properties.</summary>
public class HandedWrites : DispatchProxy
{
    private readonly List<IReadOnlyList<HandedPlugin>?> _hands = [];

    public Func<IReadOnlyList<HandedPlugin>?, Task<string?>> Answer { get; set; } = _ => Task.FromResult<string?>(null);

    public IReadOnlyList<IReadOnlyList<HandedPlugin>?> Hands
    {
        get { lock (_hands) return [.. _hands]; }
    }

    public IQueries Queries => (IQueries)(object)this;

    private readonly List<string> _steps = [];

    /// <summary>Each write begun, hand asked and write ended, in order, with the plugins each names.</summary>
    public IReadOnlyList<string> Steps
    {
        get { lock (_steps) return [.. _steps]; }
    }

    /// <summary>Runs as a write begins.</summary>
    public Action? WhenWriting { get; set; }

    private void Step(string step, IEnumerable<PluginAddress>? plugins)
    {
        var named = plugins is null ? "every plugin" : string.Join(", ", plugins.Select(plugin => $"{plugin.Name} ({plugin.Origin})"));
        lock (_steps) _steps.Add($"{step} {named}");
    }

    private sealed class Ended(Action end) : IDisposable
    {
        public void Dispose() => end();
    }

    /// <summary>The plugin of each FormKey's winning copy; one it does not name no plugin holds.</summary>
    public Dictionary<string, PluginAddress> Owners { get; } = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>Why the record index cannot say who holds a record; null while it can.</summary>
    public IndexRefused? OwnersRefused { get; set; }

    /// <summary>The load order version of each write that asks who wins, in order.</summary>
    public List<long> WritesAsking { get; } = [];

    public static HandedWrites Create() => (HandedWrites)(object)Create<IQueries, HandedWrites>();

    private static Answer<T, IndexRefused> Answered<T>(T value) => value;

    /// <summary>The plugins each mod source's plugin source held when the record index last listed it.</summary>
    public List<RegisteredPlugin> Listed { get; } = [];

    /// <summary>The style each plugin's plugin source declared when the record index last listed it.</summary>
    public Dictionary<PluginAddress, MasterStyle> Styles { get; } = new(PluginAddress.Comparer);

    /// <summary>The mod sources the listing says could not be listed.</summary>
    public List<UnlistedPluginSource> Unlisted { get; } = [];

    /// <summary>What the malformed-plugin scan answers.</summary>
    public IReadOnlyList<LoadOrderDiagnosis> Diagnoses { get; set; } = [];

    /// <summary>The copies that name each script, by its name in any case; a script it does not name no copy names.</summary>
    public Dictionary<string, Answer<MemberReferences, IndexRefused>> ScriptReferences { get; } = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>Where each copy is a document; a copy it does not name its plugin does not hold.</summary>
    public Dictionary<RecordAt, Answer<CopyDocument?, IndexRefused>> CopyDocuments { get; } = new(RecordAt.Comparer);

    /// <summary>The copies with no plugin source that name each record; a record it does not name none name.</summary>
    public Dictionary<RecordAt, Answer<IReadOnlyList<RecordAt>, IndexRefused>> CopiesWithNoPluginSource { get; } = new(RecordAt.Comparer);

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        if (targetMethod?.Name == nameof(IQueries.OwnersForAWrite))
        {
            WritesAsking.Add((long)args.Require()[0].Require());
            return new HandedOwners(this);
        }
        if (targetMethod?.Name == nameof(IQueries.GetLoadOrderDiagnoses)) return Answered(Diagnoses);
        if (targetMethod?.Name == nameof(IQueries.GetScriptReferences))
            return ScriptReferences.GetValueOrDefault((string)args.Require()[0].Require()) ?? Answered(new MemberReferences([], []));
        if (targetMethod?.Name == nameof(IQueries.GetCopyDocument) && args.Require()[1] is RecordIdentity identity)
            return CopyDocuments.GetValueOrDefault(new((PluginAddress)args.Require()[0].Require(), identity.FormKey)) ?? Answered<CopyDocument?>(null);
        if (targetMethod?.Name == nameof(IQueries.GetCopiesWithNoPluginSourceNaming))
        {
            var named = new RecordAt((PluginAddress)args.Require()[0].Require(), (string)args.Require()[1].Require());
            return CopiesWithNoPluginSource.GetValueOrDefault(named) ?? Answered<IReadOnlyList<RecordAt>>([]);
        }
        if (targetMethod?.Name == nameof(IQueries.GetPluginSourceListing))
            return new PluginSourceListing([.. Listed], new Dictionary<PluginAddress, MasterStyle>(Styles, PluginAddress.Comparer), [.. Unlisted]);
        if (targetMethod?.Name == nameof(IQueries.Writing))
        {
            var plugins = (IReadOnlyCollection<PluginAddress>?)args.Require()[0];
            Step("writing", plugins);
            WhenWriting?.Invoke();
            return new Ended(() => Step("written", plugins));
        }
        if (targetMethod?.Name != nameof(IQueries.Hold)) throw new NotSupportedException($"The record index here serves no {targetMethod?.Name}.");
        var (written, cancel) = ((IReadOnlyList<HandedPlugin>?)args.Require()[0], (CancellationToken)args.Require()[1].Require());
        lock (_hands) _hands.Add(written);
        Step("hand", written?.Select(handed => handed.Plugin));
        return Answer(written).WaitAsync(cancel);
    }
}

internal sealed class HandedOwners(HandedWrites index) : IOwnersForAWrite
{
    public Answer<IReadOnlyDictionary<string, IReadOnlyList<PluginAddress>>, IndexRefused> Ask(
        IReadOnlyCollection<string> formKeys, CancellationToken cancel) =>
        index.OwnersRefused is { } refused
            ? refused
            : formKeys.Distinct(StringComparer.OrdinalIgnoreCase).ToDictionary(
                formKey => formKey, formKey => (IReadOnlyList<PluginAddress>)(index.Owners.TryGetValue(formKey, out var owner) ? [owner] : []),
                StringComparer.OrdinalIgnoreCase);
}

internal static class HandedWritesOf
{
    internal static HandedWrites Handed(this IQueries queries) => (HandedWrites)queries;
}
