using MEditService.LoadOrder;
using MEditService.RepositoriesLib;

namespace MEditService.ModFolderAdapter;

public sealed class ModFolderRepository : IModFolderRepository
{
    public Stream OpenFile(string modFolder, string path) => File.OpenRead(Path.Combine(modFolder, path));

    public IReadOnlyList<string> FilePaths(string modFolder) =>
        Directory.Exists(modFolder)
            ? [.. Directory.EnumerateFiles(modFolder, "*", SearchOption.AllDirectories).Select(file => PathIn(modFolder, file)).Where(path => !TempName.HoldsTemp(path))]
            : [];

    public bool DataFolderExists(string dataFolder) => Directory.Exists(dataFolder);

    public string ExcludedName(string name, string exclusionMark) => name + exclusionMark;

    private static string PathIn(string modFolder, string file) => Path.GetRelativePath(modFolder, file).Replace('\\', '/');

    public void WriteFile(OwnWriteMark mark, string folder, string path, Action<Stream> write)
    {
        var target = Path.Combine(folder, path);
        mark.RequireFile(Path.GetFullPath(target));
        WrittenFiles.CreateDirectory(folder);
        TempName.RemoveLeftovers(folder);
        var partial = TempName.FileIn(folder);
        try
        {
            using (var content = new FileStream(partial, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
                write(content);
            if (File.Exists(target) && SameBytes(partial, target)) return;
            WrittenFiles.CreateDirectory(Path.GetDirectoryName(target) ?? folder);
            File.Move(partial, target, overwrite: true);
            WrittenFiles.Name(target);
        }
        finally
        {
            File.Delete(partial);
        }
    }

    public void RemoveFiles(OwnWriteMark mark, string folder, IReadOnlyList<string> paths)
    {
        var files = paths.Select(path => Path.GetFullPath(Path.Combine(folder, path))).ToList();
        foreach (var file in files) mark.RequireFile(file);
        var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(folder));
        foreach (var file in files)
        {
            File.Delete(file);
            for (var emptied = Path.GetDirectoryName(file); emptied is not null && emptied != root && !Directory.EnumerateFileSystemEntries(emptied).Any();
                emptied = Path.GetDirectoryName(emptied))
                Directory.Delete(emptied);
        }
    }

    private static bool SameBytes(string one, string other)
    {
        using var a = File.OpenRead(one);
        using var b = File.OpenRead(other);
        if (a.Length != b.Length) return false;
        Span<byte> left = stackalloc byte[1 << 14], right = stackalloc byte[1 << 14];
        int read;
        while ((read = a.ReadAtLeast(left, left.Length, throwOnEndOfStream: false)) > 0)
        {
            b.ReadExactly(right[..read]);
            if (!left[..read].SequenceEqual(right[..read])) return false;
        }
        return true;
    }
}
