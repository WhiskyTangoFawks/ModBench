import { document, host } from './vscodeHost';
import { symbolsOver } from './symbolsOver';
import { mEditNames, spelledName } from './mEditNames';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import type { MEditClient } from '../../client';

export const RECORD_GUN = '000801:A.esp';
export const recordModA = { name: 'A.esp', origin: 'ModA' };
export const RECORD_GUN_FILE = '/source/ModA/plugin-source/A.esp/Weapons/Gun.json';
export const RECORD_GUN_TEXT = `{\n  "FormKey": "${RECORD_GUN}",\n  "EditorID": "Gun"\n}`;
export const RECORD = { kind: 'record', formKey: RECORD_GUN } as const;
export const MEMBER = `"FormKey": "${RECORD_GUN}"`;
export const AT_MEMBER = { start: { line: 1, character: 2 }, end: { line: 1, character: 2 + MEMBER.length } };
export const AT_FORMKEY = { start: { line: 1, character: 13 }, end: { line: 1, character: 15 + RECORD_GUN.length } };
const RECORD_NAMES = mEditNames((text) => [
  ...text.includes(MEMBER) ? [spelledName('Declaration', text, MEMBER, { record: RECORD_GUN }), spelledName('Record', text, `"${RECORD_GUN}"`, { record: RECORD_GUN, fieldPath: 'FormKey', value: RECORD_GUN })] : [],
]);

export function kind({ text = RECORD_GUN_TEXT, focused, names = RECORD_NAMES, arrange = () => undefined }: { text?: string; focused?: string; names?: Pick<MEditClient, 'getPluginSourceNames'>; arrange?: (client: InMemoryMEditClient) => void } = {}) {
  return symbolsOver({
    names, focusedRecord: () => focused,
    arrange: (client) => {
      client.setQueryAnswer('getRecordOwners', [recordModA]);
      client.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: RECORD_GUN_FILE });
      client.setQueryAnswer('getComparison', null);
      host.holds([document(RECORD_GUN_FILE, text)]);
      arrange(client);
    },
  });
}
