import type { BotGoal, BotPromise, BotWork, BotWorkRow, Measure } from '../../../shared/bot';
import { goalPoints, goalState, isGood } from '../../../shared/goalPoints';
import { formatClock } from './botTime';

const DAY = 86_400_000;
const plain = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const fine = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const COUNTS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

/** How a goal can be told: what the choice says, what its number asks for, and how the number reads. */
export interface MeasureWords {
  label: string;
  /** Good is on this side of the target. Nothing for a goal without a number. */
  is?: 'UNDER' | 'OVER';
  /** The name of the field for the target, and what it holds at first. */
  target?: { label: string; first: number };
  value?(value: number): string;
}

export const MEASURES: Record<Measure['kind'] | 'NONE', MeasureWords> = {
  PAGE: { label: 'How fast a page opens', is: 'UNDER', target: { label: 'At most, in seconds', first: 1 }, value: (value) => `${(value < 1 ? fine : plain).format(value)} s` },
  COUNT: { label: 'How often something is in the code', is: 'UNDER', target: { label: 'At most, in places', first: 0 }, value: (value) => `${plain.format(value)} left` },
  MAIN: { label: 'How often main is green', is: 'OVER', target: { label: 'At least, in %', first: 95 }, value: (value) => `${plain.format(value)}%` },
  ISSUES: { label: 'How many issues are open', is: 'UNDER', target: { label: 'At most', first: 0 }, value: (value) => `${plain.format(value)} open` },
  MERGED: { label: 'How many of its pull requests you merge', is: 'OVER', target: { label: 'At least, of 10', first: 8 }, value: (value) => `${plain.format(value)} of 10` },
  NONE: { label: 'The bot reads and decides' }
};

export function goalValue({ measure }: Pick<BotGoal, 'measure'>, value: number): string {
  return MEASURES[measure?.kind ?? 'NONE'].value?.(value) ?? plain.format(value);
}

/** What the number of a goal has to be: "at most 1 s". Nothing for a goal without one. */
export function goalTarget(goal: Pick<BotGoal, 'measure' | 'target'>): string | undefined {
  const { target } = goal;
  if (!target) return undefined;
  const value = goalValue(goal, target.value);
  // Less than nothing cannot be.
  return target.is === 'OVER' ? `at least ${value}` : target.value === 0 ? value : `at most ${value}`;
}

/** How long ago a reading is, in words that do not run into the number before them: "three weeks ago". `today`: for one of the same day. */
export function longAgo(at: string, now: number, today = 'today'): string {
  const days = Math.max(0, startOfDay(now) - startOfDay(Date.parse(at))) / DAY;
  if (days < 1) return today;
  if (days < 2) return 'yesterday';
  const [count, unit] = days < 14 ? [Math.round(days), 'day'] : days < 60 ? [Math.round(days / 7), 'week'] : [Math.round(days / 30), 'month'];
  return `${COUNTS[count] ?? count} ${unit}s ago`;
}

const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** When the number of a goal, or what was last said of it, changed. */
function movedAt(goal: BotGoal): string {
  const moved = goal.values.filter(({ value }, index) => index > 0 && value !== goal.values[index - 1]!.value).at(-1);
  return moved?.at ?? goal.last?.at ?? goal.createdAt;
}

/** The one goal that stands large: the one that the person pressed, or else the one that moved last. What was reached or paused steps back. */
export function largeGoal(goals: readonly BotGoal[], chosen: string | undefined): BotGoal | undefined {
  const rank = (goal: BotGoal) => Number(goal.state === 'ACTIVE') * 2 + Number(goal.values.length > 0);
  return goals.find(({ id }) => id === chosen) ?? [...goals].sort((left, right) => rank(right) - rank(left) || movedAt(right).localeCompare(movedAt(left)))[0];
}

/** What moved a goal's number: one task, or several that nobody can tell apart. One that is gone has no name. */
export function goalMarks(goal: BotGoal, titleOf: (taskId: string) => string | undefined): Array<{ at: string; value: number; label: string; taskIds: string[] }> {
  return goalPoints(goal.values).flatMap(({ at, value, taskIds }) => {
    const known = taskIds.filter((id) => titleOf(id) !== undefined);
    if (!known.length) return [];
    return [{ at, value, taskIds: known, label: known.length === 1 ? titleOf(known[0]!)! : `${known.length} tasks` }];
  });
}

/** Who works for a goal now. */
export function goalWork(goal: BotGoal, work: BotWork): BotWorkRow | undefined {
  return [...work.needs, ...work.now, ...work.next].find(({ goalId }) => goalId === goal.id);
}

const FROM = { APP: '', AGENT: ', measured by its agent', BOT: '' } as const;

/** Where a goal stands, in one sentence: why it does not go on, or what the last look found. */
export function goalStands(goal: BotGoal, bot: string, now: number): string {
  if (goal.state === 'REACHED') return 'Reached';
  if (goal.state === 'PAUSED') {
    return goal.pausedBecause === 'REFUSED_TWICE' ? 'Paused, because two ideas in a row were not for you' : goal.pausedBecause === 'NO_PROJECT' ? 'Paused, because its project is gone' : 'Paused';
  }
  const state = goalState(goal);
  if (state === 'REACHED') return isGood(goal.values.at(-1)!.value, goal.target!) ? 'Reached, and still watched' : `Missed since the last change. If the next one misses it too, ${bot} acts`;
  if (state === 'STUCK') return `Three tasks brought nothing, so ${bot} stopped`;
  if (state === 'SLIPPED') return 'It was reached, and slipped';
  const { last } = goal;
  if (!last) return goal.measure ? 'No number yet' : `${bot} looks at it with the next change`;
  const checked = `Checked ${longAgo(last.at, now)}`;
  if (goal.measure) return checked;
  return last.state === 'GOOD' ? `${checked}, nothing to do` : `${checked}. ${last.line}${FROM[last.from]}`;
}

/** What a goal's own row says at its end. */
export function goalShort(goal: BotGoal): string | undefined {
  const newest = goal.values.at(-1);
  if (goal.state === 'REACHED') return 'Reached';
  if (goal.state === 'PAUSED') return 'Paused';
  return newest && goalValue(goal, newest.value);
}

/** When something comes: "Today at 08:00", "Friday at 08:00", "12 January at 08:00". */
export function comingDay(at: string, now: number): string {
  const days = Math.round((startOfDay(Date.parse(at)) - startOfDay(now)) / DAY);
  const date = new Date(at);
  const day = days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : new Intl.DateTimeFormat(undefined, days < 7 ? { weekday: 'long' } : { day: 'numeric', month: 'long' }).format(date);
  return `${day} at ${formatClock(at)}`;
}

const EVERY = { DAY: 'every day', WORKDAY: 'every workday', WEEK: 'every week' } as const;

/** What the bot said that it would do, the next one first. */
export function comingUp(promises: readonly BotPromise[], now: number): Array<{ id: string; when: string; words: string; every?: string }> {
  return promises.filter(({ state }) => state === 'OPEN').sort((left, right) => left.dueAt.localeCompare(right.dueAt))
    .map(({ id, dueAt, words, every }) => ({ id, when: comingDay(dueAt, now), words: words.replace(/\.$/u, ''), ...(every ? { every: EVERY[every] } : {}) }));
}

/** The number that a sentence names as its target: "under a second", "under 1.5 seconds", "95% of the time". Of things that are counted, "fewer than 5" is at most 4. */
export function targetIn(sentence: string, kind: Measure['kind'] | 'NONE'): number | undefined {
  const digits = /\d+(?:[.,]\d+)?/u.exec(sentence)?.[0];
  if (digits) {
    const value = Number(digits.replace(',', '.'));
    const below = (kind === 'ISSUES' || kind === 'COUNT') && /\b(?:fewer than|less than|under|below)\s+\d/iu.test(sentence);
    return below ? Math.max(0, value - 1) : value;
  }
  return /\ba second\b/iu.test(sentence) ? 1 : /\b(?:no|none|never|zero)\b/iu.test(sentence) ? 0 : undefined;
}
