// How MO2's implementation installs a mod: extracted in a staging folder of its own, then settled as the mod's
// contents. An upgrade keeps its folder, so every watcher armed on it survives the release.

import { dirname } from 'node:path';
import { newestVersion } from './codecs/versionInfo';
import { effectiveModId } from './codecs/nexusFileName';
import { changeOwnedKeysInText, type MetaIni, metaIniOf, MOD_META_FILE_NAME, type OwnedMetaKeys, parseMetaIni, writeMetaIni } from './codecs/metaIni';
import type { InstallationFileReader } from '../fileContents/installationFileReader';
import { copyTree, ensureDir, get, ignoreSkippedLink, listDir, makeDir, makeTempDir, refuseUnsaved, remove, rename, sameBytes, withLock, write, writeTrashing } from '../files';
import { trashAll, type MoveToTrash } from '../../ports/trash';
import { fileInFolder, type InstallPackage, type InstallTarget, InstanceAdapter, type ModFolder } from '../instanceAdapter';
import { isManifestPath } from '../../repositoriesLib/manifestPath';
import { EXCLUDED_SUFFIX, modMetaFileIn, stagingPrefix } from './layout';
import { namesPathOrAbove, pathInFolderOf } from '../excludedPaths';
import { errnoCode } from '../../ports/errno';
import { errorMessage } from '../../ports/errorMessage';
import { shortNameOfRelease } from '../../tables/gamePaths';
import { folderHolding, newModFolder, refuseFolderTaken, type Mo2Context } from './mo2Context';
import type { ReadingSource } from '../instanceReading';
import { releaseRoot } from '../gameFolder/releaseRoot';
import { foldCase } from '../gameFolder/foldCase';
import { fomodBuilt, fomodLanding, type FomodEngine } from '../fomodInstaller/fomodInstaller';
import { conditionFacts } from '../fomodInstaller/conditionFacts';
import { leaveOutRepositories } from '../repositoriesLeftOut';
import type { Log } from '../../ports/log';

type Land = (root: string, shortName: string) => Promise<void>;

// A key the packages do not supply keeps the carried meta's own value.
function keysOver(keys: MetaIni, carried: MetaIni, shortName: string): OwnedMetaKeys {
  return {
    gameName: carried.gameName ?? shortName,
    nexusId: keys.nexusId ?? carried.nexusId,
    version: keys.version ?? carried.version,
    installationFileName: keys.installationFileName ?? carried.installationFileName,
    installedFiles: keys.installedFiles ?? carried.installedFiles,
    nexusFileStatus: keys.nexusFileStatus ?? carried.nexusFileStatus,
  };
}

// A folder on another volume cannot be renamed into place, so it is copied there.
async function moveEntry(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (err) {
    if (errnoCode(err) !== 'EXDEV') throw err;
    await copyTree(from, to);
    await remove(from);
  }
}

async function settleInto(folder: string, root: string, metaText: string): Promise<void> {
  for (const { name } of await listDir(root)) await moveEntry(fileInFolder(root, name), fileInFolder(folder, name));
  await write(modMetaFileIn(folder), metaText);
}

const landNewMod = (context: Mo2Context, mod: string): Land => async (root, shortName) => {
  const folder = await newModFolder(context, mod);
  await refuseFolderTaken(context, { kind: 'mod', name: mod }, folder);
  await ensureDir((await context.folders()).mods);
  try {
    await makeDir(folder);
  } catch (err) {
    if (errnoCode(err) === 'EEXIST') throw new Error(`The folder "${folder}" is in the way`, { cause: err });
    throw err;
  }
  try {
    await settleInto(folder, root, writeMetaIni({ gameName: shortName }));
  } catch (err) {
    await remove(folder);
    throw err;
  }
};

const pathIn = (at: string, name: string): string => (at === '' ? name : `${at}/${name}`);

async function filesUnder(folder: string, at = ''): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await listDir(fileInFolder(folder, at))) {
    const path = pathIn(at, entry.name);
    paths.push(...entry.isDirectory() ? await filesUnder(folder, path) : [path]);
  }
  return paths;
}

// mods.md, What install does, story 3: the manifest and the metadata at the folder's root are the mod's, so a release
// that ships its own lands without them.
const isTheMods = (path: string): boolean => isManifestPath(path) || path === MOD_META_FILE_NAME;

// A folder that holds no file left as it was goes to the trash whole, so an upgrade that replaces it costs one move.
async function everyOther(folder: string, at: string, left: ReadonlySet<string>): Promise<string[]> {
  const others: string[] = [];
  for (const entry of await listDir(fileInFolder(folder, at))) {
    const path = pathIn(at, entry.name);
    if (left.has(path) || isTheMods(path)) continue;
    if (entry.isDirectory() && [...left].some((held) => held.startsWith(`${path}/`))) others.push(...await everyOther(folder, path, left));
    else others.push(fileInFolder(folder, path));
  }
  return others;
}

// A file the release holds with the same bytes is left as it was, so it costs no copy in the trash. `writtenAfter`: what
// the install writes in the folder once the release landed.
const landUpgrade = (mod: string, folder: string, writtenAfter: readonly string[], trash: MoveToTrash): Land => async (root) => {
  const release = (await filesUnder(root)).filter((path) => !isTheMods(path));
  const held = new Set(await filesUnder(folder));
  const left = new Set<string>();
  for (const path of release) {
    if (held.has(path) && await sameBytes(fileInFolder(folder, path), fileInFolder(root, path))) left.add(path);
  }
  const landing = release.filter((path) => !left.has(path));
  await refuseUnsaved([...landing.map((path) => fileInFolder(folder, path)), ...writtenAfter]);
  try {
    await trashAll(trash, await everyOther(folder, '', left));
    for (const path of landing) {
      await ensureDir(dirname(fileInFolder(folder, path)));
      await moveEntry(fileInFolder(root, path), fileInFolder(folder, path));
    }
  } catch (err) {
    throw new Error(`Upgrading "${mod}" failed partway and was not rolled back: ${errorMessage(err)}`, { cause: err });
  }
};

async function abandonAfter(abandon: () => Promise<void>, failure: unknown): Promise<never> {
  try {
    await abandon();
  } catch (err) {
    throw new Error(`${errorMessage(failure)} Removing what the install left behind failed too: ${errorMessage(err)}`, { cause: failure });
  }
  throw failure;
}

const claimedModsByInstance = new Map<string, Set<string>>();

function claimedModsOf(instanceRoot: string): Set<string> {
  const known = claimedModsByInstance.get(instanceRoot);
  if (known !== undefined) return known;
  const made = new Set<string>();
  claimedModsByInstance.set(instanceRoot, made);
  return made;
}

export function mo2Landing(
  context: Mo2Context, installationFileReader: InstallationFileReader, source: ReadingSource, fomodEngine: FomodEngine, log: Log,
): Pick<InstanceAdapter, 'install' | 'writeInstalledFrom' | 'runFomodIn'> {
  const fill = (installed: InstallPackage, path: string): Promise<void> =>
    (installed.kind === 'archive' ? installationFileReader.extract(installed.path, path) : copyTree(installed.path, path));

  // A mod with an install in flight takes no second one, so one landing never clears another's files.
  const claimedMods = claimedModsOf(context.instanceRoot);

  // The lock is held to claim the target and to land, not while the release is extracted or a user answers the
  // installer. Nothing is written to the instance between the two.
  const claim = (target: InstallTarget): Promise<{ readonly holding: ModFolder | undefined } | undefined> =>
    withLock(context.instanceRoot, async () => {
      const holding = await folderHolding(context, { kind: 'mod', name: target.name });
      if ((target.kind === 'new') !== (holding === undefined) || claimedMods.has(target.name.toLowerCase())) return undefined;
      claimedMods.add(target.name.toLowerCase());
      return { holding };
    });

  const claimHolds = async (target: InstallTarget, claimed: ModFolder | undefined): Promise<boolean> => {
    const now = await folderHolding(context, { kind: 'mod', name: target.name });
    return target.kind === 'new' ? now === undefined : now?.path === claimed?.path;
  };

  return {
    runFomodIn: (folder, choices, { exclude, ignore, dialog, reinstall }, stop) => fomodBuilt(fomodEngine, {
      folder, choices, dialog, reinstall, landedAt: (path) => pathInFolderOf(path, exclude, EXCLUDED_SUFFIX), isIgnored: (path) => namesPathOrAbove(ignore, path), stop,
    }, () => conditionFacts(source, { inBuild: true })),
    writeInstalledFrom: async (folder, packages, trash) => {
      const [{ name: installationFileName } = { name: undefined }] = packages;
      if (installationFileName === undefined) return;
      const listed = await (await source.settings()).downloadedFiles(ignoreSkippedLink);
      const downloaded = listed.kind === 'listed' ? listed.files ?? [] : [];
      const metas = packages.map(({ name }) => downloaded.find((file) => file.name === name)?.meta);
      const [first] = metas;
      const installedFileKeys = metas.flatMap((meta) => meta?.installedKey ?? []);
      const keys = metaIniOf({
        nexusId: effectiveModId(first?.modID, installationFileName), version: newestVersion(packages.flatMap(({ version }) => version ?? [])), installationFileName,
        nexusFileStatus: first?.fileCategory, installedFileKeys: installedFileKeys.length === 0 ? undefined : installedFileKeys,
      });
      const carried = await get(modMetaFileIn(folder), '');
      const metaText = changeOwnedKeysInText(carried, keysOver(keys, parseMetaIni(carried), shortNameOfRelease((await source.settings()).gameRelease)));
      if (metaText !== carried) await writeTrashing(modMetaFileIn(folder), metaText, trash);
    },
    install: async (installed, target, trash, answer) => {
      const shortName = shortNameOfRelease((await source.settings()).gameRelease);
      const claimed = await claim(target);
      if (claimed === undefined) return { landed: false };
      try {
        const staging = await makeTempDir(stagingPrefix(context.instanceRoot));
        try {
          await fill(installed, staging);
          await foldCase(staging);
          await leaveOutRepositories(staging, target.name, log);
          const release = await releaseRoot(staging);
          const landing = release.fomod === undefined
            ? { kind: 'landing' as const, root: release.root, fomod: undefined }
            : await fomodLanding(fomodEngine, { root: release.root, fomod: release.fomod }, answer, () => conditionFacts(source, { inBuild: false }));
          const outcome = await withLock(context.instanceRoot, async () => {
            if (landing.kind === 'cancelled') return { landed: false as const, cancelled: true as const };
            if (!(await claimHolds(target, claimed.holding))) return { landed: false as const };
            const land = claimed.holding === undefined
              ? landNewMod(context, target.name)
              : landUpgrade(target.name, claimed.holding.path, installed.kind === 'archive' ? [modMetaFileIn(claimed.holding.path)] : [], trash);
            await land(landing.root, shortName);
            return landing.fomod === undefined ? { landed: true as const } : { landed: true as const, fomod: landing.fomod };
          });
          await remove(staging);
          return outcome;
        } catch (err) {
          return await abandonAfter(() => remove(staging), err);
        }
      } finally {
        claimedMods.delete(target.name.toLowerCase());
      }
    },
  };
}
