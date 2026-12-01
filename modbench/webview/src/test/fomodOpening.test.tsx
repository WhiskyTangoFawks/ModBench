import { fireEvent, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

import { FOMOD_MOVE, FOMOD_READY } from '../../../src/wire/fomodPage';
import '@testing-library/jest-dom';

import { show, sent, inFomodTests } from './FomodScene';

vi.mock('../vscode', () => ({ fomodHost: { postMessage: vi.fn() } }));

describe('the FOMOD installer page', () => {
  inFomodTests();

  it('tells the host it is ready, and shows nothing until the installer sends a state', () => {
    expect(sent()).toEqual([{ type: FOMOD_READY }]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

    it('shows the module\'s name, and Install alone for an installer with no step to see', () => {
    show([]);

    expect(screen.getByRole('heading', { name: 'My Module' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    expect(sent().at(-1)).toEqual({ type: FOMOD_MOVE, move: { kind: 'continue', forward: true, stepId: 0 } });
  });
});
