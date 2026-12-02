import { describe, it, expect } from 'vitest';
import { modArgumentOf, pluginArgumentOf } from '../argument';

const plugin = { name: 'A.esp', origin: 'ModA' };

describe('the Argument a row or context carries', () => {
  it.each<[string, (carrier: unknown) => unknown, unknown, unknown]>([
    ['a mod', modArgumentOf, { argument: { kind: 'mod', name: 'ModA' } }, { kind: 'mod', name: 'ModA' }],
    ['a plugin', pluginArgumentOf, { argument: { kind: 'plugin', plugin } }, { kind: 'plugin', plugin }],
    ['none for a mod read from a plugin', modArgumentOf, { argument: { kind: 'plugin', plugin } }, undefined],
    ['none for a plugin read from a mod', pluginArgumentOf, { argument: { kind: 'mod', name: 'ModA' } }, undefined],
    ['none for a plugin named by its filename alone', pluginArgumentOf, { argument: { kind: 'plugin', plugin: 'A.esp' } }, undefined],
    ['none for a mod that names no mod', modArgumentOf, { argument: { kind: 'mod' } }, undefined],
    ['none for no carrier', modArgumentOf, undefined, undefined],
  ])('is %s', (_case, parse, carrier, expected) => {
    expect(parse(carrier)).toEqual(expected);
  });
});
