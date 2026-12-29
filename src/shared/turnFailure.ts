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
  /** The provider of its model refused what stands in the chat. The same words are refused again. */
  | 'BLOCKED'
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
/** Said on an agent's program that was still open in the records when the app started again. A quit ends each one, or says that it began to. */
export const APP_CRASHED_REASON = 'Task Monki ended without a quit while this program ran.';
/** Said on a turn whose agent's program ended under it. */
export const AGENT_CLOSED_REASON = 'The agent stopped unexpectedly.';

/** Said on a turn whose agent's program the person ended from another chat. */
export const ENDED_ELSEWHERE_REASON = 'The agent was ended in another chat.';

/** Said on a turn that its agent ended by itself, with nothing said and nobody's stop. */
export const AGENT_ENDED_REASON = 'The agent ended its turn without an answer.';

/** Said on a turn whose content the provider of the model refused. Its own words stand behind it. */
const BLOCKED_REASON = 'The provider blocked this message.';

/** Words of a turn that its provider refused to answer, as each adapter knows it from its agent's own protocol. */
export const blockedReason = (words?: string): string => [BLOCKED_REASON, words?.trim()].filter(Boolean).join(' ');

const BLOCKS = String.raw`(?:block|refus|declin|flag|reject|stopp|violat)\w*`;
const ITS_RULES = String.raw`(?:usage (?:guideline|polic)|content (?:filter|polic)|safety (?:filter|guideline|polic|system)|safeguard)\w*`;
const BLOCKED = new RegExp(String.raw`\b${BLOCKS}\b[^\n]{0,160}\b${ITS_RULES}|\b${ITS_RULES}\b[^\n]{0,80}\b${BLOCKS}|\bdeclined this request\b`, 'iu');

/** Whether the words of an agent's program say that the provider refused the content. For an error that has no code of its own for it. */
export const saysBlocked = (words: string): boolean => BLOCKED.test(words);

/** The `eventType` of a `run.state.updated` that says an agent's program is gone and nothing will find its turn again. */
export const TURN_LOST_EVENT = 'runtime/lost';

const LIMIT = /(?:usage|rate|session|weekly|daily|hourly|5-hour|request|token) limit|limit (?:reached|exceeded|will reset|resets)|hit your .{0,20}limit|quota (?:exceeded|exhausted)|too many requests|insufficient_quota|\b429\b/iu;
const SIGNED_OUT = /sign(?:ed)? ?in again|(?:sign in (?:to|with)|add your) [^.\n]{1,80}, then retry|not signed in|signed out|please (?:run )?\/?log ?in|not logged in|authenticat|unauthori[sz]ed|invalid api key|key was refused|sign-in was refused|connect an ai account|token (?:has )?expired|\b401\b/iu;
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
  if (detail?.startsWith(BLOCKED_REASON)) {
    const words = detail.slice(BLOCKED_REASON.length).trim();
    return { cause: 'BLOCKED', ...(words ? { detail: words } : {}) };
  }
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

/**
 * What stands in a turn's last row when it ended badly, and the one step that helps. `endSaid`: the step beside
 * it names the limit's end. `held`: messages wait behind it, and the line above them has the end and the steps.
 */
export function failureWords(failure: TurnFailure, agent: string, options: { time(at: string): string; held?: boolean; endSaid?: boolean }): { words: string; step?: 'CONTINUE' | 'SIGN_IN' | 'MODEL' | 'AGENT' | 'EDIT'; detail?: string } {
  switch (failure.cause) {
    case 'STOPPED': return { words: 'Stopped' };
    case 'LIMIT':
      if (failure.until && Date.parse(failure.until) > Date.now() && !options.held && !options.endSaid) return { words: `${agent}’s limit ends at ${options.time(failure.until)}`, step: 'AGENT' };
      return { words: `${agent} reached its limit`, ...(options.held ? {} : { step: 'AGENT' as const }), ...(failure.until ? {} : { detail: failure.detail }) };
    case 'SIGNED_OUT': return { words: `${agent} is signed out`, step: 'SIGN_IN' };
    case 'MODEL_NOT_FOUND': return { words: 'This model does not exist any more', step: 'MODEL' };
    case 'NO_NETWORK': return { words: 'No connection to the internet', step: 'CONTINUE', detail: failure.detail };
    case 'BLOCKED': return { words: `${agent} did not take this message. Its provider blocked it.`, step: 'EDIT', detail: failure.detail };
    case 'ENDED_ELSEWHERE': return { words: `${agent} was ended in another chat`, step: 'CONTINUE' };
    case 'AGENT_CLOSED': return { words: `${agent} stopped unexpectedly`, step: 'CONTINUE', detail: failure.detail };
    case 'NO_REPLY': return { words: `${agent} ended without an answer`, step: 'CONTINUE' };
    case 'NO_ANSWER': return { words: `${agent} does not answer. Stop the turn to go on.`, detail: failure.detail };
    case 'APP_CLOSED': return { words: 'Task Monki closed during this turn', step: 'CONTINUE' };
    case 'OTHER': return { words: `${agent} failed`, step: 'CONTINUE', detail: failure.detail };
  }
}

/** Said on a run that only reads, after which the files are not what they were. */
export const FILES_CHANGED_REASON = 'Files changed while the agent was only allowed to read. The changes were left in place.';
/** Said on a run that only reads, after which that could not be told. */
export const FILES_NOT_CHECKED_REASON = 'Task Monki could not check that the agent only read files.';

/**
 * Why a run that only reads did not finish, as a review or Refine: a chat's causes and words, and the one step
 * that helps beside running it again. An error of the agent's program says nothing to a person, so it stays in Debug.
 */
export function readingFailure(
  run: Pick<RunRecord, 'status' | 'terminalReason' | 'recoveryState'>, agent: string, options: { time(at: string): string; held?: boolean }
): { words: string; step?: 'SIGN_IN' | 'MODEL' | 'AGENT' } | undefined {
  const failure = turnFailure(run);
  if (!failure) return undefined;
  if (failure.detail === FILES_CHANGED_REASON || failure.detail === FILES_NOT_CHECKED_REASON) return { words: failure.detail };
  if (failure.cause === 'NO_ANSWER') return { words: `${agent} does not answer` };
  if (failure.cause === 'BLOCKED') return { words: `${agent}’s provider blocked this` };
  if (failure.cause === 'OTHER') return { words: `${agent} could not finish` };
  const { words, step } = failureWords(failure, agent, options);
  return { words, ...(step && step !== 'CONTINUE' && step !== 'EDIT' ? { step } : {}) };
}
