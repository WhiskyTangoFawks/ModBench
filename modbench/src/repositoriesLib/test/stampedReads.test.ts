import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { keptTrusted, keptUntilNamed, readTrustingKept, stampFrom, trustingKept } from '../stampedReads';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readdir: vi.fn(actual.readdir), stat: vi.fn(actual.stat) };
});

const actualFs = (): Promise<typeof import('node:fs/promises')> => vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
const listingsOf = (folder: string): number => vi.mocked(readdir).mock.calls.filter(([path]) => path === folder).length;

const keptByStamp = <T>(read: (path: string) => Promise<T>): ((path: string) => Promise<T>) =>
  keptTrusted(async (path) => stampFrom(await stat(path, { bigint: true })), read);

const HOUR_MS = 3_600_000;

let laterEachTimeMs = 0;
const modifiedLater = async (path: string): Promise<void> => {
  laterEachTimeMs += 10_000;
  const later = new Date((await stat(path)).mtimeMs + laterEachTimeMs);
  await utimes(path, later, later);
};

describe('a read kept by the stamp of its file', () => {
  let root: string;
  let path: string;
  let reads: number;
  const read = (): Promise<number> => Promise.resolve(++reads);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-kept-by-stamp-'));
    path = join(root, 'file.txt');
    await writeFile(path, 'one');
    reads = 0;
  });

  afterEach(async () => {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  });

  const settle = (): void => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR_MS });
  };

  it('reads once while the stamp has not changed', async () => {
    settle();
    const kept = keptByStamp(read);
    await kept(path);

    expect(await kept(path)).toBe(1);
  });

  it('reads again once the stamp has changed', async () => {
    settle();
    const kept = keptByStamp(read);
    await kept(path);
    await modifiedLater(path);

    expect(await kept(path)).toBe(2);
  });

  it('reads every time while the stamp is younger than two seconds, as it may not change for a write that follows', async () => {
    const kept = keptByStamp(read);
    await kept(path);

    expect(await kept(path)).toBe(2);
  });

  it('reads every time while the stamp is younger than two seconds, though it trusts', async () => {
    const kept = keptByStamp(read);
    await kept(path);

    expect(await trustingKept(() => kept(path))).toBe(2);
  });

  it('hands what it keeps without looking at the stamp while it trusts', async () => {
    settle();
    const kept = keptByStamp(read);
    await kept(path);
    await modifiedLater(path);

    expect(await trustingKept(() => kept(path))).toBe(1);
  });

  it.each([['win32', 'holds'], ['linux', 'does not hold']] as const)('on %s %s a path spelled in another case as the one it kept', async (platform, holds) => {
    settle();
    const kept = keptByStamp(read);
    const real = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      await kept(path);
      const answer = await trustingKept(() => kept(path.toUpperCase())).then((value) => value, () => 'not kept');

      expect(answer === 1).toBe(holds === 'holds');
    } finally {
      if (real !== undefined) Object.defineProperty(process, 'platform', real);
    }
  });

  it('keeps nothing of a read that rejected', async () => {
    settle();
    const kept = keptByStamp(() => (reads++ === 0 ? Promise.reject(new Error('unreadable')) : Promise.resolve(reads)));
    await expect(kept(path)).rejects.toThrow('unreadable');

    expect(await kept(path)).toBe(2);
  });

  describe('of a file that is not there', () => {
    const absent = (): string => join(root, 'absent.txt');

    it('hands its absence without looking again while it trusts', async () => {
      const kept = keptByStamp(read);
      await expect(kept(absent())).rejects.toMatchObject({ code: 'ENOENT' });
      await writeFile(absent(), 'made');

      await expect(trustingKept(() => kept(absent()))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await kept(absent())).toBe(1);
    });

    it('reads it once a re-read is named it', async () => {
      const kept = keptByStamp(read);
      await expect(kept(absent())).rejects.toMatchObject({ code: 'ENOENT' });
      await writeFile(absent(), 'made');

      expect((await readTrustingKept([absent()], false, () => kept(absent()))).answer).toBe(1);
    });

    it('answers it as unheard at a check of the disk that finds it made, and not while it is still not there', async () => {
      await readTrustingKept([], true, () => Promise.resolve());
      const kept = keptByStamp(read);
      await expect(kept(absent())).rejects.toMatchObject({ code: 'ENOENT' });

      const stillAbsent = await readTrustingKept([], true, () => Promise.resolve());
      await writeFile(absent(), 'made');
      const made = await readTrustingKept([], true, () => kept(absent()));

      expect([stillAbsent.unheard, made]).toEqual([[], { answer: 1, unheard: [absent()], found: new Map(), unchanged: new Set(), keptPaths: new Set([absent()]) }]);
    });
  });
});

async function comparisonsOf(named: number): Promise<number> {
  const paths = Array.from({ length: named }, (_, n) => `/instance/mods/Named/${n}.dds`);
  const prefixed = vi.spyOn(String.prototype, 'startsWith');
  const setLookups = vi.spyOn(Set.prototype, 'has');
  await readTrustingKept(paths, false, () => Promise.resolve());
  const comparisons = prefixed.mock.calls.length + setLookups.mock.calls.length;
  prefixed.mockRestore();
  setLookups.mockRestore();
  return comparisons;
}

describe('a read naming many files, with many kept (ADR-0029, Consequences, bullet 5)', () => {
  it('compares each kept file with the paths named at the same cost however many are named', async () => {
    const reader = keptTrusted(() => Promise.resolve({ size: 1n, modifiedNs: 0n }), (path) => Promise.resolve(path));
    await Promise.all(Array.from({ length: 200 }, (_, n) => reader(`/instance/mods/Kept/${n}.dds`)));

    expect(await comparisonsOf(200)).toBe(await comparisonsOf(1));
  });
});

describe('a folder listed by its stamp, as the repositories library keeps it', () => {
  let root: string;
  const namesOf = async (folder: string): Promise<string[]> => (await listedByStamp(folder)).map((entry) => entry.name).sort();
  const listedByStamp = keptTrusted(async (path) => stampFrom(await stat(path, { bigint: true })), (path) => readdir(path, { withFileTypes: true }), new Map(), true);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'medit-stamped-'));
    vi.mocked(readdir).mockClear();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  });

  it('keeps the listing a read outside it made while a re-read was checking that folder\'s stamp', async () => {
    await writeFile(join(root, 'a.esp'), '');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR_MS });
    await namesOf(root);
    await writeFile(join(root, 'b.esp'), '');
    await modifiedLater(root);
    let releaseTheCheck!: () => void;
    const checkHeld = new Promise<void>((resolve) => { releaseTheCheck = resolve; });
    const { stat: realStat } = await actualFs();
    vi.mocked(stat).mockImplementationOnce(async (...args) => { await checkHeld; return realStat(...args); });

    const rereading = readTrustingKept([join(root, 'b.esp')], false, () => Promise.resolve());
    const outside = await namesOf(root);
    releaseTheCheck();
    await rereading;
    vi.mocked(readdir).mockClear();
    const { answer } = await readTrustingKept([], false, () => namesOf(root));

    expect([outside, answer, listingsOf(root)]).toEqual([['a.esp', 'b.esp'], ['a.esp', 'b.esp'], 0]);
  });
});

describe('the paths a trusted reading kept', () => {
  let root: string;
  const file = (name: string): string => join(root, name);
  const textOf = keptByStamp((path) => Promise.resolve(path));
  const listingOf = keptTrusted(async (path) => stampFrom(await stat(path, { bigint: true })), (path) => readdir(path), new Map(), true);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-kept-paths-'));
    await Promise.all([writeFile(file('hit.txt'), ''), writeFile(file('miss.txt'), '')]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR_MS });
    await readTrustingKept([], true, () => textOf(file('hit.txt')));
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  });

  it('answers each file it kept or read and each folder it listed, a listing as its folder and a separator', async () => {
    const { keptPaths } = await readTrustingKept([], false, () => Promise.all([textOf(file('hit.txt')), textOf(file('miss.txt')), listingOf(root)]));

    expect(keptPaths).toEqual(new Set([file('hit.txt'), file('miss.txt'), root + sep]));
  });

  it('answers only what the latest reading read', async () => {
    await readTrustingKept([], false, () => Promise.all([textOf(file('hit.txt')), textOf(file('miss.txt')), listingOf(root)]));
    const { keptPaths } = await readTrustingKept([], false, () => textOf(file('hit.txt')));

    expect(keptPaths).toEqual(new Set([file('hit.txt')]));
  });

  it('answers, for an answer kept until a change names it, its path and what its read kept, read again or not', async () => {
    const linked = keptUntilNamed((folder: string) => listingOf(folder));
    const readAnew = await readTrustingKept([], false, () => linked(root));
    const keptAnswer = await readTrustingKept([], false, () => linked(root));

    expect([readAnew.keptPaths, keptAnswer.keptPaths]).toEqual([new Set([root, root + sep]), new Set([root, root + sep])]);
  });

  it('answers, for an answer kept until a change names it, the path its answer is also named by', async () => {
    const resolved = keptUntilNamed(() => Promise.resolve(file('found')), (found) => found);
    const { keptPaths } = await readTrustingKept([], false, () => resolved('the folder found'));

    expect(keptPaths).toEqual(new Set([file('found')]));
  });

  it('answers, for a read kept until a change names it that rejected, its path and what its read kept', async () => {
    const linked = keptUntilNamed((folder: string) => listingOf(folder));
    const { keptPaths } = await readTrustingKept([], false, () => linked(file('absent')).catch(() => undefined));

    expect(keptPaths).toEqual(new Set([file('absent'), file('absent') + sep]));
  });

  it('answers no path for an answer kept until a change names it that no path holds', async () => {
    const running = keptUntilNamed(() => Promise.resolve(true));
    const { keptPaths } = await readTrustingKept([], false, () => running('manager running'));

    expect(keptPaths).toEqual(new Set());
  });
});
