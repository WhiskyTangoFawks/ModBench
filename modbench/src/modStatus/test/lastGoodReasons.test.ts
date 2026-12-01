import { describe, it, expect } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeManifestIn } from '../../manifestAdapter/manifestAdapter';
import { ModStatuses } from '../modStatuses';
import { state, EMPTY, folderOf, folder, valueOf, instance, hashEntries, statusesLogging } from './modStatusScene';

describe('Mod status (mod-status trace)', () => {
  it('keeps the last good statuses and says in one sentence why when git cannot say what it holds, once in the Output', async () => {
    const [first, second] = [await folderOf('ModA', { 'mine.txt': '' }), await folderOf('ModB', { 'mine.txt': '' })];
    let gitFails = false;
    const statuses = new ModStatuses({
      ...instance, foldersHeldWhole: (folders) => (gitFails ? Promise.reject(new Error('git is gone')) : instance.foldersHeldWhole(folders)),
    }, (line) => { state.logged.push(line); }, hashEntries);
    const value = valueOf([{ kind: 'mod', name: 'ModA' }, { kind: 'mod', name: 'ModB' }], [folder('mod', 'ModA', first), folder('mod', 'ModB', second)]);
    statuses.derive(value);
    await statuses.current();
    gitFails = true;

    statuses.derive(value);
    await statuses.current();
    statuses.derive(value);
    await statuses.current();

    expect([statuses.of('ModA')?.noManifest, statuses.lastGoodReasons(), state.logged]).toEqual([
      true, ['git could not say which folders it holds: git is gone.'], ['[modList] Git could not say which folders it holds: git is gone'],
    ]);
  });
  it('marks every mod\'s status unreadable with the reason while git cannot say what it holds, and reads clean again once it can', async () => {
    const mod = await folderOf('ModA', { 'mine.txt': '' });
    let gitFails = true;
    const statuses = new ModStatuses({
      ...instance, foldersHeldWhole: (folders) => (gitFails ? Promise.reject(new Error('git is gone')) : instance.foldersHeldWhole(folders)),
    }, (line) => { state.logged.push(line); }, hashEntries);
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);

    statuses.derive(value);
    const failing = (await statuses.current()).get('ModA')?.unreadable;
    gitFails = false;
    statuses.derive(value);
    const recovered = (await statuses.current()).get('ModA');

    expect([failing, recovered?.unreadable, recovered?.noManifest, statuses.lastGoodReasons()]).toEqual([
      'git could not say which folders it holds: git is gone', undefined, true, [],
    ]);
  });
  it.each([
    ['which folders it holds whole', { foldersHeldWhole: () => Promise.reject(new Error('git is gone')) }],
    ['which files it holds', { filesHeldByGit: () => Promise.reject(new Error('git is gone')) }],
  ])('says the statuses could not be read, not a last good read, when git fails at the first derive to say %s', async (_what, failing) => {
    const mod = await folderOf('ModA', { 'mine.txt': '' });
    const statuses = new ModStatuses({ ...instance, ...failing }, (line) => { state.logged.push(line); }, hashEntries);

    statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]));
    await statuses.current();

    expect([statuses.unreadMessage(), statuses.of('ModA')]).toEqual(['The statuses could not be read: git could not say which folders it holds: git is gone.', undefined]);
  });
  it('keeps an unreadable mod\'s last good status shown, names it on the message line once in the Output until it reads, and answers it as read', async () => {
    const mod = await folderOf('ModA');
    const statuses = statusesLogging();
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);
    statuses.derive(value);
    await statuses.current();

    await writeFile(join(mod, 'ModA.manifest.json'), '<<<<<<< HEAD\n');
    statuses.derive(value);
    const read = (await statuses.current()).get('ModA');
    const whileUnreadable = [statuses.of('ModA')?.noManifest, statuses.lastGoodReasons()];
    await writeFile(join(mod, 'ModA.manifest.json'), '<<<<<<< HEAD\n');
    statuses.derive(value);
    await statuses.current();
    await writeManifestIn(mod, EMPTY);
    statuses.derive(value);
    await statuses.current();

    const WHY = 'its manifest is not valid JSON at line 1: Unexpected token \'<\', "<<<<<<< HEAD\n" is not valid JSON';
    expect([read?.unreadable, ...whileUnreadable, statuses.lastGoodReasons(), statuses.of('ModA')?.noManifest, state.logged]).toEqual([
      WHY, true, [`the status of "ModA" could not be read: ${WHY}.`],
      [], false, [`[modList] The status of "ModA" could not be read: ${WHY}`],
    ]);
  });
});
