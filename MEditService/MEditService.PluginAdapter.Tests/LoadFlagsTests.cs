using System.Buffers.Binary;
using System.IO.Hashing;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.PluginAdapter.Tests;

public sealed class PluginLoadFlagsTests : IDisposable
{
    private static readonly IPluginAdapter Adapter = TestAdapters.Mutagen();

    private readonly ScratchDirectory _scratch = new("plugin-load-flags-");

    public void Dispose() => _scratch.Dispose();

    private string Written(string fileName, Action<Fallout4Mod> shape)
    {
        var path = Path.Combine(_scratch, fileName);
        var mod = new Fallout4Mod(ModKey.FromFileName(fileName), Fallout4Release.Fallout4);
        shape(mod);
        mod.WriteToBinary(path);
        return path;
    }

    private static string HashOf(string path)
    {
        Span<byte> digest = stackalloc byte[sizeof(ulong)];
        BinaryPrimitives.WriteUInt64LittleEndian(digest, XxHash64.HashToUInt64(File.ReadAllBytes(path)));
        return Convert.ToBase64String(digest);
    }

    public static TheoryData<string, Action<Fallout4Mod>, bool, Action<Fallout4Mod>> Settings => new()
    {
        { "set", _ => { }, true, mod => mod.IsSmallMaster = true },
        { "cleared", mod => mod.IsSmallMaster = true, false, _ => { } },
        { "set over records inside the light range", HoldingNativeId(0x800), true, mod => { HoldingNativeId(0x800)(mod); mod.IsSmallMaster = true; } },
    };

    [Theory]
    [MemberData(nameof(Settings))]
    public void SettingAFlag_ChangesNoOtherByte_AndAnswersTheHashItWrote(string _, Action<Fallout4Mod> before, bool small, Action<Fallout4Mod> after)
    {
        var path = Written("Plugin.esp", before);
        var expected = Written("Expected.esp", after);

        var written = Adapter.SetLoadFlags(TestMarks.Unheld, path, new Dictionary<string, bool> { ["Small"] = small }, GameRelease.Fallout4).Answered();

        Assert.Equal(File.ReadAllBytes(expected), File.ReadAllBytes(path));
        Assert.Equal(HashOf(expected), written);
    }

    [Fact]
    public void SettingAFlag_UnderAMarkThatDoesNotHoldThePlugin_IsRefused_AndLeavesItAsItWas()
    {
        var path = Written("Plugin.esp", _ => { });
        var before = File.ReadAllBytes(path);

        Assert.Throws<InvalidOperationException>(() => Adapter.SetLoadFlags(TestMarks.ForNone, path, new Dictionary<string, bool> { ["Small"] = true }, GameRelease.Fallout4));

        Assert.Equal(before, File.ReadAllBytes(path));
    }

    [Fact]
    public void AWrite_LeavesNoTempBesideThePlugin()
    {
        var plain = Written("Plain.esp", _ => { });

        Adapter.SetLoadFlags(TestMarks.Unheld, plain, new Dictionary<string, bool> { ["Master"] = true }, GameRelease.Fallout4).Answered();

        Assert.Equal(["Plain.esp"], Directory.GetFiles(_scratch).Select(Path.GetFileName));
    }

    [Fact]
    public void AFileThatIsNoPlugin_IsAFailure_AndLeftAsItWas()
    {
        var path = Path.Combine(_scratch, "Not.esp");
        File.WriteAllBytes(path, new byte[64]);

        Assert.IsType<PluginFailure.Unparsed>(Adapter.SetLoadFlags(TestMarks.Unheld, path, new Dictionary<string, bool> { ["Small"] = true }, GameRelease.Fallout4).Failure());
        Assert.Equal(new byte[64], File.ReadAllBytes(path));
    }

    private static Action<Fallout4Mod> HoldingNativeId(uint id) =>
        mod => mod.Npcs.Add(new Npc(new FormKey(mod.ModKey, id), Fallout4Release.Fallout4));

    [Fact]
    public void ALightFlag_OverRecordsBeyondTheLightRange_IsRefused_AndTheFileLeftAsItWas()
    {
        var path = Written("Big.esp", HoldingNativeId(0x1000));
        var before = File.ReadAllBytes(path);

        var failure = Assert.IsType<PluginFailure.FormIdOutsideFlagLimit>(
            Adapter.SetLoadFlags(TestMarks.Unheld, path, new Dictionary<string, bool> { ["Small"] = true }, GameRelease.Fallout4).Failure());

        Assert.Contains("light", failure.Reason);
        Assert.Contains("001000", failure.Reason);
        Assert.Equal(before, File.ReadAllBytes(path));
        Assert.Equal(["Big.esp"], Directory.GetFiles(_scratch).Select(Path.GetFileName));
    }

    [Fact]
    public void AClearedLimitingFlag_IsNotHeldToTheRangeItLimited()
    {
        var path = Written("Big.esp", HoldingNativeId(0x1000));
        var bytes = File.ReadAllBytes(path);
        bytes[9] |= 0x02;
        File.WriteAllBytes(path, bytes);

        Adapter.SetLoadFlags(TestMarks.Unheld, path, new Dictionary<string, bool> { ["Small"] = false }, GameRelease.Fallout4).Answered();

        Assert.Equal(0, File.ReadAllBytes(path)[9] & 0x02);
    }

    [Fact]
    public void AFlagThatLimitsNoFormIds_IsSetOnAPluginWhoseRecordsMutagenCannotParse()
    {
        var path = Written("Garbled.esp", _ => { });
        File.WriteAllBytes(path, [.. File.ReadAllBytes(path), .. "GRUP"u8.ToArray(), .. Enumerable.Repeat((byte)0xFF, 20)]);

        Adapter.SetLoadFlags(TestMarks.Unheld, path, new Dictionary<string, bool> { ["Master"] = true }, GameRelease.Fallout4).Answered();

        Assert.Equal(1, File.ReadAllBytes(path)[8] & 0x01);
    }
}

public sealed class PluginOriginalHashesTests : IDisposable
{
    private static readonly Dictionary<string, bool> SmallSet = new() { ["Small"] = true };

    private readonly ScratchDirectory _scratch = new("plugin-original-hashes-");

    public void Dispose() => _scratch.Dispose();

    private string Written(string fileName, Action<Fallout4Mod> shape) => Written(_scratch, fileName, shape);

    private static string Written(string folder, string fileName, Action<Fallout4Mod> shape)
    {
        var path = Path.Combine(folder, fileName);
        var mod = new Fallout4Mod(ModKey.FromFileName(fileName), Fallout4Release.Fallout4);
        shape(mod);
        mod.WriteToBinary(path);
        return path;
    }

    private static string WrittenAt(string path, byte[] bytes)
    {
        File.WriteAllBytes(path, bytes);
        return path;
    }

    private static string HashOf(string path)
    {
        Span<byte> digest = stackalloc byte[sizeof(ulong)];
        BinaryPrimitives.WriteUInt64LittleEndian(digest, XxHash64.HashToUInt64(File.ReadAllBytes(path)));
        return Convert.ToBase64String(digest);
    }

    private static IReadOnlyList<string> Of(string path, Dictionary<string, bool> flags) =>
        PluginOriginalHashes.Of(path, flags, GameRelease.Fallout4).Answered();

    [Fact]
    public void AFileWithTheFlagsSet_AnswersTheHashOfItWithTheFlagAsItWasAndAsItWasNot()
    {
        var plain = Written("Plain.esp", _ => { });
        var small = Written("Small.esp", mod => mod.IsSmallMaster = true);

        Assert.Equal(new[] { HashOf(plain), HashOf(small) }.Order(), Of(small, SmallSet).Order());
    }

    [Fact]
    public void NamingTwoFlags_AnswersEachCombinationOfTheirOriginals()
    {
        var both = Written("Both.esp", mod => { mod.IsSmallMaster = true; mod.IsMaster = true; });
        var masterOnly = Written("Master.esp", mod => mod.IsMaster = true);
        var smallOnly = Written("SmallOnly.esp", mod => mod.IsSmallMaster = true);
        var neither = Written("Neither.esp", _ => { });

        var hashes = Of(both, new Dictionary<string, bool> { ["Small"] = true, ["Master"] = true });

        Assert.Equal(new[] { HashOf(both), HashOf(masterOnly), HashOf(smallOnly), HashOf(neither) }.Order(), hashes.Order());
    }

    [Fact]
    public void AskingForTheHashes_WritesNothing()
    {
        var small = Written("Small.esp", mod => mod.IsSmallMaster = true);
        var before = File.ReadAllBytes(small);

        Of(small, SmallSet);

        Assert.Equal(before, File.ReadAllBytes(small));
        Assert.Equal(["Small.esp"], Directory.GetFiles(_scratch).Select(Path.GetFileName));
    }

    public static TheoryData<string, Func<string, string>> WithNoOriginal => new()
    {
        { "a plugin without the flags the manifest sets", folder => Written(folder, "Plain.esp", _ => { }) },
        { "a file that is no plugin", folder => WrittenAt(Path.Combine(folder, "Not.esp"), new byte[64]) },
        { "a file shorter than a record header", folder => WrittenAt(Path.Combine(folder, "Short.esp"), new byte[3]) },
    };

    [Theory]
    [MemberData(nameof(WithNoOriginal))]
    public void AFileThatCouldNotHaveHeldACopyWithTheFlags_HasNoOriginalHash(string _, Func<string, string> fileIn)
    {
        Assert.Empty(Of(fileIn(_scratch), SmallSet));
    }

    [Fact]
    public void AFileThatCannotBeRead_IsAFailure() =>
        Assert.IsType<PluginFailure.Inaccessible>(PluginOriginalHashes.Of(Path.Combine(_scratch, "Gone.esp"), SmallSet, GameRelease.Fallout4).Failure());
}
