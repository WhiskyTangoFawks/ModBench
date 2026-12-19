using System.IO.Abstractions;
using System.Reflection;
using MEditService.Codec.Schema;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Noggog.IO;
using Noggog.WorkEngine;

namespace MEditService.Codec.Serialization;

/// <summary>One game's part of the codec: Mutagen's serialization generator emits colliding code
/// when two games are in one compilation, so each game's project compiles the same source
/// against that game's types.</summary>
public interface IGameCodec
{
    /// <summary>The assembly that holds the game's generated &lt;Type&gt;_Serialization classes.</summary>
    Assembly GeneratedSerializers { get; }

    /// <summary>Under FilePerRecord the root document's stream also comes from streamCreator, so a
    /// caller can capture the mod header without writing a tree. workDropoff is sequential: the
    /// parallel list helpers have a real upstream race.</summary>
    Task SerializeWholeMod(
        IModGetter plugin, string folder, IWorkDropoff workDropoff, CancellationToken cancel,
        IFileSystem? fileSystem = null, ICreateStream? streamCreator = null);

    /// <summary>An in-memory read needs both fileSystem and streamCreator: the reader checks
    /// File.Exists before consulting the stream creator.</summary>
    Task<IMod> DeserializeWholeMod(
        string folder, IWorkDropoff workDropoff, CancellationToken cancel,
        IFileSystem? fileSystem = null, ICreateStream? streamCreator = null);

    /// <summary>The plugin as ADR-0006's proof text: the game's serializer with no customization.</summary>
    Task WriteProofText(IModGetter plugin, Stream text);

    /// <summary>The plugin <see cref="WriteProofText"/> wrote, read back. One codec serves every release of its
    /// game, so the caller names the release.</summary>
    Task<IMod> ReadProofText(Stream text, ModKey modKey, GameRelease release);

    /// <summary>The Spriggit translation package whose format the game's source is written in.</summary>
    string SpriggitPackage { get; }

    /// <summary>The version of <see cref="SpriggitPackage"/> the source is stamped with and read at.</summary>
    string SpriggitVersion { get; }

    /// <summary>The plugin header bit the game names Blueprint, 0 for a game with none.</summary>
    int BlueprintFlag { get; }

    /// <summary>Each plugin header flag that changes how the game loads the plugin, by Mutagen's name for the game, with its bit.
    /// The localized flag is not one: it changes how the plugin's strings are stored.</summary>
    IReadOnlyDictionary<string, int> LoadFlags { get; }

    /// <summary>The header flag combinations xEdit offers a new file of the extension, in <paramref name="release"/>.</summary>
    IReadOnlyList<IReadOnlyList<HeaderFlag>> NewPluginFlags(GameRelease release, ModType type);

    /// <summary>The facts overlaid on the reflected schema of the game's types.</summary>
    SchemaAnnotations Annotations { get; }

    CreationKitShapes CreationKitShapes { get; }

    /// <summary>The header's transient types as comparable values, empty for a game whose header has none.</summary>
    IReadOnlyList<string> TransientTypes(IModGetter plugin);

    /// <summary>A copy of <paramref name="record"/> without the encoding a rewrite may change (ADR-0006), each deleted
    /// record it holds emptied as <see cref="EmptyIfDeleted"/> empties it.</summary>
    IMajorRecordGetter NormalizeEncoding(IMajorRecordGetter record, bool localized);

    /// <summary>Empties <paramref name="record"/>, when it is deleted, to what Mutagen writes of it: its header and its
    /// children, Compressed cleared, as a delete leaves it (xedit.md, divergence 23). A worldspace keeps its fields,
    /// since Mutagen writes it whole.</summary>
    void EmptyIfDeleted(IMajorRecord record);

    /// <summary><paramref name="record"/> as the source's format normalizes it (ADR-0030): each list the format sorts
    /// in its order, and each member it omits as its read leaves it.</summary>
    IMajorRecordGetter NormalizeFormat(IMajorRecordGetter record);

    /// <summary>A mod holding <paramref name="plugin"/>'s header and no record, which the whole-mod
    /// door writes as the header document alone.</summary>
    IModGetter HeaderOnly(IModGetter plugin);
}
