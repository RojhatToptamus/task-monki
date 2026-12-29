import type { PreviewStatus } from 'previewhost';
import { AGENT_NAMES, isAgentId } from '../../shared/agent';
import { botHasProject, noteSort, type AgentChoice, type AgentUse, type Bot, type BotLead, type BotLogEntry, type BotNote, type BotPage, type BotWorkRow } from '../../shared/bot';
import { botAnswer, isPersonsWord, isTurnUnderWay, type ChatMessage } from '../../shared/chat';
import type { Repository, RunRecord, Task, TaskSnapshot } from '../../shared/contracts';
import type { BotAgents } from './BotAgents';
import type { BotHost } from './BotHost';
import type { BotPages } from './BotPages';
import type { BotReader } from './BotReader';
import { MOST_PROJECTS, oneLine, previewWords, stageWords, taskLine, when, type SheetFacts, type SheetNote, type SheetTask } from './botPrompts';
import { filesOf } from './leadFacts';
import { madeFrom } from './madeFrom';
import { ShortNames } from './ShortNames';

/** So many messages of the chat are looked at for the last words. Far fewer fit. */
const LAST_MESSAGES = 60;
const OPEN_PHASES: ReadonlySet<Task['workflowPhase']> = new Set(['BACKLOG', 'READY', 'IN_PROGRESS', 'REVIEW', 'IN_REVIEW', 'BLOCKED']);
const ACT_WORDS = { APPROVE: 'approve commands', PREVIEW: 'run previews', PUSH: 'push', MERGE: 'merge' } as const;
const CHOSEN: Record<AgentUse['by'], string> = {
  PERSON: 'as the person chose', WORDS: 'as the person said', RULE: 'by a rule', BACKUP: 'by the backup of a rule', BOT: 'by you', DEFAULT: 'the person\'s default'
};

/** What stays as it is while one sheet or block is made. */
interface Reading {
  bot: Bot;
  page: BotPage;
  tasks: TaskSnapshot;
  names: ShortNames;
  time: { now: string; zone: string };
}

/**
 * Tells a bot what it knows, from the app's records alone. So a new session says the same things as the one before
 * it, whichever agent it is with.
 */
export class BotSheet {
  constructor(private readonly host: Pick<BotHost, 'stores' | 'now'> & { work: Pick<BotHost['work'], 'listApplicationPreviews'> }, private readonly pages: BotPages, private readonly agents: Pick<BotAgents, 'sheetLines'>, private readonly files: Pick<BotReader, 'hasPreview'>) {}

  /** Whether the pages of a project can be looked at, from its files and from what the person approved. */
  async preview({ id, path, approvedPreviews = [] }: Pick<Repository, 'id' | 'path' | 'approvedPreviews'>): Promise<string> {
    return previewWords(await this.files.hasPreview({ kind: 'BRANCH', repositoryId: id, folder: path }).catch(() => undefined), approvedPreviews.length > 0);
  }

  /** `message`: the one that comes after the sheet, which does not stand in it. */
  async read(bot: Bot, message: Pick<ChatMessage, 'id' | 'text' | 'references'>, language: string): Promise<SheetFacts> {
    const reading = await this.reading(bot);
    const { page, tasks, names, time } = reading;
    const projects = tasks.repositories.filter((repository) => isProject(repository) && botHasProject(bot, repository.id));
    const [notes, leads, said] = [await this.host.stores.bots.list('notes', { state: 'ACTIVE' }), await this.leads(bot), await this.said(reading, message.id)];
    const personAt = said.filter(({ who }) => who === 'PERSON').at(-1)?.at;
    return {
      ...time, language, ...(personAt ? { personAt } : {}), said,
      wants: await this.notes(notes.filter(({ scope }) => scope === 'PERSON'), reading, projects),
      projects: await this.projects(reading, projects, notes, leads, message),
      agents: await this.agents.sheetLines(),
      rules: page.rules.map(({ kind, repositoryIds, use }) =>
        `${kind}${repositoryIds ? ` in ${projects.filter(({ id }) => repositoryIds.includes(id)).map(({ name }) => name).join(', ')}` : ''}: ${agentWords(use)}.`),
      work: await this.work(reading, projects, leads),
      open: await this.open(reading, projects),
      since: personAt ? (await this.host.stores.bots.logPage(bot.id)).filter((row) => row.kind !== 'TURN' && row.at > personAt).map((row) => rowLine(row, time)) : []
    };
  }

  /** Every open task of its projects in a line, as the sheet has them, or those that are over, the newest first. */
  async tasks(bot: Bot, { done, repositoryId }: { done: boolean; repositoryId?: string }): Promise<string[]> {
    const reading = await this.reading(bot);
    const { tasks, names, time } = reading;
    const projects = tasks.repositories.filter((repository) => isProject(repository) && botHasProject(bot, repository.id) && (!repositoryId || repository.id === repositoryId));
    if (!done) return (await this.work(reading, projects, await this.leads(bot))).filter(({ project }) => project).map(taskLine);
    const over = tasks.tasks.filter((task) => task.kind === 'NORMAL' && !task.botCheckout && !isOpenTask(task) && projects.some(({ id }) => id === task.repositoryId))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    return Promise.all(over.map(async (task) => `[[task:${await names.name('t', task.id)}]] "${oneLine(task.title, 100)}", ${oneLine(projects.find(({ id }) => id === task.repositoryId)!.name, 80)}. ${
      task.projection.githubPullRequest === 'MERGED' ? 'Merged' : { DONE: 'Done', CANCELED: 'Canceled', ARCHIVED: 'Archived' }[task.workflowPhase as string] ?? 'Over'} ${when(task.updatedAt, time)}.`));
  }

  /** What happened since then that no turn of the bot did itself. */
  async changes(bot: Bot, since: string): Promise<string[]> {
    const reading = await this.reading(bot);
    const { tasks, names, time } = reading;
    const lines: string[] = [];
    for (const lead of await this.leads(bot)) {
      const task = tasks.tasks.find(({ id }) => id === lead.taskId);
      if (!task) continue;
      const ref = await names.name('t', lead.taskId);
      if (lead.state === 'HANDED_BACK') {
        if (lead.updatedAt > since) lines.push(`The person took over [[task:${ref}]] "${oneLine(task.title, 100)}". It is theirs now.`);
        continue;
      }
      for (const run of tasks.runs) {
        if (run.chatId !== lead.taskId || !run.endedAt || run.endedAt <= since || isTurnUnderWay(run.status)) continue;
        const files = filesOf(run);
        lines.push(`[[task:${ref}]] "${oneLine(task.title, 100)}": the turn of ${agentName(run.runtimeId)} ended${files === undefined ? '' : `, ${counted(files, 'file')} changed`}.`);
      }
      for (const message of tasks.chatMessages) {
        if (message.chatId === lead.taskId && !message.setAside && isPersonsWord(message) && message.createdAt > since) {
          lines.push(`The person wrote in ${ref} at ${when(message.createdAt, time)}: "${oneLine(message.text, 600)}"`);
        }
      }
    }
    for (const { id, words, answers, answer, state } of await this.host.stores.bots.list('questions', { bot_id: bot.id })) {
      // An answer that the bot itself has to act on comes as the person's message.
      if (state !== 'ANSWERED' || !answer || answer.at <= since || tasks.chatMessages.some((message) => message.chatId === bot.taskId && message.id === (answer.messageId ?? madeFrom(id, 'answer')))) continue;
      lines.push(`The person answered ${await names.name('q', id)} "${oneLine(words, 200)}": "${oneLine(answer.words ?? answers[answer.index!] ?? '', 200)}". The app did what you had planned for it.`);
    }
    for (const note of await this.host.stores.bots.list('notes')) {
      const at = note.forgotten && !note.forgotten.quote ? note.forgotten.at : undefined;
      if (at && at > since) lines.push(`The person took back the note "${oneLine(note.text, 240)}".`);
      if (note.state === 'ACTIVE' && note.source.kind === 'WRITTEN' && note.updatedAt > since) lines.push(`The person noted ${await names.name('n', note.id)}: "${oneLine(note.text, 240)}".`);
    }
    // The newest page holds more than ever fits, and what the bot did in a turn of its own is no news.
    const rows = (await this.host.stores.bots.logPage(bot.id)).filter((row) => row.kind !== 'TURN' && row.runId === undefined && row.at > since);
    return [...lines, ...rows.reverse().map((row) => rowLine(row, time))];
  }

  private async reading(bot: Bot): Promise<Reading> {
    const { stores, now } = this.host;
    const [page, tasks, names] = await Promise.all([this.pages.getBot({ botId: bot.id }), stores.tasks.snapshot(), ShortNames.of(stores.bots, bot.id)]);
    if (!page) throw new Error('This bot is gone.');
    return { bot, page, tasks, names, time: { now: now().toISOString(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone } };
  }

  private leads(bot: Bot): Promise<BotLead[]> {
    return this.host.stores.bots.list('leads', { bot_id: bot.id });
  }

  private async notes(notes: readonly BotNote[], { names, time }: Reading, projects: readonly Repository[]): Promise<SheetNote[]> {
    const refs = await names.names('n', notes.map(({ id }) => id));
    return notes.map((note, index) => ({
      ref: refs[index]!, text: note.text, ...(noteSort(note) === 'NOTICED' ? { at: when(note.source.at, time) } : {}),
      ...(note.exceptIn?.length ? { notIn: projects.filter(({ id }) => note.exceptIn!.includes(id)).map(({ name }) => name) } : {})
    }));
  }

  /** Those with work first. Notes stand only for a project that the message names or that the bot works in. */
  private async projects(reading: Reading, projects: readonly Repository[], notes: readonly BotNote[], leads: readonly BotLead[], message: Pick<ChatMessage, 'text'>): Promise<SheetFacts['projects']> {
    const { tasks, names } = reading;
    const lines = [];
    for (const repository of projects) {
      const { id, name, branch } = repository;
      const open = tasks.tasks.filter((task) => task.repositoryId === id && isOpenTask(task));
      const pulls = open.filter((task) => ['OPEN_READY', 'OPEN_DRAFT'].includes(task.projection.githubPullRequest)).length;
      const own = notes.filter(({ repositoryId }) => repositoryId === id);
      const worksHere = open.some((task) => leads.some((lead) => lead.taskId === task.id && lead.state === 'LEADS'));
      const shown = worksHere || message.text.toLowerCase().includes(name.toLowerCase());
      const sorted = async (sort: ReturnType<typeof noteSort>) => (shown ? this.notes(own.filter((note) => noteSort(note) === sort), reading, projects) : []);
      lines.push({
        shown, open: open.length, repository, ref: await names.name('p', id), name: oneLine(name, 80), wants: await sorted('WANTS'), noticed: await sorted('NOTICED'), others: shown ? 0 : own.length,
        line: `${branch ? `Branch ${oneLine(branch, 80)}. ` : ''}${counted(open.length, 'open task')}, ${counted(pulls, 'pull request')}.`, ownNotes: counted(own.length, 'note')
      });
    }
    lines.sort((left, right) => Number(right.shown) - Number(left.shown) || right.open - left.open);
    // Git is asked only for those that the sheet has room for.
    return Promise.all(lines.map(async ({ shown: _shown, open: _open, ownNotes, repository, line, ...project }, index) => ({
      ...project, line: `${line} ${index < MOST_PROJECTS ? `${await this.preview(repository)} ` : ''}${ownNotes}.`
    })));
  }

  private async work({ page, tasks, names, time }: Reading, projects: readonly Repository[], leads: readonly BotLead[]): Promise<SheetTask[]> {
    const rows = [...page.work.needs, ...page.work.now, ...page.work.next];
    const decided = (await this.host.stores.bots.logPage(page.bot.id)).filter(({ kind }) => kind === 'DECIDED');
    const projectName = (repositoryId: string) => oneLine(projects.find(({ id }) => id === repositoryId)?.name ?? '', 80);
    const previews = await this.host.work.listApplicationPreviews().catch(() => []);
    const work: SheetTask[] = [];
    for (const row of rows) {
      const lead = leads.find(({ taskId }) => taskId === row.taskId);
      if (!lead) continue;
      const after = row.after && await names.name('t', row.after.taskId);
      work.push({
        ref: await names.name('t', row.taskId), title: row.title, project: projectName(row.repositoryId), own: true, brief: lead.brief,
        line: [`${agentWords(row.use)}, ${CHOSEN[row.use.by]}.`, ledLine(row, lead, tasks, after, time), previewLine(previews.find(({ taskId, isCurrentWorktree }) => isCurrentWorktree && taskId === row.taskId)?.status, time)].filter(Boolean).join(' '),
        decided: decided.filter(({ taskId }) => taskId === row.taskId).slice(0, 2).map(({ words, changed }) => (changed ? `${changed.to} (the person's word, in place of: ${words})` : words))
      });
    }
    const others = tasks.tasks.filter((task) => isOpenTask(task) && projects.some(({ id }) => id === task.repositoryId) && !rows.some(({ taskId }) => taskId === task.id));
    for (const task of others.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))) {
      const run = tasks.runs.find(({ id }) => id === task.currentRunId);
      const { model, reasoningEffort } = run?.requestedSettings ?? task.agentSettings ?? {};
      work.push({
        ref: await names.name('t', task.id), title: task.title, project: projectName(task.repositoryId), own: false, decided: [], brief: '',
        line: `${agentWords({ agent: task.runtimeId, ...(model ? { model } : {}), ...(reasoningEffort ? { effort: reasoningEffort } : {}) })}. ${personsLine(task, run, time)}`
      });
    }
    return work;
  }

  private async open({ bot, page, names, time }: Reading, projects: readonly Repository[]): Promise<string[]> {
    const lines: string[] = [];
    const project = (id: string) => projects.find((candidate) => candidate.id === id)?.name ?? '';
    for (const question of page.questions) {
      const waits = await names.names('t', question.waits);
      lines.push(`Question ${await names.name('q', question.id)}: "${oneLine(question.words, 200)}" since ${when(question.createdAt, time)}.${waits.length ? ` ${waits.join(', ')} ${waits.length > 1 ? 'wait' : 'waits'} for it.` : ''}`);
    }
    for (const promise of page.promises) lines.push(`Promise ${await names.name('r', promise.id)}: "${oneLine(promise.words, 200)}", ${when(promise.dueAt, time)}.`);
    for (const goal of page.goals) {
      if (goal.state !== 'ACTIVE') continue;
      lines.push(`Goal ${await names.name('g', goal.id)}: "${oneLine(goal.title, 100)}", ${project(goal.repositoryId)}.${goal.last ? ` Last look ${when(goal.last.at, time)}: ${oneLine(goal.last.line, 160)}` : ''}`);
    }
    const { permission } = page;
    if (permission?.state === 'GIVEN' && permission.endsAt) {
      lines.push(`Permission until ${when(permission.endsAt, time)}: ${permission.acts.map((act) => ACT_WORDS[act]).join(', ')}. ${permission.repositoryIds.map(project).filter(Boolean).join(', ')}.`);
    } else lines.push('No permission is given.');
    if (bot.always.length) lines.push(`Always: ${bot.always.map((act) => ACT_WORDS[act]).join(', ')}.`);
    return lines;
  }

  /** What both sides said, the oldest first: the person's words, and every answer that they saw. */
  private async said({ bot, tasks, names }: Reading, beforeId: string): Promise<SheetFacts['said']> {
    const { stores } = this.host;
    const messages = tasks.chatMessages.filter((message) => message.chatId === bot.taskId && !message.setAside && isPersonsWord(message) &&
      message.id !== beforeId && ['READ', 'HANDED_OVER', 'NOT_KNOWN'].includes(message.state)).sort((left, right) => left.order - right.order).slice(-LAST_MESSAGES);
    const said: SheetFacts['said'] = [];
    for (const message of messages) {
      const files = tasks.attachments.filter(({ id }) => message.attachmentIds?.includes(id));
      const sent: string[] = [];
      for (const file of files) sent.push(`${await names.name('f', file.id)} "${oneLine(file.displayName, 120)}"`);
      said.push({ who: 'PERSON', at: message.createdAt, text: [message.text, sent.length ? `(With ${sent.join(', ')})` : ''].filter(Boolean).join('\n') });
    }
    const answered = new Set(messages.map(({ runId }) => runId));
    for (const run of tasks.runs) {
      if (run.chatId !== bot.taskId || !answered.has(run.id) || !run.endedAt) continue;
      const text = botAnswer(run, tasks.runs, tasks.chatMessages);
      if (text) said.push({ who: 'BOT', at: run.endedAt, text });
    }
    // What it told by itself, and answers whose turns were folded.
    const told = (await stores.bots.list('said', { bot_id: bot.id })).slice(-LAST_MESSAGES);
    said.push(...told.map(({ at, text }) => ({ who: 'BOT' as const, at, text })));
    return said.sort((left, right) => left.at.localeCompare(right.at)).slice(-LAST_MESSAGES);
  }
}

/** Of a preview only what holds now: that it runs, or that its last start failed. */
function previewLine(status: PreviewStatus | undefined, time: Reading['time']): string {
  const last = status?.candidate ?? status?.latest;
  if (last?.state === 'failed') return `Its preview failed at ${when(last.startedAt, time)}.`;
  return status?.active?.state === 'ready' ? `Its preview runs since ${when(status.active.readyAt ?? status.active.startedAt, time)}.` : '';
}

export function isProject({ kind, noProject, status }: Repository): boolean {
  return kind !== 'DESIGN_MANAGED' && !noProject && status === 'AVAILABLE';
}

/** Work that is not over. The bots' own checkout of a project is no work of anybody. */
export function isOpenTask({ kind, workflowPhase, botCheckout }: Task): boolean {
  return kind === 'NORMAL' && !botCheckout && OPEN_PHASES.has(workflowPhase);
}

export const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? '' : 's'}`;
export const agentName = (runtimeId: string) => (isAgentId(runtimeId) ? AGENT_NAMES[runtimeId] : runtimeId);
export const agentWords = ({ agent, model, effort }: AgentChoice) => [agentName(agent), model, effort].filter(Boolean).join(' ');
const rowLine = ({ at, words, note }: BotLogEntry, time: Reading['time']) => `${when(at, time)} ${oneLine(words, 200)}${note ? `: ${oneLine(note, 200)}` : ''}`;

/** Where a led task stands, and what the bot did in it without a word in the chat. */
function ledLine(row: BotWorkRow, lead: BotLead, tasks: TaskSnapshot, after: string | undefined, time: Reading['time']): string {
  const wrote = tasks.chatMessages.filter((message) => message.chatId === row.taskId && message.fromBot?.botId === lead.botId && message.id !== lead.startMessageId)
    .reduce<ChatMessage | undefined>((last, message) => (!last || message.order > last.order ? message : last), undefined);
  const words = wrote && `${when(wrote.createdAt, time)}: "${oneLine(wrote.text, 160)}"`;
  const from = lead.before.at(-1);
  return [
    from ? `Took over from ${agentWords(from)} at ${when(lead.use.since, time)}.` : undefined,
    words && row.stage === 'WORKS' ? `Works on what you wrote at ${words}` : stageWords(row.stage, { ...(row.since ? { since: when(row.since, time) } : {}), ...(row.until ? { until: when(row.until, time) } : {}), ...(after ? { after } : {}), ...(row.collides ? { collides: row.collides } : {}) }),
    words && row.stage !== 'WORKS' ? `You wrote at ${words}` : undefined
  ].filter(Boolean).join(' ');
}

function personsLine(task: Task, run: RunRecord | undefined, time: Reading['time']): string {
  if (run && isTurnUnderWay(run.status)) return `Works since ${when(run.startedAt, time)}.`;
  if (!run) return 'Not started.';
  const since = run.endedAt ? ` since ${when(run.endedAt, time)}` : '';
  return task.workflowPhase === 'REVIEW' || task.workflowPhase === 'IN_REVIEW' ? `Ready for review${since}.` : `Rests${since}.`;
}
