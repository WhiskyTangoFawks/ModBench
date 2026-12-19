extern alias Proof;

using System.Collections.Concurrent;
using System.IO.Abstractions;
using System.Reflection;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Mutagen.Bethesda.Serialization.Newtonsoft;
using Mutagen.Bethesda.Strings;
using Noggog;
using Noggog.IO;
using Noggog.WorkEngine;

namespace MEditService.Codec.Game;

/// <summary>The one compile-time seed the Mutagen serialization source generator needs to emit
/// &lt;Type&gt;_Serialization classes for the game this project compiles against.</summary>
internal sealed class GameCodec : IGameCodec
{
    // The generator seeds from the compile-time type of argument 0 of a MutagenJsonConverter.Instance
    // call; there is no per-record seed shape, and a mod-shaped seed emits the entire schema plus a
    // public whole-mod mixin.

    // Exactly one mod-typed bootstrap call site may exist per assembly: the generated mixin file is
    // named after the seeded type, so a second collides (CS8785).

    // extraMeta is named explicitly: the generator otherwise takes positional index 5 (here
    // `cancel`) as the meta type and emits a broken CancellationToken_Serializations class. Passing
    // a non-null extraMeta anywhere emits a colliding overload (CS0111).

    public Assembly GeneratedSerializers => typeof(GameCodec).Assembly;

    public string SpriggitPackage => BuildMetadata(nameof(SpriggitPackage));

    public string SpriggitVersion => BuildMetadata(nameof(SpriggitVersion));

    private static string BuildMetadata(string key) =>
        typeof(GameCodec).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>().Single(attribute => attribute.Key == key).Value
        ?? throw new InvalidOperationException($"The build holds no {key}.");

    public SchemaAnnotations Annotations => GameAnnotations.Table;

    public int BlueprintFlag => GameSpecifics.BlueprintFlag;

    public IReadOnlyDictionary<string, int> LoadFlags => GameSpecifics.LoadFlags;

    public IReadOnlyList<IReadOnlyList<HeaderFlag>> NewPluginFlags(GameRelease release, ModType type) => GameSpecifics.NewPluginFlags(release, type);

    public CreationKitShapes CreationKitShapes => GameSpecifics.CreationKitShapes;

    public IReadOnlyList<string> TransientTypes(IModGetter plugin) => GameSpecifics.TransientTypes((IGameModGetter)plugin);

    public Task SerializeWholeMod(
        IModGetter plugin, string folder, IWorkDropoff workDropoff, CancellationToken cancel,
        IFileSystem? fileSystem = null, ICreateStream? streamCreator = null) =>
        MutagenJsonConverter.Instance.Serialize(
            (IGameModGetter)plugin, folder, extraMeta: null, workDropoff: workDropoff,
            fileSystem: fileSystem, streamCreator: streamCreator, cancel: cancel);

    // Argument 0 is the folder, not a mod, so this call site emits no mixin and cannot collide (CS8785).
    public async Task<IMod> DeserializeWholeMod(
        string folder, IWorkDropoff workDropoff, CancellationToken cancel,
        IFileSystem? fileSystem = null, ICreateStream? streamCreator = null)
        => AbsentIndexes.Fill<IMod>(await MutagenJsonConverter.Instance.Deserialize(
            folder, workDropoff: workDropoff, fileSystem: fileSystem, streamCreator: streamCreator, cancel: cancel));

    public Task WriteProofText(IModGetter plugin, Stream text) => Proof::MEditService.Codec.Proof.ProofSerializer.Serialize(plugin, text);

    public Task<IMod> ReadProofText(Stream text, ModKey modKey, GameRelease release) =>
        Proof::MEditService.Codec.Proof.ProofSerializer.Deserialize(text, modKey, release);

    // Serialized from a header-only clone: a full-mod walk costs ~1.5 s per plugin, the clone 1 ms,
    // byte-identical.
    public IModGetter HeaderOnly(IModGetter plugin)
    {
        var source = (IGameModGetter)plugin;
        var clone = ModFactory<GameMod>.Activator(source.ModKey, source.GameRelease);
        clone.ModHeader.DeepCopyIn(source.ModHeader);
        return clone;
    }

    public IMajorRecordGetter NormalizeEncoding(IMajorRecordGetter record, bool localized)
    {
        var type = record.GetType();
        if (record is not (ICellGetter or IWorldspaceGetter or IDialogTopicGetter) && !HoldsADeletedRecord(record) && !GameSpecifics.Normalizes(record)
            && !Targets.CanReach(type) && !Breaks.CanReach(type) && (localized || !StringHolders.CanReach(type)))
            return record;
        var copy = record.DeepCopy();
        Targets.ForEach(copy, DefaultTargetAsRead);
        Breaks.ForEach(copy, VersioningBreaks.KeepFirst);
        if (!localized) StringHolders.ForEach(copy, InDefaultLanguage);
        switch (copy)
        {
            case Cell cell:
                ZeroCellGroupFields(cell);
                break;
            case Worldspace worldspace:
                worldspace.SubCellsTimestamp = 0;
                worldspace.SubCellsUnknown = 0;
                foreach (var block in worldspace.SubCells)
                {
                    block.LastModified = 0;
                    block.Unknown = 0;
                    foreach (var subBlock in block.Items)
                    {
                        subBlock.LastModified = 0;
                        subBlock.Unknown = 0;
                        foreach (var nestedCell in subBlock.Items) ZeroCellGroupFields(nestedCell);
                        subBlock.Items.SetTo(subBlock.Items.OrderBy(c => c.FormKey.ToString(), StringComparer.Ordinal).ToList());
                    }
                    block.Items.SetTo(block.Items.OrderBy(s => s.BlockNumberX).ThenBy(s => s.BlockNumberY).ToList());
                }
                worldspace.SubCells.SetTo(worldspace.SubCells.OrderBy(b => b.BlockNumberX).ThenBy(b => b.BlockNumberY).ToList());
                if (worldspace.TopCell is { } topCell) ZeroCellGroupFields(topCell);
                break;
            case DialogTopic topic:
                ZeroTopicGroupFields(topic);
                break;
        }
        Records.ForEach(copy, record => EmptyIfDeleted((IMajorRecord)record));
        GameSpecifics.Normalize(copy);
        return copy;
    }

    public IMajorRecordGetter NormalizeFormat(IMajorRecordGetter record) => FormatNormalization.Of(record);

    private static bool HoldsADeletedRecord(IMajorRecordGetter record) =>
        (record.MajorRecordFlagsRaw & DeletedFlag.Bit) != 0 || ContainerChildFields.EnumerateChildren(record).Any(child => HoldsADeletedRecord(child.Child));

    private static readonly RecordGraph Records = new(typeof(IMajorRecordGetter).IsAssignableFrom);

    // Mutagen writes a deleted record as its header alone, and a container's children after it. A worldspace is the
    // exception: WriteWorldspacesParallel skips WriteMajorRecord's deleted return. Compressed goes with the fields, as
    // a delete clears it.
    public void EmptyIfDeleted(IMajorRecord record)
    {
        if ((record.MajorRecordFlagsRaw & DeletedFlag.Bit) == 0 || record is IWorldspaceGetter) return;

        var children = ContainerChildFields.EnumerateChildren(record).ToList();
        var header = HeaderMembersOf(record.GetType()).Select(property => (Property: property, Value: property.GetValue(record))).ToList();
        ((IClearable)record).Clear();
        foreach (var (property, value) in header) property.SetValue(record, value);
        record.MajorRecordFlagsRaw &= ~CompressedFlag.Bit;
        foreach (var (slot, _, child) in children) ContainerChildFields.TryAddChildToSlot(record, slot, (IMajorRecord)child, out _);
    }

    private static readonly ConcurrentDictionary<Type, PropertyInfo[]> HeaderMembersByType = new();

    private static PropertyInfo[] HeaderMembersOf(Type type) => HeaderMembersByType.GetOrAdd(type, declaring =>
        [.. GameAnnotations.Table.RecordHeaderMembers
            .Select(member => declaring.GetProperty(member.MemberName))
            .OfType<PropertyInfo>()
            .Where(property => property.CanWrite)]);

    private static readonly RecordGraph Targets = new(type => type == typeof(LocationTargetRadius));

    // Mutagen's default target is a fallback of type NearReference, whose bytes it reads back as an
    // empty reference.
    private static void DefaultTargetAsRead(object node)
    {
        var radius = (LocationTargetRadius)node;
        if (radius.Target is LocationFallback { Type: LocationTargetRadius.LocationType.NearReference, Data: 0 })
            radius.Target = new LocationTarget();
    }

    private static readonly RecordGraph Breaks = new(type => type.IsClass && VersioningBreaks.VersioningOf(type) is not null);

    private static readonly ConcurrentDictionary<Type, PropertyInfo[]> StringPropertiesByType = new();

    private static PropertyInfo[] StringProperties(Type type) => StringPropertiesByType.GetOrAdd(type, declaring =>
        [.. declaring.GetProperties(BindingFlags.Public | BindingFlags.Instance)
            .Where(p => p.CanWrite && p.PropertyType == typeof(TranslatedString))]);

    private static readonly RecordGraph StringHolders = new(type => StringProperties(type).Length > 0);

    // A plugin that is not localized holds a string's text, or the empty text, and never its language, so a reread holds
    // the text in the language the read gives. Text in another language alone is lost.
    private static void InDefaultLanguage(object holder)
    {
        foreach (var property in StringProperties(holder.GetType()))
        {
            if (property.GetValue(holder) is TranslatedString held && (held.String ?? (held.Any() ? null : "")) is { } written)
                property.SetValue(holder, new TranslatedString(TranslatedString.DefaultLanguage, written));
        }
    }

    internal static void ZeroTopicGroupFields(DialogTopic topic)
    {
        topic.Timestamp = 0;
        topic.Unknown = 0;
    }

    private static void ZeroCellGroupFields(Cell cell)
    {
        cell.Timestamp = 0;
        cell.UnknownGroupData = 0;
        cell.PersistentTimestamp = 0;
        cell.PersistentUnknownGroupData = 0;
        cell.TemporaryTimestamp = 0;
        cell.TemporaryUnknownGroupData = 0;
    }
}
