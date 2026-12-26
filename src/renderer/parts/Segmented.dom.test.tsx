import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { Segmented } from './Segmented';

function Merge({ panel }: { panel?: string }) {
  const [method, setMethod] = useState<'squash' | 'merge' | 'rebase'>('squash');
  return <Segmented label="Merge method" value={method} onChange={setMethod} {...(panel ? { panel } : {})}
    options={[{ value: 'squash', label: 'Squash' }, { value: 'merge', label: 'Merge commit', held: 'The repository does not allow it' }, { value: 'rebase', label: 'Rebase' }]} />;
}
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

// Catches a control that takes one Tab for each choice, whose keys choose what cannot be chosen, or that hides why.
it('is one stop for Tab whose keys choose, and a choice that is held keeps the focus and says why', () => {
  render(<Merge />);
  const chosen = () => screen.getByRole('radio', { checked: true });
  chosen().focus();
  press('ArrowRight');
  expect(document.activeElement).toBe(screen.getByRole('radio', { description: 'The repository does not allow it' }));
  expect(chosen().textContent).toBe('Squash');
  press('ArrowRight');
  expect(chosen()).toBe(document.activeElement);
  expect(chosen().textContent).toBe('Rebase');
  press('Home');
  expect(chosen().textContent).toBe('Squash');
  expect(screen.getAllByRole('radio').filter((choice) => choice.tabIndex === 0)).toEqual([chosen()]);
});

// Catches a view that a screen reader hears as a value, with no way to the panel that it changes.
it('is a list of tabs where it changes a panel', () => {
  render(<Merge panel="files" />);
  expect(screen.getByRole('tablist', { name: 'Merge method' }).querySelectorAll('[role="tab"]')).toHaveLength(3);
  expect(screen.getByRole('tab', { selected: true }).getAttribute('aria-controls')).toBe('files');
});
