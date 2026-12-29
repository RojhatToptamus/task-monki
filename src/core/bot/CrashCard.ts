import { BOT_LIMITS } from '../../shared/bot';
import type { BotHost } from './BotHost';
import type { LedTask } from './leadFacts';
import { madeFrom } from './madeFrom';

/** The question of the app where it ended again and again during the turns of a task: a turn may be the reason, so none begins before the person says so. */
export class CrashCard {
  constructor(private readonly host: BotHost) {}

  /** Asks, or nothing where that is done. */
  async next({ bot, lead, facts: { crashed } }: LedTask): Promise<(() => Promise<void>) | undefined> {
    const { bots } = this.host.stores;
    const { runId, times } = crashed!;
    const id = madeFrom(lead.taskId, 'crashed', runId);
    const known = await bots.get('questions', id);
    if ((known && known.state !== 'WITHDRAWN') || (await bots.list('questions', { bot_id: bot.id, state: 'OPEN' })).length >= BOT_LIMITS.openQuestions) return undefined;
    return async () => {
      const at = this.host.now().toISOString();
      await bots.save('questions', {
        id, botId: bot.id, taskId: lead.taskId, waits: [lead.taskId], kind: 'QUESTION', words: `Task Monki closed unexpectedly ${times === 2 ? 'twice' : `${times} times`} during this work`,
        answers: ['Continue'], then: [{ do: 'CONTINUE' }], about: { crashed: runId }, state: 'OPEN', createdAt: at, updatedAt: at
      });
      this.host.changed({ botId: bot.id, what: 'QUESTION' });
    };
  }
}
