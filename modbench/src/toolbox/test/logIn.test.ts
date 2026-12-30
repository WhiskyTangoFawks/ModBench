import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./nexusCommandsVscode')).nexusCommandsVscode());

import { AgentCall } from '../../drivingLib/agentGesture';
import { LOGGED_IN_KEY, PREMIUM_KEY } from '../../test/support/manifest';
import { GOOD_KEY, json } from '../../test/support/nexusDouble';
import { aWriteInFlight } from '../../test/support/writeInFlight';
import { settled } from '../../test/support/eventually';
import { progressSteps } from '../../test/support/recordedProgress';
import { contextKeys, boxes } from './nexusCommandsVscode';
import { registered, recordingTheRow, run, openPrompt, inNexusCommandTests } from './nexusCommandsScene';

inNexusCommandTests();

describe('Log in', () => {
  it('prompts for the key as a password', () => {
    registered();

    const { box } = openPrompt();

    expect(box.password).toBe(true);
  });

  it('asks Nexus nothing until the key is accepted, and nothing when Esc closes the prompt', async () => {
    const { sent, nexus } = registered();
    const { box, done } = openPrompt();
    box.value = 'typing';

    box.hide();
    await done;

    expect(sent).toEqual([]);
    expect(await nexus.loggedIn()).toBe(false);
  });

  it('reports under the nexus tag', () => {
    expect(registered().tags).toEqual(['nexus']);
  });

  it('keeps the prompt open on a refused key, saying why in the prompt and in the Output', async () => {
    const { reporter } = registered();
    const { box } = openPrompt();
    box.value = 'wrong';

    await box.accept();

    expect(box.hidden).toBe(false);
    expect(box.validationMessage).toBe('Nexus refused this key.');
    expect(reporter.shownFailures).toEqual([{ severity: 'error', message: 'Nexus did not take the key.', detail: 'Nexus refused this key.' }]);
    expect(reporter.reports).toEqual([]);
  });

  it('keeps nothing and says nothing when Esc closes the prompt while Nexus is checking', async () => {
    const { nexus, reporter } = registered();
    const { box, done } = openPrompt();
    box.value = GOOD_KEY;

    const accepting = box.accept();
    box.hide();
    await accepting;
    await done;

    expect(await nexus.loggedIn()).toBe(false);
    expect(reporter.shownFailures).toEqual([]);
  });

  it('validates a key accepted twice while the check is in flight once, and asks once more whether it is Premium', async () => {
    const { sent } = registered();
    const { box } = openPrompt();
    box.value = GOOD_KEY;

    await Promise.all([box.accept(), box.accept()]);

    await settled(() => expect(contextKeys.has(PREMIUM_KEY)).toBe(true));
    expect(sent).toHaveLength(2);
  });

  it('validates the key it accepts once, closes the prompt, and marks the user logged in', async () => {
    const { sent } = registered();
    const { box, done } = openPrompt();
    box.value = GOOD_KEY;

    await box.accept();
    await done;

    await settled(() => expect(contextKeys.get(LOGGED_IN_KEY)).toBe(true));
    await settled(() => expect(contextKeys.has(PREMIUM_KEY)).toBe(true));
    expect(sent).toHaveLength(2);
  });
});

describe('The Toolbox while the log in changes (common.md, A gesture that writes, story 1)', () => {
  const slowly = (secrets: ReturnType<typeof registered>['secrets']) => {
    const get = secrets.get;
    const answered = new Promise((r) => { setTimeout(r, 20); });
    secrets.get = async (name) => { await answered; return get(name); };
  };
  const slowlyAndToldLate = (secrets: ReturnType<typeof registered>['secrets']) => {
    const { get, delete: forgetAndTell } = secrets;
    secrets.delete = (name) => { secrets.held.delete(name); return Promise.resolve(); };
    secrets.get = async (name) => {
      secrets.get = get;
      slowly(secrets);
      await Promise.resolve();
      void forgetAndTell(name);
      return get(name);
    };
  };

  it('shows its progress from the key\'s submission, not from the prompt, until the row has read the log in', async () => {
    const { secrets } = registered();
    await recordingTheRow('logged out');
    slowly(secrets);
    const { box, done } = openPrompt();
    box.value = GOOD_KEY;
    const whilePrompting = [...progressSteps];

    await box.accept();
    await done;

    expect([whilePrompting, progressSteps]).toEqual([[], ['progress opens on modbench.toolbox', 'the row says logged in', 'progress closes']]);
  });

  it.each([
    ['before log out reads it', slowly],
    ['while log out reads it', slowlyAndToldLate],
  ])('shows its progress from log out until the row has read the log in, told of the change %s', async (_case, reading) => {
    const { nexus, secrets } = registered();
    await nexus.keep(GOOD_KEY);
    await recordingTheRow('logged in');
    reading(secrets);

    await run('modbench.instance.logOut');

    expect(progressSteps).toEqual(['progress opens on modbench.toolbox', 'the row says logged out', 'progress closes']);
  });

  it('ends log out with a read that fails, and the row stays as it was', async () => {
    const { nexus, secrets } = registered();
    await nexus.keep(GOOD_KEY);
    await recordingTheRow('logged in');
    secrets.get = () => Promise.reject(new Error('keyring locked'));

    await run('modbench.instance.logOut');

    expect(progressSteps).toEqual(['progress opens on modbench.toolbox', 'the row says logged in', 'progress closes']);
  });
});

describe('Log in while a write is in flight', () => {
  it('tells the user once that the write was refused, keeps the prompt open, and never says Nexus refused the key', async () => {
    const { told } = aWriteInFlight();
    const { sent, reporter } = registered();
    const { box } = openPrompt();
    box.value = GOOD_KEY;

    await box.accept();

    expect({
      sent, hidden: box.hidden, validationMessage: box.validationMessage, shownOnSurface: reporter.shownFailures,
      told: told.reports.map(({ message }) => message),
    }).toEqual({
      sent: [], hidden: false, validationMessage: undefined, shownOnSurface: [],
      told: ['modbench.instance.logIn did not start: modbench.test.held is still writing.'],
    });
  });
});

describe('Premium', () => {
  it.each([[true], [false]])('marks the user as Premium when Nexus says so: %s', async (premium) => {
    const { nexus } = registered(undefined, json({ is_premium: premium }));
    await nexus.keep(GOOD_KEY);

    await settled(() => expect(contextKeys.get(PREMIUM_KEY)).toBe(premium));
  });
});

describe('The logged-in context key', () => {
  it('follows a key kept or forgotten elsewhere, since the secret store tells every window', async () => {
    const { secrets } = registered();
    await settled(() => expect(contextKeys.get(LOGGED_IN_KEY)).toBe(false));

    await secrets.store('modbench.nexus.apiKey', GOOD_KEY);
    await settled(() => expect(contextKeys.get(LOGGED_IN_KEY)).toBe(true));

    await secrets.delete('modbench.nexus.apiKey');
    await settled(() => expect(contextKeys.get(LOGGED_IN_KEY)).toBe(false));
  });

  it('is one line in the Output and no notification when the secret store cannot be read, since the Toolbox says it', async () => {
    const { reporter } = registered('get');

    await settled(() => expect(reporter.shownFailures).toEqual([
      { severity: 'error', message: 'Could not read whether you are logged in to Nexus.', detail: 'keyring locked' },
    ]));
    expect(reporter.reports).toEqual([]);
  });
});

describe('Log out', () => {
  it('forgets the key and marks the user logged out, asking nothing', async () => {
    const { nexus } = registered();
    await nexus.keep(GOOD_KEY);
    await settled(() => expect(contextKeys.get(LOGGED_IN_KEY)).toBe(true));

    await run('modbench.instance.logOut');

    await settled(() => expect(contextKeys.get(LOGGED_IN_KEY)).toBe(false));
    expect(boxes).toEqual([]);
  });

  it('says why in a notification when the key cannot be forgotten', async () => {
    const { reporter } = registered('delete');

    await run('modbench.instance.logOut');

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Failed to log out of Nexus.', detail: 'keyring locked' }]);
  });
});

describe('Log out, called by an agent', () => {
  it('forgets the key and answers it landed', async () => {
    const { nexus, reporter } = registered();
    await nexus.keep(GOOD_KEY);

    expect([await run('modbench.instance.logOut', new AgentCall([], {})), await nexus.loggedIn(), reporter.reports]).toEqual([
      { applied: true }, false, [],
    ]);
  });

  it('answers the reason when the key cannot be forgotten, and reports nothing', async () => {
    const { reporter } = registered('delete');

    expect([await run('modbench.instance.logOut', new AgentCall([], {})), reporter.reports]).toEqual([{ applied: false, refusal: 'keyring locked' }, []]);
  });
});
