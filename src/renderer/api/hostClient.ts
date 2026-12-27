import type { ClipboardAttachmentImage } from '../../shared/attachments';
import type { PreviewApproval } from '../../shared/collab/domain';
import type { AppUpdateEvent } from '../../shared/contracts';
import { LOCAL_HOST_ID } from '../../shared/host/desktopHost';
import {
  HOST_OPERATIONS,
  OPERATION_NAMES,
  isRunnerOnly,
  SHELL_OPERATIONS,
  type HostOperations,
  type OperationName,
  type RendererOperations
} from '../../shared/host/operations';
import type { RunnerPresence } from '../../shared/teamAdmin';
import type { HostTransport } from './hostTransports';

/** What the page gets from the machine it runs on, not from a host. */
export interface NativeActions {
  chooseRepositoryFolder(): Promise<string | undefined>;
  readClipboardImage(): Promise<ClipboardAttachmentImage | undefined>;
}

/**
 * What a host is, from which the page decides what it offers with the person's rights and
 * the task's state: never from which client shows it.
 */
export interface HostFacts {
  /**
   * `local`: This computer, the person's own host, which serves them every operation below `shell`.
   * `runner`: a team's runner, which serves what its hub relays for them.
   */
  kind: 'local' | 'runner';
  /** This computer's is `local`; a runner's, the one its hub knows it by. */
  hostId: string;
  name: string;
  /** A person's own server: theirs as this computer is, but its files, programs and screen are not here. */
  server?: true;
  /**
   * Where the host stands: a runner as its hub last heard it. This computer is online here: its
   * engine's own screen says when it is not.
   */
  presence: RunnerPresence;
  /**
   * Who approves each run of a task's preview there: nobody, since its driver starts none;
   * the host's operator, in advance; or the driver, as This computer's owner does for every task.
   * Absent while it is not known: a runner the hub has not heard from since it started.
   */
  previewApproval?: PreviewApproval;
}

export const LOCAL_FACTS: HostFacts = {
  kind: 'local', hostId: LOCAL_HOST_ID, name: 'This computer', presence: { state: 'ONLINE', lastSeenAt: null }, previewApproval: 'DRIVER'
};

/** A host in a sentence: "this computer", or the name of a server or a runner. */
export function hostWords(facts: Pick<HostFacts, 'kind' | 'name' | 'server'>): string {
  return facts.kind === 'local' && !facts.server ? 'this computer' : facts.name;
}

/** The key under which the page keeps a value of one computer: a server's are apart from this computer's. */
export function keptBy(key: string, facts: Pick<HostFacts, 'name' | 'server'>): string {
  return facts.server ? `${key}@${facts.name}` : key;
}

/**
 * Whether the host serves `op` to this page: This computer every renderer operation but a runner's own
 * composites; a runner what its hub relays a person.
 */
export function serves(facts: Pick<HostFacts, 'kind'>, op: OperationName): boolean {
  if (facts.kind === 'local') return !isRunnerOnly(op) && !Object.hasOwn(SHELL_OPERATIONS, op);
  const remote = HOST_OPERATIONS[op].remote;
  return Boolean(remote && !remote.hubComposed);
}

/** One host as the page reaches it: what it is, its operations, its events and the machine's own actions. */
/**
 * How a client makes one call. `signal`: the client stopped waiting, as a page that opened another
 * task does; through a hub, a read then gives its place back. This computer has no places and
 * lets it be.
 */
export interface CallOptions {
  signal?: AbortSignal;
}

/** The operations a renderer calls, each with how this client makes the call. */
export type ClientOperations = {
  [K in keyof RendererOperations]: (
    ...args: [...Parameters<HostOperations[K]>, call?: CallOptions]
  ) => ReturnType<HostOperations[K]>;
};

export interface HostClient {
  readonly facts: HostFacts;
  readonly ops: ClientOperations;
  readonly native: NativeActions;
  onEvent(listener: (event: AppUpdateEvent) => void): () => void;
  /**
   * Follows one task's events while its page shows: a runner's through its hub, from the last one
   * seen. This computer sends the page every event.
   */
  watch(taskId: string): () => void;
  /** A server's: the person says yes to its use of a repository on GitHub. */
  readonly allowGitHub?: (repository: string) => Promise<void>;
  /** The preview keystore is This computer's alone; the development host does not serve it. */
  readonly previewSecrets: boolean;
}

/** This computer, a server, or the development host: every operation a renderer may call, each one call on `transport` by its name, as plain closures. */
export function createHostClient(transport: HostTransport, native: NativeActions, options: { previewSecrets: boolean; server?: string | undefined; allowGitHub?: ((repository: string) => Promise<void>) | undefined }): HostClient {
  const ops = Object.fromEntries(
    OPERATION_NAMES.filter((op) => !Object.hasOwn(SHELL_OPERATIONS, op)).map((op) => [op, (input?: unknown, call?: CallOptions) => transport.call(op, input, call)])
  ) as unknown as ClientOperations;
  return {
    facts: options.server ? { ...LOCAL_FACTS, name: options.server, server: true } : LOCAL_FACTS,
    ops,
    native,
    onEvent: (listener) => transport.onEvent(listener),
    watch: () => () => undefined,
    ...(options.allowGitHub ? { allowGitHub: options.allowGitHub } : {}),
    previewSecrets: options.previewSecrets
  };
}
