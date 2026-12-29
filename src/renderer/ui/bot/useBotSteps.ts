import type { Task } from '../../../shared/contracts';
import type { HostClient } from '../../api/hostClient';
import type { MenuItem } from '../../parts/Menu';
import { useChatStep } from '../chat/useChatStep';
import { useBotLead, useBots } from './useBots';

/** What the page of a task says and offers about the bots: who looks after it, and the step that gives it away or takes it back. */
export function useBotSteps(client: HostClient | undefined, taskId: string, task: Task | undefined): { handledBy?: string; handedIn?: boolean; botSteps?: MenuItem[]; waitsAfter?: string } {
  const { value: bots } = useBots(client);
  const { value: story, refresh } = useBotLead(client, taskId);
  const act = useChatStep();
  if (!client || !task) return {};
  const leads = story?.lead.state === 'LEADS' ? story.bot : undefined;
  const lead = (botId: string | undefined, failed: string) => act(client.ops.leadTask({ taskId, ...(botId ? { botId } : {}) }).then(refresh), failed);
  if (leads) {
    const waits = bots?.flatMap(({ work }) => work.next).find((row) => row.taskId === taskId)?.after?.title;
    return { handledBy: leads.name, handedIn: story!.lead.deliver !== undefined, ...(waits ? { waitsAfter: waits } : {}), botSteps: [{ id: 'take-over', label: 'Take over', separated: true, onSelect: () => lead(undefined, 'The task was not taken over.') }] };
  }
  const able = task.workflowPhase === 'DONE' || task.workflowPhase === 'ARCHIVED' || task.workflowPhase === 'CANCELED' ? [] : bots?.filter(({ state }) => state === 'ON') ?? [];
  if (!able.length) return {};
  const hand = (bot: (typeof able)[number]) => () => lead(bot.id, `${bot.name} did not take the task.`);
  return { botSteps: [able.length === 1
    ? { id: 'hand', label: `Hand to ${able[0]!.name}`, separated: true, onSelect: hand(able[0]!) }
    : { id: 'hand', label: 'Hand to', separated: true, items: able.map((bot) => ({ id: bot.id, label: bot.name, onSelect: hand(bot) })) }] };
}
