import type { BotRule } from '../../../shared/bot';
import { EVERYTHING_ELSE, REVIEWS, workKinds, type AgentFacts } from '../../../shared/botAgents';
import { leftOfLongest } from '../../../shared/usageLimits';
import { comingTime } from '../formatting';

/** The rules in the order in which a person reads them: what they made first, and last the one for all that is left. */
export function rulesToRead(rules: readonly BotRule[]): { rules: BotRule[]; rest?: BotRule } {
  const active = rules.filter(({ state }) => state === 'ACTIVE').sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const rest = active.find(({ kind, repositoryIds }) => kind === EVERYTHING_ELSE && !repositoryIds);
  return { rules: active.filter((rule) => rule !== rest), ...(rest ? { rest } : {}) };
}

/** What a rule can be about. */
export function ruleKinds(rules: readonly BotRule[]): string[] {
  const kinds = workKinds(rules).filter((kind) => kind !== EVERYTHING_ELSE);
  return [...kinds.slice(0, 2), REVIEWS, ...kinds.slice(2)];
}

/** What is left of an agent's limit, as its row says it. `percent`: only where the agent named a number. */
export function agentLeft({ ready, off, limit, windows }: Pick<AgentFacts, 'ready' | 'off' | 'limit' | 'windows'>, now: number): { words: string; percent?: number } | undefined {
  if (off) return { words: 'Off' };
  if (!ready) return undefined;
  if (limit) return { words: limit.until ? `Back at ${comingTime(limit.until, now)}` : 'At its limit' };
  const left = leftOfLongest(windows, undefined, now);
  return left === undefined ? { words: 'Limit unknown' } : { words: `${Math.round(left)}% left`, percent: Math.round(left) };
}

/** How much of each limit can stay for the person. */
export const LEAVES = [0, 5, 10, 20, 30, 50] as const;
