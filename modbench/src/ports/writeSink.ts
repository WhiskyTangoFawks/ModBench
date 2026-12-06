/** A write told before it touches the disk (ADR-0029); its end settles once the one told holds it. */
export interface OwnWrite { end(): Promise<void> }

export interface WriteSink {
  name(paths: readonly string[]): void;
  leaveUnnamed(): void;
  /** The subscribers a told write's read woke, which the command waits on before it ends. */
  settling(subscribed: Promise<void>): void;
}
