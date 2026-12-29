import type { BotLead } from '../../shared/bot';
import { isTurnUnderWay } from '../../shared/chat';
import type { RunRecord, TaskSnapshot } from '../../shared/contracts';
import type { BotOperations } from '../../shared/host/operations';
import { BotPart, type BotHost } from './BotHost';
import type { BotLooks } from './BotLooks';
import type { BotPermissions } from './BotPermissions';
import { oneLine } from './botPrompts';

/** An agent takes a moment to end after it was told to. After that the app ends its program, and waits once more. */
const END_MS = 10_000;
const LOOK_EVERY_MS = 200;

/** The turns of a task that work for the bot: its own chat's and its reviews. A side chat is the person's. */
function worksIn(taskId: string, { runs }: Pick<TaskSnapshot, 'runs'>): RunRecord[] {
  return runs.filter((run) => run.taskId === taskId && (run.chatId === taskId || run.mode === 'REVIEW') && isTurnUnderWay(run.status));
}

/** A message whose turn is being started, before its run is known. */
function starts(taskId: string, { chatMessages }: Pick<TaskSnapshot, 'chatMessages'>): boolean {
  return chatMessages.some((message) => message.chatId === taskId && message.state === 'WAITING' && message.runId !== undefined);
}

/** How the work of a bot ends by the person's word. No model is asked, nothing is deleted, and nothing of it goes on by itself. */
export class BotStop extends BotPart {
  override readonly operations: Partial<BotOperations> = { stopAll: async ({ botId }) => {
    // The rights end first, so nothing is pushed, merged or let through while the turns end.
    await this.permissions.endNow(botId);
    return this.all(botId, 'You stopped everything');
  } };

  constructor(host: BotHost, private readonly permissions: BotPermissions, private readonly looks: BotLooks) {
    super(host);
  }

  /** Stops every task that the bot leads, and its own turn. Names the tasks whose agent works on. */
  async all(botId: string, reason: string, { runId, own = true }: { runId?: string; own?: boolean } = {}): Promise<{ working: string[] }> {
    const { bots, database } = this.host.stores;
    const at = this.host.now().toISOString();
    const leads = await database.write(async () => {
      const open = await bots.list('leads', { bot_id: botId, state: 'LEADS' });
      for (const lead of open) await bots.changeLead(lead.taskId, withoutSteps);
      for (const card of await bots.list('questions', { bot_id: botId, state: 'OPEN' })) if (card.kind === 'STEP') await bots.save('questions', { ...card, state: 'WITHDRAWN', updatedAt: at });
      return open;
    });
    const bot = (await bots.bots()).find(({ id }) => id === botId);
    this.host.changed({ botId, what: 'QUESTION' });
    const chats = [...leads.map(({ taskId }) => taskId), ...(own && bot ? [bot.taskId] : [])];
    const [working] = await Promise.all([
      this.end(chats, leads, reason, runId),
      // One that does not end keeps no turn from its end.
      this.looks.endAll(botId).catch((error: unknown) => this.host.log(`A preview or a look did not stop: ${String(error)}`))
    ]);
    this.host.changed({ botId, what: 'WORK' });
    return { working: working.filter((taskId) => leads.some((lead) => lead.taskId === taskId)) };
  }

  /** Stops one led task. Answers whether nothing works there any more. */
  async task(lead: BotLead, reason: string, runId?: string): Promise<boolean> {
    await this.host.stores.bots.changeLead(lead.taskId, withoutSteps);
    const working = await this.end([lead.taskId], [lead], reason, runId);
    this.host.changed({ botId: lead.botId, what: 'WORK' });
    return !working.length;
  }

  private async end(chats: readonly string[], leads: readonly BotLead[], reason: string, runId?: string): Promise<string[]> {
    const { bots, tasks } = this.host.stores;
    const before = await tasks.snapshot();
    const quietly = (what: Promise<unknown>) => what.catch((error: unknown) => this.host.log(`A turn did not stop: ${error instanceof Error ? error.message : String(error)}`));
    // Nobody waits for the slowest: each is told at once, and one that does not answer is ended below.
    for (const taskId of chats) {
      void quietly(this.host.work.stopChat({ taskId }));
      for (const review of worksIn(taskId, before)) if (review.mode === 'REVIEW') void quietly(this.host.work.cancelRun({ runId: review.id }));
    }
    let left = await this.untilQuiet(chats);
    if (left.length && await this.endProgram(left)) left = await this.untilQuiet(chats);
    for (const { taskId, botId } of leads) {
      const task = before.tasks.find(({ id }) => id === taskId);
      const waited = before.chatMessages.some((message) => message.chatId === taskId && message.state === 'WAITING' && !message.held);
      if (!task || (!worksIn(taskId, before).length && !waited)) continue;
      await bots.log({ botId, taskId, repositoryId: task.repositoryId, at: this.host.now().toISOString(), kind: 'STOPPED', words: oneLine(task.title, 200), note: `Stopped. ${reason}`, ...(runId ? { runId } : {}) });
    }
    return left;
  }

  /**
   * Ends the program of agents that do not stop. One program can run the person's own chats too: those are not the bot's
   * to end, so such an agent works on, and the page names its task. Answers whether one was ended.
   */
  async endProgram(taskIds: readonly string[]): Promise<boolean> {
    const { runs, ...all } = await this.host.stores.tasks.snapshot();
    const leads = new Set((await this.host.stores.bots.list('leads', { state: 'LEADS' })).map(({ taskId }) => taskId));
    const persons = (run: RunRecord) => runs.some((other) => other.serverInstanceId === run.serverInstanceId && isTurnUnderWay(other.status) && !taskIds.includes(other.taskId) &&
      !leads.has(other.taskId) && all.tasks.find(({ id }) => id === other.taskId)?.botId === undefined);
    const alone = taskIds.filter((taskId) => {
      const working = worksIn(taskId, { runs });
      return working.length > 0 && working.every((run) => run.serverInstanceId !== undefined && !persons(run));
    });
    await Promise.all(alone.map((taskId) => this.host.work.stopChat({ taskId, force: true }).catch((error: unknown) => this.host.log(`An agent did not end: ${String(error)}`))));
    return alone.length > 0;
  }

  /** The chats in which something still works after a while. */
  private async untilQuiet(chats: readonly string[]): Promise<string[]> {
    for (const until = performance.now() + END_MS; ;) {
      const all = await this.host.stores.tasks.snapshot();
      const left = chats.filter((taskId) => worksIn(taskId, all).length > 0 || starts(taskId, all));
      if (!left.length || performance.now() > until) return left;
      await new Promise((resolve) => { setTimeout(resolve, LOOK_EVERY_MS); });
    }
  }
}

/** What would still go out for a task. */
function withoutSteps({ deliver: _deliver, allowed: _allowed, ...lead }: BotLead): BotLead {
  return lead;
}
