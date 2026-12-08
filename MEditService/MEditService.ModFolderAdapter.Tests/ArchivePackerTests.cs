using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;
using MEditService.ModFolderAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Archives;

namespace MEditService.ModFolderAdapter.Tests;

public sealed class ArchivePackerTests : IDisposable
{
    private const string Mod = "mods/Mod";
    private const string Archive = "Mod - Main.archive";
    private const string Meshes = "Meshes/Actors/A.nif";
    private const string Scripts = "scripts/a.pex";
    private const string Sounds = "Sound/FX/A.wav";

    private static readonly byte[] Mesh = Encoding.ASCII.GetBytes(new string('n', 4000));
    private static readonly byte[] Script = Encoding.ASCII.GetBytes("Scriptname A");
    private static readonly byte[] Sound = Encoding.ASCII.GetBytes(new string('w', 4000));

    private static readonly Ba2Variant Ba2 = new(1, Ba2Contents.General, Compressed: false);
    private static readonly BsaVariant Bsa104 = new(104, Compressed: false);

    private readonly Dictionary<string, Func<Stream>> _assets = [];
    private readonly ScratchDirectory _scratch = new("archive-packer-");

    public static TheoryData<uint, bool> GeneralBa2s => new()
    {
        { 1, false }, { 1, true }, { 2, false }, { 2, true },
    };

    public static TheoryData<uint, bool> TextureBa2s => new() { { 1, false }, { 1, true }, { 2, false }, { 2, true }, { 3, true } };

    public static TheoryData<uint, Ba2Contents, bool> Ba2sNotWritten => new()
    {
        { 0, Ba2Contents.General, false },
        { 4, Ba2Contents.General, false },
        { 3, Ba2Contents.General, true },
        { 3, Ba2Contents.General, false },
        { 3, Ba2Contents.Textures, false },
        { 7, Ba2Contents.General, false },
        { 8, Ba2Contents.General, true },
    };

    public void Dispose() => _scratch.Dispose();

    private (byte[]? Archive, ArchiveStepRefusal? Refusal) Pack(IArchiveVariant variant, IEnumerable<ArchiveFile> files)
    {
        var modFolder = Path.Combine(_scratch, Mod);
        var refusal = new ArchivePacker(new ModFolderRepository()).Pack(TestMarks.Unheld, modFolder, Archive, [.. files], variant);
        var written = Path.Combine(modFolder, Archive);
        return (File.Exists(written) ? File.ReadAllBytes(written) : null, refusal);
    }

    private (byte[]? Archive, ArchiveStepRefusal? Refusal) Pack(IArchiveVariant variant, params string[] files) =>
        Pack(variant, files.Select(file => new ArchiveFile(file, _assets[file])));

    private byte[] Packed(IArchiveVariant variant, params string[] files) =>
        Packed(variant, files.Select(file => new ArchiveFile(file, _assets[file])));

    private byte[] Packed(IArchiveVariant variant, IEnumerable<ArchiveFile> files)
    {
        var (archive, refusal) = Pack(variant, files);
        Assert.Null(refusal);
        return Assert.IsType<byte[]>(archive);
    }

    private ArchiveStepRefusal Refused(IArchiveVariant variant, params string[] files)
    {
        var (archive, refusal) = Pack(variant, files);
        Assert.Null(archive);
        return Assert.IsType<ArchiveStepRefusal>(refusal);
    }

    private ArchivePackerTests WithBytes(string path, byte[] bytes) => WithStream(path, () => new MemoryStream(bytes));

    private ArchivePackerTests WithStream(string path, Func<Stream> open)
    {
        _assets[path] = open;
        return this;
    }

    private IArchiveReader Reader(GameRelease release, byte[] archive)
    {
        var path = System.IO.Path.Combine(_scratch, "read" + System.IO.Path.GetRandomFileName());
        File.WriteAllBytes(path, archive);
        return Mutagen.Bethesda.Archives.Archive.CreateReader(release, path);
    }

    private static Dictionary<string, byte[]> ContentsOf(IArchiveReader reader) =>
        reader.Files.ToDictionary(f => f.Path.Replace('/', '\\'), f => f.GetBytes());

    private ArchivePackerTests WithMeshAndScript() => WithBytes(Meshes, Mesh).WithBytes(Scripts, Script);

    private static void AssertEveryReferenceReaderSees(byte[] archive, Dictionary<string, byte[]> expected)
    {
        Assert.Equal(expected, Ba2Oracle.Read(archive, Ba2Oracle.WabbajackHeaderLength));
        Assert.Equal(expected, Ba2Oracle.Read(archive, Ba2Oracle.CreationsForgeHeaderLength));
    }

    public static TheoryData<GameRelease, IArchiveVariant> ReadByMutagen => new()
    {
        { GameRelease.Fallout4, Ba2 },
        { GameRelease.Fallout4, Ba2 with { Compressed = true } },
        { GameRelease.SkyrimLE, Bsa104 },
        { GameRelease.SkyrimSE, new BsaVariant(105, Compressed: false) },
        { GameRelease.SkyrimSE, new BsaVariant(105, Compressed: true) },
    };

    [Theory]
    [MemberData(nameof(ReadByMutagen))]
    public void AnArchive_ReadsBackThroughMutagenUnderLowercasedBackslashPaths(GameRelease release, IArchiveVariant variant)
    {
        WithMeshAndScript();

        var contents = ContentsOf(Reader(release, Packed(variant, Meshes, Scripts)));

        Assert.Equal(["meshes\\actors\\a.nif", "scripts\\a.pex"], contents.Keys.Order());
        Assert.Equal(Mesh, contents["meshes\\actors\\a.nif"]);
        Assert.Equal(Script, contents["scripts\\a.pex"]);
    }

    [Theory]
    [MemberData(nameof(GeneralBa2s))]
    public void AGeneralBa2_ReadsBackThroughBothReferenceReaders(uint version, bool compressed)
    {
        WithMeshAndScript();

        var archive = Packed(new Ba2Variant(version, Ba2Contents.General, compressed), Meshes, Scripts);

        AssertEveryReferenceReaderSees(archive, new() { ["meshes\\actors\\a.nif"] = Mesh, ["scripts\\a.pex"] = Script });
    }

    [Theory]
    [InlineData("sound/fx/a.wav", true)]
    [InlineData("sound/voice/a.esp/a.wav", true)]
    [InlineData("music/a.xwm", true)]
    [InlineData("strings/a_en.strings", true)]
    [InlineData("sound/voice/a.esp/a.fuz", false)]
    [InlineData("sound/voice/a.esp/a.hkx", false)]
    [InlineData("a.wav", false)]
    [InlineData("meshes/a.nif", false)]
    public void ACompressedBa2_StoresASoundVoiceMusicOrStringsFileByItsFolderRaw(string path, bool raw)
    {
        WithBytes(path, Sound);

        var archive = Packed(new Ba2Variant(1, Ba2Contents.General, Compressed: true), path);

        Assert.Equal(raw, U32(archive, 24 + 24) == 0);
    }

    [Fact]
    public void ACompressedBa2OfASoundAndAMesh_StoresTheSoundRawAndCompressesTheMesh()
    {
        WithBytes(Sounds, Sound).WithBytes(Meshes, Mesh);

        var archive = Packed(Ba2 with { Compressed = true }, Sounds, Meshes);

        Assert.Equal(0u, U32(archive, 24 + 24));
        Assert.NotEqual(0u, U32(archive, 24 + 36 + 24));
        Dictionary<string, byte[]> expected = new() { ["sound\\fx\\a.wav"] = Sound, ["meshes\\actors\\a.nif"] = Mesh };
        AssertEveryReferenceReaderSees(archive, expected);
        Assert.Equal(expected, ContentsOf(Reader(GameRelease.Fallout4, archive)));
    }

    [Theory]
    [InlineData(GameRelease.SkyrimLE, 104u)]
    [InlineData(GameRelease.SkyrimSE, 105u)]
    public void ACompressedBsaOfASoundAndAMesh_StoresTheSoundRawAndCompressesTheMesh(GameRelease release, uint version)
    {
        WithBytes(Sounds, Sound).WithBytes(Meshes, Mesh);

        var archive = Packed(new BsaVariant(version, Compressed: true), Sounds, Meshes);

        Assert.True(archive.AsSpan().IndexOf(Sound) >= 0);
        Assert.True(archive.AsSpan().IndexOf(Mesh) < 0);
        Assert.Equal(Sound, Reader(release, archive).Files.Single(file => file.Path.EndsWith("a.wav", StringComparison.Ordinal)).GetBytes());
    }

    [Theory]
    [MemberData(nameof(TextureBa2s))]
    public void ATexturesBa2_ReadsBackItsPixelDataThroughBothReferenceReaders(uint version, bool compressed)
    {
        var dds = Dds.Dxt1(width: 8, height: 8, mips: 2);
        WithBytes("textures/a_d.dds", dds.File);

        var archive = Packed(new Ba2Variant(version, Ba2Contents.Textures, compressed), "textures/a_d.dds");

        AssertEveryReferenceReaderSees(archive, new() { ["textures\\a_d.dds"] = dds.Pixels });
    }

    [Fact]
    public void AVersion3TexturesBa2_HeaderNamesLz4ItsCompression()
    {
        WithBytes("textures/a_d.dds", Dds.Dxt1(8, 8, 1).File);

        var archive = Packed(new Ba2Variant(3, Ba2Contents.Textures, Compressed: true), "textures/a_d.dds");

        Assert.Equal((1ul, 3u), (U64(archive, 24), U32(archive, 32)));
    }

    [Fact]
    public void ATexturesBa2_ReadsBackThroughMutagenWithItsFormat()
    {
        var dds = Dds.Dxt1(width: 8, height: 8, mips: 2);
        WithBytes("textures/a_d.dds", dds.File);

        var extracted = ContentsOf(Reader(GameRelease.Fallout4, Packed(new Ba2Variant(1, Ba2Contents.Textures, false), "textures/a_d.dds"))).Single();

        Assert.Equal("textures\\a_d.dds", extracted.Key);
        Assert.Equal(dds.Pixels, extracted.Value[^dds.Pixels.Length..]);
        Assert.Equal("DXT1", Encoding.ASCII.GetString(extracted.Value, 84, 4));
    }

    [Fact]
    public void ADdsWithAnExtendedHeader_KeepsItsDxgiFormat()
    {
        var dds = Dds.Bc7(width: 8, height: 8);
        WithBytes("textures/a_n.dds", dds.File);

        var extracted = ContentsOf(Reader(GameRelease.Fallout4, Packed(new Ba2Variant(1, Ba2Contents.Textures, false), "textures/a_n.dds"))).Single().Value;

        Assert.Equal(dds.Pixels, extracted[^dds.Pixels.Length..]);
        Assert.Equal(98u, U32(extracted, 128));
    }

    [Fact]
    public void AGeneralBa2_HeaderNamesTheVersionAndCountAndEachFileHashesItsStemAndFolder()
    {
        const string path = "meshes/actors/character/facegendata/facegeom/ordinator - perks of skyrim.esp/0006c67c.nif";
        WithBytes(path, Mesh);

        var archive = Packed(Ba2, path);

        Assert.Equal("BTDX", Encoding.ASCII.GetString(archive, 0, 4));
        Assert.Equal((1u, 1u), (U32(archive, 4), U32(archive, 12)));
        Assert.Equal("GNRL", Encoding.ASCII.GetString(archive, 8, 4));
        Assert.Equal((0x4A7CEDBDu, "nif\0", 0x241FD466u), (U32(archive, 24), Encoding.ASCII.GetString(archive, 28, 4), U32(archive, 32)));
    }

    [Theory]
    [MemberData(nameof(Ba2sNotWritten))]
    public void ABa2NoReaderAgreesOn_IsNotWritten(uint version, Ba2Contents contents, bool compressed)
    {
        WithMeshAndScript();

        var refusal = Refused(new Ba2Variant(version, contents, compressed), Scripts);

        Assert.Equal(ArchiveRefusal.VariantNotWritten, refusal.Reason);
    }

    [Theory]
    [InlineData(36u)]
    [InlineData(102u)]
    [InlineData(103u)]
    [InlineData(106u)]
    public void ABsaVersionWithoutAWriter_IsNotWritten(uint version)
    {
        WithMeshAndScript();

        var refusal = Refused(new BsaVariant(version, Compressed: false), Scripts);

        Assert.Equal(ArchiveRefusal.VariantNotWritten, refusal.Reason);
    }

    [Fact]
    public void ACompressedBsa104_HoldsTheFileZlibCompressedBehindItsLength()
    {
        WithMeshAndScript();

        var archive = Packed(Bsa104 with { Compressed = true }, Meshes);

        var fileRecord = 36 + 16 + 1 + "meshes\\actors".Length + 1 + 8;
        var (size, offset) = (U32(archive, fileRecord), (int)U32(archive, fileRecord + 4));
        Assert.Equal((uint)Mesh.Length, U32(archive, offset));
        using var inflated = new ZLibStream(new MemoryStream(archive, offset + 4, (int)size - 4), CompressionMode.Decompress);
        using var whole = new MemoryStream();
        inflated.CopyTo(whole);
        Assert.Equal(Mesh, whole.ToArray());
    }

    [Theory]
    [InlineData(104u, new[] { "meshes/a.nif" }, 0x83u, 0x1u, false)]
    [InlineData(104u, new[] { "textures/a_d.dds" }, 0x103u, 0x2u, false)]
    [InlineData(105u, new[] { "textures/a_d.dds" }, 0x107u, 0x2u, false)]
    [InlineData(105u, new[] { "textures/a_d.dds", "interface/a.swf" }, 0x3u, 0x2u, false)]
    [InlineData(104u, new[] { "sound/fx/a.wav" }, 0x13u, 0x8u, false)]
    [InlineData(104u, new[] { "sound/voice/a.fuz" }, 0x3u, 0x10u, false)]
    [InlineData(104u, new[] { "trees/a.spt" }, 0x3u, 0x40u, false)]
    [InlineData(104u, new[] { "scripts/a.pex" }, 0x13u, 0x100u, false)]
    [InlineData(104u, new[] { "scripts/source/a.psc" }, 0x3u, 0x100u, false)]
    [InlineData(105u, new[] { "scripts/a.pex" }, 0x13u, 0x0u, false)]
    [InlineData(105u, new[] { "interface/a.swf" }, 0x3u, 0x0u, false)]
    [InlineData(105u, new[] { "a.nif" }, 0x83u, 0x1u, false)]
    [InlineData(105u, new[] { "meshes/a.nif", "textures/a_d.dds", "sound/fx/a.wav", "scripts/a.pex", "seq/a.seq" }, 0x93u, 0xBu, false)]
    [InlineData(104u, new[] { "lodsettings/a.lod" }, 0x83u, 0x101u, false)]
    [InlineData(104u, new[] { "meshes/actors/a.nif" }, 0x87u, 0x1u, true)]
    public void ABsa_FlagsWhatItsFilesAre(uint version, string[] files, uint archiveFlags, uint fileFlags, bool compressed)
    {
        var archive = Packed(new BsaVariant(version, compressed), files.Select(file => new ArchiveFile(file, () => new MemoryStream(Script))));

        Assert.Equal((archiveFlags, fileFlags), (U32(archive, 12), U32(archive, 32)));
    }

    [Theory]
    [InlineData(GameRelease.SkyrimLE, 104u, false)]
    [InlineData(GameRelease.SkyrimSE, 105u, false)]
    [InlineData(GameRelease.SkyrimSE, 105u, true)]
    public void ABsaOfTextures_ReadsBackThroughMutagenWithEachFilesNameEmbeddedBeforeItsData(GameRelease release, uint version, bool compressed)
    {
        WithBytes("textures/a_d.dds", Mesh).WithBytes("textures/cube_e.dds", Script);

        var archive = Packed(new BsaVariant(version, compressed), "textures/a_d.dds", "textures/cube_e.dds");

        var contents = ContentsOf(Reader(release, archive));
        Assert.Equal(Mesh, contents["textures\\a_d.dds"]);
        Assert.Equal(Script, contents["textures\\cube_e.dds"]);
        Assert.True(archive.AsSpan().IndexOf("\u0010textures\\a_d.dds"u8) >= 0);
    }

    [Fact]
    public void ABsa_HashesFoldersAndFilesTheWayTheGameDoes()
    {
        WithBytes("textures/excellent/ninelives.dds", Script);

        var archive = Packed(Bsa104, "textures/excellent/ninelives.dds");

        const int folderRecord = 36;
        Assert.Equal((0x0542982074126E74UL, 1u), (U64(archive, folderRecord), U32(archive, folderRecord + 8)));
        Assert.Equal(folderRecord + 16 + "ninelives.dds".Length + 1u, U32(archive, folderRecord + 12));
        var fileRecord = folderRecord + 16 + 1 + "textures\\excellent".Length + 1;
        Assert.Equal(0x66685F1E6E09E5F3UL, U64(archive, fileRecord));
    }

    [Fact]
    public void ABsa_ListsItsFoldersInTheOrderOfTheirHashes()
    {
        WithBytes("b/z.txt", Script).WithBytes("a/y.txt", Script).WithBytes("a/x.txt", Script);

        var archive = Packed(Bsa104, "b/z.txt", "a/y.txt", "a/x.txt");

        var hashes = Enumerable.Range(0, 2).Select(i => U64(archive, 36 + 16 * i)).ToList();
        Assert.Equal(hashes.Order(), hashes);
    }

    [Fact]
    public void ABsa_ListsTheFilesOfAFolderInTheOrderOfTheirHashes()
    {
        WithBytes("a/zz.txt", Script).WithBytes("a/ab.txt", Script).WithBytes("a/m.txt", Script);

        var archive = Packed(Bsa104, "a/zz.txt", "a/ab.txt", "a/m.txt");

        var firstFileRecord = 36 + 16 + 1 + "a".Length + 1;
        var hashes = Enumerable.Range(0, 3).Select(i => U64(archive, firstFileRecord + 16 * i)).ToList();
        Assert.Equal(hashes.Order(), hashes);
    }

    [Fact]
    public void ABsa_SpellsANameInWindows1252()
    {
        WithBytes("scripts/it’s.pex", Script);

        var archive = Packed(Bsa104, "scripts/it’s.pex");

        Assert.Contains((byte)0x92, archive);
    }

    [Fact]
    public void ABsa_RefusesANameWindows1252CannotSpell()
    {
        WithBytes("scripts/日本.pex", Script);

        var refusal = Refused(Bsa104, "scripts/日本.pex");

        Assert.Equal(ArchiveRefusal.FileNotPackable, refusal.Reason);
    }

    [Fact]
    public void ABsa_RefusesAFileWhoseSizeSetsTheCompressionBit()
    {
        WithStream("scripts/big.pex", () => new LengthOnlyStream(1L << 30));

        var refusal = Refused(Bsa104, "scripts/big.pex");

        Assert.Equal(ArchiveRefusal.FileNotPackable, refusal.Reason);
        Assert.Contains("scripts/big.pex", refusal.Message);
    }

    [Fact]
    public void AFileThatCannotBeRead_WritesNoArchive()
    {
        WithMeshAndScript();
        WithStream(Scripts, () => throw new IOException("held by another process"));

        var refusal = Refused(Ba2, Meshes, Scripts);

        Assert.Equal(ArchiveRefusal.NotWritten, refusal.Reason);
    }

    [Fact]
    public void AStreamThatCannotBeRead_IsNotAVariantRefusal()
    {
        WithStream(Scripts, () => throw new NotSupportedException("no reads"));

        var refusal = Refused(Ba2, Scripts);

        Assert.Equal(ArchiveRefusal.NotWritten, refusal.Reason);
    }

    [Theory]
    [InlineData("textures/a.txt")]
    [InlineData("textures/unknown_format.dds")]
    [InlineData("textures/array.dds")]
    [InlineData("textures/volume.dds")]
    [InlineData("textures/empty.dds")]
    public void ATexturesBa2_RefusesAFileThatIsNoSingle2DTextureOfAKnownFormat(string path)
    {
        var unknownFormat = Dds.Dxt1(8, 8, 1).File;
        BinaryPrimitives.WriteUInt32LittleEndian(unknownFormat.AsSpan(84), 0x31545845);
        var array = Dds.Bc7(8, 8).File;
        BinaryPrimitives.WriteUInt32LittleEndian(array.AsSpan(128 + 12), 2);
        var volume = Dds.Dxt1(8, 8, 1).File;
        BinaryPrimitives.WriteUInt32LittleEndian(volume.AsSpan(112), 0x200000);
        WithBytes("textures/a.txt", Script)
            .WithBytes("textures/unknown_format.dds", unknownFormat)
            .WithBytes("textures/array.dds", array)
            .WithBytes("textures/volume.dds", volume)
            .WithBytes("textures/empty.dds", Dds.Dxt1(8, 8, 1).File[..128]);

        var refusal = Refused(new Ba2Variant(1, Ba2Contents.Textures, false), path);

        Assert.Equal(ArchiveRefusal.FileNotPackable, refusal.Reason);
        Assert.Contains(path, refusal.Message);
    }

    private static uint U32(byte[] bytes, int at) => BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(at));

    private static ulong U64(byte[] bytes, int at) => BinaryPrimitives.ReadUInt64LittleEndian(bytes.AsSpan(at));

    private sealed class LengthOnlyStream(long length) : Stream
    {
        public override bool CanRead => true;

        public override bool CanSeek => true;

        public override bool CanWrite => false;

        public override long Length => length;

        public override long Position { get; set; }

        public override void Flush()
        {
        }

        public override int Read(byte[] buffer, int offset, int count) => 0;

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}

public sealed class ArchivePackerBytesTests : IDisposable
{
    private readonly ScratchDirectory _scratch = new("archive-packer-bytes-");

    public void Dispose() => _scratch.Dispose();

    private byte[] Packed(IArchiveVariant variant, params (string Path, byte[] Bytes)[] files)
    {
        var refusal = new ArchivePacker(new ModFolderRepository())
            .Pack(TestMarks.Unheld, _scratch, "out.archive", [.. files.Select(file => new ArchiveFile(file.Path, () => new MemoryStream(file.Bytes)))], variant);
        Assert.Null(refusal);
        return File.ReadAllBytes(Path.Combine(_scratch, "out.archive"));
    }

    [Fact]
    public void AGeneralBa2_IsTheSameBytesOnEveryMachine()
    {
        var archive = Packed(new Ba2Variant(1, Ba2Contents.General, Compressed: true),
            ("Meshes/Actors/A.nif", Encoding.ASCII.GetBytes(string.Concat(Enumerable.Repeat("nif data ", 500)))),
            ("scripts/a.pex", Encoding.ASCII.GetBytes("Scriptname A")));

        Golden.VerifyBytes("pack-general.ba2", archive);
    }

    [Fact]
    public void ATexturesBa2_IsTheSameBytesOnEveryMachine()
    {
        var archive = Packed(new Ba2Variant(1, Ba2Contents.Textures, Compressed: true), ("textures/a_d.dds", Dds.Dxt1(width: 64, height: 64, mips: 4).File));

        Golden.VerifyBytes("pack-textures.ba2", archive);
    }

    [Fact]
    public void ACompressedBsa_IsTheSameBytesOnEveryMachine()
    {
        var archive = Packed(new BsaVariant(104, Compressed: true),
            ("Meshes/Actors/A.nif", Encoding.ASCII.GetBytes(string.Concat(Enumerable.Repeat("nif data ", 500)))),
            ("scripts/a.pex", Encoding.ASCII.GetBytes("Scriptname A")));

        Golden.VerifyBytes("pack-compressed.bsa", archive);
    }
}
