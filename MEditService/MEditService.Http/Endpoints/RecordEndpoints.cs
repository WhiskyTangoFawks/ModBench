using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.Commands;
using MEditService.Commands.Edits;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;

namespace MEditService.Http.Endpoints;

internal static class RecordEndpoints
{
    internal const string PlacedReading =
        "A copy sits at its file in plugin source, with VS Code's unsaved text in its place, else at its rendered document. A copy " +
        "whose rendered document names the symbol nowhere sits at its own FormKey, and at the start of the text where the document " +
        "holds no FormKey, such as a plugin header, for a script, a file or a plugin; one whose file names it nowhere is left out. Each range is by line and character as VS Code " +
        "counts them. Why each copy that could not be placed was left out. Answers only once the record index is ready.";

    public static IEndpointRouteBuilder MapRecordEndpoints(this IEndpointRouteBuilder app, ILoggerFactory loggerFactory)
    {
        var logger = loggerFactory.CreateLogger(nameof(RecordEndpoints));

        app.MapGet("/records", (
            IQueries svc, CancellationToken cancel,
            string? plugin,
            string[]? type,
            string? search,
            CancellationToken aborted,
            string? origin = null,
            int limit = 50,
            int offset = 0) =>
        {
            if (logger.IsEnabled(LogLevel.Information))
            {
                logger.LogInformation("Received GetRecords for {Plugin} ({Origin}) {Types} {Search}", plugin, origin, type, search);
            }
            if (!EndpointMapping.OptionalPluginAt(plugin, origin, out var address, out var refused)) return refused;
            return EndpointMapping.Ok(svc.GetRecords(type is { Length: > 0 } ? type : null, address, search, limit, offset, cancel));
        })
        .WithName("GetRecords")
        .WithTags("Records")
        .Produces<PagedResult<RecordSummary>>()
        .ProducesProblem(400)
        .ProducesProblem(503);

        app.MapPost("/records/select", (SelectRequest request, IQueries svc, CancellationToken cancel) =>
        {
            if (logger.IsEnabled(LogLevel.Information))
            {
                logger.LogInformation("Received SelectRecords with {Sql}", request.Sql);
            }
            if (NamedTwice(request.Active) is { } twice) return twice;
            return EndpointMapping.Answered(svc.SelectRows(request.Sql, request.Active, cancel), rows => new SelectedRowLines(rows));
        })
        .WithName("SelectRecords")
        .WithTags("Records")
        .Produces<string>(StatusCodes.Status200OK, SelectedRowLines.ContentType)
        .ProducesProblem(400)
        .ProducesProblem(503);

        app.MapPost("/names/resolve", (ResolveNamesRequest request, IQueries svc, CancellationToken cancel) =>
        {
            if (logger.IsEnabled(LogLevel.Information))
            {
                logger.LogInformation("Received ResolveNames for {Count} names", request.Names.Count);
            }
            if (NamedTwice(request.Active) is { } twice) return twice;
            return EndpointMapping.Ok(svc.ResolveNames(request.Names, request.Active, cancel));
        })
        .WithName("ResolveNames")
        .WithTags("Records")
        .Produces<IReadOnlyList<NamedObject>>()
        .ProducesProblem(400)
        .ProducesProblem(503);

        app.MapGet("/records/{formKey}/owners", (string formKey, IQueries svc, CancellationToken cancel) =>
        {
            if (logger.IsEnabled(LogLevel.Information))
            {
                logger.LogInformation("Received GetRecordOwners for {FormKey}", formKey);
            }
            var asked = Uri.UnescapeDataString(formKey);
            return EndpointMapping.Answered(svc.GetRecordOwners([asked], cancel), owners => Results.Ok(owners[asked]));
        })
        .WithName("GetRecordOwners")
        .WithTags("Records")
        .Produces<IReadOnlyList<PluginAddress>>()
        .ProducesProblem(503);

        app.MapPost("/records/holders", (RecordHoldersRequest request, IQueries svc, CancellationToken cancel) =>
        {
            if (request.FormKeys is not { Count: > 0 } formKeys || formKeys.Any(string.IsNullOrWhiteSpace))
                return EndpointMapping.BadRequest("At least one FormKey is required.");
            if (logger.IsEnabled(LogLevel.Information))
            {
                logger.LogInformation("Received GetRecordHolders for {Count} records", formKeys.Count);
            }
            return EndpointMapping.Ok(svc.GetRecordHolders(formKeys, cancel));
        })
        .WithName("GetRecordHolders")
        .WithSummary("Each record, by its FormKey as asked, with every active plugin that holds a copy.")
        .WithTags("Records")
        .Produces<IReadOnlyList<RecordHolders>>()
        .ProducesProblem(400)
        .ProducesProblem(503);

        app.MapPost("/records/containers", (RecordContainersRequest request, IQueries svc, CancellationToken cancel) =>
            request.Copies is not { Count: > 0 } copies ? EndpointMapping.BadRequest("At least one record is required.")
            : AddressProblem(copies) ?? EndpointMapping.Ok(svc.GetContainers(copies, cancel)))
        .WithName("GetContainers")
        .WithSummary("Of the copies, in the order asked, each that can hold a child record.")
        .WithTags("Records")
        .Produces<IReadOnlyList<RecordAt>>()
        .ProducesProblem(400)
        .ProducesProblem(503);

        app.MapGet("/records/{formKey}/compare", (string formKey, IQueries svc, CancellationToken cancel) =>
        {
            if (logger.IsEnabled(LogLevel.Information))
            {
                logger.LogInformation("Received CompareRecord for {FormKey}", formKey);
            }
            var decoded = Uri.UnescapeDataString(formKey);
            return EndpointMapping.Answered(
                svc.GetCompare(decoded, null, cancel), result => result is null ? Results.NotFound() : Results.Ok(result));
        })
        .WithName("CompareRecord")
        .WithTags("Records")
        .Produces<CompareResult>()
        .ProducesProblem(404)
        .ProducesProblem(503);

        app.MapPost("/records/{formKey}/compare", (string formKey, CopyText copy, IQueries svc, CancellationToken cancel) =>
            CompareRecord(Uri.UnescapeDataString(formKey), copy, svc, cancel))
        .WithName("CompareRecordWithText")
        .WithSummary("One record as every active plugin has it, one plugin's copy read from the document text given.")
        .WithDescription(
            "The named plugin's column, and the conflict states, are read from the text whether or not that plugin " +
            "is active. The text is the document carrying the record: its own, or an embedded child's container's. " +
            "Text that is no record document, or does not carry the record, is a column that could not be parsed. " +
            "Alone, that column is the only one, with no conflict state. Nothing is stored.")
        .WithTags("Records")
        .Produces<CompareResult>()
        .ProducesProblem(400)
        .ProducesProblem(404)
        .ProducesProblem(503);

        app.MapPost("/records/compare", (CompareRecordsRequest request, IQueries svc, CancellationToken cancel) =>
            CompareRecords(request.Copies ?? [], svc, cancel))
        .WithName("CompareRecords")
        .WithSummary("Several records side by side: one column per copy, in the order given, with no conflict state.")
        .WithDescription(
            "A copy's DocumentText, when given, is the document carrying that column's record, read whether or not " +
            "its plugin is active; the copy is otherwise the one its plugin holds.")
        .WithTags("Records")
        .Produces<CompareRecordsAnswer>()
        .ProducesProblem(400)
        .ProducesProblem(503);

        app.MapPost("/records/copy-states", (CopyStatesRequest request, IQueries svc, CancellationToken cancel) =>
            CopyStates(request, svc, cancel))
        .WithName("CompareCopyStates")
        .WithSummary("Many records' copies, each with its state against the master, in one call.")
        .WithDescription(
            "Given a plugin, each record's stack holds that plugin and its masters, as xEdit's cleaning loads them; " +
            "given none, the active load order. In a build, active is its active plugins in load order, which take the load order's place. " +
            "A record no plugin of the stack holds has no copy. " +
            "The answer holds no fields and no resolved links.")
        .WithTags("Records")
        .Produces<List<RecordCopyStates>>()
        .ProducesProblem(400)
        .ProducesProblem(503);

        app.MapGet("/plugin-source/record", (string? path, IQueries svc) =>
        {
            if (path is null || !Path.IsPathFullyQualified(path))
                return EndpointMapping.BadRequest("Name the file by its absolute path.");
            return EndpointMapping.Answered(svc.GetRecordOfFile(path), file => file switch
            {
                RecordOfFileAnswer.Holds holds => Results.Ok(holds.Record),
                RecordOfFileAnswer.HoldsNone => Results.NoContent(),
                RecordOfFileAnswer.Refused refused => Results.Problem(refused.Why, statusCode: 422),
                _ => throw new UnreachableException(),
            });
        })
        .WithName("GetRecordOfFile")
        .WithDescription(
            "The record whose own document the file at an absolute path is, read from the file's text: its plugin and " +
            "FormKey. No content when the file holds no record. A file that cannot be read as a " +
            "record's own document refuses, saying why.")
        .WithTags("Records")
        .Produces<RecordAt>()
        .Produces(204)
        .ProducesProblem(400)
        .ProducesProblem(422)
        .ProducesProblem(503);

        app.MapPost("/plugin-source/names", (PluginSourceNamesRequest request, IQueries svc, CancellationToken cancel) =>
        {
            if (request.Path is { } path && !Path.IsPathFullyQualified(path))
                return EndpointMapping.BadRequest("Name the file by its absolute path.");
            if (request.At is < 0 || request.At > request.Text.Length)
                return EndpointMapping.BadRequest($"The offset {request.At} is outside the text.");
            return EndpointMapping.Ok(svc.GetPluginSourceNames(request.Path, request.Text, request.At, cancel));
        })
        .WithName("GetPluginSourceNames")
        .WithDescription(
            "The names a document's text holds, and where each sits, by the text's own character offsets: each record's " +
            "FormKey, the plugin inside it, and the Papyrus scripts, files, references and EditorID it names. With an " +
            "offset, the names at it. The text is the caller's, saved or not; with a path, the text is that file's, and a " +
            "file no plugin's source holds holds none.")
        .WithTags("Records")
        .Produces<IReadOnlyList<DocumentName>>()
        .ProducesProblem(400)
        .ProducesProblem(503);

        app.MapPost("/records/{formKey}/references-in-active-or-compiled-plugins", (string formKey, ReferencesRequest request, IQueries svc, CancellationToken cancel) =>
        {
            if (logger.IsEnabled(LogLevel.Information))
            {
                logger.LogInformation("Received {Operation} for {FormKey}", nameof(IQueries.GetReferencesInActiveOrCompiledPlugins), formKey);
            }
            if (NamedTwice(request.Active) is { } twice) return twice;
            return EndpointMapping.Ok(svc.GetReferencesInActiveOrCompiledPlugins(Uri.UnescapeDataString(formKey), request.Active, cancel));
        })
        .WithName("GetReferencesInActiveOrCompiledPlugins")
        .WithTags("Records")
        .Produces<IReadOnlyList<ReferenceResult>>()
        .ProducesProblem(400)
        .ProducesProblem(503)
        .ProducesProblem(500);

        app.MapGet("/records/{formKey}/placed-references", (string formKey, IQueries svc, CancellationToken cancel) =>
            EndpointMapping.Ok(svc.GetPlacedReferences(Uri.UnescapeDataString(formKey), cancel)))
        .WithName("GetPlacedReferences")
        .WithTags("Records")
        .WithDescription(
            "Each copy, in an active or compiled plugin, that references the record, at its document: its file in plugin source, " +
            "with VS Code's unsaved text in its place, else its rendered document. Each range names the record, with its quotes, " +
            "by line and character as VS Code counts them; where a rendered document names it nowhere, the range is the copy's own " +
            "FormKey. Why each copy that could not be placed " +
            "was left out. Answers only once the record index is ready.")
        .Produces<PlacedReferences>()
        .ProducesProblem(503)
        .ProducesProblem(500);

        app.MapGet("/script-names/{name}/references", (string name, IQueries svc, CancellationToken cancel) =>
            EndpointMapping.Ok(svc.GetScriptReferences(name, cancel)))
        .WithName("GetScriptReferences")
        .WithTags("Records")
        .WithDescription(
            "Each copy, in an active plugin or one with plugin source, that attaches the Papyrus script of that name in any " +
            "case, with the member paths that name it. Answers only once the record index is ready. Each says whether its " +
            "plugin has plugin source, which a rename changes, and why each copy that may attach it went unread.")
        .Produces<MemberReferences>()
        .ProducesProblem(503);

        app.MapGet("/script-names/{name}/placed-references", (string name, IQueries svc, CancellationToken cancel) =>
            EndpointMapping.Ok(svc.GetPlacedScriptReferences(name, cancel)))
        .WithName("GetPlacedScriptReferences")
        .WithTags("Records")
        .WithDescription(
            "Each copy, in an active or compiled plugin, that attaches the Papyrus script of that name in any case, at its " +
            "document, by each range that names it. " + PlacedReading + " Each copy that may attach it and went unread is left out.")
        .Produces<PlacedReferences>()
        .ProducesProblem(503)
        .ProducesProblem(500);

        app.MapPost("/script-names/rename-source-changes", ScriptRenameSourceChanges)
        .WithName("ScriptRenameSourceChanges")
        .WithTags("Records")
        .WithDescription(
            "Over the unsaved documents mEdit holds, the text of each plugin source document renaming the Papyrus script " +
            "changes: every member that names the script takes the new name, writing nothing. Each copy that cannot follow, " +
            "in a plugin with no plugin source or whose document does not name the script where the record index says, is " +
            "left behind, saying why.")
        .Produces<ScriptRenameSourceChanges>()
        .ProducesProblem(400)
        .ProducesProblem(503);

        app.MapGet("/file-paths/placed-references", (string path, IQueries svc, CancellationToken cancel) =>
            EndpointMapping.Ok(svc.GetPlacedFileReferences(path, cancel)))
        .WithName("GetPlacedFileReferences")
        .WithTags("Records")
        .WithDescription(
            "Each copy, in an active or compiled plugin, that names the file at that path in the Data folder, in any case, at its " +
            "document, by each range that names it. " + PlacedReading + " Each copy that may name it and went unread is left out.")
        .Produces<PlacedReferences>()
        .ProducesProblem(503)
        .ProducesProblem(500);

        // ADR-0001: the document is the caller's to change and save.
        app.MapPost("/records/{formKey}/edit-changes", (
            string formKey, RecordEditChangesRequest request, EditRecordChangesHandler edits, IQueries svc, CancellationToken cancel) =>
            EditRecordChanges(formKey, request, edits, svc, logger, cancel))
        .WithName("EditRecordChanges")
        .WithSummary("The changes an edit of a record makes to plugin source, writing nothing.")
        .WithDescription(
            "Over the unsaved documents mEdit holds, the text each document the edit " +
            "changes or creates holds afterwards, and each file or folder it moves. Moves come first and apply in order, each " +
            "against the tree the one before it left, and each document's " +
            "path is where it stands once moved. Every path is absolute. Any other document the edit reads is read from " +
            "disk. A refusal is the one the edit itself gives. A change of the FormKey carries every plugin source that " +
            "names the record, and names each that does not read, and each copy in a plugin with no plugin source, as " +
            "left behind; it answers only once the record index is ready.")
        .WithTags("Records")
        .Produces<EditRecordChanges>()
        .ProducesProblem(400)
        .ProducesProblem(404)
        .ProducesProblem(409)
        .ProducesProblem(422)
        .ProducesProblem(500)
        .ProducesProblem(503);

        app.MapPost("/records/{formKey}/edit", (string formKey, RecordEditRequest request, EditRecordHandler edits, IQueries svc, CancellationToken cancel) =>
            EditRecord(formKey, request, edits, svc, logger, cancel))
        .WithName("EditRecord")
        .WithSummary("Writes an edit of a record to plugin source: a script's edit.")
        .WithDescription(
            "Writes to the working tree what the same edit's changes answer, an unsaved document read in place of its " +
            "file, and answers what they leave behind. An edit that would write a file held unsaved is refused naming " +
            "it, and nothing is written.")
        .WithTags("Records")
        .Produces<RecordEdited>()
        .ProducesProblem(400)
        .ProducesProblem(404)
        .ProducesProblem(409)
        .ProducesProblem(422)
        .ProducesProblem(500)
        .ProducesProblem(503);

        app.MapPost("/records/copy", (ScriptCopyRequest request, CopyRecordHandler copies, CancellationToken cancel) =>
            CopyRecord(request, copies, logger, cancel))
        .WithName("CopyRecord")
        .WithSummary("Writes a copy of a record into a destination plugin's source: a script's copy.")
        .WithDescription(
            "Writes to the working tree what the same copy's changes answer, an unsaved document read in place of its " +
            "file. Answers the FormKey the copy holds in the destination. A copy that would write a file held unsaved " +
            "is refused naming it, and nothing is written.")
        .WithTags("Records")
        .Produces<RecordWritten>()
        .ProducesProblem(400)
        .ProducesProblem(404)
        .ProducesProblem(409)
        .ProducesProblem(422)
        .ProducesProblem(500)
        .ProducesProblem(503);

        app.MapPost("/records/delete", (RecordAt request, DeleteRecordHandler deletes, CancellationToken cancel) =>
            DeleteRecord(request, deletes, logger, cancel))
        .WithName("DeleteRecord")
        .WithSummary("Deletes a record from plugin source: a script's delete.")
        .WithDescription(
            "Writes to the working tree what the same deletion's changes answer, an unsaved document read in place of its " +
            "file. A deletion that would write a file held unsaved is refused naming it, and nothing is written.")
        .WithTags("Records")
        .Produces(204)
        .ProducesProblem(400)
        .ProducesProblem(404)
        .ProducesProblem(409)
        .ProducesProblem(422)
        .ProducesProblem(500)
        .ProducesProblem(503);

        app.MapPost("/records/delete-changes", (RecordDeleteChangesRequest request, DeleteRecordChangesHandler edits) =>
            DeleteRecordChanges(request, edits, logger))
        .WithName("DeleteRecordChanges")
        .WithSummary("The changes deleting records makes to plugin source, writing nothing, each record on its own.")
        .WithDescription(
            "Over the unsaved documents mEdit holds, each record's deletion as the files and folders it " +
            "deletes and the text each document it changes holds afterwards, as an edit's are. Each item answers on " +
            "the ones before it, and applying them in order leaves the records deleted. A record is changed or " +
            "refused on its own, and the answer names both. No reference cascade — a FormLink elsewhere pointing at " +
            "a deleted record goes dangling and surfaces in the Problems panel.")
        .WithTags("Records")
        .Produces<DeleteRecordResult>()
        .ProducesProblem(400)
        .ProducesProblem(404)
        .ProducesProblem(409)
        .ProducesProblem(422)
        .ProducesProblem(500)
        .ProducesProblem(503);

        app.MapPost("/records/copy-changes", (RecordCopyRequest request, CopyRecordChangesHandler edits) =>
            CopyRecordChanges(request, edits, logger))
        .WithName("CopyRecordChanges")
        .WithSummary("The changes copying records into destination plugins makes to plugin source, writing nothing, each record into each destination on its own.")
        .WithDescription(
            "Over the unsaved documents mEdit holds, each copy as the files and folders it deletes and the " +
            "text each document it changes or creates holds afterwards, as an edit's are. Each item answers on the ones " +
            "before it, and applying them in order leaves the records copied. " +
            "Override: the source record's own text lands verbatim in the destination under the same " +
            "FormKey, without its child records; the master dependency is derived at compile (ADR-0008). " +
            "New: a duplicate without its child records under the FormKey after the highest of the destination's own records, with an EditorID derived from the source's, " +
            "and a self-reference follows the copy. A cell or a worldspace is refused as New. In every " +
            "mode, a container the destination lacks is copied in as an override. Replace applies to Override only. " +
            "Under Override, a destination that already holds the record is refused unless replace is given, and " +
            "a replacement changes the record's own fields only, keeping the children the destination's " +
            "copy carries. Each record and destination is applied or refused on its own, and the " +
            "answer names both.")
        .WithTags("Records")
        .Produces<CopyRecordResult>()
        .ProducesProblem(400)
        .ProducesProblem(500)
        .ProducesProblem(503);

        return app;
    }

    internal static IResult EditRecordChanges(
        string formKey, RecordEditChangesRequest request, EditRecordChangesHandler edits, IQueries svc, ILogger logger, CancellationToken cancel)
    {
        var decoded = Uri.UnescapeDataString(formKey);
        // A body missing its edit binds it as null, whatever the type says; validation answers that.
        RecordEditRequest? edit = request.Edit;
        var spelled = RecordEditEnvelope.Spell(edit?.Path ?? []);
        LogEditReceived(logger, "EditRecordChanges", edit, decoded, spelled);
        if (EditRequestProblem(edit) is { } problem) return problem;
        var (plugin, envelope) = (new PluginAddress(request.Edit.Plugin, request.Edit.Origin), EnvelopeOf(request.Edit));
        return EndpointMapping.Answered(
            "EditChanges", logger, edits.Changes(plugin, decoded, envelope, CopiesWithNoPluginSource(svc, plugin, decoded, cancel)), Results.Ok);
    }

    internal static async Task<IResult> EditRecord(
        string formKey, RecordEditRequest request, EditRecordHandler edits, IQueries svc, ILogger logger, CancellationToken cancel)
    {
        var decoded = Uri.UnescapeDataString(formKey);
        var spelled = RecordEditEnvelope.Spell(request.Path ?? []);
        LogEditReceived(logger, "EditRecord", request, decoded, spelled);
        if (EditRequestProblem(request) is { } problem) return problem;
        var (plugin, envelope) = (new PluginAddress(request.Plugin, request.Origin), EnvelopeOf(request));
        return EndpointMapping.Answered(
            "EditRecord", logger, await edits.Edit(plugin, decoded, envelope, CopiesWithNoPluginSource(svc, plugin, decoded, cancel), cancel), Results.Ok);
    }

    internal static IResult ScriptRenameSourceChanges(
        ScriptRenameRequest request, IQueries svc, ScriptRenameSourceChangesHandler rename, CancellationToken cancel)
    {
        if (string.IsNullOrWhiteSpace(request.Name) || string.IsNullOrWhiteSpace(request.NewName))
            return EndpointMapping.BadRequest("The script's name and its new name are required.");
        var references = svc.GetScriptReferences(request.Name, cancel);
        var copies = references.Holds(out var held, out _) ? ScriptCopyFiles(svc, held, cancel) : [];
        return EndpointMapping.Answered(references, answered => Results.Ok(rename.Changes(request.Name, request.NewName, copies, answered.Unread)));
    }

    private static List<ScriptCopyFile> ScriptCopyFiles(IQueries svc, MemberReferences references, CancellationToken cancel)
    {
        var copies = new List<ScriptCopyFile>();
        foreach (var copy in references.Copies)
        {
            var (place, at) = copy.InPluginSource ? PlaceOf(svc.GetCopyDocument(copy.Plugin, new RecordIdentity(copy.FormKey, copy.RecordType, copy.EditorId), cancel)) : (ScriptCopyPlace.NoPluginSource, null);
            copies.Add(new(copy.FormKey, copy.Plugin, copy.FieldPaths, place, at));
        }
        return copies;
    }

    private static (ScriptCopyPlace Place, string? At) PlaceOf(Answer<CopyDocument?, IndexRefused> document)
    {
        if (!document.Holds(out var held, out var refused)) return (ScriptCopyPlace.Unread, refused.Message);
        return held switch
        {
            null => (ScriptCopyPlace.NoCopy, null),
            { Kind: CopyDocumentKind.Rendered } => (ScriptCopyPlace.Rendered, null),
            _ => (ScriptCopyPlace.File, held.Location),
        };
    }

    private static RecordEditEnvelope EnvelopeOf(RecordEditRequest edit) => new(edit.Op, edit.Path ?? [], edit.EditedValue);

    private static Func<Answer<RecordAt[], string>> CopiesWithNoPluginSource(IQueries svc, PluginAddress plugin, string formKey, CancellationToken cancel) =>
        () => svc.GetCopiesWithNoPluginSourceNaming(plugin, formKey, cancel).Holds(out var copies, out var refused) ? copies.ToArray() : refused.Message;

    internal static async Task<IResult> CopyRecord(ScriptCopyRequest request, CopyRecordHandler copies, ILogger logger, CancellationToken cancel)
    {
        if (AddressProblem(request.Record) is { } unaddressed) return unaddressed;
        if (string.IsNullOrWhiteSpace(request.Destination.Name) || string.IsNullOrWhiteSpace(request.Destination.Origin))
            return EndpointMapping.BadRequest("Every destination needs a name and an origin.");

        return EndpointMapping.Answered(
            "CopyRecord", logger, await copies.Copy(request.Record, request.Mode, request.Destination, request.Replace, cancel), Results.Ok);
    }

    internal static async Task<IResult> DeleteRecord(RecordAt request, DeleteRecordHandler deletes, ILogger logger, CancellationToken cancel) =>
        AddressProblem(request) ?? EndpointMapping.Answered("DeleteRecord", logger, await deletes.Delete(request, cancel));

    private static bool Unaddressed(RecordAt record) =>
        string.IsNullOrWhiteSpace(record.FormKey) || string.IsNullOrWhiteSpace(record.Plugin.Name) || string.IsNullOrWhiteSpace(record.Plugin.Origin);

    private static IResult? AddressProblem(params IEnumerable<RecordAt> records) =>
        records.Any(Unaddressed) ? EndpointMapping.BadRequest("Every record needs a FormKey, a plugin name and an origin.") : null;

    private static void LogEditReceived(ILogger logger, string route, RecordEditRequest? edit, string formKey, string spelled)
    {
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation(
                "Received {Route} {Op} {Path} for {FormKey} in {Plugin} ({Origin})",
                route, edit?.Op, spelled, formKey, edit?.Plugin, edit?.Origin);
        }
    }

    private static IResult? EditRequestProblem(RecordEditRequest? request)
    {
        if (string.IsNullOrWhiteSpace(request?.Plugin) || string.IsNullOrWhiteSpace(request.Origin))
            return EndpointMapping.BadRequest("Plugin name and origin are required.");
        if (string.IsNullOrWhiteSpace(request.Op) || request.Path is not { Count: > 0 })
            return EndpointMapping.BadRequest("An operation and a path are required.");
        return null;
    }


    internal static Task<IResult> DeleteRecordChanges(RecordDeleteChangesRequest request, DeleteRecordChangesHandler edits, ILogger logger)
    {
        var records = request.Records ?? [];
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("Received DeleteRecordChanges for {Count} records", records.Count);
        }
        return OverRecords(records, validateOptions: () => null, answer: addressed =>
        {
            return EndpointMapping.Answered("Delete", logger, edits.DeleteRecords(addressed), EndpointMapping.Refusal);
        });
    }

    internal static Task<IResult> CopyRecordChanges(RecordCopyRequest request, CopyRecordChangesHandler edits, ILogger logger)
    {
        var records = request.Records ?? [];
        var destinations = request.Destinations ?? [];
        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation(
                "Received CopyRecordChanges {Mode} for {Count} records into {DestinationCount} destinations (replace: {Replace})",
                request.Mode, records.Count, destinations.Count, request.Replace);
        }
        return OverRecords(records, validateOptions: () =>
        {
            if (destinations.Count == 0)
                return EndpointMapping.BadRequest("At least one destination is required.");
            if (destinations.Any(d => string.IsNullOrWhiteSpace(d.Name) || string.IsNullOrWhiteSpace(d.Origin)))
                return EndpointMapping.BadRequest("Every destination needs a name and an origin.");
            return null;
        }, answer: addressed =>
        {
            return EndpointMapping.Answered(
                "Copy", logger, edits.CopyRecords(addressed, request.Mode, destinations, request.Replace), EndpointMapping.Refusal);
        });
    }

    // The routes over a selection of records share their request's shape.
    private static async Task<IResult> OverRecords(
        IReadOnlyList<RecordAt> records,
        Func<IResult?> validateOptions, Func<IReadOnlyList<RecordAt>, Task<IResult>> answer)
    {
        if (records.Count == 0)
            return EndpointMapping.BadRequest("At least one record is required.");
        if (AddressProblem(records) is { } unaddressed) return unaddressed;
        if (validateOptions() is { } invalid) return invalid;

        return await answer(records);
    }

    internal static IResult CompareRecords(IReadOnlyList<RecordCopy> copies, IQueries svc, CancellationToken cancel)
    {
        if (copies.Count == 0)
            return EndpointMapping.BadRequest("At least one record is required.");
        if (copies.Any(c => string.IsNullOrWhiteSpace(c.FormKey)
                || string.IsNullOrWhiteSpace(c.Plugin.Name) || string.IsNullOrWhiteSpace(c.Plugin.Origin)))
            return EndpointMapping.BadRequest("Every record needs a FormKey, a plugin name and an origin.");
        return EndpointMapping.Ok(svc.GetCompareRecords(copies, cancel));
    }

    internal static IResult CopyStates(CopyStatesRequest request, IQueries svc, CancellationToken cancel)
    {
        var formKeys = request.FormKeys ?? [];
        if (formKeys.Count == 0 || formKeys.Any(string.IsNullOrWhiteSpace))
            return EndpointMapping.BadRequest("At least one FormKey is required.");
        if (request.Plugin is { } plugin && (string.IsNullOrWhiteSpace(plugin.Name) || string.IsNullOrWhiteSpace(plugin.Origin)))
            return EndpointMapping.BadRequest("A plugin needs a name and an origin.");
        if (NamedTwice(request.Active) is { } twice) return twice;
        return EndpointMapping.Ok(svc.GetCopyStates(formKeys, request.Plugin, request.Active, cancel));
    }

    // A build's active plugins are a load order, which holds one plugin of each name.
    private static IResult? NamedTwice(IReadOnlyList<PluginAddress>? active) =>
        active?.GroupBy(plugin => plugin.Name, StringComparer.OrdinalIgnoreCase).FirstOrDefault(named => named.Count() > 1) is { } twice
            ? EndpointMapping.BadRequest($"The active plugins name {twice.Key} twice.")
            : null;

    internal static IResult CompareRecord(string formKey, CopyText copy, IQueries svc, CancellationToken cancel)
    {
        if (copy.DocumentText is null || string.IsNullOrWhiteSpace(copy.Plugin.Name) || string.IsNullOrWhiteSpace(copy.Plugin.Origin))
            return EndpointMapping.BadRequest("A plugin name, an origin and a document text are required.");
        return EndpointMapping.Answered(
            svc.GetCompare(formKey, copy, cancel),
            result => result is not null ? Results.Ok(result) : Results.Problem("No plugin indexes this record.", statusCode: 404));
    }
}

internal sealed record SelectRequest(string Sql, IReadOnlyList<PluginAddress>? Active = null);

internal sealed record ScriptRenameRequest(string Name, string NewName);

/// <summary>A document's text, the absolute path of its file when it is one, and the offset whose names are asked.</summary>
internal sealed record PluginSourceNamesRequest(string Text, string? Path = null, int? At = null);

internal sealed record ResolveNamesRequest(IReadOnlyList<NameQuery> Names, IReadOnlyList<PluginAddress>? Active = null);

// One edit on one plugin's copy, as the one envelope (ADR-0005). Value is a raw
// JsonElement: a value is whatever its schema says, so typing it here would re-declare the
// schema on the wire.
internal sealed record RecordEditRequest(
    string Plugin,
    string Origin,
    string Op,
    IReadOnlyList<PathHop> Path,
    [property: JsonConverter(typeof(KeepsJsonNullConverter))] JsonElement? Value = null)
{
    internal EditValue? EditedValue => Value switch
    {
        null => null,
        { ValueKind: JsonValueKind.Number } number when number.TryGetInt64(out _) => new(EditValueKind.WholeNumber, number.GetRawText()),
        { ValueKind: JsonValueKind.String } text => new(EditValueKind.Text, text.GetRawText(), text.GetString()),
        { } other => new(EditValueKind.Other, other.GetRawText()),
    };
}

internal sealed record RecordEditChangesRequest(RecordEditRequest Edit);

internal sealed record CompareRecordsRequest(IReadOnlyList<RecordCopy> Copies);

internal sealed record RecordHoldersRequest(IReadOnlyList<string> FormKeys);

internal sealed record RecordContainersRequest(IReadOnlyList<RecordAt> Copies);

internal sealed record CopyStatesRequest(IReadOnlyList<string> FormKeys, PluginAddress? Plugin = null, IReadOnlyList<PluginAddress>? Active = null);

internal sealed record ReferencesRequest(IReadOnlyList<PluginAddress>? Active = null);

internal sealed record RecordDeleteChangesRequest(IReadOnlyList<RecordAt> Records);

/// <summary>A script's copy of one record into one destination.</summary>
internal sealed record ScriptCopyRequest(RecordAt Record, CopyMode Mode, PluginAddress Destination, bool Replace = false);

/// <summary>Copy's Argument and Options (commands.md, Record, `copy`). <see cref="Replace"/> lets an override copy over the one a destination holds.</summary>
internal sealed record RecordCopyRequest(
    IReadOnlyList<RecordAt> Records, CopyMode Mode, IReadOnlyList<PluginAddress> Destinations, bool Replace = false);
