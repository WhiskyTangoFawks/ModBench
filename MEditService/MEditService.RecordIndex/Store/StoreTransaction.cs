using DuckDB.NET.Data;

namespace MEditService.RecordIndex.Store;

internal sealed class StoreTransaction(DuckDBTransaction transaction, Func<bool>? overtaken) : IDisposable
{
    public void Commit()
    {
        if (overtaken?.Invoke() == true) throw new OwnWriteOvertookException();
        StoreFaults.Translating(transaction.Commit);
    }

    public void Dispose() => StoreFaults.Translating(transaction.Dispose);
}

/// <summary>A read of a plugin's disk stopped before it committed what it read after an own write began (ADR-0029). Not a
/// failure of the plugin: it is read again once the write is on disk.</summary>
internal sealed class OwnWriteOvertookException : InvalidOperationException
{
    // RCS1194: the three standard constructors are required under TreatWarningsAsErrors.
    public OwnWriteOvertookException() : base("An own write began on the plugin during its read.")
    {
    }

    public OwnWriteOvertookException(string message) : base(message)
    {
    }

    public OwnWriteOvertookException(string message, Exception innerException) : base(message, innerException)
    {
    }
}
