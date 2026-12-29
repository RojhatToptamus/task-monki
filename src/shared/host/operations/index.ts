import { ATTACHMENTS_OPERATIONS } from './attachments';
import { BOTS_OPERATIONS } from './bots';
import { CHATS_OPERATIONS } from './chats';
import { CONNECTIONS_OPERATIONS } from './connections';
import { DEBUG_OPERATIONS } from './debug';
import { DELIVERY_OPERATIONS } from './delivery';
import { DESIGN_OPERATIONS } from './design';
import { PREVIEW_AGENT_OPERATIONS } from './previewAgent';
import { PREVIEWS_OPERATIONS } from './previews';
import { PROGRAMS_OPERATIONS } from './programs';
import { REMOTE_WORK_OPERATIONS } from './remoteWork';
import { REPOSITORIES_OPERATIONS } from './repositories';
import { REVIEW_OPERATIONS } from './review';
import { RUNS_OPERATIONS } from './runs';
import { SECRETS_OPERATIONS, type PREVIEW_SECRETS_METHODS } from './secrets';
import { SETTINGS_OPERATIONS } from './settings';
import { SHARED_TASK_OPERATIONS } from './sharedTasks';
import { SHELL_OPERATIONS } from './shell';
import type { OperationSpec } from './spec';
import { TASKS_OPERATIONS } from './tasks';
import { WORKTREES_OPERATIONS } from './worktrees';

/** Every operation a host serves, by name: one catalogue for every transport. */
export const HOST_OPERATIONS = {
  ...ATTACHMENTS_OPERATIONS,
  ...BOTS_OPERATIONS,
  ...CHATS_OPERATIONS,
  ...CONNECTIONS_OPERATIONS,
  ...DEBUG_OPERATIONS,
  ...DELIVERY_OPERATIONS,
  ...DESIGN_OPERATIONS,
  ...PREVIEW_AGENT_OPERATIONS,
  ...PREVIEWS_OPERATIONS,
  ...PROGRAMS_OPERATIONS,
  ...REMOTE_WORK_OPERATIONS,
  ...REPOSITORIES_OPERATIONS,
  ...REVIEW_OPERATIONS,
  ...RUNS_OPERATIONS,
  ...SECRETS_OPERATIONS,
  ...SETTINGS_OPERATIONS,
  ...SHARED_TASK_OPERATIONS,
  ...SHELL_OPERATIONS,
  ...TASKS_OPERATIONS,
  ...WORKTREES_OPERATIONS
} as const;

export type OperationName = keyof typeof HOST_OPERATIONS;
export type InputOf<K extends OperationName> = (typeof HOST_OPERATIONS)[K] extends OperationSpec<infer I, infer _O, infer _R> ? I : never;
export type OutputOf<K extends OperationName> = (typeof HOST_OPERATIONS)[K] extends OperationSpec<infer _I, infer O, infer _R> ? O : never;

/** The operations a hub may call: those with a remote class. */
export type RemoteOperationName = {
  [K in OperationName]: (typeof HOST_OPERATIONS)[K] extends OperationSpec<infer _I, infer _O, infer R> ? ([R] extends [never] ? never : K) : never;
}[OperationName];
/** What a person may send an operation through a hub. */
export type RemoteInputOf<K extends RemoteOperationName> = (typeof HOST_OPERATIONS)[K] extends OperationSpec<infer _I, infer _O, infer R> ? R : never;
/** What a command answers its sender through a hub: its `result`, or nothing. */
export type RemoteResultOf<K extends RemoteOperationName> = (typeof HOST_OPERATIONS)[K] extends OperationSpec<infer _I, infer _O, infer _R, infer A> ? A : void;

/** A host's operations as a client calls them. */
export type HostOperations = {
  [K in OperationName]: undefined extends InputOf<K>
    ? (input?: InputOf<K>) => Promise<OutputOf<K>>
    : (input: InputOf<K>) => Promise<OutputOf<K>>;
};

/** What the person can do with their bots. */
export type BotOperations = Pick<HostOperations, keyof typeof BOTS_OPERATIONS>;

/** The service's keystore facade, which each secrets operation calls by its method name. */
export type PreviewSecretsMethods = {
  -readonly [K in keyof typeof PREVIEW_SECRETS_METHODS as (typeof PREVIEW_SECRETS_METHODS)[K]]: HostOperations[K];
};

/** Operations a renderer may call: everything but main's own. */
export type RendererOperations = Omit<HostOperations, keyof typeof SHELL_OPERATIONS>;

/**
 * What only a team's runner serves: this computer's keys go through the
 * desktop's own bridge, and it has no team's accounts or requests.
 */
export const RUNNER_ONLY_OPERATIONS = [
  'setConversationSharing', 'acceptRequest', 'judgeRequest', 'deleteArchivedTask', 'getSealChallenge', 'addConnectionKey',
  'listTeamConnections', 'addTeamConnectionKey', 'removeTeamConnectionKey', 'setMembersOwnAccounts', 'readTeamUsage'
] as const satisfies readonly OperationName[];
export function isRunnerOnly(op: OperationName): boolean {
  return (RUNNER_ONLY_OPERATIONS as readonly string[]).includes(op);
}

export const OPERATION_NAMES = Object.keys(HOST_OPERATIONS) as OperationName[];
export function isOperationName(name: string): name is OperationName {
  return Object.hasOwn(HOST_OPERATIONS, name);
}

export function isRemoteOperation(name: unknown): name is RemoteOperationName {
  return typeof name === 'string' && isOperationName(name) && HOST_OPERATIONS[name].remote !== undefined;
}
/**
 * Connections on a runner: a person's own, each a `read` call on the host, which the runner
 * answers from the sender's own service; and the team's (`TeamConnectionOperation`), each an
 * `admin` one, which it answers from the team's.
 */
export type RunnerConnectionOperation = Extract<RemoteOperationName, keyof typeof CONNECTIONS_OPERATIONS>;
export type TeamConnectionOperation = Extract<RunnerConnectionOperation, 'listTeamConnections' | 'addTeamConnectionKey' | 'removeTeamConnectionKey' | 'setMembersOwnAccounts' | 'readTeamUsage'>;
/**
 * Whether a remote command acts on what its runner is doing now (`delivery: 'live'`): refused while
 * its runner is offline, and expired a minute after it was sent. `input` as it was sent.
 */
export function isLiveCommand(op: RemoteOperationName, input: unknown): boolean {
  return (HOST_OPERATIONS[op] as unknown as OperationSpec<unknown, unknown, unknown>).remote!.delivery?.(input) === 'live';
}
export { BOTS_OPERATIONS } from './bots';
export { SHELL_OPERATIONS } from './shell';
export { SHARED_TASK_OPERATIONS } from './sharedTasks';
export { PREVIEW_SECRETS_METHODS, SECRETS_OPERATIONS } from './secrets';
export { carriesCommandId, hostCallAccess, isHostCall, scopeOfInput, taskIdOf } from './spec';
export type { Access, OperationSpec } from './spec';
