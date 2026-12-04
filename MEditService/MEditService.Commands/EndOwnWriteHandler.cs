using MEditService.Commands.Edits;

namespace MEditService.Commands;

/// <summary>The write a begin named is on disk, landed whole or not: answers once the record index holds it, and false when
/// no write the identity names is begun.</summary>
public sealed class EndOwnWriteHandler
{
    private readonly ToldWrites _writes;

    // Internal so only CommandHandlers.AddCommandHandlers builds one, like every other handler.
    internal EndOwnWriteHandler(ToldWrites writes) => _writes = writes;

    public Task<bool> End(Guid id, CancellationToken cancel) => _writes.End(id, cancel);
}
