using System.Diagnostics.CodeAnalysis;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter;

namespace MEditService.RecordIndex;

/// <summary>A <see cref="MissingReference"/> with its referring record's file, relative to the source
/// folder. <paramref name="Failure"/> says why the tree names none: a file changed outside Modbench.</summary>
internal sealed record MissingReferenceOnFile(MissingReference Reference, string? SourceRelativePath, string? Failure);

internal static class SourceFilePlacement
{
    /// <summary>Null when an own write the record index does not yet hold took the referring record's file.</summary>
    internal static MissingReferenceOnFile? Place(MissingReference reference, ISourceRepositoryReads repository, Func<PluginAddress, bool> ownWriting)
    {
        var identity = new RecordIdentity(reference.FormKey, reference.RecordType, reference.EditorId);
        if (Places(reference.Plugin, identity, repository, ownWriting, out var path, out var failure)) return new(reference, path, null);
        return failure is null ? null : new(reference, null, failure);
    }

    /// <summary>False with no failure when <paramref name="ownWriting"/> says an own write the record index does not yet hold
    /// touched the plugin, which took the file: the copy is read as that write leaves it.</summary>
    internal static bool Places(
        PluginAddress plugin, RecordIdentity identity, ISourceRepositoryReads repository, Func<PluginAddress, bool> ownWriting,
        [NotNullWhen(true)] out string? file, out string? failure)
    {
        if (!repository.DocumentOf(plugin, identity).Holds(out var document, out var unread))
            (file, failure) = (null, $"{plugin.Name}'s source could not place {identity.FormKey}: {unread.Reason}");
        else if (document is null)
            (file, failure) = (null, ownWriting(plugin) ? null : $"{plugin.Name}'s source holds no file for {identity.FormKey}.");
        else
            (file, failure) = (document.RelativePath, null);
        return file is not null;
    }

    internal static MissingReferenceOnFile Unprovided(MissingReference reference) =>
        Failed(reference, ReadFailures.NoModFolder(reference.Plugin.Name));

    private static MissingReferenceOnFile Failed(MissingReference reference, string failure) => new(reference, null, failure);
}
