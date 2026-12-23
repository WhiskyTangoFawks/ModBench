
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { join } from 'node:path';
import { type InstanceAdapter } from '../instanceAdapter';
import { mo2InstanceHolding, type HeldInstance } from '../../test/support/instanceOnDisk';
import { adapterOver } from '../../test/support/adapterOver';
import { assertOnlyChanged, cloneCorpusFixture, snapshotTree } from '../../test/support/corpusFixture';
import { implementations, type Subject } from './adapterContract';
import { removeAll } from '../../test/support/removeAll';

vi.mock('vscode', () => fakeVscodeModule());

const INI = 'ModOrganizer.ini';

const text = (root: string, relative: string): Promise<string> => readFile(join(root, relative), 'utf8');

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
    describe('the reads beside the reading', () => {
      it('answers the profile the settings select now, not the one a read before did', async () => {
        const before = await adapter.activeProfile();
        await writeFile(join(root, INI), (await text(root, INI)).replace('selected_profile=@ByteArray(Default)', 'selected_profile=@ByteArray(Other)'));

        expect([before, await adapter.activeProfile()]).toEqual(['Default', 'Other']);
      });
    });

    it('answers every profile, and no stray file beside them', async () => {
      await writeFile(join(root, 'profiles', 'stray.txt'), '');

      expect((await adapter.reading()).profiles).toEqual(['Default', 'Secondary']);
    });

    it('answers a profile folder that is a link to a folder, and no link to a file or to nothing', async () => {
      await mkdir(join(root, 'elsewhere', 'Linked'), { recursive: true });
      await symlink(join(root, 'elsewhere', 'Linked'), join(root, 'profiles', 'Linked'));
      await writeFile(join(root, 'elsewhere', 'file'), '');
      await symlink(join(root, 'elsewhere', 'file'), join(root, 'profiles', 'FileLink'));
      await symlink(join(root, 'nowhere'), join(root, 'profiles', 'Broken'));

      const { profiles, linkNotes } = await adapter.reading();

      expect([...profiles].sort()).toEqual(['Default', 'Linked', 'Secondary']);
      expect(linkNotes).toEqual([expect.stringContaining(join(root, 'profiles', 'Broken'))]);
    });

    it('answers no profiles when the instance has none', async () => {
      await removeAll(join(root, 'profiles'));

      expect(await adapter.profiles()).toEqual([]);
    });
  });

  describe('the selected profile', () => {
    it('selects a profile, touching the settings alone', async () => {
      const before = await snapshotTree(root);

      expect(await adapter.selectProfile('Secondary')).toEqual({ wrote: true });

      assertOnlyChanged(before, await snapshotTree(root), new Set([INI]));
      expect(await adapter.activeProfile()).toBe('Secondary');
    });

    it('serializes concurrent selections, so the last one issued is the selected one', async () => {
      const [first, second] = await Promise.all([adapter.selectProfile('Secondary'), adapter.selectProfile('Default')]);

      expect([first, second]).toEqual([{ wrote: true }, { wrote: true }]);
      expect(await adapter.activeProfile()).toBe('Default');
    });

    it('rejects when the settings cannot be read', async () => {
      await rm(join(root, INI));

      await expect(adapter.selectProfile('Secondary')).rejects.toThrow(/ENOENT/);
    });

    it('writes nothing when the profile is already selected, not rewriting an unwrapped value', async () => {
      await writeFile(join(root, INI), '[General]\r\ngameName=Fallout 4\r\nselected_profile=Default\r\n');
      const before = await text(root, INI);

      expect(await adapter.selectProfile('Default')).toEqual({ wrote: false });

      expect(await text(root, INI)).toBe(before);
    });
  });
});

const SETTINGS = String.raw`[General]
gameName=Fallout 4
selected_profile=@ByteArray(Default)
gamePath=@ByteArray(Z:\\\\path\\to\\Stock Game Folder)

[Settings]
language=en
`.replaceAll('\n', '\r\n');

const withSettings = (text: string): HeldInstance => mo2InstanceHolding({ 'ModOrganizer.ini': text });

describe('the selected profile ModOrganizer.ini names', () => {
  it('unwraps an @ByteArray(...) value', async () => {
    expect(await withSettings(SETTINGS).adapter.activeProfile()).toBe('Default');
  });

  it('reads a plain (non-@ByteArray) value', async () => {
    expect(await withSettings('[General]\r\ngameName=Fallout 4\r\nselected_profile=My Profile\r\n').adapter.activeProfile()).toBe('My Profile');
  });

  it('throws a message naming the missing key when the key is absent', async () => {
    await expect(withSettings('[General]\r\ngameName=Fallout 4\r\n').adapter.activeProfile()).rejects.toThrow(/missing selected_profile/);
  });
});

describe('section-aware lookup', () => {
  it('does not find a key that exists only in another section', async () => {
    await expect(withSettings('[General]\r\ngameName=Fallout 4\r\n[Settings]\r\nselected_profile=Wrong\r\n').adapter.activeProfile())
      .rejects.toThrow(/missing selected_profile/);
  });
});

describe('the selected profile written to ModOrganizer.ini, every other byte kept', () => {
  it.each(['a,b', 'back\\slash', 'say "hi"', ' padded '])('writes %j so that readSelectedProfile reads it back', async (name) => {
    const { adapter } = withSettings(SETTINGS);
    await adapter.selectProfile(name);
    expect(await adapter.activeProfile()).toBe(name);
  });

  it('rewrites only the selected_profile value, preserving every other byte', async () => {
    const { adapter, text } = withSettings(SETTINGS);
    await adapter.selectProfile('Secondary');
    expect(await text('ModOrganizer.ini')).toBe(SETTINGS.replace('@ByteArray(Default)', '@ByteArray(Secondary)'));
  });

  it('is a no-op (identical bytes) when setting the current profile', async () => {
    const { adapter, text } = withSettings(SETTINGS);
    expect(await adapter.selectProfile('Default')).toEqual({ wrote: false });
    expect(await text('ModOrganizer.ini')).toBe(SETTINGS);
  });

  it('throws a message naming the missing key when selected_profile is absent', async () => {
    await expect(withSettings('[General]\r\ngameName=Fallout 4\r\n').adapter.selectProfile('X')).rejects.toThrow(/missing selected_profile/);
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

  describe('profile', () => {
    it('shows the profile it selected to the next read, and writes nothing for the one selected', async () => {
      expect(await adapter.selectProfile('Default')).toEqual({ wrote: false });
      expect(await adapter.selectProfile('Other')).toEqual({ wrote: true });
      expect((await adapter.reading()).profile).toBe('Other');
    });
  });
});
