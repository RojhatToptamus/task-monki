import { expect, it } from 'vitest';
import { keepSame } from './keepSame';

const records = () => ({ task: { id: 't', title: 'Round the tax' }, items: [{ id: 'a', payload: { text: 'One' } }, { id: 'b', payload: { text: 'Two' } }], notes: ['x'] });

it('gives the same value back where a read brought nothing new', () => {
  const before = records();
  expect(keepSame(before, records())).toBe(before);
});

it('changes only what changed, and finds a record again where others moved it', () => {
  const before = records();
  const read = records();
  const next = keepSame(before, { ...read, items: [{ id: 'new', payload: { text: 'Zero' } }, read.items[0]!, { id: 'b', payload: { text: 'Two and more' } }] });
  expect(next).toEqual({ ...records(), items: [{ id: 'new', payload: { text: 'Zero' } }, { id: 'a', payload: { text: 'One' } }, { id: 'b', payload: { text: 'Two and more' } }] });
  expect(next.items[1]).toBe(before.items[0]);
  expect([next.task, next.notes]).toEqual([before.task, before.notes]);
  expect(next.task).toBe(before.task);
});

it('tells a field that is gone, a list that is shorter and a value that is no plain record', () => {
  const before = { a: 1, b: undefined, list: [1, 2], bytes: new Uint8Array([1]) };
  const next = { a: 1, c: undefined, list: [1], bytes: new Uint8Array([1]) };
  const kept = keepSame(before, next);
  expect(Object.keys(kept)).toEqual(['a', 'c', 'list', 'bytes']);
  expect(kept.list).toEqual([1]);
  expect(kept.bytes).toBe(next.bytes);
});
