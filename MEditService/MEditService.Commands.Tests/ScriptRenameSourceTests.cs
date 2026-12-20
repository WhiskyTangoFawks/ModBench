using MEditService.Commands.Tests.TestSupport;
using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Microsoft.Extensions.DependencyInjection;

namespace MEditService.Commands.Tests;

public sealed class ScriptRenameSourceChangesHandlerTests : IDisposable
{
    private const string Quest = "000801:Mod.esp";
    private const string Alias = "000802:Mod.esp";
    private const string ScriptPath = "VirtualMachineAdapter.Scripts[0].Name";
    private static readonly PluginAddress Mod = new("Mod.esp", "Mod");
    private readonly ScratchDirectory _root = new("medit-script-rename-");
    private readonly UnsavedDocuments _unsaved = new();
    private readonly HandedWrites _index = HandedWrites.Create();

    public void Dispose() => _root.Dispose();

    private static string Scripted(string formKey, string name) =>
        $$"""{ "FormKey": "{{formKey}}", "VirtualMachineAdapter": { "Scripts": [ { "Name": "{{name}}" } ] } }""";

    private string Saved(string text)
    {
        var file = Path.Combine(_root, "Quest.json");
        File.WriteAllText(file, text);
        return file;
    }

    private static CopyNamingAtMembers Naming(string formKey, PluginAddress plugin, string fieldPath = ScriptPath, bool inPluginSource = true) =>
        new(formKey, plugin, inPluginSource, [fieldPath], "QUST", null);

    private CopyNamingAtMembers InFile(string formKey, string file, string fieldPath = ScriptPath)
    {
        _index.CopyDocuments[new(Mod, formKey)] = new CopyDocument(CopyDocumentKind.OwnFile, file);
        return Naming(formKey, Mod, fieldPath);
    }

    private void Referenced(IReadOnlyList<CopyNamingAtMembers> copies, IReadOnlyList<string>? unread = null) =>
        _index.ScriptReferences["Ns:Quest"] = new MemberReferences(copies, unread ?? []);

    private Answer<ScriptRenameSourceChanges, IndexRefused> Renamed() =>
        TestEditService.Over(new LoadOrderHolder(), unsaved: _unsaved, index: _index.Queries).GetRequiredService<ScriptRenameSourceChangesHandler>()
            .Changes("Ns:Quest", "Ns:Renamed", CancellationToken.None);

    private ScriptRenameSourceChanges Changes()
    {
        Assert.True(Renamed().Holds(out var changes, out var refused), refused?.Message);
        return changes;
    }

    [Fact]
    public void EachRecordAFileHoldsThatAttachesIt_NamesItAnew_InOneDocumentOfTheFile()
    {
        var text = $"[ {Scripted(Quest, "ns:quest")}, {Scripted(Alias, "Ns:Quest")} ]";
        var file = Saved(text);

        Referenced([InFile(Quest, file), InFile(Alias, file)]);

        var changes = Changes();

        Assert.Equal(
            [new DocumentChange(file, text.Replace("ns:quest", "Ns:Renamed", StringComparison.Ordinal).Replace("Ns:Quest", "Ns:Renamed", StringComparison.Ordinal))],
            changes.Documents);
        Assert.Equal([Mod], changes.Plugins);
        Assert.Empty(changes.LeftBehind);
    }

    [Fact]
    public void AnUnsavedDocument_IsReadInPlaceOfItsFile()
    {
        var file = Saved(Scripted(Quest, "Ns:Quest"));
        var unsaved = $"[ {Scripted(Quest, "Ns:Quest")} ]";
        _unsaved.Typed(new DocumentChange(file, unsaved));
        Referenced([InFile(Quest, file)]);

        Assert.Equal([new DocumentChange(file, unsaved.Replace("Ns:Quest", "Ns:Renamed", StringComparison.Ordinal))], Changes().Documents);
    }

    [Fact]
    public void ACopyThatCannotFollow_IsLeftBehind_SayingWhy_AndNoFileChanges()
    {
        var file = Saved(Scripted(Quest, "Ns:Quest"));
        PluginAddress rendered = new("Mod.esp", "Rendered"), stopped = new("Mod.esp", "Stopped");
        _index.CopyDocuments[new(rendered, Quest)] = new CopyDocument(CopyDocumentKind.Rendered, "Quest.json");
        _index.CopyDocuments[new(stopped, Quest)] = new IndexRefused(IndexRefusal.SourceStopped, "Mod.esp's plugin source stopped reading.");
        Referenced(
            [
                Naming(Quest, new("Other.esp", "Other"), inPluginSource: false),
                Naming(Quest, new("Mod.esp", "Gone")),
                Naming(Quest, rendered),
                Naming(Quest, stopped),
                InFile(Quest, file, "VirtualMachineAdapter.Scripts[1].Name"),
            ],
            [$"{Alias} in Mod.esp (Mod): mEdit has no schema for its record type xxxx"]);

        var changes = Changes();

        Assert.Empty(changes.Documents);
        Assert.Equal(
            [
                $"{Quest} in Other.esp (Other)",
                $"{Alias} in Mod.esp (Mod): mEdit has no schema for its record type xxxx",
                $"Mod.esp (Gone) holds no {Quest}.",
                $"{Quest} in Mod.esp (Rendered): its plugin source holds no file of it",
                "Mod.esp's plugin source stopped reading.",
                $"{Quest} in Mod.esp (Mod): its plugin source does not name Ns:Quest at VirtualMachineAdapter.Scripts[1].Name",
            ],
            changes.LeftBehind);
    }

    [Fact]
    public void ACopyWhoseFileCannotBeRead_IsLeftBehind_SayingWhy_AndTheRestFollow()
    {
        var file = Saved(Scripted(Quest, "Ns:Quest"));

        Referenced([InFile(Alias, "bad\0path"), InFile(Quest, file)]);

        var changes = Changes();

        Assert.Equal([new DocumentChange(file, Scripted(Quest, "Ns:Renamed"))], changes.Documents);
        Assert.Equal([$"{Alias} in Mod.esp (Mod): Null character in path. (Parameter 'path')"], changes.LeftBehind);
    }

    [Fact]
    public void AScriptTheRecordIndexCannotRead_AnswersWhy()
    {
        var notReady = new IndexRefused(IndexRefusal.IndexNotReady, "The record index is not ready.");
        _index.ScriptReferences["Ns:Quest"] = notReady;

        Assert.False(Renamed().Holds(out _, out var refused));
        Assert.Equal(notReady, refused);
    }
}
