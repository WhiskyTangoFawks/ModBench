using MEditService.Commands.Edits;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;

namespace MEditService.Commands;

/// <summary>Move last written, the second write of renaming a plugin: what Modbench last wrote for it takes the new
/// name, once VS Code has applied and saved the source rename.</summary>
public sealed class MoveLastWrittenHandler
{
    private readonly LoadOrderHolder _loadOrder;
    private readonly ISourceAdapter _source;
    private readonly HeldWrites _held;

    // Internal so only CommandHandlers.AddCommandHandlers builds one, like every other handler.
    internal MoveLastWrittenHandler(LoadOrderHolder loadOrder, ISourceAdapter source, HeldWrites held) =>
        (_loadOrder, _source, _held) = (loadOrder, source, held);

    /// <summary>What Modbench last wrote for the plugin, filed under <paramref name="treeName"/>, becomes
    /// <paramref name="newName"/>'s; a plugin outside a source mod has none. A refusal leaves it where it was.</summary>
    public MoveLastWrittenResult MoveLastWritten(PluginAddress plugin, string treeName, string newName)
    {
        var (result, written) = WrittenFiles.Of(() => Moved(plugin, treeName, newName));
        return result with { Written = written };
    }

    private MoveLastWrittenResult Moved(PluginAddress plugin, string treeName, string newName)
    {
        if (_loadOrder.Held is not { Snapshot: var loadOrder })
            return new MoveLastWrittenResult(RenameSourceRefusal.NoLoadOrder, NoLoadOrderException.DefaultMessage);

        if (!string.Equals(treeName, plugin.Name, StringComparison.OrdinalIgnoreCase))
        {
            return new MoveLastWrittenResult(
                RenameSourceRefusal.TreeNameNotThePlugins, $"'{treeName}' is not a spelling of {plugin.Name}, so no ref was moved.");
        }

        if (!RenameSourceTarget.Of(_source, loadOrder, plugin, newName, out var target, out var refused))
            return new MoveLastWrittenResult(refused.Value.Refusal, refused.Value.Message);
        if (target.Mod.SourceFolder is not { } sourceFolder || !_source.IsSourceMod(target.Plugin)) return new MoveLastWrittenResult();

        // The refs sit in the repository's git directory, a path that names no plugin of the folder.
        using var writing = _held.Writing(HandedPlugins.SourcedFrom(loadOrder, sourceFolder));
        return _source.OverFolder(target.Mod, loadOrder.GameRelease).MoveLastWrittenTo(writing, treeName, newName) switch
        {
            null => new MoveLastWrittenResult(),
            SourceFailure.GitUnavailable unavailable => new MoveLastWrittenResult(RenameSourceRefusal.GitUnavailable, unavailable.Reason),
            { } failure => new MoveLastWrittenResult(
                RenameSourceRefusal.WriteFailed, $"Could not move what Modbench last wrote for {plugin.Name}: {failure.Reason}"),
        };
    }
}
