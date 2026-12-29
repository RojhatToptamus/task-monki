import type { BotLead } from '../../shared/bot';
import type { Task, TaskSnapshot } from '../../shared/contracts';

/**
 * Whether words of strangers stand in a task: it came from the Git host, a turn of the bot that had read such words wrote
 * to it, or an agent looked at the web for it. The agents that a bot asks a question read the web as they like. Files of
 * the person's own project are no strangers' words, or every task would hold some.
 */
export function holdsStrangersWords(task: Pick<Task, 'id' | 'kind' | 'remoteSource'>, lead: Pick<BotLead, 'strangers'> | undefined, { runs, agentItems }: Pick<TaskSnapshot, 'runs' | 'agentItems'>): boolean {
  if (task.remoteSource || task.kind === 'TALK' || lead?.strangers) return true;
  const own = new Set(runs.filter(({ taskId }) => taskId === task.id).map(({ id }) => id));
  return agentItems.some(({ type, runId }) => type === 'WEB_SEARCH' && own.has(runId));
}
