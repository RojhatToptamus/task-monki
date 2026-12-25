import { UserFacingError } from '../../shared/userFacingError';
/**
 * Why a provider refused a turn's connection: its sign-in (an expired or revoked plan, a
 * refresh that failed) or its key. A limit reached is neither: the turn ends in the provider's words
 * and the connection stays connected.
 */
export type AgentConnectionRefusalReason = 'SIGN_IN' | 'KEY';

/**
 * The marker an adapter puts on a turn its provider refused for its connection after it started:
 * `connectionRefusal` on the `AGENT_RUN_FAILED` event's payload and the `run.terminal`
 * payload of a task turn, and on a runtime turn's `TERMINAL` event. One field for every runtime.
 */
export interface AgentConnectionRefusalMarker {
  connectionRefusal?: AgentConnectionRefusalReason;
}

/** The refusal a terminal payload carries, if it is one of the two. */
export function connectionRefusalMarker(payload: unknown): AgentConnectionRefusalReason | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const reason = (payload as AgentConnectionRefusalMarker).connectionRefusal;
  return reason === 'SIGN_IN' || reason === 'KEY' ? reason : undefined;
}

/**
 * Thrown by an adapter when its provider refuses a turn, or the session it starts, for the
 * connection's sign-in or key. The orchestrator turns the connection `expired` or `error`, holds the
 * task's queue and ends the turn in fixed words; nothing falls back to another connection.
 */
export class AgentConnectionRefusedError extends Error {
  override readonly name = 'AgentConnectionRefusedError';

  constructor(
    readonly reason: AgentConnectionRefusalReason,
    message = reason === 'KEY' ? 'The key was refused.' : 'The sign-in was refused.'
  ) {
    super(message);
  }
}

/** The refusal an error carries, from an adapter of this process or one that names it by its fields. */
export function connectionRefusalOf(error: unknown): AgentConnectionRefusalReason | undefined {
  if (error instanceof AgentConnectionRefusedError) return error.reason;
  if (error && typeof error === 'object' && (error as { name?: unknown }).name === 'AgentConnectionRefusedError') {
    const reason = (error as { reason?: unknown }).reason;
    if (reason === 'SIGN_IN' || reason === 'KEY') return reason;
  }
  return undefined;
}

/**
 * A turn refused because of its connection, in fixed words: before it starts (a missing, expired or
 * refused connection) or when its provider refused it. The task keeps its worktree and evidence,
 * and its queued messages are held.
 */
export class ConnectionRefusedError extends UserFacingError {
  override readonly name = 'ConnectionRefusedError';

  constructor(message: string, readonly connectionId: string) {
    super(message);
  }
}
