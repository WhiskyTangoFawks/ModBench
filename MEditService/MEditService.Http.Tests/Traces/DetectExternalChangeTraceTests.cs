using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.Http.Tests.Traces;

public sealed class DetectExternalChangeTraceTests : HostedTests
{
    private const string Plugin = "Watched.esp";
    private const string Origin = "WatchedMod";
    private const string Npc = "WatchedNpc";

    private static ScatteredFixtureData OneMod() =>
        new PluginFixtureBuilder("trace-detect-external-change")
            .WithPlugin(Plugin, mod => mod.Npcs.AddNew(Npc).HeightMax = 0.5f, origin: Origin)
            .BuildScattered();

    [Fact]
    public async Task APluginAnotherToolRewrote_IsNamedOnTheStream_AndReadAnew_WhenTheChangeNamesItsFile()
    {
        var fx = Owned(OneMod());
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        await Client.NextCheck(fx);
        var formKey = await Client.FirstFormKey(Plugin, Origin);
        using var stream = await Client.NotificationStream();
        var path = fx.Plugins.Single(p => p.Origin == Origin).Path;

        OtherTool.WritesThePlugin(path, mod => mod.Npcs.AddNew(Npc).HeightMax = 0.9f);
        await Client.SignalChange(path);

        await stream.EventsUntil("plugin-changed", NamesThePlugin);
        await Waits.ReachedAsync(async () => Math.Abs(await HeightMaxOf(formKey) - 0.9) < 0.001, "the plugin read anew");
    }

    private async Task<double> HeightMaxOf(string formKey) =>
        (await Client.Record(formKey)).GetProperty("fields").EnumerateArray()
            .Single(f => f.GetProperty("metadata").GetProperty("name").GetString() == "HeightMax")
            .GetProperty("value").GetDouble();

    private static bool NamesThePlugin(JsonElement change) =>
        change.GetProperty("plugin").GetString() == Plugin && change.GetProperty("origin").GetString() == Origin;
}
