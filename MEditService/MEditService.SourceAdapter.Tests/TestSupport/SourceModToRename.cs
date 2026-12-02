using System.Text;
using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.TestSupport;
using Mutagen.Bethesda;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class SourceModToRename : IDisposable
{
    protected const string LastWritten = "OLD-BINARY";
    protected static readonly PluginAddress Old = new("Old.esp", TestMod.Name);
    protected static readonly PluginAddress Other = new("Other.esp", TestMod.Name);
    private protected readonly ScratchDirectory _modFolder = new("medit-rename-source-");

    protected static readonly (string Path, string Text)[] OldTree =
    [
        ("RecordData.json", """
            {
              "ModKey": "Old.esp",
              "ModHeader": {
                "MasterReferences": [ { "Master": "DLC.esm" } ]
              }
            }
            """),
        ("Npcs/SelfNpc - 000801_Old.esp.json", """
            {
              "FormKey": "000801:Old.esp",
              "EditorID": "SelfNpc",
              "Name": "Old.esp",
              "ShortName": "see 000802:Old.esp",
              "Race": "000802:Old.esp"
            }
            """),
        ("Npcs/MasterNpc - 000800_DLC.esm.json", """
            {
              "FormKey": "000800:DLC.esm",
              "Race": "000802:Old.esp"
            }
            """),
        ("Npcs/000803_BEEF01_Old.esp.json", """
            {
              "FormKey": "000803:BEEF01_Old.esp"
            }
            """),
        ("spriggit-meta.json", """
            {
              "PackageName": "Spriggit.Json.Fallout4",
              "Version": "1.0.0",
              "Release": "Fallout4",
              "ModKey": "Old.esp"
            }
            """),
        ("Cells/0/0/GroupRecordData.json", "{}"),
        ("Cells/0/0/EmbedCell - 000804_Old.esp/RecordData.json", """
            {
              "FormKey": "000804:Old.esp",
              "Temporary": [
                { "MutagenObjectType": "PlacedObject", "FormKey": "000805:Old.esp", "Base": "000800:DLC.esm" }
              ]
            }
            """),
    ];

    private static readonly (string Path, string Text)[] OtherTree =
    [
        ("RecordData.json", """{ "ModKey": "Other.esp" }"""),
        ("Npcs/OtherNpc - 000801_Other.esp.json", """
            {
              "FormKey": "000801:Other.esp",
              "Name": "Old.esp",
              "Race": "000802:Old.esp"
            }
            """),
    ];

    protected SourceModToRename() =>
        TestAdapters.Source().Init(
            _modFolder,
            [
                (Files(OldTree), PluginBaselines.Decompiled(Old.Name, LastWritten)),
                (Files(OtherTree), PluginBaselines.Decompiled(Other.Name, null)),
            ]);

    public virtual void Dispose() => _modFolder.Dispose();

    protected bool Rename(string newName, IReadOnlyList<DocumentChange>? unsaved = null)
    {
        var session = Session([.. unsaved ?? []]);
        if (session.Repository.ChangesToRenameSource(Old, newName).Value() is not { } changes) return false;
        Assert.Null(session.Atomically(() => session.Apply(SourceAnswer.Of(changes))));
        EditSaving.Save(
            session.Changes.Moves.Select(move => (move.From, move.To)), session.Changes.Deletions,
            session.Changes.Documents.Select(document => (document.Path, document.Text)));
        return true;
    }

    protected ISourceRepository Repository => TestAdapters.OpenSourceMod(_modFolder, GameRelease.Fallout4);

    protected IWriteSession Session(params DocumentChange[] held) => TestAdapters.Source().WriteSessionOver(TestMod.In(_modFolder), GameRelease.Fallout4, held);

    private static List<TreeFile> Files(IEnumerable<(string Path, string Text)> tree) =>
        [.. tree.Select(file => new TreeFile(file.Path, Encoding.UTF8.GetBytes(file.Text)))];
}
