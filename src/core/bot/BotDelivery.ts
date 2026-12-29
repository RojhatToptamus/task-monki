import type { AskedStep, Bot, BotLead, BotPermission, BotQuestion } from '../../shared/bot';
import { CHECKS_START_WITHIN_MS, mergeBlockers, type MergeBlocker } from '../../shared/botGate';
import { personWorks } from '../../shared/botLead';
import { mayAct } from '../../shared/botRights';
import { KEEP_ANSWERS, stepAnswers } from '../../shared/botSteps';
import { isPersonsWord } from '../../shared/chat';
import { comingTime } from '../../shared/comingTime';
import type { Task, TaskSnapshot, WorkflowPhase } from '../../shared/contracts';
import { HostError } from '../../shared/host/errors';
import type { BotOperations } from '../../shared/host/operations';
import type { PullRequestMergeMethod, PullRequestMergeOptions } from '../../shared/pullRequestActions';
import { buildMergeConflictPromptTemplate } from '../../shared/promptTemplates';
import { parseRemoteWorkReference } from '../../shared/remoteWork';
import { UserFacingError } from '../../shared/userFacingError';
import { hasGitHost } from './awayFacts';
import { BotPart, type BotHost } from './BotHost';
import type { BotPermissions } from './BotPermissions';
import { oneLine } from './botPrompts';
import { committedFiles } from './committedFiles';
import { deliveryStep, HELD_BY, LIFTED_BY_PRESS, PASSES, RIGHT_OF, type DeliveryStep, type DeliveryWait } from './deliveryStep';
import { isCommitted, type LeadReader, type LedTask } from './leadFacts';
import { madeFrom } from './madeFrom';
import { ShortNames } from './ShortNames';

/** The bot hears what came of it within this time, or that the app is at it. */
const ANSWER_WITHIN_MS = 20_000;
const MINUTE = 60_000;
/** With the waits of the watch between them these take a little more than an hour. */
const TRIES = 5;
/** A merge that is held for a reason that no record tells is looked at again so often. */
const LOOKS_AGAIN_MS = 15 * MINUTE;
/** What lies in the change itself. No time settles it, so the Git host is not asked again for the same change. */
const STAYS: readonly MergeBlocker[] = ['TOUCHES_CHECKS', 'WEAKENS_TESTS', 'NOT_SEEN', 'NOT_OURS'];
/** So long another task of the project can have the base for itself while its checks run. */
const CHECKS_AT_MOST_MS = 120 * MINUTE;
/** Where the person chose none, the first of these that the project allows. */
const METHODS: readonly PullRequestMergeMethod[] = ['SQUASH', 'MERGE', 'REBASE'];
const ENDED: readonly WorkflowPhase[] = ['DONE', 'CANCELED', 'ARCHIVED'];
const TWO_SIDES = 'If the two sides want different things of the product, choose none of them: leave those lines as they are, and end with what each side wants, one sentence for each.';

/** A task with a change that its bot handed in, as it stands at this moment. */
interface Handed {
  all: TaskSnapshot;
  bot: Bot;
  lead: BotLead;
  deliver: NonNullable<BotLead['deliver']>;
  permission?: BotPermission;
  reading: LedTask;
  task: Task;
  title: string;
  next: { step: DeliveryStep } | { waits: DeliveryWait };
  /** A question of the bot about the task is open. */
  asks: boolean;
}

/**
 * The press of the person that steps run under in place of a right. A press that merges pushes too. It covers what was
 * handed in at this time and nothing later, so it is past once the change was taken back, also by "Stop all".
 */
interface Press {
  act: 'PUSH' | 'MERGE';
  at: string;
  method?: PullRequestMergeMethod;
}

export interface Outcome {
  /** BRING_BASE: before a merge the newest base came into the branch. */
  did: Array<DeliveryStep | 'BRING_BASE'>;
  waits: DeliveryWait;
  pull?: number;
  held?: MergeBlocker;
}

/** Between the moment a step began and the one it takes effect, its right ended, somebody took the change back, or the app stops. */
class NoLonger extends Error {}

/**
 * The steps from a change that a bot handed in to its merge, in the way of the person's own buttons. Before each step
 * it reads anew what is there and who may do it, and once more right before something leaves this computer. It keeps
 * nothing between two steps, so one whose answer was lost shows in what the Git host says and is not done again.
 */
export class BotDelivery extends BotPart {
  override readonly operations: Partial<BotOperations> = { mergeReady: ({ taskIds, method }) => this.mergeReady(taskIds, method) };
  /** One step at a time in each project. */
  private readonly lines = new Map<string, Promise<void>>();
  /** The merges that the person pressed for, in their order. The first has its turn, and all of them end with the app. */
  private pressed: Array<Press & { taskId: string }> = [];
  /** What was true as the Git host was asked about a merge last, so that it is asked again only for a reason. */
  private readonly looked = new Map<string, { facts: string; held?: MergeBlocker | undefined; at: number }>();
  /** How often a handing-in failed in a row. */
  private readonly failed = new Map<string, { at: string; count: number }>();
  private stopped = false;

  constructor(host: BotHost, private readonly permissions: BotPermissions, private readonly reader: LeadReader) {
    super(host);
    reader.placeInLine = (taskId) => this.pressed.findIndex((one) => one.taskId === taskId);
  }

  override async start(): Promise<void> {
    this.stopped = false;
  }

  override async stop(): Promise<void> {
    this.stopped = true;
    this.pressed = [];
    await Promise.all(this.lines.values());
  }

  /**
   * The step that is due for a task, or nothing. The watch asks after everything that happens, so the records alone
   * answer: a step is due where a fact changed since the last one, and a merge that waits is looked at now and then.
   */
  async due(led: LedTask, all: TaskSnapshot): Promise<(() => Promise<unknown>) | undefined> {
    const { taskId } = led.lead;
    const place = this.pressed.findIndex((one) => one.taskId === taskId);
    // The person gave an order, and its turn comes.
    if (place > 0) return undefined;
    const press = place === 0 ? this.pressed[0] : undefined;
    const handed = this.handed(led, all, press, led.blockers.includes('OPEN_QUESTION'));
    if (!handed) return press ? () => this.mergePressed() : await this.isAsked(led) ? () => this.withdrawCard(led) : undefined;
    const goOn = press ? () => this.mergePressed() : () => this.tries(handed);
    const { next } = handed;
    if ('waits' in next) return next.waits === 'READ_AGAIN' || await this.isAsked(led) ? goOn : undefined;
    if (!this.may(handed, RIGHT_OF[next.step], press)) return next.step === 'MERGE' || await this.asksFor(handed) !== 'CARD' ? undefined : goOn;
    return next.step !== 'MERGE' || this.mergeIsDue(handed, press) ? goOn : undefined;
  }

  /** Whether the person's own press goes on in this task, also while they work there. */
  isPressed(taskId: string): boolean {
    return this.pressed.some((one) => one.taskId === taskId);
  }

  private mergeIsDue({ reading }: Handed, press: Press | undefined): boolean {
    const { blockers, gate } = reading;
    const now = this.host.now().getTime();
    // The watch reads the checks, and hears as they end. Red ones end the person's list.
    if (blockers.includes('CHECKS') && !(press && gate.checks && gate.checks.failed + gate.checks.canceled > 0)) return false;
    if (blockers.includes('NO_CHECKS') && gate.pushed && now - Date.parse(gate.pushed.at) < CHECKS_START_WITHIN_MS) return false;
    const last = this.looked.get(reading.lead.taskId);
    if (!last || last.facts !== factsOf(reading)) return true;
    // After this time no check is coming any more, which settles what waited for one.
    if (gate.pushed && last.at - Date.parse(gate.pushed.at) < CHECKS_START_WITHIN_MS && now - Date.parse(gate.pushed.at) >= CHECKS_START_WITHIN_MS) return true;
    return !(last.held && STAYS.includes(last.held)) && now - last.at >= (last.held === 'BEHIND' ? MINUTE : LOOKS_AGAIN_MS);
  }

  /**
   * What goes wrong stands in what happened, once for each reason, and the watch tries again later. After an hour of that
   * the change is not handed in any more: its task rests then, which the bot hears of.
   */
  private async tries(handed: Handed): Promise<Outcome> {
    const { deliver, lead: { taskId } } = handed;
    try {
      const outcome = await this.goOn(taskId);
      this.failed.delete(taskId);
      return outcome;
    } catch (error) {
      await this.log(handed, 'NOT_MERGED', `It did not go out: ${reasonOf(error)}`);
      const known = this.failed.get(taskId);
      const count = known?.at === deliver.at ? known.count + 1 : 1;
      this.failed.set(taskId, { at: deliver.at, count });
      if (count >= TRIES) await this.takeBack(handed);
      throw error;
    }
  }

  /** What comes next for a change that the bot handed in just now, in words for the bot. */
  async next({ taskId }: BotLead): Promise<string> {
    const outcome = this.goOn(taskId).then(said, (error: unknown) => {
      this.host.log(`A change did not go out: ${error instanceof Error ? error.message : String(error)}`);
      return `It did not go out: "${reasonOf(error)}" The person can do it in the task.`;
    });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<string>((resolve) => { timer = setTimeout(() => resolve('The app is at it. You hear what comes of it.'), ANSWER_WITHIN_MS); });
    return Promise.race([outcome, late]).finally(() => clearTimeout(timer));
  }

  /** The person's press on the card that asks for a push. */
  async press({ taskId }: AskedStep): Promise<void> {
    const at = (await this.host.stores.bots.get('leads', taskId))?.deliver?.at;
    const { waits } = at ? await this.inLine(taskId, () => this.steps(taskId, { act: 'PUSH', at })) : { waits: 'GONE' as const };
    if (waits === 'GONE' || waits === 'ASKS') throw new UserFacingError('This change is not handed in any more.');
    if (waits === 'READ_AGAIN') throw new UserFacingError('Its files changed since. They are read again first.');
    if (waits === 'WORKS' || waits === 'STOPPED') throw new UserFacingError('Something still runs or waits in this task.');
  }

  /** Does every step that can be done now, one after the other. */
  async goOn(taskId: string): Promise<Outcome> {
    const press = () => (this.pressed[0]?.taskId === taskId ? this.pressed[0] : undefined);
    return this.inLine(taskId, () => this.steps(taskId, press()));
  }

  /** The person's press for several merges. The first one is done or refused with this call, and the others follow as their checks end. */
  private async mergeReady(taskIds: readonly string[], method: PullRequestMergeMethod): Promise<void> {
    const list: typeof this.pressed = [];
    const projects = new Set<string>();
    for (const taskId of new Set(taskIds)) {
      const handed = await this.read(taskId);
      if (!handed || handed.reading.facts.pull === undefined) throw new UserFacingError('One of these is not ready any more.');
      projects.add(handed.task.repositoryId);
      list.push({ taskId, act: 'MERGE', at: handed.deliver.at, method });
    }
    if (projects.size !== 1) throw new UserFacingError('Choose pull requests of one project.');
    this.pressed = list;
    const { waits, held } = await this.mergePressed();
    // Where both sides changed the same lines, its agent settles that now.
    if (waits !== 'OVER' && waits !== 'CHECKS' && waits !== 'COLLIDES') throw new UserFacingError(held ? `${HELD_BY[held]}.` : 'It is not ready any more.');
  }

  /** Goes through the list until one has to wait for its checks. One that does not pass ends the list. Answers with what came of the first. */
  async mergePressed(): Promise<Outcome> {
    let first: Outcome | undefined;
    while (this.pressed[0]) {
      const one = this.pressed[0];
      try {
        const outcome = await this.goOn(one.taskId);
        first ??= outcome;
        if (outcome.waits === 'CHECKS') break;
        // Somebody else went through the list meanwhile.
        if (this.pressed[0] !== one) continue;
        this.pressed = outcome.waits === 'OVER' ? this.pressed.slice(1) : [];
      } catch (error) {
        this.pressed = [];
        if (!first) throw error;
        this.host.log(`The merges stopped: ${reasonOf(error)}`);
      }
    }
    return first ?? { did: [], waits: 'GONE' };
  }

  private async inLine<T>(taskId: string, work: () => Promise<T>): Promise<T> {
    const project = (await this.host.stores.tasks.snapshot()).tasks.find(({ id }) => id === taskId)?.repositoryId ?? '';
    const turn = (this.lines.get(project) ?? Promise.resolve()).then(work);
    const end = turn.then(() => undefined, () => undefined);
    this.lines.set(project, end);
    void end.then(() => { if (this.lines.get(project) === end) this.lines.delete(project); });
    return turn;
  }

  private async steps(taskId: string, press: Press | undefined): Promise<Outcome> {
    const did: Outcome['did'] = [];
    let since: DeliveryStep[] = [];
    for (;;) {
      let handed = await this.read(taskId, press);
      // Files can change without a word to the app, so Git says anew what is there. In a task where somebody works nothing is touched.
      if (handed && !('waits' in handed.next && ['WORKS', 'PERSON_WORKS', 'STOPPED', 'OVER'].includes(handed.next.waits))) {
        await this.host.work.refreshEvidence({ taskId });
        handed = await this.read(taskId, press);
      }
      if (!handed) return { did, waits: 'GONE' };
      const pull = handed.reading.facts.pull?.number;
      const outcome = (waits: DeliveryWait, held?: MergeBlocker): Outcome => ({ did, waits, ...(pull === undefined ? {} : { pull }), ...(held ? { held } : {}) });
      const { next } = handed;
      if ('waits' in next) {
        if (next.waits === 'READ_AGAIN') await this.takeBack(handed);
        await this.withdrawCard(handed.reading);
        return outcome(next.waits);
      }
      // A step that leaves its own fact as it was would begin again and again.
      if (since.includes(next.step)) throw new Error(`"${next.step}" changed nothing.`);
      if (!this.may(handed, RIGHT_OF[next.step], press)) return next.step === 'MERGE' ? outcome('THEIRS', 'NO_PERMISSION') : outcome(await this.ask(handed));
      try {
        if (next.step !== 'MERGE') {
          await this.does(next.step, handed, press, did.at(-1) === 'BRING_BASE');
          did.push(next.step);
          since.push(next.step);
          continue;
        }
        const merge = await this.merge(handed, press);
        if (merge.did) did.push(merge.did);
        // A new base has to be pushed again.
        if (merge.did === 'BRING_BASE') since = [];
        if (merge.waits) return outcome(merge.waits, merge.held);
      } catch (error) {
        if (!(error instanceof NoLonger)) throw error;
        // What holds now says what comes next: a card, or nothing.
        press = undefined;
      }
    }
  }

  /** What the records say now. Nothing where the bot is off or does not lead the task, or its change was taken back. */
  private async read(taskId: string, press?: Press): Promise<Handed | undefined> {
    const { bots, tasks } = this.host.stores;
    const lead = await bots.get('leads', taskId);
    const bot = (await bots.bots()).find(({ id }) => id === lead?.botId);
    if (this.stopped || lead?.state !== 'LEADS' || !lead.deliver || bot?.state !== 'ON') return undefined;
    const permission = await this.permissions.given(bot.id);
    const asks = (await bots.list('questions', { bot_id: bot.id, task_id: taskId, state: 'OPEN' })).some(({ kind }) => kind === 'QUESTION');
    const all = await tasks.snapshot();
    const led = await this.reader.read(all, lead, bot, { ...(permission ? { permission } : {}), asks, now: this.now() });
    return led && this.handed(led, all, press, asks);
  }

  private handed(reading: LedTask, all: TaskSnapshot, press: Press | undefined, asks: boolean): Handed | undefined {
    const { bot, lead, facts, gate, records: { chat, git, pull, pushed, task } } = reading;
    const { deliver } = lead;
    if (!task || !deliver) return undefined;
    const now = this.now();
    const covered = press?.at === deliver.at ? press : undefined;
    const stoppedAt = facts.halted === 'STOPPED' ? chat?.pause?.at ?? facts.run?.endedAt ?? now : undefined;
    // An answer that is still open can change what goes out.
    const busy = gate.busy || (asks && !covered) ? 'WORKS' : stoppedAt && !covered && !personAskedSince(all, bot, deliver.at, stoppedAt) ? 'STOPPED' : !covered && personWorks(facts, now) ? 'PERSON_WORKS' : undefined;
    const next = deliveryStep({
      deliver: covered?.act === 'MERGE' ? { ...deliver, through: 'MERGE' } : deliver, ...(facts.change ? { change: facts.change } : {}),
      // Who presses has seen what there is, and decides without a review.
      review: covered ? 'NOT_NEEDED' : reading.reviewNeed ?? 'NEEDED', ...(busy ? { busy } : {}),
      host: hasGitHost(all.repositories.find(({ id }) => id === task.repositoryId)!), clean: isCommitted(reading.records),
      ...(git?.headSha ? { head: git.headSha } : {}), ...(pushed?.headSha ? { pushed: pushed.headSha } : {}),
      ...(pull ? { pull: pull.status === 'OPEN_READY' ? 'OPEN' as const : pull.status === 'OPEN_DRAFT' ? 'DRAFT' as const : 'OVER' as const } : {}),
      done: ENDED.includes(task.workflowPhase)
    });
    return { all, bot, lead, deliver, ...(gate.permission ? { permission: gate.permission } : {}), reading, task, title: oneLine(task.title, 120), next, asks };
  }

  private may({ bot, deliver, permission, task }: Handed, act: 'PUSH' | 'MERGE', press: Press | undefined): boolean {
    return (press?.at === deliver.at && (press.act === act || press.act === 'MERGE')) || mayAct(bot, permission, act, task.repositoryId, this.now());
  }

  /** The last question before something leaves this computer, asked when all is prepared: a right can end meanwhile, and somebody can write in the task. */
  private still({ deliver, lead }: Handed, act: 'PUSH' | 'MERGE', press: Press | undefined): () => Promise<void> {
    return async () => {
      const now = await this.read(lead.taskId, press);
      if (now?.deliver.at !== deliver.at || now.reading.gate.busy || !this.may(now, act, press)) throw new NoLonger();
    };
  }

  private async does(step: Exclude<DeliveryStep, 'MERGE'>, handed: Handed, press: Press | undefined, newBase: boolean): Promise<void> {
    const { work } = this.host;
    const { taskId } = handed.lead;
    if (step === 'COMMIT') await work.createDeliveryCommit({ taskId });
    else if (step === 'KEEP') {
      // The words come after the deed: the app can refuse it.
      await work.transitionTask({ taskId, toPhase: 'DONE' });
      await this.sayWhereItIs(handed);
    }
    else if (step === 'MAKE_READY') await work.markPullRequestReady({ taskId });
    else {
      const before = handed.reading.facts.pull;
      const { number } = await work.createPullRequest({ taskId, committed: true }, this.still(handed, 'PUSH', press));
      await this.log(handed, before ? 'PUSHED' : 'PR_OPENED', `${!before ? `Pull request ${number}` : newBase ? `Pushed with the newest ${oneLine(handed.reading.records.worktree?.baseRef ?? 'base', 80)}` : 'Pushed'}. ${this.byRight(handed, press)}`);
    }
    this.host.changed({ botId: handed.bot.id, what: 'WORK' });
  }

  /** The app moves no branch that the person has checked out, so it tells them how they bring the work in. */
  private async sayWhereItIs({ all, bot, lead, reading }: Handed): Promise<void> {
    const { bots } = this.host.stores;
    const name = await (await ShortNames.of(bots, bot.id)).name('t', lead.taskId);
    const order = Math.max(0, ...all.chatMessages.filter(({ chatId }) => chatId === bot.taskId).map((message) => message.order));
    await bots.save('said', {
      id: madeFrom(lead.taskId, 'kept', reading.facts.change!), botId: bot.id, afterOrder: order, at: this.now(),
      text: `[[task:${name}]] is kept on its own branch. This brings it into the branch that you are on:\n\n\`\`\`sh\ngit merge ${reading.records.worktree!.branchName}\n\`\`\``
    });
  }

  /** Reads the Git host anew, asks the gate, and merges where nothing speaks against it. */
  private async merge(handed: Handed, press: Press | undefined): Promise<{ did?: 'MERGE' | 'BRING_BASE'; waits?: DeliveryWait; held?: MergeBlocker }> {
    const { work } = this.host;
    const { taskId } = handed.lead;
    const pull = await work.refreshGitHub({ taskId }, true);
    // One whose answer was lost shows here.
    if (pull?.status === 'MERGED') return { waits: 'OVER' };
    const { worktree } = handed.reading.records;
    const head = pull?.headRefOid;
    const [hasBase, options, files] = await Promise.all([
      work.holdsNewestBase({ taskId }), work.readPullRequestMergeOptions({ taskId }),
      head && worktree?.baseSha ? committedFiles((args) => work.readGit(worktree.worktreePath, args), worktree.baseSha, head) : undefined
    ]);
    // The records come last, so a right that ended and a word of the person meanwhile count.
    const now = await this.read(taskId, press);
    if (!now || !('step' in now.next) || now.next.step !== 'MERGE') return now && 'waits' in now.next ? { waits: now.next.waits } : {};
    const { gate, facts, records: { checks } } = now.reading;
    const wanted = press?.method ?? options.chosen;
    // The reading above says whether a rule of the project holds it: a review by somebody, or a check that never came.
    const method = mayMerge(options) && gate.pull?.methods?.length ? (wanted ? options.methods.find((one) => one === wanted) : METHODS.find((one) => options.methods.includes(one))) : undefined;
    // A check that ended in no known way counts as one that did not end.
    const waiting = checks ? checks.totalCount - checks.passingCount - checks.failingCount - checks.canceledCount - checks.skippedCount : 0;
    const noneCame = gate.checks?.head === head && checks?.totalCount === 0 && gate.pushed !== undefined && Date.parse(this.now()) - Date.parse(gate.pushed.at) >= CHECKS_START_WITHIN_MS;
    const blockers = mergeBlockers({
      ...gate, now: this.now(), busy: gate.busy || now.asks, ...(facts.change && files ? { change: { id: facts.change, files } } : {}),
      ...(gate.pull ? { pull: { ...gate.pull, hasBase, methods: method ? [method] : [] } } : {}), ...(gate.checks ? { checks: { ...gate.checks, waiting } } : {})
    }).filter((blocker) => !(press && (LIFTED_BY_PRESS.includes(blocker) || (blocker === 'NO_CHECKS' && noneCame))));

    if (!blockers.length) {
      try {
        await work.mergePullRequest({ taskId, method: method!, expectedHeadSha: gate.pull!.head, deleteBranch: false }, press ? undefined : { botId: now.bot.id }, this.still(now, 'MERGE', press));
      } catch (error) {
        // An answer can be lost after the merge. Only the Git host knows.
        if (error instanceof NoLonger || (await work.refreshGitHub({ taskId }).catch(() => undefined))?.status !== 'MERGED') throw error;
      }
      return { did: 'MERGE', waits: 'OVER' };
    }
    const held = this.heldBy(blockers, now, press, noneCame);
    this.looked.set(taskId, { facts: factsOf(now.reading), held: held ?? blockers[0], at: this.host.now().getTime() });
    if (blockers.every((blocker) => blocker === 'BEHIND')) {
      if (!press && await this.othersFirst(now)) return { waits: 'CHECKS', held: 'BEHIND' };
      return await this.bringBase(now) ? { did: 'BRING_BASE' } : { did: 'BRING_BASE', waits: 'COLLIDES' };
    }
    if (!held) return { waits: 'CHECKS', held: blockers.includes('CHECKS') ? 'CHECKS' : blockers[0]! };
    await this.log(now, 'NOT_MERGED', HELD_BY[held]);
    return { waits: 'THEIRS', held };
  }

  /** The reason that does not go by itself. */
  private heldBy(blockers: readonly MergeBlocker[], { reading: { gate, facts } }: Handed, press: Press | undefined, noneCame: boolean): MergeBlocker | undefined {
    const red = gate.checks !== undefined && gate.checks.failed + gate.checks.canceled > 0;
    // Until the checks are over, the rules of the Git host hold every merge.
    const checking = blockers.some((blocker) => (blocker === 'CHECKS' && !red) || (blocker === 'NO_CHECKS' && !noneCame));
    return blockers.find((blocker) => (blocker === 'REFUSED' ? !checking : !PASSES.includes(blocker)) || (blocker === 'MOVED' && facts.pull?.moved === true) || (blocker === 'NO_CHECKS' && noneCame) || (blocker === 'CHECKS' && red && press !== undefined));
  }

  /** Brings the newest base into the branch. Files that collide go to the agent of the task, which knows why its side is as it is. */
  private async bringBase({ bot, lead, reading, title }: Handed): Promise<boolean> {
    const { work } = this.host;
    const { taskId } = lead;
    const { sha, ref, conflicts } = await work.mergePullRequestUpdate({ taskId, from: 'BASE', committed: true });
    if (!conflicts.length) return true;
    const { url, number } = reading.records.pull ?? {};
    const text = `${buildMergeConflictPromptTemplate({ provider: parseRemoteWorkReference(url ?? '')?.repository?.provider ?? 'GITHUB', ...(number === undefined ? {} : { prNumber: number }), from: 'BASE', ref, sha, conflicts })}\n${TWO_SIDES}`;
    await work.sendChatMessage({ taskId, id: madeFrom(taskId, 'collides', sha), text }, { fromBot: { botId: bot.id, name: bot.name, noteIds: lead.noteIds, says: `${oneLine(ref, 80)} changed the same lines of ${conflicts.length === 1 ? oneLine(conflicts[0]!, 160) : `${conflicts.length} files`} meanwhile. Bring both sides together.` } });
    await this.host.stores.bots.log({ botId: bot.id, taskId, at: this.now(), kind: 'SENT_BACK', words: title, note: `Sent back: it changes the same lines as ${oneLine(ref, 80)}` });
    return false;
  }

  /**
   * Whether another task of the project has the newest base and waits for its checks. Each merge moves the base for all
   * others, so two that bring it in at once would run the checks of one of them for nothing.
   */
  private async othersFirst({ all, bot, lead, task }: Handed): Promise<boolean> {
    const now = this.now();
    for (const other of await this.host.stores.bots.list('leads', { state: 'LEADS' })) {
      if (other.taskId === lead.taskId || other.deliver?.through !== 'MERGE' || all.tasks.find(({ id }) => id === other.taskId)?.repositoryId !== task.repositoryId) continue;
      const pull = (await this.reader.read(all, other, bot, { asks: false, now }))?.facts.pull;
      if (pull?.status === 'OPEN_READY' && ['PENDING', 'STALE'].includes(pull.checks) && pull.pushedAt !== undefined && Date.parse(now) - Date.parse(pull.pushedAt) < CHECKS_AT_MOST_MS) return true;
    }
    return false;
  }

  /** Whether a card has to ask for the step. After "Not now" it comes again only if the person spoke to the bot, and the bot handed the change in on that. */
  private async asksFor({ all, bot, deliver, reading }: Handed): Promise<'CARD' | 'ASKS' | 'NOT_NOW'> {
    const cards = await this.cards(reading);
    if (cards.some(({ id, state }) => id === cardOf(reading.lead.taskId, deliver) && state === 'OPEN')) return 'ASKS';
    const refused = cards.filter(({ answer }) => answer?.index === 0).map(({ answer }) => answer!.at).sort().at(-1);
    return refused && !personAskedSince(all, bot, deliver.at, refused) ? 'NOT_NOW' : 'CARD';
  }

  /** Puts the card into the chat that asks for the step. */
  private async ask(handed: Handed): Promise<'ASKS' | 'NOT_NOW'> {
    const { all, bot, deliver, reading, task, title } = handed;
    const { bots } = this.host.stores;
    const asks = await this.asksFor(handed);
    if (asks !== 'CARD') return asks;
    await this.withdrawCard(reading);
    const id = cardOf(task.id, deliver);
    const host = hasGitHost(all.repositories.find((repository) => repository.id === task.repositoryId)!);
    const at = this.now();
    await bots.save('questions', {
      id, botId: bot.id, taskId: task.id, waits: [task.id], kind: 'STEP', words: !host ? `Keep “${title}”?` : reading.facts.pull ? `Push the changes in “${title}”?` : `Push “${title}” and open a pull request?`,
      ...(host ? stepAnswers('PUSH') : KEEP_ANSWERS), about: { step: { taskId: task.id, act: 'PUSH' } }, state: 'OPEN', createdAt: at, updatedAt: at
    });
    this.host.changed({ botId: bot.id, what: 'QUESTION' });
    return 'ASKS';
  }

  private async cards({ bot, lead }: Pick<LedTask, 'bot' | 'lead'>): Promise<BotQuestion[]> {
    return (await this.host.stores.bots.list('questions', { bot_id: bot.id, task_id: lead.taskId })).filter(({ kind, about }) => kind === 'STEP' && about?.step?.act === 'PUSH');
  }

  private async isAsked(led: LedTask): Promise<boolean> {
    return (await this.cards(led)).some(({ state }) => state === 'OPEN');
  }

  /** The card is past once nothing is left to ask for. */
  private async withdrawCard(led: LedTask): Promise<void> {
    const open = (await this.cards(led)).filter(({ state }) => state === 'OPEN');
    for (const card of open) await this.host.stores.bots.save('questions', { ...card, state: 'WITHDRAWN', updatedAt: this.now() });
    if (open.length) this.host.changed({ botId: led.bot.id, what: 'QUESTION' });
  }

  /** The bot did not see the change as it is now, so it is not handed in any more. */
  private async takeBack({ bot, lead, deliver }: Handed): Promise<void> {
    await this.host.stores.bots.changeLead(lead.taskId, ({ deliver: now, ...rest }) => (now && now.at !== deliver.at ? { ...rest, deliver: now } : rest));
    this.host.changed({ botId: bot.id, what: 'WORK' });
  }

  /** What the person gave that this step stands on, for the row that they read later. */
  private byRight({ bot, permission }: Handed, press: Press | undefined): string {
    if (press) return 'You pressed it';
    return bot.always.includes('PUSH') ? 'You always allow it' : `You allowed it until ${comingTime(permission!.endsAt!, this.host.now().getTime())}`;
  }

  /** One row for each thing that happened. The same reason a second time is no news. */
  private async log({ bot, deliver, task, title }: Handed, kind: 'PUSHED' | 'PR_OPENED' | 'NOT_MERGED', note: string): Promise<void> {
    const { bots } = this.host.stores;
    if (kind === 'NOT_MERGED' && (await bots.logOfTask(bot.id, task.id)).some((row) => row.kind === kind && row.note === note && row.at >= deliver.at)) return;
    await bots.log({ botId: bot.id, taskId: task.id, repositoryId: task.repositoryId, at: this.now(), kind, words: title, note });
    this.host.changed({ botId: bot.id, what: 'WORK' });
  }

  private now(): string {
    return this.host.now().toISOString();
  }
}

/** One card for each time that a change is handed in. */
const cardOf = (taskId: string, { at }: NonNullable<BotLead['deliver']>) => madeFrom(taskId, 'push', at);

/** What a merge depends on, of all that the records say. */
function factsOf({ lead, facts: { change, pull, review, asks }, gate: { busy, permission } }: LedTask): string {
  return JSON.stringify([lead.deliver?.at, change, pull?.head, pull?.checks, pull?.decision, pull?.threads, pull?.moved, pull?.baseMoved, review?.status, review?.open, asks, busy, permission?.id]);
}

/** Whether the turn in which the bot handed something in was opened by words of the person that are newer than their last "no". What the bot does by itself does not count. */
function personAskedSince({ chatMessages }: TaskSnapshot, bot: Bot, handedAt: string, refusedAt: string): boolean {
  const words = chatMessages.filter(({ chatId, createdAt }) => chatId === bot.taskId && createdAt <= handedAt).sort((left, right) => left.createdAt.localeCompare(right.createdAt)).at(-1);
  return words !== undefined && isPersonsWord(words) && words.createdAt > refusedAt;
}

/** Only a role that may write merges. GitLab names none and answers when it is asked. */
function mayMerge({ gate }: PullRequestMergeOptions): boolean {
  return !gate || ['admin', 'maintain', 'write'].includes(gate.role);
}

function reasonOf(error: unknown): string {
  // The app tries again by itself, so how long the person would have to wait is not for a row.
  return oneLine(error instanceof UserFacingError || error instanceof HostError ? error.message.replace(/ Refresh again in \d+ s\.$/u, '') : 'Something went wrong here.', 300);
}

/** What came of it, in one sentence for the bot. Nothing in it says more than happened. */
function said({ did, waits, pull, held }: Outcome): string {
  const out = pull === undefined ? '' : `Pull request ${pull} is open. `;
  switch (waits) {
    case 'OVER': return did.includes('MERGE') ? 'It is merged.' : did.includes('KEEP') ? 'It is committed on its branch, and the task is done. This project has no Git host.' : 'This work is over already.';
    case 'OUT': return `${out}Its checks run there, and you hear how they end.`;
    case 'ASKS': return 'A card asks the person. You need not ask them too.';
    case 'NOT_NOW': return 'The person answered "Not now" to this. Hand it in again when they speak of it.';
    case 'READ_AGAIN': return 'Its files changed since you read them, so nothing went out. Read the change again and hand it in again.';
    case 'REVIEW': return 'It goes on once a review found nothing open.';
    case 'FINDINGS': return 'Its review has open findings, so nothing went out. Settle them first.';
    case 'CHECKS': return `${out}It is not merged yet: ${HELD_BY[held ?? 'CHECKS'].toLowerCase()}. The app goes on by itself when that is over.`;
    case 'COLLIDES': return `${out}It changes the same lines as its base. Its agent settles that now, and then you read it again.`;
    case 'THEIRS': return held === 'NO_PERMISSION' ? `${out}You have no right to merge, so the person merges it.` : `${out}It is not merged: ${HELD_BY[held!].toLowerCase()}. The person decides.`;
    case 'WORKS': case 'PERSON_WORKS': return 'Something still runs or waits in this task, so nothing went out. It goes on when that is over.';
    case 'STOPPED': return 'This task was stopped, so nothing went out.';
    case 'GONE': return 'It is not handed in any more, so nothing went out.';
  }
}
