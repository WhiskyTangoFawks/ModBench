using System.Text.Json;
using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using Fo4 = Mutagen.Bethesda.Fallout4;
using Sf = Mutagen.Bethesda.Starfield;
using Tes5 = Mutagen.Bethesda.Skyrim;

namespace MEditService.Codec.Tests;

public class AssetPathsTests
{
    private static Tes5.SkyrimMod NewMod() => new(ModKey.FromFileName("Assets.esp"), Tes5.SkyrimRelease.SkyrimSE);

    private static IReadOnlyList<AssetPath> Collected(Tes5.Static record) =>
        NamedInDocument.Of(
            RecordTextCodec.SerializeToText(record, GameRelease.SkyrimSE),
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE)["stat"].RecordColumns).Assets.Files;

    [Fact]
    public void APathARecordNames_IsTheFileInTheDataFolder_UnderItsAssetTypesFolder()
    {
        var record = NewMod().Statics.AddNew("Holder");
        record.Model = new Tes5.Model { File = @"Architecture\Wall.nif" };

        Assert.Equal([new AssetPath("Meshes/Architecture/Wall.nif", "Model.File")], Collected(record));
    }

    [Fact]
    public void AFallout4Path_IsTheFileInTheDataFolder_UnderItsAssetTypesFolder()
    {
        var record = new Fo4.Fallout4Mod(ModKey.FromFileName("Assets.esp"), Fo4.Fallout4Release.Fallout4).TextureSets.AddNew("Holder");
        record.Diffuse = @"Decals\Stain_d.dds";
        record.Material = @"Decals\Stain.bgsm";

        var collected = NamedInDocument.Of(
            RecordTextCodec.SerializeToText(record, GameRelease.Fallout4),
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4)["txst"].RecordColumns).Assets.Files;

        Assert.Equal(
            [
                new AssetPath("Textures/Decals/Stain_d.dds", "Diffuse"),
                new AssetPath("Materials/Decals/Stain.bgsm", "Material"),
            ],
            collected);
    }

    private static Fo4.StaticCollection Fallout4Collection(bool withParts)
    {
        var record = new Fo4.Fallout4Mod(ModKey.FromFileName("Assets.esp"), Fo4.Fallout4Release.Fallout4).StaticCollections.AddNew("Holder");
        record.Model = new Fo4.Model { File = @"SCOL\Assets.esp\CM00000800.NIF" };
        if (withParts) record.Parts.Add(new Fo4.StaticPart { Static = new FormLinkNullable<Fo4.IStaticTargetGetter>(FormKey.Factory("000801:Assets.esp")) });
        return record;
    }

    private static AssetPath CollectionModel(IMajorRecordGetter record, GameRelease release) =>
        Assert.Single(NamedInDocument.Of(
            RecordTextCodec.SerializeToText(record, release),
            SharedSchemaReflector.Instance.GetSchemas(release)["scol"].RecordColumns).Assets.Files);

    [Fact]
    public void AStaticCollectionsModel_IsNotNeeded_WhileItHasParts_SinceTheGameDrawsItFromThem()
    {
        Assert.False(CollectionModel(Fallout4Collection(withParts: true), GameRelease.Fallout4).Needed);
    }

    [Fact]
    public void AStaticCollectionsModel_IsNeeded_WhenItHasNoParts()
    {
        Assert.True(CollectionModel(Fallout4Collection(withParts: false), GameRelease.Fallout4).Needed);
    }

    [Fact]
    public void AStarfieldStaticCollectionsModel_IsNotNeeded_WhileItHasParts()
    {
        var record = new Sf.StarfieldMod(ModKey.FromFileName("Assets.esm"), Sf.StarfieldRelease.Starfield).StaticCollections.AddNew("Holder");
        record.Model = new Sf.Model { File = @"SCOL\Assets.esm\CM00000800.NIF" };
        record.Parts.Add(new Sf.StaticPart { Static = new FormLinkNullable<Sf.IStaticTargetGetter>(FormKey.Factory("000801:Assets.esm")) });

        Assert.False(CollectionModel(record, GameRelease.Starfield).Needed);
    }

    [Fact]
    public void ARecordThatNamesNoFile_HasNoPath()
    {
        var record = NewMod().Statics.AddNew("Holder");

        Assert.Empty(Collected(record));
    }

    private static NamedFiles CollectedFrom(string given) =>
        NamedInDocument.Of(
            JsonSerializer.Serialize(new { Model = new { File = given } }),
            SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE)["stat"].RecordColumns).Assets;

    [Fact]
    public void APathThatAlreadyNamesItsAssetTypesFolder_IsNotPrefixedTwice()
    {
        Assert.Equal([new AssetPath("Meshes/Architecture/Wall.nif", "Model.File")], CollectedFrom(@"Meshes\Architecture\Wall.nif").Files);
    }

    [Fact]
    public void APathItsAssetTypeCannotHold_IsARefusalWithMutagensReason_AndNoFile()
    {
        var named = CollectedFrom("Data/Wall.nif");

        Assert.Empty(named.Files);
        var refusal = Assert.Single(named.Refusals);
        Assert.Equal("Model.File", refusal.FieldPath);
        Assert.Contains("Wall.nif", refusal.Reason);
    }
}

public class ScriptAttachmentsTests
{
    private static Fo4.Fallout4Mod NewMod() => new(ModKey.FromFileName("Vmad.esp"), Fo4.Fallout4Release.Fallout4);

    private static Fo4.ScriptEntry Script(string name)
    {
        var script = new Fo4.ScriptEntry { Name = name, Flags = Fo4.ScriptEntry.Flag.Local };
        script.Properties.Add(new Fo4.ScriptIntProperty { Name = "Count", Data = 1 });
        return script;
    }

    private static readonly Dictionary<string, Func<Fo4.Fallout4Mod, IMajorRecordGetter>> Records = new()
    {
        ["ObjectScripts"] = mod =>
        {
            var npc = mod.Npcs.AddNew("Holder");
            npc.VirtualMachineAdapter = new Fo4.VirtualMachineAdapter();
            npc.VirtualMachineAdapter.Scripts.Add(Script("First"));
            npc.VirtualMachineAdapter.Scripts.Add(Script("Ns:Second"));
            return npc;
        },
        ["QuestAliasAndFragmentScripts"] = mod =>
        {
            var alias = new Fo4.QuestFragmentAlias();
            alias.Scripts.Add(Script("First"));
            var quest = mod.Quests.AddNew("Holder");
            quest.VirtualMachineAdapter = new Fo4.QuestAdapter { Script = Script("Ns:Second") };
            quest.VirtualMachineAdapter.Aliases.Add(alias);
            return quest;
        },
    };

    [Theory]
    [InlineData("ObjectScripts", "npc_", new[] { "VirtualMachineAdapter.Scripts[0].Name", "VirtualMachineAdapter.Scripts[1].Name" })]
    [InlineData("QuestAliasAndFragmentScripts", "qust", new[] { "VirtualMachineAdapter.Script.Name", "VirtualMachineAdapter.Aliases[0].Scripts[0].Name" })]
    public void ARecordsScripts_AreEachNamedAtItsPath(string record, string recordType, string[] expectedPaths)
    {
        var text = RecordTextCodec.SerializeToText(Records[record](NewMod()), GameRelease.Fallout4);
        var columns = SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4)[recordType].RecordColumns;

        var attached = NamedInDocument.Of(text, columns).Scripts;

        Assert.Equal(expectedPaths.Order(StringComparer.Ordinal), attached.Select(a => a.FieldPath).Order(StringComparer.Ordinal));
        Assert.Equal(["First", "Ns:Second"], attached.Select(a => a.Name).Order(StringComparer.Ordinal));
    }

    [Fact]
    public void ASkyrimRecordsScript_IsNamedAtItsPath()
    {
        var mod = new Tes5.SkyrimMod(ModKey.FromFileName("Vmad.esp"), Tes5.SkyrimRelease.SkyrimSE);
        var npc = mod.Npcs.AddNew("Holder");
        npc.VirtualMachineAdapter = new Tes5.VirtualMachineAdapter();
        npc.VirtualMachineAdapter.Scripts.Add(new Tes5.ScriptEntry { Name = "Attached" });
        var text = RecordTextCodec.SerializeToText(npc, GameRelease.SkyrimSE);

        var attached = NamedInDocument.Of(text, SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE)["npc_"].RecordColumns).Scripts;

        Assert.Equal([new ScriptAttachment("Attached", "VirtualMachineAdapter.Scripts[0].Name")], attached);
    }

    [Fact]
    public void AFallout4RecordsFragmentScripts_AreEachNamedAtItsPath()
    {
        var quest = NewMod().Quests.AddNew("Holder");
        quest.VirtualMachineAdapter = new Fo4.QuestAdapter();
        quest.VirtualMachineAdapter.Fragments.Add(new Fo4.QuestScriptFragment { ScriptName = "Fragments:Quest", FragmentName = "Fragment_Stage_0010" });
        var text = RecordTextCodec.SerializeToText(quest, GameRelease.Fallout4);

        var attached = NamedInDocument.Of(text, SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4)["qust"].RecordColumns).Scripts;

        Assert.Contains(new ScriptAttachment("Fragments:Quest", "VirtualMachineAdapter.Fragments[0].ScriptName"), attached);
    }

    [Fact]
    public void ASkyrimRecordsFragmentScripts_AreEachNamedAtItsPath()
    {
        var mod = new Tes5.SkyrimMod(ModKey.FromFileName("Vmad.esp"), Tes5.SkyrimRelease.SkyrimSE);
        var quest = mod.Quests.AddNew("Holder");
        quest.VirtualMachineAdapter = new Tes5.QuestAdapter { FileName = "QF_Holder" };
        quest.VirtualMachineAdapter.Fragments.Add(new Tes5.QuestScriptFragment { ScriptName = "QF_Holder", FragmentName = "Fragment_0" });
        var text = RecordTextCodec.SerializeToText(quest, GameRelease.SkyrimSE);

        var attached = NamedInDocument.Of(text, SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE)["qust"].RecordColumns).Scripts;

        Assert.Equal(
            [new ScriptAttachment("QF_Holder", "VirtualMachineAdapter.FileName"), new ScriptAttachment("QF_Holder", "VirtualMachineAdapter.Fragments[0].ScriptName")],
            attached.OrderBy(a => a.FieldPath, StringComparer.Ordinal));
    }
}
