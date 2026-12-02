using MEditService.Codec.Schema;
using MEditService.RecordIndex.Tests.TestSupport;
using MEditService.TestSupport;

namespace MEditService.RecordIndex.Tests;

public partial class RegistrationScopingTests
{
    [Fact]
    public void AReferenceInACompiledPluginThatIsNotActive_IsNamedInItsCopysDocument()
    {
        using var fx = Build("registration-inactive-compiled-plugin-names");
        SourceMods.Init(fx.Plugins.Plugins.Single(p => p.Name == BetaKey.Name));
        fx.Reconcile(fx.WithBetaDisabled);
        var text = fx.Index.Queries.GetRenderedDocument(BetaKey, fx.BetaNpcFk).Value().Require().Text;

        Assert.Contains(fx.Index.Queries.GetPluginSourceNames(null, text, null).Value(),
            name => name is { Kind: DocumentNameKind.Reference } && name.Value == fx.BetaRaceFk && name.Record == fx.BetaNpcFk);
    }

    [Theory]
    [InlineData(BetaDisabled)]
    [InlineData(BetaAbsent)]
    public void AReferenceInAPluginNotCompiledTheSnapshotLeavesInactive_IsNamedInNoCopysDocument(string snapshot)
    {
        using var fx = Build("registration-inactive-nonCompiledPlugin-names");
        var text = fx.Index.Queries.GetRenderedDocument(BetaKey, fx.BetaNpcFk).Value().Require().Text;

        fx.Reconcile(fx.Snapshot(snapshot));

        Assert.DoesNotContain(fx.Index.Queries.GetPluginSourceNames(null, text, null).Value(), name => name is { Kind: DocumentNameKind.Reference });
    }
}
