import { randomUUID } from 'node:crypto';
import type { Bot, BotLead } from '../../shared/bot';
import { checksFailed, newlyRed, personWorks } from '../../shared/botLead';
import { GO_ON_WORDS, isPersonsWord, isTurnUnderWay } from '../../shared/chat';
import { checkCause } from '../../shared/checkCause';
import { canRemoveWorktree } from '../../shared/finishedWork';
import { pullRequestRefreshHold, type TaskSnapshot } from '../../shared/contracts';
import { turnFailure } from '../../shared/turnFailure';
import type { BotAgents } from './BotAgents';
import type { BotDelivery } from './BotDelivery';
import { BotPart, type BotHost } from './BotHost';
import type { BotOut } from './BotOut';
import type { BotWork } from './BotWork';
import { CrashCard } from './CrashCard';
import { checksRed, checksSaid, oneLine } from './botPrompts';
import { askHostEvery } from './hostRhythm';
import { baseKey, isHalfMerged, type LeadReader, type LedTask } from './leadFacts';
import { madeFrom } from './madeFrom';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** After the end of a task its folder stays so long, and then the task in its list. */
const FOLDER_MS = 7 * DAY;
const LISTED_MS = 30 * DAY;
/** So often failed checks go back to the agent by themselves. */
const REPAIRS = 2;
/** So many agents try to review a change. */
const REVIEWERS = 2;

/** The steps for led tasks that need no model. Each can be done again after a crash without happening twice. */
export class BotAutopilot extends BotPart {
  /** When a pull request was asked about last, also where the answer was an error. */
  private readonly asked = new Map<string, number>();
  /** Agents that did not take the review of a change. */
  private readonly declined = new Map<string, { change: string; agents: string[]; why: string }>();

  private readonly crashes: CrashCard;

  constructor(host: BotHost, private readonly reader: LeadReader, private readonly work: BotWork, private readonly agents: BotAgents, private readonly out: BotOut, private readonly delivery: BotDelivery) {
    super(host);
    this.crashes = new CrashCard(host);
  }

  /** What a turn that ended well makes past: a fault that was gone on from, and why a check was red. */
  tidied(led: LedTask): BotLead {
    const { resumed, cause, ...lead } = led.lead;
    const { run, pull } = led.facts;
    return {
      ...lead, ...(resumed && !(run?.status === 'COMPLETED' && resumed !== run.id && led.facts.unsent === undefined) ? { resumed } : {}),
      ...(cause && pull?.checks !== 'PASSING' ? { cause } : {})
    };
  }

  /** The one next step, or nothing. A task in the person's hand has none but what they pressed for. */
  async next(led: LedTask, all: TaskSnapshot): Promise<(() => Promise<unknown>) | undefined> {
    const { facts, lead, records } = led;
    const { run, pull } = facts;
    const { chat, messages, task } = records;
    const now = this.host.now().getTime();
    if (personWorks(facts, this.host.now().toISOString())) return this.delivery.isPressed(lead.taskId) ? this.delivery.due(led, all) : undefined;
    if (facts.waits) return undefined;
    // Without a turn of its agent there is nothing to go on from, but a change that was handed in all the same: the preview that the person set up.
    if (!run && !messages.length && !lead.deliver) return lead.afterTaskId ? () => this.begin(led) : undefined;

    const waiting = messages.filter(({ state }) => state === 'WAITING');
    const held = waiting.filter((message) => message.held);
    // A merge that the person pressed for is their word too.
    if (facts.crashed) return this.delivery.isPressed(lead.taskId) ? this.delivery.due(led, all) : await this.crashes.next(led);
    // The app closed before these went out. The person's own words go out only by their press.
    if (held.length && chat?.pause?.cause === 'APP_CLOSED' && !held.some(isPersonsWord)) return () => this.host.work.resumeChat({ taskId: lead.taskId });
    if (run && isTurnUnderWay(run.status)) return undefined;
    // The app reads each turn by itself. One that it did not read in time is read again, and nothing goes on from old facts.
    if (run?.unread) return now - Date.parse(run.endedAt!) >= MINUTE ? () => this.readTurn(led, run.id) : undefined;

    if (facts.halted && facts.halted !== 'STOPPED' && !(chat?.goesOn?.began)) return this.out.next(led);
    if (facts.unsent !== undefined && lead.resumed !== facts.unsent) {
      const message = messages.find(({ id }) => id === facts.unsent)!;
      return now - Date.parse(message.updatedAt) >= MINUTE ? () => this.again(led, message.id) : undefined;
    }
    if (waiting.length || (facts.halted && facts.halted !== 'STOPPED') || facts.unsent) return undefined;
    // Nothing goes on in a task that the person stopped, but for a change that they spoke of since.
    if (facts.halted === 'STOPPED') return this.delivery.due(led, all);
    const gone = run?.failure === 'MODEL_NOT_FOUND' && await this.out.modelGone(led);
    if (gone) return gone;
    if (run?.failure && run.failure !== 'STOPPED' && run.failure !== 'BLOCKED' && (!run.person || lead.letOn === run.id)) {
      const id = madeFrom(lead.taskId, 'continue', run.id);
      const due = run.failure === 'APP_CLOSED' ? !messages.some((message) => message.id === id) : lead.resumed === undefined || (lead.resumed === run.id && !messages.some((message) => message.id === id));
      if (due) return () => this.goOn(led, run.id, id);
    }

    if ((pull?.status === 'OPEN_READY' || pull?.status === 'OPEN_DRAFT') && checksFailed(pull) && pull.failing.length) {
      const base = baseKey(records);
      if (base && !this.reader.redAt.has(base)) return () => this.readBase(led, base);
      if (newlyRed(pull).length && (lead.cause?.head !== pull.head || (lead.cause.sent && !messages.some(({ id }) => id === this.checksMessage(led))))) return () => this.checksWentRed(led);
    }
    const reviewable = task?.workflowPhase === 'REVIEW' || task?.workflowPhase === 'IN_REVIEW';
    const half = isHalfMerged(records);
    // The base that the app brought in belongs to the branch before anybody reads the change, or the same change is another one afterwards and is read twice.
    if (records.git?.operationInProgress === 'merge' && !half && run && !run.failure && facts.review?.status !== 'RUNNING') return () => this.host.work.createDeliveryCommit({ taskId: lead.taskId });
    if (led.reviewNeed === 'NEEDED' && !half && reviewable && !run?.failure && facts.review?.status !== 'RUNNING' && !facts.unreviewed) {
      // Where the app is full, the person's chats, the answers that tasks wait for and red checks go first.
      return await this.host.work.hasPlaceForReview() ? () => this.review(led, all) : undefined;
    }
    return this.delivery.due(led, all);
  }

  /** Whether the Git host is asked again about the pull request: often while its checks run, and seldom otherwise. */
  readDue({ facts: { pull }, records, lead }: LedTask, all: TaskSnapshot): boolean {
    if (!pull || (pull.status !== 'OPEN_READY' && pull.status !== 'OPEN_DRAFT')) return false;
    const now = this.host.now().getTime();
    const read = records.pull!.observedAt;
    const since = pull.pushedAt ? now - Date.parse(pull.pushedAt) : Infinity;
    // Right after a push the Git host knows of no check yet.
    const runs = ['PENDING', 'STALE', 'UNKNOWN'].includes(pull.checks) || (pull.checks === 'NO_CHECKS' && since < 10 * MINUTE);
    if (now - Math.max(Date.parse(read), this.asked.get(lead.taskId) ?? 0) < askHostEvery(since, runs)) return false;
    const hold = pullRequestRefreshHold(all.events.filter((event) => event.taskId === lead.taskId), read);
    return !hold || hold.getTime() <= now;
  }

  async read({ lead }: LedTask): Promise<void> {
    this.asked.set(lead.taskId, this.host.now().getTime());
    await this.host.work.refreshGitHub({ taskId: lead.taskId });
  }

  /** What does not lead to a reading is a failure too, so that it waits longer each time and gives up. */
  private async readTurn({ lead }: LedTask, runId: string): Promise<void> {
    await this.host.work.refreshEvidence({ taskId: lead.taskId });
    if (!(await this.host.stores.tasks.getRun(runId))?.afterGitSnapshotId) throw new Error(`The files after run ${runId} could not be read.`);
  }

  /** The task that this one waited for is done: its first message goes out. Its worktree is made then, from the newest code. */
  private async begin(led: LedTask): Promise<void> {
    await this.out.beforeStart(led);
    await this.work.first(led.bot, led.lead);
    await this.log(led, 'STARTED', 'Started');
  }

  /**
   * Gives back the room of work that ended: a bot starts more tasks than a person, and each folder is a whole copy of the
   * project. Its guards are those of the person's own press, and what they hold back stays without a word. A task that
   * the person touched after its end is theirs, and no branch is deleted.
   */
  async cleanUp(bot: Bot, all: TaskSnapshot): Promise<void> {
    const { bots } = this.host.stores;
    const now = this.host.now().getTime();
    for (const { taskId, updatedAt: endedAt, seen } of await bots.list('leads', { bot_id: bot.id, state: 'ENDED' })) {
      const task = all.tasks.find(({ id }) => id === taskId);
      const since = now - Date.parse(endedAt);
      const done = seen?.pull?.status === 'MERGED' || seen?.phase === 'DONE' || seen?.answered;
      if (!task || !done || since < FOLDER_MS || task.workflowPhase === 'ARCHIVED') continue;
      if (all.chatMessages.some((message) => message.taskId === taskId && message.createdAt > endedAt && isPersonsWord(message)) || all.runs.some((run) => run.taskId === taskId && run.startedAt > endedAt)) continue;
      const refused = (what: string) => (error: unknown) => this.host.log(`${what} of ${taskId} stays: ${error instanceof Error ? error.message : String(error)}`);
      if (canRemoveWorktree(task, all.worktrees.find(({ id }) => id === task.currentWorktreeId))) {
        await this.host.work.removeWorktree({ taskId }).then(() => bots.log({
          botId: bot.id, taskId, repositoryId: task.repositoryId, at: this.host.now().toISOString(), kind: 'ENDED', words: oneLine(task.title, 200), note: 'Folder removed. The branch is still there'
        }), refused('The folder'));
      }
      if (task.kind === 'TALK' || since >= LISTED_MS) await this.host.work.transitionTask({ taskId, toPhase: 'ARCHIVED' }).catch(refused('The place in the list'));
    }
  }

  private async again({ lead }: LedTask, id: string): Promise<void> {
    await this.host.stores.bots.changeLead(lead.taskId, (current) => ({ ...current, resumed: id }));
    await this.host.work.resendChatMessage({ taskId: lead.taskId, id });
  }

  /** After a stop: what waited goes out, a turn that was cut gets a word to go on, and where the work was done the app takes its next step. */
  async continueStopped({ bot, lead, records: { run, messages } }: LedTask): Promise<void> {
    if (messages.some(({ held }) => held) || (run && turnFailure(run)?.cause !== 'STOPPED')) return this.host.work.resumeChat({ taskId: lead.taskId });
    await this.work.send(bot, lead, { id: madeFrom(lead.taskId, 'goes on', run?.id ?? ''), text: GO_ON_WORDS });
  }

  private async goOn(led: LedTask, runId: string, id: string): Promise<void> {
    // The end of the app takes nothing from the one try that a fault has.
    if (led.facts.run?.failure !== 'APP_CLOSED') await this.host.stores.bots.changeLead(led.lead.taskId, (current) => ({ ...current, resumed: runId }));
    await this.work.send(led.bot, led.lead, { id, text: GO_ON_WORDS });
  }

  /** Which checks were red before this change, once for each commit. One that is not known counts as none, so the change is at fault. */
  private async readBase({ records }: LedTask, base: string): Promise<void> {
    const red = await this.host.work.branchChecks(records.task!.repositoryId, records.git!.baseSha!).catch(() => undefined);
    this.reader.redAt.set(base, red?.failed ?? []);
  }

  private checksMessage({ lead, facts }: LedTask): string {
    return madeFrom(lead.taskId, 'checks', facts.pull!.head);
  }

  /** Reads why the checks are red and sends the log to the agent. The third time only the reason is kept, for the bot. */
  private async checksWentRed(led: LedTask): Promise<void> {
    const { lead, facts } = led;
    const [pull, failing] = [facts.pull!, newlyRed(facts.pull!)];
    // An agent can also begin from the name of a check.
    const logs = (await this.host.work.readPullRequestCheckLogs({ taskId: lead.taskId }).catch(() => [])).filter(({ name }) => failing.includes(name));
    const known = lead.cause?.head === pull.head;
    const cause = checkCause(failing[0]!, logs.find(({ name }) => name === failing[0])?.text ?? '');
    const sent = known ? lead.cause!.sent : lead.repairs < REPAIRS;
    if (!known) {
      await this.host.stores.bots.changeLead(lead.taskId, (current) => ({
        ...current, cause: { ...cause, at: this.host.now().toISOString(), head: pull.head, ...(sent ? { sent: true } : {}) }, repairs: current.repairs + (sent ? 1 : 0)
      }));
      if (sent) await this.log(led, 'SENT_BACK', `Sent back: ${cause.words}`);
    }
    if (sent) await this.work.send(led.bot, lead, { id: this.checksMessage(led), text: checksRed({ head: pull.head, failing, logs, boundary: randomUUID().slice(0, 8) }), says: checksSaid(failing) });
  }

  /** Has the change read by another agent. One that does not take it, or fails, gives way to the next, once. */
  private async review(led: LedTask, all: TaskSnapshot): Promise<void> {
    const { work, stores } = this.host;
    const { lead, facts } = led;
    const change = facts.change!;
    const known = this.declined.get(lead.taskId);
    const declined = known?.change === change ? known : { change, agents: [], why: '' };
    // It is still needed, so none of those that read this change came to a verdict. One that the end of the app cut is no failure of its agent.
    const read = new Set(all.events.filter((event) => event.type === 'REVIEW_SNAPSHOT_RECORDED' && event.taskId === lead.taskId).filter(({ payload }) => {
      const { changeId, tree } = payload as { changeId?: string; tree?: string };
      return (changeId ?? tree) === change;
    }).map(({ runId }) => runId));
    const failed = all.runs.filter((run) => read.has(run.id) && !isTurnUnderWay(run.status) && turnFailure(run)?.cause !== 'APP_CLOSED');
    const tried = [...declined.agents, ...failed.map(({ runtimeId }) => runtimeId)];
    const picked = tried.length < REVIEWERS && !failed.some(({ status }) => status === 'INTERRUPTED')
      ? await this.agents.pickReviewer(led.bot, { repositoryId: led.records.task!.repositoryId, author: led.records.run?.runtimeId ?? lead.use.agent, tried }) : undefined;
    if (!picked || 'missing' in picked) {
      const why = failed.some(({ status }) => status === 'INTERRUPTED') ? 'somebody stopped the review' :
        declined.why || failed.map((run) => turnFailure(run)?.detail).find(Boolean) || (failed.length ? 'the reviews came to no verdict' : picked?.missing || 'no agent is connected that can review');
      await stores.bots.changeLead(lead.taskId, (current) => ({ ...current, unreviewed: { change, why: oneLine(why, 400) } }));
      return;
    }
    try {
      await work.startReview({ taskId: lead.taskId, settings: await this.agents.settingsFor(picked.use) }, { botId: lead.botId });
    } catch (error) {
      if (!await work.hasPlaceForReview()) return;
      this.declined.set(lead.taskId, { change, agents: [...declined.agents, picked.use.agent], why: error instanceof Error ? error.message : String(error) });
    }
  }

  private log({ lead, records }: LedTask, kind: 'STARTED' | 'SENT_BACK', note: string, words = records.task!.title): Promise<void> {
    return this.host.stores.bots.log({ botId: lead.botId, taskId: lead.taskId, repositoryId: records.task!.repositoryId, at: this.host.now().toISOString(), kind, words: oneLine(words, 200), note });
  }
}
