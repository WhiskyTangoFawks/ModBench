import { describe, it, expect } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeManifestIn } from '../../manifestAdapter/manifestAdapter';
import { ModStatuses } from '../modStatuses';
import { state, EMPTY, folderOf, folder, valueOf, instance, hashEntries, statusesLogging, readsLogged } from './modStatusScene';

const WHY = 'its manifest is not valid JSON at line 1: Unexpected token \'<\', "<<<<<<< HEAD\n" is not valid JSON';
const GIT_GONE = 'the mod statuses: git could not say which folders it holds: git is gone.';

describe("Mod status's reads (mod-status trace; common.md, States, stories 2 and 6)", () => {
  it('keeps the last good statuses as the rows, and its git read failed later, when git cannot say what it holds, once in the Output', async () => {
    const [first, second] = [await folderOf('ModA', { 'mine.txt': '' }), await folderOf('ModB', { 'mine.txt': '' })];
    let gitFails = false;
    const statuses = new ModStatuses({
      ...instance, foldersHeldWhole: (folders) => (gitFails ? Promise.reject(new Error('git is gone')) : instance.foldersHeldWhole(folders)),
    }, readsLogged(), hashEntries);
    const value = valueOf([{ kind: 'mod', name: 'ModA' }, { kind: 'mod', name: 'ModB' }], [folder('mod', 'ModA', first), folder('mod', 'ModB', second)]);
    statuses.derive(value);
    await statuses.current();
    gitFails = true;

    statuses.derive(value);
    await statuses.current();
    statuses.derive(value);
    const rows = await statuses.current();

    expect([rows.get('ModA')?.unreadable, rows.get('ModA')?.noManifest, statuses.readStates(), state.logged]).toEqual([
      undefined, true, [{ kind: 'failedLater', reason: GIT_GONE, late: false }], ['the mod statuses: git could not say which folders it holds: git is gone'],
    ]);
  });
  it('marks every mod\'s status unreadable with the reason while git cannot say what it holds, and reads clean again once it can', async () => {
    const mod = await folderOf('ModA', { 'mine.txt': '' });
    let gitFails = true;
    const statuses = new ModStatuses({
      ...instance, foldersHeldWhole: (folders) => (gitFails ? Promise.reject(new Error('git is gone')) : instance.foldersHeldWhole(folders)),
    }, readsLogged(), hashEntries);
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);

    statuses.derive(value);
    const failing = (await statuses.current()).get('ModA')?.unreadable;
    gitFails = false;
    statuses.derive(value);
    const recovered = (await statuses.current()).get('ModA');

    expect([failing, recovered?.unreadable, recovered?.noManifest, statuses.readStates()]).toEqual([
      'git could not say which folders it holds: git is gone', undefined, true, [{ kind: 'landed', late: false }],
    ]);
  });
  it.each([
    ['which folders it holds whole', { foldersHeldWhole: () => Promise.reject(new Error('git is gone')) }],
    ['which files it holds', { filesHeldByGit: () => Promise.reject(new Error('git is gone')) }],
  ])('has its git read failed first, not later, when git fails at the first derive to say %s', async (_what, failing) => {
    const mod = await folderOf('ModA', { 'mine.txt': '' });
    const statuses = new ModStatuses({ ...instance, ...failing }, readsLogged(), hashEntries);
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);

    statuses.derive(value);
    await statuses.current();

    expect([statuses.readStates(), statuses.of('ModA')]).toEqual([[{ kind: 'failedFirst', reason: GIT_GONE, late: false }], undefined]);
  });
  it('has no read while the instance holds no repository, though git failed', async () => {
    const mod = await folderOf('ModA', { 'mine.txt': '' });
    const statuses = new ModStatuses({ ...instance, foldersHeldWhole: () => Promise.reject(new Error('git is gone')) }, readsLogged(), hashEntries);
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);
    statuses.derive(value);
    await statuses.current();
    statuses.derive({ ...value, holdsRepository: false });
    await statuses.current();

    expect(statuses.readStates()).toEqual([]);
  });
  it('has a mod\'s read failed first when its status never read', async () => {
    const mod = await folderOf('ModA');
    await writeFile(join(mod, 'ModA.manifest.json'), '<<<<<<< HEAD\n');
    const statuses = statusesLogging();
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);

    statuses.derive(value);
    await statuses.current();

    expect(statuses.readStates()[1]).toEqual({ kind: 'failedFirst', reason: `the status of "ModA": ${WHY}.`, late: false });
  });
  it('tells a mod\'s failed read again once the mod left the instance and came back failing the same way', async () => {
    const mod = await folderOf('ModA');
    await writeFile(join(mod, 'ModA.manifest.json'), '<<<<<<< HEAD\n');
    const statuses = statusesLogging();
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);

    statuses.derive(value);
    await statuses.current();
    statuses.derive(valueOf([], []));
    await statuses.current();

    statuses.derive(value);
    await statuses.current();

    expect(state.logged).toEqual([`the status of "ModA": ${WHY}`, `the status of "ModA": ${WHY}`]);
  });
  it('keeps an unreadable mod\'s last good status shown, its read failed later, once in the Output until it reads, and answers it as read', async () => {
    const mod = await folderOf('ModA');
    const statuses = statusesLogging();
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);
    statuses.derive(value);
    await statuses.current();

    await writeFile(join(mod, 'ModA.manifest.json'), '<<<<<<< HEAD\n');
    statuses.derive(value);
    const read = (await statuses.current()).get('ModA');
    const whileUnreadable = [statuses.of('ModA')?.noManifest, statuses.readStates()];
    await writeFile(join(mod, 'ModA.manifest.json'), '<<<<<<< HEAD\n');
    statuses.derive(value);
    await statuses.current();
    await writeManifestIn(mod, EMPTY);
    statuses.derive(value);
    await statuses.current();

    expect([read?.unreadable, ...whileUnreadable, statuses.readStates(), statuses.of('ModA')?.noManifest, state.logged]).toEqual([
      WHY, true, [{ kind: 'landed', late: false }, { kind: 'failedLater', reason: `the status of "ModA": ${WHY}.`, late: false }],
      [{ kind: 'landed', late: false }], false, [`the status of "ModA": ${WHY}`],
    ]);
  });
});
