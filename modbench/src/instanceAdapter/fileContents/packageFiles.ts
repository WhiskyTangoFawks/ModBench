// The files a manifest's packages hold, written into the folder it builds (instance-repository.md, Restore from manifest,
// story 1).

import { randomUUID } from 'node:crypto';
import { copyFile, rename } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { ensureDir, exists, makeTempDir, realPathIfThere, refuseUnsaved, remove, removeUntold, withLock } from '../files';
import { ownTempPrefix } from '../../repositoriesLib/wholeWrites';
import type { InstanceAdapter, PackageFile } from '../instanceAdapter';
import { EXTRACTION_PREFIX } from './hashIndex';
import type { InstallationFileReader } from './installationFileReader';
import { toldAfter } from '../../repositoriesLib/writesTold';
import type { Log } from '../../ports/log';
import { withoutRepositories } from '../repositoriesLeftOut';

const reachesOut = (path: string): boolean => path.split('/').some((segment) => ['', '.', '..'].includes(segment) || segment.includes('\\'));

const isInside = (folder: string, path: string): boolean => {
  const inFolder = relative(folder, path);
  return !isAbsolute(inFolder) && inFolder.split(sep)[0] !== '..';
};

// The nearest folder above `path` that is there, its links resolved, decides where a write lands.
async function landsInside(folder: string, path: string): Promise<boolean> {
  const real = await realPathIfThere(folder) ?? folder;
  for (let up = dirname(path); ; up = dirname(up)) {
    const there = await realPathIfThere(up);
    if (there !== undefined) return isInside(real, there);
    if (dirname(up) === up) return false;
  }
}

const entriesByDownloadedFile = (files: readonly { to: string; from: PackageFile }[]): Map<string, { to: string; entry: string }[]> => {
  const grouped = new Map<string, { to: string; entry: string }[]>();
  for (const { to, from } of files) {
    if (from.kind === 'entry') grouped.set(from.downloadedFile, [...grouped.get(from.downloadedFile) ?? [], { to, entry: from.entry }]);
  }
  return grouped;
};

/** Writes files from their packages, extracting a downloaded file in `scratch` as the hash index does, one at a time. */
export function packageFilesWriter(scratch: string, reader: InstallationFileReader, log: Log): Pick<InstanceAdapter, 'writeFilesIn'> {
  return {
    async writeFilesIn(folder, files, trash) {
      const placed: { path: string; to: string; from: PackageFile }[] = [];
      for (const { path, from } of files) {
        const to = join(folder, path);
        if (reachesOut(path) || !(await landsInside(folder, to))) throw new Error(`Not a file of "${folder}": "${path}"`);
        placed.push({ path, to, from });
      }
      const targets = withoutRepositories(placed, basename(folder), log);
      // Each copy waits in a temp beside its target, then one rename puts it there, so a reader never meets half a file.
      const copies: { readonly temp: string; readonly to: string }[] = [];
      const renamed = new Set<string>();
      const copy = async (from: string, to: string): Promise<void> => {
        await ensureDir(dirname(to));
        const temp = `${ownTempPrefix(dirname(to), 'package')}_${randomUUID()}`;
        copies.push({ temp, to });
        await copyFile(from, temp);
      };
      try {
        for (const { to, from } of targets) {
          if (from.kind === 'gameFile') await copy(join(from.root, from.path), to);
        }
        for (const [downloadedFile, entries] of entriesByDownloadedFile(targets)) {
          await withLock(join(scratch, EXTRACTION_PREFIX), async () => {
            await ensureDir(scratch);
            const extraction = await makeTempDir(join(scratch, EXTRACTION_PREFIX));
            try {
              await reader.extract(downloadedFile, extraction);
              for (const { to, entry } of entries) await copy(join(extraction, entry), to);
            } finally {
              await remove(extraction);
            }
          });
        }
        await refuseUnsaved(copies.map(({ to }) => to));
        const replaced: string[] = [];
        for (const { to } of copies) if (await exists(to)) replaced.push(to);
        const stayed = await trash(replaced);
        const kept = new Set(stayed.map(({ path }) => path));
        const moving = copies.filter(({ to }) => !kept.has(to));
        await toldAfter(moving.map(({ to }) => to), async () => {
          for (const { temp, to } of moving) {
            await rename(temp, to);
            renamed.add(temp);
          }
        });
        if (stayed.length > 0) throw new Error(stayed.map(({ why }) => why).join('; '));
      } finally {
        const left = copies.flatMap(({ temp }) => (renamed.has(temp) ? [] : [temp]));
        await toldAfter(left, async () => { for (const temp of left) await removeUntold(temp); });
      }
    },
  };
}
