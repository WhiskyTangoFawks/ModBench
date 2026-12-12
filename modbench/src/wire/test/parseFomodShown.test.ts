import { describe, expect, it } from 'vitest';
import { parseFomodShown } from '../fomodPage';

describe('the messages of the FOMOD page', () => {
  const state = { module: 'M', steps: [], current: 0 };

  it.each([
    ['the state the host shows, with Manual', { type: 'fomodState', state, manual: true }, { type: 'fomodState', state, manual: true }],
    ['the state the host shows, with no Manual', { type: 'fomodState', state, manual: false }, { type: 'fomodState', state, manual: false }],
    ['the state the host shows as one with no Manual, when it does not say', { type: 'fomodState', state }, { type: 'fomodState', state, manual: false }],
    ['nothing from a message of another type', { type: 'other', state }, undefined],
  ])('the page reads %s', (_, message, shown) => {
    expect(parseFomodShown(message)).toEqual(shown);
  });
});
