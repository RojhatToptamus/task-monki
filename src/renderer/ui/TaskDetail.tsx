import type { ConnectionSummary } from '../../shared/connections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import { connectionRuntimeState, namedConnection, type ActiveConnections } from '../model/connections';
import { useOpenConnections } from './useConnections';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject
} from 'react';
import { createPortal } from 'react-dom';
import { FolderGit2, GitBranch, ShipWheel } from 'lucide-react';
import {
  EMPTY_REVIEW_DRAFT,
  formatRemoteWorkNumber,
  getImplementationRetryReason,
  normalizePullRequestTitle,
  parsePullRequestFeedback,
  parseRemoteWorkSnapshot,
  pullRequestRefreshHold,
  remoteProviderName,
  worktreeBaseChangeBlocker,
  remoteWorkNoun,
  REVIEW_REQUEST_ITEM_LIMIT,
  type AskSubject,
  type DecideReviewFindingRequest,
  type DecideReviewRequestItemRequest,
  type ReviewRequestRecord,
  type ReviewResponseAnswer,
  type TaskReviewDraft
} from '../../shared/contracts';
import { reviewTurn } from '../../shared/pullRequestFeedback';
import { effectiveReviewFindings, effectiveReviewGateStatus, reviewAcceptsDecisions } from '../../shared/agentReviewFindings';
import type {
  ArtifactDescriptor,
  BranchPublicationRecord,
  CiRollupRecord,
  ClientTextExcerpt,
  DomainEvent,
  ExistingWorktree,
  Finding,
  GitHubRepositoryRecord,
  GitSnapshotRecord,
  AgentInteractionDecision,
  AgentItemRecord,
  AgentPlanRevisionRecord,
  AgentSessionRecord,
  AgentSettingsObservationRecord,
  AgentSubagentObservationRecord,
  AgentUsageSnapshotRecord,
  AgentExecutionSettings,
  AgentModel,
  AgentRuntimeState,
  AgentServerInstance,
  UpdateAgentNativeSessionRequest,
  InteractionRequestRecord,
  MergeSnapshotRecord,
  PullRequestCheckLog,
  PullRequestMergeMethod,
  PullRequestMergeOptions,
  PullRequestReply,
  PullRequestSnapshotRecord,
  PullRequestUpdate,
  ReplyToPullRequestResult,
  Repository,
  ReviewRollupRecord,
  RunRecord,
  Task,
  WorkflowPhase,
  WorktreeRecord
} from '../../shared/contracts';
import type { TaskAttachmentRecord } from '../../shared/attachments';
import { projectAgentExecutionSupport } from '../../shared/agentExecutionSupport';
import {
  canCreateDeliveryCommit,
  canStartRun
} from '../model/selectors';
import { describeHealthFinding } from '../model/debugDiagnostics';
import { AgentSession, type AgentSessionDriving, type AgentSessionProps, type ConversationSharing } from './AgentSession';
import { PreRunSetup, type PreRunSetupEdit } from './PreRunSetup';
import { BusyButton, ActionError, useAction, type ActionState } from './useAction';
import { ReviewWorkspace } from './ReviewWorkspace';
import { AgentMark } from './UiIcons';
import { ProviderMark } from './ProviderMark';
import { AskPanel, type AskConversation } from './AskPanel';
import { appendToDraft, discussionSubjectName, type AskSubjectNames } from '../model/sideQuestions';
import { persistPreviewAgentOpen, previewAgentOpen as storedPreviewAgentOpen } from '../model/workspaceLayout';
import { runHoldsTaskWorktree } from '../../shared/sideQuestions';
import { DockedSidePanel, FloatingSidePanel, useTaskSidePanelLayout } from './TaskSidePanel';
import { Presence } from './presence';
import { OverviewSkeleton } from './TaskPageSkeleton';
import { Skeleton } from './Skeleton';
import { InteractionAuditPanel } from './InteractionAuditPanel';
import { ProviderActivityPanel } from './ProviderActivityPanel';
import { ProviderOverviewPanel } from './ProviderOverviewPanel';
import { SubagentHierarchyPanel } from './SubagentHierarchyPanel';
import { TaskActionsMenu } from './TaskActionsMenu';
import { TaskLifecycleTrack } from './TaskLifecycleTrack';
import { phaseLifecycle } from '../model/taskLifecycle';
import { FindingRow } from './Findings';
import { buildReviewRequestInstruction, buildReviewRequestRecord, planReviewRequest, requestRepeatsTitle, reviewRequestInput, type ReviewRequestInput } from '../model/reviewFollowUp';
import { reviewChangesSince as reviewChangesSinceFor } from '../model/reviewScope';
import { buildDiscussionViews, buildReplyDrafts, changedPaths, repliedDiscussions, sentDiscussions, unaddressedDiscussions, type DiscussionView } from '../model/pullRequestFeedback';
import { buildPullRequestRecord, rerunnableCheck, type PullRequestRecordCheckRow } from '../model/pullRequestRecord';
import { baseMovedLine, personName } from '../model/formatting';
import { AskedComments, FailingChecks, PullRequestRecord } from './PullRequestRecord';
import { PrStatusCard } from './PrStatusCard';
import { MergePullRequestModal, ReplyToReviewersModal } from './PullRequestDialogs';
import { currentReviewRound, reviewRequestRounds } from '../model/reviewRounds';
import type { ReviewFindingView } from '../model/reviewWorkspace';
import {
  findCompletedCurrentImplementationRun,
  isActiveNonReviewRun,
  implementationRetryCause,
  selectNextAction,
  type NextActionId,
  type NextActionModel
} from '../model/nextAction';
import { selectOverviewDecisionOwner, selectPullRequestPlacement } from '../model/overviewDecision';
import { describeTaskAttention } from '../model/taskAttention';
import { getPostRunActionState } from '../model/postRunActions';
import {
  canRequestReviewChanges,
  describeReviewGateWord,
  describeRunFailureBanner,
  describeTaskClosure,
  stateRestatesColumn
} from '../model/taskView';
import {
  finishRequirementsForTask,
  getFinishEvidenceState,
  taskReviewGate
} from '../model/taskFinish';
import type { FinishRequirement } from '../model/taskFinish';
import type { Tone } from '../model/viewTypes';
import { humanizeEnum } from './display';
import {
  buildFailingChecksInvestigationPrompt,
  buildPrStatusActionState,
  buildPrStatusViewModel,
  isFreshnessProblem,
  pullRequestReadDueOnOpen,
  shouldShowPrStatusOnOverview
} from '../model/prStatus';
import {
  buildTaskActivityLedger,
  projectDebugTaskActivity,
  projectOverviewTaskActivity
} from '../model/taskActivity';
import { selectProgressRun } from '../model/runProgress';
import { buildReviewActivityViewModel, REVIEW_START_PENDING_TIMEOUT_MS } from '../model/reviewActivity';
import {
  isAgentNetworkAccessEnabled,
  formatAgentPermissionMode
} from '../model/agentPermissions';
import { AccessibleTab } from './AccessibleTabs';
import {
  ReviewPanel,
  type ReviewActionPauseReason
} from './ReviewPanel';
import { TaskActivityPanel, formatTaskActivityTimestamp } from './TaskActivityPanel';
import {
  DecisionSlot,
  InteractionDecision,
  interactionHeadline,
  OverviewRequest,
  OverviewSection,
  PropRow,
  SlotActions,
  SlotContent,
  SlotFacts,
  type SlotAction,
  type SlotFact
} from './TaskOverview';
import { CompletedChangeSummaryPanel } from './CompletedChangeSummaryCard';
import { conversationAnswer, conversationOwnership, conversationPreview, isActiveRunStatus, runStarters, sessionTurn } from '../model/agentSession';
import { conversationCaptureRunIds, selectCompletedRunChangeSnapshot } from '../model/completedChangeSummary';
import { ApplicationPreviewOverview, ApplicationPreviewPanel } from './preview/ApplicationPreviewPanel';
import type { PreviewAgentConversation } from './preview/PreviewAgentProps';
import { usePreviewProposalActions, type PreviewProposalSource } from './usePreviewProposal';
import {
  shouldShowMoveToReviewHeaderAction,
  canReviewExistingWork
} from '../model/taskReviewActions';
import { isReviewPhase } from '../model/taskPhase';
import {
  CreateDraftPrModal,
  ExistingWorkModal,
  MarkDoneModal
} from './TaskDetailModals';
import { ReportedQuote } from './ReportedQuote';
import { useArtifactReading } from './useArtifactReading';
import { useWalkthrough } from './useWalkthrough';
import { useReviewChanges } from './useReviewChanges';
import { useBefore } from './useBefore';
import { remoteSourceView } from '../model/remoteWork';
import { deliveryNoun, deliveryProvider } from '../model/deliveryWords';
import { gitHostRepositoryOf } from '../model/repositories';
import { pushYourself } from '../model/pushYourself';
import { CommandWell } from './CommandWell';
import { useGitHostLinks } from './gitHostLinks';
import { buildMergeConflictPromptTemplate, startsFromExistingWork } from '../../shared/promptTemplates';
import { droppedStartReason, worktreeSetupHold } from '../../shared/repositorySetup';
import { runnerAttributionRows, runnerAuthorshipNotes, runnerDeliveryState, runnerDeliveryView } from '../model/teamDelivery';
import { runnerAwayWork, runnerAwayWords, runnerPresence, runnerStateWords, teamDetailStatus, teamLifecycle, teamPhaseStatus } from '../model/team';
import { teamCardStatus } from '../model/taskList';
import { archiveHeld } from '../model/teamDriving';
import { runsPreview } from '../model/applicationPreviewPanel';
import { previewButtons } from '../model/teamPreview';
import { requestAction, requestDelivery, requestOnItsWay, requestsOwed, requestToTake, teamRequestNote } from '../model/teamRequests';
import type { ActionMenuItem } from './ActionMenu';
import { ConfirmDialog } from './ConfirmDialog';
import { RequestSlot, RunnerDriveBar, RunnerPlace } from './RunnerTaskParts';
import { RequestComposer, TaskRequests } from './TaskRequests';
import type { TeamTaskState } from './team/useTeamTask';
import type { TeamRequest } from '../api/hubClient';
import { serves } from '../api/hostClient';
import { useHost } from './hostContext';
import type { DeliveryRequesters } from '../../shared/deliveryAttribution';
import type { DeliveryAuthorship } from '../../shared/taskCommits';

/**
 * The steps of the person who drives the task: on this computer, its person; through a runner, its
 * driver. Without them the page is read, not driven: a teammate's view of a runner task.
 */
export interface TaskDriveActions {
  onStart(taskId: string, instruction?: string, settings?: AgentExecutionSettings, reviewRequest?: ReviewRequestRecord): Promise<void>;
  onCancel(runId: string): Promise<void>;
  onSteer(runId: string, instruction: string, id?: string): Promise<void>;
  onContinue: AgentSessionDriving['onContinue'];
  /** Asks the host to have the task's agent ready for the next message. */
  onWarm?: AgentSessionDriving['onWarm'];
  /** Sends a request from the Review tab as a follow-up that carries it item by item. */
  onSendReviewRequest(runId: string, instruction: string, request: ReviewRequestRecord): Promise<void>;
  onRetry: NonNullable<AgentSessionProps['onRetry']>;
  onRespondToInteraction(
    interaction: InteractionRequestRecord,
    decision: AgentInteractionDecision
  ): Promise<void>;
  onQueueInstruction: AgentSessionDriving['onQueue'];
  onEditInstruction: NonNullable<AgentSessionProps['onEditQueue']>;
  onSendInstruction: NonNullable<AgentSessionProps['onSendQueue']>;
  onReview(runId?: string): Promise<void>;
  onDecideReviewFinding?(input: DecideReviewFindingRequest): Promise<void>;
  onDecideReviewRequestItem?(input: DecideReviewRequestItemRequest): Promise<void>;
  onTransition(taskId: string, toPhase: WorkflowPhase): Promise<void>;
  /** Reopen undoes Archive: the host returns the task to the phase it was archived from. */
  onReopen(taskId: string): Promise<void>;
  /** Creates the pull request under its title, or, without one, pushes the branch's update to it. */
  onCreatePullRequest(taskId: string, title?: string, baseBranch?: string, closeIssue?: boolean): Promise<void>;
  /** Reads the pull request again: on this computer from GitHub, for a runner task through its runner. */
  onRefreshGitHub(taskId: string): Promise<void>;
}

export interface TaskDetailProps {
  /**
   * Present for the person who drives the task; see `TaskDriveActions`. What else the page offers
   * comes from the host's facts (`useHost`) and the task's state.
   */
  drive?: TaskDriveActions;
  /**
   * A task shared through the hub: its place in the team, the wheel, what the hub keeps
   * for an offline runner, its requests, and the preview's window. Absent for a task
   * only This computer holds.
   */
  team?: TeamTaskState;
  /** The person reads the task's safe view: no repository read, so nothing derived from the agent. */
  safe?: boolean;
  /** Older turns the host holds in earlier pages; absent once the pages reach the first run. */
  earlier?: { loading: boolean; onLoad(): void };
  /** A runner task's: the person's share setting, where the runner takes it. */
  sharing?: ConversationSharing;
  /** A runner task's: the turns the person reads as one row each, another person's unshared ones. */
  summaryRunIds?: readonly string[];
  /** For the driver of a runner task: who asked for the work the delivery holds, and the branch's commits not by the runner. */
  deliveryRequesters?: DeliveryRequesters;
  deliveryAuthorship?: DeliveryAuthorship;
  /** This computer's attachments; a runner task takes none. */
  attachmentOptions?: AgentSessionProps['attachmentOptions'];
  agentInstructions: AgentSessionProps['instructions'];
  agentDraft: string;
  onPrepareTaskAgent?(text: string): Promise<void>;
  /** The app's shared toast, for completed actions nothing else on screen confirms. */
  onSavePrompt?: PreRunSetupEdit['onSavePrompt'];
  onReadAttachment?: PreRunSetupEdit['onReadAttachment'];
  agentDraftError?: string;
  onAgentDraftChange: AgentSessionProps['onDraftChange'];
  onFlushAgentDraft: AgentSessionProps['onFlushDraft'];
  /** The person's unsent review, saved with the task as it changes. */
  reviewDraft: TaskReviewDraft;
  reviewDraftError?: string;
  onReviewDraftChange(draft: TaskReviewDraft): void;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  /**
   * The window's top bar, where the task's title row sits whenever the page
   * head is not on screen: always on the working tabs, and on a reading tab
   * once its head has scrolled away.
   */
  titlebarSlot?: HTMLElement | null;
  error?: string;
  task?: Task;
  repository?: Repository;
  run?: RunRecord;
  worktree?: WorktreeRecord;
  gitSnapshot?: GitSnapshotRecord;
  gitSnapshots: GitSnapshotRecord[];
  postRunEvidencePendingRunIds?: string[];
  deliveryCheck?: GitHubRepositoryRecord;
  branchPublication?: BranchPublicationRecord;
  pullRequest?: PullRequestSnapshotRecord;
  /** Every head observed for the task's pull request, so Sync knows when the branch has no commits of its own. */
  pullRequestHeads?: string[];
  /** The head reports no checks yet, though earlier heads had them: they may not have started. */
  checksMayNotHaveStarted?: boolean;
  ciRollup?: CiRollupRecord;
  reviewRollup?: ReviewRollupRecord;
  mergeSnapshot?: MergeSnapshotRecord;
  events: DomainEvent[];
  runs: RunRecord[];
  sessions: AgentSessionRecord[];
  items: AgentItemRecord[];
  planRevisions: AgentPlanRevisionRecord[];
  usageSnapshots: AgentUsageSnapshotRecord[];
  settingsObservations: AgentSettingsObservationRecord[];
  subagentObservations: AgentSubagentObservationRecord[];
  runtimeState?: AgentRuntimeState;
  models?: AgentModel[];
  runtimes?: AgentRuntimeState[];
  /**
   * The connections by which the task's picker groups models: This computer's, or on a runner's
   * task the person's own there with the team's account.
   */
  connections?: readonly ConnectionSummary[];
  /** Each connection's models and own readiness, which gate a turn on it. */
  connectionCatalogs?: readonly ConnectionCatalog[];
  /** Each provider's active source, which a turn that names no connection runs on. */
  activeConnections?: ActiveConnections;
  onDiscoverAgentRuntimeModels?(runtimeId: string): Promise<void>;
  server?: AgentServerInstance;
  artifacts: ArtifactDescriptor[];
  textExcerpts?: ClientTextExcerpt[];
  attachments: TaskAttachmentRecord[];
  interactions: InteractionRequestRecord[];
  reviewDisabledReason?: string;
  /** The task's Preview conversation; absent for tasks that cannot converse. */
  previewAgent?: PreviewAgentConversation;
  /** Ask: read-only questions about the task, kept out of the agent's conversation. */
  ask?: AskConversation;
  /** Where the Preview conversation's proposal is checked, saved or discarded; read while the Preview tab shows. */
  previewProposals?: PreviewProposalSource;
  onPrepareWorktree?(taskId: string, options?: { ask?: boolean }): Promise<boolean>;
  /** After a new worktree's setup failed, its driver runs it again or starts without it. */
  onRunWorktreeSetup?(taskId: string, intent: 'RUN' | 'SKIP'): Promise<void>;
  /** Restores a missing managed worktree at its recorded commit without a confirmation dialog; the Preview block carries the consent. */
  onRestoreWorktree?(taskId: string): Promise<void>;
  worktreePreparationPending?: boolean;
  onListExistingWorktrees?(repositoryId: string): Promise<ExistingWorktree[]>;
  onReconnectWorktree?(taskId: string, worktreePath: string): Promise<void>;
  onUpdateWorktreeComparison?(taskId: string, baseRef: string): Promise<void>;
  onRefreshEvidence?(taskId: string): Promise<void>;
  onUpdateAgentNativeSession?(input: UpdateAgentNativeSessionRequest): Promise<void>;
  onCreateDeliveryCommit?(taskId: string): Promise<void>;
  onSyncPullRequest?(taskId: string): Promise<void>;
  /** The person's own steps on the platform; each one is explicit, and each reads Task Monki's evidence first. */
  onMarkPullRequestReady?(taskId: string): Promise<void>;
  onReadPullRequestMergeOptions?(taskId: string): Promise<PullRequestMergeOptions>;
  onMergePullRequest?(taskId: string, method: PullRequestMergeMethod, expectedHeadSha: string, deleteBranch: boolean): Promise<void>;
  onReplyToPullRequest?(taskId: string, replies: PullRequestReply[], reviewers: string[]): Promise<ReplyToPullRequestResult>;
  /** Resolves a thread on the task's pull request, or reopens one. */
  onResolvePullRequestDiscussion?(taskId: string, discussionId: string, resolved: boolean): Promise<void>;
  /** Runs the current head's failed checks again where the platform ran them. */
  onRerunPullRequestChecks?(taskId: string): Promise<void>;
  onReadPullRequestCheckLogs?(taskId: string): Promise<PullRequestCheckLog[]>;
  /** Merges what the worktree lacks into its branch; the files a conflict stops on come back. */
  onMergePullRequestUpdate?(taskId: string, from: 'PULL_REQUEST' | 'BASE'): Promise<PullRequestUpdate>;
  onReadArtifact?(artifactId: string): Promise<string>;
  /** This computer's Archive and Delete; a shared task's are by the person's rights (`team`). */
  onArchive?(taskId: string): void;
  onRequestDelete?(taskId: string): void;
  onModalOpenChange(open: boolean): void;
  /** A dialog the task's page holds over the task (preparing its worktree, deleting it), shown as the page's own. */
  modal?: ReactNode;
  initialTab?: DetailTab;
}

/** One step the pull request needs: its action, and what it turns on. */
interface DeliveryStep {
  action: SlotAction;
  fact?: string;
  failing?: PullRequestRecordCheckRow[];
  comments?: DiscussionView[];
}

interface HeadAction {
  label: string;
  busyLabel?: string;
  disabled?: boolean;
  title?: string;
  state?: ActionState;
  onClick(): void;
}

/** The page's review steps and its delivery steps: each set runs one at a time, named by the control that ran it. */
type ReviewKey = 'review' | 'request' | 'stop' | 'start' | 'retry' | 'continue' | 'check' | 'checkout' | 'move';
type DeliveryKey = 'sync' | 'push' | 'pull' | 'base' | 'fix' | 'rerun' | 'ready' | 'commit';

export type DetailTab = 'agent' | 'overview' | 'review' | 'preview' | 'debug' | 'requests';


export function focusRequestedActivityHistory(
  tab: DetailTab,
  requested: { current: boolean },
  target: Pick<HTMLElement, 'focus'> | null
): boolean {
  if (tab !== 'debug' || !requested.current) {
    return false;
  }
  requested.current = false;
  if (!target) {
    return false;
  }
  target.focus();
  return true;
}


export function TaskDetail(props: TaskDetailProps) {
  const {
    task,
    error,
    run,
    worktree,
    gitSnapshot,
    gitSnapshots,
    pullRequest,
    interactions,
    sessions,
    planRevisions,
    branchPublication,
    ciRollup,
    reviewRollup,
    mergeSnapshot
  } = props;
  const captureRunIds = useMemo(() => conversationCaptureRunIds(props.runs, gitSnapshots), [props.runs, gitSnapshots]);
  const remoteSource = task ? remoteSourceView(task, props.repository) : undefined;
  const sourceNumber = task?.remoteSource?.number;
  const { facts } = useHost();
  // The task's checkout and its host's own set-up are the owner's operations: This computer serves
  // them, opening and reconnecting a checkout on the person's own machine; a runner keeps them to itself.
  const checkout = serves(facts, 'inspectOpenTarget');
  // Its records, and Debug's provider messages, are the person's to read: anyone but a teammate who reads no code.
  const readable = !props.safe;
  // A runner reads out its review records through the hub, a pull request's feedback
  // among them; a source's snapshot is read where the checkout is.
  const remoteSnapshot = useArtifactReading(task?.id, task?.remoteSource?.snapshotArtifactId, checkout ? props.onReadArtifact : undefined,
    (text) => sourceNumber === undefined ? undefined : parseRemoteWorkSnapshot(text, sourceNumber));
  // What people said on the pull request, with what the person already sent the agent and its answers.
  const feedbackNumber = reviewRollup?.pullRequestNumber;
  const feedbackReading = useArtifactReading(reviewRollup?.taskId, feedbackNumber === undefined ? undefined : reviewRollup?.feedback?.artifactId,
    props.onReadArtifact, (text) => feedbackNumber === undefined ? undefined : parsePullRequestFeedback(text, feedbackNumber));
  // While the next pull request's reading loads, the last one stays only for the same pull request.
  const pullRequestFeedback = feedbackReading?.number === feedbackNumber ? feedbackReading : undefined;
  // A finished turn's answers do not change, so live items of a running turn do not re-read them.
  const roundAnswers = useRef(new Map<string, { fingerprint: string; answers: ReviewResponseAnswer[] }>());
  const requestRounds = useMemo(
    () => reviewRequestRounds(props.agentInstructions, props.runs, props.items, roundAnswers.current),
    [props.agentInstructions, props.runs, props.items]
  );
  const pullRequestOpen = pullRequest?.status === 'OPEN_DRAFT' || pullRequest?.status === 'OPEN_READY';
  const discussionViews = useMemo(
    () => buildDiscussionViews(pullRequestFeedback, sentDiscussions(requestRounds), pullRequestOpen),
    [pullRequestFeedback, requestRounds, pullRequestOpen]
  );
  const [tab, setTab] = useState<DetailTab>(props.initialTab ?? 'overview');
  const { team, drive } = props;
  const drives = Boolean(drive);
  // A host's records are as last read; while it is offline nothing reaches it.
  const online = facts.presence.state === 'ONLINE';
  // A revoked runner never comes back: its task cannot continue, and only the hub's record of it stands.
  const stranded = Boolean(team) && runnerPresence(facts.presence) === 'REVOKED';
  // Why its steps wait while it is away, from what the hub knows of the runner.
  const away = runnerAwayWords({ name: facts.name, ...facts.presence });
  // Where a shared task runs, after the branch: while its runner is away, its state word, and while
  // this app's own link to the hub is down, Reconnecting…. A local task's host is this computer.
  const runnerWords = [...(online ? [] : [runnerStateWords(facts.presence)]), ...(team?.reconnecting ? ['Reconnecting…'] : [])];
  const runnerPlace = team ? <RunnerPlace name={facts.name} words={runnerWords} /> : null;
  // Something pointed at in the preview goes with the next request, or the driver's next message:
  // where that is written comes forward.
  const [requestsAsked, setRequestsAsked] = useState(team?.requestsAsked ?? 0);
  if (team && team.requestsAsked !== requestsAsked) {
    setRequestsAsked(team.requestsAsked);
    setTab(drives ? 'agent' : 'requests');
  }
  // A shared task's own step under way (archiving, deleting, keeping), and why the last was not done.
  const teamStepAction = useAction<'archive' | 'reopen' | 'delete' | 'keep'>();
  const teamStep = teamStepAction.running;
  const [confirmDeletion, setConfirmDeletion] = useState(false);
  // A confirmation stands only while what it asks about does: rights or the task can go
  // while it is open, and then so does it, with the page's modal state.
  const deletingTask = confirmDeletion && Boolean(team?.admin);
  if (confirmDeletion && !deletingTask) setConfirmDeletion(false);
  const [agentAttentionRequest, setAgentAttentionRequest] = useState(0);
  const [existingWorkModal, setExistingWorkModal] = useState<'instruction' | 'comparison' | 'reconnect'>();
  // Set by the Overview's Request changes and by Add to request in Ask; the Review tab opens its sheet once.
  const [requestSheetPending, setRequestSheetPending] = useState(false);
  // Set by a comment the Overview lists; the Review tab shows that discussion once.
  const [revealDiscussionId, setRevealDiscussionId] = useState<string>();
  // Replies typed and not posted, by discussion: kept while the task is open, without a render per keystroke.
  const replyTexts = useRef(new Map<string, string>());
  // A Review file shown full screen takes the page, tab bar included.
  const [reviewFullScreen, setReviewFullScreen] = useState(false);
  // Ask: one thread per open panel. Closing the panel or leaving the task ends it,
  // which removes its snapshot; the end call is kept from the task that opened it.
  // The subject is what the next question is about: a finding or lines of the diff.
  const [askThread, setAskThread] = useState<{ id: string; end(threadId: string): Promise<void> }>();
  const [askDraft, setAskDraft] = useState('');
  const [askSubject, setAskSubject] = useState<AskSubject>();
  const [askFocusToken, setAskFocusToken] = useState(0);
  const askToggleRef = useRef<HTMLButtonElement>(null);
  const askThreadRef = useRef(askThread);
  askThreadRef.current = askThread;
  const endAskThread = useCallback(() => {
    const thread = askThreadRef.current;
    setAskSubject(undefined);
    if (!thread) return;
    askThreadRef.current = undefined;
    setAskThread(undefined);
    void thread.end(thread.id).catch(() => undefined);
  }, []);
  useEffect(() => endAskThread, [endAskThread]);
  // The Preview agent's sheet: whether it is open persists across tasks; the
  // Preview renders the conversation into the sheet's slot.
  const [previewAgentOpen, setPreviewAgentOpen] = useState(() => {
    try { return storedPreviewAgentOpen(); } catch { return false; }
  });
  const [previewAgentFocus, setPreviewAgentFocus] = useState(false);
  const [previewAgentSlot, setPreviewAgentSlot] = useState<HTMLDivElement | null>(null);
  const previewAgentToggleRef = useRef<HTMLButtonElement>(null);
  const changePreviewAgentOpen = useCallback((open: boolean, focus = false) => {
    setPreviewAgentOpen(open);
    setPreviewAgentFocus(open && focus);
    try { persistPreviewAgentOpen(open); } catch { /* the preference is lost; the panel still works */ }
  }, []);
  // The page keeps at least 560px beside a docked panel; below that the panel floats over it.
  const sidePanelLayout = useTaskSidePanelLayout(560);
  // Whether a reading tab's head has scrolled out of view, and whether that
  // change came from the reader scrolling (the only change that animates).
  const [headScrolledAway, setHeadScrolledAway] = useState({ away: false, animate: false });
  const [markDoneModal, setMarkDoneModal] = useState<'clean' | 'issues'>();
  const [draftPrModalOpen, setDraftPrModalOpen] = useState(false);
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [replyModalOpen, setReplyModalOpen] = useState(false);
  // The end of each failing check's log, read once per head when it is first asked for.
  const [checkLogs, setCheckLogs] = useState<{ attempt: string; status: 'loading' | 'ready' | 'error'; logs: PullRequestCheckLog[] }>();
  const [draftSettings, setDraftSettings] = useState<{ taskId: string; settings: AgentExecutionSettings }>();
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [draftPrTitle, setDraftPrTitle] = useState('');
  const [loadedReviewOutput, setLoadedReviewOutput] = useState<string>();
  const [reviewOutputLoading, setReviewOutputLoading] = useState(false);
  const [reviewOutputError, setReviewOutputError] = useState<string>();
  const [evidenceGitSnapshotId, setEvidenceGitSnapshotId] = useState<string | undefined>();
  const review = useAction<ReviewKey>();
  const delivery = useAction<DeliveryKey>();
  // A read of the pull request, as Refresh and the page's open take it. A read of the task's own pull
  // request holds no other step, here as on its host; one read with the worktree (a task opened from a
  // pull request, an imported checkout) holds the task's steps there, and here (PR_STATUS_CARD_FLOW.md).
  const prRead = useAction();
  const readHoldsTask = task?.remoteSource?.kind === 'PULL_REQUEST' || worktree?.ownership === 'EXTERNAL';
  const reviewActionBusy = Boolean(review.running);
  const deliveryActionBusy = Boolean(delivery.running) || (readHoldsTask && Boolean(prRead.running));
  const [reviewStartPending, setReviewStartPending] = useState(false);
  const detailRootRef = useRef<HTMLElement>(null);
  // Taking the wheel makes the page the driver's: the focus goes to its lead step, as the step the
  // person pressed is gone, once the driver's page is on screen (its detail may be read again
  // first). Losing the race leaves the focus where it was; so does a focus the person moved.
  const droveBefore = useRef(drives);
  const leadFocusPending = useRef(false);
  useLayoutEffect(() => {
    if (drives && !droveBefore.current) leadFocusPending.current = true;
    droveBefore.current = drives;
    if (!drives || !leadFocusPending.current) return;
    // The requests a driver decides are read again as the wheel moves: their lead step waits for them.
    if (team?.requests && !team.requests.list.driving) return;
    const active = document.activeElement;
    // The page's own title takes the focus while nothing else holds it; that is no choice of the person's.
    if (active && active !== document.body && !active.matches('.tm-detail__title, .tm-titlebar__title')) {
      leadFocusPending.current = false;
      return;
    }
    // On the Agent tab the driver's composer stands where the bar was; elsewhere the Now panel's
    // lead step, or its title when it has none.
    const root = detailRootRef.current;
    // Its first step in page order: a decision's panel puts declining first, so no approval is a keystroke away.
    const lead = tab === 'agent' ? root?.querySelector<HTMLElement>('.tm-agent-session__composer textarea')
      : root?.querySelector<HTMLElement>('.tm-slot :is(.primary-button, .outline-button):not(:disabled)') ?? root?.querySelector<HTMLElement>('.tm-slot__headline');
    if (!lead) return;
    lead.focus({ preventScroll: true });
    leadFocusPending.current = false;
  });
  // A request decided in the Now panel keeps the focus on the panel's title (RequestSlot) until it
  // has gone; then, if the focus fell with it, the title of what holds the panel next takes it.
  const decidedRequest = useRef<string | undefined>(undefined);
  const shownRequest = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const decided = decidedRequest.current;
    if (!decided || shownRequest.current === decided) return;
    decidedRequest.current = undefined;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    detailRootRef.current?.querySelector<HTMLElement>('.tm-slot__headline')?.focus({ preventScroll: true });
  });
  const bodyRef = useRef<HTMLDivElement>(null);
  const debugActivityRef = useRef<HTMLElement>(null);
  const focusActivityHistoryRef = useRef(false);
  const repositoryContextId = useId();
  const requestsReasonId = useId();
  const taskDetailModalOpen = Boolean(
    markDoneModal || draftPrModalOpen || mergeModalOpen || replyModalOpen || previewModalOpen || existingWorkModal || deletingTask ||
    props.modal
  );
  const reviewGate = task ? taskReviewGate(task) : undefined;
  const reviewRun = reviewGate
    ? props.runs.find((candidate) => candidate.id === reviewGate.runId) ??
      props.runs.find(
        (candidate) =>
          candidate.mode === 'REVIEW' &&
          candidate.iterationId === task?.currentIterationId
      )
    : undefined;
  const reviewTextExcerpt = reviewRun
    ? (props.textExcerpts ?? []).find(
        (excerpt) =>
          excerpt.collection === 'runs' &&
          excerpt.recordId === reviewRun.id &&
          excerpt.fieldPath === 'finalMessage'
      )
    : undefined;
  const reviewIsRunning = reviewGate?.status === 'RUNNING';
  // Findings as they stand after the person's dismissals and the reviewer's revisions.
  const reviewFindingViews = useMemo<ReviewFindingView[]>(
    () => effectiveReviewFindings(reviewGate?.result, reviewGate?.findingDecisions ?? []),
    [reviewGate?.result, reviewGate?.findingDecisions]
  );
  // The review's walkthrough with the code it describes, read while the Review tab or Ask can show it.
  const walkthroughView = useWalkthrough(task?.id ?? '', tab === 'review' || askThread ? reviewGate?.walkthrough : undefined);
  // What Ask names its subjects by, read again only when they change, not on every event the page renders for.
  const askSubjectNames = useMemo<AskSubjectNames>(() => ({
    findings: new Map(reviewFindingViews.map((finding) => [finding.id, finding.title])),
    ...(walkthroughView.walkthrough ? {
      walkthrough: { reviewRunId: walkthroughView.walkthrough.reviewRunId, titles: walkthroughView.walkthrough.sections.map((section) => section.title) }
    } : {}),
    discussions: new Map(discussionViews.map((discussion) => [discussion.id, discussionSubjectName(discussion)]))
  }), [discussionViews, reviewFindingViews, walkthroughView.walkthrough]);
  // The latest request after the review, once the agent answered it: the brief and the bands show
  // its answers, and the person settles each one.
  const reviewRound = useMemo(
    () => currentReviewRound(props.agentInstructions, requestRounds, { runId: reviewGate?.runId, requestItemDecisions: reviewGate?.requestItemDecisions }),
    [props.agentInstructions, requestRounds, reviewGate?.runId, reviewGate?.requestItemDecisions]
  );
  const reviewPending = reviewStartPending && !reviewIsRunning;
  const reviewRoundAuthor = reviewRound
    ? props.agentInstructions.find((instruction) => instruction.id === reviewRound.instructionId)?.author?.displayName
    : undefined;
  const reviewRoundSender = reviewRoundAuthor ? personName(reviewRoundAuthor) : undefined;
  const provider = task ? deliveryProvider(task, props.repository) : 'GITHUB';
  const prNoun = deliveryNoun(provider);
  const desktopPrStatus = task
    ? buildPrStatusViewModel({
        provider,
        localOnly: props.repository !== undefined && !gitHostRepositoryOf(props.repository).gitHost,
        task,
        worktree,
        gitSnapshot,
        branchPublication,
        pullRequest,
        ciRollup,
        reviewRollup,
        mergeSnapshot,
        observedPullRequestHeads: props.pullRequestHeads,
        checksMayNotHaveStarted: props.checksMayNotHaveStarted
      })
    : undefined;
  // Where the checkout is the runner's, a step the person would take in it is said as the fact it rests on.
  const hostPrStatus = desktopPrStatus && !checkout ? runnerDeliveryView(desktopPrStatus, provider) : desktopPrStatus;
  const gitHostLinks = useGitHostLinks();
  const ownPush = checkout && task && hostPrStatus
    ? pushYourself({ task, repository: props.repository, worktree, gitSnapshot, check: props.deliveryCheck, links: gitHostLinks?.statuses, hasPullRequest: hostPrStatus.hasPullRequest })
    : undefined;
  // A branch the person pushes themselves is neither pushed nor opened from here: the reason stands
  // in place of what the branch waits on, and where there is no host, only the push is left to show.
  const prStatus = hostPrStatus && ownPush ? {
    ...hostPrStatus,
    canCreateDraftPr: false,
    ...(ownPush.reason ? { overviewRelevant: true, leadLine: ownPush.reason, pushUpdateDisabledReason: ownPush.reason } : {}),
    ...(ownPush.noHost ? { overviewRelevant: Boolean(ownPush.command) } : {})
  } : hostPrStatus;
  // A read that failed holds the next one a while, whoever views the task.
  const refreshHeldUntil = useMemo(() => pullRequestRefreshHold(props.events, pullRequest?.observedAt), [props.events, pullRequest?.observedAt]);
  const refreshHeld = useBefore(refreshHeldUntil);
  // The agent's answers wait until the fixes they name are on the pull request: a reply says
  // "Changed in <head>", so it is offered only while the pull request holds the worktree's work.
  const pullRequestHoldsWork = Boolean(prStatus && !isFreshnessProblem(prStatus.kind));
  // A reply says a thread's file changed only when it did since the review the agent's Fixed followed:
  // the exact changes from the code that review read.
  const fixesReviewRunId = pullRequestHoldsWork && reviewGate?.runId && discussionViews.some((discussion) =>
    discussion.sent?.outcome === 'FIXED' && discussion.sent.reviewRunId === reviewGate.runId) ? reviewGate.runId : undefined;
  const changesSinceFixes = useReviewChanges(task?.id ?? '', fixesReviewRunId, gitSnapshot?.id);
  // The agent's answers no one has posted where the discussion lives yet.
  const repliedAt = useMemo(() => repliedDiscussions(props.events), [props.events]);
  const replyDrafts = useMemo(
    () => buildReplyDrafts(discussionViews, pullRequestFeedback?.viewer, pullRequest?.headRefOid, repliedAt,
      fixesReviewRunId && changesSinceFixes.files ? { reviewRunId: fixesReviewRunId, paths: changedPaths(changesSinceFixes.files) } : undefined),
    [changesSinceFixes.files, discussionViews, fixesReviewRunId, pullRequestFeedback?.viewer, pullRequest?.headRefOid, repliedAt]
  );
  const replyDraftsById = useMemo(() => new Map(replyDrafts.map((draft) => [draft.discussionId, draft])), [replyDrafts]);
  // The status word reads what PR Status read from the records, as the board summary does,
  // including whose move a review that requested changes waits on.
  const turn = reviewRollup?.status === 'CHANGES_REQUESTED' && reviewRollup.feedback ? reviewTurn(reviewRollup.feedback) : undefined;
  // A base that moved leads the word as its step leads the panel, here as on the board, and a merge
  // Task Monki left in progress reads as the work Push update finishes, not as conflicts.
  const baseMoved = prStatus?.baseUpdate;
  const mergeInProgress = prStatus?.mergeInProgress;
  const statusTask = task ? {
    ...task,
    ...(prStatus?.kind === 'BRANCH_DIVERGED' && prStatus.canSyncBranch ? { pullRequestRewritten: true } : {}),
    ...(turn || baseMoved || mergeInProgress ? { delivery: {
      ...(turn ? { turn } : {}), ...(baseMoved ? { baseMoved } : {}), ...(mergeInProgress ? { mergeInProgress } : {})
    } } : {})
  } : task;
  // Work in flight on a host that is offline is not known to be in flight: its phase says where it was.
  const headerState = statusTask ? teamDetailStatus(statusTask, online) : undefined;
  const prRecord = task ? buildPullRequestRecord({ pullRequest, ciRollup, reviewRollup, mergeSnapshot, provider, checksNotReported: prStatus?.checksNotReported }) : undefined;
  // The head's failed checks by their pages: the attempt whose logs Fix checks reads.
  const failedChecksAttempt = [prStatus?.prHeadSha ?? '', ...(prRecord?.checks?.rows ?? [])
    .filter((check) => check.status === 'failed').map((check) => check.link ?? check.name)].join(' ');
  useLayoutEffect(() => {
    props.onModalOpenChange(taskDetailModalOpen);
  }, [props.onModalOpenChange, taskDetailModalOpen]);

  useLayoutEffect(
    () => () => {
      props.onModalOpenChange(false);
    },
    [props.onModalOpenChange]
  );

  useLayoutEffect(() => {
    focusRequestedActivityHistory(
      tab,
      focusActivityHistoryRef,
      debugActivityRef.current
    );
  }, [tab]);

  useEffect(() => {
    setExistingWorkModal(undefined);
    setReviewStartPending(false);
    endAskThread();
    setAskDraft('');
    setDraftPrModalOpen(false);
    setEvidenceGitSnapshotId(undefined);
  }, [task?.id]);

  useEffect(() => {
    setLoadedReviewOutput(undefined);
    setReviewOutputLoading(false);
    setReviewOutputError(undefined);
  }, [reviewRun?.id, reviewTextExcerpt?.originalByteCount]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [tab, task?.id]);

  // The Agent tab renders the task header inside its conversation, so changing
  // to or from it remounts the tablist. If the control that had focus went away
  // with it, keep the user oriented on the tab they just selected.
  const previousTabRef = useRef(tab);
  useLayoutEffect(() => {
    if (previousTabRef.current === tab) return;
    previousTabRef.current = tab;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      document.getElementById(`task-detail-tab-${tab}`)?.focus({ preventScroll: true });
    }
  }, [tab]);

  // A reading tab's head scrolls with the page; once its title has left the
  // view, the title row stands in the window's top bar. The first report after
  // a tab or task opens states where the page already is, so it never animates.
  const headTitleRef = useRef<HTMLHeadingElement | null>(null);
  const setHeadTitle = useCallback((element: HTMLHeadingElement | null) => {
    headTitleRef.current = element;
    if (props.headingRef) props.headingRef.current = element;
  }, [props.headingRef]);
  useEffect(() => {
    setHeadScrolledAway({ away: false, animate: false });
    const title = headTitleRef.current;
    const root = detailRootRef.current;
    if ((tab !== 'overview' && tab !== 'debug') || !title || !root || typeof IntersectionObserver === 'undefined') return;
    let settled = false;
    const observer = new IntersectionObserver(([entry]) => {
      setHeadScrolledAway({ away: !entry.isIntersecting, animate: settled });
      settled = true;
    }, { root });
    observer.observe(title);
    return () => observer.disconnect();
  }, [tab, task?.id]);

  useEffect(() => {
    if (reviewIsRunning) {
      setReviewStartPending(false);
    }
  }, [reviewIsRunning]);

  useEffect(() => {
    if (!reviewStartPending) {
      return;
    }

    const timeout = window.setTimeout(() => {
      setReviewStartPending(false);
    }, REVIEW_START_PENDING_TIMEOUT_MS);

    return () => window.clearTimeout(timeout);
  }, [reviewStartPending, task?.id]);

  // Every hook runs before the empty state below returns, so a task that
  // disappears while open never changes the hook order.
  // Who asked for each turn through a hub, named on its Retried or Continued.
  const turnStarters = useMemo(() => runStarters(props.events), [props.events]);
  const summaryRunIds = useMemo(() => (props.summaryRunIds?.length ? new Set(props.summaryRunIds) : undefined), [props.summaryRunIds]);
  // A runner task's conversation as the person's own or another's.
  const ownership = task && team?.personId
    ? conversationOwnership({ task, runs: props.runs, events: props.events, ...(run ? { run } : {}), personId: team.personId }) : undefined;
  const taskActivityLedger = useMemo(
    () => task
      ? buildTaskActivityLedger({
        task,
        events: props.events,
        runs: [...props.runs, ...(props.previewAgent?.runs ?? [])],
        provider
      })
      : undefined,
    [task, props.events, props.runs, props.previewAgent?.runs, provider]
  );
  const overviewActivity = useMemo(
    () => taskActivityLedger && projectOverviewTaskActivity(taskActivityLedger),
    [taskActivityLedger]
  );
  const debugActivity = useMemo(
    () => taskActivityLedger && projectDebugTaskActivity(taskActivityLedger),
    [taskActivityLedger]
  );
  /** A shared task's own step, pending until the hub answers; why it was not done is said on the page. */
  const teamAct = (kind: 'archive' | 'reopen' | 'delete' | 'keep', work: () => Promise<void>) => {
    void teamStepAction.run(work, kind);
  };
  const teamPreviewButtons = team ? previewButtons({ state: team.entry.preview.state, online, window: team.preview.window, points: team.preview.points }) : undefined;
  // Request a change opens the Requests tab with its composer focused, once it is there.
  const [requestFocus, setRequestFocus] = useState(false);
  const requestChange = () => {
    setTab('requests');
    setRequestFocus(true);
  };
  /**
   * Before the agent's first turn, the base: Choose base… before the worktree exists (Start
   * implementation otherwise prepares the default one), Change base… to prepare it again from
   * another (`worktreeBaseChangeBlocker`).
   */
  const baseSteps = (): ActionMenuItem[] => {
    if (!task || !props.onPrepareWorktree) return [];
    // A pull request's task starts from its head, whatever the base.
    const unprepared = startPreparesWorktree(task, worktree) && task.remoteSource?.kind !== 'PULL_REQUEST';
    if (!unprepared && (!worktree || worktreeBaseChangeBlocker(task, worktree, props.runs))) return [];
    const reason = props.worktreePreparationPending ? 'Inspecting base…' : away;
    return [{
      id: 'change-base', label: unprepared ? 'Choose base…' : 'Change base…', separated: true,
      ...(worktree && !unprepared ? { meta: worktree.baseRef ?? worktree.baseSha.slice(0, 7) } : {}),
      ...(reason ? { disabled: true, disabledReason: reason } : {}),
      onSelect: () => void props.onPrepareWorktree?.(task.id)
    }];
  };
  /** A shared task's steps in its menu: Archive, or Reopen once archived; Delete and Keep for an admin. */
  const teamSteps = (projection?: Task['projection']): ActionMenuItem[] => {
    if (!team) return [];
    const archived = team.entry.workflowPhase === 'ARCHIVED';
    const held = (reason: string | undefined) => (reason ? { disabled: true, disabledReason: reason } : {});
    const archiveReason = teamStep === 'archive' ? 'The task is being archived' : archiveHeld(team.entry, projection);
    // The step holds until the team's record says archived, which offers an admin's Delete… at once.
    return [
      ...(drive && archived ? [{
        id: 'reopen', label: 'Reopen', separated: true,
        ...held(teamStep === 'reopen' ? 'The task is being reopened' : away),
        onSelect: () => teamAct('reopen', async () => {
          await drive.onReopen(team.taskId);
          await team.readDirectory();
        })
      }] : team.onArchiveStranded ? [{
        id: 'archive', label: 'Archive', separated: true, ...held(teamStep === 'archive' ? 'The task is being archived' : undefined),
        onSelect: () => teamAct('archive', team.onArchiveStranded!)
      }] : drive ? [{
        id: 'archive', label: 'Archive', separated: true, ...held(archiveReason),
        onSelect: () => teamAct('archive', async () => {
          await drive.onTransition(team.taskId, 'ARCHIVED');
          await team.readDirectory();
        })
      }] : []),
      ...(team.admin && archived && !team.entry.deletion ? [{
        id: 'delete', label: 'Delete…', danger: true, separated: true, ...held(teamStep === 'delete' ? 'The task is being deleted' : undefined),
        onSelect: () => setConfirmDeletion(true)
      }] : []),
      ...(team.admin && team.entry.deletion ? [{
        id: 'keep', label: 'Keep task', separated: true, ...held(teamStep === 'keep' ? 'The task is being kept' : undefined),
        onSelect: () => teamAct('keep', team.admin!.onKeep)
      }] : [])
    ];
  };
  /** A person on a shared task's page: "You" for the reader, else their name or their address before the @. */
  const named = (person: { personId: string; displayName: string }) => (person.personId === team?.personId ? 'You' : personName(person.displayName));
  const nameOf = (person: { personId: string; displayName: string } | null | undefined) => (person ? named(person) : undefined);
  /** When an admin's deletion takes a shared task, and Keep task for its owners and admins. */
  const deletionSay = (entry: TeamTaskState['entry']): { facts: SlotFact[]; keep?: SlotAction } => {
    if (!entry.deletion) return { facts: [] };
    const keeping = teamStep === 'keep';
    return {
      facts: [{ text: `Deleting on ${formatTaskActivityTimestamp(entry.deletion.removesAt).day}` }],
      ...(team?.admin ? { keep: {
        label: 'Keep task', disabled: keeping, ...(keeping ? { reason: 'The task is being kept' } : {}), onClick: () => teamAct('keep', team.admin!.onKeep)
      } } : {})
    };
  };
  /**
   * A shared task's steps for someone who does not drive, in the Now panel and the Agent
   * tab's foot: Request a change asks the driver; Take the wheel, the primary while nobody drives,
   * waits for its runner. Neither on a closed task, nor for a holder whose right was taken away.
   * Lost to someone faster, the fact says who, and nothing else moves.
   */
  const readerSteps = (() => {
    if (!team || drives) return undefined;
    const closed = ['DONE', 'CANCELED', 'ARCHIVED'].includes(team.entry.workflowPhase ?? '');
    const driver = nameOf(team.entry.driver);
    const wheel = team.wheel && !closed ? team.wheel : undefined;
    const take: SlotAction | undefined = wheel ? {
      label: 'Take the wheel', busyLabel: 'Taking…', state: { busy: wheel.busy, pending: wheel.pending }, icon: ShipWheel,
      disabled: !online, ...(online ? {} : { reason: `Waits for ${facts.name}` }), onClick: wheel.onTake
    } : undefined;
    const ask: SlotAction | undefined = !closed && !team.driveNote && team.requests && !team.requests.list.driving
      ? { label: 'Request a change', disabled: Boolean(wheel?.busy), onClick: requestChange } : undefined;
    const lost = wheel?.lostTo ? `${personName(wheel.lostTo)} took the wheel first` : undefined;
    const said: SlotFact[] = team.driveNote ? [{ text: team.driveNote, tone: 'action' }] : [{
      text: lost ?? (driver === 'You' ? 'Driven by you' : driver ? `Driven by ${driver}` : 'No one drives')
    }];
    // The Agent tab's bar says the same in one line: why the wheel did not move, first.
    const who: SlotFact = wheel?.error ? { text: wheel.error, tone: 'error' } : team.driveNote ? { text: team.driveNote, tone: 'action' }
      : { text: lost ?? (driver === 'You' ? 'You drive' : driver ? `${driver} drives` : 'No one drives') };
    return {
      driver,
      who,
      take,
      facts: wheel?.error ? [...said, { text: wheel.error, tone: 'error' as const }] : said,
      primary: !driver ? take : undefined,
      secondary: [ask, driver ? take : undefined].filter((step): step is SlotAction => Boolean(step))
    };
  })();
  /** The same steps where a teammate's composer would stand on the Agent tab, then the conversation's menu. */
  const driveBar = (steps: NonNullable<typeof readerSteps>, menu?: ReactNode) => (
    <RunnerDriveBar who={steps.who} menu={menu} steps={[
      ...(steps.primary ? [{ ...steps.primary, look: 'primary' as const }] : []),
      ...steps.secondary.map((step) => ({ ...step, look: step.icon ? 'outline' as const : 'ghost' as const }))
    ]} />
  );
  /**
   * The page's head: its title, the steps and menu on its line, where the task stands, and what
   * follows. The same head with the task's detail and, for a shared task, without it.
   */
  const masthead = (head: { title: string; actions?: ReactNode; context?: ReactNode; after?: ReactNode }) => (
    <div className="tm-detail__masthead" inert={taskDetailModalOpen ? true : undefined} aria-hidden={taskDetailModalOpen ? true : undefined}>
      <div className="tm-detail__row">
        <h1 ref={setHeadTitle} className="tm-detail__title" tabIndex={-1}>{head.title}</h1>
        {head.actions ? <div className="tm-detail__titleactions">{head.actions}</div> : null}
      </div>
      {head.context ? <div className="tm-detail__context">{head.context}</div> : null}
      {head.after}
    </div>
  );
  /** The task's menu: in its head and the top bar, and on a shared task's page without its detail. */
  const menu = (place: 'head' | 'titlebar', subject: {
    id: string; title: string; archived: boolean; repositoryId?: string; projection?: Task['projection'];
  }) => (
    <TaskActionsMenu
      taskId={subject.id}
      title={subject.title}
      archived={subject.archived}
      openTarget={!checkout || !subject.repositoryId ? undefined
        : worktree ? { type: 'worktree', worktreeId: worktree.id, taskId: subject.id }
          : { type: 'repository', repositoryId: subject.repositoryId }}
      onArchive={props.onArchive}
      onReopen={!team && drive ? (id) => void drive.onReopen(id) : undefined}
      onRequestDelete={props.onRequestDelete}
      onOpenDebug={readable ? () => setTab('debug') : undefined}
      steps={[...baseSteps(), ...teamSteps(subject.projection)]}
      className={place === 'head' ? 'tm-detail__taskmenu' : 'tm-titlebar__taskmenu'}
      align={place === 'head' ? 'end' : 'start'}
    />
  );
  /**
   * The head's steps and menu, and the page around the head, built one way with or without the
   * task's detail: the menu stays the same element as the detail arrives, so an open menu stays open.
   */
  const mastheadActions = (steps: ReactNode, subject: Parameters<typeof menu>[1]) => <>{steps}{menu('head', subject)}</>;
  const detailPage = (titlebar: ReactNode, main: ReactNode, docked?: ReactNode) => <>{titlebar}{main}{docked}</>;
  /** What a shared task's own steps could not do, read whole on the page. */
  const teamErrors = (messages: Array<string | undefined>) => messages
    .filter((message): message is string => Boolean(message)).map((message) => (
      <p key={message} className="tm-error tm-error--page" role="alert">{message}</p>
    ));
  // The wheel's own outcome is the Now panel's fact; these are the task menu's steps.
  const teamStepErrors = team ? teamErrors([teamStepAction.error?.message]) : null;
  /**
   * The task's requests, and the person's own, for the driver to pass on. `waiting` is what
   * the page waits for, said once over them: it is also why the driver cannot pass one on.
   */
  const teamRequests = (detail: {
    delivery?: ReturnType<typeof requestDelivery>; heading: boolean; waiting?: string; lead?: ReactNode;
    onViewDiff?(request: TeamRequest): void;
  }) => {
    if (!team) return null;
    const { requests } = team;
    // As the Now panel: a list read before the wheel moved offers no decision to someone who no longer drives.
    const list = requests ? { ...requests.list, driving: requests.list.driving && drives } : undefined;
    // Why the driver cannot pass requests on, said once over them.
    const reason = detail.waiting ?? (list?.driving && detail.delivery && 'reason' in detail.delivery && list.requests.some((request) => requestAction(request, true) === 'decide')
      ? detail.delivery.reason : undefined);
    const archived = team.entry.workflowPhase === 'ARCHIVED';
    return (
      <>
        <div className="tm-detail__body">
          <div className="tm-requests-column">
            {detail.lead}
            {detail.waiting ? <p id={requestsReasonId} className="tm-detail__waiting" role="status">{detail.waiting}</p>
              : reason ? <p id={requestsReasonId} className="tm-requests__reason">{reason}</p> : null}
            {requests && list ? <TaskRequests list={list} delivery={detail.delivery} heading={detail.heading} reasonId={reason ? requestsReasonId : undefined}
              pending={requests.pending} errors={requests.errors}
              onAccept={(request) => { if (detail.delivery && 'mode' in detail.delivery) requests.onAccept(request, detail.delivery); }}
              onDecline={requests.onDecline} onJudge={requests.onJudge} {...(detail.onViewDiff ? { onViewDiff: detail.onViewDiff } : {})} /> : null}
          </div>
        </div>
        {/* An archived task takes no new request: its driver could not pass one on. */}
        <RequestComposer {...team.composer} writes={Boolean(list) && !drives && !archived && !stranded}
          {...(team.entry.driver ? { driver: nameOf(team.entry.driver) } : {})}
          focusOnShow={requestFocus} onFocused={() => setRequestFocus(false)}
          pointed={team.preview.window.pointed} onDismissPointed={team.preview.onDismissPointed} />
      </>
    );
  };
  const deletionDialog = deletingTask && team?.admin ? (
    <ConfirmDialog title="Delete task?"
      body={stranded ? 'It is deleted from your team now. Its branch and pull request stay.'
        : 'It is deleted from your team and its runner in 30 days. Its branch and pull request stay. Until then, an admin can keep it.'}
      confirmLabel="Delete task" onCancel={() => setConfirmDeletion(false)}
      onConfirm={() => { setConfirmDeletion(false); teamAct('delete', team.admin!.onRequestDeletion); }} />
  ) : null;
  /**
   * A shared task's page without its detail: the person does not read the repository, the task
   * left the directory, or its host has not answered yet. Its place in the team, and its requests.
   */
  function teamHeadPage(shared: TeamTaskState) {
    const phase = shared.entry.workflowPhase;
    // Where it stands, in the card's word, who drives and when it goes. The wheel stays offered,
    // waiting for its runner, and Keep task for an admin; the composer below is the way to ask.
    const deletion = deletionSay(shared.entry);
    // A stranded task offers only its way out: Archive, then an admin's Delete.
    const exit: SlotAction | undefined = !stranded ? undefined
      : shared.onArchiveStranded ? { label: 'Archive', disabled: teamStep === 'archive', onClick: () => teamAct('archive', shared.onArchiveStranded!) }
        : shared.admin && phase === 'ARCHIVED' ? { label: 'Delete…', disabled: teamStep === 'delete', onClick: () => setConfirmDeletion(true) } : undefined;
    const standingFacts = stranded ? [{ text: 'This task cannot continue' }] : [...(readerSteps?.facts ?? []), ...deletion.facts];
    const take = stranded ? undefined : readerSteps?.take;
    const steps = stranded ? [] : [...(deletion.keep ? [deletion.keep] : []), ...(take && readerSteps?.driver ? [take] : [])];
    const primary = exit ?? (take && !readerSteps?.driver ? take : undefined);
    const standing = standingFacts.length ? (
      <DecisionSlot>
        <SlotContent headline={teamCardStatus(shared.entry).label} facts={standingFacts} liveFacts
          {...(primary ? { primary } : {})} secondary={steps} />
      </DecisionSlot>
    ) : null;
    return detailPage(null,
      <main ref={detailRootRef} className="tm-detail tm-detail--overview" tabIndex={-1}>
        <div className="tm-detail__chrome">
          {masthead(shared.removed ? { title: shared.entry.title } : {
            title: shared.entry.title,
            actions: mastheadActions(null, { id: shared.taskId, title: shared.entry.title, archived: shared.entry.workflowPhase === 'ARCHIVED' }),
            context: <>
              {phase && !stranded ? <TaskLifecycleTrack steps={phaseLifecycle(phase, drives ? teamPhaseStatus(phase) : { ...teamPhaseStatus(phase), tone: 'neutral' })} /> : null}
              <div className="tm-detail__meta">{runnerPlace}</div>
            </>
          })}
        </div>
        {shared.removed ? <p className="tm-error tm-error--page" role="alert">This task is no longer shared with you.</p> : <>
          {teamErrors([error])}
          {teamStepErrors}
          {props.safe ? teamRequests({ heading: true, lead: standing })
            : error ? null
              // A host that is away cannot show the task, but the hub holds its requests.
              : stranded ? teamRequests({ heading: true, lead: standing })
                : !online ? teamRequests({ heading: true, waiting: 'The rest of the task shows when the runner is back', lead: standing })
                : <div className="tm-detail__body" aria-busy="true"><Skeleton><OverviewSkeleton /></Skeleton></div>}
        </>}
        <Presence>{deletionDialog}</Presence>
        <Presence>{props.modal}</Presence>
      </main>
    );
  }
  const progressRun = selectProgressRun(run, props.runs);
  const progressTurn = useMemo(() => progressRun
    ? sessionTurn(progressRun, props.items, props.agentInstructions, { plans: planRevisions })
    : undefined, [progressRun, props.items, props.agentInstructions, planRevisions]);

  if (!task || !reviewGate || !headerState || !prStatus || !overviewActivity || !debugActivity) {
    if (team) return teamHeadPage(team);
    return (
      <main className="tm-detail">
        <div className="tm-detail__body">
          <div className="tm-grid__empty">Select a task to inspect isolated evidence.</div>
        </div>
      </main>
    );
  }

  const executionSettings = draftSettings?.taskId === task.id ? draftSettings.settings : task.agentSettings;
  // A repository This computer lost is reconnected before a start.
  const repositoryHeld = checkout && props.repository?.status !== 'AVAILABLE' ? 'Reconnect this repository before running repository actions.' : undefined;
  // A new worktree's setup runs before the first turn.
  const setupHeld = worktreeSetupHold(worktree?.setup);
  const startWithSettings = (taskId: string, instruction?: string, reviewRequest?: ReviewRequestRecord) =>
    drive?.onStart(taskId, instruction, executionSettings, reviewRequest);
  const session = sessions.find((candidate) => candidate.id === run?.sessionId);
  const activeTurnSteeringSupported = Boolean(
    props.runtimeState &&
    projectAgentExecutionSupport(
      props.runtimeState.preflight.capabilities,
      'ACTIVE_TURN_STEERING'
    ).supported
  );
  const reviewActivity = buildReviewActivityViewModel({
    reviewRun,
    reviewRunning: reviewPending || reviewGate.status === 'RUNNING',
    useRunActivity: reviewGate.status === 'RUNNING',
    items: props.items
  });
  // The review run and projection remain historical display context. Starting
  // another review or review-derived follow-up always targets the exact current
  // completed implementation run, never the source of an older review. Imported
  // work in Review can also be reviewed before its first coding run.
  const actionableReviewSourceRun = findCompletedCurrentImplementationRun(
    task,
    props.runs
  );
  const externalWork = worktree?.ownership === 'EXTERNAL';
  // An imported checkout or an opened pull request: reviewable before any turn, coded on from an instruction.
  const existingWork = startsFromExistingWork(task, worktree);
  const importedBeforeFirstRun = existingWork && !task.currentRunId;
  const externalReviewReady = canReviewExistingWork(task, worktree) && !gitSnapshot?.operationInProgress;
  const hasActionableReviewSource = Boolean(actionableReviewSourceRun) ||
    (externalReviewReady && ['IN_PROGRESS', 'REVIEW'].includes(task.workflowPhase));
  const hasHistoricalReviewContext =
    reviewRun?.mode === 'REVIEW' || reviewGate.status !== 'NOT_RUN';
  const activeImplementationRun = run && isActiveNonReviewRun(run) ? run : undefined;
  // A question in Ask reading the live worktree holds it; core refuses other agent
  // work and Git actions until it ends.
  const questionHoldsWorktree = Boolean(props.ask?.records.runs.some((askRun) =>
    isActiveRunStatus(askRun.status) && runHoldsTaskWorktree(askRun, props.ask!.records.instructions)));
  const reviewPauseReason: ReviewActionPauseReason | undefined = reviewIsRunning
    ? 'review-running'
    : reviewPending
      ? 'review-starting'
      : activeImplementationRun
        ? 'implementation-running'
        : questionHoldsWorktree
          ? 'question-running'
          : undefined;
  const reviewActionsPausedReason: ReviewActionPauseReason | undefined =
    deliveryActionBusy ? 'delivery-running' : reviewPauseReason;
  const reviewActionsPaused = Boolean(reviewActionsPausedReason);
  const reviewHasActionableFindings =
    hasActionableReviewSource &&
    canRequestReviewChanges(reviewGate);
  const deliverySourceRun =
    (task.currentRunId
      ? props.runs.find((candidate) => candidate.id === task.currentRunId && candidate.mode !== 'REVIEW')
      : undefined) ??
    props.runs.find(
      (candidate) =>
        candidate.mode !== 'REVIEW' &&
        candidate.iterationId === task.currentIterationId &&
        ['COMPLETED', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'].includes(
          candidate.status
        )
    );
  const desktopPrActionState = buildPrStatusActionState({
    view: prStatus,
    deliveryBusy: deliveryActionBusy,
    ...(refreshHeld ? { refreshHeldUntil } : {}),
    pauseReason: reviewPauseReason,
    implementationRetryReason: getImplementationRetryReason(task),
    hasInvestigationSource: Boolean(deliverySourceRun) || importedBeforeFirstRun
  });
  // Through a runner, every step held while it is offline, and its pushes while it cannot deliver.
  const prActionState = !checkout
    ? runnerDeliveryState(desktopPrActionState, { provider, away })
    : desktopPrActionState;
  const overviewPreview = progressTurn ? conversationPreview(progressTurn) : undefined;
  const resultReport = progressTurn ? conversationAnswer(progressTurn) : undefined;
  const evidenceGitSnapshot = evidenceGitSnapshotId
    ? gitSnapshots.find((candidate) => candidate.id === evidenceGitSnapshotId)
    : gitSnapshot;
  const evidenceGitSnapshotIsHistorical = Boolean(
    evidenceGitSnapshotId && evidenceGitSnapshotId !== gitSnapshot?.id
  );

  const runReview = async (sourceRunId?: string) => {
    if (review.running) {
      return;
    }
    setReviewStartPending(true);
    await review.run(async () => {
      try {
        await drive?.onReview(sourceRunId);
      } catch (caught) {
        setReviewStartPending(false);
        throw caught;
      }
    }, 'review');
  };

  const loadAvailableReviewOutput = async (): Promise<string | undefined> => {
    if (loadedReviewOutput !== undefined) return loadedReviewOutput;
    if (reviewTextExcerpt?.availableContent.kind !== 'BOUNDED_ARTIFACT') {
      return reviewTextExcerpt ? undefined : reviewRun?.finalMessage;
    }
    if (!props.onReadArtifact) return undefined;
    setReviewOutputLoading(true);
    setReviewOutputError(undefined);
    try {
      const output = await props.onReadArtifact(
        reviewTextExcerpt.availableContent.artifactId
      );
      setLoadedReviewOutput(output);
      return output;
    } catch (caught) {
      setReviewOutputError(
        caught instanceof Error ? caught.message : 'Could not load review output.'
      );
      throw caught;
    } finally {
      setReviewOutputLoading(false);
    }
  };

  // The Agent tab, scrolled to the agent's pending request.
  const goToRequest = () => {
    setTab('agent');
    setAgentAttentionRequest((value) => value + 1);
  };
  // The Agent tab with its draft focused, to reply.
  const focusAgentDraft = () => {
    setTab('agent');
    requestAnimationFrame(() => document.getElementById(`agent-draft-${task.id}`)?.focus({ preventScroll: true }));
  };
  const goToRequestButton = <button type="button" className="tm-detail__attention" onClick={goToRequest}>Go to request</button>;

  // Request changes lives in the Review tab: it opens there with the request sheet, so the
  // person sees exactly what will be sent before sending it.
  const openRequestChanges = () => {
    setTab('review');
    setRequestSheetPending(true);
  };

  const reviewIsCurrent = reviewAcceptsDecisions(reviewGate);
  // What changed between rounds: since the current review once it is out of date,
  // since the previous review once a re-review is current.
  const reviewChangesSince = reviewChangesSinceFor(reviewGate, reviewIsCurrent, props.runs, gitSnapshot?.id);
  const reviewPlan = planReviewRequest(reviewFindingViews, props.reviewDraft, {
    runId: reviewGate.runId,
    findingsSendable: reviewIsCurrent,
    asksForChanges: reviewHasActionableFindings
  }, discussionViews);
  // A request holds at most so many numbered items; past it, sending is held with the count.
  const requestItemCount = reviewPlan.send.length + reviewPlan.discussions.length + props.reviewDraft.comments.length;
  const requestOverLimit = requestItemCount > REVIEW_REQUEST_ITEM_LIMIT
    ? `${requestItemCount} items, ${REVIEW_REQUEST_ITEM_LIMIT} at most`
    : undefined;
  // Address comments adds what still asks for something and was not sent, then shows the request to send.
  // Once the person answered after everyone else, the pull request waits on its reviewers and asks nothing of them.
  const unaddressed = turn === 'REVIEWERS' ? [] : unaddressedDiscussions(discussionViews);
  const canAddressComments = unaddressed.length > 0 && hasActionableReviewSource &&
    (prStatus.kind !== 'MERGED' && prStatus.kind !== 'CLOSED_UNMERGED');
  // A listed comment opens where it is answered: its discussion in Review.
  const revealDiscussion = (discussionId: string) => {
    setRevealDiscussionId(discussionId);
    setTab('review');
  };
  const addressComments = () => {
    const ids = props.reviewDraft.includedDiscussionIds;
    props.onReviewDraftChange({ ...props.reviewDraft, includedDiscussionIds: [...new Set([...ids, ...unaddressed.map((discussion) => discussion.id)])] });
    openRequestChanges();
  };

  const requestInput = (reviewOutput?: string): ReviewRequestInput => reviewRequestInput({
    taskTitle: task.title, gate: reviewGate, current: reviewIsCurrent, plan: reviewPlan, draft: props.reviewDraft, reviewOutput,
    ...(reviewPlan.discussions.length && pullRequestFeedback && reviewRollup?.feedback ? {
      discussions: {
        provider: pullRequestFeedback.provider,
        number: pullRequestFeedback.number,
        boundary: reviewRollup.feedback.artifactId.slice(0, 8),
        ...(pullRequestFeedback.viewer ? { viewer: pullRequestFeedback.viewer } : {}),
        items: reviewPlan.discussions
      }
    } : {})
  });
  const buildRequestInstruction = (reviewOutput?: string) => buildReviewRequestInstruction(requestInput(reviewOutput));

  const submitRequestChanges = async () => {
    if (reviewActionsPaused || reviewIsRunning || reviewPending || !hasActionableReviewSource) {
      return;
    }
    if (!reviewPlan.queued) {
      return;
    }
    let reviewOutput: string | undefined;
    if (reviewPlan.send.length === 0 && reviewPlan.discussions.length === 0 && props.reviewDraft.comments.length === 0) {
      try {
        reviewOutput = await loadAvailableReviewOutput();
      } catch {
        return;
      }
    }
    const input = requestInput(reviewOutput);
    const instruction = buildReviewRequestInstruction(input);
    const request = buildReviewRequestRecord(input);
    // A failure stands at Request changes; the draft stays for a retry.
    await review.run(async () => {
      if (actionableReviewSourceRun) {
        await (request
          ? drive?.onSendReviewRequest(actionableReviewSourceRun.id, instruction, request)
          : drive?.onContinue(actionableReviewSourceRun.id, instruction));
      } else {
        await startWithSettings(task.id, instruction, request);
      }
      props.onReviewDraftChange(EMPTY_REVIEW_DRAFT);
    }, 'request');
  };

  // The dialog says why it failed and stays open for another try.
  const markDone = async () => {
    if (reviewActionsPaused) {
      return;
    }
    await drive?.onTransition(task.id, 'DONE');
    setMarkDoneModal(undefined);
  };

  // Read once per attempt: a failed check's log does not change, but a re-run's attempts are
  // other checks, with other pages, on the same head.
  const loadCheckLogs = async (): Promise<PullRequestCheckLog[]> => {
    const attempt = failedChecksAttempt;
    if (checkLogs && checkLogs.attempt === attempt && checkLogs.status === 'ready') return checkLogs.logs;
    setCheckLogs({ attempt, status: 'loading', logs: [] });
    try {
      const logs = await props.onReadPullRequestCheckLogs?.(task.id) ?? [];
      setCheckLogs({ attempt, status: 'ready', logs });
      return logs;
    } catch {
      setCheckLogs({ attempt, status: 'error', logs: [] });
      return [];
    }
  };

  const investigateFailingChecks = async () => {
    if ((!deliverySourceRun && !importedBeforeFirstRun) || !prStatus.canInvestigateFailure || prActionState.investigateDisabled) {
      return;
    }
    await delivery.run(async () => {
      // The failing checks and the end of each failing log go with the request, quoted as data inside a
      // random boundary, logs or none; without a log the agent has the check's link.
      const logs = await loadCheckLogs();
      const instruction = buildFailingChecksInvestigationPrompt(prStatus, provider, { entries: logs, boundary: crypto.randomUUID().slice(0, 8) });
      if (deliverySourceRun) await drive?.onContinue(deliverySourceRun.id, instruction);
      else await startWithSettings(task.id, instruction);
    }, 'fix');
  };

  // Task Monki merges the commits the worktree lacks. A clean merge asks nothing of the agent: Push
  // update is the next step. A merge Git stopped on sends the agent the files to resolve, and Push
  // update finishes it once they are.
  const bringInUpdate = async (from: 'PULL_REQUEST' | 'BASE') => {
    if (!deliverySourceRun && !importedBeforeFirstRun) return;
    await delivery.run(async () => {
      const update = await props.onMergePullRequestUpdate?.(task.id, from);
      if (!update || update.conflicts.length === 0) return;
      const instruction = buildMergeConflictPromptTemplate({
        provider, prNumber: prStatus.prNumber, from, ref: update.ref, sha: update.sha, conflicts: update.conflicts
      });
      if (deliverySourceRun) await drive?.onContinue(deliverySourceRun.id, instruction);
      else await startWithSettings(task.id, instruction);
    }, from === 'BASE' ? 'base' : 'pull');
  };

  const openDraftPrModal = () => {
    setDraftPrTitle(normalizePullRequestTitle(undefined, task.title));
    setDraftPrModalOpen(true);
  };

  const submitDraftPr = async (baseBranch?: string, closeIssue?: boolean) => {
    const title = draftPrTitle.replace(/\s+/g, ' ').trim();
    if (!title || prActionState.createOrPushDisabled) {
      return;
    }
    // The dialog says why it failed and keeps its inputs for another try.
    await drive?.onCreatePullRequest(task.id, normalizePullRequestTitle(title, task.title), baseBranch, closeIssue);
    setDraftPrModalOpen(false);
  };

  const stopReview = (reviewRunId: string) => review.run(async () => {
    await drive?.onCancel(reviewRunId);
  }, 'stop');

  // Runs the one recommended action by its id, so every control that offers it takes the same path.
  const onNextAction = (id: NextActionId) => {
    switch (id) {
      case 'run-review':
      case 'run-review-again':
        if (hasActionableReviewSource) {
          void runReview(actionableReviewSourceRun?.id);
        }
        return;
      case 'request-changes':
        openRequestChanges();
        return;
      case 'commit':
        void delivery.run(async () => {
          await props.onCreateDeliveryCommit?.(task.id);
        }, 'commit');
        return;
      case 'mark-done':
        setMarkDoneModal('clean');
        return;
      case 'mark-done-anyway':
        setMarkDoneModal('issues');
        return;
      case 'move-to-review':
        void review.run(async () => {
          await drive?.onTransition(task.id, 'REVIEW');
        }, 'move');
        return;
    }
  };

  const reviewActionPauseTitle = reviewActionsPausedReason
    ? {
        'review-starting': 'Review is starting.',
        'review-running': 'Review is running.',
        'implementation-running': 'Implementation is running.',
        'question-running': 'Waiting for the answer to a question.',
        'delivery-running': 'A delivery action is in progress.'
      }[reviewActionsPausedReason]
    : undefined;
  const taskActionBusyTitle = 'Another task action is in progress.';

  const nextActionState = (id: NextActionId): { disabled?: boolean; title?: string; state?: ActionState } => {
    const state = id === 'run-review' || id === 'run-review-again' ? review.state('review')
      : id === 'commit' ? delivery.state('commit') : id === 'move-to-review' ? review.state('move') : undefined;
    // A step in flight is pending on its own control and holds the others (DESIGN.md 6.5). Where that
    // control stands beside them, it says why they wait; no sentence repeats it.
    const busy = (reviewActionBusy || deliveryActionBusy) && !state?.busy;
    const reason = nextActionReason(id, busy);
    const pendingBeside = reason.title === taskActionBusyTitle && (review.running === 'review' || review.running === 'move' || delivery.running === 'commit');
    return { ...reason, ...(pendingBeside ? { title: undefined } : {}), ...(state ? { state } : {}) };
  };
  const nextActionReason = (id: NextActionId, busy: boolean): { disabled?: boolean; title?: string } => {
    // An offline runner takes no step now: each keeps its place, held. A request for changes
    // is the one the hub keeps for it.
    if (away && id !== 'request-changes') return { disabled: true, title: away };
    if (
      props.repository?.status !== 'AVAILABLE' &&
      ['run-review', 'run-review-again', 'request-changes', 'commit'].includes(id)
    ) {
      return {
        disabled: true,
        title: 'Reconnect this repository before running repository actions.'
      };
    }
    switch (id) {
      case 'run-review':
      case 'run-review-again': {
        const title = props.reviewDisabledReason ??
          (!hasActionableReviewSource
            ? importedBeforeFirstRun
              ? gitSnapshot?.operationInProgress
                ? 'Finish the current Git operation before starting review.'
                : 'Refresh or reconnect the checkout before starting review.'
              : 'Complete an implementation run before starting review.'
            : reviewActionPauseTitle ?? (busy ? taskActionBusyTitle : undefined));
        return {
          disabled: Boolean(title),
          title
        };
      }
      case 'request-changes': {
        const title = reviewActionPauseTitle ?? (
          reviewActionBusy ? 'A review action is in progress.' : undefined
        );
        return { disabled: Boolean(title), title };
      }
      case 'commit': {
        const title = !canCreateDeliveryCommit(task, worktree)
          ? 'A delivery commit is not available for the current tree.'
          : reviewActionPauseTitle ?? (busy ? taskActionBusyTitle : undefined);
        return { disabled: Boolean(title), title };
      }
      case 'mark-done':
      case 'mark-done-anyway': {
        const title = finishEvidence.mode === 'blocked'
          ? 'Finish requirements are still blocked.'
          : reviewActionPauseTitle ?? (busy ? taskActionBusyTitle : undefined);
        return { disabled: Boolean(title), title };
      }
      case 'move-to-review': {
        const title = busy ? taskActionBusyTitle : undefined;
        return { disabled: Boolean(title), title };
      }
      default:
        return {};
    }
  };

  const primaryAction = getPrimaryAction({
    task,
    worktreePreparationPending: props.worktreePreparationPending,
    worktree,
    onPrepareWorktree: props.onPrepareWorktree,
    ...(away ? { held: away } : {}),
    // An opened pull request starts from the request saved in its composer; an
    // imported checkout always confirms in the dialog that warns about its files. The Agent tab opens
    // once the turn started: a start the host refused says why where the person pressed it.
    onStart: existingWork ? async (taskId, request) => {
      if (externalWork || !(request ?? task.prompt).trim()) { setExistingWorkModal('instruction'); return; }
      await startWithSettings(taskId); setTab('agent');
    } : async (taskId) => {
      await startWithSettings(taskId); setTab('agent');
    }
  });
  const retryCause = implementationRetryCause(task, run);
  const implementationRetryRequired = Boolean(retryCause);

  const headActions: HeadAction[] = [];
  const awaitingMoveToReview = shouldShowMoveToReviewHeaderAction(task, run);
  const directImportReview = importedBeforeFirstRun && task.workflowPhase === 'IN_PROGRESS';
  if (directImportReview) {
    headActions.push({
      label: 'Run agent review',
      busyLabel: 'Starting review…',
      ...nextActionState('run-review'),
      onClick: () => void runReview()
    });
  }

  const model =
    run?.observedSettings?.model ?? run?.requestedSettings.model ?? task.agentSettings.model ?? 'unknown';
  const effort =
    run?.observedSettings?.reasoningEffort ??
    run?.requestedSettings.reasoningEffort ??
    task.agentSettings.reasoningEffort ??
    'default';
  const displayedAgentSettings = run?.requestedSettings ?? task.agentSettings;

  const dirtyFileCount =
    (gitSnapshot?.stagedCount ?? 0) +
    (gitSnapshot?.unstagedCount ?? 0) +
    (gitSnapshot?.untrackedCount ?? 0);
  const finishMergeStatus = props.mergeSnapshot?.status ?? task.projection.merge;
  const finishCiStatus = props.ciRollup?.status ?? task.projection.ciChecks;
  const finishVerifiedChecksEvidence = {
    ciStatus: finishCiStatus,
    ciHeadSha: props.ciRollup?.headSha,
    ciPullRequestNumber: props.ciRollup?.pullRequestNumber,
    mergeHeadSha: props.mergeSnapshot?.headSha,
    mergePullRequestNumber: props.mergeSnapshot?.pullRequestNumber
  };
  const hasPullRequest = Boolean(
    props.pullRequest?.number ||
      props.pullRequest?.url ||
      task.projection.githubPullRequestNumber ||
      task.projection.githubPullRequestUrl
  );
  const finishEvidence = getFinishEvidenceState(
    task,
    effectiveReviewGateStatus(reviewGate),
    dirtyFileCount,
    finishMergeStatus,
    finishCiStatus,
    finishVerifiedChecksEvidence
  );
  const finishRequirements = finishRequirementsForTask(
    task,
    reviewPending ? 'RUNNING' : effectiveReviewGateStatus(reviewGate),
    dirtyFileCount,
    finishMergeStatus,
    finishCiStatus,
    finishVerifiedChecksEvidence
  );
  const runFailure = describeRunFailureBanner(task, run);

  // The single "what next" model for the rail. Kept in one place so the header,
  // run surface, and rail all agree instead of each inventing an action.
  const nextAction = selectNextAction({
    task,
    reviewStatus: reviewPending ? 'RUNNING' : effectiveReviewGateStatus(reviewGate),
    finishEvidence,
    hasReviewSource: hasActionableReviewSource,
    reviewHasActionableFindings,
    // An open pull request's Push update commits and pushes in one step; a second Commit would be another path to half of it.
    canCommit: Boolean(props.onCreateDeliveryCommit) && canCreateDeliveryCommit(task, worktree) && !prStatus.canPushUpdate,
    awaitingMoveToReview,
    runInFlight: Boolean(activeImplementationRun) || reviewPending,
    implementationRunStatus: run?.mode === 'REVIEW' ? undefined : run?.status,
    implementationRetryCause: retryCause,
    outcomePending: Boolean(run && props.postRunEvidencePendingRunIds?.includes(run.id))
  });

  // The Overview's decision slot: one owner, chosen in PRODUCT_WORKFLOW's UI
  // priority, holds the step the task needs now (overviewDecision.ts).
  const pendingInteraction =
    interactions.find((item) => item.status === 'PENDING') ??
    interactions.find((item) => item.status === 'RESPONDING');
  const implementationRun = run && run.mode !== 'REVIEW' ? run : undefined;
  // The board card's word leads the page too. When it is the agent review
  // asking for action, finishing holds the Now panel even while a pull request
  // is open: the next step is the review's.
  const reviewWord = describeReviewGateWord(task);
  const reviewLeads =
    hasActionableReviewSource &&
    headerState.label === reviewWord.label &&
    (reviewWord.tone === 'action' || reviewWord.tone === 'error');
  // Its track reads as its head: work is not shown in flight while its host is away.
  // The track's attention mark is for the one the task waits on: someone who does not drive a
  // shared task reads where it stands without it; work under way still shows.
  const lifecycle = teamLifecycle(statusTask ?? task, online).map((step) => (team && !drives && step.status?.tone === 'action'
    ? { ...step, status: { ...step.status, tone: 'neutral' as const } } : step));
  // A status word that only restates the task's lane ("In review" in Review)
  // says nothing the lifecycle track does not; the step's own words lead then.
  const statusIsStage = stateRestatesColumn(
    headerState.label,
    lifecycle.find((step) => step.state === 'current')?.key
  );
  // A turn that stopped (failed, interrupted, lost) waits on the person; the
  // Overview offers recovery, and the Review tab says so since it has no page head.
  const recoveryRun =
    implementationRun &&
    (implementationRetryRequired ||
      ['FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'].includes(implementationRun.status))
      ? implementationRun
      : undefined;
  // A request waiting on the person: their own, back from the agent, to check, else the oldest
  // waiting on them as the driver. A list read before the wheel moved offers no decision.
  const requestList = team?.requests?.list;
  const requestTake = requestList ? requestToTake({ requests: requestList.requests, driving: requestList.driving && drives }) : undefined;
  // How the agent takes a request now; the next waits while the last is still on its way to it.
  const requestPassing = requestDelivery({ task, runs: props.runs });
  const requestHeld = 'mode' in requestPassing && requestList && requestOnItsWay(requestList.requests, props.agentInstructions)
    ? { reason: 'Waits for the last request to reach the agent' } : requestPassing;
  const decisionOwner = selectOverviewDecisionOwner({
    workflowPhase: task.workflowPhase,
    interactionPending: Boolean(pendingInteraction),
    // It holds the Now panel while it can be acted on: a check, or a request the agent can take.
    requestsWaiting: Boolean(requestTake) && (requestTake?.action === 'judge' || 'mode' in requestPassing),
    recoveryRequired: Boolean(recoveryRun),
    runInFlight: Boolean(activeImplementationRun) || reviewIsRunning || reviewPending,
    // A runner's driver restores its managed worktree as This computer's owner restores theirs.
    checkoutUnavailable: (checkout || (drives && Boolean(props.onPrepareWorktree) && worktree?.ownership === 'MANAGED'))
      && Boolean(worktree && ['MISSING', 'PRUNABLE', 'ERROR'].includes(worktree.status)),
    deliveryOpen: prStatus.hasPullRequest && prStatus.kind !== 'MERGED' && !reviewLeads,
    finishRelevant:
      Boolean(nextAction.primary) ||
      nextAction.secondaries.length > 0 ||
      isReviewPhase(task.workflowPhase) ||
      awaitingMoveToReview,
    setupAvailable: Boolean(primaryAction) && drives
  });
  const reviewInSlot = decisionOwner === 'running' && (reviewIsRunning || reviewPending);
  // Recovery and closed tasks have nothing to deliver; an unpublished PR card
  // there would offer to ship unfinished work.
  const prPlacement = selectPullRequestPlacement({
    owner: decisionOwner,
    prKind: prStatus.kind,
    overviewRelevant: shouldShowPrStatusOnOverview(prStatus),
    canCreateDraftPr: prStatus.canCreateDraftPr,
    pushYourself: Boolean(ownPush)
  });
  const prSectionVisible = prPlacement.section;
  // Below a Runner task's requests, finishing keeps its step there, Create draft PR with it.
  const finishSectionVisible =
    decisionOwner !== 'finish' &&
    decisionOwner !== 'closed' &&
    (Boolean(nextAction.primary) || nextAction.secondaries.length > 0 || prPlacement.createWithFinishing);
  // A runner's task has no runtime state here; its agent is the one the runtimes list names.
  const taskAgent = (props.runtimeState ?? props.runtimes?.find((candidate) => candidate.preflight.runtime.id === task.runtimeId))?.preflight.runtime;
  const runtimeName = taskAgent?.displayName ?? task.runtimeId;
  // What the agent did with the comments it was last sent, while its fixes are not on the pull request yet.
  const unpushedAnswersLine = (() => {
    const round = requestRounds.at(-1);
    if (!round || (branchPublication?.updatedAt && branchPublication.updatedAt > round.at)) return undefined;
    const asked = new Set(round.request.items.filter((item) => item.kind === 'DISCUSSION').map((item) => item.number));
    const answers = round.answers.filter((answer) => asked.has(answer.item));
    if (!answers.length) return undefined;
    const fixed = answers.filter((answer) => answer.outcome === 'FIXED').length;
    const noun = (count: number) => (count === 1 ? 'comment' : 'comments');
    return fixed === answers.length ? `${runtimeName} fixed ${fixed} ${noun(fixed)}`
      : fixed > 0 ? `${runtimeName} fixed ${fixed} of ${answers.length} ${noun(answers.length)}`
        : `${runtimeName} answered ${answers.length} ${noun(answers.length)}`;
  })();
  const repositoryBlockedReason =
    props.repository?.status !== 'AVAILABLE'
      ? 'Reconnect this repository before running repository actions.'
      : undefined;
  // A turn runs on the connection the task names, its runtime's own login where it names none:
  // that connection's catalog gates the start, never the runtime's, which is the own login's.
  const turnConnection = checkout ? namedConnection(props.connections, task.runtimeId, executionSettings.connectionId, props.activeConnections) : undefined;
  const turnRuntime = props.runtimeState
    ? connectionRuntimeState(props.runtimeState, turnConnection, props.connectionCatalogs?.find((catalog) => catalog.connectionId === turnConnection?.id))
    : undefined;
  const runtimeBlockedReason =
    turnRuntime && !turnRuntime.preflight.readiness.canStart
      ? turnRuntime.preflight.readiness.detail ?? turnRuntime.preflight.readiness.summary
      : undefined;
  const openConnections = useOpenConnections();
  const conversationAction: SlotAction = { label: 'Open conversation', onClick: () => setTab('agent') };
  // A failure stands under the slot's actions, which stay available.
  const startTaskAction = (step: 'start' | 'retry' | 'continue', action: () => Promise<void>) => ({
    onClick: () => void review.run(action, step),
    state: review.state(step)
  });

  const recoveryDecision = (recovery: RunRecord) => {
    const state = getPostRunActionState(recovery, retryCause);
    const blocked =
      repositoryBlockedReason ?? runtimeBlockedReason ?? (reviewActionBusy ? taskActionBusyTitle : undefined);
    const retry: SlotAction | undefined = state.canRetry
      ? {
          label: 'Retry implementation',
          disabled: Boolean(blocked),
          reason: blocked,
          ...startTaskAction('retry', async () => { await drive?.onRetry(recovery.id, 'SAME_SESSION'); })
        }
      : undefined;
    const resume: SlotAction | undefined = state.canContinue
      ? {
          label: 'Continue work',
          disabled: Boolean(blocked),
          reason: blocked,
          ...startTaskAction('continue', async () => { await drive?.onContinue(recovery.id); })
        }
      : undefined;
    // Its account signed out, a turn waits for the sign-in: that step stands in place of two that cannot run.
    const signIn: SlotAction | undefined = runtimeBlockedReason && turnConnection && turnConnection.state !== 'connected' && openConnections
      ? { label: 'Go to Settings', onClick: openConnections } : undefined;
    const [primary, other] = signIn ? [signIn] : state.primaryRecoveryAction === 'retry' ? [retry, resume] : [resume, retry];
    return (
      <DecisionSlot>
        <SlotContent
          headline={runFailure?.title ?? 'Interrupted'}
          detail={runFailure?.detail}
          reported={runFailure?.reportedReason ? { source: runtimeName, text: runFailure.reportedReason } : undefined}
          primary={primary}
          secondary={[...(other ? [other] : []), conversationAction]}
        />
      </DecisionSlot>
    );
  };

  const reviewerName = reviewRun?.runtimeId
    ? props.runtimes?.find((candidate) => candidate.preflight.runtime.id === reviewRun.runtimeId)?.preflight.runtime.displayName ?? runtimeName
    : runtimeName;
  const runningDecision = () => {
    // A runner that is away is not known to be working: when it was last heard, and what may follow.
    const awayWork = reviewIsRunning ? 'review' as const
      : activeImplementationRun ? (activeImplementationRun.status === 'QUEUED' ? 'queued' as const : 'turn' as const) : undefined;
    const away = awayWork ? runnerAwayWork({ ...facts.presence, name: facts.name }, awayWork) : undefined;
    if (away) {
      // A turn its stopped runner interrupted goes on when it is back: the hub keeps Continue for it,
      // and Retry, which acts on the turn as the runner left it, waits for it.
      const interrupted = awayWork === 'turn' && runnerPresence(facts.presence) === 'STOPPED' && activeImplementationRun && drive
        ? activeImplementationRun : undefined;
      const back = `Sends when ${facts.name} is back`;
      const kept = Boolean(team?.kept.note);
      return (
        <DecisionSlot>
          <SlotContent headline={away.headline} detail={away.detail}
            {...(interrupted ? {
              primary: { label: 'Continue work', disabled: kept || reviewActionBusy, reason: kept ? back : taskActionBusyTitle, note: back,
                ...startTaskAction('continue', async () => { await drive?.onContinue(interrupted.id); }) },
              secondary: [{ label: 'Retry implementation', disabled: true, reason: `Waits for ${facts.name}`, onClick: () => undefined }]
            } : {})} />
        </DecisionSlot>
      );
    }
    if (reviewIsRunning || reviewPending) {
      const canStop = Boolean(reviewRun && reviewIsRunning);
      return (
        <DecisionSlot>
          <SlotContent
            headline={reviewPending ? 'Starting the agent review' : `${reviewerName} is reviewing`}
            reported={!reviewPending && reviewActivity?.label ? { text: reviewActivity.label } : undefined}
            secondary={canStop ? [{
              label: 'Stop review',
              disabled: reviewActionBusy,
              reason: reviewActionBusy ? 'A review action is in progress.' : undefined,
              state: review.state('stop'),
              onClick: () => reviewRun && void stopReview(reviewRun.id)
            }] : []}
          />
        </DecisionSlot>
      );
    }
    const status = activeImplementationRun?.status;
    if (status === 'AWAITING_APPROVAL' || status === 'AWAITING_USER_INPUT') {
      // The run still waits, but its request was withdrawn or expired.
      return (
        <DecisionSlot>
          <SlotContent headline="Request no longer open" secondary={[conversationAction]} />
        </DecisionSlot>
      );
    }
    const headline =
      status === 'QUEUED' ? 'Queued'
        : status === 'STARTING' ? `${runtimeName} is starting`
          : status === 'INTERRUPTING' ? `Stopping ${runtimeName}`
            : `${runtimeName} is working`;
    return (
      <DecisionSlot>
        <SlotContent
          headline={headline}
          reported={overviewPreview ? { text: overviewPreview } : undefined}
          secondary={[conversationAction]}
        />
      </DecisionSlot>
    );
  };

  const checkoutDecision = (checkout: WorktreeRecord) => {
    const failed = checkout.status === 'ERROR';
    if (checkout.ownership === 'EXTERNAL') {
      const paused = reviewActionsPaused || reviewActionBusy;
      const reason = reviewActionPauseTitle ?? (reviewActionBusy ? taskActionBusyTitle : undefined);
      return (
        <DecisionSlot>
          <SlotContent
            headline={failed ? 'Checkout unavailable' : 'Checkout missing'}
            detail={checkout.error}
            primary={{
              label: 'Reconnect checkout',
              disabled: paused,
              reason,
              onClick: () => setExistingWorkModal('reconnect')
            }}
            secondary={[{
              label: 'Check again',
              disabled: paused,
              reason,
              state: review.state('check'),
              onClick: () => void review.run(async () => { await props.onRefreshEvidence?.(task.id); }, 'check')
            }]}
          />
        </DecisionSlot>
      );
    }
    // Task Monki restores a missing or prunable task worktree in any open phase; a runner's while it is online.
    const blocked = away ?? repositoryBlockedReason ?? reviewActionPauseTitle;
    return (
      <DecisionSlot>
        <SlotContent
          headline={failed ? 'Worktree setup failed' : 'Checkout missing'}
          detail={checkout.error}
          primary={{
            label: props.worktreePreparationPending ? 'Inspecting base…' : failed ? 'Retry worktree setup' : 'Restore worktree',
            disabled: props.worktreePreparationPending || Boolean(blocked),
            reason: blocked,
            onClick: () => void props.onPrepareWorktree?.(task.id)
          }}
        />
      </DecisionSlot>
    );
  };

  const setupDecision = (setup: NonNullable<typeof primaryAction>) => {
    const ready = worktree?.status === 'PRESENT';
    // A Git or delivery problem is the task's state: the slot names it in the
    // board card's word and says what it means here.
    const attention = describeTaskAttention(task);
    // Starting a run needs the runtime and the new worktree's setup done, as on the Agent tab;
    // preparing a worktree needs neither.
    const blocked = repositoryBlockedReason ?? (setup.startsTurn ? runtimeBlockedReason ?? setupHeld : undefined) ?? reviewActionPauseTitle;
    // A delivery problem PR Status states beside its own action is not repeated here.
    const prStatesProblem =
      prSectionVisible && (prActionState.createOrPushDisabled || Boolean(prStatus.leadLine || prStatus.freshnessLine));
    const attentionDetail = prStatesProblem ? undefined : attention?.detail;
    return (
      <DecisionSlot>
        <SlotContent
          headline={attention ? headerState.label : ready ? 'Worktree ready' : 'No worktree yet'}
          detail={attentionDetail}
          primary={{
            label: setup.label,
            disabled: setup.disabled || Boolean(setup.held ?? blocked),
            reason: setup.held ?? blocked,
            ...startTaskAction('start', () => setup.onClick())
          }}
          secondary={ready && !externalWork ? [{ label: 'Edit setup', onClick: () => setTab('agent') }] : []}
        />
      </DecisionSlot>
    );
  };

  const closedDecision = () => {
    const closure = describeTaskClosure(task, props.events);
    // The track already reads Canceled or Archived; the recorded reason is the news here.
    const closedHeadline = task.workflowPhase !== 'DONE' && closure?.detail ? closure.detail : closure?.label ?? 'Done';
    // A shared task an admin asked to delete goes on its day, unless an admin keeps it.
    const deletion = team ? deletionSay(team.entry) : { facts: [] };
    return (
      <DecisionSlot>
        <SlotContent
          headline={closedHeadline}
          detail={task.workflowPhase === 'DONE' ? closure?.detail : undefined}
          meta={closure?.at ? formatTaskActivityTimestamp(closure.at).label : undefined}
          facts={deletion.facts}
          secondary={deletion.keep ? [deletion.keep] : []}
        />
      </DecisionSlot>
    );
  };

  const readPullRequest = () => void prRead.run(async () => { await drive?.onRefreshGitHub(task.id); });
  // PR Status reads the pull request once as its task opens, for its driver, where the read holds no
  // other step, Refresh can go, and the last reading is older than `PULL_REQUEST_OPEN_READ_AGE_MS`.
  // A merged one has nothing left to read.
  const readsOnOpen = drives && !readHoldsTask && prStatus.hasPullRequest && prStatus.canRefresh && prStatus.kind !== 'MERGED'
    && !prActionState.refreshDisabled;

  const prStatusCard = () => (
    <PrStatusCard
      view={prStatus}
      provider={provider}
      actionState={prActionState}
      {...(ownPush ? { pushYourself: ownPush } : {})}
      onConnect={gitHostLinks?.openSettings}
      onCreateDraftPr={openDraftPrModal}
      refreshState={prRead.state()}
      onRefresh={readPullRequest}
    />
  );

  const reviewPanel = (
    <ReviewPanel
      reviewGate={reviewGate}
      reviewRun={reviewRun}
      gitSnapshot={gitSnapshot}
      reviewedSnapshot={gitSnapshots.find((candidate) => candidate.id === reviewGate.reviewedGitSnapshotId)}
      reviewActivity={reviewActivity}
      actionBusy={reviewActionBusy}
      reviewPending={reviewPending}
      textExcerpt={reviewTextExcerpt}
      loadedReviewOutput={loadedReviewOutput}
      reviewOutputLoading={reviewOutputLoading}
      reviewOutputError={reviewOutputError}
      onLoadReviewOutput={() => void loadAvailableReviewOutput()}
      {...(drives ? { onStopReview: (reviewRunId: string) => void stopReview(reviewRunId) } : {})}
      showVerdict={!(decisionOwner === 'finish' && headerState.label === reviewWord.label)}
      onOpenReview={() => setTab('review')}
      reviewerName={reviewerName}
      // A review under way on a runner that is away is as last read.
      {...(reviewIsRunning && !online ? { away: runnerAwayWork({ ...facts.presence, name: facts.name }, 'review')?.headline } : {})}
    />
  );

  const importStartAction: SlotAction | undefined =
    importedBeforeFirstRun && primaryAction
      ? {
          label: primaryAction.label,
          disabled: primaryAction.disabled || Boolean(primaryAction.held ?? runtimeBlockedReason),
          reason: primaryAction.held ?? runtimeBlockedReason,
          ...startTaskAction('start', () => primaryAction.onClick())
        }
      : undefined;
  // Before a pull request exists, opening one is a way to finish, so it sits
  // with the other finishing actions instead of in a PR section of its own.
  // What PR Status would have said, such as a failed push, comes with it.
  const createPrReason = prActionState.createOrPushDisabled ? prActionState.createOrPushReason : undefined;
  const createPrAction: SlotAction | undefined = prPlacement.createWithFinishing
    ? { label: `Create draft ${prNoun}`, disabled: prActionState.createOrPushDisabled, reason: createPrReason, onClick: openDraftPrModal }
    : undefined;
  // Where the driver decides a runner task's delivery, the branch's commits not by the runner's
  // identity, who asked for the work and that the driver authorizes it are said where it goes out,
  // in the Create draft PR dialog. No one else reads them.
  const authorshipNotes = drive && props.deliveryAuthorship ? runnerAuthorshipNotes(props.deliveryAuthorship) : undefined;
  const attributionRows = drive && props.deliveryRequesters ? runnerAttributionRows(props.deliveryRequesters, team?.personId) : undefined;
  const createPrFacts: SlotFact[] = prPlacement.createWithFinishing
    ? [
        ...[prStatus.freshnessLine, prStatus.leadLine, prStatus.guidanceLine]
          .filter((line): line is string => Boolean(line) && line !== createPrReason)
          .map((text) => ({ text, tone: 'action' as const }))
      ]
    : [];

  // Finishing is titled with the board card's word, unless that would only
  // repeat the lifecycle stage. With no review section on the page, the
  // review's absence is stated among its facts: it is why done is an override.
  const finishTitle = statusIsStage ? nextAction.title : headerState.label;
  const nowOffersConversation =
    decisionOwner === 'interaction' || decisionOwner === 'recovery' || (decisionOwner === 'running' && !reviewInSlot);
  const offersMarkDoneAnyway = [nextAction.primary, ...nextAction.secondaries].some(
    (choice) => choice?.id === 'mark-done-anyway'
  );

  // The step the pull request needs: its one fact, and the actions that take it,
  // lead first. The record beside it holds the rest. Read once per render by the
  // Now panel, the Delivery section and the finishing facts.
  const deliveryChoices = (() => {
    const pause = prActionState.pauseReason;
    const agentStepReason = pause ?? (!deliverySourceRun && !importedBeforeFirstRun ? 'No completed run is available.' : undefined);
    const createOrPushReason = prActionState.createOrPushDisabled ? prActionState.createOrPushReason : undefined;
    // A step's control: pressed while it runs, and its failure under the actions until it runs again.
    const deliver = (step: DeliveryKey, work: () => Promise<void>) => ({ onClick: () => void delivery.run(work, step), state: delivery.state(step) });
    const failing = prStatus.canInvestigateFailure ? (prRecord?.checks?.rows ?? []).filter((check) => check.status === 'failed') : [];
    // Each step with the one fact it turns on: the lead step's fact stands above the actions.
    const steps = ([
      // Evidence from an earlier head is refreshed before anything acts on it.
      prStatus.kind === 'STALE' ? { action: { label: 'Refresh', disabled: prActionState.refreshDisabled, reason: prActionState.refreshReason,
        onClick: readPullRequest, state: prRead.state() }, fact: prStatus.freshnessFact } : undefined,
      props.onSyncPullRequest && prStatus.canSyncBranch ? { action: { label: 'Sync branch', disabled: prActionState.syncDisabled, reason: prActionState.syncReason,
        ...deliver('sync', async () => { await props.onSyncPullRequest?.(task.id); }) }, fact: prStatus.freshnessFact } : undefined,
      // A merge in progress is what Push update finishes, so it is the fact before the agent's answers.
      prStatus.canPushUpdate ? { action: { label: 'Push update', disabled: prActionState.createOrPushDisabled, reason: createOrPushReason,
        ...deliver('push', async () => { await drive?.onCreatePullRequest(task.id); }) },
        fact: prStatus.mergeInProgress ? prStatus.freshnessFact : unpushedAnswersLine ?? prStatus.freshnessFact } : undefined,
      // Task Monki merges what moved; a conflict is the agent's to resolve, the push is the person's.
      props.onMergePullRequestUpdate && prStatus.canPullChanges
        ? { action: { label: 'Pull changes', disabled: Boolean(agentStepReason), reason: agentStepReason, state: delivery.state('pull'), onClick: () => void bringInUpdate('PULL_REQUEST') },
          fact: prStatus.freshnessFact } : undefined,
      // A fork's or an imported checkout's moved base is named, but only its owner updates the branch.
      props.onMergePullRequestUpdate && prStatus.baseUpdate && prStatus.canUpdateBase
        ? { action: { label: `Update with ${prStatus.baseUpdate.base}`, disabled: Boolean(agentStepReason), reason: agentStepReason, state: delivery.state('base'), onClick: () => void bringInUpdate('BASE') },
          fact: baseMovedLine(prStatus.baseUpdate.reason, prStatus.baseUpdate.base) } : undefined,
      // The failed checks, each with its log, are the step's fact; without rows it names them.
      prStatus.canInvestigateFailure ? { action: { label: 'Fix checks', disabled: prActionState.investigateDisabled, reason: prActionState.investigateReason,
        state: delivery.state('fix'), onClick: () => void investigateFailingChecks() }, failing, fact: failing.length > 0 ? undefined : prStatus.fact } : undefined,
      // A check that failed by chance runs again where it ran, without the agent.
      props.onRerunPullRequestChecks && prStatus.canInvestigateFailure && failing.some((check) => rerunnableCheck(check, pullRequest?.url))
        ? { action: { label: 'Re-run failed', disabled: Boolean(pause), reason: pause,
          ...deliver('rerun', async () => { await props.onRerunPullRequestChecks?.(task.id); }) } } : undefined,
      // What reviewers asked is listed under the step, so it is read before it is sent.
      canAddressComments ? { action: { label: 'Address comments', onClick: addressComments }, comments: unaddressed, fact: prStatus.feedbackLine } : undefined,
      // Replies wait until the fixes they name are on the pull request; each is the person's to write.
      props.onReplyToPullRequest && replyDrafts.length > 0 && pullRequestHoldsWork
        ? { action: { label: `Reply on ${remoteProviderName(provider)}`, disabled: Boolean(pause), reason: pause, onClick: () => setReplyModalOpen(true) },
          fact: `${runtimeName} answered ${replyDrafts.length} ${replyDrafts.length === 1 ? 'comment' : 'comments'}` } : undefined,
      // "Ready for review" is the task's own state; marking a draft ready is a step on the pull request.
      props.onMarkPullRequestReady && prStatus.canMarkReady
        ? { action: { label: 'Mark as ready', disabled: Boolean(pause), reason: pause, ...deliver('ready', async () => { await props.onMarkPullRequestReady?.(task.id); }) } } : undefined,
      props.onMergePullRequest && prStatus.canMerge
        ? { action: { label: 'Merge', disabled: Boolean(pause), reason: pause, onClick: () => setMergeModalOpen(true) } } : undefined,
      prStatus.canCreateDraftPr ? { action: { label: `Create draft ${prNoun}`, disabled: prActionState.createOrPushDisabled, reason: createOrPushReason,
        onClick: openDraftPrModal } } : undefined,
      // A pull request closed without merge leaves the task's own way out: under a merge policy, archiving.
      prStatus.kind === 'CLOSED_UNMERGED' && props.onArchive ? { action: { label: 'Archive task', onClick: () => props.onArchive?.(task.id) } } : undefined
    ] as Array<DeliveryStep | undefined>).filter((step): step is DeliveryStep => Boolean(step));
    const actions = steps.map((step) => step.action);
    const lead = steps[0];
    // A driver whose host takes no step on the pull request as them takes it on the platform: the fact says where.
    const onPlatform = !drives ? undefined
      : prStatus.canMerge && !props.onMergePullRequest ? `Merge on ${remoteProviderName(provider)}`
        : prStatus.canMarkReady && !props.onMarkPullRequestReady ? `Mark as ready on ${remoteProviderName(provider)}` : undefined;
    // With no step to take, the fact is whose turn it is, such as the reviewers'.
    const leadFact = lead ? lead.fact : onPlatform ?? prStatus.fact;
    // A reason the actions state beside themselves is not also the fact above them.
    const fact = leadFact && !actions.some((action) => action.disabled && action.reason === leadFact) ? leadFact : undefined;
    // A fact takes the state's tone only while the step is the person's to take.
    const tone = lead && (prStatus.tone === 'error' || prStatus.tone === 'action' || prStatus.tone === 'info') ? prStatus.tone : undefined;
    return { actions, fact, tone, failing: lead?.failing ?? [], comments: lead?.comments ?? [] };
  })();

  // PR Status holds the Now panel when the pull request's step is the task's next one.
  const deliveryStep = (title: string) => {
    const { actions, failing, fact, tone, comments } = deliveryChoices;
    const facts = fact ? [{ text: fact, tone }] : [];
    return (
      <DecisionSlot>
        <SlotContent headline={title} facts={facts} primary={actions[0]} secondary={actions.slice(1)}>
          {failing.length > 0 ? (
            // An open log was its attempt's failure; a new head's or a re-run's checks start closed.
            <FailingChecks key={failedChecksAttempt} rows={failing} logs={checkLogs?.attempt === failedChecksAttempt ? checkLogs : undefined}
              onLoadLogs={() => void loadCheckLogs()} />
          ) : null}
          {comments.length > 0 ? <AskedComments discussions={comments} onShow={revealDiscussion} /> : null}
          {ownPush?.command ? <CommandWell command={ownPush.command} /> : null}
        </SlotContent>
      </DecisionSlot>
    );
  };

  // When another step holds the Now panel, such as the agent review's, the pull
  // request's own steps stay on the page as a section, as Finishing does.
  const deliverySection = () => {
    const { actions, fact } = deliveryChoices;
    // Steps all paused, as while the agent works, would only repeat the record.
    if (actions.every((action) => action.disabled && !action.state?.busy)) return null;
    const tone = prStatus.tone === 'error' || prStatus.tone === 'action' || prStatus.tone === 'info' ? prStatus.tone : undefined;
    return (
      <OverviewSection title="Delivery" className="tm-nextaction">
        <ul className="tm-facts" aria-label="Delivery state">
          <li className={`tm-facts__item${tone ? ` tm-facts__item--${tone}` : ''}`}>{prStatus.headline}</li>
          {fact && fact !== prStatus.headline ? <li className="tm-facts__item">{fact}</li> : null}
        </ul>
        <SlotActions primary={actions[0]} secondary={actions.slice(1)} quiet />
      </OverviewSection>
    );
  };

  // PR Status, when shown, already states merge and check evidence, and the Delivery
  // section, when it renders, what the worktree holds that is not pushed.
  const deliveryShows = prSectionVisible && prStatus.hasPullRequest && deliveryChoices.actions.some((action) => !action.disabled || action.state?.busy);
  const finishFacts = prSectionVisible
    ? finishRequirements.filter((requirement) => requirement.label !== 'Merge' && requirement.label !== 'Checks' &&
      !(deliveryShows && requirement.label === 'Tree'))
    : finishRequirements;

  // The changes as the turn that carried the person's request left them, which they check; with
  // no such turn on record, the changes as they stand.
  const viewRequestDiff = (requestId: string) => {
    const runId = props.agentInstructions.find((instruction) => instruction.requestId === requestId && instruction.status === 'SUBMITTED')?.runId;
    setEvidenceGitSnapshotId(selectCompletedRunChangeSnapshot(props.runs.find((candidate) => candidate.id === runId), gitSnapshots)?.id);
    setTab('review');
  };
  // The request that holds the Now panel, titled with the person's word for the task.
  const requestPanel = ({ request, action }: NonNullable<typeof requestTake>) => {
    const requests = team!.requests!;
    return (
      <RequestSlot title={teamRequestNote(requestsOwed({ requests: requests.list.requests, driving: requests.list.driving && drives }))?.label ?? 'Requests'}
        author={request.mine ? 'You' : personName(request.authorName)}
        link={action === 'decide' ? { label: 'Open requests', onClick: () => setTab('requests') }
          : { label: 'View diff', onClick: () => viewRequestDiff(request.id) }}
        request={request} action={action} delivery={requestHeld} pending={requests.pending.has(request.id)} error={requests.errors.get(request.id)}
        onDecided={(decided) => { decidedRequest.current = decided; }}
        onAccept={(chosen) => { if ('mode' in requestHeld) requests.onAccept(chosen, requestHeld); }}
        onDecline={requests.onDecline} onJudge={requests.onJudge} />
    );
  };
  // Finishing's step: in the Now panel, or the same step, quieter, below the requests that hold it.
  const finishing = (placement: 'slot' | 'section') => (
    <NextActionPanel
      placement={placement}
      model={nextAction}
      title={finishTitle}
      requirements={finishFacts}
      showReviewFact={!hasHistoricalReviewContext && offersMarkDoneAnyway}
      extraFacts={createPrFacts}
      onAction={onNextAction}
      actionState={nextActionState}
      extraActions={[importStartAction, createPrAction].filter((action): action is SlotAction => Boolean(action))}
      statesFacts
    />
  );

  // Someone who does not drive reads where the task stands and who drives, with their own steps;
  // their own request, back from the agent, is theirs to check first.
  const readerDecision = () => decisionOwner === 'closed' ? closedDecision() : requestTake ? requestPanel(requestTake) : (
    <DecisionSlot>
      <SlotContent headline={pendingInteraction ? interactionHeadline(pendingInteraction, runtimeName) : headerState.label}
        facts={readerSteps?.facts ?? []} liveFacts
        {...(readerSteps?.primary ? { primary: readerSteps.primary } : {})} secondary={readerSteps?.secondary ?? []} />
    </DecisionSlot>
  );
  // The Overview's Request: none where it would only repeat the title, or a pull request's link.
  const requestHidden = remoteSource?.kind === 'PULL_REQUEST'
    ? !task.prompt.trim() && !remoteSnapshot?.body.trim() && props.attachments.length === 0
    : requestRepeatsTitle(task) && props.attachments.length === 0 && !remoteSource;
  // Which request the Now panel shows, for where the focus goes once a decision on it lands.
  shownRequest.current = (drives ? decisionOwner === 'requests' : decisionOwner !== 'closed') ? requestTake?.request.id : undefined;
  const decision = !drives ? readerDecision() : (() => {
    switch (decisionOwner) {
      case 'closed':
        return closedDecision();
      case 'requests':
        return requestTake ? requestPanel(requestTake) : null;
      case 'interaction':
        return pendingInteraction && drive ? (
          <InteractionDecision
            interaction={pendingInteraction}
            worktreePath={worktree?.worktreePath}
            agentName={runtimeName}
            onRespond={drive.onRespondToInteraction}
            onOpenConversation={goToRequest}
          />
        ) : null;
      case 'recovery':
        return recoveryRun ? recoveryDecision(recoveryRun) : null;
      case 'running':
        return runningDecision();
      case 'checkout':
        return worktree ? checkoutDecision(worktree) : null;
      case 'delivery':
        return deliveryStep(statusIsStage ? prStatus.headline : headerState.label);
      case 'finish':
        return <DecisionSlot>{finishing('slot')}</DecisionSlot>;
      case 'setup':
        return primaryAction ? setupDecision(primaryAction) : null;
      default:
        return null;
    }
  })();

  const detailsRows = (
    <dl className="tm-props">
      {/* A shared task's place in its team first: where it runs and who works on it. */}
      {team ? <>
        <PropRow label="Runner" value={facts.name} />
        <PropRow label="Driver" value={nameOf(team.entry.driver) ?? 'None'} />
        {team.entry.createdBy ? <PropRow label="Created by" value={nameOf(team.entry.createdBy)} /> : null}
      </> : null}
      <PropRow label="Agent" value={<span className="tm-agent-name"><ProviderMark agent={taskAgent} size={13} />{runtimeName}</span>} />
      {/* A setting's companion (effort, network) follows it in muted ink. */}
      <PropRow label="Model" value={<>{model === 'unknown' ? 'Default' : model}
        <span className="tm-props__sub">{humanizeEnum(effort)} effort</span></>} />
      {/* A runner's operator sets a shared task's access; only this computer's is a choice. */}
      {team ? null : <PropRow label="Access" value={<>{formatAgentPermissionMode(displayedAgentSettings)}
        <span className="tm-props__sub">Network {isAgentNetworkAccessEnabled(displayedAgentSettings) ? 'on' : 'off'}</span></>} />}
      {worktree ? (
        <PropRow
          label={externalWork ? 'Compared to' : 'Base'}
          // A branch is a string to copy, set in mono as the pull request's record sets it.
          value={<>{worktree.baseRef ? <code>{worktree.baseRef}</code> : 'Detached HEAD'} <code title={worktree.baseSha}>{worktree.baseSha.slice(0, 7)}</code></>}
        />
      ) : null}
      {/* The branch is in the page header. */}
      {externalWork && worktree ? (
        <PropRow label="Checkout" value={<code title={worktree.worktreePath}>{worktree.worktreePath}</code>} />
      ) : null}
    </dl>
  );
  const repositoryUnavailable = props.repository && props.repository.status !== 'AVAILABLE';
  // The title row's steps and menu, in the page head at the decision height or
  // in the window's top bar at the toolbar height. Only the head states the
  // repository's state, so only there does a step point to it.
  const stepButton = (action: HeadAction, place: 'head' | 'titlebar') => (
    <BusyButton
      key={action.label}
      className={place === 'head' ? 'outline-button' : 'outline-button button--sm'}
      state={action.state}
      label={action.label}
      busyLabel={action.busyLabel}
      disabled={action.disabled}
      title={action.title}
      aria-describedby={place === 'head' && repositoryUnavailable ? repositoryContextId : undefined}
      onClick={action.onClick}
    />
  );
  const taskSubject = {
    id: task.id, title: task.title, archived: task.workflowPhase === 'ARCHIVED', repositoryId: task.repositoryId, projection: task.projection
  };
  const taskMasthead = masthead({
    title: task.title,
    // Header actions reach the same steps from every other tab.
    actions: mastheadActions(tab !== 'overview' && drives ? headActions.map((action) => stepButton(action, 'head')) : null, taskSubject),
    context: <>
      <TaskLifecycleTrack steps={lifecycle} />
      <div id={repositoryContextId} className="tm-detail__meta">
        <span className="tm-detail__repo">
          <FolderGit2 size={13} aria-hidden="true" />
          <span>{props.repository?.name ?? 'Unknown repository'}</span>
          {repositoryUnavailable ? (
            <span className="tm-detail__repostate">{humanizeEnum(props.repository!.status)}</span>
          ) : null}
        </span>
        {worktree?.branchName ? (
          <span className="tm-detail__branch" title={worktree.branchName}>
            <GitBranch size={13} aria-label="Branch" />
            <code>{worktree.branchName}</code>
          </span>
        ) : null}
        {runnerPlace}
      </div>
      {/* The Overview's Now panel holds the request itself. */}
      {pendingInteraction && tab !== 'overview' ? goToRequestButton : null}
    </>,
    after: awaitingMoveToReview && tab !== 'overview' && drives ? (
      <NextActionPanel
        model={nextAction}
        requirements={[]}
        onAction={onNextAction}
        actionState={nextActionState}
        placement="task"
      />
    ) : null
  });
  // Ask is about work in progress: it needs the worktree and a run. It opens on
  // every tab but Preview, which has its own agent, and keeps its thread across them.
  const askAvailable = Boolean(props.ask && worktree && run);
  const askOpensHere = tab === 'overview' || tab === 'agent' || tab === 'review';
  // A question about an intent names the walkthrough the gate keeps.
  const storedWalkthrough = reviewGate.walkthrough?.status === 'STORED' ? reviewGate.walkthrough : undefined;
  const openAsk = (subject?: AskSubject, text?: string) => {
    if (!props.ask || !askAvailable) return;
    if (!askThreadRef.current) {
      const thread = { id: crypto.randomUUID(), end: props.ask.end };
      askThreadRef.current = thread;
      setAskThread(thread);
    }
    if (subject) setAskSubject(subject);
    if (text?.trim()) setAskDraft((current) => appendToDraft(current, text.trim()));
    setAskFocusToken((value) => value + 1);
  };
  // What a question names its subject by: a finding's title, an intent's title, a discussion's author and first line.
  // Ask runs on the task session's connection: its picker offers that connection's models alone.
  const askConnectionId = run ? sessions.find((candidate) => candidate.id === run.sessionId)?.connectionId
    : namedConnection(props.connections, task.runtimeId, task.agentSettings?.connectionId, props.activeConnections)?.id;
  const askPanel = askOpensHere && askThread && askAvailable && props.ask ? (
    <AskPanel
      conversation={props.ask}
      defaultModel={{
        ...((props.ask.defaultModel?.runtimeId === task.runtimeId ? props.ask.defaultModel : undefined) ?? {
          runtimeId: task.runtimeId,
          model: task.agentSettings?.model,
          modelProvider: task.agentSettings?.modelProvider,
          reasoningEffort: task.agentSettings?.reasoningEffort
        }),
        ...(askConnectionId ? { connectionId: askConnectionId } : {})
      }}
      {...(checkout && props.connections ? { connections: props.connections, ...(props.connectionCatalogs ? { catalogs: props.connectionCatalogs } : {}) } : {})}
      models={props.models ?? props.runtimeState?.models ?? []}
      // Ask runs on the task's own runtime (core refuses any other), so only its models are offered.
      runtimes={(props.runtimes ?? (props.runtimeState ? [props.runtimeState] : []))
        .filter((candidate) => candidate.preflight.runtime.id === task.runtimeId)}
      onDiscoverModels={props.onDiscoverAgentRuntimeModels}
      threadId={askThread.id}
      implementationActive={Boolean(activeImplementationRun)}
      draft={askDraft}
      onDraftChange={setAskDraft}
      subject={askSubject}
      onSubjectChange={setAskSubject}
      subjectNames={askSubjectNames}
      // On Review an answer joins the request being written; elsewhere it starts a follow-up.
      answerAction={tab === 'review' && hasActionableReviewSource ? {
        label: 'Add to request',
        onUse: (text) => {
          props.onReviewDraftChange({ ...props.reviewDraft, note: appendToDraft(props.reviewDraft.note, text) });
          setRequestSheetPending(true);
        }
      } : {
        label: 'Use in follow-up',
        onUse: (text) => {
          props.onAgentDraftChange(appendToDraft(props.agentDraft, text));
          focusAgentDraft();
        }
      }}
      focusToken={askFocusToken}
      onClose={endAskThread}
      returnFocusRef={askToggleRef}
      docked={sidePanelLayout.docked}
      autoFocus
    />
  ) : null;
  // One assistant panel at a time: Ask, or the Preview agent on Preview
  // (rendered into this slot by the Preview).
  const previewAgentSheet = tab === 'preview' && previewAgentOpen && props.previewAgent
    ? <div ref={setPreviewAgentSlot} className="tm-side-sheet__slot" />
    : null;
  const sidePanel = askPanel
    ? { label: 'Ask', element: askPanel }
    : previewAgentSheet ? { label: 'Preview agent', element: previewAgentSheet } : undefined;
  // The title has one place at a time: the page head while it is on screen,
  // otherwise the window's top bar. Only the reading tabs (Overview, Debug)
  // have a head, and it scrolls with the page. The working tabs give the
  // conversation, the diff and the preview the height: their title row stands
  // in the top bar from the moment they open, so the tab bar never moves
  // between them and nothing folds when a side panel docks.
  const readingTab = tab === 'overview' || tab === 'debug';
  const titleInTopBar = !readingTab || headScrolledAway.away;
  // The title row carries what the head offers from every tab but the
  // Overview, whose Now panel holds it: a step, and the agent's request where
  // the tab does not show it. The Review bar has its own review step and
  // request, and the Agent tab shows the request itself.
  const moveToReview = awaitingMoveToReview ? nextAction.primary : undefined;
  const titleRowSteps: HeadAction[] = tab === 'overview' || !drives ? [] : [
    ...(tab === 'review' ? [] : headActions),
    ...(moveToReview ? [{ label: moveToReview.label, ...nextActionState(moveToReview.id), onClick: () => onNextAction(moveToReview.id) }] : [])
  ];
  const titleRowRequest = Boolean(pendingInteraction) && !['overview', 'agent', 'review'].includes(tab);

  const taskNav = (
        <div className="tm-detail__nav" inert={taskDetailModalOpen ? true : undefined} aria-hidden={taskDetailModalOpen ? true : undefined}>
        <div className="tm-tabs" role="tablist" aria-label="Task sections">
          <AccessibleTab
            id="task-detail-tab-overview"
            panelId="task-detail-panel"
            label="Overview"
            selected={tab === 'overview'}
            onSelect={() => setTab('overview')}
          />
          <AccessibleTab id="task-detail-tab-agent" panelId="task-detail-panel" label="Agent"
            selected={tab === 'agent'} onSelect={() => setTab('agent')} />
          <AccessibleTab
            id="task-detail-tab-review"
            panelId="task-detail-panel"
            label="Review"
            selected={tab === 'review'}
            onSelect={() => {
              setEvidenceGitSnapshotId(undefined);
              setTab('review');
            }}
          />
          <AccessibleTab
            id="task-detail-tab-preview"
            panelId="task-detail-panel"
            label="Preview"
            selected={tab === 'preview'}
            onSelect={() => setTab('preview')}
          />
          {team ? <AccessibleTab id="task-detail-tab-requests" panelId="task-detail-panel" label="Requests"
            selected={tab === 'requests'} onSelect={() => setTab('requests')} /> : null}
          {/* Debug opens from the task menu and from History; it joins the bar only while open. */}
          {tab === 'debug' ? (
            <AccessibleTab
              id="task-detail-tab-debug"
              panelId="task-detail-panel"
              label="Debug"
              selected
              onSelect={() => setTab('debug')}
            />
          ) : null}
        </div>
        {askOpensHere && askAvailable ? (
          <button
            ref={askToggleRef}
            type="button"
            className="tm-detail__assistant"
            aria-pressed={Boolean(askThread)}
            onClick={() => (askThread ? endAskThread() : openAsk())}
          >
            <AgentMark />
            Ask
          </button>
        ) : null}
        {tab === 'preview' && props.previewAgent ? (
          <button
            ref={previewAgentToggleRef}
            type="button"
            className="tm-detail__assistant"
            aria-pressed={previewAgentOpen}
            onClick={() => changePreviewAgentOpen(!previewAgentOpen, true)}
          >
            <AgentMark />
            Preview agent
            {!previewAgentOpen && props.previewAgent.runs.some((agentRun) => isActiveRunStatus(agentRun.status))
              ? <span className="tm-detail__assistant-dot" role="img" aria-label="Working" />
              : null}
          </button>
        ) : null}
      </div>
  );

  // The title row in the window's top bar. On a working tab its title is the
  // page's heading; on a reading tab it echoes the head that scrolled away, and
  // is the one thing that moves: it rises in as the reader scrolls. A tab
  // opening shows it as it is.
  const titlebarRow = props.titlebarSlot ? createPortal(
    <div className="tm-titlebar__task" data-visible={titleInTopBar ? '' : undefined}
      data-instant={readingTab && headScrolledAway.animate ? undefined : ''}
      inert={titleInTopBar ? undefined : true} aria-hidden={titleInTopBar ? undefined : true}>
      {readingTab ? (
        <span className="tm-titlebar__title" aria-hidden="true" title={task.title}>{task.title}</span>
      ) : (
        <h1 ref={props.headingRef} className="tm-titlebar__title" tabIndex={-1} title={task.title}>{task.title}</h1>
      )}
      {menu('titlebar', taskSubject)}
      {/* While its runner is away the title row says so on every tab, in the context line's words. */}
      {runnerWords.length ? <span className="tm-titlebar__runner">{runnerPlace}</span> : null}
      {titleRowRequest ? goToRequestButton : null}
      {titleRowSteps.map((action) => stepButton(action, 'titlebar'))}
    </div>,
    props.titlebarSlot
  ) : null;

  return detailPage(titlebarRow,
    <main ref={detailRootRef} className={`tm-detail tm-detail--${tab}`} tabIndex={-1}>
      {tab !== 'agent' && !(tab === 'review' && reviewFullScreen) ? <div className="tm-detail__chrome">{readingTab ? taskMasthead : null}{taskNav}</div> : null}

      <div
        id="task-detail-panel"
        className={`tm-detail__body${tab === 'agent' || tab === 'preview' || tab === 'review' || tab === 'requests' ? ' tm-detail__body--pane' : ''}`}
        ref={bodyRef}
        role="tabpanel"
        aria-labelledby={`task-detail-tab-${tab}`}
        inert={taskDetailModalOpen ? true : undefined}
        aria-hidden={taskDetailModalOpen ? true : undefined}
      >
        {error ? <div className="tm-error tm-error--page">{error}</div> : null}
        {teamStepErrors}
        {/* The title row's steps say why they failed under it, on the tabs that show them. */}
        {titleRowSteps.flatMap((step) => step.state?.error ?? []).map((failure) => (
          <ActionError key={failure.message} error={failure} className="tm-error--page" />
        ))}

        {tab === 'overview' ? (
          <div className="tm-overview">
            {/* The story: the step the task needs now, what was asked, what came of it. */}
            <div className="tm-overview__main">
              <TaskWorkPanels>
                {decision}
                {/* While requests hold the panel, finishing's step waits right under it, quieter. */}
                {decisionOwner === 'requests' && finishSectionVisible && drives ? finishing('section') : null}
                {/* A pull request's link is PR Status's; its request is what its author and the person wrote. */}
                {requestHidden ? null : (
                  <OverviewRequest prompt={task.prompt} attachments={props.attachments}
                    source={remoteSource} snapshot={remoteSnapshot} linked={remoteSource?.kind !== 'PULL_REQUEST'}
                    sourceTitle={remoteSource && remoteSource.title !== task.title ? remoteSource.title : undefined} />
                )}
                {/* A run's result is what a completed run left behind; a running one has none yet. */}
                {progressRun?.status === 'COMPLETED' ? (
                  <OverviewSection
                    title="Result"
                    aside={
                      // The Now panel already offers the conversation while it holds a run's step.
                      nowOffersConversation ? undefined : (
                        <button type="button" className="tm-osection__link" onClick={() => setTab('agent')}>
                          Open conversation
                        </button>
                      )
                    }
                  >
                    {resultReport ? (
                      <ReportedQuote source={runtimeName}>{resultReport}</ReportedQuote>
                    ) : null}
                    <CompletedChangeSummaryPanel compact run={progressRun}
                      capturePending={props.postRunEvidencePendingRunIds?.includes(progressRun.id)} gitSnapshots={gitSnapshots} artifacts={props.artifacts}
                      onViewDiff={(snapshotId) => { setEvidenceGitSnapshotId(snapshotId); setTab('review'); }} />
                  </OverviewSection>
                ) : null}
                {/* The Now panel offers a first review; a section appears once one exists. */}
                {hasHistoricalReviewContext && !reviewInSlot ? reviewPanel : null}
                {/* Before a pull request exists, opening one is a section here; once one exists, the record holds
                    its facts and this section its steps, while another step holds the Now panel. */}
                {prSectionVisible && drives ? (prStatus.hasPullRequest ? deliverySection() : prStatusCard()) : null}
                {finishSectionVisible && drives && decisionOwner !== 'requests' ? (
                  <NextActionPanel
                    placement="section"
                    model={nextAction}
                    requirements={finishRequirements}
                    onAction={onNextAction}
                    actionState={nextActionState}
                  />
                ) : null}
              </TaskWorkPanels>
            </div>

            {/* The record: how the task runs, its preview, and what happened. */}
            <div className="tm-overview__side">
              <h2 className="tm-visually-hidden">Details and history</h2>
              {prRecord ? (
                <PullRequestRecord
                  view={prRecord}
                  refresh={prStatus.canRefresh ? {
                    updated: prStatus.refreshedLine ? `Updated ${prStatus.refreshedLine}` : undefined,
                    disabled: prActionState.refreshDisabled,
                    reason: prActionState.refreshReason,
                    state: prRead.state(),
                    onRefresh: readPullRequest
                  } : undefined}
                  onAskAgain={provider === 'GITHUB' && pullRequestOpen && props.onReplyToPullRequest ? async (reviewer) => {
                    const result = await props.onReplyToPullRequest!(task.id, [], [reviewer]);
                    if (result.failed[0]) throw new Error(result.failed[0].error);
                  } : undefined}
                  {...(prActionState.pauseReason ? { askHeld: prActionState.pauseReason } : {})}
                  onOpenThreads={() => {
                    // The first unresolved thread, where reading them starts.
                    const first = discussionViews.find((discussion) => discussion.open && discussion.resolvable);
                    if (first) revealDiscussion(first.id);
                    else setTab('review');
                  }}
                />
              ) : null}
              <OverviewSection
                title="Details"
                inset
                aside={checkout && externalWork && worktree?.status === 'PRESENT' ? (
                  <button type="button" className="tm-osection__link"
                    disabled={reviewActionsPaused || reviewActionBusy}
                    title={reviewActionPauseTitle ?? (reviewActionBusy ? taskActionBusyTitle : undefined)}
                    onClick={() => void review.run(async () => { await props.onRefreshEvidence?.(task.id); }, 'checkout')}>
                    Refresh checkout
                  </button>
                ) : undefined}
              >
                <ActionError error={review.state('checkout').error} />
                {detailsRows}
              </OverviewSection>
              {checkout && worktree?.status === 'PRESENT' ? (
                <ApplicationPreviewOverview key={task.id} taskId={task.id} onOpen={() => setTab('preview')} />
              ) : team && teamPreviewButtons ? (
                // A runner task's preview, as its runner answers, opened in this client's window.
                <ApplicationPreviewOverview key={task.id} taskId={task.id} onOpen={() => setTab('preview')}
                  runner={{ online, ...(away ? { away } : {}), state: team.entry.preview.state }}
                  window={{ ...teamPreviewButtons, onOpen: team.preview.onOpen, onPoint: team.preview.onPoint }} />
              ) : null}
              <TaskActivityPanel
                view={overviewActivity}
                variant="overview"
                {...(team ? { nameOf: named } : {})}
                onViewAll={readable ? () => {
                  focusActivityHistoryRef.current = true;
                  setTab('debug');
                } : undefined}
              />
            </div>
          </div>
        ) : null}

        {tab === 'agent' ? <AgentSession key={task.id} task={task} run={run} runs={props.runs} runStarters={turnStarters} worktreePath={worktree?.worktreePath}
          // What the driver pointed at in the preview goes with their next message.
          {...(team && drives && team.preview.window.pointed ? { pointed: { element: team.preview.window.pointed, onDismiss: team.preview.onDismissPointed } } : {})}
          {...(summaryRunIds ? { summaryRunIds } : {})}
          // Where the host takes the setting (a runner), for someone with a conversation there: who started a turn, or drives.
          {...(props.sharing && serves(facts, 'setConversationSharing') && (drives || ownership?.ownsTurns) ? { sharing: props.sharing } : {})}
          startsSession={drives && Boolean(ownership?.startsSession)}
          {...(props.attachmentOptions ? { attachmentOptions: props.attachmentOptions } : {})} attachments={props.attachments}
          {...(props.onReadAttachment ? { onReadAttachment: props.onReadAttachment } : {})}
          runtimeName={props.runtimeState?.preflight.runtime.displayName}
          sessions={sessions} items={props.items} plans={planRevisions} interactions={interactions}
          instructions={props.agentInstructions} retryCause={retryCause} failure={runFailure}
          runtimeUnavailable={runtimeBlockedReason}
          // Another person's running turn is stopped or queued behind, never added to.
          steeringSupported={activeTurnSteeringSupported && !ownership?.othersTurn} draft={props.agentDraft} draftError={props.agentDraftError}
          worktreeHeld={questionHoldsWorktree ? 'Wait for the answer in Ask, or stop it.' : undefined}
          onDraftChange={props.onAgentDraftChange} onFlushDraft={props.onFlushAgentDraft}
          {...(drive ? {
            onQueue: drive.onQueueInstruction, onEditQueue: drive.onEditInstruction, onSendQueue: drive.onSendInstruction,
            onSteer: drive.onSteer, onContinue: drive.onContinue, onRetry: drive.onRetry, onStop: drive.onCancel, onRespond: drive.onRespondToInteraction,
            ...(drive.onWarm ? { onWarm: drive.onWarm } : {})
          } : { readOnly: true as const, ...(readerSteps ? { foot: (menu: ReactNode) => driveBar(readerSteps, menu) } : {}) })}
          // A sent prompt is the checkout's host's to read; a runner gives only its review records through the hub.
          onReadArtifact={checkout ? props.onReadArtifact : undefined}
          onShowDebug={readable ? () => setTab('debug') : undefined} onShowReview={() => setTab('review')}
          attentionRequested={agentAttentionRequest} header={<div className="tm-detail__chrome">{taskNav}</div>}
          // Files go only to a host that stages them.
          withFiles={serves(facts, 'stageTaskAttachmentBatch')} {...(away ? { away } : {})}
          {...(props.earlier ? { earlier: props.earlier } : {})}
          {...(team ? {
            canEditQueued: team.canEditQueued, canSendQueued: team.canSendQueued, queuedBy: team.queuedBy,
            ...(!drives && team.entry.driver ? { waitingFor: personName(team.entry.driver.displayName) } : {}),
            ...(team.entry.createdBy ? { promptFrom: personName(team.entry.createdBy.displayName) } : {}),
            ...(team.viewerName ? { sender: team.viewerName } : {}),
            ...(drive ? {
              kept: team.kept.messages, keptChanges: team.kept.changes, onDismissKept: team.kept.onDismiss,
              ...(team.kept.note ? { sentNote: team.kept.note } : {}), ...(team.kept.failure ? { sentError: team.kept.failure } : {})
            } : {})
          } : {})}
          preRun={!run ? <PreRunSetup
            prompt={task.prompt}
            {...(worktree?.setup ? {
              worktreeSetup: {
                setup: worktree.setup,
                ...(drives && props.onRunWorktreeSetup ? { onRun: (intent: 'RUN' | 'SKIP') => props.onRunWorktreeSetup!(task.id, intent) } : {})
              }
            } : {})}
            disabled={Boolean(primaryAction?.disabled)}
            {...(primaryAction && drives ? {
              action: {
                label: primaryAction.label,
                // The worktree's setup holds it there.
                disabled: primaryAction.disabled || reviewActionsPaused || Boolean(primaryAction.held ?? repositoryHeld),
                title: primaryAction.held ?? repositoryHeld,
                onClick: primaryAction.onClick,
                // Why the reader's start that waited for setup did not go.
                ...(worktree ? { error: droppedStartReason(props.events, worktree.id, team?.personId) } : {})
              }
            } : {})}
            {...(props.onSavePrompt && props.attachmentOptions && props.onReadAttachment ? {
              setup: {
                promptDraft: task.promptDraft,
                onSavePrompt: props.onSavePrompt,
                attachmentOptions: props.attachmentOptions,
                onReadAttachment: props.onReadAttachment,
                attachments: props.attachments.filter((file) => task.initialAttachmentIds?.includes(file.id)),
                promptOptional: task.remoteSource?.kind === 'ISSUE'
              }
            } : {})}
            // A runner offers the models of the reader's connected sources.
            {...(drives && (checkout || props.models?.length) ? {
              agent: {
                runtimeId: task.runtimeId,
                settings: runnerDefaultShown(executionSettings, checkout ? undefined : props.models),
                models: props.models ?? props.runtimeState?.models ?? [],
                // This computer's first turn runs on its task's runtime; a runner's on any its driver may choose there.
                runtimes: (props.runtimes ?? (props.runtimeState ? [props.runtimeState] : []))
                  .filter((candidate) => !checkout || candidate.preflight.runtime.id === task.runtimeId),
                // This computer's connections, or the person's own on the runner beside the team's account.
                ...(props.connections ? { connections: props.connections, activeConnections: props.activeConnections ?? {},
                  ...(props.connectionCatalogs ? { catalogs: props.connectionCatalogs } : {}) } : {}),
                onSettingsChange: (settings: AgentExecutionSettings) => setDraftSettings({ taskId: task.id, settings }),
                ...(props.onDiscoverAgentRuntimeModels ? { onDiscoverModels: props.onDiscoverAgentRuntimeModels } : {}),
                access: checkout
              }
            } : {})}
          /> : null}
          capture={(capturedRun, count) => captureRunIds.has(capturedRun.id) ? <CompletedChangeSummaryPanel compact count={count} run={capturedRun}
            capturePending={props.postRunEvidencePendingRunIds?.includes(capturedRun.id)} gitSnapshots={gitSnapshots} artifacts={props.artifacts}
            onViewDiff={(snapshotId) => { setEvidenceGitSnapshotId(snapshotId); setTab('review'); }} /> : null}
        /> : null}

        {tab === 'preview' ? <TaskPreviewPanel key={task.id} taskId={task.id} projectName={props.repository?.name}
          controls={runsPreview({ owner: checkout, driving: drives }, facts.previewApproval)}
          {...(team ? { runner: { online, ...(away ? { away } : {}), state: team.entry.preview.state }, onOpenApp: team.preview.onOpen } : {})}
          {...(team && teamPreviewButtons ? { window: { ...teamPreviewButtons, onOpen: team.preview.onOpen, onPoint: team.preview.onPoint } } : {})}
          worktree={worktree} worktreePending={props.worktreePreparationPending} onModalOpenChange={setPreviewModalOpen}
          {...(props.onRestoreWorktree ? { onRestoreWorktree: () => props.onRestoreWorktree?.(task.id) } : {})}
          {...(props.onPrepareWorktree ? { onPrepareWorktree: async () => { await props.onPrepareWorktree?.(task.id); } } : {})}
          {...(checkout ? { onReconnectCheckout: () => setExistingWorkModal('reconnect') } : {})}
          onTaskAgent={props.onPrepareTaskAgent ? async (text) => {
            await props.onPrepareTaskAgent?.(text);
            goToRequest();
          } : undefined}
          agent={props.previewAgent} proposalSource={props.previewProposals}
          agentHost={{
            open: previewAgentOpen,
            onOpenChange: changePreviewAgentOpen,
            slot: previewAgentSlot,
            docked: sidePanelLayout.docked,
            autoFocus: previewAgentFocus,
            toggleRef: previewAgentToggleRef
          }} /> : null}

        {tab === 'review' ? (
          <ReviewWorkspace
            key={task.id}
            taskId={task.id}
            onFullScreenChange={setReviewFullScreen}
            changesSince={reviewChangesSince}
            review={reviewGate.status === 'NOT_RUN' ? undefined : {
              status: effectiveReviewGateStatus(reviewGate), reviewedAt: reviewRun?.endedAt ?? reviewGate.updatedAt, runId: reviewGate.runId,
              reviewedTreeSha: reviewGate.reviewedTreeSha, working: Boolean(activeImplementationRun)
            }}
            walkthrough={reviewGate.walkthrough ? { state: reviewGate.walkthrough, view: walkthroughView, author: reviewerName } : undefined}
            findings={reviewFindingViews}
            currentDiffArtifactId={evidenceGitSnapshot?.diffArtifactId}
            gitSnapshotId={evidenceGitSnapshot?.id}
            reviewedDiffArtifactId={reviewGate.status === 'STALE'
              ? gitSnapshots.find((candidate) => candidate.id === reviewGate.reviewedGitSnapshotId)?.diffArtifactId
              : undefined}
            historical={evidenceGitSnapshotIsHistorical ? {
              capturedAt: evidenceGitSnapshot?.capturedAt,
              headSha: evidenceGitSnapshot?.headSha,
              onBack: () => setEvidenceGitSnapshotId(undefined)
            } : undefined}
            artifacts={props.artifacts}
            worktree={checkout ? worktree : undefined}
            comparison={checkout && externalWork && worktree ? {
              label: `${worktree.baseRef} at ${worktree.baseSha.slice(0, 8)}`,
              onChange: () => setExistingWorkModal('comparison'),
              disabledReason: reviewActionPauseTitle ?? (reviewActionBusy ? taskActionBusyTitle : undefined)
            } : undefined}
            brief={{
              asked: requestRepeatsTitle(task) ? undefined : task.prompt,
              report: resultReport ? { author: runtimeName, text: resultReport } : undefined,
              reviewer: reviewGate.status !== 'NOT_RUN' ? {
                author: [reviewerName, reviewRun?.observedSettings?.model ?? reviewRun?.requestedSettings.model].filter((part): part is string => Boolean(part)),
                summary: reviewGate.result?.summary ?? reviewGate.summary
              } : undefined,
              // The answers to the last request stay until the next review reads them.
              round: reviewRound ? {
                key: reviewRound.instructionId,
                request: reviewRound.request,
                answers: reviewRound.answers,
                accepted: reviewRound.accepted,
                // A question the agent asked waits on the person until they reply, or accept it as settled.
                onReply: reviewGate.requestAnswer?.awaitingDecision && reviewRound.answers.some((answer) =>
                  answer.outcome === 'NEEDS_DECISION' && !reviewRound.accepted.has(answer.item)) ? focusAgentDraft : undefined,
                // A request a shared task's driver sent through the hub is theirs, not this person's.
                ...(reviewRoundSender ? { by: reviewRoundSender } : {})
              } : undefined
            }}
            draft={props.reviewDraft}
            onDraftChange={props.onReviewDraftChange}
            // A teammate who does not drive reads the review; writing a request to the agent is the driver's.
            readOnly={!drives}
            // Nothing the driver decides here reaches a runner that is offline: each decision keeps its place, held.
            {...(away ? { held: away } : {})}
            plan={reviewPlan}
            findingsSendable={reviewIsCurrent}
            requestChanges={hasActionableReviewSource && drives ? {
              disabledReason: reviewIsRunning || reviewPending ? 'Sending waits for the review'
                : reviewActionsPaused ? reviewActionPauseTitle
                  : review.running && review.running !== 'request' ? taskActionBusyTitle : requestOverLimit ?? props.reviewDraftError,
              state: review.state('request'),
              instruction: () => buildRequestInstruction(loadedReviewOutput),
              onSubmit: () => void submitRequestChanges()
            } : undefined}
            finish={drives && nextAction.primary && (nextAction.primary.id === 'commit' || nextAction.primary.id === 'mark-done') ? {
              label: nextAction.primary.label,
              disabledReason: nextActionState(nextAction.primary.id).disabled ? nextActionState(nextAction.primary.id).title : undefined,
              state: nextActionState(nextAction.primary.id).state,
              onRun: () => onNextAction(nextAction.primary!.id)
            } : undefined}
            requestSheetPending={requestSheetPending}
            onRequestSheetOpened={() => setRequestSheetPending(false)}
            revealDiscussionId={revealDiscussionId}
            onDiscussionRevealed={() => setRevealDiscussionId(undefined)}
            replyDrafts={pullRequestHoldsWork ? replyDraftsById : undefined}
            onReplyToDiscussion={pullRequestOpen && props.onReplyToPullRequest ? async (discussionId, body, resolve) => {
              const result = await props.onReplyToPullRequest!(task.id, [{ discussionId, body, resolve }], []);
              const failure = result.failed.find((candidate) => candidate.discussionId === discussionId);
              // A reply that landed stays posted; only what followed it, such as resolving, failed.
              if (failure && !failure.replied) throw new Error(failure.error);
              return failure?.error;
            } : undefined}
            onResolveDiscussion={pullRequestOpen && props.onResolvePullRequestDiscussion
              ? (discussionId, resolved) => props.onResolvePullRequestDiscussion!(task.id, discussionId, resolved) : undefined}
            replyTexts={replyTexts.current}
            onReplyTextChange={(discussionId, text) => {
              if (text === undefined) replyTexts.current.delete(discussionId);
              else replyTexts.current.set(discussionId, text);
            }}
            discussions={discussionViews}
            viewer={pullRequestFeedback?.viewer}
            answers={{
              agent: runtimeName,
              round: reviewRound,
              onDecide: drives && drive?.onDecideReviewRequestItem && reviewRound ? (item, kind) => drive!.onDecideReviewRequestItem!({
                taskId: task.id, reviewRunId: reviewRound.reviewRunId, instructionId: reviewRound.instructionId, item, kind
              }) : undefined
            }}
            moreDiscussionsUrl={pullRequestFeedback?.truncated ? pullRequest?.url : undefined}
            discussionsOnLines={Boolean(pullRequestFeedback?.headSha && gitSnapshot?.headSha === pullRequestFeedback.headSha &&
              !gitSnapshot.stagedCount && !gitSnapshot.unstagedCount && !gitSnapshot.untrackedCount)}
            agentRequest={pendingInteraction ? {
              label: interactionHeadline(pendingInteraction, runtimeName),
              action: 'Go to request',
              onOpen: goToRequest
            } : recoveryRun ? {
              label: nextAction.title,
              action: 'Go to agent',
              onOpen: () => setTab('agent')
            } : undefined}
            onDismissFinding={drives && drive?.onDecideReviewFinding && reviewGate.runId ? (findingId, reason, note) => drive!.onDecideReviewFinding!({
              taskId: task.id, reviewRunId: reviewGate.runId!, findingId, kind: 'DISMISS', dismissReason: reason, note
            }) : undefined}
            onRestoreFinding={drives && drive?.onDecideReviewFinding && reviewGate.runId ? (findingId) => drive!.onDecideReviewFinding!({
              taskId: task.id, reviewRunId: reviewGate.runId!, findingId, kind: 'RESTORE'
            }) : undefined}
            onAskAboutFinding={askAvailable && reviewGate.runId ? (findingId) => openAsk({ kind: 'FINDING', reviewRunId: reviewGate.runId!, findingId }) : undefined}
            onAskAboutLines={askAvailable ? (lines, text) => openAsk({ kind: 'LINES', ...lines }, text) : undefined}
            onAskAboutStage={askAvailable && storedWalkthrough ? (section) => openAsk({ kind: 'STAGE', reviewRunId: storedWalkthrough.reviewRunId, section }) : undefined}
            onAskAboutFile={askAvailable ? (path) => openAsk({ kind: 'FILE', path }) : undefined}
            onAskAboutDiscussion={askAvailable ? (discussionId) => openAsk({ kind: 'THREAD', discussionId }) : undefined}
            resolvedFindings={reviewIsCurrent ? reviewGate.result?.resolvedFindings : undefined}
            runReview={hasActionableReviewSource && drives && reviewGate.status !== 'RUNNING' ? {
              label: reviewGate.status === 'NOT_RUN' ? 'Run review' : 'Run review again',
              disabledReason: away ?? (reviewActionsPaused ? reviewActionPauseTitle
                : review.running && review.running !== 'review' ? taskActionBusyTitle : undefined),
              state: review.state('review'),
              onRun: () => void runReview(actionableReviewSourceRun?.id)
            } : undefined}
            reviewing={reviewIsRunning ? {
              agent: reviewerName,
              startedAt: reviewRun?.startedAt,
              activity: reviewActivity?.label,
              stop: review.state('stop'),
              // Offline, a runner's review is as last read, not under way now.
              still: !online,
              onStop: reviewRun && drives ? () => void stopReview(reviewRun.id) : undefined
            } : undefined}
          />
        ) : null}

        {tab === 'requests' && team ? teamRequests({ delivery: requestHeld, heading: false, onViewDiff: (request) => viewRequestDiff(request.id) }) : null}

        {tab === 'debug' && readable ? (
          <div className="tm-debug">
            <TaskActivityPanel
              view={debugActivity}
              variant="debug"
              rawEvents={props.events}
              rootRef={debugActivityRef}
              {...(team ? { nameOf: named } : {})}
            />
            <TaskHealthFindings findings={task.projection.findings} />
            <div className="tm-debug__notice">
              Provider diagnostics are for troubleshooting. Verified evidence remains the source of truth.
            </div>
            <SubagentHierarchyPanel
              sessions={sessions}
              runs={props.runs}
              items={props.items}
              interactions={interactions}
              observations={props.subagentObservations}
            />
            <ProviderActivityPanel
              runs={props.runs}
              sessions={sessions}
              items={props.items}
              planRevisions={planRevisions}
              interactions={interactions}
              events={props.events}
            />
            <ProviderOverviewPanel
              task={task}
              run={run}
              session={session}
              usageSnapshots={props.usageSnapshots}
              settingsObservations={props.settingsObservations}
              runtimeState={props.runtimeState}
              server={props.server}
              {...(props.onUpdateAgentNativeSession ? { onUpdateNativeSession: props.onUpdateAgentNativeSession } : {})}
              {...(away ? { held: away } : {})}
            />
            <InteractionAuditPanel interactions={interactions} sessions={sessions} />
          </div>
        ) : null}
      </div>


      <Presence>{existingWorkModal && worktree && props.onListExistingWorktrees ? (
        <ExistingWorkModal key={`${task.id}:${existingWorkModal}`} mode={existingWorkModal} worktree={worktree}
          onListCheckouts={props.onListExistingWorktrees}
          onCancel={() => setExistingWorkModal(undefined)} fallbackReturnFocusRef={detailRootRef}
          onSubmit={async (value) => {
            if (existingWorkModal === 'instruction') await startWithSettings(task.id, value);
            else if (existingWorkModal === 'comparison') await props.onUpdateWorktreeComparison?.(task.id, value);
            else await props.onReconnectWorktree?.(task.id, value);
          }} />
      ) : null}</Presence>

      <Presence>{markDoneModal ? (
        <MarkDoneModal
          withIssues={markDoneModal === 'issues'}
          warnings={markDoneModal === 'issues' ? finishEvidence.warnings : []}
          hasPullRequest={hasPullRequest}
          requirements={
            markDoneModal === 'issues'
              ? finishRequirements.filter((requirement) => requirement.unresolved)
              : []
          }
          onCancel={() => setMarkDoneModal(undefined)}
          onConfirm={markDone}
          fallbackReturnFocusRef={detailRootRef}
        />
      ) : null}</Presence>

      <Presence>{draftPrModalOpen ? (
        <CreateDraftPrModal
          noun={prNoun}
          title={draftPrTitle}
          worktree={worktree}
          issueNumber={task.remoteSource?.kind === 'ISSUE'
            ? formatRemoteWorkNumber(task.remoteSource.provider, 'ISSUE', task.remoteSource.number)
            : undefined}
          disabled={prActionState.createOrPushDisabled}
          disabledReason={prActionState.createOrPushReason}
          {...(attributionRows ? { attribution: attributionRows } : {})}
          {...(authorshipNotes?.length ? { notes: authorshipNotes } : {})}
          onTitleChange={setDraftPrTitle}
          onCancel={() => setDraftPrModalOpen(false)}
          onSubmit={submitDraftPr}
          fallbackReturnFocusRef={detailRootRef}
        />
      ) : null}</Presence>

      <Presence>{mergeModalOpen && prStatus.prHeadSha && props.onReadPullRequestMergeOptions && props.onMergePullRequest ? (
        <MergePullRequestModal
          platform={remoteProviderName(provider)}
          noun={remoteWorkNoun(provider, 'PULL_REQUEST')}
          headSha={prStatus.prHeadSha}
          {...(prStatus.prUrl ? { url: prStatus.prUrl } : {})}
          ownBranch={task.remoteSource?.kind !== 'PULL_REQUEST' && worktree?.ownership !== 'EXTERNAL'}
          loadOptions={() => props.onReadPullRequestMergeOptions!(task.id)}
          onSubmit={async (method, deleteBranch) => {
            await props.onMergePullRequest!(task.id, method, prStatus.prHeadSha!, deleteBranch);
            setMergeModalOpen(false);
          }}
          onCancel={() => setMergeModalOpen(false)}
          fallbackReturnFocusRef={detailRootRef}
        />
      ) : null}</Presence>

      <Presence>{deletionDialog}</Presence>
      <Presence>{props.modal}</Presence>

      <Presence>{replyModalOpen && props.onReplyToPullRequest ? (
        <ReplyToReviewersModal
          platform={remoteProviderName(provider)}
          agent={runtimeName}
          drafts={replyDrafts}
          // An app reviews on its own: GitHub takes no review request for one.
          reviewers={provider === 'GITHUB'
            ? (pullRequestFeedback?.reviewers ?? []).filter((reviewer) => reviewer.state === 'CHANGES_REQUESTED' && !reviewer.bot).map((reviewer) => reviewer.name)
            : []}
          onSubmit={async (replies, reviewers) => {
            const result = await props.onReplyToPullRequest!(task.id, replies, reviewers);
            // A reply that landed answered its discussion, so what the person typed under it in Review is not
            // posted a second time. One the platform refused keeps it, as the dialog keeps that reply.
            const refused = new Set(result.failed.filter((failure) => !failure.replied).map((failure) => failure.discussionId));
            for (const reply of replies) {
              if (!refused.has(reply.discussionId)) replyTexts.current.delete(reply.discussionId);
            }
            return result;
          }}
          onCancel={() => setReplyModalOpen(false)}
          fallbackReturnFocusRef={detailRootRef}
        />
      ) : null}</Presence>

      {/* Docking or floating as the window changes moves the panel at once; closing it, it leaves. */}
      <Presence key={String(sidePanelLayout.docked)}>{sidePanel && !sidePanelLayout.docked ? <FloatingSidePanel>{sidePanel.element}</FloatingSidePanel> : null}</Presence>
      <ReadOnOpen taskId={task.id} due={readsOnOpen} lastRead={pullRequest?.observedAt} onRead={readPullRequest} />
    </main>,
    <Presence key={String(sidePanelLayout.docked)}>{sidePanel && sidePanelLayout.docked ? (
      <DockedSidePanel width={sidePanelLayout.width} maxWidth={sidePanelLayout.maxWidth} onWidthChange={sidePanelLayout.setWidth} label={sidePanel.label}>{sidePanel.element}</DockedSidePanel>
    ) : null}</Presence>
  );
}

export function TaskWorkPanels({ children }: { children: ReactNode }) {
  return (
    <section className="tm-workpanels" aria-labelledby="task-work-panels-title">
      <h2 id="task-work-panels-title" className="tm-visually-hidden">
        Current work
      </h2>
      {children}
    </section>
  );
}

/**
 * The one place a task answers "what should I do next?": a factual title, the
 * Git and GitHub facts that bear on finishing, then the actions. In the Now
 * panel its primary leads the page; as a section beside PR Status its actions
 * stay quiet; above the tabs it carries task-level transitions to other tabs.
 */
export function NextActionPanel({
  model,
  title = model.title,
  requirements,
  showReviewFact = false,
  extraFacts = [],
  onAction,
  actionState,
  placement = 'slot',
  extraActions = [],
  statesFacts = false
}: {
  model: NextActionModel;
  /** The step's title; the Overview passes the board card's word for the task. */
  title?: string;
  requirements: FinishRequirement[];
  /** State the review requirement too, when no review section on the page does. */
  showReviewFact?: boolean;
  /** Facts owned elsewhere that bear on these actions, such as a failed push. */
  extraFacts?: readonly SlotFact[];
  onAction(id: NextActionId): void;
  actionState(id: NextActionId): { disabled?: boolean; title?: string; state?: ActionState };
  placement?: 'task' | 'slot' | 'section';
  /** Steps owned elsewhere that belong beside these, such as starting imported work. */
  extraActions?: SlotAction[];
  /** As a section holding the step the Now panel would, below a Runner task's requests, it states its facts too. */
  statesFacts?: boolean;
}) {
  const toAction = (choice: NonNullable<NextActionModel['primary']>): SlotAction => {
    const state = actionState(choice.id);
    return {
      label: choice.label,
      disabled: state.disabled,
      reason: state.disabled ? state.title : undefined,
      ...(state.state ? { state: state.state } : {}),
      onClick: () => onAction(choice.id)
    };
  };
  // The agent review states its own verdict in its section; these facts are
  // what Git and GitHub say. None repeats the title, and as a section beside
  // PR Status, which already states Git and GitHub, there are none.
  // Run agent review, when it leads, already says there is no review. One line of facts at most:
  // an unresolved one first.
  const statesReview = showReviewFact && model.primary?.id !== 'run-review';
  const facts = placement === 'section' && !statesFacts ? [] : [
    ...requirements
      .filter((requirement) => statesReview || requirement.label !== 'Review')
      .map((requirement) => ({
        text: requirement.fact,
        tone: requirement.unresolved ? requirement.tone : undefined
      })),
    ...extraFacts
  ].filter((fact) => fact.text !== title).sort((a, b) => Number(Boolean(b.tone)) - Number(Boolean(a.tone))).slice(0, 1);
  const factList = placement !== 'task' && facts.length > 0 ? <SlotFacts facts={facts} label="Finish requirements" /> : null;
  const body = (
    <>
      {/* As a section the label already names it; the title would restate the Now panel. */}
      {placement === 'slot' ? (
        <div className="tm-slot__head">
          <h3 className="tm-slot__headline" tabIndex={-1}>{title}</h3>
          {factList}
        </div>
      ) : placement === 'task' ? (
        <p className="tm-nextaction__title">{title}</p>
      ) : factList}
      {/* Ways forward first; marking done despite open evidence is the override, under More. */}
      <SlotActions
        primary={model.primary ? toAction(model.primary) : undefined}
        secondary={[
          ...model.secondaries.filter((choice) => !isMarkDone(choice.id)).map(toAction),
          ...extraActions,
          ...model.secondaries.filter((choice) => choice.id === 'mark-done').map(toAction)
        ]}
        overrides={model.secondaries.filter((choice) => choice.id === 'mark-done-anyway').map(toAction)}
        quiet={placement === 'section'}
      />
    </>
  );
  if (placement === 'section') {
    return <OverviewSection title="Finishing" className="tm-nextaction">{body}</OverviewSection>;
  }
  return (
    <section className={`tm-nextaction tm-nextaction--${placement}`} aria-label="Next action">
      {body}
    </section>
  );
}

function isMarkDone(id: NextActionId): boolean {
  return id === 'mark-done' || id === 'mark-done-anyway';
}

function TaskHealthFindings({ findings }: { findings: Finding[] }) {
  if (findings.length === 0) {
    return null;
  }

  const sorted = [...findings].sort(
    (a, b) => healthFindingRank(a.severity) - healthFindingRank(b.severity)
  );

  return (
    <section className="card tm-healthfindings">
      <div className="card__header">
        <div>
          <h3>Task health</h3>
          <p className="tm-panel__lead">
            Current projection and runtime findings.
          </p>
        </div>
        <span className="tm-healthfindings__count">{findings.length}</span>
      </div>
      <div className="tm-reviewfindings__list tm-healthfindings__list">
        {sorted.map((finding, index) => {
          const tone = healthFindingTone(finding.severity);
          const view = describeHealthFinding(finding);
          return (
            <FindingRow
              key={finding.id}
              tone={tone}
              severityLabel={humanizeEnum(finding.severity)}
              title={view.title}
              reference={view.meta}
              open={index === 0}
              detail={<p>{view.detail}</p>}
            />
          );
        })}
      </div>
    </section>
  );
}

function healthFindingRank(severity: Finding['severity']): number {
  switch (severity) {
    case 'ERROR':
    case 'BLOCKED':
      return 0;
    case 'WARNING':
      return 1;
    case 'INFO':
      return 2;
    case 'HEALTHY':
      return 3;
  }
}

function healthFindingTone(severity: Finding['severity']): Tone {
  switch (severity) {
    case 'ERROR':
    case 'BLOCKED':
      return 'error';
    case 'WARNING':
      return 'action';
    case 'INFO':
      return 'info';
    case 'HEALTHY':
      return 'neutral';
  }
}

/**
 * Before a choice, a runner task's picker shows its catalog's default model and its effort, which
 * a start that names none runs on; this computer's shows the task's own settings.
 */
function runnerDefaultShown(settings: AgentExecutionSettings, runnerModels: AgentModel[] | undefined): AgentExecutionSettings {
  const fallback = runnerModels?.find((model) => model.isDefault);
  if (!fallback || settings.model) return settings;
  return {
    ...settings, model: fallback.model,
    ...(fallback.modelProvider ? { modelProvider: fallback.modelProvider } : {}),
    ...(fallback.defaultReasoningEffort ? { reasoningEffort: fallback.defaultReasoningEffort } : {})
  };
}

/** Start implementation prepares the task's worktree first: none is prepared yet, and the task may start. */
/**
 * Reads the task's pull request once as its page opens (`onRead`), when `due` and its last reading is
 * old enough (`pullRequestReadDueOnOpen`). Asked after the page settles: one closed or moved to another
 * task before then asks nothing. A read already asked runs to its end; the page leaves its result.
 */
function ReadOnOpen({ taskId, due, lastRead, onRead }: { taskId: string; due: boolean; lastRead: string | undefined; onRead(): void }) {
  const readIfDue = useEffectEvent(() => {
    if (due && pullRequestReadDueOnOpen(lastRead, Date.now())) onRead();
  });
  useEffect(() => {
    const timer = window.setTimeout(readIfDue, 0);
    return () => window.clearTimeout(timer);
  }, [taskId]);
  return null;
}

function startPreparesWorktree(task: Task, worktree: WorktreeRecord | undefined): boolean {
  return (!worktree || worktree.status === 'REMOVED') && worktree?.ownership !== 'EXTERNAL' && canStartRun(task);
}

function getPrimaryAction(input: {
  task: Task;
  worktree?: WorktreeRecord;
  worktreePreparationPending?: boolean;
  /** Prepares the checkout first, or again: a missing one restored; with `ask: false`, on the default base at once. */
  onPrepareWorktree?(taskId: string, options?: { ask?: boolean }): Promise<boolean>;
  /** Why the host takes no step now: a runner that is offline. */
  held?: string;
  onStart(taskId: string, request?: string): Promise<void>;
}): { label: string; startsTurn: boolean; disabled?: boolean; held?: string; onClick(request?: string): Promise<void> } | undefined {
  if (['IN_REVIEW', 'DONE', 'CANCELED', 'ARCHIVED'].includes(input.task.workflowPhase)) {
    return undefined;
  }

  const held = input.held ? { held: input.held } : {};
  const start = { label: 'Start implementation', startsTurn: true, ...held };
  const { onPrepareWorktree } = input;
  if (!onPrepareWorktree) {
    return canStartRun(input.task) ? { ...start, onClick: (request) => input.onStart(input.task.id, request) } : undefined;
  }

  if (input.worktree?.status === 'MISSING' || input.worktree?.status === 'ERROR') {
    if (input.worktree.ownership === 'EXTERNAL') return undefined;
    return {
      label: input.worktreePreparationPending ? 'Inspecting base…' : input.worktree.status === 'MISSING' ? 'Restore worktree' : 'Retry worktree setup',
      startsTurn: false,
      disabled: input.worktreePreparationPending,
      ...held,
      onClick: async () => { await onPrepareWorktree(input.task.id); }
    };
  }

  // One press prepares the worktree on the default base and starts the first turn; the task menu
  // chooses another base first (Choose base…).
  if (startPreparesWorktree(input.task, input.worktree)) {
    return {
      ...start,
      onClick: async (request) => {
        if (await onPrepareWorktree(input.task.id, { ask: false })) await input.onStart(input.task.id, request);
      }
    };
  }

  if (input.worktree?.status === 'PRESENT' && canStartRun(input.task)) {
    return { ...start, onClick: (request) => input.onStart(input.task.id, request) };
  }

  return undefined;
}

/**
 * The task's Preview tab: its panel, with the proposal its Preview conversation left, read from the
 * task's host only while the tab shows. Nothing else on the page uses it.
 */
function TaskPreviewPanel({ proposalSource, ...props }: Omit<ComponentProps<typeof ApplicationPreviewPanel>, 'proposals'> & {
  proposalSource?: PreviewProposalSource;
}) {
  const proposals = usePreviewProposalActions(proposalSource, props.taskId);
  return <ApplicationPreviewPanel {...props} {...(proposals ? { proposals } : {})} />;
}
