import { command, none, object, optionalObject, query, type HostCall } from './spec';
import type { ConnectionCatalog } from '../../connectionCatalog';
import {
  CONNECTION_CODE_MAX_LENGTH,
  type AddConnectionKeyRequest,
  type CancelConnectionSignInRequest,
  type ConnectionIdRequest,
  type ActiveConnections,
  type ConnectionSummary,
  type SetActiveConnectionRequest,
  type ListConnectionsRequest,
  type MembersOwnAccounts,
  type TeamUsage,
  type StartConnectionSignInRequest,
  type StartRunnerSignInRequest,
  type SubmitConnectionCodeRequest,
  type SubmitRunnerConnectionCodeRequest
} from '../../connections';
import type { SealChallenge } from '../../seal';
import {
  activeConnectionsResult,
  connectionCatalogResult,
  connectionSummariesResult,
  connectionSummaryResult,
  membersOwnAccountsResult,
  teamUsageResult,
  sealChallengeResult
} from './connectionInputs';

/** A request that names a connection or a sign-in, and a choice: ids and words, never a key. */
const SMALL_INPUT_BYTES = 1024;

/**
 * A person's own connections on a runner, as host calls of the `read` class: any member of
 * the runner's team, whatever they read or drive. The runner answers for the sender alone.
 */
const PERSON_CALL: HostCall = { access: 'read' };

/**
 * The team's connections on a runner, as host calls of the `admin` class: an owner or admin
 * of the runner's team.
 */
const TEAM_CALL: HostCall = { access: 'admin' };

/**
 * Connections: a person's AI accounts and keys. On This computer, its owner's, where a
 * key never is an operation's input: the person pastes it into the desktop's own bridge, and main
 * keeps it. On a runner, a person's own, through the hub as `read` host calls; a key reaches the
 * runner only sealed (`addConnectionKey`). A plan's sign-in runs on the runner; its
 * pasted code reaches the runner only sealed (`submitConnectionCode`).
 */
export const CONNECTIONS_OPERATIONS = {
  /** `check`: as Settings › Agents opens, each connection's runtime reads its account; nothing else does. */
  listConnections: query<ListConnectionsRequest | undefined, ConnectionSummary[], ListConnectionsRequest | undefined, ConnectionSummary[]>({
    parse: optionalObject('the request'), maxInputBytes: SMALL_INPUT_BYTES,
    remote: { access: 'read', onHost: PERSON_CALL, result: connectionSummariesResult }
  }),
  /** Starts a plan's sign-in. */
  startConnectionSignIn: command<StartConnectionSignInRequest, ConnectionSummary, StartRunnerSignInRequest, ConnectionSummary>({
    parse: object('the request'), maxInputBytes: SMALL_INPUT_BYTES,
    remote: { access: 'read', delivery: 'live', onHost: PERSON_CALL, result: connectionSummaryResult }
  }),
  /** The code goes only to the sign-in's process, and is never kept; to a runner, only sealed. */
  submitConnectionCode: command<SubmitConnectionCodeRequest, ConnectionSummary, SubmitRunnerConnectionCodeRequest, ConnectionSummary>({
    parse: object('the request'), maxInputBytes: CONNECTION_CODE_MAX_LENGTH * 4 + SMALL_INPUT_BYTES,
    remote: { access: 'read', delivery: 'live', onHost: PERSON_CALL, result: connectionSummaryResult }
  }),
  cancelConnectionSignIn: command<CancelConnectionSignInRequest, ConnectionSummary, CancelConnectionSignInRequest, ConnectionSummary>({
    parse: object('the request'), maxInputBytes: SMALL_INPUT_BYTES,
    remote: { access: 'read', delivery: 'live', onHost: PERSON_CALL, result: connectionSummaryResult }
  }),
  /** Sign out, or Remove key. */
  disconnectConnection: command<ConnectionIdRequest, ConnectionSummary, ConnectionIdRequest, ConnectionSummary>({
    parse: object('the request'), maxInputBytes: SMALL_INPUT_BYTES,
    remote: { access: 'read', delivery: 'live', onHost: PERSON_CALL, result: connectionSummaryResult }
  }),
  forgetConnection: command<ConnectionIdRequest, ConnectionSummary, ConnectionIdRequest, ConnectionSummary>({
    parse: object('the request'), maxInputBytes: SMALL_INPUT_BYTES,
    remote: { access: 'read', delivery: 'live', onHost: PERSON_CALL, result: connectionSummaryResult }
  }),
  /** Each agent's active source, which a turn that names no connection runs on. */
  getActiveConnections: query<void, ActiveConnections, Record<string, never>, ActiveConnections>({
    parse: none,
    remote: { access: 'read', onHost: PERSON_CALL, result: activeConnectionsResult }
  }),
  /**
   * Chooses an agent's active source; it does not sign in. A connection of another agent is
   * refused. On a runner: one of the person's own connections, or `system:<runtime>` for the team's.
   */
  setActiveConnection: command<SetActiveConnectionRequest, ActiveConnections, SetActiveConnectionRequest, ActiveConnections>({
    parse: object('the request'), maxInputBytes: SMALL_INPUT_BYTES,
    remote: { access: 'read', delivery: 'live', onHost: PERSON_CALL, result: activeConnectionsResult }
  }),
  /** On a runner, the person's own catalog and the team's source's, limited to the models its operator allows. */
  getConnectionCatalog: query<void, ConnectionCatalog[], Record<string, never>, ConnectionCatalog[]>({
    parse: none,
    remote: { access: 'read', onHost: PERSON_CALL, result: connectionCatalogResult }
  }),
  /**
   * A challenge the runner issues to the sender, which one seal answers once within five minutes.
   * This computer seals nothing and refuses it.
   */
  getSealChallenge: query<void, SealChallenge, Record<string, never>, SealChallenge>({
    parse: none,
    remote: { access: 'read', onHost: PERSON_CALL, result: sealChallengeResult }
  }),
  /**
   * A person's API key for one of their own connections on a runner, sealed to the runner.
   * A key its provider refuses turns the connection to `error`. This computer refuses the call: its
   * keys go through the desktop's own bridge.
   */
  addConnectionKey: command<AddConnectionKeyRequest, ConnectionSummary, AddConnectionKeyRequest, ConnectionSummary>({
    parse: object('the request'), maxInputBytes: SMALL_INPUT_BYTES,
    remote: { access: 'read', delivery: 'live', onHost: PERSON_CALL, result: connectionSummaryResult }
  }),
  /** The team's own key connections on a runner, one of each key kind its agents declare, and its system sources. */
  listTeamConnections: query<void, ConnectionSummary[], Record<string, never>, ConnectionSummary[]>({
    parse: none,
    remote: { access: 'admin', onHost: TEAM_CALL, result: connectionSummariesResult }
  }),
  /**
   * The team's API key on a runner, sealed by an admin as a person seals their own.
   * Once kept, it is the team's source there.
   */
  addTeamConnectionKey: command<AddConnectionKeyRequest, ConnectionSummary, AddConnectionKeyRequest, ConnectionSummary>({
    parse: object('the request'), maxInputBytes: SMALL_INPUT_BYTES,
    remote: { access: 'admin', delivery: 'live', onHost: TEAM_CALL, result: connectionSummaryResult }
  }),
  /** Remove key, for the team's: the team's source is the runner's own account again. */
  removeTeamConnectionKey: command<ConnectionIdRequest, ConnectionSummary, ConnectionIdRequest, ConnectionSummary>({
    parse: object('the request'), maxInputBytes: SMALL_INPUT_BYTES,
    remote: { access: 'admin', delivery: 'live', onHost: TEAM_CALL, result: connectionSummaryResult }
  }),
  /** "Members may use their own AI accounts"; the runner's facts carry it to every member. */
  setMembersOwnAccounts: command<MembersOwnAccounts, MembersOwnAccounts, MembersOwnAccounts, MembersOwnAccounts>({
    parse: object('the request'), maxInputBytes: SMALL_INPUT_BYTES,
    remote: { access: 'admin', delivery: 'live', onHost: TEAM_CALL, result: membersOwnAccountsResult }
  }),
  /** What the team's sources paid for on a runner this month, by person. */
  readTeamUsage: query<void, TeamUsage, Record<string, never>, TeamUsage>({
    parse: none,
    remote: { access: 'admin', onHost: TEAM_CALL, result: teamUsageResult }
  })
} as const;
