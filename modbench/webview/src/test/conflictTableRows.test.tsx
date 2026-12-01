import { fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { required } from './fixtures';
import '@testing-library/jest-dom';

import { show, columns, copyFile, folder, tree, rowNames, rowOf, inConflictTableTests } from './ConflictTableScene';

vi.mock('../vscode', () => ({ conflictTableHost: { postMessage: vi.fn() } }));

describe('the conflict table\'s rows', () => {
  inConflictTableTests();

  beforeEach(() => show({ kind: 'table', columns, rows: tree }));

  it('opens with every folder expanded, each row under its folder', () => {
    expect(rowNames()).toEqual(['▼textures', '▼armor', 'a.dds', 'b.dds', 'c.ini']);
  });

  it('collapses and expands a folder by a click on it', () => {
    fireEvent.click(rowOf('textures'));
    expect(rowNames()).toEqual(['▶textures', 'c.ini']);

    fireEvent.click(rowOf('textures'));
    expect(rowNames()).toEqual(['▼textures', '▼armor', 'a.dds', 'b.dds', 'c.ini']);
  });

  it('keeps the folders I collapsed as the table follows the disk, and opens a new folder expanded', () => {
    fireEvent.click(rowOf('armor'));

    show({ kind: 'table', columns, rows: [...tree, folder('meshes', [copyFile('meshes/m.nif')])] });

    expect(rowNames()).toEqual(['▼textures', '▶armor', 'b.dds', 'c.ini', '▼meshes', 'm.nif']);
  });

  it('keeps the scroll as the table follows the disk', () => {
    const scroller = required(document.querySelector('table')?.parentElement, 'the table\'s scroller');
    scroller.scrollTop = 40;

    show({ kind: 'table', columns, rows: [...tree, copyFile('d.ini')] });

    expect(scroller.scrollTop).toBe(40);
    expect(document.querySelector('table')?.parentElement).toBe(scroller);
  });
});
