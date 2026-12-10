using MEditService.TestSupport;

namespace MEditService.SourceAdapter.Tests.TestSupport;

public abstract class PinnedSourceSubmodule : IDisposable
{
    private protected readonly ScratchDirectory _root = new("medit-pinned-submodule-");
    private protected readonly PinnedSubmodule _submodule;
    private protected readonly Dictionary<string, string> _commits = [];

    protected PinnedSourceSubmodule()
    {
        _submodule = new PinnedSubmodule(_root);
        _commits["first"] = _submodule.Commit(("readme.txt", "first"), ("build.json", "{}"));
        _commits["second"] = _submodule.Commit(("readme.txt", "second"), ("build.json", "{}"));
    }

    public void Dispose()
    {
        _submodule.Dispose();
        _root.Dispose();
    }

    protected string SourceFolder => _submodule.Folder;

    protected RepositoriesLib.Answer<SubmoduleHead, SourceFailure> CommitAtHead(string pin, CancellationToken cancel = default)
    {
        _submodule.Pin(pin);
        return Assert.Single(TestAdapters.Source().CommitsAtHead(TestMarks.Unheld, [new Submodule(SourceFolder, pin, _submodule.Branch)], cancel));
    }

    protected static string Git(string folder, params string[] args) => PinnedSubmodule.Git(folder, args);
}
