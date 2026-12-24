import { useCallback, useContext, useEffect, useRef, useState, type RefObject } from 'react';
import {
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  EMPTY_REVIEW_DRAFT,
  remoteWorkNoun,
  type AgentExecutionSettings,
  type AgentInteractionDecision,
  type AgentRetryStrategy,
  type DecideReviewFindingRequest,
  type DecideReviewRequestItemRequest,
  type InstructionAttachments,
  type InteractionRequestRecord,
  type PrepareWorktreeResult,
  type WorktreeBaseOption,
  type PullRequestMergeMethod,
  type PullRequestReply,
  type RemoteProvider,
  type ReviewRequestRecord,
  type SideQuestionModelChoice,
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
import { attachmentBatchCall, readRemoteAttachment, type HubHostClient } from '../api/hubHost';
import { resolveModelExecutionSettings, selectModel } from '../model/agentExecutionSettings';
import { deliveryProvider } from '../model/deliveryWords';
import { pushYourself } from '../model/pushYourself';
import { useGitHostLinks } from './gitHostLinks';
import { selectConfiguredRuntimeForOperation } from '../model/runtimeReadiness';
import { runsPreview } from '../model/applicationPreviewPanel';
import { appendToDraft } from '../model/sideQuestions';
import { runnerAwayWords } from '../model/team';
import type { taskDetailRecords } from '../model/taskDetailRecords';
import { FILES_GONE, commandRejection, firstTurnChoice } from '../model/teamDriving';
import { PrepareWorktreeModal, RecoverWorktreeModal } from './AppOverlays';
import { useNotify } from './NotifyContext';
import { hubPreviewAgentConversation, previewAgentConversation, type PreviewAgentSource } from './previewAgentBindings';
import type { TaskDetailProps, TaskDriveActions } from './TaskDetail';
import { namedConnection, runtimesOnConnection, withConnectionModels } from '../model/connections';
import { runnerPicker } from '../model/runnerConnections';
import type { TeamTaskState } from './team/useTeamTask';
import { HubSessionContext } from './team/useHubSession';
import { useRunnerConnections } from './team/hubRunnerConnections';
import { useLocalWorkspace } from './local/localWorkspace';
import { useCommitIdentity } from './useCommitIdentity';
import { useExternalCheckoutObservation } from './useExternalCheckoutObservation';
import type { HostTask } from './useHostTask';
import { useTaskDeletion } from './useTaskDeletion';
import { useTaskDraftStore, type KeptDraft } from './useTaskDraftStore';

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
  | ({ kind: 'open'; from: TaskRef } & TaskRef)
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
/** Why a runner task's steps wait while its runner is away: said once, on each. */

type Records = ReturnType<typeof taskDetailRecords>;

/** What `useTaskActions` gives the page: its steps and reads for `TaskDetail`, its dialog, and what last failed. */
export type TaskActions = Partial<TaskDetailProps> & Pick<TaskDetailProps, 'agentDraft' | 'onAgentDraftChange' | 'onFlushAgentDraft' | 'reviewDraft' | 'onReviewDraftChange'>;

/**
 * A runner's refusal as the person reads it: its outcome by its reason for the operation, the hub's
 * own refusal in its words. A message that carried the sender's staged files the runner no longer
 * has says the files are gone.
 */
function refusal(caught: unknown, op: OperationName, carriedFiles = false): Error {
  const runner = caught instanceof HostRequestError && caught.status === undefined;
  const words = runner && carriedFiles && caught.code === 'NOT_FOUND' ? FILES_GONE : runner ? commandRejection(caught.code, op, caught.condition) : undefined;
  return new Error(words ?? (caught instanceof Error ? caught.message : 'That did not reach the runner.'), { cause: caught });
}

/** A refusal that says the runner is away, so what waited for it waits on. */
function runnerAway(caught: unknown): boolean {
  return caught instanceof HostRequestError && caught.code === 'HOST_OFFLINE';
}

/** A refusal for good: the task is not the runner's, or not the person's to write. */
function refusedForGood(caught: unknown): boolean {
  return caught instanceof HostRequestError && (caught.code === 'NOT_FOUND' || caught.code === 'NOT_AUTHORIZED');
}

/** A message's own id as its command id, where the composer gave one. */
function sentAs(id: string | undefined): [] | [{ commandId: string }] {
  return id ? [{ commandId: id }] : [];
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
  const { ops, native } = client;
  // The task's checkout and the host's own set-up are its owner's, where the page opens the checkout itself.
  const owner = serves(client.facts, 'inspectOpenTarget');
  // A runner task's drafts are the person's own on its host, written once they pause.
  const { remote } = client as Partial<HubHostClient>;
  const writeAgentDraft = useCallback((id: string, text: string) => remote!.saveTaskAgentDraft({ taskId: id, text }), [remote]);
  const writeReviewDraft = useCallback((id: string, draft: TaskReviewDraft) => remote!.saveTaskReviewDraft({ taskId: id, draft }), [remote]);
  // While the runner is away its drafts wait as written, and nothing is said of them; the
  // session keeps this task's, for this page alone, until the runner takes them.
  const hubSession = useContext(HubSessionContext)?.session;
  const waiting = hubSession?.drafts.waiting;
  // A runner task's picker offers the person's own source there and says what it bills.
  const runnerConnections = useRunnerConnections(owner ? undefined : hubSession, client.facts.hostId);
  const keptFor = <T,>(drafts: Map<string, T> | undefined): KeptDraft<T> | undefined => {
    if (!drafts || !remote) return undefined;
    const key = `${client.facts.hostId}/${taskId}`;
    return {
      taskId,
      value: () => drafts.get(key),
      keep: (value) => drafts.set(key, value),
      written: (value) => {
        if (drafts.get(key) === value) drafts.delete(key);
      },
      drop: () => drafts.delete(key)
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
    if (!isHostOffline(caught)) notify(caught instanceof Error ? caught.message : fallback, 'error');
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

  const task = records?.task;
  const run = records?.run;
  const runs = records?.runs ?? [];
  const worktree = records?.worktree;
  const modalOpen = Boolean(worktreePreparation || deletion.open || commitIdentity.open);
  // A branch the person pushes in a terminal is read again as they come back, as their own checkout is.
  const links = useGitHostLinks();
  const personPushes = Boolean(records && pushYourself({
    task: records.task, repository: detail?.repository, worktree, gitSnapshot: records.gitSnapshot, check: records.deliveryCheck,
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
      reportActionError(caught, 'Could not refresh the external checkout.');
    }
  });

  const previewSteps = runsPreview({ owner, driving: Boolean(team?.driving) }, client.facts.previewApproval);

  /**
   * A base that moved or went before its preparation: the base dialog again, read anew, the same
   * branch chosen where it is still there, saying what changed.
   */
  const askAfterMovedBase = async (taskId: string, base: WorktreeBaseOption, result: Partial<PrepareWorktreeResult>, returnFocus: HTMLElement | null) => {
    const read = 'inspection' in result && result.inspection ? result.inspection : await ops.inspectWorktreePreparation({ taskId });
    if (read.mode !== 'CREATE') throw new Error('The worktree was prepared meanwhile.');
    const retained = read.bases.find((candidate) => candidate.refName === base.refName);
    const next = retained ?? read.bases.find((candidate) => candidate.current) ?? read.bases[0];
    setWorktreePreparation({
      inspection: read,
      returnFocus,
      selectedBaseRef: next?.refName,
      busy: false,
      error: retained
        ? `${base.displayName} moved from ${base.sha.slice(0, 12)} to ${retained.sha.slice(0, 12)}. Review the new commit before preparing.`
        : `${base.displayName} at ${base.sha.slice(0, 12)} is no longer available. Choose another base.`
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
        reportActionError(new Error('The recorded base moved. Prepare the worktree from the Overview to choose a base.'), 'Failed to restore the worktree.');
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
        setWorktreePreparation({ ...pendingPreparation, busy: false, error: caught instanceof Error ? caught.message : 'Could not prepare the worktree.' });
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
  ) : commitIdentity.dialog(context.fallbackFocus) ?? deletion.dialog(context.fallbackFocus);

  const error = read.error;
  if (!owner) {
    return runnerActions(client as HubHostClient, taskId, {
      read, team, error, notify, reportActionError, drafts: runnerDrafts, onEffect: (effect) => effects.current(effect),
      ...(runnerConnections ? { connections: runnerConnections } : {}),
      preparation: { modal, pending: preparing, onPrepare: prepareWorktree, onRestore: restoreWorktree },
      ...(records ? { records } : {}), ...(previewSteps ? { previews: true } : {}), ...(detail ? { detail } : {})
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
  // Ask starts on its own default from Settings, else the implementation default.
  const sideQuestionDefault: SideQuestionModelChoice = settings.sideQuestionRuntimeId
    ? { runtimeId: settings.sideQuestionRuntimeId, model: settings.sideQuestionModel, modelProvider: settings.sideQuestionModelProvider, reasoningEffort: settings.sideQuestionReasoningEffort }
    : { runtimeId: settings.defaultRuntimeId, model: settings.defaultModel, modelProvider: settings.defaultModelProvider, reasoningEffort: settings.defaultReasoningEffort };
  const discoverModels = async (runtimeId: string) => { await workspace?.discoverModels(runtimeId); };

  const findRun = (runId: string) => {
    const found = runs.find((candidate) => candidate.id === runId);
    if (!found) throw new Error('Run not found.');
    return found;
  };

  const startRun = async (id: string, instruction?: string, chosen?: AgentExecutionSettings, reviewRequest?: ReviewRequestRecord) => {
    try {
      await track(() => ops.startRun({ taskId: id, instruction, mode: 'IMPLEMENTATION', settings: chosen, ...(reviewRequest ? { reviewRequest } : {}) }));
      await refresh();
    } catch (caught) {
      await refresh();
      // The control that started it says why (DESIGN.md 6.5).
      throw caught;
    }
  };

  const continueRun = async (runId: string, instruction?: string, clientMessageId?: string, files?: InstructionAttachments, reviewRequest?: ReviewRequestRecord) => {
    const found = findRun(runId);
    await track(() => ops.continueRun({ taskId: found.taskId, runId, instruction, clientMessageId, ...files, ...(reviewRequest ? { reviewRequest } : {}) }));
    await refresh();
  };

  const retryRun = async (runId: string, strategy: AgentRetryStrategy, instruction?: string, clientMessageId?: string, files?: InstructionAttachments) => {
    try {
      const found = findRun(runId);
      const retry = await track(() => ops.retryRun({ taskId: found.taskId, runId, strategy, instruction, clientMessageId, ...files }));
      const here = { hostId: client.facts.hostId, taskId };
      if (strategy === 'FORK') {
        await effects.current({ kind: 'open', from: here, hostId: here.hostId, taskId: retry.taskId });
        notify('Alternative task started.', 'success');
      } else await refresh();
    } catch (caught) {
      if (strategy === 'FORK') {
        try {
          await refresh();
        } catch {
          // Keep the original retry failure as the user-facing error.
        }
      }
      throw caught;
    }
  };

  const respondToInteraction = async (interaction: InteractionRequestRecord, decision: AgentInteractionDecision) => {
    await ops.respondToInteraction({ taskId: interaction.taskId, runId: interaction.runId, interactionRequestId: interaction.id, decision });
    await refresh();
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
    run: (_op, work) => track(() => commitIdentity.run(work)), refresh, notify, platform
  });

  const readArtifact = (artifactId: string) => ops.readArtifact({ artifactId, taskId });

  const previewSource: PreviewAgentSource = {
    ops, track, refresh, settings, ...(catalog ? { catalog } : {}), discoverModels, readArtifact,
    ...(workspace?.connections ? { connections: workspace.connections } : {}),
    ...(workspace?.connectionCatalogs ? { connectionCatalogs: workspace.connectionCatalogs } : {}),
    ...(workspace?.activeConnections ? { activeConnections: workspace.activeConnections } : {})
  };

  const agentDraft = workspace?.agentDrafts;
  const reviewDrafts = workspace?.reviewDrafts;
  const drive: TaskDriveActions = {
    onWarm: warmEvery(`${client.facts.hostId}:${taskId}`, () => ops.warmTask({ taskId })),
    onQueueInstruction: async (runId, instruction, id, files) => {
      await track(() => ops.queueTaskInstruction({ taskId, runId, instruction, id, ...files }));
      await refresh();
    },
    onEditInstruction: async (id, instruction, files) => {
      await track(() => ops.editTaskInstruction({ taskId, id, instruction, ...files }));
      await refresh();
    },
    onSendInstruction: async (id, runId) => {
      await track(() => ops.sendTaskInstruction({ taskId, id, runId }));
      await refresh();
    },
    onStart: startRun,
    onCancel: async (runId) => {
      await track(() => ops.cancelRun({ runId }));
      await refresh();
    },
    onSteer: async (runId, instruction, clientMessageId) => {
      const found = findRun(runId);
      await track(() => ops.steerRun({ taskId: found.taskId, runId, instruction, clientMessageId }));
      await refresh();
    },
    onContinue: continueRun,
    onSendReviewRequest: (runId, instruction, request) => continueRun(runId, instruction, undefined, undefined, request),
    onRetry: retryRun,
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
    onRespondToInteraction: respondToInteraction,
    ...delivery.drive,
    onTransition: transitionTask,
    onReopen: reopenTask
  };

  return {
    drive,
    ...(read.earlier ? { earlier: read.earlier } : {}),
    ...(error ? { error } : {}),
    ...(modal ? { modal } : {}),
    attachmentOptions: {
      enabled: true,
      model: task ? selectModel(runtimeModels, run?.requestedSettings.model ?? task.agentSettings.model, task.runtimeId, task.agentSettings.modelProvider) : undefined,
      initialDraft: detail?.agentAttachmentDraft,
      onStageBatch: ops.stageTaskAttachmentBatch,
      onDiscard: (draftId) => ops.discardTaskAttachmentDraft({ draftId }),
      onReadClipboardImage: native.readClipboardImage,
      onReadDraftAttachment: (attachmentId) => ops.readTaskAttachment({ attachmentId, draftId: detail?.agentAttachmentDraft?.id }),
      onPersistDraft: async (attachmentDraftId) => {
        await ops.saveTaskAgentDraft({ taskId, attachmentDraftId: attachmentDraftId ?? null });
        await refresh();
      }
    },
    onReadAttachment: (attachmentId) => ops.readTaskAttachment({ attachmentId }),
    onPrepareTaskAgent: async (text) => {
      if (!task) return;
      if (runs.length) {
        const draft = agentDraft?.values[taskId] ?? task.agentDraft ?? '';
        agentDraft?.save(taskId, appendToDraft(draft, text));
        await agentDraft?.flush(taskId);
      } else {
        const prompt = task.promptDraft ?? task.prompt;
        await ops.saveTaskPrompt({ taskId, prompt: appendToDraft(prompt, text), draftOnly: true });
        await refresh();
      }
    },
    onSavePrompt: async (prompt, draftOnly, files) => {
      await ops.saveTaskPrompt({ taskId, prompt, draftOnly, ...files });
      if (!draftOnly) await refresh();
    },
    agentDraft: agentDraft?.values[taskId] ?? task?.agentDraft ?? '',
    ...(agentDraft?.errors[taskId] ? { agentDraftError: agentDraft.errors[taskId] } : {}),
    onAgentDraftChange: (text) => agentDraft?.save(taskId, text),
    onFlushAgentDraft: async () => { await agentDraft?.flush(taskId); },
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
    onDiscoverAgentRuntimeModels: discoverModels,
    ...(task && !reviewRuntime ? { reviewDisabledReason: reviewSelection.unavailableReason } : {}),
    server: detail?.agentServers.find((candidate) => candidate.id === run?.serverInstanceId),
    postRunEvidencePendingRunIds: detail?.postRunEvidencePendingRunIds,
    ...(records ? {
      previewAgent: previewAgentConversation(previewSource, taskId, records.conversations.preview, respondToInteraction),
      ask: {
        records: records.conversations.side,
        defaultModel: sideQuestionDefault,
        ask: async (input) => {
          await track(() => ops.askSideQuestion({ taskId, ...input }));
        },
        stop: async (runId) => {
          await track(() => ops.stopSideQuestion({ taskId, runId }));
        },
        // Bound to this task, so a thread ended after leaving it still reaches its snapshot.
        end: async (threadId) => {
          await ops.endSideThread({ taskId, threadId });
        },
        readArtifact
      }
    } : {}),
    previewProposals: previewSource,
    worktreePreparationPending: preparing,
    onPrepareWorktree: prepareWorktree,
    onRestoreWorktree: restoreWorktree,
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
      notify('Provider session updated.', 'success');
    },
    ...delivery.steps,
    // Only an external checkout's page observes it again: This computer's alone.
    onRefreshEvidence: () => delivery.step('refreshEvidence', () => ops.refreshEvidence({ taskId })),
    onReadArtifact: readArtifact,
    // Archive is chosen in a menu, which closes: its failure has no surface of its own.
    onArchive: (id) => { transitionTask(id, 'ARCHIVED').catch((caught: unknown) => reportActionError(caught, 'Could not archive the task.')); },
    onRequestDelete: (id) => { void deletion.request(id); }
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
    read: HostTask; team?: TeamTaskState; error?: string; notify: ReturnType<typeof useNotify>; records?: Records; detail?: TaskDetailSnapshot;
    previews?: boolean; drafts: { agent: ReturnType<typeof useTaskDraftStore<string>>; review: ReturnType<typeof useTaskDraftStore<TaskReviewDraft>> };
    /** The person's own connections on the runner, with the team's account beside them; undefined until read. */
    connections?: ConnectionsState;
    /** Preparing the worktree from a branch of the remote, through the page's own dialog. */
    preparation: { modal: TaskActions['modal']; pending: boolean; onPrepare(taskId: string, options?: { ask?: boolean }): Promise<boolean>; onRestore(taskId: string): Promise<void> };
    onEffect(effect: TaskPageEffect): void | Promise<void>; reportActionError(caught: unknown, fallback: string): void;
  }
): TaskActions {
  const { read, team, notify, records, detail, drafts } = context;
  const { remote } = client;
  const full = read.content?.kind === 'FULL' ? read.content : undefined;
  const task = records?.task;
  const run = records?.run;
  const held = runnerAwayWords({ name: client.facts.name, ...client.facts.presence });
  /** One of the person's steps, as the runner's operation: what it did not apply is the step's error. */
  const command = async <T,>(op: OperationName, step: () => Promise<T>, selection?: InstructionAttachments): Promise<T> => {
    try {
      return await step();
    } catch (caught) {
      throw refusal(caught, op, Boolean(selection?.attachmentDraftId));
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
  /** The files a message carries: the sender's own staged draft. */
  const files = (selection?: InstructionAttachments) => (selection?.attachmentDraftId ? { attachmentDraftId: selection.attachmentDraftId } : {});
  const here = { hostId: client.facts.hostId, taskId };
  const reopen = () => commandAndRead('reopenTask', () => remote.reopenTask({ taskId }));
  const drive: TaskDriveActions | undefined = team?.driving ? {
    // Only the driver warms the runner's agent; a reader's page asks nothing of it.
    onWarm: warmEvery(`${client.facts.hostId}:${taskId}`, () => remote.warmTask({ taskId })),
    // Where the runner offers a picker, its choice goes as the driver's, with its runtime where it is
    // not the task's current one; untouched, the runtime's default. The first turn starts on the worktree its driver
    // prepared, as on This computer.
    onStart: (_task, instruction, chosen, reviewRequest) => {
      const choice = full?.agents && task ? firstTurnChoice(chosen, task.runtimeId) : undefined;
      return commandAndRead('startRun', () => remote.startRun({
        taskId,
        ...(instruction?.trim() ? { instruction } : {}),
        ...(reviewRequest ? { reviewRequest } : {}),
        ...(choice ? { choice } : {})
      }));
    },
    onCancel: (runId) => command('cancelRun', () => remote.cancelRun({ taskId, runId })),
    // A message goes under the composer's own id: sent again, it is the same message; another with the same words is another.
    onSteer: (runId, instruction, id) => command('steerRun', () => remote.steerRun({ taskId, runId, instruction }, ...sentAs(id))),
    onContinue: (runId, instruction, id, selection) => command('continueRun',
      () => remote.continueRun({ taskId, runId, ...(instruction ? { instruction } : {}), ...files(selection) }, ...sentAs(id)), selection),
    onSendReviewRequest: (runId, instruction, reviewRequest) =>
      command('continueRun', () => remote.continueRun({ taskId, runId, instruction, reviewRequest })),
    // An alternative is a task of its own on the same runner, which its driver opens.
    onRetry: async (runId, strategy, instruction, id, selection) => {
      const retried = await command('retryRun', () => remote.retryRun({
        taskId, runId, ...(instruction ? { instruction } : {}), ...(strategy === 'FORK' ? { strategy } : files(selection))
      }, ...sentAs(id)), strategy === 'FORK' ? undefined : selection);
      if (strategy !== 'FORK') return;
      await context.onEffect({ kind: 'open', from: here, hostId: here.hostId, taskId: retried.taskId });
      notify('Alternative task started.', 'success');
    },
    onRespondToInteraction: (interaction, decision) => command('respondToInteraction',
      () => remote.respondToInteraction({ taskId, runId: interaction.runId, interactionRequestId: interaction.id, decision })),
    onQueueInstruction: (runId, instruction, id, selection) => command('queueTaskInstruction',
      () => remote.queueTaskInstruction({ taskId, runId, instruction, ...files(selection) }, ...sentAs(id)), selection),
    // Without words, the message is withdrawn; either only while its words are those read. Another
    // person's, read without its words, is withdrawn as the row it is.
    onEditInstruction: (id, instruction, change) => (change
      ? command('editTaskInstruction', () => remote.editTaskInstruction({
        taskId, id, ...(change.expected ? { expected: change.expected } : {}), ...(instruction === undefined ? {} : { instruction }), ...files(change),
        ...(instruction !== undefined && change.attachmentIds ? { attachmentIds: change.attachmentIds } : {})
      }), change)
      : Promise.reject(new Error('That message is no longer queued.'))),
    onSendInstruction: (id, runId) => command('sendTaskInstruction', () => remote.sendTaskInstruction({ taskId, id, runId })),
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
  /** A file of the task, or of the person's own staged draft, read a page at a time. */
  const readFile = (attachmentId: string, draftId?: string) => readRemoteAttachment(
    (input) => client.ops.readTaskAttachment(input as never), { taskId, attachmentId, ...(draftId ? { draftId } : {}) }
  );
  const agentDraft = drafts.agent.values[taskId] ?? task?.agentDraft ?? '';
  return {
    ...(team ? { team } : {}),
    safe: read.content?.kind === 'SAFE',
    ...(context.error ? { error: context.error } : {}),
    ...(drive ? { drive } : {}),
    ...(read.earlier ? { earlier: read.earlier } : {}),
    agentDraft,
    ...(drafts.agent.errors[taskId] ? { agentDraftError: drafts.agent.errors[taskId] } : {}),
    onAgentDraftChange: (text) => drafts.agent.save(taskId, text),
    // A message goes with its own words: a draft the runner could not take now does not hold it
    // back, and says it was not saved.
    onFlushAgentDraft: () => drafts.agent.flush(taskId).catch(() => undefined),
    reviewDraft: drafts.review.values[taskId] ?? task?.reviewDraft ?? EMPTY_REVIEW_DRAFT,
    ...(drafts.review.errors[taskId] ? { reviewDraftError: drafts.review.errors[taskId] } : {}),
    onReviewDraftChange: (draft) => drafts.review.save(taskId, draft),
    onReadArtifact: readArtifact,
    ...(full ? { onReadAttachment: (attachmentId: string) => readFile(attachmentId) } : {}),
    ...(drive ? {
      attachmentOptions: {
        enabled: !held,
        // The model the next message goes to: of the task's runtime, from the person's source's catalog.
        model: task ? selectModel(withConnectionModels([], context.connections?.catalogs),
          run?.requestedSettings.model ?? task.agentSettings.model, task.runtimeId, task.agentSettings.modelProvider) : undefined,
        initialDraft: detail?.agentAttachmentDraft,
        // The files go with the call, in parts, from the person's own machine.
        onStageBatch: async (request) => {
          const { input, bytes } = await attachmentBatchCall(taskId, request);
          return command('stageTaskAttachmentBatch', () => remote.stageTaskAttachmentBatch(input, { bytes }));
        },
        onDiscard: (draftId) => command('discardTaskAttachmentDraft', () => remote.discardTaskAttachmentDraft({ taskId, draftId })),
        onReadClipboardImage: client.native.readClipboardImage,
        onReadDraftAttachment: (attachmentId) => readFile(attachmentId, detail?.agentAttachmentDraft?.id),
        // Kept on the driver's own draft where the runner takes it; a message carries its files whatever.
        onPersistDraft: async (attachmentDraftId) => {
          await remote.saveTaskAgentDraft({ taskId, attachmentDraftId: attachmentDraftId ?? null }).then(() => read.refresh(), () => undefined);
        }
      },
      // Before the first turn the prompt is the driver's to change, on the runner.
      onSavePrompt: async (prompt, draftOnly, selection) => {
        await command('saveTaskPrompt', () => remote.saveTaskPrompt({ taskId, prompt, ...(draftOnly ? { draftOnly } : {}), ...(draftOnly ? {} : files(selection)) }),
          draftOnly ? undefined : selection);
        if (!draftOnly) await read.refresh();
      },
      ...(context.preparation.modal ? { modal: context.preparation.modal } : {}),
      worktreePreparationPending: context.preparation.pending,
      onPrepareWorktree: context.preparation.onPrepare,
      onRunWorktreeSetup: (_id: string, intent: 'RUN' | 'SKIP') => commandAndRead('runWorktreeSetup', () => remote.runWorktreeSetup({ taskId, intent })),
      onRestoreWorktree: context.preparation.onRestore,
      onUpdateAgentNativeSession: (input: UpdateAgentNativeSessionRequest) => commandAndRead('updateAgentNativeSession',
        () => remote.updateAgentNativeSession({ taskId, sessionId: input.sessionId, controlId: input.controlId, value: input.value, revision: input.revision }))
    } : {}),
    ...(records && full ? {
      // Ask is each reader's own, on the task's runtime and the runner's default model.
      ask: {
        records: records.conversations.side,
        hostChooses: true,
        ...(held ? { held } : {}),
        ask: async (input) => {
          await command('askSideQuestion', () => remote.askSideQuestion({
            taskId, threadId: input.threadId, messageId: input.messageId, text: input.text, ...(input.subject ? { subject: input.subject } : {})
          }));
        },
        stop: (runId) => command('stopSideQuestion', () => remote.stopSideQuestion({ taskId, runId })),
        end: (threadId) => command('endSideThread', () => remote.endSideThread({ taskId, threadId })),
        readArtifact
      }
    } : {}),
    ...(records && context.previews ? {
      previewAgent: hubPreviewAgentConversation({
        remote, taskId, records: records.conversations.preview, ...(full?.agents?.[0] ? { runtime: full.agents[0] } : {}), readArtifact,
        ...(held ? { held } : {})
      }),
      previewProposals: { ops: client.ops, refresh: read.refresh },
      // What the preview asks of the task's agent goes into the driver's message, as on This computer.
      onPrepareTaskAgent: async (text: string) => drafts.agent.save(taskId, appendToDraft(agentDraft, text))
    } : {}),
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
  run<T>(op: OperationName, work: () => Promise<T>): Promise<T>;
  refresh(): Promise<unknown>;
  notify: ReturnType<typeof useNotify>;
  platform(): RemoteProvider;
}) {
  const { run, refresh, notify, platform } = host;
  /** A step on the pull request, read again after; its failure goes back to the control that took it. */
  const step = async (op: OperationName, work: () => Promise<unknown>, done?: string) => {
    await run(op, work);
    if (done) notify(done, 'success');
    await refresh();
  };
  const drive: Pick<TaskDriveActions, 'onCreatePullRequest' | 'onRefreshGitHub' | 'onDecideReviewRequestItem'> = {
    // Accepting the agent's answer to a request item, or reopening it, records the person's decision.
    onDecideReviewRequestItem: async (input: DecideReviewRequestItemRequest) => {
      await run('decideReviewRequestItem', () => ops.decideReviewRequestItem({ ...input, taskId }));
      await refresh();
    },
    onCreatePullRequest: async (_id, title, baseBranch, closeIssue) => {
      await run('createPullRequest', () => ops.createPullRequest({
        taskId, ...(title !== undefined ? { title } : {}), ...(baseBranch !== undefined ? { baseBranch } : {}), ...(closeIssue !== undefined ? { closeIssue } : {})
      }));
      // Only the creation dialog creates a pull request; Push update shows its result in PR Status.
      if (title !== undefined) notify(`Draft ${remoteWorkNoun(platform(), 'PULL_REQUEST')} created.`, 'success');
      await refresh();
    },
    onRefreshGitHub: () => step('refreshGitHub', () => ops.refreshGitHub({ taskId }))
  };
  const steps: Pick<TaskDetailProps, 'onCreateDeliveryCommit' | 'onReadPullRequestCheckLogs' | 'onMergePullRequestUpdate' | 'onSyncPullRequest'> = {
    onCreateDeliveryCommit: () => step('createDeliveryCommit', () => ops.createDeliveryCommit({ taskId }), 'Delivery commit created.'),
    // A task opened from a pull request moves to its head, with the pull request read again.
    onSyncPullRequest: () => step('syncPullRequest', () => ops.syncPullRequest({ taskId })),
    onReadPullRequestCheckLogs: () => run('readPullRequestCheckLogs', () => ops.readPullRequestCheckLogs({ taskId })),
    // The files a merge stops on feed the agent's instruction, so a failure stops that step; a
    // reading that fails after the merge does not.
    onMergePullRequestUpdate: async (_id, from) => {
      const update = await run('mergePullRequestUpdate', () => ops.mergePullRequestUpdate({ taskId, from }));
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
  return { drive, steps: { ...steps, ...memberSteps }, step };
}
