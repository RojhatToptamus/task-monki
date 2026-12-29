import type { AgentUse, LeadFacts } from './bot';
import { pickAgent, type AgentFacts, type PickInput } from './botAgents';
import type { ReviewState } from './botGate';
import { checksFailed } from './botLead';
import type { RunRecord } from './contracts';
import { turnFailure, type TurnFailure } from './turnFailure';

/*
 * What happens to a task whose agent is at its limit, is signed out, or fails in the same way again. What the person
 * chose for a task stays, whatever comes of it.
 */

const MINUTE = 60_000;
/** A limit that ends within this time is waited for. */
const SOON_MS = 120 * MINUTE;
/** Where nobody knows when a limit ends, the next work finds out after this time. */
const UNKNOWN_END_MS = 60 * MINUTE;

type EndedTurn = Pick<RunRecord, 'runtimeId' | 'status' | 'terminalReason' | 'recoveryState' | 'startedAt' | 'endedAt'>;

const byEnd = (turns: readonly EndedTurn[]) => turns.filter(({ endedAt }) => endedAt !== undefined).sort((left, right) => left.endedAt!.localeCompare(right.endedAt!));

/**
 * The limit at which the turns of one agent stopped, or nothing once it is over: its named end came, or a turn that
 * began after it ended well.
 */
export function limitOf(turns: readonly EndedTurn[], now: string): AgentFacts['limit'] {
  const ended = byEnd(turns);
  const stopped = ended.filter((turn) => turnFailure(turn)?.cause === 'LIMIT').at(-1);
  if (!stopped || ended.some(({ status, startedAt }) => status === 'COMPLETED' && startedAt > stopped.endedAt!)) return undefined;
  const until = turnFailure(stopped)!.until;
  if (until) return until > now ? { until } : undefined;
  return Date.parse(now) - Date.parse(stopped.endedAt!) < UNKNOWN_END_MS ? {} : undefined;
}

/** Nobody's work is at fault there: the person stopped it, or the account or the network is out. */
const NO_FAULT: ReadonlyArray<TurnFailure['cause']> = ['STOPPED', 'LIMIT', 'SIGNED_OUT', 'NO_NETWORK', 'ENDED_ELSEWHERE'];

/** Whether the last two turns of a task had the same agent and failed in the same way. */
export function sameFaultTwice(turns: readonly EndedTurn[]): boolean {
  // A turn that the end of the app cut says nothing of its agent.
  const [before, last] = byEnd(turns).map((turn) => ({ agent: turn.runtimeId, failure: turnFailure(turn) })).filter(({ failure }) => failure?.cause !== 'APP_CLOSED').slice(-2);
  if (!before?.failure || !last?.failure || before.agent !== last.agent || NO_FAULT.includes(last.failure.cause) || before.failure.cause !== last.failure.cause) return false;
  // Times, ports and ids differ each time that the same thing happens.
  const compared = ({ detail = '' }: TurnFailure) => detail.toLowerCase().replace(/\b[0-9a-f-]*\d[0-9a-f-]*\b/gu, '#');
  return last.failure.cause !== 'OTHER' || compared(before.failure) === compared(last.failure);
}

/** Whether so little is missing that another agent would only begin anew: the change was reviewed, or the checks have to end. */
export function nearlyDone({ pull }: Pick<LeadFacts, 'pull'>, review: ReviewState | undefined): boolean {
  return review === 'PASSED' || ((pull?.status === 'OPEN_READY' || pull?.status === 'OPEN_DRAFT') && !checksFailed(pull) && pull.decision !== 'CHANGES_REQUESTED');
}

export type WhenOut =
  /** It goes on by itself then. */
  | { do: 'WAIT'; until: string }
  | { do: 'HAND_OVER'; use: AgentUse }
  /** The person chose this agent, so only they can give the work to another one. */
  | { do: 'ASK_PERSON' }
  /** Nothing that was said before settles it. */
  | { do: 'ASK_BOT' };

/**
 * What to do with a task whose agent is out. `limit`: where it is a limit and no sign-out. `before`: what worked on the
 * task earlier. It does not come back by itself, so two agents never throw a task to and fro. `pick`: the choice as for
 * new work, where only the person's rules and default count.
 */
export function whenOut({ use, before, limit, nearlyDone: almost, pick }: {
  use: AgentUse; before: readonly AgentUse[]; limit?: { until?: string }; nearlyDone: boolean; pick: Omit<PickInput, 'onRow' | 'inWords' | 'own' | 'had'>;
}): WhenOut {
  const until = limit?.until;
  const ms = until ? Date.parse(until) - Date.parse(pick.now) : 0;
  if (until && ms > 0 && (almost || ms <= SOON_MS)) return { do: 'WAIT', until };
  if (use.by === 'PERSON' || use.by === 'WORDS') return { do: 'ASK_PERSON' };
  // Another model of the same agent can go on where only one model is at its limit.
  const agents = pick.agents.map((agent) => (agent.agent === use.agent ? { ...agent, ...(limit ? { limit } : { ready: false }) } : agent));
  const next = pickAgent({ ...pick, agents, had: [use, ...before] });
  return 'use' in next ? { do: 'HAND_OVER', use: next.use } : { do: 'ASK_BOT' };
}
