import { join } from 'node:path';
import { namesNoVersionOf, repositoryOf, type BuildFileLack, type DepotDownloaded, type ModStatus } from '../manifestAdapter/manifestAdapter';
import type { ManifestPackage } from '../manifestAdapter/manifest';
import { samePluginAddress, type PluginAddress } from '../wire/pluginAddress';
import { dotGitOf } from '../instanceAdapter/instanceAdapter';

/** A problem on the file it concerns; `decompile`, the plugin whose decompile is its quick fix. */
export interface StatusProblem {
  readonly file: string;
  readonly message: string;
  readonly decompile?: PluginAddress;
}

const lackMessage = ({ step, path }: BuildFileLack): string =>
  `Its ${step} step names '${path}', ${step === 'compile' ? 'whose plugin source' : 'which'} the source folder lacks.`;

// source.md, The build file, story 2.
const lackProblem = (file: string, mod: string, plugins: readonly PluginAddress[]) => (lack: BuildFileLack): StatusProblem => {
  const held = lack.step === 'compile' ? plugins.find((plugin) => samePluginAddress(plugin, { name: lack.path, origin: mod })) : undefined;
  return { file, message: lackMessage(lack), ...held && { decompile: { name: held.name, origin: held.origin } } };
};

const capitalised = (clause: string): string => `${clause.charAt(0).toUpperCase()}${clause.slice(1)}`;

const sentence = (clause: string): string => `${capitalised(clause)}.`;

const buildFileProblems = ({ buildFile, mod }: ModStatus, plugins: readonly PluginAddress[]): StatusProblem[] =>
  (buildFile === undefined ? [] : [
    ...buildFile.lacks.map(lackProblem(buildFile.file, mod, plugins)),
    ...buildFile.unreadable.map((clause) => ({ file: buildFile.file, message: sentence(clause) })),
  ]);

const quoted = (paths: readonly string[]): string => paths.map((path) => `'${path}'`).join(', ');

const downloaded = (version: DepotDownloaded['version']): string => `its depot download's${version.kind === 'read' ? `, ${version.answer},` : ', at a version its state file does not tell,'}`;

const twoVersions = ({ depot, version, installed, only, atInstall, atOtherVersions = [] }: DepotDownloaded): string => {
  const holders = [
    ...atInstall.length === 0 ? [] : [{ at: `the Steam install's${installed === undefined ? '' : `, ${installed},`}`, files: atInstall }],
    { at: downloaded(version), files: only },
    ...atOtherVersions.map((other) => ({ at: downloaded(other.version), files: other.only })),
  ];
  const clauses = holders.map(({ at, files }, n) => `${n === holders.length - 1 ? 'and ' : ''}${at} ${n === 0 ? 'holds the bytes of' : 'those of'} ${quoted(files)}`);
  return `Needs depot ${depot} at ${holders.length === 2 ? 'two' : holders.length} versions: ${clauses.join(', ')}.`;
};

/** Each unfinished state of a mod, on the file it concerns (instance-repository.md, Status, story 2); `plugins`, those
 *  the instance holds. */
export function statusProblems(status: ModStatus, folder: string, plugins: readonly PluginAddress[]): StatusProblem[] {
  const outsideManifest = [
    ...status.installationFileProblem === undefined ? [] : [{ file: folder, message: status.installationFileProblem }],
    ...buildFileProblems(status, plugins),
  ];
  if (status.noManifest) return [{ file: folder, message: 'No manifest.' }, ...outsideManifest];
  const onFiles = (paths: readonly string[], message: string): StatusProblem[] => paths.map((path) => ({ file: join(folder, path), message }));
  const { manifestFile } = status;
  const onManifest = (messages: readonly string[]): StatusProblem[] =>
    (manifestFile === undefined ? [] : messages.map((message) => ({ file: manifestFile, message })));
  return [
    ...outsideManifest,
    ...onManifest(status.unreadable === undefined ? [] : [sentence(status.unreadable)]),
    ...onFiles(status.differing, 'Differs from its manifest.'),
    ...onFiles(status.namedByNoLine, 'No line of the mod\'s manifest names this file.'),
    ...onManifest(status.gone.map((path) => `Names '${path}', which the mod's folder lacks.`)),
    ...onManifest(status.notInPackage.map((path) => `No package it names holds the bytes of '${path}'.`)),
    ...onManifest(status.otherBytes.map((path) => `No package it names holds the bytes of '${path}'; one holds a file of its name.`)),
    ...onManifest(status.noHost.map((pkg) => `${capitalised(pkg)} has no host.`)),
    ...onManifest(status.unpinned.map((repository) => `${capitalised(repository)} is not pinned: the instance repository pins no commit for it until its gitlink is staged.`)),
    ...onManifest(status.packagesLacking.map((lacking) => `This machine does not hold a package it names: ${lacking}.`)),
    ...onManifest(status.depotsAtTwoVersions.map(twoVersions)),
    ...onManifest(status.depotsNamedAtNoVersion.map((found) => sentence(namesNoVersionOf(found)))),
  ];
}

const packageNoun = (pkg: ManifestPackage): string =>
  (pkg.kind === 'gameFolder' ? 'the game folder' : `${pkg.kind === 'repository' ? 'repository' : 'installation file'} '${pkg.name}'`);

/** A mod made from several packages, on its manifest (instance-repository.md, Status, story 6). */
export function severalPackagesNote(status: ModStatus, holdsPlugin: boolean): StatusProblem | undefined {
  const { packages, manifestFile } = status;
  if (packages.length < 2 || manifestFile === undefined) return undefined;
  const isSourceMod = repositoryOf(status) !== undefined;
  const upgrade = `An upgrade replaces the files of every one of the ${packages.length} packages: ${packages.map(packageNoun).join(', ')}.`;
  const decompile = holdsPlugin && !isSourceMod ? ' To keep edits to its plugin, run Version in Git.' : '';
  return { file: manifestFile, message: `Made from several packages. ${upgrade}${decompile}` };
}

/** Each repository among a mod's files, on its folder: opening a file in the mod lets VS Code's git run what the
 *  repository's configuration names. */
export function repositoriesIn(folder: string, files: readonly { readonly relativePath: string }[]): StatusProblem[] {
  const dotGits = new Set(files.flatMap(({ relativePath }) => dotGitOf(relativePath) ?? []));
  return [...dotGits].map((dotGit) => ({
    file: folder, message: `Holds a repository at '${dotGit}': opening a file in the mod lets VS Code's git run that repository's configuration.`,
  }));
}
