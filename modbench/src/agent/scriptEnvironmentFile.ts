import type { MEditClient } from '../client';
import type { InstanceAdapter } from '../instanceAdapter/instanceAdapter';

const LINE = /^(\s*(?:export\s+)?)(\w+)(\s*=\s*)(.*?)(\r?\n)?$/;
const VALUE = /^(?:(["'])(.*?)\1|(.*?))(\s+#.*)?\s*$/;

/** Writes the environment a program needs to reach mEdit into the file `python.envFile` names, for the launchers that read it.
 *  Only a window whose mEdit holds the record index writes: a second window's mEdit would capture the first's notebooks. */
export function reachMEditFromEnvFile(options: {
  client: Pick<MEditClient, 'programEnvironment' | 'onDidChangeProgramEnvironment' | 'onDidChange' | 'onDidChangeRecordIndexProgress' | 'recordIndexProgress'>;
  /** Absent for a window with no instance. */
  envFile: Pick<InstanceAdapter['scriptEnvironmentFile'], 'read' | 'write'> | undefined;
  fail: (message: string, detail: string) => void;
}): { dispose(): void } {
  const { client, envFile, fail } = options;
  if (envFile === undefined) return { dispose: () => undefined };
  let writing = Promise.resolve();
  const write = () => {
    const { recordIndexProgress } = client;
    if (client.programEnvironment({}) === undefined || recordIndexProgress === undefined || recordIndexProgress.refusal?.kind === 'heldElsewhere') return;
    writing = writing.then(async () => {
      try {
        const held = await envFile.read();
        const text = withOurLines(held, client);
        if (text !== undefined && text !== held) await envFile.write(text);
      } catch (err) {
        fail('Could not write the script environment file, so a notebook or a debug launch cannot import medit.', err instanceof Error ? err.message : String(err));
      }
    });
  };
  const stopHearing = client.onDidChangeProgramEnvironment(write);
  const changes = [client.onDidChange(write), client.onDidChangeRecordIndexProgress(write)];
  return { dispose: () => { stopHearing(); for (const change of changes) change.dispose(); } };
}

/** Undefined while no program can reach mEdit. The file's own values are what a launcher inherits. */
function withOurLines(text: string, client: Pick<MEditClient, 'programEnvironment'>): string | undefined {
  const lines = text.split(/(?<=\n)/).filter((line) => line !== '');
  const eol = /\r?\n/.exec(text)?.[0] ?? '\n';
  const environment = client.programEnvironment(heldValues(lines));
  if (environment === undefined) return undefined;
  for (const [name, value] of Object.entries(environment)) setLine(lines, eol, name, quoted(value));
  return lines.join('');
}

/** A later line wins. */
function heldValues(lines: readonly string[]): Record<string, string> {
  return Object.fromEntries(lines.flatMap((line) => {
    const match = LINE.exec(line);
    return match?.[2] === undefined ? [] : [[match[2], splitValue(match[4] ?? '').value]];
  }));
}

function setLine(lines: string[], eol: string, name: string, value: string): void {
  const parsed = lines.map((line) => LINE.exec(line));
  const at = parsed.flatMap((match, index) => match?.[2] === name ? [index] : []);
  if (at.length === 0) {
    appendLine(lines, `${name}=${value}`, eol);
    return;
  }
  for (const index of at) {
    const [, lead = '', , equals = '', own = '', ending = ''] = parsed[index] ?? [];
    lines[index] = `${lead}${name}${equals}${value}${splitValue(own).comment}${ending}`;
  }
}

function appendLine(lines: string[], line: string, eol: string): void {
  const unfinished = lines.at(-1);
  if (unfinished !== undefined && !unfinished.endsWith('\n')) lines[lines.length - 1] = unfinished + eol;
  lines.push(line + eol);
}

function splitValue(raw: string): { value: string; comment: string } {
  const [, , quotedValue, bareValue, comment] = VALUE.exec(raw) ?? [];
  return { value: quotedValue ?? bareValue ?? '', comment: comment ?? '' };
}

function quoted(value: string): string {
  return /[\s#]/.test(value) ? `'${value}'` : value;
}
