import type { BotGoal } from './bot';

/** A smaller change of a number is noise. */
const MOVED = 0.05;
/** A goal that was reached slipped if it is worse than its target by so much, twice in a row. */
const SLIPPED = 0.1;
/** So many tasks without a gain say that more of the same does not help. */
const TASKS_WITHOUT_GAIN = 3;

type Values = BotGoal['values'];

/** A place on the line of a goal where its number moved, with the tasks that were merged between the two readings. */
export interface GoalPoint {
  at: string;
  value: number;
  /** Several cannot be told apart, so each of them stands there. */
  taskIds: string[];
}

function moved(before: Values[number], now: Values[number]): boolean {
  const by = Math.abs(now.value - before.value);
  return by > Math.abs(before.value) * MOVED && by > (now.spread ?? 0) && by > 0;
}

export function goalPoints(values: Values): GoalPoint[] {
  return values.flatMap((now, index) => (index > 0 && now.by?.length && moved(values[index - 1]!, now) ? [{ at: now.at, value: now.value, taskIds: now.by }] : []));
}

export type GoalState = 'REACHED' | 'SLIPPED' | 'STUCK' | 'ON_THE_WAY';

/** Whether a number is on the good side of its target. */
export const isGood = (value: number, target: NonNullable<BotGoal['target']>): boolean => (target.is === 'UNDER' ? value <= target.value : value >= target.value);

/** Where a goal with a number stands, or nothing before the first reading. */
export function goalState({ values, target }: Pick<BotGoal, 'values' | 'target'>): GoalState | undefined {
  if (!target || !values.length) return undefined;
  const reached = ({ value }: Values[number]) => isGood(value, target);
  const farOff = ({ value }: Values[number]) => (target.is === 'UNDER' ? value > target.value + Math.abs(target.value) * SLIPPED : value < target.value - Math.abs(target.value) * SLIPPED);
  if (values.slice(-2).every(farOff) || !values.some(reached)) {
    if (stuck(values, target.is)) return 'STUCK';
    return values.some(reached) && values.length > 1 ? 'SLIPPED' : 'ON_THE_WAY';
  }
  // One slow reading says nothing yet.
  return 'REACHED';
}

function stuck(values: Values, is: 'UNDER' | 'OVER'): boolean {
  let tasks = 0;
  for (let index = values.length - 1; index > 0; index -= 1) {
    const [before, now] = [values[index - 1]!, values[index]!];
    if (!now.by?.length) continue;
    if (moved(before, now) && (is === 'UNDER') === (now.value < before.value)) return false;
    tasks += now.by.length;
    if (tasks >= TASKS_WITHOUT_GAIN) return true;
  }
  return false;
}
