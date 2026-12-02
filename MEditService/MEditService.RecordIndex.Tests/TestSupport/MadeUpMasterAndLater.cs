using MEditService.Codec.Serialization;
using MEditService.TestSupport;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class MadeUpMasterAndLater : IDisposable
{
    protected const string Master = "Master.esm";
    protected const string Later = "Later.esp";
    protected const int Records = 100;

    private protected readonly PluginFixtureData _fixture = new PluginFixtureBuilder("made-up-master-and-later")
        .WithPlugin(Master).WithPlugin(Later).Build();

    public void Dispose() => _fixture.Dispose();

    private protected static IEnumerable<PluginDocument> Items(string plugin, int count, int nameLength = 10) => Enumerable.Range(0, count).Select(i =>
    {
        var formKey = $"{0x800 + i:X6}:{plugin}";
        return new PluginDocument("misc", formKey, $$"""{"FormKey": "{{formKey}}", "EditorID": "Item{{i}}", "Name": "{{new string('x', nameLength)}}"}""");
    });
}
