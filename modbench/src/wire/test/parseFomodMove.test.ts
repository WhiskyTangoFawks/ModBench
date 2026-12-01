import { describe, expect, it } from 'vitest';
import { parseFomodMove } from '../fomodPage';

describe('the messages of the FOMOD page', () => {
  it.each([
    ['a move it knows', { type: 'fomodMove', move: { kind: 'manual' } }, { kind: 'manual' }],
    ['nothing from a move it does not know', { type: 'fomodMove', move: { kind: 'format' } }, undefined],
  ])('the host reads %s', (_, message, move) => {
    expect(parseFomodMove(message)).toEqual(move);
  });
});
