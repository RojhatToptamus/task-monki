import { randomUUID } from 'node:crypto';
import type { Chat, ChatMessage, ChatVersion, GoBackInChatRequest, GoingBackPreview, ReturnToChatVersionRequest, SendChatMessageRequest } from '../../shared/chat';
import type { RunRecord, TaskDetailSnapshot, WorktreeRecord } from '../../shared/contracts';
import { UserFacingError } from '../../shared/userFacingError';
import type { ReviewSnapshotStore } from '../git/ReviewSnapshotStore';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';
import { chatRuns } from './chatConversation';
import type { ChatService } from './ChatService';

export interface ChatVersionsOptions {
  store: Pick<SqliteTaskStore, 'getTaskDetail' | 'updateChat' | 'setTaskSession'>;
  chats: Pick<ChatService, 'stop'> & { send(input: SendChatMessageRequest): Promise<ChatMessage> };
  /** The first message that stands in the chat is what its task is about. */
  goal(taskId: string, words: string): Promise<void>;
  trees: Pick<ReviewSnapshotStore, 'capture' | 'pinTurn' | 'filesBetween' | 'restorePlan' | 'restore'>;
  /** Waits until no turn of the chat works. */
  quiet(taskId: string): Promise<void>;
  /** Runs `action` once nothing else changes the task. */
  withTask<T>(taskId: string, label: string, action: () => Promise<T>): Promise<T>;
  /** The files changed outside a turn. */
  filesChanged(taskId: string): Promise<void>;
}

/**
 * Going back in a main chat. Nothing is lost: what stood after the chosen place becomes an older
 * version with the session that holds its memory and, where the files went back too, its files.
 */
export class ChatVersions {
  constructor(private readonly options: ChatVersionsOptions) {}

  async preview(input: { taskId: string; messageId: string }): Promise<GoingBackPreview> {
    const detail = await this.options.store.getTaskDetail(input.taskId);
    const { message, run, own } = place(detail, input.messageId);
    const messages = own.filter((candidate) => standsFrom(detail, message, run)(candidate) && !candidate.sender).length;
    const worktree = presentWorktree(detail);
    if (!worktree || !run.changes) return { messages, files: [] };
    const now = await this.options.trees.capture(worktree.worktreePath);
    const last = chatRuns(detail, detail.task.id).at(-1);
    const [files, plan, byHand] = await Promise.all([
      this.options.trees.filesBetween(worktree.worktreePath, now, run.changes.before),
      this.options.trees.restorePlan(worktree.worktreePath, now, run.changes.before),
      last?.changes?.after ? this.options.trees.filesBetween(worktree.worktreePath, last.changes.after, now) : []
    ]);
    const hand = new Set(byHand.flatMap((file) => [file.path, ...(file.previousPath ? [file.previousPath] : [])]));
    const kept = new Set(plan.kept);
    return { messages, files: files.flatMap(({ path, previousPath }) => (kept.has(path)
      ? [...(previousPath ? [{ path: previousPath, own: hand.has(previousPath) }] : []), { path, own: false, kept: true as const }]
      : [{ path, own: hand.has(path) || Boolean(previousPath && hand.has(previousPath)) }])) };
  }

  /** Sends the changed words from the place of the old message. The memory ends with the turn before it. */
  async goBack(input: GoBackInChatRequest): Promise<ChatMessage> {
    const { taskId } = input;
    const known = await this.options.store.getTaskDetail(taskId);
    // Asked again after a lost answer: what was done is not done a second time.
    const sent = known.chatMessages.find((candidate) => candidate.id === input.id);
    if (sent) return sent;
    const { message } = place(known, input.messageId);
    await this.options.chats.stop({ taskId });
    await this.options.quiet(taskId);
    await this.options.withTask(taskId, 'Going back in the chat', async () => {
      const detail = await this.options.store.getTaskDetail(taskId);
      const { message: old, run, before } = place(detail, input.messageId);
      const version = randomUUID();
      const tree = input.restoreFiles ? await this.restore(detail, version, run.changes?.before) : undefined;
      await this.options.store.updateChat(taskId, taskId, ({ chat, messages }) => {
        setAside(chat, messages, { id: version, ...memoryOf(detail), ...(tree ? { tree } : {}) }, standsFrom(detail, old, run));
        delete chat.pause;
        delete chat.startsFrom;
        delete chat.fresh;
        // Before the first message of a branch stands the answer that it was branched from.
        if (before) chat.startsFrom = { taskId, chatId: taskId, sessionId: before.sessionId, runId: before.id };
        else if (chat.origin) chat.startsFrom = chat.origin;
        else chat.fresh = true;
      });
      if (tree) await this.options.filesChanged(taskId);
    });
    return this.options.chats.send({
      taskId, id: input.id, text: input.text, ...(input.attachmentDraftId ? { attachmentDraftId: input.attachmentDraftId } : {}), ...(message.attachmentIds?.length ? { attachmentIds: message.attachmentIds } : {}),
      ...(message.references?.length ? { references: message.references } : {})
    });
  }

  /** Puts an older version in the place of the one that stands there now, which becomes an older one itself. */
  async returnTo(input: ReturnToChatVersionRequest): Promise<void> {
    const { taskId } = input;
    await this.options.chats.stop({ taskId });
    await this.options.quiet(taskId);
    await this.options.withTask(taskId, 'Returning to an older version', async () => {
      const detail = await this.options.store.getTaskDetail(taskId);
      const chat = detail.chats.find((candidate) => candidate.id === taskId);
      const version = chat?.versions?.find((candidate) => candidate.id === input.version);
      if (!chat || !version) throw new UserFacingError('This version is gone.');
      const id = randomUUID();
      const tree = version.tree ? await this.restore(detail, id, version.tree) : undefined;
      await this.options.store.updateChat(taskId, taskId, ({ chat: current, messages }) => {
        const stood = new Set(version.stood);
        setAside(current, messages, { id, ...memoryOf(detail), ...(tree ? { tree } : {}) }, (message) => !stood.has(message.id));
        for (const message of messages) if (stood.has(message.id)) delete message.setAside;
        current.versions = current.versions?.filter((candidate) => candidate.id !== version.id);
        // What was held then is held again, with its cause.
        delete current.pause;
        if (version.pause) current.pause = version.pause;
        delete current.startsFrom;
        delete current.fresh;
      });
      const returned = await this.options.store.getTaskDetail(taskId);
      const first = returned.chatMessages.filter((message) => message.chatId === taskId && !message.setAside).sort((left, right) => left.order - right.order)[0];
      if (first && !first.sender) await this.options.goal(taskId, first.text);
      const last = chatRuns(returned, taskId).at(-1);
      // Its session ends where the version ends, so its next turn goes on in it.
      if (last) await this.options.store.setTaskSession(taskId, last.sessionId, last.id);
      if (tree) await this.options.filesChanged(taskId);
    });
  }

  /** Puts the files of a tree into the worktree, and keeps those that stood there. */
  private async restore(detail: TaskDetailSnapshot, version: string, to: string | undefined): Promise<string | undefined> {
    const worktree = presentWorktree(detail);
    if (!worktree || !to) throw new UserFacingError('The files of that time were not kept.');
    const now = await this.options.trees.capture(worktree.worktreePath);
    await this.options.trees.pinTurn(worktree.worktreePath, detail.task.id, version, 'after', now);
    await this.options.trees.restore(worktree.worktreePath, now, to);
    return now;
  }
}

function memoryOf(detail: TaskDetailSnapshot): Pick<ChatVersion, 'sessionId'> {
  return detail.task.currentAgentSessionId ? { sessionId: detail.task.currentAgentSessionId } : {};
}

/** Makes an older version of the chat as it stands, and takes out of it what does not go on. Where all of it goes on, there is nothing to return to. */
function setAside(chat: Chat, messages: ChatMessage[], version: Pick<ChatVersion, 'id' | 'sessionId' | 'tree'>, leaves: (message: ChatMessage) => boolean): void {
  const standing = messages.filter((message) => !message.setAside);
  const stood = standing.map((message) => message.id);
  const left = standing.filter(leaves);
  if (!left.length) return;
  for (const message of left) message.setAside = { version: version.id };
  chat.versions = [...(chat.versions ?? []), { ...version, at: new Date().toISOString(), stood, ...(chat.pause ? { pause: chat.pause } : {}) }];
}

/**
 * What stands from a turn on, as its agent lived it: turns can run in another order than their messages
 * were written, and the agent's memory and the files follow the turns. What has no turn yet stands where it was written.
 */
function standsFrom(detail: TaskDetailSnapshot, message: ChatMessage, run: RunRecord): (candidate: ChatMessage) => boolean {
  const started = new Map(detail.runs.map((candidate) => [candidate.id, candidate.startedAt]));
  return (candidate) => {
    const at = candidate.runId ? started.get(candidate.runId) : undefined;
    return at === undefined ? candidate.order >= message.order : at >= run.startedAt;
  };
}

/** The old message with the turn it opened, and the turn before it that still counts. */
function place(detail: TaskDetailSnapshot, messageId: string): { message: ChatMessage; run: RunRecord; before?: RunRecord; own: ChatMessage[] } {
  const own = detail.chatMessages.filter((message) => message.chatId === detail.task.id && !message.setAside).sort((left, right) => left.order - right.order);
  const message = own.find((candidate) => candidate.id === messageId);
  const runs = chatRuns(detail, detail.task.id);
  const run = message?.runId && !message.joined && !message.sender ? runs.find((candidate) => candidate.id === message.runId) : undefined;
  if (!message || !run) throw new UserFacingError('You can go back to a message that started a turn.');
  const before = runs.filter((candidate) => candidate.startedAt < run.startedAt).at(-1);
  return { message, run, own, ...(before ? { before } : {}) };
}

function presentWorktree(detail: TaskDetailSnapshot): WorktreeRecord | undefined {
  if (detail.task.kind !== 'NORMAL') return undefined;
  return detail.worktrees.find((worktree) => worktree.id === detail.task.currentWorktreeId && worktree.status === 'PRESENT');
}
