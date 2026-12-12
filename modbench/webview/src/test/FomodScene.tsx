import { act, render } from '@testing-library/react';
import { vi, beforeEach } from 'vitest';
import { FomodInstallerView } from '../FomodInstaller';
import { fomodHost } from '../vscode';
import { FOMOD_STATE, type FomodGroup, type FomodOption, type FomodState, type FomodStep } from '../../../src/wire/fomodPage';
import '@testing-library/jest-dom';

export const option = (id: number, name: string, over: Partial<FomodOption> = {}): FomodOption =>
  ({ id, selected: false, name, description: '', image: '', type: 'Optional', ...over });

export const group = (id: number, name: string, type: FomodGroup['type'], ...options: FomodOption[]): FomodGroup => ({ id, name, type, options });

export const step = (id: number, name: string, visible: boolean, ...groups: FomodGroup[]): FomodStep =>
  ({ id, name, visible, optionalFileGroups: { group: groups } });

const HEADER = { module: 'My Module', author: '', version: '', website: '', image: '' };

export const show = (steps: FomodStep[], current = 0, header: Partial<FomodState> = {}, manual = true): void => {
  const state: FomodState = { ...HEADER, ...header, steps, current };
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { type: FOMOD_STATE, state, manual } })); });
};

export const sent = () => vi.mocked(fomodHost.postMessage).mock.calls.map(([message]) => message);

export function inFomodTests(): void {
  beforeEach(() => {
    vi.mocked(fomodHost.postMessage).mockClear();
    render(<FomodInstallerView />);
  });
}
