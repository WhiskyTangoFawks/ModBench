import { describe, it, expect } from 'vitest';
import { acceptingGoodKey, GOOD_KEY, json, nexusAnswering, nexusServing, servingFile78 } from '../../test/support/nexusDouble';
import type { Nexus } from '../nexus';

describe('checking a key', () => {
  it('asks Nexus to validate it, naming the application and sending the key', async () => {
    const { nexus, sent } = nexusAnswering(acceptingGoodKey);

    await nexus.check(GOOD_KEY);

    const [request] = sent;
    expect(request?.url).toBe('https://api.nexusmods.com/v1/users/validate.json');
    expect(request?.headers.get('apikey')).toBe(GOOD_KEY);
    expect(request?.headers.get('Application-Name')).toBe('Modbench');
    expect(request?.headers.get('Application-Version')).toBe('1.2.3');
  });

  it('accepts a key Nexus accepts, and keeps nothing', async () => {
    const { nexus, secrets } = nexusAnswering(acceptingGoodKey);

    expect(await nexus.check(GOOD_KEY)).toEqual({ valid: true, premium: false });
    expect(secrets.held.size).toBe(0);
  });

  it('says a key is a Premium account\'s when Nexus says so', async () => {
    const { nexus } = nexusAnswering(() => json({ name: 'someone', is_premium: true }));

    expect(await nexus.check(GOOD_KEY)).toEqual({ valid: true, premium: true });
  });

  it.each([
    ['a Premium account', json({ is_premium: true }), true],
    ['an account without Premium', json({ is_premium: false }), false],
    ['an answer that says nothing of Premium', json({}), false],
    ['Nexus refusing the key since', new Response('', { status: 401 }), false],
    ['Nexus out of reach', new Error('ENOTFOUND'), false],
  ])('knows the kept key is %s: %s', async (_account, answer, premium) => {
    const { nexus } = nexusAnswering(() => answer);
    await nexus.keep(GOOD_KEY);

    expect(await nexus.premium()).toBe(premium);
  });

  it('is not Premium while logged out, asking nothing', async () => {
    const { nexus, sent } = nexusAnswering(() => json({ is_premium: true }));

    expect([await nexus.premium(), sent]).toEqual([false, []]);
  });

  it.each([
    ['refuses a key Nexus refuses', new Response('', { status: 401 }), 'Nexus refused this key.'],
    ['names the status when Nexus answers anything else', new Response('', { status: 503 }), 'Nexus answered 503.'],
    ['says why when Nexus cannot be reached', new Error('getaddrinfo ENOTFOUND'), 'Could not reach Nexus: getaddrinfo ENOTFOUND'],
  ])('%s', async (_name, answer, reason) => {
    const { nexus } = nexusAnswering(() => answer);

    expect(await nexus.check('k')).toEqual({ valid: false, reason });
  });
});

describe('keeping and forgetting a key', () => {
  it('is logged out until a key is kept, and logged out again once it is forgotten', async () => {
    const { nexus, secrets } = nexusAnswering(acceptingGoodKey);
    expect(await nexus.loggedIn()).toBe(false);

    await nexus.keep(GOOD_KEY);
    expect(await nexus.loggedIn()).toBe(true);
    expect([...secrets.held.values()]).toEqual([GOOD_KEY]);

    await nexus.forget();
    expect(await nexus.loggedIn()).toBe(false);
    expect(secrets.held.size).toBe(0);
  });

  it('tells a listener of each login change, and of no other secret', async () => {
    const { nexus, secrets } = nexusAnswering(acceptingGoodKey);
    let changes = 0;
    nexus.onDidChangeLogin(() => { changes++; });

    await nexus.keep(GOOD_KEY);
    await nexus.forget();
    await secrets.store('another.secret', 'x');

    expect(changes).toBe(2);
  });
});

describe('asking Nexus while logged out', () => {
  it.each<[string, (nexus: Nexus) => Promise<unknown>]>([
    ['a mod\'s newest version', (nexus) => nexus.newestVersion({ game: 'fallout4', modId: '7' })],
    ['which file has an MD5', (nexus) => nexus.fileByMd5({ games: ['fallout4'], md5: 'd41d8cd98f00b204e9800998ecf8427e', fileName: 'a.7z' })],
    ['which file of a mod bears a name', (nexus) => nexus.fileByName({ game: 'fallout4', modID: '7', fileName: 'a.7z' })],
    ["a mod's files", (nexus) => nexus.filesOf({ game: 'fallout4', modID: '7' })],
    ['to download a file', (nexus) => nexus.download({ game: 'fallout4', modID: '7', fileID: '78' })],
  ])('refuses %s, asking nothing', async (_case, ask) => {
    const { nexus, sent } = await nexusServing(servingFile78('the bytes'), false);

    expect([await ask(nexus), sent]).toEqual([{ found: false, reason: 'You are not logged in to Nexus.' }, []]);
  });
});
