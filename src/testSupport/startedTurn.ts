import type { RunRecord, TaskDetailSnapshot, TurnReceipt } from '../shared/contracts';

/**
 * The turn a follow-up, a retry or a sent message started, read as its page reads it: once its
 * message holds its run. A start that failed after the host took the message rejects with what the
 * message says.
 */
export async function startedTurn(
  service: { getTaskDetail(taskId: string): Promise<TaskDetailSnapshot> },
  receipt: TurnReceipt | Promise<TurnReceipt>,
  timeoutMs = 15_000
): Promise<RunRecord> {
  const { taskId, runId } = await receipt;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const detail = await service.getTaskDetail(taskId);
    const message = detail.taskInstructions.find((item) => item.runId === runId && item.mode !== 'STEER');
    if (message?.status !== 'SENDING') {
      if (message?.detail && message.status !== 'QUEUED' && message.status !== 'HELD') throw new Error(message.detail);
      const run = detail.runs.find((item) => item.id === runId);
      if (run) return run;
      if (message?.status === 'FAILED') throw new Error('The message was not sent.');
    }
    if (Date.now() > deadline) throw new Error(`Turn ${runId} did not start in ${timeoutMs} ms.`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
