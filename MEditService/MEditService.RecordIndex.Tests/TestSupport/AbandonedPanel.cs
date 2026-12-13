using MEditService.LoadOrder;
using MEditService.SourceAdapter;
using MEditService.TestSupport;
using Mutagen.Bethesda;
using Mutagen.Bethesda.Fallout4;

namespace MEditService.RecordIndex.Tests.TestSupport;

public abstract class AbandonedPanel : IDisposable
{
    private ScatteredFixtureData? _fixture;

    public void Dispose() => _fixture?.Dispose();

    private protected ScatteredFixtureData Fixture => _fixture ?? throw new InvalidOperationException("Build the fixture first.");

    private protected void Build(Action<Fallout4Mod, string> fill, params string[] plugins)
    {
        var builder = new PluginFixtureBuilder("abandoned-panel");
        foreach (var name in plugins)
            builder.WithPlugin(name, mod => fill(mod, name), origin: $"{Path.GetFileNameWithoutExtension(name)}Mod");
        _fixture = builder.BuildScattered();
        SourceMods.CompiledPlugin(_fixture);
    }

    private protected sealed class LeavesAtItsFirstRead(ISourceAdapter inner, CancellationTokenSource caller, bool atOver) : DelegatingSourceAdapter(inner)
    {
        public bool Armed { get; set; }

        public int ReadsAfterLeaving { get; private set; }

        private void Leave()
        {
            if (caller.IsCancellationRequested) ReadsAfterLeaving++;
            else if (Armed) caller.Cancel();
        }

        public override string TextOf(string sourceFolder, string path)
        {
            Leave();
            return base.TextOf(sourceFolder, path);
        }

        public override string TextAt(string path)
        {
            Leave();
            return base.TextAt(path);
        }

        public override ISourceRepositoryReads? Over(RegisteredPlugin plugin, GameRelease release)
        {
            if (atOver) Leave();
            return base.Over(plugin, release);
        }
    }
}
