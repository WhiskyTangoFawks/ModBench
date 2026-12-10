using System.Text;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;

namespace MEditService.SourceAdapter;

/// <summary>The file holding a record: found on disk for a container or embedded child, computed for
/// a flat record. A null <see cref="SourceUnit.OwnerRecordType"/> means the document names its own
/// type.</summary>
internal readonly record struct SourceUnit(
    string FullPath, string RelativePath, string OwnerFormKey, string? OwnerRecordType, bool IsEmbedded, bool IsDirectoryPerRecord);

/// <summary>Which document in the tree holds a record, and what that document says. The listing memo
/// and the tree scans are this locator's own per-operation state, and nothing outside it holds either.</summary>
internal sealed class SourceRepositoryLocator(string sourceFolder, GameRelease release, ISourceFiles tree)
{
    private readonly string _sourceFolder = sourceFolder;
    private readonly GameRelease _release = release;
    private readonly ISourceFiles _files = tree;
    private readonly Dictionary<PluginAddress, PluginSourceFiles> _filesByPlugin = new(PluginAddress.Comparer);

    // One locator is one operation, so all live and die with it: the next init, compile or edit
    // looks at the tree again, never trusting a file timestamp (ADR-0003).
    private readonly Dictionary<string, string[]> _entriesByScanRoot = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Dictionary<string, List<string>>> _entriesByTail = new(StringComparer.Ordinal);
    private readonly Dictionary<string, TreeScan> _scansBySourceRoot = new(StringComparer.Ordinal);
    private readonly Dictionary<(string SourceRoot, string FormKey), TreeScan> _scansByKey = [];
    private readonly Dictionary<(PluginAddress Plugin, string FormKey), string> _foundByText = [];

    /// <summary>The document holding <paramref name="identity"/>, and whether that document is another
    /// record's. The one place an identity becomes a path, which is why it stays here.</summary>
    internal SourceUnit? Locate(PluginAddress plugin, RecordIdentity identity) => Resolve(plugin, identity, byText: true);

    /// <summary><see cref="Locate"/> for a write: a document found by its
    /// text earlier in this operation still answers, and no other document is read, so a record no
    /// document holds is placed from its identity alone.</summary>
    internal SourceUnit? LocateToPlace(PluginAddress plugin, RecordIdentity identity) =>
        Resolve(plugin, identity, byText: false);

    private SourceUnit? Resolve(PluginAddress plugin, RecordIdentity identity, bool byText)
    {
        if (identity.RecordType == PluginHeader.RecordType)
        {
            return Unit(
                SourceRepositoryLayout.HeaderDocumentIn(_sourceFolder, plugin.Name), identity.FormKey, identity.RecordType, isEmbedded: false);
        }

        // A flat record's own document is under its group folder, and where a new one would go is
        // computed from its identity.
        if (ComputedFlatPath(plugin, identity) is { } computed)
        {
            return Unit(
                OwnDocumentUnder([PathShape.DirectoryOf(computed)], plugin, identity.FormKey, byText) ?? computed,
                identity.FormKey, identity.RecordType, isEmbedded: false);
        }

        // A container's document, or a child's in its container's directory.
        var sourceRoot = Path.Combine(_sourceFolder, SourceRepositoryLayout.RootFor(plugin.Name));
        if (FindOwnUnit(sourceRoot, plugin, identity.FormKey, byText) is { } own)
            return Unit(own, identity.FormKey, identity.RecordType, isEmbedded: false);

        // Nothing of its own, so it is inlined in another record's document, which the owner map names.
        if (DocumentHolding(sourceRoot, identity.FormKey) is not { } owner) return null;

        return Unit(owner.FullPath, owner.FormKey, owner.RecordType, isEmbedded: true);
    }

    /// <summary>Which record the tree holds at <paramref name="formKey"/> — one with a document of
    /// its own, an embedded child, or the header — or null when nothing carries it.</summary>
    internal RecordIdentity? IdentityOf(
        PluginAddress plugin, string formKey)
    {
        // A malformed FormKey is a caller's raw input, not a broken tree: it names nothing and throws
        // nothing.
        if (CanonicalFormKey.Of(formKey) is not { } spelled) return null;

        var sourceRoot = Path.Combine(_sourceFolder, SourceRepositoryLayout.RootFor(plugin.Name));
        if (!_files.DirectoryExists(sourceRoot)) return null;

        // The header's document declares a ModKey rather
        // than the FormKey the record index files it under, so no name or text in the tree carries that key.
        if (spelled.Equals(PluginHeader.FormKeyFor(ModKey.FromFileName(plugin.Name)), StringComparison.OrdinalIgnoreCase))
        {
            return _files.FileExists(SourceRepositoryLayout.HeaderDocumentIn(_sourceFolder, plugin.Name))
                ? new RecordIdentity(spelled, PluginHeader.RecordType, null)
                : null;
        }

        if (OwnDocumentIdentity(sourceRoot, plugin, spelled) is { } own) return own;

        // Nothing of its own, so another record's document carries it inline, and the codec reads its
        // type and name off that document's text.
        if (DocumentHolding(sourceRoot, spelled) is not { } owner) return null;
        if (DocumentText.BytesIfPresent(_files, owner.FullPath) is not { } ownerBytes) return null;
        return new ContainerDocuments(_release).EmbeddedChild(owner.RecordType, ownerBytes, spelled) is { } child
            ? ChildIdentity(child, owner.FullPath)
            : null;
    }

    private RecordIdentity ChildIdentity(ContainerDocuments.ChildDocument child, string ownerFile) =>
        new(child.FormKey, SourceTreeDocuments.RequireReadable(_sourceFolder, child, ownerFile), child.EditorId);

    /// <summary>The record at <paramref name="formKey"/> and the document carrying it, read from <paramref name="text"/>
    /// rather than that document's file, which is only found. Null when nothing in the tree holds it.</summary>
    internal (RecordIdentity Record, SourceDocument Carrying)? CarryingFromText(
        PluginAddress plugin, string formKey, string text)
    {
        if (CanonicalFormKey.Of(formKey) is not { } spelled) return null;
        var sourceRoot = Path.Combine(_sourceFolder, SourceRepositoryLayout.RootFor(plugin.Name));
        if (!_files.DirectoryExists(sourceRoot)) return null;

        if (spelled.Equals(PluginHeader.FormKeyFor(ModKey.FromFileName(plugin.Name)), StringComparison.OrdinalIgnoreCase))
        {
            if (!_files.FileExists(SourceRepositoryLayout.HeaderDocumentIn(_sourceFolder, plugin.Name))) return null;
            var header = new SourceDocument(spelled, PluginHeader.RecordType, null, text);
            return (header.Identity, header);
        }

        var holding = DocumentsNaming(sourceRoot, spelled).Where(_files.FileExists).ToList();
        if (holding.Count == 0)
        {
            holding = DocumentsDeclaring(sourceRoot, spelled);
            RememberFoundByText(plugin, spelled, holding);
        }
        if (TheOneHolding(holding, spelled) is { } own)
        {
            var document = DeclaredIn(own, text, plugin.Name);
            if (!FormKeyComparer.Instance.Equals(document.FormKey, spelled))
                throw SourceStopException.Unreadable($"The text given for {Path.GetRelativePath(_sourceFolder, own)} declares {document.FormKey}, not {spelled}.");
            return (document.Identity with { FormKey = spelled }, document);
        }

        if (DocumentHolding(sourceRoot, spelled) is not { } owner) return null;
        var carrying = DeclaredIn(owner.FullPath, text, plugin.Name);
        var child = new ContainerDocuments(_release).EmbeddedChild(owner.RecordType, Encoding.UTF8.GetBytes(text), spelled)
            ?? throw SourceStopException.Unreadable(
                $"The text given for {Path.GetRelativePath(_sourceFolder, owner.FullPath)} does not carry {spelled}.");
        return (ChildIdentity(child, owner.FullPath), carrying);
    }

    private SourceDocument DeclaredIn(
        string documentPath, string text, string pluginFileName)
    {
        var relativePath = Path.GetRelativePath(_sourceFolder, documentPath);
        if (DocumentTokens.WhyNotADocument(text) is { } why)
            throw SourceStopException.Unreadable($"The text given for {relativePath} is not a readable document: {why}");
        if (DocumentText.UnparsedFormKeyIn(text, relativePath, pluginFileName) is { } spelled)
            throw SourceStopException.Unreadable($"The text given for {relativePath} declares {spelled}, which is no FormKey.");
        var document = ReadableDocumentAt(relativePath, text, pluginFileName)
            ?? throw SourceStopException.Unreadable($"The text given for {relativePath} names no record.");
        var recordType = SourceRepositoryLayout.RecordTypeOf(relativePath, _release)
            ?? RecordTypes.For(_release).RecordTypeNamed(document.RecordType)
            ?? throw SourceStopException.Unreadable($"The text given for {relativePath} names no record type.");
        return document with { RecordType = recordType };
    }

    /// <summary>The reader's own words for a document whose name carries <paramref name="formKey"/>
    /// and whose text is not one; null when the tree names no such document.</summary>
    internal string? UnreadableDocumentFor(PluginAddress plugin, string formKey)
    {
        if (CanonicalFormKey.Of(formKey) is not { } spelled) return null;
        var sourceRoot = Path.Combine(_sourceFolder, SourceRepositoryLayout.RootFor(plugin.Name));
        if (!_files.DirectoryExists(sourceRoot)) return null;

        foreach (var documentPath in DocumentsNaming(sourceRoot, spelled))
        {
            if (DocumentText.TextIfPresent(_files, documentPath) is { } text && DocumentTokens.WhyNotADocument(text) is { } why) return why;
        }
        return null;
    }

    internal RecordOfFileAnswer RecordOfFile(PluginAddress plugin, string treeName, string fullPath)
    {
        var relativePath = Path.Combine(
            SourceRepositoryLayout.RootFor(treeName),
            Path.GetRelativePath(SourceRepositoryLayout.RootIn(_sourceFolder, treeName), fullPath));
        string? text;
        try
        {
            text = DocumentText.TextIfPresent(_files, fullPath);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return new RecordOfFileAnswer.Refused($"{fullPath} could not be read: {ex.Message}");
        }
        if (text is null) return new RecordOfFileAnswer.Refused($"{fullPath} is gone.");
        if (DocumentTokens.WhyNotADocument(text) is { } why) return new RecordOfFileAnswer.Refused($"{fullPath} is no record document: {why}");
        return DocumentText.FormKeyDeclaredIn(text, relativePath, treeName) is { } declared
            ? new RecordOfFileAnswer.Holds(new RecordAt(plugin, declared))
            : new RecordOfFileAnswer.Refused($"{fullPath} {DocumentText.WhyNoFormKey(text)}, so it is no record's document.");
    }

    // Every entry whose leaf name carries the FormKey, as the path of the document it stands for.
    private IEnumerable<string> DocumentsNaming(string sourceRoot, string spelled)
    {
        var filesafe = SourceRepositoryLayout.FilesafeFormKey(spelled);
        var named = EntriesByTail(sourceRoot);
        var entries = (named.TryGetValue(filesafe, out var bare) ? bare : [])
            .Concat(named.TryGetValue(filesafe + SourceRepositoryLayout.JsonSuffix, out var suffixed) ? suffixed : []);
        foreach (var entry in entries)
        {
            if (!_files.DirectoryExists(entry) && IsAContainersDocument(entry)) continue;

            yield return _files.DirectoryExists(entry) ? SourceRepositoryLayout.ContainerDocumentHeldBy(_files, entry) : entry;
        }
    }

    // Each entry under its leaf's name tail, whole or after an " - ", so a FormKey finds its entries without a scan of the listing.
    // A tail matches without case, as Mutagen's ModKey compares a FormKey's plugin.
    private Dictionary<string, List<string>> EntriesByTail(string sourceRoot)
    {
        if (_entriesByTail.TryGetValue(sourceRoot, out var cached)) return cached;
        var byTail = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
        void Add(string tail, string entry)
        {
            if (!byTail.TryGetValue(tail, out var entries)) byTail[tail] = entries = [];
            entries.Add(entry);
        }
        foreach (var entry in EntriesUnder(sourceRoot))
        {
            var leaf = Path.GetFileName(entry);
            Add(leaf, entry);
            for (var at = leaf.IndexOf(EditorIdSeparator, StringComparison.Ordinal); at >= 0; at = leaf.IndexOf(EditorIdSeparator, at + 1, StringComparison.Ordinal))
                Add(leaf[(at + EditorIdSeparator.Length)..], entry);
        }
        return _entriesByTail[sourceRoot] = byTail;
    }

    private const string EditorIdSeparator = " - ";

    private bool IsAContainersDocument(string file) =>
        SourceRepositoryLayout.InAContainerGroup(Path.GetRelativePath(_sourceFolder, file), _release)
        && SourceRepositoryLayout.ContainerDocumentHeldBy(_files, PathShape.DirectoryOf(file)) == file;

    // A record with a document of its own, found as Locate finds it. A name the text contradicts is
    // stale, and the record it claims is elsewhere or gone.
    private RecordIdentity? OwnDocumentIdentity(
        string sourceRoot, PluginAddress plugin, string spelled)
    {
        var identified = IdentitiesIn(DocumentsNaming(sourceRoot, spelled), plugin.Name, spelled);
        if (identified.Count == 0)
        {
            identified = IdentitiesIn(
                DocumentsDeclaring(sourceRoot, spelled), plugin.Name, spelled);
            RememberFoundByText(plugin, spelled, [.. identified.Select(i => i.Path)]);
        }

        return TheOneHolding([.. identified.Select(i => i.Path)], spelled) is { } path
            ? identified.Single(i => i.Path == path).Identity
            : null;
    }

    private List<(string Path, RecordIdentity Identity)> IdentitiesIn(
        IEnumerable<string> documentPaths, string pluginFileName, string spelled)
    {
        var identified = new List<(string, RecordIdentity)>();
        foreach (var documentPath in documentPaths)
        {
            if (DocumentText.TextIfPresent(_files, documentPath) is not { } text) continue;
            var relativePath = Path.GetRelativePath(_sourceFolder, documentPath);
            if (ReadableDocumentAt(relativePath, text, pluginFileName) is not { } document) continue;
            if (!FormKeyComparer.Instance.Equals(document.FormKey, spelled)) continue;

            // A path-ambiguous group's document names its own type, and that name is the codec's
            // rather than the schema's table, so the codec maps it to one.
            if ((SourceRepositoryLayout.RecordTypeOf(relativePath, _release)
                 ?? RecordTypes.For(_release).RecordTypeNamed(document.RecordType))
                is not { } recordType)
            {
                continue;
            }
            identified.Add((documentPath, new RecordIdentity(spelled, recordType, document.EditorId)));
        }
        return identified;
    }

    private string? ComputedFlatPath(PluginAddress plugin, RecordIdentity identity)
    {
        try
        {
            return Path.Combine(
                _sourceFolder,
                SourceRepositoryLayout.FlatPathFor(plugin.Name, identity.RecordType, identity.FormKey, identity.EditorId, _release));
        }
        catch (NotSupportedException)
        {
            // Not flat: a container, or a child with no top-level group of its own.
            return null;
        }
    }

    // The one named for the FormKey, else one whose text declares it under any other name: a hand
    // move can rename a document, and the name alone reads a live record as deleted.
    private string? OwnDocumentUnder(
        IReadOnlyList<string> scanRoots, PluginAddress plugin, string formKey, bool byText)
    {
        if (CanonicalFormKey.Of(formKey) is not { } canonical) return null;
        formKey = canonical;
        var roots = scanRoots.Where(_files.DirectoryExists).ToList();
        var documents = roots
            .SelectMany(root => DocumentsNaming(root, formKey))
            .Where(_files.FileExists)
            .ToList();
        if (documents.Count == 0 && RememberedFoundByText(plugin, formKey) is { } found)
            documents = [found];
        if (documents.Count == 0 && byText)
        {
            documents = [.. DocumentsDeclaring(Path.Combine(_sourceFolder, SourceRepositoryLayout.RootFor(plugin.Name)), formKey)
                .Where(document => roots.Exists(root => IsUnder(root, document)))];
            RememberFoundByText(plugin, formKey, documents);
        }

        return TheOneHolding(documents, formKey);
    }

    // A document holds the record at its root once, and once more for every embedded child carrying
    // the same key, as the whole read claims them.
    private string? TheOneHolding(IReadOnlyList<string> documents, string formKey) =>
        OneDocumentPerFormKey.TheOne(
            [.. documents.SelectMany(document => Enumerable.Repeat(document, 1 + ChildrenCarrying(document, formKey)))],
            formKey, _sourceFolder);

    // An unreadable candidate counts none: the only one is the file a Remove deletes and a read stops
    // on, and one of several stops as ambiguous.
    private int ChildrenCarrying(string document, string formKey)
    {
        try
        {
            return DocumentText.BytesIfPresent(_files, document) is { } bytes
                ? DocumentTokens.FormKeysIn(bytes, _release).Count(key => key.Position == FormKeyPosition.Embedded && FormKeyComparer.Instance.Equals(key.FormKey, formKey))
                : 0;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return 0;
        }
    }

    // Every read that finds a document by its text remembers it, so no put later in this operation
    // misses it by name and writes a second document beside it.
    private void RememberFoundByText(PluginAddress plugin, string formKey, List<string> documents)
    {
        if (documents.Count == 1) _foundByText[(plugin, formKey)] = documents[0];
    }

    private string? RememberedFoundByText(PluginAddress plugin, string formKey) =>
        _foundByText.TryGetValue((plugin, formKey), out var found) && _files.FileExists(found) ? found : null;

    internal static bool IsUnder(string directory, string path) =>
        path.StartsWith(directory + Path.DirectorySeparatorChar, FilePaths.Comparison);

    internal static bool IsOrIsUnder(string directory, string path) =>
        string.Equals(directory, path, FilePaths.Comparison) || IsUnder(directory, path);

    internal static bool Overlaps(string one, string other) => IsOrIsUnder(one, other) || IsUnder(other, one);

    /// <summary>Where the tree puts the cell <paramref name="identity"/> names, or null when nothing
    /// holds it. Only the repository reads block directories back (ADR-0014). A
    /// worldspace document declaring no FormKey throws.</summary>
    internal CellPlacement? CellPlacementOf(PluginAddress plugin, RecordIdentity identity)
    {
        if (Locate(plugin, identity) is not { } unit) return null;

        // A worldspace's own top cell is inlined in the worldspace's document, so it has a worldspace
        // above it and no numbered block to be at.
        if (unit.IsEmbedded) return CellPlacement.TopCellOf(unit.OwnerFormKey);

        var path = new LayoutPath(unit.RelativePath);
        if (path.UnderGroupBlockLevels) return new CellPlacement(null, null, null, null, null, IsInterior: true);
        if (!path.UnderWorldspaceBlockLevels) return null;

        var worldspaceDocument = SourceRepositoryLayout.ContainerDocumentHeldBy(_files, Path.Combine(_sourceFolder, path.WorldspaceDirectory));
        var worldspaceText = DocumentText.TextIfPresent(_files, worldspaceDocument)
            ?? throw SourceStopException.UnreadableIn(_sourceFolder, worldspaceDocument, "it is missing");
        var worldspace = DocumentText.FormKeyDeclaredIn(worldspaceText, worldspaceDocument, plugin.Name)
            ?? throw SourceStopException.UnreadableIn(
                _sourceFolder, worldspaceDocument,
                $"it {DocumentText.WhyNoFormKey(worldspaceText)}, so the worldspace its exterior cells sit in is unknown");

        var (blockX, blockY) = Coordinates(path.BlockFolderName);
        var (subX, subY) = Coordinates(path.SubBlockFolderName);
        return new CellPlacement(worldspace, blockX, blockY, subX, subY, IsInterior: false);
    }

    internal string? CellFormKeyAt(PluginAddress plugin, string worldspace, int x, int y)
    {
        if (FindOwnUnit(Path.Combine(_sourceFolder, SourceRepositoryLayout.RootFor(plugin.Name)), plugin, worldspace) is not { } worldspaceDocument)
            return null;
        var placement = CellPlacement.AtGrid(worldspace, x, y);
        var subBlock = Path.Combine(
            PathShape.DirectoryOf(worldspaceDocument),
            SourceRepositoryLayout.BlockLevelName(placement.BlockX, placement.BlockY), SourceRepositoryLayout.BlockLevelName(placement.SubX, placement.SubY));
        if (!_files.DirectoryExists(subBlock)) return null;
        foreach (var document in _files.DirectoriesIn(subBlock).Select(cell => SourceRepositoryLayout.ContainerDocumentHeldBy(_files, cell)))
        {
            if (!_files.FileExists(document)) continue;
            var text = _files.ReadAllText(document);
            if (!Document.TryRead(text, out var cell, out var why))
                throw SourceStopException.UnreadableIn(_sourceFolder, document, $"it is no JSON document: {why}");
            if (cell.Grid == (x, y)) return DocumentText.FormKeyDeclaredIn(text, document, plugin.Name);
        }
        return null;
    }

    // "<x>, <y>", as the whole-mod serializer names a block level's directory. Null coordinates for
    // any other name: a tree something else restructured says nothing about a grid.
    private static (int? X, int? Y) Coordinates(string folderName)
    {
        var parts = folderName.Split(',', 2);
        return parts.Length == 2
               && int.TryParse(parts[0].Trim(), System.Globalization.CultureInfo.InvariantCulture, out var x)
               && int.TryParse(parts[1].Trim(), System.Globalization.CultureInfo.InvariantCulture, out var y)
            ? (x, y)
            : (null, null);
    }

    internal SourceUnit Unit(string fullPath, string ownerFormKey, string? ownerRecordType, bool isEmbedded) =>
        new(fullPath, Path.GetRelativePath(_sourceFolder, fullPath), ownerFormKey, ownerRecordType, isEmbedded,
            SourceRepositoryLayout.InAContainerGroup(Path.GetRelativePath(_sourceFolder, fullPath), _release));

    // Matches the FormKey alone, never the EditorID, which a caller may hold stale mid-rename. Every
    // directory-per-record group is searched, since a cell's directory sits in its own group's blocks
    // or inside its worldspace's.
    internal string? FindOwnUnit(string sourceRoot, PluginAddress plugin, string formKey, bool byText = true) =>
        OwnDocumentUnder(
            [.. GroupFolders.For(_release).DirectoryPerRecordFolders
                .Select(groupFolder => Path.Combine(sourceRoot, groupFolder))],
            plugin, formKey, byText);

    // One listing per scan root turns a whole-mod pass from O(records × tree) into O(tree).
    private string[] EntriesUnder(string scanRoot)
    {
        if (_entriesByScanRoot.TryGetValue(scanRoot, out var cached)) return cached;
        var entries = _entriesByScanRoot.FirstOrDefault(listed => IsUnder(listed.Key, scanRoot)).Value is { } above
            ? [.. above.Where(entry => IsUnder(scanRoot, entry))]
            : _files.EntriesUnder(scanRoot).ToArray();
        _entriesByScanRoot[scanRoot] = entries;
        return entries;
    }

    // Every verb that writes calls this: the listing, owner and file maps describe a tree this
    // repository has just changed. A document found by its text stays found until a write moves it.
    internal void Forget()
    {
        _entriesByScanRoot.Clear();
        _entriesByTail.Clear();
        _scansBySourceRoot.Clear();
        _scansByKey.Clear();
        foreach (var gone in _foundByText.Where(found => !_files.FileExists(found.Value)).Select(found => found.Key).ToList())
            _foundByText.Remove(gone);
        _filesByPlugin.Clear();
    }

    // Past a few keys, one whole scan costs less than the next keys' scans would.
    private const int KeyScansBeforeAWholeScan = 3;

    private TreeScan.OwnerDocument? DocumentHolding(string sourceRoot, string formKey) =>
        ScanFor(sourceRoot, formKey).DocumentHolding(formKey);

    private List<string> DocumentsDeclaring(string sourceRoot, string formKey) =>
        ScanFor(sourceRoot, formKey).DocumentsDeclaring(formKey);

    private TreeScan ScanFor(string sourceRoot, string formKey)
    {
        if (_scansBySourceRoot.TryGetValue(sourceRoot, out var whole)) return whole;
        if (_scansByKey.TryGetValue((sourceRoot, formKey), out var keyed)) return keyed;
        var listed = _files.DirectoryExists(sourceRoot) ? EntriesUnder(sourceRoot) : [];
        if (_scansByKey.Keys.Count(key => key.SourceRoot == sourceRoot) < KeyScansBeforeAWholeScan)
            return _scansByKey[(sourceRoot, formKey)] = new TreeScan(sourceRoot, _release, formKey, listed, _files);
        return _scansBySourceRoot[sourceRoot] = new TreeScan(sourceRoot, _release, onlyKey: null, listed, _files);
    }

    internal SourceDocument? ContainerDocument(
        PluginAddress plugin, RecordIdentity identity)
    {
        if (Locate(plugin, identity) is not { } unit || !_files.FileExists(unit.FullPath)) return null;
        var text = Encoding.UTF8.GetString(DocumentText.StripUtf8Bom(_files.ReadAllBytes(unit.FullPath)));

        if (!unit.IsEmbedded)
            return new SourceDocument(identity.FormKey, identity.RecordType, identity.EditorId, text);

        if (IdentityOf(plugin, unit.OwnerFormKey) is not { } owner)
        {
            throw SourceStopException.Unreadable(
                $"{unit.RelativePath} carries {identity.FormKey}, but {unit.OwnerFormKey} names no document of its own.");
        }
        return new SourceDocument(owner.FormKey, owner.RecordType, owner.EditorId, text);
    }

    internal DocumentContainment? ContainerOf(
        PluginAddress plugin, RecordIdentity identity)
    {
        if (Locate(plugin, identity) is not { } unit) return null;
        if (!unit.IsEmbedded) return FiledContainerOf(unit, plugin);
        var owner = ContainerDocument(plugin, identity)
            ?? throw SourceStopException.Unreadable($"{unit.RelativePath} could not be read.");

        if (!Document.TryRead(owner.Body, out var document, out var why))
            throw SourceStopException.UnreadableIn(_sourceFolder, unit.FullPath, $"it is no JSON document: {why}");
        return new ContainerDocuments(_release).ContainmentOf(owner.RecordType, document, identity.FormKey);
    }

    // The container whose directory holds the slot folder a record's own file sits in.
    private DocumentContainment? FiledContainerOf(SourceUnit unit, PluginAddress plugin)
    {
        if (SourceRepositoryLayout.FiledIn(unit.RelativePath, _release) is not var (directory, slot)) return null;
        var document = SourceRepositoryLayout.ContainerDocumentHeldBy(_files, Path.Combine(_sourceFolder, directory));
        var text = DocumentText.TextIfPresent(_files, document)
            ?? throw SourceStopException.UnreadableIn(_sourceFolder, document, $"it is missing, so the record {unit.RelativePath} holds has no container");
        var relativePath = Path.GetRelativePath(_sourceFolder, document);
        var container = DocumentAt(relativePath, text, plugin.Name)
            ?? throw SourceStopException.UnreadableIn(_sourceFolder, document, $"it {DocumentText.WhyNoFormKey(text)}, so the record {unit.RelativePath} holds has no container");
        return new DocumentContainment(container.FormKey, container.RecordType, slot);
    }

    /// <summary>Every document one plugin's tree holds right now, each as the record at its root. An
    /// embedded child belongs to its owner's document; answers with the child's own text.</summary>
    internal IReadOnlyList<SourceDocument> ReadAll(PluginAddress plugin)
    {
        var root = SourceRepositoryLayout.RootIn(_sourceFolder, plugin.Name);
        if (!_files.DirectoryExists(root)) return [];

        var documents = new List<SourceDocument>();
        foreach (var path in _files.FilesIn(root, $"*{SourceRepositoryLayout.JsonSuffix}", SearchOption.AllDirectories))
        {
            if (DocumentText.BytesIfPresent(_files, path) is not { } bytes) continue;
            var text = Encoding.UTF8.GetString(bytes);
            var relativePath = Path.GetRelativePath(_sourceFolder, path);
            RequireParsedFormKey(relativePath, text, plugin.Name);
            if (ReadableDocumentAt(relativePath, text, plugin.Name) is not { } document) continue;
            if (DocumentTokens.EditorIdsIn(Encoding.UTF8.GetBytes(text)).Contains(null))
            {
                throw SourceStopException.UnreadableIn(
                    _sourceFolder, path, $"a child it embeds has an '{RecordMembers.EditorId}' that is not a string");
            }
            documents.Add(document);
        }
        return documents;
    }

    internal void RequireParsedFormKey(string relativePath, string text, string pluginFileName)
    {
        if (!SourceRepositoryLayout.CarriesNoRecord(relativePath)
            && DocumentText.UnparsedFormKeyIn(text, relativePath, pluginFileName) is { } spelled)
        {
            throw SourceStopException.UnreadableIn(
                _sourceFolder, Path.Combine(_sourceFolder, relativePath), $"it declares {spelled}, which is no FormKey");
        }
    }

    // Null for a file that holds no record: metadata, or a document naming no FormKey or type. An
    // EditorID that is no string reads as none, since history may hold one (ADR-0007).
    internal SourceDocument? DocumentAt(string relativePath, string text, string pluginFileName)
    {
        if (Declared(relativePath, text, pluginFileName) is not var (formKey, recordType, editorId)) return null;
        return new SourceDocument(formKey, recordType, editorId.WhyUnreadable is null ? editorId.EditorId : null, text);
    }

    // DocumentAt for the tree as it stands, which refuses an EditorID that is no string.
    private SourceDocument? ReadableDocumentAt(string relativePath, string text, string pluginFileName) =>
        Declared(relativePath, text, pluginFileName) is var (formKey, recordType, editorId)
            ? new SourceDocument(
                formKey, recordType,
                SourceTreeDocuments.RequireReadable(_sourceFolder, editorId, Path.Combine(_sourceFolder, relativePath), formKey), text)
            : null;

    private (string FormKey, string RecordType, EditorIdRead EditorId)? Declared(
        string relativePath, string text, string pluginFileName)
    {
        if (SourceRepositoryLayout.CarriesNoRecord(relativePath)) return null;

        if (DocumentText.FormKeyDeclaredIn(text, relativePath, pluginFileName)
            is not { } formKey)
            return null;

        var recordType = SourceRepositoryLayout.RecordTypeOf(relativePath, _release)
                         ?? DocumentTokens.RootStringIn(text, LoquiUnions.UnionTypeDiscriminator);
        return recordType == null ? null : (formKey, recordType, DocumentTokens.EditorIdIn(text));
    }

    internal PluginSourceFiles FilesOf(PluginAddress plugin)
    {
        if (!_filesByPlugin.TryGetValue(plugin, out var files))
            _filesByPlugin[plugin] = files = WorkingTreeFiles(plugin);
        return files;
    }

    private PluginSourceFiles WorkingTreeFiles(PluginAddress plugin)
    {
        var root = SourceRepositoryLayout.RootIn(_sourceFolder, plugin.Name);
        if (!_files.DirectoryExists(root)) return new PluginSourceFiles([], null);

        var files = new List<TreeFile>();
        foreach (var path in _files.FilesIn(root, "*", SearchOption.AllDirectories))
        {
            var relativePath = Path.GetRelativePath(_sourceFolder, path);
            if (RawBytesOrNull(path) is not { } content)
                return new PluginSourceFiles([], relativePath);
            files.Add(new TreeFile(relativePath, content));
        }
        return new PluginSourceFiles(Ordered(files), null);
    }

    private static IReadOnlyList<TreeFile> Ordered(IEnumerable<TreeFile> files) =>
        [.. files.OrderBy(file => file.RelativePath, StringComparer.Ordinal)];

    // Never exclusive owners of the file: it may have been deleted, moved or locked since the listing.
    private byte[]? RawBytesOrNull(string path)
    {
        try
        {
            return _files.ReadAllBytes(path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }
}
