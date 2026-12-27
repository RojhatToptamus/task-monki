import type { RunRecord } from './contracts';

/**
 * Why a turn ended badly, by the words its agent or the app left on it. Each cause has one step
 * for the person, which the chat offers; `OTHER` shows the words as they are.
 */
export type TurnFailureCause =
  | 'STOPPED'
  | 'LIMIT'
  | 'SIGNED_OUT'
  | 'MODEL_NOT_FOUND'
  | 'NO_NETWORK'
  | 'AGENT_CLOSED'
  /** The person ended the agent's program in another chat, which this turn ran in too. */
  | 'ENDED_ELSEWHERE'
  /** The agent ended its own turn and said nothing. */
  | 'NO_REPLY'
  /** Whether the agent works is not known; the person ends the turn. */
  | 'NO_ANSWER'
  | 'APP_CLOSED'
  | 'OTHER';

export interface TurnFailure {
  cause: TurnFailureCause;
  /** The words of the agent or the app, where they say more than the cause. */
  detail?: string;
  /** When a limit ends, where the words name it. */
  until?: string;
}

/** Said on a turn whose program was gone when the app started again. */
export const APP_CLOSED_REASON = 'Task Monki closed during this turn.';
/** Said on a turn whose agent's program ended under it. */
export const AGENT_CLOSED_REASON = 'The agent stopped unexpectedly.';

/** Said on a turn whose agent's program the person ended from another chat. */
export const ENDED_ELSEWHERE_REASON = 'The agent was ended in another chat.';

/** Said on a turn that its agent ended by itself, with nothing said and nobody's stop. */
export const AGENT_ENDED_REASON = 'The agent ended its turn without an answer.';

/** The `eventType` of a `run.state.updated` that says an agent's program is gone and nothing will find its turn again. */
export const TURN_LOST_EVENT = 'runtime/lost';

const LIMIT = /(?:usage|rate|session|weekly|daily|hourly|5-hour|request|token) limit|limit (?:reached|exceeded|will reset|resets)|hit your .{0,20}limit|quota (?:exceeded|exhausted)|too many requests|insufficient_quota|\b429\b/iu;
const SIGNED_OUT = /sign(?:ed)? ?in again|(?:sign in (?:to|with)|add your) [^.\n]{1,80}, then retry|not signed in|signed out|please (?:run )?\/?log ?in|not logged in|authenticat|unauthori[sz]ed|invalid api key|key was refused|sign-in was refused|token (?:has )?expired|\b401\b/iu;
const MODEL = /model[^.\n]{0,80}(?:not found|does not exist|not supported|is not available|unknown|no longer)|(?:unknown|invalid|unsupported) model|no such model/iu;
const NETWORK = /ENOTFOUND|ECONNRE(?:SET|FUSED)|ETIMEDOUT|EAI_AGAIN|network (?:error|is unreachable)|could not connect|connection (?:error|lost|reset)|fetch failed|offline|stream disconnected/iu;
const CLOSED = /(?:process|program|server|agent) (?:exited|ended|closed|stopped|crashed|was lost)|stopped unexpectedly|SIGKILL|SIGTERM|connection closed/iu;

/** Undefined for a turn that ended well or still works. */
export function turnFailure(run: Pick<RunRecord, 'status' | 'terminalReason' | 'recoveryState'>): TurnFailure | undefined {
  if (!['FAILED', 'INTERRUPTED', 'LOST', 'RECOVERY_REQUIRED'].includes(run.status)) return undefined;
  const said = run.terminalReason?.trim() || undefined;
  const detail = said?.replace(LIMIT_END, '') || undefined;
  if (detail === APP_CLOSED_REASON) return { cause: 'APP_CLOSED' };
  if (detail === AGENT_CLOSED_REASON) return { cause: 'AGENT_CLOSED' };
  if (detail === ENDED_ELSEWHERE_REASON) return { cause: 'ENDED_ELSEWHERE' };
  if (detail === AGENT_ENDED_REASON) return { cause: 'NO_REPLY' };
  if (run.status === 'INTERRUPTED') return { cause: 'STOPPED' };
  const words = { ...(detail ? { detail } : {}) };
  if (run.status === 'RECOVERY_REQUIRED') return { cause: 'NO_ANSWER', ...words };
  if (said && detail && LIMIT.test(detail)) return { cause: 'LIMIT', ...words, ...limitEnd(said) };
  if (detail && MODEL.test(detail)) return { cause: 'MODEL_NOT_FOUND', ...words };
  if (detail && SIGNED_OUT.test(detail)) return { cause: 'SIGNED_OUT', ...words };
  if (detail && NETWORK.test(detail)) return { cause: 'NO_NETWORK', ...words };
  if (run.status === 'LOST' || (detail && CLOSED.test(detail))) return { cause: 'AGENT_CLOSED', ...words };
  return { cause: 'OTHER', ...words };
}

/** What `withLimitEnd` adds. */
const LIMIT_END = / \(until \d{4}-\d{2}-\d{2}T[\d:.]+Z\)$/u;

/** The words of a turn that a limit stopped, with the limit's end, which the agent named beside them. */
export function withLimitEnd(words: string, until: string): string {
  const time = Date.parse(until);
  return Number.isFinite(time) ? `${words}${LIMIT.test(words) ? '' : ' Usage limit reached.'} (until ${new Date(time).toISOString()})` : words;
}

/** The end of a limit as a time, from a Unix time or a timestamp in the words. A clock time without a day stays words. */
function limitEnd(detail: string): { until?: string } {
  const stamp = /\b(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2}))/u.exec(detail)?.[1];
  const unix = /(?:\||resets?(?:_at)?["\s:=]+)(\d{10})\b/iu.exec(detail)?.[1];
  const time = stamp ? Date.parse(stamp) : unix ? Number(unix) * 1000 : Number.NaN;
  return Number.isFinite(time) ? { until: new Date(time).toISOString() } : {};
}
