using DuckDB.NET.Data;

namespace MEditService.RecordIndex.Store;

// A transaction a read's own write overtook is disposed uncommitted, which rolls it back (ADR-0029).
internal sealed class StoreTransaction(DuckDBTransaction transaction, Func<bool>? overtaken) : IDisposable
{
    public void Commit()
    {
        if (overtaken?.Invoke() != true) StoreFaults.Translating(transaction.Commit);
    }

    public void Dispose() => StoreFaults.Translating(transaction.Dispose);
}
