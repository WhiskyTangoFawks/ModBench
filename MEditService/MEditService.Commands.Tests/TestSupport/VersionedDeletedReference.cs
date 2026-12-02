using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>A mod whose plugin holds a deleted reference beside its base record, versioned in git.</summary>
public abstract class VersionedDeletedReference : IDisposable
{
    private const string ModName = "FixtureMod";

    private readonly ScratchDirectory _root = new("medit-deleted-reference-decompile-");
    private readonly string _modFolder;
    private protected readonly LoadOrderHolder _holder = new();

    protected VersionedDeletedReference()
    {
        _modFolder = Directory.CreateDirectory(Path.Combine(_root, "mods", ModName)).FullName;
        var dataFolder = Directory.CreateDirectory(Path.Combine(_root, "Data")).FullName;
        var pluginPath = Path.Combine(_modFolder, "Fixture.esp");
        File.WriteAllBytes(pluginPath, DeletedReferencePlugin.Bytes("Fixture.esp"));
        _holder.Apply(SnapshotPlugins.Snapshot(dataFolder, _root, GameRelease.Fallout4,
            [new LoadOrderEntry("Fixture.esp", pluginPath, ModName, 0, Enabled: true, Winning: true)]));
        TestEditService.VersionInGitHandler(_holder)
            .VersionInGitAsync(ToVersionInGit.In(_holder.Held?.Snapshot, ModName)).GetAwaiter().GetResult().Value();
    }

    public void Dispose() => _root.Dispose();

    protected static PluginAddress Fixture => new("Fixture.esp", ModName);

    protected string SourceText()
    {
        var repository = TestAdapters.Source().Open(new PluginProvider.FromMod(ModName, _modFolder, _modFolder), GameRelease.Fallout4).Require();
        return string.Concat(TreeDocuments.Of(repository, Fixture).Select(document => document.Body).Order(StringComparer.Ordinal));
    }
}
