import { describe, expect, it } from 'vitest';
import { addLoadAfter } from '../lootMetadata';
import { readRules } from '../lootMetadata';
import { filesOf, text } from './rulesScene';

describe('a load after written into the userlist', () => {
  it('makes the userlist of an absent file', () => {
    expect(addLoadAfter('', [{ plugin: 'A.esp', after: ['B.esp', 'C.esp'] }])).toBe(`plugins:
  - name: A.esp
    after:
      - B.esp
      - C.esp
`);
  });

  it('writes what readRules reads back as the load afters', () => {
    const written = addLoadAfter('', [{ plugin: 'A.esp', after: ['B.esp'] }, { plugin: 'D.esp', after: ['B.esp'] }]);

    const { entries, problems } = readRules(filesOf({ userlist: text(written) }));

    expect(problems).toEqual([]);
    expect(entries.map(({ name, after }) => [name, after.map((file) => file.name)])).toEqual([['A.esp', ['B.esp']], ['D.esp', ['B.esp']]]);
  });

  it('keeps a comment and an anchor the file holds', () => {
    const original = `# my rules
groups: &groups
  - name: late
plugins:
  - name: X.esp # keep
    after: [Y.esp]
`;

    const written = addLoadAfter(original, [{ plugin: 'A.esp', after: ['B.esp'] }]);

    expect(written.startsWith(original.trimEnd())).toBe(true);
    expect(written).toContain('name: A.esp');
  });

  it('adds to the entry the plugin has, matching its name in any case', () => {
    const written = addLoadAfter('plugins:\n  - name: a.ESP\n    after: [Y.esp]\n', [{ plugin: 'A.esp', after: ['B.esp'] }]);

    const { entries } = readRules(filesOf({ userlist: text(written) }));

    expect(entries).toHaveLength(1);
    expect(entries[0]?.after.map((file) => file.name)).toEqual(['Y.esp', 'B.esp']);
  });

  it('adds an after to an entry that has none', () => {
    const written = addLoadAfter('plugins:\n  - name: A.esp\n    msg: [{type: say, content: hi}]\n', [{ plugin: 'A.esp', after: ['B.esp'] }]);

    const { entries } = readRules(filesOf({ userlist: text(written) }));

    expect(entries[0]?.after.map((file) => file.name)).toEqual(['B.esp']);
    expect(entries[0]?.msg).toHaveLength(1);
  });

  it('returns the text unchanged when it holds every rule, whether the after is a name or a map, in any case', () => {
    const original = "plugins:\n  - name: A.esp\n    after:\n      - b.ESP\n      - {name: C.esp, display: c}\n";

    expect(addLoadAfter(original, [{ plugin: 'A.esp', after: ['B.esp', 'C.esp'] }])).toBe(original);
  });

  it('adds only the afters the entry lacks', () => {
    const written = addLoadAfter('plugins:\n  - name: A.esp\n    after: [B.esp]\n', [{ plugin: 'A.esp', after: ['B.esp', 'C.esp'] }]);

    const { entries } = readRules(filesOf({ userlist: text(written) }));

    expect(entries[0]?.after.map((file) => file.name)).toEqual(['B.esp', 'C.esp']);
  });

  it('changes only the entry it edits: spacing, a trailing comment and the other entries stay as written', () => {
    const other = "plugins:\n  - {name: 'X.esp', after: [ Y.esp ]}  # mine\n";
    const edited = "  - name: A.esp\n    after: [ B.esp ] # why\n";

    const written = addLoadAfter(other + edited, [{ plugin: 'A.esp', after: ['C.esp'] }]);

    expect(written).toBe(other + "  - name: A.esp\n    after: [ B.esp, C.esp ] # why\n");
  });

  it('adds to a block list after its last item, before a comment on that line', () => {
    const written = addLoadAfter('plugins:\n  - name: A.esp\n    after:\n      - B.esp # why\n# end\n', [{ plugin: 'A.esp', after: ['C.esp'] }]);

    expect(written).toBe('plugins:\n  - name: A.esp\n    after:\n      - B.esp # why\n      - C.esp\n# end\n');
  });

  it('keeps the line endings the file uses', () => {
    const written = addLoadAfter('plugins:\r\n  - name: A.esp\r\n', [{ plugin: 'A.esp', after: ['B.esp'] }]);

    expect(written).toBe('plugins:\r\n  - name: A.esp\r\n    after:\r\n      - B.esp\r\n');
  });

  it('adds an entry to an empty flow list of plugins', () => {
    expect(addLoadAfter('plugins: []\n', [{ plugin: 'A.esp', after: ['B.esp'] }])).toBe('plugins: [{name: A.esp, after: [B.esp]}]\n');
  });

  it('quotes a name YAML would read as something else', () => {
    const written = addLoadAfter('', [{ plugin: 'A: B.esp', after: ['# C.esp'] }]);

    const { entries } = readRules(filesOf({ userlist: text(written) }));

    expect(entries.map(({ name, after }) => [name, after.map((file) => file.name)])).toEqual([['A: B.esp', ['# C.esp']]]);
  });

  it.each(['', '# only a comment\n'])('returns %j unchanged for no rule', (original) => {
    expect(addLoadAfter(original, [])).toBe(original);
  });

  it.each(['- just\n- a list\n', 'plugins: [unclosed', 'plugins: ~\n', 'plugins: 3\n'])('rejects %j, writing nothing', (original) => {
    expect(() => addLoadAfter(original, [{ plugin: 'A.esp', after: ['B.esp'] }])).toThrow();
  });

  it('writes a name longer than a line as one scalar the file still parses', () => {
    const long = `${'Long name '.repeat(12)}.esp`;

    const written = addLoadAfter('', [{ plugin: long, after: [long + ' too'] }]);

    const { entries, problems } = readRules(filesOf({ userlist: text(written) }));
    expect(problems).toEqual([]);
    expect(entries.map(({ name, after }) => [name, after.map((file) => file.name)])).toEqual([[long, [long + ' too']]]);
  });

  it.each([
    ['an entry the file lacks', ''],
    ['an entry it holds', 'plugins:\n  - name: A.esp\n    after: [Z.esp]\n'],
    ['an entry it holds with no after', 'plugins:\n  - name: A.esp\n'],
  ])('merges a plugin named twice in one call, for %s', (_, original) => {
    const written = addLoadAfter(original, [{ plugin: 'A.esp', after: ['B.esp'] }, { plugin: 'a.ESP', after: ['C.esp', 'b.esp'] }]);

    const { entries, problems } = readRules(filesOf({ userlist: text(written) }));
    expect(problems).toEqual([]);
    expect(entries.map(({ after }) => after.map((file) => file.name).filter((name) => name !== 'Z.esp'))).toEqual([['B.esp', 'C.esp']]);
  });

  it.each([
    ['a file holding only a comment', '# mine\n', '# mine\nplugins:\n  - name: A.esp\n    after:\n      - B.esp\n'],
    ['a bare plugins key', 'plugins:\n', 'plugins:\n  - name: A.esp\n    after:\n      - B.esp\n'],
    ['a bare plugins key with a comment', 'groups: []\nplugins: # mine\nmore: 1\n', 'groups: []\nplugins: # mine\n  - name: A.esp\n    after:\n      - B.esp\nmore: 1\n'],
  ])('adds the plugins list after %s', (_, original, expected) => {
    expect(addLoadAfter(original, [{ plugin: 'A.esp', after: ['B.esp'] }])).toBe(expected);
  });

  it('adds the plugins list before a document end marker, not in a second document', () => {
    expect(addLoadAfter('# mine\n...\n', [{ plugin: 'A.esp', after: ['B.esp'] }])).toBe('# mine\nplugins:\n  - name: A.esp\n    after:\n      - B.esp\n...\n');
    expect(addLoadAfter('groups: []\n...\n', [{ plugin: 'A.esp', after: ['B.esp'] }])).toBe('groups: []\nplugins:\n  - name: A.esp\n    after:\n      - B.esp\n...\n');
  });

  it('adds an after beyond the blank lines a keep block scalar holds, so its text is unchanged', () => {
    const original = 'plugins:\n  - name: A.esp\n    msg:\n      - type: say\n        content: |+\n          hi\n\n\n';

    const written = addLoadAfter(original, [{ plugin: 'A.esp', after: ['B.esp'] }]);

    const { entries, problems } = readRules(filesOf({ userlist: text(written) }));
    expect(problems).toEqual([]);
    expect(entries[0]?.msg[0]?.text).toBe('hi\n\n\n');
    expect(entries[0]?.after.map((file) => file.name)).toEqual(['B.esp']);
  });
});
