using MEditService.Codec.Serialization;
using MEditService.LoadOrder;
using MEditService.RepositoriesLib;

namespace MEditService.SourceAdapter;

/// <summary>What makes a plugin source unreadable, asked of any repository: the record index and compile stop
/// at the same thing.</summary>
public static class WholeRead
{
    /// <summary>The plugin's source read whole, each document streamed through <paramref name="read"/> and the rest read
    /// after it, then compared with the last commit: each record that differs from it, or what made the plugin source
    /// unreadable.</summary>
    public static Answer<IReadOnlyDictionary<string, RecordChange>, SourceFailure> ReadWhole(
        this ISourceRepositoryReads repository, PluginAddress plugin, Action<IPluginDocuments>? read = null) =>
        repository.ReadDocuments(plugin, documents =>
        {
            var whole = new ToTheEnd(documents);
            read?.Invoke(whole);
            whole.ReadTheRest();
            return true;
        }).Then(_ => repository.ChangedSinceLastCommit(plugin));

    private sealed class ToTheEnd(IPluginDocuments documents) : IPluginDocuments
    {
        private bool _recordsRead;

        public PluginDocument Header => documents.Header;

        public IEnumerable<PluginDocument> Records => Streamed();

        public IReadOnlyList<RecordTypeFailure> Failures => documents.Failures;

        public void Dispose()
        {
        }

        internal void ReadTheRest()
        {
            _ = documents.Header;
            if (!_recordsRead) _ = documents.Records.Count();
        }

        private IEnumerable<PluginDocument> Streamed()
        {
            foreach (var document in documents.Records) yield return document;
            _recordsRead = true;
        }
    }
}
