import type { PreviewApproval, RequestMode, RequestStatus, RequestVerdict, TaskAttention, TaskKind, TaskPreviewState } from '../../shared/collab/domain';
import type { PointedElement } from '../../shared/collab/previewMessages';
import type { CreateBoardRequest, WorkflowPhase } from '../../shared/contracts';
import { parseHubToClientFrame, type HubCallAnswer, type HubCallBody, type WatchRefusal } from '../../shared/host/clientLink';
import { CALL_BODY_TYPE, encodeCallBody } from '../../shared/host/callParts';
import { HOST_ERROR_CODES, type HostErrorShape } from '../../shared/host/errors';
import type { CommandOutcome, LiveTurnOutput, PersonEvent, TaskLease } from '../../shared/host/hubLink';
import type { RemoteOperationName } from '../../shared/host/operations';
import type { PersonAppearance, PersonPreferences, PersonViewAnswer } from '../../shared/personPreferences';
import type { GitHostRepositoryId } from '../../shared/gitHostRepository';
import { gitHostSlug } from '../../shared/gitHost';
import type { RemoteProvider } from '../../shared/remoteWork';
import type { RepositorySetup, RepositorySetupRecord } from '../../shared/repositorySetup';
import type {
  ConnectableInstallation,
  InvitationRequest,
  MemberChange,
  MyGitHost,
  PersonalInvitation,
  RunnerPresence,
  RunnerRegistration,
  SignedInDevice,
  TeamInvitationEntry,
  TeamMemberEntry,
  TeamRepositories,
  TeamView
} from '../../shared/teamAdmin';
import { HostRequestError } from './hostTransports';
import type { RunnerConnectionFactsWithKey } from './runnerConnections';

export interface TeamPerson {
  personId: string;
  displayName: string;
}

/** A shared task as the hub's directory holds it: no task content, only its place in the team. */
export interface TeamTask {
  taskId: string;
  /** A task, or a runner's Design, which the Designs page lists and the board does not. */
  kind: TaskKind;
  organizationId: string;
  title: string;
  workflowPhase: WorkflowPhase | null;
  createdBy: TeamPerson | null;
  driver: TeamPerson | null;
  leaseVersion: number;
  receivedSequence: number;
  /**
   * Requests that wait on this person: for the driver, those waiting for a decision; for
   * an author, their own that are ready to check.
   */
  requests: { waiting: number; toCheck: number };
  /** What the task's application preview is doing, as its runner last said. */
  preview: { state: TaskPreviewState };
  /** The agent waiting on its driver, as its runner last said. */
  attention: TaskAttention | null;
  /** An admin's deletion of the archived task, and when it is carried out. */
  deletion: { removesAt: string } | null;
  /** Its runner, and where it stands. */
  host: { hostId: string; name: string } & RunnerPresence;
}

export interface TeamMembership {
  organizationId: string;
  organizationName: string;
  role: 'owner' | 'admin' | 'member';
  canDrive: boolean;
  repositoryRead: boolean;
  /** A person's own team, made with their account, rather than one the operator set up. */
  teamOfOne?: boolean;
}

export interface TeamMember {
  user: { id: string; email: string; name: string };
  memberships: TeamMembership[];
  /** Teams waiting for the person to join or decline. */
  invitations: PersonalInvitation[];
  /** Their account on each Git host the hub serves. */
  gitHosts?: MyGitHost[];
}

/** Where a request stands: waiting at the hub, declined, on its way, or as the runner reports it. */
export type TeamRequestStatus = 'OPEN' | 'DECLINED' | 'ACCEPTING' | RequestStatus;

/** One request as the hub shows it to this person. */
export interface TeamRequest {
  id: string;
  /** Whether this person wrote it. */
  mine: boolean;
  status: TeamRequestStatus;
  authorName: string;
  authorRemoved: boolean;
  text: string;
  context: PointedElement | null;
  /** The driver's note when declining, and who wrote it. */
  reply: string | null;
  replyBy: string | null;
  mode: RequestMode | null;
  followsRequestId: string | null;
  /** Whether its author's verdict is on its way to the runner. */
  judged: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TeamRequestList {
  requests: TeamRequest[];
  /** Requests this person may not read: only how many there are. */
  others: number;
  /** Whether this person holds the wheel, and so decides on waiting requests. */
  driving: boolean;
}

/**
 * A command the hub keeps for the person's offline runner, as they sent it: `id` is its
 * command id, under which a call sent again is the same command.
 */
export interface KeptCommand {
  id: string;
  taskId: string;
  op: RemoteOperationName;
  input: unknown;
}

/** A call on one of the hub's own resources it refused, or, with status 0, one that never reached it. */
export class HubRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'HubRequestError';
  }
}

/** What changed at the hub, for the page to fetch again. Events carry no task content. */
export type HubSignal =
  | { kind: 'connected' }
  | { kind: 'disconnected' }
  | { kind: 'directory' }
  /** `eventType` is the task event's type; absent when the task must be read again whatever changed. */
  | { kind: 'task'; taskId: string; eventType?: string }
  /** What a turn of a watched task says as it streams: shown live, never kept. */
  | ({ kind: 'liveOutput' } & LiveTurnOutput)
  /** A task's requests changed; the task list shows what waits on the person too. */
  | { kind: 'requests'; taskId: string }
  /** The person's saved views or appearance changed, on any client of theirs. */
  | { kind: 'preferences' }
  /**
   * An event for the person alone on the runner `hostId`: of their own Discourse, a delta to
   * show or a conversation to read again; or that one of their own connections there changed,
   * after which their connections are read again.
   */
  | { kind: 'personEvent'; hostId: string; event: PersonEvent }
  /**
   * The outcome of a command the person sent, after its call: one the hub kept for an offline
   * runner, now that the runner answered or it expired, or one the runner had not answered in time.
   */
  | { kind: 'outcome'; outcome: CommandOutcome };

/** The person's WebSocket to the hub: it follows tasks and takes the wheel; calls go over HTTP. */
export interface HubEvents {
  /** Follows a task's events after `after`; a reconnect resumes from the last one seen. */
  watch(taskId: string, after: number): void;
  unwatch(taskId: string): void;
  /** Takes the wheel at the lease version the person last saw; rejects when someone moved it first. */
  takeWheel(taskId: string, expectedLeaseVersion: number): Promise<TaskLease>;
  close(): void;
}

/** A runner of the person's teams: a place a task in one of its team's repositories runs. */
export interface TeamRunner extends RunnerPresence {
  hostId: string;
  organizationId: string;
  name: string;
  /** Whether the person may create a task there (they drive and read the repository); any member keeps their own keys there. */
  mayCreate: boolean;
  /** Who approves the runs of its tasks' previews, as it last said; absent until the hub hears from it. */
  previewApproval?: PreviewApproval;
  /**
   * People's connections there, as its `facts` last said: whether it keeps personal keys,
   * and its seal key, with the runner's Ed25519 host key (SPKI DER, base64url) as the hub records
   * it, which a client checks the seal key's signature with and the desktop pins on first use.
   * Absent until the hub hears it from the runner.
   */
  connections?: RunnerConnectionFactsWithKey;
}

const REFUSALS: Record<WatchRefusal, { message: string; status: number }> = {
  NOT_AUTHORIZED: { message: 'You may not do that on this task.', status: 403 },
  NOT_FOUND: { message: 'That task is not shared with you.', status: 404 },
  CONFLICT: { message: 'Someone else changed this first.', status: 409 },
  INVALID: { message: 'The hub could not read that.', status: 400 }
};

export interface HubClientOptions {
  /** The hub's origin; the page's own by default. */
  base?: string;
  /**
   * How the client reaches the hub. A browser page uses its own fetch and WebSocket with the
   * session cookie; the desktop app passes ones its main process carries, with the session
   * token it holds there.
   */
  fetch?: typeof fetch;
  webSocket?: typeof WebSocket;
  minDelayMs?: number;
  maxDelayMs?: number;
}

/**
 * The app's transport to the hub: the hub's own resources (people, the directory, runners,
 * teams, requests, preview links, kept commands) as plain JSON, calls on a runner's
 * operations, and one WebSocket of signals, all on the hub's origin with the person's session.
 * Every signal is a reason to read again.
 */
export function createHubClient(options: HubClientOptions = {}) {
  const base = options.base ?? '';

  const fetchImpl = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const send = (path: string, method: 'GET' | 'POST', payload?: unknown, signal?: AbortSignal) => fetchImpl(`${base}${path}`, {
    method, credentials: 'same-origin', ...(signal ? { signal } : {}),
    headers: { accept: 'application/json', ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
  });
  async function get<T>(path: string, method: 'GET' | 'POST' = 'GET', payload?: unknown): Promise<T> {
    const response = await send(path, method, payload).catch(() => {
      throw new HubRequestError('The hub cannot be reached.', 0);
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) throw new HubRequestError(body.error ?? `The hub answered ${response.status}.`, response.status);
    return body as T;
  }

  return {
    me: () => get<TeamMember>('/v1/me'),
    tasks: async () => (await get<{ tasks: TeamTask[] }>('/v1/tasks')).tasks,
    /** What the person sent for the task that the hub keeps for its offline runner. */
    kept: async (taskId: string) => (await get<{ kept: KeptCommand[] }>(`/v1/tasks/${encodeURIComponent(taskId)}/kept`)).kept,
    /**
     * A call on a runner's operation as this person: a read's value, a command's outcome,
     * or `held` for a command the hub keeps for its offline runner. A refusal throws a
     * `HostRequestError` with the operation's code; one that never reached the hub has status 0.
     */
    async call(hostId: string, op: RemoteOperationName, body: HubCallBody, signal?: AbortSignal): Promise<HubCallAnswer> {
      const path = `/v1/hosts/${encodeURIComponent(hostId)}/ops/${op}`;
      // A call that carries bytes posts them after its envelope, never as JSON.
      const { bytes, ...envelope } = body;
      const posted = bytes
        ? fetchImpl(`${base}${path}`, {
          method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': CALL_BODY_TYPE },
          body: encodeCallBody(envelope, [bytes]) as unknown as BodyInit
        })
        : send(path, 'POST', envelope, signal);
      const response = await posted.catch(() => {
        throw new HostRequestError('The hub cannot be reached.', 'FAILED', true, 0);
      });
      const answer = (await response.json().catch(() => ({}))) as Partial<HubCallAnswer> & { error?: HostErrorShape | string };
      if (response.ok) return answer as HubCallAnswer;
      // The hub's own refusals (signed out, an app of another protocol) carry words; an operation's, its code.
      const error = typeof answer.error === 'object' && HOST_ERROR_CODES.includes(answer.error.code) ? answer.error : undefined;
      const message = error?.message ?? (typeof answer.error === 'string' ? answer.error : `The hub answered ${response.status}.`);
      throw new HostRequestError(message, error?.code ?? 'FAILED', error?.retryable ?? false, response.status);
    },
    /**
     * An admin deletes an archived task: it is removed after the hub's delay, or at once (null)
     * when its runner was revoked.
     */
    requestDeletion: async (taskId: string) => (await get<{ task: TeamTask | null }>(`/v1/tasks/${encodeURIComponent(taskId)}/deletion`, 'POST')).task,
    /** Archives a task whose runner was revoked, which no runner can archive. */
    archiveTask: async (taskId: string) => (await get<{ task: TeamTask }>(`/v1/tasks/${encodeURIComponent(taskId)}/archive`, 'POST')).task,
    /** An admin keeps a task whose deletion was asked for. */
    keepTask: async (taskId: string) => (await get<{ task: TeamTask }>(`/v1/tasks/${encodeURIComponent(taskId)}/deletion/cancel`, 'POST')).task,
    /**
     * The task's preview origin and a one-time link that gives this person access there; for a
     * runner's Design's canvas, an entry for the revision it shows.
     */
    openPreview: (taskId: string, canvas?: { revision: string }) =>
      get<{ origin: string; url: string }>(`/v1/tasks/${encodeURIComponent(taskId)}/preview`, 'POST', canvas ? { canvas } : undefined),
    requests: (taskId: string) => get<TeamRequestList>(requestsPath(taskId)),
    /** Writes a request for the driver; a retry with the same id is the same request. */
    writeRequest: (taskId: string, request: { id: string; text: string; context?: PointedElement }) =>
      get<TeamRequest>(requestsPath(taskId), 'POST', request),
    declineRequest: (taskId: string, requestId: string, reply?: string) =>
      get<TeamRequest>(requestsPath(taskId, requestId, 'decline'), 'POST', reply ? { reply } : {}),
    /** The driver passes a request to the agent through the run, as the command `commandId`. */
    acceptRequest: (taskId: string, requestId: string, decision: { commandId: string; mode: RequestMode; runId: string }) =>
      get<{ commandId: string }>(requestsPath(taskId, requestId, 'accept'), 'POST', decision),
    /** The author's verdict; a request still wrong may name what is, as a new request. */
    judgeRequest: (taskId: string, requestId: string, verdict: { commandId: string; verdict: RequestVerdict; followUp?: { id: string; text: string } }) =>
      get<{ commandId: string; followUp: TeamRequest | null }>(requestsPath(taskId, requestId, 'verdict'), 'POST', verdict),
    /** Every runner of the person's teams, each saying whether they may create a task there. */
    runners: async () => (await get<{ runners: TeamRunner[] }>('/v1/runners')).runners,
    /** The person names themself; their team sees the name in place of their email. */
    setName: (name: string) => get<{ name: string }>('/v1/me', 'POST', { name }),
    /** The person's saved views and appearance, which every client they sign in on keeps at the hub. */
    preferences: () => get<PersonPreferences>('/v1/me/preferences'),
    changeAppearance: (change: Partial<PersonAppearance>) => get<PersonPreferences>('/v1/me/preferences', 'POST', change),
    createView: (view: CreateBoardRequest) => get<PersonViewAnswer>('/v1/me/views', 'POST', view),
    updateView: (viewId: string, view: CreateBoardRequest) => get<PersonViewAnswer>(`/v1/me/views/${encodeURIComponent(viewId)}`, 'POST', view),
    deleteView: (viewId: string) => get<PersonPreferences>(`/v1/me/views/${encodeURIComponent(viewId)}/delete`, 'POST', {}),
    /** The person's own sessions: browsers, desktop apps and scripts. */
    devices: async () => (await get<{ devices: SignedInDevice[] }>('/v1/me/sessions')).devices,
    signOutDevice: (sessionId: string) => get<object>(`/v1/me/sessions/${encodeURIComponent(sessionId)}/revoke`, 'POST', {}),
    /** The person joins or declines a team that invited them. */
    answerInvitation: (organizationId: string, answer: 'join' | 'decline') =>
      get<object>(`/v1/me/invitations/${encodeURIComponent(organizationId)}/${answer}`, 'POST', {}),
    /**
     * The team's repositories as the person sees them: its GitHub installation's, those they
     * reach on GitHub, or why there are none; for owners and admins, where to choose them on GitHub.
     */
    teamRepositories: (organizationId: string) => get<TeamRepositories>(teamPath(organizationId, 'repositories')),
    /** The team's repositories read from GitHub again, after an owner or admin chose them there. */
    refreshTeamRepositories: (organizationId: string) => get<TeamRepositories>(teamPath(organizationId, 'repositories/refresh'), 'POST', {}),
    /** The setup the team saved for one of its repositories: its script, variables and secrets' names, for every member. */
    repositorySetup: (organizationId: string, repositoryId: GitHostRepositoryId) =>
      get<RepositorySetupRecord>(teamPath(organizationId, `repositories/${encodeURIComponent(repositoryId)}/setup`)),
    /** An owner or admin saves the repository's setup in place of what was there; it applies to the next setup and preview run. */
    saveRepositorySetup: (organizationId: string, repositoryId: GitHostRepositoryId, setup: RepositorySetup) =>
      get<RepositorySetupRecord>(teamPath(organizationId, `repositories/${encodeURIComponent(repositoryId)}/setup`), 'POST', setup),
    /** An owner or admin sets one of the repository's secrets in place of its value. Write-only: the answer names the secrets, never a value. */
    setRepositorySecret: (organizationId: string, repositoryId: GitHostRepositoryId, secret: { name: string; value: string }) =>
      get<RepositorySetupRecord>(teamPath(organizationId, `repositories/${encodeURIComponent(repositoryId)}/secrets`), 'POST', secret),
    /** An owner or admin removes one of the repository's secrets. */
    removeRepositorySecret: (organizationId: string, repositoryId: GitHostRepositoryId, name: string) =>
      get<RepositorySetupRecord>(teamPath(organizationId, `repositories/${encodeURIComponent(repositoryId)}/secrets/${encodeURIComponent(name)}/delete`), 'POST', {}),
    /** One team's people and runners, and for its owners and admins its invitations. */
    team: (organizationId: string) => get<TeamView>(teamPath(organizationId, 'team')),
    invite: (organizationId: string, invitation: InvitationRequest) =>
      get<TeamInvitationEntry>(teamPath(organizationId, 'invitations'), 'POST', invitation),
    resendInvitation: (organizationId: string, email: string) =>
      get<TeamInvitationEntry>(teamPath(organizationId, 'invitations/resend'), 'POST', { email }),
    withdrawInvitation: (organizationId: string, email: string) => get<object>(teamPath(organizationId, 'invitations/withdraw'), 'POST', { email }),
    changeMember: (organizationId: string, memberId: string, change: MemberChange) =>
      get<TeamMemberEntry>(teamPath(organizationId, `members/${encodeURIComponent(memberId)}`), 'POST', change),
    /** `handTo`: the member the wheels they hold go to; without it they are released. */
    removeMember: (organizationId: string, memberId: string, handTo?: string) =>
      get<object>(teamPath(organizationId, `members/${encodeURIComponent(memberId)}/remove`), 'POST', handTo ? { handTo } : {}),
    /** The owner hands the team to one of its admins, and becomes an admin. */
    transferOwnership: (organizationId: string, memberId: string) =>
      get<TeamMemberEntry>(teamPath(organizationId, `members/${encodeURIComponent(memberId)}/owner`), 'POST', {}),
    /** A token that registers one runner, shown once. */
    registerRunner: (organizationId: string) => get<RunnerRegistration>(teamPath(organizationId, 'runner-tokens'), 'POST', {}),
    /** Ends a registration token nobody used yet; `id` is how the team view names it. */
    withdrawRunnerToken: (organizationId: string, id: string) =>
      get<object>(teamPath(organizationId, `runner-tokens/${encodeURIComponent(id)}/withdraw`), 'POST', {}),
    revokeRunner: (organizationId: string, hostId: string) =>
      get<object>(teamPath(organizationId, `runners/${encodeURIComponent(hostId)}/revoke`), 'POST', {}),
    /** The person ends their link to a Git host; the hub ends their authorization of its app there. */
    unlinkGitHost: (provider: RemoteProvider) => get<MyGitHost>(`/v1/me/${gitHostSlug(provider)}/unlink`, 'POST', {}),
    /** Installations of the hub's App on the person's own GitHub account, which they may connect to the team. */
    githubInstallations: async (organizationId: string) =>
      (await get<{ installations: ConnectableInstallation[] }>(teamPath(organizationId, 'github/installations'))).installations,
    connectGitHub: (organizationId: string, installationId: number) =>
      get<TeamView>(teamPath(organizationId, 'github/connect'), 'POST', { installationId }),
    disconnectGitHub: (organizationId: string) => get<TeamView>(teamPath(organizationId, 'github/disconnect'), 'POST', {}),
    connect: (listener: (signal: HubSignal) => void): HubEvents => connectEvents(base, options, listener)
  };
}

export type HubClient = ReturnType<typeof createHubClient>;

function teamPath(organizationId: string, action: string): string {
  return `/v1/organizations/${encodeURIComponent(organizationId)}/${action}`;
}

function requestsPath(taskId: string, requestId?: string, action?: 'decline' | 'accept' | 'verdict'): string {
  return `/v1/tasks/${encodeURIComponent(taskId)}/requests${requestId ? `/${encodeURIComponent(requestId)}/${action}` : ''}`;
}

function connectEvents(base: string, options: HubClientOptions, listener: (signal: HubSignal) => void): HubEvents {
  const WebSocketImpl = options.webSocket ?? WebSocket;
  const minDelay = options.minDelayMs ?? 1_000;
  const maxDelay = options.maxDelayMs ?? 10_000;
  const url = new URL('/v1/client', base || window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const cursors = new Map<string, number>();
  // Takes of the wheel waiting for the hub's answer on this connection, by request id.
  const takes = new Map<string, { resolve(lease: TaskLease): void; reject(error: Error): void }>();
  let socket: WebSocket | undefined;
  let delay = minDelay;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const watch = (taskId: string) => {
    if (socket?.readyState !== WebSocketImpl.OPEN) return;
    socket.send(JSON.stringify({ type: 'watch', requestId: crypto.randomUUID(), taskId, after: cursors.get(taskId) ?? 0 }));
  };
  const unreachable = () => new HubRequestError('The hub cannot be reached.', 0);

  const open = () => {
    const current = new WebSocketImpl(url.toString());
    socket = current;
    const lost = () => {
      if (socket !== current) return;
      socket = undefined;
      // A take is answered on its own connection only.
      for (const take of takes.values()) take.reject(unreachable());
      takes.clear();
      listener({ kind: 'disconnected' });
      if (closed) return;
      retry = setTimeout(open, delay);
      delay = Math.min(delay * 2, maxDelay);
    };
    current.addEventListener('open', () => {
      if (socket !== current) return;
      delay = minDelay;
      listener({ kind: 'connected' });
      for (const taskId of cursors.keys()) watch(taskId);
    });
    current.addEventListener('message', (message) => {
      if (socket !== current || typeof message.data !== 'string') return;
      const frame = parseHubToClientFrame(JSON.parse(message.data));
      switch (frame.type) {
        case 'outcome':
          listener({ kind: 'outcome', outcome: frame.outcome });
          return;
        case 'refused': {
          // A watch refused is for the task's own read to say; a take of the wheel is answered here.
          const take = takes.get(frame.requestId);
          if (!take) return;
          takes.delete(frame.requestId);
          take.reject(new HubRequestError(REFUSALS[frame.reason].message, REFUSALS[frame.reason].status));
          return;
        }
        case 'event':
          if (cursors.has(frame.event.taskId)) cursors.set(frame.event.taskId, Math.max(cursors.get(frame.event.taskId) ?? 0, frame.event.sequence));
          listener({ kind: 'task', taskId: frame.event.taskId, eventType: frame.event.type });
          return;
        case 'liveOutput':
          listener({ kind: 'liveOutput', taskId: frame.taskId, runId: frame.runId, itemId: frame.itemId, text: frame.text });
          return;
        case 'resync':
          listener({ kind: 'task', taskId: frame.taskId });
          return;
        case 'lease': {
          if (frame.requestId) {
            // The answer to this client's take of the wheel; a watch's acknowledgement changes nothing.
            const take = takes.get(frame.requestId);
            takes.delete(frame.requestId);
            take?.resolve({ taskId: frame.taskId, leaseVersion: frame.leaseVersion, holderPersonId: frame.holderPersonId });
            if (take) {
              listener({ kind: 'directory' });
              // The driver's page holds what only the driver reads: who asked for the work, and the branch's authors.
              listener({ kind: 'task', taskId: frame.taskId });
            }
            return;
          }
          listener({ kind: 'directory' });
          listener({ kind: 'task', taskId: frame.taskId });
          return;
        }
        case 'directory':
          listener({ kind: 'directory' });
          return;
        case 'requests':
          listener({ kind: 'requests', taskId: frame.taskId });
          return;
          return;
        case 'preferences':
          listener({ kind: 'preferences' });
          return;
        case 'personEvent':
          listener({ kind: 'personEvent', hostId: frame.hostId, event: frame.event });
      }
    });
    current.addEventListener('close', lost);
    current.addEventListener('error', lost);
  };
  open();

  return {
    watch(taskId, after) {
      cursors.set(taskId, after);
      watch(taskId);
    },
    unwatch(taskId) {
      if (!cursors.delete(taskId)) return;
      if (socket?.readyState === WebSocketImpl.OPEN) socket.send(JSON.stringify({ type: 'unwatch', taskId }));
    },
    takeWheel(taskId, expectedLeaseVersion) {
      return new Promise((resolve, reject) => {
        if (socket?.readyState !== WebSocketImpl.OPEN) {
          reject(unreachable());
          return;
        }
        const requestId = crypto.randomUUID();
        takes.set(requestId, { resolve, reject });
        socket.send(JSON.stringify({ type: 'takeWheel', requestId, taskId, expectedLeaseVersion }));
      });
    },
    close() {
      closed = true;
      clearTimeout(retry);
      // No answer comes on a closed connection: whoever waits is told now.
      for (const take of takes.values()) take.reject(unreachable());
      takes.clear();
      const current = socket;
      socket = undefined;
      current?.close();
    }
  };
}
