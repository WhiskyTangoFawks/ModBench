using MEditService.LoadOrder;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>A plugin holding a keyword at its own object ID 000, and another plugin linking it. Master.esm is each one's
/// first master, so the keyword's FormID starts 01 and is not the null one.</summary>
public sealed class RecordAtObjectIdZeroFixture : TestInstance, ICompiledPlugins
{
    public const string AtZero = "000000:Zero.esp";

    public PluginAddress Zero { get; }
    public PluginAddress Other { get; }

    public RecordAtObjectIdZeroFixture()
    {
        var master = new Fallout4Mod(ModKey.FromFileName("Master.esm"), Fallout4Release.Fallout4);
        var race = master.Races.AddNew("MasterRace");
        Add(master, PluginOrigin.DataDirectory, compiledPlugin: false);

        var zero = new Fallout4Mod(ModKey.FromFileName("Zero.esp"), Fallout4Release.Fallout4) { IsSmallMaster = true };
        zero.ModHeader.MasterReferences.Add(new MasterReference { Master = master.ModKey });
        var atZero = new Keyword(new FormKey(zero.ModKey, 0), Fallout4Release.Fallout4) { EditorID = "AtZero" };
        zero.Keywords.Add(atZero);
        var npc = zero.Npcs.AddNew("ZeroNpc");
        npc.Race.SetTo(race);
        npc.Keywords = [atZero.ToLink<IKeywordGetter>()];
        Zero = Add(zero, "ZeroMod");

        var other = new Fallout4Mod(ModKey.FromFileName("Other.esp"), Fallout4Release.Fallout4);
        other.ModHeader.MasterReferences.AddRange([new MasterReference { Master = master.ModKey }, new MasterReference { Master = zero.ModKey }]);
        var otherNpc = other.Npcs.AddNew("OtherNpc");
        otherNpc.Race.SetTo(race);
        otherNpc.Keywords = [atZero.ToLink<IKeywordGetter>()];
        Other = Add(other, "OtherMod");
    }
}
