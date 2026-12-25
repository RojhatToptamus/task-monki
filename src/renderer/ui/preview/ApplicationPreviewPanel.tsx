import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Crosshair, MoreHorizontal, PanelRight } from 'lucide-react';
import type { PreviewButtons } from '../../model/teamPreview';
import type { AttemptSummary } from 'previewhost';
import type { PreviewConfigurationFile } from '../../../shared/applicationPreview';
import type { TaskPreviewState } from '../../../shared/collab/domain';
import type { WorktreeRecord } from '../../../shared/contracts';
import type { PreviewReading } from '../../api/previewReads';
import {
  previewBlockerCount,
  previewStatusRow,
  sharedPreviewRow,
  type PreviewPrimaryAction,
  type PreviewSecondaryAction,
  type PreviewWorktreeAvailability
} from '../../model/applicationPreviewPanel';
import { applicationPreviewStatus } from '../../model/applicationPreviewStatus';
import { latestRunMeta, previewAddress, previewRunRows, primaryService, type PreviewAddress } from '../../model/applicationPreviewRuns';
import { isTurnUnderWay } from '../../../shared/chat';
import { DRAFT_REQUEST, investigationRequest, proposalSummary } from '../../model/previewAgentRequests';
import { previewConfigurationChanges, type PreviewConfigurationChange } from '../../model/previewConfigurationChanges';
import { AccessibleTab } from '../AccessibleTabs';
import { ActionMenu, type ActionMenuItem } from '../ActionMenu';
import { DecisionBlock } from '../DecisionBlock';
import { Chip } from '../StatusBadge';
import { ApplicationActivity } from './ApplicationActivity';
import { ApplicationConfiguration, type ConfigurationView, type PreviewEditorDraft } from './ApplicationConfiguration';
import { ApplicationLogs } from './ApplicationLogs';
import { SideChat } from '../chat/SideChat';
import { FloatingSidePanel } from '../TaskSidePanel';
import { Presence } from '../presence';
import { OverviewSection } from '../TaskOverview';
import type { PreviewAgentChat, PreviewAgentHost, PreviewProposalActions } from './PreviewAgentProps';
import { PreviewAttemptConfiguration } from './PreviewAttemptConfiguration';
import { PreviewDiagnosisBlock, PreviewProjectFacts, PreviewRequirementsBlock, PreviewRunApprovalBlock, PreviewWorktreeBlock } from './PreviewDecisionBlocks';
import { openPreviewAddress, PreviewAddressActions } from './PreviewAddress';
import { expected, message, PreviewDialog } from './previewPresentation';
import { useNotify } from '../NotifyContext';
import { usePreviewData } from './previewData';
import { useHost } from '../hostContext';
import { useKept } from '../kept';
import { Bone, Skeleton } from '../Skeleton';
import { serves } from '../../api/hostClient';

const STATIC_DRAFT = '# Describe the services this project needs.\nname: application\ntype: static\ndirectory: .\n';

/**
 * The task's preview, read from its source while the panel shows: one read at a time, again
 * after the source's wait, at once when the page comes back into view, when a run's log says it
 * ended, or when `heard` (what the hub's directory last heard of it) changes.
 */
function usePreviewReading(taskId: string, enabled: boolean, heard?: TaskPreviewState) {
  const source = usePreviewData();
  const [reading, setReading] = useKept<PreviewReading>(useHost(), `preview ${taskId}`);
  const [error, setError] = useState<string>();
  const readNow = useRef<() => void>(() => undefined);
  // A run that starts moves on without the hub hearing of each step: it is read sooner.
  const startingRef = useRef(false);
  startingRef.current = heard === 'STARTING' || Boolean(reading?.snapshot?.status?.candidate);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let reading = false;
    let refreshPending = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      if (disposed || document.visibilityState !== 'visible') return;
      if (reading) {
        refreshPending = true;
        return;
      }
      clearTimeout(timer);
      reading = true;
      try {
        const value = await source.read(taskId);
        if (!disposed) {
          setReading(value);
          setError(undefined);
        }
      } catch (cause) {
        if (!disposed) setError(message(cause));
      }
      reading = false;
      if (!disposed) timer = setTimeout(() => void read(), refreshPending ? 0 : source.statusPollMs(startingRef.current));
      refreshPending = false;
    }
    const visible = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') void read();
    };
    readNow.current = () => void read();
    const stopEnded = source.onRunEnded?.(() => void read());
    void read();
    document.addEventListener('visibilitychange', visible);
    return () => {
      disposed = true;
      readNow.current = () => undefined;
      stopEnded?.();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [taskId, enabled, source, heard, setReading]);
  return { reading, snapshot: reading?.snapshot ?? undefined, error, refresh: () => readNow.current() };
}

export function worktreeAvailability(worktree: WorktreeRecord | undefined, pending: boolean): PreviewWorktreeAvailability {
  if (!worktree) return { state: 'absent', pending };
  const external = worktree.ownership === 'EXTERNAL';
  if (['MISSING', 'PRUNABLE', 'REMOVED'].includes(worktree.status)) return { state: 'missing', external, pending };
  if (worktree.status === 'ERROR') return { state: 'failed', external, pending };
  return { state: 'available' };
}

/**
 * The Overview's Preview section: the state and since when, then the serving addresses. Without a
 * serving run, the line says how the last run ended. The section link opens the Preview tab.
 */
export function ApplicationPreviewOverview({ taskId, onOpen, runner, window: previewWindow }: {
  taskId: string;
  onOpen(): void;
  /** A runner task's: read while its runner answers and has a preview set up. */
  runner?: { online: boolean; away?: string; state: TaskPreviewState };
  /** A runner task's app opens in this client's preview window, and Point points at it there, in place of its addresses. */
  window?: PreviewButtons & { onOpen(): void; onPoint(): void };
}) {
  const { ops } = useHost();
  const reasonId = useId();
  const reads = runner ? runner.online && runner.state !== 'UNAVAILABLE' : true;
  const { reading, snapshot, error } = usePreviewReading(taskId, reads, runner?.state);
  const notify = useNotify();
  if (reads && !reading && !error) return <div aria-busy="true" data-reading=""><Skeleton><Bone size="medium" /></Skeleton></div>;
  if (!snapshot?.status && !error) return null;
  // A runner's preview read before it went away, or before its setup went, is not where it stands now.
  if (runner && (!runner.online || runner.state === 'UNAVAILABLE')) return null;
  const status = snapshot?.status;
  // A runner's preview is Ready, and serving since, only once its hub serves it: the card and its window button read one state.
  const reachable = !runner || runner.state === 'SERVING';
  const serving = status?.active;
  const services = serving
    ? Object.keys(serving.services ?? {}).flatMap((id) => {
        const address = previewAddress(status, id);
        return address ? [{ id, address }] : [];
      })
    : [];
  // A single application needs no name beside its address; named services are rows.
  const application = serving && !Object.keys(serving.services ?? {}).length ? previewAddress(status) : undefined;
  const last = previewRunRows(status, !!snapshot?.restoredRun)[0];
  const servingSince = serving && reachable ? previewRunRows(status, false).find((run) => run.attempt.id === serving.id)?.time : undefined;
  const line = error
    ? error
    : serving
      ? servingSince ? `Since ${servingSince}` : undefined
      : last
        ? last.cause ? `Last run ${last.time}, ${last.cause}` : `Last run ${last.time}`
        : 'No runs';
  const open = (address: PreviewAddress) => {
    if (serving) void openPreviewAddress(ops, taskId, serving.id, address).catch((cause) => notify(message(cause), 'error'));
  };
  // A runner's app opens in this client's window, as on its Preview tab; why it cannot is said beside it.
  const windowReason = previewWindow?.disabled ? previewWindow.reason : undefined;
  const windowSteps = previewWindow && serving ? (
    <div className="tm-preview-overview__steps">
      {previewWindow.point ? (
        <button type="button" className="outline-button button--sm" disabled={previewWindow.point.disabled} onClick={previewWindow.onPoint}>
          <Crosshair size={13} aria-hidden="true" />Point
        </button>
      ) : null}
      <button type="button" className="outline-button button--sm" disabled={previewWindow.disabled}
        aria-describedby={windowReason ? reasonId : undefined} onClick={previewWindow.onOpen}>Open app</button>
      {windowReason ? <span id={reasonId} className="tm-preview-overview__line">{windowReason}</span> : null}
    </div>
  ) : null;
  return (
      <OverviewSection
        title="Preview"
        inset
        className="tm-preview-overview"
        aside={<button type="button" className="tm-osection__link" onClick={onOpen}>Open preview</button>}
      >
        <p className="tm-preview-overview__state">
          <span>{error ? 'Unavailable' : applicationPreviewStatus(status, !!snapshot?.approval, reachable).label}</span>
          {line ? <span className="tm-preview-overview__line">{line}</span> : null}
        </p>
        {previewWindow ? windowSteps : application ? (
          <PreviewAddressActions name="Application" address={application} onOpen={open} />
        ) : services.length ? (
          <dl className="tm-props">
            {services.slice(0, 3).map((row) => (
              <div className="tm-props__row" key={row.id}>
                <dt>{row.id}</dt>
                <dd><PreviewAddressActions name={row.id} address={row.address} onOpen={open} /></dd>
              </div>
            ))}
          </dl>
        ) : null}
        {!previewWindow && services.length > 3 ? <p className="tm-preview-overview__more">{services.length - 3} more in Preview</p> : null}
      </OverviewSection>
  );
}

type Section = 'Activity' | 'Configuration' | 'Logs';

export function ApplicationPreviewPanel({
  taskId,
  projectName,
  worktree,
  worktreePending = false,
  agent,
  proposals,
  onTaskAgent,
  onRestoreWorktree,
  onPrepareWorktree,
  onReconnectCheckout,
  onModalOpenChange,
  agentHost,
  controls = true,
  runner,
  onOpenApp,
  window: previewWindow
}: {
  taskId: string;
  projectName?: string;
  /**
   * The person runs the preview: its configuration, start, stop and approval where its host lets
   * them approve, and its agent, as This computer's owner and a runner task's driver do.
   * Otherwise it is read, not run, here.
   */
  controls?: boolean;
  /** A runner task's: whether the runner answers now, and what the hub last heard the preview doing. */
  runner?: { online: boolean; away?: string; state: TaskPreviewState };
  /** Opens the serving app where this client opens it: a runner's through the hub's window. */
  onOpenApp?(): void;
  /**
   * A runner task's preview window in this client: Point, and for those
   * who do not run the preview, Open app too, with why it waits when the state does not say it.
   */
  window?: PreviewButtons & { onOpen(): void; onPoint(): void };
  /** The task worktree: the folder commands run in, and the state that decides whether Preview can run at all. */
  worktree?: WorktreeRecord;
  worktreePending?: boolean;
  /** The task's Preview conversation; absent when this task cannot converse, such as a Design. */
  agent?: PreviewAgentChat;
  /** The agent's proposal under review and the actions that settle it. */
  proposals?: PreviewProposalActions;
  onTaskAgent?(text: string): void | Promise<void>;
  onRestoreWorktree?(): void | Promise<void>;
  onPrepareWorktree?(): void | Promise<void>;
  onReconnectCheckout?(): void;
  onModalOpenChange?(open: boolean): void;
  /** Where the task page shows the Preview agent: its side sheet, open state and focus. */
  agentHost?: PreviewAgentHost;
}) {
  const { ops, facts, previewSecrets } = useHost();
  // The host opens the serving app's addresses on this machine only where it is This computer.
  const opensAddresses = serves(facts, 'openApplicationPreview');
  // The task's worktree decides whether the preview can run at all.
  const availability: PreviewWorktreeAvailability = controls ? worktreeAvailability(worktree, worktreePending) : { state: 'available' };
  const notify = useNotify();
  const { reading, snapshot, error: readError, refresh } = usePreviewReading(taskId, (runner ? runner.online : true) && (!controls || !!worktree), runner?.state);
  const projectDirectory = snapshot?.projectDirectory ?? worktree?.worktreePath;
  const root = useRef<HTMLElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<Section>('Activity');
  // Opened from Activity, Logs takes the focus with it, so it never stays on a hidden button.
  const focusLogs = useRef(false);
  useEffect(() => {
    if (!focusLogs.current || section !== 'Logs') return;
    focusLogs.current = false;
    document.getElementById('preview-tab-Logs')?.focus();
  }, [section]);
  const [view, setView] = useState<ConfigurationView>('Configuration');
  const [draft, setDraft] = useState<PreviewEditorDraft>();
  const [previous, setPrevious] = useState<PreviewConfigurationFile>();
  const [reconciliation, setReconciliation] = useState<{ text: string; changes: string[]; concealedKeys: string[] }>();
  const [conflicts, setConflicts] = useState<PreviewConfigurationFile[]>();
  const [asRun, setAsRun] = useState<AttemptSummary>();
  // Without a host (a repository Design), the Preview keeps its own toggle and
  // opens the agent as the same floating sheet over itself.
  const [ownAgent, setOwnAgent] = useState({ open: false, focus: false });
  const ownAgentToggle = useRef<HTMLButtonElement>(null);
  const host: PreviewAgentHost = agentHost ?? {
    open: ownAgent.open,
    onOpenChange: (open, focus = false) => setOwnAgent({ open, focus: open && focus }),
    slot: null,
    docked: false,
    autoFocus: ownAgent.focus,
    toggleRef: ownAgentToggle
  };
  const agentOpen = host.open;
  // The preview has one chat of its own; it begins with its first message.
  const [begunChatId] = useState(() => crypto.randomUUID());
  const agentChatId = agent?.detail.chats.find((chat) => chat.kind === 'PREVIEW')?.id ?? begunChatId;
  const [running, setRunning] = useState(false);
  // A step the person may take keeps its place while its host is away, and waits: why is said once beside the steps (DESIGN.md §6.1).
  const held = runner && !runner.online ? runner.away : undefined;
  const heldId = useId();
  const heldBy = held ? heldId : undefined;
  const windowReasonId = useId();
  const pointButton = previewWindow?.point ? (
    <button type="button" className="outline-button" disabled={previewWindow.point.disabled} onClick={previewWindow.onPoint}>
      <Crosshair size={16} aria-hidden="true" />Point
    </button>
  ) : null;
  // A menu says a disabled item's reason inline, in the item (DESIGN.md §10).
  const heldItems = (items: ActionMenuItem[]) => (held ? items.map((item) => (item.disabled ? { ...item, disabledReason: held } : item)) : items);
  const busy = running || Boolean(held);
  const [actionError, setActionError] = useState<{ message: string; state: string }>();
  const [dismissed, setDismissed] = useState<string>();
  const [logSelection, setLogSelection] = useState<{ attemptId: string; source?: string; failure?: boolean }>();
  const [secretReferences, setSecretReferences] = useState<string[]>();
  const [confirmData, setConfirmData] = useState(false);
  const [restartChanges, setRestartChanges] = useState<{ id: string; changes?: PreviewConfigurationChange[] }>();
  const loadedProposal = useRef<string | undefined>(undefined);

  const proposal = proposals?.state?.draft;
  const agentRuns = agent?.detail.runs.filter((candidate) => candidate.chatId === agentChatId) ?? [];
  const agentDisabledReason = agent ? agent.host.away : 'The Preview agent is not available here.';
  const questionPending = agent?.detail.interactionRequests.find((item) => item.status === 'PENDING' && agentRuns.some((candidate) => candidate.id === item.runId));
  const status = snapshot?.status;
  const serving = status?.active;
  const latest = status?.candidate ?? status?.latest;
  const review = snapshot?.approval ?? snapshot?.restartReview;
  const reviewId = snapshot?.approval?.attemptId ?? snapshot?.restartReview?.id;
  const requirements = snapshot?.requirements
    ? { ...snapshot.requirements, secrets: snapshot.approval?.secrets ?? snapshot.requirements.secrets }
    : undefined;
  const blockers = previewBlockerCount(requirements);
  const dirty = !!draft && (!!draft.draftId || draft.text !== draft.original?.text);
  const diagnosis = snapshot?.diagnosis?.attemptId !== dismissed ? snapshot?.diagnosis : undefined;
  const agentWorking = agentRuns.some((candidate) => isTurnUnderWay(candidate.status));
  const waitingForAgent = !!draft?.draftId && agentWorking;
  const editable = (!serving || !snapshot?.designAttempts?.includes(serving.id)) && !waitingForAgent;
  const available = availability.state === 'available';
  // A run the runner canceled because it could not approve it: why is everyone's to read, its driver's first.
  const stoppedLatest = reading?.stopped && reading.stopped.attemptId === latest?.id ? reading.stopped : undefined;
  // A reader opens the preview while it starts or serves, or points while its window is open; with
  // nothing to open, the tab offers nothing. Why it waits is said unless the status chip says it.
  const chipShown = Boolean(controls || status || review || stoppedLatest);
  const readerWindow = !controls && previewWindow && (runner?.state === 'STARTING' || runner?.state === 'SERVING' || previewWindow.point) ? previewWindow : undefined;
  const windowReason = previewWindow?.reason && (previewWindow.reason !== previewWindow.stateReason || !chipShown) ? previewWindow.reason : undefined;
  const row = !controls ? sharedPreviewRow(status, Boolean(review), Boolean(stoppedLatest)) : previewStatusRow({
    stopped: Boolean(stoppedLatest),
    snapshot,
    unavailable: !!readError,
    worktree: availability,
    agentDisabledReason,
    agentWorking,
    dirty,
    proposal: !!draft?.draftId,
    blockers,
    busy
  });
  // An action error stays visible until the Preview or agent result it described moves on.
  const stateKey = [status?.active?.id, status?.candidate?.id, status?.latest?.id, status?.latest?.state, !!snapshot?.approval, !!snapshot?.restartReview, proposal?.id].join('|');
  const error = actionError && actionError.state === stateKey ? actionError.message : undefined;
  const setError = (value: string | undefined) => setActionError(value ? { message: value, state: stateKey } : undefined);

  // A question opens the conversation where it is answered, once per question.
  const [seenQuestionId, setSeenQuestionId] = useState<string>();
  if (questionPending?.id !== seenQuestionId) {
    setSeenQuestionId(questionPending?.id);
    if (questionPending) host.onOpenChange(true);
  }
  // A new approval or a new failure follows from what the person just did; it is decided in Activity.
  const attentionKey = { review: reviewId, failure: diagnosis?.attemptId };
  const [seenAttention, setSeenAttention] = useState<typeof attentionKey>();
  if (snapshot && (!seenAttention || seenAttention.review !== attentionKey.review || seenAttention.failure !== attentionKey.failure)) {
    setSeenAttention(attentionKey);
    const arrived = !!seenAttention && ((!!attentionKey.review && attentionKey.review !== seenAttention.review) || (!!attentionKey.failure && attentionKey.failure !== seenAttention.failure && !dirty));
    if (arrived) setSection('Activity');
  }

  async function run(action: () => Promise<unknown>) {
    setRunning(true);
    setError(undefined);
    try {
      await action();
      refresh();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setRunning(false);
    }
  }
  async function loadFile(nextView: ConfigurationView = 'Configuration', createWhenMissing = false) {
    const value = await ops.readApplicationPreviewFile({ taskId });
    setDraft(value.file ? { original: value.file, text: value.file.text } : createWhenMissing ? { text: STATIC_DRAFT } : undefined);
    setPrevious(value.previous);
    setReconciliation(value.reconciliation);
    setConflicts(value.files);
    setView(nextView);
    setAsRun(undefined);
    setSection(value.file || createWhenMissing ? 'Configuration' : 'Activity');
  }
  useEffect(() => {
    if (!proposal || proposal.id === loadedProposal.current) return;
    let disposed = false;
    void ops.readApplicationPreviewFile({ taskId, draftId: proposal.id }).then(
      (value) => {
        if (disposed) return;
        loadedProposal.current = proposal.id;
        setDraft({ original: value.original, text: proposal.yaml, draftId: proposal.id });
        setAsRun(undefined);
        setSection('Configuration');
        setView('Changes');
      },
      (cause) => {
        if (!disposed) setError(message(cause));
      }
    );
    return () => {
      disposed = true;
    };
  }, [taskId, proposal]);
  // The restart review compares the serving run's text with the file once per review.
  useEffect(() => {
    const id = snapshot?.restartReview?.id;
    if (!id || restartChanges?.id === id) return;
    let disposed = false;
    void ops.readApplicationPreviewFile({ taskId }).then(
      (value) => {
        if (disposed) return;
        setRestartChanges({ id, changes: value.previous && value.file ? previewConfigurationChanges(value.previous.text, value.file.text) : undefined });
      },
      () => {
        if (!disposed) setRestartChanges({ id });
      }
    );
    return () => {
      disposed = true;
    };
  }, [taskId, snapshot?.restartReview?.id, restartChanges?.id]);

  /** Sends one message to the Preview agent from outside its panel and shows the conversation. */
  async function requestAgent(text: string) {
    if (!agent?.host.writing) return;
    const value = await ops.readApplicationPreviewFile({ taskId });
    if (value.files) {
      setConflicts(value.files);
      setSection('Configuration');
      return;
    }
    openAgent();
    await agent.host.writing.send({ chatId: agentChatId, side: 'PREVIEW', id: crypto.randomUUID(), text });
  }
  async function discardProposal() {
    if (proposals && proposal) await proposals.discard(taskId);
  }
  async function save(startAfter: boolean) {
    if (!draft) return;
    if (draft.draftId && proposals) {
      const validation = await proposals.validate(taskId, draft.draftId, draft.text);
      if (validation.status !== 'VALID') throw new Error(validation.issues.map((issue) => issue.message).join('\n'));
      await proposals.accept(taskId, draft.draftId, draft.text);
    } else await ops.saveApplicationPreviewFile({ taskId, original: draft.original, text: draft.text });
    const saved = await ops.readApplicationPreviewFile({ taskId });
    setDraft(saved.file ? { original: saved.file, text: saved.file.text } : undefined);
    setPrevious(saved.previous);
    // Starting shows its own outcome; a plain save changes nothing else on screen.
    if (!startAfter) notify(`${saved.file?.name ?? 'preview.yaml'} saved`, 'success');
    if (startAfter) {
      setSection('Activity');
      await ops.startApplicationPreview({ taskId });
    }
    root.current?.querySelector<HTMLButtonElement>('[data-preview-primary]')?.focus();
  }
  async function cancel() {
    if (reviewId) await ops.cancelApplicationPreview({ taskId, attemptId: reviewId });
    else if (status?.candidate) await ops.cancelApplicationPreview({ taskId, attemptId: status.candidate.id });
  }
  const openAddress = (address: PreviewAddress) => {
    if (serving) void run(() => openPreviewAddress(ops, taskId, serving.id, address));
  };
  /** The worktree steps are the checkout's owner's; without one, the block says why and offers none. */
  const worktreeSteps: Partial<Record<PreviewPrimaryAction, unknown>> = {
    'restore-worktree': onRestoreWorktree, 'prepare-worktree': onPrepareWorktree, 'reconnect-checkout': onReconnectCheckout
  };
  // The status row names the primary service; it opens at its routed host name, which is the
  // origin the app allows (its numeric address would fail CORS).
  const primary = primaryService(status);
  const primaryAddress = previewAddress(status, primary);
  /** Starting is followed in Activity, where its approval and outcome appear. */
  const start = () => {
    setSection('Activity');
    return run(() => ops.startApplicationPreview({ taskId }));
  };
  const stop = () => run(() => ops.stopApplicationPreview({ taskId, expected: expected(status) }));
  function showLogs(attemptId: string, source?: string, failure = false) {
    focusLogs.current = true;
    setLogSelection({ attemptId, source, failure });
    setSection('Logs');
  }
  /** Opens the agent; `focus` when the person asked for it, so a restored or question-opened panel never takes focus. */
  function openAgent(focus = false) {
    host.onOpenChange(true, focus);
  }
  function closeAgent() {
    host.onOpenChange(false);
  }
  /** Shows the requirements, approval or failure that holds the preview: Activity, top, focused. */
  function showAttention() {
    setSection('Activity');
    requestAnimationFrame(() => {
      if (main.current) main.current.scrollTop = 0;
      root.current?.querySelector<HTMLElement>('[data-preview-attention]')?.focus({ preventScroll: true });
    });
  }
  function sendToTaskAgent(text: string) {
    void run(async () => {
      await onTaskAgent?.(text);
    });
  }
  function handoff() {
    sendToTaskAgent(
      diagnosis
        ? `Investigate this Preview failure before proposing changes.\n${diagnosis.service ?? 'Application'}: ${diagnosis.observed}\n${diagnosis.excerpt ?? ''}\n${diagnosis.unknown}\nInspect preview.yaml and the relevant project code. Explain the proposed fix before executing it.`
        : 'Inspect preview.yaml and the project requirements. Explain the proposed changes before executing them. Keep secret values concealed.'
    );
  }
  const investigate = () => void run(() => requestAgent(investigationRequest(diagnosis!)));
  /** The diagnosis names the fix; this is the control that performs it. */
  function recommended() {
    if (!diagnosis) return;
    switch (diagnosis.action) {
      case 'task-agent':
        return onTaskAgent ? handoff() : investigate();
      case 'logs':
        return showLogs(diagnosis.attemptId, diagnosis.service, true);
      case 'docker':
        return void start();
      case 'image':
        return diagnosis.command ? void navigator.clipboard.writeText(diagnosis.command) : undefined;
      case 'cleanup':
        return void stop();
      case 'secrets':
        return previewSecrets ? setSecretReferences(requirements?.secrets.map((item) => item.id) ?? []) : showAttention();
      case 'source':
        return setSection('Activity');
      case 'readiness':
        return void run(() => loadFile());
      default:
        return investigate();
    }
  }
  const agentDisabled = Boolean(agentDisabledReason);
  const investigateItem = { label: 'Investigate with Preview agent', disabled: agentDisabled || busy, disabledReason: agentDisabledReason, onSelect: investigate };
  /** Diagnoses whose recommended fix is the agent's reading show one investigate control instead of two. */
  const diagnosisInvestigates =
    !!diagnosis && (['agent', 'install', 'command'].includes(diagnosis.action) || (diagnosis.action === 'task-agent' && !onTaskAgent));
  const actions: Record<PreviewPrimaryAction | PreviewSecondaryAction, () => void> = {
    'restore-worktree': () => void onRestoreWorktree?.(),
    'reconnect-checkout': () => onReconnectCheckout?.(),
    'prepare-worktree': () => void onPrepareWorktree?.(),
    draft: () => void run(() => requestAgent(DRAFT_REQUEST)),
    write: () => void run(() => loadFile('YAML', true)),
    'start-retained': () => {
      setSection('Activity');
      void run(() => ops.startRetainedApplicationPreview({ taskId }));
    },
    'save-and-review': () => void run(() => save(true)),
    approve: () => {
      setSection('Activity');
      void run(async () => {
        await ops.approveApplicationPreview({ taskId, attemptId: reviewId! });
        root.current?.querySelector<HTMLElement>('[role="status"]')?.focus();
      });
    },
    open: () => (onOpenApp ? onOpenApp() : void run(() => openPreviewAddress(ops, taskId, serving!.id, primaryAddress))),
    start: () => void start(),
    cancel: () => void run(cancel),
    stop: () => void stop(),
    discard: () =>
      void run(async () => {
        await discardProposal();
        await loadFile();
        notify('Proposal discarded');
      }),
    // Your own edits go back to the file as it was loaded; a file not yet written goes away.
    revert: () =>
      void run(async () => {
        if (draft?.original) setDraft({ original: draft.original, text: draft.original.text });
        else await loadFile();
        notify('Changes reverted');
      }),
    save: () => void run(() => save(false))
  };
  // Only actions with no other route: the tabs, the YAML toggle and the status row cover the rest.
  const writeVisible = row.primary?.action === 'write' || row.secondary.some((item) => item.action === 'write');
  const menu: ActionMenuItem[] = !available
    ? [
        ...(status?.data ? [{ label: 'Delete data…', danger: true, disabled: busy || !!serving || !!status.candidate, onSelect: () => setConfirmData(true) }] : [])
      ]
    : [
        ...(onTaskAgent ? [{ label: 'Send to task agent', disabled: busy, onSelect: handoff }] : []),
        ...(snapshot && !snapshot.hasConfigurationFile && !writeVisible
          ? [{ label: 'Write preview.yaml', disabled: busy || !editable, onSelect: () => void run(() => loadFile('YAML', true)) }]
          : []),
        // The keystore is This computer's: a runner binds no secret.
        ...(requirements?.secrets.length && previewSecrets
          ? [{ label: 'Manage required secrets', disabled: busy, onSelect: () => setSecretReferences(requirements.secrets.map((secret) => secret.id)) }]
          : []),
        ...(latest
          ? Object.entries(latest.services ?? {})
              .filter(([, service]) => service.type === 'job' && ['failed', 'canceled'].includes(service.state))
              .map(([job]) => ({
                label: `Run ${job} again`,
                disabled: busy || !!serving || !!status?.candidate || !!status?.busy,
                disabledReason: 'Stop the preview first.',
                onSelect: () => void run(() => ops.rerunApplicationPreviewJob({ taskId, attemptId: latest.id, job }))
              }))
          : []),
        // The file can change on disk after it was loaded; edits are reverted from the status row instead.
        ...(draft && !dirty && snapshot?.hasConfigurationFile ? [{ label: 'Reload preview.yaml', disabled: busy, onSelect: () => void run(() => loadFile(view)) }] : []),
        ...(snapshot?.canRestore
          ? [
              {
                label: 'Edit last run’s configuration',
                disabled: busy,
                onSelect: () =>
                  void run(async () => {
                    const value = await ops.readApplicationPreviewFile({ taskId });
                    if (!value.previous) throw new Error('The original file is no longer available.');
                    setDraft({ original: value.file, text: value.previous.text });
                    setAsRun(undefined);
                    setSection('Configuration');
                    setView('Changes');
                  })
              }
            ]
          : []),
        ...(snapshot?.hasConfigurationFile && serving && !snapshot.configurationChanged ? [{ label: 'Review update', disabled: !editable || busy || !!status?.candidate, onSelect: () => void start() }] : []),
        ...(snapshot && !snapshot.hasConfigurationFile
          ? [
              {
                label: 'Check for a plain static site',
                disabled: busy,
                onSelect: () =>
                  void run(async () => {
                    const setup = await ops.inspectApplicationPreviewSetup({ taskId });
                    const choice = setup.recommendations[0];
                    if (!choice) throw new Error('No folder with an index.html and no package manifest was found. Describe the services instead.');
                    setDraft({ text: `name: application\ntype: static\ndirectory: ${JSON.stringify(choice.directory)}\n` });
                    setAsRun(undefined);
                    setSection('Configuration');
                    setView('YAML');
                  })
              }
            ]
          : []),
        ...(status?.data
          ? [{ label: 'Delete data…', danger: true, disabled: busy || !!serving || !!status.candidate, disabledReason: 'Stop Preview before deleting its data.', onSelect: () => setConfirmData(true) }]
          : [])
      ];
  const needsRequirements = blockers > 0 && (!serving || !!review || snapshot?.configurationChanged);
  const empty = !!snapshot && available && !snapshot.hasConfigurationFile && !latest && !draft && !asRun;
  const tabs: Section[] = !controls ? ['Activity', 'Logs']
    : snapshot?.hasConfigurationFile || latest || draft || asRun ? ['Activity', ...(available ? ['Configuration' as const] : []), 'Logs'] : [];
  // What a runner task's preview waits on, said in place of its runs: nothing read yet, none set up.
  const readWaits = controls ? undefined
    : reading === undefined ? (runner?.online && !readError ? 'Reading the preview…' : undefined)
    : reading.snapshot === null ? 'No preview set up'
    : !reading.snapshot.hasConfigurationFile && !status ? 'No preview.yaml in this worktree'
    : undefined;
  const showConfiguration = (nextView?: ConfigurationView) => {
    setAsRun(undefined);
    setSection('Configuration');
    if (nextView) setView(nextView);
  };
  const agentConversation = agent && agentOpen ? (
    <SideChat
      kind="PREVIEW"
      title="Preview agent"
      detail={agent.detail}
      host={agent.host}
      chatId={agentChatId}
      onClose={closeAgent}
      returnFocusRef={host.toggleRef}
      docked={host.docked}
      focusToken={host.autoFocus ? 1 : 0}
      above={proposal ? (
        <div className="tm-preview-agent__proposal" role="status">
          <strong>{proposal.replacesExistingFile ? `Proposed changes to ${proposal.fileName}` : `Proposed ${proposal.fileName}`}</strong>
          {proposalSummary(proposal.yaml) ? <span>{proposalSummary(proposal.yaml)}</span> : null}
          <div className="tm-preview-agent__proposal-actions">
            <button type="button" className="ghost-button button--sm" onClick={() => {
              showConfiguration('Changes');
              // Floating over the Preview, the panel steps aside for the review.
              if (!host.docked) closeAgent();
            }}>View changes</button>
            <button type="button" className="primary-button button--sm" disabled={busy || !draft || draft.draftId !== proposal.id || agentWorking}
              title={agentWorking ? 'Wait for the agent to finish before saving.' : undefined} onClick={actions['save-and-review']}>Save and review</button>
          </div>
        </div>
      ) : undefined}
    />
  ) : null;
  const agentPanel = !agentConversation ? null
    : agentHost ? (agentHost.slot ? createPortal(agentConversation, agentHost.slot) : null)
    : <FloatingSidePanel>{agentConversation}</FloatingSidePanel>;
  const latestMeta = latestRunMeta(status);
  const notApproved = stoppedLatest ? (
    <DecisionBlock kind="Not approved" meta={latestMeta} tone="error" summary="The runner could not approve this run, so it stopped it."
      details={<ul className="tm-preview-facts"><li><span className="tm-preview-facts__key">Reason</span><span>{stoppedLatest.reason}</span></li></ul>} />
  ) : null;
  // What holds the preview, decided in Activity only: Configuration and Logs are never pushed down.
  const attentionBlock = !controls ? (
    diagnosis ? (
      <PreviewDiagnosisBlock diagnosis={diagnosis} meta={latestMeta} onOpenLogs={() => showLogs(diagnosis.attemptId, diagnosis.service, true)} />
    ) : notApproved
  ) : availability.state !== 'available' ? (
    <PreviewWorktreeBlock worktree={worktree} availability={availability} />
  ) : (needsRequirements || secretReferences) && requirements ? (
    <PreviewRequirementsBlock
      taskId={taskId}
      requirements={requirements}
      status={status}
      busy={busy}
      {...(heldBy ? { heldBy } : {})}
      run={run}
      onEditFile={() => void run(() => loadFile())}
      secretReferences={secretReferences}
      onSecretReferences={setSecretReferences}
      refresh={refresh}
    />
  ) : review ? (
    <PreviewRunApprovalBlock
      review={review}
      restart={!!snapshot?.restartReview}
      projectDirectory={projectDirectory}
      busy={busy}
      {...(heldBy ? { heldBy } : {})}
      changes={restartChanges?.id === snapshot?.restartReview?.id ? restartChanges?.changes : undefined}
      onViewChanges={() => void run(() => loadFile('Changes'))}
    />
  ) : notApproved ? (
    notApproved
  ) : snapshot?.configurationError ? (
    <DecisionBlock
      kind="preview.yaml has an error"
      tone="error"
      summary={snapshot.configurationError}
      actions={<button className="outline-button" disabled={busy} aria-describedby={heldBy} onClick={() => void run(() => loadFile('YAML'))}>Open preview.yaml</button>}
    />
  ) : diagnosis && !dirty ? (
    <PreviewDiagnosisBlock
      diagnosis={diagnosis}
      meta={latestMeta}
      primary={
        diagnosisInvestigates
          ? investigateItem
          : { label: diagnosis.actionLabel, disabled: busy, onSelect: recommended }
      }
      secondary={diagnosisInvestigates ? undefined : investigateItem}
      more={heldItems([
        ...(onTaskAgent && diagnosis.action !== 'task-agent' ? [{ label: 'Send to task agent', disabled: busy, onSelect: handoff }] : []),
        { label: 'Edit configuration', disabled: busy, onSelect: () => void run(() => loadFile()) },
        { label: 'Open in Logs', onSelect: () => showLogs(diagnosis.attemptId, diagnosis.service, true) },
        ...(serving ? [{ label: 'Dismiss', onSelect: () => setDismissed(diagnosis.attemptId) }] : [])
      ])}
      {...(heldBy ? { heldBy } : {})}
      onOpenLogs={() => showLogs(diagnosis.attemptId, diagnosis.service, true)}
    />
  ) : snapshot && !snapshot.hasConfigurationFile && latest && !dirty ? (
    <DecisionBlock
      kind="preview.yaml is missing"
      summary="The last run’s configuration can run again."
      actions={
        <button
          className="ghost-button"
          onClick={() => {
            setAsRun(latest);
            setSection('Configuration');
          }}
        >
          View last run’s configuration
        </button>
      }
    />
  ) : snapshot?.configurationChanged && serving ? (
    <DecisionBlock
      kind="preview.yaml changed"
      summary="The app still runs the earlier version."
      actions={
        <>
          <button className="outline-button" disabled={busy || !editable} aria-describedby={heldBy} onClick={() => void start()}>Restart with changes</button>
          <button className="ghost-button" disabled={busy} aria-describedby={heldBy} onClick={() => void run(() => loadFile('Changes'))}>View changes</button>
        </>
      }
    />
  ) : null;
  const attention = attentionBlock ? <div className="tm-preview-attention" data-preview-attention tabIndex={-1}>{attentionBlock}</div> : null;
  const primaryStep = row.primary && (!Object.hasOwn(worktreeSteps, row.primary.action) || worktreeSteps[row.primary.action]) ? row.primary : undefined;
  const primaryDisabled = !!primaryStep && (primaryStep.disabled || Boolean(held) || (primaryStep.action === 'save-and-review' && !editable));
  const workspace = (
    <section
      ref={root}
      className="tm-application-preview"
      aria-label="Application preview"
      onKeyDown={(event) => {
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          !reviewId ||
          busy ||
          (event.target as HTMLElement).closest('input, textarea, [role="menu"], .tm-side-conversation')
        )
          return;
        event.preventDefault();
        void run(async () => {
          await ops.cancelApplicationPreview({ taskId, attemptId: reviewId });
          root.current?.querySelector<HTMLButtonElement>('[data-preview-primary]')?.focus();
        });
      }}
    >
      <div ref={main} className="tm-application-preview__main">
        <header className="tm-preview-head">
          <div className="tm-preview-statusrow">
            <div className="tm-preview-statusline">
              <strong title={projectName ?? 'Application'}>{projectName ?? 'Application'}</strong>
              {chipShown ? (
                <span role="status" tabIndex={-1}>
                  {row.chip ? <Chip tone={row.chip.tone} label={row.chip.label} /> : <Bone size="short" />}
                </span>
              ) : null}
              {controls && opensAddresses && row.url && serving && primaryAddress ? (
                <span className="tm-application-preview__url">
                  <PreviewAddressActions name={primary ?? 'the application'} address={primaryAddress} label={primary} onOpen={openAddress} />
                </span>
              ) : null}
            </div>
            {controls ? <div className="tm-preview-statusrow__actions">
              {held ? <span id={heldId} className="tm-preview-statusrow__held">{held}</span> : null}
              {row.secondary.map((item) => (
                <button key={item.action} className={item.action === 'discard' || item.action === 'revert' ? 'ghost-button' : 'outline-button'} aria-describedby={heldBy} disabled={busy || (item.action === 'save' && !editable) || (item.action === 'draft' && agentWorking)} onClick={actions[item.action]}>
                  {item.label}
                </button>
              ))}
              {row.reason ? (
                <button type="button" className="ghost-button tm-preview-reason" title={row.primary?.disabledReason} onClick={showAttention}>
                  {row.reason}
                </button>
              ) : null}
              {pointButton}
              {primaryStep ? (
                <button
                  data-preview-primary
                  className="primary-button"
                  disabled={primaryDisabled}
                  title={waitingForAgent ? 'Wait for the Preview agent to finish before saving its proposal.' : primaryStep.disabledReason}
                  aria-describedby={heldBy}
                  onClick={actions[primaryStep.action]}
                >
                  {primaryStep.label}
                </button>
              ) : null}
              {agent && !agentHost ? (
                <button ref={ownAgentToggle} type="button" className="tm-detail__assistant" aria-pressed={agentOpen}
                  onClick={() => (agentOpen ? closeAgent() : openAgent(true))}>
                  <PanelRight size={16} aria-hidden="true" />
                  Preview agent
                </button>
              ) : null}
              {menu.length ? <ActionMenu label="More preview actions" tooltip="More actions" trigger={<MoreHorizontal size={16} aria-hidden="true" />} items={heldItems(menu)} /> : null}
            </div> : readerWindow ? <div className="tm-preview-statusrow__actions">
              {/* Someone who does not run the preview opens it, and points at it, as its driver does. */}
              {held ? <span id={heldId} className="tm-preview-statusrow__held">{held}</span>
                : windowReason ? <span id={windowReasonId} className="tm-preview-statusrow__held">{windowReason}</span> : null}
              {pointButton}
              <button type="button" className="primary-button" disabled={readerWindow.disabled}
                aria-describedby={held ? heldId : windowReason ? windowReasonId : undefined} onClick={readerWindow.onOpen}>Open app</button>
            </div> : null}
          </div>
          {tabs.length ? (
            <nav className="tm-tabs tm-preview-sections" role="tablist" aria-label="Preview sections">
              {tabs.map((item) => (
                <AccessibleTab
                  key={item}
                  id={`preview-tab-${item}`}
                  panelId={`preview-panel-${item}`}
                  label={item}
                  selected={section === item}
                  onSelect={() => {
                    if (item === 'Configuration' && !draft && !asRun) void run(() => loadFile());
                    else setSection(item);
                  }}
                />
              ))}
            </nav>
          ) : null}
        </header>
        <div className="tm-preview-body">
          {(readError && (controls || runner?.online)) || error ? <p role="alert" className="form-error">{error ?? readError}</p> : null}
          {controls && empty ? (
            <PreviewProjectFacts
              taskId={taskId}
              lead={
                row.primary?.action === 'write'
                  ? `Write preview.yaml to say how the app starts. Nothing runs until you approve it.${agent && agentDisabledReason ? ` ${agentDisabledReason}` : ''}`
                  : 'The agent reads the project and drafts preview.yaml, which says how the app starts. Nothing runs until you approve it.'
              }
            />
          ) : null}
          {tabs.length ? (
            <>
              <div role="tabpanel" id="preview-panel-Activity" aria-labelledby="preview-tab-Activity" hidden={section !== 'Activity'}>
                {readWaits ? <p className="tm-application-preview__empty" role="status">{readWaits}</p> : null}
                {attention}
                {readWaits ? null : <ApplicationActivity
                  status={status}
                  restoredRun={snapshot?.restoredRun}
                  addresses={controls && opensAddresses}
                  onLogs={showLogs}
                  {...(controls && opensAddresses ? { onOpenAddress: openAddress } : {})}
                  onConfigureLogs={agent ? (services) => {
                    const words = agent.host.draft(agentChatId, 'PREVIEW').text;
                    agent.host.onDraft(agentChatId, `${words ? `${words}\n\n` : ''}I need logs for ${services.join(', ')} inside Preview. Inspect their current external connections and project startup requirements. Propose managed services in preview.yaml so Preview captures their output. Explain folder access, dependencies, secrets and any port conflicts. Do not stop existing processes or save or run changes without my review.`, 'PREVIEW');
                    openAgent(true);
                  } : undefined}
                  {...(controls ? {
                    onAsRun: (attempt: AttemptSummary) => {
                      setAsRun(attempt);
                      setSection('Configuration');
                    }
                  } : {})}
                />}
              </div>
              {tabs.includes('Configuration') ? (
                <div role="tabpanel" id="preview-panel-Configuration" aria-labelledby="preview-tab-Configuration" hidden={section !== 'Configuration'}>
                  {asRun ? (
                    <PreviewAttemptConfiguration
                      taskId={taskId}
                      attempt={asRun}
                      status={status}
                      projectDirectory={projectDirectory}
                      onBack={() => {
                        setAsRun(undefined);
                        if (!draft) void run(() => loadFile());
                      }}
                    />
                  ) : null}
                  {!asRun && conflicts ? (
                    <div className="tm-preview-file-conflict">
                      <p>Keep one of these files. The other is renamed to end in .unused.</p>
                      {conflicts.map((file) => (
                        <section key={file.name}>
                          <h3>{file.name}</h3>
                          <pre>{file.text}</pre>
                          <button
                            className="outline-button"
                            onClick={() =>
                              void run(async () => {
                                await ops.chooseApplicationPreviewFile({ taskId, keep: file.name, files: conflicts });
                                await loadFile();
                              })
                            }
                          >
                            Keep {file.name}
                          </button>
                        </section>
                      ))}
                    </div>
                  ) : null}
                  {!asRun && reconciliation ? (
                    <div className="tm-preview-reconciliation">
                      <p>The last run used other settings than this file: {reconciliation.changes.join(', ') || 'hidden values'}.</p>
                      {reconciliation.concealedKeys.length ? (
                        <p>Values for {reconciliation.concealedKeys.join(', ')} cannot be restored. Enter them again.</p>
                      ) : null}
                      {reconciliation.changes.length ? (
                        <button
                          className="outline-button"
                          onClick={() => {
                            if (draft) setDraft({ ...draft, text: reconciliation.text });
                            setReconciliation(undefined);
                            setView('Changes');
                          }}
                        >
                          See the last run’s settings
                        </button>
                      ) : null}
                      <button className="ghost-button" onClick={() => setReconciliation(undefined)}>Not now</button>
                    </div>
                  ) : null}
                  {!asRun && draft && !conflicts ? (
                    <ApplicationConfiguration
                      draft={draft}
                      previous={previous}
                      view={view}
                      onView={setView}
                      onChange={(text) => setDraft({ ...draft, text })}
                      onSave={() => void run(() => save(false))}
                      busy={busy || !editable}
                    />
                  ) : null}
                </div>
              ) : null}
              <div role="tabpanel" id="preview-panel-Logs" aria-labelledby="preview-tab-Logs" hidden={section !== 'Logs'}>
                <ApplicationLogs
                  taskId={taskId}
                  status={status}
                  selection={logSelection}
                  onSelect={setLogSelection}
                  active={section === 'Logs' && (controls || Boolean(runner?.online))}
                  onTaskAgent={onTaskAgent ? sendToTaskAgent : undefined}
                />
              </div>
            </>
          ) : (
            attention
          )}
        </div>
      </div>
      <Presence>{agentPanel}</Presence>
      <Presence>{confirmData && status?.data ? (
        <PreviewDialog
          title="Delete the preview’s data?"
          busy={busy}
          onClose={() => setConfirmData(false)}
          onOpenChange={onModalOpenChange}
          footer={
            <>
              <button className="outline-button" disabled={busy} onClick={() => setConfirmData(false)}>Cancel</button>
              <button
                className="danger-button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await ops.deleteApplicationPreviewData({ taskId, expected: { attemptId: status.latest?.id ?? null, resources: status.data!.resources } });
                    setConfirmData(false);
                  })
                }
              >
                Delete data
              </button>
            </>
          }
        >
          <p>Deletes {status.data.resources.map((resource) => resource.name).join(', ')} and everything in it for this task.</p>
          {error ? <p className="form-error">{error}</p> : null}
        </PreviewDialog>
      ) : null}</Presence>
    </section>
  );
  return workspace;
}
