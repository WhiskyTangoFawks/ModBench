using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using Microsoft.Extensions.Logging;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Strings;

namespace MEditService.RecordIndex.Queries;

internal sealed class ConflictClassifier(ILogger logger)
{

    // resolveFormKey (ADR-0005), batched once per Classify so every formKey leaf's
    // Resolutions fills in this pass. loadOrderFormIds orders a keyed array's FormKeys.
    // outsideTheComparison: columns shown that win no cell and carry no state.
    public ClassifyResult Classify(
        IReadOnlyList<RecordDetail> conflictingRecords,
        GameRelease release,
        Language stringsLanguage,
        Func<string, RecordLookupEntry?> resolveFormKey,
        Func<string, uint?> loadOrderFormIds,
        bool indexed,
        IReadOnlyList<RecordDetail>? outsideTheComparison = null)
    {
        // The fallback for a field no column carries; a lone override is its own winner. Until the
        // sweep has run none is flagged, so the last in load order stands in.
        var winner = conflictingRecords.Count == 1 ? 0 : conflictingRecords.ToList().FindIndex(o => o.IsWinner);
        if (winner < 0 && !indexed) winner = conflictingRecords.Count - 1;
        if (winner < 0)
            throw new InvalidOperationException(
                $"No winner in {conflictingRecords.Count} overrides for FormKey '{conflictingRecords[0].FormKey}'");

        var columns = conflictingRecords.Select(Column).ToList();
        var shown = conflictingRecords.Concat(outsideTheComparison ?? []).ToList();
        var shownColumns = shown.Select(Column).ToList();
        var partialFormColumns = shown.Where(r => r.IsPartialForm).Select(Column).ToHashSet(StringComparer.Ordinal);
        var ctx = ContextOf(
            shown, shownColumns, winner, release, stringsLanguage, resolveFormKey, loadOrderFormIds, indexed,
            shadowed: partialFormColumns,
            cellStates: (values, templated, same) => ConflictRules.ComputeCellStates(values, columns[0], OrderOf(conflictingRecords, columns), partialFormColumns, templated, same),
            comparedCount: conflictingRecords.Count);
        var diffs = RecordChildren(shown, ctx);

        if (conflictingRecords.Count == 1)
            return new ClassifyResult(
                ConflictAll.OnlyOne,
                new Dictionary<string, ConflictThis> { [ctx.MasterColumn] = ConflictThis.OnlyOne },
                diffs);

        var conflictAll = ConflictRules.Reduce(diffs.SelectMany(d => d.CellStates.Values));

        // Keyed by the compound column identity (ADR-0012); ToDictionary would throw on
        // a literal duplicate key.
        var pluginConflictThis = new Dictionary<string, ConflictThis>();
        foreach (var o in conflictingRecords)
        {
            if (ConflictRules.AggregateThis(Column(o), ctx.MasterColumn, diffs.Select(d => d.CellStates)) is { } state)
                pluginConflictThis[Column(o)] = state;
        }

        return new ClassifyResult(conflictAll, pluginConflictThis, diffs);
    }

    public IReadOnlyList<ConflictThis?> StatesOf(
        IReadOnlyList<RecordDetail> stack, GameRelease release, Language stringsLanguage, Func<string, uint?> loadOrderFormIds)
    {
        var last = stack.Count - 1;
        var copies = stack.Select((copy, at) => copy with { IsWinner = at == last }).ToList();
        var classified = Classify(copies, release, stringsLanguage, _ => null, loadOrderFormIds, indexed: true);
        return copies.ConvertAll(copy => classified.PluginStates.TryGetValue(Column(copy), out var state) ? state : (ConflictThis?)null);
    }

    // The rows of copies compared with each other, one column named for each: a row is NoConflict
    // where they agree and ConflictBenign where they do not, and cells take their states by focus.
    public IReadOnlyList<FieldDiff> Align(
        IReadOnlyList<RecordDetail> copies,
        IReadOnlyList<string> columns,
        GameRelease release,
        Language stringsLanguage,
        Func<string, RecordLookupEntry?> resolveFormKey,
        Func<string, uint?> loadOrderFormIds,
        bool indexed) =>
        RecordChildren(copies, ContextOf(
            copies, columns, 0, release, stringsLanguage, resolveFormKey, loadOrderFormIds, indexed,
            shadowed: new HashSet<string>(), cellStates: null));

    private static IReadOnlyList<(string Column, int LoadOrderIndex)> OrderOf(
        IReadOnlyList<RecordDetail> records, IReadOnlyList<string> columns) =>
        [.. records.Select((r, i) => (columns[i], r.LoadOrderIndex))];

    private DiffContext ContextOf(
        IReadOnlyList<RecordDetail> records, IReadOnlyList<string> columns, int winner, GameRelease release, Language stringsLanguage,
        Func<string, RecordLookupEntry?> resolveFormKey, Func<string, uint?> loadOrderFormIds, bool indexed,
        HashSet<string> shadowed, CellStatesOf? cellStates, int? comparedCount = null) =>
        new(
            MasterColumn: columns[0],
            RecordWinnerColumn: columns[winner],
            Columns: columns,
            ColumnOrder: OrderOf(records, columns),
            ComparedOrder: OrderOf([.. records.Take(comparedCount ?? records.Count)], columns),
            PartialFormColumns: records.Select((r, i) => (r, i)).Where(t => t.r.IsPartialForm).Select(t => columns[t.i]).ToHashSet(StringComparer.Ordinal),
            Templated: records.Zip(columns).ToDictionary(t => t.Second, t => t.First.Templated ?? NoneTemplated, StringComparer.Ordinal),
            MissingStringsFiles: records.Select((r, i) => (File: r.MissingStringsFile, Column: columns[i]))
                .Where(t => t.File is not null)
                .ToDictionary(t => t.Column, t => t.File ?? "", StringComparer.Ordinal),
            ShadowedColumns: shadowed,
            StatesOf: cellStates,
            FormKey: records[0].FormKey,
            Logger: logger,
            ResolveFormKey: resolveFormKey,
            LoadOrderFormIds: loadOrderFormIds,
            Release: release,
            StringsLanguage: stringsLanguage,
            Indexed: indexed);

    private static string Column(RecordDetail record) => ColumnKey.Of(record.Plugin, record.Origin);

    private const int MaxArrayChildCount = 500;

    private static readonly IReadOnlyDictionary<string, TemplatedBy> NoneTemplated = new Dictionary<string, TemplatedBy>();

    // MasterColumn (ADR-0012) is the compound ColumnKey.Of identity, so no plain-plugin comparison
    // can match the wrong column.
    private sealed record DiffContext(
        string MasterColumn,
        string RecordWinnerColumn,
        IReadOnlyList<string> Columns,
        IReadOnlyList<(string Column, int LoadOrderIndex)> ColumnOrder,
        IReadOnlyList<(string Column, int LoadOrderIndex)> ComparedOrder,
        IReadOnlySet<string> PartialFormColumns,
        IReadOnlyDictionary<string, IReadOnlyDictionary<string, TemplatedBy>> Templated,
        IReadOnlyDictionary<string, string> MissingStringsFiles,
        HashSet<string> ShadowedColumns,
        CellStatesOf? StatesOf,
        string FormKey,
        ILogger Logger,
        Func<string, RecordLookupEntry?> ResolveFormKey,
        Func<string, uint?> LoadOrderFormIds,
        GameRelease Release,
        Language StringsLanguage,
        bool Indexed)
    {
        public bool Compares => StatesOf is null;

        // The columns whose copy hands the member at this dotted path, or one above it, to a template.
        public HashSet<string> TemplatedAt(string path) =>
            [.. Templated.Where(t => t.Value.Keys.Any(member => path == member || path.StartsWith(member + ".", StringComparison.Ordinal))).Select(t => t.Key)];

        // The templated members inside the node at this dotted path, relative to it: a struct is
        // compared with them left out.
        public List<string[]> TemplatedWithin(string path) => MembersWithin(Templated.Values.SelectMany(t => t.Keys), path);
    }

    internal static List<string[]> MembersWithin(IEnumerable<string> templated, string path) =>
        [.. templated
            .Where(member => member.StartsWith(path + ".", StringComparison.Ordinal))
            .Distinct()
            .Select(member => member[(path.Length + 1)..].Split('.'))];

    // How a node's cells other than the master's take their conflict state: ComputeCellStates. A
    // comparison of several records has none, and its cells take theirs by focus.
    private delegate Dictionary<string, ConflictThis> CellStatesOf(
        Dictionary<string, object?> values, IReadOnlySet<string> templatedColumns, Func<object?, object?, bool> same);

    private static readonly object Unheld = new();

    // One node of the diff tree, at whatever depth the walk reached it. absentMeansDefault is false
    // for an array element, which the codec never omits for equalling its default.
    private static FieldDiff DiffNode(
        string label,
        string path,
        Dictionary<string, object?> values,
        Dictionary<string, FieldMetadata> shapes,
        bool absentMeansDefault,
        DiffContext ctx,
        bool ignoredInConflicts = false,
        bool partialFormTakesPart = false,
        HashSet<string>? unheldColumns = null)
    {
        // A shadowed column shows its value and takes no part in the comparison. An unheld one compares
        // unlike any value, the default included, as does a string with no text whose strings file is missing.
        object? Taken(string column, object? value)
        {
            if (ctx.ShadowedColumns.Contains(column)) return null;
            if (unheldColumns?.Contains(column) == true) return Unheld;
            return HoldsUnknownText(column, value) ? new object() : value;
        }
        bool HoldsUnknownText(string column, object? value) =>
            ctx.MissingStringsFiles.ContainsKey(column) && value is JsonElement held && TranslatedStringValues.HoldsStringWithNoText(held, shapes[column]);
        var taking = values.ToDictionary(v => v.Key, v => Taken(v.Key, v.Value));
        var winnerColumn = ConflictRules.WinnerOf(taking, ctx.ComparedOrder, ctx.PartialFormColumns) ?? ctx.RecordWinnerColumn;
        var shape = shapes[winnerColumn];
        var templatedColumns = ctx.TemplatedAt(path);
        var noWinner = !ctx.Compares && templatedColumns.Contains(winnerColumn);

        var same = (object? a, object? b) => DocumentNodes.SameNode(a, b, shape, absentMeansDefault, ctx.StringsLanguage);
        var templatedWithin = ctx.TemplatedWithin(path);
        var compared = templatedWithin.Count == 0
            ? taking
            : taking.ToDictionary(v => v.Key, v => WithoutMembers(v.Value, templatedWithin));
        var cellStates = ctx.StatesOf is { } statesOf && !ignoredInConflicts && !noWinner
            ? statesOf(compared, templatedColumns, same)
            : new Dictionary<string, ConflictThis>();
        // Here alone, every row of a comparison of one record's copies states its master's cell where
        // that holds a value (editor-conflicts.md, Cells).
        if (!ctx.Compares && values.GetValueOrDefault(ctx.MasterColumn) is not null)
            cellStates[ctx.MasterColumn] = ctx.ComparedOrder.Count == 1 ? ConflictThis.OnlyOne : ConflictThis.Master;

        List<FieldDiff>? children = null;
        if (shape.Fields is { } members) children = StructChildren(members, path, values, ctx);
        else if (shape.ElementType is { } shapeElement) children = ArrayChildren(shape, shapeElement, label, path, values, ctx);

        // Worst is a maximum over a severity order, so folding children equals reducing the whole
        // subtree at once.
        var ownState = ctx.Compares && !ignoredInConflicts && !ConflictRules.AllSame(
                compared.Where(v => !templatedColumns.Contains(v.Key) && (partialFormTakesPart || !ctx.PartialFormColumns.Contains(v.Key))).Select(v => v.Value), same)
            ? ConflictAll.ConflictBenign
            : ConflictRules.Reduce(cellStates.Values);
        var conflictAll = ConflictRules.Worst(ownState, (children ?? []).Select(child => child.ConflictAll));

        var links = LinkFacts(shapes, values, ctx);
        return new FieldDiff(
            label, values, winnerColumn, cellStates, conflictAll, children, links.Resolutions, links.CheckErrors,
            CellStatesByFocus: ctx.Compares ? ConflictRules.StatesByFocus(compared.Where(v => !templatedColumns.Contains(v.Key)).ToDictionary(v => v.Key, v => v.Value), same) : null,
            NoWinner: noWinner);
    }

    internal static object? WithoutMembers(object? value, IEnumerable<string[]> members)
    {
        if (value is not JsonElement { ValueKind: JsonValueKind.Object or JsonValueKind.Array } element) return value;
        var node = System.Text.Json.Nodes.JsonNode.Parse(element.GetRawText());
        foreach (var member in members)
        {
            var owner = member[..^1].Aggregate(node, (at, name) => at?[name]);
            if (owner is System.Text.Json.Nodes.JsonObject holder) holder.Remove(member[^1]);
            else if (owner is System.Text.Json.Nodes.JsonArray flags)
            {
                foreach (var flag in flags.Where(f => f?.GetValueKind() == JsonValueKind.String && f.GetValue<string>() == member[^1]).ToList())
                    flags.Remove(flag);
                // Mutagen's serializer omits an enum equal to its default (EnumFieldGenerator.cs:104).
                if (flags.Count == 0 && member.Length > 1)
                    (member[..^2].Aggregate(node, (at, name) => at?[name]) as System.Text.Json.Nodes.JsonObject)?.Remove(member[^2]);
            }
        }
        return JsonSerializer.SerializeToElement(node);
    }

    // A table of several record classes carries the document's discriminator as a column, and a
    // column whose type varies by class reads through it.
    private static List<FieldDiff> RecordChildren(IReadOnlyList<RecordDetail> records, DiffContext ctx)
    {
        var columns = ctx.Columns;
        var recordClass = records.Select((r, i) => (Column: columns[i], Class: FormReferences.ExtractString(MemberValue(r, LoquiUnions.UnionTypeDiscriminator))))
            .ToDictionary(t => t.Column, t => t.Class);
        var membersOf = records.Select((r, i) => (Column: columns[i], Members: r.Fields.ToDictionary(f => f.Metadata.Name, f => f.Metadata)))
            .ToDictionary(t => t.Column, t => t.Members);
        var diffs = new List<FieldDiff>();
        foreach (var member in records.SelectMany(r => r.Fields).Select(f => f.Metadata).DistinctBy(m => m.Name))
        {
            // A Partial Form override's own fields fall through to the previous override that takes part.
            var header = member.IsRecordHeaderMember;
            var ownField = ConflictRules.IsOwnField(member);
            var values = records.Select((r, i) => (Column: columns[i], Value: MemberValue(r, member.Name)))
                .ToDictionary(t => t.Column, t => t.Value);
            var memberCtx = ownField ? ctx : ctx with { ShadowedColumns = new HashSet<string>() };
            if (!header && values.Values.All(v => v == null)) continue;
            var shapes = recordClass.ToDictionary(
                kv => kv.Key, kv => DocumentNodes.Variant(membersOf[kv.Key].GetValueOrDefault(member.Name, member), kv.Value));
            diffs.Add(DiffNode(member.Name, member.Name, values, shapes, absentMeansDefault: true, memberCtx, !ConflictRules.TakesPart(member, inPartialFormCopy: false), partialFormTakesPart: !ownField));
        }
        return diffs;
    }

    private static List<FieldDiff>? StructChildren(
        IReadOnlyList<FieldMetadata> members, string path, Dictionary<string, object?> owners, DiffContext ctx)
    {
        var children = new List<FieldDiff>();
        foreach (var member in members)
        {
            var unheld = owners.Where(kv => !DocumentNodes.Holds(member, kv.Value as JsonElement?)).Select(kv => kv.Key).ToHashSet(StringComparer.Ordinal);
            var values = owners.ToDictionary(kv => kv.Key, kv => unheld.Contains(kv.Key) ? null : (object?)MemberValue(kv.Value, member.Name));
            if (values.Values.All(v => v == null) && (unheld.Count == 0 || unheld.Count == owners.Count)) continue;
            var shapes = owners.ToDictionary(
                kv => kv.Key, kv => DocumentNodes.VariantFor(member, kv.Value as JsonElement?));
            children.Add(DiffNode(member.Name, $"{path}.{member.Name}", values, shapes, absentMeansDefault: true, ctx, unheldColumns: unheld));
        }
        return children.Count > 0 ? children : null;
    }

    private sealed record ElementRow(string Label, Dictionary<string, (JsonElement Element, int Index)> Held);

    // An element one plugin lacks is an absence where it is missing, never a shift of the rest.
    private static List<FieldDiff>? ArrayChildren(
        FieldMetadata array, FieldMetadata element, string label, string path, Dictionary<string, object?> values, DiffContext ctx)
    {
        var columns = new List<(string Column, List<JsonElement> Elements)>();
        foreach (var (column, _) in ctx.ColumnOrder)
        {
            if (values.GetValueOrDefault(column) is JsonElement { ValueKind: JsonValueKind.Array } elements)
                columns.Add((column, [.. elements.EnumerateArray()]));
        }

        List<ElementRow>? rows = null;
        if (columns.TrueForAll(c => c.Elements.Count <= MaxArrayChildCount))
            rows = array.KeyMembers is { } keyMembers ? KeyedRows(array, keyMembers, element, columns, ctx.LoadOrderFormIds) : SequenceRows(element, columns, ctx.StringsLanguage);
        if (rows == null || rows.Count > MaxArrayChildCount)
        {
            ctx.Logger.LogWarning(
                "Array field {Field} on {FormKey} has more than MaxArrayChildCount ({Max}) elements across plugins, falling back to opaque display",
                label, ctx.FormKey, MaxArrayChildCount);
            return null;
        }
        if (rows.Count == 0) return null;

        var shapes = values.Keys.ToDictionary(column => column, _ => element);
        return [.. rows.Select(row => DiffNode(
            row.Label,
            path,
            values.Keys.ToDictionary(column => column, column => row.Held.TryGetValue(column, out var held) ? (object?)held.Element : null),
            shapes, absentMeansDefault: false, ctx) with
        {
            Indexes = row.Held.ToDictionary(held => held.Key, held => held.Value.Index),
        })];
    }

    private static List<ElementRow> KeyedRows(
        FieldMetadata array, IReadOnlyList<string> keyMembers, FieldMetadata element,
        List<(string Column, List<JsonElement> Elements)> columns, Func<string, uint?>? loadOrderFormIds)
    {
        // Elements sharing a key each take a row, the nth at a key in extended-key order aligning
        // with the nth in every other column, as xEdit's TfrmMain.InitChildren counts them.
        var rows = new Dictionary<(string Key, int Turn), (ElementKey Key, int Turn, Dictionary<string, (JsonElement, int)> Held)>();
        foreach (var (column, elements) in columns)
        {
            var turns = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var index in Enumerable.Range(0, elements.Count).OrderBy(i => ElementKey.SortKeyOf(elements[i], array, loadOrderFormIds), ElementKey.Order))
            {
                var key = ElementKey.Of(elements[index], keyMembers, element, loadOrderFormIds);
                var turn = turns[key.Text] = turns.GetValueOrDefault(key.Text) + 1;
                if (!rows.TryGetValue((key.Text, turn), out var row)) rows[(key.Text, turn)] = row = (key, turn, []);
                row.Held[column] = (elements[index], index);
            }
        }
        return [.. rows.Values
            .OrderBy(row => row.Key, ElementKey.Order)
            .ThenBy(row => row.Turn)
            .Select(row => new ElementRow(row.Key.Text, row.Held))];
    }

    // xEdit's TfrmMain.InitChildren: each column in load order diffed against the rows before it,
    // with no modified pair, and a row only those rows hold before a row only the column holds.
    private static List<ElementRow> SequenceRows(
        FieldMetadata element, List<(string Column, List<JsonElement> Elements)> columns, Language stringsLanguage)
    {
        var rows = new List<(string Text, Dictionary<string, (JsonElement, int)> Held)>();
        foreach (var (column, elements) in columns)
        {
            var texts = elements.Select(e => DocumentNodes.ComparedText(e, element, stringsLanguage)).ToList();
            var common = new int[rows.Count + 1, texts.Count + 1];
            for (var r = rows.Count - 1; r >= 0; r--)
            {
                for (var t = texts.Count - 1; t >= 0; t--)
                {
                    common[r, t] = rows[r].Text == texts[t]
                        ? common[r + 1, t + 1] + 1
                        : Math.Max(common[r + 1, t], common[r, t + 1]);
                }
            }

            var merged = new List<(string Text, Dictionary<string, (JsonElement, int)> Held)>(rows.Count + texts.Count);
            var (i, j) = (0, 0);
            while (i < rows.Count || j < texts.Count)
            {
                if (i < rows.Count && j < texts.Count && rows[i].Text == texts[j])
                {
                    rows[i].Held[column] = (elements[j], j);
                    merged.Add(rows[i++]);
                    j++;
                }
                else if (i < rows.Count && (j == texts.Count || common[i + 1, j] >= common[i, j + 1])) merged.Add(rows[i++]);
                else
                {
                    merged.Add((texts[j], new() { [column] = (elements[j], j) }));
                    j++;
                }
            }
            rows = merged;
        }
        return [.. rows.Select((row, index) => new ElementRow($"[{index}]", row.Held))];
    }

    // Resolutions (ADR-0005) are a scalar formKey node's alone, never aggregated up from Children, so
    // a dangling sibling can't hide a live hyperlink beside it. A check error is the node's whole
    // subtree's.
    private static (Dictionary<string, FormKeyResolution>? Resolutions, Dictionary<string, string>? CheckErrors) LinkFacts(
        Dictionary<string, FieldMetadata> shapes, Dictionary<string, object?> values, DiffContext ctx)
    {
        var resolve = RecordLookupEntry.Resolver(ctx.ResolveFormKey);

        var resolutions = new Dictionary<string, FormKeyResolution>();
        var checkErrors = new Dictionary<string, string>();
        foreach (var (column, value) in values)
        {
            // A Partial Form override asserts nothing about the fields it omits (ADR-0018), so its
            // absent value is not an unset link to report.
            if (ctx.PartialFormColumns.Contains(column)) continue;
            var meta = shapes[column];
            if (CheckErrorBuilder.Build(
                    meta, value as JsonElement?, resolve, ctx.Release, ctx.Indexed,
                    missingStringsFile: ctx.MissingStringsFiles.GetValueOrDefault(column)) is { } error)
                checkErrors[column] = error;
            if (meta.Type != "formKey") continue;
            var fk = FormReferences.ExtractString(value);
            if (!FormReferences.IsRealRef(fk)) continue;
            resolutions[column] = FormKeyResolution.From(fk, resolve(fk), meta.ValidFormKeyTypes, ctx.Release);
        }
        return (resolutions.Count > 0 ? resolutions : null, checkErrors.Count > 0 ? checkErrors : null);
    }

    private static object? MemberValue(RecordDetail record, string member) =>
        record.Fields.FirstOrDefault(f => f.Metadata.Name == member)?.Value;

    private static JsonElement? MemberValue(object? owner, string member) =>
        owner is JsonElement { ValueKind: JsonValueKind.Object } obj
        && obj.TryGetProperty(member, out var sub)
        && sub.ValueKind != JsonValueKind.Null
            ? sub
            : null;
}
