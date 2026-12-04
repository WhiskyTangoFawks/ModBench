using MEditService.Codec.Schema;
using MEditService.Commands.Build;
using MEditService.Commands.Edits;
using MEditService.Commands.Resolution;
using MEditService.LoadOrder;
using MEditService.ModFolderAdapter;
using MEditService.PluginAdapter;
using MEditService.Ports;
using MEditService.SourceAdapter;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using IQueries = MEditService.RecordIndex.Queries.IQueries;

namespace MEditService.Commands.Composition;

/// <summary>Where the gesture handlers are built (ADR-0014), because only this assembly
/// can name the internal module they share. The host calls this one method.</summary>
public static class CommandHandlers
{
    public static IServiceCollection AddCommandHandlers(this IServiceCollection services)
    {
        // One instance each for the write side: they hold singletons and decide nothing per request.
        services.AddSingleton(sp => new HeldWrites(
            sp.GetRequiredService<IQueries>(), sp.GetRequiredService<LoadOrderHolder>(), sp.GetRequiredService<ILogger<HeldWrites>>()));

        services.AddSingleton(sp => new LoadOrderResolution(
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<IPluginAdapter>(),
            sp.GetRequiredService<SchemaReflector>(),
            sp.GetRequiredService<ISourceAdapter>()));

        services.AddSingleton(sp => new PluginDiagnoses(
            sp.GetRequiredService<IQueries>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<ISourceAdapter>()));

        services.AddSingleton(sp => new WriteTargets(
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<ISourceAdapter>()));

        services.AddSingleton(sp => new EditRecordChangesHandler(
            sp.GetRequiredService<WriteTargets>(),
            sp.GetRequiredService<LoadOrderResolution>(),
            sp.GetRequiredService<SchemaReflector>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<UnsavedDocuments>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<ILogger<EditRecordChangesHandler>>()));

        services.AddSingleton(sp => new EditRecordHandler(
            sp.GetRequiredService<EditRecordChangesHandler>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<UnsavedDocuments>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<HeldWrites>(),
            sp.GetRequiredService<ILogger<EditRecordHandler>>()));

        services.AddSingleton(sp => new CreateRecordHandler(
            sp.GetRequiredService<CreateRecordChangesHandler>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<UnsavedDocuments>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<HeldWrites>(),
            sp.GetRequiredService<ILogger<CreateRecordHandler>>()));

        services.AddSingleton(sp => new PutUnsavedDocumentHandler(
            sp.GetRequiredService<UnsavedDocuments>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<HeldWrites>()));

        services.AddSingleton(sp => new ToldWrites(
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<HeldWrites>()));
        services.AddSingleton(sp => new BeginOwnWriteHandler(sp.GetRequiredService<ToldWrites>()));
        services.AddSingleton(sp => new EndOwnWriteHandler(sp.GetRequiredService<ToldWrites>()));

        services.AddSingleton(sp => new DeleteUnsavedDocumentHandler(
            sp.GetRequiredService<UnsavedDocuments>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<HeldWrites>()));

        services.AddSingleton(sp => new CopyRecordHandler(
            sp.GetRequiredService<CopyRecordChangesHandler>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<UnsavedDocuments>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<HeldWrites>(),
            sp.GetRequiredService<ILogger<CopyRecordHandler>>()));

        services.AddSingleton(sp => new DeleteRecordHandler(
            sp.GetRequiredService<DeleteRecordChangesHandler>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<UnsavedDocuments>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<HeldWrites>(),
            sp.GetRequiredService<ILogger<DeleteRecordHandler>>()));

        services.AddSingleton(sp => new DeleteRecordChangesHandler(
            sp.GetRequiredService<WriteTargets>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<UnsavedDocuments>(),
            sp.GetRequiredService<ILogger<DeleteRecordChangesHandler>>()));

        services.AddSingleton(sp => new CreateRecordChangesHandler(
            sp.GetRequiredService<WriteTargets>(),
            sp.GetRequiredService<LoadOrderResolution>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<SchemaReflector>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<UnsavedDocuments>(),
            sp.GetRequiredService<ILogger<CreateRecordChangesHandler>>()));

        // The container half both copy modes take. Held once: singletons only, nothing per
        // request.
        services.AddSingleton(sp => new RecordCopy(
            sp.GetRequiredService<LoadOrderResolution>(),
            sp.GetRequiredService<SchemaReflector>(),
            sp.GetRequiredService<ILoggerFactory>().CreateLogger(nameof(RecordCopy))));

        services.AddSingleton(sp => new CopyRecordChangesHandler(
            new OverrideCopy(
                sp.GetRequiredService<WriteTargets>(),
                sp.GetRequiredService<RecordCopy>(),
                sp.GetRequiredService<LoadOrderResolution>(),
                sp.GetRequiredService<ILoggerFactory>().CreateLogger(nameof(OverrideCopy))),
            new NewRecordCopy(
                sp.GetRequiredService<WriteTargets>(),
                sp.GetRequiredService<RecordCopy>(),
                sp.GetRequiredService<ILoggerFactory>().CreateLogger(nameof(NewRecordCopy))),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<LoadOrderResolution>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<UnsavedDocuments>(),
            sp.GetRequiredService<ILogger<CopyRecordChangesHandler>>()));

        services.AddSingleton(sp => new VersionInGitHandler(
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<IPluginAdapter>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<IModFolderRepository>(),
            sp.GetRequiredService<INotificationPublisher>(),
            sp.GetRequiredService<SchemaReflector>(),
            sp.GetRequiredService<HeldWrites>(),
            sp.GetRequiredService<ILogger<VersionInGitHandler>>()));

        services.AddSingleton(sp => new DecompilePluginHandler(
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<IPluginAdapter>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<SchemaReflector>(),
            sp.GetRequiredService<HeldWrites>(),
            sp.GetRequiredService<ILogger<DecompilePluginHandler>>()));

        services.AddSingleton(sp => new DecompileAndRepairPluginHandler(
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<IPluginAdapter>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<IModFolderRepository>(),
            sp.GetRequiredService<SchemaReflector>(),
            sp.GetRequiredService<HeldWrites>(),
            sp.GetRequiredService<ILogger<DecompileAndRepairPluginHandler>>()));

        services.AddSingleton(sp => new RenameSourceChangesHandler(
            sp.GetRequiredService<LoadOrderHolder>(), sp.GetRequiredService<ISourceAdapter>(), sp.GetRequiredService<UnsavedDocuments>()));

        services.AddSingleton(sp => new ScriptRenameSourceChangesHandler(sp.GetRequiredService<ISourceAdapter>()));

        services.AddSingleton(sp => new MoveLastWrittenHandler(
            sp.GetRequiredService<LoadOrderHolder>(), sp.GetRequiredService<ISourceAdapter>(), sp.GetRequiredService<HeldWrites>()));

        services.AddSingleton(sp => new CompilePluginHandler(
            new PluginCompileService(
                sp.GetRequiredService<LoadOrderHolder>(),
                sp.GetRequiredService<SchemaReflector>(),
                sp.GetRequiredService<IPluginAdapter>(),
                sp.GetRequiredService<ISourceAdapter>(),
                sp.GetRequiredService<ILogger<PluginCompileService>>()),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<HeldWrites>()));

        services.AddSingleton(sp => new SourceModBuild(
            sp.GetRequiredService<CompilePluginHandler>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<IModFolderRepository>(),
            sp.GetRequiredService<IPluginAdapter>(),
            new PluginDecompiler(
                sp.GetRequiredService<ILogger<SourceModBuild>>(), sp.GetRequiredService<IPluginAdapter>(), sp.GetRequiredService<SchemaReflector>())));

        services.AddSingleton(sp => new BuildModHandler(
            sp.GetRequiredService<SourceModBuild>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<INotificationPublisher>(),
            sp.GetRequiredService<HeldWrites>()));

        services.AddSingleton(sp => new CloneSubmodulesHandler(
            sp.GetRequiredService<ISourceAdapter>(), sp.GetRequiredService<LoadOrderHolder>(), sp.GetRequiredService<HeldWrites>()));

        services.AddSingleton(sp => new SourceFolderMoveChangesHandler(sp.GetRequiredService<ISourceAdapter>()));

        services.AddSingleton(sp => new FollowSourceFolderMoveHandler(
            sp.GetRequiredService<ISourceAdapter>(), sp.GetRequiredService<LoadOrderHolder>(), sp.GetRequiredService<HeldWrites>()));

        services.AddSingleton(sp => new SetPluginFileFlagsHandler(
            sp.GetRequiredService<IPluginAdapter>(), sp.GetRequiredService<LoadOrderHolder>(), sp.GetRequiredService<HeldWrites>()));

        services.AddSingleton(sp => new CreatePluginHandler(
            sp.GetRequiredService<IPluginAdapter>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<SchemaReflector>(),
            sp.GetRequiredService<HeldWrites>(),
            sp.GetRequiredService<ILogger<CreatePluginHandler>>()));

        services.AddSingleton(sp => new CreatePluginInModHandler(
            sp.GetRequiredService<CreatePluginHandler>(),
            sp.GetRequiredService<LoadOrderHolder>()));

        services.AddSingleton(sp => new MakePatchPluginHandler(
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<IPluginAdapter>(),
            sp.GetRequiredService<ISourceAdapter>(),
            new PatchRecords(
                sp.GetRequiredService<IQueries>(),
                sp.GetRequiredService<LoadOrderResolution>(),
                sp.GetRequiredService<ISourceAdapter>(),
                sp.GetRequiredService<SchemaReflector>()),
            new TreeCompile(
                sp.GetRequiredService<SchemaReflector>(), sp.GetRequiredService<IPluginAdapter>(), sp.GetRequiredService<ILogger<MakePatchPluginHandler>>()),
            sp.GetRequiredService<HeldWrites>(),
            sp.GetRequiredService<INotificationPublisher>()));

        services.AddSingleton(sp => new PutLoadOrderHandler(
            sp.GetRequiredService<IModFolderRepository>(),
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<SchemaReflector>()));

        services.AddSingleton(sp => new SignalChangeHandler(
            sp.GetRequiredService<LoadOrderHolder>(),
            sp.GetRequiredService<ISourceAdapter>(),
            sp.GetRequiredService<IPluginAdapter>(),
            new ExternalChangeCheck(
                sp.GetRequiredService<INotificationPublisher>(),
                sp.GetRequiredService<IQueries>(),
                sp.GetRequiredService<IPluginAdapter>(),
                sp.GetRequiredService<ISourceAdapter>())));

        return services;
    }
}
