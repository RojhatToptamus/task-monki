import type { Bot, BotWork, BotWorkRow, Presence } from './bot';

/**
 * Where a led task stands in the bot's list. `mayPush`: the bot needs no press to push it. Merging what `CAN_MERGE`
 * says always takes the person, because only they can settle what is left there.
 */
export function workGroup(row: Pick<BotWorkRow, 'stage' | 'asks'>, mayPush: boolean): Exclude<keyof BotWork, 'today' | 'asked'> {
  if (row.asks !== undefined || ['NEEDS_APPROVAL', 'HELD', 'CAN_MERGE'].includes(row.stage) || (row.stage === 'READY' && !mayPush)) return 'needs';
  return row.stage === 'WAITS_FOR_TASK' ? 'next' : 'now';
}

/** How many of the bot's agents work now: one drop of its character for each. */
export function runningOf(work: Pick<BotWork, 'now'>): number {
  return work.now.reduce((count, row) => count + (row.answers?.running ?? Number(row.running ?? false)), 0);
}

/** The tasks that somebody stopped and that go on with one press. */
export function stoppedOf(work: Pick<BotWork, 'now'>): BotWorkRow[] {
  return work.now.filter(({ stage }) => stage === 'STOPPED');
}

export interface PresenceFacts {
  /** An agent is there that can speak for the bot, and the network is too. */
  reachable: boolean;
  /** The bot's own turn: a tool works in it, or none does. */
  turn?: 'TOOL' | 'THINKS';
  /** A question or a card is open. */
  asks: boolean;
  /** The person's caret is in the field, and it has words. */
  typing?: boolean;
  /** Of `runningOf`. */
  running: number;
  /** Its work or its own voice goes on at a certain time. */
  waitsForTime: boolean;
}

/** What the character shows. It never rests while something works, and never works while nothing does. */
export function presenceOf(bot: Pick<Bot, 'state'>, facts: PresenceFacts): Presence {
  const idle = facts.running === 0 && !facts.turn;
  if (idle && (bot.state === 'OFF' || !facts.reachable)) return 'off';
  if (facts.turn) return facts.turn === 'TOOL' ? 'working' : 'thinking';
  if (facts.asks) return 'asks';
  if (facts.typing) return 'listening';
  return idle && facts.waitsForTime ? 'resting' : 'here';
}
