// spec/formats/build-file.md, version 1: the build file as its schema states it.

/** A step that runs `program`, found as `ProgramRun` in programs/programs.ts says, with `args`, in the mod's folder (source.md, Build, story 13). */
export interface CommandStep {
  readonly kind: 'command';
  readonly program: string;
  readonly args: readonly string[];
}

export interface ManifestArchive {
  readonly path: string;
  readonly files: readonly string[];
}

/** A built-in step, which names paths or archives; a fomod step, which runs the FOMOD installer the steps before it left (source.md,
 *  Build, story 24); or a command step (story 16). */
export type BuildStep =
  | { readonly kind: 'decompile' | 'compile' | 'copy'; readonly paths: readonly string[] }
  | { readonly kind: 'pack' | 'unpack'; readonly archives: readonly ManifestArchive[] }
  | { readonly kind: 'fomod' }
  | CommandStep;

export interface BuildFile {
  readonly steps: readonly BuildStep[];
}

export const BUILD_FILE_VERSION = 1;

/** A path a step reads from the source folder that names nothing there: of a compile step, a plugin with no plugin source. */
export interface BuildFileLack {
  readonly step: 'decompile' | 'compile' | 'copy' | 'unpack';
  readonly path: string;
}

/** The build file a source folder holds, by its path, against that folder; `unreadable`, why it or a path it names could not
 *  be read, each as a clause. */
export interface BuildFileAgainst {
  readonly file: string;
  readonly lacks: readonly BuildFileLack[];
  readonly unreadable: readonly string[];
  /** Whether it holds a fomod step. */
  readonly fomod?: true;
}

export type BuildFileRead = { readonly buildFile: BuildFile } | { readonly refused: string };

const lineOf = (step: BuildStep): Record<string, unknown> => {
  switch (step.kind) {
    case 'pack': case 'unpack': return { [step.kind]: Object.fromEntries(step.archives.map(({ path, files }) => [path, files])) };
    case 'command': return { command: [step.program, ...step.args] };
    case 'fomod': return { fomod: true };
    case 'decompile': case 'compile': case 'copy': return { [step.kind]: step.paths };
  }
};

/** The text of `buildFile`, a step to a line. */
export const buildFileText = ({ steps }: BuildFile): string =>
  steps.length === 0
    ? `{"version":${BUILD_FILE_VERSION}}\n`
    : `{"version":${BUILD_FILE_VERSION},"steps":[\n${steps.map((step) => JSON.stringify(lineOf(step))).join(',\n')}\n]}\n`;
