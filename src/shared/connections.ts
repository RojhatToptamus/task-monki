import type { SealedValue } from './seal';

/**
 * Connections: a person's AI account or key, in one place, that an agent runtime runs
 * sessions on. Stored records hold no secret and no account: the account is read from the runtime.
 */

/**
 * A connection's stored kind: one its runtime declares among its ways, such as
 * `chatgpt-plan`; `system` is a runtime's own login, read only.
 */
export type ConnectionKind = string;
export const CONNECTION_KIND = /^[a-z][a-z0-9-]{0,63}$/u;

/**
 * Whose a connection or an active source is: This computer's owner, a person
 * on a runner, or the team. Every lookup is by owner.
 */
export type ConnectionOwner = { kind: 'HOST_OWNER' } | { kind: 'PERSON'; personId: string } | { kind: 'TEAM' };

/** Where a connection's turns run: This computer, or a runner of the person's team. */
/** `server`: the host's own computer is a person's server, by the name that the page gives it. The host itself does not know it. */
export type ConnectionPlace = { kind: 'THIS_COMPUTER'; server?: string } | { kind: 'RUNNER'; hostId: string };

/** One state machine for every connection. */
export const CONNECTION_STATES = ['disconnected', 'connecting', 'connected', 'expired', 'error', 'revoked'] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

/** The id of a runtime's system connection: the person's own login, never signed in or out by Task Monki. */
export function systemConnectionId(runtimeId: string): string {
  return `system:${runtimeId}`;
}

/** A session or setting that names no connection runs on its runtime's system connection. */
export function effectiveConnectionId(runtimeId: string, connectionId: string | undefined): string {
  return connectionId ?? systemConnectionId(runtimeId);
}

/** What a sign-in in progress asks of the person, in the order the runtime gives it. */
export type ConnectionSignInStep =
  /** Finish the sign-in in the browser, which main opened at `url`. */
  | { kind: 'BROWSER'; url: string }
  /** Enter `code` at `url` before `expiresAt`. */
  | { kind: 'DEVICE_CODE'; url: string; code: string; expiresAt: string }
  /** Paste the code the sign-in page at `url` shows. `rejected`: the last pasted code did not work. */
  | { kind: 'PASTE_CODE'; url: string; rejected?: boolean };

/** The port that a ChatGPT plan's sign-in returns to, on the computer that runs it. Its provider accepts no other. */
const CHATGPT_PORT = 1455;

/** The port that a sign-in's page returns to on the computer that runs the sign-in, where it needs one. */
export function signInPort(page: string): number | undefined {
  if (!URL.canParse(page)) return undefined;
  const { origin, searchParams } = new URL(page);
  const back = searchParams.get('redirect_uri') ?? '';
  return origin === 'https://auth.openai.com' && ['127.0.0.1', 'localhost'].some((host) => back.startsWith(`http://${host}:${CHATGPT_PORT}/`)) ? CHATGPT_PORT : undefined;
}

/** Fixed reasons a connection is in `error`, each with its words on the page. */
export const CONNECTION_ERROR_CODES = ['SIGN_IN_FAILED', 'RUNTIME_UNAVAILABLE', 'KEY_REFUSED', 'RUNTIME_TOO_NEW', 'RUNTIME_TOO_OLD', 'KEYCHAIN_UNAVAILABLE'] as const;
export type ConnectionErrorCode = (typeof CONNECTION_ERROR_CODES)[number];

/** The account a connection signs in as, as the runtime reports it. */
export interface ConnectionAccount {
  /** The email or account name, for display. */
  label: string;
  /** The plan, such as "Plus" or "Max", when the runtime says. */
  plan?: string;
}

/**
 * The person's own login on This computer, as its system connection last found it: whether
 * their own install was found, its version, whether a turn can run on it, and why not.
 */
export interface OwnLogin {
  found: boolean;
  version?: string;
  /** The oldest version that runs, where the one found is older. */
  oldest?: string;
  usable: boolean;
  reason?: 'SIGNED_OUT' | 'TOO_NEW' | 'TOO_OLD' | 'FAILED' | 'NOT_FOUND';
  /** What the person runs in a terminal to sign in, for an agent that signs in nowhere else. */
  signInCommand?: string;
}

/** What a runtime found of the person's own install: whether it was found, its version, and how to sign in to it. */
export type OwnInstall = Pick<OwnLogin, 'found' | 'version' | 'oldest' | 'signInCommand'>;

/** A connection as Settings › Agents and the picker show it. */
export interface ConnectionSummary {
  id: string;
  kind: ConnectionKind;
  runtimeId: string;
  place: ConnectionPlace;
  state: ConnectionState;
  account?: ConnectionAccount;
  /** A key connection's last four characters. */
  keyLastFour?: string;
  error?: { code: ConnectionErrorCode; message: string };
  /** Present while `connecting`. */
  signIn?: { id: string; step?: ConnectionSignInStep; startedAt: string };
  /** Turns running on the connection now, which Disconnect stops. */
  runningTurns: number;
  /** Turns on it whose recovery waits, present while any do: with running ones, they hold its agent on. */
  recoveringTurns?: number;
  /** Whether Forget is offered: no unarchived task has a session on it. */
  forgettable: boolean;
  /** A system connection on This computer: the person's own login, once a check has read it. */
  own?: OwnLogin;
  /** A system connection that nobody asked yet since the app started: whether the person is signed in there is not known. */
  unread?: true;
}

/** What a run was billed to, recorded when it started: its connection's kind and plan, never the account's name. */
export interface ConnectionBilling {
  connectionId: string;
  kind: ConnectionKind;
  /** The plan at the run's start, such as "Plus" or "Max", when the runtime said; "Billed to" shows it. */
  plan?: string;
  /** The account the run started with, opaque, as its session records it. */
  accountHash?: string;
}

/** Whether a connection is a runtime's own login, which Task Monki never signs in or out. */
export function isSystemConnectionId(connectionId: string): boolean {
  return connectionId.startsWith('system:');
}

/** The connection a setting or session names, as stored: none for its runtime's system connection. */
export function storedConnectionId(runtimeId: string, connectionId: string | undefined): string | undefined {
  return connectionId === undefined || connectionId === systemConnectionId(runtimeId) ? undefined : connectionId;
}

/** A sign-in's method: the browser, or a device code where the runtime offers one. */
export const CONNECTION_SIGN_IN_METHODS = ['BROWSER', 'DEVICE_CODE'] as const;
export type ConnectionSignInMethod = (typeof CONNECTION_SIGN_IN_METHODS)[number];

/** Settings › Agents: the list, checked against each runtime when the page opens (`check`). */
export interface ListConnectionsRequest {
  check?: boolean;
}

/** Starts a plan connection's sign-in, by its id or, on This computer, its kind. */
export type StartConnectionSignInRequest =
  | { connectionId: string; method: ConnectionSignInMethod }
  | { kind: ConnectionKind; method: ConnectionSignInMethod };

/** A code pasted from the sign-in page; it goes only to that sign-in's process. */
export interface SubmitConnectionCodeRequest {
  signInId: string;
  code: string;
}

export interface CancelConnectionSignInRequest {
  signInId: string;
}

/**
 * A plan's sign-in on a runner: its connection, one of the sender's own, and its way: the
 * browser's (a Claude plan) or a device code (a ChatGPT plan), as the runner's agents
 * declare their ways there.
 */
export interface StartRunnerSignInRequest {
  connectionId: string;
  method: ConnectionSignInMethod;
}

/**
 * A code pasted from a sign-in page, sealed in the client to the runner's seal key with
 * `purpose: 'connection-code'`, the connection's id and a challenge from `getSealChallenge`.
 * The runner opens it and writes it to that sign-in's process alone; nothing keeps it.
 */
export interface SubmitRunnerConnectionCodeRequest {
  connectionId: string;
  signInId: string;
  sealed: SealedValue;
}

export interface ConnectionIdRequest {
  connectionId: string;
}

/**
 * Each agent's active source, by runtime id: a connection Task Monki signs in, or
 * `system:<runtime>`, the person's own login. A turn that names no connection runs on it; an agent
 * with none set runs on its system connection. Switching applies from each task's next turn, in a
 * new session.
 */
export type ActiveConnections = Partial<Record<string, string>>;

/** Chooses an agent's active source; choosing one does not sign it in. */
export interface SetActiveConnectionRequest {
  runtimeId: string;
  connectionId: string;
}

/**
 * The payload of `connection.updated`: which connection changed; the page reads the list again. On
 * a runner it also names the connection's owner, so a person's own reaches them
 * alone, as a person event that carries the id and nothing else; a team's goes to no one.
 */
export interface ConnectionUpdatedPayload {
  connectionId: string;
  owner?: ConnectionOwner;
}

/**
 * A person's API key for one of their own connections on a runner, sealed in the client to
 * the runner's seal key with `purpose: 'connection-key'` and a challenge from `getSealChallenge`. Only
 * the runner opens it.
 */
export interface AddConnectionKeyRequest {
  connectionId: string;
  sealed: SealedValue;
}

/**
 * The admin switch "Members may use their own AI accounts" on a runner. Off, every person's
 * turn there runs on the team's source, never on their own key or plan.
 */
export interface MembersOwnAccounts {
  allowed: boolean;
}

/**
 * What the team's own sources paid for on a runner this month: each call on the team's key or the runner's account, by the person whose turn made it (`null`:
 * work of no one's, such as a Design's). The month is UTC, `YYYY-MM`.
 */
export interface TeamUsage {
  month: string;
  people: TeamUsageRow[];
}

export interface TeamUsageRow {
  personId: string | null;
  requests: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** What those calls cost at list prices, in millionths of a US dollar: an estimate. */
  costMicroUsd: number;
}

/**
 * The fixed words of a person's connections on a runner, in the contractions Settings ›
 * Agents uses: its runner rows, and the refusals a call to the runner answers by code
 * alone. The one list: the runner's refusals and the rows both read it. Each says a reason in a
 * few words; the place is the surface's to say.
 */
export const RUNNER_CONNECTION_WORDS = {
  /** The team pays: a runner's own account or the team's key, one name for both. */
  teamAccount: 'Team account',
  /** An online runner whose agents the hub has not heard yet (its facts): its group says so in place of rows. */
  agentsUnreported: 'This runner hasn\'t reported its agents yet',
  /** A runner that reported no agent. */
  noAgents: 'This runner runs no agents',
  /** An agent the runner offers on the team's account alone: no source of the person's own there. */
  teamAccountOnly: 'This runner runs it on the team\'s account only',
  /** `CONFLICT`, or `personalKeys: 'NO_KEY_STORE'`: the runner has no keystore password. */
  noKeyStore: 'This runner can\'t keep API keys',
  /** `CONFLICT`, or `personalKeys: 'NO_AGENT_USER'`: the runner takes no accounts of its people. */
  noAgentUser: 'This runner can\'t keep personal API keys',
  /** Beside the key field: the one security fact a person reads before typing a key there. */
  operatorCanRead: 'The runner\'s operator can read keys',
  /** Beside a plan's Sign in on a runner: the sign-in stays in the person's own folder there. */
  operatorCanUseSignIn: 'The runner\'s operator and your tasks\' code can use this sign-in',
  /** A sealed code refused again after one retry with a new challenge (`INVALID`). */
  codeNotSent: 'Code didn\'t reach the runner',
  /** The desktop's pin of the runner's host key no longer matches; sealing stops until the person trusts the new key. */
  identityChanged: 'Runner identity changed',
  trustNewIdentity: 'Trust new identity',
  /** The seal key is not signed by the runner's host key: nothing is sealed to it. */
  identityUnchecked: 'Runner identity can\'t be checked',
  /** WebCrypto without X25519 or Ed25519 (`sealingSupported`). */
  browserCannotSeal: 'This browser can\'t send keys safely',
  /** A seal refused again after one retry with a new challenge (`INVALID`). */
  keyNotSent: 'Key didn\'t reach the runner',
  /** `HOST_OFFLINE`. */
  runnerOffline: 'Runner offline',
  /** The team's account is not working on the runner: its runner's account or its key. */
  teamAccountDown: 'Team account not working',
  /** The admin switch's off: a turn on a person's own source refused. */
  ownAccountsOff: 'Own AI accounts are off on this runner',
  /** A turn on the runner's own account while the team keeps a key for that agent. */
  teamKeyPays: 'The team account changed. Send again',
  /** The admin switch. */
  membersOwnAccounts: 'Members may use their own AI accounts',
  /** The person's own connections there could not be read. */
  unread: 'Couldn\'t read',
  /** The team's runners could not be read. */
  runnersUnread: 'Couldn\'t read your team\'s runners',
  /** `BUSY` or `LIMIT_REACHED`: past the per-person rate. */
  busy: 'Runner busy',
  /** `TIMEOUT`, or the hub could not be reached: it may have been done, which a person event then says. */
  noAnswer: 'Runner didn\'t answer',
  /** Any other refusal of a step on the person's own connections there. */
  stepFailed: 'Didn\'t reach the runner'
} as const;


/** The most characters a pasted sign-in code may have. */
export const CONNECTION_CODE_MAX_LENGTH = 2048;
