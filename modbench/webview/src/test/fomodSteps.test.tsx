import { fireEvent, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

import { FOMOD_MOVE } from '../../../src/wire/fomodPage';
import '@testing-library/jest-dom';

import { step, show, sent, inFomodTests } from './FomodScene';

vi.mock('../vscode', () => ({ fomodHost: { postMessage: vi.fn() } }));

describe('the FOMOD installer page', () => {
  inFomodTests();

  it('reads Next until the last step it can see, and Install there', () => {
    const steps = [step(0, 'One', true), step(1, 'Two', false), step(2, 'Three', true)];

    show(steps, 0);
    expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();

    show(steps, 2);
    expect(screen.getByRole('button', { name: 'Install' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled();
  });

    it('sends Back as a move back from the step it is on', () => {
    show([step(0, 'One', true), step(1, 'Two', true)], 1);

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    expect(sent().at(-1)).toEqual({ type: FOMOD_MOVE, move: { kind: 'continue', forward: false, stepId: 1 } });
  });

    it('offers Back only after a step it can see', () => {
    show([step(0, 'Hidden', false), step(1, 'One', true), step(2, 'Two', true)], 1);
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();

    show([step(0, 'Hidden', false), step(1, 'One', true), step(2, 'Two', true)], 2);
    expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled();
  });

  it('offers no Manual where the host offers none (mods-fomod.md, Steps, story 4)', () => {
    show([step(0, 'One', true)], 0, {}, false);

    expect(screen.queryByRole('button', { name: 'Manual' })).not.toBeInTheDocument();
  });

    it.each([
    ['Manual', () => fireEvent.click(screen.getByRole('button', { name: 'Manual' })), { kind: 'manual' }],
    ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })), { kind: 'cancel' }],
    ['Esc', () => fireEvent.keyDown(window, { key: 'Escape' }), { kind: 'cancel' }],
  ])('sends %s', (_, act_, move) => {
    show([step(0, 'One', true)]);

    act_();

    expect(sent().at(-1)).toEqual({ type: FOMOD_MOVE, move });
  });
});
