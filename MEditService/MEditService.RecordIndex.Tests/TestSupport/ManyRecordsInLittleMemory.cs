using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class ManyRecordsInLittleMemory : IDisposable
{
    private const string Master = "Master.esm";
    private const string Copies = "Copies.esp";
    protected const string Script = "Ns:Attached";
    private const long MemoryLimit = 128_000_000;
    private const int Records = 400;
    private const int UnspillableNameLength = 100_000;
    private const int AnEighthOfMemoryNameLength = 8_000_000;

    private protected static readonly PluginAddress Mastered = new(Master, PluginOrigin.DataDirectory);
    private protected static readonly PluginAddress Copier = new(Copies, PluginOrigin.DataDirectory);

    private protected readonly PluginFixtureData _fixture = new PluginFixtureBuilder("many-records-memory")
        .WithPlugin(Master).WithPlugin(Copies).Build();

    public void Dispose() => _fixture.Dispose();

    private protected static string FormKeyOf(int i) => $"{0x800 + i:X6}:{Master}";

    private static IEnumerable<PluginDocument> Items(IReadOnlyList<int> nameLengths, char letter) => nameLengths.Select((nameLength, i) =>
        new PluginDocument("misc", FormKeyOf(i), $$$"""
            {"FormKey": "{{{FormKeyOf(i)}}}", "EditorID": "Item{{{i}}}", "Name": "{{{new string(letter, nameLength)}}}",
             "VirtualMachineAdapter": {"Scripts": [{"Name": "{{{Script}}}"}]}}
            """));

    private protected OpenedIndex Reconciled(params int[] nameLengths) =>
        Indexes.Reconciled(_fixture, _fixture.InstanceRoot, new MadeUpAdapter(
            (Master, () => Items(nameLengths, 'x')),
            (Copies, () => Items(nameLengths, 'y'))), memoryLimit: MemoryLimit);

    public static TheoryData<int[]> NameLengths => new()
    {
        Enumerable.Repeat(UnspillableNameLength, Records).ToArray(),
        new[] { AnEighthOfMemoryNameLength, UnspillableNameLength, AnEighthOfMemoryNameLength },
    };
}
