import { describe, expect, it } from 'vitest';
import { parseFomodShown } from '../fomodPage';

describe('the messages of the FOMOD page', () => {
  const state = { module: 'M', steps: [], current: 0 };

  it.each([
    ['the state the host shows', { type: 'fomodState', state }, { type: 'fomodState', state }],
    ['nothing from a message of another type', { type: 'other', state }, undefined],
  ])('the page reads %s', (_, message, shown) => {
    expect(parseFomodShown(message)).toEqual(shown);
  });
});
