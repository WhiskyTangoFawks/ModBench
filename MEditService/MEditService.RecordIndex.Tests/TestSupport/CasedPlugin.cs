using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class CasedPlugin : IDisposable
{
    private protected readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("plugin-address-comparison")
        .WithPlugin("Cased.esp", mod => mod.Npcs.AddNew("FromCased").Race.SetTo(mod.Races.AddNew("CasedRace")), origin: "CasedMod")
        .BuildScattered();

    private protected readonly OpenedIndex _index;

    protected CasedPlugin() => _index = Indexes.Reconciled(_fixture);

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    private protected static readonly PluginAddress OtherCase = new("CASED.ESP", "casedmod");

    private protected string UnderAnotherCase(string editorId) =>
        _index.ListedIn(_fixture.Plugins.Single().Key)
            .Single(row => row.EditorId == editorId).FormKey.ToUpperInvariant();
}
