import { describe, expect, it } from 'vitest';
import { GOOD_KEY } from '../../test/support/nexusDouble';
import { live, loginOver } from './nexusLoginScene';

describe('logOut', () => {
  it('forgets the key', async () => {
    const { commands, nexus } = loginOver();
    await commands.logIn(GOOD_KEY, live);

    expect(await commands.logOut()).toEqual({ applied: true, wrote: true });
    expect(await nexus.loggedIn()).toBe(false);
  });

  it('refuses rather than throwing when the secret store cannot forget the key', async () => {
    const { commands, secrets } = loginOver();
    secrets.delete = () => Promise.reject(new Error('keyring locked'));

    expect(await commands.logOut()).toEqual({ applied: false, refusal: 'keyring locked' });
  });
});
