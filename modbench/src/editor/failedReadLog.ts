// common.md, States, story 2: one line in the Output for a failed read, however many views show it.

/** The Output lines a failed read writes. A read keyed the same as one already failed with the same reason
 *  writes nothing more, until its read lands. */
export interface FailedReadLog {
  failed: (key: string, line: string, reason: string) => void;
  landed: (key: string) => void;
}

export function failedReadLog(channel: { warn: (line: string) => void }): FailedReadLog {
  const failing = new Map<string, string>();
  return {
    failed(key, line, reason) {
      if (failing.get(key) === reason) return;
      failing.set(key, reason);
      channel.warn(line);
    },
    landed(key) { failing.delete(key); },
  };
}
