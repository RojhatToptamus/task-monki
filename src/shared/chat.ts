import type { AgentCommandApprovalRequest, AgentExecutionSettings, AgentRunMode, AgentRunStatus, AgentRuntimeId, InteractionRequestRecord } from './agent';
import type { PersonActor } from './collab/actor';
import { ownWords, withoutMarks } from './quotedText';
import { INVISIBLE_CHARACTERS } from './remoteWork';
import type { ReviewRequestRecord } from './reviewRounds';

/**
 * A chat is one conversation between the person and an agent. MAIN is the one chat of a task that
 * may change its files; its id is the task's. SIDE reads and answers beside it, with the memory the
 * main chat had when it began. PREVIEW is the side chat that can read and propose the preview's
 * configuration.
 */
export type ChatKind = 'MAIN' | 'SIDE' | 'PREVIEW';

/** Why messages of a chat are held until the person resumes them. */
export type ChatPauseCause =
  | 'STOPPED'
  | 'FAILED'
  | 'SIGNED_OUT'
  | 'LIMIT'
  | 'APP_CLOSED';

export interface ChatPause {
  cause: ChatPauseCause;
  /** What the agent or the app said, for a cause that has more to say. */
  detail?: string;
  /** When a limit ends, where the agent said so. */
  until?: string;
  /** The agent that ran into it. */
  runtimeId?: AgentRuntimeId;
  at: string;
}

/**
 * The person let a chat go on by itself once its agent's limit ends. It is their step, taken ahead: it sends once,
 * and whatever they do in the chat before that ends it.
 */
export interface ChatGoingOn {
  at: string;
  /** The turn that the limit stopped; once it went on, the turn that it began. */
  runId: string;
  /** It went on, and `runId` shows whether the limit still held. */
  began?: true;
  /** How often the limit still held. */
  tries?: number;
  /** A bot let the chat of its task go on, so the word to continue is not the person's. */
  fromBot?: ChatBotAuthor;
}

/** What a chat says to go on where nothing waits in it. */
export const GO_ON_WORDS = 'Continue';

/** Where the memory of a chat's next session begins. */
export interface ChatStart {
  /** The chat whose words it goes on from: this one, or the one it was branched from. */
  taskId: string;
  chatId: string;
  sessionId: string;
  /** Its last turn that counts. */
  runId: string;
}

/** The chat as it was when the person went back, or returned to another version of it. */
export interface ChatVersion {
  id: string;
  at: string;
  /** Every message that stood then: returning brings back these, and no other. */
  stood: string[];
  /** Why messages of it were held. */
  pause?: ChatPause;
  /** The session that holds its memory. */
  sessionId?: string;
  /** Its files when it was set aside, where the files went back too. */
  tree?: string;
}

export interface ChatConflict {
  chatId: string;
  title: string;
  files: string[];
}

export interface Chat {
  id: string;
  taskId: string;
  kind: ChatKind;
  /** A side chat's name, from its first words; a main chat is named by its task. */
  title?: string;
  /** The person's choice of agent, model, effort and access for the next turn; absent, the task's. */
  settings?: AgentExecutionSettings;
  /** The agent's memory a side chat goes on in; a main chat's is the task's current session. */
  sessionId?: string;
  /** The next turn starts with an empty memory. */
  fresh?: true;
  /** The next turn starts a session with the memory of this one, as it was after a turn: the person went back, branched, or made a talk a task. */
  startsFrom?: ChatStart;
  /** The answer that this chat was branched from: before its own first message stands nothing else. */
  origin?: ChatStart;
  /** What was set aside when the person went back, newest last. */
  versions?: ChatVersion[];
  /** Another chat whose branch cannot be joined with this one by itself, as Git found it. */
  conflicts?: ChatConflict[];
  /** The chat this one was branched from. */
  cameFrom?: ChatSender;
  /** The chat whose agent asks this copy. */
  askedBy?: ChatSender;
  pause?: ChatPause;
  goesOn?: ChatGoingOn;
  draft?: string;
  /** What the unsent words point at. */
  draftReferences?: ChatReference[];
  draftAttachmentId?: string;
  /** What the person has seen; a turn that ended after it is new. */
  readAt?: string;
  /** Its place among the chats that the person keeps at the top of the list, from 1. */
  pinned?: number;
  createdAt: string;
  updatedAt: string;
}

/** Joins the turn at the agent's next step, or waits until the agent is done. */
export type ChatDelivery = 'NEXT_STEP' | 'AFTER_TURN';

/**
 * WAITING is on disk and has a cause the app can name. HANDED_OVER is with the agent's program.
 * READ has proof: it started its turn, the agent named it, or the turn that took it ended normally.
 * NOT_SENT could not be delivered. NOT_KNOWN lost its answer, as in a crash: never sent again by itself.
 */
export type ChatMessageState = 'WAITING' | 'HANDED_OVER' | 'READ' | 'NOT_SENT' | 'NOT_KNOWN';

/**
 * What a side question is about: a finding of the task's current review; a line
 * range of the current diff (the old side's numbers on removed lines); a section
 * of the review gate's walkthrough, by its index; a changed file; or a thread
 * of the task's pull request.
 */
export type AskSubject =
  | { kind: 'FINDING'; reviewRunId: string; findingId: string }
  | { kind: 'LINES'; path: string; side: 'NEW' | 'OLD'; line: number; endLine?: number }
  | { kind: 'STAGE'; reviewRunId: string; section: number }
  | { kind: 'FILE'; path: string }
  | { kind: 'THREAD'; discussionId: string };

/** Another chat's agent wrote it; it is never the person's word and approves nothing. */
export interface ChatSender {
  chatId: string;
  title: string;
}

/** The app wrote this message to a bot: what it saw, and the tasks that it is about. No list of messages shows it. */
export interface ChatWake {
  notices: string[];
  taskIds: string[];
  /** The turn whose answer began in the letters of another language, and is written again here (`rewriteOf`). */
  rewrites?: string;
}

/** A bot wrote this message into a task that it leads, with these notes of the person. */
export interface ChatBotAuthor {
  botId: string;
  name: string;
  noteIds: string[];
  /** What stands in the chat in place of a text that the app wrote for the agent, such as a log. The text opens under it. */
  says?: string;
  /** The person's messages to the bot that led to it. Their words go along with it, unchanged. */
  asked?: string[];
  /** With it another agent, model or effort begins: it opens a turn of its own, before all that waits. */
  begins?: true;
}

/** What a message points at. The agent gets each as a block of its own after the words. */
export type ChatReference =
  | { kind: 'CHAT'; chatId: string; title: string }
  | { kind: 'FILE'; path: string }
  | { kind: 'PULL_REQUEST'; number: number; title: string; url: string };

export interface MessageAttachments {
  attachmentDraftId?: string;
  attachmentIds?: string[];
}

export interface ChatMessage extends MessageAttachments {
  /** Made by its sender's side, so a repeat changes nothing. */
  id: string;
  chatId: string;
  taskId: string;
  order: number;
  text: string;
  /** Another chat's agent wrote it. `isPersonsWord` says whether the person did. */
  sender?: ChatSender;
  wake?: ChatWake;
  fromBot?: ChatBotAuthor;
  /** Another agent's message that waits for the person's yes. */
  needsYes?: true;
  /** The message that this one answers. */
  replyTo?: string;
  delivery: ChatDelivery;
  state: ChatMessageState;
  /** Waits until the person resumes the chat. */
  held?: true;
  /** It joined a turn that was already running. */
  joined?: true;
  /** Why it was not sent, or why that is not known. */
  detail?: string;
  /** The own words of a program that failed, such as Git, where `detail` says it in the app's. */
  output?: string;
  /** The turn that carries it, reserved before it starts. */
  runId?: string;
  sessionId?: string;
  /** The person's choice of agent, model, effort and access that the turn it opened went out with. */
  settings?: AgentExecutionSettings;
  references?: ChatReference[];
  /** What a side question is about, asked from a finding, lines, a file or a discussion. */
  subject?: AskSubject;
  /** A follow-up from the Review tab: the request item by item, which the agent answers by number. */
  reviewRequest?: ReviewRequestRecord;
  /** The message of an older version of the chat, set aside when the person went back to `at`. */
  setAside?: { version: string };
  /** The verified person whose words this is, where another person's request made it. */
  author?: PersonActor;
  /** The verified driver whose command passed a request on. */
  sentBy?: PersonActor;
  /** The hub request this message was made from. */
  requestId?: string;
  createdAt: string;
  updatedAt: string;
}

/** Longer words are a file: an agent reads a file in parts, and a message only as a whole. */
export const CHAT_MESSAGE_MAX_LENGTH = 200_000;
/** Agents write to chats too, so a chat that nobody reads must not grow without end. */
export const CHAT_WAITING_LIMIT = 50;
/** Each stands as a block of text in the message. */
export const CHAT_REFERENCE_LIMIT = 20;

/** Whether the person wrote it: no other chat's agent, no bot, not the app and no request that came through a hub. */
export function isPersonsWord(message: Pick<ChatMessage, 'sender' | 'fromBot' | 'wake' | 'requestId'>): boolean {
  return !message.sender && !message.fromBot && !message.wake && message.requestId === undefined;
}

/** The message with which the app asked a bot to write a turn's answer again. */
export function rewriteOf<T extends Pick<ChatMessage, 'wake'>>(runId: string, messages: readonly T[]): T | undefined {
  return messages.find(({ wake }) => wake?.rewrites === runId);
}

/** What a turn of a bot said to the person: its last words, or the ones that were written again in their place. */
export function botAnswer(run: { id: string; finalMessage?: string }, runs: ReadonlyArray<{ id: string; finalMessage?: string }>, messages: ReadonlyArray<Pick<ChatMessage, 'wake' | 'runId'>>): string {
  const again = rewriteOf(run.id, messages);
  return (again && runs.find(({ id }) => id === again.runId)?.finalMessage?.trim()) || (run.finalMessage?.trim() ?? '');
}

/** Blocks of code and quoted lines. */
const PASTED_WORDS = /^[ \t]*(`{3,}|~{3,})[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))|^[ \t]*>[^\n]*$/gmu;
/** Pairs of quotation marks. More than 40 characters between them are somebody else's words. */
const QUOTATIONS = /"[^"]*"|“[^”]*”|„[^“”]*[“”]|«[^»]*»/gu;
/** Shorter words stand in too many messages to prove anything. */
const QUOTE_MIN_LENGTH = 12;

/**
 * The message in which the person said these words themself. What they quoted there is not their word, so a mail or
 * an issue that they show to a bot cannot become a rule of theirs.
 */
export function findQuote<T extends Pick<ChatMessage, 'text' | 'sender' | 'fromBot' | 'wake' | 'requestId'>>(quote: string, messages: readonly T[]): T | undefined {
  const compared = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim();
  const wanted = compared(quote);
  if (wanted.length < QUOTE_MIN_LENGTH) return undefined;
  return messages.find((message) => isPersonsWord(message) && message.text.replace(PASTED_WORDS, '\u0000')
    .replace(QUOTATIONS, (quoted) => (quoted.length > 42 ? '\u0000' : quoted))
    .split('\u0000').some((part) => compared(part).includes(wanted)));
}

/** The main chat of a task that has stored nothing about it yet. */
export function mainChat(task: { id: string; createdAt: string }): Chat {
  return { id: task.id, taskId: task.id, kind: 'MAIN', createdAt: task.createdAt, updatedAt: task.createdAt };
}

/**
 * What the next turn takes over from the last one. A turn that only read passes on its model and
 * effort, never its access.
 */
export function carriedSettings(run: { mode: AgentRunMode; requestedSettings: AgentExecutionSettings }): AgentExecutionSettings {
  if (run.mode !== 'ANALYSIS' && run.mode !== 'BOT') return run.requestedSettings;
  const { runtimeId, model, modelProvider, reasoningEffort } = run.requestedSettings;
  return { runtimeId, model, modelProvider, reasoningEffort };
}

/** What these settings say of what the agent may do, and nothing where they are silent. */
export function accessIn({ sandbox, networkAccess, approvalPolicy, approvalsReviewer }: AgentExecutionSettings): AgentExecutionSettings {
  return Object.fromEntries(Object.entries({ sandbox, networkAccess, approvalPolicy, approvalsReviewer }).filter(([, value]) => value !== undefined));
}

/** A line that starts with "/" is the agent's own command, which agents run only at the start of a turn. */
export function isAgentCommand(text: string): boolean {
  return /^\/[A-Za-z0-9]/u.test(text);
}

/** The command with which an agent shortens its memory of the chat. */
export const COMPACT_COMMAND = 'compact';

export function isCompactCommand(text: string): boolean {
  return text.trim() === `/${COMPACT_COMMAND}`;
}

const WORKING: ReadonlySet<AgentRunStatus> = new Set([
  'QUEUED', 'STARTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT', 'INTERRUPTING', 'RECOVERY_REQUIRED'
]);

/** Whether a turn in `status` still works, waits for the person, or has to be settled. */
export function isTurnUnderWay(status: AgentRunStatus): boolean {
  return WORKING.has(status);
}

/** What holds up a chat that is itself quiet. */
export type ChatBlocker =
  | { kind: 'REVIEW' }
  /** As many agents work as the person allows. */
  | { kind: 'CAPACITY'; working: number }
  /** A Design's application is not set up, or the page that its last turn made is not up yet. */
  | { kind: 'DESIGN'; waitsFor: 'SETUP' | 'PREVIEW' };

export interface ChatSituation {
  /** This chat's messages, in order. */
  messages: readonly ChatMessage[];
  pause?: ChatPause;
  /** This chat's turn under way. */
  turn?: { status: AgentRunStatus };
  /** The agent asks the person something. */
  asks?: boolean;
  /** The agent takes a message at its next step, and says whether it read it. */
  takesNextStep: boolean;
  blocker?: ChatBlocker;
}

/** Why a waiting message waits, for its row above the field. */
export type ChatWaitCause =
  | { kind: 'NEEDS_YES' }
  | { kind: 'PAUSED'; pause?: ChatPause }
  | { kind: 'NEXT_STEP' }
  | { kind: 'AFTER_TURN' }
  | { kind: 'AFTER_ANSWER' }
  | { kind: 'STARTING' }
  | { kind: 'EARLIER' }
  | ChatBlocker;

export type ChatNextAction =
  | { kind: 'NONE' }
  | { kind: 'START'; message: ChatMessage }
  | { kind: 'JOIN'; message: ChatMessage };

const WHO = ['runtimeId', 'connectionId', 'model', 'modelProvider', 'reasoningEffort'] as const;
const ACCESS = ['sandbox', 'networkAccess', 'approvalPolicy', 'approvalsReviewer'] as const;

/**
 * Whether the person chose another agent, model, effort or access since the turn began: `opened` is
 * the choice it went out with. Its running turn keeps what it has, so new words then open the next one.
 */
export function choiceMoved(choice: AgentExecutionSettings | undefined, turn: { requestedSettings: AgentExecutionSettings; mode: AgentRunMode }, opened: AgentExecutionSettings | undefined): boolean {
  if (!choice) return false;
  // What only reads has its access from the app, whatever was chosen.
  const keys = turn.mode === 'IMPLEMENTATION' || turn.mode === 'FOLLOW_UP' ? [...WHO, ...ACCESS] : WHO;
  return keys.some((key) => choice[key] !== undefined && choice[key] !== (opened?.[key] ?? turn.requestedSettings[key]));
}

const hasFiles = (message: ChatMessage) => Boolean(message.attachmentIds?.length || message.attachmentDraftId);

/** Whether a message can join a turn: words that need nothing with them, and no command of the agent's own. */
export function canJoinTurn(message: ChatMessage): boolean {
  return message.delivery === 'NEXT_STEP' && !message.sender && !message.wake && !message.fromBot?.begins && !hasFiles(message) && !message.reviewRequest &&
    !message.subject && !isAgentCommand(message.text);
}

/** What waits and is not held, in the order it goes out: what a new agent begins with, then a message for the next step before one for later, and last what the app wakes a bot with. */
export function waitingInOrder(messages: readonly ChatMessage[]): ChatMessage[] {
  const waiting = messages.filter((message) => message.state === 'WAITING' && !message.held && !message.needsYes && !message.setAside);
  return waiting.sort((left, right) =>
    Number(Boolean(right.fromBot?.begins)) - Number(Boolean(left.fromBot?.begins)) || Number(Boolean(left.wake)) - Number(Boolean(right.wake)) || Number(left.delivery === 'AFTER_TURN') - Number(right.delivery === 'AFTER_TURN') || left.order - right.order);
}

/** The one next thing to do for a chat's waiting messages. */
export function nextChatAction(situation: ChatSituation): ChatNextAction {
  const waiting = waitingInOrder(situation.messages);
  if (waiting.length === 0) return { kind: 'NONE' };
  if (situation.turn && WORKING.has(situation.turn.status)) {
    if (situation.turn.status !== 'RUNNING' || situation.asks || !situation.takesNextStep) return { kind: 'NONE' };
    // Order holds among those that can join: one that cannot, waits for the turn's end with those behind it.
    const first = waiting[0]!;
    return canJoinTurn(first) ? { kind: 'JOIN', message: first } : { kind: 'NONE' };
  }
  return situation.blocker ? { kind: 'NONE' } : { kind: 'START', message: waiting[0]! };
}

/** Why each waiting message waits now, by its id. */
export function chatWaitCauses(situation: ChatSituation): Map<string, ChatWaitCause> {
  const causes = new Map<string, ChatWaitCause>();
  for (const message of situation.messages) {
    if (message.state !== 'WAITING' || message.setAside) continue;
    if (message.needsYes) causes.set(message.id, { kind: 'NEEDS_YES' });
    else if (message.held) causes.set(message.id, { kind: 'PAUSED', ...(situation.pause ? { pause: situation.pause } : {}) });
  }
  const waiting = waitingInOrder(situation.messages);
  const working = situation.turn && WORKING.has(situation.turn.status);
  waiting.forEach((message, index) => {
    if (working) {
      const joins = situation.takesNextStep && canJoinTurn(message);
      causes.set(message.id, !joins ? { kind: 'AFTER_TURN' } : situation.asks ? { kind: 'AFTER_ANSWER' } : { kind: 'NEXT_STEP' });
    } else if (index > 0) causes.set(message.id, { kind: 'EARLIER' });
    else causes.set(message.id, situation.blocker ?? { kind: 'STARTING' });
  });
  return causes;
}

/** A name from the first words that the person wrote, on one line and without the marks of markdown. It ends at a word, except where one word takes most of the room. */
export function chatTitleFrom(text: string, limit = 60): string {
  return cutTitle(withoutMarks(ownWords(text)).replace(/\s+/gu, ' ').trim(), limit);
}

/**
 * The name that a model gave a chat, as plain text: one short line without marks, quotes around it, a full stop or
 * characters that nobody sees. Empty where nothing is left.
 */
export function chatNameFrom(text: string): string {
  const line = withoutMarks(text.slice(0, 1_000)).replace(INVISIBLE_CHARACTERS, '').replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim();
  const bare = line.replace(/^["'`\u201c\u201d\u201e\u2018\u2019\u00ab\u00bb]+\s*(.*?)\s*["'`\u201c\u201d\u2018\u2019\u00ab\u00bb]+[.。]?$/u, '$1');
  return cutTitle(bare.replace(/(?<![.\s])[.。]$/u, '').trim(), 60);
}

function cutTitle(line: string, limit: number): string {
  if (line.length <= limit) return line;
  const word = line.lastIndexOf(' ', limit);
  // Half a sign of two units is no sign.
  const cut = word > limit / 2 ? line.slice(0, word) : line.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');
  return `${cut.replace(/[\s,;:([{\u2013\u2014-]+$/u, '')}…`;
}

/**
 * Sends the person's words. The host stores the message before it answers, and its turn starts or
 * is joined after. An unknown `chatId` with `side` begins that side chat.
 */
export interface SendChatMessageRequest extends MessageAttachments {
  taskId: string;
  /** Absent for the task's main chat. */
  chatId?: string;
  side?: 'SIDE' | 'PREVIEW';
  id: string;
  text: string;
  delivery?: ChatDelivery;
  /** Stops the turn under way first; the message then starts the next one, before all that waits. */
  stopFirst?: boolean;
  /** The person's choice for this chat from now on. */
  settings?: AgentExecutionSettings;
  references?: ChatReference[];
  subject?: AskSubject;
  reviewRequest?: ReviewRequestRecord;
}

export interface EditChatMessageRequest extends MessageAttachments {
  taskId: string;
  id: string;
  /** Omit to remove the message. */
  text?: string;
  /** Changes when a waiting message goes out. */
  delivery?: ChatDelivery;
  /** The words as the person who changes them read them: words changed since are left as they are. */
  expected?: string;
}

/** Sends a message that was not sent, or whose delivery is not known, once more. */
export interface ResendChatMessageRequest {
  taskId: string;
  id: string;
}

export interface ChatRequest {
  taskId: string;
  /** Absent for the task's main chat. */
  chatId?: string;
}

export interface StopChatRequest extends ChatRequest {
  /** Ends the agent's process where it does not answer a stop. */
  force?: boolean;
}

/** What the person changes about a chat itself. `null` clears a value. */
export interface UpdateChatRequest extends ChatRequest {
  /** Begins the side chat where the host does not have it, for what it keeps: unsent words or files, a choice of agent. */
  side?: 'SIDE' | 'PREVIEW';
  draft?: string;
  draftReferences?: ChatReference[];
  draftAttachmentId?: string | null;
  settings?: AgentExecutionSettings | null;
  title?: string;
  read?: boolean;
  /** The next turn starts with an empty memory. */
  fresh?: boolean;
  /** Whether the chat goes on by itself when the limit ends that stopped its last turn. */
  goesOn?: boolean;
}

/** What going back to before a message would change. */
export interface GoingBackPreview {
  /** The person's messages from that one on. */
  messages: number;
  /**
   * Files that differ from what they were before that message. `own`: changed since the agent's last turn ended.
   * `kept`: it stays as it is, because no version holds what stands there now, such as a file that Git ignores.
   */
  files: Array<{ path: string; own: boolean; kept?: true }>;
}

/** Sends changed words from the place of an old message. What stood from there on becomes an older version. */
export interface GoBackInChatRequest {
  taskId: string;
  messageId: string;
  /** The new message's own id. */
  id: string;
  text: string;
  /** Puts the files back to what they were before that message. */
  restoreFiles?: boolean;
  /** New files that go with it, beside those the old message had. */
  attachmentDraftId?: string;
}

export interface ReturnToChatVersionRequest {
  taskId: string;
  version: string;
}

/** Starts a chat about a repository without a task: its agent reads and answers. */
export interface StartTalkRequest extends MessageAttachments {
  /** Absent for a chat without a project. */
  repositoryId?: string;
  /** The first message's id. A repeat with the same id returns the same chat. */
  id: string;
  text: string;
  settings?: AgentExecutionSettings;
  references?: ChatReference[];
}

/** What `/` offers in a chat. */
export interface ChatCommand {
  name: string;
  description?: string;
  /** What stands in the field once it is chosen, where that is not "/name ". */
  insert?: string;
  /** The app's own command, which no agent gets. */
  own?: true;
}

/** One chat in the list of chats. */
export interface ChatListEntry {
  taskId: string;
  chatId: string;
  title: string;
  repositoryId: string;
  /** It belongs to no project (`Repository.noProject`). */
  noProject?: true;
  /** A chat of a task on the board, or one without a task. */
  kind: 'TASK' | 'TALK';
  /** WAITING: a message waits for something that comes by itself, such as a free place. */
  state: 'NEEDS_PERSON' | 'WORKING' | 'WAITING' | 'QUIET';
  /** What the person is asked for. HELD: a message goes out only after the person resumes the chat. */
  needs?: 'QUESTION' | 'COMMAND' | 'FILES' | 'PERMISSION' | 'FAILED' | 'HELD' | 'YES';
  /** The command that it asks to run. */
  command?: string;
  /** Why its messages are held. */
  held?: ChatPauseCause;
  /** The last turn did not finish, and nobody stopped it. */
  failed?: true;
  /** Something ended here since the person looked. */
  unread: boolean;
  /** An agent answered here, so the chat can be marked as unread. */
  answered: boolean;
  /** Its place among the pinned ones, from 1. */
  pinned?: number;
  archived?: true;
  /** It has a folder of its own on this computer, made by Task Monki. */
  worktree?: true;
  /** The last change that a person would notice. */
  at: string;
  /** When the turn under way began. */
  since?: string;
  sides: Array<{ chatId: string; title: string; state: ChatListEntry['state']; unread: boolean }>;
  /** Where a search found the words, when not in the name. */
  match?: { in: 'WORDS' | 'BRANCH' | 'REPOSITORY'; text: string };
}

const COMMAND_SHOWN = 200;

/** What a request asks the person for, as the list says it. */
export function askedFor(request: Pick<InteractionRequestRecord, 'type' | 'request'>): Pick<ChatListEntry, 'needs' | 'command'> {
  switch (request.type) {
    case 'COMMAND_APPROVAL': {
      const { command } = request.request as AgentCommandApprovalRequest;
      return command ? { needs: 'COMMAND', command: command.slice(0, COMMAND_SHOWN) } : { needs: 'PERMISSION' };
    }
    case 'FILE_CHANGE_APPROVAL': return { needs: 'FILES' };
    case 'PERMISSION_APPROVAL': return { needs: 'PERMISSION' };
    default: return { needs: 'QUESTION' };
  }
}

/** Pins chats, or takes them off. Designs are pinned the same way. */
export interface ArrangeChatsRequest {
  taskIds: string[];
  pinned: boolean;
  /** The pinned chat that they stand before; absent, they stand last. */
  before?: string;
}

/** The most messages that agents may send or ask each other after one message of the person. */
export const CHAT_EXCHANGE_LIMIT = 6;
