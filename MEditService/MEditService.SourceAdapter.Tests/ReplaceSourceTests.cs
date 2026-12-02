using System.Text;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Noggog;

namespace MEditService.SourceAdapter.Tests;

public sealed partial class SourceRepositoryReplaceSourceTests : IDisposable
{
    private const string Plugin = "A.esp";
    private const string Sha = "ABCDEF0123";
    private static readonly PluginAddress Address = new(Plugin, "TestMod");
    private readonly ScratchDirectory _modFolder = new("medit-replace-source-");

    public SourceRepositoryReplaceSourceTests() =>
        TestAdapters.Source().Init(_modFolder, [([File("npc_/A.esp/000001.json", "{\"was\":1}")], PluginBaselines.Decompiled(Plugin))]);

    public void Dispose() => _modFolder.Dispose();

    [Fact]
    public void AReplacedSource_IsExactlyTheNewFiles_AndTheBinaryAloneIsLastWritten()
    {
        Repository.ReplaceSourceFrom(Address, [File("npc_/A.esp/000002.json", "{\"now\":2}")], Sha).Wrote();

        Assert.Equal(["npc_/A.esp/000002.json"], FilesUnderRoot());
        Assert.Equal([Sha], Repository.LastWrittenBinarySha256s(Address).Value());
        Assert.Equal(" D plugin-source/A.esp/npc_/A.esp/000001.json", Git("status", "--porcelain", "--untracked-files=no").TrimEnd('\n'));
    }

    [Fact]
    public void ASourceReplacedMovingItsTreeAside_IsTheNewFiles_AndAnswersWhereTheTreeNowIs_UnderItsOwnName()
    {
        var aside = Repository.ReplaceSourceMovingAside(Address, [File("npc_/A.esp/000002.json", "{\"now\":2}")], Sha).Value();

        Assert.Equal(["npc_/A.esp/000002.json"], FilesUnderRoot());
        var moved = Assert.Single(aside);
        Assert.Equal(Plugin, moved.Aside.Split('/')[^1]);
        Assert.Equal("plugin-source/A.esp", moved.Path);
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(_modFolder, moved.Aside, "npc_", "A.esp", "000001.json")));
        Assert.Equal([Sha], Repository.LastWrittenBinarySha256s(Address).Value());
    }

    [Fact]
    public void ATreeMovedAside_OutlivesALeftoverSweepOnceMEditRestarts()
    {
        var aside = Assert.Single(Repository.ReplaceSourceMovingAside(Address, [File("npc_/A.esp/000002.json", "{}")], Sha).Value());
        var afterARestart = TempLeftover.AsIfItsWriterExited(Path.Combine(_modFolder, aside.Aside.Split('/')[0]));

        TempName.RemoveLeftovers(_modFolder);

        Assert.True(Directory.Exists(Path.Combine(afterARestart, Plugin)));
    }

    [Fact]
    public void ASourceReplacedMovingItsTreeAside_AlsoAnswersEachTreeAnEarlierOneLeftAside()
    {
        var earlier = Assert.Single(Repository.ReplaceSourceMovingAside(Address, [File("npc_/A.esp/000002.json", "{}")], Sha).Value());

        var aside = Repository.ReplaceSourceMovingAside(Address, [File("npc_/A.esp/000003.json", "{}")], Sha).Value();

        Assert.Equal(2, aside.Count);
        Assert.Equal(earlier, aside[0]);
        Assert.Equal("plugin-source/A.esp", aside[0].Path);
        Assert.True(Directory.Exists(Path.Combine(_modFolder, aside[1].Aside)));
    }

    [Fact, Kind(Kinds.Posix)]
    public void ASourceReplacedMovingItsTreeAside_MovesEachTreeNamedForThePluginInAnyCaseAside()
    {
        Directory.CreateDirectory(Path.Combine(_modFolder, "plugin-source", "a.ESP"));
        System.IO.File.WriteAllText(Path.Combine(_modFolder, "plugin-source", "a.ESP", "twin.json"), "{}");

        var aside = Repository.ReplaceSourceMovingAside(Address, [File("npc_/A.esp/000002.json", "{}")], Sha).Value();

        Assert.Equal([Plugin, "a.ESP"], aside.Select(tree => tree.Aside.Split('/')[^1]));
        Assert.Equal([Plugin], Directory.GetDirectories(Path.Combine(_modFolder, "plugin-source")).Select(Path.GetFileName));
    }

    [Fact]
    public void ASourceReplacedMovingItsTreeAside_ThatFails_PutsTheTreeBack()
    {
        TreeFile[] secondFileNeedsADirectoryTheFirstOccupies = [File("npc_", "{}"), File("npc_/A.esp/000002.json", "{}")];

        Assert.IsType<SourceFailure.Inaccessible>(Repository.ReplaceSourceMovingAside(Address, secondFileNeedsADirectoryTheFirstOccupies, Sha).Stopped());

        Assert.Equal(["npc_/A.esp/000001.json"], FilesUnderRoot());
        Assert.Equal(["plugin-source"], Directory.GetDirectories(_modFolder).Select(Path.GetFileName).Where(name => name != ".git"));
    }

    private static Fallout4Mod OfEachShape()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName(Plugin), Fallout4Release.Fallout4);
        mod.Keywords.Add(new Keyword(mod) { EditorID = new string('K', 80) });

        var cell = new Cell(mod) { EditorID = "ACell" };
        cell.Temporary.Add(new PlacedObject(mod) { EditorID = "ARef" });
        var subBlock = new CellSubBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellSubBlock };
        subBlock.Cells.Add(cell);
        var block = new CellBlock { BlockNumber = 0, GroupType = GroupTypeEnum.InteriorCellBlock };
        block.SubBlocks.Add(subBlock);
        mod.Cells.Records.Add(block);

        var quest = new Quest(mod) { EditorID = "AQuest" };
        quest.DialogTopics.Add(new DialogTopic(mod) { EditorID = "ATopic" });
        mod.Quests.Add(quest);
        return mod;
    }

    [Fact]
    public void ReplacingTheSource_WritesOnlyWhatDiffers_SoAnUnchangedFileKeepsItsStamp_AndAnEmptiedDirectoryGoes()
    {
        Repository.ReplaceSourceFrom(
            Address, [File("npc_/A.esp/000001.json", "{\"was\":1}"), File("armo/A.esp/000003.json", "{\"a\":3}"), File("weap/A.esp/000004.json", "{}")], Sha).Wrote();
        var unchanged = Path.Combine(Root, "npc_", "A.esp", "000001.json");
        var rewritten = Path.Combine(Root, "armo", "A.esp", "000003.json");
        var longAgo = new DateTime(2000, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        System.IO.File.SetLastWriteTimeUtc(unchanged, longAgo);

        Repository.ReplaceSourceFrom(
            Address, [File("npc_/A.esp/000001.json", "{\"was\":1}"), File("armo/A.esp/000003.json", "{\"a\":33}")], Sha).Wrote();

        Assert.Equal(longAgo, System.IO.File.GetLastWriteTimeUtc(unchanged));
        Assert.Equal("{\"a\":33}", System.IO.File.ReadAllText(rewritten));
        Assert.Equal(["armo/A.esp/000003.json", "npc_/A.esp/000001.json"], FilesUnderRoot());
        Assert.False(Directory.Exists(Path.Combine(Root, "weap")));
    }

    public static TheoryData<string, string[], string, string?, string> WhatAnotherProgramDidDuringTheReplace => new()
    {
        { "echo theirs > 'ROOT/armo/theirs.txt'", ["npc_/A.esp/000001.json", "armo/A.esp/000003.json"], "armo/theirs.txt", "theirs", "armo — holds something this change did not write" },
        { "echo theirs > 'ROOT/npc_/A.esp/000001.json'", ["npc_/A.esp/000001.json"], "npc_/A.esp/000001.json", "theirs", "000001.json — changed by something else" },
        { "rm 'ROOT/npc_/A.esp/000001.json'", ["npc_/A.esp/000001.json"], "npc_/A.esp/000001.json", null, "000001.json — removed by something else" },
        { "mkdir -p 'ROOT/npc_/A.esp'\necho theirs > 'ROOT/npc_/A.esp/000001.json'", ["armo/A.esp/000003.json"], "npc_/A.esp/000001.json", "theirs", "000001.json — written by something else" },
    };

    [Fact]
    public void AFailedReplace_TakesBackItsOwnFile_FromADirectoryAnotherProgramAlsoWroteInto()
    {
        FailAfterWritingWhile($"echo theirs > '{Path.Combine(Root, "armo", "theirs.txt")}'", [File("npc_/A.esp/000001.json", "{}"), File("armo/A.esp/000003.json", "{}")]);

        Assert.False(System.IO.File.Exists(Path.Combine(Root, "armo", "A.esp", "000003.json")));
    }

    [Theory]
    [MemberData(nameof(WhatAnotherProgramDidDuringTheReplace))]
    public void AFailedReplace_LeavesWhatAnotherProgramDidToAFile_AndNamesIt(string script, string[] written, string path, string? theirs, string named)
    {
        var failure = FailAfterWritingWhile(script.Replace("ROOT", Root, StringComparison.Ordinal), [.. written.Select(file => File(file, "{}"))]);

        Assert.Equal(theirs, TextAt(Path.Combine(Root, path))?.Trim());
        Assert.Contains(named, failure.Reason.Replace('\\', '/'), StringComparison.Ordinal);
    }

    private static string? TextAt(string path) => System.IO.File.Exists(path) ? System.IO.File.ReadAllText(path) : null;

    [Fact]
    public void AFailedReplace_PutsBackADirectoryItEmptiedAndAnotherProgramThenFilled_NamingNothing()
    {
        var theirs = Path.Combine(Root, "npc_", "A.esp", "theirs.txt");

        var failure = FailAfterWriting($"echo theirs > '{theirs}'", [File("npc_/A.esp/000002.json", "{}")]);

        Assert.Equal("theirs", System.IO.File.ReadAllText(theirs).Trim());
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(Root, "npc_", "A.esp", "000001.json")));
        Assert.DoesNotContain("Not put back", failure.Reason);
    }

    [Fact]
    public void AFailedReplaceWhoseRollbackStepFails_StillPutsBackTheRest_AndKeepsTheCause()
    {
        Repository.ReplaceSourceFrom(Address, [File("npc_/A.esp/000001.json", "{\"was\":1}"), File("npc_/A.esp/000002.json", "{\"was\":2}")], Sha).Wrote();
        var first = Path.Combine(Root, "npc_", "A.esp", "000001.json");
        var second = Path.Combine(Root, "npc_", "A.esp", "000002.json");

        var failure = FailAfterWritingWhile(
            $"mkdir -p '{second}'\necho theirs > '{second}/theirs.txt'", [File("armo/A.esp/000003.json", "{}")]);

        Assert.StartsWith("git update-ref failed (128) Not put back: ", failure.Reason, StringComparison.Ordinal);
        Assert.Contains("000002.json — could not be restored", failure.Reason);
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(first));
    }

    private SourceFailure.GitFailed FailAfterWritingWhile(string script, TreeFile[] files) =>
        Assert.IsType<SourceFailure.GitFailed>(FailAfterWriting(script, files));

    private SourceFailure FailAfterWriting(string script, TreeFile[] files)
    {
        GitHooks.Write(_modFolder, "reference-transaction", $"[ \"$1\" = prepared ] || exit 0\n{script}\nexit 1");
        return Repository.ReplaceSourceFrom(Address, files, Sha).Failed();
    }

    [Fact]
    public void AReplaceWithAFileThatCannotBeWritten_LeavesTheSourceAndTheLastWrittenAsTheyWere()
    {
        var lastWrittenBefore = Repository.LastWrittenBinarySha256s(Address).Value();

        TreeFile[] secondFileNeedsADirectoryTheFirstOccupies = [File("npc_", "{}"), File("npc_/A.esp/000002.json", "{}")];

        Assert.IsType<SourceFailure.Inaccessible>(
            Repository.ReplaceSourceFrom(Address, secondFileNeedsADirectoryTheFirstOccupies, Sha).Failed());

        Assert.Equal(["npc_/A.esp/000001.json"], FilesUnderRoot());
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(Root, "npc_", "A.esp", "000001.json")));
        Assert.Equal(lastWrittenBefore, Repository.LastWrittenBinarySha256s(Address).Value());
    }

    [Fact]
    public void AReplaceWhereGitRefusesToParkAfterEveryFileIsWritten_LeavesTheSourceAndTheLastWrittenAsTheyWere()
    {
        var lastWrittenBefore = Repository.LastWrittenBinarySha256s(Address).Value();
        var refs = Directory.CreateDirectory(Path.Combine(_modFolder, ".git", "refs", "medit", "last-compile")).FullName;
        System.IO.File.WriteAllText(Path.Combine(refs, "A.esp.lock"), string.Empty);

        Assert.IsType<SourceFailure.GitFailed>(Repository.ReplaceSourceFrom(Address, [File("npc_/A.esp/000002.json", "{}")], Sha).Failed());

        Assert.Equal(["npc_/A.esp/000001.json"], FilesUnderRoot());
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(Root, "npc_", "A.esp", "000001.json")));
        Assert.Equal(lastWrittenBefore, Repository.LastWrittenBinarySha256s(Address).Value());
    }

    [Fact]
    public void AReplaceIntoAModFolderAnotherToolRemoved_SaysItIsNoSourceFolder_AndRecreatesNothing()
    {
        var repository = Repository;
        AnotherTool.Delete(_modFolder);

        var refused = Assert.IsType<SourceFailure.Inaccessible>(
            repository.ReplaceSourceFrom(Address, [File("npc_/A.esp/000002.json", "{}")], Sha).Failed());

        Assert.Contains("is no source mod's source folder", refused.Reason, StringComparison.Ordinal);
        Assert.False(Directory.Exists(_modFolder));
    }

    private ISourceRepository Repository =>
        TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    private string Root => PluginSourceRoot.In(_modFolder, Plugin);

    private static TreeFile File(string underRoot, string text) =>
        new(underRoot, System.Text.Encoding.UTF8.GetBytes(text));

    private string[] FilesUnderRoot() =>
        [.. Directory.EnumerateFiles(Root, "*", SearchOption.AllDirectories)
            .Select(path => Path.GetRelativePath(Root, path).Replace('\\', '/'))
            .Order(StringComparer.Ordinal)];

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);
}

[Collection(ProcessEnvironmentCollection.Name)]
public sealed class SourceRepositoryReplaceSourceWithoutGitTests : IDisposable
{
    private readonly ScratchDirectory _modFolder = new("medit-replace-source-nogit-");

    public SourceRepositoryReplaceSourceWithoutGitTests() =>
        PluginBaselines.Init(_modFolder,
            [new TreeFile("plugin-source/A.esp/npc_/A.esp/000001.json", "{\"was\":1}"u8.ToArray())]);

    public void Dispose() => _modFolder.Dispose();

    [Fact]
    public void AReplaceWithGitGoneFromPathAfterTheUpFrontCheck_IsGitUnavailable_AndLeavesTheSourceAsItWas()
    {
        var repository = TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

        var failure = GitOffPath.While(() => repository.ReplaceSourceFrom(
            new PluginAddress("A.esp", "TestMod"), [new TreeFile("npc_/A.esp/000002.json", "{}"u8.ToArray())], "ABCDEF0123"));

        Assert.IsType<SourceFailure.GitUnavailable>(failure.Failed());
        var root = PluginSourceRoot.In(_modFolder, "A.esp");
        Assert.Equal(
            [Path.Combine(root, "npc_", "A.esp", "000001.json")],
            Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories));
    }
}

public sealed partial class SourceModInTheInstanceRepositoryTests
{
    [Fact]
    public void ADecompile_WritesThePluginsSourceAsAWorkingTreeChange_AndRecordsItsBinary()
    {
        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true));
        var repository = TestAdapters.OpenSourceMod(_sourceFolder, GameRelease.Fallout4);

        Assert.Null(repository.ReplaceSourceFrom(A, [new TreeFile("npc_/A.esp/000002.json", "{}"u8.ToArray())], "DECOMPILED"));

        Assert.Equal(
            [$" D source/{TestMod.Name}/{Document}", $"?? source/{TestMod.Name}/plugin-source/A.esp/npc_/A.esp/000002.json"],
            Lines(Git("status", "--porcelain", "--untracked-files=all")));
        Assert.Equal(["DECOMPILED"], repository.LastWrittenBinarySha256s(A).Value());
    }
}

public sealed partial class SourceRepositoryPluginNamedInAnotherCaseTests
{
    [Fact, Kind(Kinds.Posix)]
    public void ReplacingTheSourceOfTwinTreesNeitherSpelledAsTheLoadOrderNamesIt_IsAmbiguousNamingBoth_AndWritesNoThirdFolder()
    {
        MakeTwinOfTheTreeIn(Recased.Name);
        var lowered = new PluginAddress("fixture.esp", TestMod.Name);

        var failure = Repository.ReplaceSourceFrom(lowered, [new TreeFile("RecordData.json", Encoding.UTF8.GetBytes("{}"))], "ABCDEF0123");

        var ambiguous = Assert.IsType<SourceFailure.TwinFolders>(failure);
        Assert.False(ambiguous.DecompileRepairs);
        Assert.Contains(TreeName, ambiguous.Reason, StringComparison.Ordinal);
        Assert.Contains(Recased.Name, ambiguous.Reason, StringComparison.Ordinal);
        Assert.Equal(
            [Recased.Name, TreeName],
            Directory.GetDirectories(Path.Combine(_modFolder, "plugin-source")).Select(Path.GetFileName).Order(StringComparer.Ordinal));
    }
}
