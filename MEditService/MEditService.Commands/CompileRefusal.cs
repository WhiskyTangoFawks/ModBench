using System.Text.Json.Serialization;

namespace MEditService.Commands;

/// <summary>Why compile refused a plugin (ADR-0019): each value is a different way out.</summary>
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum CompileRefusal
{
    None,

    /// <summary>The load order holds no plugin of the file name and origin the gesture named.</summary>
    PluginNotInLoadOrder,

    /// <summary>The plugin is in no built mod, so it has no plugin source; the way out is init.</summary>
    PluginNotBuiltPlugin,

    /// <summary>The plugin's source cannot be read; the way out is fixing what does not read.</summary>
    PluginSourceUnreadable,

    /// <summary>Compile refuses the plugin's source, and regenerating it from the plugin would clear that.</summary>
    SourceRegenerable,

    /// <summary>Another plugin source of the mod has the same name but for case, which one mod folder cannot hold on
    /// Windows; the way out is renaming or removing one.</summary>
    TwinPluginSources,

    /// <summary>The plugin's mod source holds no plugin source for it; the way out is decompile.</summary>
    NoSource,

    /// <summary>A source document could not be opened, as another program holds it; the way out is
    /// closing that program.</summary>
    SourceFileHeld,

    /// <summary>A source file the Codec refuses, or source that differs from what it produces (ADR-0006), and
    /// regenerating it would not clear that.</summary>
    SourceDoesNotParse,

    /// <summary>The plugin written from the source would not hold a value the source does, such as a list element
    /// Mutagen writes no bytes for, or would not read back; the way out is editing what the refusal names.</summary>
    SourceValueDropped,

    /// <summary>Two records given, or two source files the record index's read lets through, claim one FormKey; which to keep is
    /// the user's call.</summary>
    FormKeyCollision,

    /// <summary>A plugin whose header flag, light or medium, limits its FormIDs holds a native FormID outside
    /// that range.</summary>
    FormIdOutsideFlagLimit,

    /// <summary>A FormID the masters cannot map, so no binary is written (ADR-0008).</summary>
    FormIdUnmappable,

    /// <summary>In a game whose masters carry a style, the source references a plugin the load order does not
    /// hold, so the write cannot address its FormIDs; the way out is that plugin in the load order.</summary>
    MasterNotInLoadOrder,

    /// <summary>A master the source references has a header that does not read, so the write cannot
    /// address its FormIDs; the way out is fixing or restoring that master.</summary>
    MasterUnreadable,

    /// <summary>The file system refused the write (ADR-0003); the source is untouched, so compiling again
    /// rebuilds it.</summary>
    WriteFailed,

    /// <summary>git is not on PATH (ADR-0007), a cause no plugin of a selection escapes.</summary>
    GitUnavailable,

    /// <summary>No load order has been received, so the gesture has nothing to act on.</summary>
    NoLoadOrder,
}
