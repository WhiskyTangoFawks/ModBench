using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class DiagnosedContainers : IDisposable
{
    private const string Plugin = "Diagnosed.esp";
    protected const string Worldspace = "000900:Diagnosed.esp";
    protected const string CellFormKey = "000800:Diagnosed.esp";
    protected const string PersistentRef = "000801:Diagnosed.esp";
    protected const string TemporaryRef = "000802:Diagnosed.esp";
    protected const string Landscape = "000803:Diagnosed.esp";
    protected const string Navmesh = "000804:Diagnosed.esp";
    protected const string NavmeshDiagnosis = "the codec refused this navmesh";
    protected const string Quest = "000805:Diagnosed.esp";
    protected const string Topic = "000806:Diagnosed.esp";
    private protected static readonly PluginAddress Key = new(Plugin, PluginOrigin.DataDirectory);

    private protected readonly PluginFixtureData _fixture = new PluginFixtureBuilder("diagnosed-cell").WithPlugin(Plugin).Build();

    public void Dispose() => _fixture.Dispose();

    private protected OpenedIndex Indexed(string? cellDiagnosis) =>
        Indexes.Reconciled(_fixture, adapter: new StubbedDocumentsAdapter(cellDiagnosis));

    private protected sealed class StubbedDocumentsAdapter(string? cellDiagnosis) : DelegatingPluginAdapter(TestAdapters.Mutagen())
    {
        public override Answer<IPluginDocuments, PluginFailure> OpenDocuments(
            ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<string, RecordTableSchema> schemas,
            PluginStrings strings, IReadOnlyDictionary<PluginAddress, MasterStyle>? pluginSourceStyles = null) =>
            RequireExtensions.AnswerOf<IPluginDocuments>(() => new StubDocuments(cellDiagnosis));
    }

    private sealed class StubDocuments(string? cellDiagnosis) : IPluginDocuments
    {
        private const string ReadableCell = """
            {
              "FormKey": "000800:Diagnosed.esp",
              "EditorID": "DiagnosedCell",
              "Grid": {
                "Point": "12, -5"
              },
              "Persistent": [
                {
                  "MutagenObjectType": "PlacedObject",
                  "FormKey": "000801:Diagnosed.esp",
                  "Position": "10, 20, 30"
                }
              ],
              "Temporary": [
                {
                  "MutagenObjectType": "PlacedObject",
                  "FormKey": "000802:Diagnosed.esp"
                }
              ],
              "Landscape": {
                "FormKey": "000803:Diagnosed.esp"
              },
              "NavigationMeshes": [
                {
                  "FormKey": "000804:Diagnosed.esp"
                }
              ]
            }
            """;

        private const string RefusedCell = """{"FormKey": "000800:Diagnosed.esp"}""";

        public PluginDocument Header => new("header", $"000000:{Plugin}", "{}");

        public IReadOnlyList<RecordTypeFailure> Failures => [];

        public IEnumerable<PluginDocument> Records =>
        [
            new PluginDocument(
                "cell", CellFormKey,
                cellDiagnosis is null ? ReadableCell : RefusedCell,
                cellDiagnosis,
                new CellStructure(Worldspace, 3, 4, 1, 2, IsInterior: false),
                [
                    new ChildRecord(PersistentRef, "Persistent", 0), new ChildRecord(TemporaryRef, "Temporary", 0),
                    new ChildRecord(Landscape, "Landscape", 0), new ChildRecord(Navmesh, "NavigationMeshes", 0),
                ]),
            new PluginDocument("refr", PersistentRef, $$"""{"FormKey": "{{PersistentRef}}"}"""),
            new PluginDocument("refr", TemporaryRef, $$"""{"FormKey": "{{TemporaryRef}}"}"""),
            new PluginDocument("land", Landscape, $$"""{"FormKey": "{{Landscape}}"}"""),
            new PluginDocument("navm", Navmesh, $$"""{"FormKey": "{{Navmesh}}"}""", NavmeshDiagnosis),
            new PluginDocument(
                "qust", Quest, $$"""{"FormKey": "{{Quest}}"}""", "the codec refused this quest",
                Contents: [new ChildRecord(Topic, "DialogTopics", 0)]),
            new PluginDocument("dial", Topic, $$"""{"FormKey": "{{Topic}}"}"""),
        ];

        public void Dispose()
        {
        }
    }
}
