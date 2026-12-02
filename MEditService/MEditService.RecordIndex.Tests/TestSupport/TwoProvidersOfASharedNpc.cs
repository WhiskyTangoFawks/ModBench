using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class TwoProvidersOfASharedNpc
{
    private protected static ScatteredFixtureData TwoProvidersOfSharedNpcDefinedInAEsmAndOverriddenInBEsp(string prefix) =>
        new PluginFixtureBuilder(prefix)
            .WithPlugin("A.esm", mod => mod.Npcs.AddNew("SharedNPC"))
            .WithPlugin("B.esp", (mod, built) =>
            {
                mod.ModHeader.MasterReferences.Add(new MasterReference { Master = ModKey.FromFileName("A.esm") });
                mod.Npcs.Set(built[0].Npcs.First().DeepCopy());
            })
            .BuildScattered();

    private protected static void Reconcile(OpenedIndex indexer, LoadOrderHolder holder, ScatteredFixtureData fx, IReadOnlyList<LoadOrderEntry>? plugins = null) =>
        indexer.Reconcile(holder, fx.DataFolder, plugins ?? fx.Plugins, GameRelease.Fallout4, fx.InstanceRoot);
}
