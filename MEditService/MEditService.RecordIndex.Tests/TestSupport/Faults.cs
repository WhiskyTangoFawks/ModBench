using MEditService.Ports;
using MEditService.TestSupport;

namespace MEditService.RecordIndex.Tests.TestSupport;

/// <summary>Throws a test injects into the code under test.</summary>
internal static class Faults
{
    /// <summary>An exception of <paramref name="type"/>, which takes a message.</summary>
    internal static Exception Of(Type type) =>
        ((Exception?)Activator.CreateInstance(type, $"injected {type.Name}")).Require();

    /// <summary>On its nth run, throws an exception of the nth of <paramref name="turns"/>; a null turn, or a run
    /// past the last, throws nothing.</summary>
    internal static Action InTurn(params Type?[] turns) =>
        InTurn([.. turns.Select(type => type is null ? null : new Action(() => throw Of(type)))]);

    /// <summary>On its nth run, runs the nth of <paramref name="turns"/>; a null turn, or a run past the
    /// last, does nothing.</summary>
    internal static Action InTurn(params Action?[] turns)
    {
        var run = -1;
        return () =>
        {
            var turn = Interlocked.Increment(ref run);
            if (turn < turns.Length) turns[turn]?.Invoke();
        };
    }

    /// <summary>A publish hook that throws <paramref name="thrown"/> at each notification <paramref name="on"/> matches.</summary>
    internal static Action<INotification> On(Predicate<INotification> on, Exception thrown) => notification =>
    {
        if (on(notification)) throw thrown;
    };

    /// <summary>A publish hook that, at the nth notification <paramref name="on"/> matches, throws the nth of
    /// <paramref name="turns"/>; a null turn, or one past the last, throws nothing.</summary>
    internal static Action<INotification> InTurnOn(Predicate<INotification> on, params Exception?[] turns)
    {
        var turn = InTurn([.. turns.Select(thrown => thrown is null ? null : new Action(() => throw thrown))]);
        return notification =>
        {
            if (on(notification)) turn();
        };
    }
}
