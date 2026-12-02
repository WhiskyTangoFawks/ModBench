import { screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

import '@testing-library/jest-dom';

import { show, inFomodTests } from './FomodScene';

vi.mock('../vscode', () => ({ fomodHost: { postMessage: vi.fn() } }));

describe('the FOMOD installer page', () => {
  inFomodTests();

  describe('the header', () => {
    it('shows the author, the version and the header image the FOMOD gives', () => {
      show([], 0, { author: 'Ada', version: '1.2', image: 'img://header.png' });

      expect(screen.getByText(/Ada/)).toBeInTheDocument();
      expect(screen.getByText(/1\.2/)).toBeInTheDocument();
      expect(screen.getByRole('img', { name: 'My Module' })).toHaveAttribute('src', 'img://header.png');
    });

    it('shows a website as a link named Link, with the address as its tooltip, and a website that is no web address as text', () => {
      show([], 0, { website: 'https://example.com/mod' });
      expect(screen.getByRole('link', { name: 'Link' })).toHaveAttribute('href', 'https://example.com/mod');
      expect(screen.getByRole('link', { name: 'Link' })).toHaveAttribute('title', 'https://example.com/mod');

      show([], 0, { website: 'javascript:alert(1)' });
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
      expect(screen.getByText(/javascript:alert\(1\)/)).toBeInTheDocument();
    });

    it('shows no image and no field the FOMOD leaves out', () => {
      show([]);

      expect(screen.queryByRole('img')).not.toBeInTheDocument();
      expect(screen.queryByText(/Author|Version|Website/)).not.toBeInTheDocument();
    });
  });
});
