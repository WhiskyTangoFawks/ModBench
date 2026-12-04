using MEditService.Commands;

namespace MEditService.Http.Endpoints;

internal static class ChangeSignalEndpoints
{
    public static IEndpointRouteBuilder MapChangeSignalEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/signal-change", SignalChange)
            .WithName("SignalChange")
            .WithTags("LoadOrder")
            .WithDescription(
                "Says that the disk changed at the paths named, or, naming none, that mEdit is to check it. A path that " +
                "the record index reads for plugins mEdit cannot name, such as a build file or an archive, checks the disk; one it reads " +
                "nothing of is dropped. Answers once the mods of the plugins whose files are touched, or every mod at a check, are " +
                "checked for a change made outside Modbench, which GET /plugins/indexing then says of each plugin; the record index validates the plugins " +
                "touched, or every plugin, after, and announces what it re-read.")
            .Produces(204);

        app.MapPost("/own-writes", BeginOwnWrite)
            .WithName("BeginOwnWrite")
            .WithTags("LoadOrder")
            .WithDescription(
                "Says that Modbench is about to change plugin source at the absolute paths named, as a language client says it will " +
                "delete files, under an identity it chose. Until DELETE /own-writes/{id}, a change named of the plugins they touch " +
                "waits, a check passes them by, a read under way commits nothing, and a read takes a copy whose file is gone as written " +
                "away. A write not ended within a minute is read as it stands, with a warning, and again at its end.")
            .Produces(204);

        app.MapDelete("/own-writes/{id:guid}", EndOwnWrite)
            .WithName("EndOwnWrite")
            .WithTags("LoadOrder")
            .WithDescription(
                "Says that the write POST /own-writes began is on disk, whether or not it landed whole. Answers once the record " +
                "index holds the paths it named, and 404 when no write is open under the identity.")
            .Produces(204)
            .ProducesProblem(404);

        return app;
    }

    internal static IResult BeginOwnWrite(OwnWriteRequest request, BeginOwnWriteHandler handler)
    {
        handler.Begin(request.Id, request.Paths ?? []);
        return Results.NoContent();
    }

    internal static async Task<IResult> EndOwnWrite(Guid id, EndOwnWriteHandler handler, ILoggerFactory loggerFactory, CancellationToken cancel) =>
        EndpointMapping.Answered(nameof(EndOwnWrite), loggerFactory.CreateLogger(nameof(ChangeSignalEndpoints)), await handler.End(id, cancel));

    internal static IResult SignalChange(SignalChangeRequest? request, SignalChangeHandler handler)
    {
        handler.Signal(request?.Paths ?? []);
        return Results.NoContent();
    }
}

/// <summary>Paths are the absolute paths of the files the watch saw change.</summary>
internal sealed record SignalChangeRequest(IReadOnlyList<string>? Paths);

/// <summary>Id names the write to its end. Paths are the absolute paths of the files and folders it moves, deletes or writes.</summary>
internal sealed record OwnWriteRequest(Guid Id, IReadOnlyList<string>? Paths);
