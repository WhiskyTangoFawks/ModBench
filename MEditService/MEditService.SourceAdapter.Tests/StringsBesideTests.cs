using MEditService.LoadOrder;
using MEditService.TestSupport;
using Microsoft.Extensions.Time.Testing;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests;

public sealed class StringsBesideTests : IDisposable
{
    private readonly ScratchDirectory _folder = new("medit-strings-beside-");

    public void Dispose() => _folder.Dispose();

    private string Plugin => Path.Combine(_folder, "Fixture.esp");

    [Fact]
    public void APluginsStrings_AreTheFilesNamedForItInItsStringsFolderOfAnyCase_AndTheArchivesTheGameLoadsWithIt_InNameOrder()
    {
        Touch("strings/Fixture_en.STRINGS", "strings/Fixture_fr.DLSTRINGS", "strings/Other_en.STRINGS", "strings/Fixture.txt",
            "Fixture - Textures.ba2", "Fixture.ba2", "Fixture - Main.ba2", "Other - Main.ba2", "Fixture - Main.bsa", "Fixture_en.STRINGS");

        var strings = Beside(TimeProvider.System).Value();

        Assert.Equal(["Fixture - Main.ba2", "Fixture - Textures.ba2", "Fixture.ba2"], strings.Archives.Select(file => Path.GetFileName(file.Path)));
        Assert.Equal(["Fixture_en.STRINGS", "Fixture_fr.DLSTRINGS"], strings.StringsFiles.Select(file => Path.GetFileName(file.Path)).Order(StringComparer.Ordinal));
    }

    [Fact]
    public void AFileChangedWithinTheSettlingTime_TakesAStampNoOtherListingRepeats_AndASettledFileKeepsItsStamp()
    {
        Touch("Fixture - Main.ba2");
        var clock = new FakeTimeProvider(TimeProvider.System.GetUtcNow());

        Assert.NotEqual(StampOf(clock), StampOf(clock));
        clock.Advance(TimeSpan.FromSeconds(3));
        Assert.Equal(StampOf(clock), StampOf(clock));
    }

    [Fact, Kind(Kinds.Posix)]
    public void AStringsFolderThatCannotBeListed_IsAFailure()
    {
        Touch("Strings/Fixture_en.STRINGS");
        var strings = Path.Combine(_folder, "Strings");
        FileModes.Set(strings, "000");
        try
        {
            Assert.IsType<SourceFailure.Inaccessible>(Beside(TimeProvider.System).Stopped());
        }
        finally
        {
            FileModes.Set(strings, "700");
        }
    }

    private RepositoriesLib.Answer<PluginStrings, SourceFailure> Beside(TimeProvider time) =>
        TestAdapters.Source(time).StringsBeside(Plugin, GameRelease.Fallout4);

    private string StampOf(TimeProvider time) => Assert.Single(Beside(time).Value().Archives).Stamp;

    private void Touch(params string[] paths)
    {
        foreach (var path in paths)
        {
            var file = Path.Combine(_folder, path);
            Directory.CreateDirectory(Path.GetDirectoryName(file).Require());
            File.WriteAllBytes(file, []);
        }
    }
}
