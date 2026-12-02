using System.Text.Json;
using Mutagen.Bethesda.Plugins;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>A compiled plugin whose header a test edits, and the header's form key.</summary>
public abstract class CompiledPluginHeader : IDisposable
{
    private protected readonly SourceEditFixture _fixture = SourceEditFixture.CompiledPlugin();

    public void Dispose() => _fixture.Dispose();

    protected TestEditor Service() => _fixture.EditHandler;

    protected static string HeaderFormKey => FormKey.Factory($"000000:{SourceEditFixture.PluginName}").ToString();

    protected static JsonElement Json(bool value) => JsonDocument.Parse(value ? "true" : "false").RootElement;
}
