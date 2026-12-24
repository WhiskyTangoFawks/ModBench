import type { InstanceSubscriber, InstanceValue, Reread, Told } from '../../instanceLoader/instance';
import { isFactOf, toldOf } from '../../instanceLoader/told';
import { CHECK_THE_DISK } from '../../instanceAdapter/instanceAdapter';

/** What the Instance tells a subscriber that reads every fact, of `value` landed over `before`. */
export const toldOver = (before: InstanceValue, value: InstanceValue, reread: Reread): Told => toldOf(before, value, reread, undefined);

/** The double every provider's row contract needs: `.value` plus `.subscribe`, structurally
 *  compatible with `Instance` without ever constructing one. Shared so a fake `publish`ed
 *  recompute means the same thing in every test. */
export class FakeInstance {
  value: InstanceValue;
  // Defaults to 1 ("already loaded") so every fixture-based test needs no opinion on it; a test
  // of the sequence === 0 ("not read yet") guard passes 0 explicitly.
  sequence: number;
  readFailure: string | undefined;
  mayBeLate = false;
  private subscribers: { readonly subscriber: InstanceSubscriber; readonly concerns: readonly (keyof InstanceValue)[] | undefined }[] = [];
  private failureListeners: (() => void)[] = [];
  private lateListeners: (() => void)[] = [];
  constructor(initial: InstanceValue, sequence = 1) {
    this.value = initial;
    this.sequence = sequence;
  }
  subscribe(subscriber: InstanceSubscriber, concerns?: Readonly<Partial<Record<keyof InstanceValue, true>>>) {
    const subscribed = { subscriber, concerns: concerns && Object.keys(concerns).filter(isFactOf(this.value)) };
    this.subscribers.push(subscribed);
    return { dispose: () => { this.subscribers = this.subscribers.filter((s) => s !== subscribed); } };
  }
  // Simulates a landed recompute: publishes to every live subscriber, the way Instance's own
  // watcher-driven recompute does.
  publish(value: InstanceValue, reread = CHECK_THE_DISK): void {
    const before = this.value;
    this.value = value;
    this.readFailure = undefined;
    this.sequence++;
    for (const { subscriber, concerns } of [...this.subscribers]) void subscriber(value, this.sequence, toldOf(before, value, reread, concerns));
  }
  refresh(wrote?: readonly string[]): Promise<void> {
    this.publish(this.value, wrote === undefined ? CHECK_THE_DISK : { named: wrote, disk: false });
    return Promise.resolve();
  }
  async told(wrote?: readonly string[]): Promise<{ readonly subscribed: Promise<void> }> {
    await this.refresh(wrote);
    return { subscribed: Promise.resolve() };
  }
  onReadFailure(listener: () => void) {
    this.failureListeners.push(listener);
    return { dispose: () => { this.failureListeners = this.failureListeners.filter((l) => l !== listener); } };
  }
  onMayBeLate(listener: () => void) {
    this.lateListeners.push(listener);
    return { dispose: () => { this.lateListeners = this.lateListeners.filter((l) => l !== listener); } };
  }
  setMayBeLate(late: boolean): void {
    this.mayBeLate = late;
    for (const listener of [...this.lateListeners]) listener();
  }
  // Simulates a recompute that threw: the value and sequence stay put, and the reason is held.
  fail(reason: string): void {
    this.readFailure = reason;
    for (const listener of [...this.failureListeners]) listener();
  }
}
