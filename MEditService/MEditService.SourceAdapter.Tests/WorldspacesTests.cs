using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;

namespace MEditService.SourceAdapter.Tests;

public sealed class CellsOfAWorldspaceTests : SourceModOfAWorldspace
{
    private const string InteriorCell = "000802:Vendor.esp";

    private static SourceDocument ACellAt(string grid, string formKey = ExteriorCell) =>
        new(formKey, "cell", EditorId: null, Body(formKey, grid));

    [Fact]
    public void TheCellAtAGridACellHolds_IsThatCellsDocument()
    {
        InTheTree(Worldspace, "wrld");
        var cell = ACellAt("9, -9");
        Repository.PutInWorldspace(Plugin, cell, Worldspace);

        Assert.Equal(cell.Body, Repository.GetCellAt(Plugin, Worldspace, 9, -9).Value()?.Body);
    }

    [Fact]
    public void AGridNoCellHolds_HasNoCell()
    {
        InTheTree(Worldspace, "wrld");
        Repository.PutInWorldspace(Plugin, ACellAt("9, -9"), Worldspace);

        Assert.Null(Repository.GetCellAt(Plugin, Worldspace, 10, -9).Value());
    }

    private static string WorldspaceDocument =>
        PluginSourceRoot.ContainerDocument(Path.Combine("plugin-source", PluginName, "Worldspaces", "000800_Vendor.esp"));

    private static string CellDocumentAtNineMinusNine =>
        PluginSourceRoot.ContainerDocument(Path.Combine(
            "plugin-source", PluginName, "Worldspaces", "000800_Vendor.esp", "0, -1", "1, -2", "000801_Vendor.esp"));

    [Theory]
    [InlineData("{")]
    public void TheCellAtAGridWhoseCellDocumentIsNoRecordDocument_IsRefusedNamingThatFile(string text)
    {
        InTheTree(Worldspace, "wrld");
        Repository.PutInWorldspace(Plugin, ACellAt("9, -9"), Worldspace);
        File.WriteAllText(Path.Combine(_modFolder, CellDocumentAtNineMinusNine), text);

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.GetCellAt(Plugin, Worldspace, 9, -9).Stopped());

        Assert.Equal(CellDocumentAtNineMinusNine, refused.File?.SourceRelativePath);
    }

    [Fact]
    public void TheWorldspaceOfAnExteriorCellWhoseWorldspaceDeclaresNoFormKey_IsRefusedNamingTheWorldspacesFile()
    {
        InTheTree(Worldspace, "wrld");
        var cell = ACellAt("9, -9");
        Repository.PutInWorldspace(Plugin, cell, Worldspace);
        File.WriteAllText(Path.Combine(_modFolder, WorldspaceDocument), "{}");

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.WorldspaceOf(Plugin, cell.Identity).Stopped());

        Assert.Equal(WorldspaceDocument, refused.File?.SourceRelativePath);
    }

    [Fact]
    public void TheWorldspaceOfAnExteriorCell_IsTheOneItSitsIn()
    {
        InTheTree(Worldspace, "wrld");
        var cell = ACellAt("9, -9");
        Repository.PutInWorldspace(Plugin, cell, Worldspace);

        Assert.Equal(Worldspace, Repository.WorldspaceOf(Plugin, cell.Identity).Value());
    }

    [Fact]
    public void AnInteriorCell_HasNoWorldspace()
    {
        var cell = InTheTree(InteriorCell, "cell");

        Assert.Null(Repository.WorldspaceOf(Plugin, cell.Identity).Value());
    }

    [Fact]
    public void TheWorldspaceOfACellTheTreeFilesUnderNeitherAGroupNorAWorldspace_IsRefusedWithTheReadersWords()
    {
        var cell = InTheTree(InteriorCell, "cell");
        var cells = Path.Combine(_modFolder, "plugin-source", PluginName, "Cells");
        Directory.Move(Path.Combine(cells, "0", "5", "000802_Vendor.esp"), Path.Combine(cells, "000802_Vendor.esp"));

        var refused = Assert.IsType<SourceFailure.Unreadable>(Repository.WorldspaceOf(Plugin, cell.Identity).Stopped());

        Assert.Contains(InteriorCell, refused.Reason, StringComparison.Ordinal);
    }
}
