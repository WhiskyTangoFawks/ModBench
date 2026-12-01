import { describe, it, expect } from 'vitest';
import { json, nexusServing } from '../../test/support/nexusDouble';

describe('asking for a mod\'s newest version', () => {
  const FILES = 'https://api.nexusmods.com/v1/games/fallout4/mods/7/files.json';
  const PAGE = 'https://api.nexusmods.com/v1/games/fallout4/mods/7.json';
  const MAIN = 1;
  const OLD = 4;
  const REMOVED = 6;
  const file = (file_id: number, version: string, category_id: number, file_name = `f${file_id}.7z`) => ({ file_id, version, category_id, file_name });
  const update = (old_file_id: number, new_file_id: number) => ({ old_file_id, new_file_id });

  const asking = async (answers: Record<string, Response | Error>, installed: { fileId?: string; fileName?: string; fileStatus?: number } = {}) => {
    const { nexus, sent } = await nexusServing(answers);
    return { result: await nexus.newestVersion({ game: 'fallout4', modId: '7', ...installed }), sent };
  };

  it('asks the mod\'s file list alone when the installed file is in it', async () => {
    const { sent } = await asking({ [FILES]: json({ files: [file(1, '1.0', MAIN)], file_updates: [] }) }, { fileId: '1' });

    expect(sent.map(({ url }) => url)).toEqual([FILES]);
  });

  it('gives the installed file\'s own version when nothing replaced it', async () => {
    const { result } = await asking({ [FILES]: json({ files: [file(1, '1.0', MAIN)], file_updates: [] }) }, { fileId: '1' });

    expect(result).toEqual({ found: true, version: '1.0' });
  });

  it.each([
    ['walks the update chain to the newest active file', [file(1, '1.0', OLD), file(2, '1.1', OLD), file(3, '1.2', MAIN)], [update(1, 2), update(2, 3)], '1.2'],
    ['prefers the newest of several active successors', [file(1, '1.0', OLD), file(2, '1.1', MAIN), file(3, '1.2', MAIN)], [update(1, 2), update(2, 3)], '1.2'],
    ['skips a successor the files list lacks', [file(1, '1.0', MAIN), file(2, '1.1', MAIN)], [update(1, 2), update(2, 3)], '1.1'],
    ['gives an obsolete file the newest successor that can still be downloaded', [file(1, '1.0', OLD), file(2, '1.1', OLD), file(3, '1.2', REMOVED)], [update(1, 2), update(2, 3)], '1.1'],
    ['ends a chain that loops, at the file the loop leaves it on', [file(1, '1.0', OLD), file(2, '1.1', OLD)], [update(1, 2), update(2, 1)], '1.0'],
  ])('%s', async (_name, files, file_updates, version) => {
    const { result } = await asking({ [FILES]: json({ files, file_updates }) }, { fileId: '1' });

    expect(result).toEqual({ found: true, version });
  });

  it('finds the installed file by its name when no file ID is recorded', async () => {
    const files = [file(1, '1.0', OLD, 'Mod-1.0.7z'), file(2, '2.0', MAIN, 'Mod-2.0.7z')];
    const { result } = await asking({ [FILES]: json({ files, file_updates: [update(1, 2)] }) }, { fileName: 'mod-1.0.7Z' });

    expect(result).toEqual({ found: true, version: '2.0' });
  });

  it('finds an archived file by the name the update chain keeps', async () => {
    const files = [file(2, '2.0', MAIN)];
    const updates = [{ old_file_id: 1, new_file_id: 2, old_file_name: 'Old.7z', new_file_name: 'f2.7z' }];
    const { result } = await asking({ [FILES]: json({ files, file_updates: updates }) }, { fileName: 'old.7z' });

    expect(result).toEqual({ found: true, version: '2.0' });
  });

  it('falls back to the mod page\'s version when no file can be told', async () => {
    const answers = { [FILES]: json({ files: [file(1, '1.0', MAIN)], file_updates: [] }), [PAGE]: json({ version: '3.0' }) };
    const { result, sent } = await asking(answers, { fileName: 'unknown.7z' });

    expect(result).toEqual({ found: true, version: '3.0' });
    expect(sent.map(({ url }) => url)).toEqual([FILES, PAGE]);
  });

  it.each([
    ['an optional file', 3],
    ['a miscellaneous file', 5],
  ])('refuses the mod page\'s version for %s, which Nexus versions apart from the mod', async (_name, fileStatus) => {
    const answers = { [FILES]: json({ files: [], file_updates: [] }), [PAGE]: json({ version: '3.0' }) };

    const { result, sent } = await asking(answers, { fileName: 'unknown.7z', fileStatus });

    expect(result).toEqual({ found: false, reason: "its file is an optional or miscellaneous file, whose version is not the mod's" });
    expect(sent.map(({ url }) => url)).toEqual([FILES]);
  });

  it('still gives the chain\'s version for an optional file', async () => {
    const { result } = await asking({ [FILES]: json({ files: [file(1, '1.0', 3)], file_updates: [] }) }, { fileId: '1', fileStatus: 3 });

    expect(result).toEqual({ found: true, version: '1.0' });
  });

  it.each([
    ['a file list in a form it does not read', '{"files":"none"}'],
    ['an answer that is not JSON', '<html>'],
  ])('refuses the mod, and does not fall back to the mod page, for %s', async (_name, body) => {
    const { result, sent } = await asking({ [FILES]: new Response(body, { status: 200 }), [PAGE]: json({ version: '3.0' }) }, { fileId: '1' });

    expect(result).toEqual({ found: false, reason: 'Nexus answered its file list in a form Modbench does not read.' });
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['says Nexus does not hold a mod it answers 404 for', new Response('', { status: 404 }), 'Nexus does not hold this mod.'],
    ['names the status when Nexus answers anything else', new Response('', { status: 503 }), 'Nexus answered 503.'],
    ['says why when Nexus cannot be reached', new Error('getaddrinfo ENOTFOUND'), 'Could not reach Nexus: getaddrinfo ENOTFOUND'],
  ])('%s', async (_name, answer, reason) => {
    const { result } = await asking({ [FILES]: answer }, { fileId: '1' });

    expect(result).toEqual({ found: false, reason });
  });

});
