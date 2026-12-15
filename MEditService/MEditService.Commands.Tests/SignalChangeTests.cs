using MEditService.Codec.Serialization;
using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Mutagen.Bethesda;

namespace MEditService.Commands.Tests;

public sealed class ChangeSignalPathsTests : IDisposable
{
    private const string NamedMod = "NamedMod";
    private const string OtherMod = "OtherMod";

    private readonly ScratchDirectory _instanceRoot = new("medit-change-signal-paths-");
    private readonly IServiceProvider _service;
    private readonly List<IReadOnlyCollection<PluginChange>?> _relayed = [];

    public ChangeSignalPathsTests()
    {
        _service = TestEditService.Over(new LoadOrderHolder());
        var loadOrder = SnapshotPlugins.Snapshot(_instanceRoot, _instanceRoot, GameRelease.Fallout4, [CompiledPlugin(NamedMod, 0), CompiledPlugin(OtherMod, 1)]);
        Assert.True(_service.GetRequiredService<PutLoadOrderHandler>().Put(
            loadOrder.DataFolderPath, loadOrder.InstanceRoot, loadOrder.GameRelease,
            loadOrder.Plugins, [.. loadOrder.Active.Select(p => p.Key)], [.. loadOrder.LoadedWithNoLine.Select(p => p.Key)], loadOrder.Archives, loadOrder.StringsFiles,
            loadOrder.Places, [], loadOrder.StringsLanguage, loadOrder.ListedArchives, []).Holds(out _, out _));
        _service.GetRequiredService<ISourceAdapter>().ChangeSignalled += _relayed.Add;
    }

    public void Dispose() => _instanceRoot.Dispose();

    private string FolderOf(string mod) => Directory.CreateDirectory(Path.Combine(_instanceRoot, "mods", mod)).FullName;

    private static string PluginOf(string mod) => $"{mod}.esp";

    private LoadOrderEntry CompiledPlugin(string mod, int line)
    {
        var path = Path.Combine(FolderOf(mod), PluginOf(mod));
        File.WriteAllBytes(path, "the compiled plugin binary"u8.ToArray());
        TestAdapters.Source().Init(FolderOf(mod), [(
            (IReadOnlyList<TreeFile>)[new TreeFile(TreeTampering.HeaderDocumentOf(PluginOf(mod)), "{}"u8.ToArray())],
            new PluginAddress(PluginOf(mod), mod))]);
        return new LoadOrderEntry(PluginOf(mod), path, mod, line, Enabled: true, Winning: true);
    }

    private string PathNamed(string kind) => kind switch
    {
        "plugin file" => Path.Combine(FolderOf(NamedMod), PluginOf(NamedMod)),
        "plugin source" => Path.Combine(FolderOf(NamedMod), TreeTampering.HeaderDocumentOf(PluginOf(NamedMod))),
        "asset" => Path.Combine(FolderOf(NamedMod), "textures", "named.dds"),
        "build file" => Path.Combine(FolderOf(NamedMod), "build.json"),
        _ => throw new ArgumentOutOfRangeException(nameof(kind), kind, null),
    };

    private void Signal(string[] kinds) =>
        _service.GetRequiredService<SignalChangeHandler>().Signal([.. kinds.Select(PathNamed)]);

    private void Signal(string kinds) => Signal(kinds.Split(',', StringSplitOptions.RemoveEmptyEntries));

    private PluginChange Relayed => Assert.Single(Assert.Single(_relayed).Require());

    [Theory]
    [InlineData("plugin file")]
    [InlineData("plugin file,plugin source")]
    public void ThePluginsOwnFileNamed_HasTheRecordIndexReadThatPluginWhole(string kinds)
    {
        Signal(kinds);

        Assert.Equal((new PluginAddress(PluginOf(NamedMod), NamedMod), null), (Relayed.Plugin, Relayed.Files));
    }

    [Fact]
    public void ASourceFileNamed_HasTheRecordIndexReadThatFile()
    {
        Signal("plugin source");

        Assert.Equal(new PluginAddress(PluginOf(NamedMod), NamedMod), Relayed.Plugin);
        Assert.Equal([PathNamed("plugin source")], Relayed.Files);
    }

    [Theory]
    [InlineData("")]
    [InlineData("plugin file,build file")]
    public void NoPath_OrOneReadForPluginsItsAdapterCannotName_HasTheRecordIndexCheckTheDisk(string kinds)
    {
        Signal(kinds);

        Assert.Null(Assert.Single(_relayed));
    }

    [Fact]
    public void PathsTheRecordIndexDoesNotRead_ReReadNothing()
    {
        Signal("asset");

        Assert.Empty(_relayed);
    }
}
