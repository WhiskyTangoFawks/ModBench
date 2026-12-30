using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Skyrim = Mutagen.Bethesda.Skyrim;
using Starfield = Mutagen.Bethesda.Starfield;

namespace MEditService.TestSupport;

/// <summary>Records the Creation Kit never writes and Mutagen reads without loss, so none is malformed: each a
/// plugin beside the document text, free of whitespace, that shows what the record held.</summary>
public static class LosslessShapes
{
    public static readonly ModKey Plugin = ModKey.FromFileName("LosslessShapes.esm");

    private const string ActivateChoice = """
        "MutagenObjectType":"PerkEntryPointAddActivateChoice","ButtonLabel":{"TargetLanguage":"English","Value":"Call"}
        """;

    public static TheoryData<GameRelease, string, byte[], string> All => new()
    {
        { GameRelease.Fallout4, "XWPG counting 0 before two XWPN", TwoConnectionsCountedAs(0), TwoConnections },
        { GameRelease.Fallout4, "XWPG counting 1 before two XWPN", TwoConnectionsCountedAs(1), TwoConnections },
        { GameRelease.Fallout4, "an entry point missing EPF3", Fallout4PerkMissingEpf3(), ActivateChoice },
        { GameRelease.SkyrimSE, "an entry point missing EPF3", SkyrimPerkMissingEpf3(), ActivateChoice },
        { GameRelease.Starfield, "an entry point missing EPF3", StarfieldPerkMissingEpf3(), ActivateChoice },
    };

    private const string TwoConnections = """
        "PowerGridConnections":[{"NodeOne":"000901:LosslessShapes.esm"},{"NodeOne":"000902:LosslessShapes.esm"}],"Scale":2.0
        """;

    private static byte[] TwoConnectionsCountedAs(uint count)
    {
        var mod = new Fallout4Mod(Plugin, Fallout4Release.Fallout4);
        var reference = new PlacedObject(mod.GetNextFormKey(), Fallout4Release.Fallout4)
        {
            PowerGridConnections = [ConnectionTo(0x901), ConnectionTo(0x902)],
            Scale = 2,
        };
        var cell = new Cell(mod.GetNextFormKey(), Fallout4Release.Fallout4);
        cell.Persistent.Add(reference);
        mod.AddInteriorCells(cell);
        return Edited(mod, reference, subrecords => subrecords.Select(s => s.Signature == "XWPG" ? (s.Signature, RawPlugin.U32(count)) : s));
    }

    private static PowerGridConnection ConnectionTo(uint node) => new() { NodeOne = new FormKey(Plugin, node).ToLink<IPlacedSimpleGetter>() };

    private static byte[] Fallout4PerkMissingEpf3()
    {
        var mod = new Fallout4Mod(Plugin, Fallout4Release.Fallout4);
        var perk = mod.Perks.AddNew();
        perk.Effects.Add(new PerkEntryPointAddActivateChoice { ButtonLabel = "Call", Flags = 0 });
        return MissingEpf3(mod, perk);
    }

    private static byte[] SkyrimPerkMissingEpf3()
    {
        var mod = new Skyrim.SkyrimMod(Plugin, Skyrim.SkyrimRelease.SkyrimSE);
        var perk = mod.Perks.AddNew();
        perk.Effects.Add(new Skyrim.PerkEntryPointAddActivateChoice { ButtonLabel = "Call", Flags = new() });
        return MissingEpf3(mod, perk);
    }

    private static byte[] StarfieldPerkMissingEpf3()
    {
        var mod = new Starfield.StarfieldMod(Plugin, Starfield.StarfieldRelease.Starfield);
        var perk = mod.Perks.AddNew();
        perk.Ranks.Add(new Starfield.PerkRank { Effects = { new Starfield.PerkEntryPointAddActivateChoice { ButtonLabel = "Call", Flags = 0 } } });
        return MissingEpf3(mod, perk);
    }

    private static byte[] MissingEpf3(IMod mod, IMajorRecordGetter perk) =>
        Edited(mod, perk, subrecords => subrecords.Where(s => s.Signature != "EPF3"));

    private static byte[] Edited(
        IMod mod, IMajorRecordGetter record, Func<List<(string Signature, byte[] Payload)>, IEnumerable<(string Signature, byte[] Payload)>> edit)
    {
        using var stream = new MemoryStream();
        mod.WriteToBinary(stream);
        return RawPlugin.EditRecord(stream.ToArray(), record.FormKey.ID, edit);
    }
}
