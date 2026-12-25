import type { RunRecord } from '../../shared/contracts';
import type { ChatMessage } from '../../shared/chat';
import { isImplementationRunMode } from '../../shared/contracts';

/**
 * When a turn's working line starts counting: when the person sent it. A queued turn's `startedAt`
 * moves to when it actually starts, so the line takes the earlier of that and the time of the message
 * that made it, and never counts back.
 */
export function turnWorkingSince(
  run: Pick<RunRecord, 'id' | 'startedAt'> | undefined,
  messages: readonly Pick<ChatMessage, 'runId' | 'createdAt' | 'joined'>[]
): string {
  if (!run) return '';
  const sent = messages.find((message) => message.runId === run.id && !message.joined)?.createdAt;
  return sent && sent < run.startedAt ? sent : run.startedAt;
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
