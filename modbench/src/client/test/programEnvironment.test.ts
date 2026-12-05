import { delimiter } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clientOver, spawnedBackend } from './fakeMEdit';

const SCRIPTS = '/ext/scripts';

describe('the environment a program needs to reach this window\'s mEdit', () => {
  it('is unknown until mEdit\'s port is', () => {
    const client = clientOver(spawnedBackend().backend, { scriptsFolder: SCRIPTS });

    expect(client.programEnvironment()).toBeUndefined();
  });

  it.each([
    [undefined, SCRIPTS],
    ['', SCRIPTS],
    ['/other', `${SCRIPTS}${delimiter}/other`],
    [`/other${delimiter}${SCRIPTS}`, `${SCRIPTS}${delimiter}/other`],
    [`/a${delimiter}${delimiter}/b`, `${SCRIPTS}${delimiter}/a${delimiter}/b`],
  ])('over an inherited PYTHONPATH %j, puts the scripts folder first, once, and no empty entry, which Python reads as the working directory', (inherited, pythonPath) => {
    const client = clientOver({ attachPort: 5172 }, { scriptsFolder: SCRIPTS });

    expect(client.programEnvironment()?.({ PYTHONPATH: inherited })).toEqual({ PYTHONPATH: pythonPath, MEDIT_PORT: '5172', PYTHONUNBUFFERED: '1' });
  });
});
