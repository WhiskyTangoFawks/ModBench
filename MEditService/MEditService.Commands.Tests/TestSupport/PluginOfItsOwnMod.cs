using System.Text.Json.Nodes;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Masters;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>A copy of a plugin in a mod of its own, versioned in git through the handler. Each master in its Data folder
/// is a copy of the one <c>mastersUnder</c> holds, or an empty stub.</summary>
public sealed class PluginOfItsOwnMod : IDisposable
{
    private const string Origin = "PluginMod";
    private readonly ScratchDirectory _root = new("medit-own-mod-");
    private readonly LoadOrderHolder _holder = new();
    private readonly GameRelease _release;

    public PluginAddress Plugin { get; }
    public string PluginPath { get; }
    public string DataFolder { get; }
    public string Source => Path.Combine(ModFolder, PluginSourceRoot.For(Plugin.Name));

    private string ModFolder => Path.GetDirectoryName(PluginPath).Require();

    private PluginOfItsOwnMod(GameRelease release, string plugin, string mastersUnder)
    {
        _release = release;
        DataFolder = Directory.CreateDirectory(Path.Combine(_root, "Data")).FullName;
        PluginPath = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "mods", Origin)).FullName, Path.GetFileName(plugin));
        File.Copy(plugin, PluginPath);

        var entries = new List<LoadOrderEntry>();
        AddMastersOf(PluginPath, mastersUnder, entries);
        entries.Add(new LoadOrderEntry(Path.GetFileName(PluginPath), PluginPath, Origin, entries.Count, Enabled: true, Winning: true));
        Plugin = entries[^1].Key;
        _holder.Apply(SnapshotPlugins.Snapshot(DataFolder, _root, release, entries));
    }

    public static async Task<PluginOfItsOwnMod> VersionedAsync(GameRelease release, string plugin, string mastersUnder)
    {
        var mod = new PluginOfItsOwnMod(release, plugin, mastersUnder);
        var versioned = (await VersionInGitEveryPluginOf.ModAsync(mod._holder.Held.Require().Snapshot, Origin)).Only();
        Assert.True(versioned.Applied, versioned.Message);
        return mod;
    }

    public async Task DecompileAsync()
    {
        var answer = await TestEditService.DecompileHandler(_holder).DecompileAsync([Plugin], force: true);
        Assert.Empty(answer.Value().Refused);
    }

    public Task CompileAsync() => TestEditService.CompileHandler(_holder).CompileLandedAsync(Plugin);

    /// <summary>Replaces the plugin's source, all but its Spriggit meta, with what <paramref name="write"/> writes to
    /// the folder it is handed.</summary>
    public async Task ReplaceSourceAsync(Func<string, Task> write)
    {
        using var scratch = new ScratchDirectory("medit-own-mod-source-");
        var written = Path.Combine(scratch, "source");
        await write(written);
        foreach (var file in Directory.EnumerateFiles(Source, "*", SearchOption.AllDirectories).Where(file => Path.GetFileName(file) != SpriggitMeta.FileName))
            File.Delete(file);
        foreach (var file in Directory.EnumerateFiles(written, "*", SearchOption.AllDirectories))
        {
            var to = Path.Combine(Source, Path.GetRelativePath(written, file));
            Directory.CreateDirectory(Path.GetDirectoryName(to).Require());
            File.Copy(file, to, overwrite: true);
        }
    }

    public void CommitSource()
    {
        Git("add", "-A", "--", PluginSourceRoot.For(Plugin.Name));
        Git("commit", "-q", "--allow-empty", "-m", "The source replaced");
    }

    /// <summary>The source's changes since its last commit, one git status line each. The header's master list is not
    /// compared: every compile derives it from the records (ADR-0008).</summary>
    public IReadOnlyList<string> SourceChanges()
    {
        var header = Path.Combine(PluginSourceRoot.For(Plugin.Name), DocumentFileNames.Root).Replace('\\', '/');
        return
        [
            .. Git("status", "--porcelain", "-z", "--untracked-files=all", "--", PluginSourceRoot.For(Plugin.Name))
                .Split('\0', StringSplitOptions.RemoveEmptyEntries)
                .Where(line => line[3..] != header
                    || !JsonNode.DeepEquals(WithoutMasters(Git("show", $"HEAD:{header}")), WithoutMasters(File.ReadAllText(Path.Combine(ModFolder, header))))),
        ];
    }

    private static JsonNode? WithoutMasters(string header)
    {
        var root = JsonNode.Parse(header);
        if (root?["ModHeader"] is JsonObject modHeader)
        {
            modHeader.Remove("MasterReferences");
            if (modHeader.Count == 0) root.AsObject().Remove("ModHeader");
        }
        return root;
    }

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(ModFolder, ".git"), ModFolder, args);

    private void AddMastersOf(string plugin, string mastersUnder, List<LoadOrderEntry> entries)
    {
        var masters = MasterReferenceCollection.FromPath(new ModPath(ModKey.FromFileName(Path.GetFileName(plugin)), plugin), _release).Masters;
        foreach (var master in masters.Select(reference => reference.Master))
        {
            if (entries.Any(entry => entry.Name.Equals(master.FileName, StringComparison.OrdinalIgnoreCase))) continue;
            var at = Path.Combine(DataFolder, master.FileName);
            var held = Directory.EnumerateFiles(mastersUnder, master.FileName, new EnumerationOptions { RecurseSubdirectories = true, MatchCasing = MatchCasing.CaseInsensitive }).FirstOrDefault();
            if (held is null) ModFactory.Activator(master, _release).WriteToBinary(at);
            else
            {
                File.Copy(held, at);
                AddMastersOf(at, mastersUnder, entries);
            }
            entries.Add(new LoadOrderEntry(master.FileName, at, PluginOrigin.DataDirectory, entries.Count, Enabled: true, Winning: true));
        }
    }

    public void Dispose() => _root.Dispose();
}
