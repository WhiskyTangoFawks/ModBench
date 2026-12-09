using MEditService.LoadOrder;
using MEditService.Ports;
using MEditService.RecordIndex.Queries;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class GatedUnofficialPatch : IDisposable
{
    private protected readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("gated-unofficial-patch")
        .WithPlugin("UFO4P.esp", mod => mod.Npcs.AddNew("NpcBeforeRebuild"), origin: "Unofficial Patch")
        .BuildScattered();

    private protected readonly LoadOrderHolder _holder = new();
    private protected readonly GatedPluginAdapter _opens = new();
    private protected readonly OpenedIndex _index;

    protected GatedUnofficialPatch() => _index = Indexes.Open(_holder, _opens);

    public void Dispose()
    {
        _index.Dispose();
        _opens.Dispose();
        _fixture.Dispose();
    }

    private protected PluginAddress Key => _fixture.Plugins.Single().Key;

    private protected void Reconcile(string? instanceRoot) =>
        _index.Reconcile(_holder, _fixture.DataFolder, _fixture.Plugins, GameRelease.Fallout4, instanceRoot);

    private protected Task NamedChange() => _index.Queries.Hold([new HandedPlugin(Key, null, [], OfSource: false)], CancellationToken.None);

    private protected void ReadyWithNoMessage() =>
        Waits.Reached(() => _index.Status is { State: LoadOrderState.Ready, Message: null }, "a ready status with no message");

    protected const string MatchesNpcA = "SELECT form_key FROM npc_ WHERE editor_id = 'NpcA'";

    protected const string SlowlyMatchesNpcA = MatchesNpcA + " UNION ALL SELECT NULL FROM range(1) WHERE (SELECT sum(range % 7) FROM range(70000000)) < 0";

    private protected static PluginFixtureData NpcAAndNpcOtherInAespAndNpcBInBespFixture(string name) => new PluginFixtureBuilder(name)
        .WithPlugin("A.esp", mod => { mod.Npcs.AddNew("NpcA"); mod.Npcs.AddNew("NpcOther"); })
        .WithPlugin("B.esp", mod => mod.Npcs.AddNew("NpcB"))
        .Build();
}
