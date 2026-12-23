import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { cp, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it } from 'vitest';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { reachMEditFromEnvFile } from '../scriptEnvironmentFile';
import { holdsLoadOrder, type Holds } from '../../test/support/says';
import { removeAll } from '../../test/support/removeAll';

const SCRIPTS = '/ext/scripts';
const heldElsewhere: Holds = { refusal: { kind: 'heldElsewhere', message: 'other' } };
const holding: Holds = {};

function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('not listening');
  return address.port;
}

const settled = () => new Promise<void>((done) => { setTimeout(done, 0); });

describe('the file the Python tooling reads to reach mEdit', () => {
  let held: string | undefined;
  let writes: number;
  let failure: Error | undefined;
  let failures: { message: string; detail: string }[];
  const envFile = {
    read: () => Promise.resolve(held ?? ''),
    write: (text: string) => {
      if (failure) return Promise.reject(failure);
      held = text;
      writes += 1;
      return Promise.resolve();
    },
  };
  const reach = (client: InMemoryMEditClient) => reachMEditFromEnvFile({
    client, envFile, fail: (message, detail) => { failures.push({ message, detail }); },
  });
  const windowHolding = async (port: number, scriptsPath = SCRIPTS) => {
    const client = new InMemoryMEditClient(scriptsPath);
    const stop = reach(client);
    holdsLoadOrder(client, holding);
    client.claimedPort(port);
    await settled();
    return { client, stop };
  };
  beforeEach(() => { held = undefined; writes = 0; failure = undefined; failures = []; });

  it('holds the environment to reach mEdit once the window holds the record index and the port is known', async () => {
    await windowHolding(41000);

    expect(held).toBe(`PYTHONPATH=${SCRIPTS}\nMEDIT_PORT=41000\nPYTHONUNBUFFERED=1\n`);
  });

  it('rewrites the port line each time the backend reports its port, and holds one such line', async () => {
    const { client } = await windowHolding(41000);
    client.claimedPort(41001);
    await settled();

    expect(held).toBe(`PYTHONPATH=${SCRIPTS}\nMEDIT_PORT=41001\nPYTHONUNBUFFERED=1\n`);
  });

  it('writes the new port of a restarted mEdit at once, while its first reconcile is still running', async () => {
    const { client } = await windowHolding(41000);
    client.setStatus('stopped');
    client.claimedPort(41001);
    holdsLoadOrder(client, { settled: false });
    await settled();

    expect(held).toBe(`PYTHONPATH=${SCRIPTS}\nMEDIT_PORT=41001\nPYTHONUNBUFFERED=1\n`);
  });

  it('writes nothing while another window holds the record index', async () => {
    const client = new InMemoryMEditClient();
    reach(client);
    client.claimedPort(41000);
    holdsLoadOrder(client, heldElsewhere);
    await settled();

    expect(held).toBeUndefined();
  });

  it('writes nothing before the window knows it holds the record index', async () => {
    const client = new InMemoryMEditClient();
    reach(client);
    client.claimedPort(41000);
    await settled();

    expect(held).toBeUndefined();
  });

  it('writes once the record index is taken over after a refusal', async () => {
    const client = new InMemoryMEditClient();
    reach(client);
    client.claimedPort(41000);
    holdsLoadOrder(client, heldElsewhere);
    holdsLoadOrder(client, { version: 2 });
    await settled();

    expect(held).toContain('MEDIT_PORT=41000');
  });

  it('writes nothing again when the bytes would not change', async () => {
    const { client } = await windowHolding(41000);
    holdsLoadOrder(client, { version: 2 });
    client.claimedPort(41000);
    await settled();

    expect(writes).toBe(1);
  });

  it.each([
    ['leaves every other line as written, in its own line endings, mixed or not',
      '# mine\r\nA=1\r\nMEDIT_PORT=1\nB="two words"\r\n', `# mine\r\nA=1\r\nMEDIT_PORT=41000\nB="two words"\r\nPYTHONPATH=${SCRIPTS}\r\nPYTHONUNBUFFERED=1\r\n`],
    ['rewrites every duplicate of a line it owns, for a later one wins',
      'MEDIT_PORT=1\nMEDIT_PORT=2\n', `MEDIT_PORT=41000\nMEDIT_PORT=41000\nPYTHONPATH=${SCRIPTS}\nPYTHONUNBUFFERED=1\n`],
    ['keeps export on a line it owns', 'export MEDIT_PORT=1\n', `export MEDIT_PORT=41000\nPYTHONPATH=${SCRIPTS}\nPYTHONUNBUFFERED=1\n`],
    ['ends a last line that has no line ending before it appends', 'A=1', `A=1\nPYTHONPATH=${SCRIPTS}\nMEDIT_PORT=41000\nPYTHONUNBUFFERED=1\n`],
    ['keeps the entries of a quoted PYTHONPATH, medit\'s folder in front',
      `PYTHONPATH="/mine${delimiter}/yours"\n`, `PYTHONPATH=${SCRIPTS}${delimiter}/mine${delimiter}/yours\nMEDIT_PORT=41000\nPYTHONUNBUFFERED=1\n`],
    ['keeps a trailing comment out of the entries and on the line',
      `PYTHONPATH=/a # note\n`, `PYTHONPATH=${SCRIPTS}${delimiter}/a # note\nMEDIT_PORT=41000\nPYTHONUNBUFFERED=1\n`],
  ])('%s', async (_, before, after) => {
    held = before;
    await windowHolding(41000);

    expect(held).toBe(after);
  });

  it('puts medit\'s folder in front once however often it writes', async () => {
    held = `PYTHONPATH=/mine\n`;
    const { client } = await windowHolding(41000);
    client.claimedPort(41001);
    await settled();

    expect(held).toBe(`PYTHONPATH=${SCRIPTS}${delimiter}/mine\nMEDIT_PORT=41001\nPYTHONUNBUFFERED=1\n`);
  });

  it('quotes a PYTHONPATH that holds a space', async () => {
    await windowHolding(41000, '/my ext/scripts');

    expect(held).toContain("PYTHONPATH='/my ext/scripts'");
  });

  it('says what failed and why when the file cannot be written', async () => {
    failure = new Error('EACCES');
    await windowHolding(41000);

    expect(failures.map(({ detail }) => detail)).toEqual(['EACCES']);
  });

  it('writes nothing once disposed', async () => {
    const { client, stop } = await windowHolding(41000);
    stop.dispose();
    client.claimedPort(41002);
    await settled();

    expect(held).toContain('MEDIT_PORT=41000');
  });

  describe('a Python process given the variables the file holds', () => {
    it('imports medit and reaches the mEdit on the port the file names', async () => {
      const mEdit = createServer((_, response) => { response.setHeader('Content-Type', 'application/x-ndjson'); response.end('{"row":{"answer":42}}\n{"end":true}\n'); });
      await new Promise<void>((listening) => mEdit.listen(0, '127.0.0.1', listening));
      const elsewhere = await mkdtemp(join(tmpdir(), 'script-env-'));
      try {
        const scripts = join(elsewhere, 'my scripts');
        await cp(resolve(__dirname, '../../../../scripts'), scripts, { recursive: true });
        await windowHolding(portOf(mEdit), scripts);
        const variables = Object.fromEntries((held ?? '').split('\n').filter((line) => line.includes('=')).map((line): [string, string] => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^'(.*)'$/, '$1')]));

        const { stdout } = await promisify(execFile)(
          process.platform === 'win32' ? 'python' : 'python3',
          ['-c', "import medit; print(list(medit.select('SELECT 1'))[0]['answer'])"],
          { cwd: elsewhere, env: { ...process.env, ...variables } },
        );

        expect(stdout.trim()).toBe('42');
      } finally {
        mEdit.close();
        await removeAll(elsewhere);
      }
    });
  });
});
