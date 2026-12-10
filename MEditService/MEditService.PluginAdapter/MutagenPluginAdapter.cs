using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter.Repair;
using MEditService.RepositoriesLib;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Binary.Headers;
using Mutagen.Bethesda.Plugins.Binary.Parameters;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Strings;
using Mutagen.Bethesda.Strings.DI;
using Noggog;

namespace MEditService.PluginAdapter;

/// <summary>A mod opened for reading, disposed when the caller is done with its bytes. Internal:
/// the live mod is the adapter's own, and the port answers in documents and facts.</summary>
internal interface ILoadedMod : IDisposable
{
    IModGetter Getter { get; }
}

/// <summary>The one implementation: Mutagen's own mod factory and write builder, reached by the
/// release the caller passed and never by a game this code names.</summary>
public sealed class MutagenPluginAdapter(TimeProvider timeProvider) : IPluginAdapter
{
    private readonly PluginFileHashes _hashes = new(timeProvider);
    private readonly RecentPluginMemo<PluginRecordFacts> _facts = new(timeProvider, capacity: 2);

    internal static ILoadedMod OpenForRead(
        ModPath modPath, GameRelease gameRelease, PluginStrings? strings, LoadOrderSnapshot loadOrder,
        Language language, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        Open(
            modPath, gameRelease, strings is { } named ? LocalizedStrings.ForRead(named, loadOrder, modPath, gameRelease, language) : null, loadOrder,
            pluginSourceStyles);

    // Mutagen reads a string only as a text asks for it, so a read of the header or a count of the records reads no
    // strings file.
    private static LoadedMod OpenUnstrung(ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        Open(
            modPath, loadOrder.GameRelease, LocalizedStrings.Unread(modPath, loadOrder.GameRelease, loadOrder.StringsLanguage), loadOrder,
            pluginSourceStyles);

    // The getter looks its strings up as they are read, so the folder it reads them from lives as long as it does.
    private static LoadedMod Open(
        ModPath modPath, GameRelease gameRelease, StringsRead? read, LoadOrderSnapshot? loadOrder, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles)
    {
        try
        {
            var loaded = new LoadedMod(ModFactory.ImportGetter(modPath, gameRelease, ReadParameters(read, MasterStyles.Of(modPath, loadOrder, pluginSourceStyles))), read);
            read = null;
            return loaded;
        }
        finally
        {
            read?.Dispose();
        }
    }

    // The header is read with the open: a header Mutagen cannot read is the open's failure, not a
    // throw out of the ingest that follows.
    public Answer<IPluginDocuments, PluginFailure> OpenDocuments(
        ModPath modPath,
        LoadOrderSnapshot loadOrder,
        IReadOnlyDictionary<string, RecordTableSchema> schemas,
        PluginStrings strings,
        IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        Opened<IPluginDocuments>(modPath, strings, loadOrder, pluginSourceStyles, loaded =>
        {
            var documents = new MutagenModDocuments(loaded.Getter, new PluginRecordBytes(modPath, loadOrder, pluginSourceStyles), schemas, loaded);
            _ = documents.Header;
            return documents;
        });

    public Answer<IPluginRecords, PluginFailure> OpenRecordLookup(
        RegisteredPlugin plugin,
        LoadOrderSnapshot loadOrder,
        IReadOnlyDictionary<string, RecordTableSchema> schemas,
        IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles)
    {
        var modPath = new ModPath(plugin.Path);
        var opened = Opened<Answer<IPluginRecords, PluginFailure>>(modPath, plugin.Strings, loadOrder, pluginSourceStyles, loaded =>
        {
            if (LocalizedStrings.FindMissingStringsFile(
                    loaded.Getter, modPath, plugin.Strings, loadOrder, loadOrder.GameRelease, loadOrder.StringsLanguage) is { } missing)
            {
                loaded.Dispose();
                return new PluginFailure.MissingStrings(missing);
            }
            return new ModRecordLookup(
                loaded.Getter, new PluginRecordBytes(modPath, loadOrder, pluginSourceStyles), schemas,
                () => _facts.Of(plugin.Path, MasterStyles.Fingerprint(modPath, loadOrder, pluginSourceStyles), () =>
                {
                    using var own = OpenForRead(modPath, loadOrder.GameRelease, plugin.Strings, loadOrder, loadOrder.StringsLanguage, pluginSourceStyles);
                    return PluginRecordFacts.Of(own.Getter, new PluginRecordBytes(modPath, loadOrder, pluginSourceStyles));
                }),
                loaded);
        });
        return opened.Holds(out var lookup, out var failure) ? lookup : failure;
    }

    private static Answer<T, PluginFailure> Opened<T>(
        ModPath modPath, PluginStrings strings, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles,
        Func<ILoadedMod, T> holding) =>
        Opened(() => OpenForRead(modPath, loadOrder.GameRelease, strings, loadOrder, loadOrder.StringsLanguage, pluginSourceStyles), holding);

    // The open passes to what its result holds; until it has, a failure disposes it here.
    private static Answer<T, PluginFailure> Opened<T>(Func<ILoadedMod> open, Func<ILoadedMod, T> holding)
    {
        ILoadedMod? loaded = null;
        try
        {
            return PluginFailure.Answer(() =>
            {
                loaded = open();
                var held = holding(loaded);
                loaded = null;
                return held;
            });
        }
        finally
        {
            loaded?.Dispose();
        }
    }

    public Answer<IReadOnlyList<string>, PluginFailure> StringsPlacesOf(ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings) =>
        PluginFailure.Answer(() => LocalizedStrings.PlacesOf(strings, loadOrder, modPath, loadOrder.GameRelease, loadOrder.StringsLanguage));

    public bool Exists(string pluginPath) => File.Exists(pluginPath);

    public string? HeldAt(string pluginPath) => PluginFolder.HeldAt(pluginPath);

    public IReadOnlyList<string> SetAsideIn(string folder) => PluginFolder.Replaced.In(folder);

    public IReadOnlyList<string> WrittenByCompile(RegisteredPlugin plugin, IReadOnlyList<string> paths, GameRelease gameRelease)
    {
        var modPath = new ModPath(ModKey.FromFileName(plugin.Name), plugin.Path);
        var stringsOf = LocalizedStrings.StringsFilesOf(modPath, gameRelease);
        return [.. paths.Where(path => string.Equals(path, plugin.Name, StringComparison.OrdinalIgnoreCase) || stringsOf(path))];
    }

    public string? HashOf(string pluginPath) => _hashes.Of(pluginPath);

    public string? StampOf(string pluginPath) => SettledStamp.Of(pluginPath, timeProvider);

    public PathAnswer Touching(LoadOrderSnapshot loadOrder, string path)
    {
        var full = Path.GetFullPath(path);
        var below = full.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        bool At(string file) => string.Equals(file, full, FilePaths.Comparison) || file.StartsWith(below, FilePaths.Comparison);
        bool AtOneOf(IEnumerable<StampedFile> files) => files.Any(file => At(file.Path));
        // Every plugin that reads the game's strings reads each of these.
        if (AtOneOf(loadOrder.Archives) || AtOneOf(loadOrder.StringsFiles)) return new PathAnswer.Unnamed();
        return PathAnswer.Of([.. loadOrder.Plugins
            .Where(plugin => At(plugin.Path) || AtOneOf(plugin.Strings.Archives) || AtOneOf(plugin.Strings.StringsFiles))]);
    }

    public void KeepStateOf(IReadOnlySet<string> pluginPaths)
    {
        _hashes.Keep(pluginPaths);
        _facts.Retain(pluginPaths);
    }

    public Answer<FileClaim, PluginFailure> ClaimOf(string pluginPath, GameRelease gameRelease) => PluginBinaryHash.ClaimOfFile(pluginPath, gameRelease);

    public Answer<string, PluginFailure> SetLoadFlags(OwnWriteMark mark, string pluginPath, IReadOnlyDictionary<string, bool> flags, GameRelease gameRelease)
    {
        mark.RequireFile(Path.GetFullPath(pluginPath));
        return PluginFailure.Answer(() => PluginLoadFlags.Set(pluginPath, flags, gameRelease, copy => FormIdsOutsideLimit(pluginPath, copy, gameRelease)));
    }

    private static string? FormIdsOutsideLimit(string pluginPath, string flaggedCopy, GameRelease gameRelease)
    {
        var fileName = Path.GetFileName(pluginPath);
        using var loaded = Open(new ModPath(ModKey.FromFileName(fileName), flaggedCopy), gameRelease, read: null, loadOrder: null, MasterStyles.NoneDeclared);
        if (PluginFlags.LimitOf(loaded.Getter, fileName) is not { } limit) return null;
        var outside = limit.Outside(loaded.Getter.ModKey, loaded.Getter.EnumerateMajorRecords().Select(record => record.FormKey));
        return outside.Count == 0 ? null : limit.Refusal(fileName, outside);
    }

    public Answer<IReadOnlyList<RepairPreview>, PluginFailure> RepairsOf(string pluginPath, GameRelease gameRelease) =>
        PluginFailure.Answer(() => PluginRepair.Preview(File.ReadAllBytes(pluginPath), gameRelease));

    public Answer<RepairedPlugin, PluginFailure> WriteRepaired(string pluginPath, ScratchPlugin destination, GameRelease gameRelease)
    {
        try
        {
            var original = File.ReadAllBytes(pluginPath);
            if (!PluginRepair.Repaired(original, gameRelease).Holds(out var repaired, out var refused)) return refused;
            File.WriteAllBytes(destination.PluginPath, repaired.Bytes);
            return new RepairedPlugin(destination.PluginPath, repaired.Made, original);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return new PluginFailure.Inaccessible(ex);
        }
    }

    public Answer<IReadOnlyList<TreeFile>, PluginFailure> BaselineOf(
        RegisteredPlugin plugin, RepairedPlugin written, IReadOnlyList<TreeFile> repaired, LoadOrderSnapshot loadOrder)
    {
        try
        {
            var masters = PluginBinaryWalk.MastersOf(new ModPath(ModKey.FromFileName(plugin.Name), plugin.Path), loadOrder, MasterStyles.NoneDeclared);
            var malformed = Malformations.In(written.Original, loadOrder.GameRelease)
                .GroupBy(found => found.Record.Location)
                .Select(record => new MalformedPlaceholders.Malformed(
                    masters.GetFormKey(record.First().Record.FormID, reference: false).ToString(),
                    [.. record.Select(found => found.Diagnosis.Describe())]));
            return PluginAnswer.Of(MalformedPlaceholders.In(repaired, [.. malformed], loadOrder.GameRelease));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return new PluginFailure.Inaccessible(ex);
        }
    }

    public Answer<RepairedPlugin, PluginFailure> VerifyRepaired(RepairedPlugin written, GameRelease gameRelease)
    {
        try
        {
            return PluginRepair.Unverified(written.Original, File.ReadAllBytes(written.Path), gameRelease) is { } refused ? refused : written;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return new PluginFailure.Inaccessible(ex);
        }
    }

    public Answer<PluginContent, PluginFailure> ReadContent(
        ModPath modPath, LoadOrderSnapshot loadOrder, PluginStrings strings, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        Opened(() => OpenUnstrung(modPath, loadOrder, pluginSourceStyles), loaded =>
        {
            using (loaded)
            {
                var name = modPath.ModKey.FileName.String;
                // Mutagen's game-agnostic getter carries no raw header flags and names no blueprint bit, so
                // only a game with blueprint plugins reads its header a second time.
                var blueprintFlag = GameCodecs.For(loadOrder.GameRelease).BlueprintFlag;
                var isBlueprint = blueprintFlag != 0
                    && PluginFlags.IsBlueprint(loaded.Getter, name, ModHeaderFrame.FromPath(modPath, loadOrder.GameRelease).Flags, blueprintFlag);
                var missing = LocalizedStrings.FindMissingStringsFiles(
                    loaded.Getter, modPath, strings, loadOrder, loadOrder.GameRelease, loadOrder.StringsLanguage);
                return PluginContent.Of(loaded.Getter, name, isBlueprint) with
                {
                    MissingStringsFiles = missing,
                    Description = PluginDescription.Of(modPath, loadOrder.GameRelease, loadOrder.StringsLanguage),
                };
            }
        });

    public Answer<(int Count, PluginFailure? Unreachable), PluginFailure> CountRecords(
        ModPath modPath, LoadOrderSnapshot loadOrder, IReadOnlyDictionary<PluginAddress, MasterStyle> pluginSourceStyles) =>
        Opened(() => OpenUnstrung(modPath, loadOrder, pluginSourceStyles), loaded =>
        {
            using (loaded) return OpenedPlugins.ReachableRecordCount(loaded.Getter);
        });

    public LinkAnswers LinkTargets(
        LoadOrderSnapshot loadOrder,
        RegisteredPlugin compiled,
        IReadOnlyCollection<string> formKeys)
    {
        var loaded = loadOrder.LoadOrderIndex(compiled.Key) is null ? MasterStyles.CopyOfEachFilename(loadOrder) : loadOrder.Active;

        // One mod per filename, because that is what a link cache can hold: the plugin being compiled
        // stands in for its own filename, at whatever line the load order gives that name.
        var files = loaded
            .Select(plugin => SameFile(plugin, compiled) ? compiled : plugin)
            .Append(compiled)
            .DistinctBy(plugin => plugin.Name, StringComparer.OrdinalIgnoreCase)
            .Select(plugin => new ModPath(plugin.Path))
            .ToList();
        return LoadOrderLinks.Targets(files, loadOrder, formKeys);
    }

    private static bool SameFile(RegisteredPlugin plugin, RegisteredPlugin other) =>
        plugin.Name.Equals(other.Name, StringComparison.OrdinalIgnoreCase);

    public Task<Answer<CompiledTree, PluginFailure>> ReadTreeAsync(
        IReadOnlyList<TreeFile> files,
        LoadOrderSnapshot loadOrder,
        CancellationToken cancel = default) =>
        PluginTrees.ReadTreeAsync(files, loadOrder, loadOrder.StringsLanguage, cancel);

    public Task<Answer<string, PluginFailure>> WriteFromTreeAsync(
        IReadOnlyList<TreeFile> files, ScratchPlugin destination, IReadOnlyList<string> masterOrder, LoadOrderSnapshot loadOrder,
        CancellationToken cancel = default) =>
        PluginTrees.WriteFromTreeAsync(files, destination.PluginPath, masterOrder, loadOrder, cancel);

    public Task<Answer<PluginSource, PluginFailure>> ReadSourceOfAsync(
        RegisteredPlugin plugin, LoadOrderSnapshot loadOrder, CancellationToken cancel = default) =>
        PluginTrees.ReadAsync(new ModPath(ModKey.FromFileName(plugin.Name), plugin.Path), loadOrder, plugin.Strings, loadOrder.StringsLanguage, cancel);

    public Answer<PluginDivergence?, PluginFailure> DivergenceFrom(
        string pluginFileName, string pluginFilePath, string recompiledPath, LoadOrderSnapshot loadOrder, PluginStrings strings) =>
        PluginFailure.Answer(() =>
        {
            var modPath = new ModPath(ModKey.FromFileName(pluginFileName), pluginFilePath);
            if (PluginTrees.DivergenceBetween(modPath, recompiledPath, loadOrder, strings, loadOrder.StringsLanguage) is not { } divergence)
                return null;
            var masters = PluginBinaryWalk.MastersOf(modPath, loadOrder, MasterStyles.NoneDeclared);
            IReadOnlyList<RepairPreview> causes =
            [
                .. Malformations.In(File.ReadAllBytes(pluginFilePath), loadOrder.GameRelease)
                    .Where(found => masters.GetFormKey(found.Record.FormID, reference: false) == divergence.FormKey)
                    .Select(found => found.Preview),
            ];
            return new PluginDivergence(divergence.Describe(), causes.Count > 0 ? causes : null);
        });

    public Task<Answer<PluginByteComparison, PluginFailure>> CompareBytesAsync(
        string originalPath, string recompiledPath, LoadOrderSnapshot loadOrder, CancellationToken cancel = default) =>
        PluginFailure.AnswerAsync(async () =>
        {
            var originalBytes = await File.ReadAllBytesAsync(originalPath, cancel);
            var recompiledBytes = await File.ReadAllBytesAsync(recompiledPath, cancel);
            if (originalBytes.AsSpan().SequenceEqual(recompiledBytes))
                return new PluginByteComparison(Identical: true);

            var plugin = ModKey.FromFileName(Path.GetFileName(originalPath));
            var pairing = PluginBinaryWalk.PairByFormKey(
                originalBytes, PluginBinaryWalk.MastersOf(new ModPath(plugin, originalPath), loadOrder, MasterStyles.NoneDeclared),
                recompiledBytes, PluginBinaryWalk.MastersOf(new ModPath(plugin, recompiledPath), loadOrder, MasterStyles.NoneDeclared), loadOrder.GameRelease);
            IReadOnlyList<RepairPreview> deletedRecordCauses =
            [
                .. Malformations.In(originalBytes, loadOrder.GameRelease)
                    .Where(found => found.Diagnosis.DefectClass == DeletedRecordHoldingFields.DefectClass)
                    .Select(found => found.Preview),
            ];
            var unverified = PluginBinaryWalk.FirstUnverified(pairing);
            if (PluginBinaryWalk.FindFirstSubrecordLoss(pairing.Pairs) is not { } loss)
                return new PluginByteComparison(Identical: false, DeletedRecordCauses: deletedRecordCauses.Count > 0 ? deletedRecordCauses : null, Unverified: unverified);

            IReadOnlyList<RepairPreview> causes =
            [
                .. Malformations.In(originalBytes, loadOrder.GameRelease)
                    .Where(found => found.Diagnosis.Anchor?.StartsWith($"{loss.RecordType} {loss.FormId:X8}", StringComparison.Ordinal) == true)
                    .Select(found => found.Preview),
            ];
            return new PluginByteComparison(Identical: false, loss, causes.Count > 0 ? causes : null, deletedRecordCauses.Count > 0 ? deletedRecordCauses : null, unverified);
        });

    // Mutagen's parallel import shares the form version of the record being read across threads, so a
    // field its form version shapes is read by another record's, or by none.
    internal static IMod OpenForWrite(
        ModPath modPath, GameRelease gameRelease, PluginStrings? strings = null, LoadOrderSnapshot? loadOrder = null,
        Language language = Language.English)
        => Import(modPath, gameRelease, strings, loadOrder, MasterStyles.Of(modPath, loadOrder, MasterStyles.NoneDeclared), language);

    internal static IMod OpenForWrite(
        ModPath modPath, GameRelease gameRelease, PluginStrings? strings, IReadOnlyCache<IModMasterStyledGetter, ModKey>? masterStyles,
        Language language)
        => Import(modPath, gameRelease, strings, loadOrder: null, masterStyles, language);

    // The setter resolves every string as it imports, so the folder it reads them from is done with after.
    private static IMod Import(
        ModPath modPath, GameRelease gameRelease, PluginStrings? strings, LoadOrderSnapshot? loadOrder,
        IReadOnlyCache<IModMasterStyledGetter, ModKey>? masterStyles, Language language)
    {
        using var read = strings is { } named ? LocalizedStrings.ForRead(named, loadOrder, modPath, gameRelease, language) : null;
        return ModFactory.ImportSetter(modPath, gameRelease, (ReadParameters(read, masterStyles) ?? new BinaryReadParameters()) with { Parallel = false });
    }

    private static BinaryReadParameters? ReadParameters(StringsRead? read, IReadOnlyCache<IModMasterStyledGetter, ModKey>? masterStyles) =>
        masterStyles is not null
            ? (read?.Parameters ?? new BinaryReadParameters()) with { MasterFlagsLookup = masterStyles }
            : read?.Parameters;

    internal static IMod CreateEmpty(ModKey modKey, GameRelease gameRelease)
        => ModFactory.Activator(modKey, gameRelease);


    public string PathOfEmpty(ModKey modKey, string folder) => Path.Combine(folder, modKey.FileName.String);

    public IReadOnlyList<TreeFile> EmptyTree(ModKey modKey, GameRelease gameRelease, IReadOnlyCollection<HeaderFlag> flags) =>
    [
        new TreeFile(DocumentFileNames.Root, HeaderDocument.Write(Flagged(modKey, gameRelease, flags))),
        SpriggitMeta.Of(GameCodecs.For(gameRelease), modKey, gameRelease),
    ];

    private static IMod Flagged(ModKey modKey, GameRelease gameRelease, IReadOnlyCollection<HeaderFlag> flags)
    {
        var plugin = CreateEmpty(modKey, gameRelease);
        plugin.IsMaster = flags.Contains(HeaderFlag.Master);
        plugin.IsSmallMaster = flags.Contains(HeaderFlag.Small);
        if (flags.Contains(HeaderFlag.Medium)) plugin.IsMediumMaster = true;
        return plugin;
    }

    public Answer<EmptyPluginTakeBack, PluginFailure> TakeBackEmpty(OwnWriteMark mark, ModKey modKey, string folder, string written)
    {
        mark.RequireFile(Path.GetFullPath(PathOfEmpty(modKey, folder)));
        return PluginFailure.Answer(() =>
        {
            var path = PathOfEmpty(modKey, folder);
            if (!File.Exists(path)) return EmptyPluginTakeBack.Gone;
            if (PluginBinaryHash.OfBytes(File.ReadAllBytes(path)) != written)
                return EmptyPluginTakeBack.Changed;

            File.Delete(path);
            WrittenFiles.Name(path);
            return EmptyPluginTakeBack.TakenBack;
        });
    }

    public async Task<Answer<EmptyPluginCreated, PluginFailure>> CreateAndWriteAsync(OwnWriteMark mark,
        ModKey modKey, string folder, GameRelease gameRelease, IReadOnlyCollection<HeaderFlag> flags)
    {
        var destinationPath = PathOfEmpty(modKey, folder);
        mark.RequireFile(Path.GetFullPath(destinationPath));
        if (!Directory.Exists(folder)) return PluginAnswer.Of<EmptyPluginCreated>(EmptyPluginWrite.FolderGone);
        if (HeldAt(destinationPath) is { } held) return PluginAnswer.Of(new EmptyPluginCreated(EmptyPluginWrite.FileExists, Held: held));

        var plugin = Flagged(modKey, gameRelease, flags);

        // NoModKeySync lifts Mutagen's file-name-matches-ModKey check, so the temp file needs no
        // folder of its own — nothing here can create or resurrect one. The fixed .tmp suffix
        // keeps a random plugin extension from ever landing here.
        var tempPath = TempName.FileIn(folder);
        try
        {
            TempName.RemoveLeftovers(folder);
            await WriteAsync(plugin, tempPath, noModKeySync: true);
            var written = PluginBinaryHash.OfBytes(await File.ReadAllBytesAsync(tempPath));
            File.Move(tempPath, destinationPath, overwrite: false);
            WrittenFiles.Name(destinationPath);
            return PluginAnswer.Of(new EmptyPluginCreated(EmptyPluginWrite.Written, written));
        }
        catch (IOException) when (File.Exists(destinationPath))
        {
            return PluginAnswer.Of(new EmptyPluginCreated(EmptyPluginWrite.FileExists, Held: Path.GetFileName(destinationPath)));
        }
        catch (DirectoryNotFoundException) when (!Directory.Exists(folder))
        {
            return PluginAnswer.Of<EmptyPluginCreated>(EmptyPluginWrite.FolderGone);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return new PluginFailure.Inaccessible(ex);
        }
        finally
        {
            if (File.Exists(tempPath)) File.Delete(tempPath);
        }
    }

    /// <summary>Bytes written in place, with no temp file or rename. A mod read from a source tree has
    /// no header masters (ADR-0008), so it needs <paramref name="masterOrder"/>, and their
    /// <paramref name="masterStyles"/> where masters carry one.</summary>
    internal static async Task WriteAsync(
        IMod plugin,
        string destinationPath,
        IReadOnlyList<string>? masterOrder = null,
        IReadOnlyCache<IModMasterStyledGetter, ModKey>? masterStyles = null,
        string? stringsFolder = null,
        bool noModKeySync = false)
    {
        var masters = masterOrder is null
            ? plugin.MasterReferences.Select(reference => reference.Master).ToList()
            : masterOrder.Select(name => ModKey.FromFileName(name)).ToList();
        var parameters = new BinaryWriteParameters
        {
            MastersListOrdering = new MastersListOrderingByLoadOrder(masters),
            LowerRangeDisallowedHandler = ALowerRangeDisallowedHandlerOption.AddPlaceholder(masters),
            MasterFlagsLookup = masterStyles,
            ModKey = noModKeySync ? ModKeyOption.NoCheck : ModKeyOption.ThrowIfMisaligned,
            OverriddenFormsOption = OverriddenFormsOption.Iterate,
        };

        // A caller writing to a temp file needs its own strings folder. Mutagen's write path
        // disposes whichever StringsWriter it holds, so this one is ours only on failure.
        StringsWriter? stringsWriter = null;
        try
        {
            if (stringsFolder != null && plugin.UsingLocalization)
            {
                stringsWriter = new StringsWriter(
                    plugin.GameRelease, plugin.ModKey,
                    writeDirectory: stringsFolder,
                    encodingProvider: MutagenEncoding.Default);
                parameters = parameters with { StringsWriter = stringsWriter };
                stringsWriter = null;
            }
        }
        finally
        {
            stringsWriter?.Dispose();
        }

        await Task.Run(() => plugin.WriteToBinary(destinationPath, parameters));
    }

    private sealed class LoadedMod(IModDisposeGetter inner, StringsRead? strings) : ILoadedMod
    {
        public IModGetter Getter => inner;

        public void Dispose()
        {
            inner.Dispose();
            strings?.Dispose();
        }
    }
}
