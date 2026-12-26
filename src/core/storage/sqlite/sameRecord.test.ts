import { expect, it } from 'vitest';
import { sameRecord } from './sameRecord';

// A difference that it misses would never be written.
it('finds every difference that would be stored, and no other', () => {
  const record = { id: 'a', at: 1, note: null, steps: [{ word: 'one' }, { word: 'two' }], more: { ok: false } };
  expect(sameRecord(record, { more: { ok: false }, steps: [{ word: 'one', gone: undefined }, { word: 'two' }], note: null, at: 1, id: 'a' })).toBe(true);
  for (const other of [
    { ...record, at: 2 }, { ...record, note: undefined }, { ...record, note: 'x' }, { ...record, more: { ok: 0 } }, { ...record, more: {} }, { ...record, added: 0 },
    { ...record, steps: [{ word: 'one' }] }, { ...record, steps: [{ word: 'two' }, { word: 'one' }] }, { ...record, steps: { 0: { word: 'one' }, 1: { word: 'two' } } }
  ]) {
    expect(sameRecord(record, other)).toBe(false);
    expect(sameRecord(other, record)).toBe(false);
  }
});
