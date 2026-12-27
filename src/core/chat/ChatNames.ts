import { chatNameFrom } from '../../shared/chat';
import type { RunRecord, Task } from '../../shared/contracts';
import { ownWords } from '../../shared/quotedText';
import type { AgentRuntimeRegistry } from '../agent/AgentRuntimeRegistry';
import type { AppEventBus } from '../runner/AppEventBus';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';
import { chatRuns } from './chatConversation';

/** The first words say what a chat is about; a pasted file after them says no more. */
const WORDS_LIMIT = 1_500;

/**
 * Gives a chat that is named by its first words a better name. Most agents name their sessions by themselves; one that
 * does not is asked beside the chat. The first words stand until a name comes, and for good where none does: nothing
 * waits for a name and nobody is told that one failed.
 */
export class ChatNames {
  constructor(private readonly options: {
    store: Pick<SqliteTaskStore, 'getTaskDetail' | 'nameTaskFromAgent'>;
    runtimes: Pick<AgentRuntimeRegistry, 'require'>;
    events: Pick<AppEventBus, 'emit'>;
  }) {}

  /** The chat's agent has its first words. */
  firstTurnStarted(task: Task, run: RunRecord, words: string): void {
    const quote = ownWords(words).trim().slice(0, WORDS_LIMIT);
    if (!task.namedByFirstWords || !quote) return;
    void (async () => {
      const adapter = this.options.runtimes.require(run.runtimeId);
      if (!adapter.nameChat) return;
      // The account that the chat runs on answers for its name too.
      const session = (await this.options.store.getTaskDetail(task.id)).agentSessions.find((record) => record.id === run.sessionId);
      const { model } = run.requestedSettings;
      const name = await adapter.nameChat({
        words: quote, ...(session?.connectionId ? { connectionId: session.connectionId } : {}), ...(model ? { model } : {})
      });
      if (name) await this.take(task.id, run.sessionId, name);
    })().catch(() => undefined);
  }

  /** Only the session that the chat began with names it: a later one knows the chat from a handover, and a side chat is about something else. */
  async take(taskId: string, sessionId: string, given: string): Promise<void> {
    const name = chatNameFrom(given);
    const detail = await this.options.store.getTaskDetail(taskId);
    if (!name || !detail.task.namedByFirstWords || chatRuns(detail, taskId)[0]?.sessionId !== sessionId) return;
    if (!await this.options.store.nameTaskFromAgent(taskId, name)) return;
    const { task } = await this.options.store.getTaskDetail(taskId);
    this.options.events.emit({ type: 'task.updated', taskId, payload: task, at: new Date().toISOString() });
  }
}
