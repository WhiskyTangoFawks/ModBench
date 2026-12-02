using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Strings;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class LocalizedDoorPlugin
{
    private protected static PluginFixtureData LocalizedDoor(
        string name, out FormKey doorFormKey, Func<PluginFixtureBuilder, PluginFixtureBuilder>? withTheRest = null)
    {
        FormKey door = default;
        var builder = new PluginFixtureBuilder(name)
            .WithPlugin("Fixture.esp", mod =>
            {
                var added = mod.Doors.AddNew("MainDoor");
                added.Name = new TranslatedString(Language.English, "The Big Door");
                mod.UsingLocalization = true;
                door = added.FormKey;
            });
        var data = (withTheRest?.Invoke(builder) ?? builder).Build();
        doorFormKey = door;
        return data;
    }

    private protected static LoadOrderSnapshot SnapshotOf(
        PluginFixtureData data, IReadOnlyList<LoadOrderEntry> plugins, string[] gameReads, string? instanceRoot = null,
        Language language = Language.English) =>
        new(data.DataFolder, instanceRoot, GameRelease.Fallout4, SnapshotPlugins.Of(plugins), SnapshotPlugins.Active(plugins),
            SnapshotPlugins.LoadedWithNoLine(plugins), [], [], [.. gameReads.Select(HandedStrings.Stamped)], [], language);
}
