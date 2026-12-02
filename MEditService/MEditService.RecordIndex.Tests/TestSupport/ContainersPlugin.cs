using System.Text.Json;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class ContainersPlugin
{
    private const string PluginName = "Containers.esp";
    private const string Origin = "ContainersMod";
    private protected static readonly PluginAddress Plugin = new(PluginName, Origin);

    private protected sealed class Fixture : IDisposable
    {
        private readonly ScatteredFixtureData _data;

        public Fixture(bool compiledPlugin)
        {
            ContainerModPlugin.Keys keys = default;
            FormKey quest = default, topic = default, response = default, exteriorWorld = default, exteriorCell = default, exteriorRef = default;
            _data = new PluginFixtureBuilder("container-own-document")
                .WithPlugin(PluginName, mod =>
                {
                    keys = ContainerModPlugin.AddTo(mod);
                    var q = mod.Quests.AddNew("OwnQuest");
                    var t = new DialogTopic(mod) { EditorID = "OwnTopic" };
                    var r = new DialogResponses(mod) { EditorID = "OwnResponse" };
                    t.Responses.Add(r);
                    q.DialogTopics.Add(t);
                    (quest, topic, response) = (q.FormKey, t.FormKey, r.FormKey);
                    var spatial = SpatialPlugin.AddTo(mod);
                    (exteriorWorld, exteriorCell, exteriorRef) = (spatial.Worldspace.FormKey, spatial.ExteriorCell.FormKey, spatial.ExteriorRef.FormKey);
                }, origin: Origin)
                .BuildScattered();
            if (compiledPlugin) _data.CompiledPlugin();
            (Keys, Quest, Topic, Response) = (keys, quest.ToString(), topic.ToString(), response.ToString());
            (ExteriorWorld, ExteriorCell, ExteriorRef) = (exteriorWorld.ToString(), exteriorCell.ToString(), exteriorRef.ToString());
            Index = Indexes.Reconciled(_data);
        }

        public ContainerModPlugin.Keys Keys { get; }
        public string Quest { get; }
        public string Topic { get; }
        public string Response { get; }
        public string ExteriorWorld { get; }
        public string ExteriorCell { get; }
        public string ExteriorRef { get; }
        public OpenedIndex Index { get; }
        public LoadOrderEntry Entry => _data.Plugins.Single();

        public JsonElement Stored(string formKey) =>
            JsonDocument.Parse(Index.Queries.GetRenderedDocument(Plugin, formKey).Value()?.Text
                ?? throw new InvalidOperationException($"Expected the record index to store {formKey}.")).RootElement;

        public string RenderedFileName(string formKey) =>
            Index.Queries.GetRenderedDocument(Plugin, formKey).Value().Require().FileName;

        public string FileNameOf(string formKey) => Path.GetFileName(Entry.SourceFileOf(Index.DocumentOf(formKey, Plugin)));

        public List<string> Children(string formKey) =>
            [.. Index.Queries.GetContainerChildren(Plugin, formKey).Value().Select(c => c.FormKey)];

        public void Dispose()
        {
            Index.Dispose();
            _data.Dispose();
        }
    }
}
