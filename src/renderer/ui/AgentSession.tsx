import type { SlotAction } from './TaskOverview';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  AgentItemRecord, AgentPlanRevisionRecord, AgentSessionRecord, InteractionRequestRecord,
  AgentInteractionDecision, RunRecord, Task, TaskInstruction, InstructionAttachments, TaskAttachmentRecord, ImplementationRetryCause
} from '../../shared/contracts';
import { TASK_INSTRUCTION_MAX_LENGTH, isImplementationRunMode } from '../../shared/contracts';
import type { PointedElement } from '../../shared/collab/previewMessages';
import { withPointedElement } from '../../shared/pointedInstruction';
import { getPostRunActionState, sendModes, type SendMode } from '../model/postRunActions';
import { issueOpener } from '../model/remoteWork';
import { canStopTaskRun, turnWorkingSince } from '../model/runProgress';
import type { RunFailureBannerViewModel } from '../model/taskView';
import type { ConnectionBilling } from '../../shared/connections';
import { runBilling } from '../model/connections';
import { useBilledTo } from './billingReader';
import { clampClip, earlierHistory, isActiveRunStatus, reviewTurnOutcome, type HistoryWindow, type SessionTurn } from '../model/agentSession';
import { ActionMenu, type ActionMenuItem } from './ActionMenu';
import { PointedContext } from './TaskRequests';
import { AttachmentComposerShell } from './AttachmentComposerShell';
import { ConfirmDialog } from './ConfirmDialog';
import { StoredAttachmentChip } from './AttachmentChip';
import { useTaskAttachments, type AttachmentComposerOptions } from './useTaskAttachments';
import { Conversation, useConversationScroll } from './Conversation';
import { InteractionPanel } from './InteractionPanel';
import { MessageQueue } from './MessageQueue';
import { OutboxMessages, sentFiles, useOutbox, type OutboxMessage } from './outbox';
import { Presence } from './presence';
import { SendControl } from './SendControl';
import { Turn, UnattachedMessages, useSessionTurns, WorkingLine } from './SessionTurns';
import { ChevronDown, MoreHorizontal, Pencil, Play, RotateCcw } from 'lucide-react';
import { AgentMark } from './UiIcons';
import { SUBMIT_SHORTCUT } from './Tooltip';

interface AgentSessionBase {
  task: Task;
  /** What the driver pointed at in the preview: shown in the composer, and quoted after their next message. */
  pointed?: { element: PointedElement; onDismiss(): void };
  worktreePath?: string;
  runtimeName?: string;
  /** Files for the agent; without them the composer takes none, as a runner task's. */
  attachmentOptions?: AttachmentComposerOptions;
  attachments: TaskAttachmentRecord[];
  /** Reads a stored file; without it the conversation names its files without opening them. */
  onReadAttachment?(id: string): Promise<import('../../shared/attachments').AttachmentContent>;
  run?: RunRecord;
  runs: RunRecord[];
  sessions: AgentSessionRecord[];
  items: AgentItemRecord[];
  plans: AgentPlanRevisionRecord[];
  interactions: InteractionRequestRecord[];
  instructions: TaskInstruction[];
  /** Why Task Monki's Git outcome blocked the current turn, if it did. */
  retryCause?: ImplementationRetryCause;
  steeringSupported: boolean;
  runtimeUnavailable?: string;
  /** The step for that agent: it is connected or downloaded over the conversation. */
  onConnectAgent?: Pick<SlotAction, 'label' | 'onClick'>;
  /** Another conversation holds the live worktree, such as a side question reading it. */
  worktreeHeld?: string;
  /** Curated explanation of why the current implementation needs attention. */
  failure?: RunFailureBannerViewModel;
  draft: string;
  draftError?: string;
  onDraftChange(text: string): void;
  onFlushDraft(): Promise<void>;
  /**
   * Changes or withdraws a queued message, naming the words the person read; absent where
   * queued messages stay as sent.
   */
  onEditQueue?(id: string, text?: string, change?: InstructionAttachments & { expected: string }): Promise<void>;
  /** Sends a held message now; absent where it cannot be. */
  onSendQueue?(id: string, runId: string): Promise<void>;
  /** Whether the person may change a queued message's words, as only its author may through a hub. */
  canEditQueued?(instruction: TaskInstruction): boolean;
  /** Who wrote a queued message, where that is someone else: its row names them, and removing it asks first. */
  queuedBy?(instruction: TaskInstruction): string | undefined;
  /** Why the runner that takes stops, retries and answers cannot be reached (`runnerAwayWords`); the page says so, and they wait. */
  away?: string;
  /** Messages kept for an offline runner, and kept ones that never reached the agent, after the queue's own. */
  kept?: readonly { id: string; text: string; error?: string }[];
  /** By queued message: what waits for the runner to reach it, which holds the message's controls. */
  keptChanges?: Readonly<Record<string, string>>;
  onDismissKept?(id: string): void;
  /** Absent where a turn cannot be retried. */
  onRetry?(runId: string, strategy: 'SAME_SESSION' | 'FORK', text?: string, id?: string, files?: InstructionAttachments): Promise<void>;
  /** Absent where the turn cannot be stopped from here. */
  onStop?(runId: string): Promise<void>;
  onReadArtifact?(id: string): Promise<string>;
  /** Absent where there is no Debug to open: the response details then offer none. */
  onShowDebug?(): void;
  /** Absent where there is no review to open: a review turn then shows its outcome only. */
  onShowReview?(): void;
  preRun?: ReactNode;
  /** A finished turn's changes; `count`: only how many files, for a turn read as one row. */
  capture(run: RunRecord, count?: boolean): ReactNode;
  attentionRequested: number;
  header?: ReactNode;
  /** Read-only: who answers the agent's pending request, named in the card's foot where its steps would be. */
  waitingFor?: string;
  /** Who wrote the task's prompt, where that is another person: a shared task's creator. */
  promptFrom?: string;
  /** Whose name the host records on what the person sends, where it names people: the reader's own, through a hub. */
  sender?: string;
  /** Who asked for each turn, by run, where a person did through a hub (`runStarters`). */
  runStarters?: ReadonlyMap<string, string>;
  /** The turns the person reads as one row each: another person's unshared ones. */
  summaryRunIds?: ReadonlySet<string>;
  /**
   * The person's share setting, where their host takes it and they have a conversation here: they
   * started a turn, or drive. Its own item in the conversation's menu.
   */
  sharing?: ConversationSharing;
  /** The person's next message starts a new session, the open one being another person's. */
  startsSession?: boolean;
  /** Whether the person may send a held message: not another person's. */
  canSendQueued?(instruction: TaskInstruction): boolean;
  /** False where messages carry no files, as through a hub. */
  withFiles?: boolean;
  /** Sent but not with the agent yet, as a hub keeps a message for an offline runner: said in the composer's note. */
  sentNote?: string;
  /** Why something sent earlier did not reach the agent: said where the composer's errors go. */
  sentError?: string;
  /** Older turns held elsewhere (a hub's earlier pages), loaded by the same control once these are all shown. */
  earlier?: { loading: boolean; onLoad(): void };
}

/** The person's share setting on a runner task. `held`: why it waits, as while the runner is offline. */
export interface ConversationSharing {
  shared: boolean;
  held?: string;
  onChange(shared: boolean): Promise<void>;
}

/** The driver's steps on the conversation: its composer and its answers to the agent's requests. */
export interface AgentSessionDriving {
  readOnly?: false;
  onQueue(runId: string, text: string, id: string, files?: InstructionAttachments): Promise<void>;
  onSteer(runId: string, text: string, id?: string): Promise<void>;
  onContinue(runId: string, text?: string, id?: string, files?: InstructionAttachments): Promise<void>;
  onRespond(interaction: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
  /** The driver is about to write: the host readies the task's agent for the next message. */
  onWarm?(): void;
}

/**
 * A conversation is driven, with the driver's steps, or read (a teammate's view of a runner task):
 * the conversation only, with no composer, setup or answers, and no steps to pass.
 */
export type AgentSessionProps = AgentSessionBase & (AgentSessionDriving | {
  readOnly: true;
  /** Where the composer stands for a driver: who drives, and the reader's own steps, ending with `menu`. */
  foot?(menu: ReactNode): ReactNode;
  onQueue?: never;
  onSteer?: never;
  onContinue?: never;
  onRespond?: never;
});

interface ReadingPosition { taskId: string; top: number; firstTurnKey?: string; clip: number; following: boolean }

const READING_KEY = 'task-monki:agent-reading';

export function AgentSession(props: AgentSessionProps) {
  const { task, run, draft, onRetry, onStop, onEditQueue, onSendQueue } = props;
  const [choice, setChoice] = useState<{ runId: string; mode: SendMode }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ runId?: string; text: string }>();
  const [sharing, setSharing] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const [reading] = useState(() => savedReading(task.id));
  const scroller = useConversationScroll({ startAtBottom: !reading || reading.following });
  const prepend = useRef<{ height: number; top: number } | undefined>(undefined);
  /** `read`: the words the edit started from. */
  const [editing, setEditing] = useState<{ id: string; text: string; read: string; attachmentIds: string[] }>();
  /** Someone else's queued message the person chose to remove, waiting for them to confirm. */
  const [removing, setRemoving] = useState<{ id: string; text: string; author: string }>();
  const currentError = editing || error?.runId === run?.id ? error?.text : undefined;
  const inFlight = useRef(false);
  const messageId = useRef<{ text: string; mode: SendMode; runId: string; id: string; attachmentDraftId?: string; attachmentClientIds: string[] } | undefined>(undefined);
  const attention = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const questionPending = !editing && props.interactions.some((item) => item.type === 'USER_INPUT' && ['PENDING', 'RESPONDING'].includes(item.status));
  const questionPrompt = props.away ? props.away
    : props.interactions.some((item) => item.type === 'USER_INPUT' && item.status === 'PENDING') ? 'Answer above to continue' : 'Waiting for confirmation…';
  // Without staging the composer takes no file (a runner task's).
  const staging = props.attachmentOptions;
  const files = useTaskAttachments(staging ? { ...staging, enabled: Boolean(run) && staging.enabled,
    initialDraft: run ? staging.initialDraft : undefined, blocked: busy || Boolean(editing) || questionPending, preserveDraftOnClose: true }
    : { enabled: false, blocked: true });
  const editFiles = useTaskAttachments(staging ? { ...staging, enabled: Boolean(editing) && staging.enabled,
    blocked: busy, initialDraft: undefined, onPersistDraft: undefined, preserveDraftOnClose: false } : { enabled: false, blocked: true });
  const composerFiles = editing ? editFiles : files;
  const fileError = composerFiles.modelError ?? composerFiles.overflowError ?? composerFiles.draftError;
  const hasFiles = files.activeItems.length > 0;

  const conversationRuns = useMemo(
    () => props.runs.filter((item) => isImplementationRunMode(item.mode) || item.mode === 'REVIEW'),
    [props.runs]
  );
  // With older turns held elsewhere, the first run here is not the one the task's request opened.
  const turns = useSessionTurns({
    prompt: props.earlier ? undefined : task.prompt, ...(props.promptFrom ? { promptFrom: props.promptFrom } : {}),
    openedFrom: props.earlier ? undefined : issueOpener(task), runs: conversationRuns, items: props.items, instructions: props.instructions,
    plans: props.plans, interactions: props.interactions, cwd: props.worktreePath, ...(props.runStarters ? { startedBy: props.runStarters } : {}),
    ...(props.summaryRunIds ? { summaryRunIds: props.summaryRunIds } : {})
  });
  const pending = props.instructions.filter((item) => ['QUEUED', 'HELD'].includes(item.status)
    || (item.status === 'FAILED' && item.mode !== 'STEER' && item.runId && !props.runs.some((turn) => turn.id === item.runId)))
    .sort((a, b) => a.order - b.order);
  const answerPending = props.interactions.some((item) => item.status === 'PENDING');
  const attentionPending = answerPending || props.interactions.some((item) => item.status === 'RESPONDING');
  const activeReview = props.runs.find((item) => item.mode === 'REVIEW' && isActiveRunStatus(item.status));
  const displayedRun = activeReview ?? run;
  const active = Boolean(displayedRun && isActiveRunStatus(displayedRun.status));
  // What the person sent shows at once (DESIGN.md 6.5); a queued message stands in the queue it joins.
  // Its record is the host's instruction, or on a runner that is away, the message the hub keeps for it (same id).
  const outbox = useOutbox((id) => props.instructions.some((item) => item.id === id) || Boolean(props.kept?.some((item) => item.id === id)));
  // The run the person pressed Stop on: the control and the working line say stopping at once.
  const [stoppingRun, setStoppingRun] = useState<string>();
  const stopping = Boolean(displayedRun && (displayedRun.status === 'INTERRUPTING' || stoppingRun === displayedRun.id));
  const actions = run ? getPostRunActionState(run, props.retryCause) : undefined;
  const allowed = sendModes({ run, reviewActive: Boolean(activeReview), retryCause: props.retryCause, steeringSupported: props.steeringSupported, hasFiles })
    .filter((candidate) => props.onRetry || candidate !== 'RETRY');
  const mode = choice && choice.runId === run?.id && allowed.includes(choice.mode) ? choice.mode : allowed[0];
  const followUp = Boolean(actions?.canFollowUp);
  const needsText = mode === 'QUEUE' || mode === 'STEER' || followUp || hasFiles;
  const delivery: Record<SendMode, { label: string; description: string; placeholder: string }> = {
    QUEUE: { label: 'Queue', description: 'Send after the current response', placeholder: 'Queue a message for after this response' },
    STEER: { label: 'Send now', description: 'Add to the current response', placeholder: 'Guide the current response' },
    CONTINUE: followUp
      ? { label: 'Send', description: 'Follow up in this session', placeholder: 'Ask for follow-up changes' }
      : { label: 'Continue', description: 'Resume the unfinished work', placeholder: 'Add guidance (optional)' },
    RETRY: { label: 'Retry', description: 'Start again with the files as they are', placeholder: 'Add guidance for the retry (optional)' }
  };
  // A message the host holds whose turn starts: the working line says so, and the next message waits for the turn.
  const starting = props.away ? undefined : props.instructions.find((item) => item.status === 'SENDING' && item.mode !== 'STEER'
    && !props.runs.some((turn) => turn.id === item.runId));
  const sessionBlocked = activeReview ? 'Wait for the review to finish.'
    : props.worktreeHeld ? props.worktreeHeld
    : answerPending ? 'Answer the request first.'
    : attentionPending ? 'Waiting for the agent to confirm your answer.'
    : run?.status === 'INTERRUPTING' ? 'Waiting for the agent to stop.'
    : starting || run?.status === 'QUEUED' || run?.status === 'STARTING' ? 'Wait for the agent to start.'
    // Reopen, in the task's menu, undoes Archive; a done or canceled task takes no more work.
    : task.workflowPhase === 'ARCHIVED' ? 'Reopen the task to continue work.'
    : task.workflowPhase === 'DONE' ? 'The task is done.'
    : task.workflowPhase === 'CANCELED' ? 'The task is canceled.'
    : !mode ? 'The agent is not ready for another message.' : undefined;
  const blocked = sessionBlocked ?? props.runtimeUnavailable;
  const stopShown = Boolean(onStop && displayedRun && canStopTaskRun(displayedRun));
  // Stop and Retry act on the runner now: while it is offline they wait, and the hint says why.
  // The delivery menu still offers what the hub keeps for the runner.
  const offline = props.away && (stopShown || mode === 'RETRY') ? props.away : undefined;
  const [historyWindow, setHistoryWindow] = useState<HistoryWindow>(() => {
    const saved = reading?.firstTurnKey ? turns.findIndex((turn) => turn.key === reading.firstTurnKey) : -1;
    return saved >= 0 ? { first: saved, clip: clampClip(turns[saved], reading!.clip) }
      : earlierHistory(turns, { first: turns.length, clip: 0 });
  });
  const visibleTurns = turns.slice(historyWindow.first);
  const lastImplementation = [...turns].reverse().find((turn) => turn.run.mode !== 'REVIEW');
  const lastVisible = visibleTurns.at(-1);
  const lastLiveEntry = lastVisible?.state === 'active' ? lastVisible.entries.at(-1) : undefined;
  const liveWorkVisible = lastLiveEntry?.kind === 'steps' && lastLiveEntry.steps.some((step) =>
    step.kind === 'reasoning' ? step.active : step.row.status === 'active');
  const unattached = props.instructions.filter((item) => item.mode !== 'STEER' && !props.runs.some((turn) => turn.id === item.runId)
    && (['SENDING', 'UNCERTAIN'].includes(item.status) || (item.status === 'FAILED' && !item.runId)));
  const position = useRef({ firstTurnKey: visibleTurns[0]?.key, clip: historyWindow.clip });
  position.current = { firstTurnKey: visibleTurns[0]?.key, clip: historyWindow.clip };

  // Loading older turns is a prepend: keep the reader on the same line.
  useLayoutEffect(() => {
    const viewport = scroller.scrollRef.current;
    if (prepend.current && viewport) {
      viewport.scrollTop = prepend.current.top + viewport.scrollHeight - prepend.current.height;
      prepend.current = undefined;
    }
  }, [historyWindow, turns[0]?.key]);

  // The reading position is local view state; it is restored once per mount.
  useLayoutEffect(() => {
    const viewport = scroller.scrollRef.current;
    if (!viewport) return;
    if (reading && !reading.following) viewport.scrollTop = reading.top;
    const remember = () => {
      try {
        sessionStorage.setItem(READING_KEY, JSON.stringify({
          taskId: task.id, top: viewport.scrollTop, ...position.current, following: scroller.state.isAtBottom
        } satisfies ReadingPosition));
      } catch { /* Reading position is optional. */ }
    };
    window.addEventListener('pagehide', remember);
    return () => { remember(); window.removeEventListener('pagehide', remember); };
  }, []);

  const focusAttention = () => {
    attention.current?.scrollIntoView({ block: 'nearest' });
    const input = attention.current?.querySelector<HTMLElement>('input:not(:disabled), textarea:not(:disabled), button:not(:disabled)');
    (input ?? attention.current)?.focus();
  };
  useEffect(() => {
    if (props.attentionRequested) focusAttention();
  }, [props.attentionRequested]);

  // The driver opened the conversation, or is about to write: the host readies the agent.
  const warm = props.readOnly ? undefined : props.onWarm;
  const warmNow = useRef(warm);
  warmNow.current = warm;
  const hasRun = Boolean(run);
  useEffect(() => {
    if (hasRun) warmNow.current?.();
  }, [task.id, hasRun]);

  // A failed response can arrive after the instruction has taken ownership of its files.
  useEffect(() => {
    const submitted = messageId.current;
    if (outbox.sending || !submitted || submitted.mode === 'STEER') return;
    const receipt = props.instructions.find((item) => item.id === submitted.id);
    if (!receipt || receipt.attachmentDraftId !== submitted.attachmentDraftId) return;
    messageId.current = undefined;
    if (draft === submitted.text) props.onDraftChange('');
    void files.finishAdoption({ draftId: submitted.attachmentDraftId, clientIds: submitted.attachmentClientIds })
      .then(() => props.onFlushDraft())
      .catch((caught) => {
        if (!files.closedRef.current) setError({ runId: run?.id, text: caught instanceof Error ? caught.message : String(caught) });
      });
  }, [outbox.sending, props.instructions, draft, props.onDraftChange, props.onFlushDraft, files.finishAdoption, files.closedRef, run?.id]);

  async function act(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(undefined);
    try { await action(); }
    catch (caught) { setError({ runId: run?.id, text: caught instanceof Error ? caught.message : String(caught) }); }
    finally { inFlight.current = false; setBusy(false); }
  }
  /**
   * Sends at once: the field clears and the message stands where it will stay while it is delivered
   * under its client id, the same id again when it is retried (DESIGN.md 6.5).
   */
  // The files in the composer now: a failed message is retried only while they are the ones it went with.
  const holding = sentFiles(files.activeItems);
  function submit() {
    if (props.readOnly) return;
    if (!run || !mode || blocked || outbox.sending || files.busy || files.hasErrors || files.modelError || (needsText && !draft.trim())) return;
    const pointed = props.pointed?.element;
    const text = pointed ? withPointedElement(draft, pointed) : draft;
    const sentRun = run.id;
    const selectedMode = mode;
    const attachmentClientIds = files.activeItems.map((item) => item.clientId);
    const sentWith = holding;
    props.onDraftChange('');
    // What they pointed at went with the message.
    if (pointed && props.pointed?.element === pointed) props.pointed.onDismiss();
    setError(undefined);
    outbox.send(text, async (sentId) => {
      await props.onFlushDraft();
      const attachmentDraftId = await files.flushDraft();
      messageId.current = { text, mode: selectedMode, runId: sentRun, id: sentId, attachmentDraftId, attachmentClientIds };
      const selection = attachmentDraftId ? { attachmentDraftId } : undefined;
      if (selectedMode === 'QUEUE') await props.onQueue(sentRun, text, sentId, selection);
      else if (selectedMode === 'STEER') await props.onSteer(sentRun, text, sentId);
      else if (selectedMode === 'RETRY') await props.onRetry?.(sentRun, 'SAME_SESSION', text, sentId, selection);
      else await props.onContinue(sentRun, text, sentId, selection);
      await files.finishAdoption();
      messageId.current = undefined;
    }, { queued: selectedMode === 'QUEUE', ...(sentWith ? { sentWith } : {}) });
    void scroller.scrollToBottom();
    composer.current?.focus();
  }
  const stop = () => {
    if (!displayedRun || !onStop) return;
    const runId = displayedRun.id;
    setStoppingRun(runId);
    setError(undefined);
    onStop(runId).catch((caught: unknown) => {
      setStoppingRun(undefined);
      setError({ runId: run?.id, text: caught instanceof Error ? caught.message : String(caught) });
    });
  };
  const editFailed = (message: OutboxMessage) => {
    outbox.discard(message.id);
    props.onDraftChange(draft.trim() ? `${draft}\n\n${message.text}` : message.text);
    composer.current?.focus();
  };

  /**
   * The share setting as the conversation's menu item: the person's turns only, never Ask or drafts.
   * A standing setting, set apart from the commands above it.
   */
  const share = props.sharing;
  const shareItem: ActionMenuItem | undefined = share ? {
    label: 'Share my conversation', description: 'Your turns, not Ask or drafts', separated: true,
    pressed: share.shared, ...(share.held || sharing.busy ? { disabled: true, disabledReason: share.held ?? 'Saving…' } : {}),
    onSelect: () => {
      setSharing({ busy: true });
      void share.onChange(!share.shared).then(() => setSharing({ busy: false }),
        (caught: unknown) => setSharing({ busy: false, error: caught instanceof Error ? caught.message : String(caught) }));
    }
  } : undefined;
  // An alternative starts from the turn as it ran: files go in a follow-up first.
  const forkHeld = blocked ?? (hasFiles ? 'Send these files in a follow-up first.' : undefined);
  const forkItem: ActionMenuItem | undefined = run && !active && actions?.canForkAlternative && onRetry ? {
    label: 'Fork alternative', description: 'A new task from the same start, without these changes', disabled: Boolean(forkHeld), disabledReason: forkHeld,
    onSelect: () => void act(() => onRetry(run.id, 'FORK', draft || undefined))
  } : undefined;
  const sessionItems = [forkItem, shareItem].filter((item): item is ActionMenuItem => Boolean(item));
  const sessionMenu = sessionItems.length ? <ActionMenu label="More session actions" tooltip="More actions" disabled={busy || (hasFiles && !shareItem)}
    trigger={<MoreHorizontal size={16} aria-hidden="true" />} items={sessionItems} /> : null;

  const remove = (id: string, text: string) => act(async () => {
    await onEditQueue?.(id, undefined, { expected: text }); if (editing?.id === id) cancelEdit(); composer.current?.focus();
  });
  const cancelEdit = () => {
    void editFiles.markCreateFailed(false).then(() => editFiles.finishAdoption());
    setEditing(undefined); setError(undefined); composer.current?.focus();
  };
  const saveEdit = () => {
    if (!editing?.text.trim() || busy || editFiles.busy || editFiles.hasErrors || editFiles.modelError) return;
    void act(async () => {
      const attachmentDraftId = await editFiles.prepareForCreate();
      await props.onEditQueue?.(editing.id, editing.text, { attachmentIds: editing.attachmentIds, attachmentDraftId, expected: editing.read });
      await editFiles.finishAdoption();
      setEditing(undefined); composer.current?.focus();
    });
  };
  const loadEarlier = () => {
    const viewport = scroller.scrollRef.current;
    if (viewport) prepend.current = { height: viewport.scrollHeight, top: viewport.scrollTop };
    if (historyWindow.first > 0 || historyWindow.clip > 0) setHistoryWindow((current) => earlierHistory(turns, current));
    else props.earlier?.onLoad();
  };
  const waiting = attentionPending ? 'Waiting for confirmation' : undefined;
  // A turn whose runner is offline is as it was last read, not under way now (the task's chip says
  // why); one waiting on a person still waits on them.
  const workingLabel = Boolean(props.away) ? waiting ?? (activeReview ? 'Last seen reviewing' : 'Last seen working')
    : stopping ? 'Stopping…'
    : waiting ?? (displayedRun?.status === 'STARTING' || displayedRun?.status === 'QUEUED' ? 'Starting…'
      : activeReview ? 'Reviewing…' : 'Working…');
  const canSend = !busy && !outbox.sending && !blocked && !(mode === 'RETRY' && Boolean(props.away)) && !files.busy && !files.hasErrors && !files.modelError && !(needsText && !draft.trim());
  const hint = editing ? `${SUBMIT_SHORTCUT} to save` : offline ?? blocked;
  const model = displayedRun?.observedSettings?.model ?? displayedRun?.requestedSettings.model;

  return <section className="tm-agent-session" aria-label="Agent session">
    <Conversation instance={scroller} label="Session history" className="tm-agent-session__conversation" header={props.header}>
      <div className="tm-agent-session__column">
        {/* Before the first turn: what the turn will be given; a reader sees it too. */}
        {!run ? props.preRun : null}
        {historyWindow.first > 0 || historyWindow.clip > 0 || props.earlier
          ? <button type="button" className="ghost-button tm-agent-session__earlier" data-disclosure=""
            disabled={historyWindow.first === 0 && historyWindow.clip === 0 && props.earlier?.loading} onClick={loadEarlier}>Load earlier messages</button>
          : null}
        {visibleTurns.map((turn, index) => turn.run.mode === 'REVIEW'
          ? <ReviewTurn key={turn.key} turn={turn} billedBefore={visibleTurns[index - 1]?.run.billing} review={task.projection.agentReview} onShowReview={props.onShowReview} />
          : <Turn key={turn.key} turn={turn} billedBefore={visibleTurns[index - 1]?.run.billing} clip={index === 0 ? historyWindow.clip : 0} still={Boolean(props.away) && turn.state === 'active'}
            attachments={props.attachments.filter((file) => (props.instructions.find((item) => item.id === turn.opener?.key)?.attachmentIds ?? (turn.opener?.key === `${turn.run.id}:prompt` ? task.initialAttachmentIds : []))?.includes(file.id))}
            onReadAttachment={props.onReadAttachment}
            failure={turn === lastImplementation && turn.state !== 'active' ? props.failure : undefined}
            sourceName={props.runtimeName}
            capture={turn.state !== 'completed' ? null : turn.summary ? props.capture(turn.run, true) : props.capture(turn.run)}
            onReadArtifact={props.onReadArtifact} onShowDebug={props.onShowDebug} />)}
        <UnattachedMessages instructions={unattached} attachments={props.attachments} onReadAttachment={props.onReadAttachment} startSaid={Boolean(starting)} />
        <OutboxMessages messages={outbox.messages.filter((message) => !message.queued || message.failed)} holding={holding} onRetry={outbox.retry} onEdit={editFailed}
          {...(props.sender ? { from: props.sender } : {})} />
        {/* A pending request is its own card below, read only for a reader; the line would only repeat it. */}
        {/* Offline, the line says the work shown is as last read, however it ended. */}
        {/* With its runner offline, the turn is not known to be running: no motion, no ticking time. */}
        <WorkingLine active={Boolean(starting) || Boolean(active && displayedRun && !answerPending && (attentionPending || stopping
          || displayedRun.status === 'STARTING' || displayedRun.status === 'QUEUED' || !liveWorkVisible || Boolean(props.away)))}
          label={starting ? 'Starting…' : workingLabel} since={starting?.createdAt ?? turnWorkingSince(displayedRun, props.instructions)} tone={Boolean(props.away) ? 'still' : attentionPending ? 'waiting' : 'working'}
          waits={props.interactions.filter((item) => item.runId === displayedRun?.id)} />
        {/* Read, not driven, the request shows as its driver sees it, without its steps, saying whom it waits for. */}
        <div ref={attention} tabIndex={-1} className="tm-agent-session__requests">
          <InteractionPanel interactions={props.interactions} sessions={props.sessions}
            {...(props.readOnly ? { readOnly: `Waiting for ${props.waitingFor ?? 'a driver'}` } : {})}
            unavailable={props.away} onRespond={async (interaction, decision) => {
            if (props.readOnly) return;
            await props.onRespond(interaction, decision);
            if (interaction.type === 'USER_INPUT') composer.current?.focus();
          }} />
        </div>
      </div>
    </Conversation>
    {run && !props.readOnly ? <div className="tm-agent-session__dock"><div className="tm-agent-session__footer">
      {/* After another person's turns, until the person sends: what the agent starts from. */}
      {props.startsSession ? <p className="tm-agent-session__handoff">Your next message starts a new conversation.</p> : null}
      <form className="tm-agent-session__composer" aria-busy={busy} onSubmit={(event) => { event.preventDefault(); if (editing) saveEdit(); else void submit(); }}>
        <AttachmentComposerShell compact={questionPending} attachments={props.withFiles === false ? undefined : composerFiles} attachmentLabel="Message attachments"
          hint={<>
            <span id={`agent-composer-note-${task.id}`}>{hint ?? props.sentNote ?? model}</span>
            {!sessionBlocked && !editing && props.onConnectAgent ? <button type="button" className="ghost-button button--sm" onClick={props.onConnectAgent.onClick}>{props.onConnectAgent.label}</button> : null}
          </>}
          toolbarAction={<>
            {editing ? <button className="primary-button tm-composer__primary" type="submit" disabled={busy || editFiles.busy || !editing.text.trim() || editFiles.hasErrors || Boolean(editFiles.modelError)}>{busy ? 'Saving…' : 'Save'}</button> : <>
              {sessionMenu}
              {stopShown && !(mode && !questionPending && (canSend || outbox.sending)) ? (
                // Where nothing can be sent now, the one control stops the response (DESIGN.md 6.5).
                <SendControl state={stopping ? 'stopping' : 'stop'} label="Stop" disabled={Boolean(props.away)}
                  describedBy={Boolean(props.away) ? `agent-composer-note-${task.id}` : undefined} onStop={stop} />
              ) : mode && !questionPending ? <div className={`tm-composer__send${allowed.length > 1 ? ' tm-composer__send--split' : ''}`}>
                {/* A blocked composer says why in its hint; the tooltip names the action and its shortcut. */}
                <SendControl state={outbox.sending ? 'sending' : 'send'} label={delivery[mode].label} disabled={!canSend && !outbox.sending}
                  {...(mode === 'RETRY' ? { icon: <RotateCcw size={16} aria-hidden="true" /> } : mode === 'CONTINUE' && !followUp ? { icon: <Play size={16} aria-hidden="true" /> } : {})} />
                {allowed.length > 1 ? <ActionMenu className="tm-send-menu" label="Message delivery" selection="single" disabled={busy || Boolean(blocked)}
                  trigger={<ChevronDown size={13} aria-hidden="true" />}
                  items={allowed.map((item) => ({ label: delivery[item].label, description: delivery[item].description, pressed: mode === item,
                    ...(item === 'RETRY' && props.away ? { disabled: true, disabledReason: props.away } : {}),
                    onSelect: () => setChoice({ runId: run.id, mode: item }) }))} /> : null}
              </div> : null}
            </>}
          </>}>
        <MessageQueue items={[
          ...pending.map((item) => {
            const author = props.queuedBy?.(item);
            const waiting = props.keptChanges?.[item.id];
            // Another person's message, read without its words, is named by whose it is.
            const withheld = !item.text && Boolean(author);
            return { id: item.id, text: withheld ? `Message from ${author}` : item.text, ...(withheld ? { withheld } : {}),
              detail: item.attachmentIds?.map((id) => props.attachments.find((file) => file.id === id)?.displayName).filter(Boolean).join(', '), held: item.status !== 'QUEUED',
              ...(item.status === 'FAILED' ? { error: item.detail ?? 'The message was not sent.' } : {}),
              editable: props.canEditQueued?.(item) ?? true, sendable: props.canSendQueued?.(item) ?? true,
              ...(author && !withheld ? { author } : {}), ...(waiting ? { waiting } : {}) };
          }),
          ...(props.kept ?? []).map((item) => ({ id: item.id, text: item.text, kept: true, ...(item.error ? { error: item.error } : {}) })),
          // A message queued a moment ago, before the host has recorded it; one that failed stands in the thread with Retry.
          ...outbox.messages.filter((message) => message.queued && !message.failed)
            .map((message) => ({ id: message.id, text: message.text, sending: true }))
        ]}
          editingId={editing?.id} disabled={busy || Boolean(editing)} continueDisabledReason={blocked}
          onContinue={!active && onSendQueue ? (id) => act(async () => {
            await onSendQueue(id, run.id); if (editing?.id === id) cancelEdit(); composer.current?.focus();
          }) : undefined}
          onEdit={onEditQueue ? (id) => {
            const item = pending.find((candidate) => candidate.id === id);
            if (item) { setEditing({ id, text: item.text, read: item.text, attachmentIds: item.attachmentIds ?? [] }); setError(undefined); composer.current?.focus(); }
          } : undefined}
          onRemove={onEditQueue ? (id) => {
            const item = pending.find((candidate) => candidate.id === id);
            if (!item) return;
            const author = props.queuedBy?.(item);
            // Removing someone else's message cannot be undone: ask first, naming them.
            if (author) setRemoving({ id, text: item.text, author });
            else return remove(id, item.text);
          } : undefined}
          onRestore={props.onDismissKept ? (id) => {
            // A message the runner never took goes back to the composer, after what is already there.
            const item = props.kept?.find((candidate) => candidate.id === id);
            if (!item) return;
            props.onDraftChange(draft.trim() ? `${draft}\n\n${item.text}` : item.text);
            props.onDismissKept?.(id);
            composer.current?.focus();
          } : undefined}
          onDismiss={props.onDismissKept} />
        {/* Present before anything is kept, so a screen reader hears it when something is. */}
        {props.kept ? <span className="tm-visually-hidden" role="status">{props.sentNote
          ?? (props.kept.some((item) => !item.error) ? 'Sends when the runner is back.' : props.kept.length ? 'Not sent.' : '')}</span> : null}
        {editing ? <div className="tm-agent-session__editing">
          <Pencil size={13} aria-hidden="true" />Editing queued message
          <button type="button" className="ghost-button" onClick={cancelEdit} disabled={busy}>Cancel</button>
        </div> : null}
        <label className="tm-visually-hidden" htmlFor={`agent-draft-${task.id}`}>{editing ? 'Edit queued message' : 'Message'}</label>
        <textarea className="tm-composer__input" ref={composer} id={`agent-draft-${task.id}`} rows={3} value={editing?.text ?? draft} readOnly={busy}
          aria-describedby={hint ? `agent-composer-note-${task.id}` : undefined} maxLength={TASK_INSTRUCTION_MAX_LENGTH}
          placeholder={questionPending ? questionPrompt : mode ? delivery[mode].placeholder : 'Continue the work'}
          onPaste={composerFiles.paste}
          onFocus={() => warm?.()}
          onChange={(event) => { if (editing) setEditing({ ...editing, text: event.target.value }); else props.onDraftChange(event.target.value); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (editing && event.key === 'Escape' && !busy) { event.preventDefault(); event.stopPropagation(); cancelEdit(); }
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (editing) saveEdit(); else void submit(); }
          }} />
        {editing?.attachmentIds.length ? <ul className="task-attachments" aria-label="Queued attachments">{editing.attachmentIds.map((id) => {
          const attachment = props.attachments.find((file) => file.id === id);
          return attachment ? <StoredAttachmentChip key={id} attachment={attachment} label="Attached" disabled={busy}
            {...(props.onReadAttachment ? { onRead: () => props.onReadAttachment!(id) } : {})}
            onRemove={() => setEditing({ ...editing, attachmentIds: editing.attachmentIds.filter((value) => value !== id) })} /> : null;
        })}</ul> : null}
        {props.pointed && !editing ? <PointedContext pointed={props.pointed.element} onDismiss={props.pointed.onDismiss} /> : null}
        </AttachmentComposerShell>
      </form>
      {currentError || props.draftError || props.sentError || fileError || sharing.error
        ? <p className="tm-error" role="alert">{currentError ?? props.draftError ?? props.sentError ?? fileError ?? sharing.error}</p> : null}
    </div></div> : props.readOnly && props.foot ? (
      // Read, the composer's place says who drives and holds the reader's own steps.
      <div className="tm-agent-session__dock"><div className="tm-agent-session__footer">
        {props.foot(sessionMenu)}
        {sharing.error ? <p className="tm-error" role="alert">{sharing.error}</p> : null}
      </div></div>
    ) : null}
    <Presence>{removing ? <ConfirmDialog title={`Remove the message from ${removing.author}?`} body="Removing it cannot be undone."
      confirmLabel="Remove message" onCancel={() => setRemoving(undefined)}
      onConfirm={() => { setRemoving(undefined); void remove(removing.id, removing.text); }} /> : null}</Presence>
  </section>;
}

function ReviewTurn({ turn, billedBefore, review, onShowReview }: {
  turn: SessionTurn;
  billedBefore?: ConnectionBilling;
  review: Task['projection']['agentReview'];
  onShowReview?(): void;
}) {
  const outcome = reviewTurnOutcome(turn, review);
  // A review runs on the task session's connection, and says whom it billed as turns do.
  const billed = useBilledTo()(runBilling(turn.run), billedBefore);
  return <div className="tm-turn tm-turn--row tm-turn--review">
    <span className="tm-turn__mark"><AgentMark size={13} /></span>
    <span className="tm-turn__label">Agent review</span>
    {outcome ? <span className="tm-turn__review-state">{outcome}</span> : null}
    {billed ? <span className="tm-turn__billed">{billed}</span> : null}
    {onShowReview ? <button type="button" className="ghost-button" onClick={onShowReview}>Open review</button> : null}
  </div>;
}


function savedReading(taskId: string): ReadingPosition | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(READING_KEY) ?? 'null') as Partial<ReadingPosition> | null;
    return saved?.taskId === taskId && typeof saved.top === 'number' && Number.isFinite(saved.top)
      ? { taskId, top: saved.top, firstTurnKey: saved.firstTurnKey, clip: typeof saved.clip === 'number' ? saved.clip : 0, following: saved.following !== false }
      : undefined;
  } catch { return undefined; }
}
