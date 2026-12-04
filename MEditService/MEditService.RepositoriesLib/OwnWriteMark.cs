namespace MEditService.RepositoriesLib;

/// <summary>An own write the record index reads as in flight (ADR-0029). Every write to a plugin file or plugin source takes
/// one, so none reaches the disk unmarked.</summary>
public abstract class OwnWriteMark
{
    protected OwnWriteMark()
    {
    }
}
