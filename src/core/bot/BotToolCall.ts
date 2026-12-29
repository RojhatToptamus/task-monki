import { randomBytes } from 'node:crypto';
import { BOT_LIMITS, botHasProject, type Bot, type BotLead, type BotPermission, type BotRef, type BotStep, type BotStepAct, type ShortKind, type ShortRef, type ShownTask } from '../../shared/bot';
import { personWorks } from '../../shared/botLead';
import { findTarget, plainReferences, type NamedTarget } from '../../shared/botReferences';
import { mayDo, type Action, type RightAnswer, type RightFacts } from '../../shared/botRights';
import { findQuote, isPersonsWord, isTurnUnderWay, type ChatMessage } from '../../shared/chat';
import type { Repository, RunRecord, Task, TaskSnapshot } from '../../shared/contracts';
import { inOtherScript, languageName } from '../../shared/personLanguage';
import { quotedData } from '../../shared/promptTemplates';
import { INVISIBLE_CHARACTERS } from '../../shared/remoteWork';
import { withoutMarker } from '../chat/chatPrompts';
import type { BotHost } from './BotHost';
import type { BotPermissions } from './BotPermissions';
import type { BotToolResult } from './BotToolContract';
import type { Place } from './BotReader';
import { oneLine, when } from './botPrompts';
import { isProject } from './BotSheet';
import { readLead, type LeadReading } from './leadFacts';
import { madeFrom } from './madeFrom';
import { Refusal } from './Refusal';
import { ShortNames } from './ShortNames';
import { holdsStrangersWords } from './strangersWords';

/** Characters of a result, and of one that shows a file. */
export const ROOM = 12_000;
export const ROOM_FOR_LINES = 30_000;
/** A result has a limit in bytes too, which other letters than the Latin ones reach first. */
const MOST_BYTES = 31 * 1024;
/** What the marks of a quote and the line under it take. */
const FRAME = 700;
/** An error names so many things that exist. */
const MOST_NAMES = 20;
const CRASHED = 'Task Monki ended without a quit during each of the last turns in this task, so only the person lets it go on. They have a card for that.';
const PERSON_WORKS = 'The person is working in this task. You will hear when it is your turn.';

/** What the calls of one turn have in common. */
export interface ToolTurn {
  run: RunRecord;
  steps: BotStep[];
  /** The tasks whose cards stand under its words. */
  shows: ShownTask[];
  /** Words of strangers came into it. */
  strangers?: true;
  /** What each call answered or will answer, by its id. */
  calls: Map<string, Promise<BotToolResult>>;
  /** The one before, so that the calls of a turn come one after the other. */
  last: Promise<unknown>;
}

export interface LedTask {
  task: Task;
  lead: BotLead;
  reading: LeadReading;
}

/** One call of a tool, with what it can ask and say. What it reads is as it was when the call began, or since `freshen`. */
export class BotToolCall {
  private constructor(
    readonly host: BotHost, readonly bot: Bot, readonly turn: ToolTurn, private readonly callId: string, public all: TaskSnapshot, readonly names: ShortNames,
    private readonly refs: readonly ShortRef[], readonly allLeads: readonly BotLead[], readonly permission: BotPermission | undefined, private readonly saveSteps: () => Promise<void>
  ) {}

  static async open(host: BotHost, permissions: Pick<BotPermissions, 'given'>, bot: Bot, turn: ToolTurn, callId: string, saveSteps: () => Promise<void>): Promise<BotToolCall> {
    const { bots, tasks } = host.stores;
    const [all, names, refs, leads, given] = await Promise.all([
      tasks.snapshot(), ShortNames.of(bots, bot.id), bots.shortIds(bot.id), bots.list('leads', { bot_id: bot.id }), permissions.given(bot.id)
    ]);
    return new BotToolCall(host, bot, turn, callId, all, names, refs, leads, given, saveSteps);
  }

  get now(): string {
    return this.host.now().toISOString();
  }

  get time(): { now: string; zone: string } {
    return { now: this.now, zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }

  /** The id of what this call makes. The same call has the same one again, so it finds what it made before. */
  id(what: string): string {
    return madeFrom(this.turn.run.id, this.callId, what);
  }

  /** The person's messages that this turn reads. None: the app opened it. */
  get personsWords(): ChatMessage[] {
    return this.all.chatMessages.filter((message) => message.runId === this.turn.run.id && isPersonsWord(message));
  }

  // Rights

  private right(action: Action, facts: Partial<RightFacts>): RightAnswer {
    // A call that comes again after its turn is over finds what it did, and does nothing more.
    if (!isTurnUnderWay(this.turn.run.status)) throw new Refusal('This turn is over.');
    return mayDo(this.bot.main ? 'MAIN_BOT' : 'SECOND_BOT', action, {
      now: this.now, bot: this.bot, ...(this.permission ? { permission: this.permission } : {}), personsTurn: this.personsWords.length > 0, ...facts
    });
  }

  /** Goes on only with a yes. `otherwise` says why there is none, and what to do. */
  may(action: Action, facts: Partial<RightFacts>, otherwise: string): void {
    if (this.right(action, facts) !== 'YES') throw new Refusal(otherwise);
  }

  /** Whether the bot has the right, or a card has to ask for it. */
  mayOrAsks(action: Action, facts: Partial<RightFacts>, otherwise: string): 'YES' | 'ASKS' {
    const answer = this.right(action, facts);
    if (answer === 'NO') throw new Refusal(otherwise);
    return answer;
  }

  /** Whether the person wrote these words themself in this turn. */
  saidNow(quote: string): boolean {
    return findQuote(quote, this.personsWords) !== undefined;
  }

  // Things

  get projects(): Repository[] {
    return this.all.repositories.filter((repository) => isProject(repository) && botHasProject(this.bot, repository.id));
  }

  /** What the bot can read: the tasks of its projects, and the questions that it asked agents. */
  get tasks(): Task[] {
    const projects = new Set(this.projects.map(({ id }) => id));
    return this.all.tasks.filter((task) => !task.botId && !task.botCheckout && task.kind !== 'DESIGN' &&
      (this.allLeads.some(({ taskId }) => taskId === task.id) || (task.kind === 'NORMAL' && projects.has(task.repositoryId))));
  }

  get led(): readonly BotLead[] {
    return this.allLeads.filter(({ state }) => state === 'LEADS');
  }

  project(input: string): Repository {
    const project = this.find(input, 'p', this.projects.map(({ id, name }) => ({ kind: 'p', id, name })), 'project');
    this.may('READ_PROJECT', { repositoryId: project }, 'This project is not one of yours.');
    return this.projects.find(({ id }) => id === project)!;
  }

  task(input: string): Task {
    const id = this.find(input, 't', this.tasks.map((task) => ({ kind: 't', id: task.id, name: task.title })), 'task');
    return this.tasks.find((task) => task.id === id)!;
  }

  /** Whether a turn of its agent or its review runs in a task. */
  works(taskId: string, mode?: 'REVIEW'): boolean {
    return this.all.runs.some((run) => run.taskId === taskId && (mode ? run.mode === mode : run.chatId === taskId || run.mode === 'REVIEW') && isTurnUnderWay(run.status));
  }

  leadOf(taskId: string): BotLead | undefined {
    return this.led.find((lead) => lead.taskId === taskId);
  }

  /** A task that the bot leads, with what the app sees of it now. */
  own(input: string, action: Action = 'WRITE_TO_TASK', facts: Partial<RightFacts> = {}): LedTask {
    const task = this.task(input);
    const lead = this.leadOf(task.id);
    this.may(action, { own: lead !== undefined, repositoryId: task.repositoryId, ...facts }, this.notOwn(task));
    return { task, lead: lead!, reading: this.reading(lead!) };
  }

  notOwn(task: Task): string {
    const other = this.allLeads.find(({ taskId }) => taskId === task.id);
    return `${other?.state === 'ENDED' ? 'This task is finished, and nobody leads it now' : 'You don\'t lead this task'}. You can read it and not write to it: ask the person if you should take it over.`;
  }

  /** Reads the files of a task as they are now into its records, for a call that says something of its change. Not while somebody works there: their files are on their way. */
  async freshen(task: Task): Promise<void> {
    const { tasks } = this.host.stores;
    const worktree = this.all.worktrees.find(({ id }) => id === task.currentWorktreeId);
    const lead = this.leadOf(task.id);
    if (worktree?.status !== 'PRESENT' || worktree.ownership !== 'MANAGED' || this.works(task.id) || (lead && personWorks(this.reading(lead).facts, this.now))) return;
    await this.host.work.refreshEvidence({ taskId: task.id });
    this.all = await tasks.snapshot();
  }

  reading(lead: BotLead): LeadReading {
    return readLead(this.all, lead, this.bot, this.permission, this.now)!;
  }

  /** Notes that words of strangers come into this turn, before the bot has them. `task`: only where that one holds some. */
  async strangersSpeak(task?: Task): Promise<void> {
    if (this.turn.strangers || (task && !holdsStrangersWords(task, this.allLeads.find(({ taskId }) => taskId === task.id), this.all))) return;
    this.turn.strangers = true;
    await this.saveSteps();
  }

  /** Whether words of strangers stand before the bot now: a turn of this session read them, or was opened with news of a task that holds some. */
  async heardStrangers(): Promise<boolean> {
    if (this.turn.strangers) return true;
    const { runs, chatMessages, tasks } = this.all;
    const session = new Set([this.turn.run.id, ...runs.filter(({ sessionId, taskId }) => taskId === this.bot.taskId && sessionId === this.turn.run.sessionId).map(({ id }) => id)]);
    const told = new Set(chatMessages.filter(({ runId, wake }) => wake && runId && session.has(runId)).flatMap(({ wake }) => wake!.taskIds));
    if (tasks.some((task) => told.has(task.id) && holdsStrangersWords(task, this.allLeads.find(({ taskId }) => taskId === task.id), this.all))) return true;
    for (const runId of session) if ((await this.host.stores.bots.turnEntry(this.bot.id, runId))?.strangers) return true;
    return false;
  }

  /** The person's hand comes first: while they work in a task, the bot keeps out of it. */
  notWhilePersonWorks({ reading }: LedTask): void {
    if (personWorks(reading.facts, this.now)) throw new Refusal(PERSON_WORKS);
  }

  /** One of its last turns may be why the app ended. No agent goes on there before the person says so. */
  notAfterCrashes({ reading }: LedTask): void {
    if (reading.facts.crashed) throw new Refusal(CRASHED);
  }

  /** Where a file is read: in a task, or as the default branch has it. */
  place(project: Repository, task: Task | undefined): Place {
    if (!task) return { kind: 'BRANCH', repositoryId: project.id, folder: project.path };
    if (task.repositoryId !== project.id) throw new Refusal(`This task is in another project: ${oneLine(this.all.repositories.find(({ id }) => id === task.repositoryId)?.name ?? '', 80)}.`);
    const worktree = this.all.worktrees.find(({ id }) => id === task.currentWorktreeId);
    // One without a folder of its own works in the person's, and what is not committed there is theirs.
    if (worktree?.status !== 'PRESENT' || worktree.ownership !== 'MANAGED') throw new Refusal('This task has no files of its own now. Leave task out to read the main branch.');
    return { kind: 'WORKTREE', folder: worktree.worktreePath };
  }

  /** The id behind a short one or a name. `kind` is the letter of what is meant. */
  find(input: string, kind: ShortKind, names: readonly NamedTarget[], what: string): string {
    const found = findTarget(input, this.refs.filter((ref) => ref.kind === kind), names);
    if ('id' in found && names.some(({ id }) => id === found.id)) return found.id;
    if ('id' in found) throw new Refusal(`${oneLine(input, 40)} is gone, or not yours any more.`);
    const known = names.slice(0, MOST_NAMES).map(({ name }) => `"${oneLine(name, 80)}"`).join(', ');
    throw new Refusal(`No ${what} is "${oneLine(input, 80)}". ${known ? `There ${names.length > 1 ? 'are' : 'is'} ${known}${names.length > MOST_NAMES ? ` and ${names.length - MOST_NAMES} more` : ''}.` : `There is no ${what} yet.`}`);
  }

  async ref(kind: 'task' | 'project', id: string): Promise<string> {
    return `[[${kind}:${await this.names.name(kind === 'task' ? 't' : 'p', id)}]]`;
  }

  // Words

  when(iso: string): string {
    return when(iso, this.time);
  }

  /** Words of the bot that the person reads: in their language, and no longer with the titles in them than the page has room for. */
  forPerson(text: string, field: string, limit: number): string {
    const { language } = this.bot;
    if (language && inOtherScript(text, language)) throw new Refusal(`Write ${field} again in ${languageName(language)}.`);
    const { length } = this.plain(text);
    if (length > limit) throw new Refusal(`${field} has ${length} characters with the titles in it, and at most ${limit} fit: say it shorter.`);
    return text.trim();
  }

  /** The same for one line on a card or a page. Nothing is a link there, so the titles stand in it. */
  lineForPerson(text: string, field: string, limit: number): string {
    return this.plain(this.forPerson(text, field, limit)).replace(/[\s\p{C}]+/gu, ' ').trim();
  }

  private plain(text: string): string {
    return plainReferences(text, { refs: this.refs, find: (ref) => this.titleOf(ref) });
  }

  private titleOf(ref: BotRef): { title: string } | undefined {
    if (ref.kind === 'PULL_REQUEST') return { title: `#${ref.number}` };
    const title = ref.kind === 'TASK' ? this.all.tasks.find(({ id }) => id === ref.id)?.title : this.all.repositories.find(({ id }) => id === ref.id)?.name;
    return title === undefined ? undefined : { title };
  }

  // Steps

  /** Begins the step that the person sees while it runs. The dispatcher settles it by what came of the call. */
  async step(act: BotStepAct, about: BotRef[], more: Partial<Pick<BotStep, 'agent' | 'path' | 'count' | 'note'>> = {}): Promise<void> {
    this.turn.steps.push({ at: this.now, act, state: 'RUNS', about, ...more });
    await this.saveSteps();
  }

  /** Something else came of it than it began as. */
  settle(more: Partial<Pick<BotStep, 'act' | 'agent' | 'note' | 'count'>>): void {
    Object.assign(this.turn.steps.at(-1)!, more);
  }

  /** Puts the card of a task under the words of this turn. One that is there already takes the new claims. */
  async show(task: ShownTask): Promise<void> {
    const others = this.turn.shows.filter(({ taskId }) => taskId !== task.taskId);
    if (others.length >= BOT_LIMITS.cardsOfTurn) throw new Refusal(`${BOT_LIMITS.cardsOfTurn} cards stand under one answer at most. Name the other tasks in your words.`);
    this.turn.shows = [...others, task];
    await this.saveSteps();
  }

  /** How many tasks this turn started. */
  get started(): number {
    return this.turn.steps.filter(({ act, state }) => (act === 'STARTED' || act === 'PLANNED') && state === 'DONE').length;
  }

  /** Notes something in what happened, as work of this turn. */
  async log(entry: Omit<Parameters<BotHost['stores']['bots']['log']>[0], 'botId' | 'at' | 'runId'>): Promise<void> {
    await this.host.stores.bots.log({ botId: this.bot.id, at: this.now, runId: this.turn.run.id, ...entry });
  }

}

/** The place where a led task stands: its last turn, its change and what was pushed of it. It is another one as soon as the task moved on. */
export function standsAt({ facts }: LeadReading): string {
  return [facts.run ? `${facts.run.id}${facts.run.endedAt ? ' ended' : ''}` : '-', facts.change ?? '-', facts.pull?.head ?? '-'].join(' ').slice(0, 200);
}

/** Words from outside in their own lines. They open no block of the app and bring no reference into an answer. */
export function foreign(text: string): string {
  return withoutMarker(text.replace(INVISIBLE_CHARACTERS, '')).replace(/\[{2,}(?=\s*(?:task|project|pull)\s*:)/giu, '[');
}

/**
 * Lines from outside between marks that nobody outside can know, after the word where they come from. They are cut to
 * their room between two lines, and the last line says how to read on.
 */
export function quoted(source: string, lines: readonly string[], { room = ROOM, before = '', next }: { room?: number; before?: string; next?: (shown: number) => string } = {}): string {
  const clean = foreign(lines.join('\n')).split('\n');
  const head = before ? `${before}\n` : '';
  const most = { length: room - head.length - FRAME, bytes: MOST_BYTES - Buffer.byteLength(head) - FRAME };
  const shown: string[] = [];
  let [length, bytes] = [0, 0];
  for (const line of clean) {
    length += line.length + 1;
    bytes += Buffer.byteLength(line) + 1;
    if (length > most.length || bytes > most.bytes) break;
    shown.push(line);
  }
  // One line alone can be longer than all the room.
  if (!shown.length && clean.length) shown.push(`${Buffer.from(clean[0]!.slice(0, most.length)).subarray(0, most.bytes).toString('utf8').replace(/\uFFFD$/u, '')}…`);
  const left = clean.length - shown.length;
  return `${head}From ${source}:\n${quotedData('QUOTED', randomBytes(6).toString('hex'), shown).join('\n')}${left > 0 ? `\n${next?.(shown.length) ?? `${left} more lines do not fit.`}` : ''}`;
}

/** Lines of the app itself, cut to their room. */
export function listed(lines: readonly string[], rest: (left: number) => string, room = ROOM): string {
  const shown: string[] = [];
  let [length, bytes] = [200, 400];
  for (const line of lines) {
    length += line.length + 1;
    bytes += Buffer.byteLength(line) + 1;
    if (length > room || bytes > MOST_BYTES) return [...shown, rest(lines.length - shown.length)].join('\n');
    shown.push(line);
  }
  return shown.join('\n');
}
