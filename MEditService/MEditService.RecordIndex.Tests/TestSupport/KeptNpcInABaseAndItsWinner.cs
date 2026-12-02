using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class KeptNpcInABaseAndItsWinner : IDisposable
{
    private protected readonly ScatteredFixtureData _fixture;
    private protected readonly LoadOrderEntry _base;
    private protected readonly PluginAddress _baseKey;
    private protected readonly PluginAddress _winnerKey;
    private protected readonly string _keptNpc;
    private protected readonly string _soleSourcedNpcWhoseOneEntryIsItsOwnWinner;

    protected KeptNpcInABaseAndItsWinner()
    {
        FormKey keptFk = default, droppedFk = default;
        _fixture = new PluginFixtureBuilder("recordref-identity")
            .WithPlugin("Base.esm", mod =>
            {
                keptFk = mod.Npcs.AddNew("KeepMe").FormKey;
                droppedFk = mod.Npcs.AddNew("DropMe").FormKey;
            }, origin: "BaseMod")
            .WithPlugin("Winner.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("Base.esm") });
                var basePlugin = built.Single(m => m.ModKey.FileName == "Base.esm");
                mod.Npcs.Set(basePlugin.Npcs.First(n => n.FormKey == keptFk).DeepCopy());
            }, origin: "WinnerMod")
            .BuildScattered()
            .CompiledPlugin();
        _base = _fixture.Plugins.Single(p => p.Name == "Base.esm");
        _baseKey = _base.Key;
        _winnerKey = _fixture.Plugins.Single(p => p.Name == "Winner.esp").Key;
        _keptNpc = keptFk.ToString();
        _soleSourcedNpcWhoseOneEntryIsItsOwnWinner = droppedFk.ToString();
    }

    public void Dispose() => _fixture.Dispose();
}
