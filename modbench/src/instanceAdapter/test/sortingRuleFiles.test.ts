
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { expectKind } from '../../test/support/expectKind';
import { basename, join } from 'node:path';
import { type InstanceAdapter } from '../instanceAdapter';
import { adapterOver } from '../../test/support/adapterOver';
import { cloneCorpusFixture } from '../../test/support/corpusFixture';
import { implementations, type Subject } from './adapterContract';
import { trashFake } from '../../test/support/trashFake';
import { removeAll } from '../../test/support/removeAll';

vi.mock('vscode', () => fakeVscodeModule());

describe('the MO2 Instance adapter', () => {
  let root: string;
  let adapter: InstanceAdapter;

  beforeEach(() => {
    root = cloneCorpusFixture();
    adapter = adapterOver(root);
  });
  afterEach(async () => {
    await removeAll(root);
  });

  describe('parsed reads', () => {
    describe('LOOT\'s metadata files, at the instance root', () => {
      it('answers each file\'s text, and a file that is not there as absent', async () => {
        await writeFile(join(root, 'masterlist.yaml'), 'plugins: []\n');
        await writeFile(join(root, 'userlist.yaml'), 'plugins: []\n');

        expect((await adapter.reading()).sortingRuleFiles).toEqual({
          masterlist: { path: join(root, 'masterlist.yaml'), kind: 'text', text: 'plugins: []\n' },
          prelude: { path: join(root, 'prelude.yaml'), kind: 'absent' },
          userlist: { path: join(root, 'userlist.yaml'), kind: 'text', text: 'plugins: []\n' },
        });
      });

      it('answers unreadable, with why, for a file that cannot be read as a file', async () => {
        await mkdir(join(root, 'userlist.yaml'));

        const { userlist } = (await adapter.reading()).sortingRuleFiles;

        expect(expectKind(userlist, 'unreadable').reason).toMatch(/EISDIR/);
      });
    });
  });

  describe('the userlist', () => {
    it('is written at the instance root, beside LOOT\'s other files', async () => {
      await adapter.changeUserlist([{ plugin: 'B.esp', after: ['A.esp'] }]);

      expect(await readFile(join(root, 'userlist.yaml'), 'utf8')).toBe('plugins:\n  - name: B.esp\n    after:\n      - A.esp\n');
    });

    it('rejects, writing nothing, when the file cannot be read as a file', async () => {
      await mkdir(join(root, 'userlist.yaml'));

      await expect(adapter.changeUserlist([{ plugin: 'B.esp', after: ['A.esp'] }])).rejects.toThrow(/EISDIR/);
    });

    it('rejects, writing nothing, when the file is not a map of plugins', async () => {
      await writeFile(join(root, 'userlist.yaml'), '- a\n- b\n');

      await expect(adapter.changeUserlist([{ plugin: 'B.esp', after: ['A.esp'] }])).rejects.toThrow(/not a map/);
      expect(await readFile(join(root, 'userlist.yaml'), 'utf8')).toBe('- a\n- b\n');
    });
  });

  describe('the masterlist', () => {
    const names = (sets: readonly (readonly string[])[]): string[][] => sets.map((set) => set.map((path) => basename(path)));

    it('sends each file it replaces to the trash before the write, and leaves an absent or unchanged file alone', async () => {
      await writeFile(join(root, 'masterlist.yaml'), 'my edit');
      await writeFile(join(root, 'prelude.yaml'), 'common: []\n');
      const { trash, sets } = trashFake();

      await adapter.changeMasterlist({ masterlist: 'plugins: []\n', prelude: 'common: []\n' }, trash);
      await rm(join(root, 'masterlist.yaml'));
      await adapter.changeMasterlist({ masterlist: 'plugins: []\n', prelude: 'common: [x]\n' }, trash);

      expect(names(sets)).toEqual([['masterlist.yaml'], ['prelude.yaml']]);
      expect(await readFile(join(root, 'masterlist.yaml'), 'utf8')).toBe('plugins: []\n');
    });

    it('is written whole with the prelude at the instance root, and a second identical write changes nothing', async () => {
      const files = { masterlist: 'plugins: []\n', prelude: 'common: []\n' };

      expect(await adapter.changeMasterlist(files, trashFake().trash)).toEqual({ written: ['masterlist.yaml', 'prelude.yaml'] });
      expect(await adapter.changeMasterlist(files, trashFake().trash)).toEqual({ written: [] });

      expect([await readFile(join(root, 'masterlist.yaml'), 'utf8'), await readFile(join(root, 'prelude.yaml'), 'utf8')]).toEqual(['plugins: []\n', 'common: []\n']);
    });

    it('puts the masterlist back when the prelude cannot be written, so the pair changes together', async () => {
      await writeFile(join(root, 'masterlist.yaml'), 'pinned masterlist');
      await mkdir(join(root, 'prelude.yaml'));

      await expect(adapter.changeMasterlist({ masterlist: 'new masterlist', prelude: 'new prelude' }, trashFake().trash)).rejects.toThrow(/EISDIR/);

      expect(await readFile(join(root, 'masterlist.yaml'), 'utf8')).toBe('pinned masterlist');
    });

    it('hands the trash both files it replaces in one call, and puts both back as they were when the trash takes one and leaves the other', async () => {
      await writeFile(join(root, 'masterlist.yaml'), 'pinned masterlist');
      await writeFile(join(root, 'prelude.yaml'), 'pinned prelude');
      const { trash, sets } = trashFake((path) => (basename(path) === 'prelude.yaml' ? 'the trash failed' : undefined));

      await expect(adapter.changeMasterlist({ masterlist: 'new masterlist', prelude: 'new prelude' }, trash)).rejects.toThrow('the trash failed');

      expect(names(sets)).toEqual([['masterlist.yaml', 'prelude.yaml']]);
      expect([await readFile(join(root, 'masterlist.yaml'), 'utf8'), await readFile(join(root, 'prelude.yaml'), 'utf8')]).toEqual(['pinned masterlist', 'pinned prelude']);
    });

    it('takes the masterlist away again when it was absent and the prelude cannot be written', async () => {
      await mkdir(join(root, 'prelude.yaml'));

      await expect(adapter.changeMasterlist({ masterlist: 'new masterlist', prelude: 'new prelude' }, trashFake().trash)).rejects.toThrow(/EISDIR/);

      await expect(readFile(join(root, 'masterlist.yaml'), 'utf8')).rejects.toThrow(/ENOENT/);
    });
  });
});

describe.each(implementations)('$name holds the order changes\' contract', (implementation) => {
  let subject: Subject;
  let adapter: InstanceAdapter;
  beforeEach(async () => {
    subject = await implementation.subject();
    adapter = subject.adapter;
  });
  afterEach(() => subject.dispose());

  describe('userlist', () => {
    const userlistOf = async () => (await adapter.reading()).sortingRuleFiles.userlist;

    it('makes the userlist when it is absent, and shows it to the next read', async () => {
      expect(await adapter.changeUserlist([{ plugin: 'B.esp', after: ['A.esp'] }])).toEqual({ wrote: true });
      expect(await userlistOf()).toMatchObject({ kind: 'text', text: 'plugins:\n  - name: B.esp\n    after:\n      - A.esp\n' });
    });

    it('writes nothing for a rule the userlist holds', async () => {
      await adapter.changeUserlist([{ plugin: 'B.esp', after: ['A.esp'] }]);
      const held = await userlistOf();

      expect(await adapter.changeUserlist([{ plugin: 'B.esp', after: ['A.esp'] }])).toEqual({ wrote: false });
      expect(await userlistOf()).toEqual(held);
    });

    it('makes no userlist for no rule', async () => {
      expect(await adapter.changeUserlist([])).toEqual({ wrote: false });
      expect(await userlistOf()).toMatchObject({ kind: 'absent' });
    });
  });
});
