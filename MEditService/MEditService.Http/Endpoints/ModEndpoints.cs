using System.Text;
using MEditService.Commands;
using MEditService.Commands.Build;
using MEditService.ModFolderAdapter;
using MEditService.SourceAdapter;

namespace MEditService.Http.Endpoints;

internal static class ModEndpoints
{
    public static IEndpointRouteBuilder MapModEndpoints(this IEndpointRouteBuilder app)
    {
        // A missing load order or git refuses the whole selection once; every other refusal is an item of
        // the answer.
        app.MapPost("/build", Build)
            .WithName("BuildMod")
            .WithTags("Mods")
            .WithDescription(
                "Runs one built-in step of each source mod's build file in the folder handed, the one its build works in: a decompile of " +
                "plugins in its source folder into their plugin source, a compile of plugins into the folder, a copy of files or folders " +
                "from its source folder into the folder, an unpack of archives of its source folder into the folder, or a pack of loose " +
                "files of the folder into archives, taking out each loose file it packed. A file written under an excluded path is " +
                "written under the exclusion mark. A mod is refused before it writes, or lands naming what failed when a read or write " +
                "stopped it part way, and each file it made. Progress is the build-progress notification.")
            .Produces<BuildResult>()
            .ProducesProblem(400)
            .ProducesProblem(500)
            .ProducesProblem(503);

        app.MapPost("/build/read-back-source", ReadBackSource)
            .WithName("ReadBackBuildSource")
            .WithTags("Mods")
            .WithDescription(
                "After a build's command step, reads back the plugin source the mod's source folder holds, as the mod's, and answers once " +
                "the record index holds it, so the next step sees what the step's program wrote. The failure says why it does not hold it.")
            .Produces<SourceReadBack>()
            .ProducesProblem(400)
            .ProducesProblem(500);

        app.MapPost("/version-in-git", VersionInGit)
            .WithName("VersionInGit")
            .WithTags("Mods")
            .WithDescription(
                "Puts each mod under git (ADR-0007): its source folder, in a repository of its own or the instance repository it sits in, holding " +
                "the plugin source of every plugin it provides, the assets it is handed, read from its folder, and the build file it is handed, " +
                "committed when asked: in a new repository to main, in the instance repository only the source folder's paths. " +
                "A mod lands or is refused whole. Progress is the version-in-git-progress notification.")
            .Produces<VersionInGitResult>()
            .ProducesProblem(400)
            .ProducesProblem(500)
            .ProducesProblem(503);

        app.MapPost("/source-folders/move-changes", SourceFolderMoveChanges)
            .WithName("SourceFolderMoveChanges")
            .WithTags("Mods")
            .WithDescription(
                "The moves that take a source mod's source folder to a new path as a rename of its mod does, then each of its files " +
                "the request names to its new name, writing nothing. Every path is absolute.")
            .Produces<SourceChanges>()
            .ProducesProblem(400)
            .ProducesProblem(409)
            .ProducesProblem(500);

        app.MapPost("/source-folders/follow-move", FollowSourceFolderMove)
            .WithName("FollowSourceFolderMove")
            .WithTags("Mods")
            .WithDescription(
                "Once a source folder has moved, what git holds of it follows: each entry the instance " +
                "repository's index holds under it, and a submodule's work tree. " +
                "Answers each file it wrote.")
            .Produces<FilesWritten>()
            .ProducesProblem(400)
            .ProducesProblem(500);

        return app;
    }

    internal static async Task<IResult> ReadBackSource(ReadBackSourceRequest req, BuildModHandler buildModHandler, CancellationToken cancel)
    {
        if (string.IsNullOrWhiteSpace(req.Mod) || string.IsNullOrWhiteSpace(req.SourceFolder))
            return EndpointMapping.BadRequest("A read-back needs a mod and its source folder.");
        return Results.Ok(new SourceReadBack(await buildModHandler.ReadBackSourceAsync(req.Mod, req.SourceFolder, cancel)));
    }

    internal static IResult SourceFolderMoveChanges(SourceFolderMoveChangesRequest req, SourceFolderMoveChangesHandler move, ILoggerFactory loggerFactory)
    {
        if (string.IsNullOrWhiteSpace(req.SourceFolder) || string.IsNullOrWhiteSpace(req.MovedTo)) return EndpointMapping.BadRequest(SourceFolderMovedRequest.NotWhole);
        return EndpointMapping.Answered(
            "Move source folder", loggerFactory.CreateLogger(nameof(ModEndpoints)), req.SourceFolder, move.Changes(req.SourceFolder, req.MovedTo, req.Files ?? []));
    }

    internal static IResult FollowSourceFolderMove(SourceFolderMovedRequest req, FollowSourceFolderMoveHandler move, ILoggerFactory loggerFactory)
    {
        if (string.IsNullOrWhiteSpace(req.SourceFolder) || string.IsNullOrWhiteSpace(req.MovedTo)) return EndpointMapping.BadRequest(SourceFolderMovedRequest.NotWhole);
        return EndpointMapping.Answered(
            "Follow source folder move", loggerFactory.CreateLogger(nameof(ModEndpoints)), req.SourceFolder, move.Follow(req.SourceFolder, req.MovedTo));
    }

    // version-in-git: the selection (commands.md, A selection is one gesture); the load order says each mod's plugins and folder.
    internal static async Task<IResult> VersionInGit(
        VersionInGitRequest req, VersionInGitHandler versionInGitHandler, ILoggerFactory loggerFactory, CancellationToken cancel)
    {
        var logger = loggerFactory.CreateLogger(nameof(ModEndpoints));
        var mods = req.Mods ?? [];
        if (mods.Count == 0)
            return EndpointMapping.BadRequest("At least one mod is required.");
        if (mods.Any(mod => string.IsNullOrWhiteSpace(mod.Name) || string.IsNullOrWhiteSpace(mod.ModFolder) || mod.SourceFolder.WhyNotWhole == SourceFolderRequest.NotWhole))
            return EndpointMapping.BadRequest(SourceFolderRequest.NotWhole);
        if (mods.Any(mod => mod.Commit is null))
            return EndpointMapping.BadRequest(ModToVersionInGitRequest.LacksCommit);
        if (mods.Any(mod => mod.SourceFolder.WhyNotWhole == SourceFolderRequest.ManifestLacksItsFile))
            return EndpointMapping.BadRequest(SourceFolderRequest.ManifestLacksItsFile);
        if (mods.Any(mod => mod.SourceFolder.WhyNotWhole == SourceFolderRequest.ManifestLacksItsText))
            return EndpointMapping.BadRequest(SourceFolderRequest.ManifestLacksItsText);
        if (mods.Any(mod => mod.SourceFolder.WhyNotWhole == SourceFolderRequest.ManifestFileIsAPath))
            return EndpointMapping.BadRequest(SourceFolderRequest.ManifestFileIsAPath);
        List<ModToVersionInGit> toVersion = [.. mods.Select(mod => new ModToVersionInGit(mod.Name, mod.ModFolder, mod.SourceFolder.ToSourceFolderContents(), mod.Commit == true))];

        return await EndpointMapping.Answered("Version in git", logger, versionInGitHandler.VersionInGitAsync(toVersion, cancel), EndpointMapping.Refusal);
    }

    // build-mod: the selection (commands.md, A selection is one gesture).
    internal static async Task<IResult> Build(BuildRequest req, BuildModHandler buildModHandler, ILoggerFactory loggerFactory, CancellationToken cancel)
    {
        var logger = loggerFactory.CreateLogger(nameof(ModEndpoints));
        var mods = req.Mods ?? [];
        if (mods.Count == 0)
            return EndpointMapping.BadRequest("At least one mod is required.");
        if (mods.Any(mod => string.IsNullOrWhiteSpace(mod.Name) || string.IsNullOrWhiteSpace(mod.SourceFolder) || string.IsNullOrWhiteSpace(mod.Folder)))
        {
            return EndpointMapping.BadRequest("Every mod needs a name, a source folder and a folder.");
        }
        List<ModToBuild> toBuild = [];
        foreach (var mod in mods)
        {
            if (mod.Step?.ToStep() is not { } step) return EndpointMapping.BadRequest(BuildStepRequest.NotOneStep);
            if (!FolderPaths.AreInTheFolder([.. mod.Exclude ?? [], .. mod.Ignore ?? [], .. mod.Step.Paths()]))
                return EndpointMapping.BadRequest("Every path a mod excludes or ignores, or its step names, is a forward-slash path in its folder.");
            toBuild.Add(new ModToBuild(mod.Name, mod.SourceFolder, mod.Folder, step) { Exclude = mod.Exclude ?? [], Ignore = mod.Ignore ?? [] });
        }
        if (string.IsNullOrWhiteSpace(req.ExclusionMark))
            return EndpointMapping.BadRequest("The mod manager's exclusion mark is required.");
        var variants = req.Archives?.Variants();
        if (req.Archives is not null && variants is null) return EndpointMapping.BadRequest(ArchiveVariantsRequest.NotOneEach);

        return await EndpointMapping.Answered(
            "Build", logger, buildModHandler.BuildAsync(toBuild, new InstanceToBuild(req.ExclusionMark, variants), cancel), EndpointMapping.Refusal);
    }
}

internal static class FolderPaths
{
    /// <summary>Each a forward-slash path that stays inside the folder.</summary>
    internal static bool AreInTheFolder(IEnumerable<string?> paths) =>
        paths.All(path => path is not null && !path.Contains('\\', StringComparison.Ordinal) && !Path.IsPathRooted(path)
            && path.Split('/').All(segment => !string.IsNullOrWhiteSpace(segment) && segment is not ("." or "..")));
}

/// <summary>A mod and the source folder a build's command step ran on.</summary>
internal sealed record ReadBackSourceRequest(string Mod, string SourceFolder);

/// <summary>Null once the record index holds the plugin source read back; otherwise why not.</summary>
internal sealed record SourceReadBack(string? Failure);

/// <summary>The mods to build with the instance's facts (ADR-0013): the exclusion mark, and the archive variants, if any.</summary>
internal sealed record BuildRequest(IReadOnlyList<BuildModRequest> Mods, string ExclusionMark, ArchiveVariantsRequest? Archives);

/// <summary>A mod, the source folder that builds it, the folder its build works in, what its folder excludes and what its
/// manifest ignores, and the step of its build file to run (ADR-0016).</summary>
internal sealed record BuildModRequest(
    string Name, string SourceFolder, string Folder, BuildStepRequest? Step, IReadOnlyList<string>? Exclude = null, IReadOnlyList<string>? Ignore = null);

/// <summary>One built-in step of a build file: exactly one of its members, each naming at least one path.</summary>
internal sealed record BuildStepRequest(
    IReadOnlyList<string>? Decompile = null, IReadOnlyList<string>? Compile = null, IReadOnlyList<string>? Copy = null,
    IReadOnlyList<ArchiveRequest>? Pack = null, IReadOnlyList<ArchiveRequest>? Unpack = null)
{
    internal const string NotOneStep =
        "Every mod names one step: a decompile, a compile, a copy, a pack or an unpack, each of at least one path, each plugin at the root.";

    internal BuildStep? ToStep() => (Decompile, Compile, Copy, Pack, Unpack) switch
    {
        ([_, ..] decompile, null, null, null, null) when AtTheRoot(decompile) => new BuildStep.Decompile(decompile),
        (null, [_, ..] compile, null, null, null) when AtTheRoot(compile) => new BuildStep.Compile(compile),
        (null, null, [_, ..] copy, null, null) => new BuildStep.Copy(copy),
        (null, null, null, [_, ..] pack, null) when pack.All(archive => archive.Files is [_, ..]) =>
            new BuildStep.Pack([.. pack.Select(archive => new ArchiveToPack(archive.Path, archive.Files))]),
        (null, null, null, null, [_, ..] unpack) when unpack.All(archive => archive.Files is [_, ..]) =>
            new BuildStep.Unpack([.. unpack.Select(archive => new ArchiveToUnpack(archive.Path, archive.Files))]),
        _ => null,
    };

    internal IEnumerable<string?> Paths() =>
        [.. Decompile ?? [], .. Compile ?? [], .. Copy ?? [], .. ArchivePaths(Pack), .. ArchivePaths(Unpack)];

    private static IEnumerable<string?> ArchivePaths(IReadOnlyList<ArchiveRequest>? archives) =>
        (archives ?? []).SelectMany(archive => (IEnumerable<string?>)[archive.Path, .. archive.Files ?? []]);

    private static bool AtTheRoot(IReadOnlyList<string?> plugins) => plugins.All(plugin => plugin?.Contains('/', StringComparison.Ordinal) == false);
}

/// <summary>An archive by its path in the mod folder, and the loose files it packs there.</summary>
internal sealed record ArchiveRequest(string Path, IReadOnlyList<string> Files);

/// <summary>The variant an archive of textures packs as, and the one every other archive packs as.</summary>
internal sealed record ArchiveVariantsRequest(ArchiveVariantRequest General, ArchiveVariantRequest Textures)
{
    internal const string NotOneEach = "Each archive variant is a BA2 or a BSA, not both.";

    /// <summary>The variants; null when either is not one BA2 or one BSA.</summary>
    internal ArchiveVariants? Variants() =>
        General?.Variant(Ba2Contents.General) is { } general && Textures?.Variant(Ba2Contents.Textures) is { } textures
            ? new ArchiveVariants(general, textures)
            : null;
}

/// <summary>A BA2 or a BSA variant.</summary>
internal sealed record ArchiveVariantRequest(Ba2VariantRequest? Ba2, BsaVariantRequest? Bsa)
{
    internal IArchiveVariant? Variant(Ba2Contents contents) => (Ba2, Bsa) switch
    {
        ({ } ba2, null) => new Ba2Variant(ba2.Version, contents, ba2.Compressed),
        (null, { } bsa) => new BsaVariant(bsa.Version, bsa.Compressed),
        _ => null,
    };
}

internal sealed record Ba2VariantRequest(uint Version, bool Compressed);

internal sealed record BsaVariantRequest(uint Version, bool Compressed);

/// <summary>The mods to version in git (ADR-0013).</summary>
internal sealed record VersionInGitRequest(IReadOnlyList<ModToVersionInGitRequest> Mods);

/// <summary>A mod by name and folder, the source folder version in git makes for it, and whether it commits.</summary>
internal sealed record ModToVersionInGitRequest(string Name, string ModFolder, SourceFolderRequest SourceFolder, bool? Commit)
{
    internal const string LacksCommit = "A mod to version in git needs commit: true to commit what it tracks, or false to leave it uncommitted.";
}

/// <summary><see cref="SourceFolderContents"/> on the wire: each file's text, and each manifest by name.</summary>
internal sealed record SourceFolderRequest(
    string Path, SourceModIn? In, IReadOnlyList<string>? Assets, string BuildFile, string? ManifestFile = null, string? Manifest = null,
    IReadOnlyList<string>? Ignored = null, string? ModFolderManifestFile = null, string? ModFolderManifest = null, bool? ModFolderManifestInInit = null)
{
    internal const string NotWhole =
        "A source folder to make needs its path, in: NewRepository or InstanceRepository, forward-slash paths in the mod folder for its assets, and its build file.";

    internal string? WhyNotWhole =>
        !string.IsNullOrWhiteSpace(Path) && In is not null && FolderPaths.AreInTheFolder(Assets ?? []) && BuildFile is not null
            ? WhyManifestIsNotWhole(ManifestFile, Manifest) ?? WhyManifestIsNotWhole(ModFolderManifestFile, ModFolderManifest)
            : NotWhole;

    internal const string ManifestLacksItsFile = "A manifest needs its file name: ManifestFile or ModFolderManifestFile is missing.";
    internal const string ManifestLacksItsText = "A manifest needs its text: Manifest or ModFolderManifest is missing.";
    internal const string ManifestFileIsAPath = "ManifestFile or ModFolderManifestFile must be a bare file name, not a path.";

    private static string? WhyManifestIsNotWhole(string? file, string? text) => (file, text) switch
    {
        (null, null) => null,
        (null, _) => ManifestLacksItsFile,
        (_, null) => ManifestLacksItsText,
        (var name, _) when !IsBareFileName(name) => ManifestFileIsAPath,
        _ => null,
    };

    private static bool IsBareFileName(string name) =>
        !string.IsNullOrWhiteSpace(name) && name is not ("." or "..") && name.IndexOfAny(['/', '\\']) < 0;

    internal SourceFolderContents ToSourceFolderContents() =>
        new(Path, In ?? throw new InvalidOperationException(NotWhole), Assets ?? [], Utf8(BuildFile), RootFileOf(ManifestFile, Manifest), Ignored,
            RootFileOf(ModFolderManifestFile, ModFolderManifest), ModFolderManifestInInit == true);

    private static RootFile? RootFileOf(string? name, string? text) => name is not null && text is not null ? new RootFile(name, Utf8(text)) : null;

    private static byte[] Utf8(string text) => new UTF8Encoding(encoderShouldEmitUTF8Identifier: false).GetBytes(text);
}

/// <summary>A source folder and where its move puts it, each an absolute path.</summary>
internal sealed record SourceFolderMovedRequest(string SourceFolder, string MovedTo)
{
    internal const string NotWhole = "The source folder and where it moves to are required.";
}

/// <summary>A source folder, where its move puts it, and each of its files the move renames, relative to it.</summary>
internal sealed record SourceFolderMoveChangesRequest(string SourceFolder, string MovedTo, IReadOnlyList<SourceMove>? Files = null);
