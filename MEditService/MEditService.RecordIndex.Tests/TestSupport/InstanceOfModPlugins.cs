using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class InstanceOfModPlugins : IDisposable
{
    private protected readonly ScratchDirectory _root = new("medit-index-");
    private protected readonly string _dataFolder;
    private protected readonly string _instanceRoot;

    protected InstanceOfModPlugins()
    {
        _dataFolder = Directory.CreateDirectory(Path.Combine(_root.Path, "Data")).FullName;
        _instanceRoot = Directory.CreateDirectory(Path.Combine(_root.Path, "instance")).FullName;
    }

    public void Dispose() => _root.Dispose();

    private protected LoadOrderEntry WriteARealPluginHoldingOneNpcIntoItsOwnModFolder(string name, string editorId, int line)
    {
        var origin = Path.GetFileNameWithoutExtension(name) + "Mod";
        var folder = Directory.CreateDirectory(Path.Combine(_instanceRoot, "mods", origin)).FullName;
        var path = Path.Combine(folder, name);
        var mod = new Fallout4Mod(ModKey.FromFileName(name), Fallout4Release.Fallout4);
        mod.Npcs.AddNew(editorId);
        mod.WriteToBinary(path);
        return new LoadOrderEntry(name, path, origin, line, Enabled: true, Winning: true);
    }

    private protected sealed class Launch : IDisposable
    {
        public Launch(string dataFolder, string instanceRoot, IReadOnlyList<LoadOrderEntry> plugins)
        {
            var holder = new LoadOrderHolder();
            Opens = new GatedPluginAdapter();
            Index = Indexes.Open(holder, Opens);
            Index.Reconcile(holder, dataFolder, plugins, GameRelease.Fallout4, instanceRoot);
        }

        public OpenedIndex Index { get; }
        public GatedPluginAdapter Opens { get; }

        public void Dispose()
        {
            Index.Dispose();
            Opens.Dispose();
        }
    }

    private protected Launch Launched(IReadOnlyList<LoadOrderEntry> plugins) => new(_dataFolder, _instanceRoot, plugins);
}
