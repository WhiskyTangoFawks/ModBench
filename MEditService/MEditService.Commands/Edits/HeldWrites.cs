using MEditService.LoadOrder;
using MEditService.RecordIndex.Queries;
using MEditService.RepositoriesLib;
using Microsoft.Extensions.Logging;

namespace MEditService.Commands.Edits;

/// <summary>A writer hands the record index its write and returns once it holds it (ADR-0029). The token stops the wait,
/// never the write. A write the record index could not read is answered as written, and logged.</summary>
internal sealed class HeldWrites(IQueries index, LoadOrderHolder loadOrder, ILogger<HeldWrites> logger)
{
    internal async Task Hand(IReadOnlyList<HandedPlugin>? written, CancellationToken cancel)
    {
        if (written is { Count: 0 }) return;
        if (await index.Hold(written, cancel).ConfigureAwait(false) is { } unread) Unread(unread);
    }

    /// <summary>A write about to touch the disk, as <see cref="IQueries.Writing"/>, of the plugins <paramref name="named"/>.</summary>
    internal OwnWrite Writing(IReadOnlyList<HandedPlugin>? named) => Writing(named?.Select(handed => handed.Plugin));

    internal OwnWrite Writing(IEnumerable<PluginAddress>? plugins)
    {
        var marked = plugins?.ToHashSet(PluginAddress.Comparer);
        return new(this, index.Writing(marked), marked, loadOrder.Held?.Snapshot);
    }

    /// <summary>The plugins whose files, and those whose sources, a write cannot know the rows of, each read back whole.</summary>
    internal static List<HandedPlugin> ReadBackOf(IEnumerable<PluginAddress> files, IEnumerable<PluginAddress> sources) =>
    [
        .. files.Distinct(PluginAddress.Comparer).Select(HandedPlugin.ReadBack),
        .. sources.Distinct(PluginAddress.Comparer).Select(HandedPlugin.ReadBackSource),
    ];

    /// <summary>A write the record index cannot read, and why, which the writer knows without handing it.</summary>
    internal void Unread(string reason) => logger.LogWarning("A write landed that the record index has not read: {Message}", reason);

    /// <summary>An own write on its way to the disk, until it hands the record index what it wrote or is disposed.</summary>
    /// <summary>Null <paramref name="marked"/> holds every plugin. A plugin <paramref name="loadOrder"/>, the one held as the write
    /// began, does not hold has no rows a check could take for another program's, so the mark need not name it.</summary>
    internal sealed class OwnWrite(HeldWrites held, IDisposable writing, IReadOnlySet<PluginAddress>? marked, LoadOrderSnapshot? loadOrder)
        : OwnWriteMark, IDisposable
    {
        protected override bool Covers(PluginAddress plugin) => marked?.Contains(plugin) != false || loadOrder?.Plugin(plugin) is null;

        protected override bool CoversFile(string path) =>
            HeldPlugins().Where(plugin => string.Equals(plugin.Path, path, FilePaths.Comparison)).All(plugin => Covers(plugin.Key));

        protected override bool CoversSourceFolder(string sourceFolder) =>
            loadOrder is null || HandedPlugins.SourcedFrom(loadOrder, sourceFolder).All(Covers);

        private IReadOnlyList<RegisteredPlugin> HeldPlugins() => loadOrder?.Plugins ?? [];

        private int _ended;

        /// <summary>Answers once the record index holds <paramref name="written"/>.</summary>
        internal Task Handed(IReadOnlyList<HandedPlugin>? written, CancellationToken cancel)
        {
            using (this) return held.Hand(written, cancel);
        }

        internal Task ReadBack(IEnumerable<PluginAddress> files, CancellationToken cancel) => Handed(ReadBackOf(files, []), cancel);

        internal Task ReadBackSource(IEnumerable<PluginAddress> sources, CancellationToken cancel) => Handed(ReadBackOf([], sources), cancel);

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _ended, 1) == 0) writing.Dispose();
        }
    }
}
