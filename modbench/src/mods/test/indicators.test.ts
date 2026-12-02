import { describe, it, expect, vi } from 'vitest';
import type * as vscode from 'vscode';
import { modsViewOn } from '../../test/support/modsViewOn';
import { answers, changeSetting, seen } from '../../test/support/modsVscode';
import type { InstanceValue, OriginFile, PublisherTag } from '../../instanceLoader/instance';
import type { ModlistEntry, PublisherConfiguration } from '../../instanceAdapter/instanceAdapter';
import { present } from '../../ports/present';
import { MOD_INDICATORS } from '../modFileStates';
import { modOrigin, type LoadedArchive } from '../../instanceLoader/fileConflictIndex';
import { modArgumentOf, separatorArgumentOf } from '../../drivingLib/argument';
import { FakeCancellationToken, ThemeColor, Uri } from '../../test/support/vscodeMock';
import { file, indexedValueOf, indexedValues, mod, folder } from '../../test/support/indexedValue';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { separator } from './viewScene';
import { Shown, indicatorSetting, shownWith, uriOf, OVERWRITES, groupedMiddleOfThree } from './indicatorScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const listenToEachDecorationProvider = () => {
  const listeners = seen.decorationProviders.map((provider) => {
    const listener = vi.fn();
    provider.onDidChangeFileDecorations?.(listener);
    return listener;
  });
  return () => listeners.map((listener) => listener.mock.calls.length);
};

type Listings = Parameters<typeof indexedValueOf>[1];

const modRowNamed = async ({ rows }: Shown, name: string): Promise<vscode.TreeItem> => {
  const roots = await rows();
  const under = (await Promise.all(roots.filter((row) => separatorArgumentOf(row) !== undefined).map(async (row) => rows(row)))).flat();
  return present([...roots, ...under].find((row) => modArgumentOf(row)?.name === name), `the "${name}" mod row`);
};

const carriedOn = async (shown: Shown, uri: vscode.Uri): Promise<unknown[]> => (await shown.decorationsOf(uri)).map(({ tooltip }) => tooltip);

const carriedBy = async (shown: Shown, name: string): Promise<unknown[]> => carriedOn(shown, uriOf(await modRowNamed(shown, name)));

const toldTheProviderOf = async (indicator: string, uri: vscode.Uri): Promise<unknown[]> => {
  const heard = await Promise.all(seen.decorationProviders.map(async (provider) => {
    const told: unknown[] = [];
    provider.onDidChangeFileDecorations?.((uris) => { told.push(uris); });
    return { tooltip: (await provider.provideFileDecoration(uri, new FakeCancellationToken()))?.tooltip, told };
  }));
  return present(heard.find(({ tooltip }) => tooltip === indicator), `the provider of ${indicator}`).told;
};

const middleOfThree = () => indexedValueOf([mod('High'), mod('Middle'), mod('Low')], {
  High: { files: [file('High', 'a.dds')] },
  Middle: { files: [file('Middle', 'a.dds'), file('Middle', 'own.dds'), file('Middle', 'b.dds', true)] },
  Low: { files: [file('Low', 'a.dds')] },
});

const tag = (badge: string, marksPaths = true): PublisherTag => ({ name: `${badge} tag`, badge, marksPaths });

const NM = tag('NM');

const IN = tag('IN');

const IG = tag('IG');

const AE = tag('AE', false);

const DECLARED = [NM, IN, IG, AE];

const COVERED_AS_THE_PUBLISHER_APPLIES_THEM_BY_MOD_AND_PATH: Record<string, readonly PublisherTag[]> = {
  'A /instance/A': [IN, AE],
  'A /instance/A/x.esp': [IN, AE],
  'A /instance/A/textures': [IN, AE],
  'A /instance/A/textures/a.dds': [IN, IG, AE],
  'B /instance/B': [IN, AE],
  'B /instance/B/y.esp': [IG, AE],
  'outside every mod /instance/overwrite/o.log': [IG],
};

const READ: PublisherConfiguration = {
  kind: 'read',
  covering: (path, mod) => COVERED_AS_THE_PUBLISHER_APPLIES_THEM_BY_MOD_AND_PATH[`${mod ?? 'outside every mod'} ${path}`] ?? [],
  listed: () => [],
  pathProblems: [],
  unshippable: { file: '', reason: () => undefined },
};

const BADGE_SETTING = 'modbench.mods.indicators.publisherTag.badge';

const COLOUR_SETTING = 'modbench.mods.indicators.publisherTag.colour';

async function valueOf(publisherConfiguration: PublisherConfiguration = READ): Promise<InstanceValue> {
  const value = await indexedValueOf([mod('A'), separator('S'), mod('B', false), mod('C', false)], {
    A: { files: [file('A', 'x.esp'), file('A', 'textures/a.dds')], folders: [folder('A', 'textures')] },
    B: { files: [file('B', 'y.esp')] },
  }, { files: [file('overwrite', 'o.log')] });
  const modDirs = new Map(['A', 'B', 'C'].map((name) => [name, `/instance/${name}`]));
  return { ...value, paths: { ...value.paths, modDirs }, publisherTags: DECLARED, publisherConfiguration };
}

async function shownOver(value: InstanceValue, badges = true) {
  const shown = modsViewOn({ value });
  answers.settings.set(BADGE_SETTING, badges);
  const { row } = shown;
  const s = await row('S');
  const a = await row('A', s);
  const b = await row('B');
  const overwrite = await row('Overwrite');
  const rows = {
    s, a, b, c: await row('C'), overwrite, textures: await row('textures', a), xEsp: await row('x.esp', a), yEsp: await row('y.esp', b), oLog: await row('o.log', overwrite),
  };
  const uriOf = (name: keyof typeof rows) => present(rows[name].resourceUri, `the URI of ${name}`);
  const badgesOn = async (uri: vscode.Uri): Promise<string[]> => (await shown.decorationsOf(uri)).flatMap(({ badge }) => badge ?? []);
  return { ...shown, rows, uriOf, badgesOn, carried: async (name: keyof typeof rows) => badgesOn(uriOf(name)) };
}

describe('the indicators a mod carries as a change reaches it, kept path by path (ADR-0029, Consequences, bullet 5)', () => {
  it('carries Contains excluded files once the mod gains an excluded file, and drops it once the mod loses that file', async () => {
    const next = indexedValues([mod('A')]);
    const kept = file('A', 'a.dds');
    const shown = shownWith(next({ A: { files: [kept] } }));
    const uri = uriOf(await shown.row('A'));
    const before = await carriedOn(shown, uri);

    shown.instance.publish(next({ A: { files: [kept, file('A', 'b.dds', true)] } }));
    const gained = await carriedOn(shown, uri);
    shown.instance.publish(next({ A: { files: [kept] } }));

    expect([before, gained, await carriedOn(shown, uri)]).toEqual([[], ['Contains excluded files'], []]);
  });
});

describe('the indicators each mod carries (mods.md, Indicators)', () => {
  it.each<[string, ModlistEntry[], Listings, OriginFile[], string, string[]]>([
    ['a mod the Instance adapter says has an update carries Update available', [{ ...mod('Patch'), updateAvailable: true }], {}, [], 'Patch', ['Update available']],
    ['a mod the Instance adapter says has no update carries none', [{ ...mod('Current'), updateAvailable: false }], {}, [], 'Current', []],
    ['a mod not checked for an update carries none', [mod('Unchecked')], {}, [], 'Unchecked', []],
    ['a mod with an excluded file contains excluded files, and its excluded copy wins over nothing', [mod('Winner'), mod('Loser')],
      { Winner: { files: [file('Winner', 'a.dds', true), file('Winner', 'own.dds')] }, Loser: { files: [file('Loser', 'a.dds')] } }, [], 'Winner', ['Contains excluded files']],
    ['a mod whose copy loses only to an excluded copy is not overwritten', [mod('Winner'), mod('Loser')],
      { Winner: { files: [file('Winner', 'a.dds', true), file('Winner', 'own.dds')] }, Loser: { files: [file('Loser', 'a.dds')] } }, [], 'Loser', []],
    ['a mod whose every file is excluded has no file the game could get, so is not redundant', [mod('A')],
      { A: { files: [file('A', 'a.dds', true)] } }, [], 'A', ['Contains excluded files']],
    ['a disabled mod carries none', [mod('Winner'), mod('Off', false)],
      { Winner: { files: [file('Winner', 'a.dds')] }, Off: { files: [file('Off', 'a.dds'), file('Off', 'b.dds', true)] } }, [], 'Off', []],
    ['a mod with no files carries none', [mod('Empty')], {}, [], 'Empty', []],
    ['a disabled mod carries none though an enabled separator shares its name', [mod('Winner'), mod('Shared', false), { kind: 'separator', name: 'Shared', enabled: true }],
      { Winner: { files: [file('Winner', 'a.dds')] }, Shared: { files: [file('Shared', 'a.dds'), file('Shared', 'b.dds', true)] } }, [], 'Shared', []],
  ])('%s', async (_case, mods, listings, overwrite, name, carried) => {
    expect(await carriedBy(shownWith(await indexedValueOf(mods, listings, { files: overwrite })), name)).toEqual(carried);
  });

  const archive = (name: string, ...files: string[]): LoadedArchive => ({ origin: modOrigin(name), archive: `/instance/${name}/${name}.ba2`, files });

  it.each<[string, string, LoadedArchive[], OriginFile[]]>([
    ['Overwrites an archive with loose files', 'Loose', [archive('Archived', 'a.nif')], [file('Loose', 'a.nif')]],
    ['Archive is overwritten by loose files', 'Archived', [archive('Archived', 'a.nif', 'own.nif')], [file('Loose', 'a.nif')]],
    ['Overwrites another archive file', 'Winner', [archive('Archived', 'a.nif'), archive('Winner', 'a.nif')], []],
    ['Overwritten by another archive file', 'Archived', [archive('Archived', 'a.nif', 'own.nif'), archive('Winner', 'a.nif')], []],
  ])('%s is carried by the mod that holds it', async (indicator, carrier, loaded, looseFiles) => {
    const value = await indexedValueOf([mod('Loose'), mod('Archived'), mod('Winner')], { Loose: { files: looseFiles } }, { files: [] }, loaded);

    expect(await carriedBy(shownWith(value), carrier)).toEqual([indicator]);
  });
});

describe('a mod row\'s indicators, each switched in settings (mods.md, A row, Mod; Indicators)', () => {
  it('carries a badge and a colour for each indicator that holds, its tooltip the indicator\'s name', async () => {
    const shown = shownWith(await middleOfThree());

    expect(await shown.decorationsOf(uriOf(await shown.row('Middle')))).toEqual([
      { badge: '⊕', color: new ThemeColor('modbench.modOverwritesLooseFiles'), tooltip: 'Overwrites loose files' },
      { badge: '⊖', color: new ThemeColor('modbench.modOverwrittenLooseFiles'), tooltip: 'Overwritten loose files' },
      { badge: '⊘', color: new ThemeColor('modbench.modContainsExcludedFiles'), tooltip: 'Contains excluded files' },
    ]);
  });

  it('carries only the parts its settings switch on, and nothing for an indicator with both off', async () => {
    const shown = shownWith(await middleOfThree(), [indicatorSetting('overwritesLooseFiles', 'badge'), indicatorSetting('overwrittenLooseFiles', 'colour')]);

    expect(await shown.decorationsOf(uriOf(await shown.row('Middle')))).toEqual([
      { badge: '⊕', color: undefined, tooltip: 'Overwrites loose files' },
      { badge: undefined, color: new ThemeColor('modbench.modOverwrittenLooseFiles'), tooltip: 'Overwritten loose files' },
    ]);
  });

  it('decorates no mod\'s folder where the Explorer shows it', async () => {
    const shown = shownWith(await middleOfThree());

    expect(await shown.decorationsOf(Uri.file('/instance/Middle'))).toEqual([]);
  });

  it('asks VS Code to decorate again on each new instance value, and answers from that value', async () => {
    const shown = shownWith(await middleOfThree());
    const uri = uriOf(await shown.row('Low'));
    const before = await carriedOn(shown, uri);
    const told = seen.decorationProviders.map((provider) => {
      const heard: unknown[] = [];
      provider.onDidChangeFileDecorations?.((uris) => { heard.push(uris); });
      return heard;
    });

    shown.instance.publish(await indexedValueOf([mod('Low')], { Low: { files: [file('Low', 'a.dds')] } }));

    const theGreyAndEachIndicator = [[undefined], ...MOD_INDICATORS.map(() => [undefined])];
    expect([before, told, await carriedOn(shown, uri)]).toEqual([['Redundant'], theGreyAndEachIndicator, []]);
  });

  it('asks VS Code to decorate again only for the indicator whose setting changed', async () => {
    const shown = shownWith(await middleOfThree());
    const redundant = await toldTheProviderOf('Redundant', uriOf(await shown.row('Low')));
    const overwrites = await toldTheProviderOf('Overwrites loose files', uriOf(await shown.row('Middle')));

    changeSetting('modbench.something', true);
    changeSetting(indicatorSetting('redundant', 'colour'), true);

    expect([redundant, overwrites]).toEqual([[undefined], []]);
  });
});

describe('a collapsed separator\'s indicators (common.md, Chrome, story 11)', () => {
  const grouped = async (on?: readonly string[]) => {
    const shown = shownWith(await groupedMiddleOfThree(), on);
    const section = await shown.row('Section');
    return { ...shown, section, sectionUri: uriOf(section) };
  };

  it('carries the indicators of the mods beneath it as a mod row carries its own', async () => {
    const { decorationsOf, sectionUri } = await grouped();

    expect(await decorationsOf(sectionUri)).toEqual([
      { badge: '⊕', color: new ThemeColor('modbench.modOverwritesLooseFiles'), tooltip: 'Overwrites loose files' },
      { badge: '⊖', color: new ThemeColor('modbench.modOverwrittenLooseFiles'), tooltip: 'Overwritten loose files' },
      { badge: '⊗', color: new ThemeColor('modbench.modRedundant'), tooltip: 'Redundant' },
      { badge: '⊘', color: new ThemeColor('modbench.modContainsExcludedFiles'), tooltip: 'Contains excluded files' },
    ]);
  });

  it('carries only the parts its settings switch on', async () => {
    const { decorationsOf, sectionUri } = await grouped([indicatorSetting('overwritesLooseFiles', 'badge')]);

    expect(await decorationsOf(sectionUri)).toEqual([{ badge: '⊕', color: undefined, tooltip: 'Overwrites loose files' }]);
  });

  it('carries none when no mod beneath holds one', async () => {
    const shown = await grouped();

    expect(await shown.decorationsOf(uriOf(await shown.row('Quiet')))).toEqual([]);
  });

  it('carries none while it is expanded, and again once it collapses', async () => {
    const { view, section, sectionUri, decorationsOf } = await grouped();
    const told = await toldTheProviderOf('Overwrites loose files', sectionUri);

    view.expand(section);
    const expanded = await decorationsOf(sectionUri);
    view.collapse(section);

    expect([expanded, (await decorationsOf(sectionUri))[0], told]).toEqual([[], OVERWRITES, [undefined, undefined]]);
  });

  it('leaves an open mod row its own indicators', async () => {
    const { view, row, section, decorationsOf } = await grouped();
    const middle = await row('Middle', section);

    view.expand(middle);

    expect((await decorationsOf(uriOf(middle)))[0]).toEqual(OVERWRITES);
  });

  it('forgets a separator that left the list, so one added later under its name starts collapsed', async () => {
    const { view, section, sectionUri, decorationsOf, instance } = await grouped();
    view.expand(section);

    instance.publish(await indexedValueOf([mod('Low')], { Low: { files: [file('Low', 'a.dds')] } }));
    instance.publish(await groupedMiddleOfThree());

    expect((await decorationsOf(sectionUri))[0]).toEqual(OVERWRITES);
  });

  it('forgets a separator emptied while open, so one refilled starts collapsed', async () => {
    const { view, section, sectionUri, decorationsOf, instance } = await grouped();
    view.expand(section);

    instance.publish(await indexedValueOf([separator('Section')], {}));
    instance.publish(await groupedMiddleOfThree());

    expect((await decorationsOf(sectionUri))[0]).toEqual(OVERWRITES);
  });
});

describe('the rows a change to some mods\' files touches (common.md, A view, story 13)', () => {
  type Change = { listings: Listings; overwrite: OriginFile[] };

  const unchangedLow = { files: [file('Low', 'a.dds')] };
  const unchangedZ = { files: [file('Z', 'q.dds')] };
  it.each<[string, ModlistEntry[], Change, Change, string]>([
    ['a mod above it gains a copy of its only file', [mod('High'), mod('Low')],
      { listings: { High: { files: [file('High', 'own.dds')] }, Low: unchangedLow }, overwrite: [] },
      { listings: { High: { files: [file('High', 'own.dds'), file('High', 'a.dds')] }, Low: unchangedLow }, overwrite: [] }, 'Low'],
    ['Overwrite gains a copy of its only file while another mod gains a file', [mod('Z'), mod('M')],
      { listings: { Z: unchangedZ, M: { files: [file('M', 'm.dds')] } }, overwrite: [] },
      { listings: { Z: unchangedZ, M: { files: [file('M', 'm.dds'), file('M', 'm2.dds')] } }, overwrite: [file('overwrite', 'q.dds')] }, 'Z'],
  ])('shows a mod Redundant once %s', async (_case, mods, was, now, name) => {
    const before = await indexedValueOf(mods, was.listings, { files: was.overwrite });
    const shown = shownWith(before);
    const uri = uriOf(await shown.row(name));
    await carriedOn(shown, uri);
    const after = await indexedValueOf(mods, now.listings, { files: now.overwrite });

    shown.instance.publish({ ...before, ...(({ files, filesByMod, foldersByMod, stackedCopies, overwriteFiles }) => ({ files, filesByMod, foldersByMod, stackedCopies, overwriteFiles }))(after) });

    expect(await carriedOn(shown, uri)).toEqual(['Redundant']);
  });
});

describe('the publisher tags a row carries as a change reaches it, counted file by file (ADR-0029, Consequences, bullet 5)', () => {
  it('carries a tag beneath a mod and its folder once the mod gains a file it covers, and drops it once the mod loses that file', async () => {
    const next = indexedValues([mod('A')]);
    const kept = [file('A', 'x.esp')];
    const folders = [folder('A', 'textures')];
    const first = next({ A: { files: kept, folders } });
    const paths = { ...first.paths, modDirs: new Map([['A', '/instance/A']]) };
    const valued = (value: InstanceValue): InstanceValue => ({ ...value, paths, publisherTags: DECLARED, publisherConfiguration: READ });
    const shown = modsViewOn({ value: valued(first) });
    answers.settings.set(BADGE_SETTING, true);
    const a = await shown.row('A');
    const [modA, textures] = [present(a.resourceUri, 'A\'s URI'), present((await shown.row('textures', a)).resourceUri, 'its folder\'s URI')];
    const badges = async (uri: vscode.Uri) => (await shown.decorationsOf(uri)).flatMap(({ badge }) => badge ?? []);
    const carried = async () => [await badges(modA), await badges(textures)];
    const before = await carried();

    shown.instance.publish(valued(next({ A: { files: [...kept, file('A', 'textures/a.dds')], folders } })));
    const gained = await carried();
    shown.instance.publish(valued(next({ A: { files: kept, folders } })));

    expect([before, gained, await carried()]).toEqual([[['IN', 'AE'], ['IN']], [['IN', 'IG', 'AE'], ['IN', 'IG']], [['IN', 'AE'], ['IN']]]);
  });
});

describe('the publisher tags a row carries (mods.md, Indicators; publishing.md, Publisher tags, story 1)', () => {
  it('an enabled mod carries each publisher tag that covers it, in the order its publisher declares them', async () => {
    const { view, rows, carried } = await shownOver(await valueOf());

    view.expand(rows.a);

    expect(await carried('a')).toEqual(['IN', 'AE']);
  });

  it('a mod carries what its publisher answers for it, whichever profile the instance has selected', async () => {
    const { view, rows, carried } = await shownOver(await valueOf());

    view.expand(rows.b);
    view.expand(rows.c);

    expect([await carried('b'), await carried('c')]).toEqual([['IN', 'AE'], []]);
  });

  it('a file or folder carries each publisher tag that covers it and marks paths, in the Mods view and in the Explorer', async () => {
    const { view, rows, carried, badgesOn } = await shownOver(await valueOf());

    view.expand(rows.textures);

    expect({
      file: await carried('xEsp'),
      inExplorer: await badgesOn(Uri.file('/instance/A/textures/a.dds')),
      folder: await carried('textures'),
      inDisabledMod: await carried('yEsp'),
      inOverwrite: await carried('oLog'),
    }).toEqual({ file: ['IN'], inExplorer: ['IN', 'IG'], folder: ['IN'], inDisabledMod: ['IG'], inOverwrite: ['IG'] });
  });

  it.each([
    ['holds no publisher\'s configuration', { kind: 'none' }],
    ['holds one Modbench cannot read', { kind: 'unreadable', reason: 'not JSON' }],
  ] as const)('no row carries one while the instance %s', async (_, configuration) => {
    const { carried } = await shownOver(await valueOf(configuration));

    expect([await carried('a'), await carried('xEsp'), await carried('s')]).toEqual([[], [], []]);
  });

  it('follows each new instance value, and asks VS Code to decorate again (ADR-0003)', async () => {
    const { view, rows, carried, instance, uriOf } = await shownOver(await valueOf({ kind: 'none' }));
    view.expand(rows.a);
    const heard = seen.decorationProviders.map((provider) => {
      const told: unknown[] = [];
      provider.onDidChangeFileDecorations?.((uris) => { told.push(uris); });
      return { provider, told };
    });
    const before = await carried('a');

    instance.publish(await valueOf());

    const answered = await Promise.all(heard.map(async ({ provider, told }) => ({ badge: (await provider.provideFileDecoration(uriOf('a'), new FakeCancellationToken()))?.badge, told })));
    expect({ before, after: await carried('a'), fired: present(answered.find(({ badge }) => badge === 'IN'), 'IN\'s provider').told.length })
      .toEqual({ before: [], after: ['IN', 'AE'], fired: 1 });
  });
});

describe('a collapsed row\'s publisher tags (common.md, A view, story 11)', () => {
  it('a collapsed folder, mod or separator carries the publisher tags of the rows beneath it, and an expanded one only its own', async () => {
    const { view, rows, carried } = await shownOver(await valueOf());
    const collapsed = [await carried('textures'), await carried('a'), await carried('s')];

    view.expand(rows.textures);
    view.expand(rows.a);
    view.expand(rows.s);

    expect([collapsed, [await carried('textures'), await carried('a'), await carried('s')]]).toEqual([
      [['IN', 'IG'], ['IN', 'IG', 'AE'], ['IN', 'IG', 'AE']],
      [['IN'], ['IN', 'AE'], []],
    ]);
  });

  it('a collapsed disabled mod carries its files\' publisher tags, as any collapsed row does', async () => {
    const { carried } = await shownOver(await valueOf());

    expect(await carried('b')).toEqual(['IN', 'IG', 'AE']);
  });

  it('a collapsed Overwrite carries the publisher tags of its files, and an expanded one none', async () => {
    const { view, rows, carried } = await shownOver(await valueOf());
    const collapsed = await carried('overwrite');

    view.expand(rows.overwrite);

    expect([collapsed, await carried('overwrite')]).toEqual([['IG'], []]);
  });

  it('a row collapsed again carries the rows beneath it again', async () => {
    const { view, rows, carried } = await shownOver(await valueOf());
    view.expand(rows.a);

    view.collapse(rows.a);

    expect(await carried('a')).toEqual(['IN', 'IG', 'AE']);
  });

  it('forgets a row that left the instance, so one back under its name starts collapsed', async () => {
    const { view, rows, carried, instance } = await shownOver(await valueOf());
    view.expand(rows.a);
    view.expand(rows.textures);

    instance.publish({ ...await valueOf(), mods: [] });
    instance.publish(await valueOf());

    expect([await carried('a'), await carried('textures')]).toEqual([['IN', 'IG', 'AE'], ['IN', 'IG']]);
  });
});

describe('a publisher tag\'s badge and colour, switched in settings (mods.md, Indicators)', () => {
  const colourOn = async () => {
    const shown = await shownOver(await valueOf());
    answers.settings.set(COLOUR_SETTING, true);
    return shown;
  };

  it('a mod carries the publisher tag\'s badge and the publisher tag colour, its tooltip the publisher tag\'s name', async () => {
    const { view, rows, decorationsOf, uriOf } = await colourOn();

    view.expand(rows.a);

    expect(await decorationsOf(uriOf('a'))).toEqual([
      { badge: 'IN', color: new ThemeColor('modbench.modPublisherTag'), tooltip: 'IN tag' },
      { badge: 'AE', color: new ThemeColor('modbench.modPublisherTag'), tooltip: 'AE tag' },
    ]);
  });

  it('a file carries the badge at the right edge alone, its colour the grey\'s', async () => {
    const { decorationsOf, uriOf } = await colourOn();

    expect(await decorationsOf(uriOf('xEsp'))).toEqual([{ badge: 'IN', color: undefined, tooltip: 'IN tag' }]);
  });

  it('carries nothing while both are off', async () => {
    const { decorationsOf, uriOf } = await shownOver(await valueOf(), false);

    expect(await decorationsOf(uriOf('a'))).toEqual([]);
  });
});

describe('the Mods view tells the indicator and publisher tag decorations when a separator opens or closes', () => {
  it('asks VS Code to decorate again, for each indicator and each publisher tag the publisher declares, on the separator\'s expand and on its collapse', async () => {
    const publisherTags = [{ name: 'Include', badge: 'IN', marksPaths: true }] as const;
    const { view, row } = modsViewOn({ value: instanceValueFixture({ mods: [mod('A'), separator('Section')], publisherTags }) });
    const fired = listenToEachDecorationProvider();
    const section = await row('Section');

    view.expand(section);
    const afterExpand = fired();
    view.collapse(section);

    expect([afterExpand, fired()]).toEqual([[0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]]);
  });
});
