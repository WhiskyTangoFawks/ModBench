import { join } from 'node:path';
import { namesNoVersionOf, repositoryOf, type BuildFileLack, type DepotDownloaded, type ModStatus } from '../manifestAdapter/manifestAdapter';
import type { ManifestPackage } from '../manifestAdapter/manifest';

/** A problem on the file it concerns. */
export interface StatusProblem {
  readonly file: string;
  readonly message: string;
}

const lackMessage = ({ step, path }: BuildFileLack): string =>
  `Its ${step} step names '${path}', ${step === 'compile' ? 'whose plugin source' : 'which'} the source folder lacks.`;

const capitalised = (clause: string): string => `${clause.charAt(0).toUpperCase()}${clause.slice(1)}`;

const sentence = (clause: string): string => `${capitalised(clause)}.`;

const buildFileProblems = ({ buildFile }: ModStatus): StatusProblem[] =>
  (buildFile === undefined ? [] : [...buildFile.lacks.map(lackMessage), ...buildFile.unreadable.map(sentence)].map((message) => ({ file: buildFile.file, message })));

const quoted = (paths: readonly string[]): string => paths.map((path) => `'${path}'`).join(', ');

const downloaded = (version: DepotDownloaded['version']): string => `its depot download's${version.kind === 'read' ? `, ${version.answer},` : ', at a version its state file does not tell,'}`;

const VERSIONS = ['two', 'three'];

const twoVersions = ({ depot, version, installed, only, atInstall, atOtherVersions = [] }: DepotDownloaded): string => {
  const holders = [
    ...atInstall.length === 0 ? [] : [{ at: `the Steam install's${installed === undefined ? '' : `, ${installed},`}`, files: atInstall }],
    { at: downloaded(version), files: only },
    ...atOtherVersions.map((other) => ({ at: downloaded(other.version), files: other.only })),
  ];
  const clauses = holders.map(({ at, files }, n) => `${n === holders.length - 1 ? 'and ' : ''}${at} ${n === 0 ? 'holds the bytes of' : 'those of'} ${quoted(files)}`);
  return `Needs depot ${depot} at ${VERSIONS[holders.length - 2] ?? holders.length} versions: ${clauses.join(', ')}.`;
};

/** Each unfinished state of a mod, on the file it concerns (instance-repository.md, Status, story 2). */
export function statusProblems(status: ModStatus, folder: string): StatusProblem[] {
  const outsideManifest = [
    ...status.installationFileProblem === undefined ? [] : [{ file: folder, message: status.installationFileProblem }],
    ...buildFileProblems(status),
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
