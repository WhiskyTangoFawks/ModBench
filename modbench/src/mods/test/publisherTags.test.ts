import { describe, it, expect, vi } from 'vitest';
import { seen, answers } from '../../test/support/modsVscode';
import { join } from 'node:path';
import { AgentCall } from '../../drivingLib/agentGesture';
import { refusing } from '../../test/support/fakeInstanceAdapter';
import { progressSteps } from '../../test/support/recordedProgress';
import { tagging, modM, modN, fileA, fileB, folderTextures, rowsOf } from './publisherTagScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const origin = { kind: 'mod', name: 'M' } as const;

const tagChange = (change: 'add' | 'remove', tag: string, ...paths: string[]) => ({ verb: 'changePublisherTag', change, tag, paths });

const inModM = (relativePath: string) => join('/instance/mods/M', relativePath);

const picking = (label: string | undefined): void => { answers.createdQuickPick = (items) => items.find((item) => item.label === label); };

const offered = (): string[] | undefined => seen.createdQuickPicks.at(-1)?.items.map(({ label }) => label);

describe('add publisher tag (publishing.md, Publisher tags, story 2)', () => {
  it('offers every declared tag over mods, and adds the picked one to every selected mod', async () => {
    const view = await tagging();
    picking('Always Enabled');
    const [m, n, a] = await rowsOf(view, [modM, modN, fileA]);

    await view.run('modbench.mod.addPublisherTag', m, [m, n, a]);

    expect(offered()).toEqual(['Include', 'Ignore', 'Always Enabled']);
    expect(view.adapter.calls).toEqual([tagChange('add', 'Always Enabled', '/instance/mods/M', '/instance/mods/N')]);
    expect(progressSteps).toEqual(['progress opens on modbench.modList', 'progress closes']);
  });

  it('offers only the tags that mark paths over files and folders, and adds to the files and folders alone', async () => {
    const view = await tagging();
    picking('Ignore');
    const [a, textures, m] = await rowsOf(view, [fileA, folderTextures, modM]);

    await view.run('modbench.mod.addPublisherTag', a, [a, textures, m]);

    expect(offered()).toEqual(['Include', 'Ignore']);
    expect(view.adapter.calls).toEqual([tagChange('add', 'Ignore', inModM('a.dds'), inModM('textures'))]);
  });

  it('takes the view\'s selection from the palette', async () => {
    const view = await tagging();
    picking('Include');
    view.view.selectRows(await rowsOf(view, [fileB]));

    await view.run('modbench.mod.addPublisherTag');

    expect(view.adapter.calls).toEqual([tagChange('add', 'Include', inModM('b.dds'))]);
  });

  it('changes nothing on Esc', async () => {
    const view = await tagging();

    await view.run('modbench.mod.addPublisherTag', await modM(view));

    expect([view.adapter.calls, view.reporter.reports]).toEqual([[], []]);
  });

  it('names each refused row and why, and nothing for those that landed', async () => {
    const view = await tagging({}, { outsideInstance: new Set([inModM('a.dds')]) });
    picking('Include');
    const [a, b] = await rowsOf(view, [fileA, fileB]);

    await view.run('modbench.mod.addPublisherTag', a, [a, b]);

    expect(view.reporter.reports).toEqual([
      { severity: 'error', message: 'Could not add Include on 1 of 2 file and folder rows.', detail: '"M/a.dds" (It is outside the instance.)' },
    ]);
  });

  it('reports a refusal of the whole selection', async () => {
    const view = await tagging({}, { refusals: refusing('changePublisherTag', 'compiler_settings.json is not JSON') });
    picking('Include');

    await view.run('modbench.mod.addPublisherTag', await modM(view));

    expect(view.reporter.reports).toEqual([{ severity: 'error', message: 'Failed to add Include.', detail: 'compiler_settings.json is not JSON' }]);
  });

  it('takes an agent\'s rows and tag without a pick', async () => {
    const view = await tagging();

    await view.run('modbench.mod.addPublisherTag', new AgentCall(
      [{ kind: 'mod', name: 'M' }, { kind: 'file', origin, relativePath: 'textures' }], { tag: 'Include' }));

    expect(seen.createdQuickPicks).toEqual([]);
    expect(view.adapter.calls).toEqual([tagChange('add', 'Include', '/instance/mods/M', inModM('textures'))]);
  });
});

describe('remove publisher tag (publishing.md, Publisher tags, story 2)', () => {
  it('offers only the tags the selection holds, in the publisher\'s order, and removes the picked one from every selected row', async () => {
    const view = await tagging();
    picking('Include');
    const [textures, a, b] = await rowsOf(view, [folderTextures, fileA, fileB]);

    await view.run('modbench.mod.removePublisherTag', textures, [textures, a, b]);

    expect(offered()).toEqual(['Include', 'Ignore']);
    expect(view.adapter.calls).toEqual([tagChange('remove', 'Include', inModM('textures'), inModM('a.dds'), inModM('b.dds'))]);
  });

  it('offers nothing, and changes nothing, over rows that hold no tag', async () => {
    const view = await tagging();
    const b = await fileB(view);

    await view.run('modbench.mod.removePublisherTag', b, [b]);

    expect(seen.createdQuickPicks).toEqual([]);
    expect(view.adapter.calls).toEqual([]);
  });
});
