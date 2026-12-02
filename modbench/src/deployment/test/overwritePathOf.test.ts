import { describe, expect, it } from 'vitest';

import { overwritePathOf } from '../deployment';

describe('the path in Overwrite that the next deploy links back to a path below the deployment folder', () => {
  it.each([
    ['a file under Data', 'Data/MCM/settings.ini', 'MCM/settings.ini'],
    ['Data in any case', 'data/x.ini', 'x.ini'],
    ['a file at the root', 'f4se_loader.exe', 'Root/f4se_loader.exe'],
    ['a file below a root folder', 'f4se/plugins/x.dll', 'Root/f4se/plugins/x.dll'],
    ['a dot file at the root', '.gitignore', 'Root/.gitignore'],
    ['a file at the root named for a folder of Data', 'Root.ini', 'Root/Root.ini'],
  ])('is %s', (_case, path, inOverwrite) => {
    expect(overwritePathOf(path)).toBe(inOverwrite);
  });

  it.each([
    ['a dot file at the root of Data', 'Data/.hidden'],
    ['a file in a source folder at the root of Data', 'Data/source/x.psc'],
    ['a file in a Root folder under Data', 'Data/Root/x.ini'],
  ])('is none for %s, which deploy would not link back', (_case, path) => {
    expect(overwritePathOf(path)).toBeUndefined();
  });
});

