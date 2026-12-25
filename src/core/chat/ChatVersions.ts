import { randomUUID } from 'node:crypto';
import type { Chat, ChatMessage, GoBackInChatRequest, GoingBackPreview, ReturnToChatVersionRequest } from '../../shared/chat';
import type { RunRecord, TaskDetailSnapshot, WorktreeRecord } from '../../shared/contracts';
import { UserFacingError } from '../../shared/userFacingError';
import type { ReviewSnapshotStore } from '../git/ReviewSnapshotStore';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';
import { chatRuns } from './chatConversation';
import type { ChatService } from './ChatService';

export interface ChatVersionsOptions {
  store: Pick<SqliteTaskStore, 'getTaskDetail' | 'updateChat' | 'setTaskSession'>;
  chats: Pick<ChatService, 'send' | 'stop' | 'settled'>;
  trees: Pick<ReviewSnapshotStore, 'capture' | 'pinTurn' | 'filesBetween' | 'restore'>;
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
    const messages = own.filter((candidate) => candidate.order >= message.order && !candidate.sender).length;
    const worktree = presentWorktree(detail);
    if (!worktree || !run.changes) return { messages, files: [] };
    const now = await this.options.trees.capture(worktree.worktreePath);
    const last = chatRuns(detail, detail.task.id).at(-1);
    const [files, byHand] = await Promise.all([
      this.options.trees.filesBetween(worktree.worktreePath, now, run.changes.before),
      last?.changes?.after ? this.options.trees.filesBetween(worktree.worktreePath, last.changes.after, now) : []
    ]);
    const hand = new Set(byHand.flatMap((file) => [file.path, ...(file.previousPath ? [file.previousPath] : [])]));
    return { messages, files: files.map((file) => ({ path: file.path, own: hand.has(file.path) || Boolean(file.previousPath && hand.has(file.previousPath)) })) };
  }

  /** Sends the changed words from the place of the old message. The memory ends with the turn before it. */
  async goBack(input: GoBackInChatRequest): Promise<ChatMessage> {
    const { taskId } = input;
    const known = await this.options.store.getTaskDetail(taskId);
    const { message } = place(known, input.messageId);
    await this.options.chats.stop({ taskId });
    await this.options.quiet(taskId);
    await this.options.withTask(taskId, 'Going back in the chat', async () => {
      const detail = await this.options.store.getTaskDetail(taskId);
      const { run, before } = place(detail, input.messageId);
      const version = randomUUID();
      const tree = input.restoreFiles ? await this.restore(detail, version, run.changes?.before) : undefined;
      await this.options.store.updateChat(taskId, taskId, ({ chat, messages }) => {
        const after = messages.filter((candidate) => !candidate.setAside && candidate.order < message.order).reduce((last, candidate) => Math.max(last, candidate.order), 0);
        setAside(chat, messages, { version, after, ...(detail.task.currentAgentSessionId ? { sessionId: detail.task.currentAgentSessionId } : {}), ...(tree ? { tree } : {}) });
        delete chat.startsFrom;
        if (before) chat.startsFrom = { taskId, chatId: taskId, sessionId: before.sessionId, runId: before.id };
        else chat.fresh = true;
      });
      if (tree) await this.options.filesChanged(taskId);
    });
    return this.options.chats.send({
      taskId, id: input.id, text: input.text, ...(message.attachmentIds?.length ? { attachmentIds: message.attachmentIds } : {}),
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
        setAside(current, messages, { version: id, after: version.after, ...(detail.task.currentAgentSessionId ? { sessionId: detail.task.currentAgentSessionId } : {}), ...(tree ? { tree } : {}) });
        for (const message of messages) if (message.setAside?.version === version.id) delete message.setAside;
        current.versions = current.versions?.filter((candidate) => candidate.id !== version.id);
        delete current.startsFrom;
        delete current.fresh;
      });
      const returned = await this.options.store.getTaskDetail(taskId);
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

function setAside(chat: Chat, messages: ChatMessage[], version: { version: string; after: number; sessionId?: string; tree?: string }): void {
  const { version: id, ...rest } = version;
  for (const message of messages) {
    if (message.setAside || message.order <= version.after) continue;
    message.setAside = { version: id };
    delete message.held;
  }
  chat.versions = [...(chat.versions ?? []), { id, at: new Date().toISOString(), ...rest }];
  delete chat.pause;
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
