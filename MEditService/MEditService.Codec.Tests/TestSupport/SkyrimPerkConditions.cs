using MEditService.Codec.Serialization;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using SkyrimRecords = Mutagen.Bethesda.Skyrim;

namespace MEditService.Codec.Tests.TestSupport;

/// <summary>A Skyrim perk whose conditions hold an actor value, a form parameter held as a link to an NPC, and one held as an alias index.</summary>
internal static class SkyrimPerkConditions
{
    private static readonly SkyrimRecords.SkyrimMod SkyrimMod = new(ModKey.FromFileName("SkyrimEdit.esp"), SkyrimRecords.SkyrimRelease.SkyrimSE);

    internal static readonly SkyrimRecords.Npc SkyrimNpc = SkyrimMod.Npcs.AddNew("Guy");

    internal static string SkyrimPerkText()
    {
        var perk = new SkyrimRecords.Perk(new FormKey(SkyrimMod.ModKey, 0x900), SkyrimRecords.SkyrimRelease.SkyrimSE) { EditorID = "Perk" };
        perk.Conditions.Add(new SkyrimRecords.ConditionFloat
        {
            Data = new SkyrimRecords.GetActorValueConditionData
            {
                ActorValue = SkyrimRecords.ActorValue.Health,
            },
        });
        var toLink = new SkyrimRecords.GetDistanceConditionData();
        toLink.Target.Link.SetTo(SkyrimNpc.FormKey);
        perk.Conditions.Add(new SkyrimRecords.ConditionFloat { Data = toLink });
        var toAlias = new SkyrimRecords.GetDistanceConditionData { UseAliases = true };
        toAlias.Target.Index = 3;
        perk.Conditions.Add(new SkyrimRecords.ConditionFloat { Data = toAlias });
        return RecordTextCodec.SerializeToText(perk, GameRelease.SkyrimSE);
    }
}
