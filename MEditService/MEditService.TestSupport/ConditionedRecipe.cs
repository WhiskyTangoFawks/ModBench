using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;

namespace MEditService.TestSupport;

/// <summary>A recipe whose one condition holds its comparison value at the default the codec leaves out.</summary>
public static class ConditionedRecipe
{
    public static ConstructibleObject Of(FormKey formKey) => new(formKey, Fallout4Release.Fallout4)
    {
        Conditions = [new ConditionFloat { CompareOperator = CompareOperator.LessThan, Data = new FunctionConditionData { Function = Condition.Function.GetRandomPercent } }],
    };
}
