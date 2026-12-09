namespace MEditService.RecordIndex.Tests.TestSupport;

/// <summary>Real time until told to stand still or to leap. Leaping, every reading is a day past the last, so any
/// wait the record index bounds on it has run out.</summary>
internal sealed class LeapingClock : TimeProvider
{
    private long _leaps;
    private volatile bool _leaping;
    private long _stillAtTicks;

    public void StartLeaping() => _leaping = true;

    public void StopLeaping() => _leaping = false;

    public void StandStill() => Interlocked.Exchange(ref _stillAtTicks, base.GetUtcNow().UtcTicks);

    public override DateTimeOffset GetUtcNow() =>
        (Interlocked.Read(ref _stillAtTicks) is var still && still > 0 ? new DateTimeOffset(still, TimeSpan.Zero) : base.GetUtcNow())
        + TimeSpan.FromDays(_leaping ? Interlocked.Increment(ref _leaps) : Interlocked.Read(ref _leaps));
}
