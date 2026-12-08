namespace MEditService.Commands;

/// <summary>Why the create gesture wrote no plugin, and the message naming the way out.</summary>
public sealed record PluginCreateRefused(PluginCreateRefusal Refusal, string Message);

/// <summary>Why a create wrote nothing, each leaving the folder as it was (create-plugin, Refusals).</summary>
public enum PluginCreateRefusal
{
    FolderGone,
    FileExists,

    /// <summary>The place's plugin source compiles to the plugin, or cannot be read to say it does not, so its next compile could
    /// overwrite what was written.</summary>
    HoldsPluginSource,
    LightPluginUnsupported,
    NotAPluginFile,
    OriginNotAMod,
    FlagsNeeded,
    FlagsNotOffered,

    /// <summary>The file system refused the write (ADR-0003), and the way out is outside Modbench.</summary>
    WriteFailed,

    /// <summary>No load order has been received, so the gesture has nothing to act on.</summary>
    NoLoadOrder,
}
