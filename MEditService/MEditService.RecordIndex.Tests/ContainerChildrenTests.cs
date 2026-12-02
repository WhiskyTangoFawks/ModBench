using MEditService.LoadOrder;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Noggog;
using static MEditService.RecordIndex.Tests.TestSupport.SpatialWorldPlugin;

namespace MEditService.RecordIndex.Tests;

public sealed class ContainerChildrenTests : IDisposable
{
    private const string PluginName = "M.esp";
    private const string Quest = "000800:M.esp";
    private const string BranchA = "000801:M.esp";
    private const string TopicB = "000802:M.esp";
    private const string SceneA = "000803:M.esp";
    private const string TopicA = "000804:M.esp";
    private const string ResponseA = "000805:M.esp";
    private const string ResponseB = "000806:M.esp";
    private const string ChildlessQuest = "000807:M.esp";
    private const Fallout4Release Release = Fallout4Release.Fallout4;
    private static readonly PluginAddress Plugin = new(PluginName, PluginOrigin.DataDirectory);

    private readonly ScatteredFixtureData _fixture;
    private readonly OpenedIndex _index;

    public ContainerChildrenTests()
    {
        _fixture = new PluginFixtureBuilder("container-child-query")
            .WithPlugin(PluginName, mod =>
            {
                var topicA = new DialogTopic(FormKey.Factory(TopicA), Release);
                topicA.Responses.Add(new DialogResponses(FormKey.Factory(ResponseA), Release));
                topicA.Responses.Add(new DialogResponses(FormKey.Factory(ResponseB), Release));
                var quest = new Quest(FormKey.Factory(Quest), Release);
                quest.DialogBranches.Add(new DialogBranch(FormKey.Factory(BranchA), Release));
                quest.DialogTopics.Add(new DialogTopic(FormKey.Factory(TopicB), Release));
                quest.DialogTopics.Add(topicA);
                quest.Scenes.Add(new Scene(FormKey.Factory(SceneA), Release));
                mod.Quests.Add(quest);
                mod.Quests.Add(new Quest(FormKey.Factory(ChildlessQuest), Release));
            })
            .BuildScattered();
        _index = Indexes.Reconciled(_fixture);
    }

    public void Dispose()
    {
        _index.Dispose();
        _fixture.Dispose();
    }

    [Fact]
    public void AQuestsChildren_KeepTheIndexsOrder_WhateverTheirTypes()
    {
        var result = _index.Queries.GetContainerChildren(Plugin, Quest).Value();

        Assert.Equal([BranchA, TopicB, SceneA, TopicA], result.Select(r => r.FormKey));
        Assert.Equal(["dlbr", "dial", "scen", "dial"], result.Select(r => r.RecordType));
    }

    [Fact]
    public void AChild_SaysWhetherItHoldsChildrenOfItsOwn_ForADialChildIsItselfAContainerThePluginsTreeExpands()
    {
        var result = _index.Queries.GetContainerChildren(Plugin, Quest).Value();

        Assert.True(result.Single(r => r.FormKey == TopicA).HasContainerChildren);
        Assert.False(result.Single(r => r.FormKey == TopicB).HasContainerChildren);
    }

    [Fact]
    public void AChild_SaysWhetherItIsAContainer_AnEmptyTopicIncluded()
    {
        var result = _index.Queries.GetContainerChildren(Plugin, Quest).Value();

        Assert.True(result.Single(r => r.FormKey == TopicB).IsContainer);
        Assert.False(result.Single(r => r.FormKey == BranchA).IsContainer);
    }

    [Fact]
    public void ADialogTopicsChildren_AreItsResponses_TaggedInfo()
    {
        var result = _index.Queries.GetContainerChildren(Plugin, TopicA).Value();

        Assert.Equal([ResponseA, ResponseB], result.Select(r => r.FormKey));
        Assert.All(result, r => Assert.Equal("info", r.RecordType));
    }

    [Fact]
    public void ARecordHoldingNoChildren_HasNone()
    {
        Assert.Empty(_index.Queries.GetContainerChildren(Plugin, ChildlessQuest).Value());
    }

    [Fact]
    public void TheChildrenOfAContainer_AreThoseOfTheGivenOrigin()
    {
        var modB = new PluginAddress(PluginName, "ModB");
        using var fixture = new PluginFixtureBuilder("container-child-origin")
            .WithPlugin(PluginName, mod =>
            {
                var quest = new Quest(FormKey.Factory(Quest), Release);
                quest.DialogTopics.Add(new DialogTopic(FormKey.Factory(TopicA), Release) { EditorID = "FromTheDataOrigin" });
                mod.Quests.Add(quest);
            })
            .WithPlugin(PluginName, mod =>
            {
                var quest = new Quest(FormKey.Factory(Quest), Release);
                quest.DialogTopics.Add(new DialogTopic(FormKey.Factory(TopicB), Release) { EditorID = "FromModB" });
                mod.Quests.Add(quest);
            }, origin: modB.Origin)
            .BuildScattered();
        using var index = Indexes.Reconciled(fixture);

        var result = index.Queries.GetContainerChildren(modB, Quest).Value();

        Assert.Equal(["FromModB"], result.Select(r => r.EditorId));
        Assert.Empty(index.Queries.GetContainerChildren(Plugin, Quest).Value());
    }

    [Fact]
    public void ADeletedPlugin_LeavesNoContainerChildren()
    {
        File.Delete(_fixture.Plugins.Single().Path);
        _index.NextCheck();

        Assert.Empty(_index.Queries.GetContainerChildren(Plugin, Quest).Value());
        Assert.Empty(_index.Queries.GetContainerChildren(Plugin, TopicA).Value());
    }
}

public sealed class RefusedQuestChildrenTests : DiagnosedContainers
{
    [Fact]
    public void AQuestTheCodecRefuses_StillHoldsItsDialogTopic_WhichIsNotListedAtThePluginRoot()
    {
        using var index = Indexed(cellDiagnosis: null);

        Assert.Equal([Topic], index.Queries.GetContainerChildren(Key, Quest).Value().Select(c => c.FormKey));
        Assert.DoesNotContain(index.Queries.GetPluginRecordTypes(Key).Value(), group => group.Type == "dial");
    }
}

[Collection(OneOfEveryKindCollection.Name)]
public sealed class ContainerChildNamesTests(OneOfEveryKindPlugins.TwoPlugins shared) : OneOfEveryKindPlugins(shared)
{
    [Fact]
    public void AContainersChildren_CarryTheirName()
    {
        var quest = _queries.GetRecords(["qust"], OneOfEveryKind, search: null, limit: 10, offset: 0).Value().Items.Single();

        var children = _queries.GetContainerChildren(OneOfEveryKind, quest.FormKey).Value();

        Assert.Equal("Greeting", Assert.Single(children).FullName);
    }
}

public sealed class UnreadableResponseTests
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
