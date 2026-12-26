import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { SearchField } from './SearchField';
import { Select, type SelectOption } from './Select';

function show(options: readonly SelectOption[], start = '', more: { finds?: true } = {}) {
  const onChange = vi.fn();
  const outer = vi.fn();
  function Field() {
    const [value, setValue] = useState(start);
    return <div onKeyDown={outer}><Select label="Branch" {...more} value={value} options={options} onChange={(next) => { onChange(next); setValue(next); }} name="branch" /></div>;
  }
  const { container } = render(<form><Field /></form>);
  return { onChange, outer, form: container.querySelector('form')! };
}
const field = () => screen.getByRole('combobox', { name: 'Branch' });
const press = (key: string) => act(async () => { fireEvent.keyDown(document.activeElement!, { key }); });
const highlighted = () => document.querySelector('[role="option"][data-active="true"]')?.textContent;
const FEW = [{ value: 'main', label: 'main' }, { value: 'dev', label: 'dev' }, { value: 'old', label: 'old', blocked: 'Gone' }, { value: 'docs', label: 'docs' }];

it('is chosen from the keyboard: arrows, Home, End and the first letters move, Enter takes', async () => {
  const { onChange, form } = show(FEW, 'dev');
  field().focus();
  await press('ArrowDown');
  expect([field().getAttribute('aria-expanded'), highlighted()]).toEqual(['true', 'dev']);
  // What cannot be chosen is passed over.
  await press('ArrowDown');
  expect(highlighted()).toBe('docs');
  await press('Home');
  expect(highlighted()).toBe('main');
  await press('End');
  expect(highlighted()).toBe('docs');
  await press('d');
  expect(highlighted()).toBe('dev');
  await press('o');
  expect(highlighted()).toBe('docs');
  await press('Enter');
  expect(onChange).toHaveBeenCalledExactlyOnceWith('docs');
  expect([field().textContent, document.activeElement, new FormData(form).get('branch')]).toEqual(['docs', field(), 'docs']);
});

it('says why an option cannot be chosen, and does not take it', async () => {
  const { onChange } = show(FEW, 'main');
  await act(async () => { fireEvent.click(field()); });
  const gone = screen.getByRole('option', { name: /old/ });
  expect([gone.getAttribute('aria-disabled'), gone.textContent]).toEqual(['true', 'oldGone']);
  fireEvent.click(gone);
  expect(onChange).not.toHaveBeenCalled();
});

it('has no search, however many options it has, unless their number has no end', async () => {
  show(Array.from({ length: 20 }, (_, index) => ({ value: String(index + 1), label: String(index + 1) })), '6');
  await act(async () => { fireEvent.click(field()); });
  expect(screen.queryByRole('combobox', { name: 'Find' })).toBeNull();
  expect(highlighted()).toBe('6');
});

it('has a search in a long list of any length, and Escape clears the search before it closes the list, and closes nothing around it', async () => {
  const { onChange, outer } = show(Array.from({ length: 30 }, (_, index) => ({ value: `b${index}`, label: `branch ${index}` })), '', { finds: true });
  await act(async () => { fireEvent.click(field()); });
  const search = screen.getByRole<HTMLInputElement>('combobox', { name: 'Find' });
  expect(document.activeElement).toBe(search);
  await act(async () => { fireEvent.change(search, { target: { value: '27' } }); });
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['branch 27']);
  await press('Escape');
  expect([search.value, screen.getAllByRole('option').length]).toEqual(['', 30]);
  await press('Escape');
  expect(field().getAttribute('aria-expanded')).toBe('false');
  expect([onChange.mock.calls, outer.mock.calls]).toEqual([[], []]);
});

it('gives a page a search that Escape clears first and then leaves', () => {
  function Search() {
    const [value, setValue] = useState('');
    return <SearchField label="Search previews" value={value} onChange={setValue} />;
  }
  render(<Search />);
  const search = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search previews' });
  search.focus();
  fireEvent.change(search, { target: { value: 'web' } });
  fireEvent.keyDown(search, { key: 'Escape' });
  expect([search.value, document.activeElement]).toEqual(['', search]);
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(document.activeElement).not.toBe(search);
});
