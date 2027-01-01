using System.Text.Json.Nodes;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Serialization.Utility;
using Noggog.WorkEngine;
using SkyrimRecords = Mutagen.Bethesda.Skyrim;

namespace MEditService.Codec.Tests;

public sealed class AliasIndexRoundTripTests
{
    internal static SkyrimRecords.ConstructibleObject RecipeWithAnAliasCondition(uint index)
    {
        var recipe = new SkyrimRecords.ConstructibleObject(new FormKey(ModKey.FromFileName("Test.esp"), 0x800), SkyrimRecords.SkyrimRelease.SkyrimSE) { EditorID = "Recipe" };
        var data = new SkyrimRecords.GetDistanceConditionData { UseAliases = true };
        data.Target.Index = index;
        recipe.Conditions.Add(new SkyrimRecords.ConditionFloat { Data = data });
        return recipe;
    }

    [Theory]
    [InlineData(0u)]
    [InlineData(3u)]
    public async Task TheWholeModDoor_ReadsBackAConditionsAliasIndex(uint index)
    {
        var recipe = RecipeWithAnAliasCondition(index);
        var mod = new SkyrimRecords.SkyrimMod(recipe.FormKey.ModKey, SkyrimRecords.SkyrimRelease.SkyrimSE);
        mod.ConstructibleObjects.Add(recipe);
        using var folder = new ScratchDirectory("medit-alias-index-");
        var codec = GameCodecs.For(GameRelease.SkyrimSE);

        await codec.SerializeWholeMod(mod, folder.Path, InlineWorkDropoff.Instance, CancellationToken.None);
        var read = (SkyrimRecords.ISkyrimModGetter)await codec.DeserializeWholeMod(folder.Path, InlineWorkDropoff.Instance, CancellationToken.None);

        var data = (SkyrimRecords.IGetDistanceConditionDataGetter)read.ConstructibleObjects.Single().Conditions.Single().Data;
        Assert.Equal(index, data.Target.Index);
    }

    [Fact]
    public void AnAliasIndexOfZero_IsInTheText_AsSpriggitWritesIt_AndTextThatLeavesItOut_AsModbench050Did_ReadsAsIt()
    {
        var text = RecordTextCodec.SerializeToText(RecipeWithAnAliasCondition(0), GameRelease.SkyrimSE);
        var without = JsonNode.Parse(text).Require();
        var data = without["Conditions"].Require()[0].Require()["Data"].Require().AsObject();

        Assert.Equal("0", data["Target"].Require().ToJsonString());
        data.Remove("Target");
        Assert.Equal(text, RecordTextCodec.RoundTrip(without.ToJsonString(), GameRelease.SkyrimSE, "cobj"));
    }
}

public sealed class DocumentFileNamesTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("Short")]
    [InlineData("aaaaaaaaaaaaaaa", 15)]
    [InlineData("é", 300)]
    [InlineData("🙂", 100)]
    public void ARecordsFileAndDirectory_AreNamedAsTheWholeModSerializerNamesThem(string? part, int times = 1)
    {
        var editorId = part is null ? null : string.Concat(Enumerable.Repeat(part, times));
        var npc = new Npc(new FormKey(ModKey.FromFileName("Names.esp"), 0x800), Fallout4Release.Fallout4) { EditorID = editorId };

        Assert.Equal(
            (SerializationHelper.RecordFileNameProvider(npc, ".json", number: null), SerializationHelper.RecordNameProvider(npc, number: null)),
            (DocumentFileNames.Of(npc.FormKey, editorId, isDirectory: false), DocumentFileNames.Of(npc.FormKey, editorId, isDirectory: true)));
    }
}

public sealed class OpaqueHeaderFieldsRoundTripTests
{
    private static T Require<T>(T? value, string name) where T : struct =>
        value ?? throw new InvalidOperationException($"Expected '{name}' to be present.");

    [Fact]
    public async Task WholeModJsonRoundTrip_OfEveryOpaqueHeaderField_SurvivesByteForByte_OnASyntheticHeaderBecauseScopeOverlayDofEspIsNotInThisRepo_AuthorAndDescriptionCheckedEmpiricallyBecauseModHeaderWriteLogicNeverTouchesEither()
    {
        var mod = new Fallout4Mod(ModKey.FromFileName("OpaqueHeader.esp"), Fallout4Release.Fallout4);
        mod.ModHeader.INTV = new byte[] { 1, 0, 0, 0 };
        mod.ModHeader.INCC = 42;
        mod.ModHeader.TypeOffsets = new byte[] { 9, 8, 7, 6, 5 };
        mod.ModHeader.Deleted = new byte[] { 1, 2, 3 };
        mod.ModHeader.Screenshot = new byte[] { 4, 5, 6, 7, 8, 9 };
        mod.ModHeader.Author = "Distinguishable Author Value";
        mod.ModHeader.Description = "Distinguishable Description Value";
        mod.ModHeader.TransientTypes.Add(new TransientType { FormType = 7 });

        using var folder = new ScratchDirectory("medit-opaqueheader-");
        await Fallout4WholeMod.Serialize(mod, folder.Path, CancellationToken.None);
        var recompiled = await Fallout4WholeMod.Deserialize(folder.Path, CancellationToken.None);

        Assert.Equal(Require(mod.ModHeader.INTV, "INTV").ToArray(), Require(recompiled.ModHeader.INTV, "INTV").ToArray());
        Assert.Equal(mod.ModHeader.INCC, recompiled.ModHeader.INCC);
        Assert.Equal(Require(mod.ModHeader.TypeOffsets, "TypeOffsets").ToArray(), Require(recompiled.ModHeader.TypeOffsets, "TypeOffsets").ToArray());
        Assert.Equal(Require(mod.ModHeader.Deleted, "Deleted").ToArray(), Require(recompiled.ModHeader.Deleted, "Deleted").ToArray());
        Assert.Equal(Require(mod.ModHeader.Screenshot, "Screenshot").ToArray(), Require(recompiled.ModHeader.Screenshot, "Screenshot").ToArray());
        Assert.Equal(mod.ModHeader.Author, recompiled.ModHeader.Author);
        Assert.Equal(mod.ModHeader.Description, recompiled.ModHeader.Description);
        Assert.Single(recompiled.ModHeader.TransientTypes);
        Assert.Equal(7u, recompiled.ModHeader.TransientTypes[0].FormType);
    }
}
