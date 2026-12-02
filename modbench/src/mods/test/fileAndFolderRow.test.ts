import { describe, it, expect, vi } from 'vitest';
import type { InstanceValue, OriginFile } from '../../instanceLoader/instance';
import { FakeUri } from '../../test/support/vscodeMock';
import { labelOf, modsViewOn } from '../../test/support/modsViewOn';
import { seen } from '../../test/support/modsVscode';
import { FileConflictLookup, modOrigin, NO_GAME_FOLDER_ARCHIVED, type CopyAt, type GameFolderArchived, type StackedFile } from '../../instanceLoader/fileConflictIndex';
import { instanceValueFixture, type ArchiveRead } from '../../test/support/instanceValueFixture';
import { expectInstanceOf } from '../../test/support/expectInstanceOf';
import { mod, indexedValueOf } from '../../test/support/indexedValue';
import { status } from '../../test/support/modStatusFixture';
import { copyTheGameGets } from '../fileCopy';
import type { FilesChanged } from '../../instanceLoader/filesChanged';
import { FakeInstance } from '../../test/support/fakeInstance';
import { pathStandingOf } from '../pathStanding';
import type { GameFolder } from '../../instanceAdapter/instanceAdapter';
import { gameFolderFile } from '../modFileStates';
import { viewHolding } from './statusRowScene';
import { anOriginFile, foldersHoldingFiles, filesView } from './filesScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const PATH = 'textures/decals/stain_d.dds';

const GAME_LOOSE_PATH = '/game/Data/Textures/Decals/Stain_d.dds';

const MOD_ARCHIVE = '/instance/mods/Mod/Mod - Textures.ba2';

const LOOSE: CopyAt = { kind: 'loose', path: '/instance/mods/Mod/Textures/Decals/Stain_d.dds' };

const ARCHIVED: CopyAt = { kind: 'archived', gameRelease: 'Fallout4', archive: MOD_ARCHIVE, file: PATH };

const GAME_COPY = { gameRelease: 'Fallout4', archive: '/game/Data/Fallout4 - Textures.ba2', file: PATH };

const GAME_ARCHIVED: CopyAt = { kind: 'archived', ...GAME_COPY };

const GAME_LOOSE: CopyAt = { kind: 'loose', path: GAME_LOOSE_PATH };

const gameLoadsFirst: GameFolderArchived = { copies: new Map([[PATH, GAME_COPY]]), loadRank: new Map([[GAME_COPY.archive, 0], [MOD_ARCHIVE, 1]]) };

const gameLoadsLast: GameFolderArchived = { copies: new Map([[PATH, GAME_COPY]]), loadRank: new Map([[GAME_COPY.archive, 1], [MOD_ARCHIVE, 0]]) };

interface Held {
  winner?: CopyAt;
  gameLoose?: true;
  dataFolderUnlisted?: true;
  gameFolderArchived?: GameFolderArchived;
  outsideWorkspace?: true;
}

function held({ winner, gameLoose, dataFolderUnlisted, gameFolderArchived = NO_GAME_FOLDER_ARCHIVED, outsideWorkspace }: Held) {
  const stackedCopies = new FileConflictLookup<StackedFile>();
  if (winner) stackedCopies.set({ relativePath: PATH, copies: [{ origin: modOrigin('Mod'), at: winner }] });
  const files = new Map(gameLoose ? [[PATH, { relativePath: PATH, path: GAME_LOOSE_PATH }]] : []);
  return {
    stackedCopies, gameFolderArchived, gameFolderInWorkspace: outsideWorkspace === undefined,
    dataFolderFiles: dataFolderUnlisted ? { kind: 'unresolved' as const } : { kind: 'listed' as const, files },
  };
}

const NOT_FOUND = { none: `No enabled mod, Overwrite or loose file in the Data folder holds ${PATH}.` };

const OUTSIDE = { none: `${PATH} is in the game folder, which is outside the workspace.` };

const FOUND: GameFolder = { kind: 'found', root: '/game', dataFolder: '/game/Data' };

const NO_GAME_FOLDER: GameFolder = { kind: 'notFound', looked: [], setting: 'gameFolder' };

const modFile = (relativePath: string, sourcePath = `/mods/Mod/${relativePath}`): OriginFile => ({ relativePath, sourcePath, path: sourcePath, includedPath: relativePath, excluded: false, markedExcluded: false });

interface Value {
  gameFolder?: GameFolder;
  inWorkspace?: boolean;
  gameLoose?: true;
  stacked?: true;
  modFiles?: OriginFile[];
  archive?: readonly string[];
  gameName?: string;
}

function standing({ gameFolder = FOUND, inWorkspace = true, gameLoose, stacked, modFiles = [], archive, gameName = 'Fallout 4' }: Value, path = PATH) {
  const stackedCopies = new FileConflictLookup<StackedFile>();
  if (stacked) stackedCopies.set({ relativePath: path, copies: [{ origin: modOrigin('Other'), at: { kind: 'loose', path: '/mods/Other/x' } }] });
  const value = {
    gameName, stackedCopies, gameFolderArchived: NO_GAME_FOLDER_ARCHIVED, gameFolderInWorkspace: inWorkspace, gameFolder,
    dataFolderFiles: { kind: 'listed' as const, files: new Map(gameLoose ? [[path, { relativePath: path, path: `/game/Data/${path}` }]] : []) },
    filesByMod: new Map([['Mod', modFiles]]), overwriteFiles: [],
    archiveContents: new Map(archive ? [['/mods/Mod/Mod.ba2', { kind: 'read' as const, answer: archive }]] : []),
  };
  return pathStandingOf({ value, subscribe: () => ({ dispose: () => undefined }) });
}

describe('a file or folder row\'s parts (mods.md, A row, File and folder)', () => {
  const linked = anOriginFile('textures/linked.dds', '/instance/mods/Armour/textures/linked.dds', '/outside/the/mod/real-target.dds');

  async function rowsOf() {
    const view = filesView([mod('Armour')], { Armour: [linked] });
    const modRow = await view.row('Armour');
    const folder = await view.row('textures', modRow);
    const leaf = await view.row('linked.dds', folder);
    return { view, modRow, folder, leaf };
  }

  it('labels a file and a folder by its name, as the path in its mod has it, even when a link reads it from elsewhere', async () => {
    const { folder, leaf } = await rowsOf();

    expect([labelOf(folder), labelOf(leaf)]).toEqual(['textures', 'linked.dds']);
  });

  it('gives VS Code the name to take the file icon theme\'s icon from, and overrides no icon', async () => {
    const { folder, leaf } = await rowsOf();

    expect([folder, leaf].map((row) => [row.iconPath, row.resourceUri?.path.split('/').at(-1)])).toEqual([[undefined, 'textures'], [undefined, 'linked.dds']]);
  });

  it('names its row by no file: URI, so no diagnostic or file decoration published on the file reaches the row', async () => {
    const { folder, leaf } = await rowsOf();

    expect([folder, leaf].map((row) => row.resourceUri?.scheme)).toEqual(['modbench-mod-file', 'modbench-mod-file']);
  });

  it('opens a clicked file as a preview editor where it sits in its mod, a link too, and a clicked folder or mod only selects', async () => {
    const { view, modRow, folder, leaf } = await rowsOf();

    expect(leaf.command).toMatchObject({ command: 'vscode.open', arguments: [{ fsPath: '/instance/mods/Armour/textures/linked.dds' }, { preview: true }] });
    expect([folder.command, modRow.command, (await view.row('Overwrite')).command]).toEqual([undefined, undefined, undefined]);
  });

  it('shows each folder where it sits as the value names it, by its whole path in its mod, in a mod and in Overwrite', async () => {
    const { row, run } = filesView([mod('Armour')], { Armour: [anOriginFile('meshes/textures/a.nif'), anOriginFile('textures/armour/a.dds')] }, [anOriginFile('F4SE/a.log')], {
      byMod: { Armour: [
        { relativePath: 'meshes', path: '/instance/mods/Armour/meshes', includedPath: 'meshes', excluded: false },
        { relativePath: 'meshes/textures', path: '/instance/mods/Armour/meshes/textures', includedPath: 'meshes/textures', excluded: false },
        { relativePath: 'textures', path: '/instance/mods/Armour/textures', includedPath: 'textures', excluded: false },
        { relativePath: 'textures/armour', path: '/instance/mods/Armour/textures/armour', includedPath: 'textures/armour', excluded: false },
      ] },
      overwrite: [{ relativePath: 'F4SE', path: '/instance/overwrite/F4SE', includedPath: 'F4SE', excluded: false }],
    });
    const textures = await row('textures', await row('Armour'));
    const folders = [textures, await row('armour', textures), await row('F4SE', await row('Overwrite'))];

    await Promise.all(folders.map((folder) => run('modbench.mod.openFolder', folder)));

    expect(seen.executed.map(([command, uri]) => [command, expectInstanceOf(uri, FakeUri).fsPath])).toEqual([
      ['revealInExplorer', '/instance/mods/Armour/textures'], ['revealInExplorer', '/instance/mods/Armour/textures/armour'], ['revealInExplorer', '/instance/overwrite/F4SE'],
    ]);
  });

  it('shows the path in its mod as the tooltip', async () => {
    const { folder, leaf } = await rowsOf();

    expect([folder.tooltip, leaf.tooltip]).toEqual(['textures', 'textures/linked.dds']);
  });

  it('has no check box and no description', async () => {
    const { folder, leaf } = await rowsOf();

    expect([folder, leaf].map((row) => [row.checkboxState, row.description])).toEqual([[undefined, undefined], [undefined, undefined]]);
  });

  it('names its own kind as its contextValue, which the File and Folder menus match on', async () => {
    const { folder, leaf } = await rowsOf();

    expect([folder.contextValue, leaf.contextValue]).toEqual(['folder', 'file included']);
  });
});

describe('a file or folder row\'s identity is its mod or Overwrite, and the path in it', () => {
  it('two mods, Overwrite and a mod folder named overwrite holding one path are four rows', async () => {
    const { rows, row } = filesView(
      [mod('A'), mod('B'), mod('overwrite')],
      { A: [anOriginFile('x/a.dds')], B: [anOriginFile('x/a.dds')], overwrite: [anOriginFile('x/a.dds')] },
      [anOriginFile('x/a.dds')],
    );
    const roots = await rows();
    const folders = await Promise.all(roots.map((root) => row('x', root)));
    const leaves = await Promise.all(folders.map((folder) => row('a.dds', folder)));
    const ids = [...folders, ...leaves].map(({ id }) => id);
    const uris = [...folders, ...leaves].map(({ resourceUri }) => resourceUri?.path);

    expect([new Set(ids).size, new Set(uris).size, new Set([...ids, ...roots.map(({ id }) => id)]).size]).toEqual([8, 8, 12]);
  });

  it('stays as it was across a new instance value, so selection and expansion survive a change on disk', async () => {
    const valueHolding = (enabled: boolean, files: OriginFile[]) =>
      instanceValueFixture({ mods: [mod('A', enabled)], filesByMod: new Map([['A', files]]), foldersByMod: new Map([['A', foldersHoldingFiles(files)]]) });
    const { instance, row } = modsViewOn({ value: valueHolding(true, [anOriginFile('x/a.dds')]) });
    const idsNow = async () => {
      const folder = await row('x', await row('A'));
      return [folder.id, (await row('a.dds', folder)).id];
    };
    const before = await idsNow();

    instance.publish(valueHolding(false, [anOriginFile('x/a.dds'), anOriginFile('x/b.dds')]));

    expect(await idsNow()).toEqual(before);
  });
});

describe('a file or folder row\'s parent, which VS Code\'s reveal walks up through getParent', () => {
  it('is the folder that holds it, then the mod, then the mod\'s separator', async () => {
    const { row, parentOf } = filesView([mod('Armour'), { kind: 'separator', name: 'Gear', enabled: false }], { Armour: [anOriginFile('x/a.dds')] });
    const gear = await row('Gear');
    const modRow = await row('Armour', gear);
    const folder = await row('x', modRow);

    expect([parentOf(await row('a.dds', folder)), parentOf(folder), parentOf(modRow)]).toEqual([folder, modRow, gear]);
  });

  it('is Overwrite for a file at its root', async () => {
    const { row, parentOf } = filesView([], {}, [anOriginFile('a.log')]);
    const overwrite = await row('Overwrite');

    expect(parentOf(await row('a.log', overwrite))).toBe(overwrite);
  });
});

describe('an archived file\'s tooltip names the game folder\'s file that wins over it (mods.md, File and folder, Tooltip)', () => {
  const ARCHIVE = anOriginFile('Armour - Main.ba2', '/instance/mods/Armour/Armour - Main.ba2');
  const tooltipOf = async (gameFolderFiles: string[], loose: OriginFile[]) => {
    const value = await indexedValueOf([mod('Armour')], { Armour: { files: [ARCHIVE, ...loose] } }, { files: [] }, [{ origin: modOrigin('Armour'), archive: ARCHIVE.sourcePath, files: ['meshes/a.nif'] }]);
    const { row } = modsViewOn({ value: {
      ...value,
      archiveContents: new Map<string, ArchiveRead>([[ARCHIVE.sourcePath, { kind: 'read', answer: ['meshes/a.nif'] }]]),
      dataFolderFiles: { kind: 'listed', files: new Map(gameFolderFiles.map((relativePath) => [relativePath.toLowerCase(), { relativePath, path: `/game/Data/${relativePath}` }])) },
    } });
    const archive = await row('Armour - Main.ba2', await row('Armour'));
    return (await row('a.nif', await row('meshes', archive))).tooltip;
  };

  it.each<[string, string[], OriginFile[], string]>([
    ['the path in its mod, then the game folder\'s loose file at that path', ['Meshes/A.nif'], [], 'Armour - Main.ba2/meshes/a.nif\nwon by the game folder: /game/Data/Meshes/A.nif'],
    ['the path alone when the game folder holds no file at it', ['meshes/b.nif'], [], 'Armour - Main.ba2/meshes/a.nif'],
    ['the path alone when a mod\'s loose file covers the game folder\'s', ['meshes/a.nif'], [anOriginFile('meshes/a.nif')], 'Armour - Main.ba2/meshes/a.nif'],
  ])('is %s', async (_case, gameFolderFiles, loose, tooltip) => {
    expect(await tooltipOf(gameFolderFiles, loose)).toBe(tooltip);
  });
});

describe('the tooltip Symbols reads for a file is its winning copy\'s row\'s (symbols.md, The symbols)', () => {
  const ARCHIVE = anOriginFile('Armour - Main.ba2', '/instance/mods/Armour/Armour - Main.ba2');
  const LOOSE = anOriginFile('b.nif', '/instance/mods/Armour/b.nif');
  const OLD_LOOSE = anOriginFile('b.nif', '/instance/mods/Old Armour/b.nif');
  const shownOver = async (archive: ArchiveRead, gameFolderFiles: string[]) => {
    const value = {
      ...await indexedValueOf(
        [mod('Armour'), mod('Old Armour')], { 'Armour': { files: [ARCHIVE, LOOSE] }, 'Old Armour': { files: [OLD_LOOSE] } }, { files: [] },
        [{ origin: modOrigin('Armour'), archive: ARCHIVE.sourcePath, files: archive.kind === 'read' ? archive.answer : undefined }],
      ),
      archiveContents: new Map<string, ArchiveRead>([[ARCHIVE.sourcePath, archive]]),
      dataFolderFiles: { kind: 'listed' as const, files: new Map(gameFolderFiles.map((relativePath) => [relativePath.toLowerCase(), { relativePath, path: `/game/Data/${relativePath}` }])) },
    };
    const view = modsViewOn({ value });
    return { ...view, armour: await view.row('Armour'), tooltipOf: view.mods.symbolRows.fileTooltip };
  };

  it('is a loose file\'s row\'s, whatever the case of the path asked', async () => {
    const { tooltipOf, row, armour } = await shownOver({ kind: 'read', answer: [] }, []);

    expect([tooltipOf('B.nif'), (await row('b.nif', armour)).tooltip]).toEqual(['b.nif', 'b.nif']);
  });

  it('is an archived file\'s row\'s, naming the game folder\'s file that wins over it', async () => {
    const { tooltipOf, row, armour } = await shownOver({ kind: 'read', answer: ['meshes/a.nif'] }, ['meshes/a.nif']);
    const leaf = await row('a.nif', await row('meshes', await row('Armour - Main.ba2', armour)));

    expect([tooltipOf('meshes/a.nif'), leaf.tooltip]).toEqual(Array.from({ length: 2 }, () => 'Armour - Main.ba2/meshes/a.nif\nwon by the game folder: /game/Data/meshes/a.nif'));
  });

  it('is an unreadable archive\'s row\'s, saying why', async () => {
    const { tooltipOf, row, armour } = await shownOver({ kind: 'unreadable', reason: 'it is no BA2' }, []);

    expect([tooltipOf('Armour - Main.ba2'), (await row('Armour - Main.ba2', armour)).tooltip]).toEqual(Array.from({ length: 2 }, () => 'Armour - Main.ba2\ncannot be read: it is no BA2'));
  });

  it('is none for a path no mod or Overwrite holds', async () => {
    const { tooltipOf } = await shownOver({ kind: 'read', answer: [] }, ['meshes/c.nif']);

    expect(tooltipOf('meshes/c.nif')).toBeUndefined();
  });
});

describe('a file row says differs when its bytes differ or no line names it, and a folder when a file in it does (mods.md, A row, File and folder)', () => {
  it.each([
    ['a file whose bytes differ, and the folder that holds it', status('ModA', { differing: ['meshes/a.nif'] }), ['differs', 'differs', undefined]],
    ['a file no line names', status('ModA', { namedByNoLine: ['readme.txt'] }), [undefined, undefined, 'differs']],
  ])('says differs on %s, and nothing on a file that matches', async (_case, held, expected) => {
    const { row } = viewHolding([held]);
    const modRow = await row('ModA');
    const meshes = await row('meshes', modRow);

    expect([meshes.description, (await row('a.nif', meshes)).description, (await row('readme.txt', modRow)).description]).toEqual(expected);
  });
});

describe('a file row says ignored when its manifest ignores it, and its menu keys on that (mods.md, A row, File and folder; Menus and keys)', () => {
  it('says ignored on the file its manifest ignores only, and does not count it in the badge', async () => {
    const { row, view } = viewHolding([status('ModA', { ignored: ['readme.txt'], ignoreEntries: ['readme.txt'] })]);
    const modRow = await row('ModA');
    const meshes = await row('meshes', modRow);
    const ignored = await row('readme.txt', modRow);

    expect([ignored.description, ignored.contextValue, (await row('a.nif', meshes)).contextValue, view.badge])
      .toEqual(['ignored', expect.stringMatching(/\bignored\b.*\bignoreEntry\b|\bignoreEntry\b.*\bignored\b/), expect.not.stringMatching(/\bignored\b/), undefined]);
  });

  it('says ignored, with no entry of its own, on a file under an ignored folder', async () => {
    const { row } = viewHolding([status('ModA', { ignored: ['meshes/a.nif'], ignoreEntries: ['meshes'] })]);
    const under = await row('a.nif', await row('meshes', await row('ModA')));

    expect([under.description, under.contextValue]).toEqual(['ignored', expect.not.stringMatching(/ignoreEntry/)]);
    expect(under.contextValue).toMatch(/\bignored\b/);
  });
});

describe('the copy of a file the game gets (symbols.md, The symbols, File)', () => {
  it.each([
    ['a loose copy in a mod', { winner: LOOSE }, LOOSE],
    ['an archived copy in a mod', { winner: ARCHIVED }, ARCHIVED],
    ['a loose copy in a mod, over the game folder\'s', { winner: LOOSE, gameLoose: true }, LOOSE],
    ['the game folder\'s loose copy, over an archived copy in a mod', { winner: ARCHIVED, gameLoose: true }, GAME_LOOSE],
    ['the game folder\'s own copy, when no mod has one', { gameLoose: true }, GAME_LOOSE],
    ['what was searched, when no mod or Data folder file holds it', {}, NOT_FOUND],
    ['what was searched, when the Data folder cannot be listed', { dataFolderUnlisted: true }, { none: `No enabled mod or Overwrite holds ${PATH}, and the Data folder's files could not be listed.` }],
  ] as const)('is %s', (_case, value: Held, copy) => {
    expect(copyTheGameGets(held(value), PATH)).toEqual(copy);
  });

  it('is found by a path in any case', () => {
    expect(copyTheGameGets(held({ winner: LOOSE }), 'Textures/Decals/Stain_D.dds')).toEqual(LOOSE);
  });

  it('is the game folder\'s archived copy, found by a path spelled with backslashes', () => {
    expect(copyTheGameGets(held({ gameFolderArchived: gameLoadsFirst }), 'Textures\\Decals\\Stain_d.dds')).toEqual(GAME_ARCHIVED);
  });
});

describe('a game folder outside the workspace is never a definition (ADR-0001)', () => {
  it.each([
    ['its loose file', { gameLoose: true }, OUTSIDE],
    ['its loose file, which wins over an archived copy in a mod, so that copy is not the answer', { winner: ARCHIVED, gameLoose: true }, OUTSIDE],
    ['an archived copy in a mod, when the game folder holds no loose file', { winner: ARCHIVED }, ARCHIVED],
    ['a loose copy in a mod', { winner: LOOSE, gameLoose: true }, LOOSE],
  ] as const)('%s', (_case, value: Held, copy) => {
    expect(copyTheGameGets(held({ ...value, outsideWorkspace: true }), PATH)).toEqual(copy);
  });
});

describe('the game folder\'s archived copy, ranked as the game loads archives', () => {
  it.each([
    ['is the copy when no mod holds one', { gameFolderArchived: gameLoadsFirst }, GAME_ARCHIVED],
    ['loses to a mod\'s archive that loads after it', { winner: ARCHIVED, gameFolderArchived: gameLoadsFirst }, ARCHIVED],
    ['wins over a mod\'s archive that loads before it', { winner: ARCHIVED, gameFolderArchived: gameLoadsLast }, GAME_ARCHIVED],
    ['loses to a loose copy in a mod, whatever the load order', { winner: LOOSE, gameFolderArchived: gameLoadsLast }, LOOSE],
    ['loses to a loose file in the game folder', { gameLoose: true, gameFolderArchived: gameLoadsLast }, GAME_LOOSE],
  ] as const)('%s', (_case, value: Held, copy) => {
    expect(copyTheGameGets(held(value), PATH)).toEqual(copy);
  });

  it('refuses to rank a mod archive the load order does not hold', () => {
    const unranked: GameFolderArchived = { copies: gameLoadsFirst.copies, loadRank: new Map([[GAME_COPY.archive, 0]]) };

    expect(() => copyTheGameGets(held({ winner: ARCHIVED, gameFolderArchived: unranked }), PATH)).toThrow(MOD_ARCHIVE);
  });
});

describe('what holds a path a plugin source names (source.md, Editing plugin source, story 1)', () => {
  it.each<[string, Value, boolean]>([
    ['a copy the game gets', { stacked: true }, true],
    ['a loose file in a game folder the workspace holds', { gameLoose: true }, true],
    ['a loose file in a game folder outside the workspace', { gameLoose: true, inWorkspace: false }, false],
    ['a file its plugin\'s mod holds that the game does not get', { modFiles: [modFile('Textures/Decals/Stain_d.dds')] }, true],
    ['a file in an archive its plugin\'s mod holds', { modFiles: [modFile('Mod.ba2')], archive: ['Textures/Decals/Stain_d.dds'] }, true],
    ['no file at all', {}, false],
  ])('holds %s: %s', (_what, value, held) => {
    expect(standing(value).holds({ origin: 'Mod' }, 'Textures/Decals/Stain_d.dds')).toBe(held);
  });

  it('holds a path spelled with backslashes', () => {
    expect(standing({ stacked: true }).holds({ origin: 'Mod' }, 'Textures\\Decals\\Stain_d.dds')).toBe(true);
  });

  it.each<[string, Value, boolean]>([
    ['judged while the game folder is in the workspace', {}, true],
    ['not judged while the game folder is outside it', { inWorkspace: false }, false],
    ['not judged while no game folder is found, as before the first read', { gameFolder: NO_GAME_FOLDER, inWorkspace: false }, false],
  ])('is %s', (_what, value, judged) => {
    expect(standing(value).judged()).toBe(judged);
  });
});

describe('a .wav a plugin source names is held by the .xwm the game plays it from (source.md, Editing plugin source, story 1)', () => {
  const holds = (value: Value) => standing(value, 'sound/fx/shot.xwm').holds({ origin: 'Mod' }, 'Sound/FX/shot.wav');

  it('holds it for an .xwm the game gets', () => {
    expect(holds({ stacked: true })).toBe(true);
  });

  it('holds it for an .xwm its plugin\'s mod holds', () => {
    expect(holds({ modFiles: [modFile('Sound/FX/shot.xwm')] })).toBe(true);
  });

  it('holds no .wav when neither file exists', () => {
    expect(holds({})).toBe(false);
  });
});

describe('what a change tells the path problems (ADR-0029, Consequences, bullet 5)', () => {
  const told = (before: InstanceValue, after: InstanceValue): FilesChanged | undefined => {
    const instance = new FakeInstance(before);
    const changes: FilesChanged[] = [];
    pathStandingOf(instance).subscribe((changed) => changes.push(changed));
    instance.publish(before);
    instance.publish(after);
    return changes[1];
  };
  const kept = modFile('a.dds');
  const before = instanceValueFixture({ filesByMod: new Map([['Mod', [kept]]]) });
  const gained = { ...before, filesByMod: new Map([['Mod', [kept, modFile('B.dds')]]]) };

  it('tells the mod that gains a file, with the file it gained', () => {
    expect(told(before, gained)).toEqual([{ origin: modOrigin('Mod'), files: [modFile('B.dds')], gained: [modFile('B.dds')] }]);
  });
});

describe('a loose file in the game folder\'s Data folder', () => {
  it('is found by a path spelled with backslashes', () => {
    const dataFolderFiles = { kind: 'listed' as const, files: new Map([[PATH, { relativePath: PATH, path: GAME_LOOSE_PATH }]]) };

    expect(gameFolderFile({ dataFolderFiles }, 'Textures\\Decals\\Stain_d.dds')).toBe(GAME_LOOSE_PATH);
  });
});
