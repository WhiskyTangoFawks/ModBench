import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import type { ModFolder } from '../../instanceAdapter/instanceAdapter';
import { ModStatuses, type StatusSource } from '../modStatuses';
import { state, folderOf, folder, valueOf, instance, hashEntries, statusesLogging } from './modStatusScene';

describe('Mod status (mod-status trace)', () => {
  it('derives no status while the instance holds no repository', async () => {
    const mod = await folderOf('ModA');
    const statuses = statusesLogging();

    statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)], { holdsRepository: false }));

    expect([(await statuses.current()).size, state.asked]).toEqual([0, []]);
  });
  it('derives no status for a change to one mod\'s file while the instance holds no repository', async () => {
    const [a, b] = [await folderOf('A'), await folderOf('B')];
    const statuses = statusesLogging();
    const value = valueOf([{ kind: 'mod', name: 'A' }, { kind: 'mod', name: 'B' }], [folder('mod', 'A', a), folder('mod', 'B', b)], { holdsRepository: false });
    statuses.derive(value);
    await statuses.current();

    statuses.derive(value, { named: [join(b, 'b.dds')], disk: false, before: value });

    expect([(await statuses.current()).size, state.asked]).toEqual([0, []]);
  });
  it('derives a value handed after one that held no repository', async () => {
    const mod = await folderOf('ModA');
    const statuses = statusesLogging();
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);

    statuses.derive({ ...value, holdsRepository: false });
    await statuses.current();
    statuses.derive(value);

    expect([...(await statuses.current()).keys()]).toEqual(['ModA']);
  });
  it('derives a value handed as a derivation ends', async () => {
    const [a, b] = [await folderOf('A'), await folderOf('B')];
    const statuses = statusesLogging();
    const handing = statuses.onDidChange(() => {
      handing.dispose();
      queueMicrotask(() => { statuses.derive(valueOf([{ kind: 'mod', name: 'B' }], [folder('mod', 'B', b)])); });
    });

    statuses.derive(valueOf([{ kind: 'mod', name: 'A' }], [folder('mod', 'A', a)]));
    await statuses.current();

    expect([...(await statuses.current()).keys()]).toEqual(['B']);
  });
  it('of the values handed while one derives, derives the latest alone next', async () => {
    const [a, b, c] = [await folderOf('A'), await folderOf('B'), await folderOf('C')];
    const statuses = statusesLogging();

    statuses.derive(valueOf([{ kind: 'mod', name: 'A' }], [folder('mod', 'A', a)]));
    statuses.derive(valueOf([{ kind: 'mod', name: 'B' }], [folder('mod', 'B', b)]));
    statuses.derive(valueOf([{ kind: 'mod', name: 'C' }], [folder('mod', 'C', c)]));

    expect([[...(await statuses.current()).keys()], state.asked]).toEqual([['C'], ['A', 'C']]);
  });
  describe('derives again only the mods a change touches', () => {
    it.each<{ change: string; changed: (value: StatusSource, b: string) => [StatusSource, { named: string[]; disk: boolean; before: StatusSource }]; derived: string[] }>([
      { change: 'a change that names a file of one mod', changed: (value, b) => [value, { named: [join(b, 'b.dds')], disk: false, before: value }], derived: ['B'] },
      {
        change: 'one mod\'s own files listed anew', derived: ['B'],
        changed: (value, b) => [{ ...value, filesByMod: new Map([['A', value.filesByMod.get('A') ?? []], ['B', [{ relativePath: 'c.dds', sourcePath: join(b, 'c.dds') }]]]) }, { named: [join(b, 'c.dds')], disk: false, before: value }],
      },
      {
        change: 'what an archive of one mod holds', derived: ['B'],
        changed: (value, b) => [{ ...value, archiveContents: new Map([[join(b, 'B.ba2'), { kind: 'unanswered' }]]) }, { named: [], disk: false, before: value }],
      },
      {
        change: 'what an archive a link puts outside its mod\'s folder holds', derived: ['B'],
        changed: (value) => [{ ...value, archiveContents: new Map([['/elsewhere/B.ba2', { kind: 'unanswered' }]]) }, { named: [], disk: false, before: value }],
      },
      {
        change: 'what an archive in no one mod\'s folders holds', derived: ['A', 'B'],
        changed: (value) => [{ ...value, archiveContents: new Map([['/elsewhere/X.ba2', { kind: 'unanswered' }]]) }, { named: [], disk: false, before: value }],
      },
      { change: 'a change to a fact of every mod', changed: (value) => [{ ...value, gameName: 'Skyrim' }, { named: [], disk: false, before: value }], derived: ['A', 'B'] },
      { change: 'a check of the disk', changed: (value) => [value, { named: [], disk: true, before: value }], derived: ['A', 'B'] },
      { change: 'a change that names a file of no one mod, as an installation file is', changed: (value) => [value, { named: ['/downloads/A.7z'], disk: false, before: value }], derived: ['A', 'B'] },
    ])('$change: $derived', async ({ changed, derived }) => {
      const [a, b] = [await folderOf('A'), await folderOf('B')];
      const statuses = statusesLogging();
      const value = valueOf([{ kind: 'mod', name: 'A' }, { kind: 'mod', name: 'B' }], [folder('mod', 'A', a), folder('mod', 'B', b)], {
        filesByMod: new Map([
          ['A', [{ relativePath: 'a.dds', sourcePath: join(a, 'a.dds') }]],
          ['B', [{ relativePath: 'b.dds', sourcePath: join(b, 'b.dds') }, { relativePath: 'B.ba2', sourcePath: '/elsewhere/B.ba2' }]],
        ]),
      });
      statuses.derive(value);
      await statuses.current();
      state.asked.length = 0;

      statuses.derive(...changed(value, b));
      const keys = [...(await statuses.current()).keys()];

      expect([[...state.asked].sort(), keys]).toEqual([derived, ['A', 'B']]);
    });

    it('reads the files of the mod a change names alone, whatever the size of the modlist', async () => {
      const [a, b] = [await folderOf('A'), await folderOf('B')];
      const read: string[] = [];
      class Reading<V> extends Map<string, V> {
        override get(mod: string): V | undefined {
          read.push(mod);
          return super.get(mod);
        }
      }
      const filesByMod = new Reading([['A', [{ relativePath: 'a.dds', sourcePath: join(a, 'a.dds') }]], ['B', [{ relativePath: 'b.dds', sourcePath: join(b, 'b.dds') }]]]);
      const statuses = statusesLogging();
      const value = valueOf([{ kind: 'mod', name: 'A' }, { kind: 'mod', name: 'B' }], [folder('mod', 'A', a), folder('mod', 'B', b)], { filesByMod });
      statuses.derive(value);
      await statuses.current();
      read.length = 0;

      statuses.derive(value, { named: [join(b, 'b.dds')], disk: false, before: value });
      await statuses.current();

      expect([...new Set(read)]).toEqual(['B']);
    });

    it('places a change against the mods\' folders at one cost on a small and a large modlist', async () => {
      const placings = async (count: number): Promise<number> => {
        let placed = 0;
        const names = Array.from({ length: count }, (_, n) => `M${n}`);
        const folders = await Promise.all(names.map((name) => folderOf(name)));
        const counted = names.map((name, n): ModFolder => {
          const { path, ...rest } = folder('mod', name, folders[n] ?? '');
          return { ...rest, get path() { placed++; return path; } };
        });
        const value = valueOf(names.map((name) => ({ kind: 'mod', name })), counted, { entryKey: ({ name }) => { placed++; return name.toLowerCase(); } });
        const statuses = statusesLogging();
        statuses.derive(value);
        await statuses.current();
        placed = 0;

        statuses.derive({ ...value }, { named: [join(folders[0] ?? '', 'a.dds'), '/instance/profiles/Default/plugins.txt'], disk: false, before: value });
        await statuses.current();
        return placed;
      };

      expect(await placings(60)).toBe(await placings(3));
    });

    it('derives every mod after a derivation that failed', async () => {
      const [a, b] = [await folderOf('A'), await folderOf('B')];
      const statuses = statusesLogging();
      const value = valueOf([{ kind: 'mod', name: 'A' }, { kind: 'mod', name: 'B' }], [folder('mod', 'A', a), folder('mod', 'B', b)]);
      state.failingInstallationReads = 1;
      statuses.derive(value);
      await statuses.current().catch(() => undefined);

      statuses.derive(value, { named: [join(b, 'b.dds')], disk: false, before: value });

      expect([...(await statuses.current()).keys()]).toEqual(['A', 'B']);
    });

    it('derives every mod after git could not say what it holds', async () => {
      const [a, b] = [await folderOf('A'), await folderOf('B')];
      let gitFails = true;
      const statuses = new ModStatuses({
        ...instance, foldersHeldWhole: (folders) => (gitFails ? Promise.reject(new Error('git is gone')) : instance.foldersHeldWhole(folders)),
      }, (line) => { state.logged.push(line); }, hashEntries);
      const value = valueOf([{ kind: 'mod', name: 'A' }, { kind: 'mod', name: 'B' }], [folder('mod', 'A', a), folder('mod', 'B', b)]);
      statuses.derive(value);
      await statuses.current();
      gitFails = false;

      statuses.derive(value, { named: [join(b, 'b.dds')], disk: false, before: value });

      expect([...(await statuses.current()).values()].map(({ unreadable }) => unreadable)).toEqual([undefined, undefined]);
    });
  });
});
