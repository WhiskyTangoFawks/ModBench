export const busy = {
  links: [] as string[], unlinks: [] as string[], readdirs: [] as string[], onLink: undefined as ((to: string) => void) | undefined, inodes: new Map<string, bigint>(), recordWritesLeft: Infinity,
  killBeforeLinking: undefined as string | undefined, killAfterLinking: undefined as string | undefined, killed: false,
  recordFile: undefined as string | undefined,
};

export function resetBusy(): void {
  busy.killBeforeLinking = undefined;
  busy.killAfterLinking = undefined;
  busy.killed = false;
  busy.links = [];
  busy.unlinks = [];
  busy.readdirs = [];
  busy.onLink = undefined;
  busy.inodes.clear();
  busy.recordWritesLeft = Infinity;
  busy.recordFile = undefined;
}

/** The file deploy last wrote its record to. */
export function recordFile(): string {
  if (busy.recordFile === undefined) throw new Error('No deploy has written its record');
  return busy.recordFile;
}

/** The fs/promises module with the failures a deploy test sets in `busy`. */
export function busyFsOver(actual: typeof import('node:fs/promises')) {
  const ebusy = (call: string, path: string) => Object.assign(new Error(`EBUSY: resource busy or locked, ${call} '${path}'`), { code: 'EBUSY' });
  const alive = <Args extends unknown[], Answer>(write: (...args: Args) => Promise<Answer>) => (...args: Args): Promise<Answer> =>
    (busy.killed ? Promise.reject(new Error('the process was killed')) : write(...args));
  return {
    ...actual,
    mkdir: alive(actual.mkdir),
    rename: alive(actual.rename),
    rmdir: alive(actual.rmdir),
    link: alive(async (from: string, to: string) => {
      busy.onLink?.(to);
      if (busy.killBeforeLinking === to) busy.killed = true;
      if (busy.killed) throw new Error('the process was killed');
      if (busy.links.includes(to)) throw ebusy('link', to);
      await actual.link(from, to);
      if (busy.killAfterLinking === to) busy.killed = true;
    }),
    readdir: (...args: Parameters<typeof actual.readdir>) =>
      (typeof args[0] === 'string' && busy.readdirs.includes(args[0]) ? Promise.reject(ebusy('scandir', args[0])) : actual.readdir(...args)),
    lstat: async (path: string, options: { bigint: true }) => {
      const stats = await actual.lstat(path, options);
      const reused = busy.inodes.get(path);
      return reused === undefined
        ? stats
        : new Proxy(stats, { get: (target, key) => (key === 'ino' ? reused : key === 'birthtimeNs' ? target.birthtimeNs + 1n : Reflect.get(target, key) as unknown) });
    },
    writeFile: alive((...args: Parameters<typeof actual.writeFile>) => {
      const [path] = args;
      if (typeof path !== 'string' || !path.endsWith('.json.tmp')) return actual.writeFile(...args);
      busy.recordFile = path.slice(0, -'.tmp'.length);
      return --busy.recordWritesLeft < 0 ? Promise.reject(ebusy('open', path)) : actual.writeFile(...args);
    }),
    unlink: alive((path: string) => (busy.unlinks.includes(path) ? Promise.reject(ebusy('unlink', path)) : actual.unlink(path))),
  };
}
