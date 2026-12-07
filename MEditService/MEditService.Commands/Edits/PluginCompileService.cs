using MEditService.Codec.Schema;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.SourceAdapter;
using Microsoft.Extensions.Logging;

namespace MEditService.Commands.Edits;

/// <summary>ADR-0007's compile, for one plugin.</summary>
internal sealed class PluginCompileService(
    LoadOrderHolder loadOrderHolder,
    SchemaReflector schemaReflector,
    IPluginAdapter adapter,
    ISourceAdapter source,
    ILogger<PluginCompileService> logger)
{
    private readonly TreeCompile _compile = new(schemaReflector, adapter, logger);

    public async Task<PluginCompileOutcome> CompileAsync(OwnWriteMark mark, PluginAddress plugin) =>
        loadOrderHolder.Current.Plugin(plugin) is { } registered
            ? await CompileAsync(mark, registered)
            : PluginCompileOutcome.Refused(CompileRefusal.PluginNotInLoadOrder, $"{plugin.Name} is not in the load order.");

    /// <summary>The plugin compiled to its path, which the load order need not hold yet, as a fresh clone's build's does
    /// not (source.md, Build, story 7). A strings file <paramref name="leavesUnwritten"/> names is left.</summary>
    public async Task<PluginCompileOutcome> CompileAsync(OwnWriteMark mark, RegisteredPlugin registered, Func<string, bool>? leavesUnwritten = null)
    {
        var plugin = registered.Key;
        var loadOrder = loadOrderHolder.Current;
        if (registered.Provider is not PluginProvider.FromMod mod || !source.IsSourceMod(registered))
            return PluginCompileOutcome.Refused(CompileRefusal.PluginNotCompiledPlugin, $"{plugin.Name} has no plugin source, so it cannot be compiled.");
        if (!source.HasPluginSource(registered))
        {
            return PluginCompileOutcome.Refused(
                CompileRefusal.NoSource, $"{plugin.Name} has no plugin source, so it cannot be compiled. Decompile it to make its plugin source.");
        }
        if (source.WhySourceDoesNotRead(registered) is { } why) return Unreadable(plugin, why.Reason);

        // One repository for the whole pass.
        var repository = source.OverFolder(mod, loadOrder.GameRelease);
        if (!repository.TreeOf(plugin).Holds(out var tree, out var unread)) return Unreadable(plugin, unread.Reason);

        // A document the read could not open is content this compile does not have, and compiling the
        // rest would write a binary missing that record with nothing left to notice it
        // (ADR-0019).
        if (tree.Unreadable is { } unreadable)
        {
            return PluginCompileOutcome.Refused(
                CompileRefusal.SourceFileHeld,
                $"{plugin.Name} could not be read from its source: {unreadable} could not be opened. " +
                "Another program may be holding it; close it and compile again.");
        }

        if (WhyTheRecordIndexStops(repository, plugin) is { } stopped) return Unreadable(plugin, stopped.Reason);

        return await _compile.CompileAsync(registered, tree, loadOrder, save =>
            save.Commit(mark, leavesUnwritten ?? (_ => false)) is { } why ? TreeCompile.WriteFailed(plugin, why) : null);
    }

    // Projector.Ingest's read of the tree: what stops it shows the plugin source as unreadable, so compile refuses as that
    // whatever the codec would say of it.
    private static SourceFailure? WhyTheRecordIndexStops(ISourceRepository repository, PluginAddress plugin)
    {
        var readToTheEnd = repository.ReadDocuments(plugin, documents => documents.Records.Prepend(documents.Header).Count());
        if (!readToTheEnd.Holds(out _, out var stopped)) return stopped;
        return repository.ChangedSinceLastCommit(plugin).Holds(out _, out stopped) ? null : stopped;
    }

    // source.md, Build, story 9: the way out is fixing what does not read, never decompile, which would replace every
    // working-tree change in the plugin source to repair one file.
    private static PluginCompileOutcome Unreadable(PluginAddress plugin, string why) =>
        PluginCompileOutcome.Refused(
            CompileRefusal.PluginSourceUnreadable, $"{plugin.Name}'s plugin source is unreadable, so it cannot be compiled: {why}");
}
