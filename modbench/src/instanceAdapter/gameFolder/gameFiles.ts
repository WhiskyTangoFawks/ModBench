// The game's own files: every file of the game folder, the Steam install and each depot download, each hashed.

import { join } from 'node:path';
import { errnoCode } from '../../ports/errno';
import { errorMessage } from '../../ports/errorMessage';
import { ignoreSkippedLink, listDirByStamp, listEntries, type ResolvedEntry } from '../files';
import type { HashIndex } from '../fileContents/hashIndex';
import type { GameFile, InstanceAdapter } from '../instanceAdapter';
import { DATA_FOLDER } from './gameFolderResolver';
import { placesOf } from './gamePlace';
import { ignoreLink, listOwnEntries } from './ownEntries';

type List = (folder: string) => Promise<ResolvedEntry[]>;

const ownEntries: List = (folder) => listOwnEntries(folder, ignoreLink);
// Nothing is deployed to a depot download, so a link there is its own file.
const allEntries: List = (folder) => listEntries(folder, ignoreSkippedLink, listDirByStamp);

const isData = ({ name, isDirectory }: ResolvedEntry): boolean => isDirectory && name.toLowerCase() === DATA_FOLDER.toLowerCase();

// The forward-slash paths of the files below `root`. The Data folder may be a link, as one on another drive is, where a link
// below it is a deployed file.
async function filesBelow(root: string, list: List): Promise<{ paths: string[]; unreadable?: string }> {
  const paths: string[] = [];
  let unreadable: string | undefined;
  const walk = async (below: readonly string[]): Promise<ResolvedEntry[]> => {
    let entries: ResolvedEntry[];
    try {
      entries = await list(join(root, ...below));
    } catch (err) {
      if (errnoCode(err) !== 'ENOENT') unreadable ??= errorMessage(err);
      return [];
    }
    for (const entry of entries) {
      if (entry.isDirectory) await walk([...below, entry.name]);
      else if (entry.isFile) paths.push([...below, entry.name].join('/'));
    }
    return entries;
  };
  if (!(await walk([])).some(isData)) await walk([DATA_FOLDER]);
  return { paths, ...unreadable === undefined ? {} : { unreadable } };
}

/** The game's files, each hashed once through the hash index. */
export function gameFolderFiles({ gameFileHash }: Pick<HashIndex, 'gameFileHash'>): Pick<InstanceAdapter, 'gameFiles'> {
  return {
    async gameFiles(place) {
      const { depotDownloads } = place;
      const files: GameFile[] = [];
      let unreadable = depotDownloads.kind === 'unreadable' ? depotDownloads.reason : undefined;
      for (const { at, steam } of placesOf(place, depotDownloads.kind === 'read' ? depotDownloads.answer : [])) {
        const below = await filesBelow(at, steam?.kind === 'depotDownload' ? allEntries : ownEntries);
        unreadable ??= below.unreadable;
        for (const path of below.paths) {
          const hashed = await gameFileHash(join(at, ...path.split('/')));
          if (hashed.kind === 'unreadable') unreadable ??= hashed.reason;
          else files.push({ root: at, path, hash: hashed.answer.hash, ...steam === undefined ? {} : { steam } });
        }
      }
      return { files, ...unreadable === undefined ? {} : { unreadable } };
    },
  };
}
