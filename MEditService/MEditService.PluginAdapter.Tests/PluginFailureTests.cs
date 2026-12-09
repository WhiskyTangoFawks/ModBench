using System.Buffers.Binary;
using System.Collections;
using System.Diagnostics.CodeAnalysis;
using System.IO.Compression;
using MEditService.Codec.Schema;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using static MEditService.TestSupport.RawPlugin;

namespace MEditService.PluginAdapter.Tests;

public sealed class LoadFailureReasonTests
{
    [Fact]
    public void TheReason_NamesEveryExceptionOfTheChain_ItsTypeAndMessage_OutermostFirst()
    {
        var outer = new InvalidOperationException("outer boom", new FormatException("inner boom"));

        Assert.Equal("InvalidOperationException: outer boom\nFormatException: inner boom", LoadFailureReason.Of(outer));
    }
}

public sealed class PluginReadabilityTests : IDisposable
{
    private const string PluginName = "Readable.esp";

    private readonly PluginFixtureData _data = new PluginFixtureBuilder("adapter-readability")
        .WithPlugin(PluginName, mod => mod.Npcs.AddNew("Npc"))
        .Build();

    private static readonly IPluginAdapter Adapter = TestAdapters.Mutagen();

    private string PluginPath => Path.Combine(_data.DataFolder, PluginName);

    public void Dispose() => _data.Dispose();

    private static Task<Answer<PluginSource, PluginFailure>> ReadSourceAt(string path) =>
        Adapter.ReadSourceOfAsync(
            new RegisteredPlugin(Path.GetFileName(path), PluginOrigin.DataDirectory, path, PluginProvider.Game, Line: null, HandedStrings.Of(path)),
            EmptyLoadOrder.Of(GameRelease.Fallout4));

    public static TheoryData<string, Func<string, string>, Type> Unreadable => new()
    {
        { "no file", folder => Path.Combine(folder, "Absent.esp"), typeof(PluginFailure.Inaccessible) },
        { "a directory", folder => Directory.CreateDirectory(Path.Combine(folder, "Folder.esp")).FullName, typeof(PluginFailure.Inaccessible) },
        { "an empty file", folder => WrittenAt(Path.Combine(folder, "Empty.esp"), []), typeof(PluginFailure.Unparsed) },
        { "a record that cannot inflate", WithARecordDeclaringALengthItsBytesCannotInflateTo, typeof(PluginFailure.Unparsed) },
    };

    [Theory]
    [MemberData(nameof(Unreadable))]
    public async Task TheSourceOfAPluginThatCannotBeRead_NamesWhy(string _, Func<string, string> pluginIn, Type failure) =>
        Assert.IsType(failure, (await ReadSourceAt(pluginIn(_data.DataFolder))).Failure());

    private static string WrittenAt(string path, byte[] bytes)
    {
        File.WriteAllBytes(path, bytes);
        return path;
    }

    [Fact]
    public async Task APluginAnotherHandleHoldsAgainstSharing_IsInaccessible_UntilThatHandleCloses()
    {
        using (new FileStream(PluginPath, FileMode.Open, FileAccess.Read, FileShare.None))
        {
            Assert.IsType<PluginFailure.Inaccessible>((await ReadSourceAt(PluginPath)).Failure());
        }

        Assert.NotEmpty((await ReadSourceAt(PluginPath)).Answered().Files);
    }

    private const string UninflatablePlugin = "Uninflatable.esp";

    private static string WithARecordDeclaringALengthItsBytesCannotInflateTo(string folder)
    {
        const int MoreThanAnArrayHolds = 0x7FFFFFD0;
        var npc = DeflatedRecord("NPC_", 0x800, CompressionLevel.Optimal, EditorId("Npc"));
        BinaryPrimitives.WriteInt32LittleEndian(npc.AsSpan(24), MoreThanAnArrayHolds);
        return WrittenAt(Path.Combine(folder, UninflatablePlugin), Plugin(Tes4(), Group("NPC_", npc)));
    }

    [Fact]
    public void TheDocumentsOfAPluginWhoseRecordCannotInflate_CarryItAsTheTypesFailure()
    {
        var path = WithARecordDeclaringALengthItsBytesCannotInflateTo(_data.DataFolder);

        using var documents = Adapter.OpenDocuments(
            new ModPath(ModKey.FromFileName(UninflatablePlugin), path), EmptyLoadOrder.Of(GameRelease.Fallout4),
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4), PluginStrings.None, PluginSourceStyles.None).Answered();

        Assert.Empty(documents.Records);
        Assert.Equal("npc_", Assert.Single(documents.Failures).RecordType);
    }

    [Fact]
    public void ARecordReadStoppedByRunningOutOfMemory_ThrowsThatCause_HoweverItIsWrapped()
    {
        using var records = Adapter.OpenRecordLookup(
            new RegisteredPlugin(PluginName, PluginOrigin.DataDirectory, PluginPath, PluginProvider.Game, Line: null, PluginStrings.None),
            EmptyLoadOrder.Of(GameRelease.Fallout4), new SchemasWhoseReadRunsOutOfMemory(), PluginSourceStyles.None).Answered();

        Assert.Throws<OutOfMemoryException>(() => records.TextOf($"000800:{PluginName}"));
    }

    private sealed class SchemasWhoseReadRunsOutOfMemory : IReadOnlyDictionary<string, RecordTableSchema>
    {
        private static InvalidOperationException Wrapped() =>
            new("a wrapper", Activator.CreateInstance<OutOfMemoryException>());

        public RecordTableSchema this[string key] => throw Wrapped();

        public IEnumerable<string> Keys => throw Wrapped();

        public IEnumerable<RecordTableSchema> Values => throw Wrapped();

        public int Count => throw Wrapped();

        public bool ContainsKey(string key) => throw Wrapped();

        public bool TryGetValue(string key, [MaybeNullWhen(false)] out RecordTableSchema value) => throw Wrapped();

        public IEnumerator<KeyValuePair<string, RecordTableSchema>> GetEnumerator() => throw Wrapped();

        IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }
}
