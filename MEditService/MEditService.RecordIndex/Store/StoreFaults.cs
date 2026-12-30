using DuckDB.NET.Data;
using DuckDB.NET.Native;

namespace MEditService.RecordIndex.Store;

internal static class StoreFaults
{
    public static T Translating<T>(Func<T> act)
    {
        try
        {
            return act();
        }
        catch (DuckDBException ex)
        {
            throw Of(ex);
        }
    }

    public static void Translating(Action act) => Translating(() =>
    {
        act();
        return true;
    });

    /// <summary>Whether <paramref name="ex"/> invalidated the database, or met one already invalidated. DuckDB prepares no
    /// statement on one, and DuckDB.NET gives a failure to prepare no error type, only DuckDB's message.</summary>
    public static bool IsFatal(DuckDBException ex) =>
        ex.ErrorType == DuckDBErrorType.Fatal || ex.Message.StartsWith("FATAL Error", StringComparison.Ordinal);

    private static IndexFaultException Of(DuckDBException ex) => new(ex.Message)
    {
        Fault = ex.ErrorType switch
        {
            _ when IsFatal(ex) => IndexFault.Invalidated,
            DuckDBErrorType.OutOfMemory => IndexFault.OutOfMemory,
            DuckDBErrorType.Conversion or DuckDBErrorType.OutOfRange or DuckDBErrorType.InvalidInput => IndexFault.RowValue,
            _ => IndexFault.Refused,
        },
    };
}
