using System.Globalization;
using System.Text.RegularExpressions;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;

namespace MEditService.SourceAdapter;

/// <summary>A flat record's identity as recovered from its own path. No FormKey: an EditorID can
/// legally contain <c>" - "</c>, so splitting the file name is ambiguous.</summary>
internal sealed record SourceRecordIdentity(string PluginFileName, string RecordType);

/// <summary>Where a record with a file of its own lands, relative to the source folder.
/// <see cref="SourceRepositoryLayout.PlacementFor"/> is the only thing that computes one.</summary>
internal readonly record struct SourcePlacement(string RelativePath);

/// <summary>The source tree's layout: the only type spelling the root folder, the door's file names
/// and the JSON suffix. The instance places a new document and mints the levels above it.</summary>
internal sealed class SourceRepositoryLayout(string sourceFolder, GameRelease release, SourceRepositoryLocator locator, ISourceFiles files)
{
    private readonly string _sourceFolder = sourceFolder;
    private readonly GameRelease _release = release;

    /// <summary>Plain, not dot-prefixed: the plugin's source is first-class, not hidden metadata.</summary>
    internal const string RootFolderName = "plugin-source";

    /// <summary>The build file's name at the repository's root.</summary>
    internal const string BuildFileName = "build.json";

    /// <summary>The ignore list's name at the repository's root.</summary>
    internal const string IgnoreListFileName = ".gitignore";

    /// <summary>The whole-mod door's own name for a group or block level's metadata file, written for
    /// every minted level, empty unless the level has non-default metadata.</summary>
    internal const string GroupRecordDataFileName = "GroupRecordData.json";

    /// <summary>The suffix the layout reads as "this file may hold a record".</summary>
    internal const string JsonSuffix = ".json";

    /// <summary><c>plugin-source/&lt;pluginFileName&gt;</c>, one root rather than a per-plugin sibling
    /// tree: a per-plugin suffix guard orphans the tree when its plugin is renamed outside Modbench.</summary>
    internal static string RootFor(string pluginFileName) => Path.Combine(RootFolderName, pluginFileName);

    /// <summary>The mod's own display name, for a caller naming it in a message without reaching
    /// for the path itself.</summary>
    internal static string ModNameIn(string sourceFolder) =>
        Path.GetFileName(sourceFolder.TrimEnd(Path.DirectorySeparatorChar));

    internal static string RootIn(string sourceFolder, string pluginFileName) =>
        Path.Combine(sourceFolder, RootFor(pluginFileName));

    /// <summary>Each of <paramref name="paths"/> that is a file, and every file under each that is a folder, by its forward-slash
    /// path in the source folder, which is its path in the mod folder.</summary>
    internal static IReadOnlyList<FileToCopy> FilesAt(string sourceFolder, IReadOnlyList<string> paths)
    {
        FileToCopy FileOf(string file) => new(Path.GetRelativePath(sourceFolder, file).Replace('\\', '/'), () => File.OpenRead(file));
        List<FileToCopy> files = [];
        foreach (var path in paths)
        {
            var at = Path.Combine(sourceFolder, path);
            if (File.Exists(at)) files.Add(FileOf(at));
            else if (Directory.Exists(at)) files.AddRange(Directory.EnumerateFiles(at, "*", SearchOption.AllDirectories).Order(StringComparer.Ordinal).Select(FileOf));
            else throw SourceStopException.Unreadable($"'{sourceFolder}' holds no '{path}' to build from.");
        }
        return [.. files.Where(file => !TempName.HoldsTemp(file.Path)).DistinctBy(file => file.Path, StringComparer.Ordinal)];
    }

    /// <summary>The folder of the mod's plugin source holding <paramref name="pluginFileName"/>'s tree: the one spelled
    /// so, else the only one spelled so without case, as a ModKey compares a name. Else why there is none.</summary>
    internal static Answer<string, SourceFailure> TreeNameIn(string sourceFolder, string pluginFileName) =>
        SourceFailure.Answer(() => NamedIn(Path.Combine(sourceFolder, RootFolderName), pluginFileName))
            .Then<string>(named => named switch
            {
                _ when named.Contains(pluginFileName, StringComparer.Ordinal) => pluginFileName,
                [var only] => only,
                [] => SourceStopException.NotCarried($"{RootFolderName} holds no folder for {pluginFileName}.").Failure,
                _ => SourceStopException.TwinFolders(
                    $"{RootFolderName} holds {string.Join(" and ", named)}, which differ only in case, and none is spelled {pluginFileName}. " +
                    "Remove the extra ones by hand.").Failure,
            });

    private static readonly KeptAside Aside = new("aside");

    /// <summary>A new folder at the source folder's root to move trees aside into.</summary>
    internal static string NewAsideFolderIn(string sourceFolder) => Aside.NewFolderIn(sourceFolder);

    /// <summary>The path in the source folder of the tree folder named <paramref name="treeName"/>, forward-slashed.</summary>
    internal static string TreePath(string treeName) => $"{RootFolderName}/{treeName}";

    /// <summary>What each folder at the source folder's root that holds trees moved aside holds, else the folder itself (which
    /// has no path to return to).</summary>
    internal static IReadOnlyList<AsideTree> AsideIn(string sourceFolder) =>
        [.. Aside.In(sourceFolder).Select(path => path.Contains('/', StringComparison.Ordinal) ? new AsideTree(path, TreePath(path[(path.LastIndexOf('/') + 1)..])) : new AsideTree(path, path))];

    /// <summary>Each folder of the mod's plugin source spelled as <paramref name="pluginFileName"/> without case.</summary>
    internal static IReadOnlyList<string> TreesNamedIn(string sourceFolder, string pluginFileName) =>
        NamedIn(Path.Combine(sourceFolder, RootFolderName), pluginFileName);

    /// <summary>The folder holding each plugin's plugin source in <paramref name="modSource"/>.</summary>
    internal static string PluginSourceIn(string modSource) => Path.Combine(modSource, RootFolderName);

    /// <summary>Each folder of the mod's plugin source named as a plugin file.</summary>
    internal static IReadOnlyList<string> PluginsIn(string modSource) =>
        [.. FoldersIn(PluginSourceIn(modSource)).Where(name => PluginFileName.FaultOf(name, out _) == PluginFileNameFault.None)];

    private static List<string> NamedIn(string sources, string pluginFileName) =>
        [.. FoldersIn(sources).Where(name => name.Equals(pluginFileName, StringComparison.OrdinalIgnoreCase))];

    private static List<string> FoldersIn(string sources)
    {
        try
        {
            return [.. Directory.EnumerateDirectories(sources).Select(Path.GetFileName).OfType<string>().Order(StringComparer.Ordinal)];
        }
        catch (DirectoryNotFoundException)
        {
            return [];
        }
    }

    /// <summary>Whether <paramref name="fullPath"/> is the build file of <paramref name="sourceFolder"/>, or in its plugin
    /// source: what decides which plugins it builds, and from what.</summary>
    internal static bool ReadForThePluginsOf(string sourceFolder, string fullPath)
    {
        var folder = Path.GetFullPath(sourceFolder);
        return new[] { BuildFileName, RootFolderName }.Any(name => SourceRepositoryLocator.Overlaps(Path.Combine(folder, name), fullPath));
    }

    /// <summary>The folder of the mod's plugin source that <paramref name="fullPath"/> sits in, as the path spells
    /// it; null for a path outside the plugin source.</summary>
    internal static string? TreeFolderHolding(string sourceFolder, string fullPath)
    {
        var sources = Path.GetFullPath(Path.Combine(sourceFolder, RootFolderName));
        return SourceRepositoryLocator.IsUnder(sources, fullPath)
            ? Path.GetRelativePath(sources, fullPath).Split(Path.DirectorySeparatorChar)[0]
            : null;
    }

    /// <summary>One plugin's serialized tree as the files a source folder holds — what init and
    /// decompile write.</summary>
    internal static IReadOnlyList<TreeFile> PristineFilesOf(
        string pluginFileName, IEnumerable<TreeFile> treeFiles) =>
        [.. treeFiles.Select(file => PlacedFileOf(pluginFileName, file))];

    /// <summary>One file of the door's tree where the source folder holds it.</summary>
    internal static TreeFile PlacedFileOf(string pluginFileName, TreeFile doorFile) =>
        doorFile with { RelativePath = Path.Combine(RootFor(pluginFileName), doorFile.RelativePath) };

    /// <summary>Placed files of <paramref name="pluginFileName"/>'s tree as the whole-mod door names them,
    /// relative to the tree's root.</summary>
    internal static IReadOnlyList<TreeFile> DoorTreeOf(
        string pluginFileName, IEnumerable<TreeFile> files, GameRelease gameRelease)
    {
        var held = files.ToList();
        return [.. DoorNames(pluginFileName, held, gameRelease).Zip(held, (name, file) => new TreeFile(name.Door, file.Content))];
    }

    /// <summary><paramref name="diagnosis"/> of a read of <paramref name="files"/>' door tree, each file it
    /// names as <paramref name="named"/> names the file <paramref name="files"/> hold. A name inside another path is
    /// that path's.</summary>
    internal static PluginDiagnosis InSourceNames(
        string pluginFileName, PluginDiagnosis diagnosis, IEnumerable<TreeFile> files, GameRelease gameRelease, Func<string, string> named)
    {
        var names = DoorNames(pluginFileName, [.. files], gameRelease).Select(name => (Source: named(name.Source), name.Door)).ToList();
        string SourceOf(string door) =>
            names.FirstOrDefault(name => name.Door == door).Source ?? named(Path.Combine(RootFor(pluginFileName), door));

        return diagnosis with
        {
            Anchor = diagnosis.Anchor is { } anchor ? SourceOf(anchor) : null,
            Message = names.Aggregate(diagnosis.Message, (text, name) =>
                Regex.Replace(text, $@"(?<![\w/\\.-]){Regex.Escape(name.Door)}(?!\.?[\w/\\-])", _ => name.Source)),
        };
    }

    private static IEnumerable<(string Source, string Door)> DoorNames(
        string pluginFileName, IReadOnlyList<TreeFile> files, GameRelease gameRelease)
    {
        var root = RootFor(pluginFileName);
        var sources = files.Select(file => file.RelativePath).ToList();
        var documents = ContainerDocumentsAmong(sources, gameRelease);
        string DoorName(string source) =>
            Path.GetRelativePath(root, documents.Contains(source) ? ContainerDocumentIn(PathShape.DirectoryOf(source)) : source);

        return sources.Select(source => (source, DoorName(source)));
    }

    internal static string ContainerDocumentIn(string directory) =>
        Path.Combine(directory, DocumentFileNames.Root);

    /// <summary>Whether <paramref name="relativePath"/> sits where a container's document does: in a record
    /// directory of a directory-per-record group.</summary>
    internal static bool InAContainerGroup(string relativePath, GameRelease gameRelease)
    {
        var path = new LayoutPath(relativePath);
        if (!path.IsContainerDocument) return false;
        var folders = GroupFolders.For(gameRelease);
        return folders.HoldsChildFiles(path.GroupFolderName)
            ? folders.HeldTypeAt(path.GroupFolderName, path.DirectoryNamesBelowGroupFolder) is { InItsDirectory: true }
            : folders.DirectoryPerRecordFolders.Contains(path.GroupFolderName);
    }

    /// <summary>Each container directory's document among <paramref name="relativePaths"/>, by the one rule of
    /// <see cref="ContainerDocumentAmong"/>.</summary>
    internal static HashSet<string> ContainerDocumentsAmong(IEnumerable<string> relativePaths, GameRelease gameRelease) =>
        relativePaths
            .Where(path => InAContainerGroup(path, gameRelease))
            .GroupBy(path => PathShape.DirectoryOf(path), StringComparer.Ordinal)
            .Select(directory => ContainerDocumentAmong(directory.Key, directory))
            .ToHashSet(StringComparer.Ordinal);

    /// <summary>The document a container's directory holds: the one <see cref="ContainerDocumentIn"/> names, else the
    /// only one. Several, none so named, throw: no one record's document can be told.</summary>
    internal static string ContainerDocumentAmong(string directory, IEnumerable<string> documents)
    {
        var named = ContainerDocumentIn(directory);
        var held = documents.ToList();
        if (held.Contains(named, StringComparer.Ordinal)) return named;

        return held.Count switch
        {
            0 => named,
            1 => held[0],
            _ => throw SourceStopException.Ambiguous(
                $"{directory} holds more than one document ({string.Join(", ", held.Select(Path.GetFileName))}) and none is named " +
                $"{DocumentFileNames.Root}, so no one record's document can be told. Remove the extra ones by hand."),
        };
    }

    internal static string ContainerDocumentHeldBy(ISourceFiles files, string directory) =>
        ContainerDocumentAmong(
            directory,
            files.DirectoryExists(directory)
                ? files.FilesIn(directory, "*", SearchOption.TopDirectoryOnly).Where(file => !CarriesNoRecord(file))
                : []);

    internal static string HeaderDocumentIn(string sourceFolder, string pluginFileName) =>
        Path.Combine(sourceFolder, HeaderDocumentFor(pluginFileName));

    /// <summary>The plugin header's own document, relative to the source folder.</summary>
    internal static string HeaderDocumentFor(string pluginFileName) =>
        Path.Combine(RootFor(pluginFileName), DocumentFileNames.Root);

    internal static string DocumentFileNameFor(RecordIdentity identity, GameRelease gameRelease) =>
        identity.RecordType == PluginHeader.RecordType ? DocumentFileNames.Root : Path.GetFileName(DocumentInItsFolder(identity, gameRelease));

    // A record's own file, or its directory and the document in it, under the folder holding it.
    private static string DocumentInItsFolder(RecordIdentity identity, GameRelease gameRelease)
    {
        var formKey = FormKey.Factory(identity.FormKey);
        return RecordTypes.For(gameRelease).HasDirectory(identity.RecordType)
            ? ContainerDocumentIn(LeafNameFor(formKey, identity.EditorId, isDirectory: true))
            : FileNameFor(formKey, identity.EditorId);
    }

    // The flat record's own file. The origin ModKey, never the plugin written into, keeps two
    // masters' records from colliding on one path; a directory-per-record type refuses.
    internal static string FlatPathFor(
        string pluginFileName, string recordType, string formKeyString, string? editorId, GameRelease gameRelease)
    {
        var folder = GroupFolders.For(gameRelease).FlatFolderOf(recordType)
            ?? throw new NotSupportedException(
                $"'{recordType}' has no flat source path under the source layout — it is a " +
                "directory-per-record container type, or has no top-level " +
                "group at all, and the repository's own locator owns it, not this helper.");

        return Path.Combine(
            RootFor(pluginFileName), folder,
            FileNameFor(FormKey.Factory(formKeyString), editorId));
    }

    // The three shapes with a group folder: flat file, container directory, and an interior Cell
    // nested under block/sub-block, the only reason blockPath exists. A child lands inside its
    // container's document or directory instead.
    internal static SourcePlacement PlacementFor(
        string pluginFileName,
        string recordType,
        string formKeyString,
        string? editorId,
        GameRelease gameRelease,
        IReadOnlyList<string>? blockPath = null)
    {
        var folders = GroupFolders.For(gameRelease);

        // A flat record has a top-level group folder of its own and needs no directory.
        if (folders.FlatFolderOf(recordType) is not null)
            return new SourcePlacement(FlatPathFor(pluginFileName, recordType, formKeyString, editorId, gameRelease));

        var groupFolder = folders.FolderOf(recordType)
            ?? throw new NotSupportedException(
                $"'{recordType}' has no group folder at all — it is a child, which lands inside " +
                "its container's document or directory rather than in a group folder.");

        var leaf = LeafNameFor(FormKey.Factory(formKeyString), editorId, isDirectory: true);

        return new SourcePlacement(ContainerDocumentIn(Path.Combine(
            [RootFor(pluginFileName), groupFolder, .. blockPath ?? [], leaf])));
    }

    /// <summary>The directory of the container whose slot's folder holds the record filed at
    /// <paramref name="relativePath"/>; null for a record no other record's directory holds.</summary>
    internal static (string Directory, string Slot)? FiledIn(string relativePath, GameRelease gameRelease)
    {
        var path = new LayoutPath(relativePath);
        if (!path.IsContainerDocument) return null;
        var directories = path.DirectoryNamesBelowGroupFolder;
        if (GroupFolders.For(gameRelease).HeldTypeAt(path.GroupFolderName, directories) is not { } held) return null;

        var slot = directories.Count - (held.InItsDirectory ? 2 : 1);
        if (slot < 1) return null;
        var underGroup = PathShape.DirectoryOf(relativePath);
        for (var up = directories.Count - slot; up > 0; up--) underGroup = PathShape.DirectoryOf(underGroup);
        return (underGroup, directories[slot]);
    }

    /// <summary>Where a new child of <paramref name="slot"/> lands, in the slot's folder inside its container's
    /// <paramref name="containerDirectory"/>: its file, or its own directory's document.</summary>
    internal static string ChildDocumentIn(string containerDirectory, string slot, RecordIdentity child, GameRelease gameRelease) =>
        Path.Combine(containerDirectory, slot, DocumentInItsFolder(child, gameRelease));

    // "<x>, <y>", the whole-mod door's own name for a block level's directory, and the spelling
    // Coordinates reads the numbers back out of. A missing number is the zero the door writes.
    internal static string BlockLevelName(int? x, int? y) =>
        string.Create(CultureInfo.InvariantCulture, $"{x ?? 0}, {y ?? 0}");

    // "[<EditorID> - ]<hex6>_<originModKey>", ".json" on a flat file only.
    internal static string LeafNameFor(FormKey formKey, string? editorId, bool isDirectory)
    {
        var extension = isDirectory ? string.Empty : JsonSuffix;
        var filesafe = FilesafeFormKey(formKey);
        return string.IsNullOrEmpty(editorId) ? $"{filesafe}{extension}" : $"{editorId} - {filesafe}{extension}";
    }

    internal static string FileNameFor(FormKey formKey, string? editorId) => LeafNameFor(formKey, editorId, isDirectory: false);

    /// <summary>Each entry under each tail of its leaf name: whole, and after each " - ", so a FormKey finds its entries
    /// without a scan. A tail matches without case, as Mutagen's ModKey compares a FormKey's plugin.</summary>
    internal static Dictionary<string, List<T>> ByLeafTail<T>(IEnumerable<(string Leaf, T Entry)> entries)
    {
        const string separator = " - ";
        var byTail = new Dictionary<string, List<T>>(StringComparer.OrdinalIgnoreCase);
        void Add(string tail, T entry)
        {
            if (!byTail.TryGetValue(tail, out var held)) byTail[tail] = held = [];
            held.Add(entry);
        }
        foreach (var (leaf, entry) in entries)
        {
            Add(leaf, entry);
            for (var at = leaf.IndexOf(separator, StringComparison.Ordinal); at >= 0; at = leaf.IndexOf(separator, at + 1, StringComparison.Ordinal))
                Add(leaf[(at + separator.Length)..], entry);
        }
        return byTail;
    }

    // A path differing in case alone is in place, on every platform: where the file system ignores case, it already is.
    internal static bool InPlace(string held, string belongsAt) => held.Equals(belongsAt, StringComparison.OrdinalIgnoreCase);

    internal static string FilesafeFormKey(string formKey) => FilesafeFormKey(FormKey.Factory(formKey));

    internal static string FilesafeFormKey(FormKey formKey) => $"{formKey.ID:X6}_{formKey.ModKey.FileName}";

    private const int FormIdDigits = 6;

    /// <summary><paramref name="leaf"/> under <paramref name="to"/> when it names a record that
    /// originates in <paramref name="from"/>; any other leaf as it is.</summary>
    internal static string LeafWithOrigin(string leaf, ModKey from, ModKey to)
    {
        var extension = leaf.EndsWith(JsonSuffix, StringComparison.OrdinalIgnoreCase) ? leaf[^JsonSuffix.Length..] : "";
        var name = leaf[..^extension.Length];
        var filesafeLength = FormIdDigits + 1 + from.FileName.String.Length;
        if (name.Length < filesafeLength) return leaf;

        var filesafe = name[^filesafeLength..];
        if (!FormKey.TryFactory($"{filesafe[..FormIdDigits]}:{filesafe[(FormIdDigits + 1)..]}", out var formKey)
            || formKey.ModKey != from
            || !NameCarries(name, filesafe))
        {
            return leaf;
        }
        return $"{name[..^filesafeLength]}{FilesafeFormKey(new FormKey(to, formKey.ID))}{extension}";
    }

    /// <summary>The record type of the document at <paramref name="relativePath"/>. Null means the
    /// path does not decide it, so the document names its own type.</summary>
    internal static string? RecordTypeOf(string relativePath, GameRelease gameRelease)
    {
        if (ParseDocumentPath(relativePath, gameRelease) is { } identity) return identity.RecordType;

        var path = new LayoutPath(relativePath);
        if (!path.IsContainerDocument) return null;
        var folders = GroupFolders.For(gameRelease);
        return folders.HoldsChildFiles(path.GroupFolderName)
            ? folders.HeldTypeAt(path.GroupFolderName, path.DirectoryNamesBelowGroupFolder)?.RecordType
            : folders.DirectoryPerRecordTypeIn(path.GroupFolderName, nested: path.ContainerIsNested);
    }

    /// <summary>The record type of a document: its path's, else the one its text names.</summary>
    internal static string? RecordTypeOf(string relativePath, string text, GameRelease gameRelease) =>
        RecordTypeOf(relativePath, gameRelease)
        ?? RecordTypes.For(gameRelease).RecordTypeNamed(DocumentTokens.RootStringIn(text, LoquiUnions.UnionTypeDiscriminator));

    /// <summary>The block level a group's metadata document at <paramref name="relativePath"/> is, as the
    /// codec names it; null for a group's own, which has no level of its own.</summary>
    internal static string? BlockLevelOf(string relativePath, GameRelease gameRelease)
    {
        var path = new LayoutPath(relativePath);
        var types = RecordTypes.For(gameRelease);
        var interior = path.GroupFolderName == GroupFolders.For(gameRelease).FolderOf(types.Cell);
        var levels = interior ? types.InteriorCellBlockLevels : types.ExteriorCellBlockLevels;
        var depth = path.DirectoriesBelowGroupFolder - (interior ? 0 : 1);
        return depth >= 1 && depth <= levels.Count ? levels[depth - 1] : null;
    }

    /// <summary>Null on anything not shaped like a flat record's path or the header's root document,
    /// so a tree walk never misreads a container path as a flat record.</summary>
    internal static SourceRecordIdentity? ParseDocumentPath(string relativePath, GameRelease gameRelease)
    {
        var path = new LayoutPath(relativePath);

        if (path.IsHeaderDocument)
            return new SourceRecordIdentity(path.PluginFileName, PluginHeader.RecordType);

        if (!path.IsFlatDocument) return null;
        if (GroupFolders.For(gameRelease).RecordTypeIn(path.GroupFolderName) is not { } recordType)
            return null;

        return new SourceRecordIdentity(path.PluginFileName, recordType);
    }

    /// <summary>True for a file under the source root that holds no record — group and block metadata,
    /// and anything that is not a document at all. No row is derived from one.</summary>
    internal static bool CarriesNoRecord(string filePath) =>
        !filePath.EndsWith(JsonSuffix, StringComparison.OrdinalIgnoreCase) || IsGroupDocument(filePath) || IsSpriggitMeta(filePath);

    /// <summary>Whether <paramref name="filePath"/>, absolute or relative to the source folder, is the Spriggit meta at
    /// the root of a plugin's tree.</summary>
    internal static bool IsSpriggitMeta(string filePath) =>
        Path.GetFileName(filePath).Equals(SpriggitMeta.FileName, StringComparison.Ordinal)
        && Path.GetFileName(Path.GetDirectoryName(Path.GetDirectoryName(filePath))) == RootFolderName;

    internal static bool IsGroupDocument(string filePath) =>
        Path.GetFileName(filePath).Equals(GroupRecordDataFileName, StringComparison.Ordinal);

    /// <summary>Whether <paramref name="path"/> names the header's own document. A suffix, not an
    /// equality: the caller may spell it absolute, relative to the source folder, or as git does.</summary>
    internal static bool IsHeaderDocumentPath(string path, string pluginFileName) =>
        IsHeaderDocumentPath(Segments(path), pluginFileName);

    private static bool IsHeaderDocumentPath(string[] segments, string pluginFileName) =>
        EndsWith(segments, Segments(HeaderDocumentFor(pluginFileName)));

    internal static string HeaderFormKeyOf(string pluginFileName) =>
        PluginHeader.FormKeyFor(ModKey.FromFileName(pluginFileName));

    private static string[] Segments(string path) =>
        path.Split(['/', '\\'], StringSplitOptions.RemoveEmptyEntries);

    private static bool EndsWith(string[] segments, string[] tail) =>
        segments.Length >= tail.Length
        && segments.AsSpan(segments.Length - tail.Length).SequenceEqual(tail);

    // The whole-mod door's two name shapes: the filesafe FormKey alone, or "<EditorID> - " ahead of it.
    // Anchored at both ends so a name that merely embeds the text cannot match.
    internal static bool NameCarries(string leaf, string tail) =>
        leaf.Equals(tail, StringComparison.Ordinal)
        || (leaf.EndsWith(tail, StringComparison.Ordinal)
            && leaf.EndsWith($" - {tail}", StringComparison.Ordinal));

    /// <summary>Where a new document lands, and the block level documents the tree lacks above it, outermost
    /// first. Null for a record with no group folder, which lands inside its container's document.</summary>
    internal (IReadOnlyList<DocumentChange> Levels, SourceUnit Unit)? PlaceNewDocument(
        PluginAddress plugin, RecordIdentity identity, CellPlacement? placement)
    {
        var types = RecordTypes.For(_release);
        if (GroupFolders.For(_release).FolderOf(identity.RecordType) is not { } groupFolder) return null;

        // The one document that does not sit in a group folder at all. Only the placement it is put
        // with tells an exterior cell from an interior one, which has no worldspace above it.
        if (types.IsCell(identity.RecordType) && placement is { IsInterior: false } exterior)
        {
            var (exteriorLevels, cell) = ExteriorCellDocuments(plugin, identity, exterior);
            return (exteriorLevels, locator.Unit(cell, identity.FormKey, identity.RecordType, isEmbedded: false));
        }

        var (levels, blockPath) = types.IsCell(identity.RecordType)
            ? InteriorCellBlocksIn(
                Path.Combine(_sourceFolder, RootFor(plugin.Name), groupFolder), FormKey.Factory(identity.FormKey).ID)
            : ([], null);

        var where = PlacementFor(
            plugin.Name, identity.RecordType, identity.FormKey, identity.EditorId, _release, blockPath);
        return (levels, locator.Unit(
            Path.Combine(_sourceFolder, where.RelativePath), identity.FormKey, identity.RecordType, isEmbedded: false));
    }

    // The block level documents an exterior cell at the placement needs and the tree lacks, outermost
    // first, and the path of the cell's own document.
    private (IReadOnlyList<DocumentChange> Levels, string Cell) ExteriorCellDocuments(
        PluginAddress plugin, RecordIdentity identity, CellPlacement placement)
    {
        var levels = RecordTypes.For(_release).ExteriorCellBlockLevels;
        var labels = RecordTypes.ExteriorCellBlockGroupTypes;
        if (levels.Count != labels.Count)
        {
            throw new NotSupportedException(
                $"{_release} nests an exterior cell under {levels.Count} block levels, and the source " +
                $"tree's layout has exactly {labels.Count}.");
        }

        var (block, subBlock, cell) = ExteriorCellLevels(plugin, identity, placement);
        (string Directory, string Level, string Label, int? X, int? Y)[] needed =
        [
            (block, levels[0], labels[0], placement.BlockX, placement.BlockY),
            (subBlock, levels[1], labels[1], placement.SubX, placement.SubY),
        ];
        return (
            [.. needed
                .Select(level => (Path: Path.Combine(level.Directory, GroupRecordDataFileName), level.Level, level.Label, level.X, level.Y))
                .Where(level => !files.FileExists(level.Path))
                .Select(level => LevelDocument(level.Path, BlockLevelDocument(level.Level, level.Label, level.X, level.Y)))],
            ContainerDocumentIn(cell));
    }

    // The directories an exterior cell's put lands in, none of them minted.
    internal (string Block, string SubBlock, string Cell) ExteriorCellLevels(
        PluginAddress plugin, RecordIdentity identity, CellPlacement placement)
    {
        var block = Path.Combine(WorldspaceDirectoryHolding(plugin, placement), BlockLevelName(placement.BlockX, placement.BlockY));
        var subBlock = Path.Combine(block, BlockLevelName(placement.SubX, placement.SubY));
        return (block, subBlock, Path.Combine(subBlock, LeafNameFor(FormKey.Factory(identity.FormKey), identity.EditorId, isDirectory: true)));
    }

    // Found by the worldspace's FormKey, not composed from it, so an override the destination named itself
    // is written into, never doubled by a bare-named sibling. Only the codec mints a worldspace, so the
    // tree must hold it.
    private string WorldspaceDirectoryHolding(PluginAddress plugin, CellPlacement placement)
    {
        if (placement.ParentWorldspace is not { } worldspace)
            throw new InvalidOperationException("An exterior cell's placement names no worldspace to place it under.");

        if (locator.FindOwnUnit(Path.Combine(_sourceFolder, RootFor(plugin.Name)), plugin, worldspace) is not { } document)
        {
            throw new InvalidOperationException(
                $"{plugin.Name}'s tree holds no document for worldspace {worldspace}, so an exterior cell " +
                "inside it has nowhere to land.");
        }
        return PathShape.DirectoryOf(document);
    }

    // Only a level the tree lacks gets one: Init writes a level's document with whatever metadata the
    // source mod carried, and a cell landing in the level is no reason to respell it.
    private string BlockLevelDocument(string level, string label, int? x, int? y) =>
        RecordTextCodec.BlankDocument(
            level, _release,
            Document.Empty
                .With(label, RecordTypes.GroupTypeMember)
                .With(x ?? 0, RecordTypes.BlockNumberXMember)
                .With(y ?? 0, RecordTypes.BlockNumberYMember));

    private DocumentChange LevelDocument(string fullPath, string text) => new(Path.GetRelativePath(_sourceFolder, fullPath), text);

    // Block = ID mod 10 and sub-block = ID / 10 mod 10: the formula of Mutagen's AddInteriorCell.
    private (IReadOnlyList<DocumentChange> Levels, List<string> BlockPath) InteriorCellBlocksIn(
        string groupDirectory, uint formId)
    {
        var levels = RecordTypes.For(_release).InteriorCellBlockLevels;
        var labels = RecordTypes.InteriorCellBlockGroupTypes;
        if (levels.Count != labels.Count)
        {
            throw new NotSupportedException(
                $"{_release} nests an interior cell under {levels.Count} block levels, and the source " +
                $"tree's layout has exactly {labels.Count}.");
        }

        // The group's own level has no blank document to ask the codec for: its class has a generated
        // serializer and no deserializer. The compile round-trip gate needs the file, so the empty
        // document stands in.
        var documents = new List<DocumentChange>();
        var groupDocument = Path.Combine(groupDirectory, GroupRecordDataFileName);
        if (!files.FileExists(groupDocument)) documents.Add(LevelDocument(groupDocument, EmptyLevelDocument));

        int[] numbers = [(int)(formId % 10), (int)(formId / 10 % 10)];
        var path = new List<string>();
        var parent = groupDirectory;
        for (var level = 0; level < levels.Count; level++)
        {
            parent = Path.Combine(parent, numbers[level].ToString(CultureInfo.InvariantCulture));
            path.Add(Path.GetFileName(parent));
            if (files.DirectoryExists(parent)) continue;

            documents.Add(LevelDocument(Path.Combine(parent, GroupRecordDataFileName), RecordTextCodec.BlankDocument(
                levels[level], _release,
                Document.Empty
                    .With(labels[level], RecordTypes.GroupTypeMember)
                    .With(numbers[level], RecordTypes.BlockNumberMember))));
        }
        return (documents, path);
    }

    private static readonly string EmptyLevelDocument = Document.Empty.Text;
}
