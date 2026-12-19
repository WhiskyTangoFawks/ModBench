using MEditService.Codec.Schema;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.TestSupport;

/// <summary>A plugin holding one interior cell flagged Deleted, and a reference the cell holds.</summary>
public static class DeletedCellPlugin
{
    /// <summary>The cell holds no field, as xEdit's Delete leaves it.</summary>
    public static byte[] Empty(string fileName) => Bytes(fileName, holdingFields: false);

    /// <summary>The cell is compressed and still holds its fields, as DLCCoast.esm holds cell 001DFB07.</summary>
    public static byte[] CompressedHoldingFields(string fileName) => Bytes(fileName, holdingFields: true);

    private static byte[] Bytes(string fileName, bool holdingFields)
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(fileName), Fallout4Release.Fallout4);
        var cell = new Cell(mod.GetNextFormKey(), Fallout4Release.Fallout4);
        cell.Persistent.Add(new PlacedObject(mod.GetNextFormKey(), Fallout4Release.Fallout4) { EditorID = "KeptReference" });
        mod.AddInteriorCells(cell);
        if (holdingFields) (cell.EditorID, cell.IsCompressed) = ("DeletedCell", true);
        else cell.MajorRecordFlagsRaw = (int)DeletedFlag.Bit;

        using var stream = new MemoryStream();
        mod.WriteToBinary(stream);
        return holdingFields ? RawPlugin.Flagged(stream.ToArray(), cell.FormKey.ID, (uint)DeletedFlag.Bit) : stream.ToArray();
    }
}
