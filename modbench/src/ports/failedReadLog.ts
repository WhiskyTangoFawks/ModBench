import { failedReason, type ReadState } from './readState';

// common.md, States, stories 2 and 6: one line in the Output for the failed read, however many views show it.

/** Writes the Output line of a failed read, in the rule's words (`failedReadLine` in drivingLib/readStateShown.ts). */
export type FailedReadLine = (what: string, state: ReadState) => void;

/** Tells the Output of each read's state by its key: a failed read writes its line once, and again only when its line
 *  changes or it fails anew after it stopped failing. */
export interface FailedReadLog {
  told: (key: string, what: string, state: ReadState) => void;
  /** The read left every view, so it is told again should it come back failing. */
  forget: (key: string) => void;
}

export function failedReadLog(line: FailedReadLine): FailedReadLog {
  const failing = new Map<string, string>();
  return {
    told(key, what, state) {
      const reason = failedReason(state);
      if (reason === undefined) { failing.delete(key); return; }
      const said = `${state.kind}\n${reason}`;
      if (failing.get(key) === said) return;
      failing.set(key, said);
      line(what, state);
    },
    forget(key) { failing.delete(key); },
  };
}
