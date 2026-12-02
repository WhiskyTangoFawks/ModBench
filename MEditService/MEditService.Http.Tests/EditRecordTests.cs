using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MEditService.Http.Tests.TestSupport;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.Http.Tests;

public sealed class ClearFieldApiTests : HostedTests
{
    private const string Origin = "ClearableMod";
    private const string Plugin = "Clearable.esp";

    [Fact]
    public async Task ASetOfJsonNull_ClearsTheMember()
    {
        var fx = Owned(new PluginFixtureBuilder("api-clear-field")
            .WithPlugin(Plugin, mod => mod.Npcs.AddNew("ApiNpc"), origin: Origin)
            .BuildScattered());
        (await Client.PutLoadOrder(fx, Origin)).EnsureSuccessStatusCode();
        (await Client.VersionInGit(Origin)).EnsureSuccessStatusCode();
        await Client.NextCheck(fx, Origin);
        await Client.PluginReportsCompiledPlugin(Plugin);
        var created = await Client.CreateRecord(Plugin, Origin, "npc_");
        created.EnsureSuccessStatusCode();
        var formKey = JsonStrings.Of((await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("formKey"));
        await Client.NextCheck(fx, Origin);
        await Waits.ReachedAsync(
            async () => (await Client.GetAsync(new Uri($"/records/{Uri.EscapeDataString(formKey)}/compare", UriKind.Relative))).IsSuccessStatusCode,
            "the created record reached the record index");

        var url = new Uri($"/records/{Uri.EscapeDataString(formKey)}/compare", UriKind.Relative);
        async Task<bool> HoldsHeight() => (await Client.GetStringAsync(url)).Contains("0.75", StringComparison.Ordinal);

        (await Client.Edit(formKey, Plugin, Origin, "HeightMax", 0.75)).EnsureSuccessStatusCode();
        await Client.NextCheck(fx, Origin);
        await Waits.ReachedAsync(HoldsHeight, "the set reached the record index");

        var cleared = await Client.Edit(formKey, Plugin, Origin, "HeightMax", JsonDocument.Parse("null").RootElement);
        Assert.True(cleared.IsSuccessStatusCode, await cleared.Content.ReadAsStringAsync());
        await Client.NextCheck(fx, Origin);

        await Waits.ReachedAsync(async () => !await HoldsHeight(), "the clear reached the record index");
    }
}

public sealed class EditRecordChangesApiTests : HostedTests
{
    private const string Plugin = "Editable.esp";
    private const string Origin = "EditableMod";

    private async Task<string> TheNpcLoaded(bool compiledPlugin)
    {
        var fx = Owned(new PluginFixtureBuilder("api-edit-changes")
            .WithPlugin(Plugin, mod => mod.Npcs.AddNew("EditableNpc"), origin: Origin)
            .BuildScattered());
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        if (compiledPlugin)
        {
            (await Client.VersionInGit(Origin)).EnsureSuccessStatusCode();
            await Client.NextCheck(fx);
            await Client.PluginReportsCompiledPlugin(Plugin);
        }
        return await Client.FirstFormKey(Plugin, Origin);
    }

    [Theory]
    [InlineData(true, "no_such_field", 1, HttpStatusCode.NotFound, "FieldNotFound")]
    [InlineData(false, "HeightMax", 0.75, HttpStatusCode.Conflict, "PluginNotCompiledPlugin")]
    [InlineData(true, "FormKey", "not a FormKey", HttpStatusCode.UnprocessableEntity, "CodecRejected")]
    public async Task ARefusedEdit_AnswersItsRefusalsStatus_NamingTheRefusal(
        bool compiledPlugin, string member, object value, HttpStatusCode status, string refusal)
    {
        var formKey = await TheNpcLoaded(compiledPlugin);

        var response = await Client.EditChanges(formKey, Plugin, Origin, member, value);

        Assert.Equal(refusal, (await response.AssertIsProblem(status)).GetProperty("refusal").GetString());
    }
}

public sealed class SharedFilenameEditApiTests : HostedTests
{
    private const string PluginName = "Shared.esp";
    private const string WinningOrigin = "WinningMod";
    private const string OverriddenOrigin = "OverriddenMod";

    [Fact]
    public async Task AnEditAimedAtTheOverriddenCopyOfASharedFilename_LandsInThatOriginsTree()
    {
        using var fx = new PluginFixtureBuilder("api-overridden-plugin")
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("OverriddenNpc"), origin: OverriddenOrigin)
            .WithPlugin(PluginName, mod => mod.Npcs.AddNew("WinningNpc"), origin: WinningOrigin)
            .BuildScattered();
        (await Client.PutLoadOrder(fx)).EnsureSuccessStatusCode();
        (await Client.VersionInGit([WinningOrigin, OverriddenOrigin])).EnsureSuccessStatusCode();
        var formKey = $"000800:{PluginName}";

        var response = await Client.EditChanges(formKey, PluginName, OverriddenOrigin, "HeightMax", 0.75);

        response.EnsureSuccessStatusCode();
        var document = (await response.Body()).GetProperty("documents").EnumerateArray().Single();
        var path = document.GetProperty("path").GetString().Require();
        Assert.StartsWith(OtherTool.ModFolderOf(fx, OverriddenOrigin) + Path.DirectorySeparatorChar, path, StringComparison.Ordinal);
    }
}
