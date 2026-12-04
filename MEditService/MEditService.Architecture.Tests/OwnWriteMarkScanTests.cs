using System.Reflection;
using MEditService.RepositoriesLib;

namespace MEditService.Architecture.Tests;

public sealed class OwnWriteMarkScanTests
{
    // A write is marked only by the record index's own write (ADR-0029), so no box makes a mark of its own.
    [Fact]
    public void TheOnlyMarkTheServiceMakes_IsTheRecordIndexsOwnWrite()
    {
        var marks = ServiceProjects.Production(ServiceProjects.SolutionDirectory())
            .SelectMany(project => Assembly.Load(project).GetTypes())
            .Where(type => type.IsSubclassOf(typeof(OwnWriteMark)))
            .Select(type => type.FullName);

        Assert.Equal(["MEditService.Commands.Edits.HeldWrites+OwnWrite"], marks);
    }
}
