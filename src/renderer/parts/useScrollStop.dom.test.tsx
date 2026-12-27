import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Prose } from './Prose';

const TEXT = '| Way | Risk |\n|---|---|\n| Cents | Low |\n\n```ts\nrun();\n```';
let resized: Array<() => void> = [];
let content = 300;

beforeEach(() => {
  resized = [];
  content = 300;
  vi.stubGlobal('ResizeObserver', class {
    constructor(tell: () => void) { resized.push(tell); }
    observe() { /* The test tells of a size. */ }
    disconnect() { /* Nothing is held. */ }
  });
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(300);
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(() => content);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const measure = () => act(async () => { for (const tell of resized) tell(); });
const stops = () => ['Table', 'Code'].filter((name) => screen.getByRole('group', { name }).tabIndex === 0);

it('makes a table and code a stop for the keys only while they scroll, and always names them', async () => {
  const { rerender } = render(<Prose text={TEXT} />);
  await measure();
  expect(stops()).toEqual([]);
  // The window became narrower.
  content = 420;
  await measure();
  expect(stops()).toEqual(['Table', 'Code']);
  content = 300;
  await measure();
  expect(stops()).toEqual([]);
  // The answer grew in a box of the same size.
  content = 420;
  rerender(<Prose text={TEXT.replace('run();', 'run(everything, with, a, long, line);')} />);
  expect(stops()).toContain('Code');
});
