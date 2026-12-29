import { randomUUID } from 'node:crypto';
import type { AgentExecutionSettings } from '../../shared/agent';
import { accessIn, carriedSettings, choiceMoved, isTurnUnderWay, waitingInOrder, type Chat, type ChatBlocker, type ChatMessage, type ChatPause } from '../../shared/chat';
import type { TurnChanges, TurnHandover } from '../../shared/turnFacts';
import type {
  AgentSessionRecord,
  GitSnapshotRecord,
  RunRecord,
  Task,
  TaskDetailSnapshot,
  TaskIteration,
  WorktreeRecord
} from '../../shared/contracts';
import type { AskSubject } from '../../shared/chat';
import { ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_TOTAL_BYTES } from '../../shared/attachments';
import { buildRemoteWorkContext, taskGoal, type AskSubjectContext } from '../../shared/promptTemplates';
import { parseRemoteWorkSnapshot } from '../../shared/remoteWork';
import { UserFacingError } from '../../shared/userFacingError';
import { HostError } from '../../shared/host/errors';
import { AgentMutationAmbiguousError, AgentRuntimeDeliveryError } from '../agent/AgentRuntimeAdapter';
import {
  TurnCapacityError,
  type AgentOrchestrator,
  type StartOrchestratedTurn
} from '../agent/AgentOrchestrator';
import { ConnectionRefusedError } from '../agent/AgentConnectionRefusal';
import { mergeRunSettings, withoutConnection } from '../app/AgentRunSettingsPolicy';
import type { ReadOnlySnapshotService } from '../git/ReadOnlySnapshotService';
import type { ReviewSnapshotStore } from '../git/ReviewSnapshotStore';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';
import { chatFiles, filesSaid, saidInChat } from './chatFiles';
import { chatRuns, readChatConversation, readHandoverFacts } from './chatConversation';
import {
  agentNameOf,
  appBlock,
  handoverBlock,
  messageText,
  referenceBlock,
  senderBlock,
  sideStandingRules,
  subjectBlock,
  talkStandingRules,
  taskStandingRules,
  type HandoverConversation
} from './chatPrompts';
import { placeFor, waitingAhead, type PlaceFor } from './placeOrder';
import { ChatDeliveryUnknown, ChatJoinRefused, ChatStartDeferred, reasonOf, type ChatTurnPort, type ChatTurnState } from './ChatService';

/** What a side chat adds of its own: the Preview's rules, its defaults and the state its agent begins from. */
export interface SideChatKind {
  standingRules(folder: string): string;
  defaultSettings?(): AgentExecutionSettings;
  /** The app's own block after a message. */
  state?(worktree: WorktreeRecord): Promise<string>;
}

/** The words of a turn in a bot's chat. */
export interface BotTurnWords {
  /** The rules that a session begins with. */
  rules: string;
  /** The session goes on. Otherwise a new one begins with the words. */
  goesOn: boolean;
  prompt: string;
  /** The words for a new session, for where the agent lost the old one. */
  newSession(): Promise<string>;
}

/** What the turns of the bots begin with. Their records hold it, so any session can be thrown away. */
export interface BotTurnPort {
  /** `session`: the one of the last turn, where its agent could go on in it. */
  words(input: { botId: string; message: ChatMessage; detail: TaskDetailSnapshot; session?: AgentSessionRecord }): Promise<BotTurnWords>;
  /**
   * What the app adds for the bot of a task, or nothing where it has none: with a message who wrote it and what changed
   * since, and without one what every session of the task begins with.
   */
  along(input: { taskId: string; message?: ChatMessage }): Promise<string>;
  /**
   * What the next turn of a task may do beyond its own access, by a right that the person gave its bot. It holds for
   * this turn alone and is written nowhere but in the turn. Nothing where it stays as it is.
   */
  lend(input: { taskId: string; runId: string; settings: AgentExecutionSettings }): Promise<{ settings: AgentExecutionSettings; words?: string } | undefined>;
}

export interface ChatTurnsOptions {
  store: SqliteTaskStore;
  agents: Pick<AgentOrchestrator, 'startTurn' | 'steerRun' | 'takesNextStep' | 'interruptRun' | 'endRun' | 'chatsBeside' | 'resolveRecoveryRunForReplacement' | 'workingTurns' | 'placesFor'>;
  copies: Pick<ReadOnlySnapshotService, 'prepare'>;
  trees: Pick<ReviewSnapshotStore, 'capture' | 'pinTurn'>;
  readArtifact(artifactId: string): Promise<string>;
  /** Runs `action` once nothing else changes the task, and never while the agents' programs change. */
  withTask<T>(taskId: string, label: string, action: () => Promise<T>): Promise<T>;
  /** Waits for an agent's program that is still being downloaded. */
  awaitProgram(runtimeId: string, connectionId: string | undefined): Promise<void>;
  /** Refuses an agent that is turned off, cannot run here, or cannot do what a chat that only reads is for. */
  assertAgent(runtimeId: string, reads?: ReadingChat): Promise<void>;
  /** The agent that answers in place of one that cannot do it; none where that one can, or no agent can. */
  agentInstead(runtimeId: string, reads: ReadingChat): Promise<AgentExecutionSettings | undefined>;
  /** Takes the task out of the archive, to the state it was archived from. */
  reopen(task: Task): Promise<Task>;
  /** Prepares a new worktree as its repository asks, before the first message works in it. */
  setUpWorktree(taskId: string, stopped: () => boolean): Promise<void>;
  /** The task's worktree, made or restored where it is missing. */
  prepareWorktree(task: Task): Promise<{ iteration: TaskIteration; worktree: WorktreeRecord }>;
  /** The files of a chat without a task: the repository as it is. */
  prepareRepository(task: Task): Promise<{ iteration: TaskIteration; worktree: WorktreeRecord }>;
  refreshEvidence(taskId: string): Promise<GitSnapshotRecord>;
  /** The last turn's own evidence, which the next one starts from. */
  settleLastTurn(runId: string): Promise<void>;
  leavesSession(sessionId: string, settings: AgentExecutionSettings): Promise<boolean>;
  subject(detail: TaskDetailSnapshot, subject: AskSubject): Promise<AskSubjectContext>;
  chatFacts(chatId: string): Promise<string | undefined>;
  preview: SideChatKind;
  /** Whether this agent may find, read and ask other chats; one that only `reads` here can be without the tools. */
  chatTools(runtimeId: string, reads: boolean): Promise<boolean>;
  /** The bots of this host, where it has any. */
  bots?: BotTurnPort;
  /** The chat's first turn began: its agent has these words. */
  firstTurnStarted(task: Task, run: RunRecord, words: string): void;
  /** When the last turn's agent said its limit ends, and whether it has to sign in again. */
  pauseAfter(run: RunRecord): Omit<ChatPause, 'at'>;
}

/** What a chat that never changes files asks of its agent. */
type ReadingChat = 'READING_CHAT' | 'PREVIEW_AGENT' | 'BOT';

/** How a session begins that is not the one of the chat's last turn. */
type Beginning = 'NEW' | 'WENT_BACK' | 'BECAME_TASK' | 'BRANCHED' | 'BRANCH_ALONE';

const WHY: Readonly<Record<Beginning, string>> = {
  NEW: 'This chat goes on in a new session. You had it before, without its memory now.',
  WENT_BACK: 'The person went back to this place in the chat. You go on from here, without what came after it.',
  BECAME_TASK: 'This chat has a task now, with a branch and files of its own. You go on from here.',
  BRANCHED: 'This chat was branched from another one and goes on by itself, with its own branch and files.',
  BRANCH_ALONE: 'This chat was branched from another one, which is gone with its words. It goes on by itself, with its own branch and files.'
};

/** What an agent whose memory was copied cannot know: where it works now, and that the files moved on without it. */
function copyPlace(worktree: Pick<WorktreeRecord, 'worktreePath' | 'branchName'>, beginning: Beginning): string {
  if (beginning === 'WENT_BACK') {
    return appBlock('The person went back to this place in the chat, and what came after it is gone. Files can differ from what you saw: read a file again before you change it.');
  }
  const folder = `Your folder is now ${worktree.worktreePath}, on the branch ${worktree.branchName}.`;
  return beginning === 'BECAME_TASK' ? appBlock(
    'This chat has a task now, so you can change files.', folder,
    'Read and change files only there. The folder that you read before is the person\'s own.'
  ) : appBlock(
    'This chat was branched from the one that you remember, and goes on by itself.',
    `${folder} It holds the files as they were at your last answer.`,
    'Read and change files only there. The folder that you worked in before belongs to the other chat.'
  );
}

const STOP_WAIT_MS = 30_000;
const STOP_RETRY_MS = 250;
/** A task's action while a turn starts: background work, because the host holds the message. */
export const START_LABEL = 'Starting the agent';

/**
 * Starts, joins and stops the turns of every chat. A main chat works in its task's worktree, which
 * is made at its first message. A side chat reads a copy of it, so neither waits for the other. A
 * chat without a task reads the repository. The words go to the agent as the person wrote them.
 */
export class ChatTurns implements ChatTurnPort {
  /** Chats the person started past the limit of agents at once. */
  private readonly beyondLimit = new Set<string>();

  constructor(private readonly options: ChatTurnsOptions) {}

  startBeyondLimit(chatId: string): void {
    this.beyondLimit.add(chatId);
  }

  async state(chat: Chat): Promise<ChatTurnState> {
    const work = await this.options.store.readChatWork(chat.taskId, chat.id);
    const { turn, ended } = work;
    return {
      ...(turn ? { turn } : {}),
      ...(ended ? { ended } : {}),
      asks: work.asks,
      takesNextStep: Boolean(turn) && chat.kind !== 'PREVIEW' && await this.options.agents.takesNextStep(turn!) &&
        !choiceMoved(chat.settings, turn!, await this.openedWith(turn!, chat)),
      ...await this.blocker(chat, work.review)
    };
  }

  private async openedWith(turn: RunRecord, chat: Chat): Promise<AgentExecutionSettings | undefined> {
    if (!chat.settings) return undefined;
    return (await this.options.store.listChatMessages(chat.id)).find((message) => message.runId === turn.id && !message.joined)?.settings;
  }

  private async blocker(chat: Chat, review: boolean): Promise<{ blocker?: ChatBlocker }> {
    if (chat.kind === 'MAIN' && review) return { blocker: { kind: 'REVIEW' } };
    if (this.beyondLimit.has(chat.id)) return {};
    const task = chat.kind === 'MAIN' ? await this.requireTask(chat.taskId) : undefined;
    const place = !task ? 'SIDE' : task.botId ? 'BOT' : 'WORK';
    const next = task && waitingInOrder(await this.options.store.listChatMessages(chat.id))[0];
    // A bot answers the person at once. Only what the app wakes it for waits.
    if (place === 'BOT' && !next?.wake) return {};
    const working = await this.options.agents.workingTurns(place);
    const free = this.options.agents.placesFor(place) - working;
    const taken = free <= 0 || (place === 'WORK' && next?.fromBot && !await this.hasPlace(placeFor(next, task!.kind === 'TALK'), next.createdAt, chat.id));
    return taken ? { blocker: { kind: 'CAPACITY', working } } : {};
  }

  /** Whether the work of a bot finds a free place that nobody waits for who goes first (`PLACE_ORDER`). */
  async hasPlace(place: PlaceFor, since = new Date().toISOString(), chatId?: string): Promise<boolean> {
    const { agents, store } = this.options;
    const free = agents.placesFor('WORK') - await agents.workingTurns('WORK');
    return free > 0 && waitingAhead(await store.snapshot(), { place, since, ...(chatId ? { chatId } : {}) }) < free;
  }

  async assertFiles(chat: Chat, message: Pick<ChatMessage, 'attachmentDraftId' | 'attachmentIds'>): Promise<void> {
    if (!message.attachmentDraftId && !message.attachmentIds?.length) return;
    const owned = message.attachmentIds?.length ? await this.options.store.getTaskAttachments(chat.taskId) : [];
    const chosen = owned.filter((file) => message.attachmentIds!.includes(file.id));
    if (chosen.length !== (message.attachmentIds?.length ?? 0)) throw new Error('A chosen file does not belong to this chat.');
    const draft = message.attachmentDraftId ? await this.options.store.listAttachmentDraft(message.attachmentDraftId) : undefined;
    const files = [...chosen, ...(draft?.attachments ?? [])];
    if (files.length > ATTACHMENT_MAX_COUNT || files.reduce((sum, file) => sum + file.byteCount, 0) > ATTACHMENT_MAX_TOTAL_BYTES) {
      throw new UserFacingError('A message can carry 10 files, 20 MB in all.');
    }
  }

  async start(chat: Chat, message: ChatMessage, stopped: () => boolean): Promise<RunRecord> {
    let runtimeId: string | undefined;
    try {
      const chosen = chat.settings;
      const known = await this.requireTask(chat.taskId);
      runtimeId = chosen?.runtimeId ?? known.runtimeId;
      // Outside the task's lock: the program's own start needs the lock that the turn takes next.
      await this.options.awaitProgram(runtimeId, chosen?.connectionId ?? known.agentSettings?.connectionId);
      if (chat.kind === 'MAIN' && known.kind === 'NORMAL') await this.options.setUpWorktree(chat.taskId, stopped);
      const beyondLimit = this.beyondLimit.has(chat.id);
      const run = await this.options.withTask(chat.taskId, START_LABEL, async () => {
        if (stopped()) throw new ChatStartDeferred({ cause: 'STOPPED' });
        const task = await this.requireTask(chat.taskId);
        if (chat.kind !== 'MAIN') return this.startSide(task, chat, message, beyondLimit, stopped);
        if (task.botId) return this.startBot(task, chat, message, stopped);
        return this.startMain(task, chat, message, beyondLimit, stopped);
      });
      this.beyondLimit.delete(chat.id);
      return run;
    } catch (error) {
      if (error instanceof ChatStartDeferred || error instanceof ChatDeliveryUnknown) throw error;
      // Its place was taken meanwhile: the message keeps waiting for the next one.
      if (error instanceof TurnCapacityError) throw new ChatStartDeferred();
      if (error instanceof ConnectionRefusedError) throw new ChatStartDeferred({ cause: 'SIGNED_OUT', detail: reasonOf(error), ...(runtimeId ? { runtimeId } : {}) });
      if (error instanceof AgentMutationAmbiguousError || (error instanceof AgentRuntimeDeliveryError && error.delivery === 'AMBIGUOUS')) {
        throw new ChatDeliveryUnknown(error.message);
      }
      throw error;
    }
  }

  async join(run: RunRecord, message: ChatMessage): Promise<void> {
    const text = messageText(message.text, [...await this.fromBot(message.taskId, message), ...(message.references ?? []).map((reference) => referenceBlock(reference))]);
    try {
      await this.options.agents.steerRun(run.id, text, message.id);
    } catch (error) {
      if (error instanceof AgentMutationAmbiguousError || (error instanceof AgentRuntimeDeliveryError && error.delivery === 'AMBIGUOUS')) {
        throw new ChatDeliveryUnknown(error.message);
      }
      throw new ChatJoinRefused(error instanceof Error ? error.message : String(error));
    }
  }

  /** How many other chats end with the turn where the person ends its agent. */
  chatsBeside(run: RunRecord): Promise<number> {
    return this.options.agents.chatsBeside(run.id);
  }

  /** Stops the turn. One that is still starting is stopped as soon as its agent can hear it. */
  async stop(run: RunRecord, force: boolean): Promise<void> {
    if (force) return this.options.agents.endRun(run.id);
    const until = Date.now() + STOP_WAIT_MS;
    for (;;) {
      try {
        await this.options.agents.interruptRun(run.id);
        return;
      } catch (error) {
        if (!(error instanceof HostError && error.code === 'BUSY') || Date.now() > until) throw error;
        await new Promise((resolve) => { setTimeout(resolve, STOP_RETRY_MS); });
      }
    }
  }

  pauseAfter(run: RunRecord): Omit<ChatPause, 'at'> {
    return this.options.pauseAfter(run);
  }

  private async startMain(known: Task, asked: Chat, message: ChatMessage, beyondLimit: boolean, stopped: () => boolean): Promise<RunRecord> {
    let task = known;
    const talk = task.kind === 'TALK';
    if (task.currentRunId) await this.options.settleLastTurn(task.currentRunId);
    if (task.workflowPhase === 'ARCHIVED') task = await this.options.reopen(task);
    const before = await this.options.store.getTaskDetail(task.id);
    const last = chatRuns(before, asked.id).at(-1);
    const chat = talk ? await this.withAbleAgent(asked, this.settings(task, asked, last, talk).runtimeId, 'READING_CHAT') : asked;
    const settings = this.settings(task, chat, last, talk);
    const runtimeId = settings.runtimeId!;
    await this.options.assertAgent(runtimeId, talk ? 'READING_CHAT' : undefined);
    const { iteration, worktree } = talk ? await this.options.prepareRepository(task) : await this.options.prepareWorktree(task);
    if (stopped()) throw new ChatStartDeferred({ cause: 'STOPPED' });
    // The agent of the last turn: a start that failed can have named the new one on the task already.
    const formerRuntimeId = last?.runtimeId ?? task.runtimeId;
    // The task's agent is the one its chat is with; reviews and the board read it from the task.
    // A chat without a task only reads; what it may do once it is a task stays the person's choice.
    task = await this.options.store.setTaskAgent(task.id, runtimeId, withoutConnection(talk ? this.settings(task, chat, last, false) : settings));
    const git = await this.options.refreshEvidence(task.id);
    const noProject = before.repository?.noProject === true;
    const chatTools = !noProject && await this.options.chatTools(runtimeId, talk);
    const detail = await this.options.store.getTaskDetail(task.id);
    const start = chat.startsFrom;
    // The task that a branch came from can be gone, and its words and its memory with it.
    const source = start && start.chatId !== chat.id ? await this.options.store.getTaskDetail(start.taskId).catch(() => undefined) : detail;
    const beginning: Beginning = !start ? 'NEW' : !source ? 'BRANCH_ALONE' : start.chatId !== chat.id ? 'BRANCHED'
      : source.agentSessions.find((item) => item.id === start.sessionId)?.worktreePath === worktree.worktreePath ? 'WENT_BACK' : 'BECAME_TASK';
    const session = start ? undefined : await this.sessionToGoOn(detail, chat, last, worktree, settings);
    const lent = talk ? undefined : await this.options.bots?.lend({ taskId: task.id, runId: message.runId!, settings });
    const blocks = [...await this.blocks(detail, message), ...(lent?.words ? [lent.words] : [])];
    const words = message.text.trim() || taskGoal(task);
    const story = async (why: string): Promise<{ prompt: string; handover: TurnHandover }> => {
      // A branch goes on from the words of the chat it left.
      const conversation = beginning === 'BRANCH_ALONE' ? { messages: [], answers: [] }
        : start && beginning === 'BRANCHED' ? await readChatConversation(source!, start.chatId, this.options.readArtifact, { throughRunId: start.runId })
          : await readChatConversation(detail, chat.id, this.options.readArtifact, { beforeMessageId: message.id });
      const handover = handoverBlock({
        task, git, facts: await readHandoverFacts(detail, worktree.worktreePath, git), conversation,
        ...(chatTools ? { chatId: chat.id } : {}), why
      });
      return {
        prompt: messageText(words, [...await this.sessionBlocks(task), ...blocks, handover.text, await files()]),
        handover: { ...(formerRuntimeId !== runtimeId ? { fromRuntimeId: formerRuntimeId } : {}), ...handover.extent }
      };
    };
    // Named beside the story, which leaves out what is too long: no file of the chat may be lost with it.
    const files = () => this.files(detail, filesSaid(detail, saidInChat(detail, chat.id, { beforeMessageId: message.id })));
    // A first turn has no story yet, and after /clear the agent gets the facts and no old words.
    const why = WHY[beginning];
    const copyOf = start && source && !chat.fresh ? { sessionId: start.sessionId, throughRunId: start.runId, withoutCopy: () => story(why) } : undefined;
    const opening = session ? { prompt: messageText(words, blocks) }
      : copyOf ? { prompt: messageText(words, [copyPlace(worktree, beginning), ...blocks, ...(beginning === 'BRANCHED' ? [await files()] : [])]), copyOf }
      : !last && !start ? { prompt: messageText(words, [...await this.sessionBlocks(task), ...blocks]) }
      : chat.fresh ? { prompt: messageText(words, [...await this.sessionBlocks(task), ...blocks, this.factsOnly(task, git), await files()]) }
      : await story(formerRuntimeId !== runtimeId
        ? `You take over this chat from ${agentNameOf(formerRuntimeId)}.`
        : why);
    if (last?.status === 'RECOVERY_REQUIRED') await this.options.agents.resolveRecoveryRunForReplacement(last.id);
    const changes = await this.filesBefore(worktree, task.id, message.runId!);
    if (stopped()) throw new ChatStartDeferred({ cause: 'STOPPED' });
    const standingRules = talk
      ? talkStandingRules({ folder: worktree.worktreePath, chatTools, noProject })
      : taskStandingRules({ task, worktree, chatTools });
    const run = await this.options.agents.startTurn({
      runId: message.runId!,
      chatId: chat.id,
      ...(beyondLimit ? { beyondLimit } : {}),
      task, iteration, worktree,
      mode: talk ? 'ANALYSIS' : last ? 'FOLLOW_UP' : 'IMPLEMENTATION',
      settings: lent?.settings ?? settings,
      generationKey: git.dirtyFingerprint,
      beforeGitSnapshotId: git.id,
      standingRules,
      ...(changes ? { changes } : {}),
      ...(last ? { continuedFromRunId: last.id } : {}),
      ...opening,
      ...(session ? { sessionId: session.id } : { freshSession: true, createSessionId: randomUUID() }),
      afterLoss: () => story('This chat goes on in a new session, because the old one was lost.')
    });
    if (!last && !start) this.options.firstTurnStarted(task, run, words);
    return run;
  }

  /** A bot thinks with the app's rules and tools in an empty folder: no file is read before its turn or compared after it. */
  private async startBot(known: Task, asked: Chat, message: ChatMessage, stopped: () => boolean): Promise<RunRecord> {
    const { bots, store } = this.options;
    if (!bots) throw new UserFacingError('This host has no bots.');
    const last = chatRuns(await store.getTaskDetail(known.id), asked.id).at(-1);
    const chat = await this.withAbleAgent(asked, this.settings(known, asked, last, true).runtimeId, 'BOT');
    const settings = this.settings(known, chat, last, true);
    await this.options.assertAgent(settings.runtimeId, 'BOT');
    const { iteration, worktree } = await this.options.prepareRepository(known);
    const task = await store.setTaskAgent(known.id, settings.runtimeId, withoutConnection(this.settings(known, chat, last, false)));
    const detail = await store.getTaskDetail(task.id);
    const session = await this.sessionToGoOn(detail, chat, last, worktree, settings);
    const { rules, goesOn, prompt, newSession } = await bots.words({ botId: task.botId!, message, detail, ...(session ? { session } : {}) });
    if (last?.status === 'RECOVERY_REQUIRED') await this.options.agents.resolveRecoveryRunForReplacement(last.id);
    if (stopped()) throw new ChatStartDeferred({ cause: 'STOPPED' });
    return this.options.agents.startTurn({
      runId: message.runId!,
      chatId: chat.id,
      ...(message.wake ? {} : { beyondLimit: true }),
      task, iteration, worktree,
      mode: 'BOT',
      settings,
      standingRules: rules,
      prompt,
      ...(last ? { continuedFromRunId: last.id } : {}),
      ...(session && goesOn ? { sessionId: session.id } : { freshSession: true, createSessionId: randomUUID() }),
      afterLoss: async () => ({ prompt: await newSession() })
    });
  }

  /** The session of the chat's last turn, where its agent can go on in it. */
  private async sessionToGoOn(
    detail: TaskDetailSnapshot, chat: Chat, last: RunRecord | undefined, worktree: WorktreeRecord, settings: AgentExecutionSettings
  ): Promise<AgentSessionRecord | undefined> {
    const session = detail.agentSessions.find((item) => item.id === detail.task.currentAgentSessionId);
    const same = session && !chat.fresh && session.id === last?.sessionId && session.runtimeId === settings.runtimeId &&
      session.worktreePath === worktree.worktreePath && session.worktreeId === worktree.id;
    return same && !await this.options.leavesSession(session.id, settings) ? session : undefined;
  }

  private async startSide(task: Task, asked: Chat, message: ChatMessage, beyondLimit: boolean, stopped: () => boolean): Promise<RunRecord> {
    const { iteration, worktree } = task.kind === 'TALK' ? await this.options.prepareRepository(task) : await this.sideWorktree(task);
    const detail = await this.options.store.getTaskDetail(task.id);
    const last = chatRuns(detail, asked.id).at(-1);
    const kind = asked.kind === 'PREVIEW' ? this.options.preview : undefined;
    const reads = kind ? 'PREVIEW_AGENT' : 'READING_CHAT';
    const before = last ?? chatRuns(detail, task.id).at(-1);
    const chat = await this.withAbleAgent(asked, this.settings(task, asked, before, true, kind?.defaultSettings?.()).runtimeId, reads);
    const settings = {
      ...this.settings(task, chat, before, true, kind?.defaultSettings?.()),
      // The Preview's agent asks the person before it reads a folder outside its copy.
      ...(kind ? { approvalPolicy: 'on-request' } : {})
    };
    const runtimeId = settings.runtimeId!;
    await this.options.assertAgent(runtimeId, reads);
    // Another side chat of the task can be at work in its own copy.
    const reading = new Set(detail.runs.filter((run) => isTurnUnderWay(run.status) && run.chatId).map((run) => run.chatId!));
    const copy = await this.options.copies.prepare(task.id, chat.id, worktree, reading);
    const session = chat.sessionId ? detail.agentSessions.find((item) => item.id === chat.sessionId) : undefined;
    const goesOn = session && !chat.fresh && session.runtimeId === runtimeId && session.worktreePath === copy.path &&
      !await this.options.leavesSession(session.id, settings);
    const blocks = await this.blocks(detail, message);
    if (kind?.state) blocks.push(await kind.state(worktree));
    const plain = messageText(message.text, blocks);
    const main = task.currentAgentSessionId ? detail.agentSessions.find((item) => item.id === task.currentAgentSessionId) : undefined;
    // What the side chat knows without a copy: the main chat until now, and what was said here.
    const story = async (): Promise<{ prompt: string; handover: TurnHandover }> => {
      const [mainChat, own] = await Promise.all([
        readChatConversation(detail, task.id, this.options.readArtifact),
        readChatConversation(detail, chat.id, this.options.readArtifact, { beforeMessageId: message.id })
      ]);
      const handover = handoverBlock({
        task, conversation: joined(mainChat, own),
        why: 'Below is the main chat until now, so you know what the person asks about.'
      });
      return { prompt: messageText(message.text, [...blocks, handover.text, await files()]), handover: handover.extent };
    };
    const files = () => this.files(detail, filesSaid(detail, saidInChat(detail, task.id), saidInChat(detail, chat.id, { beforeMessageId: message.id })));
    const opening = goesOn ? { prompt: plain }
      : chat.fresh || (!last && !chatRuns(detail, task.id).length) ? { prompt: messageText(message.text, [...blocks, await files()]) } : undefined;
    // Only a finished turn can be copied: what the main agent does right now is not part of its memory yet.
    const through = main ? chatRuns(detail, task.id).filter((run) => run.sessionId === main.id && run.status === 'COMPLETED').at(-1) : undefined;
    const copyOf = !goesOn && !opening && !last && main && through && chat.kind === 'SIDE'
      ? { sessionId: main.id, throughRunId: through.id, withoutCopy: story } : undefined;
    const turn: StartOrchestratedTurn = {
      runId: message.runId!,
      chatId: chat.id,
      ...(beyondLimit ? { beyondLimit } : {}),
      task, iteration, worktree,
      copyPath: copy.path,
      role: chat.kind === 'PREVIEW' ? 'PREVIEW' : 'SIDE',
      mode: chat.kind === 'PREVIEW' ? 'PREVIEW' : 'SIDE_QUESTION',
      settings,
      standingRules: kind ? kind.standingRules(copy.path) : sideStandingRules({ task, folder: copy.path }),
      ...(opening ?? (copyOf ? { prompt: plain } : await story())),
      ...(copyOf ? { copyOf } : {}),
      ...(goesOn ? { sessionId: session.id } : { createSessionId: randomUUID() }),
      afterLoss: story
    };
    // The copy of the files can take a while, and the person can close the chat meanwhile.
    if (stopped()) throw new ChatStartDeferred({ cause: 'STOPPED' });
    return this.options.agents.startTurn(turn);
  }

  /** The chat with another agent where its own cannot do what it is for, so nobody meets a chat that cannot answer. */
  private async withAbleAgent(chat: Chat, runtimeId: string, reads: ReadingChat): Promise<Chat> {
    const settings = await this.options.agentInstead(runtimeId, reads);
    return settings ? { ...chat, settings } : chat;
  }

  /** A side chat needs files to read, but it never makes or restores a worktree. */
  private async sideWorktree(task: Task): Promise<{ iteration: TaskIteration; worktree: WorktreeRecord }> {
    const [iteration, worktree] = await Promise.all([
      this.options.store.getCurrentIteration(task.id), this.options.store.getCurrentWorktree(task.id)
    ]);
    if (iteration && worktree && worktree.iterationId === iteration.id && worktree.status === 'PRESENT') return { iteration, worktree };
    return this.options.prepareWorktree(task);
  }

  private settings(
    task: Task, chat: Chat, last: RunRecord | undefined, readOnly: boolean, defaults?: AgentExecutionSettings
  ): AgentExecutionSettings & { runtimeId: string } {
    const choice = chat.settings;
    const runtimeId = choice?.runtimeId ?? defaults?.runtimeId ?? (chat.kind === 'MAIN' ? task.runtimeId : last?.runtimeId ?? task.runtimeId);
    // Another agent's model means nothing to this one, so only its own last choice carries over.
    const own = last?.runtimeId === runtimeId ? withoutConnection(readOnly ? last.requestedSettings : carriedSettings(last)) : undefined;
    const ofTask = task.runtimeId === runtimeId ? task.agentSettings : undefined;
    // An effort belongs to its model: another one can lack it, and its agent then refuses the turn.
    const fits = (settings: AgentExecutionSettings | undefined) => {
      if (!settings || !choice?.model || !settings.model || settings.model === choice.model) return settings;
      const { reasoningEffort: _effort, serviceTier: _tier, ...rest } = settings;
      return rest;
    };
    // What the agent may do is the task's own: its last turn can have had more, for that turn alone (`BotTurnPort.lend`).
    const access = chat.kind === 'MAIN' && ofTask ? accessIn(ofTask) : undefined;
    return {
      ...mergeRunSettings({ readOnly, settings: [fits(ofTask), fits(own), access, fits(defaults), choice].filter(Boolean) as AgentExecutionSettings[] }),
      runtimeId
    };
  }

  /** The task's own copies of these files, for a session that does not remember them. */
  private async files(detail: TaskDetailSnapshot, ids: ReadonlySet<string>): Promise<string> {
    const { store } = this.options;
    return ids.size ? chatFiles(await store.givenFiles(detail.task.id, ids), await store.taskFilesFolder(detail.task.id)) : '';
  }

  /** What a session has to know about its task besides the words. */
  private async sessionBlocks(task: Task): Promise<string[]> {
    const source = task.remoteSource;
    const snapshot = source && await this.options.readArtifact(source.snapshotArtifactId)
      .then((text) => parseRemoteWorkSnapshot(text, source.number), () => undefined);
    return [...(source ? [appBlock(buildRemoteWorkContext(source, snapshot))] : []), ...await this.fromBot(task.id)];
  }

  private async fromBot(taskId: string, message?: ChatMessage): Promise<string[]> {
    const block = await this.options.bots?.along({ taskId, ...(message ? { message } : {}) });
    return block ? [block] : [];
  }

  /** The app's blocks after a message: who else wrote it, what it points at and what it is about. */
  private async blocks(detail: TaskDetailSnapshot, message: ChatMessage): Promise<string[]> {
    return [
      ...(message.chatId === detail.task.id ? await this.fromBot(detail.task.id, message) : []),
      ...(message.sender ? [senderBlock(message.sender, { copy: message.chatId !== detail.task.id })] : []),
      ...await Promise.all((message.references ?? []).map(async (reference) =>
        referenceBlock(reference, reference.kind === 'CHAT' ? await this.options.chatFacts(reference.chatId) : undefined))),
      ...(message.subject ? [subjectBlock(await this.options.subject(detail, message.subject))] : [])
    ];
  }

  private factsOnly(task: Task, git: GitSnapshotRecord): string {
    return handoverBlock({ task, git, conversation: { messages: [], answers: [] }, why: 'The person cleared this chat. You start without its earlier words.' }).text;
  }

  /** The files as they are before the turn, kept so its changes can be counted, shown and undone. */
  private async filesBefore(worktree: WorktreeRecord, taskId: string, runId: string): Promise<TurnChanges | undefined> {
    try {
      const before = await this.options.trees.capture(worktree.worktreePath);
      await this.options.trees.pinTurn(worktree.worktreePath, taskId, runId, 'before', before);
      return { before, files: 0, additions: 0, deletions: 0, at: new Date().toISOString() };
    } catch {
      // A repository whose files cannot be read now still takes the turn; its changes are not known.
      return undefined;
    }
  }

  private async requireTask(taskId: string): Promise<Task> {
    const task = await this.options.store.getTask(taskId);
    if (!task) throw new UserFacingError('This task is gone.');
    return task;
  }
}

function joined(main: HandoverConversation, side: HandoverConversation): HandoverConversation {
  const mark = <T extends { text: string }>(entries: readonly T[]) => entries.map((entry) => ({ ...entry, text: `(In this side chat) ${entry.text}` }));
  return { messages: [...main.messages, ...mark(side.messages)], answers: [...main.answers, ...mark(side.answers)] };
}
