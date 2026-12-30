import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import type { MovePlace, SeparatorsPlace } from '../../instanceAdapter/instanceAdapter';
import { refusing } from '../../test/support/fakeInstanceAdapter';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { mo2InstanceHolding } from '../../test/support/instanceOnDisk';
import { trashFake } from '../../test/support/trashFake';
import { holdingUnsaved } from '../../test/support/unsavedFake';
import { heldTexts } from '../../symbolNames/symbolNames';
import { modCommands } from '../modCommands';
import { entryRenameCommands } from '../renameEntry';
import { UNASSIGNED, RADFALL, FIXTURE_ORDER, over, verbs } from './modCommandsScene';

vi.mock('vscode', () => fakeVscodeModule());

describe('a gesture that lands while VS Code holds one of its files unsaved', () => {
  const [ORDER, OTHER_ORDER, META, PUBLISHER_FILE] = ['profiles/Default/modlist.txt', 'profiles/Other/modlist.txt', 'downloads/A.7z.meta', 'compiler_settings.json'];
  const onDisk = () => {
    const { root, adapter } = mo2InstanceHolding({
      [ORDER]: '+A\n+Gone\n-S_separator\n', [OTHER_ORDER]: '+A\n-S_separator\n', 'mods/A/meta.ini': '[General]\ninstallationFile=A.7z\n', 'mods/S_separator/meta.ini': '',
      'downloads/A.7z': 'archive', [META]: '[General]\ninstalled=true\n', [PUBLISHER_FILE]: '{"Include":["mods\\\\A"]}',
    }, { installationFileReader: fakeInstallationFileReader(['a.txt']) });
    const mods = modCommands(adapter);
    return { root, mods, renames: entryRenameCommands({ adapter, client: new InMemoryMEditClient() }) };
  };
  type Commands = ReturnType<typeof onDisk>;
  const { trash } = trashFake();
  const uninstall = ({ mods }: Commands) => mods.uninstallMods(['A'], trash);
  const deleteSeparator = ({ mods }: Commands) => mods.deleteSeparators(['S'], trash);
  const install = ({ mods }: Commands) => mods.installMod({ kind: 'downloadedFile', name: 'A.7z' }, { kind: 'new', name: 'New' }, trash);
  const renameMod = ({ renames }: Commands) => renames.renameMod({ held: heldTexts([]), apply: () => Promise.resolve(undefined) }, 'A', 'B');

  it.each<[string, string, (commands: Commands) => Promise<unknown>, (held: string) => object]>([
    ['a renamed mod\'s line', ORDER, renameMod, (held) => ({ cannotFollow: [`profile "Default"'s modlist.txt: ${held}`] })],
    ['a renamed mod\'s publisher tags', PUBLISHER_FILE, renameMod, (held) => ({ cannotFollow: [`its publisher tags: ${held}`] })],
    ['an uninstalled mod\'s line', ORDER, uninstall, (lineRefusal) => ({ outcome: { landed: [{ name: 'A', lineRefusal }] } })],
    ['an uninstalled mod\'s downloaded file', META, uninstall, (markRefusal) => ({ outcome: { landed: [{ name: 'A', markRefusal }] } })],
    ['an uninstalled mod\'s publisher tags', PUBLISHER_FILE, uninstall, (tagRefusal) => ({ outcome: { landed: [{ name: 'A', tagRefusal }] } })],
    ['a deleted separator\'s line', ORDER, deleteSeparator, (reason) => ({ outcome: { refused: [{ item: { name: 'S' }, reason }] } })],
    ['a deleted separator\'s line in another profile', OTHER_ORDER, deleteSeparator, (held) => ({ outcome: { landed: [{ name: 'S', lineRefusal: `profile "Other"'s modlist.txt: ${held}` }] } })],
    ['a created mod\'s line', ORDER, ({ mods }) => mods.createEmptyMod('New'), (lineRefusal) => ({ lineRefusal })],
    ['an installed mod\'s line', ORDER, install, (lineRefusal) => ({ lineRefusal })],
    ['an installed mod\'s downloaded file', META, install, (downloadedFileRefusal) => ({ downloadedFileRefusal })],
  ])('leaves it behind and does not say nothing was written: %s', async (_name, unsaved, run, left) => {
    const commands = onDisk();
    const file = join(commands.root, unsaved);
    holdingUnsaved(file);

    expect(await run(commands)).toMatchObject({ applied: true, ...left(`VS Code holds unsaved changes to ${file}`) });
  });

  it('says nothing was written of a mod that had no folder to trash, as its line is all it had', async () => {
    const commands = onDisk();
    const file = join(commands.root, ORDER);
    holdingUnsaved(file);

    expect(await commands.mods.uninstallMods(['Gone'], trash)).toEqual({ applied: true, outcome: { landed: [], refused: [
      { item: { name: 'Gone' }, reason: `Nothing was written: VS Code holds unsaved changes to ${file}. Save or revert them first.` },
    ] } });
  });
});

describe('the mod commands refuse the whole selection once when the adapter refuses the write', () => {
  const place: MovePlace = { kind: 'ungrouped' };
  const separatorsPlace: SeparatorsPlace = { kind: 'modOrder' };

  it.each([
    ['setModsEnabled', (c: ReturnType<typeof over>['commands']) => c.setModsEnabled(['Harder VATS', 'ENBoost'], true)],
    ['moveMods', (c: ReturnType<typeof over>['commands']) => c.moveMods(['Harder VATS', 'ENBoost'], place, 'losing')],
    ['moveSeparators', (c: ReturnType<typeof over>['commands']) => c.moveSeparators([UNASSIGNED, RADFALL], separatorsPlace, 'losing')],
    ['insertSeparator', (c: ReturnType<typeof over>['commands']) => c.insertSeparator('New Section', { kind: 'mod', name: 'ENBoost' })],
  ])('%s', async (_, run) => {
    const { fake, commands } = over(FIXTURE_ORDER, { refusals: refusing('changeModOrder', 'ENOENT: no such file') });

    expect(await run(commands)).toEqual({ applied: false, refusal: 'ENOENT: no such file' });
    expect(verbs(fake.calls)).toEqual(['changeModOrder']);
  });
});
