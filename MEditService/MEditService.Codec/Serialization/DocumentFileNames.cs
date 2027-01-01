using System.Text;
using Mutagen.Bethesda.Plugins;

namespace MEditService.Codec.Serialization;

/// <summary>The file names of the whole-mod serializer's documents that more than one module reads, spelled once.</summary>
public static class DocumentFileNames
{
    /// <summary>A container's document, and the header's document at the plugin tree's root.</summary>
    public const string Root = "RecordData.json";

    private const string Extension = ".json";

    // The serializer cuts an EditorID so that its file's name fits a file system, and so does the hash file it can
    // write beside it, whose extension is longer.
    private const int MostBytes = 255;
    private const string HashExtension = ".xxhash";

    /// <summary>The name the serializer gives a record's file, or its directory.</summary>
    public static string Of(FormKey formKey, string? editorId, bool isDirectory)
    {
        var extension = isDirectory ? string.Empty : Extension;
        var filesafe = $"{formKey.ID:X6}_{formKey.ModKey.FileName}";
        if (string.IsNullOrEmpty(editorId)) return $"{filesafe}{extension}";
        var tail = $" - {filesafe}";
        return $"{CutTo(MostBytes - Encoding.UTF8.GetByteCount($"{tail}{(isDirectory ? string.Empty : HashExtension)}"), editorId)}{tail}{extension}";
    }

    private static string CutTo(int bytes, string editorId)
    {
        var length = 0;
        foreach (var rune in editorId.EnumerateRunes())
        {
            bytes -= rune.Utf8SequenceLength;
            if (bytes < 0) break;
            length += rune.Utf16SequenceLength;
        }
        return editorId[..length];
    }
}
