using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.RecordIndex.Queries;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class TwoNpcsAndBuiltPlugins(TwoNpcsAndBuiltPlugins.TwoNpcs shared) : IDisposable
{
    protected const string PluginName = "TestPlugin.esp";
    private protected static readonly PluginAddress PluginKey = new(PluginName, "TestMod");

    private protected static PluginFixtureBuilder TwoNpcsPlugin() => new PluginFixtureBuilder("record-query").WithPlugin(PluginName, mod =>
    {
        var npc01 = mod.Npcs.AddNew("TestNPC01");
        const Npc.AggressionType nonDefaultSoTheColumnIsNotSkippedAsAbsent = Npc.AggressionType.Aggressive;
        npc01.Aggression = nonDefaultSoTheColumnIsNotSkippedAsAbsent;
        mod.Npcs.AddNew("TestNPC02");
    }, origin: PluginKey.Origin);

    public sealed class TwoNpcs : IDisposable
    {
        private readonly ScatteredFixtureData _fixture = TwoNpcsPlugin().BuildScattered();

        internal OpenedIndex Index { get; }

        public TwoNpcs() => Index = Indexes.Reconciled(_fixture);

        public void Dispose()
        {
            Index.Dispose();
            _fixture.Dispose();
        }
    }

    private protected readonly IQueries _svc = shared.Index.Queries;
    private protected readonly List<IDisposable> _built = [];

    public void Dispose()
    {
        foreach (var built in Enumerable.Reverse(_built)) built.Dispose();
    }

    private protected ScatteredFixtureData Built(PluginFixtureBuilder builder)
    {
        var fixture = builder.BuildScattered();
        _built.Add(fixture);
        return fixture;
    }

    private protected OpenedIndex Reconciled(ScatteredFixtureData fixture, IPluginAdapter? adapter = null)
    {
        var index = Indexes.Reconciled(fixture, adapter: adapter);
        _built.Add(index);
        return index;
    }

    private protected OpenedIndex Reconciled(PluginFixtureBuilder builder) => Reconciled(Built(builder));
}

[CollectionDefinition(Name)]
public sealed class TwoNpcsCollection : ICollectionFixture<TwoNpcsAndBuiltPlugins.TwoNpcs>
{
    public const string Name = "TwoNpcsAndBuiltPlugins collection";
}
