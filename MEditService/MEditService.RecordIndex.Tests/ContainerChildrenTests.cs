using Mutagen.Bethesda;
using Noggog;

namespace MEditService.RecordIndex.Tests;

public sealed partial class DiagnosedContainerTests
{
    [Fact]
    public void AQuestTheCodecRefuses_StillHoldsItsDialogTopic_WhichIsNotListedAtThePluginRoot()
    {
        using var index = Indexed(cellDiagnosis: null);

        Assert.Equal([Topic], index.Queries.GetContainerChildren(Key, Quest).Value().Select(c => c.FormKey));
        Assert.DoesNotContain(index.Queries.GetPluginRecordTypes(Key).Value(), group => group.Type == "dial");
    }
}

public sealed partial class SpatialParseFailurePrefixTests
{
    [Fact]
    public void AnUnreadableResponse_MarksItsTopic_AndTheQuestAboveIt()
    {
        using var world = new SpatialWorld();
        world.MarkUnreadable(world.ResponseFormKey);

        Assert.True(Assert.Single(world.Index.Queries.GetContainerChildren(SpatialWorld.Plugin, world.QuestFormKey).Value()).HasParseFailure);
        Assert.True(world.Row("qust").HasParseFailure);
    }
}
