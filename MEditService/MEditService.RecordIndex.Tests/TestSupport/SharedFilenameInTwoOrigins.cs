using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class SharedFilenameInTwoOrigins
{
    private protected readonly LoadOrderHolder _holder = new();

    private protected OpenedIndex WithWinner(OpenedIndex index, ScatteredFixtureData fixture, PluginAddress winner) =>
        index.WithWinner(_holder, fixture.DataFolder, fixture.Plugins, winner.Origin);

    private protected static readonly PluginAddress ModA = new("Shared.esp", "ModA");
    private protected static readonly PluginAddress ModB = new("Shared.esp", "ModB");

    private protected static ScatteredFixtureData SharedFilenameFixtureWhereDeterministicFormIdAssignmentGivesBothModsTheSameNpcFormKey(string prefix, out FormKey npcKey, bool modBEnabled = true, int modBLine = 1)
    {
        FormKey key = default;
        var fixture = new PluginFixtureBuilder(prefix)
            .WithPlugin("Shared.esp", mod => mod.Npcs.AddNew("FromModB"), origin: "ModB", enabled: modBEnabled)
            .WithPlugin("Shared.esp", mod => key = mod.Npcs.AddNew("FromModA").FormKey, origin: "ModA")
            .BuildScattered();
        npcKey = key;
        fixture.Plugins = [.. fixture.Plugins.Select(p => p.Origin == "ModB" ? p with { Line = modBLine } : p)];
        return fixture;
    }
}
