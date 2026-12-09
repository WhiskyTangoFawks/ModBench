import { afterEach, describe, expect, it } from 'vitest';
import type { InstanceReading } from '../../instanceAdapter/instanceAdapter';
import { disposeLoaded, loader } from './loader';
import { settled } from '../../test/support/eventually';
import { filesOfMod, mod } from './instanceScene';

afterEach(disposeLoaded);

describe('Instance — a value that survives a bad read', () => {
  it('keeps the previous value, logs, and reports the failure to failure subscribers when the reading fails after a value has landed', async () => {
    const { instance, fake, errorLines } = loader({ mods: [mod('A')] });
    await instance.refresh();
    const value = instance.value;
    const before = instance.sequence;
    const failures: (string | undefined)[] = [];
    instance.onReadFailure(() => failures.push(instance.readFailure));

    fake.failReading('ModOrganizer.ini is half-written');
    await instance.refresh();

    expect(instance.value).toBe(value);
    expect(instance.sequence).toBe(before);
    expect(errorLines).toHaveLength(1);
    expect(errorLines[0]).toContain('ModOrganizer.ini');
    expect(failures).toEqual(['ModOrganizer.ini is half-written']);
    expect(instance.readFailure).toBe(failures[0]);
  });

  it('refuses a write told to it when the read that was to hold the file fails, so the gesture learns of it', async () => {
    const { instance, fake } = loader({ mods: [mod('A')] });
    await instance.refresh();

    fake.failReading('ModOrganizer.ini is half-written');

    await expect(instance.told(['/instance/profiles/Default/modlist.txt'])).rejects.toThrow('ModOrganizer.ini is half-written');
  });

  it('reports a failed first read to failure subscribers, so a tree can settle on an error node, holds the sequence at 0, and lands the next successful read at sequence 1', async () => {
    const { instance, fake } = loader({ mods: [mod('A')] });
    fake.failReading('ModOrganizer.ini is empty');
    const failures: (string | undefined)[] = [];
    const landed: number[] = [];
    instance.onReadFailure(() => failures.push(instance.readFailure));
    instance.subscribe((_value, sequence) => { landed.push(sequence); });

    await instance.refresh();

    expect(failures).toEqual(['ModOrganizer.ini is empty']);
    expect(landed).toEqual([]);
    expect(instance.sequence).toBe(0);

    fake.failReading(undefined);
    await instance.refresh();

    expect(landed).toEqual([1]);
    expect(instance.readFailure).toBeUndefined();
    expect(failures).toHaveLength(1);
  });

  it('writes one Output line per failure reason while the reads keep failing the same way, and again when the reason changes', async () => {
    const { instance, fake, errorLines } = loader({ mods: [mod('A')] });
    await instance.refresh();

    fake.failReading('ModOrganizer.ini is half-written');
    await instance.refresh();
    await instance.refresh();
    expect(errorLines).toHaveLength(1);

    fake.failReading('plugins.txt is locked');
    await instance.refresh();
    expect(errorLines).toHaveLength(2);
    expect(errorLines[1]).toContain('plugins.txt is locked');
  });

  it('writes the line again when the same failure returns after a read landed', async () => {
    const { instance, fake, errorLines } = loader({ mods: [mod('A')] });
    fake.failReading('ModOrganizer.ini is empty');
    await instance.refresh();
    fake.failReading(undefined);
    await instance.refresh();
    fake.failReading('ModOrganizer.ini is empty');
    await instance.refresh();

    expect(errorLines).toHaveLength(2);
  });

  it('publishes an empty mod list, since zero mods is legal', async () => {
    const { instance, fake } = loader({ mods: [mod('A')], modFiles: new Map([['A', filesOfMod('A', 'a.dds')]]) });
    await instance.refresh();
    const before = instance.sequence;

    fake.read({ mods: [], modFiles: new Map() });
    await instance.refresh();

    expect(instance.value.mods).toEqual([]);
    expect(instance.value.filesByMod.size).toBe(0);
    expect(instance.sequence).toBe(before + 1);
  });

  it('keeps the file conflict index across a refresh that changed no listing, and builds it again when a listing changed', async () => {
    const modFiles = new Map([['A', filesOfMod('A', 'a.dds')]]);
    const { instance, fake } = loader({ mods: [mod('A')], modFiles });
    await instance.refresh();
    const first = instance.value.files;

    fake.read({ modFiles: new Map(modFiles) });
    await instance.refresh();
    const unchanged = instance.value.files;
    fake.read({ modFiles: new Map([['A', filesOfMod('A', 'a.dds', 'b.dds')]]) });
    await instance.refresh();

    expect(unchanged).toBe(first);
    expect(instance.value.files).not.toBe(first);
  });

  it('keeps recomputing after a subscriber throws', async () => {
    const { instance } = loader();
    const seen: number[] = [];
    const thrown: (string | undefined)[] = [];
    instance.onListenerOutcome(({ threw }) => thrown.push(threw));
    instance.subscribe(() => {
      throw new Error('subscriber exploded');
    });
    instance.subscribe((_value, sequence) => { seen.push(sequence); });

    await instance.refresh();
    await instance.refresh();

    expect(seen).toEqual([1, 2]);
    expect(thrown).toEqual(['subscriber exploded', undefined, 'subscriber exploded', undefined]);
  });

  it('settles a refresh once the subscribers it handed the value to have settled', async () => {
    const { instance } = loader();
    let finish!: () => void;
    const finished: string[] = [];
    instance.subscribe(() => new Promise<void>((resolve) => { finish = resolve; }));
    instance.subscribe(() => { finished.push('another subscriber'); });

    const refreshed = instance.refresh().then(() => finished.push('refresh'));
    await settled(() => { expect(finish).toBeDefined(); });
    expect(finished).toEqual(['another subscriber']);
    finish();
    await refreshed;

    expect(finished).toEqual(['another subscriber', 'refresh']);
  });

  it('answers a write told to it once its value holds the file, before its subscribers have settled', async () => {
    const { instance } = loader();
    await instance.refresh();
    instance.subscribe(() => new Promise<void>(() => undefined));
    const reads: (readonly string[] | undefined)[] = [];
    instance.subscribe((_value, _sequence, { named }) => { reads.push(named); });

    await instance.told(['/instance/profiles/Default/modlist.txt']);

    expect(reads).toEqual([['/instance/profiles/Default/modlist.txt']]);
  });

  it('names to its subscribers every path a read was asked for but the ones the reading says it found as it held them', async () => {
    const { instance } = loader({ unchangedFiles: ['/instance/profiles/Default/modlist.txt'] });
    await instance.refresh();
    const reads: (readonly string[])[] = [];
    instance.subscribe((_value, _sequence, { named }) => { reads.push(named); });

    await instance.refresh(['/instance/profiles/Default/modlist.txt', '/instance/mods/A/A.esp']);

    expect(reads).toEqual([['/instance/mods/A/A.esp']]);
  });

  it('hands each reading the reading its value last landed from, though a read failed between', async () => {
    const handed: (InstanceReading | undefined)[] = [];
    const answered: InstanceReading[] = [];
    const { instance, fake } = loader({}, (adapter) => ({
      ...adapter,
      reading: async (reread, landed) => {
        handed.push(landed);
        const reading = { ...(await adapter.reading(reread)) };
        answered.push(reading);
        return reading;
      },
    }));
    await instance.refresh();
    fake.failReading('ModOrganizer.ini is half-written');
    await instance.refresh();
    fake.failReading(undefined);
    await instance.refresh();
    await instance.refresh();

    expect(handed.map((reading) => (reading === undefined ? 'none' : answered.indexOf(reading)))).toEqual(['none', 0, 0, 1]);
  });

  it('hands each reading the reading its value last landed from, though a reading between answered and its value failed', async () => {
    const handed: (InstanceReading | undefined)[] = [];
    const answered: InstanceReading[] = [];
    let spoiled: Partial<InstanceReading> = {};
    const { instance } = loader({}, (adapter) => ({
      ...adapter,
      reading: async (reread, landed) => {
        handed.push(landed);
        const answer = { ...(await adapter.reading(reread)), ...spoiled };
        answered.push(answer);
        return answer;
      },
    }));
    await instance.refresh();
    spoiled = { trustingKept: () => Promise.reject(new Error('a file is half-written')) };
    await instance.refresh();
    spoiled = {};
    await instance.refresh();

    expect(instance.readFailure).toBeUndefined();
    expect(handed.map((reading) => (reading === undefined ? 'none' : answered.indexOf(reading)))).toEqual(['none', 0, 0]);
  });

  it('lands nothing for a read that finds nothing new: the value and its sequence hold, and no subscriber is told', async () => {
    const { instance } = loader({ unchangedFiles: ['/instance/profiles/Default/modlist.txt'] });
    await instance.refresh();
    const before = instance.value;
    const told: number[] = [];
    instance.subscribe((_value, sequence) => { told.push(sequence); });

    await instance.refresh(['/instance/profiles/Default/modlist.txt']);

    expect(instance.value).toBe(before);
    expect({ sequence: instance.sequence, told }).toEqual({ sequence: 1, told: [] });
  });

  it('recomputes again while a subscriber has not settled, and holds only its own refresh', async () => {
    const { instance } = loader();
    const heard: number[] = [];
    instance.subscribe((_value, sequence) => {
      heard.push(sequence);
      return sequence === 1 ? new Promise<void>(() => undefined) : undefined;
    });

    void instance.refresh();
    await settled(() => { expect(heard).toEqual([1]); });
    await instance.refresh();

    expect(heard).toEqual([1, 2]);
  });

  it('tells of a subscriber whose promise rejects, and keeps recomputing', async () => {
    const { instance } = loader();
    const thrown: (string | undefined)[] = [];
    instance.onListenerOutcome(({ threw }) => thrown.push(threw));
    instance.subscribe(() => Promise.reject(new Error('derivation exploded')));

    await instance.refresh();
    await instance.refresh();

    expect(thrown).toEqual(['derivation exploded', 'derivation exploded']);
  });

  it('tells of a read-failure listener that throws, as one that follows a failed read', async () => {
    const { instance, fake } = loader();
    const outcomes: { during: string; threw: string | undefined }[] = [];
    instance.onListenerOutcome(({ during, threw }) => outcomes.push({ during, threw }));
    instance.onReadFailure(() => { throw new Error('failure listener exploded'); });
    fake.failReading('unreadable');

    await instance.refresh();

    expect(outcomes).toEqual([{ during: 'read-failure', threw: 'failure listener exploded' }]);
  });
});
