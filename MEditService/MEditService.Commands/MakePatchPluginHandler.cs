using MEditService.Commands.Edits;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;

namespace MEditService.Commands;

/// <summary>A Modbench script's records made into a generated patch plugin with no plugin source, through compile's checks
/// and write (scripts.md, Writing, stories 7 and 8).</summary>
public sealed class MakePatchPluginHandler
{
    private readonly LoadOrderHolder _holder;
    private readonly IPluginAdapter _adapter;
    private readonly ISourceAdapter _source;
    private readonly PatchRecords _records;
    private readonly TreeCompile _compile;
    private readonly HeldWrites _held;
    private readonly INotificationPublisher _notifications;

    // Internal so only CommandHandlers.AddCommandHandlers builds one, like every other handler.
    internal MakePatchPluginHandler(
        LoadOrderHolder holder, IPluginAdapter adapter, ISourceAdapter source, PatchRecords records, TreeCompile compile, HeldWrites held,
        INotificationPublisher notifications) =>
        (_holder, _adapter, _source, _records, _compile, _held, _notifications) = (holder, adapter, source, records, compile, held, notifications);

    /// <summary>The plugin goes where a create puts one, or into its mod's build folder, not as a compiled
    /// plugin, over no file unless <paramref name="replace"/>: set aside and pushed, or in a build, overwritten.</summary>
    public async Task<Answer<PatchMade, PatchRefused>> Make(
        string origin, string name, IReadOnlyList<string>? flags, IReadOnlyList<GivenRecord> records, bool replace = false,
        ModBuilding? building = null, CancellationToken cancel = default)
    {
        if (_holder.Held is not { Snapshot: var loadOrder, Version: var version })
            return new PatchRefused.AsCreate(PluginCreateRefusal.NoLoadOrder, NoLoadOrderException.DefaultMessage);
        var release = loadOrder.GameRelease;
        if (!CreatePluginInModHandler.PlaceOf(loadOrder, origin, name).Holds(out var place, out var notPlaced)) return Refused(notPlaced);
        var builtIn = building is { } build && string.Equals(build.Mod, place.Name, StringComparison.OrdinalIgnoreCase) ? build.Folder : null;
        if (builtIn is not null) place = place with { Folder = builtIn };
        if (!CreatePluginHandler.HeaderOf(name, release, flags).Holds(out var header, out var notCreatable)) return Refused(notCreatable);

        var plugin = new PluginAddress(name, place.Name);
        var registered = CreatePluginHandler.RegisteredIn(_adapter, plugin, new PluginProvider.FromMod(place.Name, place.Folder, place.SourceFolder));
        if (CreatePluginHandler.PluginSourceHeldAt(_source, place, name, "made",
            $"'{place.SourceFolder}' holds plugin source for {name}, and its next compile would overwrite the plugin, so {name} was not made.") is { } sourceHeld)
        {
            return Refused(sourceHeld);
        }
        // source.md, Build, story 10: a build's earlier patch is its own output, so a replace overwrites it, leaving nothing
        // aside for the swap to carry in. One spelled otherwise could stay beside it, so it refuses.
        var overwrites = replace && builtIn is not null;
        if (_adapter.HeldAt(registered.Path) is { } held && (!replace || overwrites && held != Path.GetFileName(registered.Path)))
            return new PatchRefused.AsCreate(PluginCreateRefusal.FileExists, FileAt(place, held, name));

        if (!_records.Laid(name, records, release, version, cancel).Holds(out var laid, out var unlaid)) return unlaid;
        if (!PluginTreeFiles.Made(name, _adapter.EmptyTree(header.Key, release, header.Flags), laid, release).Holds(out var tree, out var unmade))
            return Refused(TreeCompile.RecordsDoNotParse(plugin, unmade));

        PatchRefused.AsCreate? landedAtPath = null;
        IReadOnlyList<PluginAddress> readBack = builtIn is null ? [plugin] : [];
        using var writing = _held.Writing(readBack);
        var made = await _compile.CompileAsync(registered, tree, loadOrder, save =>
        {
            if (replace)
            {
                var why = overwrites ? save.Commit(writing, _ => false) : save.CommitSettingAside(writing);
                return why is null ? null : TreeCompile.NotWritten(plugin, why);
            }
            if (save.CommitOverNoFile(writing) is not { } landed) return null;
            landedAtPath = new(PluginCreateRefusal.FileExists, FileAt(place, landed, name));
            return TreeCompile.NotWritten(plugin, landedAtPath.Message);
        });
        if (landedAtPath is { } refused) return refused;
        if (!made.Succeeded) return Refused(made);

        await writing.ReadBack(readBack, cancel);
        if (_adapter.SetAsideIn(place.Folder) is { Count: > 0 } setAside) _notifications.Publish(new FilesSetAsideNotification(place.Folder, setAside));
        return new PatchMade(plugin, made.Diagnostics);
    }

    private static string FileAt(PluginPlace place, string held, string name) => $"{place.Folder} already holds {held}, so {name} was not made.";

    private static PatchRefused.AsCreate Refused(PluginCreateRefused refused) => new PatchRefused.AsCreate(refused.Refusal, refused.Message);

    private static PatchRefused.AsCompile Refused(PluginCompileOutcome refused) =>
        new PatchRefused.AsCompile(refused.Refusal, refused.RefusalReason ?? throw new InvalidOperationException("Expected a refused compile to carry the reason it was refused."));
}
