import { randomUUID } from 'node:crypto';
import {
  askedFor, CHAT_EXCHANGE_LIMIT, chatTitleFrom, isTurnUnderWay,
  type Chat, type ChatConflict, type ChatListEntry, type ChatMessage, type ChatSender, type SendChatMessageRequest
} from '../../shared/chat';
import type { InteractionRequestRecord, RunRecord, Task } from '../../shared/contracts';
import { turnFailure } from '../../shared/turnFailure';
import type { ClientToolHandler } from '../agent/clientTools/ClientToolBridge';
import { CLIENT_TOOL_MAX_TEXT_BYTES } from '../agent/clientTools/ClientToolContract';
import { runReplyText } from '../agent/runReply';
import type { ReviewSnapshotStore } from '../git/ReviewSnapshotStore';
import type { AppEventBus } from '../runner/AppEventBus';
import type { ChatFacts as Facts, SqliteTaskStore } from '../storage/SqliteTaskStore';
import type { ChatMessageOrigin, ChatService } from './ChatService';
import { readChatConversation } from './chatConversation';
import { CHAT_TOOL_DEFINITIONS, type ChatToolName } from './ChatToolContract';

export interface ChatLinksOptions {
  store: Pick<SqliteTaskStore, 'readChatFacts' | 'getTaskDetail' | 'getRun' | 'getChat' | 'listChatMessages' | 'updateChat'>;
  chats: Pick<ChatService, 'send'>;
  trees: Pick<ReviewSnapshotStore, 'capture' | 'filesBetween' | 'conflictsBetween'>;
  readArtifact(artifactId: string): Promise<string>;
  sendToChat(input: SendChatMessageRequest, origin: ChatMessageOrigin): Promise<ChatMessage>;
  events: Pick<AppEventBus, 'emit'>;
  /** The person lets agents ask and write to other chats. */
  enabled(): boolean;
  log?(line: string): void;
}

const ASK_WAIT_MS = 10 * 60_000;
const ASK_LOOK_MS = 500;
// One answer of a tool stays small enough to read; `before` leads to the page above it.
const READ_PAGE = 12;
const READ_ENTRY_LIMIT = 6_000;
const FACT_ANSWER = 1_200;
/** The words around what a search found. */
const MATCH_BEFORE = 24;
const MATCH_AFTER = 80;

/**
 * What connects the chats: the list of them, the facts that travel with a reference, the tools with
 * which one agent reads, asks and writes to another, and the notice that two branches collide. An
 * agent's message carries its chat as its sender and approves nothing. Copies cannot ask on.
 */
export class ChatLinks {
  /** Questions and messages between chats since the person last wrote anywhere. */
  private exchanged = 0;

  constructor(private readonly options: ChatLinksOptions) {}

  personWrote(): void {
    this.exchanged = 0;
  }

  /** Every chat with its state, the last change first; with a query, those it finds. */
  async list(input: { query?: string } = {}): Promise<ChatListEntry[]> {
    const facts = await this.options.store.readChatFacts();
    const wanted = input.query?.trim().toLocaleLowerCase() ?? '';
    const messages = groupBy(facts.messages, (message) => message.chatId);
    const runs = groupBy(facts.runs, (run) => run.chatId!);
    const chats = groupBy(facts.chats, (chat) => chat.taskId);
    const asking = new Map(facts.asking.map((request) => [request.runId, request]));
    const worktrees = new Map(facts.worktrees.map((worktree) => [worktree.id, worktree]));
    const repositories = new Map(facts.repositories.map((repository) => [repository.id, repository]));
    const entries = facts.tasks.flatMap((task): ChatListEntry[] => {
      const worktree = worktrees.get(task.currentWorktreeId ?? '');
      const match = wanted ? found(wanted, task, {
        messages: messages.get(task.id) ?? [], runs: runs.get(task.id) ?? [], branch: worktree?.branchName, repository: repositories.get(task.repositoryId)?.name
      }) : undefined;
      if (wanted && !match) return [];
      const of = (chat: Pick<Chat, 'id' | 'readAt' | 'pause' | 'goesOn'>) => chatState(chat, messages.get(chat.id) ?? [], runs.get(chat.id) ?? [], asking);
      const own = chats.get(task.id) ?? [];
      const stored = own.find((chat) => chat.id === task.id);
      const { at, ...main } = of(stored ?? { id: task.id });
      const sides = own.filter((chat) => chat.kind === 'SIDE' && !chat.askedBy)
        .map((chat) => ({ chatId: chat.id, title: chat.title ?? 'Side chat', ...of(chat) }));
      return [{
        taskId: task.id, chatId: task.id, title: task.title, repositoryId: task.repositoryId, kind: task.kind === 'TALK' ? 'TALK' : 'TASK',
        ...(repositories.get(task.repositoryId)?.noProject ? { noProject: true } : {}),
        ...main, at: at ?? task.createdAt, ...(stored?.pinned ? { pinned: stored.pinned } : {}), ...(task.workflowPhase === 'ARCHIVED' ? { archived: true } : {}),
        ...(task.kind === 'NORMAL' && worktree?.status === 'PRESENT' && worktree.ownership === 'MANAGED' ? { worktree: true } : {}),
        sides: sides.map(({ chatId, title, state, unread }) => ({ chatId, title, state, unread })),
        ...(match && match.in !== 'NAME' ? { match: { in: match.in, text: match.text } } : {})
      }];
    });
    return entries.sort((left, right) => (left.at < right.at ? 1 : left.at > right.at ? -1 : 0));
  }

  /** What Task Monki itself knows of a chat, for a message that points at it. */
  async facts(chatId: string): Promise<string | undefined> {
    const facts = await this.options.store.readChatFacts();
    const task = taskOf(facts, chatId);
    if (!task) return undefined;
    const last = lastRun(facts.runs, chatId, (run) => run.status === 'COMPLETED');
    const answer = last ? await runReplyText(last, this.options.readArtifact) : '';
    return [
      this.stateLine(facts, task),
      answer ? `Its last answer: ${cut(answer, FACT_ANSWER)}` : undefined
    ].filter(Boolean).join('\n');
  }

  handlers(): ClientToolHandler[] {
    return CHAT_TOOL_DEFINITIONS.map((definition) => ({
      definition,
      call: async ({ runId, arguments: value }) => {
        if (!this.options.enabled()) throw new Error('The person turned this off in Settings.');
        const run = await this.options.store.getRun(runId);
        const facts = await this.options.store.readChatFacts();
        const own = run?.chatId ? taskOf(facts, run.chatId) : undefined;
        if (!run?.chatId || !own || run.chatId !== own.id) throw new Error('Only the main chat of a task has this tool.');
        return { text: bounded(await this.call(definition.name, record(value), { run, facts, own })) };
      }
    }));
  }

  private async call(tool: ChatToolName, input: Record<string, unknown>, from: { run: RunRecord; facts: Facts; own: Task }): Promise<string> {
    const { facts, own, run } = from;
    switch (tool) {
      case 'list_chats': {
        const others = this.neighbours(facts, own);
        return others.length ? others.map((task) => `${task.title} (${task.id})\n${this.stateLine(facts, task)}`).join('\n\n') : 'There is no other chat in this repository.';
      }
      // Its own chat too: an agent that took it over has only a part of its story.
      case 'read_chat': return this.read(input.chat === own.id ? own : this.requireOther(facts, own, input.chat), input.before);
      case 'ask_chat': return this.ask(this.requireOther(facts, own, input.chat), text(input.question, 8_000), own);
      case 'write_to_chat': {
        const target = this.requireOther(facts, own, input.chat);
        const opening = facts.messages.find((message) => message.runId === run.id && !message.joined);
        const named = facts.messages.some((message) => message.runId === run.id && !message.sender &&
          message.references?.some((reference) => reference.kind === 'CHAT' && reference.chatId === target.id));
        const allowed = named && !opening?.sender && this.exchanged < CHAT_EXCHANGE_LIMIT;
        if (allowed) this.exchanged += 1;
        await this.options.sendToChat(
          { taskId: target.id, id: randomUUID(), text: text(input.message, 16_000), delivery: 'AFTER_TURN' },
          { sender: { chatId: own.id, title: own.title }, ...(allowed ? {} : { needsYes: true as const }) }
        );
        return allowed ? `Sent to "${target.title}". It arrives when the agent there is done.` : `The person sees your message in "${target.title}" and decides. Go on without waiting for it.`;
      }
      case 'reply_to_chat': {
        const opening = facts.messages.find((message) => message.runId === run.id && !message.joined);
        const target = opening?.sender ? taskOf(facts, opening.sender.chatId) : undefined;
        if (!opening?.sender || !target) throw new Error('No other chat wrote the message that started this turn.');
        if (facts.messages.some((message) => message.replyTo === opening.id)) throw new Error('You answered this message already.');
        if (this.exchanged >= CHAT_EXCHANGE_LIMIT) throw new Error('The chats exchanged enough messages. The person goes on from here.');
        this.exchanged += 1;
        await this.options.sendToChat(
          { taskId: target.id, id: randomUUID(), text: text(input.message, 16_000), delivery: 'AFTER_TURN' },
          { sender: { chatId: own.id, title: own.title }, replyTo: opening.id }
        );
        return `Sent to "${target.title}".`;
      }
    }
  }

  /** Reads one page of a chat, newest first, so an agent takes only what it needs. */
  private async read(task: Task, before: unknown): Promise<string> {
    const detail = await this.options.store.getTaskDetail(task.id);
    const said = await readChatConversation(detail, task.id, this.options.readArtifact);
    const entries = [
      ...said.messages.map((entry) => ({ ...entry, who: entry.by ?? 'Person' })), ...said.answers.map((entry) => ({ ...entry, who: `Agent, ${entry.by}` }))
    ].sort((left, right) => left.at.localeCompare(right.at));
    const end = typeof before === 'number' && Number.isInteger(before) ? Math.min(Math.max(before - 1, 0), entries.length) : entries.length;
    const start = Math.max(0, end - READ_PAGE);
    const facts = await this.options.store.readChatFacts();
    return [
      `${task.title}\n${this.stateLine(facts, task)}`,
      ...entries.slice(start, end).map((entry, index) => `${start + index + 1}. ${entry.who}, ${entry.at}:\n${cut(entry.text, READ_ENTRY_LIMIT)}`),
      start > 0 ? `There are ${start} earlier entries. Read them with before: ${start + 1}.` : undefined
    ].filter(Boolean).join('\n\n');
  }

  /** A side chat of the other task answers, with its memory and read-only; it is a copy, so it cannot ask on. */
  private async ask(target: Task, question: string, own: Task): Promise<string> {
    if (this.exchanged >= CHAT_EXCHANGE_LIMIT) throw new Error('The chats exchanged enough messages. Ask the person instead.');
    this.exchanged += 1;
    const sender: ChatSender = { chatId: own.id, title: own.title };
    const chatId = randomUUID();
    const id = randomUUID();
    await this.options.sendToChat({ taskId: target.id, chatId, side: 'SIDE', id, text: question }, { sender });
    await this.options.store.updateChat(target.id, chatId, ({ chat }) => { chat.askedBy = sender; chat.title = chatTitleFrom(question); });
    const until = Date.now() + ASK_WAIT_MS;
    while (Date.now() < until) {
      const message = (await this.options.store.listChatMessages(chatId)).find((candidate) => candidate.id === id);
      if (!message) throw new Error('The person took the question back.');
      if (message.state === 'NOT_SENT') throw new Error('The copy could not start.');
      const run = message.runId ? await this.options.store.getRun(message.runId) : undefined;
      if (run && !isTurnUnderWay(run.status)) {
        const answer = run.status === 'COMPLETED' ? await runReplyText(run, this.options.readArtifact) : '';
        if (!answer) throw new Error('The copy ended without an answer.');
        return `A copy of "${target.title}" answers:\n${answer}`;
      }
      await new Promise((resolve) => { setTimeout(resolve, ASK_LOOK_MS); });
    }
    throw new Error('The copy did not answer in ten minutes.');
  }

  /** After a turn changed files: which other open work of the repository can no longer be joined with it by itself. */
  async checkConflicts(taskId: string): Promise<void> {
    const facts = await this.options.store.readChatFacts();
    const own = facts.tasks.find((task) => task.id === taskId);
    const place = own && workOf(facts, own);
    if (!own || !place) return;
    const mine = await this.options.trees.capture(place.path);
    const myFiles = new Set((await this.options.trees.filesBetween(place.path, place.base, mine)).map((file) => file.path));
    const found: ChatConflict[] = [];
    const others = this.neighbours(facts, own).filter((task) => ['IN_PROGRESS', 'REVIEW', 'IN_REVIEW'].includes(task.workflowPhase));
    for (const other of others) {
      const work = workOf(facts, other);
      if (!work) continue;
      const files = await this.collision(place, mine, myFiles, work).catch((error: unknown) => {
        this.options.log?.(`Conflicts of ${taskId} with ${other.id} are not known: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      });
      if (!files) continue;
      if (files.length) found.push({ chatId: other.id, title: other.title, files });
      await this.keepConflict(facts, other.id, own, files);
    }
    await this.keepConflicts(facts, taskId, found);
  }

  private async collision(place: Work, mine: string, myFiles: ReadonlySet<string>, other: Work): Promise<string[]> {
    const theirs = await this.options.trees.capture(other.path);
    const shared = (await this.options.trees.filesBetween(other.path, other.base, theirs)).filter((file) => myFiles.has(file.path));
    return shared.length ? this.options.trees.conflictsBetween(place.path, place.base, mine, theirs) : [];
  }

  private async keepConflict(facts: Facts, chatId: string, other: Task, files: string[]): Promise<void> {
    const kept = facts.chats.find((chat) => chat.id === chatId)?.conflicts ?? [];
    const next = [...kept.filter((conflict) => conflict.chatId !== other.id), ...(files.length ? [{ chatId: other.id, title: other.title, files }] : [])];
    await this.keepConflicts(facts, chatId, next);
  }

  private async keepConflicts(facts: Facts, chatId: string, conflicts: ChatConflict[]): Promise<void> {
    const kept = facts.chats.find((chat) => chat.id === chatId)?.conflicts ?? [];
    if (JSON.stringify(kept) === JSON.stringify(conflicts)) return;
    await this.options.store.updateChat(chatId, chatId, ({ chat }) => {
      if (conflicts.length) chat.conflicts = conflicts;
      else delete chat.conflicts;
    });
    this.options.events.emit({ type: 'chat.updated', taskId: chatId, payload: { chatId }, at: new Date().toISOString() });
  }

  /** The other open chats of the same repository. */
  private neighbours(facts: Facts, own: Task): Task[] {
    // Chats without a project have nothing in common but their folder.
    if (facts.repositories.find((repository) => repository.id === own.repositoryId)?.noProject) return [];
    return facts.tasks.filter((task) => task.id !== own.id && task.repositoryId === own.repositoryId && task.workflowPhase !== 'ARCHIVED');
  }

  private requireOther(facts: Facts, own: Task, id: unknown): Task {
    const task = typeof id === 'string' ? this.neighbours(facts, own).find((candidate) => candidate.id === id) : undefined;
    if (!task) throw new Error('No other chat of this repository has this id. Find it with list_chats.');
    return task;
  }

  private stateLine(facts: Facts, task: Task): string {
    const run = lastRun(facts.runs, task.id);
    const worktree = facts.worktrees.find((candidate) => candidate.id === task.currentWorktreeId);
    const files = (run?.changes?.files ?? 0) > 0 ? `${run!.changes!.files} files changed in its last turn` : undefined;
    return [
      run && isTurnUnderWay(run.status) ? 'Works now.' : run ? 'Rests.' : 'Has not started.',
      worktree && worktree.ownership === 'MANAGED' ? `Branch ${worktree.branchName}.` : undefined,
      files ? `${files}.` : undefined,
      task.projection.summary ? cut(task.projection.summary, 200) : undefined
    ].filter(Boolean).join(' ');
  }
}

interface Work { path: string; base: string }

function workOf(facts: Facts, task: Task): Work | undefined {
  if (task.kind !== 'NORMAL') return undefined;
  const worktree = facts.worktrees.find((candidate) => candidate.id === task.currentWorktreeId && candidate.status === 'PRESENT');
  return worktree ? { path: worktree.worktreePath, base: worktree.baseSha } : undefined;
}

function chatState(
  chat: Pick<Chat, 'id' | 'readAt' | 'pause' | 'goesOn'>, messages: readonly ChatMessage[], runs: readonly RunRecord[], asking: ReadonlyMap<string, InteractionRequestRecord>
): Pick<ChatListEntry, 'state' | 'needs' | 'command' | 'held' | 'failed' | 'unread' | 'answered' | 'since'> & { at?: string } {
  const run = runs.reduce<RunRecord | undefined>((last, candidate) => (!last || candidate.startedAt > last.startedAt ? candidate : last), undefined);
  const live = messages.filter((message) => !message.setAside);
  const at = live.reduce<string | undefined>((last, message) => (!last || message.createdAt > last ? message.createdAt : last), run?.endedAt ?? run?.startedAt);
  const unread = Boolean(run?.endedAt && (!chat.readAt || run.endedAt > chat.readAt));
  const failure = run ? turnFailure(run) : undefined;
  const failed = Boolean(failure && failure.cause !== 'STOPPED');
  const base = { unread, answered: Boolean(run?.endedAt), ...(failed ? { failed: true as const } : {}), ...(at ? { at } : {}) };
  const asks = run ? asking.get(run.id) : undefined;
  if (asks) return { ...base, state: 'NEEDS_PERSON', ...askedFor(asks) };
  if (live.some((message) => message.needsYes)) return { ...base, state: 'NEEDS_PERSON', needs: 'YES' };
  if (run && isTurnUnderWay(run.status)) return { ...base, state: 'WORKING', since: run.startedAt };
  // The person took the step already: it goes on by itself.
  if (chat.goesOn) return { ...base, state: 'WAITING' };
  if (failed && unread) return { ...base, state: 'NEEDS_PERSON', needs: 'FAILED' };
  const waiting = live.filter((message) => message.state === 'WAITING');
  if (waiting.some((message) => message.held) && chat.pause && chat.pause.cause !== 'STOPPED') return { ...base, state: 'NEEDS_PERSON', needs: 'HELD', held: chat.pause.cause };
  // One with a turn of its own is being started now; the others wait for something.
  const next = waiting.filter((message) => !message.held);
  return { ...base, state: next.some((message) => message.runId) ? 'WORKING' : next.length ? 'WAITING' : 'QUIET' };
}

/** The first place where a search finds the words: the name, then what was said, then the branch and the repository. */
function found(wanted: string, task: Task, chat: { messages: readonly ChatMessage[]; runs: readonly RunRecord[]; branch: string | undefined; repository: string | undefined }):
  { in: 'NAME' | NonNullable<ChatListEntry['match']>['in']; text: string } | undefined {
  const holds = (text: string | undefined): text is string => Boolean(text?.toLocaleLowerCase().includes(wanted));
  if (holds(task.title)) return { in: 'NAME', text: task.title };
  for (const text of [...chat.messages.map((message) => message.text), ...chat.runs.map((run) => run.finalMessage ?? ''), task.prompt]) {
    if (!holds(text)) continue;
    const at = text.toLocaleLowerCase().indexOf(wanted);
    const from = Math.max(0, at - MATCH_BEFORE);
    return { in: 'WORDS', text: `${from ? '…' : ''}${text.slice(from, at + wanted.length + MATCH_AFTER).replace(/\s+/gu, ' ').trim()}` };
  }
  if (holds(chat.branch)) return { in: 'BRANCH', text: chat.branch };
  return holds(chat.repository) ? { in: 'REPOSITORY', text: chat.repository } : undefined;
}

function taskOf(facts: Facts, chatId: string): Task | undefined {
  return facts.tasks.find((task) => task.id === chatId);
}

function lastRun(runs: readonly RunRecord[], chatId: string, accepts: (run: RunRecord) => boolean = () => true): RunRecord | undefined {
  return runs.filter((run) => run.chatId === chatId && run.mode !== 'SUBAGENT' && accepts(run)).sort((left, right) => left.startedAt.localeCompare(right.startedAt)).at(-1);
}

function groupBy<T>(values: readonly T[], key: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const group = groups.get(key(value));
    if (group) group.push(value);
    else groups.set(key(value), [value]);
  }
  return groups;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('The tool input must be an object.');
  return value as Record<string, unknown>;
}

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(`The text must have 1 to ${limit} characters.`);
  return value.trim();
}

function cut(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit).trimEnd()}…`;
}

function bounded(value: string): string {
  const bytes = Buffer.from(value, 'utf8');
  return bytes.byteLength <= CLIENT_TOOL_MAX_TEXT_BYTES ? value : `${bytes.subarray(0, CLIENT_TOOL_MAX_TEXT_BYTES - 200).toString('utf8')}\n… The rest does not fit.`;
}
