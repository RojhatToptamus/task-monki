import type {
  AgentItemRecord,
  AgentPlanRevisionRecord,
  AgentSessionRecord,
  InteractionRequestRecord,
  RunRecord
} from '../../shared/contracts';
import type { Chat, ChatMessage } from '../../shared/chat';

/** The records one conversation surface renders. */
export interface AgentConversationRecords {
  runs: RunRecord[];
  items: AgentItemRecord[];
  messages: ChatMessage[];
  interactions: InteractionRequestRecord[];
  sessions: AgentSessionRecord[];
  plans: AgentPlanRevisionRecord[];
}

export type AgentConversationOwner = 'task' | 'preview' | 'side';

/**
 * Splits a task's agent records between its chats: the preview's, the side chats' and the task's
 * own, which alone the task's run selection reads. Review runs themselves stay with the task.
 */
export function partitionAgentRecords(records: AgentConversationRecords & { chats: readonly Chat[] }): Record<AgentConversationOwner, AgentConversationRecords> {
  const runOwner = (run: RunRecord): AgentConversationOwner =>
    run.mode === 'PREVIEW' ? 'preview' : run.mode === 'SIDE_QUESTION' ? 'side' : 'task';
  const ownerOfRun = new Map<string, AgentConversationOwner>(records.runs.map((run) => [run.id, runOwner(run)]));
  const byRun = (runId: string | undefined): AgentConversationOwner => ownerOfRun.get(runId ?? '') ?? 'task';
  const kinds = new Map(records.chats.map((chat) => [chat.id, chat.kind]));
  const messageOwner = (message: ChatMessage): AgentConversationOwner => {
    const kind = kinds.get(message.chatId);
    return kind === 'PREVIEW' ? 'preview' : kind === 'SIDE' ? 'side' : 'task';
  };
  const sessionOwner = (session: AgentSessionRecord): AgentConversationOwner =>
    session.role === 'PREVIEW' ? 'preview' : session.role === 'SIDE' ? 'side' : 'task';
  const split = (owner: AgentConversationOwner): AgentConversationRecords => ({
    runs: records.runs.filter((run) => ownerOfRun.get(run.id) === owner),
    items: records.items.filter((item) => byRun(item.runId) === owner),
    messages: records.messages.filter((message) => messageOwner(message) === owner),
    interactions: records.interactions.filter((interaction) => byRun(interaction.runId) === owner),
    sessions: records.sessions.filter((session) => sessionOwner(session) === owner),
    plans: records.plans.filter((plan) => byRun(plan.runId) === owner)
  });
  return { task: split('task'), preview: split('preview'), side: split('side') };
}
