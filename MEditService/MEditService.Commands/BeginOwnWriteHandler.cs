using MEditService.Commands.Edits;

namespace MEditService.Commands;

/// <summary>A write Modbench is about to make to plugin source, told as a language client tells its server of files it will
/// delete (ADR-0029).</summary>
public sealed class BeginOwnWriteHandler
{
    private readonly ToldWrites _writes;

    // Internal so only CommandHandlers.AddCommandHandlers builds one, like every other handler.
    internal BeginOwnWriteHandler(ToldWrites writes) => _writes = writes;

    public void Begin(Guid id, IReadOnlyList<string> paths) => _writes.Begin(id, paths);
}
