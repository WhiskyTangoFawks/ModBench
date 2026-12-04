import { filesChanged, TOUCHING_READ, type FilesChanged } from './filesChanged';
import { changedKeys } from '../ports/lastBuilt';
import type { InstanceValue, KeyedFact, Reread, Told } from './instance';

/** Whether `key` names a fact of `value`. */
export const isFactOf = (value: InstanceValue) => (key: string): key is keyof InstanceValue => key in value;

// A Data folder that is not listed has no files to key.
const entriesOf = (fact: InstanceValue[KeyedFact]): ReadonlyMap<string, unknown> | undefined => ('kind' in fact ? (fact.kind === 'listed' ? fact.files : undefined) : fact);

function keysChanged(was: InstanceValue[KeyedFact], now: InstanceValue[KeyedFact]): 'every' | readonly string[] {
  if (was === now) return [];
  const [before, after] = [entriesOf(was), entriesOf(now)];
  return before === undefined || after === undefined ? 'every' : changedKeys(after, before);
}

/** `reread`, told with `value`, which landed over `before`, to a subscriber that reads `concerns`, or every fact. */
export function toldOf(before: InstanceValue, value: InstanceValue, reread: Reread, concerns: readonly (keyof InstanceValue)[] | undefined): Told {
  const read = concerns ?? Object.keys(value).filter(isFactOf(value));
  const reads: Partial<Record<keyof InstanceValue, true>> = {};
  for (const fact of read) reads[fact] = true;
  // A fact of the origins' files it does not read may have changed while it went untold.
  const readsTouching = Object.keys(TOUCHING_READ).every((fact) => fact in reads);
  let changed: FilesChanged | undefined;
  return {
    ...reread,
    facts: new Set(read.filter((fact) => value[fact] !== before[fact])),
    keys: (fact) => keysChanged(before[fact], value[fact]),
    changed: (among) => {
      if (!readsTouching) return 'every';
      return among === undefined ? (changed ??= filesChanged(before, value, reads)) : filesChanged(before, value, among);
    },
  };
}
