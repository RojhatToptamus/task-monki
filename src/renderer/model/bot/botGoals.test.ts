import { describe, expect, it } from 'vitest';
import type { BotGoal } from '../../../shared/bot';
import { goalStands, goalTarget, goalValue, targetIn } from './botGoals';

describe('goalTarget', () => {
  it.each<[BotGoal['measure'], NonNullable<BotGoal['target']>, string]>([
    [{ kind: 'PAGE', path: '/' }, { is: 'UNDER', value: 1.5 }, 'at most 1.5 s'],
    [{ kind: 'COUNT', words: 'any' }, { is: 'UNDER', value: 0 }, '0 left'],
    [{ kind: 'MAIN' }, { is: 'OVER', value: 95 }, 'at least 95%'],
    [{ kind: 'ISSUES' }, { is: 'UNDER', value: 5 }, 'at most 5 open'],
    [{ kind: 'MERGED' }, { is: 'OVER', value: 8 }, 'at least 8 of 10']
  ])('says what the number has to be, in its own unit: %o', (measure, target, words) => {
    expect(goalTarget({ measure: measure!, target })).toBe(words);
  });

  it('says nothing for a goal without a number', () => {
    expect(goalTarget({})).toBeUndefined();
  });
});

describe('targetIn', () => {
  it.each<[string, Parameters<typeof targetIn>[1], number | undefined]>([
    ['The start page opens in under a second.', 'PAGE', 1],
    ['The start page opens in under 1.5 seconds.', 'PAGE', 1.5],
    ['There are fewer than 2 open bugs.', 'ISSUES', 1],
    ['At most 2 bugs are open.', 'ISSUES', 2],
    ['There is no "any" in the code.', 'COUNT', 0],
    ['The code is easy to read.', 'NONE', undefined]
  ])('reads the number out of a sentence as it is meant: %s', (sentence, kind, target) => {
    expect(targetIn(sentence, kind)).toBe(target);
  });
});

describe('the number of a goal', () => {
  const goal = (...values: number[]): BotGoal => ({
    id: 'goal-1', botId: 'bot-1', title: 'Few bugs', good: 'At most 2 bugs are open.', repositoryId: 'repository-1', measure: { kind: 'ISSUES' }, target: { is: 'UNDER', value: 2 }, looks: 'CHANGES', then: 'PROPOSE', ends: false,
    values: values.map((value) => ({ at: '2026-12-29T09:00:00.000Z', value, tip: 'a' })), source: { kind: 'WRITTEN', at: '2026-12-29T09:00:00.000Z' }, state: 'ACTIVE', refused: 0, results: [], createdAt: '2026-12-29T09:00:00.000Z', updatedAt: '2026-12-29T09:00:00.000Z'
  });

  it('is never called reached while the last one misses the target', () => {
    const stands = (...values: number[]) => goalStands(goal(...values), 'Monki', Date.parse('2026-12-29T10:00:00.000Z'));
    expect([stands(2), stands(2, 3), stands(2, 3, 3)]).toEqual(['Reached, and still watched', 'Missed since the last change. If the next one misses it too, Monki acts', 'It was reached, and slipped']);
  });

  it('shows a fast page as fast, and not as no time at all', () => {
    expect(goalValue({ measure: { kind: 'PAGE', path: '/' } }, 0.02)).toBe('0.02 s');
    expect(goalValue({ measure: { kind: 'PAGE', path: '/' } }, 3.22)).toBe('3.2 s');
  });
});
