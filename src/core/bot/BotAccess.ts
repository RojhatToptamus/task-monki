import { randomUUID } from 'node:crypto';
import type { InteractionRequestRecord } from '../../shared/agent';
import { BOT_LIMITS, type AskedStep, type BotLead, type BotPermission } from '../../shared/bot';
import { REFUSALS_AT_MOST } from '../../shared/botNotices';
import { mayAct } from '../../shared/botRights';
import { stepAnswers } from '../../shared/botSteps';
import { isTurnUnderWay } from '../../shared/chat';
import type { AppUpdateEvent, RunRecord, TaskSnapshot } from '../../shared/contracts';
import type { BotOperations } from '../../shared/host/operations';
import { UserFacingError } from '../../shared/userFacingError';
import { agentNameOf } from '../chat/chatPrompts';
import type { BotTurnPort } from '../chat/ChatTurns';
import { BotPart, type BotHost } from './BotHost';
import type { BotPermissions } from './BotPermissions';
import { NOBODY_HERE, oneLine, reasonOf } from './botPrompts';
import type { BotStop } from './BotStop';
import { answerTo, commandOf, isApproval, mayBeReviewed, mayPass } from './commandAnswers';
import { refusedIn } from './refusedCommands';

/** After a step that did not work the next look comes then. */
const AGAIN_MS = 1_000;
/** So long a message of the bot waits until a reviewer is gone. */
const END_MS = 10_000;
const LOOK_EVERY_MS = 200;
/** The person or the bot settled it. The rest ended without an answer. */
const SETTLED: ReadonlySet<InteractionRequestRecord['status']> = new Set(['RESOLVED', 'DECLINED', 'CANCELED']);

/**
 * What the agents of led tasks may run without the person. While the right to approve holds, a turn gets its agent's own
 * reviewer where one may decide (`mayBeReviewed`), and the app answers what is left: yes to what the person approved
 * before, no to all else, so nothing waits. What was lent stands in the turn alone and ends with the right.
 * A sandbox, a network or full access is never lent.
 */
export class BotAccess extends BotPart {
  override readonly operations: Partial<BotOperations> = { allowRefused: (input) => this.allowRefused(input) };
  /** The task that is looked at, and whether something happened in it since. None waits for another one. */
  private readonly looks = new Map<string, { again: boolean; done: Promise<void> }>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** The turn of a task that could not start over: the app answers it as it is. */
  private readonly kept = new Map<string, string>();
  private stopListening?: () => void;
  private stopped = true;

  constructor(host: BotHost, private readonly permissions: BotPermissions, private readonly stops: BotStop) {
    super(host);
  }

  override async start(): Promise<void> {
    this.stopped = false;
    this.stopListening = this.host.onEvent((event) => this.hear(event));
    await this.lookAtAll();
  }

  override async stop(): Promise<void> {
    this.stopped = true;
    this.stopListening?.();
    for (const timer of this.timers.values()) clearTimeout(timer);
    await Promise.all([...this.looks.values()].map(({ done }) => done));
  }

  /** What was lent goes back before anything else of the bot goes. */
  override async off(): Promise<void> {
    await this.lookAtAll();
  }

  /** The access of the next turn of a task, where a right gives it another than its own. */
  async lend({ taskId, runId, settings }: Parameters<BotTurnPort['lend']>[0]): ReturnType<BotTurnPort['lend']> {
    const { bots, tasks } = this.host.stores;
    const [lead, task] = [await bots.get('leads', taskId), await tasks.getTask(taskId)];
    // An agent that never asks has nothing to be approved.
    if (lead?.state !== 'LEADS' || !task || settings.approvalPolicy?.toLowerCase() === 'never') return undefined;
    // What the person let through once is asked for again, and nobody but the app hears it.
    if (lead.allowed) return { settings: { ...settings, approvalsReviewer: 'user' } };
    const right = await this.rightOf(lead, task.repositoryId);
    // A reviewer that the person chose for this task themself has to know the same.
    if (!right) return settings.approvalsReviewer && settings.approvalsReviewer !== 'user' ? { settings, words: NOBODY_HERE } : undefined;
    const reviewed = settings.approvalsReviewer === 'user' && mayBeReviewed(lead, task, settings) ? await this.host.work.reviewedAccess(settings) : undefined;
    await bots.changeLead(taskId, (current) => ({ ...current, borrowed: { runId, ...right, ...(reviewed ? { reviewed: true } : {}) } }));
    return { settings: reviewed ?? settings, words: NOBODY_HERE };
  }

  /**
   * A bot is about to bring words of strangers into this task, so from now on nobody but the app and the person answers
   * its agent. `false`: a reviewer is still at work there.
   */
  async strangersCome(taskId: string): Promise<boolean> {
    const { bots, tasks } = this.host.stores;
    await bots.changeLead(taskId, (current) => ({ ...current, strangers: true }));
    // A turn with a reviewer starts over without it, which takes the moment that its agent needs to end.
    for (const until = performance.now() + END_MS; ;) {
      await this.look(taskId);
      const borrowed = (await bots.get('leads', taskId))?.borrowed;
      // Without a run the turn is on its way to its agent, with the reviewer.
      const run = borrowed?.reviewed ? await tasks.getRun(borrowed.runId) : undefined;
      if (!borrowed?.reviewed || (run && !isTurnUnderWay(run.status))) return true;
      if (performance.now() > until) return false;
      await new Promise((resolve) => { setTimeout(resolve, LOOK_EVERY_MS); });
    }
  }

  /** Whether somebody else may approve in this task now, and by which permission. What the bot always has names none. */
  private async rightOf({ botId, state }: BotLead, repositoryId: string): Promise<{ permissionId?: string } | undefined> {
    const bot = (await this.host.stores.bots.bots()).find(({ id }) => id === botId);
    if (!bot || state !== 'LEADS') return undefined;
    const permission: BotPermission | undefined = await this.permissions.given(botId);
    if (!mayAct(bot, permission, 'APPROVE', repositoryId, this.now())) return undefined;
    return permission && bot.access === 'ASK' ? { permissionId: permission.id } : {};
  }

  private hear({ type, scope }: AppUpdateEvent): void {
    // Another right, or another bot: every task can be meant.
    if (type === 'bot.updated') void this.lookAtAll().catch((error: unknown) => this.host.log(`The rights in the bots' tasks were not looked at: ${reasonOf(error)}`));
    else if (['interaction.updated', 'run.started', 'run.terminal'].includes(type) && scope.kind === 'TASK') void this.look(scope.taskId);
  }

  /** Compares every led task with the rights as they are. */
  private async lookAtAll(): Promise<void> {
    const leads = (await this.host.stores.bots.list('leads')).filter(({ state, borrowed }) => state === 'LEADS' || borrowed);
    if (!leads.length) return;
    // Read once for all of them. A task that needs a second look reads again.
    const all = await this.host.stores.tasks.snapshot();
    await Promise.all(leads.map(({ taskId }) => this.look(taskId, all)));
  }

  /** `all`: the records as they were read after what happened. */
  private look(taskId: string, all?: TaskSnapshot): Promise<void> {
    const known = this.looks.get(taskId);
    if (known) {
      known.again = true;
      return known.done;
    }
    const entry = { again: true, done: Promise.resolve() };
    this.looks.set(taskId, entry);
    entry.done = (async () => {
      while (entry.again && !this.stopped) {
        entry.again = false;
        const lead = await this.host.stores.bots.get('leads', taskId);
        if (!lead || (lead.state !== 'LEADS' && !lead.borrowed)) return;
        const now = all ?? await this.host.stores.tasks.snapshot();
        all = undefined;
        await this.lookAt(lead, now);
      }
    })().catch((error: unknown) => {
      this.host.log(`What the agent of task ${taskId} may run was not settled: ${error instanceof Error ? error.message : String(error)}`);
      this.lookSoon(taskId);
    }).finally(() => {
      this.looks.delete(taskId);
      if (entry.again && !this.stopped && !this.timers.has(taskId)) void this.look(taskId);
    });
    return entry.done;
  }

  private lookSoon(taskId: string): void {
    if (this.stopped || this.timers.has(taskId)) return;
    const timer = setTimeout(() => {
      this.timers.delete(taskId);
      void this.look(taskId);
    }, AGAIN_MS);
    timer.unref();
    this.timers.set(taskId, timer);
  }

  private async lookAt(lead: BotLead, all: TaskSnapshot): Promise<void> {
    const { bots, tasks } = this.host.stores;
    const { taskId, borrowed, allowed } = lead;
    const task = all.tasks.find(({ id }) => id === taskId);
    if (!task) return;
    const runs = all.runs.filter(({ chatId }) => chatId === taskId);
    const turn = runs.find(({ status }) => isTurnUnderWay(status));
    const waits = all.chatMessages.some((message) => message.chatId === taskId && message.state === 'WAITING' && !message.held);
    if (lead.state === 'LEADS') await this.settleAsked(lead, all);
    const lent = borrowed && runs.find(({ id }) => id === borrowed.runId);
    if (borrowed && !lent) {
      // The turn is still on its way to its agent, or it never began.
      if (all.chatMessages.some((message) => message.runId === borrowed.runId && message.state === 'WAITING')) this.lookSoon(taskId);
      else await this.giveBack(taskId, borrowed.runId);
      return;
    }
    if (lent && !isTurnUnderWay(lent.status)) return this.writeDown(lead, lent, all);
    if (!turn) this.kept.delete(taskId);
    // The turn for it is over, and its agent did not ask again.
    if (allowed && !turn && !waits && runs.some(({ startedAt }) => startedAt > allowed.at)) return bots.changeLead(taskId, ({ allowed: _allowed, ...rest }) => rest);

    const right = await this.rightOf(lead, task.repositoryId);
    if (borrowed?.reviewed && (!right || lead.strangers)) return this.takeBack(lead);
    const asked = turn ? all.interactionRequests.filter((request) => request.runId === turn.id && request.status === 'PENDING' && isApproval(request)) : [];
    if (lead.state === 'LEADS') await this.settleCard(lead, task.title, asked, right !== undefined);
    if (!turn || !asked.length) return;

    const once = allowed && asked.find((request) => commandOf(request) === allowed.command);
    if (once && mayPass(once, all, allowed.command)) {
      // Taken back first: whatever becomes of the answer, it was allowed once.
      await bots.changeLead(taskId, ({ allowed: _allowed, ...rest }) => rest);
      return this.answer(once, true);
    }
    if (!right) return;
    if (borrowed?.runId !== turn.id && !allowed && this.kept.get(taskId) !== turn.id) {
      // It began without the right. It goes on with it, in the same session.
      try {
        await this.host.work.startOver({ taskId, id: randomUUID() }, await this.authorOf(lead));
        return;
      } catch (error) {
        this.kept.set(taskId, turn.id);
        throw error;
      }
    }
    for (const request of asked) await this.answer(request, mayPass(request, all));
    if (refusedIn(await tasks.snapshot(), turn.id).length >= REFUSALS_AT_MOST) await this.host.work.stopChat({ taskId });
  }

  private async answer(request: InteractionRequestRecord, yes: boolean): Promise<void> {
    const { taskId, runId, id } = request;
    const decision = answerTo(request, yes) ?? answerTo(request, false);
    // An agent that takes no answer would wait for ever.
    if (!decision) return this.host.work.stopChat({ taskId });
    await this.host.work.respondToInteraction({ taskId, runId, interactionRequestId: id, decision }, 'APP');
  }

  /** The right is over, so the reviewer goes, and the turn goes on with the access of its task. */
  private async takeBack(lead: BotLead): Promise<void> {
    const { taskId } = lead;
    try {
      await this.host.work.startOver({ taskId, id: randomUUID() }, await this.authorOf(lead));
    } catch (error) {
      // What cannot be taken back in the turn ends with its agent.
      await this.stops.endProgram([taskId]);
      throw error;
    }
  }

  private async authorOf({ botId, noteIds }: BotLead) {
    const bot = (await this.host.stores.bots.bots()).find(({ id }) => id === botId);
    return bot ? { fromBot: { botId, name: bot.name, noteIds } } : {};
  }

  private giveBack(taskId: string, runId: string): Promise<void> {
    return this.host.stores.bots.changeLead(taskId, (current) => {
      const { borrowed, ...rest } = current;
      return borrowed?.runId === runId ? rest : current;
    });
  }

  /** The turn is over: what was refused in it becomes rows that the person reads, in the same step in which the loan is forgotten. */
  private async writeDown({ taskId, botId }: BotLead, run: RunRecord, all: TaskSnapshot): Promise<void> {
    const { bots, database } = this.host.stores;
    const task = all.tasks.find(({ id }) => id === taskId)!;
    // Some agents end their turn at a refusal.
    const after = run.terminalReason === 'cancelled' ? 'stopped there' : 'went on without it';
    const note = `${oneLine(task.title, 200)}.${run.status === 'COMPLETED' ? ` ${agentNameOf(run.runtimeId)} ${after}` : ''}`;
    await database.write(async () => {
      if ((await bots.get('leads', taskId))?.borrowed?.runId !== run.id) return;
      for (const command of new Set(refusedIn(all, run.id))) {
        await bots.log({ botId, taskId, repositoryId: task.repositoryId, runId: run.id, at: run.endedAt ?? this.now(), kind: 'REFUSED', words: refusedWords(command), note });
      }
      await this.giveBack(taskId, run.id);
    });
    this.host.changed({ botId, what: 'WORK' });
  }

  /** The person answered the agent in the task, or the bot with the person's words. So the card that brought the question to the bot's chat goes. */
  private async settleAsked({ taskId, botId }: BotLead, all: TaskSnapshot): Promise<void> {
    const { bots, database } = this.host.stores;
    const settled = await database.write(async () => {
      const open = await bots.list('questions', { bot_id: botId, task_id: taskId, state: 'OPEN' });
      const over = open.filter(({ about }) => all.interactionRequests.some(({ id, status }) => id === about?.agentAsks && SETTLED.has(status)));
      for (const card of over) await bots.save('questions', { ...card, state: 'WITHDRAWN', updatedAt: this.now() });
      return over.length;
    });
    if (settled) this.host.changed({ botId, what: 'QUESTION' });
  }

  /** The first command of a led task brings one card into the bot's chat. All later ones stand in the task and in the Inbox. */
  private async settleCard({ taskId, botId }: BotLead, title: string, asked: readonly InteractionRequestRecord[], right: boolean): Promise<void> {
    const { bots } = this.host.stores;
    const ofCommands = ({ kind, about }: { kind: string; about?: { step?: AskedStep } }) => kind === 'STEP' && about?.step?.act === 'APPROVE';
    const open = await bots.list('questions', { bot_id: botId, state: 'OPEN' });
    const at = this.now();
    const card = open.find((question) => question.taskId === taskId && ofCommands(question));
    if (card) {
      if (!right && asked.some(({ id }) => id === card.about?.step?.request?.id)) return;
      await bots.save('questions', { ...card, state: 'WITHDRAWN', updatedAt: at });
      return this.host.changed({ botId, what: 'QUESTION' });
    }
    const request = asked.find((candidate) => commandOf(candidate) !== undefined && candidate.allowedActions.includes('ACCEPT'));
    // Where the chat is full of questions, it stands in the task and in the Inbox alone.
    if (right || !request || open.length >= BOT_LIMITS.openQuestions || (await bots.list('questions', { bot_id: botId })).some(ofCommands)) return;
    await bots.save('questions', {
      id: randomUUID(), botId, taskId, waits: [taskId], kind: 'STEP', words: `Let ${agentNameOf(request.runtimeId)} run this in “${oneLine(title, 200)}”?`, ...stepAnswers('APPROVE'),
      about: { step: { taskId, act: 'APPROVE', request: { id: request.id, command: commandOf(request)! } } }, state: 'OPEN', createdAt: at, updatedAt: at
    });
    this.host.changed({ botId, what: 'QUESTION' });
  }

  /** The press on the card, for the command that it shows. It is the person's own yes. */
  async approveOnce({ taskId, request }: AskedStep): Promise<void> {
    const record = (await this.host.stores.tasks.snapshot()).interactionRequests.find(({ id }) => id === request?.id);
    if (record?.taskId !== taskId || record.status !== 'PENDING') throw new UserFacingError('The agent does not wait for this any more.');
    const decision = answerTo(record, true);
    if (decision?.action !== 'ACCEPT') throw new UserFacingError('This cannot be allowed here.');
    await this.host.work.respondToInteraction({ taskId, runId: record.runId, interactionRequestId: record.id, decision });
  }

  /** The person lets through what was refused while nobody was there: once, and in these words alone. */
  private async allowRefused({ taskId, command }: { taskId: string; command: string }): Promise<void> {
    const { bots, tasks } = this.host.stores;
    const [lead, all] = [await bots.get('leads', taskId), await tasks.snapshot()];
    if (lead?.state !== 'LEADS') throw new UserFacingError('The bot does not lead this task any more.');
    if (lead.allowed?.command === command) return;
    if (!all.runs.some((run) => run.chatId === taskId && refusedIn(all, run.id).includes(command))) throw new UserFacingError('This command was not refused in this task.');
    await bots.changeLead(taskId, (current) => ({ ...current, allowed: { command, at: this.now() } }));
    try {
      await this.host.work.sendChatMessage({ taskId, id: randomUUID(), text: `You can run this command now:\n\n${command}\n\nRun it once, and go on.`, delivery: 'AFTER_TURN' }, await this.authorOf(lead));
    } catch (error) {
      await bots.changeLead(taskId, ({ allowed: _allowed, ...rest }) => rest);
      throw error;
    }
    for (const { seq, kind, words, taskId: of } of await bots.logPage(lead.botId)) {
      if (kind === 'REFUSED' && of === taskId && words === refusedWords(command)) await bots.changeLog(seq, (entry) => ({ ...entry, changed: { to: 'Allowed', at: this.now() } }));
    }
    this.host.changed({ botId: lead.botId, what: 'WORK' });
  }

  private now(): string {
    return this.host.now().toISOString();
  }
}

const refusedWords = (command: string) => `Refused \`${command}\``.slice(0, 4_000);
