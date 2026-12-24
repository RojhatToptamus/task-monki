import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { RequestVerdict } from '../../../shared/collab/domain';
import type { TaskInstruction } from '../../../shared/contracts';
import { HubRequestError, type TeamRequest, type TeamRequestList, type TeamTask } from '../../api/hubClient';
import { openPreviewWindow, type PreviewWindow } from '../../api/previewWindow';
import { followTeamTask, strandedExit } from '../../model/team';
import { teamDriving } from '../../model/teamDriving';
import { keptChanges, keptFailure, keptMessages, keptNote, NO_KEPT, type KeptMessage } from '../../model/teamKept';
import { CLOSED_PREVIEW, nextPreviewState, type TeamPreviewState } from '../../model/teamPreview';
import type { RequestDelivery } from '../../model/teamRequests';
import { createUpdateRefreshScheduler } from '../../model/updateRefreshScheduler';
import type { HubSessionScope } from './useHubSession';
import { personName } from '../../model/formatting';
import { usePending } from '../pending';
import { messageSender } from '../../../shared/turnOwners';

/** A change at the hub is read at once, as the desktop reads its own board. */
const REFRESH_DELAY_MS = 50;

/** What the hub keeps for the task's offline runner of what the driver sent, and what it then did not apply. */
export interface TeamKept {
  /** Messages it keeps, and kept ones that never reached the agent, until dismissed. */
  messages: readonly KeptMessage[];
  /** By queued message: what waits for the runner to reach it. */
  changes: Readonly<Record<string, string>>;
  onDismiss(id: string): void;
  /** What waits for the runner with nothing else on screen to show it; and why the last kept step was not done. */
  note?: string;
  failure?: string;
}

/**
 * A task shared through the hub: what the hub holds of it beside the host's records,
 * and what the person may do there by their rights. Its records and steps are the host's.
 */
export interface TeamTaskState {
  taskId: string;
  /** The task as the directory lists it: title, phase, driver, runner, preview and attention. */
  entry: TeamTask;
  /** It left the directory while open; the page says so and offers nothing else. */
  removed: boolean;
  personId?: string;
  /** The person's own name, as the hub has it, for their mark where they write. */
  viewerName?: string;
  /** The hub's connection dropped: what shows is as last read. */
  reconnecting: boolean;
  /** The person holds the wheel and may drive, so the runner takes their steps. */
  driving: boolean;
  /**
   * Who may see and act: canEditQueued for its author, canSendQueued for its sender or a message no
   * one's, queuedBy for someone else's.
   */
  canEditQueued(instruction: TaskInstruction): boolean;
  canSendQueued(instruction: TaskInstruction): boolean;
  queuedBy(instruction: TaskInstruction): string | undefined;
  /**
   * Present for those eligible to drive who do not hold the wheel: `lostTo` names who took it
   * first, when the person's own try lost; `error` says why it did not move otherwise.
   */
  /** `busy` from the press until the page is the driver's; `pending` once that has lasted the pending delay. */
  wheel?: { busy: boolean; pending: boolean; error?: string; lostTo?: string; onTake(): void };
  /** Why the person holds the wheel but may not drive. */
  driveNote?: string;
  /** The person administers the task's team: deletes it once archived, and keeps it until then. */
  admin?: { onRequestDeletion(): Promise<void>; onKeep(): Promise<void> };
  /** Its runner was revoked: no runner archives it, so the hub does, for one who may drive or administers. */
  onArchiveStranded?(): Promise<void>;
  /** Reads the team's record of its tasks again: after a step it holds, such as Archive. */
  readDirectory(): Promise<void>;
  kept: TeamKept;
  /** The task's requests as this person may see them; absent until read. */
  requests?: {
    list: TeamRequestList;
    pending: ReadonlySet<string>;
    errors: ReadonlyMap<string, string>;
    onAccept(request: TeamRequest, delivery: Extract<RequestDelivery, { mode: string }>): void;
    onDecline(request: TeamRequest, reply: string): void;
    onJudge(request: TeamRequest, verdict: RequestVerdict, followUp: string): void;
  };
  composer: { draft: string; sending: boolean; error?: string; onDraftChange(text: string): void; onSend(): void };
  /** The preview's window in this client, and what was pointed at in it. */
  preview: {
    window: TeamPreviewState;
    /** Whether this client points at the preview: it opens it in its own window, not the system browser. */
    points: boolean;
    onOpen(): void;
    /** Points at the open preview, or opens it and points once its page answers. */
    onPoint(): void;
    onDismissPointed(): void;
  };
  /** Counts each time the requests should come forward: something was pointed at for the next one. */
  requestsAsked: number;
}

/** A draft the session keeps for the task, as this page shows and changes it. */
function useSessionDraft<T>(store: Map<string, T> | undefined, taskId: string | undefined, empty: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => (taskId ? store?.get(taskId) : undefined) ?? empty);
  return [value, (next) => {
    if (taskId) store?.set(taskId, next);
    setValue(next);
  }];
}

/**
 * The hub's side of a shared task's page: its place in the directory, the wheel, its
 * requests, the preview's window, and what the hub keeps for its runner; read and sent
 * through the app's one session with the hub, which keeps what the person leaves while they look
 * at another task: drafts, and commands the hub holds for an offline runner. `onMissing`: the
 * directory does not list the task.
 */
export function useTeamTask(scope: HubSessionScope | undefined, taskId: string | undefined, onMissing: () => void): TeamTaskState | undefined {
  const session = scope?.session;
  const hubRef = useRef(session);
  hubRef.current = session;
  const client = session?.client;
  const member = session?.member;
  const scopeRef = useRef({ scope, onMissing });
  scopeRef.current = { scope, onMissing };
  const [open, setOpen] = useState<{ taskId: string; task: TeamTask; removed?: boolean }>();
  const openRef = useRef<string | undefined>(undefined);
  /** The open task's lease as the requests were last read for it. */
  const leaseRef = useRef<{ taskId: string; leaseVersion: number } | undefined>(undefined);
  const [wheel, setWheel] = useState<{ taskId: string; busy: boolean; error?: string; lostTo?: { personId: string; displayName: string } }>();
  const wheelPending = usePending(Boolean(wheel?.busy));
  const [requestDraft, setRequestDraft] = useSessionDraft(session?.drafts.request, taskId, '');
  const [requests, setRequests] = useState<{ taskId: string; list: TeamRequestList }>();
  const [requestPending, setRequestPending] = useState<ReadonlySet<string>>(new Set());
  const [requestErrors, setRequestErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const requestReads = useRef(0);
  const [sending, setSending] = useState(false);
  const [composeError, setComposeError] = useState<string>();
  const [preview, setPreview] = useState<TeamPreviewState>(CLOSED_PREVIEW);
  const [requestsAsked, setRequestsAsked] = useState(0);
  const previewWindow = useRef<PreviewWindow | undefined>(undefined);
  // Point asked before the window's page answered: it starts when the page does.
  const pointWhenReady = useRef(false);
  const leavePreview = useCallback(() => {
    previewWindow.current?.release();
    previewWindow.current = undefined;
    pointWhenReady.current = false;
    setPreview(CLOSED_PREVIEW);
  }, []);
  useEffect(() => () => previewWindow.current?.release(), []);

  const signedOut = (caught: unknown) => {
    if (caught instanceof HubRequestError && caught.status === 401) scopeRef.current.scope?.onSignedOut();
  };

  const loadRequests = useCallback(async (task: string) => {
    if (!client) return;
    const read = ++requestReads.current;
    try {
      const list = await client.requests(task);
      if (openRef.current !== task || read !== requestReads.current) return;
      setRequests({ taskId: task, list });
    } catch (caught) {
      if (caught instanceof HubRequestError && caught.status === 401) scopeRef.current.scope?.onSignedOut();
      // Read again on the next signal.
    }
  }, [client]);

  /**
   * The open task left the directory: the page stays, saying so, until the person goes back.
   * Nothing reads it any more, and its preview window closes.
   */
  const markRemoved = useCallback((task: string) => {
    leavePreview();
    openRef.current = undefined;
    setOpen((current) => (current?.taskId === task ? { ...current, removed: true } : current));
    setRequests(undefined);
  }, [leavePreview]);

  /** The open task follows the directory: what moved there, and its leaving. */
  const followDirectory = useCallback((list: readonly TeamTask[]) => {
    // What moved in the directory (the preview, the driver, its runner) shows without reopening the task.
    setOpen((current) => {
      const fresh = current && !current.removed && list.find((task) => task.taskId === current.taskId);
      if (!fresh) return current;
      const task = followTeamTask(current.task, fresh, 'directory');
      return task === current.task ? current : { ...current, task };
    });
    if (openRef.current && !list.some((task) => task.taskId === openRef.current)) markRemoved(openRef.current);
  }, [markRemoved]);

  const subscribe = session?.subscribe;
  useEffect(() => {
    if (!subscribe) return;
    const timers = {
      setTimer: (callback: () => void, delayMs: number) => window.setTimeout(callback, delayMs),
      clearTimer: (handle: unknown) => window.clearTimeout(handle as number)
    };
    const openRequests = createUpdateRefreshScheduler({
      delayMs: REFRESH_DELAY_MS, refresh: () => (openRef.current ? loadRequests(openRef.current) : Promise.resolve()), ...timers
    });
    const stop = subscribe({
      directory: (list) => {
        followDirectory(list);
        // Who drives decides which requests the person reads and decides: a wheel that moved reads them again.
        const open = list.find((task) => task.taskId === openRef.current);
        const held = leaseRef.current;
        if (open && held?.taskId === open.taskId && open.leaseVersion > held.leaseVersion) {
          leaseRef.current = { taskId: open.taskId, leaseVersion: open.leaseVersion };
          void loadRequests(open.taskId);
        }
      },
      signal: (signal) => {
        if (signal.kind === 'connected') {
          // Something may have been missed while the connection was down.
          openRequests.request();
          return;
        }
        if (signal.kind === 'requests' && signal.taskId === openRef.current) openRequests.request();
      }
    });
    return () => {
      stop();
      openRequests.dispose();
    };
  }, [subscribe, followDirectory, loadRequests]);

  const showTask = useEffectEvent((task: TeamTask) => {
    leavePreview();
    openRef.current = task.taskId;
    leaseRef.current = { taskId: task.taskId, leaseVersion: task.leaseVersion };
    setOpen({ taskId: task.taskId, task });
    setRequests(undefined);
    setRequestErrors(new Map());
    setComposeError(undefined);
    void loadRequests(task.taskId);
    // What the hub still keeps for the runner, though a reload forgot this window sent it, and what
    // this window last saw kept: shown waiting, and followed to its outcome.
    void client?.kept(task.taskId).then(
      (commands) => {
        if (openRef.current !== task.taskId) return;
        const hub = hubRef.current;
        if (!hub) return;
        const waiting = hub.kept[task.taskId]?.waiting ?? [];
        hub.keepCommands(task.taskId, commands);
        hub.host(task.host.hostId).follow([...commands, ...waiting.filter((held) => !commands.some((command) => command.id === held.id))]);
      },
      signedOut
    );
  });
  const leaveTask = useEffectEvent(() => {
    leavePreview();
    openRef.current = undefined;
    setOpen(undefined);
    setRequests(undefined);
  });
  // The task asked for shows once the directory lists it, which is read again when it does not
  // yet (a task New task just created); one it does not list has nothing to show.
  const ready = Boolean(session);
  const openListed = useEffectEvent((list: readonly TeamTask[] | undefined) => {
    const listed = list?.find((candidate) => candidate.taskId === taskId);
    if (listed && openRef.current !== listed.taskId) showTask(listed);
    if (!listed && list) scopeRef.current.onMissing();
  });
  useEffect(() => {
    if (!taskId || !ready) {
      leaveTask();
      return;
    }
    const listed = hubRef.current?.tasks.find((candidate) => candidate.taskId === taskId);
    if (listed) {
      openListed([listed]);
      return;
    }
    let current = true;
    void hubRef.current?.reload().then((list) => {
      if (current) openListed(list);
    });
    return () => {
      current = false;
    };
  }, [taskId, ready]);

  if (!client || !session || !open || open.taskId !== taskId) return undefined;
  const openTask = open.taskId;

  /** One action on a request: pending until the hub answers and the list is read again, so its steps never come back meanwhile. */
  const actOnRequest = async (request: TeamRequest, work: () => Promise<unknown>) => {
    setRequestPending((current) => new Set(current).add(request.id));
    setRequestErrors((current) => { const next = new Map(current); next.delete(request.id); return next; });
    try {
      await work();
    } catch (caught) {
      signedOut(caught);
      if (openRef.current === openTask) {
        setRequestErrors((current) => new Map(current).set(request.id, caught instanceof Error ? caught.message : 'The hub did not take that.'));
      }
    } finally {
      if (openRef.current === openTask) await loadRequests(openTask);
      setRequestPending((current) => { const next = new Set(current); next.delete(request.id); return next; });
    }
  };

  const sendRequest = async () => {
    const text = requestDraft.trim();
    if (!text) return;
    const pointed = preview.pointed;
    // A retried request keeps its id, so the hub answers it as the same request.
    const previous = session.drafts.sentRequest.get(openTask);
    const id = previous && previous.text === text && previous.pointed === pointed ? previous.id : crypto.randomUUID();
    session.drafts.sentRequest.set(openTask, { text, pointed, id });
    setSending(true);
    setComposeError(undefined);
    try {
      await client.writeRequest(openTask, { id, text, ...(pointed ? { context: pointed } : {}) });
      session.drafts.sentRequest.delete(openTask);
      setRequestDraft('');
      // What they pointed at went with the request.
      setPreview((current) => (current.pointed === pointed ? { ...current, pointed: undefined } : current));
      await loadRequests(openTask);
    } catch (caught) {
      signedOut(caught);
      if (openRef.current === openTask) setComposeError(caught instanceof Error ? caught.message : 'The request was not sent.');
    } finally {
      setSending(false);
    }
  };

  // Opened from the click itself, so the browser lets the window open.
  const openPreview = () => {
    const target = scopeRef.current.scope?.openPreview ?? { kind: 'window' as const };
    if (target.kind === 'external') {
      // The desktop opens the preview in the system browser; pointing needs the browser's own window.
      void client.openPreview(openTask).then(
        (ticket) => target.open(ticket.url),
        (caught: unknown) => setPreview({ status: 'failed', error: caught instanceof Error ? caught.message : 'The preview did not open.' })
      );
      return;
    }
    previewWindow.current?.release();
    previewWindow.current = openPreviewWindow({
      taskId: openTask,
      open: () => client.openPreview(openTask),
      onEvent: (event) => {
        if (openRef.current !== openTask) return;
        setPreview((current) => nextPreviewState(current, event));
        if (event.kind === 'ready' && pointWhenReady.current) previewWindow.current?.point();
        if (event.kind !== 'loading') pointWhenReady.current = false;
        // What the person pointed at goes with their next request, so the requests come forward.
        if (event.kind === 'pointed') setRequestsAsked((count) => count + 1);
      }
    });
  };

  const pointAtPreview = () => {
    if (preview.status === 'ready' && previewWindow.current) {
      previewWindow.current.point();
      return;
    }
    pointWhenReady.current = true;
    if (preview.status !== 'loading') openPreview();
  };

  const takeWheel = async () => {
    setWheel({ taskId: openTask, busy: true });
    try {
      const events = session.events();
      if (!events) throw new HubRequestError('The hub cannot be reached.', 0);
      // The lease that moved has the task read again.
      await events.takeWheel(openTask, open.task.leaseVersion);
      // Taking holds until the page is the driver's, so the step never shows enabled in between.
      await session.reload();
      setWheel(undefined);
    } catch (caught) {
      signedOut(caught);
      const error = caught instanceof Error ? caught.message : 'The wheel did not move.';
      if (caught instanceof HubRequestError && caught.status === 409) {
        // Someone took it first: name them, from the task as it is now.
        const now = (await session.reload())?.find((candidate) => candidate.taskId === openTask);
        if (now?.driver && now.driver.personId !== member?.user.id) {
          setWheel({ taskId: openTask, busy: false, lostTo: now.driver });
          return;
        }
      }
      setWheel({ taskId: openTask, busy: false, error });
    }
  };

  const driving = member && !open.removed ? teamDriving(member.user.id, member.memberships, open.task) : undefined;
  const taskKept = session.kept[openTask] ?? NO_KEPT;
  const id = () => crypto.randomUUID();
  const membership = member?.memberships.find((candidate) => candidate.organizationId === open.task.organizationId);
  const administers = Boolean(membership && membership.role !== 'member');
  const settleTask = (task: TeamTask) => setOpen((current) => (current?.taskId === task.taskId ? { ...current, task } : current));
  const keptNoteText = keptNote(taskKept, open.task.host.name);
  const keptFailureText = keptFailure(taskKept);
  return {
    taskId: openTask,
    entry: open.task,
    removed: Boolean(open.removed),
    ...(member ? { personId: member.user.id, viewerName: member.user.name || member.user.email } : {}),
    reconnecting: !session.connected,
    driving: Boolean(driving?.driving),
    canEditQueued: (instruction) => Boolean(member) && instruction.author?.personId === member!.user.id,
    canSendQueued: (instruction) => {
      const sender = messageSender(instruction);
      return !sender || (Boolean(member) && sender.personId === member!.user.id);
    },
    queuedBy: (instruction) => instruction.author && instruction.author.personId !== member?.user.id ? personName(instruction.author.displayName) : undefined,
    ...(driving?.canTakeWheel ? {
      wheel: {
        busy: wheel?.taskId === openTask && wheel.busy, pending: wheel?.taskId === openTask && wheelPending, onTake: () => void takeWheel(),
        ...(wheel?.taskId === openTask && wheel.error ? { error: wheel.error } : {}),
        // Said only while the one who took it first still drives.
        ...(wheel?.taskId === openTask && wheel.lostTo && open.task.driver?.personId === wheel.lostTo.personId ? { lostTo: wheel.lostTo.displayName } : {})
      }
    } : {}),
    ...(driving?.revoked ? { driveNote: 'Drive access removed' } : {}),
    readDirectory: async () => { await session.reload(); },
    ...(!open.removed && strandedExit(open.task, membership) === 'ARCHIVE' ? {
      onArchiveStranded: async () => settleTask(await client.archiveTask(openTask))
    } : {}),
    ...(administers && !open.removed ? {
      admin: {
        // A revoked runner's task leaves the hub at once.
        onRequestDeletion: async () => {
          const task = await client.requestDeletion(openTask);
          if (task) settleTask(task);
          else markRemoved(openTask);
        },
        onKeep: async () => settleTask(await client.keepTask(openTask))
      }
    } : {}),
    kept: {
      messages: keptMessages(taskKept),
      changes: keptChanges(taskKept),
      onDismiss: (keptId) => session.dismissKept(openTask, keptId),
      ...(keptNoteText ? { note: keptNoteText } : {}),
      ...(keptFailureText ? { failure: keptFailureText } : {})
    },
    ...(requests?.taskId === openTask ? {
      requests: {
        list: requests.list, pending: requestPending, errors: requestErrors,
        onAccept: (request, delivery) => void actOnRequest(request,
          () => client.acceptRequest(openTask, request.id, { commandId: id(), mode: delivery.mode, runId: delivery.runId })),
        onDecline: (request, reply) => void actOnRequest(request, () => client.declineRequest(openTask, request.id, reply || undefined)),
        onJudge: (request, verdict, followUp) => void actOnRequest(request, () => client.judgeRequest(openTask, request.id, {
          commandId: id(), verdict, ...(verdict === 'STILL_WRONG' && followUp ? { followUp: { id: id(), text: followUp } } : {})
        }))
      }
    } : {}),
    composer: {
      draft: requestDraft, sending, ...(composeError ? { error: composeError } : {}),
      onDraftChange: setRequestDraft, onSend: () => void sendRequest()
    },
    preview: {
      window: preview, points: (scope?.openPreview.kind ?? 'window') === 'window', onOpen: openPreview, onPoint: pointAtPreview,
      onDismissPointed: () => setPreview((current) => ({ ...current, pointed: undefined }))
    },
    requestsAsked
  };
}
