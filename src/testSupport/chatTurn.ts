import { randomUUID } from 'node:crypto';
import type { ChatMessage, SendChatMessageRequest } from '../shared/chat';
import type { RunRecord, TaskDetailSnapshot } from '../shared/contracts';

type ChatHost = {
  sendChatMessage(input: SendChatMessageRequest): Promise<ChatMessage>;
  getTaskDetail(taskId: string): Promise<TaskDetailSnapshot>;
};

/** Sends a message to a task's chat and answers the turn it started; its own refusal is thrown. */
export async function sendTurn(service: ChatHost, input: { taskId: string } & Partial<SendChatMessageRequest>): Promise<RunRecord> {
  const { task } = await service.getTaskDetail(input.taskId);
  const sent = await service.sendChatMessage({ id: randomUUID(), text: task.prompt || 'Go on.', ...input });
  const message = await settledMessage(service, input.taskId, sent.id);
  if (message.state !== 'READ' || !message.runId) throw new Error(message.detail ?? `The message is ${message.state}${message.held ? ', held' : ''}.`);
  return (await service.getTaskDetail(input.taskId)).runs.find((run) => run.id === message.runId)!;
}

/** A message once its delivery is decided: read, not sent, not known, or held. */
export async function settledMessage(
  service: Pick<ChatHost, 'getTaskDetail'>, taskId: string, id: string, timeoutMs = 15_000
): Promise<ChatMessage> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const message = (await service.getTaskDetail(taskId)).chatMessages.find((item) => item.id === id);
    if (!message) throw new Error('The message is gone.');
    if (message.held || !['WAITING', 'HANDED_OVER'].includes(message.state)) return message;
    if (Date.now() > deadline) throw new Error(`The message was not settled in ${timeoutMs} ms: ${message.state}.`);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}
