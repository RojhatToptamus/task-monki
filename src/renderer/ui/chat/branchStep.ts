import type { RunRecord, Task } from '../../../shared/contracts';
import type { ActionMenuItem } from '../ActionMenu';
import type { ChatHost } from './chatHost';
import type { useChatStep } from './useChatStep';

const NAME = 'Branch into a new task';

/** A task of its own that goes on from an answer, where the chat has a branch to go on from. */
export function branchFrom(task: Pick<Task, 'kind'>, host: ChatHost | undefined): ((runId: string) => Promise<void>) | undefined {
  return task.kind === 'NORMAL' ? host?.writing?.versions?.branch : undefined;
}

export function branchItem(branch: (runId: string) => Promise<void>, runId: string, act: ReturnType<typeof useChatStep>): ActionMenuItem {
  return { id: 'branch', label: NAME, onSelect: () => act(branch(runId), 'The branch could not be made.') };
}

/** The same step for the menu beside a task's name: it goes on from the last answer. */
export function branchSteps(task: Pick<Task, 'id' | 'kind'>, runs: readonly RunRecord[], host: ChatHost | undefined, act: ReturnType<typeof useChatStep>): ActionMenuItem[] {
  const branch = branchFrom(task, host);
  const last = branch && runs.filter((run) => run.chatId === task.id && run.mode !== 'SUBAGENT' && run.status === 'COMPLETED')
    .reduce<RunRecord | undefined>((found, run) => (!found || run.startedAt >= found.startedAt ? run : found), undefined);
  return branch && last ? [{ ...branchItem(branch, last.id, act), separated: true }] : [];
}
