import { isAsked, type AgentAnswer, type AwayFacts, type Bot, type BotLead, type BotLeadStory, type BotLogEntry, type BotNote, type BotPage, type BotSaid, type BotPermission, type BotQuestion, type BotRef, type BotSummary, type BotWork, type BotWorkRow } from '../../shared/bot';
import { ranOtherwise } from '../../shared/botAgents';
import { isSeen, touchesInterface, type Change } from '../../shared/botGate';
import { checksFailed, setsUpPreview } from '../../shared/botLead';
import { noticesBetween } from '../../shared/botNotices';
import { isCardOpen, mayAct } from '../../shared/botRights';
import { presenceOf, runningOf, workGroup } from '../../shared/botWork';
import { isPersonsWord, isTurnUnderWay } from '../../shared/chat';
import type { AgentCommandApprovalRequest } from '../../shared/agent';
import { workingStepOf } from '../../shared/overviewRunActivity';
import { doingWords } from '../../shared/turnLine';
import type { TaskSnapshot } from '../../shared/contracts';
import type { ApplicationPersistence } from '../storage/sqlite/ApplicationPersistence';
import { awayFacts } from './awayFacts';
import { workWhile } from './permissionWork';
import { oneLine } from './botPrompts';
import { heldThere, toWeigh } from './deliveryStep';
import { hasGitHost } from './awayFacts';
import { isKept, stillStands } from './keptChange';
import { isCommitted, isHalfMerged, LeadReader, limitEnds, type LedTask } from './leadFacts';
import { tokenShare } from './tokenShare';

const WEEK_MS = 7 * 24 * 60 * 60_000;

/** So many answers of agents a page of a bot has. */
const ANSWERS = 30;

/** The present name of what a bot names by its id. */
export const namesIn = ({ tasks, repositories }: Pick<TaskSnapshot, 'tasks' | 'repositories'>) => (ref: BotRef): string | undefined =>
  (ref.kind === 'TASK' ? tasks.find(({ id }) => id === ref.id)?.title : ref.kind === 'PROJECT' ? repositories.find(({ id }) => id === ref.id)?.name : undefined);

/** Reads what the pages of the bots show, from the stores alone. */
export class BotPages {
  constructor(
    private readonly stores: Pick<ApplicationPersistence, 'bots' | 'tasks'>, private readonly now: () => Date = () => new Date(), private readonly reader = new LeadReader(stores),
    /** Whether an agent has a reviewer of its own. */
    private readonly hasReviewer: (agent: string) => Promise<boolean> = async () => false
  ) {}

  async listBots(): Promise<BotSummary[]> {
    const [bots, tasks] = await Promise.all([this.stores.bots.bots(), this.stores.tasks.snapshot()]);
    return Promise.all(bots.map(async (bot) => {
      const { work, presence, damaged, unread, doing } = await this.read(bot, tasks);
      return { id: bot.id, taskId: bot.taskId, name: bot.name, character: bot.character, main: bot.main, state: bot.state, ...damaged, work, presence, ...(doing ? { doing } : {}), unread, needs: work.needs.length };
    }));
  }

  async getBot({ botId }: { botId: string }): Promise<BotPage | undefined> {
    const bot = (await this.stores.bots.bots()).find(({ id }) => id === botId);
    if (!bot) return undefined;
    const { bots } = this.stores;
    const tasks = await this.stores.tasks.snapshot();
    const [{ work, presence, damaged, questions, permission, asks, voice }, leads, goals, promises, rules, refs] = await Promise.all([
      this.read(bot, tasks), bots.list('leads', { bot_id: botId }), bots.list('goals', { bot_id: botId }),
      bots.list('promises', { bot_id: botId, state: 'OPEN' }), bots.list('rules', { state: 'ACTIVE' }), bots.shortIds(botId)
    ]);
    return {
      bot, ...damaged, presence, work, questions, ...(voice ? { voice } : {}), ...(permission ? { permission } : {}), ...(asks ? { asks, away: await this.awayOf(bot, tasks) } : {}),
      ...await this.lapsedOf(bot), goals: goals.filter(({ state }) => state !== 'ENDED' && state !== 'PROPOSED'), promises,
      rules: rules.filter((rule) => rule.botId === undefined || rule.botId === botId),
      answers: answersOf(leads, tasks),
      // Its answers name tasks and projects alone.
      refs: refs.filter(({ kind }) => kind === 't' || kind === 'p')
    };
  }

  async readBotUsage({ botId }: { botId: string }): Promise<{ percent?: number }> {
    const bot = (await this.stores.bots.bots()).find(({ id }) => id === botId);
    const percent = bot && tokenShare(bot.taskId, await this.stores.tasks.snapshot(), new Date(this.now().getTime() - WEEK_MS).toISOString());
    return percent === undefined ? {} : { percent };
  }

  /** The last permission that was given, where an absence ended it. */
  private async lapsedOf({ id }: Bot): Promise<Pick<BotPage, 'lapsed'>> {
    const given = (await this.stores.bots.list('permissions', { bot_id: id })).filter(({ givenAt }) => givenAt);
    const last = given.reduce<BotPermission | undefined>((newest, one) => (!newest || one.givenAt! > newest.givenAt! ? one : newest), undefined);
    if (last?.state !== 'ENDED' || !last.endedAt || (last.endedBecause !== 'SLEPT' && last.endedBecause !== 'APP_CLOSED')) return {};
    return { lapsed: { endedAt: last.endedAt, because: last.endedBecause, ...await workWhile(this.stores.bots, last) } };
  }

  private async awayOf(bot: Bot, all: TaskSnapshot): Promise<AwayFacts> {
    const leads = await this.stores.bots.list('leads', { bot_id: bot.id, state: 'LEADS' });
    const agents = [...new Set(all.tasks.filter(({ id }) => leads.some(({ taskId }) => taskId === id)).map(({ runtimeId }) => runtimeId))];
    const reviews = await Promise.all(agents.map((agent) => this.hasReviewer(agent)));
    return awayFacts(bot, leads, all, agents.filter((_agent, index) => reviews[index]));
  }

  /** A rule or a habit that changed since it was kept has no way back here any more. */
  async getBotLog({ botId, before }: { botId: string; before?: number }): Promise<BotLogEntry[]> {
    const { bots } = this.stores;
    const [log, bot] = [await bots.logPage(botId, before), (await bots.bots()).find(({ id }) => id === botId)];
    return Promise.all(log.map(async (entry) => {
      if (!isKept(entry.undo) || (bot && !entry.changed && await stillStands(bots, bot, entry.undo))) return entry;
      const { undo: _undo, ...rest } = entry;
      return rest;
    }));
  }

  listBotSaid({ botId, before }: { botId: string; before?: number }): Promise<BotSaid[]> {
    return this.stores.bots.saidPage(botId, before);
  }

  async getBotLead({ taskId }: { taskId: string }): Promise<BotLeadStory | undefined> {
    const { bots } = this.stores;
    const lead = await bots.get('leads', taskId);
    const bot = lead && (await bots.bots()).find(({ id }) => id === lead.botId);
    if (!bot) return undefined;
    const [log, questions] = await Promise.all([bots.logOfTask(bot.id, taskId), bots.list('questions', { bot_id: bot.id, task_id: taskId })]);
    return { bot: { id: bot.id, name: bot.name, character: bot.character, taskId: bot.taskId }, lead, log, questions };
  }

  async listBotNotes({ forgotten }: { forgotten?: true }): Promise<BotNote[]> {
    const notes = await this.stores.bots.list('notes');
    return notes.filter(({ state }) => (state === 'ACTIVE') !== (forgotten === true));
  }

  private async read(bot: Bot, tasks: TaskSnapshot) {
    const { bots } = this.stores;
    const [leads, questions, given, asked] = await Promise.all([
      bots.list('leads', { bot_id: bot.id }), bots.list('questions', { bot_id: bot.id, state: 'OPEN' }),
      bots.list('permissions', { bot_id: bot.id, state: 'GIVEN' }), bots.list('permissions', { bot_id: bot.id, state: 'ASKED' })
    ]);
    const card = asked.find((one) => isCardOpen(one, this.now().toISOString()));
    const work = await this.workOf(bot, leads, questions, given[0], tasks);
    const turn = tasks.runs.find((run) => run.chatId === bot.taskId && isTurnUnderWay(run.status));
    const tool = turn && tasks.agentItems.some((item) => item.runId === turn.id && item.status === 'IN_PROGRESS' && item.type.endsWith('TOOL_CALL'));
    const chat = tasks.chats.find(({ id }) => id === bot.taskId);
    const presence = presenceOf(bot, {
      reachable: chat?.pause?.cause !== 'SIGNED_OUT', ...(turn ? { turn: tool ? 'TOOL' as const : 'THINKS' as const } : {}), asks: questions.some(isAsked),
      running: runningOf(work), waitsForTime: chat?.pause?.cause === 'LIMIT' || work.now.some(({ stage }) => stage === 'LIMIT')
    });
    const readAt = chat?.readAt ?? '';
    // An answer to the person, or what it told by itself. A turn that the app began and that told nothing has no words for them.
    const answered = new Set(tasks.chatMessages.flatMap(({ chatId, wake, runId }) => (chatId === bot.taskId && !wake && runId ? [runId] : [])));
    const unread = tasks.runs.some((run) => answered.has(run.id) && run.endedAt !== undefined && run.endedAt > readAt) || (await bots.saidPage(bot.id)).some(({ at }) => at > readAt);
    const steps = turn && ((await bots.turnEntry(bot.id, turn.id))?.steps ?? []);
    const doing = steps && doingWords(steps, namesIn(tasks));
    return { work, presence, questions, permission: given[0], asks: card, voice: chat?.settings, unread, doing, damaged: bots.isDamaged(bot.id) ? { damaged: true as const } : {} };
  }

  private async workOf(bot: Bot, leads: readonly BotLead[], questions: readonly BotQuestion[], permission: BotPermission | undefined, tasks: TaskSnapshot): Promise<BotWork> {
    const work: BotWork = { needs: [], now: [], next: [], today: [], asked: [] };
    const asks = new Set(tasks.tasks.filter(({ kind }) => kind === 'TALK').map(({ id }) => id));
    const theirs = new Set(tasks.chatMessages.filter((message) => asks.has(message.chatId) && isPersonsWord(message)).map(({ chatId }) => chatId));
    const inQuestion = new Map<BotLead, BotWorkRow>();
    const midnight = this.now();
    midnight.setHours(0, 0, 0, 0);
    for (const lead of leads) {
      const isQuestion = asks.has(lead.taskId);
      if (isQuestion) {
        if (lead.state === 'HANDED_BACK' || theirs.has(lead.taskId)) continue;
        work.asked.push(lead.taskId);
        // It is no work that got done.
        if (lead.state === 'ENDED') continue;
      }
      if (lead.state === 'HANDED_BACK' || (lead.state === 'ENDED' && Date.parse(lead.updatedAt) < midnight.getTime())) continue;
      const row = await this.rowOf(bot, lead, questions.find(({ taskId }) => taskId === lead.taskId), permission, tasks);
      if (!row) continue;
      if (isQuestion) {
        inQuestion.set(lead, row);
        continue;
      }
      const mayPush = mayAct(bot, permission, 'PUSH', row.repositoryId, this.now().toISOString());
      work[lead.state === 'ENDED' ? 'today' : workGroup(row, mayPush)].push(row);
    }
    for (const row of questionRows(inQuestion, leads, tasks)) work[workGroup(row, false)].push(row);
    for (const rows of [work.needs, work.now, work.next]) rows.sort((left, right) => (left.since ?? '').localeCompare(right.since ?? ''));
    return work;
  }

  private async rowOf(bot: Bot, lead: BotLead, question: BotQuestion | undefined, permission: BotPermission | undefined, tasks: TaskSnapshot): Promise<BotWorkRow | undefined> {
    const led = await this.reader.read(tasks, lead, bot, { ...(permission ? { permission } : {}), asks: question?.kind === 'QUESTION', now: this.now().toISOString() });
    if (!led) return undefined;
    const { facts, stage, blockers, lastSignAt } = led;
    const task = led.records.task!;
    const held = stage === 'CAN_MERGE' ? toWeigh(blockers) : stage === 'HELD' && facts.pull ? heldThere(facts.pull) : undefined;
    const hosted = tasks.repositories.some((repository) => repository.id === task.repositoryId && hasGitHost(repository));
    const running = facts.run && isTurnUnderWay(facts.run.status) ? tasks.runs.find(({ id }) => id === facts.run!.id) : undefined;
    const works = ['WORKS', 'STUCK', 'PERSON_WORKS'].includes(stage) && running !== undefined;
    const folder = tasks.worktrees.find(({ id }) => id === task.currentWorktreeId)?.worktreePath;
    const idle = stage === 'STOPPED' || (stage === 'WORKS' && !works && facts.run !== undefined && !facts.run.unread && !led.begins && led.reviewNeed !== 'NEEDED' && (!lead.deliver || lead.deliver.change !== facts.change) && !noticesBetween(lead.seen, facts, lead, led.reviewNeed).length);
    const setsUp = !lead.deliver && setsUpPreview(tasks, task.id);
    const drafts = tasks.runs.some(({ taskId, mode, status }) => taskId === task.id && mode === 'PREVIEW' && isTurnUnderWay(status));
    const step = works ? facts.pull && checksFailed(facts.pull) ? 'Fixing a failed check' : workingStepOf(running, tasks.agentItems, folder).words
      : stage !== 'WORKS' || idle ? undefined : setsUp ? drafts ? 'Drafting the preview' : 'Your turn in its preview' : (!facts.run && !lead.deliver) || led.begins ? 'Starting' : facts.run?.unread ? 'Reading what changed' : led.reviewNeed === 'NEEDED' && !isHalfMerged(led.records) ? 'A review comes next' : !lead.deliver || lead.deliver.change !== facts.change ? `${bot.name} reads it next` : facts.pull ? this.onItsWay(led, mayAct(bot, permission, 'MERGE', task.repositoryId, this.now().toISOString())) : hosted ? 'Getting ready to push' : 'Being kept';
    const reviewing = stage === 'REVIEWS' ? tasks.runs.find(({ id }) => id === facts.review?.runId) : undefined;
    const approval = stage === 'NEEDS_APPROVAL' ? tasks.interactionRequests.find(({ id }) => id === facts.approvals[0]) : undefined;
    // The card for a command says the same as the command, which the row names itself.
    const asks = approval?.type === 'COMMAND_APPROVAL' ? (approval.request as AgentCommandApprovalRequest).command : question?.words;
    const until = stage === 'LIMIT' ? limitEnds(led.records) : undefined;
    const after = lead.afterTaskId !== undefined && stage === 'WAITS_FOR_TASK' ? tasks.tasks.find(({ id }) => id === lead.afterTaskId) : undefined;
    return {
      taskId: lead.taskId, ...(lead.goalId ? { goalId: lead.goalId } : {}), title: task.title, repositoryId: task.repositoryId, use: { ...lead.use, ...facts.run?.ranOn }, ...(running && lead.use.since > running.startedAt ? { works: { agent: running.runtimeId, ...(running.requestedSettings?.model ? { model: running.requestedSettings.model } : {}) } } : {}), stage,
      ...(works || stage === 'REVIEWS' ? { running: true } : {}), ...(idle ? { idle } : {}), ...(step ? { step } : {}), ...(reviewing ? { reviewer: { agent: reviewing.runtimeId, ...(reviewing.requestedSettings?.model ? { model: reviewing.requestedSettings.model } : {}) } } : {}), ...(asks ? { asks } : {}), ...pagesSeen(lead, led.change),
      ...(facts.change ? { change: facts.change } : {}), ...(held ? { held } : {}), ...(stage === 'CAN_MERGE' && blockers.includes('NOT_OURS') ? { alone: true } : {}), ...(stage === 'CAN_MERGE' && lead.ready?.change === facts.change ? { readyAt: lead.ready!.at } : {}),
      ...(stage === 'CAN_MERGE' && facts.pull?.baseMoved === 'CONFLICTS' ? { collides: led.records.pull?.baseRefName ?? 'its base' } : {}),
      since: question?.createdAt ?? approval?.requestedAt ?? running?.startedAt ?? facts.run?.endedAt ?? lead.updatedAt,
      ...(stage === 'STUCK' && facts.run?.stuck === 'SILENT' && lastSignAt ? { quietSince: lastSignAt } : {}), ...(until ? { until } : {}), ...(after ? { after: { taskId: after.id, title: after.title } } : {})
    };
  }

  /** What the app does between a change that was handed in and its merge. `merges`: it has the right to merge by itself. */
  private onItsWay({ records: { git, pushed, pull }, blockers, lead }: LedTask, merges: boolean): string {
    if (!isCommitted({ git }) || pushed?.headSha !== git?.headSha) return 'Pushing';
    const place = this.reader.placeInLine(lead.taskId);
    if (place > 0) return 'Waits to merge';
    return (merges || place === 0) && pull?.headRefOid === git?.headSha && !blockers.includes('NO_CHECKS') && !blockers.includes('CHECKS') ? 'Merging' : 'Waiting for its checks';
  }
}

/** What the bot saw of the pages of this change, and what of them nobody did. */
function pagesSeen(lead: BotLead, change: Change | undefined): Pick<BotWorkRow, 'seen' | 'unseen'> {
  if (!change || !touchesInterface(change.files)) return {};
  const seen = lead.looks.filter((look) => isSeen(look, change.id)).reverse().map(({ path, pictures }) => ({ path, pictures }));
  const missed = lead.deliver?.change === change.id ? lead.deliver.unseen : undefined;
  return seen.length ? { seen, ...(missed ? { unseen: missed } : {}) } : { unseen: true };
}

/** What agents answered in the chats that the bot opened for a question. */
/** One row for each question, however many agents have it: the one that the person has to look at first, or else one that works. */
function questionRows(rows: ReadonlyMap<BotLead, BotWorkRow>, leads: readonly BotLead[], { runs }: TaskSnapshot): BotWorkRow[] {
  const keyOf = ({ brief, asked }: BotLead) => JSON.stringify([brief, asked]);
  const answered = new Set(runs.filter(({ status }) => status === 'COMPLETED').map(({ chatId }) => chatId));
  return [...new Set([...rows.keys()].map(keyOf))].map((key) => {
    const open = [...rows].filter(([lead]) => keyOf(lead) === key);
    const since = open.map(([{ createdAt }]) => createdAt).sort()[0]!;
    // Those who answered already, and not who had the same question another time.
    const over = leads.filter((lead) => lead.state === 'ENDED' && keyOf(lead) === key && lead.updatedAt >= since);
    const own = open.map(([, row]) => row);
    const row = own.find((one) => workGroup(one, false) === 'needs') ?? own.find(({ running }) => running) ?? own[0]!;
    const waits = own.filter(({ taskId }) => !answered.has(taskId));
    return { ...row, answers: { of: own.length + over.length, open: waits.map(({ taskId }) => taskId), running: own.filter(({ running }) => running).length } };
  });
}

function answersOf(leads: readonly BotLead[], observed: TaskSnapshot): AgentAnswer[] {
  const { tasks, runs } = observed;
  const chats = new Map(tasks.filter(({ kind }) => kind === 'TALK').map(({ id }) => [id, leads.find(({ taskId }) => taskId === id)]));
  return runs.filter((run) => run.chatId && chats.get(run.chatId) && run.status === 'COMPLETED' && run.endedAt && run.finalMessage)
    .sort((left, right) => left.endedAt!.localeCompare(right.endedAt!))
    // The first answer is the one to the question. What the person asks there later is theirs.
    .filter((run, index, all) => all.findIndex(({ chatId }) => chatId === run.chatId) === index).slice(-ANSWERS)
    .map((run) => ({ taskId: run.chatId!, use: { ...chats.get(run.chatId!)!.use, ...ranOtherwise(run, observed.agentSettingsObservations) }, words: firstSentence(run.finalMessage!), at: run.endedAt! }));
}

/** The first sentence of an answer, without the marks of its text. */
function firstSentence(text: string): string {
  const plain = text.trim().replace(/^[#>*\-\s]+/u, '').replace(/\*\*|__|`/gu, '').replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1');
  return oneLine(/^[\s\S]*?[.!?](?=\s|$)/u.exec(plain)?.[0] ?? plain, 300);
}
