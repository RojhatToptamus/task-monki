import type { BotPermission, PermissionWork } from '../../shared/bot';
import type { BotStore } from './BotStore';

/** What went out while a permission held, by the rows of what happened, however many came after it. */
export async function workWhile(bots: Pick<BotStore, 'logPage'>, { botId, givenAt, endedAt }: Pick<BotPermission, 'botId' | 'givenAt' | 'endedAt'>): Promise<PermissionWork> {
  const work: PermissionWork = { merged: 0, opened: 0, pushed: 0 };
  if (!givenAt) return work;
  for (let before: number | undefined; ;) {
    const page = await bots.logPage(botId, before);
    for (const { kind, at } of page) {
      if (at < givenAt || (endedAt && at > endedAt)) continue;
      if (kind === 'MERGED') work.merged += 1;
      if (kind === 'PR_OPENED') work.opened += 1;
      if (kind === 'PUSHED') work.pushed += 1;
    }
    const last = page.at(-1);
    if (!last || last.at < givenAt) return work;
    before = last.seq;
  }
}
