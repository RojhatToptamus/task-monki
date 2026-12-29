import { describe, expect, it } from 'vitest';
import type { BotGoal } from './bot';
import { goalPoints, goalState } from './goalPoints';

const values = (...given: Array<number | [value: number, by: string[], spread?: number]>): BotGoal['values'] => given.map((entry, index) => {
  const [value, by, spread] = typeof entry === 'number' ? [entry] : entry;
  return { at: `2026-12-${String(index + 1).padStart(2, '0')}T08:00:00.000Z`, tip: `tip-${index}`, value, ...(by ? { by } : {}), ...(spread === undefined ? {} : { spread }) };
});

describe('goalPoints', () => {
  it('names the tasks that were merged before a value moved, all of them where there were several', () => {
    expect(goalPoints(values(2.6, 2.6, [1.9, ['landing']], [1.4, ['images', 'fonts']]))).toEqual([
      { at: '2026-12-03T08:00:00.000Z', value: 1.9, taskIds: ['landing'] }, { at: '2026-12-04T08:00:00.000Z', value: 1.4, taskIds: ['images', 'fonts'] }
    ]);
  });

  it('makes no point of noise, of a move without a task, or of the first reading', () => {
    expect(goalPoints(values([2, ['first']], [1.92, ['small']], 1.2, [0.9, ['wide'], 0.4]))).toEqual([]);
    expect(goalPoints(values(0, [0, ['nothing']]))).toEqual([]);
  });
});

describe('goalState', () => {
  const state = (given: BotGoal['values'], is: 'UNDER' | 'OVER' = 'UNDER', value = 1.5) => goalState({ values: given, target: { is, value } });

  it('is reached at the target, and slips only after two readings that are clearly worse', () => {
    expect(state(values(2.6))).toBe('ON_THE_WAY');
    expect(state(values(2.6, 1.5))).toBe('REACHED');
    expect(state(values(1.4, 1.9))).toBe('REACHED');
    expect(state(values(1.4, 1.6, 1.6))).toBe('REACHED');
    expect(state(values(1.4, 1.9, 1.8))).toBe('SLIPPED');
    expect(state(values(90, 80, 79), 'OVER', 90)).toBe('SLIPPED');
    expect(state([])).toBeUndefined();
  });

  it('is stuck once three tasks brought nothing, and not while one of them helped', () => {
    expect(state(values(2.6, [2.6, ['a']], [2.7, ['b', 'c']]))).toBe('STUCK');
    expect(state(values(2.6, [2, ['a']], [2, ['b', 'c']]))).toBe('ON_THE_WAY');
  });
});
