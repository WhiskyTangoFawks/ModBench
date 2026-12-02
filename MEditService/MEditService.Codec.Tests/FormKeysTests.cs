using MEditService.Codec.Schema;
using Mutagen.Bethesda;

namespace MEditService.Codec.Tests;

public class CanonicalFormKeyTests
{
    [Theory]
    [InlineData("000800:Master.esm", "000800:Master.esm")]
    [InlineData("000800_Master.esm", "000800:Master.esm")]
    [InlineData("00080a:Master.esm", "00080A:Master.esm")]
    [InlineData("garbage", null)]
    [InlineData("000800:Master", null)]
    public void AFormKey_HasOneSpelling_TheOneMutagensParseWritesBack(string text, string? canonical)
    {
        Assert.Equal(canonical, CanonicalFormKey.Of(text));
    }
}

public class FormKeyComparerTests
{
    [Theory]
    [InlineData("000800:Master.esm", "000800_master.ESM")]
    [InlineData("00080a:Master.esm", "00080A:Master.esm")]
    [InlineData("garbage", "garbage")]
    public void TwoSpellingsMutagenReadsAsOne_AreOneFormKey_HashingAlike(string left, string right)
    {
        Assert.True(FormKeyComparer.Instance.Equals(left, right));
        Assert.Equal(FormKeyComparer.Instance.GetHashCode(left), FormKeyComparer.Instance.GetHashCode(right));
    }

    [Theory]
    [InlineData("000800:Master.esm", "000801:Master.esm")]
    [InlineData("garbage", "000800:Master.esm")]
    public void TwoSpellingsMutagenReadsAsTwo_AreTwoFormKeys(string left, string right)
    {
        Assert.False(FormKeyComparer.Instance.Equals(left, right));
    }
}

public class FormKeyResolutionTests
{
    private static ResolvedFormKey? Held(string? recordType) => recordType is null ? null : new ResolvedFormKey(recordType, "HeldRecord");

    [Theory]
    [InlineData("a key the lookup lacks", "000001:Test.esp", null, "race", FormKeyResolutionState.Unresolved, null)]
    [InlineData("a key resolving to another type", "001234:Test.esp", "npc_", "race", FormKeyResolutionState.ResolvedWrongType, "npc_")]
    [InlineData("a key resolving to its type", "001234:Test.esp", "race", "race", FormKeyResolutionState.ResolvedValidType, "race")]
    [InlineData("a key of a link that names no type", "001234:Test.esp", "npc_", "", FormKeyResolutionState.ResolvedValidType, "npc_")]
    [InlineData("an engine-hardcoded key the lookup never carried", "000007:Fallout4.esm", null, "npc_", FormKeyResolutionState.ResolvedValidType, null)]
    [InlineData("a low object ID in an ordinary plugin, a broken link", "000007:SomeMod.esp", null, "npc_", FormKeyResolutionState.Unresolved, null)]
    [InlineData("the first ordinary object ID in a master", "000800:Fallout4.esm", null, "npc_", FormKeyResolutionState.Unresolved, null)]
    [InlineData("the last reserved object ID in a master", "0007FF:Fallout4.esm", null, "npc_", FormKeyResolutionState.ResolvedValidType, null)]
    [InlineData("text that is no FormKey, refused later by the edit", "not-a-formkey", null, "npc_", FormKeyResolutionState.Unresolved, null)]
    public void AKey_ResolvesByWhatTheLookupHoldsAndWhetherTheEngineHardcodesIt(
        string _, string formKey, string? held, string validTypes, FormKeyResolutionState state, string? recordType)
    {
        var resolution = FormKeyResolution.From(formKey, Held(held), validTypes.Split(',', StringSplitOptions.RemoveEmptyEntries), GameRelease.Fallout4);

        Assert.Equal((state, recordType, Held(held)?.EditorId), (resolution.State, resolution.RecordType, resolution.EditorId));
    }
}

public class RecordMastersTests
{
    [Theory]
    [InlineData("000800:Fallout4.esm", new string[0], new[] { "Fallout4.esm" })]
    [InlineData("000800:Host.esp", new[] { "000801:DLCRobot.esm", "000802:Fallout4.esm" }, new[] { "DLCRobot.esm", "Fallout4.esm" })]
    [InlineData("000800:HOST.ESP", new[] { "000801:host.esp" }, new string[0])]
    [InlineData("000800:Host.esp", new[] { "000801:Fallout4.esm", "000802:FALLOUT4.ESM" }, new[] { "Fallout4.esm" })]
    [InlineData("000800:Host.esp", new[] { "None", "Null", "000000:Null" }, new string[0])]
    [InlineData("000800:Host.esp", new[] { "", "garbage", "000801:Fallout4", "000801:Fallout4.txt" }, new string[0])]
    public void TheMastersARecordRequires_AreThePluginsItsFormKeyAndLinksName_OtherThanItsOwn(
        string formKey, string[] links, string[] masters)
    {
        Assert.Equal(masters, RecordMasters.Of("Host.esp", formKey, links));
    }
}
