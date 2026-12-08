using MEditService.Commands.Edits;
using MEditService.LoadOrder;
using MEditService.ModFolderAdapter;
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
    private readonly IModFolderRepository _modFolders;

    // Internal so only CommandHandlers.AddCommandHandlers builds one, like every other handler.
    internal MakePatchPluginHandler(
        LoadOrderHolder holder, IPluginAdapter adapter, ISourceAdapter source, PatchRecords records, TreeCompile compile, HeldWrites held,
        INotificationPublisher notifications, IModFolderRepository modFolders) =>
        (_holder, _adapter, _source, _records, _compile, _held, _notifications, _modFolders) =
        (holder, adapter, source, records, compile, held, notifications, modFolders);

    /// <summary>The plugin goes where a create puts one, or in its mod's build that build's folder, not as a compiled
    /// plugin, and over no file unless <paramref name="replace"/>, which sets the file aside.</summary>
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
        if (!replace && _adapter.HeldAt(registered.Path) is { } held) return new PatchRefused.AsCreate(PluginCreateRefusal.FileExists, FileAt(place, held, name));

        if (!_records.Laid(name, records, release, version, cancel).Holds(out var laid, out var unlaid)) return unlaid;
        if (!PluginTreeFiles.Made(name, _adapter.EmptyTree(header.Key, release, header.Flags), laid, release).Holds(out var tree, out var unmade))
            return Refused(TreeCompile.RecordsDoNotParse(plugin, unmade));

        PatchRefused.AsCreate? landedAtPath = null;
        IReadOnlyList<PluginAddress> readBack = builtIn is null ? [plugin] : [];
        using var writing = _held.Writing(readBack);
        var made = await _compile.CompileAsync(registered, tree, loadOrder, save =>
        {
            if (replace) return save.CommitSettingAside(writing) is { } why ? TreeCompile.NotWritten(plugin, why) : null;
            if (save.CommitOverNoFile(writing) is not { } landed) return null;
            landedAtPath = new(PluginCreateRefusal.FileExists, FileAt(place, landed, name));
            return TreeCompile.NotWritten(plugin, landedAtPath.Message);
        });
        if (landedAtPath is { } refused) return refused;
        if (!made.Succeeded) return Refused(made);

        // source.md, Build, stories 10 and 20: what a build sets aside is its own output, which the mod folder never held,
        // so it goes before the swap could carry it there.
        if (_adapter.SetAsideIn(place.Folder) is { Count: > 0 } setAside)
        {
            if (builtIn is null) _notifications.Publish(new FilesSetAsideNotification(place.Folder, setAside));
            else _modFolders.RemoveFiles(writing, place.Folder, setAside);
        }
        await writing.ReadBack(readBack, cancel);
        return new PatchMade(plugin, made.Diagnostics);
    }

    private static string FileAt(PluginPlace place, string held, string name) => $"{place.Folder} already holds {held}, so {name} was not made.";

    private static PatchRefused.AsCreate Refused(PluginCreateRefused refused) => new PatchRefused.AsCreate(refused.Refusal, refused.Message);

    private static PatchRefused.AsCompile Refused(PluginCompileOutcome refused) =>
        new PatchRefused.AsCompile(refused.Refusal, refused.RefusalReason ?? throw new InvalidOperationException("Expected a refused compile to carry the reason it was refused."));
}
