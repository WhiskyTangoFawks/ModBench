using MEditService.Codec.Schema;
using MEditService.Codec.Serialization;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;
using Mutagen.Bethesda.Plugins;
using Mutagen.Bethesda.Plugins.Records;
using static MEditService.Codec.Tests.TestSupport.SkyrimPerkConditions;

namespace MEditService.Codec.Tests;

public class FormReferenceCollectorTests
{
    private static ColumnSpec Column(FieldMetadata field) => new(field, field.Name);

    private static FieldMetadata Link(string name) => new(name, "formKey", false, [], []);

    private static ColumnSpec StructsOf(string name, params FieldMetadata[] members) =>
        Column(new FieldMetadata(name, "array", true, [], [], ElementType: new FieldMetadata("", "struct", false, [], [], Fields: members)));

    private static readonly Dictionary<string, ColumnSpec> Columns = new(StringComparer.Ordinal)
    {
        ["a link"] = Column(Link("Race")),
        ["a list of links"] = Column(new FieldMetadata("Keywords", "array", true, [], [], ElementType: Link("Keywords"))),
        ["a list of structs holding a link"] = StructsOf("Factions", Link("Faction")),
        ["a list of structs holding two links"] = StructsOf("links", Link("LinkFrom"), Link("LinkTo")),
        ["a list of structs holding a struct holding a link"] = StructsOf("links", new FieldMetadata("inner", "struct", false, [], [], Fields: [Link("Target")])),
        ["a string"] = Column(new FieldMetadata("Name", "string", false, [], [])),
        ["a list of elements the schema could not shape"] = Column(new FieldMetadata("items", "array", true, [], [], ElementType: null)),
    };

    private static string Collected(string column, string member)
    {
        var spec = Columns[column];
        var root = Document.Parse($"{{\"{spec.PropertyName}\": {member}}}");
        return string.Join("; ", FormReferences.Collect(root, [spec]).Select(r => $"{r.FieldPath} = {r.TargetFormKey}"));
    }

    [Theory]
    [InlineData("a link", "\"000001:Fallout4.esm\"", "Race = 000001:Fallout4.esm")]
    [InlineData("a list of links", """["000001:Fallout4.esm","000002:Plugin.esp"]""", "Keywords[0] = 000001:Fallout4.esm; Keywords[1] = 000002:Plugin.esp")]
    [InlineData("a list of links", """[null,"Null","000003:Plugin.esp"]""", "Keywords[2] = 000003:Plugin.esp")]
    [InlineData("a list of links", """[1, "000001:Fallout4.esm", true]""", "Keywords[1] = 000001:Fallout4.esm")]
    [InlineData("a list of structs holding a link", """[{"Faction":"000010:Plugin.esp","Rank":1}]""", "Factions[0].Faction = 000010:Plugin.esp")]
    [InlineData("a list of structs holding a link", """[null, {"Faction":"000010:Plugin.esp"}]""", "Factions[1].Faction = 000010:Plugin.esp")]
    [InlineData("a list of structs holding a link", """["not-an-object", {"Faction":"000010:Plugin.esp"}]""", "Factions[1].Faction = 000010:Plugin.esp")]
    [InlineData(
        "a list of structs holding two links",
        """[{"LinkFrom":"000001:A.esp","LinkTo":"000002:A.esp"},{"LinkFrom":"000003:A.esp","LinkTo":"000004:A.esp"}]""",
        "links[0].LinkFrom = 000001:A.esp; links[0].LinkTo = 000002:A.esp; links[1].LinkFrom = 000003:A.esp; links[1].LinkTo = 000004:A.esp")]
    [InlineData("a list of structs holding a struct holding a link", """[{"inner":{"Target":"000001:Plugin.esp"}}]""", "links[0].inner.Target = 000001:Plugin.esp")]
    public void EveryLinkAColumnHolds_IsCollectedAtItsPath_AndNothingElseIs(string column, string member, string collected)
    {
        Assert.Equal(collected, Collected(column, member));
    }

    [Theory]
    [InlineData("a link", "null")]
    [InlineData("a link", "\"Null\"")]
    [InlineData("a link", "\"None\"")]
    [InlineData("a link", "\"none\"")]
    [InlineData("a list of structs holding a link", """[{"Faction":"None"}]""")]
    [InlineData("a list of structs holding a link", """[{"Faction":"Null"}]""")]
    [InlineData("a list of structs holding a link", """[{"Rank":1}]""")]
    [InlineData("a string", "\"some value\"")]
    [InlineData("a list of elements the schema could not shape", """["000001:Fallout4.esm"]""")]
    public void AColumnHoldingNoLink_YieldsNoReference(string column, string member)
    {
        Assert.Empty(Collected(column, member));
    }

    [Fact]
    public void ARecordWithANestedStruct_AListOfLinks_AndAUnionField_YieldsEachTargetOnce_TheLeafNamedByTheDocumentsOwnDiscriminatorDecidingTheShape()
    {
        var nested = Column(new FieldMetadata("Ownership", "struct", false, [], [],
            Fields: [new FieldMetadata("Owner", "struct", false, [], [],
                Fields: [new FieldMetadata("Faction", "formKey", false, [], [])])]));
        var list = Column(new FieldMetadata("Keywords", "array", true, [], [],
            ElementType: new FieldMetadata("Keywords", "formKey", false, [], [])));
        var union = Column(new FieldMetadata("Value", "struct", false, [], [], Variants: new Dictionary<string, FieldMetadata>
        {
            ["ObjectValue"] = new FieldMetadata("Value", "struct", false, [], [],
                Fields: [new FieldMetadata("Object", "formKey", false, [], [])]),
            ["StringValue"] = new FieldMetadata("Value", "struct", false, [], [],
                Fields: [new FieldMetadata("Text", "string", false, [], [])]),
        }));

        var document = Document.Parse($$"""
            {
              "{{LoquiUnions.UnionTypeDiscriminator}}": "ObjectValue",
              "Ownership": { "Owner": { "Faction": "000001:A.esp" } },
              "Keywords": ["000002:A.esp", "000003:A.esp"],
              "Value": { "Object": "000004:A.esp" }
            }
            """);

        var refs = FormReferences.Collect(document, [nested, list, union]);

        Assert.Equal(
            [("Ownership.Owner.Faction", "000001:A.esp"),
             ("Keywords[0]", "000002:A.esp"),
             ("Keywords[1]", "000003:A.esp"),
             ("Value.Object", "000004:A.esp")],
            refs.Select(r => (r.FieldPath, r.TargetFormKey)));
    }
}

public class FormReferencesOfRecordsTests
{
    private static readonly FormKey First = FormKey.Factory("000901:Target.esp");
    private static readonly FormKey Second = FormKey.Factory("000902:Target.esp");

    private const string ScriptsProperties = "VirtualMachineAdapter.Scripts[0].Properties[0]";
    private const string StructMember = ScriptsProperties + ".Members[0].Properties[0]";

    private static Fallout4Mod NewMod() => new(ModKey.FromFileName("Vmad.esp"), Fallout4Release.Fallout4);

    private static ScriptEntry ScriptWithObjectProperty(FormKey target)
    {
        var script = new ScriptEntry { Name = "Script", Flags = ScriptEntry.Flag.Local };
        var prop = new ScriptObjectProperty { Name = "TargetRef", Alias = -1 };
        prop.Object.SetTo(target);
        script.Properties.Add(prop);
        return script;
    }

    private static ScriptObjectProperty ObjectProperty(FormKey target)
    {
        var prop = new ScriptObjectProperty { Name = "Ref", Alias = -1 };
        prop.Object.SetTo(target);
        return prop;
    }

    private static Npc NpcWith(Fallout4Mod mod, ScriptProperty property)
    {
        var script = new ScriptEntry { Name = "Script", Flags = ScriptEntry.Flag.Local };
        script.Properties.Add(property);
        var npc = mod.Npcs.AddNew("Holder");
        npc.VirtualMachineAdapter = new VirtualMachineAdapter();
        npc.VirtualMachineAdapter.Scripts.Add(script);
        return npc;
    }

    private static ScriptStructProperty StructHolding(ScriptProperty member)
    {
        var wrapper = new ScriptEntry();
        wrapper.Properties.Add(member);
        var structProperty = new ScriptStructProperty { Name = "Config" };
        structProperty.Members.Add(wrapper);
        return structProperty;
    }

    private static readonly Dictionary<string, Func<Fallout4Mod, IMajorRecordGetter>> Records = new()
    {
        ["ArrayOfLinks"] = mod =>
        {
            var npc = mod.Npcs.AddNew("Holder");
            npc.Keywords = [new FormLink<IKeywordGetter>(First), new FormLink<IKeywordGetter>(Second)];
            return npc;
        },
        ["ArrayOfStructsWithALink"] = mod =>
        {
            var npc = mod.Npcs.AddNew("Holder");
            npc.Factions.Add(new RankPlacement { Faction = new FormLink<IFactionGetter>(First) });
            npc.Factions.Add(new RankPlacement { Faction = new FormLink<IFactionGetter>(Second) });
            return npc;
        },
        ["StructWithObjectMember"] = mod => NpcWith(mod, StructHolding(ObjectProperty(First))),
        ["StructNestedInsideAStruct"] = mod => NpcWith(mod, StructHolding(StructHolding(ObjectProperty(First)))),
        ["StructWithObjectListMember"] = mod =>
        {
            var objects = new ScriptObjectListProperty { Name = "Refs" };
            objects.Objects.Add(ObjectProperty(First));
            objects.Objects.Add(ObjectProperty(Second));
            return NpcWith(mod, StructHolding(objects));
        },
        ["StructListProperty"] = mod =>
        {
            var parts = new ScriptStructListProperty { Name = "Parts" };
            foreach (var target in new[] { First, Second })
            {
                var instance = new ScriptEntryStructs();
                instance.Members.Add(ObjectProperty(target));
                parts.Structs.Add(instance);
            }
            return NpcWith(mod, parts);
        },
        ["QuestAliasScript"] = mod =>
        {
            var alias = new QuestFragmentAlias();
            alias.Scripts.Add(ScriptWithObjectProperty(First));
            var quest = mod.Quests.AddNew("Holder");
            quest.VirtualMachineAdapter = new QuestAdapter();
            quest.VirtualMachineAdapter.Aliases.Add(alias);
            return quest;
        },
        ["QuestAliasOwnProperty"] = mod =>
        {
            var alias = new QuestFragmentAlias();
            alias.Property.Object.SetTo(First);
            alias.Property.Alias = -1;
            var quest = mod.Quests.AddNew("Holder");
            quest.VirtualMachineAdapter = new QuestAdapter();
            quest.VirtualMachineAdapter.Aliases.Add(alias);
            return quest;
        },
        ["QuestAliasScriptWithNestedStructAndStructList"] = mod =>
        {
            var script = new ScriptEntry { Name = "AliasScript", Flags = ScriptEntry.Flag.Local };
            script.Properties.Add(StructHolding(ObjectProperty(First)));
            var parts = new ScriptStructListProperty { Name = "Parts" };
            var instance = new ScriptEntryStructs();
            instance.Members.Add(ObjectProperty(Second));
            parts.Structs.Add(instance);
            script.Properties.Add(parts);
            var alias = new QuestFragmentAlias();
            alias.Scripts.Add(script);
            var quest = mod.Quests.AddNew("Holder");
            quest.VirtualMachineAdapter = new QuestAdapter();
            quest.VirtualMachineAdapter.Aliases.Add(alias);
            return quest;
        },
        ["QuestFragmentScript"] = mod =>
        {
            var quest = mod.Quests.AddNew("Holder");
            quest.VirtualMachineAdapter = new QuestAdapter { Script = ScriptWithObjectProperty(First) };
            return quest;
        },
        ["PackageFragmentScript"] = mod =>
        {
            var package = mod.Packages.AddNew("Holder");
            package.VirtualMachineAdapter = new PackageAdapter
            {
                ScriptFragments = new PackageScriptFragments { Script = ScriptWithObjectProperty(First) },
            };
            return package;
        },
        ["SceneFragmentScript"] = mod =>
        {
            var scene = new Scene(mod) { EditorID = "Holder" };
            scene.VirtualMachineAdapter = new SceneAdapter
            {
                ScriptFragments = new SceneScriptFragments { Script = ScriptWithObjectProperty(First) },
            };
            return scene;
        },
        ["DialogInfoFragmentScript"] = mod =>
        {
            var response = new DialogResponses(mod) { EditorID = "Holder" };
            response.VirtualMachineAdapter = new DialogResponsesAdapter
            {
                ScriptFragments = new ScriptFragments { Script = ScriptWithObjectProperty(First) },
            };
            return response;
        },
    };

    [Theory]
    [InlineData("ArrayOfLinks", "npc_", new[] { "Keywords[0]", "Keywords[1]" })]
    [InlineData("ArrayOfStructsWithALink", "npc_", new[] { "Factions[0].Faction", "Factions[1].Faction" })]
    [InlineData("StructWithObjectMember", "npc_", new[] { StructMember + ".Object" })]
    [InlineData("StructNestedInsideAStruct", "npc_", new string[0])]
    [InlineData("StructWithObjectListMember", "npc_", new[] { StructMember + ".Objects[0].Object", StructMember + ".Objects[1].Object" })]
    [InlineData("StructListProperty", "npc_", new[] { ScriptsProperties + ".Structs[0].Members[0].Object", ScriptsProperties + ".Structs[1].Members[0].Object" })]
    [InlineData("QuestAliasScript", "qust", new[] { "VirtualMachineAdapter.Aliases[0].Scripts[0].Properties[0].Object" })]
    [InlineData("QuestAliasOwnProperty", "qust", new[] { "VirtualMachineAdapter.Aliases[0].Property.Object" })]
    [InlineData("QuestAliasScriptWithNestedStructAndStructList", "qust", new[]
    {
        "VirtualMachineAdapter.Aliases[0].Scripts[0].Properties[0].Members[0].Properties[0].Object",
        "VirtualMachineAdapter.Aliases[0].Scripts[0].Properties[1].Structs[0].Members[0].Object",
    })]
    [InlineData("QuestFragmentScript", "qust", new[] { "VirtualMachineAdapter.Script.Properties[0].Object" })]
    [InlineData("PackageFragmentScript", "pack", new[] { "VirtualMachineAdapter.ScriptFragments.Script.Properties[0].Object" })]
    [InlineData("SceneFragmentScript", "scen", new[] { "VirtualMachineAdapter.ScriptFragments.Script.Properties[0].Object" })]
    [InlineData("DialogInfoFragmentScript", "info", new[] { "VirtualMachineAdapter.ScriptFragments.Script.Properties[0].Object" })]
    public void ARecordsLinks_NameEachTargetAtItsPath(string record, string recordType, string[] expectedPaths)
    {
        var text = RecordTextCodec.SerializeToText(Records[record](NewMod()), GameRelease.Fallout4);
        var columns = SharedSchemaReflector.Instance.GetSchemas(GameRelease.Fallout4)[recordType].RecordColumns;

        var references = FormReferences.Collect(text, columns);

        Assert.Equal(
            expectedPaths.Zip([First, Second], (path, target) => new FormReference(target.ToString(), path)),
            references);
    }

    [Fact]
    public void AQuestsOwnReferences_LeaveOutThoseUnderTheSceneItCarries()
    {
        var carried = new FormReference(First.ToString(), "Scenes[0].VirtualMachineAdapter.ScriptFragments.Script.Properties[0].Object");
        var own = new FormReference(Second.ToString(), "VirtualMachineAdapter.Script.Properties[0].Object");

        var references = new ContainerDocuments(GameRelease.Fallout4).OwnReferences("qust", [carried, own]);

        Assert.Equal([own], references);
    }
}

public sealed class LeafGovernedSiblingsTests
{
    private const string Target = "000801:Leaves.esp";

    private static FieldMetadata ModeUsingLinkUnder(string value) =>
        new("Mode", "enum", false, [], [new EnumMember("A"), new EnumMember("B")], Default: "A",
            SiblingsInUse: new Dictionary<string, IReadOnlyList<string>> { ["A"] = value == "A" ? ["Link"] : [], ["B"] = value == "B" ? ["Link"] : [] });

    private static readonly ColumnSpec Data = new(new("Data", "struct", false, [], [], Fields:
    [
        ModeUsingLinkUnder("A") with
        {
            AllowsNull = true,
            Variants = new Dictionary<string, FieldMetadata> { ["LeafA"] = ModeUsingLinkUnder("A"), ["LeafB"] = ModeUsingLinkUnder("B") },
        },
        new("Link", "formKey", false, [], [], AllowsNull: true),
        new(LoquiUnions.UnionTypeDiscriminator, "enum", false, [], [new EnumMember("LeafA"), new EnumMember("LeafB")], IsDiscriminator: true),
    ]), "Data");

    [Fact]
    public void AReference_IsCollected_WhereItsOwnLeafPutsItInUse()
    {
        var record = $$$"""{"Data":{"MutagenObjectType":"LeafB","Mode":"B","Link":"{{{Target}}}"}}""";

        Assert.Equal([new FormReference(Target, "Data.Link")], FormReferences.Collect(record, [Data]));
    }
}

public sealed class ConditionFormParameterReferencesTests
{
    [Fact]
    public void AFormParameterHeldAsALink_IsAReference_AndOneHeldAsAnIndexIsNone()
    {
        var references = FormReferences.Collect(SkyrimPerkText(), SharedSchemaReflector.Instance.GetSchemas(GameRelease.SkyrimSE)["perk"].RecordColumns);

        Assert.Contains(new FormReference(SkyrimNpc.FormKey.ToString(), "Conditions[1].Data.Target"), references);
        Assert.DoesNotContain(references, r => r.FieldPath == "Conditions[2].Data.Target");
    }
}
