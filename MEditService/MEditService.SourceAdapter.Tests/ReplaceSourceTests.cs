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

public sealed class ReplaceSourceTests : SourceModToReplace
{
    [Fact]
    public void AReplace_UnderAMarkThatDoesNotHoldItsPlugin_IsRefused_AndLeavesTheSourceAsItWas()
    {
        var before = FilesUnderRoot();

        Assert.Throws<InvalidOperationException>(() => Repository.ReplaceSourceFrom(TestMarks.ForNone, Address, [File("npc_/A.esp/000002.json", "{}")]));

        Assert.Equal(before, FilesUnderRoot());
    }

    [Fact]
    public void AReplacedSource_IsExactlyTheNewFiles_AsAWorkingTreeChange()
    {
        Repository.ReplaceSourceFrom(TestMarks.Unheld, Address, [File("npc_/A.esp/000002.json", "{\"now\":2}")]).Wrote();

        Assert.Equal(["npc_/A.esp/000002.json"], FilesUnderRoot());
        Assert.Equal(" D plugin-source/A.esp/npc_/A.esp/000001.json", Git("status", "--porcelain", "--untracked-files=no").TrimEnd('\n'));
    }

    [Fact]
    public void ASourceReplacedMovingItsTreeAside_IsTheNewFiles_AndAnswersWhereTheTreeNowIs_UnderItsOwnName()
    {
        var aside = Repository.ReplaceSourceMovingAside(TestMarks.Unheld, Address, [File("npc_/A.esp/000002.json", "{\"now\":2}")]).Value();

        Assert.Equal(["npc_/A.esp/000002.json"], FilesUnderRoot());
        var moved = Assert.Single(aside);
        Assert.Equal(Plugin, moved.Aside.Split('/')[^1]);
        Assert.Equal("plugin-source/A.esp", moved.Path);
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(_modFolder, moved.Aside, "npc_", "A.esp", "000001.json")));
    }

    [Fact]
    public void ATreeMovedAside_OutlivesALeftoverSweepOnceMEditRestarts()
    {
        var aside = Assert.Single(Repository.ReplaceSourceMovingAside(TestMarks.Unheld, Address, [File("npc_/A.esp/000002.json", "{}")]).Value());
        var afterARestart = TempLeftover.AsIfItsWriterExited(Path.Combine(_modFolder, aside.Aside.Split('/')[0]));

        TempName.RemoveLeftovers(_modFolder);

        Assert.True(Directory.Exists(Path.Combine(afterARestart, Plugin)));
    }

    [Fact]
    public void ASourceReplacedMovingItsTreeAside_AlsoAnswersEachTreeAnEarlierOneLeftAside()
    {
        var earlier = Assert.Single(Repository.ReplaceSourceMovingAside(TestMarks.Unheld, Address, [File("npc_/A.esp/000002.json", "{}")]).Value());

        var aside = Repository.ReplaceSourceMovingAside(TestMarks.Unheld, Address, [File("npc_/A.esp/000003.json", "{}")]).Value();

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

        var aside = Repository.ReplaceSourceMovingAside(TestMarks.Unheld, Address, [File("npc_/A.esp/000002.json", "{}")]).Value();

        Assert.Equal([Plugin, "a.ESP"], aside.Select(tree => tree.Aside.Split('/')[^1]));
        Assert.Equal([Plugin], Directory.GetDirectories(Path.Combine(_modFolder, "plugin-source")).Select(Path.GetFileName));
    }

    [Fact]
    public void ASourceReplacedMovingItsTreeAside_ThatFails_PutsTheTreeBack()
    {
        TreeFile[] secondFileNeedsADirectoryTheFirstOccupies = [File("npc_", "{}"), File("npc_/A.esp/000002.json", "{}")];

        Assert.IsType<SourceFailure.Inaccessible>(Repository.ReplaceSourceMovingAside(TestMarks.Unheld, Address, secondFileNeedsADirectoryTheFirstOccupies).Stopped());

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
        Repository.ReplaceSourceFrom(TestMarks.Unheld,
            Address, [File("npc_/A.esp/000001.json", "{\"was\":1}"), File("armo/A.esp/000003.json", "{\"a\":3}"), File("weap/A.esp/000004.json", "{}")]).Wrote();
        var unchanged = Path.Combine(Root, "npc_", "A.esp", "000001.json");
        var rewritten = Path.Combine(Root, "armo", "A.esp", "000003.json");
        var longAgo = new DateTime(2000, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        System.IO.File.SetLastWriteTimeUtc(unchanged, longAgo);

        Repository.ReplaceSourceFrom(TestMarks.Unheld,
            Address, [File("npc_/A.esp/000001.json", "{\"was\":1}"), File("armo/A.esp/000003.json", "{\"a\":33}")]).Wrote();

        Assert.Equal(longAgo, System.IO.File.GetLastWriteTimeUtc(unchanged));
        Assert.Equal("{\"a\":33}", System.IO.File.ReadAllText(rewritten));
        Assert.Equal(["armo/A.esp/000003.json", "npc_/A.esp/000001.json"], FilesUnderRoot());
        Assert.False(Directory.Exists(Path.Combine(Root, "weap")));
    }

    [Fact]
    public void AReplaceWithAFileThatCannotBeWritten_LeavesTheSourceAsItWas()
    {
        TreeFile[] secondFileNeedsADirectoryTheFirstOccupies = [File("npc_", "{}"), File("npc_/A.esp/000002.json", "{}")];

        Assert.IsType<SourceFailure.Inaccessible>(
            Repository.ReplaceSourceFrom(TestMarks.Unheld, Address, secondFileNeedsADirectoryTheFirstOccupies).Failed());

        Assert.Equal(["npc_/A.esp/000001.json"], FilesUnderRoot());
        Assert.Equal("{\"was\":1}", System.IO.File.ReadAllText(Path.Combine(Root, "npc_", "A.esp", "000001.json")));
    }

    [Fact]
    public void AReplaceIntoAModFolderAnotherToolRemoved_SaysItIsNoSourceFolder_AndRecreatesNothing()
    {
        var repository = Repository;
        AnotherTool.Delete(_modFolder);

        var refused = Assert.IsType<SourceFailure.Inaccessible>(
            repository.ReplaceSourceFrom(TestMarks.Unheld, Address, [File("npc_/A.esp/000002.json", "{}")]).Failed());

        Assert.Contains("is no source mod's source folder", refused.Reason, StringComparison.Ordinal);
        Assert.False(Directory.Exists(_modFolder));
    }

    private string Root => PluginSourceRoot.In(_modFolder, Plugin);

    private string[] FilesUnderRoot() =>
        [.. Directory.EnumerateFiles(Root, "*", SearchOption.AllDirectories)
            .Select(path => Path.GetRelativePath(Root, path).Replace('\\', '/'))
            .Order(StringComparer.Ordinal)];

    private string Git(params string[] args) => GitProbe.Run(Path.Combine(_modFolder, ".git"), _modFolder, args);
}

public sealed class ReplaceSourceInTheInstanceRepositoryTests : SourceModInTheInstanceRepository
{
    [Fact]
    public void ADecompile_WritesThePluginsSourceAsAWorkingTreeChange()
    {
        Assert.Null(InitInInstanceRepository(_sourceFolder, commit: true));
        var repository = TestAdapters.OpenSourceMod(_sourceFolder, GameRelease.Fallout4);

        Assert.Null(repository.ReplaceSourceFrom(TestMarks.Unheld, A, [new TreeFile("npc_/A.esp/000002.json", "{}"u8.ToArray())]));

        Assert.Equal(
            [$" D source/{TestMod.Name}/{Document}", $"?? source/{TestMod.Name}/plugin-source/A.esp/npc_/A.esp/000002.json"],
            Lines(Git("status", "--porcelain", "--untracked-files=all")));
    }
}

public sealed class ReplaceSourceOfAPluginNamedInAnotherCaseTests : TreeOfAPluginNamedInAnotherCase
{
    [Fact, Kind(Kinds.Posix)]
    public void ReplacingTheSourceOfTwinTreesNeitherSpelledAsTheLoadOrderNamesIt_IsAmbiguousNamingBoth_AndWritesNoThirdFolder()
    {
        MakeTwinOfTheTreeIn(Recased.Name);
        var lowered = new PluginAddress("fixture.esp", TestMod.Name);

        var failure = Repository.ReplaceSourceFrom(TestMarks.Unheld, lowered, [new TreeFile("RecordData.json", Encoding.UTF8.GetBytes("{}"))]);

        var ambiguous = Assert.IsType<SourceFailure.TwinFolders>(failure);
        Assert.False(ambiguous.DecompileRepairs);
        Assert.Contains(TreeName, ambiguous.Reason, StringComparison.Ordinal);
        Assert.Contains(Recased.Name, ambiguous.Reason, StringComparison.Ordinal);
        Assert.Equal(
            [Recased.Name, TreeName],
            Directory.GetDirectories(Path.Combine(_modFolder, "plugin-source")).Select(Path.GetFileName).Order(StringComparer.Ordinal));
    }
}
