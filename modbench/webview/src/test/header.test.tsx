import { screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import '@testing-library/jest-dom';

import { compareResult, renderPanel } from './RecordPanelScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

describe('RecordPanel', () => {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the record type as xEdit names it, then EditorID [FormKey], in one line with no controls', async () => {
    renderPanel({ ...compareResult, recordTypeName: 'Weapon' });
    const header = await screen.findByText('Weapon TestNPC [000001:Fallout4.esm]');
    expect(header.querySelector('input, button, select')).toBeNull();
  });

  it('reads the FormKey alone after the record type when there is no EditorID', async () => {
    renderPanel({
      ...compareResult, recordTypeName: 'Weapon',
      overrides: compareResult.overrides.map(o => ({ ...o, editorId: null })),
    });
    expect(await screen.findByText('Weapon 000001:Fallout4.esm')).toBeInTheDocument();
  });

  it('shows field names from the diff table', async () => {
    renderPanel(compareResult);
    await waitFor(() => expect(screen.getByText('Name')).toBeInTheDocument());
  });

  it('shows each override\'s own field value in its own column, master leftmost and winner rightmost as in xEdit', async () => {
    renderPanel(compareResult);
    await waitFor(() => expect(screen.getByText('Override Name')).toBeInTheDocument());
    const master = screen.getByText('Original Name');
    const winner = screen.getByText('Override Name');
    expect(master.compareDocumentPosition(winner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

});
