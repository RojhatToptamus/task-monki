import type { Bot, BotRule, KeptChange } from '../../shared/bot';
import type { BotStore } from './BotStore';

/** Whether two rules are for the same work: the same kind, the same projects, and the same bots. */
export function sameWork(left: Pick<BotRule, 'kind' | 'botId' | 'repositoryIds'>, right: Pick<BotRule, 'kind' | 'botId' | 'repositoryIds'>): boolean {
  const key = (ids: string[] | undefined) => [...ids ?? []].sort().join(' ');
  return left.kind.toLowerCase() === right.kind.toLowerCase() && left.botId === right.botId && key(left.repositoryIds) === key(right.repositoryIds);
}

/** Whether a rule or a habit is still as the bot left it. Once the person changed it since, nothing of it is taken back. */
export async function stillStands(bots: Pick<BotStore, 'get' | 'list'>, bot: Bot, change: KeptChange): Promise<boolean> {
  if (change.kind === 'HABIT') return (Object.keys(change.is) as Array<keyof typeof change.is>).every((what) => bot[what] === change.is[what]);
  if (change.id) {
    const rule = await bots.get('rules', change.id);
    return rule?.state === 'ACTIVE' && rule.updatedAt === rule.createdAt;
  }
  const gone = await Promise.all(change.before.map((id) => bots.get('rules', id)));
  const active = await bots.list('rules', { state: 'ACTIVE' });
  return gone.length > 0 && gone.every((rule) => rule?.state === 'REMOVED' && !active.some((other) => sameWork(rule, other)));
}

export const isKept = (undo: { kind: string } | undefined): undo is KeptChange => undo?.kind === 'RULE' || undo?.kind === 'HABIT';
