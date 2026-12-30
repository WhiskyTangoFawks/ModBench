import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { errorMessage } from '../ports/errorMessage';
import { isPluginsTxt, PLUGINS_FILE_NAME, pluginsBytesOf, pluginsTextFrom } from '../loadOrderFileCodec/pluginsText';
import { ASIDE, asideAt, fileIdAt, linkedFree, moved, namesIn, removeFolders, removedAll, setAside, unlinkedIfThere, type Step } from './changes';
import type { WrittenPluginsTxt } from './record';

const RENAMED = '.modbench_renamed';
const NEW = '.modbench_new_';
// The game reads a `#` line as a comment. The mark alone makes a file deploy's: it holds across instances and deployment
// folders, as the plugins.txt the game reads is shared and no record is, and a program that writes the file anew drops it.
const MARK = '# Written by Modbench deploy.\r\n';

export interface PluginsTxtChange {
  /** The step that writes the file, absent when it already holds the text, then one for each other spelling of it. */
  readonly steps: readonly Step[];
  readonly writes: boolean;
  /** Whether the record holds something other than what deploy last recorded. */
  readonly recordChanged: boolean;
  /** What the record holds once the deploy lands. */
  written(): WrittenPluginsTxt | undefined;
  /** The files deploy renamed or, killed, had renamed and never recorded; once the steps have run. */
  renamed(): string[];
  /** Removes what the deploy kept to undo itself, and what a killed deploy left. */
  settle(): Promise<string[]>;
}

interface Backup {
  readonly nameAt: (n: number) => string;
  readonly isTheUsers: boolean;
}

const renamedAt = (path: string) => (n: number): string => (n === 0 ? path + RENAMED : `${path}${RENAMED}_${n + 1}`);

interface Writing {
  readonly step: Step;
  readonly renamedNow: () => string | undefined;
  readonly settle: () => Promise<string[]>;
}

function writing(folder: string, found: string, bytes: Uint8Array, backup: Backup, stale: readonly string[]): Writing {
  const path = join(folder, PLUGINS_FILE_NAME);
  let kept: string | undefined;
  const step: Step = async () => {
    const created = await mkdir(folder, { recursive: true });
    const temp = `${path}${NEW}${process.pid}`;
    let placed = false;
    const restore = async (): Promise<void> => {
      await unlinkedIfThere(temp);
      if (!placed) {
        if (kept !== undefined) await unlink(kept);
      } else if (kept === undefined) await unlinkedIfThere(path);
      else await rename(kept, found);
      if (created !== undefined) await removeFolders(folder, created);
    };
    try {
      await writeFile(temp, bytes);
      if (await fileIdAt(path) !== undefined) kept = await linkedFree(path, backup.nameAt);
      await rename(temp, path);
      placed = true;
    } catch (err) {
      try {
        await restore();
      } catch (undoErr) {
        throw new Error(`${errorMessage(err)}. Deploy could not undo writing ${path}: ${errorMessage(undoErr)}`);
      }
      throw err;
    }
    return { left: `${path}, which deploy wrote`, run: restore };
  };
  return {
    step,
    renamedNow: () => (backup.isTheUsers ? kept : undefined),
    settle: () => removedAll(backup.isTheUsers || kept === undefined ? stale : [...stale, kept]),
  };
}

const isSymlink = async (path: string): Promise<boolean> => (await lstat(path)).isSymbolicLink();

// A symlink holds no text of its own: it is never deploy's, and the file it names can be the other spelling, which deploy moves.
const textAt = async (path: string): Promise<string | undefined> =>
  (await isSymlink(path) ? undefined : pluginsTextFrom(basename(path), await readFile(path)));

const isDeploysAt = async (path: string): Promise<boolean> => (await textAt(path))?.startsWith(MARK) === true;

interface Spellings {
  /** The path of plugins.txt as the folder spells it, which an undo gives back. */
  readonly at: string;
  readonly deploys: readonly string[];
  readonly theUsers: readonly string[];
}

// The game matches a name without case, on Linux too through Wine, so it can read any spelling of plugins.txt. Where the file
// system matches without case, the one spelling there is plugins.txt itself.
async function spellingsIn(folder: string, isPresent: boolean): Promise<Spellings> {
  const names = (await namesIn(folder)).filter(isPluginsTxt);
  const deploys: string[] = [];
  const theUsers: string[] = [];
  const path = join(folder, PLUGINS_FILE_NAME);
  if (isPresent && !names.includes(PLUGINS_FILE_NAME)) return { at: join(folder, names[0] ?? PLUGINS_FILE_NAME), deploys, theUsers };
  for (const name of names) {
    if (name === PLUGINS_FILE_NAME) continue;
    const at = join(folder, name);
    (await isDeploysAt(at) ? deploys : theUsers).push(at);
  }
  return { at: path, deploys, theUsers };
}

const renaming = (at: string, nameAt: (n: number) => string, renamed: string[]): Step => async () => {
  const to = await setAside(at, nameAt);
  renamed.push(to);
  return { left: `${at}, renamed to ${to}`, run: () => moved(to, at) };
};

interface Leftovers {
  readonly stale: string[];
  /** Files a killed deploy renamed and never recorded. */
  readonly recovered: string[];
}

// A renamed file the record does not name is recorded and reported, and proves nothing about the file in place: the record is
// per deployment folder and plugins.txt is shared.
async function leftoversOf(folder: string, previous: WrittenPluginsTxt | undefined): Promise<Leftovers> {
  const stale: string[] = [];
  const recovered: string[] = [];
  for (const name of (await namesIn(folder)).sort()) {
    const at = join(folder, name);
    if (name.startsWith(PLUGINS_FILE_NAME + NEW) || name.startsWith(PLUGINS_FILE_NAME + ASIDE)) stale.push(at);
    else if (name.startsWith(PLUGINS_FILE_NAME + RENAMED) && !previous?.renamed.includes(at)) recovered.push(at);
  }
  return { stale, recovered };
}

/** What writing `order` as the plugins.txt in `folder` changes, given what deploy last wrote. A marked file is deploy's, from any
 *  instance; a file that already holds the order is left. */
export async function pluginsTxtChange(folder: string, order: string, previous: WrittenPluginsTxt | undefined): Promise<PluginsTxtChange> {
  const path = join(folder, PLUGINS_FILE_NAME);
  const bytes = pluginsBytesOf(MARK + order);
  const isPresent = await fileIdAt(path) !== undefined;
  const held = isPresent ? await textAt(path) : undefined;
  const isDeploys = held?.startsWith(MARK) === true;
  const ours = previous?.path === path ? previous : undefined;
  const { stale, recovered } = await leftoversOf(folder, ours);
  const spellings = await spellingsIn(folder, isPresent);
  const othersRenamed: string[] = [];
  const asides: string[] = [];
  const otherSteps = [
    ...spellings.deploys.map((at) => renaming(at, asideAt(path), asides)),
    ...spellings.theUsers.map((at) => renaming(at, renamedAt(path), othersRenamed)),
  ];
  const recordedAs = (renamedNow: string[]): WrittenPluginsTxt => ({
    path, renamed: [...new Set([...(ours?.renamed ?? []), ...recovered, ...renamedNow])],
  });
  if (held !== undefined && (isDeploys ? held.slice(MARK.length) : held) === order) {
    const recordChanged = (isDeploys && ours === undefined) || recovered.length + spellings.theUsers.length > 0;
    const written = (): WrittenPluginsTxt | undefined => (recordChanged ? recordedAs(othersRenamed) : ours);
    return { steps: otherSteps, writes: false, recordChanged, written, renamed: () => [...recovered, ...othersRenamed], settle: () => removedAll([...stale, ...asides]) };
  }
  const write = writing(folder, spellings.at, bytes, isDeploys ? { nameAt: asideAt(path), isTheUsers: false } : { nameAt: renamedAt(path), isTheUsers: true }, stale);
  const renamedNow = (): string[] => {
    const name = write.renamedNow();
    return name === undefined ? othersRenamed : [name, ...othersRenamed];
  };
  return {
    steps: [write.step, ...otherSteps],
    writes: true,
    recordChanged: true,
    written: () => recordedAs(renamedNow()),
    renamed: () => [...recovered, ...renamedNow()],
    settle: async () => [...await write.settle(), ...await removedAll(asides)],
  };
}

export interface PluginsTxtPurge {
  /** None when purge changes nothing there. */
  readonly steps: readonly Step[];
  /** The file the steps put back. */
  readonly restored: string | undefined;
  /** Each file deploy renamed that is still there and that purge leaves. */
  readonly left: readonly string[];
  /** Removes each file the steps set aside and what a killed deploy left; once the purge has landed. */
  settle(): Promise<string[]>;
}

// A plugins.txt that is not deploy's stays, with each file deploy renamed (ADR-0003).
export async function pluginsTxtPurge(previous: WrittenPluginsTxt): Promise<PluginsTxtPurge> {
  const path = previous.path;
  const isPresent = await fileIdAt(path) !== undefined;
  const isDeploys = isPresent && await isDeploysAt(path);
  const { stale, recovered } = await leftoversOf(dirname(path), previous);
  const there: string[] = [];
  const files: string[] = [];
  for (const name of new Set([...previous.renamed, ...recovered])) {
    if (await fileIdAt(name) === undefined) continue;
    there.push(name);
    if (!await isSymlink(name)) files.push(name);
  }
  const spellings = await spellingsIn(dirname(path), isPresent);
  const removed = isDeploys ? [path, ...spellings.deploys] : spellings.deploys;
  // A symlink can name plugins.txt itself, so a file goes back before one.
  const back = (!isPresent || isDeploys) && spellings.theUsers.length === 0 ? files.at(-1) ?? there.at(-1) : undefined;
  const asides: string[] = [];
  const steps = removed.map((at) => renaming(at, asideAt(path), asides));
  if (back !== undefined) {
    steps.push(async () => {
      await moved(back, path);
      return { left: `${path}, which purge put back`, run: () => moved(path, back) };
    });
  }
  return {
    steps,
    restored: back,
    left: there.filter((name) => name !== back),
    settle: () => removedAll([...stale, ...asides]),
  };
}
