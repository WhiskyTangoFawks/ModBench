using System.Text;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.PluginAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Strings;

namespace MEditService.PluginAdapter.Tests;

public sealed class GameDataStringsTests : IDisposable
{
    private const string PluginName = "Update.esm";
    private const string ModName = "Cleaned Masters";
    private const string DoorName = "The Big Door";

    private static readonly IPluginAdapter Adapter = TestAdapters.Mutagen();

    private readonly ScratchDirectory _root = new("medit-game-data-strings-");
    private readonly string _modFolder;
    private readonly string _dataFolder;
    private readonly string _pluginPath;

    public GameDataStringsTests()
    {
        _modFolder = Directory.CreateDirectory(Path.Combine(_root, "mods", ModName)).FullName;
        _dataFolder = Directory.CreateDirectory(Path.Combine(_root, "Game", "Data")).FullName;
        _pluginPath = Path.Combine(_modFolder, PluginName);
        LocalizedDoorPlugin.Write(_pluginPath, DoorName);
    }

    public void Dispose() => _root.Dispose();

    private string[] _archivesTheGameLoads = [];

    private string[] _stringsFilesTheGameReads = [];

    private string[] _archivesAnIniLists = [];

    private LoadOrderSnapshot LoadOrder =>
        new(_dataFolder, null, GameRelease.SkyrimSE, [Plugin, GameCopy], [], [GameCopy.Key], [.. _archivesTheGameLoads.Select(HandedStrings.Stamped)], _archivesAnIniLists,
            [.. _stringsFilesTheGameReads.Select(HandedStrings.Stamped)], [], Language.English);

    private RegisteredPlugin Plugin => new(
        PluginName, ModName, _pluginPath, new PluginProvider.FromMod(ModName, _modFolder, _modFolder), new PluginLine(0, NamesIt: true),
        HandedStrings.Of(_pluginPath));

    private RegisteredPlugin GameCopy => new(
        PluginName, PluginOrigin.DataDirectory, Path.Combine(_dataFolder, PluginName), PluginProvider.Game, Line: null,
        HandedStrings.Of(Path.Combine(_dataFolder, PluginName)));

    private void MoveStringsIntoGameData(string archiveName)
    {
        LocalizedDoorPlugin.PackStrings(_pluginPath, Path.Combine(_dataFolder, archiveName));
        TheGameLoads(archiveName);
    }

    private RepositoriesLib.Answer<IPluginDocuments, PluginFailure> OpenDocuments(string pluginPath, PluginStrings? handed = null) =>
        Adapter.OpenDocuments(
            new ModPath(ModKey.FromFileName(PluginName), pluginPath), LoadOrder,
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE),
            handed ?? HandedStrings.Of(pluginPath), PluginSourceStyles.None);

    [Fact]
    public void ThePlaceOfAPluginsStringsInOneOfTwoLoadedArchivesIsThatArchive()
    {
        var other = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "Other")).FullName, "Other.esm");
        LocalizedDoorPlugin.Write(other, "The Other Door");
        LocalizedDoorPlugin.PackStrings(other, Path.Combine(_dataFolder, "Other.bsa"));
        LocalizedDoorPlugin.PackStrings(_pluginPath, Path.Combine(_dataFolder, "Update.bsa"));
        TheGameLoads("Update.bsa", "Other.bsa");

        Assert.Equal([Path.Combine(_dataFolder, "Update.bsa")], StringsPlacesOf(Plugin));
    }

    [Fact]
    public void AReadSaysWhetherAPluginIsLocalized()
    {
        var notLocalized = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "Plain")).FullName, PluginName);
        LocalizedDoorPlugin.WriteNameInPlugin(notLocalized, DoorName);

        Assert.Equal([true, false], [IsLocalized(_pluginPath), IsLocalized(notLocalized)]);
    }

    private bool IsLocalized(string pluginPath) =>
        Adapter.ReadContent(new ModPath(ModKey.FromFileName(PluginName), pluginPath), LoadOrder, HandedStrings.Of(pluginPath), PluginSourceStyles.None).Answered().IsLocalized;

    [Theory]
    [InlineData("1", 1)]
    [InlineData("2", 0)]
    public void AnArchiveRewrittenWithAnotherPluginsStrings_KeepsItsListingOnlyWhileItsHandedStampIsUnchanged(string stampAfter, int placesAfter)
    {
        var places = PlacesBeforeAndAfterAnotherPluginsStringsReplaceTheArchives(stampAfter);

        Assert.Equal([1, placesAfter], places.Select(listed => listed.Count));
        Assert.All(places.SelectMany(listed => listed), place => Assert.Equal(UpdateArchive, place));
    }

    private string UpdateArchive => Path.Combine(_dataFolder, "Update.bsa");

    private IReadOnlyList<string>[] PlacesBeforeAndAfterAnotherPluginsStringsReplaceTheArchives(string stampAfter)
    {
        LocalizedDoorPlugin.PackStrings(_pluginPath, UpdateArchive);
        var before = StringsPlacesOf(Plugin, TheGameLoadingOnly(new StampedFile(UpdateArchive, "1")));
        var other = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "Other")).FullName, "Other.esm");
        LocalizedDoorPlugin.Write(other, "The Other Door");
        LocalizedDoorPlugin.PackStrings(other, UpdateArchive);
        return [before, StringsPlacesOf(Plugin, TheGameLoadingOnly(new StampedFile(UpdateArchive, stampAfter)))];
    }

    private LoadOrderSnapshot TheGameLoadingOnly(StampedFile archive) =>
        new(_dataFolder, null, GameRelease.SkyrimSE, [Plugin, GameCopy], [], [GameCopy.Key], [archive], [], [], [], Language.English);

    private IReadOnlyList<string> StringsPlacesOf(RegisteredPlugin plugin) => StringsPlacesOf(plugin, LoadOrder);

    private static IReadOnlyList<string> StringsPlacesOf(RegisteredPlugin plugin, LoadOrderSnapshot loadOrder) =>
        Adapter.StringsPlacesOf(new ModPath(ModKey.FromFileName(PluginName), plugin.Path), loadOrder, plugin.Strings).Answered();

    [Fact]
    public void OpenDocuments_TwoCopiesOfAPluginEachWithItsOwnStrings_EachReadsItsOwn()
    {
        var (overridden, loadOrder) = AnOverriddenCopy("The Overridden Door");

        Assert.Equal(
            [true, true],
            [DoorOf(Plugin, loadOrder).Contains(DoorName, StringComparison.Ordinal), DoorOf(overridden, loadOrder).Contains("The Overridden Door", StringComparison.Ordinal)]);
    }

    private (RegisteredPlugin Overridden, LoadOrderSnapshot LoadOrder) AnOverriddenCopy(string doorName)
    {
        var folder = Directory.CreateDirectory(Path.Combine(_root, "mods", "Overridden")).FullName;
        var path = Path.Combine(folder, PluginName);
        LocalizedDoorPlugin.Write(path, doorName);
        var overridden = new RegisteredPlugin(
            PluginName, "Overridden", path, new PluginProvider.FromMod("Overridden", folder, folder), new PluginLine(0, NamesIt: false), HandedStrings.Of(path));
        return (overridden, new LoadOrderSnapshot(_dataFolder, null, GameRelease.SkyrimSE, [Plugin, overridden], [Plugin.Key], [], [], [], Plugin.Strings.StringsFiles, [], Language.English));
    }

    private static string DoorOf(RegisteredPlugin copy, LoadOrderSnapshot loadOrder)
    {
        using var documents = Adapter.OpenDocuments(
            new ModPath(ModKey.FromFileName(PluginName), copy.Path), loadOrder, SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE),
            copy.Strings, PluginSourceStyles.None).Answered();
        return Assert.Single(documents.Records).Text;
    }

    [Fact]
    public void OpenDocuments_StringsFilesHandedFromAnotherFolder_AreTheOnesRead()
    {
        var elsewhere = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "Elsewhere")).FullName, PluginName);
        LocalizedDoorPlugin.Write(elsewhere, "La Grande Porte");

        using var documents = OpenDocuments(_pluginPath, HandedStrings.Of(elsewhere)).Answered();

        Assert.Contains("La Grande Porte", documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public void OpenDocuments_AStringsFileBesideThePluginThatIsNotHanded_IsNotRead()
    {
        using var documents = OpenDocuments(_pluginPath, PluginStrings.None).Answered();

        Assert.DoesNotContain(DoorName, documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public void ReadContent_ALocalizedPluginWithOneOfItsStringsFilesHanded_NamesTheOthersMissing()
    {
        var handed = new PluginStrings([], [HandedStrings.Stamped(Path.Combine(LocalizedDoorPlugin.LooseStrings(_pluginPath), "Update_English.STRINGS"))]);

        var content = Adapter.ReadContent(new ModPath(ModKey.FromFileName(PluginName), _pluginPath), LoadOrder, handed, PluginSourceStyles.None).Answered();

        Assert.Equal(["Update_English.ILSTRINGS", "Update_English.DLSTRINGS"], content.MissingStringsFiles);
    }

    [Fact]
    public void ReadContent_ReadsNoStringsFile_SoOneGoneSinceItWasHandedStopsNothing()
    {
        var handed = HandedStrings.Of(_pluginPath);
        Directory.Delete(LocalizedDoorPlugin.LooseStrings(_pluginPath), recursive: true);

        var content = Adapter.ReadContent(new ModPath(ModKey.FromFileName(PluginName), _pluginPath), LoadOrder, handed, PluginSourceStyles.None).Answered();

        Assert.True(content.IsLocalized);
    }

    [Fact]
    public async Task ReadSourceOf_APluginWhoseStringsAreInAnArchiveForItTheGameLoads_ReadsThemFromThere()
    {
        MoveStringsIntoGameData("Update.bsa");

        var source = (await Adapter.ReadSourceOfAsync(Plugin, LoadOrder)).Answered();

        Assert.Contains(source.Files, file => Encoding.UTF8.GetString(file.Content).Contains(DoorName, StringComparison.Ordinal));
    }

    [Fact]
    public void OpenDocuments_APluginWhoseStringsAreBesideItAndInAnArchiveTheGameLoads_ReadsTheOnesTheGameLoads()
    {
        MoveStringsIntoGameData("Update.bsa");
        LocalizedDoorPlugin.Write(_pluginPath, "The Mod's Door");

        using var documents = OpenDocuments(_pluginPath).Answered();

        Assert.Contains(DoorName, documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public void OpenDocuments_APluginWhoseStringsAreLooseBesideItAndLooseInATranslationTheGameReads_ReadsTheTranslation()
    {
        var copyInTranslation = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "mods", "Translation")).FullName, PluginName);
        LocalizedDoorPlugin.Write(copyInTranslation, "La Grande Porte");
        File.Delete(copyInTranslation);
        _stringsFilesTheGameReads = [.. Directory.EnumerateFiles(LocalizedDoorPlugin.LooseStrings(copyInTranslation))];

        using var documents = OpenDocuments(_pluginPath).Answered();

        Assert.Contains("La Grande Porte", documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public void OpenDocuments_APluginWhoseStringsAreInAnArchiveBesideItAndLooseInAnotherModTheGameReads_ReadsTheLooseOnes()
    {
        LocalizedDoorPlugin.PackStrings(_pluginPath, Path.Combine(_modFolder, "Update.bsa"));
        var copyInTranslation = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "mods", "Translation")).FullName, PluginName);
        LocalizedDoorPlugin.Write(copyInTranslation, "The Loose Door");
        File.Delete(copyInTranslation);
        _stringsFilesTheGameReads = [.. Directory.EnumerateFiles(LocalizedDoorPlugin.LooseStrings(copyInTranslation))];

        using var documents = OpenDocuments(_pluginPath).Answered();

        Assert.Contains("The Loose Door", documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public void OpenDocuments_AnArchiveNamedForThePluginInTheGameDataFolderThatTheGameDoesNotLoad_IsNotRead()
    {
        LocalizedDoorPlugin.PackStrings(_pluginPath, Path.Combine(_dataFolder, "Update.bsa"));

        using var documents = OpenDocuments(_pluginPath).Answered();

        Assert.DoesNotContain(DoorName, documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public void OpenDocuments_ALooseStringsFileTheGameReadsForAnotherPlugin_IsNotRead()
    {
        var other = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "mods", "Other")).FullName, "Other.esm");
        LocalizedDoorPlugin.Write(other, "Another Door");
        Directory.Delete(LocalizedDoorPlugin.LooseStrings(_pluginPath), recursive: true);
        _stringsFilesTheGameReads = [.. Directory.EnumerateFiles(LocalizedDoorPlugin.LooseStrings(other))];

        using var documents = OpenDocuments(_pluginPath).Answered();

        Assert.DoesNotContain("Another Door", documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public void OpenRecordLookup_APluginWhoseStringsAreInAnArchiveForItTheGameLoads_ReadsItsNamesFromThere()
    {
        MoveStringsIntoGameData("Update.bsa");

        using var records = Adapter.OpenRecordLookup(Plugin, LoadOrder, SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE), PluginSourceStyles.None).Answered();

        Assert.Contains(DoorName, records.TextOf("000800:Update.esm").Answered(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task ReadSourceOf_AModsCopyOfAGameMasterWhoseStringsAreOnlyInAnArchiveTheGameLoads_TracksItsNames()
    {
        LocalizedDoorPlugin.PackStrings(_pluginPath, Path.Combine(_dataFolder, "Skyrim - Interface.bsa"));
        TheGameLoads("Skyrim - Interface.bsa");

        var source = (await Adapter.ReadSourceOfAsync(Plugin, LoadOrder)).Answered();

        Assert.Contains(source.Files, file => Encoding.UTF8.GetString(file.Content).Contains(DoorName, StringComparison.Ordinal));
    }

    [Fact]
    public void OpenDocuments_TwoArchivesTheGameLoadsHoldingAPluginsStrings_ReadsTheOneItLoadsLast()
    {
        LocalizedDoorPlugin.Write(_pluginPath, "The Old Door");
        LocalizedDoorPlugin.PackStrings(_pluginPath, Path.Combine(_dataFolder, "Skyrim - Interface.bsa"));
        LocalizedDoorPlugin.Write(_pluginPath, DoorName);
        LocalizedDoorPlugin.PackStrings(_pluginPath, Path.Combine(_dataFolder, "Skyrim - Patch.bsa"));
        TheGameLoads("Skyrim - Interface.bsa", "Skyrim - Patch.bsa");

        using var documents = OpenDocuments(_pluginPath).Answered();

        Assert.Contains(DoorName, documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ReadSourceOf_AGameThatReadsOnlyOneOfAPluginsStringsFiles_TakesNoneOfTheRestFromBesideThePlugin()
    {
        var copyInTranslation = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "mods", "Translation")).FullName, PluginName);
        LocalizedDoorPlugin.Write(copyInTranslation, "La Grande Porte");
        File.Delete(copyInTranslation);
        _stringsFilesTheGameReads = [Path.Combine(LocalizedDoorPlugin.LooseStrings(copyInTranslation), "Update_English.STRINGS")];

        var source = await Adapter.ReadSourceOfAsync(Plugin, LoadOrder);

        Assert.IsType<PluginFailure.MissingStrings>(source.Failure());
    }

    [Fact]
    public async Task ReadSourceOf_APluginWithAnotherLanguagesStringsBesideItAndItsEnglishInTheGame_TracksIt()
    {
        MoveStringsIntoGameData("Update.bsa");
        WriteOnlyFrenchStringsBesideThePlugin();

        var source = (await Adapter.ReadSourceOfAsync(Plugin, LoadOrder)).Answered();

        Assert.Contains(source.Files, file => Encoding.UTF8.GetString(file.Content).Contains(DoorName, StringComparison.Ordinal));
    }

    [Fact]
    public async Task ReadSourceOf_APluginsStringsInAnArchiveOrLoose_GiveItsLanguagesInOneOrder()
    {
        LocalizedDoorPlugin.WriteNamedIn(_pluginPath, (Language.English, DoorName), (Language.French, "La Grande Porte"), (Language.German, "Das Große Tor"));
        var looseStrings = Directory.EnumerateFiles(LocalizedDoorPlugin.LooseStrings(_pluginPath)).ToList();
        var archive = Path.Combine(_modFolder, "Update.bsa");
        var loose = await DoorSource();
        StringsArchive.Pack(looseStrings.Order(StringComparer.Ordinal), archive);
        Directory.Delete(LocalizedDoorPlugin.LooseStrings(_pluginPath), recursive: true);
        var packedInOrder = await DoorSource();
        LocalizedDoorPlugin.WriteNamedIn(_pluginPath, (Language.English, DoorName), (Language.French, "La Grande Porte"), (Language.German, "Das Große Tor"));
        StringsArchive.Pack(looseStrings.OrderDescending(StringComparer.Ordinal), archive);
        Directory.Delete(LocalizedDoorPlugin.LooseStrings(_pluginPath), recursive: true);

        Assert.Equal([loose, loose], [packedInOrder, await DoorSource()]);
    }

    [Theory]
    [InlineData("Update.bsa", false)]
    [InlineData("Update - Textures.bsa", false)]
    [InlineData("Skyrim - Misc.bsa", true)]
    public void OpenDocuments_ACorruptArchiveAnIniListsOrNamedForThePlugin_FailsNamingTheArchive(string archiveName, bool anIniListsIt)
    {
        var archive = TheGameLoadsACorruptArchive(archiveName, anIniListsIt);

        Assert.False(OpenDocuments(_pluginPath).Holds(out _, out var failure));
        Assert.StartsWith($"its strings archive '{archive}' could not be read", failure.Reason, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("Skyrim - Misc.bsa")]
    [InlineData("Other - Main.bsa")]
    public void OpenDocuments_ACorruptArchiveNamedForAnotherPluginAndListedByNoIni_IsSkipped(string archiveName)
    {
        TheGameLoadsACorruptArchive(archiveName, anIniListsIt: false);

        OpenDocuments(_pluginPath).Answered().Dispose();
    }

    private string TheGameLoadsACorruptArchive(string archiveName, bool anIniListsIt)
    {
        Directory.Delete(LocalizedDoorPlugin.LooseStrings(_pluginPath), recursive: true);
        var archive = Path.Combine(_dataFolder, archiveName);
        File.WriteAllText(archive, "not an archive");
        TheGameLoads(archiveName);
        if (anIniListsIt) _archivesAnIniLists = [archive];
        return archive;
    }

    [Fact]
    public void OpenDocuments_AReadableArchiveNamedForAnotherPlugin_SuppliesThisPluginsStrings()
    {
        MoveStringsIntoGameData("Other - Main.bsa");

        using var documents = OpenDocuments(_pluginPath).Answered();

        Assert.Contains(DoorName, documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public void OpenDocuments_ACorruptArchiveLoadedBeforeTheOneHoldingAPluginsStrings_IsNeverOpened()
    {
        LocalizedDoorPlugin.PackStrings(_pluginPath, Path.Combine(_dataFolder, "Skyrim - Interface.bsa"));
        File.WriteAllText(Path.Combine(_dataFolder, "Skyrim - Misc.bsa"), "not an archive");
        TheGameLoads("Skyrim - Misc.bsa", "Skyrim - Interface.bsa");

        using var documents = OpenDocuments(_pluginPath).Answered();

        Assert.Contains(DoorName, documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public void OpenDocuments_APluginThatIsNotLocalizedBesideACorruptArchiveNamedForIt_Opens()
    {
        LocalizedDoorPlugin.WriteNameInPlugin(_pluginPath, DoorName);
        File.WriteAllText(Path.Combine(_modFolder, "Update.bsa"), "not an archive");

        using var documents = OpenDocuments(_pluginPath).Answered();

        Assert.Contains(DoorName, documents.Records.Single().Text, StringComparison.Ordinal);
    }

    [Fact]
    public void OpenDocuments_AFallout4MasterWhoseStringsAreOnlyInAGeneralArchiveTheGameLoads_ReadsItsNames()
    {
        const string master = "DLCRobot.esm";
        var masterPath = Path.Combine(_dataFolder, master);
        LocalizedDoorPlugin.WriteFallout4(masterPath, DoorName);
        LocalizedDoorPlugin.PackStrings(masterPath, Path.Combine(_dataFolder, "Fallout4 - Interface.ba2"));
        var copy = new RegisteredPlugin(master, PluginOrigin.DataDirectory, masterPath, PluginProvider.Game, Line: null, HandedStrings.Of(masterPath));

        using var documents = Adapter.OpenDocuments(
            new ModPath(ModKey.FromFileName(master), masterPath),
            new LoadOrderSnapshot(_dataFolder, null, GameRelease.Fallout4, [copy], [copy.Key], [copy.Key], [HandedStrings.Stamped(Path.Combine(_dataFolder, "Fallout4 - Interface.ba2"))], [], [], [], Language.English),
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4), copy.Strings, PluginSourceStyles.None).Answered();

        Assert.Contains(DoorName, documents.Records.Single().Text, StringComparison.Ordinal);
    }

    private async Task<string> DoorSource() =>
        (await Adapter.ReadSourceOfAsync(Plugin, LoadOrder)).Answered().Files
            .Select(file => Encoding.UTF8.GetString(file.Content))
            .Single(content => content.Contains("MainDoor", StringComparison.Ordinal) && content.Contains("Values", StringComparison.Ordinal));

    private void WriteOnlyFrenchStringsBesideThePlugin()
    {
        LocalizedDoorPlugin.Write(_pluginPath, "La Grande Porte", Language.French);
        File.Delete(Path.Combine(LocalizedDoorPlugin.LooseStrings(_pluginPath), "Update_French.ILSTRINGS"));
        File.Delete(Path.Combine(LocalizedDoorPlugin.LooseStrings(_pluginPath), "Update_French.DLSTRINGS"));
    }

    private void TheGameLoads(params string[] archives) =>
        _archivesTheGameLoads = [.. archives.Select(archive => Path.Combine(_dataFolder, archive))];
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class MachineIniTests : IDisposable
{
    private const string PluginName = "Update.esm";
    private const string DoorName = "The Big Door";
    private const string Archive = "Skyrim - Interface.bsa";

    private readonly ScratchDirectory _root = new("medit-machine-ini-");
    private readonly string? _home = Environment.GetEnvironmentVariable("HOME");
    private readonly string _modFolder;
    private readonly string _pluginPath;

    public MachineIniTests()
    {
        _modFolder = Directory.CreateDirectory(Path.Combine(_root, "mods", "Cleaned Masters")).FullName;
        _pluginPath = Path.Combine(_modFolder, PluginName);
        LocalizedDoorPlugin.Write(_pluginPath, DoorName);
        LocalizedDoorPlugin.PackStrings(_pluginPath, Path.Combine(_modFolder, Archive));

        var home = Directory.CreateDirectory(Path.Combine(_root, "home")).FullName;
        var myGames = Directory.CreateDirectory(Path.Combine(home, "Documents", "My Games", "Skyrim Special Edition")).FullName;
        File.WriteAllText(Path.Combine(myGames, "Skyrim.ini"), $"[Archive]\nsResourceArchiveList={Archive}\n");
        Environment.SetEnvironmentVariable("HOME", home);
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("HOME", _home);
        _root.Dispose();
    }

    [Fact, Kind(Kinds.Posix)]
    public void OpenDocuments_AnArchiveThisMachinesGameIniListsBesideThePlugin_IsNotReadWhenTheSnapshotListsNone()
    {
        var loadOrder = new LoadOrderSnapshot(_modFolder, null, GameRelease.SkyrimSE, [], [], [], [], [], [], [], Language.English);

        using var documents = TestAdapters.Mutagen().OpenDocuments(
            new ModPath(ModKey.FromFileName(PluginName), _pluginPath), loadOrder,
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE), PluginStrings.None, PluginSourceStyles.None).Answered();

        Assert.DoesNotContain(DoorName, documents.Records.Single().Text, StringComparison.Ordinal);
    }
}

public sealed class StringsLanguageTests : IDisposable
{
    private const string PluginName = "Update.esm";

    private readonly ScratchDirectory _root = new("medit-strings-language-");
    private readonly string _pluginPath;

    public StringsLanguageTests()
    {
        _pluginPath = Path.Combine(_root, PluginName);
        LocalizedDoorPlugin.WriteNamedIn(_pluginPath, (Language.English, "The Big Door"), (Language.German, "Das Grosse Tor"));
    }

    public void Dispose() => _root.Dispose();

    private ModPath Mod => new(ModKey.FromFileName(PluginName), _pluginPath);

    private static IPluginAdapter Adapter => TestAdapters.Mutagen();

    private LoadOrderSnapshot LoadOrderIn(Language language)
    {
        var plugin = new RegisteredPlugin(
            PluginName, PluginOrigin.DataDirectory, _pluginPath, PluginProvider.Game, Line: null, HandedStrings.Of(_pluginPath));
        return new LoadOrderSnapshot(_root, null, GameRelease.SkyrimSE, [plugin], [], [plugin.Key], [], [], [], [], language);
    }

    [Fact]
    public void OpenDocuments_TheStringsLanguage_IsTheLanguageTheTextShowsIn()
    {
        using var documents = Adapter.OpenDocuments(
            Mod, LoadOrderIn(Language.German), SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE), HandedStrings.Of(_pluginPath), PluginSourceStyles.None).Answered();

        Assert.Matches("\"TargetLanguage\":\\s*\"German\"", documents.Records.Single().Text);
    }

    [Fact]
    public void ReadContent_TheStringsLanguage_IsTheLanguageWhoseFilesItChecksFor()
    {
        var content = Adapter.ReadContent(Mod, LoadOrderIn(Language.French), HandedStrings.Of(_pluginPath), PluginSourceStyles.None).Answered();

        Assert.Equal(["Update_French.STRINGS", "Update_French.ILSTRINGS", "Update_French.DLSTRINGS"], content.MissingStringsFiles);
    }

    [Fact]
    public async Task ReadSourceOf_TheStringsLanguage_IsTheLanguageWhoseFilesItChecksFor()
    {
        var loadOrder = LoadOrderIn(Language.French);

        var source = await Adapter.ReadSourceOfAsync(loadOrder.Plugins.Single(), loadOrder);

        Assert.Equal("Update_French.STRINGS", Assert.IsType<PluginFailure.MissingStrings>(source.Failure()).File);
    }

    [Fact]
    public async Task Save_OfAPluginLocalizedInOnlyTheStringsLanguage_DropsNothing()
    {
        var germanOnly = Path.Combine(Directory.CreateDirectory(Path.Combine(_root, "German")).FullName, PluginName);
        LocalizedDoorPlugin.WriteNamedIn(germanOnly, (Language.German, "Das Grosse Tor"));
        var plugin = new RegisteredPlugin(
            PluginName, PluginOrigin.DataDirectory, germanOnly, PluginProvider.Game, Line: null, HandedStrings.Of(germanOnly));
        var loadOrder = new LoadOrderSnapshot(_root, null, GameRelease.SkyrimSE, [plugin], [], [plugin.Key], [], [], [], [], Language.German);
        var adapter = Adapter;
        var source = (await adapter.ReadSourceOfAsync(plugin, loadOrder)).Answered();
        var tree = (await adapter.ReadTreeAsync(source.Files, loadOrder)).Answered();

        var drops = (await tree.SaveAsync(Path.Combine(_root, "Out", PluginName), source.Masters, [], save => tree.DropsIn(save).Answered())).Answered();

        Assert.Empty(drops);
    }

    [Fact]
    public async Task APluginThatIsNotLocalized_ReadForEditAndForDecompile_HoldTheDefaultLanguage_WhateverTheStringsLanguage()
    {
        var plainPath = Path.Combine(_root, "Plain.esp");
        LocalizedDoorPlugin.WriteNameInPlugin(plainPath, "Plain Door");
        var plain = new RegisteredPlugin(
            "Plain.esp", PluginOrigin.DataDirectory, plainPath, PluginProvider.Game, Line: null, HandedStrings.Of(plainPath));
        var loadOrder = new LoadOrderSnapshot(_root, null, GameRelease.SkyrimSE, [plain], [], [plain.Key], [], [], [], [], Language.German);

        using var documents = Adapter.OpenDocuments(
            new ModPath(ModKey.FromFileName("Plain.esp"), plainPath), loadOrder,
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE), HandedStrings.Of(plainPath), PluginSourceStyles.None).Answered();
        var source = await Adapter.ReadSourceOfAsync(plain, loadOrder);

        var edited = documents.Records.Single().Text;
        var decompiled = string.Concat(source.Answered().Files.Select(file => System.Text.Encoding.UTF8.GetString(file.Content)));
        Assert.Matches("\"TargetLanguage\":\\s*\"English\"", edited);
        Assert.Matches("\"TargetLanguage\":\\s*\"English\"", decompiled);
    }
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class StringsScratchTests : IDisposable
{
    private const string PluginName = "Update.esm";
    private const string ModName = "Cleaned Masters";
    private static readonly string[] TempVariables = ["TMPDIR", "TMP", "TEMP"];
    private static readonly IPluginAdapter Adapter = TestAdapters.Mutagen();

    private readonly ScratchDirectory _root = new("medit-strings-scratch-");
    private readonly Dictionary<string, string?> _restored = TempVariables.ToDictionary(name => name, Environment.GetEnvironmentVariable);
    private readonly string _temp;
    private readonly string _modFolder;
    private readonly string _pluginPath;
    private readonly RegisteredPlugin _plugin;
    private readonly LoadOrderSnapshot _loadOrder;

    public StringsScratchTests()
    {
        _temp = Directory.CreateDirectory(Path.Combine(_root, "temp")).FullName;
        foreach (var name in TempVariables) Environment.SetEnvironmentVariable(name, _temp);

        _modFolder = Directory.CreateDirectory(Path.Combine(_root, "mods", ModName)).FullName;
        var dataFolder = Directory.CreateDirectory(Path.Combine(_root, "Game", "Data")).FullName;
        _pluginPath = Path.Combine(_modFolder, PluginName);
        LocalizedDoorPlugin.Write(_pluginPath, "The Big Door");
        LocalizedDoorPlugin.PackStrings(_pluginPath, Path.Combine(dataFolder, "Skyrim - Interface.bsa"));
        _plugin = new RegisteredPlugin(
            PluginName, ModName, _pluginPath, new PluginProvider.FromMod(ModName, _modFolder, _modFolder), new PluginLine(0, NamesIt: true),
            HandedStrings.Of(_pluginPath));
        _loadOrder = new LoadOrderSnapshot(dataFolder, null, GameRelease.SkyrimSE, [_plugin], [_plugin.Key], [], [HandedStrings.Stamped(Path.Combine(dataFolder, "Skyrim - Interface.bsa"))], [], [], [], Language.English);
    }

    public void Dispose()
    {
        if (!OperatingSystem.IsWindows()) FileModes.Set(_temp, "700");
        foreach (var (name, value) in _restored) Environment.SetEnvironmentVariable(name, value);
        _root.Dispose();
    }

    private IPluginDocuments OpenDocuments() =>
        Adapter.OpenDocuments(new ModPath(ModKey.FromFileName(PluginName), _pluginPath), _loadOrder,
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE), _plugin.Strings, PluginSourceStyles.None).Answered();

    [Fact]
    public async Task ReadsOfStringsCopiedFromAnArchiveTheGameLoads_LeaveNothingInTemp()
    {
        OpenDocuments().Dispose();
        (await Adapter.ReadSourceOfAsync(_plugin, _loadOrder)).Answered();

        Assert.Empty(Directory.EnumerateFileSystemEntries(_temp));
    }

    [Fact, Kind(Kinds.Posix)]
    public void DisposingAReadWhoseStringsScratchWillNotDelete_LeavesItInTempWithoutThrowing()
    {
        var documents = OpenDocuments();
        FileModes.Set(_temp, "500");

        documents.Dispose();

        Assert.Single(Directory.EnumerateFileSystemEntries(_temp));
    }
}
