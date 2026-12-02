using MEditService.LoadOrder;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;

namespace MEditService.Http.Tests.TestSupport;

public sealed class LoadedApiFixture<TPlugin> : IAsyncLifetime, IDisposable
    where TPlugin : IApiPluginFixture<TPlugin>
{
    private readonly MEditHost _app = new();
    private HttpClient? _client;

    public HttpClient Client
    {
        get => _client ?? throw new InvalidOperationException("Expected InitializeAsync to have run before Client is used.");
        private set => _client = value;
    }

    public TPlugin Plugin { get; } = TPlugin.Create();
    public IServiceProvider Services => _app.Services;

    private bool _disposed;

    public async Task InitializeAsync()
    {
        Client = _app.CreateClient();
        var resp = await Client.PutLoadOrderAndAwaitReady(SnapshotPlugins.Body(Plugin.DataFolder, Plugin.InstanceRoot, Plugin.Plugins));
        resp.EnsureSuccessStatusCode();
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _client?.Dispose();
        _app.Dispose();
        Plugin.Dispose();
    }

    // A test's own load order put starts a reconcile on its own thread and may never await it:
    // deleting Plugin's files out from under one still running would race it (ADR-0003).
    public async Task DisposeAsync()
    {
        if (!_disposed && _client is not null)
        {
            var holder = Services.GetRequiredService<LoadOrderHolder>();
            await _client.AwaitTerminalLoadOrderStatus(holder.Held?.Version ?? 0, TimeSpan.FromSeconds(10));
        }
        Dispose();
    }
}

[CollectionDefinition(Name)]
public sealed class LoadedApiCollection : ICollectionFixture<LoadedApiFixture<TestPluginFixture>>
{
    public const string Name = "Loaded API collection";
}

[CollectionDefinition(Name)]
public sealed class QueriedApiCollection : ICollectionFixture<LoadedApiFixture<QueriedPluginsFixture>>
{
    public const string Name = "Queried API collection";
}
