using MEditService.Commands.Edits;
using MEditService.RepositoriesLib;

namespace MEditService.Commands;

/// <summary>The write a begin named is on disk, landed whole or not: answers once the record index holds it, and refuses
/// when no write is open under the identity.</summary>
public sealed class EndOwnWriteHandler
{
    private readonly ToldWrites _writes;

    // Internal so only CommandHandlers.AddCommandHandlers builds one, like every other handler.
    internal EndOwnWriteHandler(ToldWrites writes) => _writes = writes;

    public Task<Answer<Guid, OwnWriteRefused>> End(Guid id, CancellationToken cancel) => _writes.End(id, cancel);
}
