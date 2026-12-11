import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../test/support/vscodeHost'));

import { DiagnosticSeverity, host } from '../../test/support/vscodeHost';
import { clientHoldingNothing, deferred, factsOver, settle, type Shown, pluginsOver } from '../../test/support/pluginsOver';
import { AgentCall } from '../../drivingLib/agentGesture';
import type { FileReads } from '../../sortingRules/lootConditions';
import { READ_SORTING_RULE_FILES } from '../../test/support/readSortingRuleFiles';
import type { InstanceValue } from '../../instanceLoader/instance';
import { FileConflictLookup } from '../../instanceLoader/fileConflictIndex';
import { type OriginFile } from '../../instanceAdapter/instanceAdapter';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { fakeInstanceAdapter, fileIn, readingFixture } from '../../test/support/fakeInstanceAdapter';
import type { SortingRuleFiles } from '../../sortingRules/lootMetadata';
import { A, B, Facts, held, masterFlagAfterB, over, rowOf } from './rowStatusScene';
import { SOME_MOD, heldNamed, linesOf, scene, valueOf } from './treeScene';
import { heldA } from './factsScene';

const USERLIST = '/instance/userlist.yaml';
const texts = (collection: string) => host.problems(collection).flatMap(([, shown]) => shown.map(({ message }) => message));

function recordedReads(gates: Promise<void>[] = []) {
  const asked: { kind: string; path: string; trusted: boolean }[] = [];
  let trusted = false;
  const reads: FileReads = {
    checksum: (path) => { asked.push({ kind: 'checksum', path, trusted }); return Promise.resolve({ kind: 'read', value: undefined }); },
    version: (path) => { asked.push({ kind: 'version', path, trusted }); return Promise.resolve({ kind: 'read', value: undefined }); },
    readable: async (path) => {
      asked.push({ kind: 'readable', path, trusted });
      await gates.shift();
      return { kind: 'read', value: false };
    },
    trusting: async (read) => {
      trusted = true;
      try { return await read(); } finally { trusted = false; }
    },
  };
  return { reads, asked };
}

function judging(shown: readonly Shown[], { masterlist, userlist, gates }: { masterlist?: string; userlist?: string; gates?: Promise<void>[] } = {}) {
  const { reads, asked } = recordedReads(gates);
  const facts = factsOver(shown, {
    masterlist, userlist, fileReads: reads,
    value: { dataFolderPlugins: { kind: 'listed', names: new Set() }, dataFolderFiles: { kind: 'listed', files: new Map() } },
  });
  return {
    ...facts, asked,
    masterlistIs: async (text: string) => {
      facts.instance.publish({ ...facts.instance.value, sortingRuleFiles: { ...READ_SORTING_RULE_FILES, masterlist: { path: '/instance/masterlist.yaml', kind: 'text', text } } });
      await settle();
    },
  };
}

type SortingRuleFile = SortingRuleFiles['masterlist'];
const text = (body: string): SortingRuleFile => ({ path: '/i/f.yaml', kind: 'text', text: body });
const absent: SortingRuleFile = { path: '/i/f.yaml', kind: 'absent' };

const ruleFileLinesOf = (parts: Partial<SortingRuleFiles>) =>
  pluginsOver({ value: instanceValueFixture({ sortingRuleFiles: { masterlist: text('plugins: []\n'), prelude: absent, userlist: absent, ...parts } }) }).plugins.standing.sortingRules().lines;

describe('the sorting rules, read again (ADR-0029, Consequences, bullet 4)', () => {
  it('reads the rule files again only for a change that names them', async () => {
    const facts = judging([A]);
    let read = 0;
    const masterlist: SortingRuleFile = { path: '/instance/masterlist.yaml', kind: 'text', get text() { read++; return 'plugins: []\n'; } };
    facts.instance.publish({ ...facts.instance.value, sortingRuleFiles: { ...READ_SORTING_RULE_FILES, masterlist } });
    await settle();
    read = 0;

    facts.instance.publish({ ...facts.instance.value, holdsRepository: !facts.instance.value.holdsRepository });
    await settle();

    expect(read).toBe(0);
  });
});

describe('a name two plugins hold (ADR-0026)', () => {
  it('is judged as the plugin the instance has active, by the view and by a move alike, while mEdit\'s load order lags', async () => {
    const order = ['A.esp', 'B.esp', 'C.esp'];
    const client = clientHoldingNothing();
    const { adapter } = fakeInstanceAdapter(readingFixture({ pluginOrder: order.map((name) => ({ name, enabled: true })) }));
    const facts = factsOver(order.map((name) => ({ name })), { client, commandsClient: client, adapter });
    await facts.reconciled([
      heldA(), heldA({ name: 'B.esp', masters: ['C.esp'], inLoadOrder: false }), heldA({ name: 'B.esp', origin: 'Disabled', masters: ['A.esp'] }), heldA({ name: 'C.esp' }),
    ]);

    const moved = await host.run('modbench.plugin.move', new AgentCall([{ kind: 'plugin', plugin: { name: 'A.esp', origin: 'SomeMod' } }], { drop: { kind: 'winningEnd' } }));

    const broken = '"C.esp" is a master of "B.esp", so it must load before it.';
    expect([texts('modbench-sorting-errors'), moved]).toEqual([
      [broken, broken], { applied: true, outcome: { landed: [{ name: 'A.esp', origin: 'SomeMod' }], refused: [] } },
    ]);
  });
});

describe('the sorting rules, judged at a reconcile (plugins.md, Sorting rules)', () => {
  it('judges LOOT\'s rules with the game\'s: a requirement that is missing is a Sorting error', async () => {
    const facts = judging([A], { masterlist: 'plugins:\n  - name: A.esp\n    req: [Missing.esp]\n' });

    await facts.reconciled([heldA()]);

    expect(texts('modbench-sorting-errors')).toEqual(['"A.esp" requires "Missing.esp", which is missing.']);
  });

  it('holds a LOOT condition on a plugin\'s version against the description mEdit sends', async () => {
    const facts = judging([A], { masterlist: `plugins:
  - name: A.esp
    msg:
      - {type: say, content: Old., condition: 'version("A.esp", <, "2.0")'}
      - {type: say, content: New., condition: 'version("A.esp", >=, "2.0")'}
` });

    await facts.reconciled([heldA({ description: 'Patch v2.0.5' })]);

    expect(texts('modbench-sorting-info')).toEqual(['New.']);
  });

  it('reads is_master() and version() of the active plugin of a name, never of a disabled copy of it', async () => {
    const disabled = { name: 'A.esp', origin: 'Disabled', enabled: false };
    const facts = judging([A, disabled], { masterlist: `plugins:
  - name: A.esp
    msg:
      - {type: say, content: Master., condition: 'is_master("A.esp")'}
      - {type: say, content: Newer., condition: 'version("A.esp", >=, "2.0")'}
` });

    await facts.reconciled([heldA({ origin: 'Disabled', isMaster: true, description: 'v3.0' }), heldA({ isMaster: false, description: 'v1.0' })]);

    expect(texts('modbench-sorting-info')).toEqual([]);
  });

  it('asks for the file reads the conditions of the active plugins name, and the checksum of one with cleaning data', async () => {
    const facts = judging([A], { masterlist: `plugins:
  - name: A.esp
    msg: [{type: say, content: m, condition: 'readable("../G.exe")'}]
    dirty: [{crc: 0x1, util: u}]
  - name: Other.esp
    msg: [{type: say, content: m, condition: 'readable("../H.exe")'}]
` });

    await facts.reconciled([heldA()]);

    expect(facts.asked.map(({ kind, path }) => ({ kind, path }))).toEqual([{ kind: 'readable', path: '../G.exe' }, { kind: 'checksum', path: 'A.esp' }]);
  });

  it('shows a LOOT say message in the tooltip and the Problems panel at Info, and sets no icon or status', async () => {
    const facts = judging([A], { masterlist: 'plugins:\n  - name: A.esp\n    msg: [{type: say, content: Read the page.}]\n' });

    await facts.reconciled([heldA()]);

    const row = await facts.row('A.esp');
    expect([texts('modbench-sorting-info'), row?.icon, row?.description, row?.tooltip.at(-1)]).toEqual([['Read the page.'], undefined, undefined, 'Info: Read the page.']);
  });

  it('judges a group order within the master flag\'s partitions: an ungrouped master loading after a plugin of a later group is not broken', async () => {
    const master = { name: 'M.esm', origin: 'SomeMod' };
    const facts = judging([A, master], { masterlist: 'groups:\n  - name: default\n  - {name: fixes, after: [default]}\nplugins:\n  - {name: A.esp, group: fixes}\n' });

    await facts.reconciled([heldA(), heldA({ name: 'M.esm', isMaster: true })]);

    expect(texts('modbench-sorting-info')).toEqual([]);
  });

  it('puts one group problem on the one plugin outside its group, and offers its move, however many plugins it passes', async () => {
    const order = [A, ...['B.esp', 'C.esp', 'D.esp'].map((name) => ({ name, origin: 'SomeMod' }))];
    const facts = judging(order, { masterlist: 'groups:\n  - name: default\n  - {name: fixes, after: [default]}\nplugins:\n  - {name: A.esp, group: fixes}\n' });

    await facts.reconciled(order.map(({ name }) => heldA({ name })));

    expect([host.problems('modbench-sorting-info').map(([path]) => path), facts.agent.suggestedMoves().map(({ mover, drop }) => [mover.name, drop])]).toEqual([
      ['/mods/SomeMod/A.esp'], [['A.esp', { kind: 'after', name: 'D.esp' }]],
    ]);
  });

  it('publishes a rule the userlist states on its line in the userlist', async () => {
    const facts = judging([A], { userlist: 'plugins:\n  - name: A.esp\n    req: [B.esp]\n' });

    await facts.reconciled([heldA()]);

    expect(host.problems('modbench-sorting-rule-files').map(([path, shown]) => [path, shown.map(({ message, severity }) => [message, severity])]))
      .toEqual([[USERLIST, [['"A.esp" requires "B.esp", which is missing.', DiagnosticSeverity.Error]]]]);
  });

  it('judges the order of the last reconcile again when the rules change, and not before one', async () => {
    const facts = judging([A]);
    await facts.masterlistIs('plugins:\n  - name: A.esp\n    req: [Missing.esp]\n');
    const beforeReconcile = texts('modbench-sorting-errors');

    await facts.reconciled([heldA()]);
    const atTheReconcile = texts('modbench-sorting-errors');
    await facts.masterlistIs('plugins: []\n');

    expect([beforeReconcile, atTheReconcile, texts('modbench-sorting-errors')]).toEqual([[], ['"A.esp" requires "Missing.esp", which is missing.'], []]);
  });
});

describe('judging again as the facts are re-read', () => {
  const reads = (bIsMaster: boolean) => [heldA(), heldA({ name: 'B.esp', isMaster: bIsMaster })];
  const READ_G = "plugins:\n  - name: A.esp\n    msg: [{type: say, content: m, condition: 'readable(\"../G.exe\")'}]\n";

  it.each([
    ['raises the error a re-read master flag causes', false, [[], ['B.esp']]],
    ['clears the error a re-read dropped master flag leaves', true, [['B.esp'], []]],
  ])('%s', async (_, masterAtReconcile, raised) => {
    const facts = judging([A, B]);
    await facts.reconciled(reads(masterAtReconcile));
    const atTheReconcile = host.problems('modbench-sorting-errors').map(([path]) => path.replace('/mods/SomeMod/', ''));

    await facts.changed(reads(!masterAtReconcile));

    expect([atTheReconcile, host.problems('modbench-sorting-errors').map(([path]) => path.replace('/mods/SomeMod/', ''))]).toEqual(raised);
  });

  it('judges again no more than a change to what the sorting rules judge, and names the plugins it was asked about', async () => {
    const facts = judging([A, B], { masterlist: READ_G });
    await facts.reconciled(reads(false));
    facts.asked.length = 0;
    const redrawn = facts.redraws();

    await facts.changed([heldA({ hasPluginSource: true }), ...reads(false).slice(1)], [A]);

    const row = await facts.pluginRows();
    expect([facts.asked, new Set(redrawn)]).toEqual([[], new Set([row('A.esp', 'SomeMod')])]);
  });

  it('names the plugins asked about and the plugins whose judgement the re-read altered', async () => {
    const facts = judging([A, B]);
    await facts.reconciled([heldA({ isMaster: true }), heldA({ name: 'B.esp', isMaster: true })]);
    const redrawn = facts.redraws();

    await facts.changed([heldA({ isMaster: false })], [A]);

    const row = await facts.pluginRows();
    expect(new Set(redrawn)).toEqual(new Set([row('A.esp', 'SomeMod'), row('B.esp', 'SomeMod')]));
  });

  it('names only the plugins whose judgement the changed rules altered', async () => {
    const facts = judging([A, B], { masterlist: READ_G });
    await facts.reconciled(reads(false));
    const redrawn = facts.redraws();

    await facts.masterlistIs(READ_G.replace('    msg', '    req: [Missing.esp]\n    msg'));

    const row = await facts.pluginRows();
    expect(redrawn.filter((changed) => changed !== undefined)).toEqual([row('A.esp', 'SomeMod')]);
  });

  it('judges again from the reads it kept, trusting them, and checks each file at a reconcile', async () => {
    const facts = judging([A], { masterlist: READ_G });
    await facts.reconciled([heldA()]);

    await facts.masterlistIs(`${READ_G}\n`);

    const [atTheReconcile, ...judgingAgain] = facts.asked.map(({ trusted }) => trusted);
    expect([atTheReconcile, judgingAgain.length > 0 && judgingAgain.every(Boolean)]).toEqual([false, true]);
  });

  it('judges again for an edited description, which a version condition of the sorting rules reads', async () => {
    const facts = judging([A, B], { masterlist: READ_G });
    await facts.reconciled(reads(false));
    facts.asked.length = 0;

    await facts.changed([heldA({ description: 'edited' }), ...reads(false).slice(1)], [A]);

    expect(facts.asked).toHaveLength(1);
  });

  it('judges again when mEdit\'s answer for a named plugin leaves it out', async () => {
    const facts = judging([A, B]);
    await facts.reconciled(reads(true));
    const atTheReconcile = texts('modbench-sorting-errors').length;

    await facts.changed([], [B]);

    expect([atTheReconcile, texts('modbench-sorting-errors')]).toEqual([1, []]);
  });

  it('judges nothing before the first reconcile', async () => {
    const facts = judging([A, B]);
    await facts.indexed({ indexed: [A, B] });

    await facts.changed(reads(true));

    expect(texts('modbench-sorting-errors')).toEqual([]);
  });
});

describe('judging again as the rules change while a judgement is in flight', () => {
  const SAYS_ON_G = "    msg: [{type: say, content: m, condition: 'readable(\"../G.exe\")'}]\n";
  const NO_RULES = `plugins:\n  - name: A.esp\n${SAYS_ON_G}`;
  const MISSING = `plugins:\n  - name: A.esp\n    req: [Missing.esp]\n${SAYS_ON_G}`;
  const errors = () => texts('modbench-sorting-errors').length;

  it('publishes the newest judgement, never an older one that resolves after it', async () => {
    const older = deferred();
    const facts = judging([A], { masterlist: NO_RULES, gates: [Promise.resolve(), older.promise] });
    await facts.reconciled([heldA()]);
    await facts.masterlistIs(MISSING);
    await facts.masterlistIs(NO_RULES);
    const redrawn = facts.redraws();

    older.resolve();
    await settle();

    expect([errors(), redrawn]).toEqual([0, []]);
  });

  it('drops a judgement of the old order that resolves after a reconcile landed the new one', async () => {
    const slow = deferred();
    const master = { name: 'M.esp', origin: 'SomeMod' };
    const facts = judging([{ ...master, enabled: false }, A], { masterlist: NO_RULES, gates: [Promise.resolve(), slow.promise] });
    const both = [heldA({ masters: ['M.esp'] }), heldA(master)];
    await facts.reconciled(both);
    await facts.masterlistIs(`${NO_RULES}\n`);
    const { value } = facts.instance;
    facts.instance.publish({ ...value, plugins: value.plugins.map((plugin) => ({ ...plugin, enabled: true })) }, { named: [], disk: false });
    await facts.reconciled(both);
    const redrawn = facts.redraws();

    slow.resolve();
    await settle();

    expect([errors(), redrawn]).toEqual([0, []]);
  });

  const judgingThrew = async () => {
    const broken = deferred();
    const facts = judging([A], { masterlist: NO_RULES, gates: [Promise.resolve(), broken.promise.then(() => { throw new Error('the read broke'); })] });
    await facts.reconciled([heldA()]);
    await facts.masterlistIs(MISSING);
    broken.resolve();
    await settle();
    return facts;
  };

  it('says the last good read shows on the message line, and the throw in the Output, when a read of a file throws', async () => {
    const facts = await judgingThrew();

    expect([facts.message(), facts.output.filter((line) => line.includes('the read broke'))]).toEqual([
      'Showing the last good read: the files the sorting rules judge: the read broke',
      ['[loadOrder] judging the sorting rules again threw: the read broke'],
    ]);
  });

  it('writes the throw in the Output once while each read again throws it', async () => {
    const broke = () => { const read = Promise.reject(new Error('the read broke')); read.catch(() => undefined); return read; };
    const gates = [Promise.resolve(), broke(), broke()];
    const facts = judging([A], { masterlist: NO_RULES, gates });
    await facts.reconciled([heldA()]);

    await facts.masterlistIs(MISSING);
    await facts.masterlistIs(MISSING);

    expect([gates, facts.output.filter((line) => line.includes('the read broke'))]).toEqual([[], ['[loadOrder] judging the sorting rules again threw: the read broke']]);
  });

  it('clears the message line once a judgement lands after one whose read threw', async () => {
    const facts = await judgingThrew();

    await facts.masterlistIs(NO_RULES);

    expect(facts.message()).toBeUndefined();
  });

  it('judges a reconcile by the rules that stand when its reads land', async () => {
    const slow = deferred();
    const facts = judging([A], { masterlist: NO_RULES, gates: [slow.promise] });
    await facts.reconciled([heldA()]);
    await facts.masterlistIs(MISSING);

    slow.resolve();
    await settle();

    expect(errors()).toBe(1);
  });
});

describe('the suggested move of a broken sorting rule (plugins.md, Sorting rules, story 5)', () => {
  const flagged = async (facts: Facts, address: typeof A) => (await rowOf(facts, address)).context.includes('suggestedMove');

  it('offers the plugin that moves, and flags only its row', async () => {
    const facts = await over(masterFlagAfterB());

    expect(facts.agent.suggestedMoves().map(({ mover, drop }) => ({ mover, drop }))).toEqual([
      { mover: { origin: 'SomeMod', name: 'A.esp' }, drop: { kind: 'before', name: 'B.esp' } },
    ]);
    expect([await flagged(facts, A), await flagged(facts, B)]).toEqual([true, false]);
  });

  it('offers no move of a plugin the game loads with no line', async () => {
    const facts = factsOver([B, { ...A, noLine: true }]);

    await facts.reconciled([held({ isMaster: true }), held(B)]);

    expect(facts.agent.suggestedMoves()).toEqual([]);
  });

  it('offers no move the last judging did not find', async () => {
    const facts = await over(masterFlagAfterB());

    await facts.reconciled([held({ isMaster: false }), held(B)]);

    expect(facts.agent.suggestedMoves()).toEqual([]);
  });
});

describe('the sorting rules are judged again as the instance changes (plugins.md, Sorting rules)', () => {
  const userlist = (text: string) => ({ ...READ_SORTING_RULE_FILES, userlist: { path: '/instance/userlist.yaml', kind: 'text', text } }) as const;
  const NEEDS_MESH = userlist('plugins:\n  - name: A.esp\n    req: [Meshes/x.nif]\n');
  const MISSING_MESH = '"A.esp" requires "Meshes/x.nif", which is missing.';
  const messagesOf = (collection: string) => host.problems(collection).flatMap(([, problems]) => problems.map(({ message }) => message));
  const errors = () => messagesOf('modbench-sorting-errors');
  const warnings = () => messagesOf('modbench-sorting-warnings');
  const meshes = (...paths: string[]) => {
    const files = new FileConflictLookup();
    for (const mesh of paths) files.set({ relativePath: mesh, winner: `/mods/SomeMod/${mesh}`, winnerOrigin: { kind: 'mod', name: SOME_MOD }, providers: [{ kind: 'mod', name: SOME_MOD }] });
    return files;
  };
  const listed = (...paths: string[]) => ({ kind: 'listed', files: new Map(paths.map((each) => [each.toLowerCase(), fileIn('/game/Data', each)])) }) as const;

  function checksums(stalls = 'nothing') {
    let rewritten = false;
    let judgedAgain = 0;
    const stalled = deferred();
    const reachedStall = deferred();
    const fileReads: FileReads = {
      checksum: async (path) => {
        if (path === stalls) {
          reachedStall.resolve();
          await stalled.promise;
        }
        return { kind: 'read', value: rewritten ? 0xDEADBEEF : 1 };
      },
      version: () => Promise.resolve({ kind: 'read', value: undefined }), readable: () => Promise.resolve({ kind: 'read', value: false }),
      trusting: (read) => { judgedAgain++; return read(); },
    };
    return { fileReads, rewrite: () => { rewritten = true; }, judgedAgain: () => judgedAgain, reachedStall: reachedStall.promise, release: stalled.resolve };
  }

  async function judged(value: InstanceValue, fileReads: FileReads = checksums().fileReads) {
    const made = scene(value, { fileReads });
    await made.reconciled([heldNamed('A.esp')]);
    return made;
  }

  it('judges the last reconcile\'s order again when the instance\'s sorting rule files change', async () => {
    const made = await judged(valueOf(linesOf('A.esp')));

    made.instance.publish(valueOf(linesOf('A.esp'), {
      dataFolderPlugins: { kind: 'listed', names: new Set() }, dataFolderFiles: listed(),
      sortingRuleFiles: userlist('plugins:\n  - name: A.esp\n    req: [Missing.esp]\n'),
    }));

    await vi.waitFor(() => { expect(errors()).toEqual(['"A.esp" requires "Missing.esp", which is missing.']); }, { interval: 1 });
  });

  it.each([
    ['a file a rule reads', 'Meshes/X.nif', 1],
    ['a file no rule reads', 'Textures/y.dds', 0],
  ])('judges the last reconcile\'s order again when a mod gains %s, and only then', async (_file, path, times) => {
    const { fileReads, judgedAgain } = checksums();
    const made = await judged(valueOf(linesOf('A.esp'), { sortingRuleFiles: NEEDS_MESH }), fileReads);
    const before = judgedAgain();

    made.instance.publish({ ...made.instance.value, filesByMod: new Map([[SOME_MOD, [fileIn('/mods/SomeMod', path)]]]) }, { named: [`/mods/SomeMod/${path}`], disk: false });
    await settle();

    expect(judgedAgain() - before).toBe(times);
  });

  it.each([
    ['a file a rule reads the bytes of', '/mods/SomeMod/Meshes/x.nif', ['m']],
    ['a game file a rule reads the bytes of', '/game/Data/Meshes/z.nif', ['m']],
    ['a file no rule reads', '/mods/SomeMod/Meshes/y.nif', []],
    ['a path a rule reads in another case, the same file on Windows alone', '/mods/SomeMod/MESHES/X.NIF', process.platform === 'win32' ? ['m'] : []],
  ])('judges the last reconcile\'s order again when %s is rewritten in place, and only then', async (_file, path, after) => {
    const { fileReads, rewrite } = checksums();
    const made = await judged(valueOf(linesOf('A.esp'), {
      sortingRuleFiles: userlist("plugins:\n  - name: A.esp\n    msg: [{type: warn, content: m, condition: 'checksum(\"Meshes/x.nif\", DEADBEEF) or checksum(\"Meshes/z.nif\", DEADBEEF)'}]\n"),
      files: meshes('Meshes/x.nif', 'Meshes/y.nif'), dataFolderFiles: listed('Meshes/z.nif'),
    }), fileReads);
    const before = warnings();

    rewrite();
    await made.instance.refresh([path]);
    await settle();

    expect([before, warnings()]).toEqual([[], after]);
  });

  it('judges again when the copy that wins a file the rules read is rewritten, after another mod came to win it', async () => {
    const wonBy = (name: string) => {
      const files = new FileConflictLookup();
      files.set({ relativePath: 'Meshes/x.nif', winner: `/mods/${name}/Meshes/x.nif`, winnerOrigin: { kind: 'mod', name }, providers: [{ kind: 'mod', name }] });
      return files;
    };
    const { fileReads, rewrite } = checksums();
    const made = await judged(valueOf(linesOf('A.esp'), {
      sortingRuleFiles: userlist("plugins:\n  - name: A.esp\n    msg: [{type: warn, content: m, condition: 'checksum(\"Meshes/x.nif\", DEADBEEF)'}]\n"), files: wonBy('ModA'),
    }), fileReads);
    made.instance.publish({ ...made.instance.value, files: wonBy('ModB') }, { named: [], disk: false });
    await settle();
    const before = warnings();

    rewrite();
    await made.instance.refresh(['/mods/ModB/Meshes/x.nif']);
    await settle();

    expect([before, warnings()]).toEqual([[], ['m']]);
  });

  it.each([
    ['a file a rule reads', 'Meshes/x.nif', 1],
    ['a file no rule reads', 'Meshes/other.nif', 0],
  ])('judges the last reconcile\'s order again when the game\'s Data folder gains %s, and only then', async (_file, path, times) => {
    const { fileReads, judgedAgain } = checksums();
    const made = await judged(valueOf(linesOf('A.esp'), {
      sortingRuleFiles: NEEDS_MESH, dataFolderPlugins: { kind: 'listed', names: new Set<string>() }, dataFolderFiles: listed(),
    }), fileReads);
    const before = judgedAgain();

    made.instance.publish({ ...made.instance.value, dataFolderFiles: listed(path) }, { named: [`/game/Data/${path}`], disk: false });
    await settle();

    expect(judgedAgain() - before).toBe(times);
  });

  it('judges again when a file the last judgement to land read is rewritten, while a newer judgement still reads', async () => {
    const rulesReading = (mesh: string) => userlist(`plugins:\n  - name: A.esp\n    msg: [{type: warn, content: m, condition: 'checksum("${mesh}", DEADBEEF)'}]\n`);
    const { fileReads, judgedAgain, reachedStall, release } = checksums('Meshes/y.nif');
    const made = await judged(valueOf(linesOf('A.esp'), { sortingRuleFiles: rulesReading('Meshes/x.nif'), files: meshes('Meshes/x.nif', 'Meshes/y.nif') }), fileReads);
    const before = judgedAgain();

    made.instance.publish({ ...made.instance.value, sortingRuleFiles: rulesReading('Meshes/y.nif') }, { named: [], disk: false });
    await reachedStall;
    await made.instance.refresh(['/mods/SomeMod/Meshes/x.nif']);
    release();
    await settle();

    expect(judgedAgain() - before).toBe(2);
  });

  it('judges the last reconcile\'s order again when only the files present change', async () => {
    const present = (files: [string, OriginFile][]) => valueOf(linesOf('A.esp'), {
      sortingRuleFiles: NEEDS_MESH, dataFolderPlugins: { kind: 'listed', names: new Set<string>() }, dataFolderFiles: { kind: 'listed', files: new Map(files) },
    });
    const made = await judged(present([]));
    const before = errors();

    made.instance.publish(present([['meshes/x.nif', fileIn('/game/Data', 'Meshes/x.nif')]]));

    await vi.waitFor(() => { expect([before, errors()]).toEqual([[MISSING_MESH], []]); }, { interval: 1 });
  });
});

describe('what the agent is told of the sorting rule files', () => {
  it('says nothing while the masterlist and userlist read', () => {
    expect(ruleFileLinesOf({})).toEqual([]);
  });

  it('says there is no masterlist, naming update masterlist, and that the other rules still apply', () => {
    expect(ruleFileLinesOf({ masterlist: absent })).toEqual([expect.stringMatching(/No masterlist.*update masterlist.*still apply/)]);
  });

  it('names a file that does not read, with its line', () => {
    expect(ruleFileLinesOf({ userlist: text('plugins:\n  - name: A.esp\n    inc: [\n') })).toEqual([expect.stringMatching(/^The userlist does not read \(line \d+\): .* The rules that read still apply\.$/)]);
  });

  it('names a file that could not be read', () => {
    expect(ruleFileLinesOf({ userlist: { path: '/i/userlist.yaml', kind: 'unreadable', reason: 'EACCES' } })).toEqual(['The userlist does not read: EACCES The rules that read still apply.']);
  });
});
