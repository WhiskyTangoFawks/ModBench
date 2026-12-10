using System.Text.Json.Nodes;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;

namespace MEditService.Commands.Tests.TestSupport;

/// <summary>A record's document as a patcher writes it by hand: the record's meaning, spelled otherwise than the
/// codec spells it. Meaning reads back what the document says, from the record or from the plugin written.</summary>
public sealed record HandSpelledDocument(IMajorRecordGetter Record, string RecordType, string Text, Func<IMajorRecordGetter, object> Meaning)
{
    public static readonly TheoryData<string> Cases = ["its flags as the raw value alone", "a condition's comparison value at its default"];

    public static HandSpelledDocument Of(string spelling, FormKey formKey) => spelling switch
    {
        "its flags as the raw value alone" => FlagsAsTheRawValueAlone(formKey),
        "a condition's comparison value at its default" => ComparisonValueAtItsDefault(formKey),
        _ => throw new ArgumentOutOfRangeException(nameof(spelling), spelling, null),
    };

    private static HandSpelledDocument FlagsAsTheRawValueAlone(FormKey formKey)
    {
        var npc = new Npc(formKey, Fallout4Release.Fallout4) { EditorID = "HandFlagged", MajorRecordFlagsRaw = 0x80 };
        return new(npc, "npc_", Edited(npc, root =>
        {
            foreach (var view in new[] { "Fallout4MajorRecordFlags", "MajorFlags" }) Assert.True(root.Remove(view), view);
        }), record => record.MajorRecordFlagsRaw);
    }

    private static HandSpelledDocument ComparisonValueAtItsDefault(FormKey formKey)
    {
        var recipe = new ConstructibleObject(formKey, Fallout4Release.Fallout4)
        {
            EditorID = "HandRecipe",
            Conditions = [new ConditionFloat { CompareOperator = CompareOperator.LessThan, Data = new FunctionConditionData { Function = Condition.Function.GetRandomPercent } }],
        };
        return new(recipe, "cobj", Edited(recipe, root => root["Conditions"].Require()[0].Require()["ComparisonValue"] = 0.0), record =>
        {
            var condition = (IConditionFloatGetter)((IConstructibleObjectGetter)record).Conditions.Require().Single();
            return (condition.CompareOperator, condition.ComparisonValue);
        });
    }

    private static string Edited(IMajorRecordGetter record, Action<JsonObject> edit)
    {
        var root = JsonNode.Parse(RecordTextCodec.SerializeToText(record, GameRelease.Fallout4)).Require().AsObject();
        edit(root);
        return root.ToJsonString();
    }
}
