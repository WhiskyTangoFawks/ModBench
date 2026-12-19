using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>A mod whose plugin holds a deleted record, versioned in git.</summary>
public sealed class VersionedDeletedRecord : IDisposable
{
    private const string ModName = "FixtureMod";

    private readonly ScratchDirectory _root = new("medit-deleted-record-");
    private readonly string _modFolder;

    public VersionedDeletedRecord(byte[] plugin)
    {
        _modFolder = Directory.CreateDirectory(Path.Combine(_root, "mods", ModName)).FullName;
        var dataFolder = Directory.CreateDirectory(Path.Combine(_root, "Data")).FullName;
        var pluginPath = Path.Combine(_modFolder, Fixture.Name);
        File.WriteAllBytes(pluginPath, plugin);
        Holder.Apply(SnapshotPlugins.Snapshot(dataFolder, _root, GameRelease.Fallout4,
            [new LoadOrderEntry(Fixture.Name, pluginPath, ModName, 0, Enabled: true, Winning: true)]));
        var versioned = TestEditService.VersionInGitHandler(Holder)
            .VersionInGitAsync(ToVersionInGit.In(Holder.Held?.Snapshot, ModName)).GetAwaiter().GetResult().Value();
        Refusal = string.Join("\n", versioned.Refused.Select(refused => refused.Message));
    }

    public void Dispose() => _root.Dispose();

    public static PluginAddress Fixture => new("Fixture.esp", ModName);

    public LoadOrderHolder Holder { get; } = new();

    /// <summary>Why version in git refused the plugin, empty when it did not.</summary>
    public string Refusal { get; }

    public string SourceText()
    {
        var repository = TestAdapters.SourceModOf(new PluginProvider.FromMod(ModName, _modFolder, _modFolder), GameRelease.Fallout4).Require();
        return string.Concat(TreeDocuments.Of(repository, Fixture).Select(document => document.Body).Order(StringComparer.Ordinal));
    }
}
