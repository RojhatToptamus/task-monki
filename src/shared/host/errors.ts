import { UserFacingError } from '../userFacingError';

/** Why a host did not answer a call with a value. `FAILED` is the service's own error. */
export const HOST_ERROR_CODES = [
  'NOT_FOUND', 'INVALID', 'NOT_AUTHORIZED', 'HOST_STARTING', 'HOST_STOPPING', 'HOST_OFFLINE', 'FAILED',
  /** The lease the caller acted under has moved: someone else drives now, or the version is older. */
  'STALE_LEASE',
  /** It cannot be done as things stand: the host refused it, or an id was reused for something else. */
  'CONFLICT',
  /** The hub held it for a runner that did not come back in time; it never reached one. */
  'EXPIRED',
  /** It reached its runner, which did not answer before it expired: it may have been done. */
  'UNANSWERED',
  /** The runner offers that agent or model to no connected source of the sender's. */
  'MODEL_NOT_ALLOWED',
  /** It commits, and neither Git nor the settings name who: the person gives a name and email first. */
  'COMMIT_IDENTITY_REQUIRED',
  /** The host did not answer in time. */
  'TIMEOUT',
  /** What was asked for is larger than a page carries. */
  'TOO_LARGE',
  /** It acts as its sender on the repository's Git host, who has not linked an account there. */
  'GIT_HOST_LINK_REQUIRED',
  /** The hub gave no Git host access for it: the team's connection does not reach the repository, or the member may not write there. */
  'GIT_HOST_ACCESS_DENIED',
  /** No Git host access could be had now: the hub does not serve the host, or neither it nor the host answered. */
  'GIT_HOST_UNAVAILABLE',
  /** The caller has as many calls to the runner under way as the hub lets one person have, or the host is doing that already. */
  'BUSY',
  /** The caller has used their share of the host: its staging room, or the questions it takes in an hour. */
  'LIMIT_REACHED'
] as const;
export type HostErrorCode = (typeof HOST_ERROR_CODES)[number];

/** How an HTTP transport answers each code: the development host's, and the hub's for its operations. */
export const HOST_ERROR_STATUS: Record<HostErrorCode, number> = {
  NOT_FOUND: 404, INVALID: 400, NOT_AUTHORIZED: 403, HOST_STARTING: 503, HOST_STOPPING: 503, HOST_OFFLINE: 503, FAILED: 500,
  STALE_LEASE: 409, CONFLICT: 409, COMMIT_IDENTITY_REQUIRED: 409, EXPIRED: 410, UNANSWERED: 410, MODEL_NOT_ALLOWED: 403, TIMEOUT: 504, TOO_LARGE: 413,
  GIT_HOST_LINK_REQUIRED: 403, GIT_HOST_ACCESS_DENIED: 403, GIT_HOST_UNAVAILABLE: 503, BUSY: 429, LIMIT_REACHED: 429
};

export interface HostErrorShape {
  code: HostErrorCode;
  message: string;
  retryable: boolean;
  /** What stands behind `message`: the error's own words where it stands in for them, or Git's output. */
  detail?: string;
}

/** What a person reads for an error nobody wrote for them. */
export const UNWRITTEN_ERROR_MESSAGE = 'That did not work.';

export class HostError extends Error {
  constructor(readonly code: HostErrorCode, message: string, readonly retryable = false) {
    super(message);
    this.name = 'HostError';
  }

  toShape(): HostErrorShape {
    return { code: this.code, message: this.message, retryable: this.retryable };
  }
}

/** Refusals of the call itself, which only a defect in the page or the host causes. */
const CALL_REFUSALS: ReadonlySet<HostErrorCode> = new Set(['INVALID', 'NOT_FOUND', 'NOT_AUTHORIZED']);

/**
 * A call's failure as a frame carries it: a `HostError` with its code, anything else as `FAILED`.
 * The error's type says whether a person reads its message; any other error's is kept as `detail`.
 */
export function hostErrorShape(error: unknown): HostErrorShape {
  if (error instanceof UserFacingError) {
    return { code: 'FAILED', message: error.message, retryable: false, ...(error.detail ? { detail: error.detail } : {}) };
  }
  if (error instanceof HostError && !CALL_REFUSALS.has(error.code)) return error.toShape();
  const { code, message, retryable } = error instanceof HostError ? error
    : { code: 'FAILED' as const, message: error instanceof Error ? error.message : String(error), retryable: false };
  return { code, message: UNWRITTEN_ERROR_MESSAGE, retryable, detail: message };
}
