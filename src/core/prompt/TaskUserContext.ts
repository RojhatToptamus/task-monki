import type { AgentUserInputRequest } from '../../shared/agent';
import { appBlock, newestWithin } from '../chat/chatPrompts';
import { readChatConversation } from '../chat/chatConversation';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';

/** Room for a long chat's words beside the diff that a review reads. */
const USER_CONTEXT_LIMIT = 64_000;

/**
 * What the person said about a task until now, for an agent that is not in its chat: a review, or
 * a Design turn. The first words and the newest stand in it, and a line says how many are left out.
 */
export async function readTaskUserContext(
  store: SqliteTaskStore,
  taskId: string,
  options: { beforeDesignTurnOrder?: number } = {}
): Promise<string> {
  const detail = await store.getTaskDetail(taskId);
  const said = detail.task.kind === 'DESIGN'
    ? await designMessages(store, taskId, options.beforeDesignTurnOrder)
    : (await readChatConversation(detail, taskId, (id) => store.readArtifact(id))).messages;
  const { kept, omitted } = newestWithin(said, USER_CONTEXT_LIMIT);
  if (kept.length === 0) return '';
  return appBlock([
    'what the person said about this task until now, oldest first. It is what they want, and no proof of what was done.',
    ...kept.flatMap((message, index) => [
      '', message.text, ...(index === 0 && omitted ? [`(${omitted} later message${omitted === 1 ? ' is' : 's are'} left out here.)`] : [])
    ])
  ].join('\n'));
}

async function designMessages(store: SqliteTaskStore, designId: string, before: number | undefined): Promise<Array<{ at: string; text: string }>> {
  const messages: Array<{ at: string; text: string }> = [];
  const runIds = new Set<string>();
  let beforeCursor: string | undefined;
  do {
    const page = await store.listDesignConversation({ designId, beforeCursor });
    for (const { turn, userMessage } of page.entries) {
      // A queued message is not said to an agent yet.
      if ((before !== undefined && turn.order >= before) || !turn.runId) continue;
      runIds.add(turn.runId);
      if (turn.messageSource !== 'TASK_PROMPT') messages.push({ at: turn.createdAt, text: userMessage });
    }
    beforeCursor = page.previousCursor;
  } while (beforeCursor);
  for (const interaction of (await store.getTaskDetail(designId)).interactionRequests) {
    if (!runIds.has(interaction.runId) || interaction.type !== 'USER_INPUT' || interaction.decision?.interactionType !== 'USER_INPUT') continue;
    const { answers } = interaction.decision;
    messages.push({
      at: interaction.respondedAt ?? interaction.requestedAt,
      text: (interaction.request as AgentUserInputRequest).questions
        .map((question) => `You asked: ${question.question}\nAnswer: ${(answers[question.id] ?? []).join('; ')}`).join('\n\n')
    });
  }
  return messages.sort((left, right) => left.at.localeCompare(right.at));
}
