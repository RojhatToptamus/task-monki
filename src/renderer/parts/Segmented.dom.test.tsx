import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { Segmented } from './Segmented';

function Merge() {
  const [method, setMethod] = useState<'squash' | 'merge' | 'rebase'>('squash');
  return <Segmented label="Merge method" value={method} onChange={setMethod}
    options={[{ value: 'squash', label: 'Squash' }, { value: 'merge', label: 'Merge commit', disabled: true }, { value: 'rebase', label: 'Rebase' }]} />;
}

// Catches a control that takes one Tab per choice, or whose keys stop at a choice that cannot be made.
it('is one stop for Tab, and its keys choose, past what cannot be chosen and around the ends', () => {
  render(<Merge />);
  const chosen = () => screen.getByRole('button', { pressed: true });
  chosen().focus();
  const press = (key: string) => { fireEvent.keyDown(document.activeElement!, { key }); return chosen().textContent; };
  expect(press('ArrowRight')).toBe('Rebase');
  expect(press('ArrowRight')).toBe('Squash');
  expect(press('ArrowLeft')).toBe('Rebase');
  expect(press('Home')).toBe('Squash');
  expect(press('End')).toBe('Rebase');
  expect(document.activeElement).toBe(chosen());
  expect(screen.getAllByRole('button').filter((button) => button.tabIndex === 0)).toEqual([chosen()]);
});
