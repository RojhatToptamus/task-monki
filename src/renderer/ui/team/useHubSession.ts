import type { KeptWords } from '../chat/chatHostBinding';
import { WritingDesk } from '../chat/writing';
import { createContext, useEffect, useMemo, useRef, useState } from 'react';
import type { HostFacts, NativeActions } from '../../api/hostClient';
import type { TeamPreviewOpening } from '../../api/platform/platform';
import { createHubHostLink, type HubCommandEvent, type HubHostClient, type HubHostLink } from '../../api/hubHost';
import { HubRequestError, type HubClient, type HubEvents, type HubSignal, type KeptCommand, type TeamMember, type TeamRunner, type TeamTask } from '../../api/hubClient';
import { commandRejection } from '../../model/teamDriving';
import { clearFailedActions, dismiss, keep, NO_KEPT, settle, type KeptCommands } from '../../model/teamKept';
import { createUpdateRefreshScheduler } from '../../model/updateRefreshScheduler';
import type { TaskReviewDraft } from '../../../shared/reviewDraft';

/** A change is read at once, as the desktop reads its own board. */
const DIRECTORY_REFRESH_DELAY_MS = 50;

export interface HubSessionListener {
  /** Every signal the hub sends, after the session's own reading of the directory. */
  signal?(signal: HubSignal): void;
  /** Each directory read that answered, newest last. */
  directory?(tasks: readonly TeamTask[]): void;
}

/**
 * What the person leaves unsent for the hub itself on a shared task while they look at another,
 * kept for the session by task: a request. A task's message and review drafts are
 * kept by its runner, but those the runner has not taken yet, while it was away, are kept
 * here until it does (`waiting`), by runner and task (`<hostId>/<taskId>`), each for its own task's
 * page alone.
 */
export interface TeamDrafts {
  request: Map<string, string>;
  waiting: { agent: Map<string, KeptWords>; review: Map<string, TaskReviewDraft> };
  /** What the person writes in the chats of runners' tasks. */
  desk: WritingDesk;
  /**
   * A request the hub has not confirmed, by task: sent again with the same words and what was
   * pointed at, it goes under its id, so the hub keeps it once.
   */
  sentRequest: Map<string, { text: string; pointed: unknown; id: string }>;
}

/**
 * The person's session with the team's hub: one signal connection, the directory it
 * keeps current (who they are, the tasks shared with them, the runners they may create on), and a
 * client for each runner. Every surface that shows a runner task reads it.
 */
export interface HubSession {
  client: HubClient;
  member?: TeamMember;
  tasks: readonly TeamTask[];
  /** The runners the person may create a task on, with their repositories. */
  runners: readonly TeamRunner[];
  /** Every runner of the person's teams, from the same read: any member keeps their own keys there. */
  teamRunners: readonly TeamRunner[];
  /** The directory has answered once. */
  loaded: boolean;
  /** Why the directory could not be read, when the hub answered with a refusal. */
  error?: string;
  /** The signal connection is open: what the page shows is current. */
  connected: boolean;
  /** The signal connection, which takes the wheel; undefined while there is none. */
  events(): HubEvents | undefined;
  /** A runner's client through the hub, with the facts the directory holds of it now. */
  host(hostId: string): HubHostClient;
  /**
   * By task: the commands the hub keeps for an offline runner, and those it then did not apply,
   * with why. Followed for the whole session, so an answer that comes while the person looks at
   * another task is there when they come back.
   */
  kept: Readonly<Record<string, KeptCommands<KeptCommand>>>;
  /** Commands the hub says it keeps for the task, read as its page opens: shown waiting, and followed to their outcome. */
  keepCommands(taskId: string, commands: readonly KeptCommand[]): void;
  dismissKept(taskId: string, commandId: string): void;
  drafts: TeamDrafts;
  /** Reads the directory again; resolves with what it read, or undefined when it failed. */
  reload(): Promise<TeamTask[] | undefined>;
  subscribe(listener: HubSessionListener): () => void;
}

interface DirectoryState {
  client?: HubClient;
  member?: TeamMember;
  tasks: readonly TeamTask[];
  runners: readonly TeamRunner[];
  loaded: boolean;
  error?: string;
  connected: boolean;
  kept: Readonly<Record<string, KeptCommands<KeptCommand>>>;
}

const EMPTY: DirectoryState = { tasks: [], runners: [], loaded: false, connected: false, kept: {} };

/** The app's session with its hub, as the app gives it to a shared task's page, with what the platform does for it. */
export interface HubSessionScope {
  session: HubSession;
  openPreview: TeamPreviewOpening;
  /** The hub said the person is no longer signed in. */
  onSignedOut(): void;
  /** Links the person's GitHub account again, through the hub's own page, where a step needed it. */
  reconnectGitHub(): void;
}

export const HubSessionContext = createContext<HubSessionScope | undefined>(undefined);

function newDrafts(): TeamDrafts {
  return { request: new Map(), waiting: { agent: new Map(), review: new Map() }, desk: new WritingDesk(), sentRequest: new Map() };
}

/** What the directory says of a runner: from its tasks' entries, and from the runners the person may create on. */
function runnerFacts(hostId: string, state: DirectoryState): HostFacts {
  const runner = state.runners.find((candidate) => candidate.hostId === hostId && candidate.mayCreate);
  const listed = state.tasks.find((task) => task.host.hostId === hostId)?.host ?? runner;
  return {
    kind: 'runner', hostId, name: listed?.name ?? 'Unknown runner',
    // An online runner's last contact moves with every heartbeat and says nothing the page shows:
    // it is left out, so the client, and its reads, stay as they are while the runner stays.
    presence: {
      state: listed?.state ?? 'OFFLINE', lastSeenAt: listed?.state === 'ONLINE' ? null : listed?.lastSeenAt ?? null,
      ...(listed?.offline !== undefined ? { offline: listed.offline } : {}), ...(listed?.revokedAt !== undefined ? { revokedAt: listed.revokedAt } : {})
    },
    // As the runner last said; unknown until the hub hears from it.
    ...(runner?.previewApproval ? { previewApproval: runner.previewApproval } : {})
  };
}

/**
 * Opens the session while `client` is given and closes it when the client goes (signing out) or
 * the owner unmounts. `onUnauthorized` hears a 401: the session ended at the hub.
 */
export function useHubSession(
  client: HubClient | undefined,
  onUnauthorized?: () => void,
  readClipboardImage?: NativeActions['readClipboardImage']
): HubSession | undefined {
  const [state, setState] = useState<DirectoryState>(EMPTY);
  const events = useRef<HubEvents | undefined>(undefined);
  const listeners = useRef(new Set<HubSessionListener>());
  const reloadRef = useRef<() => Promise<TeamTask[] | undefined>>(async () => undefined);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  // A runner takes no folder of this machine; an image on its clipboard goes as a file the person attaches.
  const clipboard = useRef(readClipboardImage);
  clipboard.current = readClipboardImage;
  const stateRef = useRef(state);
  stateRef.current = state;
  // Each runner's link while the session lasts, and its client for the facts last read.
  const links = useRef(new Map<string, HubHostLink>());
  const hosts = useRef(new Map<string, { key: string; client: HubHostClient }>());
  // Drafts go with the session they were written in.
  const drafts = useMemo(() => (client ? newDrafts() : undefined), [client]);

  useEffect(() => {
    if (!client) return;
    let current = true;
    let reads = 0;
    const reload = async (): Promise<TeamTask[] | undefined> => {
      // An older read never replaces a newer one: it could lack a task opened since.
      const read = ++reads;
      try {
        const [member, tasks, runners] = await Promise.all([client.me(), client.tasks(), client.runners()]);
        if (!current) return undefined;
        if (read !== reads) return tasks;
        setState((previous) => ({ ...previous, client, member, tasks, runners, loaded: true, error: undefined }));
        for (const listener of listeners.current) listener.directory?.(tasks);
        return tasks;
      } catch (caught) {
        if (!current) return undefined;
        if (caught instanceof HubRequestError && caught.status === 401) unauthorized.current?.();
        // A newer read answered for this one, or the connection's state already says the hub is away.
        if (read !== reads || (caught instanceof HubRequestError && caught.status === 0)) return undefined;
        setState((previous) => ({ ...previous, client, loaded: true, error: caught instanceof Error ? caught.message : 'The team tasks could not be read.' }));
        return undefined;
      }
    };
    reloadRef.current = reload;
    const scheduler = createUpdateRefreshScheduler({
      delayMs: DIRECTORY_REFRESH_DELAY_MS,
      refresh: async () => { await reload(); },
      setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimer: (handle) => window.clearTimeout(handle as number)
    });
    setState({ ...EMPTY, client });
    const connection = client.connect((signal) => {
      if (!current) return;
      if (signal.kind === 'connected' || signal.kind === 'disconnected') {
        setState((previous) => ({ ...previous, connected: signal.kind === 'connected' }));
      }
      // The directory says what moved, what waits on the person, and what a late answer changed.
      if (signal.kind === 'connected' || signal.kind === 'directory' || signal.kind === 'requests' || signal.kind === 'outcome') scheduler.request();
      for (const listener of listeners.current) listener.signal?.(signal);
    });
    events.current = connection;
    void reload();
    return () => {
      current = false;
      scheduler.dispose();
      for (const link of links.current.values()) link.dispose();
      links.current.clear();
      hosts.current.clear();
      connection.close();
      if (events.current === connection) events.current = undefined;
      reloadRef.current = async () => undefined;
      setState(EMPTY);
    };
  }, [client]);

  // The session changes only when the directory or the connection does, so what follows it
  // (an open task, New task's runners) reads again only then.
  const [access] = useState(() => {
    const subscribe = (listener: HubSessionListener) => {
      listeners.current.add(listener);
      return () => { listeners.current.delete(listener); };
    };
    const changeKept = (taskId: string, change: (current: KeptCommands<KeptCommand>) => KeptCommands<KeptCommand>) =>
      setState((previous) => {
        const before = previous.kept[taskId] ?? NO_KEPT;
        const after = change(before);
        return after === before ? previous : { ...previous, kept: { ...previous.kept, [taskId]: after } };
      });
    /** What became of a command sent to a runner: a new one clears what failed before; one kept waits; an answer settles it. */
    const followCommand = (event: HubCommandEvent) => {
      if (event.kind === 'sent') changeKept(event.taskId, clearFailedActions);
      else if (event.kind === 'held') changeKept(event.command.taskId, (current) => keep(current, event.command));
      else {
        const { outcome } = event;
        changeKept(outcome.taskId, (current) => {
          const command = current.waiting.find((candidate) => candidate.id === outcome.commandId);
          if (!command) return current;
          return settle(current, outcome.commandId, outcome.status === 'APPLIED' ? undefined
            : commandRejection(outcome.reason, command.op, outcome.gitHost?.condition) ?? 'The runner did not apply that.');
        });
      }
    };
    return {
      events: () => events.current,
      reload: () => reloadRef.current(),
      subscribe,
      host(hostId: string): HubHostClient {
        const { client } = stateRef.current;
        let link = links.current.get(hostId);
        if (!link) {
          if (!client) throw new Error('The hub session is not open.');
          link = createHubHostLink({
            hub: client, hostId,
            native: { chooseRepositoryFolder: async () => undefined, readClipboardImage: async () => clipboard.current?.() },
            signals: (listener) => subscribe({ signal: listener }),
            events: () => events.current,
            sequence: (taskId) => stateRef.current.tasks.find((task) => task.taskId === taskId)?.receivedSequence ?? 0,
            onUnauthorized: () => unauthorized.current?.()
          });
          links.current.set(hostId, link);
          link.client(runnerFacts(hostId, stateRef.current)).onCommand(followCommand);
        }
        // A new client only when what the page decides from changes, so its reads start again then.
        const facts = runnerFacts(hostId, stateRef.current);
        const key = JSON.stringify(facts);
        const held = hosts.current.get(hostId);
        if (held?.key === key) return held.client;
        const fresh = link.client(facts);
        hosts.current.set(hostId, { key, client: fresh });
        return fresh;
      },
      keepCommands: (taskId: string, commands: readonly KeptCommand[]) => changeKept(taskId, (current) => commands.reduce(keep, current)),
      dismissKept: (taskId: string, commandId: string) => changeKept(taskId, (current) => dismiss(current, commandId))
    };
  });
  return useMemo(() => (!client || !drafts || state.client !== client ? undefined : {
    client,
    ...(state.member ? { member: state.member } : {}),
    tasks: state.tasks,
    runners: state.runners.filter((runner) => runner.mayCreate),
    teamRunners: state.runners,
    loaded: state.loaded,
    ...(state.error ? { error: state.error } : {}),
    connected: state.connected,
    kept: state.kept,
    drafts,
    ...access
  }), [client, state, access, drafts]);
}
