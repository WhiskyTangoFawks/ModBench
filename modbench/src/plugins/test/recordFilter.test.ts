import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { host, Uri } from './vscodeHost';
import { pluginsOver, settle } from './pluginsOver';
import type { InMemoryMEditClient } from '../../client/test/InMemoryMEditClient';
import { settled } from '../../test/support/eventually';
import { handedOff, pluginReads } from './handedOff';

const ARMOR_SQL = 'SELECT form_key FROM "armo"';
const APPLY = ['modbench.record.filter', '$(play) Apply as Filter'];
const CLEAR = ['modbench.record.clearFilter', '$(check) Active — click to clear'];

function lensing() {
  const made = pluginsOver();
  made.client.setQueryAnswer('setFilter', null);
  made.client.setQueryAnswer('clearFilter', null);
  made.client.setQueryAnswer('getActiveFilter', null);
  const inForce = async (sql: string) => {
    host.files.set('filter.sql', sql);
    host.picks((labels) => labels[0]);
    made.client.setQueryAnswer('getActiveFilter', { sql, source: 'filter.sql' });
    await host.run('modbench.record.filter');
  };
  const lensOn = (text: string) => host.lenses(text).map(({ command }) => [command?.command, command?.title]);
  return { ...made, inForce, lensOn };
}

const UNTITLED = Uri.parse('untitled:Untitled-1');
const TEST_PLUGIN = { name: 'Test.esp', origin: 'ModA' };
const rowsChanged = (keys: string[] = []) => [{ plugin: TEST_PLUGIN, keys }];
const documentAt = (name: string, sql = ARMOR_SQL) => { host.files.set(name, sql); return Uri.file(`/workspace/${name}`); };
const picked = () => host.quickPicks.map(({ items }) => items);

let clearedAt = 0;

function clears(client: InMemoryMEditClient, source: string): void {
  client.setQueryAnswer('getFilterCleared', { source, reason: 'Conversion Error', sequence: ++clearedAt });
  client.change(undefined);
}

function wholeRedraws(made: ReturnType<typeof pluginsOver>): () => number {
  const redrawn: unknown[] = [];
  made.view().treeDataProvider.onDidChangeTreeData?.((changed) => redrawn.push(changed));
  return () => redrawn.filter((changed) => changed === undefined).length;
}

describe('the code lens on a SQL document', () => {
  it('offers to apply a SQL document as the filter, naming the document', () => {
    lensing();

    expect(host.lenses(ARMOR_SQL, '/scripts/armor.sql').map(({ command }) => [command?.command, command?.title, command?.arguments])).toEqual([[...APPLY, [Uri.file('/scripts/armor.sql')]]]);
  });

  it.each([
    ['clears the filter on the document whose SQL is in force', ARMOR_SQL, ARMOR_SQL, CLEAR],
    ['offers to apply a document whose SQL differs from the filter in force', 'SELECT form_key FROM "weap"', ARMOR_SQL, APPLY],
    ['ignores leading and trailing whitespace when comparing SQL', `  ${ARMOR_SQL}  `, `\n${ARMOR_SQL}\n`, CLEAR],
  ])('%s', async (_case, inForce, text, expected) => {
    const lens = lensing();
    await lens.inForce(inForce);

    expect(lens.lensOn(text)).toEqual([expected]);
  });

  it('offers to apply again once no filter is in force', async () => {
    const lens = lensing();
    await lens.inForce(ARMOR_SQL);
    lens.client.setQueryAnswer('getActiveFilter', null);

    await host.run('modbench.record.clearFilter');

    expect(lens.lensOn(ARMOR_SQL)).toEqual([APPLY]);
  });
});

describe('the record filter, from the commands that set and clear it', () => {
  function filtering() {
    const made = pluginsOver();
    const { client } = made;
    client.setQueryAnswer('setFilter', null);
    client.setQueryAnswer('clearFilter', null);
    const redraws = wholeRedraws(made);
    return {
      client, redraws,
      reporter: made.reporter('recordFilter'),
      description: () => made.view().description,
      lensOn: (sql: string) => host.lenses(sql)[0]?.command?.command,
      filterActive: () => host.context('modbench.record.filterActive'),
      pluginReadsAre: (count: number) => settled(() => { expect(pluginReads(client)).toBe(count); }),
      filter: (source?: unknown) => host.run('modbench.record.filter', ...(source === undefined ? [] : [source])),
      clearFilter: () => host.run('modbench.record.clearFilter'),
      setCalls: () => client.calls.filter((call) => call.method === 'setFilter'),
      activeFilterReads: () => client.calls.filter((call) => call.method === 'getActiveFilter').length,
      holds: (source: string) => client.setQueryAnswer('getActiveFilter', { sql: ARMOR_SQL, source }),
    };
  }

  describe('modbench.record.filter, from the picker', () => {
    it('lists the workspace\'s .sql files and no other, then New filter… last', async () => {
      const { filter } = filtering();
      host.files.set('armor.sql', ARMOR_SQL).set('notes.py', '').set('weapons.sql', '');

      await filter();

      expect(picked()).toEqual([['armor.sql', 'weapons.sql', '$(add) New filter…']]);
    });

    it('applies nothing on Esc', async () => {
      const view = filtering();
      host.files.set('armor.sql', ARMOR_SQL);

      await view.filter();

      expect(view.setCalls()).toEqual([]);
      expect(view.description()).toBeUndefined();
      expect(view.filterActive()).toEqual([]);
      expect(view.redraws()).toBe(0);
    });

    it('applies a picked file\'s SQL, named by the file, and re-reads the records and the matching plugins', async () => {
      const view = filtering();
      host.files.set('armor.sql', ARMOR_SQL);
      host.picks((labels) => labels[0]);
      await handedOff(view.client);
      const before = view.redraws();
      view.holds('armor.sql');

      await view.filter();

      expect(view.setCalls()).toEqual([{ method: 'setFilter', args: [{ sql: ARMOR_SQL, source: 'armor.sql' }] }]);
      expect(view.description()).toBe('records: armor.sql');
      expect(view.lensOn(ARMOR_SQL)).toBe('modbench.record.clearFilter');
      expect(view.filterActive()).toEqual([true]);
      expect(view.redraws()).toBeGreaterThan(before);
      await view.pluginReadsAre(1);
    });

    it('opens an untitled SQL document for New filter…, and applies nothing', async () => {
      const view = filtering();
      host.picks((labels) => labels.at(-1));

      await view.filter();

      expect(host.opened).toEqual([{ language: 'sql' }]);
      expect(host.shown).toEqual([expect.objectContaining({ uri: UNTITLED })]);
      expect(view.setCalls()).toEqual([]);
      expect(view.description()).toBeUndefined();
    });
  });

  describe('modbench.record.filter, from a document', () => {
    it('applies the document\'s text, named by the document, without asking', async () => {
      const view = filtering();
      view.holds('Untitled-1');

      await view.filter(documentAt('Untitled-1'));

      expect(picked()).toEqual([]);
      expect(view.setCalls()).toEqual([{ method: 'setFilter', args: [{ sql: ARMOR_SQL, source: 'Untitled-1' }] }]);
      expect(view.description()).toBe('records: Untitled-1');
    });

    it('reports a refused set and shows what mEdit holds', async () => {
      const view = filtering();
      view.client.setQueryAnswer('setFilter', 'Filter SQL must return a form_key column');
      view.holds('older.sql');

      await view.filter(documentAt('Untitled-1', 'SELECT editor_id FROM "npc_"'));

      expect(view.reporter.reports).toEqual([
        { severity: 'error', message: 'Filter failed — Filter SQL must return a form_key column', detail: undefined },
      ]);
      expect(view.description()).toBe('records: older.sql');
    });

    it('reports a read of what mEdit holds that fails after a set that succeeded, and keeps the view', async () => {
      const view = filtering();
      view.client.setQueryFailure('getActiveFilter', { failed: 'refused', refusal: 'boom' });

      await view.filter(documentAt('Untitled-1'));

      expect(view.reporter.reports).toEqual([{ severity: 'error', message: 'Could not read the record filter', detail: 'boom' }]);
      expect(view.description()).toBeUndefined();
      expect(view.filterActive()).toEqual([]);
    });
  });

  describe('a record filter the record index could not apply again', () => {
    const warned = [{ severity: 'warning', message: 'The record filter a was cleared', detail: 'Conversion Error' }];

    async function showingA() {
      const view = filtering();
      view.holds('a');
      await view.filter(documentAt('a'));
      return { ...view, before: view.redraws() };
    }

    it('shows what mEdit holds, re-reads the records, and warns naming the source and the reason', async () => {
      const view = await showingA();
      view.client.setQueryAnswer('getActiveFilter', null);

      clears(view.client, 'a');

      await settled(() => { expect(view.reporter.reports).toEqual(warned); });
      expect(view.description()).toBeUndefined();
      expect(view.lensOn(ARMOR_SQL)).toBe('modbench.record.filter');
      expect(view.filterActive()).toEqual([true, false]);
      expect(view.redraws()).toBeGreaterThan(view.before);
    });

    it('keeps a newer filter mEdit holds, and only logs a clearing of an older one', async () => {
      const view = await showingA();
      view.client.setQueryAnswer('getActiveFilter', { sql: ARMOR_SQL, source: 'a' });

      clears(view.client, 'older.sql');

      await settled(() => {
        expect(view.reporter.shownFailures).toEqual([
          { severity: 'warning', message: 'The record filter older.sql was cleared', detail: 'Conversion Error' },
        ]);
      });
      expect(view.description()).toBe('records: a');
      expect(view.reporter.reports).toEqual([]);
    });

    it('warns when the clearing of another source leaves the view without the filter it showed', async () => {
      const view = await showingA();
      view.client.setQueryAnswer('getActiveFilter', null);

      clears(view.client, 'older.sql');

      await settled(() => {
        expect(view.reporter.reports).toEqual([
          { severity: 'warning', message: 'The record filter older.sql was cleared', detail: 'Conversion Error' },
        ]);
      });
      expect(view.description()).toBeUndefined();
    });

    it('reports a clearing once however often the change says everything, and again when its content differs, whatever its sequence', async () => {
      const view = await showingA();
      view.client.setQueryAnswer('getActiveFilter', null);
      view.client.setQueryAnswer('getFilterCleared', { source: 'a', reason: 'Conversion Error', sequence: 9 });
      view.client.change(undefined);
      await settled(() => { expect(view.reporter.reports).toEqual(warned); });

      view.client.setQueryAnswer('getFilterCleared', { source: 'a', reason: 'Conversion Error', sequence: 12 });
      view.client.change(undefined);
      await settle();
      expect(view.reporter.reports).toEqual(warned);

      view.client.setQueryAnswer('getFilterCleared', { source: 'a', reason: 'Another error', sequence: 1 });
      view.client.change(undefined);

      await settled(() => { expect(view.reporter.reports).toHaveLength(2); });
    });

    it('shows no filter when the clearing outruns the reply to the set it clears', async () => {
      const view = filtering();
      let replied!: (error: string | null) => void;
      view.client.setQueryAnswerOnce('setFilter', new Promise<string | null>((resolve) => { replied = resolve; }));
      view.client.setQueryAnswer('getActiveFilter', null);
      const applying = view.filter(documentAt('a'));
      await settled(() => { expect(view.setCalls()).toHaveLength(1); });
      clears(view.client, 'a');
      await settled(() => { expect(view.reporter.reports).toEqual(warned); });
      replied(null);
      await applying;

      await settled(() => { expect(view.filterActive()).toEqual([false, false]); });
      expect(view.description()).toBeUndefined();
    });
  });

  describe('a change of everything', () => {
    it('shows what mEdit holds, and says nothing, since the reason a filter was cleared is read apart from it', async () => {
      const view = filtering();
      view.holds('a');
      await view.filter(documentAt('a'));
      view.client.setQueryAnswer('getActiveFilter', null);

      view.client.change(undefined);

      await settled(() => { expect(view.description()).toBeUndefined(); });
      expect(view.reporter.reports).toEqual([]);
    });

    it('does not ask for the filter again when the change names plugins', async () => {
      const view = filtering();
      view.holds('a');
      await view.filter(documentAt('a'));

      view.client.change(rowsChanged());
      await settle();

      expect(view.activeFilterReads()).toBe(1);
    });
  });

  describe('overlapping applies', () => {
    it('shows what mEdit holds when the earlier apply\'s reply arrives last', async () => {
      const view = filtering();
      let repliedToA!: (error: string | null) => void;
      view.client.setQueryAnswerOnce('setFilter', new Promise<string | null>((resolve) => { repliedToA = resolve; }));
      view.holds('b');
      const applyingA = view.filter(documentAt('a'));
      await settled(() => { expect(view.setCalls()).toHaveLength(1); });
      view.client.setQueryAnswerOnce('setFilter', null);
      await view.filter(documentAt('b'));

      repliedToA(null);
      await applyingA;

      expect(view.description()).toBe('records: b');
    });

    it('shows the later read when an earlier read of what mEdit holds is handled after it', async () => {
      const view = filtering();
      let readForA!: (held: { sql: string; source: string }) => void;
      view.client.setQueryAnswerOnce('getActiveFilter', new Promise((resolve) => { readForA = resolve; }));
      view.holds('b');
      const applyingA = view.filter(documentAt('a'));
      await settled(() => { expect(view.activeFilterReads()).toBe(1); });
      await view.filter(documentAt('b'));

      readForA({ sql: ARMOR_SQL, source: 'a' });
      await applyingA;

      expect(view.description()).toBe('records: b');
    });

    it('shows the new copy when the clearing of the old copy of the same source arrives during the re-apply', async () => {
      const view = filtering();
      view.holds('a');
      await view.filter(documentAt('a'));
      let replied!: (error: string | null) => void;
      view.client.setQueryAnswerOnce('setFilter', new Promise<string | null>((resolve) => { replied = resolve; }));
      const reapplying = view.filter(documentAt('a'));
      await settled(() => { expect(view.setCalls()).toHaveLength(2); });

      clears(view.client, 'a');
      await settled(() => { expect(view.activeFilterReads()).toBe(2); });
      replied(null);
      await reapplying;

      expect(view.description()).toBe('records: a');
    });
  });

  describe('modbench.record.clearFilter', () => {
    const applied = async () => {
      const view = filtering();
      view.holds('a');
      await handedOff(view.client);
      const contexts = view.filterActive().length;
      await view.filter(documentAt('a'));
      return { ...view, before: view.redraws(), filterActive: () => view.filterActive().slice(contexts) };
    };

    it('shows no filter and re-reads the records, as a set does', async () => {
      const view = await applied();
      view.client.setQueryAnswer('getActiveFilter', null);

      await view.clearFilter();

      expect(view.client.calls).toContainEqual({ method: 'clearFilter', args: [] });
      expect(view.description()).toBeUndefined();
      expect(view.lensOn(ARMOR_SQL)).toBe('modbench.record.filter');
      expect(view.filterActive()).toEqual([true, false]);
      expect(view.redraws()).toBeGreaterThan(view.before);
    });

    it('re-reads the matching plugins, as a set does', async () => {
      const view = await applied();
      await view.pluginReadsAre(1);

      await view.clearFilter();

      await view.pluginReadsAre(2);
    });

    it('reports a refused clear and keeps showing the filter', async () => {
      const view = await applied();
      view.client.setQueryAnswer('clearFilter', 'No load order has been received yet.');

      await view.clearFilter();

      expect(view.reporter.reports).toEqual([
        { severity: 'error', message: 'Could not clear the record filter — No load order has been received yet.', detail: undefined },
      ]);
      expect(view.description()).toBe('records: a');
    });

    it('shows what mEdit holds after a clear whose reply arrives last', async () => {
      const view = await applied();
      let replied!: (error: string | null) => void;
      view.client.setQueryAnswerOnce('clearFilter', new Promise<string | null>((resolve) => { replied = resolve; }));
      const clearing = view.clearFilter();
      await settled(() => { expect(view.client.calls).toContainEqual({ method: 'clearFilter', args: [] }); });
      view.holds('b');
      await view.filter(documentAt('a'));
      replied(null);
      await clearing;

      expect(view.description()).toBe('records: b');
    });
  });
});
