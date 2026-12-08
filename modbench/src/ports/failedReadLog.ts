// common.md, States, story 2: one line in the Output for the failed read, however many views show it.

/** The Output lines a failed read writes, once across the views that show it. A key failing again with the same
 *  reason writes nothing more, until its read lands. */
export interface FailedReadLog {
  failed: (key: string, reason: string, write: () => void) => void;
  landed: (key: string) => void;
}

export function failedReadLog(): FailedReadLog {
  const failing = new Map<string, string>();
  return {
    failed(key, reason, write) {
      if (failing.get(key) === reason) return;
      failing.set(key, reason);
      write();
    },
    landed(key) { failing.delete(key); },
  };
}
