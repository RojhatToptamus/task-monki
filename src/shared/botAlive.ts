import type { Bot } from './bot';

/** An app that gave no sign for longer was away, closed or asleep. */
const AWAY_MS = 10 * 60_000;

type Alive = Pick<Bot, 'aliveAt' | 'awakeAt' | 'awayFrom'>;

export function wasAway({ aliveAt }: Alive, now: string): boolean {
  // A clock that somebody set back says as little.
  return aliveAt !== undefined && Math.abs(Date.parse(now) - Date.parse(aliveAt)) > AWAY_MS;
}

/** Since when the app is back, or an empty text where it never was away. Before this no agent could give a sign and no right was watched. */
export function backSince(bot: Alive, now: string): string {
  return wasAway(bot, now) ? now : bot.awakeAt ?? '';
}

/** The last sign before that absence. */
export const leftAt = (bot: Alive, now: string): string | undefined => (wasAway(bot, now) ? bot.aliveAt : bot.awayFrom);

/**
 * The bot with a new sign of the app. Every sign goes through here: one that follows a gap keeps that there was one, so it
 * does not matter who comes first after a sleep, or that a look began before it and ends after it.
 */
export function withSign<T extends Alive>(bot: T, now: string): T {
  return { ...bot, aliveAt: now, ...(wasAway(bot, now) ? { awakeAt: now, awayFrom: bot.aliveAt! } : {}) };
}
