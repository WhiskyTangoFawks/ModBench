using MEditService.LoadOrder;

namespace MEditService.ModFolderAdapter;

/// <summary>The one reader and writer of the assets and archives of a source mod's output folder.</summary>
public interface IModFolderRepository
{
    Stream OpenFile(string modFolder, string path);

    /// <summary>Every file's forward-slash path in <paramref name="modFolder"/>; none when it is not there.</summary>
    IReadOnlyList<string> FilePaths(string modFolder);

    /// <summary>Writes the file at <paramref name="path"/> under <paramref name="folder"/> from <paramref name="write"/>'s
    /// seekable stream, under a mark holding the plugin it is. A throwing write, or bytes already there, leave the folder be.</summary>
    void WriteFile(OwnWriteMark mark, string folder, string path, Action<Stream> write);

    /// <summary>Removes each file at its forward-slash path in <paramref name="folder"/>, and each folder that leaves empty,
    /// under a mark holding the plugin each is.</summary>
    void RemoveFiles(OwnWriteMark mark, string folder, IReadOnlyList<string> paths);

    bool DataFolderExists(string dataFolder);

    /// <summary>The name the mod manager gives a file or folder that a build leaves out.</summary>
    string ExcludedName(string name, string exclusionMark);
}
