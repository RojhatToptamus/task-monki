import type { AgentModel, AgentRuntimeState, AgentWay } from '../../shared/agent';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import { RUNNER_CONNECTION_WORDS, type ConnectionSummary } from '../../shared/connections';
import { takesOwnAccounts, type PersonalKeyAvailability, type RunnerConnectionFacts } from '../../shared/host/hubLink';
import { activeSource, chosenSource, NO_ACTIVE_SOURCES, withConnectionModels, type ActiveConnections, type DeclaredAgent } from './connections';

/**
 * A person's own connections on a runner, as its rows in Settings › Agents say them. Pure: the
 * runner's facts come from the hub's directory, the connections from the person's own calls to the
 * runner, and whether this client can seal a key or a code from `api/runnerConnections`. Their words
 * are `RUNNER_CONNECTION_WORDS`, which the runner's refusals use too.
 */

/**
 * Whether this client can seal a secret to a runner now: it seals with WebCrypto's X25519 to a seal
 * key the runner's host key signed, and the desktop holds the host key it pinned on first use.
 */
export type Sealing = 'CHECKING' | 'READY' | 'CANNOT_SEAL' | 'UNVERIFIED' | 'IDENTITY_CHANGED';

/**
 * Why a step on the person's own connections there did not happen: this client's own reasons for a
 * secret, or the runner's refusal by its code. `KEY_NOT_SENT` and `CODE_NOT_SENT`: a sealed key or
 * code that never got there; `FAILED`: any other step.
 */
export type RunnerFailure = Exclude<Sealing, 'CHECKING' | 'READY'> | 'KEY_NOT_SENT' | 'CODE_NOT_SENT' | 'FAILED' | 'NO_KEY_STORE' | 'NO_AGENT_USER' | 'OFFLINE' | 'BUSY' | 'NO_ANSWER';

/**
 * What a step that sends a secret says while none can be sealed: the line in its place, and Trust
 * new identity where the pin moved.
 */
export interface SealBlocked {
  line: string;
  tone: 'waiting' | 'blocked';
  trust?: boolean;
}

/** In place of a key's field or a plan's sign-in, while this client cannot seal to the runner; none where it can, or is still checking. */
export function sealBlocked(sending: Sealing): SealBlocked | undefined {
  if (sending === 'CHECKING' || sending === 'READY') return undefined;
  // A changed identity is the person's step: checking with the operator, then trusting the new key.
  return sending === 'IDENTITY_CHANGED' ? { line: runnerFailureWords(sending), tone: 'waiting', trust: true } : { line: runnerFailureWords(sending), tone: 'blocked' };
}

/**
 * A runner's refusal by its code, as the cards say it (the hub carries no words of the runner's); a
 * call that never reached the hub went unanswered. Undefined for any other code: the step's own failure.
 */
export function refusalFailure(refusal: { code: string; status?: number }, personalKeys: PersonalKeyAvailability | undefined): RunnerFailure | undefined {
  if (refusal.status === 0) return 'NO_ANSWER';
  switch (refusal.code) {
    case 'HOST_OFFLINE': return 'OFFLINE';
    case 'BUSY':
    case 'LIMIT_REACHED':
      return 'BUSY';
    case 'TIMEOUT': return 'NO_ANSWER';
    // The runner keeps no key: why, as its facts say.
    case 'CONFLICT': return personalKeys === 'NO_AGENT_USER' ? 'NO_AGENT_USER' : 'NO_KEY_STORE';
    default: return undefined;
  }
}

/** A failure in the row's words. */
export function runnerFailureWords(failure: RunnerFailure): string {
  switch (failure) {
    case 'CANNOT_SEAL': return RUNNER_CONNECTION_WORDS.browserCannotSeal;
    case 'UNVERIFIED': return RUNNER_CONNECTION_WORDS.identityUnchecked;
    case 'IDENTITY_CHANGED': return RUNNER_CONNECTION_WORDS.identityChanged;
    case 'KEY_NOT_SENT': return RUNNER_CONNECTION_WORDS.keyNotSent;
    case 'CODE_NOT_SENT': return RUNNER_CONNECTION_WORDS.codeNotSent;
    case 'FAILED': return RUNNER_CONNECTION_WORDS.stepFailed;
    case 'NO_KEY_STORE': return RUNNER_CONNECTION_WORDS.noKeyStore;
    case 'NO_AGENT_USER': return RUNNER_CONNECTION_WORDS.noAgentUser;
    case 'OFFLINE': return RUNNER_CONNECTION_WORDS.runnerOffline;
    case 'BUSY': return RUNNER_CONNECTION_WORDS.busy;
    case 'NO_ANSWER': return RUNNER_CONNECTION_WORDS.noAnswer;
  }
}

/** The person's own connections on one runner, as they were last read: undefined until read. */
export interface RunnerConnectionsRead {
  connections?: readonly ConnectionSummary[];
  active?: ActiveConnections;
  /** Why they could not be read; `offline` where the runner went away. */
  error?: { offline: boolean };
}

/**
 * One agent's row on one runner:
 * - `OFFLINE`: the runner is away; its group says so once and offers nothing.
 * - `TEAM`: the team's account alone: the runner offers no way of the person's own.
 * - `CHECKING`: the person's connections there are being read for the first time.
 * - `UNREAD`: they could not be read.
 * - `SOURCES`: the person chooses what pays, their own plan or key or the team's account, as on This
 *   computer.
 */
export type RunnerCard =
  | { kind: 'OFFLINE' }
  | { kind: 'TEAM' }
  | { kind: 'CHECKING' }
  | { kind: 'UNREAD' }
  | { kind: 'SOURCES'; sources: ConnectionSummary[]; chosen?: ConnectionSummary; connections: readonly ConnectionSummary[] };

/**
 * Where a runner's people keep their own keys, and whether its admins let them, as its
 * `facts` last said; absent until it says.
 */
export type RunnerKeyFacts = Pick<RunnerConnectionFacts, 'personalKeys' | 'membersOwnAccounts'>;

/**
 * The ways of a person's own the runner offers them now: those it declares, where
 * it takes people's own accounts and its admins let members use theirs, and a key only where it
 * keeps keys.
 */
export function runnerWays(agent: DeclaredAgent, facts: RunnerKeyFacts): AgentWay[] {
  if (!takesOwnAccounts(facts) || facts.membersOwnAccounts === false) return [];
  return agent.ways.filter((way) => way.runner && (way.way !== 'KEY' || facts.personalKeys === 'AVAILABLE'));
}

/**
 * An agent's row on a runner. A person's own sources there are the ways the runner offers
 * them (`runnerWays`); an agent with none runs on the team's account.
 */
export function runnerCard(input: {
  agent: DeclaredAgent;
  online: boolean;
  facts?: RunnerKeyFacts;
  read: RunnerConnectionsRead;
}): RunnerCard {
  const { agent, facts, read } = input;
  if (!input.online || read.error?.offline) return { kind: 'OFFLINE' };
  if (!facts || runnerWays(agent, facts).length === 0) return { kind: 'TEAM' };
  if (read.error) return { kind: 'UNREAD' };
  if (!read.connections) return { kind: 'CHECKING' };
  const { connections } = read;
  const sources = runnerSourceOptions(connections, agent, facts);
  const chosen = chosenSource(connections, read.active ?? {}, agent.id);
  return { kind: 'SOURCES', sources, ...(chosen ? { chosen } : {}), connections };
}

/** What can pay for an agent on a runner: the person's own, in the order the runner declares them, then the team's account. */
export function runnerSourceOptions(connections: readonly ConnectionSummary[], agent: DeclaredAgent, facts: RunnerKeyFacts): ConnectionSummary[] {
  const of = (kind: string) => connections.filter((connection) => connection.runtimeId === agent.id && connection.kind === kind).slice(0, 1);
  return [...runnerWays(agent, facts).flatMap((way) => of(way.kind)), ...of('system')];
}

/**
 * The runtimes a person may choose for a runner task: each the runner offers whose active source for
 * this person is connected, the team's or their own. A runtime with no connection here runs on the
 * runner's own account, and a runner that keeps no connections offers every runtime.
 */
export function runnerTaskRuntimes(
  runtimes: readonly AgentRuntimeState[],
  connections: readonly ConnectionSummary[] | undefined,
  active: ActiveConnections
): AgentRuntimeState[] {
  if (!connections) return [...runtimes];
  return runtimes.filter((runtime) => {
    const id = runtime.preflight.runtime.id;
    return !connections.some((connection) => connection.runtimeId === id) || activeSource(connections, active, id)?.state === 'connected';
  });
}

/** What a runner's picker offers, as This computer's picker takes it. */
export interface RunnerPicker {
  models: AgentModel[];
  runtimes: AgentRuntimeState[];
  connections?: readonly ConnectionSummary[];
  connectionCatalogs?: readonly ConnectionCatalog[];
  activeConnections?: ActiveConnections;
}

/**
 * A runner's model picker before a task's turn: each connected source's live catalog, grouped
 * by provider on the person's connections, and the runtimes the turn may take. A task's page and New
 * task build it the same way, from the page's `agents` or from the runner's catalog.
 */
export function runnerPicker(
  runtimes: readonly AgentRuntimeState[],
  own: { connections?: readonly ConnectionSummary[]; catalogs?: readonly ConnectionCatalog[]; active?: ActiveConnections } | undefined
): RunnerPicker {
  const active = own?.active ?? NO_ACTIVE_SOURCES;
  return {
    models: withConnectionModels(runtimes.flatMap((runtime) => runtime.models), own?.catalogs),
    runtimes: runnerTaskRuntimes(runtimes, own?.connections, active),
    ...(own?.connections ? { connections: own.connections, ...(own.catalogs ? { connectionCatalogs: own.catalogs } : {}), activeConnections: active } : {})
  };
}
