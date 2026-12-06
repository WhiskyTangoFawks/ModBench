using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Noggog;

namespace MEditService.SourceAdapter.Tests;

public sealed class SourceRepositoryLastWrittenBinaryTests
{
    private static readonly PluginAddress Test = new("Test.esp", "TestMod");
    private static readonly PluginAddress Other = new("Other.esp", "TestMod");

    private const string OthersSourceModBinary = "SOURCE_MOD-FOR-OTHER";

    private static ISourceRepository SourceModOver(ScratchDirectory modFolder)
    {
        Assert.Null(TestAdapters.Source().Init(
            modFolder, [PluginBaselines.OneRecordOf("Test.esp"), PluginBaselines.OneRecordOf("Other.esp", OthersSourceModBinary)]));
        return TestAdapters.Source().OverFolder(TestMod.In(modFolder), GameRelease.Fallout4);
    }

    [Fact]
    public void TheLastWrittenBinaries_NameTheNewBinaryBesideTheOldOne_UntilTheWriteReturns()
    {
        using var modFolder = new ScratchDirectory("medit-last-written-");
        var repository = SourceModOver(modFolder);
        repository.WriteBinary(TestMarks.Unheld, Test, "FIRST", () => { }).Value();

        IReadOnlyList<string>? during = null;
        repository.WriteBinary(TestMarks.Unheld, Test, "SECOND", () => during = repository.LastWrittenBinarySha256s(Test).Value()).Value();

        Assert.Equal(["SECOND", "FIRST"], during);
        Assert.Equal(["SECOND"], repository.LastWrittenBinarySha256s(Test).Value());
    }

    [Fact]
    public void TheLastWrittenBinaries_StayNamingTheOldAndTheNewBinary_WhenTheWriteFails()
    {
        using var modFolder = new ScratchDirectory("medit-last-written-");
        var repository = SourceModOver(modFolder);
        repository.WriteBinary(TestMarks.Unheld, Test, "FIRST", () => { }).Value();

        Assert.IsType<SourceFailure.Inaccessible>(repository.WriteBinary(TestMarks.Unheld, Test, "SECOND", () => throw new IOException("disk full")).Stopped());

        Assert.Equal(["SECOND", "FIRST"], repository.LastWrittenBinarySha256s(Test).Value());
    }

    [Fact]
    public void AGitFailureAfterTheWrite_ReportsTheRecordUnfinished_AndTheBinaryStaysWritten()
    {
        using var modFolder = new ScratchDirectory("medit-last-written-");
        var repository = SourceModOver(modFolder);
        repository.WriteBinary(TestMarks.Unheld, Test, "FIRST", () => { }).Value();
        var written = false;

        var recorded = repository.WriteBinary(TestMarks.Unheld, Test, "SECOND", () =>
        {
            written = true;
            GitHooks.RefuseRefUpdates(modFolder);
        }).Value();

        Assert.False(recorded);
        Assert.True(written);
        Assert.Equal(["SECOND", "FIRST"], repository.LastWrittenBinarySha256s(Test).Value());
    }

    [Fact]
    public void AGitFailureBeforeTheWrite_AnswersItAndNeverWrites()
    {
        using var modFolder = new ScratchDirectory("medit-last-written-");
        var repository = SourceModOver(modFolder);
        repository.WriteBinary(TestMarks.Unheld, Test, "FIRST", () => { }).Value();
        GitHooks.RefuseRefUpdates(modFolder);
        var written = false;

        var failure = Assert.IsType<SourceFailure.GitFailed>(repository.WriteBinary(TestMarks.Unheld, Test, "SECOND", () => written = true).Stopped());

        Assert.False(written);
        Assert.DoesNotContain(modFolder, failure.Reason, StringComparison.Ordinal);
        Assert.Equal(["FIRST"], repository.LastWrittenBinarySha256s(Test).Value());
    }

    [Fact]
    public void ThePluginsOfOneInit_AnswerOnlyTheirOwnBinaries()
    {
        using var modFolder = new ScratchDirectory("medit-last-written-");
        var repository = SourceModOver(modFolder);
        Assert.Empty(repository.LastWrittenBinarySha256s(Test).Value());

        repository.WriteBinary(TestMarks.Unheld, Test, "FOR-TEST", () => { }).Value();

        Assert.Equal(["FOR-TEST"], repository.LastWrittenBinarySha256s(Test).Value());
        Assert.Equal([OthersSourceModBinary], repository.LastWrittenBinarySha256s(Other).Value());
    }

    [Fact]
    public void TheLastWrittenBinaries_AreEmpty_ForANonSourceModFolder()
    {
        using var modFolder = new ScratchDirectory("medit-last-written-");

        Assert.Empty(TestAdapters.Source().OverFolder(TestMod.In(modFolder), GameRelease.Fallout4).LastWrittenBinarySha256s(Test).Value());
    }

    [Fact]
    public void ARepositoryOpenedForAMod_AnswersThePluginsOfThatMod_ItsNameComparedWithoutCase()
    {
        using var modFolder = new ScratchDirectory("medit-last-written-");
        SourceModOver(modFolder);
        var repository = TestAdapters.Source().OverFolder(new PluginProvider.FromMod("TESTMOD", modFolder, modFolder), GameRelease.Fallout4);

        repository.WriteBinary(TestMarks.Unheld, Test, "ABC", () => { }).Value();

        Assert.Equal(["ABC"], repository.LastWrittenBinarySha256s(Test).Value());
    }
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class SourceRepositoryLastWrittenBinaryWithoutGitTests : IDisposable
{
    private readonly ScratchDirectory _modFolder = new("medit-last-written-nogit-");

    public SourceRepositoryLastWrittenBinaryWithoutGitTests() =>
        PluginBaselines.Init(_modFolder, [new TreeFile("plugin-source/A.esp/npc_/A.esp/000001.json", "{}"u8.ToArray())]);

    public void Dispose() => _modFolder.Dispose();

    [Fact]
    public void TheLastWrittenBinaries_WithGitGoneFromPath_AnswerGitUnavailable()
    {
        var repository = TestAdapters.Source().OverFolder(TestMod.In(_modFolder), GameRelease.Fallout4);

        var answer = GitOffPath.While(() => repository.LastWrittenBinarySha256s(new PluginAddress("A.esp", TestMod.Name)));

        Assert.IsType<SourceFailure.GitUnavailable>(answer.Stopped());
    }
}

public sealed class SourceRepositoryRefEncodingTests
{
    [Theory]
    [InlineData("Invented Plugin With Spaces.esp")]
    [InlineData("[ARRETH] FGEP-DE.esp")]
    [InlineData("SomePlugin.lock")]
    [InlineData(".hidden..esp")]
    public void TheBinaryLastWritten_IsAnsweredForAPluginWhoseNameGitRefNamesForbid(string plugin)
    {
        using var modFolder = new ScratchDirectory("medit-refencoding-");
        var repository = SourceModOver(modFolder, plugin);
        var address = new PluginAddress(plugin, "TestMod");

        repository.WriteBinary(TestMarks.Unheld, address, "DEADBEEF", () => { }).Value();

        Assert.Equal(["DEADBEEF"], repository.LastWrittenBinarySha256s(address).Value());
    }

    [Fact]
    public void ASpaceName_AndTheUnderscoreNameAnUnderscoreReplacementWouldMergeItWith_RecordTheirOwnBinaries()
    {
        using var modFolder = new ScratchDirectory("medit-refencoding-");
        PluginBaselines.Init(modFolder, [.. FilesOf("A B.esp"), .. FilesOf("A_B.esp")]);
        var repository = TestAdapters.Source().OverFolder(TestMod.In(modFolder), GameRelease.Fallout4);
        var spaced = new PluginAddress("A B.esp", "TestMod");
        var underscored = new PluginAddress("A_B.esp", "TestMod");

        repository.WriteBinary(TestMarks.Unheld, spaced, "SPACED", () => { }).Value();
        repository.WriteBinary(TestMarks.Unheld, underscored, "UNDERSCORED", () => { }).Value();

        Assert.Equal(["SPACED"], repository.LastWrittenBinarySha256s(spaced).Value());
        Assert.Equal(["UNDERSCORED"], repository.LastWrittenBinarySha256s(underscored).Value());
    }

    private static TreeFile[] FilesOf(string plugin) =>
        [new TreeFile($"plugin-source/{plugin}/npc_/{plugin}/000001.json", "{}"u8.ToArray())];

    private static ISourceRepository SourceModOver(ScratchDirectory modFolder, string plugin)
    {
        PluginBaselines.Init(modFolder, FilesOf(plugin));
        return TestAdapters.Source().OverFolder(TestMod.In(modFolder), GameRelease.Fallout4);
    }
}

public sealed class LastWrittenBinaryInTheInstanceRepositoryTests : SourceModInTheInstanceRepository
{
    [Fact]
    public void TwoSourceFolders_EachRecordTheBinaryLastWrittenForTheirPluginOfOneName()
    {
        var other = SourceFolderOf("Other");
        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true));
        Assert.Null(InitInInstanceRepository(other, commit: true));
        var ours = TestAdapters.Source().OverFolder(TestMod.In(_sourceFolder), GameRelease.Fallout4);
        var theirs = TestAdapters.Source().OverFolder(new PluginProvider.FromMod("Other", other, other), GameRelease.Fallout4);

        ours.WriteBinary(TestMarks.Unheld, A, "OURS", () => { }).Value();
        theirs.WriteBinary(TestMarks.Unheld, A with { Origin = "Other" }, "THEIRS", () => { }).Value();

        Assert.Equal(["OURS"], ours.LastWrittenBinarySha256s(A).Value());
        Assert.Equal(["THEIRS"], theirs.LastWrittenBinarySha256s(A with { Origin = "Other" }).Value());
    }
}

public sealed class LastWrittenBinaryBesideTheUsersGitTests : SourceModBesideTheUsersGit
{
    [Fact]
    public void ParkingTheBinary_WhileTheUsersCommitHoldsTheIndexLock_RecordsItAndLeavesTheirLock()
    {
        using var modFolder = SourceMod();
        var usersLock = IndexOf(modFolder) + ".lock";
        File.WriteAllText(usersLock, "");

        var repository = TestAdapters.Source().OverFolder(TestMod.In(modFolder), GameRelease.Fallout4);
        var address = new PluginAddress(Plugin, "TestMod");
        repository.WriteBinary(TestMarks.Unheld, address, "DEADBEEF", () => { }).Value();
        Assert.Equal(["DEADBEEF"], repository.LastWrittenBinarySha256s(address).Value());
        Assert.True(File.Exists(usersLock), "the user's own lock is theirs to release");
    }
}

public sealed class LastWrittenBinaryOfAnotherModsPluginTests : SourceModOfAFlatRecord
{
    [Theory]
    [InlineData(Verb.RecordByFormKey)]
    [InlineData(Verb.Put)]
    [InlineData(Verb.Remove)]
    [InlineData(Verb.WriteBinary)]
    [InlineData(Verb.LastWrittenBinarySha256s)]
    [InlineData(Verb.ReplaceSourceFrom)]
    public void AVerbOnAPluginAnotherModProvides_IsRefusedAndWritesNothing(Verb verb)
    {
        var repository = Opened();
        var before = TreeSnapshot.Of(_modFolder);

        Assert.Throws<ArgumentException>(OnTheOtherModsPlugin(repository, verb));

        Assert.Equal(before, TreeSnapshot.Of(_modFolder));
        Assert.Empty(repository.LastWrittenBinarySha256s(Plugin).Value());
    }

    private static Action OnTheOtherModsPlugin(ISourceRepository repository, Verb verb) =>
        verb switch
        {
            Verb.RecordByFormKey => () => repository.RecordByFormKey(TheSameNameFromAnotherMod, NpcFormKey),
            Verb.Put => () => repository.Put(TheSameNameFromAnotherMod, new SourceDocument(NpcFormKey, "npc_", "Theirs", NpcBody)),
            Verb.Remove => () => repository.Remove(TheSameNameFromAnotherMod, Npc),
            Verb.WriteBinary => () => repository.WriteBinary(TestMarks.Unheld, TheSameNameFromAnotherMod, "ABC", () => { }),
            Verb.LastWrittenBinarySha256s => () => repository.LastWrittenBinarySha256s(TheSameNameFromAnotherMod),
            Verb.ReplaceSourceFrom => () => repository.ReplaceSourceFrom(TestMarks.Unheld, TheSameNameFromAnotherMod, [], "ABC"),
            _ => throw new ArgumentOutOfRangeException(nameof(verb), verb, null),
        };

    private static readonly PluginAddress TheSameNameFromAnotherMod = Plugin with { Origin = "OtherMod" };

    public enum Verb
    {
        RecordByFormKey,
        Put,
        Remove,
        WriteBinary,
        LastWrittenBinarySha256s,
        ReplaceSourceFrom,
    }
}

public sealed class LastWrittenBinaryOfAPluginNamedInAnotherCaseTests : TreeOfAPluginNamedInAnotherCase
{
    [Fact]
    public void MovingTheLastWrittenToTheTreeNameTheRenameAnswered_MovesWhatWasWrittenUnderTheTreesSpelling()
    {
        const string sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        Repository.WriteBinary(TestMarks.Unheld, AsTreeNamesIt, sha256, () => { }).Value();
        var renamed = new PluginAddress("Renamed.esp", TestMod.Name);
        var treeName = Repository.TreeNameOf(Recased);
        var changes = Repository.ChangesToRenameSource(Recased, renamed.Name).Value().Require();
        Repository.SaveChanges(SourceAnswer.Of(changes)).Wrote();

        Assert.Null(Repository.MoveLastWrittenTo(TestMarks.Unheld, treeName, renamed.Name));

        Assert.Equal(TreeName, treeName);
        Assert.Equal([sha256], Repository.LastWrittenBinarySha256s(renamed).Value());
        Assert.Empty(Repository.LastWrittenBinarySha256s(AsTreeNamesIt).Value());
    }
}

public sealed class LastWrittenBinaryAcrossARenameTests : SourceModToRename
{
    [Fact]
    public void WhatModbenchLastWrote_AfterTheTreeMoved_MovesFromTheNameTheTreeWasWrittenUnder()
    {
        Rename("New.esp");

        Assert.Null(Repository.MoveLastWrittenTo(TestMarks.Unheld, Old.Name, "New.esp"));

        Assert.Equal([LastWritten], Repository.LastWrittenBinarySha256s(Old with { Name = "New.esp" }).Value());
        Assert.Empty(Repository.LastWrittenBinarySha256s(Old).Value());
    }

    [Fact]
    public void WhatModbenchLastWrote_WhenGitRefusesToMoveIt_StaysUnderTheOldName()
    {
        GitHooks.RefuseRecordingUnder(_modFolder, "New.esp");

        Assert.IsType<SourceFailure.GitFailed>(Repository.MoveLastWrittenTo(TestMarks.Unheld, Old.Name, "New.esp"));

        Assert.Equal([LastWritten], Repository.LastWrittenBinarySha256s(Old).Value());
    }
}

public sealed class LastWrittenBinaryInARemovedModFolderTests : SourceModToReplace
{
    [Fact]
    public void AGitStep_InAModFolderAnotherToolRemoved_FailsNamingTheFolder_NotGit()
    {
        var repository = Repository;
        AnotherTool.Delete(_modFolder);

        var failure = Assert.IsType<SourceFailure.Inaccessible>(repository.WriteBinary(TestMarks.Unheld, Address, Sha, () => { }).Stopped());

        Assert.Contains(_modFolder, failure.Reason, StringComparison.Ordinal);
    }
}

public sealed class LastWrittenBinaryAfterAnUncommittedInitTests : SourceModWithAnUncommittedInit
{
    [Fact]
    public void ACompile_OverItsPlugin_Succeeds_AndTheBinaryItWroteIsTheLastWritten()
    {
        Assert.True(Repository.WriteBinary(TestMarks.Unheld, Address, Compiled, () => { }).Value());

        Assert.Equal([Compiled], Repository.LastWrittenBinarySha256s(Address).Value());
    }

    [Fact]
    public void ThePluginTheInitDecompiled_ReadsAsWhatModbenchLastWrote_SoItIsNotSeenAsChanged()
    {
        Assert.Equal([Sha], Repository.LastWrittenBinarySha256s(Address).Value());
    }
}
