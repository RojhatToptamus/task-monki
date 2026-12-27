import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MarkdownFiles, Prose } from './Prose';

it('draws what agents write: headings, lists, tasks, tables, code and quotes', () => {
  const { container } = render(<Prose text={[
    '## Decision', '', '- **Keep** history', '- Show `FAILED`', '', '3. Third', '4. Fourth', '', '- [x] Parse tabs', '- [ ] Add a test', '',
    '| File | Lines |', '| :-- | --: |', '| parser | 12 |', '', '```ts', 'const safe = true;', 'run();', '```', '', '> As agreed.'
  ].join('\n')} />);
  expect(screen.getByRole('heading', { name: 'Decision' })).toBeDefined();
  expect(container.querySelector('li strong')?.textContent).toBe('Keep');
  // A list that goes on from an earlier one keeps its numbers.
  expect(container.querySelector('ol')?.getAttribute('start')).toBe('3');
  expect(screen.getByRole('img', { name: 'Done' }).closest('li')?.textContent).toBe('Parse tabs');
  expect(screen.getByRole('img', { name: 'Open' }).closest('li')?.textContent).toBe('Add a test');
  expect(screen.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['parser', '12']);
  expect(screen.getByRole('group', { name: 'Code' }).textContent).toBe('const safe = true;\nrun();');
  expect(container.querySelector('blockquote')?.textContent).toContain('As agreed.');
});

it('shows HTML as text and never loads a picture, whose address would say that the answer was read', () => {
  const { container } = render(<Prose text={'<script>alert(1)</script>\n\nBefore <img src="https://spy.example/a.png"> after\n\n![Chart](https://spy.example/b.png)'} />);
  expect(container.querySelector('script, img')).toBeNull();
  expect(container.textContent).toContain('<script>alert(1)</script>');
  expect(screen.getByRole('link', { name: 'Chart' }).getAttribute('href')).toBe('https://spy.example/b.png');
});

// The desktop's window opens only such addresses, so no other may look like a link.
it('links only HTTPS addresses without credentials', () => {
  render(<Prose text={'[Docs](https://example.com) [http](http://example.com) [credentials](https://user:secret@example.com) [unsafe](javascript:alert(1)) [ref][1]\n\n[1]: https://example.com/ref'} />);
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['https://example.com', 'https://example.com/ref']);
});

it('opens a file that the answer names at its line, and leaves it as code where the chat has no files', () => {
  const open = vi.fn();
  const text = 'See `src/parser.ts:12`, [the test](src/parser.test.ts#L4) and `npm test`.';
  const { rerender } = render(<MarkdownFiles.Provider value={open}><Prose text={text} /></MarkdownFiles.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'src/parser.ts:12' }));
  fireEvent.click(screen.getByRole('button', { name: 'the test' }));
  expect(open.mock.calls).toEqual([[{ path: 'src/parser.ts', line: 12 }], [{ path: 'src/parser.test.ts', line: 4 }]]);
  expect(screen.queryByRole('button', { name: 'npm test' })).toBeNull();
  rerender(<Prose text={text} />);
  expect(screen.queryByRole('button')).toBeNull();
});

it('copies a block of code as it was written, and says that it did', async () => {
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  render(<Prose text={'```sh\nnpm ci\nnpm test\n```'} />);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy code' })));
  expect(writeText).toHaveBeenCalledWith('npm ci\nnpm test');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeDefined());
  vi.unstubAllGlobals();
});

it('keeps what a person selected while its words are written and once they end', () => {
  const { container, rerender } = render(<Prose unfinished text="The importer reads **the whole" />);
  const words = container.querySelector('p span')!.firstChild!;
  window.getSelection()!.setBaseAndExtent(words, 4, words, 12);
  rerender(<Prose unfinished text="The importer reads **the whole** file, then it writes." />);
  expect(window.getSelection()!.toString()).toBe('importer');
  rerender(<Prose text="The importer reads **the whole** file, then it writes." />);
  expect(window.getSelection()!.toString()).toBe('importer');
  expect(container.textContent).toBe('The importer reads the whole file, then it writes.');
});

it('keeps the last cell that is written in its own column', () => {
  const { container } = render(<Prose unfinished text={'| File | Lines |\n|---|--:|\n| parser | 12 |\n| rea'} />);
  const cells = [...container.querySelectorAll('tr:last-child td')];
  expect(cells.map((cell) => [cell.textContent, cell.getAttribute('align')])).toEqual([['rea', null], ['', 'right']]);
});
