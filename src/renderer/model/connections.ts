import { unsupportedAgentWords, type AgentWay } from '../../shared/agent';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import {
  isSystemConnectionId,
  RUNNER_CONNECTION_WORDS,
  systemConnectionId,
  type ConnectionBilling,
  type ConnectionErrorCode,
  type ConnectionPlace,
  type ConnectionSignInMethod,
  type ConnectionSignInStep,
  type ConnectionSummary
} from '../../shared/connections';
import type { AgentModel, AgentRuntimeCatalog, AgentRuntimeState, RunRecord, TaskManagerAppSettings } from '../../shared/contracts';
import type { DeclaredAgent } from '../../shared/host/hubLink';
import { downloadWords, type ProgramDownload } from '../../shared/programs';
import { clockOrDay } from './formatting';
import { agentOffReason, selectConfiguredRuntimeForOperation, type ConfiguredRuntimeExecutionSelection } from './runtimeReadiness';

/**
 * Connections as Settings › Agents, the model picker and a turn say them. Each agent has
 * one active source: one of the ways its adapter declares (a plan, an API key, or the person's own
 * login on this computer). Everything that names no connection runs on its runtime's active source.
 * Every word is a template over the agent's declaration; nothing here knows a provider. Pure: the
 * connections are This computer's host's, read by `api/connections`, or a runner's.
 */

export type { DeclaredAgent };

/** The way a connection is, as its agent declares it; a system connection is the own login. */
export function wayOf(agent: DeclaredAgent, connection: Pick<ConnectionSummary, 'kind'>): AgentWay['way'] | undefined {
  return agent.ways.find((way) => way.kind === connection.kind)?.way;
}

/** A connection's words name it by its kind and agent, and where it is, which decides whose a system login is. */
type NamedConnection = Pick<ConnectionSummary, 'kind' | 'runtimeId'> & { place?: ConnectionPlace };

/**
 * Whether a connection is a runner's team source: a runner's system connection is the team's,
 * the account its runner uses, never the person's own login.
 */
export function isTeamSource(connection: NamedConnection): boolean {
  return connection.kind === 'system' && connection.place?.kind === 'RUNNER';
}

/** The team's source on a runner, in its agent's choice. */
const TEAM_SOURCE_NAME = 'Team account';

/** A source's name in its agent's choice: "ChatGPT plan", "API key", "Codex on this computer", "Team account". */
export function sourceName(connection: NamedConnection, agent: DeclaredAgent): string {
  if (isTeamSource(connection)) return TEAM_SOURCE_NAME;
  switch (wayOf(agent, connection)) {
    case 'PLAN': return `${agent.billing?.plan ?? agent.displayName} plan`;
    case 'KEY': return 'API key';
    default: return `${agent.displayName} on this computer`;
  }
}

/** Whom a source bills, in a few words: "ChatGPT Plus plan", "OpenAI API key", "Team account". */
export function sourceBilling(connection: NamedConnection, agent: DeclaredAgent, plan?: string): string {
  if (isTeamSource(connection)) return TEAM_SOURCE_NAME;
  if (wayOf(agent, connection) === 'PLAN') return `${agent.billing?.plan ?? agent.displayName}${plan ? ` ${plan}` : ''} plan`;
  return connectionLabel(connection, agent);
}

/** A connection's whole name, where its agent is not beside it: "OpenAI API key". */
export function connectionLabel(connection: NamedConnection, agent: DeclaredAgent): string {
  return wayOf(agent, connection) === 'KEY' ? `${agent.billing?.provider ?? agent.displayName} API key` : sourceName(connection, agent);
}

/**
 * Each agent's active source, by runtime id, as the host keeps it (`getActiveConnections`). An
 * agent with none chosen runs on the person's own login.
 */
export type ActiveConnections = Readonly<Partial<Record<string, string>>>;

/** No agent has chosen a source: every one runs on the person's own login. */
export const NO_ACTIVE_SOURCES: ActiveConnections = Object.freeze({});

/** The connection `runtimeId`'s turns run on when they name none: its active source. */
export function activeSource(
  connections: readonly ConnectionSummary[] | undefined,
  active: ActiveConnections,
  runtimeId: string
): ConnectionSummary | undefined {
  const id = active[runtimeId] ?? systemConnectionId(runtimeId);
  return connections?.find((connection) => connection.id === id);
}

/** The connection a turn runs on: the one it names, else its runtime's active source. */
export function namedConnection(
  connections: readonly ConnectionSummary[] | undefined,
  runtimeId: string,
  connectionId: string | undefined,
  active: ActiveConnections = {}
): ConnectionSummary | undefined {
  return connectionId ? connections?.find((connection) => connection.id === connectionId) : activeSource(connections, active, runtimeId);
}

/**
 * The source Settings shows chosen: the one the person chose, else their own login while it works.
 * With neither, nothing is chosen and the agent is not connected: a login that cannot run is never
 * shown as a choice the person made.
 */
export function chosenSource(
  connections: readonly ConnectionSummary[] | undefined,
  active: ActiveConnections,
  runtimeId: string
): ConnectionSummary | undefined {
  if (active[runtimeId]) return activeSource(connections, active, runtimeId);
  const own = activeSource(connections, {}, runtimeId);
  return own?.state === 'connected' ? own : undefined;
}

/** The sources an agent offers, one per way it declares, in its order: each way's connection here. */
export function sourceOptions(connections: readonly ConnectionSummary[], agent: DeclaredAgent): ConnectionSummary[] {
  return agent.ways.flatMap((way) => connections.filter((connection) => connection.runtimeId === agent.id && connection.kind === way.kind).slice(0, 1));
}


/** A source's steps, each with its own words on its button. */
export type ConnectionAction = 'DOWNLOAD' | 'SIGN_IN' | 'USE_CODE' | 'CANCEL' | 'SIGN_OUT' | 'SIGN_OUT_AGAIN' | 'REMOVE_KEY';

export function actionLabel(action: ConnectionAction, agent: DeclaredAgent): string {
  switch (action) {
    case 'DOWNLOAD': return `Download ${agent.displayName}`;
    case 'SIGN_IN': return `Sign in with ${agent.billing?.plan ?? agent.displayName}`;
    case 'USE_CODE': return 'Use a code instead';
    case 'CANCEL': return 'Cancel';
    case 'SIGN_OUT': return 'Sign out';
    case 'SIGN_OUT_AGAIN': return 'Sign out again';
    case 'REMOVE_KEY': return 'Remove key';
  }
}

/** The chosen source's area: its one line, its step, and what the person can do there. */
export interface SourceView {
  /** One line: the account and plan as facts, or one sentence that says what to do. */
  line: string[];
  tone?: 'waiting' | 'blocked';
  /** What the person runs in a terminal, after the line. */
  command?: string;
  /** The sign-in's step while it signs in: a code to show, or a field for one. */
  step?: ConnectionSignInStep;
  /** How far its agent's download is, while it runs. */
  percent?: number;
  /** The one primary step. */
  primary?: ConnectionAction;
  /** Quiet steps beside it. */
  secondary: ConnectionAction[];
  /** A field for a key and Save, as a key not yet kept or refused asks. */
  keyField: boolean;
  /** Forget, in the quiet overflow, where the core offers it. */
  forget: boolean;
}

/** Host and path of an address, as a person types it: "auth.openai.com/codex/device". */
export function addressWords(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/u, '')}`;
  } catch {
    return url;
  }
}

/** The plain words for why a source cannot run, each saying what the person can do. */
export function connectionErrorWords(code: ConnectionErrorCode, connection: NamedConnection, agent: DeclaredAgent): string {
  const plan = `${agent.billing?.plan ?? agent.displayName} plan`;
  switch (code) {
    case 'SIGN_IN_FAILED': return 'Sign-in didn\'t finish. Try again.';
    case 'KEY_REFUSED': return `${agent.billing?.provider ?? agent.displayName} refused this key. Enter a new one.`;
    case 'KEYCHAIN_UNAVAILABLE': return `This computer can't keep keys safely. Use your ${plan} instead.`;
    case 'RUNTIME_TOO_NEW': return unsupportedAgentWords(agent.displayName, 'newer');
    case 'RUNTIME_TOO_OLD': return unsupportedAgentWords(agent.displayName, 'older');
    case 'RUNTIME_UNAVAILABLE':
      return connection.kind === 'system' ? `Couldn't start your ${agent.displayName}. Choose another option.`
        : `Couldn't start ${agent.displayName}. Choose another option or reinstall Task Monki.`;
  }
}

/**
 * The sign-ins a plan offers, its Sign in first: those its way declares where it is. This
 * computer's agents declare theirs; a runner declares the ones a person finishes from their own
 * screen there (a device code alone where its plan offers one).
 */
export function signInMethods(connection: Pick<ConnectionSummary, 'kind'>, agent: DeclaredAgent): ConnectionSignInMethod[] {
  return agent.ways.find((way) => way.kind === connection.kind)?.signIn ?? ['BROWSER'];
}

/**
 * The line for a sign-in in progress: the step the runtime asks of the person now, and a device
 * code's end. `opensPage`: its place opened the sign-in page itself (This computer's main);
 * elsewhere the person opens it.
 */
function signInLine(step: ConnectionSignInStep | undefined, opensPage: boolean): string[] {
  if (!step) return ['Signing in…'];
  if (step.kind === 'BROWSER') return [opensPage ? 'Finish the sign-in in your browser.' : 'Open the sign-in page.'];
  if (step.kind === 'DEVICE_CODE') {
    const ends = clockOrDay(step.expiresAt)?.text;
    return [`Enter this code at ${addressWords(step.url)}.`, ...(ends ? [`Expires ${ends}`] : [])];
  }
  return [step.rejected ? 'That code didn\'t work. Paste it again.' : 'Paste the code from the sign-in page.'];
}

function accountLine(connection: Pick<ConnectionSummary, 'account'>): string[] {
  return [connection.account?.label, connection.account?.plan].filter((fact): fact is string => Boolean(fact));
}

/**
 * The chosen source's area (in plain words): not connected, one step to connect;
 * signing in, the step the runtime asks for; connected, one status line and Sign out or Remove
 * key; failed, what to do. The person's own login is theirs: Task Monki never signs it in or out.
 * Where a sign-in starts, This computer's main opens its page itself; on a runner, the person opens
 * the page's link.
 */
export function sourceView(connection: ConnectionSummary, agent: DeclaredAgent, download?: ProgramDownload): SourceView {
  const key = wayOf(agent, connection) === 'KEY';
  const none: SourceView = { line: [], secondary: [], keyField: false, forget: false };
  // Forget removes what a connection keeps (its home, its key), where the core says there is any.
  const forget = connection.kind !== 'system' && connection.forgettable
    && connection.state !== 'connected' && connection.state !== 'connecting' && connection.state !== 'revoked';
  // A plan offers a device code beside the browser where its place offers both.
  const methods = signInMethods(connection, agent);
  const codeInstead = methods[0] !== 'DEVICE_CODE' && methods.includes('DEVICE_CODE');
  if (download) {
    const words = downloadWords(agent.displayName, download);
    if (download.percent !== undefined) return { ...none, line: [words], percent: download.percent, secondary: ['CANCEL'] };
    const asked: SourceView = {
      ...none, forget,
      line: [download.error === 'FAILED' ? `${words} Check your network, or choose an executable under Options.` : words],
      ...(download.error ? { tone: 'blocked' as const } : {})
    };
    // A sign-in, or a key not kept yet, downloads the agent first; anything else asks for the download itself.
    if (key && connection.state === 'disconnected') return { ...asked, keyField: true };
    return !key && connection.kind !== 'system' && connection.state !== 'connected'
      ? { ...asked, primary: 'SIGN_IN', secondary: codeInstead ? ['USE_CODE'] : [] } : { ...asked, primary: 'DOWNLOAD' };
  }
  if (isTeamSource(connection)) {
    // The team's account is its runner's operator's to sign in, and its key its admins':
    // a member reads whether it runs, and whom to ask, in the runner's words where it gives them.
    return connection.state === 'connected' ? { ...none, line: accountLine(connection) }
      : { ...none, line: [connection.error?.message || RUNNER_CONNECTION_WORDS.teamAccountDown], tone: 'blocked' };
  }
  if (connection.kind === 'system') {
    if (connection.state === 'connected') return { ...none, line: accountLine(connection) };
    if (connection.state === 'error' && connection.error) return { ...none, line: [connectionErrorWords(connection.error.code, connection, agent)], tone: 'blocked' };
    const command = connection.own?.signInCommand;
    if (command) return { ...none, line: ['Sign in with this command, then check again:'], command, tone: 'waiting' };
    // Its own sign-in may be one that this version of it does not read, so the plan's sign-in here comes first.
    const plan = agent.ways.some((way) => way.way === 'PLAN') ? `Choose ${agent.billing?.plan ?? agent.displayName} plan to sign in here.` : 'Sign in to it, then check again.';
    return { ...none, line: [`Your ${agent.displayName} is signed out. ${plan}`], tone: 'waiting' };
  }
  switch (connection.state) {
    case 'disconnected':
      return key ? { ...none, keyField: true, forget } : { ...none, primary: 'SIGN_IN', secondary: codeInstead ? ['USE_CODE'] : [], forget };
    case 'connecting': {
      const step = connection.signIn?.step;
      return {
        ...none, line: signInLine(step, connection.place.kind !== 'RUNNER'), ...(step?.kind === 'PASTE_CODE' && step.rejected ? { tone: 'blocked' as const } : {}),
        ...(step ? { step } : {}),
        secondary: codeInstead && step?.kind === 'BROWSER' ? ['CANCEL', 'USE_CODE'] : ['CANCEL']
      };
    }
    case 'connected':
      return key
        ? { ...none, line: [`Key ending in ${connection.keyLastFour ?? ''}`.trim()], secondary: ['REMOVE_KEY'] }
        : { ...none, line: accountLine(connection), secondary: ['SIGN_OUT'] };
    case 'expired':
      return key
        ? { ...none, line: [connectionErrorWords('KEY_REFUSED', connection, agent)], tone: 'blocked', keyField: true, forget }
        : { ...none, line: ['Your sign-in expired. Sign in again.'], tone: 'waiting', primary: 'SIGN_IN', forget };
    case 'error': {
      const code = connection.error?.code ?? 'SIGN_IN_FAILED';
      const line = [connectionErrorWords(code, connection, agent)];
      if (code === 'KEY_REFUSED') return { ...none, line, tone: 'blocked', keyField: true, forget };
      if (code === 'SIGN_IN_FAILED' && !key) return { ...none, line, tone: 'blocked', primary: 'SIGN_IN', forget };
      return { ...none, line, tone: 'blocked', forget };
    }
    case 'revoked':
      // Signed out while its turns stop; a sign-out that failed on the way is taken again.
      return connection.error
        ? { ...none, line: ['Sign-out didn\'t finish.'], tone: 'blocked', secondary: [key ? 'REMOVE_KEY' : 'SIGN_OUT_AGAIN'] }
        : { ...none, line: ['Signing out…'] };
  }
}

/**
 * Why a source that is not connected cannot run yet, as a held step's reason says it: the missing
 * step in a few words ("ChatGPT plan not signed in"), or what went wrong in the page's own words.
 */
export function notReadyWords(connection: ConnectionSummary, agent: DeclaredAgent): string {
  if (connection.kind === 'system') return sourceView(connection, agent).line.join(' ') || `${sourceName(connection, agent)} not available`;
  const name = connectionLabel(connection, agent);
  const key = wayOf(agent, connection) === 'KEY';
  switch (connection.state) {
    case 'disconnected': return key ? `No ${name}` : `${name} not signed in`;
    case 'connecting': return 'Signing in…';
    case 'revoked': return connection.error ? 'Sign-out didn\'t finish.' : 'Signing out…';
    case 'expired': return key ? connectionErrorWords('KEY_REFUSED', connection, agent) : `${name} sign-in expired`;
    case 'error': return connectionErrorWords(connection.error?.code ?? 'SIGN_IN_FAILED', connection, agent);
    case 'connected': return '';
  }
}

/** What Sign out's confirmation says: the turns it stops. None stops nothing, so it asks nothing. */
export function disconnectWarning(runningTurns: number): string | undefined {
  if (runningTurns <= 0) return undefined;
  return runningTurns === 1 ? 'It stops 1 running turn.' : `It stops ${runningTurns} running turns.`;
}

/**
 * The connection a model belongs to: a connection catalog's entry
 * names it (`ConnectionModel`); a runtime catalog's names none, and is its system connection's.
 */
export function modelConnectionId(model: AgentModel): string {
  const named = 'connectionId' in model && typeof model.connectionId === 'string' ? model.connectionId : undefined;
  return named ?? systemConnectionId(model.runtimeId);
}

/**
 * The models a picker offers by source: the runtimes' own, which are their system logins', and
 * each of the person's connections' from its catalog, kept from its last start.
 */
export function withConnectionModels(models: readonly AgentModel[], catalogs: readonly ConnectionCatalog[] | undefined): AgentModel[] {
  // A system login's models are its runtime's own, unless the runtime brings none: a runner
  // that takes people's own accounts sends none, and its team's catalog lists them.
  const listed = new Set(models.map((model) => model.runtimeId));
  return [...models, ...(catalogs ?? [])
    .filter((catalog) => !isSystemConnectionId(catalog.connectionId) || !listed.has(catalog.runtimeId))
    .flatMap((catalog) => catalog.models)];
}

/** A connection's own readiness, as its catalog says it: whether a turn on it can start, and why not. */
export interface ConnectionReadiness {
  startable: boolean;
  unavailableReason?: string;
}

/**
 * Whether a turn on `connection` can start: its catalog's `startable` and `unavailableReason`, from
 * its own state and process (a system login's from its runtime's readiness); its state until read.
 */
export function connectionReadiness(
  connection: ConnectionSummary,
  catalog: ConnectionCatalog | undefined,
  runtime: AgentRuntimeState
): ConnectionReadiness {
  // A person's source not connected says so from its own state; a connected one that cannot run
  // (its runtime turned off, say) keeps the catalog's reason.
  const fallback = connection.state === 'connected' ? undefined : notReadyWords(connection, runtime.preflight.runtime);
  if (catalog) {
    return catalog.startable ? { startable: true } : { startable: false, unavailableReason: fallback ?? catalog.unavailableReason ?? 'Not available' };
  }
  // Before its catalog is read: its state, and a system login's runtime's own readiness.
  if (connection.kind === 'system' && !runtime.preflight.readiness.canStart) {
    return { startable: false, unavailableReason: runtime.preflight.readiness.detail };
  }
  return fallback ? { startable: false, unavailableReason: fallback } : { startable: true };
}

/**
 * The runtime as a turn on `connection` meets it: its capabilities, with the connection's
 * own readiness and models in place of the runtime's, which are its system login's. A person's
 * connection never loads models through the runtime's own login.
 */
export function connectionRuntimeState(
  runtime: AgentRuntimeState,
  connection: ConnectionSummary | undefined,
  catalog: ConnectionCatalog | undefined
): AgentRuntimeState {
  if (!connection) return runtime;
  // A system login is its runtime's own, except while a connected one waits for its agent's download: a turn on it starts, and waits too.
  if (connection.kind === 'system' && !(catalog?.startable && runtime.preflight.readiness.nextAction?.kind === 'DOWNLOAD')) return runtime;
  const readiness = connectionReadiness(connection, catalog, runtime);
  const checks = { ...runtime.preflight.readiness.checks, modelCatalog: catalog?.error ? 'FAILED' as const : 'AVAILABLE' as const,
    authentication: readiness.startable ? 'AUTHENTICATED' as const : 'REQUIRED' as const };
  return {
    ...runtime,
    models: catalog?.models ?? [],
    preflight: {
      ...runtime.preflight,
      readiness: readiness.startable
        ? { status: 'READY', canStart: true, summary: 'Ready', detail: `${connectionLabel(connection, runtime.preflight.runtime)} is ready.`, checks, diagnostics: [] }
        : { status: 'AUTHENTICATION_REQUIRED', canStart: false, summary: 'Not available', detail: readiness.unavailableReason ?? 'Not available', checks, diagnostics: [] }
    }
  };
}

/**
 * The runtimes as work on `connection` meets them: its runtime with the connection's own
 * readiness, every other as it is. None leaves them all as they are.
 */
export function runtimesOnConnection(
  runtimes: readonly AgentRuntimeState[],
  connection: ConnectionSummary | undefined,
  catalogs: readonly ConnectionCatalog[] | undefined
): AgentRuntimeState[] {
  if (!connection) return [...runtimes];
  const catalog = catalogs?.find((candidate) => candidate.connectionId === connection.id);
  return runtimes.map((runtime) => runtime.preflight.runtime.id === connection.runtimeId ? connectionRuntimeState(runtime, connection, catalog) : runtime);
}

/** The runtimes as work that names no connection meets them: each on its active source. */
export function runtimesOnActiveSources(
  runtimes: readonly AgentRuntimeState[],
  connections: readonly ConnectionSummary[] | undefined,
  active: ActiveConnections,
  catalogs: readonly ConnectionCatalog[] | undefined
): AgentRuntimeState[] {
  return runtimes.map((runtime) => {
    const source = activeSource(connections, active, runtime.preflight.runtime.id);
    return source ? connectionRuntimeState(runtime, source, catalogs?.find((catalog) => catalog.connectionId === source.id)) : runtime;
  });
}

/** A host's catalog as work that names no connection meets it: Discourse's agents, on their active sources. */
export function catalogOnActiveSources<T extends { runtimeCatalog: AgentRuntimeCatalog }>(
  catalog: T,
  connections: readonly ConnectionSummary[] | undefined,
  active: ActiveConnections,
  catalogs: readonly ConnectionCatalog[] | undefined
): T {
  if (!connections) return catalog;
  return { ...catalog, runtimeCatalog: { ...catalog.runtimeCatalog, runtimes: runtimesOnActiveSources(catalog.runtimeCatalog.runtimes, connections, active, catalogs) } };
}

/**
 * Where prompt refinement runs: on its runtime's active source, and whether it can, by that
 * source's readiness. Its agent off holds it with that reason.
 */
export function promptRefinementSelection(
  runtimes: readonly AgentRuntimeState[],
  settings: Pick<TaskManagerAppSettings, 'promptRefinementRuntimeId' | 'defaultRuntimeId' | 'disabledRuntimeIds'>,
  connections: readonly ConnectionSummary[] | undefined,
  active: ActiveConnections,
  catalogs: readonly ConnectionCatalog[] | undefined
): ConfiguredRuntimeExecutionSelection {
  const runtimeId = settings.promptRefinementRuntimeId ?? settings.defaultRuntimeId;
  const off = agentOffReason(settings, runtimes, runtimeId);
  if (off) return { unavailableReason: off };
  return selectConfiguredRuntimeForOperation(runtimesOnActiveSources(runtimes, connections, active, catalogs), runtimeId, 'PROMPT_REFINEMENT');
}

/** The runtimes whose models the picker groups by source: those This computer lists connections for. */
export function connectionRuntimeIds(connections: readonly Pick<ConnectionSummary, 'runtimeId'>[] | undefined): Set<string> {
  return new Set((connections ?? []).map((connection) => connection.runtimeId));
}

/**
 * Nothing runs on This computer: no agent's active source can start a turn, and no other
 * agent can start. A system login counts only where its runtime, which the host checked as it
 * started, can start. Unknown while the connections are not read.
 */
export function nothingToRun(
  connections: readonly ConnectionSummary[] | undefined,
  runtimes: readonly AgentRuntimeState[],
  catalogs?: readonly ConnectionCatalog[],
  active: ActiveConnections = {}
): boolean {
  if (!connections) return false;
  const runs = runtimes.some((runtime) => {
    const source = activeSource(connections, active, runtime.preflight.runtime.id);
    return source ? connectionReadiness(source, catalogs?.find((catalog) => catalog.connectionId === source.id), runtime).startable
      : runtime.preflight.readiness.canStart && !connectionRuntimeIds(connections).has(runtime.preflight.runtime.id);
  });
  return !runs;
}

/** What a run was billed to, as recorded when it started; undefined where the run records none. */
export function runBilling(run: Pick<RunRecord, 'billing'>): ConnectionBilling | undefined {
  return run.billing;
}

/**
 * Whom a runner's turn billed, as recorded when it started, in its source's few words. A
 * runner's system login is the team's account. A kind no agent here declares says
 * nothing. This computer's turns are all its owner's, so they never say it.
 */
export function billedTo(billing: ConnectionBilling, agents: readonly DeclaredAgent[]): string | undefined {
  if (billing.kind === 'system') return TEAM_SOURCE_NAME;
  const agent = agents.find((candidate) => candidate.ways.some((way) => way.kind === billing.kind));
  return agent ? sourceBilling({ kind: billing.kind, runtimeId: agent.id }, agent, billing.plan) : undefined;
}

/** Whether two turns billed the same account: a conversation names it again only when it changes. */
export function sameBilling(billing: ConnectionBilling, before: ConnectionBilling | undefined): boolean {
  return before !== undefined && before.connectionId === billing.connectionId && before.kind === billing.kind && before.plan === billing.plan;
}
