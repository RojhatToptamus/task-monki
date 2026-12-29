import type { PreviewStatus } from 'previewhost';
import type { AgentExecutionPolicyPreset, AgentExecutionSettings } from '../../shared/agent';
import type { ApplicationPreviewInstance, ApplicationPreviewSnapshot, PreviewConfigurationFile } from '../../shared/applicationPreview';
import type { Bot, BotUpdate } from '../../shared/bot';
import type { AgentFacts } from '../../shared/botAgents';
import type { ChatMessage, ChatRequest, ResendChatMessageRequest, SendChatMessageRequest, StopChatRequest, UpdateChatRequest } from '../../shared/chat';
import type {
  AppUpdateEvent, CancelRunRequest, CreateDeliveryCommitRequest, CreatePullRequestRequest, CreateTaskRequest, GitSnapshotRecord, PullRequestSnapshotRecord,
  InteractionRequestRecord, RefreshEvidenceRequest, RefreshGitHubRequest, RemoveWorktreeRequest, Repository, RespondToInteractionRequest, RunRecord, StartReviewRequest, Task, TransitionTaskRequest
} from '../../shared/contracts';
import type { BotOperations } from '../../shared/host/operations';
import type {
  MarkPullRequestReadyRequest, MergePullRequestRequest, MergePullRequestUpdateRequest, PullRequestCheckLog, PullRequestMergeOptions, PullRequestUpdate,
  ReadPullRequestCheckLogsRequest, ReadPullRequestMergeOptionsRequest
} from '../../shared/pullRequestActions';
import type { PreviewRunPart } from '../../shared/previewRun';
import type { ListRemoteWorkRequest, RemoteChange, RemoteWorkKind, RemoteWorkListing, RemoteWorkSnapshot } from '../../shared/remoteWork';
import type { PageBrowser } from '../browser/AgentBrowserRuntime';
import type { ChatMessageOrigin } from '../chat/ChatService';
import type { ApplicationPersistence } from '../storage/sqlite/ApplicationPersistence';

/** The homes in which an agent keeps what it noted: the person's own first, then one for each connection. */
export interface AgentHomes {
  claude: string[];
  codex: string[];
}

/** The state of the checks at one commit of a project's default branch. */
export interface BranchChecks {
  commit: string;
  state: 'PASSED' | 'FAILED' | 'RUNNING';
  /** The names of those that failed. */
  failed: string[];
}

/** A running preview that a bot can look at, or why there is none. `started`: nothing ran there before the look. */
export type LookPreview =
  | { kind: 'RUNS'; attemptId: string; url: string; startedAt: string; routes: Record<string, string>; started?: true }
  | { kind: 'NOT_YET'; why: 'NO_CONFIGURATION'; words: string }
  | { kind: 'NOT_YET'; why: 'NEEDS_PERSON' | 'FAILED'; words: string }
  /** Only the yes of the person is missing: `key` names the configuration (`previewKey`), and `runs` is all that it runs. */
  | { kind: 'NOT_YET'; why: 'NOT_APPROVED'; words: string; key: string; runs: PreviewRunPart[] };

/** A preview and what it left, with no secret in it. `attempt`: its last run. `current`: whether it was built from the files as they are now, where the app knows that. */
export interface PreviewReport {
  snapshot: ApplicationPreviewSnapshot;
  attempt?: NonNullable<PreviewStatus['latest']>;
  file?: PreviewConfigurationFile;
  current?: boolean;
  /** What a start still needs from the person. */
  needs?: string[];
  /** The end of its log, of the service that failed where one did. */
  log?: { source?: string; text: string; whole: boolean };
}

/** New work of a bot. `reads`: a chat that changes nothing, which can be without a project. */
export type BotTaskRequest = Omit<CreateTaskRequest, 'repositoryId' | 'creationToken'> & { creationToken: string; repositoryId?: string; reads?: true };

/** An agent as the app knows it now, on the account that new work of it runs with. */
export interface AgentReading extends Omit<AgentFacts, 'limit'> {
  connectionId: string;
  presets: AgentExecutionPolicyPreset[];
  /** The presets that a model lacks, by the model's id. */
  lacks: Record<string, string[]>;
}

/** What a bot does in the app, by the same methods as a press of the person. */
export interface BotWorkPort {
  /** Makes a task without a turn. `lead` stores who leads it in the same step, so one is never there without the other. A repeat with the same token makes no second one. */
  createBotTask(input: BotTaskRequest, lead?: (task: Task) => Promise<void>): Promise<Task>;
  /** Copies files that the person gave to one chat, for a message to another. Answers with the draft that holds them. */
  copyFiles(attachmentIds: readonly string[]): Promise<string>;
  sendChatMessage(input: SendChatMessageRequest, origin: ChatMessageOrigin): Promise<ChatMessage>;
  /** Puts words into the turn that runs, where its agent takes them now, and says whether it did. They never open a turn. */
  tellRunningTurn(input: Pick<SendChatMessageRequest, 'taskId' | 'id' | 'text'>, origin: ChatMessageOrigin): Promise<boolean>;
  /** Takes back a message that no agent has yet. */
  takeBack(input: { taskId: string; id: string }): Promise<void>;
  stopChat(input: StopChatRequest): Promise<void>;
  /** Stops a run that is no turn of a chat, such as a review. */
  cancelRun(input: CancelRunRequest): Promise<void>;
  updateChat(input: UpdateChatRequest, origin?: Pick<ChatMessageOrigin, 'fromBot'>): Promise<void>;
  /** What was held goes out. */
  resumeChat(input: ChatRequest): Promise<void>;
  /** The agents of this computer. `models`: the one whose list of models is read first, where nobody asked it yet. */
  readAgents(models?: string): Promise<AgentReading[]>;
  resendChatMessage(input: ResendChatMessageRequest): Promise<void>;
  startReview(input: StartReviewRequest, origin: { botId: string }): Promise<RunRecord>;
  /** Whether a review may take a free place now, before the person's chats and what a task waits for. */
  hasPlaceForReview(): Promise<boolean>;
  removeWorktree(input: RemoveWorktreeRequest): Promise<unknown>;
  transitionTask(input: TransitionTaskRequest): Promise<Task>;
  /** Ends a turn whose agent may do something else now. The chat goes on with what waits, or with a word to continue under `id`. */
  startOver(input: { taskId: string; id: string }, origin: Pick<ChatMessageOrigin, 'fromBot'>): Promise<void>;
  /** Whether this agent has a reviewer of its own, for one of its models at least. */
  hasReviewer(agent: string): Promise<boolean>;
  /** This access with the agent's own reviewer in the person's place, or nothing where it has none for this model. */
  reviewedAccess(settings: AgentExecutionSettings): Promise<AgentExecutionSettings | undefined>;
  /** `by`: the app answers by a right that the person gave, and not the person. */
  respondToInteraction(input: RespondToInteractionRequest, by?: InteractionRequestRecord['answeredBy']): Promise<unknown>;
  createDeliveryCommit(input: CreateDeliveryCommitRequest): Promise<GitSnapshotRecord>;
  /** Pushes the last commit and opens a draft, or brings it to the one that is open. `still` is asked right before each of the two and stops it by throwing. */
  createPullRequest(input: CreatePullRequestRequest, still?: () => Promise<void>): Promise<PullRequestSnapshotRecord>;
  markPullRequestReady(input: MarkPullRequestReadyRequest): Promise<PullRequestSnapshotRecord>;
  /** `whole`: fails where the comments could not all be read. */
  refreshGitHub(input: RefreshGitHubRequest, whole?: boolean): Promise<PullRequestSnapshotRecord | undefined>;
  readPullRequestMergeOptions(input: ReadPullRequestMergeOptionsRequest): Promise<PullRequestMergeOptions>;
  readPullRequestCheckLogs(input: ReadPullRequestCheckLogsRequest): Promise<PullRequestCheckLog[]>;
  mergePullRequestUpdate(input: MergePullRequestUpdateRequest): Promise<PullRequestUpdate>;
  /** `origin`: the bot that merges by a right of its own. The records tell its merge from a press of the person by this. `still` is asked right before the merge and stops it by throwing. */
  mergePullRequest(input: MergePullRequestRequest, origin?: { botId: string }, still?: () => Promise<void>): Promise<PullRequestSnapshotRecord>;
  /** Whether the pull request holds the newest commit of its base, as the Git host has it now. */
  holdsNewestBase(input: { taskId: string }): Promise<boolean>;
  listRemoteWork(input: ListRemoteWorkRequest): Promise<RemoteWorkListing>;
  /** One issue or pull request with its newest comments, open or not. */
  readRemoteWork(input: { repositoryId: string; kind: RemoteWorkKind; number: number }): Promise<RemoteWorkSnapshot>;
  /** What a pull request changes, by the Git host's own diff. */
  readPullRequestChange(input: { repositoryId: string; number: number }): Promise<RemoteChange>;
  /** How many issues are open on the Git host, with this label or in all; nothing where there is no host. */
  countIssues(repositoryId: string, label?: string): Promise<number | undefined>;
  /** Where a project's default branch stands: as its Git host has it with `fresh`, else as this computer knows it. No branch of the person moves. */
  defaultTip(repositoryId: string, fresh?: boolean): Promise<{ branch: string; commit: string }>;
  /** Asks Git about a folder of the app or of a project. The arguments are a list that no shell reads, no hook runs, and Git ends by itself after ten seconds. */
  readGit(folder: string, args: readonly string[]): Promise<string>;
  /** Nothing where the project has no checks that the app can read. */
  branchChecks(repositoryId: string, commit?: string): Promise<BranchChecks | undefined>;
  /** Reads the files of a task as they are now into its records. */
  refreshEvidence(input: RefreshEvidenceRequest): Promise<GitSnapshotRecord>;
  /**
   * The page of a task's files as they are now. `may`: the app may start the preview for it, if the person approved it
   * before. `approved`: the person says yes to the configuration with this key now, which counts as their approval of it.
   */
  previewForLook(taskId: string, may: boolean, signal: AbortSignal, approved?: string): Promise<LookPreview>;
  /** What the app knows of the preview of a task, with the end of its log. It starts and stops nothing. Nothing where the task has no files of its own. */
  previewReport(taskId: string): Promise<PreviewReport | undefined>;
  /** Words from outside without what looks like a secret in them. */
  withoutSecrets(text: string): Promise<string>;
  /** Every preview that ran since the app was opened, with its task. */
  listApplicationPreviews(): Promise<ApplicationPreviewInstance[]>;
  /** Opens a page of a task in the person's browser, by their press. What started for it is theirs from then on. */
  tryTask(input: { taskId: string; path: string }, signal: AbortSignal): Promise<{ url: string; opened: boolean } | Extract<LookPreview, { kind: 'NOT_YET' }>>;
  /** Whether the preview of a task serves its files as they are now. It only reads, so no press of the person waits for it or is refused. */
  servesFiles(taskId: string): Promise<boolean>;
  /** Whether that attempt of a preview still serves its page. */
  servesLook(attemptId: string): Promise<boolean>;
  /** Ends a preview that a look started. */
  endLook(taskId: string, attemptId: string): Promise<void>;
  /** The bots' own checkout of a project, on `commit` of its default branch and set up as the person saved it. Answers with its task. */
  lookCheckout(repositoryId: string, base: { branch: string; commit: string }, signal: AbortSignal): Promise<string>;
}

/** The browser that looks at pages, or why there is none: it is not downloaded yet, or its maker has none for this system. `runs`: its download is under way. */
export type LookBrowser = { pages: PageBrowser } | { missing: 'DOWNLOAD'; bytes: number; runs?: true } | { missing: 'SYSTEM' };

export type DeleteTalkWrite = (deleteTalk: () => Promise<void>) => Promise<void>;

/** What the host does for the turns of the bots themselves. */
export interface BotVoicePort {
  noProject(): Promise<Repository>;
  /** The first connected agent that can speak for a bot, with a medium effort where it has one; none where no agent can. */
  voice(): Promise<AgentExecutionSettings | undefined>;
  /** Ends a turn that is not over by itself. What waits behind it goes on. */
  endTurn(runId: string): Promise<void>;
  /** How much of the fullest limit of the agent is used, in percent, that speaks in this chat. Nothing where it does not say. */
  used(taskId: string): Promise<number | undefined>;
  /** Every chat with words that wait and are not held looks again. */
  goOn(): void;
  /** Ends the turn of a bot's chat and deletes the chat. `write` stores that, together with the end of the bot. */
  deleteTalk(taskId: string, write: DeleteTalkWrite): Promise<void>;
}

export type BotStores = Pick<ApplicationPersistence, 'database' | 'tasks' | 'agentRuntime' | 'bots' | 'settings'>;

/** What each part of the bots works with. */
export interface BotHost {
  stores: BotStores;
  work: BotWorkPort;
  voice: BotVoicePort;
  /** Where the person's agents keep their notes. */
  agentHomes(): Promise<AgentHomes>;
  browser(): LookBrowser;
  /** Starts the download of it, or joins the one under way. `download.updated` says how it goes and that it ended. */
  downloadBrowser(): Promise<void>;
  onEvent(listener: (event: AppUpdateEvent) => void): () => void;
  changed(update: BotUpdate): void;
  /** Whether work can go on without the person now, so that the computer stays awake for it. */
  keepAwake(on: boolean): void;
  log(line: string): void;
  now(): Date;
}

/** One concern of the bots. `BotService` serves its operations, starts it after the host recovered, and stops it. */
export abstract class BotPart {
  readonly operations: Partial<BotOperations> = {};
  constructor(protected readonly host: BotHost) {}
  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  /** The person turned the bot off. Its rights ended before. */
  async off(_bot: Bot): Promise<void> {}
}
