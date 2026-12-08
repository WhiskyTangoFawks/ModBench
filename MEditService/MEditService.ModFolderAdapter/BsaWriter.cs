using System.Text;
using ICSharpCode.SharpZipLib.Zip.Compression;
using ICSharpCode.SharpZipLib.Zip.Compression.Streams;
using K4os.Compression.LZ4;
using K4os.Compression.LZ4.Streams;

namespace MEditService.ModFolderAdapter;

internal static class BsaWriter
{
    private const uint LongRecordVersion = 105;
    private const uint FirstVersion = 104;
    private const int HeaderLength = 36;
    private const int FileRecordLength = 16;
    private const uint CompressionFlipBit = 1 << 30;

    private static readonly Encoding Windows1252 = CodePagesEncodingProvider.Instance.GetEncoding(
        1252, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback) ?? throw new InvalidOperationException("Windows-1252 is missing.");

    private sealed record Entry(PackedFile Packed, byte[] Spelling, ulong Digest);

    private sealed record Group(byte[] Spelling, ulong Digest, List<Entry> Entries)
    {
        public int BlockLength => 1 + Spelling.Length + FileRecordLength * Entries.Count;
    }

    public static bool Writes(BsaVariant variant) => variant.Version is >= FirstVersion and <= LongRecordVersion;

    public static void Write(Stream output, BsaVariant variant, IReadOnlyList<PackedFile> files)
    {
        var folders = Groups(files);
        var fileNames = folders.SelectMany(folder => folder.Entries).Select(file => file.Spelling).ToList();
        var folderRecordLength = variant.Version == LongRecordVersion ? 24 : 16;
        var blocksStart = HeaderLength + folderRecordLength * folders.Count;
        var namesStart = blocksStart + folders.Sum(folder => folder.BlockLength);
        var fileNamesLength = fileNames.Sum(name => name.Length);

        var (archiveFlags, fileFlags) = BsaFlags.Derive(variant.Version, variant.Compressed, files);
        output.Position = namesStart + fileNamesLength;
        var stored = folders.SelectMany(folder => folder.Entries).Select(file => Store(output, file.Packed, variant.Version, archiveFlags)).ToList();

        using var head = new MemoryStream();
        using var writer = new BinaryWriter(head, Encoding.UTF8, leaveOpen: true);
        writer.Write("BSA\0"u8);
        writer.Write(variant.Version);
        writer.Write((uint)HeaderLength);
        writer.Write(archiveFlags);
        writer.Write((uint)folders.Count);
        writer.Write((uint)files.Count);
        writer.Write((uint)folders.Sum(folder => folder.Spelling.Length));
        writer.Write((uint)fileNamesLength);
        writer.Write(fileFlags);

        var blockStart = blocksStart;
        foreach (var folder in folders)
        {
            writer.Write(folder.Digest);
            writer.Write((uint)folder.Entries.Count);
            var offset = blockStart + fileNamesLength;
            if (variant.Version == LongRecordVersion)
            {
                writer.Write(0u);
                writer.Write((ulong)offset);
            }
            else
            {
                writer.Write((uint)offset);
            }

            blockStart += folder.BlockLength;
        }

        var next = 0;
        foreach (var folder in folders)
        {
            writer.Write((byte)folder.Spelling.Length);
            writer.Write(folder.Spelling);
            foreach (var file in folder.Entries)
            {
                writer.Write(file.Digest);
                writer.Write(stored[next].Size);
                writer.Write(stored[next].Offset);
                next++;
            }
        }

        foreach (var name in fileNames) writer.Write(name);

        output.Position = 0;
        head.WriteTo(output);
    }

    private static List<Group> Groups(IReadOnlyList<PackedFile> files)
    {
        var folders = files
            .GroupBy(file => file.Folder)
            .Select(group => new Group(
                Terminated(group.Key, group.First()),
                Hash(group.Key, string.Empty),
                [.. group.Select(file => new Entry(file, Terminated(file.FileName, file), Hash(file.Stem, file.Extension))).OrderBy(file => file.Digest)]))
            .OrderBy(folder => folder.Digest)
            .ToList();
        if (folders.Any(folder => folder.Spelling.Length > byte.MaxValue))
            throw new InvalidDataException("A BSA folder's name is at most 254 characters.");
        RefuseSameHash(folders.Select(folder => (folder.Digest, folder.Entries[0].Packed)), "folders");
        foreach (var folder in folders) RefuseSameHash(folder.Entries.Select(file => (file.Digest, file.Packed)), "files");
        return folders;
    }

    private static void RefuseSameHash(IEnumerable<(ulong Hash, PackedFile File)> hashed, string what)
    {
        var same = hashed.GroupBy(h => h.Hash).FirstOrDefault(group => group.Count() > 1);
        if (same is not null)
            throw new InvalidDataException($"A BSA tells {what} apart by hash, and {string.Join(" and ", same.Select(h => $"'{h.File.Source}'"))} hash alike.");
    }

    private static byte[] Terminated(string name, PackedFile file)
    {
        try
        {
            return [.. Windows1252.GetBytes(name), 0];
        }
        catch (EncoderFallbackException)
        {
            throw new InvalidDataException($"'{file.Source}' has characters a BSA cannot spell.");
        }
    }

    private static (uint Size, uint Offset) Store(Stream output, PackedFile file, uint version, uint archiveFlags)
    {
        using var content = file.Open();
        var offset = checked((uint)output.Position);
        RefuseASizeTheFlagBitReads(file, content.Length);
        if ((archiveFlags & BsaFlags.EmbeddedNames) != 0) WriteEmbeddedName(output, file);
        var compressedArchive = (archiveFlags & BsaFlags.Compressed) != 0;
        if (!compressedArchive || BsaFlags.StoredRaw(file))
        {
            content.CopyTo(output);
            var size = checked((uint)(output.Position - offset));
            return (compressedArchive ? size | CompressionFlipBit : size, offset);
        }

        using (var writer = new BinaryWriter(output, Encoding.UTF8, leaveOpen: true))
            writer.Write(checked((uint)content.Length));
        if (version == LongRecordVersion)
        {
            using var lz4 = LZ4Stream.Encode(output, new LZ4EncoderSettings { CompressionLevel = LZ4Level.L09_HC }, leaveOpen: true);
            content.CopyTo(lz4);
        }
        else
        {
            using var zlib = new DeflaterOutputStream(output, new Deflater(Deflater.DEFAULT_COMPRESSION)) { IsStreamOwner = false };
            content.CopyTo(zlib);
        }

        var stored = output.Position - offset;
        RefuseASizeTheFlagBitReads(file, stored);
        return ((uint)stored, offset);
    }

    private static void WriteEmbeddedName(Stream output, PackedFile file)
    {
        var name = Terminated(file.Name, file)[..^1];
        if (name.Length > byte.MaxValue) throw new InvalidDataException($"'{file.Source}' has a path too long for a BSA's embedded name.");
        output.WriteByte((byte)name.Length);
        output.Write(name);
    }

    private static void RefuseASizeTheFlagBitReads(PackedFile file, long size)
    {
        if (size >= CompressionFlipBit)
            throw new InvalidDataException($"'{file.Source}' is too large for a BSA: a size of 1 GiB or more reads as a compression flag.");
    }

    private static ulong Hash(string name, string extension)
    {
        if (name.Length == 0) return 0;
        var chars = Windows1252.GetBytes(name);
        var low = chars[^1] | (chars.Length >= 3 ? (uint)chars[^2] << 8 : 0) | (uint)(byte)chars.Length << 16 | (uint)chars[0] << 24;
        low |= extension switch
        {
            ".kf" => 0x80u,
            ".nif" => 0x8000u,
            ".dds" => 0x8080u,
            ".wav" => 0x80000000u,
            _ => 0u,
        };
        var high = Polynomial(chars.AsSpan(1..Math.Max(1, chars.Length - 2))) + Polynomial(Windows1252.GetBytes(extension));
        return ((ulong)high << 32) + low;
    }

    private static uint Polynomial(ReadOnlySpan<byte> bytes)
    {
        var hash = 0u;
        foreach (var b in bytes) hash = unchecked(hash * 0x1003f + b);
        return hash;
    }
}
