using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.PluginAdapter;

/// <summary>A plugin file the load order names that could not be read, and what went wrong with
/// it.</summary>
public readonly record struct UnreadablePlugin(string FileName, string Reason);

/// <summary>What a link cache over the load order's files answers: the record each FormKey asked
/// about names, and the files nothing could be read from (ADR-0019).</summary>
public sealed record LinkAnswers(
    IReadOnlyDictionary<string, ResolvedFormKey> Targets,
    IReadOnlyList<UnreadablePlugin> UnreadableFiles)
{
    internal static readonly LinkAnswers None =
        new(new Dictionary<string, ResolvedFormKey>(StringComparer.OrdinalIgnoreCase), []);
}

/// <summary>One link cache over a whole load order, asked a set of FormKeys and answering names
/// (ADR-0005): the cache and the records it holds never leave this file.</summary>
internal static class LoadOrderLinks
{
    internal static LinkAnswers Targets(
        IReadOnlyList<ModPath> files,
        LoadOrderSnapshot loadOrder,
        IReadOnlyCollection<string> formKeys)
    {
        if (files.Count == 0 || formKeys.Count == 0) return LinkAnswers.None;

        var gameRelease = loadOrder.GameRelease;
        var opened = new List<ILoadedMod>(files.Count);
        var unreadable = new List<UnreadablePlugin>();
        try
        {
            foreach (var modPath in files)
            {
                // A file the load order names can be malformed or gone by now (ADR-0003). It answers
                // nothing, which is a fact about the file rather than about the links into it.
                try { opened.Add(MutagenPluginAdapter.OpenForRead(modPath, gameRelease, strings: null, loadOrder, loadOrder.StringsLanguage, MasterStyles.NoneDeclared)); }
                catch (Exception ex) when (OutOfMemoryOrCancellation.In(ex) is null)
                {
                    unreadable.Add(new UnreadablePlugin(modPath.ModKey.FileName.String, Why(ex)));
                }
            }
            return new LinkAnswers(Named(opened, RecordTypes.For(gameRelease), formKeys), unreadable);
        }
        finally
        {
            foreach (var mod in opened) mod.Dispose();
        }
    }

    // Mutagen reaches a game's mod type through a reflective activator, so the failure worth
    // repeating — the file that is not there, the header that is not a header — is the innermost one.
    private static string Why(Exception ex) => ex.GetBaseException().Message;

    private static Dictionary<string, ResolvedFormKey> Named(
        List<ILoadedMod> opened,
        RecordTypes types,
        IReadOnlyCollection<string> formKeys)
    {
        var targets = new Dictionary<string, ResolvedFormKey>(StringComparer.OrdinalIgnoreCase);
        if (opened.Count == 0) return targets;

        using var cache = opened.Select(mod => mod.Getter).ToUntypedImmutableLinkCache();
        foreach (var formKey in formKeys)
        {
            // A malformed FormKey is an editor's raw input: it names nothing and throws nothing.
            if (!FormKey.TryFactory(formKey, out var parsed)) continue;
            if (!cache.TryResolve<IMajorRecordGetter>(parsed, out var record)) continue;
            targets[formKey] = new ResolvedFormKey(types.RecordTypeOf(record), record.EditorID);
        }
        return targets;
    }
}
