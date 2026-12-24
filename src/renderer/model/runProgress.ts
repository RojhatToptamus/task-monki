import type { RunRecord, TaskInstruction } from '../../shared/contracts';
import { isImplementationRunMode } from '../../shared/contracts';

/**
 * When a turn's working line starts counting: when the person sent it. A queued turn's `startedAt`
 * moves to when it actually starts, so the line takes the earlier of that and the time of the message
 * that made it, and never counts back.
 */
export function turnWorkingSince(
  run: Pick<RunRecord, 'id' | 'startedAt'> | undefined,
  instructions: readonly Pick<TaskInstruction, 'runId' | 'createdAt'>[]
): string {
  if (!run) return '';
  const sent = instructions.find((instruction) => instruction.runId === run.id)?.createdAt;
  return sent && sent < run.startedAt ? sent : run.startedAt;
}

export function canStopTaskRun(run: RunRecord | undefined): boolean {
  if (!run) return false;
  if (run.status === 'QUEUED') return true;
  return (
    Boolean(run.providerTurnId) &&
    ['RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT'].includes(run.status)
  );
}

export function selectProgressRun(
  preferredRun: RunRecord | undefined,
  runs: RunRecord[]
): RunRecord | undefined {
  if (preferredRun && (isImplementationRunMode(preferredRun.mode) || preferredRun.mode === 'ANALYSIS')) {
    return preferredRun;
  }
  return [...runs]
    .filter((run) => (isImplementationRunMode(run.mode) || run.mode === 'ANALYSIS'))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
}
