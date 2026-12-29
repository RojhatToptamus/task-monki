import { randomUUID } from 'node:crypto';
import { BOT_LIMITS, type Bot, type BotGoal, type BotLead, type BotPromise, type BotWake, type Measure } from '../../shared/bot';
import type { Repository, TaskSnapshot } from '../../shared/contracts';
import { goalState } from '../../shared/goalPoints';
import type { BotOperations } from '../../shared/host/operations';
import type { SaveBotGoalRequest } from '../../shared/host/operations/bots';
import type { RemoteWorkSummary } from '../../shared/remoteWork';
import { UserFacingError } from '../../shared/userFacingError';
import type { Beside } from './Beside';
import type { BotAgents } from './BotAgents';
import { BotPart, type BotHost } from './BotHost';
import { BotMeasures, inUnit } from './BotMeasures';
import type { BotWork } from './BotWork';
import { oneLine, when } from './botPrompts';
import { madeFrom } from './madeFrom';
import type { ShortNames } from './ShortNames';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The newest code of a project with a goal is fetched at most so often. */
const TIP_MS = 30 * MINUTE;
const MEASURE_MS = HOUR;
const ISSUES_MS = 24 * HOUR;
const LOOK_MS = 20 * HOUR;
/** A look without a result counts as not finished. */
const LOOKING_MS = 24 * HOUR;
/** Above this percentage of the limit of the bot's agent goals wait. */
const HALF_USED = 85;
const MOST_FILES = 50;
const MOST_CHECKS = 10;
const MOST_COMMITS = 30;
const MOST_ENTRIES = 20;
/** The hour of the day at which a week begins for a goal. */
const MORNING = 8;
/** The kind of work of a task that comes from a goal, for the person's rules. */
const REST = 'Everything else';

/** Something that the bot promised or watches, and that its time has come for. */
export interface Due {
  kind: 'PROMISE' | 'GOAL';
  id: string;
  readAt: string;
  line(names: ShortNames): Promise<string>;
}

/** Goals with their numbers, and promises. Code watches both, and only what is new costs a turn. */
export class BotGoals extends BotPart {
  override readonly operations: Partial<BotOperations> = {
    saveBotGoal: (input) => this.save(input),
    updateBotGoal: ({ id, state }) => this.change(id, (goal) => ({
      ...goal, state, refused: 0, ...(state === 'PAUSED' ? { pausedBecause: 'PERSON' } : { pausedBecause: undefined })
    })),
    answerBotProposal: (input) => this.answerProposal(input),
    dropBotPromise: async ({ id }) => {
      const promise = await this.host.stores.bots.get('promises', id);
      if (promise?.state === 'OPEN') await this.drop(promise);
    }
  };
  /** What a promise watches, as last read. */
  private readonly lists = new Map<string, { dueAt: string; readAt: string; entries: RemoteWorkSummary[] }>();
  /** The newest code of each project with a goal, and when each number was taken last. */
  private readonly tips = new Map<string, { at: number; commit: string }>();
  private readonly measured = new Map<string, { at: number; tip: string }>();

  constructor(host: BotHost, private readonly measures: BotMeasures, private readonly agents: BotAgents, private readonly work: BotWork) {
    super(host);
  }

  /** What is due now. What has to be read first is read beside the look, and comes with a later one. */
  async due(bot: Bot, all: TaskSnapshot, beside: Beside): Promise<Due[]> {
    const { bots } = this.host.stores;
    const due: Due[] = [];
    for (const promise of await bots.list('promises', { bot_id: bot.id, state: 'OPEN' })) due.push(...await this.promiseDue(promise, all, beside));
    const goals = await bots.list('goals', { bot_id: bot.id, state: 'ACTIVE' });
    if (!goals.length) return due;
    const [leads, used] = [await bots.list('leads', { bot_id: bot.id }), await this.host.voice.used(bot.taskId).catch(() => undefined)];
    for (const goal of goals) due.push(...await this.goalDue(goal, all, leads.filter(({ goalId }) => goalId === goal.id), (used ?? 0) >= HALF_USED, beside));
    return due;
  }

  /** A look at these goals begins. */
  async telling({ goals }: Pick<BotWake, 'goals'>): Promise<void> {
    for (const id of goals) await this.change(id, (goal) => ({ ...goal, looking: { at: this.now(), tip: this.tips.get(goal.repositoryId)!.commit } }));
  }

  async notTold({ goals }: Pick<BotWake, 'goals'>): Promise<void> {
    for (const id of goals) await this.change(id, ({ looking: _looking, ...goal }) => goal);
  }

  async told({ promises }: Pick<BotWake, 'promises'>): Promise<void> {
    for (const { id, readAt } of promises) {
      const promise = await this.host.stores.bots.get('promises', id);
      if (promise?.state !== 'OPEN') continue;
      await this.moveOn(promise, readAt);
      await this.host.stores.bots.log({ botId: promise.botId, at: this.now(), kind: 'PROMISE', words: promise.words, note: 'Kept' });
    }
  }

  async promise(bot: Bot, given: Omit<BotPromise, 'botId' | 'state' | 'createdAt' | 'updatedAt'>): Promise<BotPromise> {
    const at = this.now();
    const promise: BotPromise = { ...given, botId: bot.id, state: 'OPEN', createdAt: at, updatedAt: at };
    await this.host.stores.bots.save('promises', promise);
    this.host.changed({ botId: bot.id, what: 'GOAL' });
    return promise;
  }

  async drop(promise: BotPromise): Promise<void> {
    await this.host.stores.bots.save('promises', { ...promise, state: 'DROPPED', updatedAt: this.now() });
    this.host.changed({ botId: promise.botId, what: 'GOAL' });
  }

  /** Asks the person for a goal with a card. The goal is kept with it as one that is not on, and nothing looks at it before their press. */
  async propose(bot: Bot, given: Pick<BotGoal, 'id' | 'title' | 'good' | 'repositoryId' | 'looks' | 'then' | 'ends' | 'measure' | 'target'>, questionId: string): Promise<BotGoal> {
    const { bots, database } = this.host.stores;
    const at = this.now();
    const goal: BotGoal = { ...given, botId: bot.id, values: [], source: { kind: 'NOTICED', at }, state: 'PROPOSED', refused: 0, results: [], createdAt: at, updatedAt: at };
    await database.write(async () => {
      await bots.save('goals', goal);
      await this.ask(goal, questionId, `Keep “${given.title}” as a goal?`, ['Not now', 'Start'], `${sentence(oneLine(given.good, 130))} ${whatItDoes(given)}`);
    });
    this.host.changed({ botId: bot.id, what: 'QUESTION' });
    return goal;
  }

  /** Ends a look at a goal with what the bot found, and with the one proposal that a goal can have. */
  async result(goal: BotGoal, found: Pick<NonNullable<BotGoal['last']>, 'state' | 'line' | 'from'>, proposal?: { id: string; title: string; brief: string }): Promise<void> {
    const at = this.now();
    await this.host.stores.database.write(async () => {
      await this.askIfReached(goal.id, found);
      await this.change(goal.id, ({ looking, ...current }) => {
        const tip = looking?.tip ?? current.last?.tip;
        return {
          ...current, last: { at, ...found, ...(tip ? { tip } : {}) }, results: [...current.results, { at, line: found.line }].slice(-BOT_LIMITS.goalResults),
          ...(proposal ? { proposal: { ...proposal, at } } : {})
        };
      });
      if (proposal) await this.ask(goal, proposal.id, `Start “${proposal.title}”?`, ['Not this one', 'Start'], `For “${goal.title}”. ${sentence(proposal.brief)}`, 'PROPOSAL');
    });
  }

  /** A goal that can end asks the person as it becomes good, whoever found that. Their "Not yet" holds until it was not good in between. */
  private async askIfReached(id: string, found: Pick<NonNullable<BotGoal['last']>, 'state' | 'line'>): Promise<void> {
    const { bots } = this.host.stores;
    const goal = await bots.get('goals', id);
    if (goal?.state !== 'ACTIVE' || !goal.ends || found.state !== 'GOOD' || goal.last?.state === 'GOOD') return;
    const open = await bots.list('questions', { bot_id: goal.botId, state: 'OPEN' });
    if (!open.some(({ about }) => about?.goalId === id)) await this.ask(goal, randomUUID(), 'Is this goal reached?', ['Not yet', 'Yes, done'], `${sentence(goal.title)} ${sentence(found.line)}`);
  }

  /** The press on the card of a goal: a goal that the bot suggested begins, or one that it calls reached ends. */
  async answerCard(goalId: string, yes: boolean): Promise<void> {
    await this.change(goalId, (goal) => {
      if (goal.state === 'PROPOSED') return { ...goal, state: yes ? 'ACTIVE' : 'ENDED' };
      return yes && goal.state === 'ACTIVE' ? { ...goal, state: 'REACHED' } : goal;
    });
  }

  /** Its cards go with it, and so does what it only suggested. */
  override async off(bot: Bot): Promise<void> {
    for (const { id } of await this.host.stores.bots.list('goals', { bot_id: bot.id, state: 'PROPOSED' })) await this.answerCard(id, false);
  }

  private async promiseDue(promise: BotPromise, all: TaskSnapshot, beside: Beside): Promise<Due[]> {
    const { id, words, dueAt, afterTaskId, every, watch } = promise;
    if (dueAt > this.now() || (afterTaskId && !isOver(all, afterTaskId))) return [];
    const line = async (names: ShortNames) => `Promise ${await names.name('r', id)} is due: ${oneLine(words, 200)}.${every ? ` It comes again by itself every ${{ DAY: 'day', WORKDAY: 'workday', WEEK: 'week' }[every]}.` : ''}`;
    if (!watch) return [{ kind: 'PROMISE', id, readAt: this.now(), line }];
    const list = this.lists.get(id);
    if (list?.dueAt !== dueAt) {
      beside.start(`promise ${id}`, async () => {
        const readAt = this.now();
        const { items, unavailable } = await this.host.work.listRemoteWork({ repositoryId: watch.repositoryId, kind: watch.kind === 'ISSUES' ? 'ISSUE' : 'PULL_REQUEST' });
        // What could not be read is not empty: it is read again later.
        if (unavailable) throw new Error(unavailable.message);
        this.lists.set(id, { dueAt, readAt, entries: items.filter(({ updatedAt }) => updatedAt !== undefined && Date.parse(updatedAt) > Date.parse(watch.since)) });
      });
      return [];
    }
    if (!list.entries.length) {
      await this.moveOn(promise, list.readAt);
      return [];
    }
    const what = watch.kind === 'ISSUES' ? 'issue' : 'pull request';
    return [{ kind: 'PROMISE', id, readAt: list.readAt, line: async (names) => [
      `${await line(names)} New since then, quoted:`,
      ...list.entries.slice(0, MOST_ENTRIES).map(({ ref, title, author }) => `${what} ${ref.number} "${oneLine(title, 200)}"${author ? ` by ${oneLine(author, 80)}` : ''}`),
      ...(list.entries.length > MOST_ENTRIES ? [`… ${list.entries.length - MOST_ENTRIES} more: use read_remote_work.`] : [])
    ].join('\n') }];
  }

  /** A promise with a rhythm goes to its next time, and only to that: days that the app slept through are not made up for. */
  private async moveOn(promise: BotPromise, readAt: string): Promise<void> {
    const { every, watch } = promise;
    this.lists.delete(promise.id);
    await this.host.stores.bots.save('promises', {
      ...promise, ...(every ? { dueAt: nextTime(promise.dueAt, every, this.host.now()) } : { state: 'KEPT' as const }), ...(watch ? { watch: { ...watch, since: readAt } } : {}), updatedAt: this.now()
    });
    this.host.changed({ botId: promise.botId, what: 'GOAL' });
  }

  private async goalDue(goal: BotGoal, all: TaskSnapshot, leads: readonly BotLead[], busy: boolean, beside: Beside): Promise<Due[]> {
    const now = this.host.now().getTime();
    const repository = all.repositories.find(({ id }) => id === goal.repositoryId);
    if (!repository) {
      await this.pause(goal, 'NO_PROJECT', 'Paused, because its project is gone');
      return [];
    }
    if (repository.status !== 'AVAILABLE') return [];
    if (goal.looking && now - Date.parse(goal.looking.at) >= LOOKING_MS) await this.result(goal, { state: 'ON_THE_WAY', line: 'Didn\'t finish checking', from: 'APP' });
    // Two tasks in a row that somebody threw away say the same as two refusals.
    const ended = leads.filter(({ state }) => state === 'ENDED').sort((left, right) => left.updatedAt.localeCompare(right.updatedAt)).slice(-2);
    if (ended.length === 2 && ended.every(({ seen, updatedAt }) => seen?.phase === 'ARCHIVED' && seen.pull?.status !== 'MERGED' && updatedAt > goal.updatedAt)) {
      await this.pause(goal, 'REFUSED_TWICE', 'Paused, because two tasks in a row were thrown away');
      return [];
    }

    const tip = this.tips.get(goal.repositoryId);
    if (!tip || now - tip.at >= TIP_MS) {
      const key = `newest code of ${goal.repositoryId}`;
      beside.start(key, async () => {
        const { commit } = await this.host.work.defaultTip(goal.repositoryId, true);
        this.tips.set(goal.repositoryId, { at: this.host.now().getTime(), commit });
      });
      // After a night with the lid closed the known code is an old one.
      if (!tip || !beside.gaveUp(key)) return [];
    }
    if (goal.measure) {
      // The bot decides by the number, so it never hears the old one while the new one is on its way.
      if (this.measure({ ...goal, measure: goal.measure }, repository, tip.commit, all, leads, beside)) return [];
      const state = goalState(goal);
      if (state !== 'ON_THE_WAY' && state !== 'SLIPPED') return [];
    }
    if (busy || goal.looking || goal.proposal || leads.some(({ state }) => state === 'LEADS') || !this.looksNow(goal, tip.commit)) return [];
    return [{ kind: 'GOAL', id: goal.id, readAt: this.now(), line: async (names) => this.goalLine(goal, repository, tip.commit, names) }];
  }

  /** Without a change of the code there is nothing to look at. */
  private looksNow({ last, looks, results }: BotGoal, tip: string): boolean {
    // A number is taken more often than the bot looks.
    const looked = results.at(-1);
    if (!looked) return true;
    if (last?.tip === tip) return false;
    const now = this.host.now();
    if (looks === 'CHANGES') return now.getTime() - Date.parse(looked.at) >= LOOK_MS;
    const monday = new Date(now);
    monday.setHours(MORNING, 0, 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    if (monday > now) monday.setDate(monday.getDate() - 7);
    return Date.parse(looked.at) < monday.getTime();
  }

  /**
   * Takes the number of a goal when the code changed, at most once an hour, and that of its issues once a day. Answers whether a newer
   * one is to come. One that could not be taken again and again is not waited for.
   */
  private measure(goal: BotGoal & { measure: Measure }, repository: Repository, tip: string, all: TaskSnapshot, leads: readonly BotLead[], beside: Beside): boolean {
    const now = this.host.now().getTime();
    const before = goal.values.at(-1);
    const tried = this.measured.get(goal.id) ?? { at: before ? Date.parse(before.at) : 0, tip: before?.tip ?? '' };
    const key = `number of goal ${goal.id}`;
    const old = goal.measure.kind === 'ISSUES' ? now - tried.at >= ISSUES_MS : tried.tip !== tip;
    if (old && now - tried.at >= MEASURE_MS) beside.start(key, async () => {
      const reading = await this.measures.read(goal, repository, tip, all);
      // One that failed is taken again, later each time.
      this.measured.set(goal.id, { at: now, tip });
      if (!reading) return;
      const by = before && before.tip !== tip ? await this.mergedBetween(repository, before.tip, tip, leads) : [];
      const { bots, database } = this.host.stores;
      const at = this.now();
      await database.write(async () => {
        const current = await bots.get('goals', goal.id);
        // The person asked for another number meanwhile, or for none.
        if (!current || JSON.stringify(current.measure) !== JSON.stringify(goal.measure)) return;
        const { target } = current;
        const values = [...current.values, { at, ...reading, tip, ...(by.length ? { by } : {}) }].slice(-BOT_LIMITS.goalValues);
        const state = goalState({ values, ...(target ? { target } : {}) }) === 'REACHED' ? 'GOOD' as const : 'ON_THE_WAY' as const;
        const line = inUnit(goal.measure, reading.value);
        if (target) await this.askIfReached(goal.id, { state, line: `The app measured ${line}, and the goal is ${target.is === 'UNDER' ? 'at most' : 'at least'} ${inUnit(goal.measure, target.value)}` });
        await this.change(goal.id, ({ proposal, ...rest }) => ({
          // What was suggested to reach the goal is no use once it is reached.
          ...rest, ...(proposal && state !== 'GOOD' ? { proposal } : {}), values, last: { at, state, line, from: 'APP', ...(rest.last?.tip ? { tip: rest.last.tip } : {}) }
        }));
      });
    });
    return old && !beside.gaveUp(key);
  }

  /** Which tasks of a goal came in between two commits, as Git tells it: by their own commits, or by the number of their pull request. */
  private async mergedBetween(repository: Repository, from: string, to: string, leads: readonly BotLead[]): Promise<string[]> {
    const merged = leads.filter(({ seen }) => seen?.pull?.status === 'MERGED');
    if (!merged.length) return [];
    const log = await this.host.work.readGit(repository.path, ['log', '--max-count=500', '--format=%H%n%s%n%b', `${from}..${to}`]).catch(() => '');
    return merged.filter(({ seen }) => log.includes(seen!.pull!.head) || new RegExp(`[#!]${seen!.pull!.number}\\b`, 'u').test(log)).map(({ taskId }) => taskId);
  }

  private async goalLine(goal: BotGoal, repository: Repository, tip: string, names: ShortNames): Promise<string> {
    const { last, measure, target, values } = goal;
    const time = { now: this.now(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    const range = last?.tip ? `${last.tip}..${tip}` : undefined;
    const read = (args: string[]) => (range ? this.host.work.readGit(repository.path, args).then((out) => out.split('\n').filter(Boolean), () => []) : Promise.resolve([]));
    const [commits, files] = [await read(['log', `--max-count=${MOST_COMMITS}`, '--no-show-signature', '--format=%h %s', range!]), await read(['diff', '--name-only', range!])];
    // A share of green days says nothing of what is red now.
    const red = measure?.kind === 'MAIN' ? (await this.host.work.branchChecks(repository.id, tip).catch(() => undefined))?.failed ?? [] : [];
    return [
      `Goal ${await names.name('g', goal.id)} is due: "${oneLine(goal.title, 100)}", ${oneLine(repository.name, 80)}. Good is: "${oneLine(goal.good, 1_000)}"`,
      measure && target && values.length ? `The app measured ${inUnit(measure, values.at(-1)!.value)}. It is to be ${target.is === 'UNDER' ? 'at most' : 'at least'} ${target.value}.` : undefined,
      red.length ? `Failed on its newest commit ${tip.slice(0, 7)}: ${red.slice(0, MOST_CHECKS).map((name) => `"${oneLine(name, 80)}"`).join(', ')}${red.length > MOST_CHECKS ? `, and ${red.length - MOST_CHECKS} more` : ''}` : undefined,
      last && !measure ? `Last look ${when(last.at, time)}: "${oneLine(last.line, 160)}"` : undefined,
      commits.length ? `Commits since then, quoted: ${commits.map((commit) => `"${oneLine(commit, 160)}"`).join(', ')}` : undefined,
      files.length ? `Changed files: ${files.slice(0, MOST_FILES).map((file) => oneLine(file, 200)).join(', ')}${files.length > MOST_FILES ? `, and ${files.length - MOST_FILES} more` : ''}` : undefined,
      `End the look with goal_result. ${goal.then === 'START' ? 'If something is missing, start one task for it.' : 'If something is missing, propose one task with it.'}`
    ].filter(Boolean).join('\n');
  }

  private async save({ id, ...given }: SaveBotGoalRequest): Promise<BotGoal> {
    const { bots } = this.host.stores;
    const known = id ? await bots.get('goals', id) : undefined;
    if (id && !known) throw new UserFacingError('This goal is gone.');
    const at = this.now();
    const same = known && JSON.stringify([known.measure, known.repositoryId]) === JSON.stringify([given.measure, given.repositoryId]);
    const { measure: _measure, target: _target, ...rest } = known ?? { id: randomUUID(), values: [], state: 'ACTIVE' as const, refused: 0, results: [], createdAt: at };
    const goal: BotGoal = { ...rest, ...given, values: same ? known.values : [], source: { kind: 'WRITTEN', at }, updatedAt: at };
    await bots.save('goals', goal);
    this.host.changed({ botId: goal.botId, what: 'GOAL' });
    return goal;
  }

  /** The person's answer to what the bot suggests for a goal. The same press a second time changes nothing. Without `start` they said something else about it. */
  async answerProposal({ goalId, proposalId, start }: { goalId: string; proposalId: string; start?: boolean }): Promise<void> {
    const goal = await this.host.stores.bots.get('goals', goalId);
    const proposal = goal?.proposal;
    if (!goal || proposal?.id !== proposalId) return;
    if (start) await this.startTask(goal, proposal);
    const { bots, database } = this.host.stores;
    const { proposal: _answered, ...rest } = goal;
    const refused = start ? 0 : goal.refused + Number(start === false);
    await database.write(async () => {
      const card = await bots.get('questions', proposalId);
      const at = this.now();
      if (card?.state === 'OPEN' && start !== undefined) await bots.save('questions', { ...card, state: 'ANSWERED', answer: { index: Number(start), at }, updatedAt: at });
      await this.change(goalId, () => ({ ...rest, refused }));
    });
    if (start === false && refused >= 2) await this.pause({ ...rest, refused }, 'REFUSED_TWICE', 'Paused, because two ideas in a row were refused');
  }

  /** The task and its first message have ids of the proposal, so a press that comes again makes nothing twice. */
  private async startTask(goal: BotGoal, { id, title, brief }: NonNullable<BotGoal['proposal']>): Promise<void> {
    const { bots } = this.host.stores;
    const bot = (await bots.bots()).find(({ id: known }) => known === goal.botId);
    if (bot?.state !== 'ON') throw new UserFacingError(`${bot?.name ?? 'This bot'} is off.`);
    const { repositoryId } = goal;
    const picked = await this.agents.pick(bot, { kind: REST, repositoryId, quoted: false, needs: [], reads: false });
    if ('missing' in picked) throw new UserFacingError(picked.missing);
    const { use } = picked;
    const [at, startMessageId] = [this.now(), madeFrom(id, 'message')];
    await this.host.work.createBotTask({ title, prompt: brief, repositoryId, creationToken: id, runtimeId: use.agent, agentSettings: await this.agents.settingsFor(use) }, async (task) => {
      await bots.save('leads', {
        taskId: task.id, botId: bot.id, goalId: goal.id, state: 'LEADS', brief, noteIds: [], kind: REST, use, before: [], startMessageId, told: 0, repairs: 0, looks: [], createdAt: at, updatedAt: at
      });
      await bots.log({ botId: bot.id, taskId: task.id, repositoryId, at, kind: 'STARTED', words: oneLine(title, 200), note: 'Started' });
    });
    const begun = await this.work.begin(startMessageId);
    if (begun !== 'SENT') throw new UserFacingError(begun.why);
  }

  private async pause(goal: BotGoal, pausedBecause: NonNullable<BotGoal['pausedBecause']>, note: string): Promise<void> {
    await this.change(goal.id, (current) => ({ ...current, state: 'PAUSED', pausedBecause }));
    await this.host.stores.bots.log({ botId: goal.botId, repositoryId: goal.repositoryId, at: this.now(), kind: 'GOAL', words: goal.title, note });
  }

  private ask(goal: BotGoal, id: string, words: string, answers: string[], lines: string, kind: 'GOAL' | 'PROPOSAL' = 'GOAL'): Promise<void> {
    const at = this.now();
    return this.host.stores.bots.save('questions', {
      id, botId: goal.botId, waits: [], kind, words, answers, lines: oneLine(lines, 300), about: { goalId: goal.id }, state: 'OPEN', createdAt: at, updatedAt: at
    });
  }

  private async change(id: string, change: (goal: BotGoal) => BotGoal): Promise<void> {
    const { bots, database } = this.host.stores;
    const goal = await database.write(async () => {
      const current = await bots.get('goals', id);
      const next = current && { ...change(current), updatedAt: this.now() };
      if (next) await bots.save('goals', next);
      // The card of a proposal goes with it, and with a goal that is not on any more.
      const { proposal } = current ?? {};
      const card = proposal && (next?.state !== 'ACTIVE' || next.proposal?.id !== proposal.id) ? await bots.get('questions', proposal.id) : undefined;
      if (card?.state === 'OPEN') await bots.save('questions', { ...card, state: 'WITHDRAWN', updatedAt: this.now() });
      return current;
    });
    if (goal) this.host.changed({ botId: goal.botId, what: 'GOAL' });
  }

  private now(): string {
    return this.host.now().toISOString();
  }
}

const sentence = (words: string) => (/[.!?…]$/u.test(words) ? words : `${words}.`);

/** What the person's press on a suggested goal sets going. */
const whatItDoes = ({ looks, then }: Pick<BotGoal, 'looks' | 'then'>) =>
  `I check it ${looks === 'WEEKLY' ? 'once a week' : 'after changes'} and ${then === 'START' ? 'start one task at a time' : 'suggest what to do'}.`;

function isOver(all: TaskSnapshot, taskId: string): boolean {
  const task = all.tasks.find(({ id }) => id === taskId);
  return !task || ['DONE', 'ARCHIVED', 'CANCELED'].includes(task.workflowPhase) || task.projection.githubPullRequest === 'MERGED';
}

/** The first time of a rhythm after now, at the same hour of the day also where the clocks changed. */
export function nextTime(from: string, every: NonNullable<BotPromise['every']>, now: Date): string {
  const at = new Date(from);
  do at.setDate(at.getDate() + (every === 'WEEK' ? 7 : 1));
  while (at <= now || (every === 'WORKDAY' && (at.getDay() === 0 || at.getDay() === 6)));
  return at.toISOString();
}
