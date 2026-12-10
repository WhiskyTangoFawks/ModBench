using System.Text;
using System.Text.Json.Nodes;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Strings;

namespace MEditService.Codec.Tests;

public sealed class DocumentTokensTests
{
    private const GameRelease Release = GameRelease.Fallout4;

    private static byte[] Bytes(string text) => Encoding.UTF8.GetBytes(text);

    [Fact]
    public void ADocumentsOwnFormKey_IsAtTheRoot_AndAnyOtherFormKeyMemberOutsideAnEmbedSlotIsNot()
    {
        var keys = DocumentTokens.FormKeysIn(
            Bytes("""{ "FormKey": "000800:A.esp", "Race": "000801:A.esp", "Struct": { "FormKey": "000802:A.esp" } }"""), Release);

        Assert.Equal(
            [new DocumentFormKey("000800:A.esp", FormKeyPosition.Root), new DocumentFormKey("000802:A.esp", FormKeyPosition.Other)],
            keys);
    }

    [Fact]
    public void TheFormKeysOfTextCutOffMidDocument_AreThoseBeforeTheCut()
    {
        var keys = DocumentTokens.FormKeysIn(Bytes("""{ "FormKey": "000800:A.esp", "Race": "000801:A"""), Release);

        Assert.Equal(["000800:A.esp"], keys.Select(key => key.FormKey));
    }

    [Fact]
    public void TheEditorIdsOfADocument_AreTheRootsAndEachEmbeddedChilds()
    {
        var ids = DocumentTokens.EditorIdsIn(Bytes("""{ "EditorID": "Owner", "Temporary": [ { "EditorID": "Child" } ] }"""));

        Assert.Equal(["Owner", "Child"], ids);
    }

    [Fact]
    public void TheEditorIdsOfTextCutOffMidDocument_AreThoseBeforeTheCut()
    {
        Assert.Equal(["Owner"], DocumentTokens.EditorIdsIn(Bytes("""{ "EditorID": "Owner", "Name": "Cu""")));
    }

    [Fact]
    public void ADocumentsEditorId_IsTheRootsOwnAndNeverAChilds()
    {
        var read = DocumentTokens.EditorIdIn("""{ "Temporary": [ { "EditorID": "Child" } ], "EditorID": "Owner" }""");

        Assert.Equal("Owner", read.EditorId);
    }

    [Theory]
    [InlineData("""{ "Name": "x" }""")]
    [InlineData("""{ "EditorID": null }""")]
    [InlineData("""{ "EditorID": "Cut""")]
    [InlineData("[]")]
    public void ADocumentNamingNoEditorIdOrNoDocument_ReadsAsNone(string text)
    {
        var read = DocumentTokens.EditorIdIn(text);

        Assert.Null(read.WhyUnreadable);
        Assert.Null(read.EditorId);
    }

    [Fact]
    public void ANonStringEditorId_IsUnreadable_RatherThanNone()
    {
        Assert.Equal("'EditorID' is not a string", DocumentTokens.EditorIdIn("""{ "EditorID": 7 }""").WhyUnreadable);
    }

    [Theory]
    [InlineData("""{ "Type": "Npc", "Count": 3, "Nested": { "Other": "deep" } }""", "Type", "Npc")]
    [InlineData("""{ "Type": "Npc", "Count": 3, "Nested": { "Other": "deep" } }""", "Count", null)]
    [InlineData("""{ "Type": "Npc", "Count": 3, "Nested": { "Other": "deep" } }""", "Other", null)]
    [InlineData("""{ "Type": "Npc", "Count": 3, "Nested": { "Other": "deep" } }""", "Missing", null)]
    [InlineData("""["Type"]""", "Type", null)]
    [InlineData("""{ "Type": "Npc" """, "Type", null)]
    public void ARootMember_ReadsAsAString_OnlyWhereTheDocumentsRootHoldsAString(string text, string member, string? expected)
    {
        Assert.Equal(expected, DocumentTokens.RootStringIn(text, member));
    }

    [Fact]
    public void AnObject_IsADocument()
    {
        Assert.Null(DocumentTokens.WhyNotADocument("""{ "FormKey": "000800:A.esp" }"""));
    }

    [Theory]
    [InlineData("""["a"]""", "its root is not a JSON object.")]
    [InlineData("""{ "FormKey": "000800:A.esp", """, "LineNumber: 0 | BytePositionInLine: 29.")]
    [InlineData("""{ "FormKey": "000800:A.esp" } // a comment no document reader takes""", "LineNumber: 0 | BytePositionInLine: 30.")]
    public void TextThatIsNoObject_IsNoDocument_SayingWhereTheReaderStopped(string text, string why)
    {
        Assert.EndsWith(why, DocumentTokens.WhyNotADocument(text), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("""{ "FormKey": "000800:Some.esp" }""", true)]
    [InlineData("""{ "FormKey": "000800:\u0053ome.esp" }""", true)]
    [InlineData("""{ "FormKey": "000800_Some.esp" }""", true)]
    [InlineData("""{ "FormKey": "000800:SOME.esp" }""", true)]
    [InlineData("""{ "FormKey": "000800:Other.esp" }""", false)]
    public void ADocument_MayCarryAFormKey_UnlessItsBytesCertainlyDoNotSpellIt(string text, bool expected)
    {
        Assert.Equal(expected, DocumentTokens.MayCarry(Bytes(text), Bytes("000800:Some.esp")));
    }

    [Fact]
    public void APluginNameBeyondAscii_IsMatchedWithoutCase()
    {
        Assert.True(DocumentTokens.MayCarry(Bytes("""{ "FormKey": "000800:ÜNI.ESP" }"""), Bytes("000800:Üni.esp")));
        Assert.False(DocumentTokens.MayCarry(Bytes("""{ "FormKey": "000800:Other.esp" }"""), Bytes("000800:Üni.esp")));
    }
}

public sealed class DocumentSpansTests
{
    private const string Owner = "000700:A.esp";
    private const string Child = "000802:A.esp";
    private const string Gun = "000900:A.esp";

    private static string Spanned(string text, (int Start, int End)? span) => span is var (start, end) ? text[start..end] : "";

    [Fact]
    public void TheRecordsADocumentHolds_AreNamedByTheirCanonicalFormKeys_OutermostFirst()
    {
        const string text = """{ "FormKey": "00070a_A.esp", "Placed": [ { "FormKey": "000802:A.esp" } ], "Race": "Human" }""";

        Assert.Equal(["00070A:A.esp", Child], DocumentSpans.Read(text).RecordFormKeys);
    }

    [Theory]
    [InlineData("")]
    [InlineData("*Mid.esp\r\n*Base.esm\r\n")]
    [InlineData("]}:,")]
    public void TextThatIsNoDocument_HoldsNoRecord(string text)
    {
        Assert.Empty(DocumentSpans.Read(text).RecordFormKeys);
    }

    [Theory]
    [InlineData("at the field path that spells it", "Base", """{ "FormKey": "000700:A.esp", "Placed": [ { "FormKey": "000802:A.esp", "Other": "000900:A.esp", "Base": "000900:A.esp" } ] }""", "\"Base\": ")]
    [InlineData("first in its record where the field path spells something else", "Other", """{ "FormKey": "000700:A.esp", "Placed": [ { "FormKey": "000802:A.esp", "Base": "000900:A.esp", "Other": "Gun" } ] }""", "\"Base\": ")]
    [InlineData("first in its record, past its owner's", null, """{ "FormKey": "000700:A.esp", "Owner": "000900:A.esp", "Placed": [ { "FormKey": "000802:A.esp", "Base": "000900_A.esp" } ] }""", "\"Base\": ")]
    public void AString_IsFoundInItsRecord(string _, string? fieldPath, string text, string before)
    {
        Assert.Equal(text.IndexOf(before, StringComparison.Ordinal) + before.Length, DocumentSpans.Read(text).StringOf(Child, Gun, fieldPath)?.Start);
    }

    [Fact]
    public void AString_IsFoundAnywhere_WhereTheDocumentHoldsNoSuchRecord_AndSpansItsQuotes()
    {
        const string text = """{ "Name": "Épée 🗡", "Ref": "00090a_A.esp" }""";

        Assert.Equal("\"00090a_A.esp\"", Spanned(text, DocumentSpans.Read(text).StringOf("000999:A.esp", "00090A:A.esp", null)));
    }

    [Fact]
    public void AStringNoDocumentSpells_IsNowhere()
    {
        Assert.Null(DocumentSpans.Read($$"""{ "FormKey": "{{Owner}}" }""").StringOf(Owner, Gun, null));
    }
}

public sealed class DocumentTranslatedTextTests
{
    private const string InTwoLanguages =
        """{"Name":{"TargetLanguage":"English","Values":[{"Language":"English","String":"Door"},{"Language":"French","String":"Porte"}]}}""";

    [Theory]
    [InlineData(Language.English, "Door")]
    [InlineData(Language.French, "Porte")]
    [InlineData(Language.German, null)]
    public void ATranslatedStringHoldingManyLanguages_ReadsTheOneTheLanguageShows(Language language, string? text)
    {
        Assert.Equal(text, Document.Parse(InTwoLanguages).TranslatedTextAt(language, "Name"));
    }

    [Theory]
    [InlineData("""{"Name":{"TargetLanguage":"English","Value":"Door"}}""", "Door")]
    [InlineData("""{"Name":{"TargetLanguage":"English","Value":"Door"},"Other":1}""", "Door")]
    [InlineData("""{"Other":1}""", null)]
    [InlineData("""{"Name":"Door"}""", null)]
    public void ATranslatedStringHoldingOneValue_ReadsItInAnyLanguage(string document, string? text)
    {
        Assert.Equal(text, Document.Parse(document).TranslatedTextAt(Language.French, "Name"));
    }
}

public class FirstChangedBelowTests
{
    private const string Essential = "Configuration.Flags.Essential";

    [Theory]
    [InlineData("""["512","Essential"]""", """["512"]""", Essential)]
    [InlineData("""["Essential"]""", """["512"]""", Essential)]
    [InlineData("""["512"]""", """["512","Female"]""", null)]
    [InlineData("""["512","Essential"]""", """["512","Essential","Female"]""", null)]
    [InlineData("""["512"]""", """["513"]""", Essential)]
    public void AFlagsWrite_ChangesATemplatedBit_OnlyWhereTheBitOrANumberTheMemberLacksChanges(string held, string requested, string? changed)
    {
        var record = Document.Parse("{\"Configuration\":{\"Flags\":" + held + "}}");

        Assert.Equal(changed, record.FirstChangedBelow([Essential], requested, "Configuration", "Flags"));
    }
}

public sealed class DocumentMeaningTests
{
    private static string? Difference(string held, string produced) =>
        DocumentMeaning.FirstDifference(Encoding.UTF8.GetBytes(held), Encoding.UTF8.GetBytes(produced), GameRelease.Fallout4, recordType: null);

    [Theory]
    [InlineData("""{"A":1,"B":2}""", """{ "B": 2, "A": 1 }""")]
    [InlineData("""{"A":[1,2]}""", "{\n  \"A\": [ 1, 2 ]\n}")]
    [InlineData("""{"A":2.5}""", """{"A":2.50}""")]
    [InlineData("""{"A":0.1}""", """{"A":0.10000000149011612}""")]
    public void TwoDocumentsOfOneMeaning_HaveNoDifference(string held, string produced)
    {
        Assert.Null(Difference(held, produced));
    }

    [Theory]
    [InlineData("""{"A":9007199254740993}""", """{"A":9007199254740992}""", "A")]
    [InlineData("""{"A":{"B":[1,2]}}""", """{"A":{"B":[2,1]}}""", "A.B[0]")]
    [InlineData("""{"A":1}""", """{"A":1,"B":2}""", "B")]
    [InlineData("""{"A":"1"}""", """{"A":1}""", "A")]
    [InlineData("not json", """{"A":1}""", "the document")]
    public void TwoDocumentsOfAnotherMeaning_NameTheFirstMemberThatDiffers(string held, string produced, string path)
    {
        Assert.Equal(path, Difference(held, produced));
    }

    private static string NpcText()
    {
        static FormKey Of(uint id) => new(ModKey.FromFileName("Fallout4.esm"), id);
        var npc = new Npc(new FormKey(ModKey.FromFileName("Meaning.esp"), 0x800), Fallout4Release.Fallout4)
        {
            EditorID = "Guy",
            Flags = Npc.Flag.Female | Npc.Flag.Essential,
            Keywords = [new FormLink<IKeywordGetter>(Of(0x11)), new FormLink<IKeywordGetter>(Of(0x12))],
            Factions =
            [
                new RankPlacement { Faction = new FormLink<IFactionGetter>(Of(0x13)), Rank = 0 },
                new RankPlacement { Faction = new FormLink<IFactionGetter>(Of(0x14)), Rank = 1 },
            ],
        };
        return RecordTextCodec.SerializeToText(npc, GameRelease.Fallout4);
    }

    private static string WithReversed(string text, string member) =>
        JsonReversal.WithReversed(text, root => root[member].Require().AsArray());

    private static string? NpcDifference(string held, string produced) =>
        DocumentMeaning.FirstDifference(Encoding.UTF8.GetBytes(held), Encoding.UTF8.GetBytes(produced), GameRelease.Fallout4, "npc_");

    [Theory]
    [InlineData("Factions")]
    [InlineData("Flags")]
    public void ARecordsDocumentHoldingAListWhoseOrderTheFormatDecides_InAnotherOrder_HasNoDifference(string member)
    {
        var produced = NpcText();

        Assert.Null(NpcDifference(WithReversed(produced, member), produced));
    }

    [Fact]
    public void ARecordsDocumentHoldingAListTheFormatKeepsInItsOrder_InAnotherOrder_DiffersAtThatList()
    {
        var produced = NpcText();

        Assert.Equal("Keywords[0]", NpcDifference(WithReversed(produced, "Keywords"), produced));
    }

    private static string Edited(string text, Action<JsonObject> edit)
    {
        var root = JsonNode.Parse(text).Require().AsObject();
        edit(root);
        return root.ToJsonString();
    }

    [Fact]
    public void ARecordsDocumentHoldingTheRawFlagsAlone_HasNoDifferenceFromOneSpellingEveryView()
    {
        var npc = new Npc(new FormKey(ModKey.FromFileName("Meaning.esp"), 0x800), Fallout4Release.Fallout4) { MajorRecordFlagsRaw = 0x40420 };
        var produced = RecordTextCodec.SerializeToText(npc, GameRelease.Fallout4);

        Assert.Null(NpcDifference(Edited(produced, root => RecordFlagViews.All.ToList().ForEach(view => root.Remove(view))), produced));
    }

    private static string RecipeText() =>
        RecordTextCodec.SerializeToText(
            new ConstructibleObject(new FormKey(ModKey.FromFileName("Meaning.esp"), 0x800), Fallout4Release.Fallout4)
            {
                Conditions = [new ConditionFloat { CompareOperator = CompareOperator.LessThan, Data = new FunctionConditionData { Function = Condition.Function.GetRandomPercent } }],
            },
            GameRelease.Fallout4);

    private static string? RecipeDifference(string held, string produced) =>
        DocumentMeaning.FirstDifference(Encoding.UTF8.GetBytes(held), Encoding.UTF8.GetBytes(produced), GameRelease.Fallout4, "cobj");

    private static string RecipeWithComparisonValue(string produced, double value) =>
        Edited(produced, root => root["Conditions"].Require()[0].Require()["ComparisonValue"] = value);

    [Fact]
    public void ARecordsDocumentHoldingAMemberAtTheDefaultTheCodecLeavesOut_HasNoDifference()
    {
        var produced = RecipeText();

        Assert.Null(RecipeDifference(RecipeWithComparisonValue(produced, 0.0), produced));
    }

    [Fact]
    public void ARecordsDocumentHoldingAMemberDeclaredOnAnAbstractBase_AtTheDefaultTheCodecLeavesOut_HasNoDifference()
    {
        var produced = NpcText();

        Assert.Null(NpcDifference(Edited(produced, root => root["MajorRecordFlagsRaw"] = 0), produced));
    }

    [Fact]
    public void ARecordsDocumentHoldingAMemberAnotherDocumentLeavesOut_AtAnotherValue_DiffersAtThatMember()
    {
        var produced = RecipeText();

        Assert.Equal("Conditions[0].ComparisonValue", RecipeDifference(RecipeWithComparisonValue(produced, 1.0), produced));
    }
}
