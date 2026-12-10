using MEditService.Commands.Edits;
using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;

namespace MEditService.Commands.Build;

/// <summary>The Build gesture's handler (ADR-0014), the Build engine's way in. The mod is the item of the selection:
/// one built-in step of its build runs, or it is refused.</summary>
public sealed class BuildModHandler
{
    private readonly SourceModBuild _build;
    private readonly LoadOrderHolder _loadOrder;
    private readonly ISourceAdapter _source;
    private readonly INotificationPublisher _notifications;
    private readonly HeldWrites _held;

    // Internal so only CommandHandlers.AddCommandHandlers builds one, like every other handler.
    internal BuildModHandler(
        SourceModBuild build, LoadOrderHolder loadOrder, ISourceAdapter source, INotificationPublisher notifications, HeldWrites held) =>
        (_build, _loadOrder, _source, _notifications, _held) = (build, loadOrder, source, notifications, held);

    /// <summary>Each mod's step runs against the held load order. Refuses the whole selection, writing nothing, when no load
    /// order is held or git cannot run.</summary>
    public async Task<Answer<BuildResult, SelectionRefusal<BuildRefusal>>> BuildAsync(
        IReadOnlyList<ModToBuild> mods, InstanceToBuild instance, CancellationToken cancel = default)
    {
        if (_loadOrder.Held is not { Snapshot: var loadOrder })
            return new SelectionRefusal<BuildRefusal>(BuildRefusal.NoLoadOrder, NoLoadOrderException.DefaultMessage);
        if (_source.WhyGitCannotRun() is { } gitMissing)
            return new SelectionRefusal<BuildRefusal>(BuildRefusal.GitUnavailable, gitMissing.Reason);

        // Every step but a decompile writes the folder handed, which no plugin of the load order is in.
        using var writing = _held.Writing(mods.Where(mod => mod.Step is BuildStep.Decompile).SelectMany(mod => ModInit.ProvidedBy(loadOrder, mod.Name).Select(plugin => plugin.Key)));
        var (built, written) = await WrittenFiles.Of(() => ModByMod.OverAsync(
            mods, mod => mod.Name, progress => _notifications.Publish(new BuildProgressNotification(progress)),
            (mod, _) => _build.BuildAsync(writing, mod, instance), CancellationToken.None));
        // source.md, Build, stories 18 and 23.
        var unread = await writing.HeldOrWhyNot([.. built.Landed.Select(mod => HeldWrites.ReadBackOf([], mod.Outcome.Decompiled))], cancel);
        var stopped = built with { Landed = [.. built.Landed.Zip(unread, (landed, why) => landed with { Outcome = StoppedIfUnread(landed.Outcome, why) })] };
        return stopped.ToResult(
            landed => ModBuiltOf(landed.Item, landed.Outcome),
            refused => new BuildRefused(refused.Item, refused.Refusal, refused.Message),
            (applied, refused) => new BuildResult(applied, refused, written));
    }

    /// <summary>Null once the record index holds the plugin source <paramref name="sourceFolder"/> holds now, as <paramref name="mod"/>'s,
    /// and the plugins the load order sources from it, whose source may be gone; otherwise why not. A command step's program writes
    /// plugin source no one hands (source.md, Build, stories 18 and 23; ADR-0029).</summary>
    public Task<string?> ReadBackSourceAsync(string mod, string sourceFolder, CancellationToken cancel = default)
    {
        if (!_source.PluginsWithPluginSourceIn(sourceFolder).Holds(out var listed, out var unlisted)) return Task.FromResult<string?>(unlisted.Reason);
        var sourced = _loadOrder.Held is { Snapshot: var loadOrder } ? HandedPlugins.SourcedFrom(loadOrder, sourceFolder) : [];
        return _held.WhyNotHeld(HeldWrites.ReadBackOf([], [.. listed.Select(plugin => new PluginAddress(plugin, mod)), .. sourced]), cancel);
    }

    private static ModBuildOutcome StoppedIfUnread(ModBuildOutcome built, string? unread) =>
        unread is null || built.Failure is not null ? built : built with { Failure = $"The build stopped at its decompile: {unread}" };

    private static ModBuilt ModBuiltOf(string mod, ModBuildOutcome built) => new(
        mod,
        [.. built.Compiled.Select(compiled => new CompiledPlugin(compiled.Item.Name, compiled.Item.Origin, compiled.Outcome))],
        [.. built.Refused.Select(refused => new CompileRefused(refused.Item, refused.Refusal, refused.Message))],
        [.. built.ArchivesRefused.Select(refused => new ArchiveRefused(refused.Item, refused.Refusal, refused.Message))],
        built.Failure, built.Uncommitted, built.Unpushed, built.Made, built.Replaced, built.Ignored);
}
