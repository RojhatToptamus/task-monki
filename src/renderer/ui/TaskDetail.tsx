import type { ConnectionSummary } from '../../shared/connections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import { connectionRuntimeState, namedConnection, type ActiveConnections } from '../model/connections';
import { useOpenConnections, useOpenModels } from './useConnections';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { Link } from '../parts/Link';
import { State } from '../parts/State';
import { inkOf } from './ink';
import { OpenRow } from './OpenRow';
import { Button } from '../parts/Button';
import {
  EMPTY_REVIEW_DRAFT,
  formatRemoteWorkNumber,
  normalizePullRequestTitle,
  parsePullRequestFeedback,
  parseRemoteWorkSnapshot,
  pullRequestRefreshHold,
  remoteProviderName,
  worktreeBaseChangeBlocker,
  remoteWorkNoun,
  REVIEW_REQUEST_ITEM_LIMIT,
  type DecideReviewFindingRequest,
  type DecideReviewRequestItemRequest,
  type ReviewRequestRecord,
  type ReviewResponseAnswer,
  type TaskReviewDraft
} from '../../shared/contracts';
import { canRemoveWorktree } from '../../shared/finishedWork';
import { asksForCommit, type CommitChoice, type PendingCommit } from '../../shared/pendingCommit';
import { commitSummary, proposedCommit, type CommitBefore } from '../model/pendingCommit';
import type { RevertChangeRequest, RevertedChange, UndoRevertRequest } from '../../shared/revert';
import { reviewTurn } from '../../shared/pullRequestFeedback';
import { effectiveReviewFindings, effectiveReviewGateStatus, reviewAcceptsDecisions } from '../../shared/agentReviewFindings';
import type {
  ArtifactDescriptor,
  BranchPublicationRecord,
  CiRollupRecord,
  ClientTextExcerpt,
  CreatePullRequestRequest,
  DomainEvent,
  ExistingWorktree,
  Finding,
  GitHubRepositoryRecord,
  GitSnapshotRecord,
  AgentItemRecord,
  AgentPlanRevisionRecord,
  AgentSessionRecord,
  AgentSettingsObservationRecord,
  AgentSubagentObservationRecord,
  AgentUsageSnapshotRecord,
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
import {
  canCreateDeliveryCommit,
  canStartRun
} from '../model/selectors';
import { describeHealthFinding } from '../model/debugDiagnostics';
import { branchSteps } from './chat/branchStep';
import { ChatView } from './chat/ChatView';
import type { ChatHost } from './chat/chatHost';
import type { TaskDetailSnapshot } from '../../shared/contracts';
import { SideChat } from './chat/SideChat';
import { TaskStart } from './chat/TaskStart';
import { useChatStep } from './chat/useChatStep';
import { PointedContext } from './TaskRequests';
import { withPointedElement } from '../../shared/pointedInstruction';
import { ActionError } from '../parts/Notice';
import { Canceled, useAction, type ActionState } from '../parts/useAction';
import { isConnectionLost } from '../api/hostTransports';
import { pushFailure } from '../../shared/pushProblem';
import { ReviewWorkspace } from './ReviewWorkspace';
import { appendToDraft, discussionSubjectName, quotedAnswer, type AskSubjectNames } from '../model/sideQuestions';
import { persistPreviewAgentOpen, previewAgentOpen as storedPreviewAgentOpen } from '../model/workspaceLayout';
import { setsUpPreview } from '../../shared/botLead';
import { isTurnUnderWay, type AskSubject, type ChatMessage } from '../../shared/chat';
import { taskGoal } from '../../shared/promptTemplates';
import { CoveringPane, DockedPane, FloatingPane, useTaskSidePanelLayout, useWorkLayout, PaneSlot } from '../parts/Pane';
import { AskSlot } from '../parts/Composer';
import { IconButton } from '../parts/IconButton';
import { Text } from '../parts/Text';
import { Presence } from '../parts/presence';
import { OverviewSkeleton, TaskPageSkeleton } from './TaskPageSkeleton';
import { Page, TitleRow } from '../parts/Page';
import { Thread } from '../parts/Thread';
import { isWorkShortcut, TaskPlace, TaskStages, opensOn, TaskWork, WorkDoor, type DetailTab, type WorkView } from './TaskHead';
import { InteractionAuditPanel } from './InteractionAuditPanel';
import { ProviderActivityPanel } from './ProviderActivityPanel';
import { ProviderOverviewPanel } from './ProviderOverviewPanel';
import { SubagentHierarchyPanel } from './SubagentHierarchyPanel';
import { TaskActionsMenu } from './TaskActionsMenu';
import { phaseLifecycle } from '../model/taskLifecycle';
import { buildReviewRequestInstruction, buildReviewRequestRecord, planReviewRequest, requestRepeatsTitle, reviewRequestInput, type ReviewRequestInput } from '../model/reviewFollowUp';
import { reviewChangesSince as reviewChangesSinceFor } from '../model/reviewScope';
import { buildDiscussionViews, buildReplyDrafts, changedPaths, repliedDiscussions, sentDiscussions, unaddressedDiscussions, type DiscussionView } from '../model/pullRequestFeedback';
import { buildPullRequestRecord, rerunnableCheck, restingFact, type PullRequestRecordCheckRow } from '../model/pullRequestRecord';
import { baseMovedLine, comingTime, personName } from '../model/formatting';
import { failureWords, readingFailure, turnFailure } from '../../shared/turnFailure';
import { AskedComments, FailingChecks, PullRequestRecord } from './PullRequestRecord';
import { PrStatusCard } from './PrStatusCard';
import { MergePullRequestModal, ReplyToReviewersModal } from './PullRequestDialogs';
import { currentReviewRound, findingsWithAgent, reviewRequestRounds } from '../model/reviewRounds';
import type { ReviewFindingView } from '../model/reviewWorkspace';
import {
  findReviewSourceRun,
  isActiveNonReviewRun,
  selectNextAction,
  type NextActionId,
  type NextActionModel
} from '../model/nextAction';
import { selectOverviewDecisionOwner, selectPullRequestPlacement } from '../model/overviewDecision';
import { describeTaskAttention, missingCheckout } from '../model/taskAttention';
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
import { selectProgressRun, selectResultRun } from '../model/runProgress';
import { buildReviewActivityViewModel, REVIEW_START_PENDING_TIMEOUT_MS } from '../model/reviewActivity';
import { accessWords, agentName, chosenSettings, modelWords } from '../model/chat/chatAgents';
import {
  ReviewPanel,
  type ReviewActionPauseReason
} from './ReviewPanel';
import { TaskActivityPanel, formatTaskActivityTimestamp } from './TaskActivityPanel';
import {
  InteractionDecision,
  interactionHeadline,
  NowTitle,
  OverviewRequest,
  StepCard,
  StepFacts,
  stepsOf,
  type SlotAction,
  type SlotFact
} from './TaskOverview';
import { CompletedChangeSummaryPanel } from './CompletedChangeSummaryCard';
import { conversationAnswer, conversationOwnership, conversationPreview, isActiveRunStatus, plainProse, sessionTurn } from '../model/agentSession';
import { selectCompletedRunChangeSnapshot } from '../model/completedChangeSummary';
import { ApplicationPreviewOverview, ApplicationPreviewPanel } from './preview/ApplicationPreviewPanel';
import { usePreviewProposalActions, type PreviewProposalSource } from './usePreviewProposal';
import {
  canMoveUnfinishedWorkToReview,
  shouldShowMoveToReviewHeaderAction,
  canReviewExistingWork
} from '../model/taskReviewActions';
import { isReviewPhase } from '../model/taskPhase';
import {
  CreateDraftPrModal,
  ExistingWorkModal,
  MarkDoneModal
} from './TaskDetailModals';
import { CommitDialog } from './CommitDialog';
import { failureNotice } from './failure';
import { useNotify } from './NotifyContext';
import { forgetPullRequestDraft, keepPullRequestDraft, keptPullRequestDraft, type PullRequestDraft } from './pullRequestDrafts';
import { useArtifactReading } from './useArtifactReading';
import { useTaskName } from './useTaskName';
import { useWalkthrough } from './useWalkthrough';
import { useReviewChanges } from './useReviewChanges';
import { useBefore } from './useBefore';
import { remoteSourceView } from '../model/remoteWork';
import { deliveryNoun, deliveryProvider } from '../model/deliveryWords';
import { gitHostRepositoryOf } from '../model/repositories';
import { pushYourself } from '../model/pushYourself';
import { useGitHostLinks } from './gitHostLinks';
import { buildMergeConflictPromptTemplate, startsFromExistingWork } from '../../shared/promptTemplates';
import { worktreeSetupHold } from '../../shared/repositorySetup';
import { runnerAttributionRows, runnerAuthorshipNotes, runnerDeliveryState } from '../model/teamDelivery';
import { runnerAwayWork, runnerAwayWords, runnerPresence, runnerStateWords, teamDetailStatus, teamLifecycle, teamPhaseStatus } from '../model/team';
import { teamCardStatus } from '../model/taskList';
import { archiveHeld } from '../model/teamDriving';
import { runsPreview } from '../model/applicationPreviewPanel';
import { previewButtons } from '../model/teamPreview';
import { requestAction, requestDelivery, requestOnItsWay, requestsOwed, requestToTake, teamRequestNote } from '../model/teamRequests';
import { Menu, type MenuItem } from '../parts/Menu';
import { checksStepWords, commentsStepWords, reviewStepWords } from '../model/nextStepWords';
import { ConfirmDialog } from '../parts/Dialog';
import { RequestSlot, RunnerDriveBar } from './RunnerTaskParts';
import { RequestComposer, TaskRequests } from './TaskRequests';
import type { TeamTaskState } from './team/useTeamTask';
import type { TeamRequest } from '../api/hubClient';
import { serves } from '../api/hostClient';
import { useHost } from './hostContext';
import type { EarlierTurns } from './useHostTask';
import type { DeliveryRequesters } from '../../shared/deliveryAttribution';
import type { DeliveryAuthorship } from '../../shared/taskCommits';
import { failureMessage } from '../model/failureMessage';
import { Notice } from '../parts/Notice';
import { Section } from '../parts/Section';
import { Code } from '../parts/Code';
import { Group } from '../parts/Group';
import { Line } from '../parts/Line';
import { List } from '../parts/List';
import { Stack } from '../parts/Stack';
import { Steps } from '../parts/steps';
import { Empty } from '../parts/Empty';
import { Facts } from '../parts/Facts';
import { pieces } from '../parts/piece';

/**
 * The steps of the person who drives the task: on this computer, its person; through a runner, its
 * driver. Without them the page is read, not driven: a teammate's view of a runner task.
 */
export interface TaskDriveActions {
  onCancel(runId: string): Promise<void>;
  onReview(runId?: string): Promise<void>;
  onDecideReviewFinding?(input: DecideReviewFindingRequest): Promise<void>;
  onDecideReviewRequestItem?(input: DecideReviewRequestItemRequest): Promise<void>;
  onTransition(taskId: string, toPhase: WorkflowPhase): Promise<void>;
  /** Reopen undoes Archive: the host returns the task to the phase it was archived from. */
  onReopen(taskId: string): Promise<void>;
  /** Creates the pull request under its title, or, without one, pushes the branch's update to it. */
  /** Creates the draft with `input`, or, without it, pushes the update to the open one. */
  onCreatePullRequest(taskId: string, input?: Omit<CreatePullRequestRequest, 'taskId'>): Promise<void>;
  /** Reads the pull request again: on this computer from GitHub, for a runner task through its runner. */
  /** `byPage`: the page reads by itself, so nobody is asked for anything. */
  onRefreshGitHub(taskId: string, byPage?: boolean): Promise<void>;
}

export interface TaskDetailProps {
  /** The bot that leads the task. */
  handledBy?: string;
  /** That bot handed in the change. */
  handedIn?: boolean;
  /** Gives the task to a bot, or takes it back. */
  botSteps?: MenuItem[];
  /** The task that has to be done before this one begins. */
  waitsAfter?: string;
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
  earlier?: EarlierTurns;
  /** The task as its host holds it, and its chats; absent where the person reads no code. */
  detail?: TaskDetailSnapshot;
  chat?: ChatHost;
  /** A runner task's: the person's share setting, where the runner takes it. */
  sharing?: { shared: boolean; held?: string; onChange(shared: boolean): Promise<void> };
  /** A runner task's: the turns the person reads as one row each, another person's unshared ones. */
  summaryRunIds?: readonly string[];
  /** For the driver of a runner task: who asked for the work the delivery holds, and the branch's commits not by the runner. */
  deliveryRequesters?: DeliveryRequesters;
  deliveryAuthorship?: DeliveryAuthorship;
  /** The messages of the task's own chat. */
  messages: ChatMessage[];
  /** The person's unsent review, saved with the task as it changes. */
  reviewDraft: TaskReviewDraft;
  reviewDraftError?: string;
  onReviewDraftChange(draft: TaskReviewDraft): void;
  headingRef?: RefObject<HTMLHeadingElement | null>;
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
  /** The agents have not answered yet: a step that starts a turn waits at its place, with no reason to state. */
  agentsReading?: boolean;
  /** Where the Preview conversation's proposal is checked, saved or discarded; read while the Preview shows. */
  previewProposals?: PreviewProposalSource;
  onPrepareWorktree?(taskId: string, options?: { ask?: boolean }): Promise<boolean>;
  /** After a new worktree's setup failed, its driver runs it again or starts without it. */
  onRunWorktreeSetup?(taskId: string, intent: 'RUN' | 'SKIP'): Promise<void>;
  /** Restores a missing managed worktree at its recorded commit without a confirmation dialog; the Preview block carries the consent. */
  onRestoreWorktree?(taskId: string): Promise<void>;
  /** Removes a finished task's folder; absent where it is not this person's to remove. */
  onRemoveWorktree?(taskId: string): void;
  worktreePreparationPending?: boolean;
  onListExistingWorktrees?(repositoryId: string): Promise<ExistingWorktree[]>;
  onReconnectWorktree?(taskId: string, worktreePath: string): Promise<void>;
  onUpdateWorktreeComparison?(taskId: string, baseRef: string): Promise<void>;
  onRefreshEvidence?(taskId: string): Promise<void>;
  /** Puts a file or one change of it back in the task's own worktree, and undoes that: This computer's alone. */
  onRevertChange?(input: RevertChangeRequest): Promise<RevertedChange>;
  onUndoRevert?(input: UndoRevertRequest): Promise<void>;
  onUpdateAgentNativeSession?(input: UpdateAgentNativeSessionRequest): Promise<void>;
  /** `onward`: it is on the way to another step, which says what came of it. */
  onCreateDeliveryCommit?(taskId: string, commit?: CommitChoice, onward?: boolean): Promise<void>;
  /** What a commit would hold now, for the person to see first; absent where the host commits without showing it. */
  onReadPendingCommit?(taskId: string): Promise<PendingCommit | null>;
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
  /** What the new pull request's description begins with; absent where the host writes it itself. */
  onReadPullRequestDescription?(taskId: string): Promise<string>;
  /** Merges what the worktree lacks into its branch; the files a conflict stops on come back. */
  onMergePullRequestUpdate?(taskId: string, from: 'PULL_REQUEST' | 'BASE', committed?: true): Promise<PullRequestUpdate>;
  onReadArtifact?(artifactId: string): Promise<string>;
  /** This computer's Archive and Delete; a shared task's are by the person's rights (`team`). */
  onArchive?(taskId: string): void;
  onRequestDelete?(taskId: string): void;
  /** Gives the task another name; absent where it is not this person's to name. */
  onRename?(taskId: string, title: string): Promise<unknown>;
  /** What stands beside the chat now. */
  onTab?(tab: DetailTab): void;
  /** Shows another task, such as one that this one conflicts with. */
  onOpenTask?(taskId: string): void;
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
type DeliveryKey = 'draft' | 'sync' | 'push' | 'pull' | 'base' | 'fix' | 'rerun' | 'ready' | 'commit';

export type { DetailTab };

/** Under this width the Review has its list of files in a menu. */
const REVIEW_LIST_ROOM = 960;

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
  const remoteSource = task ? remoteSourceView(task, props.repository) : undefined;
  const sourceNumber = task?.remoteSource?.number;
  const host = useHost();
  const notify = useNotify();
  const { facts } = host;
  // The task's checkout and its host's own set-up are the owner's operations: This computer serves
  // them, opening and reconnecting a checkout on the person's own machine; a runner keeps them to itself.
  const checkout = serves(facts, 'inspectOpenTarget');
  // Its records, and Debug's provider messages, are the person's to read: anyone but a teammate who reads no code.
  const readable = !props.safe;
  // A runner reads out its review records through the hub, a pull request's feedback
  // among them; a source's snapshot is read where the checkout is.
  const { value: remoteSnapshot, reading: remoteReading } = useArtifactReading(task?.id, task?.remoteSource?.snapshotArtifactId, checkout ? props.onReadArtifact : undefined,
    (text) => sourceNumber === undefined ? undefined : parseRemoteWorkSnapshot(text, sourceNumber));
  // What people said on the pull request, with what the person already sent the agent and its answers.
  const feedbackNumber = reviewRollup?.pullRequestNumber;
  const { value: feedback, reading: feedbackReading } = useArtifactReading(reviewRollup?.taskId, feedbackNumber === undefined ? undefined : reviewRollup?.feedback?.artifactId,
    props.onReadArtifact, (text) => feedbackNumber === undefined ? undefined : parsePullRequestFeedback(text, feedbackNumber));
  // While the next pull request's reading loads, the last one stays only for the same pull request.
  const pullRequestFeedback = feedback?.number === feedbackNumber ? feedback : undefined;
  // A finished turn's answers do not change, so live items of a running turn do not re-read them.
  const roundAnswers = useRef(new Map<string, { fingerprint: string; answers: ReviewResponseAnswer[] }>());
  const requestRounds = useMemo(
    () => reviewRequestRounds(props.messages, props.runs, props.items, roundAnswers.current),
    [props.messages, props.runs, props.items]
  );
  const pullRequestOpen = pullRequest?.status === 'OPEN_DRAFT' || pullRequest?.status === 'OPEN_READY';
  const discussionViews = useMemo(
    () => buildDiscussionViews(pullRequestFeedback, sentDiscussions(requestRounds), pullRequestOpen),
    [pullRequestFeedback, requestRounds, pullRequestOpen]
  );
  const work = useWorkLayout();
  const [tab, setTab] = useState<DetailTab>(props.initialTab ?? opensOn(props.task, work));
  const { onTab } = props;
  useEffect(() => { onTab?.(tab); }, [onTab, tab]);
  const detailRootRef = useRef<HTMLElement>(null);
  // The view that the door brings back, and whether the person gave it the whole of the page.
  const lastView = useRef<WorkView>('overview');
  if (tab !== 'agent') lastView.current = tab;
  const [whole, setWhole] = useState(false);
  const [asksSlot, setAsksSlot] = useState<HTMLDivElement | null>(null);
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
  const runnerPlace = team ? <TaskPlace icon="runner" label="Runner" name={facts.name} states={runnerWords.map((text) => ({ text }))} /> : null;
  // A shared task's own step under way (archiving, deleting, keeping), and why the last was not done.
  const teamStepAction = useAction<'archive' | 'reopen' | 'delete' | 'keep' | 'share'>();
  const teamStep = teamStepAction.running;
  const [confirmDeletion, setConfirmDeletion] = useState(false);
  // A confirmation stands only while what it asks about does: rights or the task can go
  // while it is open, and then so does it, with the page's modal state.
  const deletingTask = confirmDeletion && Boolean(team?.admin);
  if (confirmDeletion && !deletingTask) setConfirmDeletion(false);
  const [agentAttentionRequest, setAgentAttentionRequest] = useState(0);
  // Changes when a step elsewhere on the page wants the chat's field.
  const [chatFocus, setChatFocus] = useState(0);
  const openConnections = useOpenConnections();
  const openModels = useOpenModels();
  const [existingWorkModal, setExistingWorkModal] = useState<'instruction' | 'comparison' | 'reconnect'>();
  // Set by the Overview's Request changes and by Add to request in Ask; the Review opens its sheet once.
  const [requestSheetPending, setRequestSheetPending] = useState(false);
  // Set by a comment the Overview lists; the Review shows that discussion once.
  const [revealDiscussionId, setRevealDiscussionId] = useState<string>();
  // Replies typed and not posted, by discussion: kept while the task is open, without a render per keystroke.
  const replyTexts = useRef(new Map<string, string>());
  // A Review file shown full screen takes the whole page.
  const [reviewFullScreen, setReviewFullScreen] = useState(false);
  // The side chat that stands open beside the page, by its id, and what the next question there is about.
  const [sideChatId, setSideChatId] = useState<string>();
  const [askSubject, setAskSubject] = useState<AskSubject>();
  const [sideFocusToken, setSideFocusToken] = useState(0);
  const sideToggleRef = useRef<HTMLButtonElement>(null);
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
  // A review file shown alone, and Debug, need the room.
  const wide = whole || (tab === 'review' && reviewFullScreen);
  /** The work lies over the chat, or stands beside it. */
  const covers = tab !== 'agent' && (wide || !work.docked);
  const beside = tab !== 'agent' && !covers;
  /** The person has the chat before them, with what asks at its field. */
  const chatSeen = tab === 'agent' || (beside && !sideChatId && !(tab === 'preview' && previewAgentOpen));
  /** The chat comes to where it is seen: the work leaves it, or stands beside it. */
  const showChat = () => {
    if (!work.docked) setTab('agent');
    setWhole(false);
    if (tab !== 'agent') { setSideChatId(undefined); setPreviewAgentOpen(false); }
  };
  // Something pointed at in the preview goes with the next request, or the driver's next message:
  // where that is written comes forward.
  const [requestsAsked, setRequestsAsked] = useState(team?.requestsAsked ?? 0);
  if (team && team.requestsAsked !== requestsAsked) {
    setRequestsAsked(team.requestsAsked);
    if (drives) showChat(); else setTab('requests');
  }
  // One step at one place shows the work and puts it away, so the focus goes over to its other half.
  const door = useRef<HTMLButtonElement>(null);
  const shut = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  const toggleWork = () => {
    pressed.current = true;
    setTab(tab === 'agent' ? lastView.current : 'agent');
    setWhole(false);
  };
  useLayoutEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    (tab === 'agent' ? door : shut).current?.focus({ preventScroll: true });
  }, [tab]);
  const onWorkKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !isWorkShortcut(event)) return;
    event.preventDefault();
    toggleWork();
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onWorkKey(event);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  // The window got too narrow for both: what the person was in stays.
  const wasDocked = useRef(work.docked);
  useLayoutEffect(() => {
    if (wasDocked.current && !work.docked && detailRootRef.current?.contains(document.activeElement)) setTab('agent');
    wasDocked.current = work.docked;
  }, [work.docked]);
  // The page keeps at least 560px beside a docked panel; below that the panel floats over it.
  const sidePanelLayout = useTaskSidePanelLayout(560);
  const [markDoneModal, setMarkDoneModal] = useState<'clean' | 'issues'>();
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [replyModalOpen, setReplyModalOpen] = useState(false);
  // The end of each failing check's log, read once per head when it is first asked for.
  const [checkLogs, setCheckLogs] = useState<{ attempt: string; status: 'loading' | 'ready' | 'error'; logs: PullRequestCheckLog[] }>();
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  // The task that it is of stands with it: its text can arrive once another task is open.
  const [draftPrOf, setDraftPrOf] = useState<{ taskId: string; draft: PullRequestDraft; pending?: PendingCommit | null }>();
  const draftPr = draftPrOf && draftPrOf.taskId === task?.id ? draftPrOf.draft : undefined;
  // A commit that the person looks at, and the step it is on the way to.
  const [commitOf, setCommitOf] = useState<{ taskId: string; before: CommitBefore; pending: PendingCommit }>();
  const commitShown = commitOf && commitOf.taskId === task?.id ? commitOf : undefined;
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
  // The page's own read, as the task opens: its failure stands on the reading's line, never as a notice the person did not ask for.
  const [readByPage, setReadByPage] = useState(false);
  const readHoldsTask = task?.remoteSource?.kind === 'PULL_REQUEST' || worktree?.ownership === 'EXTERNAL';
  const reviewActionBusy = Boolean(review.running);
  const chatStep = useChatStep();
  const deliveryActionBusy = Boolean(delivery.running) || (readHoldsTask && Boolean(prRead.running));
  const [reviewStartPending, setReviewStartPending] = useState(false);
  // Taking the wheel makes the page the driver's: the focus goes to its lead step, as the step the
  // person pressed is gone, once the driver's page is on screen (its detail may be read again
  // first). Losing the race leaves the focus where it was; so does a focus the person moved.
  const droveBefore = useRef(drives);
  /** The title of the step card, which takes the focus where nothing in the card does. */
  const nowTitle = useRef<HTMLHeadingElement>(null);
  const leadFocusPending = useRef(false);
  useLayoutEffect(() => {
    if (drives && !droveBefore.current) leadFocusPending.current = true;
    droveBefore.current = drives;
    if (!drives || !leadFocusPending.current) return;
    // The requests a driver decides are read again as the wheel moves: their lead step waits for them.
    if (team?.requests && !team.requests.list.driving) return;
    const active = document.activeElement;
    // The page's own title takes the focus while nothing else holds it; that is no choice of the person's.
    if (active && active !== document.body && active !== props.headingRef?.current) {
      leadFocusPending.current = false;
      return;
    }
    // On the chat the driver's composer stands where the bar was; elsewhere the Now panel's
    // lead step, or its title when it has none.
    const root = detailRootRef.current;
    // Its first step in page order: a decision's panel puts declining first, so no approval is a keystroke away.
    const lead = tab === 'agent' ? root?.querySelector<HTMLElement>(`${pieces('chat-field')} textarea`)
      : nowTitle.current?.closest('section')?.querySelector<HTMLElement>(`${pieces('steps')} button:not(:disabled, [aria-haspopup])`) ?? nowTitle.current;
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
    nowTitle.current?.focus({ preventScroll: true });
  });
  const taskDetailModalOpen = Boolean(
    markDoneModal || draftPr || mergeModalOpen || replyModalOpen || previewModalOpen || existingWorkModal || deletingTask ||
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
  // The review's walkthrough with the code it describes, read while the Review or Ask can show it.
  const walkthroughView = useWalkthrough(task?.id ?? '', tab === 'review' || sideChatId ? reviewGate?.walkthrough : undefined);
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
    () => currentReviewRound(props.messages, requestRounds, { runId: reviewGate?.runId, requestItemDecisions: reviewGate?.requestItemDecisions }),
    [props.messages, requestRounds, reviewGate?.runId, reviewGate?.requestItemDecisions]
  );
  const reviewPending = reviewStartPending && !reviewIsRunning;
  // What the agent works on now waits for its answer, not to be sent again.
  const sentFindings = useMemo(() => findingsWithAgent(props.messages, props.runs, reviewGate?.runId), [props.messages, props.runs, reviewGate?.runId]);
  const reviewRoundAuthor = reviewRound
    ? props.messages.find((instruction) => instruction.id === reviewRound.messageId)?.author?.displayName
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
  const gitHostLinks = useGitHostLinks();
  const ownPush = checkout && task && desktopPrStatus
    ? pushYourself({ server: facts.server, task, repository: props.repository, worktree, gitSnapshot, check: props.deliveryCheck, links: gitHostLinks?.statuses, hasPullRequest: desktopPrStatus.hasPullRequest })
    : undefined;
  // A branch the person pushes themselves is neither pushed nor opened from here: the reason stands
  // in place of what the branch waits on, and where there is no host, only the push is left to show.
  const prStatus = desktopPrStatus && ownPush ? {
    ...desktopPrStatus,
    canCreateDraftPr: false,
    ...(ownPush.reason ? { overviewRelevant: true, leadLine: ownPush.reason, pushUpdateDisabledReason: ownPush.reason } : {}),
    ...(ownPush.noHost ? { overviewRelevant: Boolean(ownPush.command) } : {})
  } : desktopPrStatus;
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

  useEffect(() => {
    setExistingWorkModal(undefined);
    setReviewStartPending(false);
    setSideChatId(undefined);
    setAskSubject(undefined);
    setDraftPrOf(undefined);
    setCommitOf(undefined);
    setEvidenceGitSnapshotId(undefined);
  }, [task?.id]);

  useEffect(() => {
    setLoadedReviewOutput(undefined);
    setReviewOutputLoading(false);
    setReviewOutputError(undefined);
  }, [reviewRun?.id, reviewTextExcerpt?.originalByteCount]);

  // Go to request ends at the request, on its first answer: a permission's Yes stands last.
  useEffect(() => {
    if (!agentAttentionRequest) return;
    detailRootRef.current?.querySelector<HTMLElement>(`${pieces('request')} :is(button, input, textarea):not(:disabled)`)?.focus({ preventScroll: true });
  }, [agentAttentionRequest]);

  const taskName = useTaskName(task?.id ?? '', task?.title ?? '', task && props.onRename, detailRootRef);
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
  // A runner task's conversation as the person's own or another's.
  const ownership = task && team?.personId
    ? conversationOwnership({ task, runs: props.runs, events: props.events, ...(run ? { run } : {}), personId: team.personId }) : undefined;
  const taskActivityLedger = useMemo(
    () => task
      ? buildTaskActivityLedger({
        task,
        events: props.events,
        // Every chat's runs: the ledger leaves out the turns of side chats and of the preview by them.
        runs: props.detail?.runs ?? props.runs,
        provider
      })
      : undefined,
    [task, props.events, props.runs, props.detail?.runs, provider]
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
  const teamAct = (kind: 'archive' | 'reopen' | 'delete' | 'keep' | 'share', work: () => Promise<void>) => {
    void teamStepAction.run(work, kind);
  };
  const teamPreviewButtons = team ? previewButtons({ state: team.entry.preview.state, online, window: team.preview.window, points: team.preview.points }) : undefined;
  // Request a change opens the Requests with its composer focused, once it is there.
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
  const baseSteps = (): MenuItem[] => {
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
  /** The folder of a finished task: it can go while the task stays, and come back. */
  const folderSteps = (): MenuItem[] => {
    if (!task || !props.onRemoveWorktree || !worktree) return [];
    if (worktree.status === 'MISSING') {
      return [{ id: 'restore-worktree', label: 'Restore worktree', separated: true, ...(props.worktreePreparationPending ? { disabled: true } : {}),
        onSelect: () => void props.onRestoreWorktree?.(task.id) }];
    }
    if (!canRemoveWorktree(task, worktree)) return [];
    const changed = gitSnapshot && gitSnapshot.stagedCount + gitSnapshot.unstagedCount + gitSnapshot.untrackedCount + gitSnapshot.conflictedCount > 0;
    return [{ id: 'remove-worktree', label: 'Remove worktree', separated: true, ...(changed ? { disabled: true, disabledReason: 'It has uncommitted changes.' } : {}),
      onSelect: () => props.onRemoveWorktree?.(task.id) }];
  };
  /** What was left out of the commits waits for nobody, so the way to put it in after all stands here. */
  const leftOutSteps = (): MenuItem[] => {
    if (!task || !props.onReadPendingCommit || !gitSnapshot?.leftOut?.length || worktree?.status !== 'PRESENT') return [];
    const held = run && isTurnUnderWay(run.status) ? 'The agent is working.' : delivery.running ? 'Another task action is in progress.' : undefined;
    return [{
      id: 'left-out', label: 'Commit left-out files', separated: true, ...(held ? { disabled: true, disabledReason: held } : {}),
      onSelect: () => void props.onReadPendingCommit?.(task.id).then(
        (pending) => { if (pending) setCommitOf({ taskId: task.id, before: 'commit', pending }); },
        (caught: unknown) => { if (!(caught instanceof Canceled)) notify(failureNotice(caught, 'The files could not be read.').message, 'error'); }
      )
    }];
  };
  /** A shared task's steps in its menu: Archive, or Reopen once archived; Delete and Keep for an admin. */
  const teamSteps = (projection?: Task['projection']): MenuItem[] => {
    if (!team) return [];
    const archived = team.entry.workflowPhase === 'ARCHIVED';
    const held = (reason: string | undefined) => (reason ? { disabled: true, disabledReason: reason } : {});
    const archiveReason = teamStep === 'archive' ? 'The task is being archived' : archiveHeld(team.entry, projection);
    const share = props.sharing;
    // The step holds until the team's record says archived, which offers an admin's Delete… at once.
    return [
      ...(share && (drives || ownership?.ownsTurns) ? [{
        id: 'share', label: 'Share my conversation', description: 'Your turns, not side chats or drafts', separated: true, on: share.shared,
        ...held(share.held), onSelect: () => teamAct('share', () => share.onChange(!share.shared))
      }] : []),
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
   * A shared task's steps for someone who does not drive, in the Now panel and at the foot
   * of the chat: Request a change asks the driver; Take the wheel, the primary while nobody drives,
   * waits for its runner. Neither on a closed task, nor for a holder whose right was taken away.
   * Lost to someone faster, the fact says who, and nothing else moves.
   */
  const readerSteps = (() => {
    if (!team || drives) return undefined;
    const closed = ['DONE', 'CANCELED', 'ARCHIVED'].includes(team.entry.workflowPhase ?? '');
    const driver = nameOf(team.entry.driver);
    const wheel = team.wheel && !closed ? team.wheel : undefined;
    const take: SlotAction | undefined = wheel ? {
      label: 'Take the wheel', busyLabel: 'Taking…', state: { busy: wheel.busy, pending: wheel.pending },
      disabled: !online, ...(online ? {} : { reason: `Waits for ${facts.name}` }), onClick: wheel.onTake
    } : undefined;
    const ask: SlotAction | undefined = !closed && !team.driveNote && team.requests && !team.requests.list.driving
      ? { label: 'Request a change', disabled: Boolean(wheel?.busy), onClick: requestChange } : undefined;
    const lost = wheel?.lostTo ? `${personName(wheel.lostTo)} took the wheel first` : undefined;
    const said: SlotFact[] = team.driveNote ? [{ text: team.driveNote, tone: 'action' }] : [{
      text: lost ?? (driver === 'You' ? 'Driven by you' : driver ? `Driven by ${driver}` : 'No one drives')
    }];
    // The chat's bar says the same in one line: why the wheel did not move, first.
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
  /** The same steps where a teammate's composer would stand on the chat. */
  const driveBar = (steps: NonNullable<typeof readerSteps>) => (
    <RunnerDriveBar who={steps.who} steps={[
      ...(steps.primary ? [{ ...steps.primary, look: 'main' as const }] : []),
      ...steps.secondary.map((step) => ({ ...step, look: 'plain' as const }))
    ]} />
  );
  /** The task's menu: in its head and on the first line, and on a shared task's page without its detail. */
  const menu = (place: 'head' | 'strip', subject: {
    id: string; title: string; archived: boolean; repositoryId?: string; projection?: Task['projection'];
  }) => (
    <TaskActionsMenu
      taskId={subject.id}
      title={subject.title}
      archived={subject.archived}
      openTarget={!checkout || !subject.repositoryId ? undefined
        // Without its folder a task opens where one that was not prepared does.
        : worktree && worktree.status !== 'MISSING' ? { type: 'worktree', worktreeId: worktree.id, taskId: subject.id }
          : { type: 'repository', repositoryId: subject.repositoryId }}
      {...(subject.projection ? { onRename: taskName.onRename } : {})}
      onArchive={props.onArchive}
      onReopen={!team && drive ? (id) => void drive.onReopen(id) : undefined}
      onRequestDelete={props.onRequestDelete}
      onOpenDebug={readable ? () => { setTab('debug'); setWhole(true); } : undefined}
      steps={[...props.botSteps ?? [], ...baseSteps(), ...leftOutSteps(), ...folderSteps(), ...(task && props.chat ? branchSteps(task, props.runs, props.chat, chatStep) : []), ...teamSteps(subject.projection)]}
      align={place === 'head' ? 'end' : 'start'}
    />
  );
  /** What a shared task's own steps could not do, read whole on the page. */
  const teamErrors = (messages: Array<string | undefined>) => messages
    .filter((message): message is string => Boolean(message)).map((message) => (
      <Notice key={message}>{message}</Notice>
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
    // An archived task takes no new request: its driver could not pass one on.
    const writes = Boolean(list) && !drives && !archived && !stranded;
    return (
      <Thread label="Requests" foot={writes ? (
        <RequestComposer {...team.composer} {...(team.entry.driver ? { driver: nameOf(team.entry.driver) } : {})}
          focusOnShow={requestFocus} onFocused={() => setRequestFocus(false)}
          pointed={team.preview.window.pointed} onDismissPointed={team.preview.onDismissPointed} />
      ) : undefined}>
        <Stack>
          {detail.lead}
          {detail.waiting ? <Text role="note" live>{detail.waiting}</Text> : reason ? <Text role="note">{reason}</Text> : null}
          {requests && list ? <TaskRequests list={list} delivery={detail.delivery} heading={detail.heading}
            pending={requests.pending} errors={requests.errors}
            onAccept={(request) => { if (detail.delivery && 'mode' in detail.delivery) requests.onAccept(request, detail.delivery); }}
            onDecline={requests.onDecline} onJudge={requests.onJudge} {...(detail.onViewDiff ? { onViewDiff: detail.onViewDiff } : {})} /> : null}
        </Stack>
      </Thread>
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
      <StepCard title={teamCardStatus(shared.entry).label} facts={standingFacts} live
          {...(primary ? { primary } : {})} secondary={steps} />
    ) : null;
    // Its requests, where the hub holds them and the task itself cannot be shown.
    const requests = shared.removed ? null
      : props.safe || (stranded && !error) ? teamRequests({ heading: true, lead: standing })
        : !error && !online ? teamRequests({ heading: true, waiting: 'The rest of the task shows when the runner is back', lead: standing }) : null;
    const reading = !shared.removed && !requests && !error;
    // The task is on its way, and its page as well.
    if (reading && shared.readsCode) return <TaskPageSkeleton tab={tab} title={shared.entry.title} requests onTab={setTab} />;
    return <>
      <Page ref={detailRootRef} title={shared.entry.title} {...(props.headingRef ? { titleRef: props.headingRef } : {})} busy={reading} {...(requests ? { fills: true } : { titleScrolls: true })}
        {...(shared.removed ? {} : {
          actions: menu('head', { id: shared.taskId, title: shared.entry.title, archived: phase === 'ARCHIVED' }),
          about: <>
            {phase && !stranded ? <TaskStages steps={phaseLifecycle(phase, drives ? teamPhaseStatus(phase) : { ...teamPhaseStatus(phase), tone: 'neutral' })} /> : null}
            {runnerPlace}
          </>
        })}
        notice={shared.removed ? <Notice>This task is no longer shared with you.</Notice> : <>{teamErrors([error])}{teamStepErrors}</>}>
        {requests ?? (reading ? <OverviewSkeleton /> : null)}
      </Page>
      <Presence>{deletionDialog}</Presence>
      <Presence>{props.modal}</Presence>
    </>;
  }
  const progressRun = selectProgressRun(run, props.runs);
  const progressTurn = useMemo(() => progressRun
    ? sessionTurn(progressRun, props.items, props.messages, { plans: planRevisions })
    : undefined, [progressRun, props.items, props.messages, planRevisions]);
  const resultRun = task ? selectResultRun(task, progressRun, props.runs) : undefined;
  const resultTurn = useMemo(() => resultRun && resultRun !== progressRun
    ? sessionTurn(resultRun, props.items, props.messages, { plans: planRevisions })
    : progressTurn, [resultRun, progressRun, progressTurn, props.items, props.messages, planRevisions]);

  if (!task || !reviewGate || !headerState || !prStatus || !overviewActivity || !debugActivity) {
    if (team) return teamHeadPage(team);
    return (
      <Page><Empty>No task selected</Empty></Page>
    );
  }

  // A repository This computer lost is reconnected before a start.
  const repositoryHeld = checkout && props.repository?.status !== 'AVAILABLE' ? 'Reconnect this project first.' : undefined;
  // A new worktree's setup runs before the first turn.
  const setupHeld = worktreeSetupHold(worktree?.setup);
  /**
   * Sends the agent words from a step of the page. They stand in the chat like the person's own. `what`
   * names them where the same step writes them anew each time; after the next turn they are news again.
   */
  const tell = async (text: string, extra: { reviewRequest?: ReviewRequestRecord; attachmentIds?: string[] } = {}, what = JSON.stringify([text, extra])) => {
    const { chat } = props;
    if (!chat?.writing) return;
    const place = chat.place(task.id);
    await place.desk.once(`${place.key}:step`, `${task.currentRunId ?? ''} ${what}`, () => ({ text, ...extra }), (id, message) => chat.writing!.send({ chatId: task.id, id, ...message }));
  };
  const reviewActivity = buildReviewActivityViewModel({
    reviewRun,
    reviewRunning: reviewPending || reviewGate.status === 'RUNNING',
    useRunActivity: reviewGate.status === 'RUNNING',
    items: props.items
  });
  // The review run and projection remain historical display context. Starting
  // another review or review-derived follow-up always targets the exact current
  // implementation run while the task holds finished work, never the source of an
  // older review. Imported work in Review can also be reviewed before its first
  // coding run.
  const actionableReviewSourceRun = findReviewSourceRun(task, props.runs);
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
  const reviewPauseReason: ReviewActionPauseReason | undefined = reviewIsRunning
    ? 'review-running'
    : reviewPending
      ? 'review-starting'
      : activeImplementationRun
        ? 'implementation-running'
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
    hasInvestigationSource: Boolean(deliverySourceRun) || importedBeforeFirstRun
  });
  // Through a runner, every step held while it is offline, and its pushes while it cannot deliver.
  const prActionState = !checkout
    ? runnerDeliveryState(desktopPrActionState, { away })
    : desktopPrActionState;
  const overviewPreview = progressTurn ? conversationPreview(progressTurn) : undefined;
  const resultReport = resultTurn ? conversationAnswer(resultTurn) : undefined;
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
        failureMessage(caught, 'Could not load review output.')
      );
      throw caught;
    } finally {
      setReviewOutputLoading(false);
    }
  };

  // The chat, scrolled to the agent's pending request.
  const goToRequest = () => {
    showChat();
    setAgentAttentionRequest((value) => value + 1);
  };
  // The chat with its field focused, to reply.
  const focusAgentDraft = () => {
    showChat();
    setChatFocus((value) => value + 1);
  };
  const goToRequestButton = <Link onPress={goToRequest}>Go to request</Link>;

  // Request changes lives in the Review: it opens there with the request sheet, so the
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
    asksForChanges: reviewHasActionableFindings,
    withAgent: sentFindings,
    working: Boolean(activeImplementationRun)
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
    taskTitle: task.title, gate: reviewGate, current: reviewIsCurrent, plan: reviewPlan, draft: requestDraft(), reviewOutput,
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

  /** Beside the chat the request goes through its field, and the words there are the person's note. */
  const fieldWords = () => (chatSeen && tab === 'review' ? props.chat?.place(task.id) : undefined);
  const requestDraft = (): TaskReviewDraft => {
    const written = fieldWords()?.read().text.trim();
    return written ? { ...props.reviewDraft, note: appendToDraft(props.reviewDraft.note, written) } : props.reviewDraft;
  };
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
    const field = fieldWords();
    const written = field?.read().text;
    // A failure stands at Request changes; the draft stays for a retry.
    await review.run(async () => {
      await tell(instruction, request ? { reviewRequest: request } : {});
      // What was written meanwhile stays.
      if (written && field?.read().text === written) field.write('');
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
    } catch (error) {
      if (error instanceof Canceled) {
        setCheckLogs(undefined);
        throw error;
      }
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
      await tell(instruction, {}, `checks ${failedChecksAttempt}`);
    }, 'fix');
  };

  // Task Monki merges the commits the worktree lacks. A clean merge asks nothing of the agent: Push
  // update is the next step. A merge Git stopped on sends the agent the files to resolve, and Push
  // update finishes it once they are.
  const bringInUpdate = async (from: 'PULL_REQUEST' | 'BASE') => {
    const update = await props.onMergePullRequestUpdate?.(task.id, from, ...(readPending ? [true as const] : []));
    if (!update || update.conflicts.length === 0) return;
    const instruction = buildMergeConflictPromptTemplate({
      provider, prNumber: prStatus.prNumber, from, ref: update.ref, sha: update.sha, conflicts: update.conflicts
    });
    await tell(instruction);
  };

  // Every step that commits on this computer goes the same way: what is not committed is seen first, and then the step goes on.
  const readPending = worktree?.ownership === 'EXTERNAL' ? undefined : props.onReadPendingCommit;
  const goOn = async (step: Exclude<CommitBefore, 'draft'>) => {
    if (step === 'commit') await props.onCreateDeliveryCommit?.(task.id);
    else if (step === 'push') await drive?.onCreatePullRequest(task.id, ...(readPending ? [{ committed: true as const }] : []));
    else await bringInUpdate(step === 'base' ? 'BASE' : 'PULL_REQUEST');
  };
  const seeCommitFirst = (step: Exclude<CommitBefore, 'draft'>) => {
    void delivery.run(async () => {
      const pending = readPending && await readPending(task.id);
      if (pending && (step === 'commit' || asksForCommit(pending))) setCommitOf({ taskId: task.id, before: step, pending });
      else await goOn(step);
    }, step);
  };
  const commitSeen = async ({ before }: { before: CommitBefore }, choice: CommitChoice) => {
    try {
      await props.onCreateDeliveryCommit?.(task.id, choice, before !== 'commit');
    } catch (error) {
      // Files that changed meanwhile are shown as they are now.
      const pending = await readPending?.(task.id).catch(() => undefined);
      if (pending) setCommitOf((shown) => shown && { ...shown, pending });
      throw error;
    }
    setCommitOf(undefined);
    if (before === 'draft') setDraftPrOf((shown) => shown && { ...shown, pending: null });
    else if (before !== 'commit') void delivery.run(() => goOn(before), before);
  };

  const openDraftPrModal = () => {
    const kept = keptPullRequestDraft(host, task.id);
    const open = (description?: string, pending?: PendingCommit | null) => setDraftPrOf({
      taskId: task.id,
      pending: pending ?? null,
      draft: { title: normalizePullRequestTitle(undefined, task.title), baseBranch: '', ...(description === undefined ? {} : { description }), ...kept }
    });
    const read = kept.description === undefined ? props.onReadPullRequestDescription : undefined;
    if (!read && !readPending) open();
    // The dialog opens with its text, at its size.
    else void delivery.run(async () => {
      const pending = await readPending?.(task.id);
      open(await read?.(task.id), pending);
    }, 'draft');
  };

  const changeDraftPr = (change: Partial<PullRequestDraft>) => {
    keepPullRequestDraft(host, task.id, change);
    setDraftPrOf((shown) => shown && { ...shown, draft: { ...shown.draft, ...change } });
  };

  const submitDraftPr = async (closeIssue?: boolean) => {
    if (!draftPr?.title.trim() || prActionState.createOrPushDisabled) return;
    const pending = draftPrOf?.pending;
    // The dialog says why it failed and keeps its inputs for another try.
    try {
      if (asksForCommit(pending)) await props.onCreateDeliveryCommit?.(task.id, proposedCommit(pending), true);
      await drive?.onCreatePullRequest(task.id, {
        title: normalizePullRequestTitle(draftPr.title, task.title),
        ...(draftPr.description === undefined ? {} : { description: draftPr.description }),
        ...(worktree?.ownership === 'EXTERNAL' ? { baseBranch: draftPr.baseBranch.trim() } : {}),
        ...(closeIssue === undefined ? {} : { closeIssue }),
        ...(readPending ? { committed: true as const } : {})
      });
    } catch (error) {
      const now = await readPending?.(task.id).catch(() => undefined);
      if (now !== undefined) setDraftPrOf((shown) => shown && { ...shown, pending: now });
      throw error;
    }
    forgetPullRequestDraft(host, task.id);
    setDraftPrOf(undefined);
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
        seeCommitFirst('commit');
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
        'delivery-running': 'A pull request action is in progress.'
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
        title: 'Reconnect this project first.'
      };
    }
    switch (id) {
      case 'run-review':
      case 'run-review-again': {
        const title = props.reviewDisabledReason ??
          (!hasActionableReviewSource
            ? importedBeforeFirstRun
              ? gitSnapshot?.operationInProgress
                ? 'Finish the merge or rebase in Git first.'
                : 'Refresh the checkout first.'
              : 'Let the agent finish first.'
            : reviewActionPauseTitle ?? (busy ? taskActionBusyTitle : undefined));
        return {
          disabled: Boolean(title) || props.agentsReading,
          title
        };
      }
      case 'request-changes': {
        const title = reviewActionPauseTitle ?? (
          reviewActionBusy ? 'The review is starting or stopping.' : undefined
        );
        return { disabled: Boolean(title), title };
      }
      case 'commit': {
        const title = !canCreateDeliveryCommit(task, worktree)
          ? 'There is nothing to commit.'
          : reviewActionPauseTitle ?? (busy ? taskActionBusyTitle : undefined);
        return { disabled: Boolean(title), title };
      }
      case 'mark-done':
      case 'mark-done-anyway': {
        const title = finishEvidence.mode === 'blocked'
          ? 'It needs a merged pull request first.'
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

  const mainChat = props.detail?.chats.find((candidate) => candidate.id === task.id);
  const chatOrigin = mainChat?.cameFrom;
  // The task's request is the first message of its chat, with its files.
  const startWork = () => tell(taskGoal(task), task.initialAttachmentIds?.length ? { attachmentIds: task.initialAttachmentIds } : {});
  const primaryAction = getPrimaryAction({
    task,
    worktreePreparationPending: props.worktreePreparationPending,
    worktree,
    onPrepareWorktree: props.onPrepareWorktree,
    ...(away ? { held: away } : {}),
    // An opened pull request starts from the request saved in its composer; an
    // imported checkout always confirms in the dialog that warns about its files. The chat opens
    // once the turn started: a start the host refused says why where the person pressed it.
    onStart: existingWork ? async (_taskId, request) => {
      if (externalWork || !(request ?? task.prompt).trim()) { setExistingWorkModal('instruction'); return; }
      await startWork(); showChat();
    } : async () => {
      await startWork(); showChat();
    }
  });

  // The bot that leads it brings the preview to the main branch, and its agent has nothing to do.
  const setUpFor = props.detail && setsUpPreview(props.detail, task.id) ? props.handledBy : undefined;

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
  const finishRequirements = finishRequirementsForTask(
    task,
    reviewPending ? 'RUNNING' : effectiveReviewGateStatus(reviewGate),
    dirtyFileCount,
    finishMergeStatus,
    finishCiStatus,
    finishVerifiedChecksEvidence
  );
  const finishEvidence = getFinishEvidenceState(finishRequirements);
  const runFailure = describeRunFailureBanner(task, run);

  // The single "what next" model for the rail. Kept in one place so the header,
  // run surface, and rail all agree instead of each inventing an action.
  const nothingChanged = Boolean(gitSnapshot && gitSnapshot.committedDiffFileCount + gitSnapshot.workingDiffFileCount === 0);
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
    nothingChanged,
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
  // Overview offers recovery, and the Review says so since it has no page head.
  // One that the person stopped beside finished work asks for nothing: that work leads.
  const recoveryRun =
    implementationRun &&
    (['FAILED', 'RECOVERY_REQUIRED', 'LOST'].includes(implementationRun.status) ||
      (implementationRun.status === 'INTERRUPTED' && !isReviewPhase(task.workflowPhase)))
      ? implementationRun
      : undefined;
  // A request waiting on the person: their own, back from the agent, to check, else the oldest
  // waiting on them as the driver. A list read before the wheel moved offers no decision.
  const requestList = team?.requests?.list;
  const requestTake = requestList ? requestToTake({ requests: requestList.requests, driving: requestList.driving && drives }) : undefined;
  // How the agent takes a request now; the next waits while the last is still on its way to it.
  const requestPassing = requestDelivery({ task, runs: props.runs });
  const requestHeld = 'mode' in requestPassing && requestList && requestOnItsWay(requestList.requests, props.messages)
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
      && Boolean(worktree && (worktree.status === 'ERROR' || (['MISSING', 'PRUNABLE'].includes(worktree.status) && prStatus.kind !== 'MERGED'))),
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
    holdsFinishedWork: isReviewPhase(task.workflowPhase) && hasActionableReviewSource,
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
  const runtimeName = taskAgent?.displayName ?? agentName(undefined, task.runtimeId);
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
      ? 'Reconnect this project first.'
      : undefined;
  // A turn runs on the connection the task names, its runtime's own login where it names none:
  // that connection's catalog gates the start, never the runtime's, which is the own login's.
  // Its agent is the person's choice in the chat, which becomes the task's own as the turn starts.
  const turnSettings = chosenSettings({ ...(mainChat?.settings ? { choice: mainChat.settings } : {}), task: task.agentSettings, runtimeId: task.runtimeId });
  const turnConnection = checkout ? namedConnection(props.connections, turnSettings.runtimeId, turnSettings.connectionId, props.activeConnections) : undefined;
  const turnAgent = turnSettings.runtimeId === task.runtimeId ? props.runtimeState
    : checkout ? props.runtimes?.find((candidate) => candidate.preflight.runtime.id === turnSettings.runtimeId) : undefined;
  const turnRuntime = turnAgent
    ? connectionRuntimeState(turnAgent, turnConnection, props.connectionCatalogs?.find((catalog) => catalog.connectionId === turnConnection?.id))
    : undefined;
  const runtimeBlockedReason =
    turnRuntime && !turnRuntime.preflight.readiness.canStart
      ? turnRuntime.preflight.readiness.detail ?? turnRuntime.preflight.readiness.summary
      : undefined;
  // An agent that cannot run, signed out or not downloaded, is connected right here: a turn waits for that step alone.
  const connectAgent: SlotAction | undefined = runtimeBlockedReason && openConnections
    ? { label: `Connect ${turnAgent?.preflight.runtime.displayName ?? runtimeName}`, note: runtimeBlockedReason, onClick: () => openConnections(turnSettings.runtimeId) } : undefined;
  // Beside its chat a step that only leads there has nothing to do.
  const conversation: SlotAction[] = chatSeen ? [] : [{ label: 'Open conversation', onClick: showChat }];
  // A failure stands under the slot's actions, which stay available.
  const startTaskAction = (step: 'start' | 'continue', action: () => Promise<void>) => ({
    onClick: () => void review.run(action, step),
    state: review.state(step)
  });

  const recoveryDecision = () => {
    const blocked =
      repositoryBlockedReason ?? runtimeBlockedReason ?? (reviewActionBusy ? taskActionBusyTitle : undefined);
    const resume: SlotAction = {
      label: 'Continue work',
      disabled: Boolean(blocked) || props.agentsReading,
      reason: blocked,
      ...startTaskAction('continue', () => tell('Continue'))
    };
    // What the turn left can go on without another one.
    const moveState = canMoveUnfinishedWorkToReview(task, run, gitSnapshot) ? nextActionState('move-to-review') : undefined;
    const take: SlotAction[] = moveState ? [{
      label: 'Move to review', disabled: moveState.disabled, reason: moveState.disabled ? moveState.title : undefined,
      ...(moveState.state ? { state: moveState.state } : {}), onClick: () => onNextAction('move-to-review')
    }] : [];
    // The agent is signed out now. Where that also ended the turn, it is the turn's one reason; else it stands at the step.
    const signedOut = turnRuntime?.preflight.readiness.status === 'AUTHENTICATION_REQUIRED'
      ? failureWords({ cause: 'SIGNED_OUT' }, turnRuntime.preflight.runtime.displayName, { time: comingTime }).words : undefined;
    const endedTurn = Boolean(connectAgent && signedOut && run?.runtimeId === turnSettings.runtimeId && turnFailure(run)?.cause === 'SIGNED_OUT');
    const signIn: SlotAction | undefined = connectAgent && signedOut
      ? { label: 'Sign in', onClick: connectAgent.onClick, ...(endedTurn ? {} : { note: signedOut }) } : connectAgent;
    // Continue waits for that step alone, which says so already; it stands beside it only for another reason.
    const later = signIn && blocked !== runtimeBlockedReason ? [resume] : [];
    return (
      <StepCard
          title={runFailure?.title ?? 'Interrupted'}
          detail={endedTurn ? `${signedOut}.` : runFailure?.detail}
          reported={runFailure?.reportedReason && !endedTurn ? { source: runtimeName, text: runFailure.reportedReason } : undefined}
          primary={signIn ?? resume}
          secondary={[...take, ...conversation, ...later]}
        />
    );
  };

  const reviewerName = reviewRun?.runtimeId ? agentName({ runtimes: props.runtimes ?? [] }, reviewRun.runtimeId) : runtimeName;
  // Why the review failed, and the step that helps beside another review. A runner's agents are its operator's.
  const reviewFailure = reviewGate.status === 'FAILED' && reviewRun ? readingFailure(reviewRun, reviewerName, { time: comingTime }) : undefined;
  const reviewFailureStep: SlotAction | undefined = !drives || team ? undefined
    : reviewFailure?.step === 'SIGN_IN' && openConnections ? { label: 'Sign in', onClick: () => openConnections(reviewRun?.runtimeId) }
      : (reviewFailure?.step === 'AGENT' || reviewFailure?.step === 'MODEL') && openModels
        ? { label: reviewFailure.step === 'MODEL' ? 'Choose a model' : 'Use another agent', onClick: openModels } : undefined;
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
      const kept = Boolean(team?.kept.messages.some((message) => !message.error));
      return (
        <StepCard title={away.headline} detail={away.detail}
            {...(interrupted ? {
              primary: { label: 'Continue work', disabled: kept || reviewActionBusy, reason: kept ? back : taskActionBusyTitle, note: back,
                ...startTaskAction('continue', () => tell('Continue')) }
            } : {})} />
      );
    }
    if (reviewIsRunning || reviewPending) {
      const canStop = Boolean(reviewRun && reviewIsRunning);
      return (
        <StepCard
            title={reviewPending ? 'Starting the agent review' : `${reviewerName} is reviewing`}
            reported={!reviewPending && reviewActivity?.label ? { text: reviewActivity.label } : undefined}
            secondary={canStop ? [{
              label: 'Stop review',
              disabled: reviewActionBusy,
              reason: reviewActionBusy ? 'The review is starting or stopping.' : undefined,
              state: review.state('stop'),
              onClick: () => reviewRun && void stopReview(reviewRun.id)
            }] : []}
          />
      );
    }
    const status = activeImplementationRun?.status;
    if (status === 'AWAITING_APPROVAL' || status === 'AWAITING_USER_INPUT') {
      // The run still waits, but its request was withdrawn or expired.
      return (
        <StepCard title="Request no longer open" secondary={conversation} />
      );
    }
    const headline =
      status === 'QUEUED' ? 'Queued'
        : status === 'STARTING' ? `${runtimeName} is starting`
          : status === 'INTERRUPTING' ? `Stopping ${runtimeName}`
            : `${runtimeName} is working`;
    return (
      <StepCard
          title={headline}
          reported={overviewPreview ? { text: overviewPreview } : undefined}
          secondary={conversation}
        />
    );
  };

  const checkoutDecision = (checkout: WorktreeRecord) => {
    const failed = checkout.status === 'ERROR';
    if (checkout.ownership === 'EXTERNAL') {
      const paused = reviewActionsPaused || reviewActionBusy;
      const reason = reviewActionPauseTitle ?? (reviewActionBusy ? taskActionBusyTitle : undefined);
      return (
        <StepCard
            title={failed ? 'Checkout unavailable' : 'Checkout missing'}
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
      );
    }
    // Task Monki restores a missing or prunable task worktree in any open phase; a runner's while it is online.
    const blocked = away ?? repositoryBlockedReason ?? reviewActionPauseTitle;
    return (
      <StepCard
          title={failed ? 'Worktree setup failed' : missingCheckout(checkout.damaged)}
          detail={checkout.error}
          primary={{
            label: props.worktreePreparationPending ? 'Inspecting base…' : failed ? 'Retry worktree setup' : 'Restore worktree',
            disabled: props.worktreePreparationPending || Boolean(blocked),
            reason: blocked,
            onClick: () => void props.onPrepareWorktree?.(task.id)
          }}
        />
    );
  };

  const setupDecision = (setup: NonNullable<typeof primaryAction>) => {
    const ready = worktree?.status === 'PRESENT';
    // A Git or delivery problem is the task's state: the slot names it in the
    // board card's word and says what it means here.
    const attention = describeTaskAttention(task);
    // Starting a run needs the runtime and the new worktree's setup done, as on the chat;
    // preparing a worktree needs neither.
    const reading = setup.startsTurn && props.agentsReading;
    const blocked = repositoryBlockedReason ?? (setup.startsTurn ? runtimeBlockedReason ?? setupHeld : undefined) ?? reviewActionPauseTitle;
    // A delivery problem PR Status states beside its own action is not repeated here.
    const prStatesProblem =
      prSectionVisible && (prActionState.createOrPushDisabled || Boolean(prStatus.leadLine || prStatus.freshnessLine));
    const attentionDetail = prStatesProblem ? undefined : attention?.detail;
    if (setUpFor && ready && !attention) {
      if (props.handedIn) return <StepCard title="The preview works" detail={`${setUpFor} goes on from here, in its chat.`} />;
      return <StepCard title={`${setUpFor} waits for this preview`} primary={{ label: 'Open preview', onClick: () => setTab('preview') }} />;
    }
    return (
      <StepCard
          title={attention ? headerState.label : props.waitsAfter ? `After ${props.waitsAfter}` : ready ? 'Worktree ready' : 'No worktree yet'}
          detail={attentionDetail}
          {...(chatOrigin && ready ? chatSeen ? {} : { primary: conversation[0]! } : { primary: {
            label: setup.label,
            disabled: setup.disabled || reading || Boolean(setup.held ?? blocked),
            reason: setup.held ?? blocked,
            ...startTaskAction('start', () => setup.onClick())
          } })}
          secondary={ready && !externalWork && !chatOrigin && !chatSeen ? [{ label: 'Edit setup', onClick: showChat }] : []}
        />
    );
  };

  const closedDecision = () => {
    const closure = describeTaskClosure(task, props.events);
    // The track already reads Canceled or Archived; the recorded reason is the news here.
    const closedHeadline = task.workflowPhase !== 'DONE' && closure?.detail ? closure.detail : closure?.label ?? 'Done';
    // A shared task an admin asked to delete goes on its day, unless an admin keeps it.
    const deletion = team ? deletionSay(team.entry) : { facts: [] };
    return (
      <StepCard
          title={closedHeadline}
          detail={task.workflowPhase === 'DONE' ? closure?.detail : undefined}
          meta={closure?.at ? formatTaskActivityTimestamp(closure.at).label : undefined}
          facts={[...(task.workflowPhase === 'DONE' ? resting(closedHeadline).facts : []), ...deletion.facts]}
          secondary={deletion.keep ? [deletion.keep] : []}
        />
    );
  };

  const readPullRequest = (byPage = false) => {
    setReadByPage(byPage);
    void prRead.run(async () => { await drive?.onRefreshGitHub(task.id, byPage); });
  };
  const { error: prReadError, ...prReadRunning } = prRead.state();
  const prReadState: ActionState = { ...prReadRunning, ...(prReadError && !readByPage ? { error: prReadError } : {}) };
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
      createState={pushState('draft')}
      refreshState={prReadState}
      onRefresh={() => readPullRequest()}
    />
  );

  // The step card names the failed review, so its section does not say it again.
  const reviewLeadsCard = decisionOwner === 'finish' && headerState.label === reviewWord.label;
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
      showVerdict={!reviewLeadsCard}
      {...(reviewFailure ? { failure: reviewFailure.words } : {})}
      onOpenReview={() => setTab('review')}
      reviewerName={reviewerName}
      // A review under way on a runner that is away is as last read.
      {...(reviewIsRunning && !online ? { away: runnerAwayWork({ ...facts.presence, name: facts.name }, 'review')?.headline } : {})}
    />
  );

  const importStartAction: SlotAction | undefined =
    importedBeforeFirstRun && primaryAction
      ? connectAgent && !primaryAction.held ? connectAgent : {
          label: primaryAction.label,
          disabled: primaryAction.disabled || (primaryAction.startsTurn && props.agentsReading) || Boolean(primaryAction.held ?? runtimeBlockedReason),
          reason: primaryAction.held ?? runtimeBlockedReason,
          ...startTaskAction('start', () => primaryAction.onClick())
        }
      : undefined;
  // Before a pull request exists, opening one is a way to finish, so it sits
  // with the other finishing actions instead of in a PR section of its own.
  // What PR Status would have said, such as a failed push, comes with it.
  const createPrReason = prActionState.createOrPushDisabled ? prActionState.createOrPushReason : undefined;
  /** A fact with what Git said behind it, where it is about a push. A title that says the push failed is not said again. */
  const pushSaid = (text: string, tone: SlotFact['tone'], title: string): SlotFact => {
    const { push } = prStatus;
    if (!push || !text.endsWith(push.said)) return { text, tone };
    return { text: title.startsWith('Push ') ? push.said : text, tone, detail: push.output };
  };
  /** A push's control: its failure is the card's fact once the record holds it, and stands once. */
  const pushState = (step: 'push' | 'draft'): ActionState => {
    const { error, ...state } = delivery.state(step);
    const { push } = prStatus;
    const said = error && push && (error.message === pushFailure(push) || (push.unclear && isConnectionLost(error)));
    return error && !said ? { ...state, error } : state;
  };
  const createPrAction: SlotAction | undefined = prPlacement.createWithFinishing
    ? { label: `Create draft ${prNoun}`, disabled: prActionState.createOrPushDisabled, reason: createPrReason, onClick: openDraftPrModal, state: pushState('draft') }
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
          .map((text) => pushSaid(text, 'action', headerState.label))
      ]
    : [];

  // Finishing is titled with the board card's word, unless that would only
  // repeat the lifecycle stage. With no review section on the page, the
  // review's absence is stated among its facts: it is why done is an override.
  // A turn that changed no file finished nothing: its panel says that, and lists nothing to settle.
  const unchanged = awaitingMoveToReview && nothingChanged && !nextAction.primary;
  // A review that asks for something says what it found.
  const found = reviewLeadsCard && reviewGate.status === 'NEEDS_CHANGES' ? reviewStepWords(reviewFindingViews) : undefined;
  const finishTitle = found?.title ?? (statusIsStage || unchanged ? nextAction.title : headerState.label);
  const offersMarkDoneAnyway = [nextAction.primary, ...nextAction.secondaries].some(
    (choice) => choice?.id === 'mark-done-anyway'
  );

  // The agent review holds the card while the pull request lacks work: the push stands there too, second and plain, as
  // below the card nobody sees it. The review stays the main step: nobody pushes unread code by habit.
  const pushBesideReview = drives && decisionOwner === 'finish' && prStatus.hasPullRequest && prStatus.canPushUpdate;
  // Why the last push did not go stands there too: it has no other place then.
  const pushFact = prStatus.mergeInProgress || (prStatus.kind === 'LOCAL_NOT_PUSHED' && prStatus.headline !== 'Changes not pushed') || prStatus.kind === 'BRANCH_DIVERGED'
    ? prStatus.freshnessLine ?? prStatus.headline : prStatus.headline;
  const pushUpdate: SlotAction = {
    label: 'Push update', disabled: prActionState.createOrPushDisabled, reason: prActionState.createOrPushDisabled ? prActionState.createOrPushReason : undefined,
    onClick: () => seeCommitFirst('push'), state: pushState('push')
  };
  // The step the pull request needs: its one fact, and the actions that take it,
  // lead first. The record beside it holds the rest. Read once per render by the
  // Now panel, the Delivery section and the finishing facts.
  const deliveryChoices = (() => {
    const pause = prActionState.pauseReason;
    const agentStepReason = pause ?? (!deliverySourceRun && !importedBeforeFirstRun ? 'The agent has not finished a run yet.' : undefined);
    const createOrPushReason = prActionState.createOrPushDisabled ? prActionState.createOrPushReason : undefined;
    // A step's control: pressed while it runs, and its failure under the actions until it runs again.
    const deliver = (step: DeliveryKey, work: () => Promise<void>) => ({ onClick: () => void delivery.run(work, step), state: delivery.state(step) });
    const failing = prStatus.canInvestigateFailure ? (prRecord?.checks?.rows ?? []).filter((check) => check.status === 'failed') : [];
    // Each step with the one fact it turns on: the lead step's fact stands above the actions.
    const steps = ([
      // Evidence from an earlier head is refreshed before anything acts on it.
      prStatus.kind === 'STALE' ? { action: { label: 'Refresh', disabled: prActionState.refreshDisabled, reason: prActionState.refreshReason,
        onClick: () => readPullRequest(), state: prReadState }, fact: prStatus.freshnessFact } : undefined,
      props.onSyncPullRequest && prStatus.canSyncBranch ? { action: { label: 'Sync branch', disabled: prActionState.syncDisabled, reason: prActionState.syncReason,
        ...deliver('sync', async () => { await props.onSyncPullRequest?.(task.id); }) }, fact: prStatus.freshnessFact } : undefined,
      // A merge in progress is what Push update finishes, so it is the fact before the agent's answers.
      prStatus.canPushUpdate && !pushBesideReview ? { action: pushUpdate,
        fact: prStatus.mergeInProgress ? prStatus.freshnessFact : unpushedAnswersLine ?? prStatus.freshnessFact } : undefined,
      // Task Monki merges what moved; a conflict is the agent's to resolve, the push is the person's.
      props.onMergePullRequestUpdate && prStatus.canPullChanges
        ? { action: { label: 'Pull changes', disabled: Boolean(agentStepReason), reason: agentStepReason, state: delivery.state('pull'), onClick: () => seeCommitFirst('pull') },
          fact: prStatus.freshnessFact } : undefined,
      // A fork's or an imported checkout's moved base is named, but only its owner updates the branch.
      props.onMergePullRequestUpdate && prStatus.baseUpdate && prStatus.canUpdateBase
        ? { action: { label: `Update with ${prStatus.baseUpdate.base}`, disabled: Boolean(agentStepReason), reason: agentStepReason, state: delivery.state('base'), onClick: () => seeCommitFirst('base') },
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
        onClick: openDraftPrModal, state: pushState('draft') } } : undefined,
      // A pull request closed without merge leaves the task's own way out: under a merge policy, archiving.
      prStatus.kind === 'CLOSED_UNMERGED' && props.onArchive ? { action: { label: 'Archive task', onClick: () => props.onArchive?.(task.id) } } : undefined
    ] as Array<DeliveryStep | undefined>).filter((step): step is DeliveryStep => Boolean(step));
    const lead = steps[0];
    // A driver whose host takes no step on the pull request as them takes it on the platform, where this leads.
    const onPlatform = !drives ? undefined
      : prStatus.canMerge && !props.onMergePullRequest ? `Merge on ${remoteProviderName(provider)}`
        : prStatus.canMarkReady && !props.onMarkPullRequestReady ? `Mark as ready on ${remoteProviderName(provider)}` : undefined;
    const actions: SlotAction[] = !lead && onPlatform && pullRequest?.url ? [{ label: onPlatform, href: pullRequest.url, onClick: () => undefined }] : steps.map((step) => step.action);
    // With no step to take, the fact is whose turn it is, such as the reviewers'.
    const leadFact = lead ? lead.fact : actions.length ? undefined : onPlatform ?? prStatus.fact;
    // A reason the actions state beside themselves is not also the fact above them.
    const fact = leadFact && !actions.some((action) => action.disabled && action.reason === leadFact) ? leadFact : undefined;
    // A fact takes the state's tone only while the step is the person's to take.
    const tone = lead && (prStatus.tone === 'error' || prStatus.tone === 'action' || prStatus.tone === 'info') ? prStatus.tone : undefined;
    return { actions, fact, tone, failing: lead?.failing ?? [], comments: lead?.comments ?? [] };
  })();

  /** A pull request that asks nothing here: what its record says of it, and its page. */
  const resting = (title: string): { facts: SlotFact[]; steps: SlotAction[] } => {
    const fact = prRecord ? restingFact(prRecord, title) : undefined;
    return { facts: fact ? [{ text: fact }] : [], steps: prRecord?.url ? [{ label: `Open on ${remoteProviderName(provider)}`, href: prRecord.url, onClick: () => undefined }] : [] };
  };
  // PR Status holds the Now panel when the pull request's step is the task's next one.
  const deliveryStep = (title: string) => {
    const { actions, failing, comments } = deliveryChoices;
    // It says which check failed, or who asks what. A base that moved is what holds the merge, so it keeps the title.
    const words = prStatus.baseUpdate ? undefined : checksStepWords(failing) ?? commentsStepWords(comments, prStatus.feedbackLine);
    const { fact, tone } = words ? { fact: words.fact, tone: undefined } : deliveryChoices;
    // Where nothing can be done here, the card says what the pull request waits for, and where to read it.
    const rests = !fact && !actions.length && !failing.length && !comments.length ? resting(title) : undefined;
    const facts = fact ? [pushSaid(fact, tone, title)] : rests?.facts ?? [];
    return (
      <StepCard title={words?.title ?? title} facts={facts} primary={actions[0]} secondary={rests?.steps ?? actions.slice(1)}>
          {failing.length > 0 ? (
            // An open log was its attempt's failure; a new head's or a re-run's checks start closed.
            <FailingChecks key={failedChecksAttempt} rows={failing} logs={checkLogs?.attempt === failedChecksAttempt ? checkLogs : undefined}
              onLoadLogs={() => void loadCheckLogs().catch(() => undefined)} />
          ) : null}
          {comments.length > 0 ? <AskedComments discussions={comments} onShow={revealDiscussion} /> : null}
          {ownPush?.command ? <Code copies={ownPush.command}>{ownPush.command}</Code> : null}
        </StepCard>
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
      <StepSection title="Delivery" label="Delivery state" primary={actions[0]} secondary={actions.slice(1)}
        facts={[...(pushBesideReview ? [] : [{ text: prStatus.headline, ...(tone ? { tone } : {}) }]), ...(fact && fact !== prStatus.headline ? [pushSaid(fact, undefined, prStatus.headline)] : [])]} />
    );
  };

  // PR Status, when shown, already states merge and check evidence, and the Delivery
  // section, when it renders, what the worktree holds that is not pushed.
  const deliveryShows = pushBesideReview || prSectionVisible && prStatus.hasPullRequest && deliveryChoices.actions.some((action) => !action.disabled || action.state?.busy);
  const finishFacts = prSectionVisible
    ? finishRequirements.filter((requirement) => requirement.label !== 'Merge' && requirement.label !== 'Checks' &&
      !(deliveryShows && requirement.label === 'Tree'))
    : finishRequirements;

  // The changes as the turn that carried the person's request left them, which they check; with
  // no such turn on record, the changes as they stand.
  const viewRequestDiff = (requestId: string) => {
    const runId = props.messages.find((message) => message.requestId === requestId && message.runId)?.runId;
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
      requirements={unchanged ? [] : finishFacts}
      showReviewFact={!hasHistoricalReviewContext && offersMarkDoneAnyway}
      {...(found?.fact ? { about: found.fact } : {})}
      {...(reviewLeadsCard && reviewFailure ? { reason: reviewFailure.words } : {})}
      extraFacts={pushBesideReview ? [pushSaid(pushFact, 'action', headerState.label)] : createPrFacts}
      besidePrimary={[...(reviewLeadsCard && reviewFailureStep ? [reviewFailureStep] : []), ...(pushBesideReview ? [pushUpdate] : [])]}
      onAction={onNextAction}
      actionState={nextActionState}
      extraActions={[importStartAction, createPrAction].filter((action): action is SlotAction => Boolean(action))}
      statesFacts
    />
  );

  // Someone who does not drive reads where the task stands and who drives, with their own steps;
  // their own request, back from the agent, is theirs to check first.
  const readerDecision = () => decisionOwner === 'closed' ? closedDecision() : requestTake ? requestPanel(requestTake) : (
    <StepCard title={pendingInteraction ? interactionHeadline(pendingInteraction, runtimeName) : headerState.label}
        facts={readerSteps?.facts ?? []} live
        {...(readerSteps?.primary ? { primary: readerSteps.primary } : {})} secondary={readerSteps?.secondary ?? []} />
  );
  // The chat says what was asked. Only the text of an issue or a pull request, with its link, stands nowhere else.
  const asked = remoteSource && !(remoteSource.kind === 'PULL_REQUEST' && !remoteSnapshot?.body.trim());
  // Which request the Now panel shows, for where the focus goes once a decision on it lands.
  shownRequest.current = (drives ? decisionOwner === 'requests' : decisionOwner !== 'closed') ? requestTake?.request.id : undefined;
  const decision = !drives ? readerDecision() : (() => {
    switch (decisionOwner) {
      case 'closed':
        return closedDecision();
      case 'requests':
        return requestTake ? requestPanel(requestTake) : null;
      case 'interaction':
        // Its chat asks already, on the field that answers it.
        return pendingInteraction && drive && !(chatSeen && props.runs.some((candidate) => candidate.id === pendingInteraction.runId && candidate.chatId === task.id)) ? (
          <InteractionDecision
            interaction={pendingInteraction}
            worktreePath={worktree?.worktreePath}
            agentName={runtimeName}
            onRespond={async (request, decision) => { await props.chat?.writing?.answer(request, decision); }}
            onOpenConversation={goToRequest}
          />
        ) : null;
      case 'recovery':
        return recoveryRun ? recoveryDecision() : null;
      case 'running':
        return runningDecision();
      case 'checkout':
        return worktree ? checkoutDecision(worktree) : null;
      case 'delivery':
        return deliveryStep(statusIsStage ? prStatus.headline : headerState.label);
      case 'finish':
        return finishing('slot');
      case 'setup':
        return primaryAction ? setupDecision(primaryAction) : null;
      default:
        return null;
    }
  })();

  /** How the task runs, as one sentence for each thing: the agent, the place, and who works on it. */
  const quiet = (words: string) => <Text tone="quiet">{words}</Text>;
  const settings = { ...displayedAgentSettings, runtimeId: displayedAgentSettings.runtimeId ?? task.runtimeId };
  const base = worktree ? <Text title={`${worktree.baseRef ?? 'Detached HEAD'} ${worktree.baseSha}`}>{worktree.baseRef ?? worktree.baseSha.slice(0, 7)}</Text> : null;
  const branch = worktree?.branchName ? <Text title={worktree.worktreePath}>{worktree.branchName}</Text> : null;
  const copies = worktree ? [
    ...(worktree.branchName ? [{ label: 'Copy the branch', text: worktree.branchName }] : []),
    { label: 'Copy the folder', text: worktree.worktreePath }, { label: 'Copy the commit that it began at', text: worktree.baseSha }
  ].map(({ label, text }) => ({ label, onSelect: () => void navigator.clipboard.writeText(text).catch(() => notify('Nothing was copied.', 'error')) })) : [];
  const project = <>{props.repository?.name ?? 'an unknown project'}{props.repository && props.repository.status !== 'AVAILABLE' ? <> (<Text tone="waiting">{humanizeEnum(props.repository.status)}</Text>)</> : null}</>;
  const ways = (
    <Section title="How it works" steps={<>{checkout && externalWork && worktree?.status === 'PRESENT' ? (
      <Button held={reviewActionPauseTitle ?? (reviewActionBusy ? taskActionBusyTitle : undefined)} disabled={reviewActionsPaused || reviewActionBusy}
        state={review.state('checkout')} onPress={() => void review.run(async () => { await props.onRefreshEvidence?.(task.id); }, 'checkout')}>Refresh checkout</Button>
    ) : null}{copies.length ? <Menu label="Copy" tooltip="Copy" icon="copy" side="bottom" items={copies} /> : null}</>}>
      <ActionError error={review.state('checkout').error} />
      <Text block role="read">
        {runtimeName}{quiet(' works with ')}{(model === 'unknown' ? 'its default model' : props.chat?.agents ? modelWords(props.chat.agents, { ...settings, model }).shown : model)}
        {effort === 'default' ? null : <>{quiet(' at ')}{humanizeEnum(effort).toLowerCase()}{quiet(' effort')}</>}
        {/* A runner's operator sets a shared task's access; only this computer's is a choice. */}
        {team || props.agentsReading ? null : <>{quiet(', and its access is ')}{(props.chat?.agents && accessWords(props.chat.agents, settings)) ?? 'its own'}</>}{quiet('. ')}
        {externalWork && worktree ? <>{quiet('It works in ')}<Text title={worktree.worktreePath}>your own folder</Text>{branch ? <>{quiet(', on ')}{branch}</> : null}{quiet(', compared to ')}{base}{quiet(' of ')}{project}{quiet('.')}</>
          : worktree ? <>{branch ? <>{quiet('It works on ')}{branch}{quiet(', which began at ')}</> : quiet('It began at ')}{base}{quiet(' of ')}{project}{quiet('.')}</>
            : <>{quiet('It is for ')}{project}{quiet('.')}</>}
        {props.handledBy ? <> {props.handledBy}{quiet(' leads it.')}</> : null}
        {team ? <>{quiet(' It runs on ')}{facts.name}{quiet('. ')}{team.entry.driver ? <>{nameOf(team.entry.driver)}{quiet(nameOf(team.entry.driver) === 'You' ? ' drive' : ' drives')}</> : quiet('No one drives')}{team.entry.createdBy ? <>{quiet(', and ')}{nameOf(team.entry.createdBy)}{quiet(' made it')}</> : null}{quiet('.')}</> : null}
      </Text>
    </Section>
  );
  const taskSubject = {
    id: task.id, title: taskName.title, archived: task.workflowPhase === 'ARCHIVED', repositoryId: task.repositoryId, projection: task.projection
  };
  // A side chat is about work that has begun.
  const { chat, detail } = props;
  const askAvailable = Boolean(chat?.writing && detail && worktree && run);
  const sideChats = detail?.chats.filter((candidate) => candidate.kind === 'SIDE') ?? [];
  // A question about an intent names the walkthrough the gate keeps.
  const storedWalkthrough = reviewGate.walkthrough?.status === 'STORED' ? reviewGate.walkthrough : undefined;
  const openSideChat = (id?: string) => {
    setSideChatId(id ?? crypto.randomUUID());
    // It stands beside what it is about.
    setWhole(false);
    if (previewAgentOpen) changePreviewAgentOpen(false);
  };
  const openAsk = (subject?: AskSubject, text?: string) => {
    if (!chat || !askAvailable) return;
    const id = sideChatId ?? [...sideChats].sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]?.id ?? crypto.randomUUID();
    openSideChat(id);
    if (subject) setAskSubject(subject);
    if (text?.trim()) chat.place(id, 'SIDE').append(text.trim());
    setSideFocusToken((value) => value + 1);
  };
  /** Words for the agent, into the main chat's field, where the person sends them. */
  const writeToAgent = (text: string) => {
    if (!chat) return;
    chat.place(task.id).append(text);
    focusAgentDraft();
  };
  const askPanel = sideChatId && askAvailable && chat && detail ? (
    <SideChat
      detail={detail}
      host={chat}
      chatId={sideChatId}
      onChat={openSideChat}
      onClose={() => { setSideChatId(undefined); setAskSubject(undefined); }}
      docked={covers ? false : beside || sidePanelLayout.docked}
      covers={beside}
      returnFocusRef={sideToggleRef}
      focusToken={sideFocusToken}
      {...(askSubject ? { subject: askSubject } : {})}
      onSubjectChange={setAskSubject}
      subjectNames={askSubjectNames}
      // On Review an answer joins the request being written; elsewhere it goes to the main chat's field.
      answerStep={(answer) => (tab === 'review' && hasActionableReviewSource ? (
        <Button onPress={() => {
          props.onReviewDraftChange({ ...props.reviewDraft, note: appendToDraft(props.reviewDraft.note, answer) });
          setRequestSheetPending(true);
        }}>Add to request</Button>
      ) : drives ? <Button onPress={() => writeToAgent(quotedAnswer(answer))}>Add to my message</Button> : null)}
    />
  ) : null;
  // What the driver pointed at in the preview goes with their next message.
  const pointed = team && drives && team.preview.window.pointed ? { element: team.preview.window.pointed, onDismiss: team.preview.onDismissPointed } : undefined;
  const previewChat = chat?.writing && !chat.mainIsRead && props.previewProposals ? chat : undefined;
  const previewAgentSheet = tab === 'preview' && previewAgentOpen && previewChat
    ? <PaneSlot ref={setPreviewAgentSlot} />
    : null;
  /** One assistant at a time: a side chat, or the Preview's agent, which the Preview renders into this slot. Beside the work it has the place of the chat. */
  const sidePanel = askPanel
    ? { label: 'Side chat', element: askPanel }
    : previewAgentSheet ? { label: 'Preview agent', element: previewAgentSheet } : undefined;
  // The first line carries what the task offers from every view but the Overview, whose step holds it, and the agent's request
  // where its chat is not seen. Review has its own review step and request.
  /** Review's request lies on the field of the chat while the two stand beside each other. */
  const asksReview = tab === 'review' && chatSeen && drives;
  const finishStep = drives && (nextAction.primary?.id === 'commit' || nextAction.primary?.id === 'mark-done') ? nextAction.primary : undefined;
  const moveToReview = awaitingMoveToReview ? nextAction.primary : undefined;
  const titleRowSteps: HeadAction[] = tab === 'overview' || !drives ? [] : [
    ...(tab === 'review' ? [] : headActions),
    // Its request lies on the field, so what finishes the task without one stands in the head of the Review.
    ...(asksReview && !reviewPlan.queued && finishStep ? [{ label: finishStep.label, ...nextActionState(finishStep.id), onClick: () => onNextAction(finishStep.id) }] : []),
    ...(moveToReview ? [{ label: moveToReview.label, ...nextActionState(moveToReview.id), onClick: () => onNextAction(moveToReview.id) }] : [])
  ];
  const titleRowRequest = Boolean(pendingInteraction) && !chatSeen && tab !== 'overview' && tab !== 'review';

  const previewAgentStep = tab === 'preview' && previewChat ? (
    <IconButton ref={previewAgentToggleRef} icon="side-chat" label="Preview agent" busy={!previewAgentOpen && Boolean(detail?.runs.some((agentRun) => agentRun.mode === 'PREVIEW' && isActiveRunStatus(agentRun.status)))} opens={previewAgentOpen} onPress={() => {
      if (!previewAgentOpen) { setSideChatId(undefined); setWhole(false); }
      changePreviewAgentOpen(!previewAgentOpen, true);
    }} />
  ) : null;
  // In words what can be done now, in the head of what it is about.
  const words = <>
    {titleRowSteps.map((action) => (
      <Button key={action.label} state={action.state} busy={action.busyLabel} held={action.disabled ? action.title : undefined} disabled={action.disabled} onPress={action.onClick}>{action.label}</Button>
    ))}
  </>;
  const steps = <>
    {titleRowRequest ? goToRequestButton : null}
    {tab === 'agent' ? words : null}
    {covers ? previewAgentStep : null}
    {askAvailable && !(covers && tab === 'preview') ? (
      <IconButton ref={sideToggleRef} icon="side-chat" label="Side chat" opens={Boolean(sideChatId)} onPress={() => (sideChatId ? setSideChatId(undefined) : openAsk())} />
    ) : null}
    {menu('strip', taskSubject)}
  </>;
  const name = { title: taskName.title, field: taskName.field(false), ...(taskName.onRename ? { onRename: taskName.onRename } : {}) };
  const notices = <>
    {error ? <Notice>{error}</Notice> : null}
    {teamStepErrors}
    {/* The steps of the first line say why they failed under it. */}
    {titleRowSteps.flatMap((step) => step.state?.error ?? []).map((failure) => <ActionError key={failure.message} error={failure} />)}
  </>;
  const strip = (
    <TitleRow {...name} {...(!covers && props.headingRef ? { titleRef: props.headingRef } : {})}
      // While its runner is away the first line says so, in the words under the title.
      place={runnerWords.length ? runnerPlace : null}
      steps={steps} door={tab === 'agent' ? <WorkDoor ref={door} open={false} onPress={toggleWork} /> : null} />
  );

  return <>
    <Page ref={detailRootRef} strip={strip} fills notice={covers ? null : notices}
      over={sidePanel && beside ? <CoveringPane>{sidePanel.element}</CoveringPane>
        // Docking or floating as the window changes moves the panel at once; closing it, it leaves.
        : <Presence key={String(sidePanelLayout.docked)}>{sidePanel && tab === 'agent' && !sidePanelLayout.docked ? <FloatingPane>{sidePanel.element}</FloatingPane> : null}</Presence>}>
          {chat && detail ? <ChatView
            key={task.id} detail={detail} chatId={task.id} host={chat} label="Conversation with the agent" seen={chatSeen} focusToken={chatFocus} onSideChat={() => openAsk()}
            {...(chatOrigin ? { cameFrom: { title: chatOrigin.title, ...(props.onOpenTask ? { onOpen: () => props.onOpenTask!(chatOrigin.chatId) } : {}) } } : {})}
            {...(props.earlier ? { earlier: props.earlier } : {})} {...(props.summaryRunIds ? { summaryRunIds: props.summaryRunIds } : {})}
            empty={<TaskStart task={task} attachments={props.attachments} {...(chat.readAttachment ? { onReadAttachment: chat.readAttachment } : {})}
              {...(worktree?.setup ? { setup: { setup: worktree.setup, ...(drives && props.onRunWorktreeSetup ? { onRun: (intent: 'RUN' | 'SKIP') => props.onRunWorktreeSetup!(task.id, intent) } : {}) } } : {})}
              // The Overview beside it leads with the same step.
              {...(connectAgent && tab !== 'overview' ? { connect: connectAgent } : {})}
              {...(primaryAction && drives && !setUpFor && tab !== 'overview' ? { action: {
                label: primaryAction.label, busyLabel: 'Starting…', disabled: primaryAction.disabled || (primaryAction.startsTurn && props.agentsReading) || reviewActionsPaused || Boolean(primaryAction.held ?? repositoryHeld ?? setupHeld),
                ...(primaryAction.held ?? repositoryHeld ?? setupHeld ? { reason: primaryAction.held ?? repositoryHeld ?? setupHeld } : {}),
                state: review.state('start'), onClick: () => void review.run(() => primaryAction.onClick(), 'start')
              } } : {})} />}
            {...(asksReview && reviewPlan.queued && hasActionableReviewSource && !evidenceGitSnapshotIsHistorical ? { asks: <AskSlot ref={setAsksSlot} /> } : {})}
            above={pointed ? <PointedContext pointed={pointed.element} onDismiss={pointed.onDismiss} /> : undefined}
            {...(pointed ? { quoted: { wrap: (text: string) => withPointedElement(text, pointed.element), onSent: pointed.onDismiss } } : {})}
            {...(!drives && readerSteps ? { foot: driveBar(readerSteps) } : {})}
          /> : <Text block tone="quiet">The chat is not shown to you.</Text>}
    </Page>
    <Presence>{tab === 'agent' ? null : (
      <TaskWork view={tab} requests={Boolean(team)} layout={work} whole={wide} name={{ ...name, ...(covers && props.headingRef ? { ref: props.headingRef } : {}) }} shut={shut}
        fills={tab !== 'overview' && tab !== 'debug'} notice={covers ? notices : null} steps={<>{words}{covers ? steps : previewAgentStep}</>}
        onView={(next) => {
          if (next === 'review') setEvidenceGitSnapshotId(undefined);
          // Debug took the room for itself.
          if (tab === 'debug') setWhole(false);
          setTab(next);
        }}
        {...(tab === 'review' && reviewFullScreen ? {} : { onWhole: setWhole })} onClose={toggleWork}
        over={<Presence>{sidePanel && covers ? <FloatingPane>{sidePanel.element}</FloatingPane> : null}</Presence>}>
        {/* The step and the request turn on what was said on the pull request and in the issue. */}
        {tab === 'overview' && (remoteReading || feedbackReading) ? <OverviewSkeleton /> : tab === 'overview' ? (
          <NowTitle.Provider value={nowTitle}>
            {/* The story: the step the task needs now, what was asked, what came of it. */}
            <Stack gap="sections" label="Current work">
                {decision}
                {/* While requests hold the panel, finishing's step waits right under it, quieter. */}
                {decisionOwner === 'requests' && finishSectionVisible && drives ? finishing('section') : null}
                {/* What the last completed turn left behind: one that was stopped after it takes nothing away. */}
                {resultRun ? <CompletedChangeSummaryPanel run={resultRun}
                  capturePending={props.postRunEvidencePendingRunIds?.includes(resultRun.id)} gitSnapshots={gitSnapshots} leftOut={gitSnapshot?.leftOut} artifacts={props.artifacts}
                  onViewDiff={(snapshotId) => { setEvidenceGitSnapshotId(snapshotId); setTab('review'); }} /> : null}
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

              {prRecord ? (
                <PullRequestRecord
                  view={prRecord}
                  refresh={prStatus.canRefresh ? {
                    updated: prStatus.refreshedLine ? `Updated ${prStatus.refreshedLine}` : undefined,
                    disabled: prActionState.refreshDisabled,
                    reason: prActionState.refreshReason,
                    state: prReadState,
                    ...(prReadError && readByPage ? { failed: prReadError.message } : {}),
                    onRefresh: () => readPullRequest()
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
              {checkout && worktree?.status === 'PRESENT' ? (
                <ApplicationPreviewOverview key={task.id} taskId={task.id} onOpen={() => setTab('preview')} />
              ) : team && teamPreviewButtons ? (
                // A runner task's preview, as its runner answers, opened in this client's window.
                <ApplicationPreviewOverview key={task.id} taskId={task.id} onOpen={() => setTab('preview')}
                  runner={{ online, ...(away ? { away } : {}), state: team.entry.preview.state }}
                  window={{ ...teamPreviewButtons, onOpen: team.preview.onOpen, onPoint: team.preview.onPoint }} />
              ) : null}
              {asked ? <OverviewRequest source={remoteSource} snapshot={remoteSnapshot} linked={remoteSource.kind !== 'PULL_REQUEST'}
                sourceTitle={remoteSource.title !== task.title ? remoteSource.title : undefined} /> : null}
              {ways}
              <TaskActivityPanel view={overviewActivity} variant="overview" over={<TaskStages steps={lifecycle} />} {...(team ? { nameOf: named } : {})} />
            </Stack>
          </NowTitle.Provider>
        ) : null}

        {tab === 'preview' ? <TaskPreviewPanel key={task.id} taskId={task.id} projectName={props.repository?.name}
          controls={runsPreview({ owner: checkout, driving: drives }, facts.previewApproval)}
          {...(team ? { runner: { online, ...(away ? { away } : {}), state: team.entry.preview.state }, onOpenApp: team.preview.onOpen } : {})}
          {...(team && teamPreviewButtons ? { window: { ...teamPreviewButtons, onOpen: team.preview.onOpen, onPoint: team.preview.onPoint } } : {})}
          worktree={worktree} worktreePending={props.worktreePreparationPending} onModalOpenChange={setPreviewModalOpen}
          {...(props.onRestoreWorktree ? { onRestoreWorktree: () => props.onRestoreWorktree?.(task.id) } : {})}
          {...(props.onPrepareWorktree ? { onPrepareWorktree: async () => { await props.onPrepareWorktree?.(task.id); } } : {})}
          {...(checkout ? { onReconnectCheckout: () => setExistingWorkModal('reconnect') } : {})}
          onTaskAgent={drives && chat ? writeToAgent : undefined}
          {...(previewChat && detail ? { agent: { host: previewChat, detail } } : {})} proposalSource={props.previewProposals}
          agentHost={{
            open: previewAgentOpen,
            onOpenChange: changePreviewAgentOpen,
            slot: previewAgentSlot,
            docked: beside,
            autoFocus: previewAgentFocus,
            toggleRef: previewAgentToggleRef
          }} /> : null}

        {tab === 'review' ? (
          <ReviewWorkspace
            key={task.id}
            taskId={task.id}
            onFullScreenChange={setReviewFullScreen}
            narrow={(covers ? work.room : work.width) < REVIEW_LIST_ROOM}
            {...(asksReview ? { asksAt: asksSlot } : {})}
            changesSince={reviewChangesSince}
            review={reviewGate.status === 'NOT_RUN' ? undefined : {
              status: effectiveReviewGateStatus(reviewGate), reviewedAt: reviewRun?.endedAt ?? reviewGate.updatedAt, runId: reviewGate.runId,
              reviewedTreeSha: reviewGate.reviewedTreeSha, working: Boolean(activeImplementationRun),
              ...(reviewFailure ? { failure: reviewFailure.words } : {}), ...(reviewFailureStep ? { failureStep: { label: reviewFailureStep.label, onPress: reviewFailureStep.onClick } } : {})
            }}
            walkthrough={reviewGate.walkthrough ? { state: reviewGate.walkthrough, view: walkthroughView, author: reviewerName } : undefined}
            findings={reviewFindingViews}
            currentDiffArtifactId={evidenceGitSnapshot?.diffArtifactId}
            gitSnapshotId={evidenceGitSnapshot?.id}
            leftOut={gitSnapshot?.leftOut}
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
              // The chat beside it says both.
              asked: chatSeen || requestRepeatsTitle(task) ? undefined : task.prompt,
              report: resultReport && !chatSeen ? { author: runtimeName, text: plainProse(resultReport) } : undefined,
              // One that failed said nothing.
              reviewer: reviewGate.status !== 'NOT_RUN' && reviewGate.status !== 'FAILED' ? {
                author: [reviewerName, reviewRun?.observedSettings?.model ?? reviewRun?.requestedSettings.model].filter((part): part is string => Boolean(part)),
                summary: reviewGate.result?.summary ?? reviewGate.summary
              } : undefined,
              // The answers to the last request stay until the next review reads them.
              round: reviewRound ? {
                key: reviewRound.messageId,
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
            finish={finishStep ? {
              label: finishStep.label,
              disabledReason: nextActionState(finishStep.id).disabled ? nextActionState(finishStep.id).title : undefined,
              state: nextActionState(finishStep.id).state,
              onRun: () => onNextAction(finishStep.id)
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
                taskId: task.id, reviewRunId: reviewRound.reviewRunId, messageId: reviewRound.messageId, item, kind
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
              label: runFailure?.title ?? nextAction.title,
              action: 'Go to agent',
              onOpen: showChat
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
            revert={drives && worktree?.ownership === 'MANAGED' && worktree.status === 'PRESENT' && !['DONE', 'CANCELED', 'ARCHIVED'].includes(task.workflowPhase)
              && props.onRevertChange && props.onUndoRevert && gitSnapshot ? {
                ...(activeImplementationRun ? { held: 'The agent works' } : reviewIsRunning ? { held: 'The review runs' } : {}),
                onRevert: (input) => props.onRevertChange!({ ...input, taskId: task.id, gitSnapshotId: gitSnapshot.id }),
                onUndo: (id) => props.onUndoRevert!({ taskId: task.id, id })
              } : undefined}
            onAskAboutDiscussion={askAvailable ? (discussionId) => openAsk({ kind: 'THREAD', discussionId }) : undefined}
            resolvedFindings={reviewIsCurrent ? reviewGate.result?.resolvedFindings : undefined}
            runReview={hasActionableReviewSource && drives && reviewGate.status !== 'RUNNING' ? {
              label: reviewGate.status === 'NOT_RUN' ? 'Run review' : 'Run review again',
              disabledReason: away ?? props.reviewDisabledReason ?? (reviewActionsPaused ? reviewActionPauseTitle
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
          <Stack label="Debug">
            {awaitingMoveToReview && drives ? (
              <NextActionPanel model={nextAction} requirements={[]} onAction={onNextAction} actionState={nextActionState} placement="task" />
            ) : null}
            <TaskActivityPanel
              view={debugActivity}
              variant="debug"
              rawEvents={props.events}
              {...(team ? { nameOf: named } : {})}
            />
            <TaskHealthFindings findings={task.projection.findings} />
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
              session={sessions.find((candidate) => candidate.id === run?.sessionId)}
              usageSnapshots={props.usageSnapshots}
              settingsObservations={props.settingsObservations}
              runtimeState={props.runtimeState}
              server={props.server}
              {...(props.onUpdateAgentNativeSession ? { onUpdateNativeSession: props.onUpdateAgentNativeSession } : {})}
              {...(away ? { held: away } : {})}
            />
            <InteractionAuditPanel interactions={interactions} sessions={sessions} />
          </Stack>
        ) : null}
      </TaskWork>
    )}</Presence>

      <Presence>{existingWorkModal && worktree && props.onListExistingWorktrees ? (
        <ExistingWorkModal key={`${task.id}:${existingWorkModal}`} mode={existingWorkModal} worktree={worktree}
          onListCheckouts={props.onListExistingWorktrees}
          onCancel={() => setExistingWorkModal(undefined)} fallbackReturnFocusRef={detailRootRef}
          onSubmit={async (value) => {
            if (existingWorkModal === 'instruction') await tell(value);
            else if (existingWorkModal === 'comparison') await props.onUpdateWorktreeComparison?.(task.id, value);
            else await props.onReconnectWorktree?.(task.id, value);
          }} />
      ) : null}</Presence>

      <Presence>{markDoneModal ? (
        <MarkDoneModal
          withIssues={markDoneModal === 'issues'}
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

      <Presence>{commitShown ? (
        <CommitDialog pending={commitShown.pending} before={commitShown.before} onCommit={(choice) => commitSeen(commitShown, choice)}
          onCancel={() => setCommitOf(undefined)} fallbackReturnFocusRef={detailRootRef} />
      ) : null}</Presence>

      <Presence>{draftPr && commitShown?.before !== 'draft' ? (
        <CreateDraftPrModal
          noun={prNoun}
          draft={draftPr}
          worktree={worktree}
          issueNumber={task.remoteSource?.kind === 'ISSUE'
            ? formatRemoteWorkNumber(task.remoteSource.provider, 'ISSUE', task.remoteSource.number)
            : undefined}
          commits={commitSummary(draftPrOf?.pending)}
          onShowCommit={() => { if (draftPrOf?.pending) setCommitOf({ taskId: task.id, before: 'draft', pending: draftPrOf.pending }); }}
          disabled={prActionState.createOrPushDisabled}
          disabledReason={prActionState.createOrPushReason}
          {...(attributionRows ? { attribution: attributionRows } : {})}
          {...(authorshipNotes?.length ? { notes: authorshipNotes } : {})}
          onChange={changeDraftPr}
          onCancel={() => setDraftPrOf(undefined)}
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

      <ReadOnOpen taskId={task.id} due={readsOnOpen} lastRead={pullRequest?.observedAt} onRead={() => readPullRequest(true)} />
    <Presence key={String(sidePanelLayout.docked)}>{sidePanel && tab === 'agent' && sidePanelLayout.docked ? <DockedPane layout={sidePanelLayout} label={sidePanel.label}>{sidePanel.element}</DockedPane> : null}</Presence>
  </>;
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
  reason,
  about,
  extraFacts = [],
  onAction,
  actionState,
  placement = 'slot',
  besidePrimary = [],
  extraActions = [],
  statesFacts = false
}: {
  model: NextActionModel;
  /** The step's title; the Overview passes the board card's word for the task. */
  title?: string;
  requirements: FinishRequirement[];
  /** State the review requirement too, when no review section on the page does. */
  showReviewFact?: boolean;
  /** Why the title says what it says: the one fact shown where there is one. */
  reason?: string;
  /** What the title leaves out. A fact that still needs something goes before it. */
  about?: string;
  /** Facts owned elsewhere that bear on these actions, such as a failed push. */
  extraFacts?: readonly SlotFact[];
  onAction(id: NextActionId): void;
  actionState(id: NextActionId): { disabled?: boolean; title?: string; state?: ActionState };
  placement?: 'task' | 'slot' | 'section';
  /** Steps owned elsewhere that stand next to the main one: another way to its end, or a push that waits too. */
  besidePrimary?: readonly SlotAction[];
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
  // Run agent review, when it leads, already says there is no review. One fact at most, an unresolved
  // one first. Where the title is a finding, its line says so, and only an unresolved fact stands beside it.
  const statesReview = showReviewFact && model.primary?.id !== 'run-review';
  const facts: SlotFact[] = reason ? [{ text: reason }] : placement === 'section' && !statesFacts ? [] : [
    ...requirements
      .filter((requirement) => statesReview || requirement.label !== 'Review')
      .map((requirement) => ({
        text: requirement.fact,
        tone: requirement.unresolved ? requirement.tone : undefined
      })),
    ...extraFacts
  ].filter((fact) => fact.text !== title && (!about || fact.tone)).sort((a, b) => Number(Boolean(b.tone)) - Number(Boolean(a.tone))).slice(0, 1);
  if (about && !reason && (placement !== 'section' || statesFacts)) facts.unshift({ text: about });
  const choices = {
    primary: model.primary ? toAction(model.primary) : undefined,
    // Ways forward first; marking done despite open evidence is the override, under More.
    secondary: [
      ...besidePrimary,
      ...model.secondaries.filter((choice) => !isMarkDone(choice.id)).map(toAction),
      ...extraActions,
      ...model.secondaries.filter((choice) => choice.id === 'mark-done').map(toAction)
    ],
    overrides: model.secondaries.filter((choice) => choice.id === 'mark-done-anyway').map(toAction)
  };
  if (placement === 'slot') return <StepCard title={title} facts={facts} factsLabel="Finish requirements" {...choices} />;
  // As a section its name says it; the title would restate the step card.
  if (placement === 'section') return <StepSection title="Finishing" label="Finish requirements" facts={facts} {...choices} />;
  const { steps, errors } = stepsOf(choices);
  return (
    <Stack gap="items" label="Next action">
      <Line end={<Steps side="end">{steps}</Steps>}><Text>{title}</Text></Line>
      {errors}
    </Stack>
  );
}

/** Steps that stand on the page beside the step card: its facts, then the steps, none of them the page's main one. */
function StepSection({ title, facts, label, ...choices }: { title: string; facts: readonly SlotFact[]; label: string } & Parameters<typeof stepsOf>[0]) {
  const { steps, errors } = stepsOf(choices, true);
  return (
    <Section title={title}>
      <Stack gap="items">
        <StepFacts facts={facts} label={label} />
        {steps ? <Steps>{steps}</Steps> : null}
        {errors}
      </Stack>
    </Section>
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
    <Group title="Task health" steps={<Text role="note">{findings.length}</Text>}>
      <List>{sorted.map((finding, index) => <HealthFinding key={finding.id} finding={finding} open={index === 0} />)}</List>
    </Group>
  );
}

function HealthFinding({ finding, open }: { finding: Finding; open: boolean }) {
  const view = describeHealthFinding(finding);
  return (
    <OpenRow begins={open} name={view.title} note={<Text role="code">{view.meta}</Text>}
      end={<State tone={inkOf(healthFindingTone(finding.severity))}>{humanizeEnum(finding.severity)}</State>}>
      <Text block tone="quiet">{view.detail}</Text>
    </OpenRow>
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
  const start = { label: 'Start work', startsTurn: true, ...held };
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

  // The first message makes the worktree on the default base; the task menu chooses another base first (Choose base…).
  if (startPreparesWorktree(input.task, input.worktree)) {
    return { ...start, onClick: (request) => input.onStart(input.task.id, request) };
  }

  if (input.worktree?.status === 'PRESENT' && canStartRun(input.task)) {
    return { ...start, onClick: (request) => input.onStart(input.task.id, request) };
  }

  return undefined;
}

/**
 * The task's Preview: its panel, with the proposal its Preview conversation left, read from the
 * task's host only while the Preview shows. Nothing else on the page uses it.
 */
function TaskPreviewPanel({ proposalSource, ...props }: Omit<ComponentProps<typeof ApplicationPreviewPanel>, 'proposals'> & {
  proposalSource?: PreviewProposalSource;
}) {
  const proposals = usePreviewProposalActions(proposalSource, props.taskId);
  return <ApplicationPreviewPanel {...props} {...(proposals ? { proposals } : {})} />;
}
