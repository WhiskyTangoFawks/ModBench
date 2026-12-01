import { fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import '@testing-library/jest-dom';

import { show, columns, tree, rowNames, rowOf, focusedRow, press, inConflictTableTests } from './ConflictTableScene';

vi.mock('../vscode', () => ({ conflictTableHost: { postMessage: vi.fn() } }));

describe('the conflict table\'s keys, a VS Code tree\'s', () => {
  inConflictTableTests();

  beforeEach(() => show({ kind: 'table', columns, rows: tree }));

  it('Down, Up, End and Home move through the rows shown', () => {
    fireEvent.click(rowOf('b.dds'));
    press('ArrowDown');
    expect(focusedRow()).toBe('c.ini');
    press('ArrowUp');
    press('ArrowUp');
    expect(focusedRow()).toBe('a.dds');
    press('Home');
    expect(focusedRow()).toBe('▼textures');
    press('End');
    expect(focusedRow()).toBe('c.ini');
  });

  it('Page Down and Page Up move a page, and stop at the ends', () => {
    fireEvent.click(rowOf('b.dds'));
    press('PageDown');
    press('PageDown');
    expect(focusedRow()).toBe('c.ini');
    press('PageUp');
    expect(focusedRow()).toBe('b.dds');
  });

  it('Left collapses a folder and then goes to its parent, and Right expands it and then goes to its first row', () => {
    fireEvent.click(rowOf('a.dds'));
    press('ArrowLeft');
    expect(focusedRow()).toBe('▼armor');
    press('ArrowLeft');
    expect(focusedRow()).toBe('▶armor');
    expect(rowNames()).toEqual(['▼textures', '▶armor', 'b.dds', 'c.ini']);
    press('ArrowRight');
    expect(rowNames()).toEqual(['▼textures', '▼armor', 'a.dds', 'b.dds', 'c.ini']);
    press('ArrowRight');
    expect(focusedRow()).toBe('a.dds');
  });
});
