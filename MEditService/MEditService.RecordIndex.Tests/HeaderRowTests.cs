using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.RecordIndex.Tests;

public sealed class HeaderRowMastersTests : IDisposable
{
    private const string Source = "Masters.esp";
    private const string ZetaThenAlpha = """[{"Master":"Zeta.esm","FileSize":0},{"Master":"Alpha.esm","FileSize":0}]""";
    private const string AlphaThenZeta = """[{"Master":"Alpha.esm","FileSize":0},{"Master":"Zeta.esm","FileSize":0}]""";

    private static readonly PluginAddress Zeta = new("Zeta.esm", "ZetaMod");
    private static readonly PluginAddress Alpha = new("Alpha.esm", "AlphaMod");

    private readonly ScatteredFixtureData _fixture = new PluginFixtureBuilder("header-row-masters")
        .WithPlugin(Zeta.Name, mod => mod.Npcs.AddNew("ZetaNpc"), origin: Zeta.Origin)
        .WithPlugin(Alpha.Name, mod => mod.Npcs.AddNew("AlphaNpc"), origin: Alpha.Origin)
        .WithPlugin(Source, (mod, masters) =>
        {
            foreach (var master in masters) mod.Npcs.GetOrAddAsOverride(master.Npcs.Single());
        }, origin: "SourceMod")
        .BuildScattered();

    private readonly LoadOrderEntry _source;
    private readonly string _header;

    public HeaderRowMastersTests()
    {
        _source = _fixture.Plugins.Single(plugin => plugin.Name == Source);
        SourceMods.Init(_source);
        _header = _source.SourceFileOf(PluginHeader.IdentityOf(Source));
    }

    public void Dispose() => _fixture.Dispose();

    private OpenedIndex WithHeader(string modHeader)
    {
        File.WriteAllText(_header, $$"""{"ModKey":"{{Source}}","GameRelease":"Fallout4"{{modHeader}}}""");
        return Indexes.Reconciled(_fixture);
    }

    private static string HeaderRow(OpenedIndex index, IReadOnlyList<PluginAddress>? active = null) =>
        index.Queries.Selected($"SELECT body FROM records WHERE record_type = 'header' AND plugin = '{Source}'", active)
            .Single().GetProperty("body").GetString().Require();

    private static void DeleteOverride(OpenedIndex index, LoadOrderEntry plugin, string editorId) =>
        index.Delete(plugin, index.DocumentOf(index.ListedIn(plugin.Key).Single(row => row.EditorId == editorId).FormKey, plugin.Key));

    [Theory]
    [InlineData("", """{"MasterReferences":""" + ZetaThenAlpha + "}")]
    [InlineData(""","ModHeader":{"Flags":["Small"]}""", """{"Flags":["Small"],"MasterReferences":""" + ZetaThenAlpha + "}")]
    [InlineData(""","ModHeader":{"MasterReferences":[{"Master":"Stale.esm"}]}""", """{"MasterReferences":""" + ZetaThenAlpha + "}")]
    public void ASelectOfAPluginSourcesHeader_HoldsTheMastersItsRecordsRequire_InLoadOrder_BesideWhatThePluginSourceSets(string set, string modHeader)
    {
        using var index = WithHeader(set);

        Assert.Equal($$"""{"ModKey":"{{Source}}","GameRelease":"Fallout4","ModHeader":{{modHeader}}}""", HeaderRow(index));
    }

    [Theory]
    [InlineData("")]
    [InlineData(""","ModHeader":{"MasterReferences":[{"Master":"Zeta.esm"}]}""")]
    public void AMasterWhoseLastReferenceAnEditDrops_LeavesTheNextSelectsHeader(string set)
    {
        using var index = WithHeader(set);

        DeleteOverride(index, _source, "ZetaNpc");
        Assert.Contains("""{"MasterReferences":[{"Master":"Alpha.esm","FileSize":0}]}""", HeaderRow(index), StringComparison.Ordinal);

        DeleteOverride(index, _source, "AlphaNpc");
        Assert.DoesNotContain("MasterReferences", HeaderRow(index), StringComparison.Ordinal);
    }

    public static TheoryData<PluginAddress[], string> OrdersInABuild => new()
    {
        { [Alpha, Zeta], AlphaThenZeta },
        { [Alpha], AlphaThenZeta },
        { [Zeta], ZetaThenAlpha },
    };

    [Theory]
    [MemberData(nameof(OrdersInABuild))]
    public void ASelectInABuild_HoldsAHeadersMasters_InTheOrderOfTheBuildsActivePlugins(PluginAddress[] active, string masters)
    {
        using var index = WithHeader("");

        Assert.Contains(masters, HeaderRow(index, active), StringComparison.Ordinal);
    }

    [Fact]
    public void AFilter_ReadsAHeadersMastersAsASelectDoes()
    {
        using var index = WithHeader("");

        index.SetFilter("SELECT form_key FROM records WHERE record_type = 'header' AND contains(body, '\"Master\":\"Zeta.esm\"')", "filter.sql");

        Assert.Equal(Source, Assert.Single(index.Queries.GetRecords([PluginHeader.RecordType], plugin: null, search: null, limit: 10, offset: 0).Value().Items).Plugin);
    }
}

public sealed class PluginFileHeaderRowTests
{
    [Fact]
    public void ASelectOfAHeaderWithNoPluginSource_IsTheHeaderItsPluginFileHolds()
    {
        using var fixture = new PluginFixtureBuilder("header-row-plugin-file")
            .WithPlugin("Unrequired.esm")
            .WithPlugin(
                "Built.esp",
                (mod, masters) => mod.ModHeader.MasterReferences.Add(new MasterReference { Master = masters[0].ModKey }),
                writeParams: new BinaryWriteParameters { MastersListContent = MastersListContentOption.NoCheck })
            .Build();
        using var index = Indexes.Reconciled(fixture);

        var body = index.Queries.Selected("SELECT body FROM records WHERE record_type = 'header' AND plugin = 'Built.esp'").Single().GetProperty("body").GetString().Require();

        Assert.Equal(index.BodyOf("000000:Built.esp", new PluginAddress("Built.esp", PluginOrigin.DataDirectory)), body);
        Assert.Equal("""[{"Master":"Unrequired.esm","FileSize":0}]""", JsonSerializer.Serialize(JsonDocument.Parse(body).RootElement.GetProperty("ModHeader").GetProperty("MasterReferences")));
    }
}
