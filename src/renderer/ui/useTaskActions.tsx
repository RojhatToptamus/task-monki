import { useCallback, useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  EMPTY_REVIEW_DRAFT,
  remoteWorkNoun,
  type DecideReviewFindingRequest,
  type DecideReviewRequestItemRequest,
  type PrepareWorktreeResult,
  type WorktreeBaseOption,
  type PullRequestMergeMethod,
  type PullRequestReply,
  type RemoteProvider,
  type TaskDetailSnapshot,
  type UpdateAgentNativeSessionRequest,
  type WorkflowPhase,
  type WorktreePreparationInspection
} from '../../shared/contracts';
import type { TaskTransitionPhase } from '../../shared/collab/domain';
import type { OperationName, RemoteOperationName } from '../../shared/host/operations';
import type { TaskReviewDraft } from '../../shared/reviewDraft';
import type { ConnectionsState } from '../api/connections';
import { serves, type HostClient } from '../api/hostClient';
import { HostRequestError, isHostOffline } from '../api/hostTransports';
import { type HubHostClient } from '../api/hubHost';
import { movedBaseWords } from '../model/worktreeBase';
import { resolveModelExecutionSettings } from '../model/agentExecutionSettings';
import { deliveryProvider } from '../model/deliveryWords';
import { pushYourself } from '../model/pushYourself';
import { useGitHostLinks } from './gitHostLinks';
import { projectAgentExecutionSupport } from '../../shared/agentExecutionSupport';
import { selectConfiguredRuntimeForOperation } from '../model/runtimeReadiness';
import { runsPreview } from '../model/applicationPreviewPanel';
import { runnerAwayWords } from '../model/team';
import type { taskDetailRecords } from '../model/taskDetailRecords';
import { FILES_GONE, commandRejection, firstTurnChoice } from '../model/teamDriving';
import { PrepareWorktreeModal, RecoverWorktreeModal } from './AppOverlays';
import { failureMessage } from '../model/failureMessage';
import { failureNotice } from './failure';
import { useNotify } from './NotifyContext';
import { draftChat, hubChatHost, localChatAgents, localChatHost, useStableChatHost, type KeptWords } from './chat/chatHostBinding';
import { useWritingDesk } from './chat/writing';
import type { ChatHost } from './chat/chatHost';
import { openChatFile } from './chat/openedFile';
import { useOpenConnections } from './useConnections';
import { personName } from '../model/formatting';
import type { TaskDetailProps, TaskDriveActions } from './TaskDetail';
import { namedConnection, runtimesOnConnection, withConnectionModels } from '../model/connections';
import { runnerPicker } from '../model/runnerConnections';
import type { TeamTaskState } from './team/useTeamTask';
import { HubSessionContext } from './team/useHubSession';
import { useRunnerConnections } from './team/hubRunnerConnections';
import { useLocalWorkspace } from './local/localWorkspace';
import { useCommitIdentity } from './useCommitIdentity';
import { useGitHubYes } from './useGitHubYes';
import { useExternalCheckoutObservation } from './useExternalCheckoutObservation';
import type { HostTask } from './useHostTask';
import { useTaskDeletion } from './useTaskDeletion';
import { useTaskDraftStore, type KeptDrafts } from './useTaskDraftStore';

/** A task, by its host and its id. */
export interface TaskRef {
  hostId: string;
  taskId: string;
}

/**
 * What a task's page tells the root it is shown in: the one way an action reaches past the
 * page. A root acts on `open` and `closed` only while the task they name is still the one it shows.
 */
export type TaskPageEffect =
  /** The task changed in a way the lists show: the root reads its board again. */
  | { kind: 'changed' }
  /** Another task to show in place of `from`: an alternative a fork started. */
  | ({ kind: 'open'; from: TaskRef; tab?: 'agent' } & TaskRef)
  /** The task is gone: deleted from its page, or no longer listed. The root goes back to its lists. */
  | ({ kind: 'closed'; deleted: boolean } & TaskRef)
  /** A dialog over the task opened or closed: the root holds the rest of the window still. */
  | { kind: 'modal'; open: boolean };

/** A runner task's drafts are written once the person pauses this long: each write is a call through the hub. */
const RUNNER_DRAFT_DELAY_MS = 800;
/** How often a task's driver asks its host to warm its agent at most: the process stays up five idle minutes after each. */
const WARM_INTERVAL_MS = 60_000;
const warmedAt = new Map<string, number>();

/** Asks `warm` at most once a `WARM_INTERVAL_MS` for `key`; what it answers or refuses changes nothing on the page. */
function warmEvery(key: string, warm: () => Promise<unknown>): () => void {
  return () => {
    const now = Date.now();
    if (now - (warmedAt.get(key) ?? 0) < WARM_INTERVAL_MS) return;
    for (const [other, at] of warmedAt) if (now - at >= WARM_INTERVAL_MS) warmedAt.delete(other);
    warmedAt.set(key, now);
    void warm().catch(() => undefined);
  };
}
/** The value of before, for as long as it says the same. */
function useSame<T>(value: T): T {
  const kept = useRef({ value, seen: value });
  if (kept.current.seen !== value) {
    const { value: before } = kept.current;
    kept.current = { value: JSON.stringify(before) === JSON.stringify(value) ? before : value, seen: value };
  }
  return kept.current.value;
}

type Records = ReturnType<typeof taskDetailRecords>;

/** What `useTaskActions` gives the page: its steps and reads for `TaskDetail`, its dialog, and what last failed. */
export type TaskActions = Partial<TaskDetailProps> & Pick<TaskDetailProps, 'reviewDraft' | 'onReviewDraftChange'>;

/**
 * A runner's refusal as the person reads it: its outcome by its reason for the operation, the hub's
 * own refusal in its words. A message that carried the sender's staged files the runner no longer
 * has says the files are gone.
 */
function refusal(caught: unknown, op: OperationName, carriedFiles = false): Error {
  const runner = caught instanceof HostRequestError && caught.status === undefined;
  const words = runner && carriedFiles && caught.code === 'NOT_FOUND' ? FILES_GONE : runner ? commandRejection(caught.code, op, caught.condition) : undefined;
  return new Error(words ?? failureMessage(caught, 'That did not reach the runner.'), { cause: caught });
}

/** A refusal that says the runner is away, so what waited for it waits on. */
function runnerAway(caught: unknown): boolean {
  return caught instanceof HostRequestError && caught.code === 'HOST_OFFLINE';
}

/** A refusal for good: the task is not the runner's, or not the person's to write. */
function refusedForGood(caught: unknown): boolean {
  return caught instanceof HostRequestError && (caught.code === 'NOT_FOUND' || caught.code === 'NOT_AUTHORIZED');
}

/**
 * A task's steps on its host, bound to its client: This computer's owner's operations, with
 * their notices, refreshes and dialogs; or a runner's operations through the hub for its driver.
 * What reaches past the page goes through `onEffect`. The hook beside `TaskPage`.
 */
export function useTaskActions(client: HostClient, taskId: string, context: {
  read: HostTask;
  detail?: TaskDetailSnapshot;
  records?: Records;
  team?: TeamTaskState;
  onEffect(effect: TaskPageEffect): void | Promise<void>;
  /** Where focus goes when a dialog closes and what opened it is gone. */
  fallbackFocus: RefObject<HTMLElement | null>;
  /** The root covers the page with a dialog of its own: nothing observes the checkout meanwhile. */
  covered: boolean;
}): TaskActions {
  const { read, detail, records, team, onEffect } = context;
  const notify = useNotify();
  const workspace = useLocalWorkspace();
  const { ops } = client;
  // The task's checkout and the host's own set-up are its owner's, where the page opens the checkout itself.
  const owner = serves(client.facts, 'inspectOpenTarget');
  // A runner task's drafts are the person's own on its host, written once they pause.
  const { remote } = client as Partial<HubHostClient>;
  const writeAgentDraft = useCallback((key: string, { text }: KeptWords) => remote!.updateChat({ ...draftChat(key), draft: text }), [remote]);
  const { reviewDraftSaved } = read;
  const writeReviewDraft = useCallback(async (id: string, draft: TaskReviewDraft) => {
    await remote!.saveTaskReviewDraft({ taskId: id, draft });
    reviewDraftSaved(draft);
  }, [remote, reviewDraftSaved]);
  // While the runner is away its drafts wait as written, and nothing is said of them; the
  // session keeps those of this task's chats, for this page alone, until the runner takes them.
  const hubSession = useContext(HubSessionContext)?.session;
  const waiting = hubSession?.drafts.waiting;
  // A runner task's picker offers the person's own source there and says what it bills.
  const runnerConnections = useRunnerConnections(owner ? undefined : hubSession, client.facts.hostId);
  const keptFor = <T,>(drafts: Map<string, T> | undefined): KeptDrafts<T> | undefined => {
    if (!drafts || !remote) return undefined;
    const host = `${client.facts.hostId}/`;
    return {
      all: () => [...drafts].flatMap(([key, value]) => (
        key === `${host}${taskId}` || key.startsWith(`${host}${taskId}/`) ? [[key.slice(host.length), value] as const] : [])),
      keep: (key, value) => drafts.set(`${host}${key}`, value),
      written: (key, value) => {
        if (drafts.get(`${host}${key}`) === value) drafts.delete(`${host}${key}`);
      },
      drop: (key) => drafts.delete(`${host}${key}`)
    };
  };
  const draftOptions = { delayMs: RUNNER_DRAFT_DELAY_MS, held: client.facts.presence.state !== 'ONLINE', waits: runnerAway, refused: refusedForGood };
  const keptAgent = keptFor(waiting?.agent);
  const keptReview = keptFor(waiting?.review);
  const runnerDrafts = {
    agent: useTaskDraftStore(writeAgentDraft, { ...draftOptions, ...(keptAgent ? { kept: keptAgent } : {}) }),
    review: useTaskDraftStore(writeReviewDraft, { ...draftOptions, ...(keptReview ? { kept: keptReview } : {}) })
  };
  const effects = useRef(onEffect);
  effects.current = onEffect;

  // Steps in flight, so observing an external checkout waits for them.
  const pending = useRef(0);
  const track = useCallback(async <T,>(work: () => Promise<T>): Promise<T> => {
    pending.current += 1;
    try { return await work(); }
    finally { pending.current -= 1; }
  }, []);
  /**
   * A step with no surface of its own failed: said in a toast. Every other step's failure goes back to
   * the control that took it (DESIGN.md 6.5). With no host to answer, the engine's screen says it.
   */
  const reportActionError = (caught: unknown, fallback: string) => {
    const { message, action } = failureNotice(caught, fallback);
    if (!isHostOffline(caught)) notify(message, 'error', action);
  };
  /**
   * The task read again, which ends the step: what it changed shows there. The lists that show the task
   * are read beside it, and say their own failure; a step does not wait for them, so the page's next
   * press is never refused by a step whose result already shows.
   */
  const refresh = async () => {
    void effects.current({ kind: 'changed' });
    await read.refresh();
  };

  // Preparing the task's worktree: the base it is prepared on, chosen in a dialog the page holds.
  const [worktreePreparation, setWorktreePreparation] = useState<{
    inspection: WorktreePreparationInspection;
    returnFocus: HTMLElement | null;
    selectedBaseRef?: string;
    busy: boolean;
    error?: string;
  }>();
  const [preparing, setPreparing] = useState(false);
  const preparation = useRef({ generation: 0, inFlight: false, submitting: false });
  useEffect(() => () => { preparation.current.generation += 1; }, []);

  const deletion = useTaskDeletion(ops, {
    track,
    onError: reportActionError,
    onDeleted: async () => { await effects.current({ kind: 'closed', deleted: true, hostId: client.facts.hostId, taskId }); }
  });

  const commitIdentity = useCommitIdentity(ops);
  const gitHubYes = useGitHubYes(client);

  const task = records?.task;
  const run = records?.run;
  const runs = records?.runs ?? [];
  const worktree = records?.worktree;
  const modalOpen = Boolean(worktreePreparation || deletion.open || commitIdentity.open || gitHubYes.open);
  // A branch the person pushes in a terminal is read again as they come back, as their own checkout is.
  const links = useGitHostLinks();
  const personPushes = Boolean(records && pushYourself({
    server: client.facts.server, task: records.task, repository: detail?.repository, worktree, gitSnapshot: records.gitSnapshot, check: records.deliveryCheck,
    links: links?.statuses, hasPullRequest: Boolean(records.pullRequest)
  })?.command);
  useExternalCheckoutObservation({
    taskId: owner && (worktree?.ownership === 'EXTERNAL' || personPushes) ? task?.id : undefined,
    paused: context.covered || modalOpen || runs.some((candidate) =>
      ['QUEUED', 'STARTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT', 'INTERRUPTING'].includes(candidate.status)),
    isActionPending: () => pending.current > 0,
    observe: (id) => ops.refreshEvidence({ taskId: id }),
    refresh,
    onError: (caught) => {
      // Observing a checkout that is already known to be missing only checks
      // whether it came back; the task page states that it is missing.
      if (worktree && worktree.status !== 'PRESENT') return;
      reportActionError(caught, 'The checkout could not be read.');
    }
  });

  const previewSteps = runsPreview({ owner, driving: Boolean(team?.driving) }, client.facts.previewApproval);

  /**
   * A base that moved or went before its preparation: the base dialog again, read anew, the same
   * branch chosen where it is still there, saying what changed.
   */
  const askAfterMovedBase = async (taskId: string, base: WorktreeBaseOption, result: Partial<PrepareWorktreeResult>, returnFocus: HTMLElement | null) => {
    const read = 'inspection' in result && result.inspection ? result.inspection : await ops.inspectWorktreePreparation({ taskId });
    if (read.mode !== 'CREATE') throw new Error('The worktree is ready already.');
    const retained = read.bases.find((candidate) => candidate.refName === base.refName);
    const next = retained ?? read.bases.find((candidate) => candidate.current) ?? read.bases[0];
    setWorktreePreparation({
      inspection: read,
      returnFocus,
      selectedBaseRef: next?.refName,
      busy: false,
      error: movedBaseWords(base, retained, 'prepare it')
    });
  };

  /**
   * Asks which base to prepare the worktree on, or prepares it again where it was: on This computer
   * its branches, on a runner its remote's. With `ask: false` it prepares the default base at
   * once (Start implementation), and asks only where that base moved; its failure goes to the step.
   * Through a hub a preparation answers only how it went, so a base that moved is read again.
   * Resolves whether the worktree is ready.
   */
  const prepareWorktree = async (id: string, { ask = true }: { ask?: boolean } = {}): Promise<boolean> => {
    if (preparation.current.inFlight) return false;
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const generation = ++preparation.current.generation;
    preparation.current.inFlight = true;
    setPreparing(true);
    const current = () => preparation.current.generation === generation;
    try {
      const inspection = await ops.inspectWorktreePreparation({ taskId: id });
      if (!current()) return false;
      const selectedBase = inspection.mode === 'CREATE' ? inspection.bases.find((candidate) => candidate.current) ?? inspection.bases[0] : undefined;
      if (!ask && selectedBase) {
        const result = await track(() => ops.prepareWorktree({ taskId: id, intent: 'CREATE', baseRef: selectedBase.refName, expectedBaseSha: selectedBase.sha }));
        if (result.outcome === 'PREPARED' || result.outcome === 'BASE_ALREADY_BOUND') {
          await refresh();
          return true;
        }
        if (current()) await askAfterMovedBase(id, selectedBase, result, returnFocus);
        return false;
      }
      if (current()) setWorktreePreparation({ inspection, returnFocus, selectedBaseRef: selectedBase?.refName, busy: false });
      return false;
    } catch (caught) {
      if (!ask) throw caught;
      if (current()) reportActionError(caught, 'Failed to prepare worktree.');
      return false;
    } finally {
      if (current()) {
        preparation.current.inFlight = false;
        setPreparing(false);
      }
    }
  };

  /** Restores a missing managed worktree at its recorded commit. The Preview block states the consent, so no dialog asks. */
  const restoreWorktree = async (id: string) => {
    if (preparation.current.inFlight) return;
    const generation = ++preparation.current.generation;
    preparation.current.inFlight = true;
    setPreparing(true);
    try {
      const result = await track(() => ops.prepareWorktree({ taskId: id, intent: 'RECOVER' }));
      // Restored, or already bound, the worktree shows in place: no toast (DESIGN.md 6.5).
      if (result.outcome === 'PREPARED' || result.outcome === 'BASE_ALREADY_BOUND') {
        await refresh();
      } else {
        reportActionError(new Error('The branch moved. Choose a base on the Overview.'), 'Failed to restore the worktree.');
      }
    } catch (caught) {
      reportActionError(caught, 'Failed to restore the worktree.');
    } finally {
      if (preparation.current.generation === generation) {
        preparation.current.inFlight = false;
        setPreparing(false);
      }
    }
  };

  const confirmWorktreePreparation = async () => {
    const pendingPreparation = worktreePreparation;
    if (!pendingPreparation || pendingPreparation.busy || preparation.current.submitting) return;
    const selectedBase = pendingPreparation.inspection.mode === 'CREATE'
      ? pendingPreparation.inspection.bases.find((candidate) => candidate.refName === pendingPreparation.selectedBaseRef)
      : undefined;
    if (pendingPreparation.inspection.mode === 'CREATE' && !selectedBase) return;
    const generation = preparation.current.generation;
    preparation.current.submitting = true;
    setWorktreePreparation({ ...pendingPreparation, busy: true, error: undefined });
    try {
      const result: Partial<PrepareWorktreeResult> & Pick<PrepareWorktreeResult, 'outcome'> = await track(() => ops.prepareWorktree(selectedBase
        ? { taskId: pendingPreparation.inspection.taskId, intent: 'CREATE', baseRef: selectedBase.refName, expectedBaseSha: selectedBase.sha }
        : { taskId: pendingPreparation.inspection.taskId, intent: 'RECOVER' }));
      if (generation !== preparation.current.generation) return;
      // Prepared, or already bound, the worktree shows in place: no toast (DESIGN.md 6.5).
      if (result.outcome === 'PREPARED' || result.outcome === 'BASE_ALREADY_BOUND') {
        setWorktreePreparation(undefined);
        await refresh();
        return;
      }
      if (!selectedBase) throw new Error('Task Monki could not restore the worktree.');
      await askAfterMovedBase(pendingPreparation.inspection.taskId, selectedBase, result, pendingPreparation.returnFocus);
    } catch (caught) {
      if (generation === preparation.current.generation) {
        setWorktreePreparation({ ...pendingPreparation, busy: false, error: failureMessage(caught, 'Could not prepare the worktree.') });
      }
    } finally {
      if (generation === preparation.current.generation) preparation.current.submitting = false;
    }
  };
  const cancelPreparation = () => {
    preparation.current.generation += 1;
    setWorktreePreparation(undefined);
  };
  const taskTitle = task?.title ?? 'Selected task';
  const modal = worktreePreparation?.inspection.mode === 'CREATE' ? (
    <PrepareWorktreeModal
      inspection={worktreePreparation.inspection}
      returnFocus={worktreePreparation.returnFocus}
      taskTitle={taskTitle}
      selectedBaseRef={worktreePreparation.selectedBaseRef}
      busy={worktreePreparation.busy}
      error={worktreePreparation.error}
      onSelectBase={(selectedBaseRef) => setWorktreePreparation((current) => (current ? { ...current, selectedBaseRef, error: undefined } : current))}
      onCancel={cancelPreparation}
      onConfirm={() => void confirmWorktreePreparation()}
      fallbackReturnFocusRef={context.fallbackFocus}
    />
  ) : worktreePreparation?.inspection.mode === 'RECOVER' ? (
    <RecoverWorktreeModal
      inspection={worktreePreparation.inspection}
      returnFocus={worktreePreparation.returnFocus}
      taskTitle={taskTitle}
      busy={worktreePreparation.busy}
      error={worktreePreparation.error}
      onCancel={cancelPreparation}
      onConfirm={() => void confirmWorktreePreparation()}
      fallbackReturnFocusRef={context.fallbackFocus}
    />
  ) : commitIdentity.dialog(context.fallbackFocus) ?? gitHubYes.dialog(context.fallbackFocus) ?? deletion.dialog(context.fallbackFocus);

  const localCatalog = workspace?.catalog;
  const { connections, connectionCatalogs, activeConnections, discoverModels: discover, usualAgent: usual } = workspace ?? {};
  const localAgents = useMemo<ChatHost['agents']>(() => (owner ? localChatAgents({ catalog: localCatalog, connections, connectionCatalogs, activeConnections, discover, usual }) : undefined),
    [owner, localCatalog, connections, connectionCatalogs, activeConnections, discover, usual]);
  // Each read of the task brings them anew: the same ones are the same, so nothing of the chat starts again.
  const runnerAgents = useSame(read.content?.kind === 'FULL' ? read.content.agents : undefined);
  const hubAgents = useMemo<ChatHost['agents']>(() => {
    if (owner || !runnerAgents) return undefined;
    const picker = runnerPicker(runnerAgents, runnerConnections);
    return { models: picker.models ?? [], runtimes: picker.runtimes ?? [], ...(picker.connections ? { connections: picker.connections } : {}),
      ...(picker.connectionCatalogs ? { connectionCatalogs: picker.connectionCatalogs } : {}), ...(picker.activeConnections ? { activeConnections: picker.activeConnections } : {}) };
  }, [owner, runnerAgents, runnerConnections]);
  const appDesk = useWritingDesk();
  const words = owner ? workspace?.agentDrafts : runnerDrafts.agent;
  // What is written for a runner goes with the session it was written in.
  const writes = { desk: owner ? appDesk : hubSession?.drafts.desk ?? appDesk, hostId: client.facts.hostId, ...(words ? { words } : {}) };
  const openConnections = useOpenConnections();
  const keptMessages = useSame(team?.kept.messages);
  const awayWords = owner ? undefined : runnerAwayWords({ name: client.facts.name, ...client.facts.presence });
  const chatHost = !detail ? undefined : owner ? localChatHost({
    client, taskId, detail, writes, agents: localAgents, agentsReading: Boolean(workspace?.agentsReading), refresh, track,
    warm: warmEvery(`${client.facts.hostId}:${taskId}`, () => ops.warmTask({ taskId })),
    openChat: (id) => void effects.current({ kind: 'open', from: { hostId: client.facts.hostId, taskId }, hostId: client.facts.hostId, taskId: id, tab: 'agent' }),
    ...(worktree?.status === 'PRESENT' && !client.facts.server ? {
      openFile: (file) => void openChatFile(client, { taskId, worktreeId: worktree.id, folder: worktree.worktreePath }, file)
        .catch((caught: unknown) => reportActionError(caught, 'The file could not be opened.'))
    } : {}),
    ...(openConnections ? { signIn: () => openConnections(detail.chats.find((chat) => chat.id === taskId)?.settings?.runtimeId ?? detail.task.runtimeId) } : {})
  }) : read.content?.kind === 'FULL' ? hubChatHost({
    client: client as HubHostClient, taskId, detail, driving: Boolean(team?.driving), writes, agents: hubAgents, refresh: read.refresh,
    ...(awayWords ? { away: awayWords } : {}),
    ...(team?.entry.driver && !team.driving ? { answersWith: `Waiting for ${personName(team.entry.driver.displayName)}` } : {}),
    ...(team ? { mayChange: team.mayChange } : {}),
    ...(team?.driving ? { kept: { keeps: `Sends when ${client.facts.name} is back`, ...(keptMessages?.length ? { kept: keptMessages } : {}), onDismissKept: team.kept.onDismiss } } : {}),
    choice: (chosen) => (chosen ? firstTurnChoice(chosen, detail.task.runtimeId) : undefined),
    warm: warmEvery(`${client.facts.hostId}:${taskId}`, () => (client as HubHostClient).remote.warmTask({ taskId })),
    command: async (op, step, carriesFiles) => {
      try {
        return await step();
      } catch (caught) {
        throw refusal(caught, op as OperationName, Boolean(carriesFiles));
      }
    }
  }) : undefined;
  const chat = useStableChatHost(chatHost);

  const error = read.error;
  if (!owner) {
    return runnerActions(client as HubHostClient, taskId, {
      read, team, error, notify, reportActionError, drafts: runnerDrafts, onEffect: (effect) => effects.current(effect),
      ...(runnerConnections ? { connections: runnerConnections } : {}),
      preparation: { modal, pending: preparing, onPrepare: prepareWorktree, onRestore: restoreWorktree },
      ...(records ? { records } : {}), ...(previewSteps ? { previews: true } : {}), ...(chat ? { chat } : {})
    });
  }

  // The owner's steps on This computer: with their notices, and the task and the lists read again after.
  const settings = workspace?.settings ?? DEFAULT_TASK_MANAGER_APP_SETTINGS;
  const catalog = workspace?.catalog;
  const disabled = new Set(settings.disabledRuntimeIds);
  const enabledRuntimes = catalog?.runtimes.filter((runtime) => !disabled.has(runtime.preflight.runtime.id)) ?? [];
  const enabledIds = new Set(enabledRuntimes.map((runtime) => runtime.preflight.runtime.id));
  const runtimeModels = catalog?.models ?? [];
  const enabledRuntimeModels = runtimeModels.filter((model) => enabledIds.has(model.runtimeId));
  // A review runs on the task session's connection: on the task's runtime, it waits on that
  // connection's own readiness, not on the runtime's own login's.
  const sessionConnection = task ? namedConnection(workspace?.connections, task.runtimeId,
    records?.conversations.task.sessions.find((session) => session.id === records.run?.sessionId)?.connectionId ?? task.agentSettings.connectionId,
    workspace?.activeConnections) : undefined;
  const reviewSelection = selectConfiguredRuntimeForOperation(runtimesOnConnection(enabledRuntimes, sessionConnection, workspace?.connectionCatalogs),
    settings.reviewRuntimeId ?? task?.runtimeId, 'REVIEW');
  const reviewRuntime = reviewSelection.runtime;
  const taskAgent = settings.reviewRuntimeId ? undefined : enabledRuntimes.find((runtime) => runtime.preflight.runtime.id === task?.runtimeId);
  const cannotReview = taskAgent && !projectAgentExecutionSupport(taskAgent.preflight.capabilities, 'REVIEW').supported;
  // The review runs on the model chosen in Settings › Review, else on the task's own
  // model when it reviews on the task's runtime.
  const reviewRuntimeId = reviewRuntime?.preflight.runtime.id ?? settings.reviewRuntimeId ?? task?.runtimeId ?? settings.defaultRuntimeId;
  const reviewTaskModel = !settings.reviewModel && task?.runtimeId === reviewRuntimeId ? task.agentSettings : undefined;
  const reviewExecutionSettings = resolveModelExecutionSettings(
    enabledRuntimeModels,
    settings.reviewModel ?? reviewTaskModel?.model ?? settings.defaultModel,
    settings.reviewReasoningEffort ?? reviewTaskModel?.reasoningEffort,
    reviewRuntimeId,
    settings.reviewModelProvider ?? reviewTaskModel?.modelProvider
  );
  const findRun = (runId: string) => {
    const found = runs.find((candidate) => candidate.id === runId);
    if (!found) throw new Error('Run not found.');
    return found;
  };

  const transitionTask = async (id: string, toPhase: WorkflowPhase) => {
    await track(() => ops.transitionTask({ taskId: id, toPhase }));
    // A move shows on the page; an archived task leaves the lists, out of view (DESIGN.md 6.5),
    // and Undo reopens it where it was.
    if (toPhase === 'ARCHIVED') {
      notify('Task archived.', 'success', { label: 'Undo', onSelect: () => void reopenTask(id).catch((caught: unknown) => reportActionError(caught, 'Could not reopen the task.')) });
    }
    await refresh();
  };
  // The host returns it to the phase it was archived from; the page shows it there.
  const reopenTask = async (id: string) => {
    await track(() => ops.reopenTask({ taskId: id }));
    await refresh();
  };

  // What the task's delivery steps report is in its platform's words, as its page reads them.
  const platform = (): RemoteProvider => (task ? deliveryProvider(task, detail?.repository) : 'GITHUB');
  const delivery = deliveryActions(ops, taskId, {
    run: (_op, work, byPage) => track(() => (byPage ? work() : gitHubYes.run(() => commitIdentity.run(work)))), refresh, notify, platform, server: client.facts.server
  });

  const readArtifact = (artifactId: string) => ops.readArtifact({ artifactId, taskId });

  const reviewDrafts = workspace?.reviewDrafts;
  const drive: TaskDriveActions = {
    onCancel: async (runId) => {
      await track(() => ops.cancelRun({ runId }));
      await refresh();
    },
    onReview: async (runId) => {
      const found = runId ? findRun(runId) : undefined;
      if (!task) throw new Error('Run not found.');
      await track(() => ops.startReview({ taskId: found?.taskId ?? task.id, runId, settings: reviewExecutionSettings }));
      await refresh();
    },
    // Dismissing or restoring a finding records a decision on the current review.
    onDecideReviewFinding: async (input: DecideReviewFindingRequest) => {
      await ops.decideReviewFinding(input);
      await refresh();
    },
    ...delivery.drive,
    onTransition: transitionTask,
    onReopen: reopenTask
  };

  return {
    drive,
    ...(read.earlier ? { earlier: read.earlier } : {}),
    ...(error ? { error } : {}),
    ...(modal ? { modal } : {}),
    ...(chat ? { chat } : {}),
    reviewDraft: reviewDrafts?.values[taskId] ?? task?.reviewDraft ?? EMPTY_REVIEW_DRAFT,
    ...(reviewDrafts?.errors[taskId] ? { reviewDraftError: reviewDrafts.errors[taskId] } : {}),
    onReviewDraftChange: (draft) => reviewDrafts?.save(taskId, draft),
    ...(task ? { runtimeState: catalog?.runtimes.find((runtime) => runtime.preflight.runtime.id === task.runtimeId) } : {}),
    // The task's picker and Ask group models by This computer's connections, each with its own.
    models: workspace?.connections ? withConnectionModels(runtimeModels, workspace.connectionCatalogs) : runtimeModels,
    runtimes: catalog?.runtimes ?? [],
    ...(workspace?.connections ? { connections: workspace.connections } : {}),
    ...(workspace?.connectionCatalogs ? { connectionCatalogs: workspace.connectionCatalogs } : {}),
    ...(workspace?.activeConnections ? { activeConnections: workspace.activeConnections } : {}),
    ...(workspace?.agentsReading ? { agentsReading: true } : task && !reviewRuntime ? { reviewDisabledReason: cannotReview ? 'This task\'s agent cannot review. Choose one for reviews in Settings › Models.' : reviewSelection.unavailableReason } : {}),
    server: detail?.agentServers.find((candidate) => candidate.id === run?.serverInstanceId),
    postRunEvidencePendingRunIds: detail?.postRunEvidencePendingRunIds,
    previewProposals: { ops, track, refresh },
    worktreePreparationPending: preparing,
    onPrepareWorktree: prepareWorktree,
    onRestoreWorktree: restoreWorktree,
    ...(chat?.runSetup ? { onRunWorktreeSetup: (_id, intent) => chat.runSetup!(intent) } : {}),
    // Chosen in a menu, which closes: its failure has no surface of its own.
    onRemoveWorktree: (id) => {
      track(() => ops.removeWorktree({ taskId: id })).then(async () => {
        notify('Worktree removed.', 'success', { label: 'Undo', onSelect: () => void restoreWorktree(id) });
        await refresh();
      }, (caught: unknown) => reportActionError(caught, 'Could not remove the worktree.'));
    },
    onListExistingWorktrees: ops.listExistingWorktrees,
    onReconnectWorktree: async (id, worktreePath) => {
      await track(() => ops.reconnectWorktree({ taskId: id, worktreePath }));
      await refresh();
    },
    onUpdateWorktreeComparison: async (id, baseRef) => {
      await track(() => ops.updateWorktreeComparison({ taskId: id, baseRef }));
      await refresh();
    },
    onUpdateAgentNativeSession: async (input: UpdateAgentNativeSessionRequest) => {
      await track(() => ops.updateAgentNativeSession(input));
      await Promise.all([workspace?.refreshCatalog(), refresh()]);
      notify('Saved.', 'success');
    },
    ...delivery.steps,
    // A runner writes the description itself, with who stands behind it.
    onReadPullRequestDescription: async () => (await ops.readPullRequestDescription({ taskId })).description,
    // A runner commits without showing it: no hub relays what its folder holds.
    onReadPendingCommit: () => track(() => commitIdentity.run(() => ops.readPendingCommit({ taskId }))),
    // Only an external checkout's page observes it again: This computer's alone.
    onRefreshEvidence: () => delivery.step('refreshEvidence', () => ops.refreshEvidence({ taskId })),
    // Refused because the file changed, the engine has read the files again, and the page shows them.
    onRevertChange: (input) => track(() => ops.revertChange(input)).finally(refresh),
    onUndoRevert: async (input) => { await track(() => ops.undoRevert(input)).finally(refresh); },
    onReadArtifact: readArtifact,
    // Archive is chosen in a menu, which closes: its failure has no surface of its own.
    onArchive: (id) => { transitionTask(id, 'ARCHIVED').catch((caught: unknown) => reportActionError(caught, 'Could not archive the task.')); },
    onRequestDelete: (id) => { void deletion.request(id); },
    onRename: async (id, title) => {
      await track(() => ops.renameTask({ taskId: id, title })).catch((caught: unknown) => reportActionError(caught, 'Could not rename the task.'));
      await refresh();
    }
  };
}

/**
 * A runner task's steps through the hub. Its driver gets This computer's owner's steps on the
 * runner's operations: the composer with its files, Retry and Fork, the prompt before the first
 * turn, the worktree's preparation, Debug's provider steps, and, where its operator lets drivers
 * start previews, the Preview's. Everyone who reads the repository keeps their own drafts
 * on the runner, asks in Ask on their own threads, and reads the task's files and Debug's provider
 * messages. A teammate who reads no code is given none of it. While the runner is
 * away, each step waits in place, saying so.
 */
function runnerActions(
  client: HubHostClient, taskId: string,
  context: {
    read: HostTask; team?: TeamTaskState; error?: string; notify: ReturnType<typeof useNotify>; records?: Records; chat?: ChatHost;
    previews?: boolean; drafts: { review: ReturnType<typeof useTaskDraftStore<TaskReviewDraft>> };
    /** The person's own connections on the runner, with the team's account beside them; undefined until read. */
    connections?: ConnectionsState;
    /** Preparing the worktree from a branch of the remote, through the page's own dialog. */
    preparation: { modal: TaskActions['modal']; pending: boolean; onPrepare(taskId: string, options?: { ask?: boolean }): Promise<boolean>; onRestore(taskId: string): Promise<void> };
    onEffect(effect: TaskPageEffect): void | Promise<void>; reportActionError(caught: unknown, fallback: string): void;
  }
): TaskActions {
  const { read, team, notify, records, drafts } = context;
  const { remote } = client;
  const full = read.content?.kind === 'FULL' ? read.content : undefined;
  const task = records?.task;
  const held = runnerAwayWords({ name: client.facts.name, ...client.facts.presence });
  /** One of the person's steps, as the runner's operation: what it did not apply is the step's error. */
  const command = async <T,>(op: OperationName, step: () => Promise<T>): Promise<T> => {
    try {
      return await step();
    } catch (caught) {
      throw refusal(caught, op);
    }
  };
  // Delivery is This computer's flow on the runner's operations: the same steps, notices and dialogs.
  const delivery = team?.driving ? deliveryActions(client.ops, taskId, {
    run: command, refresh: read.refresh, notify, platform: () => 'GITHUB'
  }) : undefined;
  /** A step the page shows the outcome of: done once the page has read the task again. */
  const commandAndRead = async (op: RemoteOperationName, step: () => Promise<unknown>) => {
    await command(op, step);
    await read.refresh();
  };
  const reopen = () => commandAndRead('reopenTask', () => remote.reopenTask({ taskId }));
  const drive: TaskDriveActions | undefined = team?.driving ? {
    onCancel: (runId) => command('cancelRun', () => remote.cancelRun({ taskId, runId })),
    // A live step that resolved was applied, so it is confirmed as This computer confirms it.
    onReview: () => commandAndRead('startReview', () => remote.startReview({ taskId })),
    onDecideReviewFinding: ({ taskId: _task, ...decision }) => commandAndRead('decideReviewFinding', () => remote.decideReviewFinding({ taskId, ...decision })),
    onTransition: async (_task, toPhase) => {
      await commandAndRead('transitionTask', () => remote.transitionTask({ taskId, toPhase: toPhase as TaskTransitionPhase }));
      // Undo reopens it where it was: the runner reads where that is.
      if (toPhase === 'ARCHIVED') {
        notify('Task archived.', 'success', { label: 'Undo', onSelect: () => void reopen().catch((caught: unknown) => context.reportActionError(caught, 'Could not reopen the task.')) });
      }
    },
    onReopen: () => reopen(),
    ...delivery!.drive
  } : undefined;
  const readArtifact = (artifactId: string) => client.ops.readArtifact({ taskId, artifactId });
  return {
    ...(team ? { team } : {}),
    safe: read.content?.kind === 'SAFE',
    ...(context.error ? { error: context.error } : {}),
    ...(drive ? { drive } : {}),
    ...(read.earlier ? { earlier: read.earlier } : {}),
    ...(context.chat ? { chat: context.chat } : {}),
    reviewDraft: drafts.review.values[taskId] ?? task?.reviewDraft ?? EMPTY_REVIEW_DRAFT,
    ...(drafts.review.errors[taskId] ? { reviewDraftError: drafts.review.errors[taskId] } : {}),
    onReviewDraftChange: (draft) => drafts.review.save(taskId, draft),
    onReadArtifact: readArtifact,
    ...(drive ? {
      ...(context.preparation.modal ? { modal: context.preparation.modal } : {}),
      worktreePreparationPending: context.preparation.pending,
      onPrepareWorktree: context.preparation.onPrepare,
      onRunWorktreeSetup: (_id: string, intent: 'RUN' | 'SKIP') => commandAndRead('runWorktreeSetup', () => remote.runWorktreeSetup({ taskId, intent })),
      onRestoreWorktree: context.preparation.onRestore,
      onUpdateAgentNativeSession: (input: UpdateAgentNativeSessionRequest) => commandAndRead('updateAgentNativeSession',
        () => remote.updateAgentNativeSession({ taskId, sessionId: input.sessionId, controlId: input.controlId, value: input.value, revision: input.revision }))
    } : {}),
    ...(records && context.previews ? { previewProposals: { ops: client.ops, refresh: read.refresh } } : {}),
    // The runner's picker, as New task builds it from the runner's catalog.
    ...(full?.agents ? runnerPicker(full.agents, context.connections) : {}),
    ...(full?.summaryRunIds ? { summaryRunIds: full.summaryRunIds } : {}),
    // The person's own setting, live on the runner as a draft is, held while it is away.
    ...(full ? {
      sharing: {
        shared: full.sharing ?? false, ...(held ? { held } : {}),
        onChange: (shared: boolean) => commandAndRead('setConversationSharing', () => remote.setConversationSharing({ taskId, shared }))
      }
    } : {}),
    ...(full?.requesters ? { deliveryRequesters: full.requesters } : {}),
    ...(full?.authorship ? { deliveryAuthorship: full.authorship } : {}),
    ...delivery?.steps
  };
}

/**
 * A task's delivery steps on its host, one flow for This computer and a runner: the commit,
 * Create draft PR and Push update, reading the pull request again, and the steps on it, each one
 * call of the host's operation with the page's notices and refreshes. `run` sends it: tracked on This
 * computer, and through the hub, where a refusal reads as the runner's words, for a runner task's driver.
 */
function deliveryActions(ops: HostClient['ops'], taskId: string, host: {
  /** `byPage`: the page takes it by itself. */
  run<T>(op: OperationName, work: () => Promise<T>, byPage?: boolean): Promise<T>;
  refresh(): Promise<unknown>;
  notify: ReturnType<typeof useNotify>;
  platform(): RemoteProvider;
  /** A person's server: only the app speaks to GitHub for it, so what it does not do there is left to GitHub's page. */
  server?: boolean | undefined;
}) {
  const { run, refresh, notify, platform } = host;
  /** A step on the pull request, read again after; its failure goes back to the control that took it. */
  const step = async (op: OperationName, work: () => Promise<unknown>, done?: string, byPage?: boolean) => {
    await run(op, work, byPage);
    if (done) notify(done, 'success');
    await refresh();
  };
  const drive: Pick<TaskDriveActions, 'onCreatePullRequest' | 'onRefreshGitHub' | 'onDecideReviewRequestItem'> = {
    // Accepting the agent's answer to a request item, or reopening it, records the person's decision.
    onDecideReviewRequestItem: async (input: DecideReviewRequestItemRequest) => {
      await run('decideReviewRequestItem', () => ops.decideReviewRequestItem({ ...input, taskId }));
      await refresh();
    },
    onCreatePullRequest: async (_id, input) => {
      await run('createPullRequest', () => ops.createPullRequest({ taskId, ...input }));
      // Only the creation dialog names a pull request; without a title it is Push update.
      if (!input?.title) notify('Pushed.', 'success');
      else notify(`Draft ${remoteWorkNoun(platform(), 'PULL_REQUEST')} created.`, 'success');
      await refresh();
    },
    onRefreshGitHub: (_id, byPage) => step('refreshGitHub', () => ops.refreshGitHub({ taskId }), undefined, byPage)
  };
  const steps: Pick<TaskDetailProps, 'onCreateDeliveryCommit' | 'onReadPullRequestCheckLogs' | 'onMergePullRequestUpdate' | 'onSyncPullRequest'> = {
    // A commit on the way to another step shows in that step.
    onCreateDeliveryCommit: (_id, commit, onward) => step('createDeliveryCommit', () => ops.createDeliveryCommit({ taskId, ...(commit ? { commit } : {}) }), onward ? undefined : 'Committed.'),
    // A task opened from a pull request moves to its head, with the pull request read again.
    onSyncPullRequest: () => step('syncPullRequest', () => ops.syncPullRequest({ taskId })),
    onReadPullRequestCheckLogs: () => run('readPullRequestCheckLogs', () => ops.readPullRequestCheckLogs({ taskId })),
    // The files a merge stops on feed the agent's instruction, so a failure stops that step; a
    // reading that fails after the merge does not.
    onMergePullRequestUpdate: async (_id, from, committed) => {
      const update = await run('mergePullRequestUpdate', () => ops.mergePullRequestUpdate({ taskId, from, ...(committed ? { committed } : {}) }));
      await refresh().catch(() => undefined);
      return update;
    }
  };
  /** The person's own steps on the pull request beyond delivering it. */
  const memberSteps: Pick<TaskDetailProps,
    | 'onMarkPullRequestReady' | 'onReadPullRequestMergeOptions' | 'onMergePullRequest' | 'onReplyToPullRequest' | 'onResolvePullRequestDiscussion'
    | 'onRerunPullRequestChecks'
  > = {
    onMarkPullRequestReady: () => step('markPullRequestReady', () => ops.markPullRequestReady({ taskId })),
    onReadPullRequestMergeOptions: () => run('readPullRequestMergeOptions', () => ops.readPullRequestMergeOptions({ taskId })),
    // The merge dialog shows its own failure and keeps its choices for another try.
    onMergePullRequest: async (_id, method: PullRequestMergeMethod, expectedHeadSha: string, deleteBranch: boolean) => {
      try {
        await run('mergePullRequest', () => ops.mergePullRequest({ taskId, method, expectedHeadSha, deleteBranch }));
      } finally {
        await refresh();
      }
    },
    onReplyToPullRequest: async (_id, replies: PullRequestReply[], reviewers: string[]) => {
      try {
        const result = await run('replyToPullRequest', () => ops.replyToPullRequest({ taskId, replies, requestReviewFrom: reviewers }));
        // The replies land on the platform, out of view, so a toast says they did.
        if (result.posted > 0 || result.requested.length > 0) {
          const posted = result.posted > 0 ? `Posted ${result.posted} ${result.posted === 1 ? 'reply' : 'replies'}` : '';
          const asked = result.requested.length > 0 ? `asked ${result.requested.map((name) => `@${name}`).join(' and ')} to review again` : '';
          const message = [posted, asked].filter(Boolean).join(' and ');
          notify(`${message.charAt(0).toUpperCase()}${message.slice(1)}.`, 'success');
        }
        return result;
      } finally {
        await refresh();
      }
    },
    // The thread shows its own failure where it was clicked; the change reads back with the pull request.
    onResolvePullRequestDiscussion: async (_id, discussionId, resolved) => {
      try {
        await run('resolvePullRequestDiscussion', () => ops.resolvePullRequestDiscussion({ taskId, discussionId, resolved }));
      } finally {
        await refresh();
      }
    },
    // The checks run again on the platform, out of view, so a toast says they started.
    onRerunPullRequestChecks: async () => {
      const result = await run('rerunPullRequestChecks', () => ops.rerunPullRequestChecks({ taskId }));
      notify(`Running ${result.started === 1 ? 'the failed check' : 'the failed checks'} again.`, 'success');
      await refresh();
    }
  };
  return { drive, steps: host.server ? steps : { ...steps, ...memberSteps }, step };
}
