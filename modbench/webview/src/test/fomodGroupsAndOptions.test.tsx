import { fireEvent, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

import { FOMOD_MOVE, FOMOD_READY } from '../../../src/wire/fomodPage';
import '@testing-library/jest-dom';

import { option, group, step, show, sent, inFomodTests } from './FomodScene';

vi.mock('../vscode', () => ({ fomodHost: { postMessage: vi.fn() } }));

describe('the FOMOD installer page', () => {
  inFomodTests();

  it('shows a one-pick group as radio buttons and a many-pick group as check boxes, ticked as the engine has them', () => {
    show([step(0, 'One', true,
      group(0, 'Pick', 'SelectExactlyOne', option(0, 'A', { selected: true }), option(1, 'B')),
      group(1, 'Extras', 'SelectAny', option(0, 'C', { selected: true }), option(1, 'D')))]);

    expect(screen.getByRole('radio', { name: 'A' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'B' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'C' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'D' })).not.toBeChecked();
  });

    it('sends the group\'s whole selection when an option is clicked', () => {
    show([step(0, 'One', true,
      group(0, 'Pick', 'SelectExactlyOne', option(0, 'A', { selected: true }), option(1, 'B')),
      group(1, 'Extras', 'SelectAny', option(0, 'C', { selected: true }), option(1, 'D')))]);

    fireEvent.click(screen.getByRole('radio', { name: 'B' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'D' }));

    expect(sent().slice(1)).toEqual([
      { type: FOMOD_MOVE, move: { kind: 'select', stepId: 0, groupId: 0, optionIds: [1] } },
      { type: FOMOD_MOVE, move: { kind: 'select', stepId: 0, groupId: 1, optionIds: [0, 1] } },
    ]);
  });

    it('disables a required option, an unusable one, and every option of a group that takes all', () => {
    show([step(0, 'One', true,
      group(0, 'Mixed', 'SelectAny', option(0, 'Req', { type: 'Required' }), option(1, 'Nope', { type: 'NotUsable' }), option(2, 'Free')),
      group(1, 'All', 'SelectAll', option(0, 'X'), option(1, 'Y')))]);

    expect(['Req', 'Nope', 'X', 'Y', 'Free'].map((name) => screen.getByRole('checkbox', { name }).hasAttribute('disabled'))).toEqual([true, true, true, true, false]);
    expect(screen.getByRole('checkbox', { name: 'Req' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'X' })).toBeChecked();
  });

    it('shows a not usable option unticked though the engine selected it', () => {
    show([step(0, 'One', true, group(0, 'Any', 'SelectAny', option(0, 'Nope', { type: 'NotUsable', selected: true })))]);

    expect(screen.getByRole('checkbox', { name: 'Nope' })).not.toBeChecked();
  });

    it('disables every option of a one-pick group that holds a required option', () => {
    show([step(0, 'One', true, group(0, 'Pick', 'SelectExactlyOne', option(0, 'Req', { type: 'Required' }), option(1, 'Other')))]);

    expect(['Req', 'Other'].map((name) => screen.getByRole('radio', { name }).hasAttribute('disabled'))).toEqual([true, true]);
  });

    it('takes the lone option of a group that wants a pick as required', () => {
    show([step(0, 'One', true, group(0, 'Pick', 'SelectExactlyOne', option(0, 'Only')))]);

    expect(screen.getByRole('checkbox', { name: 'Only' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Only' })).toBeDisabled();
  });

    it('sends the selection without an option that is unticked', () => {
    show([step(0, 'One', true, group(0, 'Extras', 'SelectAny', option(0, 'C', { selected: true }), option(1, 'D', { selected: true })))]);

    fireEvent.click(screen.getByRole('checkbox', { name: 'C' }));

    expect(sent().at(-1)).toEqual({ type: FOMOD_MOVE, move: { kind: 'select', stepId: 0, groupId: 0, optionIds: [1] } });
  });

    it('adds None to a group that takes at most one, ticked while no option is, and sends an empty selection for it', () => {
    show([step(0, 'One', true, group(0, 'Pick', 'SelectAtMostOne', option(0, 'A'), option(1, 'B')))]);

    expect(screen.getByRole('radio', { name: 'None' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'A' }));
    show([step(0, 'One', true, group(0, 'Pick', 'SelectAtMostOne', option(0, 'A', { selected: true }), option(1, 'B')))]);
    fireEvent.click(screen.getByRole('radio', { name: 'None' }));

    expect(sent().slice(1)).toEqual([
      { type: FOMOD_MOVE, move: { kind: 'select', stepId: 0, groupId: 0, optionIds: [0] } },
      { type: FOMOD_MOVE, move: { kind: 'select', stepId: 0, groupId: 0, optionIds: [] } },
    ]);
  });

    it('refuses Next, naming the group, while a group that needs a pick has none, and allows it once it has one', () => {
    show([step(0, 'One', true, group(0, 'Needs one', 'SelectAtLeastOne', option(0, 'A'), option(1, 'B')), group(1, 'Takes one', 'SelectExactlyOne', option(0, 'C'), option(1, 'D'))), step(1, 'Two', true)]);

    const next = screen.getByRole('button', { name: 'Next' });
    expect(next).toBeDisabled();
    expect(next).toHaveAttribute('title', expect.stringContaining('Needs one'));
    expect(next).toHaveAttribute('title', expect.not.stringContaining('Takes one'));

    show([step(0, 'One', true, group(0, 'Needs one', 'SelectAtLeastOne', option(0, 'A', { selected: true }), option(1, 'B'))), step(1, 'Two', true)]);
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
  });

    describe('an option\'s description and image', () => {
    const described = () => show([step(0, 'One', true, group(0, 'Pick', 'SelectAny',
      option(0, 'A', { description: 'About A', image: 'img://a.png' }), option(1, 'B', { description: 'About B' })))]);

    it('shows the first option\'s description and image when a step opens, and the first of the next step when it opens', () => {
      described();
      expect(screen.getByText('About A')).toBeInTheDocument();

      fireEvent.focus(screen.getByRole('checkbox', { name: 'B' }));
      show([step(1, 'Two', true, group(0, 'Pick', 'SelectAny', option(0, 'C', { description: 'About C' })))], 0);

      expect(screen.getByText('About C')).toBeInTheDocument();
    });

    it('shows the first option again when the user comes back to a step', () => {
      const steps = [
        step(0, 'One', true, group(0, 'Pick', 'SelectAny', option(0, 'A', { description: 'About A' }), option(1, 'B', { description: 'About B' }))),
        step(1, 'Two', true),
      ];
      show(steps, 0);
      fireEvent.focus(screen.getByRole('checkbox', { name: 'B' }));

      show(steps, 1);
      show(steps, 0);

      expect(screen.getByText('About A')).toBeInTheDocument();
    });

    it('shows the description and image of the option under the pointer, and then of the one with focus', () => {
      described();

      fireEvent.mouseEnter(screen.getByText('A'));
      expect(screen.getByText('About A')).toBeInTheDocument();
      expect(screen.getByRole('img', { name: 'A' })).toHaveAttribute('src', 'img://a.png');

      fireEvent.focus(screen.getByRole('checkbox', { name: 'B' }));
      expect(screen.getByText('About B')).toBeInTheDocument();
      expect(screen.queryByText('About A')).not.toBeInTheDocument();
      expect(screen.queryByRole('img', { name: 'A' })).not.toBeInTheDocument();
    });

    it('opens the image larger on a click, and closes it on a click or Esc, which then does not cancel', () => {
      described();
      fireEvent.focus(screen.getByRole('checkbox', { name: 'A' }));

      fireEvent.click(screen.getByRole('img', { name: 'A' }));
      expect(screen.getByRole('dialog')).toBeInTheDocument();

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(sent()).toEqual([{ type: FOMOD_READY }]);

      fireEvent.click(screen.getByRole('img', { name: 'A' }));
      fireEvent.click(screen.getByRole('dialog'));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
