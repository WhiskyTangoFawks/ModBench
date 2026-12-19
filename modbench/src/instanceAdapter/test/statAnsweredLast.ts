import type { stat } from 'node:fs/promises';

type Stat = (...args: Parameters<typeof stat>) => ReturnType<typeof stat>;

/** A stat by `actual` that answers the first stat of `path` only once the second has answered. */
export function firstStatAnsweredLast(path: string, actual: Stat): Stat {
  let releaseFirst = (): void => undefined;
  const secondAnswered = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let stats = 0;
  return async (of, ...rest) => {
    if (of !== path) return actual(of, ...rest);
    const at = ++stats;
    if (at === 1) await secondAnswered;
    const facts = await actual(of, ...rest);
    if (at === 2) releaseFirst();
    return facts;
  };
}
