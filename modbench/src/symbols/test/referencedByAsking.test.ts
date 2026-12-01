import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { document, host, Location, Range, TreeItem, Uri, type ShownInput } from './vscodeHost';
import { symbolsOver } from './symbolsOver';
import { mEditNames, spelledName } from './mEditNames';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { comparisonOf } from '../../test/support/comparison';
import { present } from '../../ports/present';
import { DATA_DIRECTORY_ORIGIN } from '../../wire/pluginAddress';
import { changeNamesPlugin } from '../../test/support/says';
import { TARGET, reference, indexed, listOf } from './referrerListScene';

const ASKING_GUN = '000801:A.esp';
const ASKING_GUN_FILE = '/source/ModA/plugin-source/A.esp/Gun.json';
const ASKING_GUN_TEXT = `{\n\n\n   "${ASKING_GUN}" }`;
const ANCHOR = new Location(Uri.file(ASKING_GUN_FILE), new Range(3, 3, 3, 5 + ASKING_GUN.length));
const moved = () => new Location(Uri.file(ASKING_GUN_FILE), new Range(9, 15, 9, 15));
const IN_ACTIVE_OR_COMPILED = 'getReferencesInActiveOrCompiledPlugins';

function asking(arrange: (client: InMemoryMEditClient) => void = () => undefined) {
  const made = symbolsOver({
    focusedRecord: () => ASKING_GUN,
    names: mEditNames((text) => (text === ASKING_GUN_TEXT ? [spelledName('Record', text, `"${ASKING_GUN}"`, { record: ASKING_GUN, fieldPath: 'FormKey', value: ASKING_GUN })] : [])),
    arrange: (client) => {
      client.setQueryAnswer('getComparison', comparisonOf(ASKING_GUN, [{ plugin: 'A.esp', origin: DATA_DIRECTORY_ORIGIN, isWinner: true, editorId: 'Gun' }]));
      client.setQueryAnswer('getRecordOwners', [{ name: 'A.esp', origin: 'ModA' }]);
      client.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: ASKING_GUN_FILE });
      client.setQueryAnswer(IN_ACTIVE_OR_COMPILED, [{
        formKey: '000900:A.esp', plugin: 'A.esp', origin: 'ModA', fieldPath: 'Keywords[0]', recordType: 'weap', recordTypeName: 'Weapon', editorId: 'Rifle',
      }]);
      host.holds([document(ASKING_GUN_FILE, ASKING_GUN_TEXT)]);
      arrange(client);
    },
  });
  const referencesAsked = () => made.client.calls.filter(({ method }) => method.startsWith('getReferences')).map(({ method, args }) => [method, ...args]);
  const ask = async (): Promise<ShownInput | undefined> => {
    const shown = host.referencesShown.length;
    await host.run('modbench.symbol.referencedBy');
    return host.referencesShown.slice(shown).at(-1);
  };
  return { ...made, referencesAsked, ask };
}

const rowsOf = async (input: ShownInput | undefined) => {
  const rows = (await present(input, 'the list shown').resolve()).provider.getChildren();
  return Array.isArray(rows) ? rows.filter((row): row is TreeItem => row instanceof TreeItem) : [];
};

describe('Referenced By on a record, answered in VS Code\'s References view (editor-referenced-by.md, Asking)', () => {
  it('shows the record\'s list, titled by its EditorID and anchored at its FormKey in its document', async () => {
    const input = await asking().ask();

    expect([input?.title, input?.location, (await rowsOf(input)).map((row) => row.label)]).toEqual(['Referenced By: Gun', ANCHOR, ['Rifle']]);
  });

  it('reads the list only when the view resolves it, and again on each refresh, wherever the view moves its anchor', async () => {
    const { ask, referencesAsked } = asking();
    const input = present(await ask(), 'the list shown');
    expect(referencesAsked()).toEqual([]);

    await input.resolve();
    const refreshed = input.with(moved());
    await refreshed.resolve();

    expect(referencesAsked()).toEqual([[IN_ACTIVE_OR_COMPILED, ASKING_GUN], [IN_ACTIVE_OR_COMPILED, ASKING_GUN]]);
    expect(refreshed.title).toBe(input.title);
  });

  it('gives each list its own rows, so the same record asked about again shows collapsed, and the view\'s refresh keeps what was expanded', async () => {
    const { ask } = asking();
    const first = present(await ask(), 'the first list');
    const again = present(await ask(), 'the list asked for again');
    const refreshed = first.with(moved());
    const idsOf = async (input: ShownInput): Promise<unknown[]> => (await rowsOf(input)).map((row): unknown => Reflect.get(row, 'id'));

    expect(await idsOf(again)).not.toEqual(await idsOf(first));
    expect(await idsOf(refreshed)).toEqual(await idsOf(first));
  });

  it('is refused, saying why, when the record has no place in a document', async () => {
    const { ask, reporter } = asking((client) => { client.setQueryAnswer('getCopyDocument', null); });

    expect(await ask()).toBeUndefined();
    expect(reporter.reports).toEqual([{ severity: 'error', message: `Could not list what references ${ASKING_GUN}.`, detail: 'A.esp (ModA) holds no 000801:A.esp.' }]);
  });
});

describe('the Referenced By list — states', () => {
  it('is a snapshot of the references in the active and compiled plugins: mEdit is asked once, however often the view asks for rows and whatever changes after', async () => {
    const { client, children } = await listOf(indexed([reference({ formKey: '000002:Fallout4.esm' })]));
    changeNamesPlugin(client, { name: '', origin: '' });
    children();
    children();
    expect(client.calls.filter((c) => c.method.startsWith('getReferences'))).toEqual([{ method: 'getReferencesInActiveOrCompiledPlugins', args: [TARGET] }]);
  });
});
