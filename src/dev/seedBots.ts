import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { changeId } from '../core/git/changeId';
import { git } from '../core/git/gitCli';
import { buildDiffEvidence, inspectGitSnapshot } from '../core/git/GitSnapshotService';
import { ensureMainBot } from '../core/bot/addBot';
import { madeFrom } from '../core/bot/madeFrom';
import { keepNoProjectFolder } from '../core/repository/ProjectFolder';
import { validateRepositoryPath } from '../core/repository/RepositoryPreflight';
import type { ApplicationPersistence } from '../core/storage/sqlite/ApplicationPersistence';
import { LOOK_PICTURES, type AgentUse, type Bot, type BotGoal, type BotLead, type BotLogEntry, type BotNote, type BotPermission, type BotQuestion, type BotRule, type BotStep, type ShownTask } from '../shared/bot';
import type { ChatMessage } from '../shared/chat';
import type { AgentCommandApprovalRequest } from '../shared/agent';
import { comingTime } from '../shared/comingTime';
import type { RunRecord } from '../shared/contracts';
import { KEEP_ANSWERS, stepAnswers } from '../shared/botSteps';
import { shortName } from '../shared/botReferences';
import { withLimitEnd } from '../shared/turnFailure';
import { DETERMINISTIC_DEV_SEED_ENV_VAR } from './devSeedEnvironment';
import {
  appendRunEvent, commitWorktreeFile, completeRun, createInteraction, createRun, createWorktreeState, endSeededServer, formatEnvFile, initSeedRepository, openSeedContext,
  recordBranchPublication, recordPr, recordReadyOutcome, requireRun, requireTask, seedCommandExecution,
  type RecordPrOptions, type SeedContext, type SeededTaskState, type SeedPaths
} from './seedData';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** A time so long before now, or after it with a minus. */
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const GPT = { agent: 'codex', model: 'gpt-6.3', effort: 'high' };
const OPUS = { agent: 'claude-agent-acp', model: 'opus-5.6', effort: 'high' };
const SONNET = { agent: 'claude-agent-acp', model: 'sonnet-5.6' };
const GROK = { agent: 'grok-acp', model: 'grok-5', effort: 'low' };
const use = (choice: typeof GPT | typeof SONNET, why = 'Your rule for logic', by: AgentUse['by'] = 'RULE'): AgentUse => ({ ...choice, access: 'ASK', by, why, since: ago(HOUR) });

/** How far the work of a led task is. */
type Progress =
  | 'PLANNED' | 'WORKS' | 'ASKS' | 'NEEDS_APPROVAL' | 'REVIEWS' | 'READY' | 'CHECKS_RUN' | 'CHECKS_FAILED' | 'CAN_MERGE' | 'MERGED'
  | 'LIMIT' | 'OUT' | 'FAILED' | 'STOPPED';

/** One profile whose main bot works, and what the seeds put into it. */
class Scene {
  bot!: Bot;
  private talk?: SeededTaskState;
  private tasks = 0;
  /** One time for all that waits for a limit. */
  readonly limitEnds = ago(-2 * HOUR);

  constructor(readonly ctx: SeedContext, readonly stores: ApplicationPersistence, private readonly slug: string) {}

  async begin(change: Partial<Bot> = {}): Promise<void> {
    const noProject = path.join(this.ctx.profileRoot, 'no-project');
    await ensureMainBot(this.stores, async () => {
      await keepNoProjectFolder(noProject);
      return this.ctx.store.addRepository(await validateRepositoryPath(noProject), { noProject: true });
    });
    this.bot = { ...(await this.stores.bots.bots())[0]!, state: 'ON', ...change };
    await this.stores.bots.save('bots', this.bot);
  }

  /** What the person does beside the bot: chats of their own, of today and of yesterday. */
  async ownChats(): Promise<void> {
    const { ctx } = this;
    const working = await createWorktreeState(ctx, { slug: `${this.slug}-own`, group: 'agent', title: 'Pricing page wording', description: 'Say the price of a year.', tags: [] }, 'none');
    await ctx.store.renameTask(working.task.id, working.task.title.replace(/^\[.*\] /u, ''));
    const run = await createRun(ctx, working, 'IMPLEMENTATION', 'Say the price of a year.', { chatId: working.task.id });
    await this.say(working.task.id, { id: randomUUID(), text: 'Say the price of a year.', runId: run.id, sessionId: run.sessionId });
    for (const [title, days] of [['Why is the cart total off by a cent?', 0], ['Shipping costs table', 1], ['Ideas for gift cards', 1], ['Upgrade to React 20', 1]] as const) {
      const { id } = await ctx.store.createTask({ title, prompt: title, repositoryId: ctx.repositoryId, talk: true, agentSettings: { runtimeId: 'codex' } });
      // Its turn is long gone, as in an old chat.
      await this.say(id, { id: randomUUID(), text: title, runId: randomUUID() }, ago(days * DAY + 60_000));
    }
  }

  /** The name by which the bot's words mean a task or a project: the app puts the title in its place. */
  async ref(kind: 'task' | 'project', id: string): Promise<string> {
    return `[[${kind}:${shortName(await this.stores.bots.shortId(this.bot.id, kind === 'task' ? 't' : 'p', id, this.bot.createdAt))}]]`;
  }

  /** A task of the person: ready, with no lead. */
  async task(title: string): Promise<string> {
    return (await this.ctx.store.createTask({ title, prompt: title, repositoryId: this.ctx.repositoryId, agentSettings: { runtimeId: 'codex' } })).id;
  }

  /** A task that the bot leads, as far as its work is. `file`: what its agent changed, and `files` with their text. `sees`: the page that the bot saw whole. */
  async lead(title: string, progress: Progress, more: Partial<BotLead> & { file?: string; files?: Record<string, string>; sees?: string } = {}): Promise<string> {
    const { file = 'src/export.ts', files = { [file]: 'export const total = 1;\n' }, sees, ...change } = more;
    const definition = { slug: `${this.slug}-${++this.tasks}`, group: 'agent' as const, title, description: `${title}.`, tags: [] };
    const state = progress === 'PLANNED' ? undefined : await createWorktreeState(this.ctx, definition, 'none');
    const taskId = state?.task.id ?? await this.task(title);
    await this.ctx.store.renameTask(taskId, title);
    const lead: BotLead = {
      taskId, botId: this.bot.id, state: progress === 'MERGED' ? 'ENDED' : 'LEADS', brief: `${title}. Keep the change small.`, noteIds: [], kind: 'Logic', use: use(GPT), before: [],
      startMessageId: randomUUID(), told: 0, repairs: 0, looks: [], createdAt: ago(HOUR), updatedAt: ago(0), ...change
    };
    if (sees) {
      const pictures = await Promise.all(LOOK_PICTURES.map(async (of) => ({ id: randomUUID(), bytes: await fs.readFile(path.resolve('src/dev/seedPage', `${of.toLowerCase().replace('_', '-')}.png`)) })));
      await this.ctx.store.replacePagePictures(taskId, pictures, []);
      lead.looks = [{ path: sees, change: 'as it is', at: ago(0), status: 200, pictures: pictures.map(({ id }) => id) }];
    }
    if (state && progress !== 'PLANNED') await this.work(state, lead, progress, files);
    await this.stores.bots.save('leads', lead);
    return taskId;
  }

  /** What an agent answered in a chat of its own. */
  async answer(question: string, answer: string, by: AgentUse): Promise<string> {
    const { ctx } = this;
    const task = await ctx.store.createTask({ title: question, prompt: question, repositoryId: ctx.repositoryId, talk: true, agentSettings: { runtimeId: 'codex' } });
    const state = { task, ...await ctx.store.createIterationAndWorktree({ task, worktreePath: ctx.repositoryPath, branchName: 'main', baseSha: ctx.baseSha, ownership: 'EXTERNAL' }) };
    const startMessageId = randomUUID();
    const run = await createRun(ctx, state, 'ANALYSIS', question, { chatId: task.id });
    await this.say(task.id, { id: startMessageId, text: question, runId: run.id, sessionId: run.sessionId, fromBot: { botId: this.bot.id, name: this.bot.name, noteIds: [] } });
    await completeRun(ctx, run, answer);
    await this.stores.bots.save('leads', {
      taskId: task.id, botId: this.bot.id, state: 'ENDED', brief: question, noteIds: [], kind: 'Research', use: { ...by, access: 'READ' }, before: [], startMessageId, told: 0, repairs: 0, looks: [], createdAt: ago(HOUR), updatedAt: ago(0)
    });
    return task.id;
  }

  private async work(state: SeededTaskState, lead: BotLead, progress: Exclude<Progress, 'PLANNED'>, files: Record<string, string>): Promise<void> {
    const { ctx } = this;
    const file = Object.keys(files)[0]!;
    const run = await createRun(ctx, state, 'IMPLEMENTATION', lead.brief, { chatId: state.task.id });
    await this.say(state.task.id, { id: lead.startMessageId, text: lead.brief, runId: run.id, sessionId: run.sessionId, fromBot: { botId: this.bot.id, name: this.bot.name, noteIds: lead.noteIds } });
    if (progress === 'ASKS' || progress === 'NEEDS_APPROVAL') return void await createInteraction(ctx, run, progress === 'ASKS' ? 'USER_INPUT' : 'COMMAND_APPROVAL');
    if (progress === 'WORKS') {
      const reads = lead.kind === 'Interface';
      const command = reads ? `cat ${file}` : 'npm test';
      return seedCommandExecution(ctx, run, { suffix: 'now', status: 'IN_PROGRESS', command, commandActions: [reads ? { type: 'read', command, name: path.basename(file), path: file } : { type: 'unknown', command }] });
    }
    if (progress === 'STOPPED') return appendRunEvent(ctx, run, 'AGENT_RUN_INTERRUPTED', { terminalReason: 'Stopped by you.' });
    if (progress === 'LIMIT' || progress === 'OUT' || progress === 'FAILED') {
      const until = this.limitEnds;
      const error = { LIMIT: withLimitEnd('You reached your usage limit.', until), OUT: 'Not signed in. Please log in.', FAILED: 'The agent process exited unexpectedly.' }[progress];
      await appendRunEvent(ctx, run, 'AGENT_RUN_FAILED', { error });
      if (progress === 'FAILED') return;
      const pause = progress === 'LIMIT' ? { cause: 'LIMIT' as const, until } : { cause: 'SIGNED_OUT' as const };
      return this.stores.tasks.updateChat(state.task.id, state.task.id, ({ chat }) => { chat.pause = { ...pause, runtimeId: lead.use.agent, at: ago(0) }; });
    }

    for (const [name, text] of Object.entries(files)) await commitWorktreeFile(state.worktree, name, text);
    const treeSha = (await git(state.worktree.worktreePath, ['rev-parse', 'HEAD^{tree}'])).trim();
    // As the running app names it, or that would take it for another change than the one that was read.
    const change = (await changeId({ cwd: state.worktree.worktreePath, base: state.worktree.baseSha, tree: treeSha, scratch: ctx.profileRoot }))!;
    const [seen, diff] = [{ ...await inspectGitSnapshot(state.worktree), treeSha, changeId: change }, await buildDiffEvidence(state.worktree)];
    const snapshot = await ctx.store.recordGitSnapshot(seen, diff);
    const done = { ...state, gitSnapshot: snapshot };
    await completeRun(ctx, run, `${lead.brief.split('.')[0]} is done.`, snapshot.id);
    await ctx.taskRuntime.updateRun(run.id, { changes: { before: ctx.baseSha, files: 1, additions: 1, deletions: 0, at: ago(0) } }, `seed-changes:${run.id}`);
    await recordReadyOutcome(ctx, run, snapshot.id);
    const review = await createRun(ctx, done, 'REVIEW', 'Review the change.', { role: 'REVIEW', continuedFromRunId: run.id, beforeGitSnapshotId: snapshot.id });
    if (progress === 'REVIEWS') return;
    await completeRun(ctx, review, 'Nothing is open.', snapshot.id, { agentReviewResult: { schemaVersion: 'agent-review/v1', verdict: 'PASSED', summary: 'Nothing is open.', findings: [] } });
    // The bot read the change as it is.
    lead.deliver ??= { through: 'MERGE', change, at: ago(0) };
    lead.looks = lead.looks.map((look) => ({ ...look, change }));
    if (progress === 'READY') return;

    const headSha = snapshot.headSha!;
    await recordBranchPublication(ctx, done, 'PUSHED', undefined, headSha);
    await ctx.store.recordGitSnapshot({ ...seen, upstreamSha: headSha, status: 'PUSHED', aheadCount: 0, behindCount: 0 }, diff);
    await recordPr(ctx, { ...done, task: await requireTask(ctx, state.task.id) }, PULLS[progress](headSha));
  }

  /** A message in a chat that its agent read. */
  private say(chatId: string, message: Partial<ChatMessage> & { id: string; text: string }, at = ago(0)): Promise<void> {
    return this.stores.tasks.updateChat(chatId, chatId, ({ messages }) => {
      const order = Math.max(0, ...messages.map((known) => known.order)) + 1;
      messages.push({ chatId, taskId: chatId, order, delivery: 'NEXT_STEP', state: 'READ', createdAt: at, updatedAt: at, ...message });
    });
  }

  /** What the person wrote to the bot long ago, in a turn that is gone. */
  sayInTalk(text: string, runId: string, at: string): Promise<void> {
    return this.say(this.bot.taskId, { id: randomUUID(), text, runId }, at);
  }

  /** A turn that the app began by itself. */
  async wake(told: string, line: string, steps: BotStep[], taskIds: string[] = []): Promise<RunRecord> {
    const run = await this.turn('What the app saw.', 'Told.', line, steps, { wake: { notices: [], taskIds } });
    const { order } = (await this.ctx.store.listChatMessages(this.bot.taskId)).find(({ runId }) => runId === run.id)!;
    // Its answer reaches nobody: the person reads what it told.
    await this.stores.bots.save('said', { id: randomUUID(), botId: this.bot.id, afterOrder: order, at: ago(0), text: told, runId: run.id });
    return run;
  }

  /** What the person wrote to the bot, and its turn. Without an answer the turn still runs. */
  async turn(words: string, answer: string | undefined, line: string, steps: BotStep[] = [], more: Partial<ChatMessage> = {}, shows?: ShownTask[]): Promise<RunRecord> {
    const { ctx, bot } = this;
    this.talk ??= await this.talkFolder();
    const run = await createRun(ctx, this.talk, 'BOT', words, { chatId: bot.taskId });
    await this.say(bot.taskId, { id: randomUUID(), text: words, runId: run.id, sessionId: run.sessionId, ...more });
    if (answer !== undefined) await completeRun(ctx, run, answer);
    // A turn without a step has no line.
    if (line) await this.log({ kind: 'TURN', words: line, runId: run.id, steps, ...(shows ? { shows } : {}) });
    return requireRun(ctx, run.id);
  }

  /** A chat without a task reads the folder of its project, and has no branch of its own. */
  private async talkFolder(): Promise<SeededTaskState> {
    const task = await requireTask(this.ctx, this.bot.taskId);
    const folder = path.join(this.ctx.profileRoot, 'no-project');
    return { task, ...await this.ctx.store.createIterationAndWorktree({ task, worktreePath: await fs.realpath(folder), branchName: 'main', baseSha: this.ctx.baseSha, ownership: 'EXTERNAL' }) };
  }

  log(entry: Omit<BotLogEntry, 'seq' | 'botId' | 'at'> & { at?: string }): Promise<void> {
    return this.stores.bots.log({ botId: this.bot.id, at: ago(0), ...entry });
  }

  async ask(question: Partial<BotQuestion> & Pick<BotQuestion, 'words' | 'answers'>): Promise<void> {
    await this.stores.bots.save('questions', { id: randomUUID(), botId: this.bot.id, waits: [], kind: 'QUESTION', state: 'OPEN', createdAt: ago(HOUR), updatedAt: ago(HOUR), ...question });
  }

  /** The app's own question about an agent that is out, under the id that the app gives it: a running app does not ask again. */
  async askWho(taskId: string, question: Pick<BotQuestion, 'words' | 'answers' | 'then'>): Promise<void> {
    const { currentRunId } = await requireTask(this.ctx, taskId);
    await this.ask({ id: madeFrom(taskId, 'who', currentRunId!), taskId, waits: [taskId], ...question });
  }

  async permit(change: Partial<BotPermission>): Promise<void> {
    await this.stores.bots.save('permissions', {
      id: randomUUID(), botId: this.bot.id, acts: ['APPROVE', 'PREVIEW', 'PUSH', 'MERGE'], repositoryIds: [this.ctx.repositoryId], askedAt: ago(9 * HOUR), givenAt: ago(9 * HOUR), endsAt: ago(-3 * HOUR),
      state: 'GIVEN', ...change
    });
  }

  async note({ text, ...change }: Partial<BotNote> & Pick<BotNote, 'text' | 'source'>): Promise<string> {
    const id = randomUUID();
    await this.stores.bots.save('notes', { id, scope: change.repositoryId ? 'PROJECT' : 'PERSON', text, state: 'ACTIVE', givenTo: 0, createdAt: change.source.at, updatedAt: change.source.at, ...change });
    return id;
  }

  /** The project has a remote on a Git host, so a change of it can be pushed and merged. */
  async onGitHost(): Promise<void> {
    const { store, repositoryId } = this.ctx;
    const { path: folder } = (await store.snapshot()).repositories.find(({ id }) => id === repositoryId)!;
    const url = 'https://github.com/example/storefront.git';
    await store.recordRepositoryPreflight(repositoryId, { ...await validateRepositoryPath(folder), remotes: [{ name: 'origin', url, direction: 'fetch' }, { name: 'origin', url, direction: 'push' }] });
  }

  async goal(change: Partial<BotGoal> & Pick<BotGoal, 'title' | 'good'>): Promise<string> {
    const id = randomUUID();
    await this.stores.bots.save('goals', {
      id, botId: this.bot.id, repositoryId: this.ctx.repositoryId, looks: 'CHANGES', then: 'PROPOSE', ends: false, values: [], source: { kind: 'WRITTEN', at: ago(20 * DAY) }, state: 'ACTIVE',
      refused: 0, results: [], createdAt: ago(20 * DAY), updatedAt: ago(DAY), ...change
    });
    return id;
  }
}

/** The pull request of a task that came so far. */
const PULLS: Record<'CHECKS_RUN' | 'CHECKS_FAILED' | 'CAN_MERGE' | 'MERGED', (headSha: string) => RecordPrOptions> = {
  CHECKS_RUN: (headSha) => ({ pullRequestStatus: 'OPEN_READY', headSha, ciStatus: 'PENDING', passingCount: 1, pendingCount: 2 }),
  CHECKS_FAILED: (headSha) => ({ pullRequestStatus: 'OPEN_READY', headSha, ciStatus: 'FAILING', passingCount: 2, failingCount: 1, checkDetails: [{ name: 'test', status: 'failed', workflow: 'CI', link: 'https://github.com/example/storefront/actions/runs/41' }] }),
  CAN_MERGE: (headSha) => ({ pullRequestStatus: 'OPEN_READY', headSha, ciStatus: 'PASSING', passingCount: 6, mergeStatus: 'MERGEABLE' }),
  MERGED: (headSha) => ({ pullRequestStatus: 'MERGED', state: 'MERGED', headSha, ciStatus: 'PASSING', passingCount: 6, mergeStatus: 'MERGED', mergedAt: ago(0) })
};

/** The next time that the clock shows this hour. */
function nextMorning(hour: number): string {
  const at = new Date();
  at.setHours(hour, 0, 0, 0);
  if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);
  return at.toISOString();
}

const step = (act: BotStep['act'], about: BotStep['about'], more: Partial<BotStep> = {}): BotStep => ({ at: ago(0), act, state: 'DONE', about, ...more });

/** What the person can meet in the chat and the list of a bot, one profile for each. */
export const BOT_SEEDS: Record<string, { shows: string; seed(scene: Scene): Promise<unknown> }> = {
  'bot-new': {
    shows: 'The first start: the bot waits for Get started.',
    async seed(scene) {
      await scene.begin({ state: 'NEW' });
      await scene.ownChats();
    }
  },
  'bot-first': {
    shows: 'The bot found something in the projects, and asks its first question.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      const [darker, form] = [await scene.task('Darker receipt'), await scene.task('Address form')];
      const project = await scene.ref('project', scene.ctx.repositoryId);
      await scene.wake([
        `Tests on ${project}'s main branch have been failing since Tuesday. It's just one, \`orders.test.ts\`, but every pull request there picks it up.`,
        `Two tasks are waiting for your review: ${await scene.ref('task', darker)} since Friday, ${await scene.ref('task', form)} since yesterday.`,
        'I\'d fix the test first, then go through the reviews with you.'
      ].join('\n\n'), 'Read storefront and website', [step('READ', [{ kind: 'PROJECT', id: scene.ctx.repositoryId }, { kind: 'PROJECT', id: scene.ctx.secondaryRepositoryId }])]);
      await scene.ask({ words: 'Fix the failing test first?', answers: ['Fix it', 'Reviews first'], proposal: 0 });
    }
  },
  'bot-quiet': {
    shows: 'Nothing was said yet, and nothing runs.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
    }
  },
  'bot-no-agent': {
    shows: 'No connected agent can speak for the bot.',
    async seed(scene) {
      await scene.begin({ state: 'NEW' });
      await scene.stores.settings.update({ disabledRuntimeIds: ['codex', 'claude-agent-acp', 'opencode'] });
    }
  },
  'bot-no-project': {
    shows: 'The first start without a project.',
    async seed(scene) {
      await scene.begin({ state: 'NEW' });
      for (const id of [scene.ctx.repositoryId, scene.ctx.secondaryRepositoryId]) await scene.ctx.store.disconnectRepository(id);
    }
  },
  'bot-no-host': {
    shows: 'A finished task in a project without a Git host, which the person can keep.',
    async seed(scene) {
      await scene.begin();
      const taskId = await scene.lead('Export orders as CSV', 'READY');
      await scene.ask({ kind: 'STEP', taskId, words: 'Keep Export orders as CSV?', ...KEEP_ANSWERS, about: { step: { taskId, act: 'PUSH' } } });
    }
  },
  'bot-open-work': {
    shows: 'A person who had three open tasks got started, and is asked who looks after them.',
    async seed(scene) {
      await scene.begin();
      const openTaskIds: string[] = [];
      for (const title of ['Export orders as CSV', 'Address form', 'Faster landing page']) openTaskIds.push(await scene.task(title));
      await scene.ask({ words: 'Should I look after the three that are open?', answers: ['Yes, all three', 'Leave them'], about: { openTaskIds } });
    }
  },
  'bot-minute': {
    shows: 'A limit, a red check, a finished turn and new words of the person in one minute.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      const form = await scene.lead('Address form', 'REVIEWS', { file: 'src/Address.tsx' });
      const email = await scene.lead('Email the export', 'WORKS', { use: use(SONNET, 'Your backup for logic', 'BACKUP'), before: [use(GROK)] });
      await scene.log({ kind: 'HANDED_OVER', taskId: email, words: 'Email the export', note: 'Sonnet took over from Grok. Grok reached its limit' });
      const csv = await scene.lead('Export orders as CSV', 'CHECKS_FAILED', { repairs: 1, cause: { check: 'test', words: 'A shop name with a comma breaks the row', at: ago(0), from: 'TEST_NAME' } });
      const header = await scene.lead('Smaller header', 'WORKS', { use: use(OPUS, 'Your rule for interface work'), kind: 'Interface' });
      await scene.turn('can you also make the header smaller', `Opus is on ${await scene.ref('task', header)}.`, 'Started Smaller header', [step('STARTED', [{ kind: 'TASK', id: header }], { agent: use(OPUS) })]);
      await scene.wake(`${await scene.ref('task', form)} is done, and I've read it. Grok ran into its limit, so Sonnet has ${await scene.ref('task', email)} now. The red check in ${await scene.ref('task', csv)} is a comma in a shop name, and Codex is fixing it.`,
        'Gave Email the export to Sonnet, read Address form', [step('GAVE', [{ kind: 'TASK', id: email }], { agent: use(SONNET) }), step('READ', [{ kind: 'TASK', id: form }])], [form, email, csv]);
    }
  },
  'bot-life': {
    shows: 'A merged task with everything that happened to it.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      await scene.lead('Faster landing page', 'WORKS', { file: 'src/Hero.tsx', use: use(OPUS, 'Your rule for interface work'), kind: 'Interface' });
      const taskId = await scene.lead('Export orders as CSV', 'MERGED', { repairs: 1, cause: { check: 'test', words: 'A shop name with a comma breaks the row', at: ago(60 * 60_000), from: 'TEST_NAME' } });
      await scene.ask({
        taskId, words: 'How should refunds show up?', answers: ['As negative amounts', 'Leave them out'], state: 'ANSWERED', answer: { index: 0, at: ago(140 * 60_000) }, createdAt: ago(200 * 60_000), updatedAt: ago(140 * 60_000)
      });
      const life: Array<[BotLogEntry['kind'], string, number]> = [
        ['STARTED', 'Started', 221], ['REVIEWED', 'Reviewed by Claude. 1 open', 180], ['SENT_BACK', 'Sent back: Quote names with a comma.', 178], ['REVIEWED', 'Reviewed by Claude. Nothing open', 120],
        ['PR_OPENED', 'Pull request 41', 90], ['MERGED', 'Merged. 6 of 6 checks passed, reviewed by Claude', 0]
      ];
      for (const [kind, note, minutes] of life) await scene.log({ kind, taskId, words: 'Export orders as CSV', note, at: ago(minutes * 60_000) });
      await scene.turn('is the export done?', `Yes. ${await scene.ref('task', taskId)} is merged, with refunds as negative amounts.`, 'Checked the tasks');
    }
  },
  'bot-working': {
    shows: 'Three agents work, and two tasks wait for one of them.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      const form = await scene.lead('Address form', 'WORKS', { file: 'src/form.tsx', kind: 'Interface' });
      const first = await scene.lead('Export orders as CSV', 'WORKS');
      const range = await scene.lead('Date range for the export', 'REVIEWS', { use: use(SONNET) });
      const landing = await scene.lead('Faster landing page', 'WORKS', { file: 'src/Hero.tsx', use: use(OPUS, 'Your rule for interface work'), kind: 'Interface' });
      const mail = await scene.lead('Email the export', 'PLANNED', { afterTaskId: first });
      const monthly = await scene.lead('Monthly export', 'PLANNED', { afterTaskId: mail });
      await scene.lead('Smaller pictures', 'MERGED');
      const task = (id: string) => [{ kind: 'TASK' as const, id }];
      await scene.turn('storefront needs a CSV export of the orders. with a date range, and by mail to the accountant every month. and the start page of the website is slow. and tell codex the zip code in the address form is optional',
        `Five tasks. ${await scene.ref('task', mail)} and ${await scene.ref('task', monthly)} touch the same file as the CSV, so they'll wait for it.\n\nCodex knows about the zip code.`, 'Started 3 tasks, planned 2, wrote to Codex in Address form, read 2 projects', [
          step('READ', [{ kind: 'PROJECT', id: scene.ctx.repositoryId }, { kind: 'PROJECT', id: scene.ctx.secondaryRepositoryId }], { note: 'export.ts, orders.ts, mailer.ts, Hero.tsx and 5 more' }),
          step('STARTED', task(first), { agent: use(GPT) }), step('STARTED', task(range), { agent: use(SONNET) }), step('STARTED', task(landing), { agent: use(OPUS), note: 'Your rule for interface work' }),
          step('PLANNED', task(mail), { note: 'It waits for Export orders as CSV' }), step('PLANNED', task(monthly), { note: 'It waits for Email the export' }),
          step('WROTE', task(form), { agent: use(GPT), note: 'The zip code is optional. Keep the check for the country.' }),
          step('READ', [{ kind: 'PROJECT', id: scene.ctx.secondaryRepositoryId }], { state: 'FAILED', note: 'GitHub did not answer' })
        ]);
    }
  },
  'bot-asks': {
    shows: 'The bot asks one thing, and goes on with everything else.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      await scene.note({ text: 'Show refunds with a minus, never in red', repositoryId: scene.ctx.repositoryId, source: { kind: 'WRITTEN', at: ago(9 * 24 * HOUR) } });
      const range = await scene.lead('Date range for the export', 'ASKS', { use: use(SONNET) });
      const csv = await scene.lead('Export orders as CSV', 'WORKS');
      const mail = await scene.lead('Email the export', 'PLANNED', { afterTaskId: csv });
      await scene.lead('Monthly export', 'PLANNED', { afterTaskId: mail });
      const landing = await scene.lead('Faster landing page', 'WORKS', { file: 'src/Hero.tsx', use: use(OPUS, 'Your rule for interface work'), kind: 'Interface' });
      for (const title of ['Smaller pictures', 'Order numbers']) await scene.lead(title, 'MERGED');
      const task = (id: string) => [{ kind: 'TASK' as const, id }];
      await scene.turn('storefront needs a CSV export of the orders, with a date range. and the start page of the website is slow',
        `Codex is on ${await scene.ref('task', csv)}, and Opus on ${await scene.ref('task', landing)}, because you like how it handles interface work.`, 'Started 3 tasks, read storefront',
        [step('READ', [{ kind: 'PROJECT', id: scene.ctx.repositoryId }]), ...[csv, range, landing].map((id) => step('STARTED', task(id)))]);
      await scene.wake('One thing in the export is your call: refunds. They can show up as negative amounts, or be left out.\n\nI\'d make them negative, so your accountant\'s total matches the bank. It\'s hard to change once the first file goes out on Friday.', '', [], [range]);
      await scene.ask({
        taskId: range, waits: [range], words: 'How should refunds show up?', answers: ['As negative amounts', 'Leave them out'], proposal: 0,
        then: ['Use negative amounts for refunds.', 'Leave refunds out.'].map((message) => ({ do: 'WRITE' as const, message })), lines: 'I’d use negative amounts. Only the date range is waiting on this.'
      });
    }
  },
  'bot-push': {
    shows: 'A reviewed change that needs the first press to be pushed.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      const taskId = await scene.lead('Export orders as CSV', 'READY');
      await scene.wake(`${await scene.ref('task', taskId)} is ready. The review found nothing.`, 'Read Export orders as CSV', [step('READ', [{ kind: 'TASK', id: taskId }])], [taskId]);
      await scene.ask({ kind: 'STEP', taskId, words: 'Push Export orders as CSV and open a pull request?', ...stepAnswers('PUSH'), about: { step: { taskId, act: 'PUSH' } } });
    }
  },
  'bot-command': {
    shows: 'The first command of a led task, which waits for the person.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      const taskId = await scene.lead('Export orders as CSV', 'NEEDS_APPROVAL');
      await scene.lead('Address form', 'WORKS', { file: 'src/form.tsx', kind: 'Interface', use: use(OPUS, 'Your rule for interface work') });
      const request = (await scene.stores.tasks.snapshot()).interactionRequests.find((candidate) => candidate.taskId === taskId)!;
      const { command } = request.request as AgentCommandApprovalRequest;
      await scene.turn('storefront needs a CSV export of the orders', `Codex is on ${await scene.ref('task', taskId)}.`, 'Started Export orders as CSV', [step('STARTED', [{ kind: 'TASK', id: taskId }], { agent: use(GPT) })]);
      await scene.ask({
        kind: 'STEP', taskId, waits: [taskId], words: 'Let Codex run this in Export orders as CSV?', ...stepAnswers('APPROVE'), about: { step: { taskId, act: 'APPROVE', request: { id: request.id, command: command! } } }
      });
    }
  },
  'bot-away': {
    shows: 'The card that asks what the bot may do while the person is away.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      await scene.lead('Export orders as CSV', 'WORKS');
      await scene.lead('Address form', 'REVIEWS', { file: 'src/form.tsx', kind: 'Interface', use: use(OPUS, 'Your rule for interface work') });
      await scene.turn('ok im going to bed, go on. push, and merge what is green', 'I\'ll keep everything else going. Small things I\'ll decide and write down. Refunds wait for you, since that file goes to your accountant.', '');
      await scene.onGitHost();
      await scene.permit({ state: 'ASKED', acts: ['APPROVE', 'PUSH', 'MERGE'], givenAt: undefined, askedAt: ago(0), endsAt: nextMorning(9) });
    }
  },
  'bot-seen': {
    shows: 'A change of a page that the bot saw, ready to merge.',
    async seed(scene) {
      await scene.begin({ always: ['PUSH'] });
      await scene.ownChats();
      const files = { 'start/index.html': await fs.readFile(path.resolve('src/dev/seedPage/start.html'), 'utf8'), 'preview.yaml': 'name: storefront\ntype: static\ndirectory: .\n' };
      const taskId = await scene.lead('Faster landing page', 'CAN_MERGE', { files, kind: 'Interface', use: use(OPUS, 'Your rule for interface work'), sees: '/start/' });
      await scene.wake('Faster landing page is ready. I looked at the page, wide and on a phone, and nothing else moved.', 'Looked at /start/, read the change in Faster landing page', [step('LOOKED_AT_PAGE', [{ kind: 'TASK', id: taskId }], { path: '/start/' }), step('READ', [{ kind: 'TASK', id: taskId }])], [taskId]);
    }
  },
  'bot-shown': {
    shows: 'A finished change that the bot shows under its words, with a claim of its agent, and another one that is merged.',
    async seed(scene) {
      await scene.begin({ always: ['PUSH'] });
      await scene.ownChats();
      const files = { 'start/index.html': await fs.readFile(path.resolve('src/dev/seedPage/start.html'), 'utf8'), 'preview.yaml': 'name: storefront\ntype: static\ndirectory: .\n' };
      const merged = await scene.lead('Export orders as CSV', 'MERGED');
      const taskId = await scene.lead('Faster landing page', 'CAN_MERGE', { files, kind: 'Interface', use: use(OPUS, 'Your rule for interface work'), sees: '/start/' });
      const read = (id: string) => step('READ', [{ kind: 'TASK', id }]);
      await scene.turn('did the export land?', `Yes, ${await scene.ref('task', merged)} is on main.`, 'Read Export orders as CSV', [read(merged)], {}, [{ taskId: merged }]);
      await scene.turn('and the landing page?', `${await scene.ref('task', taskId)} is ready. I looked at the page, wide and on a phone. It opens faster and nothing else moved.`, 'Read the change in Faster landing page', [read(taskId)], {},
        [{ taskId, claims: [{ from: OPUS.agent, words: 'The first picture now loads in 0.4 seconds instead of 1.9.' }] }]);
    }
  },
  'bot-lines': {
    shows: 'A finished change without a page, whose card holds the lines that do the work.',
    async seed(scene) {
      await scene.begin({ always: ['PUSH'] });
      await scene.ownChats();
      const file = 'src/export/csv.ts';
      const text = [
        '/** Shops name themselves, and some put a comma or a quote into it. */', 'export function cell(value: string): string {', '  if (!/[",\\n]/.test(value)) return value;', '  return `"${value.replaceAll(\'"\', \'""\')}"`;', '}', '',
        'export const row = (values: readonly string[]) => values.map(cell).join(\',\');', ''
      ];
      const taskId = await scene.lead('Export orders as CSV', 'CAN_MERGE', { files: { [file]: text.join('\n') } });
      const { deliver } = (await scene.stores.bots.get('leads', taskId))!;
      await scene.turn('is the export right with a comma in a name?', `Yes. ${await scene.ref('task', taskId)} puts such a name into quotes now.`, 'Read the change in Export orders as CSV', [step('READ', [{ kind: 'TASK', id: taskId }])], {},
        [{ taskId, lines: { path: file, change: deliver!.change, text: text.slice(1, 5).join('\n') } }]);
    }
  },
  'bot-unseen': {
    shows: 'The same change where nobody saw the page.',
    async seed(scene) {
      await scene.begin({ always: ['PUSH'] });
      await scene.ownChats();
      await scene.permit({});
      const taskId = await scene.lead('Faster landing page', 'CAN_MERGE', { file: 'src/Landing.tsx', kind: 'Interface', use: use(OPUS, 'Your rule for interface work') });
      await scene.wake(`Going by the code, the page should open faster now. I haven't seen it, because ${await scene.ref('project', scene.ctx.repositoryId)} has no preview yet. Take a look before you merge.`, 'Read Faster landing page', [step('READ', [{ kind: 'TASK', id: taskId }])], [taskId]);
    }
  },
  'bot-several': {
    shows: 'Several pull requests that the person can merge, one of which changes how the checks run.',
    async seed(scene) {
      await scene.begin({ always: ['PUSH'] });
      await scene.ownChats();
      await scene.lead('Order numbers', 'CAN_MERGE');
      await scene.lead('Refund button', 'CAN_MERGE', { file: 'src/refund.ts', use: use(SONNET) });
      await scene.lead('Faster checks', 'CAN_MERGE', { file: '.github/workflows/ci.yml' });
      await scene.turn('what can go in?', 'All three are read and reviewed. **Faster checks** changes how the tests are started, so look at that one yourself.', 'Checked the tasks');
    }
  },
  'bot-asks-browser': {
    shows: 'The bot needs its browser to look at a page.',
    async seed(scene) {
      await scene.begin({ always: ['PREVIEW'] });
      await scene.ask({
        kind: 'BROWSER', words: 'Download the browser?', lines: 'I need it to look at pages. It has 212 MB.', answers: ['Not now', 'Download'],
        about: { pages: [{ of: { kind: 'PROJECT', id: scene.ctx.repositoryId }, path: '/start' }] }
      });
    }
  },
  'bot-asks-preview': {
    shows: 'The bot asks for the yes to start a preview, with all that it runs.',
    async seed(scene) {
      await scene.begin();
      await scene.ask({
        kind: 'PREVIEW', words: 'Start the storefront preview?', lines: 'I want to look at the start page. This runs on your computer, in a copy of the main branch. Always start it covers every preview that you approved once. Change it any time in Settings.', answers: ['Not now', 'Always start it', 'Start'],
        about: {
          pages: [{ of: { kind: 'PROJECT', id: scene.ctx.repositoryId }, path: '/' }],
          preview: { repositoryId: scene.ctx.repositoryId, step: 'START', of: { kind: 'PROJECT', id: scene.ctx.repositoryId }, key: 'seeded', runs: [
            { name: 'install', words: 'npm ci', code: true, facts: ['at every start'] }, { name: 'db', words: 'PostgreSQL managed by Preview, data kept after Stop', facts: [] },
            { name: 'web', words: 'npm run dev', code: true, facts: ['after install, db', 'ready once the start page answers'] }
          ] }
        }
      });
    }
  },
  'bot-handover': {
    shows: 'Another agent took over in the middle of a task.',
    async seed(scene) {
      await scene.begin();
      const taskId = await scene.lead('Faster landing page', 'WORKS', { use: use(OPUS, 'Codex failed twice in the same way', 'BOT'), before: [use(GPT)] });
      await scene.log({ kind: 'HANDED_OVER', taskId, words: 'Faster landing page', note: 'Opus took over from Codex. Codex failed twice in the same way' });
    }
  },
  'bot-answers': {
    shows: 'Three agents answered the same question.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      const question = 'Where should the export of large shops run: in the page or on the server?';
      await scene.turn('ask codex, opus and grok where the export of large shops should run', 'Asked all three. I\'ll tell you what they agree on.', 'Asked Codex, Opus and Grok', [GPT, OPUS, GROK].map((choice) => step('ASKED_AGENTS', [], { agent: use(choice, 'You said so', 'WORDS') })));
      const chats = [];
      for (const [choice, answer] of [
        [GPT, 'On the server, because a shop with 200,000 orders does not fit into the memory of a page. The rows can go out as they are read.'],
        [OPUS, 'On the server, and the file should arrive by email, since nobody waits four minutes in front of a page. Keep the page for small shops.'],
        [GROK, 'In the page, with the rows read in parts of 5,000, because then nothing has to be run or paid for. It needs a hint for old phones.']
      ] as const) chats.push(await scene.answer(question, answer, use(choice, 'You said so', 'WORDS')));
      await scene.wake('Codex and Opus would run it on the server, Grok in the page. They agree that the rows have to be read in parts. I\'d take the server: your largest shop has 212,000 orders, and Grok\'s way would stop on a phone.',
        'Read three answers', [], chats);
    }
  },
  'bot-agent-out': {
    shows: 'The agent that the person chose is signed out.',
    async seed(scene) {
      await scene.begin();
      const taskId = await scene.lead('Address form', 'OUT', { use: use(GROK, 'You chose it', 'PERSON') });
      await scene.askWho(taskId, { words: 'Grok is signed out', answers: ['Give it to Opus', 'Sign in'], then: [{ do: 'GIVE', use: OPUS, handover: 'Grok was signed out in the middle of this task. Go on from what is there.' }, { do: 'SIGN_IN', agent: GROK.agent }] });
    }
  },
  'bot-agent-limit': {
    shows: 'The agent that the person chose is at its limit for hours.',
    async seed(scene) {
      await scene.begin();
      const taskId = await scene.lead('Address form', 'LIMIT', { use: use(GROK, 'You chose it', 'PERSON') });
      await scene.askWho(taskId, { words: `Grok is at its limit until ${comingTime(scene.limitEnds)}`, answers: ['Give it to Opus', 'Wait'], then: [{ do: 'GIVE', use: OPUS, handover: 'Grok reached its limit in the middle of this task. Go on from what is there.' }, { do: 'WAIT' }] });
    }
  },
  'bot-goals': {
    shows: 'Goals with and without a number, a proposal, and what is coming up.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      const [pictures, map] = [await scene.lead('Smaller hero image', 'MERGED'), await scene.lead('Lazy map', 'MERGED')];
      const landing = await scene.lead('Faster landing page', 'WORKS', { file: 'src/Hero.tsx', use: use(OPUS, 'Your rule for interface work'), kind: 'Interface' });
      await scene.lead('Export orders as CSV', 'WORKS');
      const tip = scene.ctx.baseSha;
      const values = (numbers: Array<[days: number, value: number, by?: string]>): BotGoal['values'] => numbers.map(([days, value, by]) => ({ at: ago(days * DAY), value, tip, ...(by ? { by: [by] } : {}) }));
      const fast = await scene.goal({
        title: 'Landing page opens in under a second', good: 'Landing page opens in under a second.', measure: { kind: 'PAGE', path: '/' }, target: { is: 'UNDER', value: 1 }, then: 'START',
        values: values([[21, 2.6], [15.7, 2.6], [13.1, 2.1, pictures], [7.9, 2.1], [5, 1.8], [1.2, 1.4, map], [0, 1.4]]), last: { at: ago(HOUR), state: 'ON_THE_WAY', line: '1.4 s, from 2.6 s', from: 'APP', tip }
      });
      for (const taskId of [pictures, map, landing]) await scene.stores.bots.save('leads', { ...(await scene.stores.bots.get('leads', taskId))!, goalId: fast });
      await scene.goal({
        title: 'No more `any` in the code', good: 'No more `any` in the code.', measure: { kind: 'COUNT', words: 'any' }, target: { is: 'UNDER', value: 0 },
        values: values([[20, 71], [16, 66], [12, 62], [8, 48], [4, 42], [2, 38]]), last: { at: ago(2 * DAY), state: 'ON_THE_WAY', line: '38 left', from: 'APP', tip }
      });
      await scene.goal({
        title: 'Keep main green', good: 'Keep main green.', measure: { kind: 'MAIN' }, target: { is: 'OVER', value: 95 },
        values: values([[20, 88], [17, 92], [14, 99], [10, 95], [6, 98], [3, 98]]), last: { at: ago(3 * DAY), state: 'GOOD', line: '98%', from: 'APP', tip }
      });
      await scene.goal({
        title: 'New people are up and running in ten minutes', good: 'New people are up and running in ten minutes.', last: { at: ago(DAY), state: 'MISSING', line: 'The guide doesn’t say that a database has to run', from: 'BOT', tip },
        proposal: { id: randomUUID(), title: 'Say in the guide how the database starts', brief: 'The guide goes from the download to the first command, which needs a running database. I’d add the one command that starts it, and check the way with an empty folder.', at: ago(DAY) }
      });
      await scene.goal({ title: 'No open issue older than a month', good: 'No open issue older than a month.', measure: { kind: 'ISSUES' }, target: { is: 'UNDER', value: 0 }, state: 'PAUSED', pausedBecause: 'REFUSED_TWICE', refused: 2 });
      const next = new Date();
      next.setHours(8, 0, 0, 0);
      for (const [words, every, days] of [['Check that the first export went out', undefined, 1], ['Read the new issues', 'DAY', 2], ['Say what is worth doing this week', 'WEEK', 4]] as const) {
        await scene.stores.bots.save('promises', { id: randomUUID(), botId: scene.bot.id, words, ...(every ? { every } : {}), dueAt: new Date(next.getTime() + days * DAY).toISOString(), state: 'OPEN', createdAt: ago(3 * DAY), updatedAt: ago(DAY) });
      }
    }
  },
  'bot-knows': {
    shows: 'What the bot knows about the person and the projects, and who does what.',
    async seed(scene) {
      await scene.begin({ access: 'REVIEWED', always: ['PUSH'] });
      await scene.ownChats();
      await scene.stores.tasks.updateChat(scene.bot.taskId, scene.bot.taskId, ({ chat }) => { chat.settings = { runtimeId: OPUS.agent, model: OPUS.model }; });
      const [storefront, website] = [scene.ctx.repositoryId, scene.ctx.secondaryRepositoryId];
      const receipt = 'the receipt has tiny gray text again, i hate that';
      await scene.turn(receipt, 'Noted, for every project.', '');
      const said = (quote: string, days: number) => ({ kind: 'SAID' as const, quote, messageId: randomUUID(), taskId: scene.bot.taskId, at: ago(days * DAY) });
      const small = await scene.note({ text: 'No text under 14 px', source: said(receipt, 1), exceptIn: [website], givenIn: [storefront], givenTo: 2 });
      await scene.note({ text: 'Keep answers short, with numbered steps', source: { kind: 'WRITTEN', at: ago(9 * DAY) } });
      await scene.note({ text: 'Ask before adding a package', source: { kind: 'IMPORTED', from: 'Claude', at: ago(30 * DAY) } });
      await scene.note({ text: 'Code and comments in English', source: { kind: 'IMPORTED', from: 'Claude', at: ago(30 * DAY) } });
      const cents = await scene.note({ text: 'Count money in whole cents', repositoryId: storefront, source: said('always count money in cents please', 6) });
      await scene.note({ text: 'Exports use the shop’s time zone', repositoryId: storefront, source: said('exports are in the time zone of the shop, not mine', 4) });
      await scene.note({ text: 'Tests need a running database', repositoryId: storefront, source: { kind: 'NOTICED', at: ago(3 * DAY) } });
      await scene.note({ text: 'Tabs, not spaces', state: 'FORGOTTEN', forgotten: { at: ago(DAY) }, source: { kind: 'WRITTEN', at: ago(12 * DAY) } });
      const rule = (kind: string, choice: typeof GPT | typeof SONNET, more: Partial<BotRule> = {}): Promise<void> => scene.stores.bots.save('rules', {
        id: randomUUID(), kind, use: choice, backup: [], source: said(`${kind} goes there from now on`, 1), state: 'ACTIVE', createdAt: ago(DAY), updatedAt: ago(DAY), ...more
      });
      await rule('Interface', OPUS);
      await rule('Reviews', { ...GPT, effort: 'medium' });
      await rule('Small fixes', GROK, { repositoryIds: [storefront] });
      await scene.lead('Faster landing page', 'WORKS', { file: 'src/Hero.tsx', use: use(OPUS, 'Your rule for interface work'), kind: 'Interface', noteIds: [small, cents] });
      await scene.lead('Export orders as CSV', 'WORKS', { noteIds: [cents] });
    }
  },
  'bot-goal-cards': {
    shows: 'The bot suggests a goal, and asks after it whether another one is reached.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      await scene.turn('the receipt feels slow sometimes', 'It opens in 2.6 seconds, and most of that is the pictures. I can keep an eye on it.', '');
      const slow = await scene.goal({ title: 'The receipt opens fast', good: 'The receipt opens in under 1.5 seconds.', then: 'START', source: { kind: 'NOTICED', at: ago(HOUR) }, state: 'PROPOSED' });
      const clear = await scene.goal({ title: 'Each error says what to do', good: 'No error only says that something failed.', ends: true, last: { at: ago(HOUR), state: 'GOOD', line: 'All 14 errors say it', from: 'BOT', tip: scene.ctx.baseSha } });
      await scene.ask({ kind: 'GOAL', words: 'Keep “The receipt opens fast” as a goal?', answers: ['Not now', 'Start'], lines: 'The receipt opens in under 1.5 seconds. I check it after changes and start one task at a time.', about: { goalId: slow }, createdAt: ago(2 * HOUR) });
      await scene.ask({ kind: 'GOAL', words: 'Is this goal reached?', answers: ['Not yet', 'Yes, done'], lines: 'Each error says what to do. All 14 errors say it.', about: { goalId: clear } });
    }
  },
  'bot-conflict': {
    shows: 'Two changes want different things, and the person decides.',
    async seed(scene) {
      await scene.begin();
      const [mine, theirs] = [await scene.lead('Address form', 'READY'), await scene.lead('Shorter checkout', 'WORKS')];
      const [form, checkout] = [await scene.ref('task', mine), await scene.ref('task', theirs)];
      await scene.turn('the address form needs a second line. and make the checkout shorter', `Codex is on both, ${form} and ${checkout}.`, 'Started 2 tasks', [step('STARTED', [{ kind: 'TASK', id: mine }]), step('STARTED', [{ kind: 'TASK', id: theirs }])]);
      await scene.wake(`${form} is ready, but ${checkout} takes that second line out again. Both change \`checkout.ts\`, so I'm holding the first one until you choose.`, 'Read the change in Address form',
        [step('READ', [{ kind: 'TASK', id: mine }])], [mine]);
      await scene.stores.tasks.updateChat(mine, mine, ({ chat }) => { chat.conflicts = [{ chatId: theirs, title: 'Shorter checkout', files: ['src/checkout.ts'] }]; });
      await scene.ask({
        taskId: mine, words: 'Which one stays?', answers: ['Two lines', 'One line'], proposal: 0, sides: [{ title: 'Address form', words: 'The address has two lines' }, { title: 'Shorter checkout', words: 'The address has one line' }],
        then: [{ do: 'WRITE', message: 'Keep two lines.' }, { do: 'WRITE', message: 'Use one line.' }]
      });
    }
  },
  'bot-failed': {
    shows: 'An agent failed twice, and the bot says what is safe.',
    async seed(scene) {
      await scene.begin();
      const taskId = await scene.lead('Export orders as CSV', 'FAILED', { resumed: randomUUID() });
      const csv = await scene.ref('task', taskId);
      await scene.turn('storefront needs a CSV export of the orders', `Codex is on ${csv}.`, 'Started Export orders as CSV', [step('STARTED', [{ kind: 'TASK', id: taskId }], { agent: use(GPT) })]);
      await scene.wake(`Codex stopped twice in ${csv}, both times at the quotes around a shop's name. Nothing is lost: the rows are written, and they're on the branch.`, 'Read the change in Export orders as CSV',
        [step('READ', [{ kind: 'TASK', id: taskId }])], [taskId]);
      await scene.ask({ taskId, words: 'Who goes on?', answers: ['Give it to Opus', 'Try again'], proposal: 0, then: [{ do: 'GIVE', use: OPUS, handover: 'The rows are written. The quotes are missing.' }, { do: 'CONTINUE' }] });
    }
  },
  'bot-limit': {
    shows: 'The bot\'s own agent is at its limit, and its work rests.',
    async seed(scene) {
      await scene.begin();
      await scene.lead('Export orders as CSV', 'LIMIT', { use: use(OPUS) });
      await scene.lead('Email the export', 'LIMIT', { use: use(SONNET) });
      await scene.ownChats();
      await scene.turn('how far is the export?', 'Claude wrote the rows.', 'Read Export orders as CSV');
      await scene.stores.tasks.updateChat(scene.bot.taskId, scene.bot.taskId, ({ chat }) => { chat.pause = { cause: 'LIMIT', until: scene.limitEnds, runtimeId: OPUS.agent, at: ago(0) }; });
    }
  },
  'bot-break': {
    shows: 'The bot was woken as often as one day allows, and news wait until it goes on.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      const taskId = await scene.lead('Export orders as CSV', 'ASKS');
      const { id: runId } = await scene.turn('What the app saw.', 'Nothing to do.', '', [], { wake: { notices: [], taskIds: [taskId] } });
      // The others are messages of the same turn: only their count matters.
      await scene.stores.tasks.updateChat(scene.bot.taskId, scene.bot.taskId, ({ messages }) => {
        const woke = messages.find((message) => message.runId === runId)!;
        for (let count = 1; count < 30; count += 1) messages.push({ ...woke, id: randomUUID(), order: woke.order + count });
      });
      await scene.turn('how is it going?', 'Codex asked how to write the refunds. I answer it when I go on.', '');
      await scene.stores.bots.change(scene.bot.id, (bot) => ({ ...bot, breakUntil: ago(-DAY) }));
    }
  },
  'bot-many': {
    shows: 'As many tasks as a bot leads, in most of their stages.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      const first = await scene.lead('Export orders as CSV', 'WORKS');
      const rest: Array<[string, Progress]> = [
        ['Address form', 'ASKS'], ['Smaller header', 'NEEDS_APPROVAL'], ['Faster landing page', 'REVIEWS'], ['Shorter checkout', 'READY'], ['Search by name', 'CHECKS_RUN'], ['Tax for Norway', 'CHECKS_FAILED'],
        ['Refund button', 'CAN_MERGE'], ['Order numbers', 'LIMIT'], ['Old browsers', 'STOPPED'], ['Dark receipt', 'WORKS'], ['Sort by date', 'MERGED']
      ];
      for (const [title, progress] of rest) await scene.lead(title, progress, progress === 'CAN_MERGE' ? { use: use(SONNET) } : {});
      await scene.lead('Monthly export', 'PLANNED', { afterTaskId: first });
      await scene.turn('how is it going?', 'Three are running, and none is in another\'s way. Three things need you.', '', []);
    }
  },
  'bot-turn-running': {
    shows: 'The bot works on the person\'s words.',
    async seed(scene) {
      await scene.begin();
      await scene.ownChats();
      const taskId = await scene.lead('Address form', 'WORKS', { file: 'src/form.tsx', kind: 'Interface' });
      const csv = await scene.lead('Export orders as CSV', 'WORKS');
      await scene.turn('is main green again?', 'Yes. The test was using the computer\'s time zone. The fix was merged at 18:31, and all 6 checks on main pass.', '', []);
      await scene.turn('storefront needs a CSV export of the orders. and tell codex the zip code in the address form is optional', undefined, 'Read storefront, writing to Codex in Address form',
        [step('READ', [{ kind: 'PROJECT', id: scene.ctx.repositoryId }]), step('STARTED', [{ kind: 'TASK', id: csv }], { agent: use(GPT) }), step('WROTE', [{ kind: 'TASK', id: taskId }], { state: 'RUNS', agent: use(GPT) })]);
    }
  },
  'bot-night': {
    shows: 'A permission is given, and work goes on.',
    async seed(scene) {
      await scene.begin({ aliveAt: ago(0) });
      await scene.turn('finish what is open tonight, i am off', 'I will. What only you can decide waits until the morning.', '');
      await scene.permit({});
      await scene.lead('Export orders as CSV', 'CHECKS_RUN');
      await scene.lead('Address form', 'WORKS');
      await scene.log({ kind: 'PERMISSION', words: 'Allowed until 07:00', note: 'approve commands, run previews, push, merge, storefront' });
    }
  },
  'bot-morning': {
    shows: 'What happened while the person was away.',
    async seed(scene) {
      await scene.begin();
      // The turn of the evening is gone, its words stay, and the person read them.
      const evening = randomUUID();
      await scene.sayInTalk('finish what is open tonight, i am off', evening, ago(9 * HOUR));
      await scene.stores.bots.save('said', { id: evening, botId: scene.bot.id, afterOrder: 1, at: ago(9 * HOUR), text: 'I will. What only you can decide waits until the morning.', runId: evening });
      await scene.stores.tasks.updateChat(scene.bot.taskId, scene.bot.taskId, ({ chat }) => { chat.readAt = ago(9 * HOUR - 60_000); });
      await scene.permit({ state: 'ENDED', endedBecause: 'TIME', endsAt: ago(HOUR), endedAt: ago(HOUR) });
      const [merged, open] = [await scene.lead('Export orders as CSV', 'MERGED'), await scene.lead('Faster landing page', 'CAN_MERGE', { file: 'src/Landing.tsx', use: use(OPUS, 'Your rule for interface work') })];
      const night: Array<Omit<BotLogEntry, 'seq' | 'botId' | 'at'>> = [
        { kind: 'MERGED', taskId: merged, words: 'Export orders as CSV', note: 'Merged. 6 of 6 checks passed, reviewed by Claude' }, { kind: 'NOT_MERGED', taskId: open, words: 'Faster landing page', note: 'Nobody saw the page' },
        { kind: 'LIMIT', words: 'Codex hit its limit', note: 'Paused for 1 h 40 min' }, { kind: 'REFUSED', taskId: open, words: 'Refused `npm publish`', note: 'Faster landing page. Codex went on without it' },
        { kind: 'DECIDED', taskId: merged, words: 'Refunds are negative amounts', note: 'Monki decided this', or: ['A column of their own'], undo: { kind: 'DECISION', id: merged } }
      ];
      for (const [index, row] of night.entries()) await scene.log({ ...row, at: ago((8 - index) * HOUR) });
      await scene.wake(`${await scene.ref('task', merged)} is merged. ${await scene.ref('task', open)} passed everything, but nobody has seen the page, so I left the merge to you.\n\nOne thing I decided while you were away: refunds show up as negative amounts.`,
        'Read the change in Faster landing page', [step('READ', [{ kind: 'TASK', id: open }])], [merged, open]);
    }
  },
  'bot-slept': {
    shows: 'The computer slept in the night, so the permission ended there.',
    async seed(scene) {
      await scene.begin();
      await scene.turn('finish what is open tonight, i am off', 'I will. What only you can decide waits until the morning.', '', [], { createdAt: ago(9 * HOUR), updatedAt: ago(9 * HOUR) });
      await scene.permit({ state: 'ENDED', endedBecause: 'SLEPT', givenAt: ago(8 * HOUR), endsAt: ago(-HOUR), endedAt: ago(5 * HOUR) });
      const merged = await scene.lead('Export orders as CSV', 'MERGED');
      const open = await scene.lead('Faster landing page', 'CAN_MERGE', { file: 'src/Landing.tsx' });
      await scene.log({ kind: 'PR_OPENED', taskId: open, words: 'Faster landing page', note: 'Pull request 42', at: ago(7 * HOUR) });
      await scene.log({ kind: 'MERGED', taskId: merged, words: 'Export orders as CSV', note: 'Merged. 6 of 6 checks passed, reviewed by Claude', at: ago(6 * HOUR) });
    }
  },
  'bot-two': {
    shows: 'A second bot with its own work beside the main one.',
    async seed(scene) {
      await scene.begin();
      await scene.lead('Export orders as CSV', 'WORKS');
      const main = scene.bot;
      const { repositoryId } = await requireTask(scene.ctx, main.taskId);
      const id = randomUUID();
      const talk = await scene.ctx.store.createTask({ title: 'Factory', prompt: 'Factory', repositoryId, talk: true, botId: id, agentSettings: { runtimeId: 'codex' } });
      scene.bot = { ...main, id, taskId: talk.id, main: false, name: 'Factory', character: 'factory', template: 'factory', purpose: 'Look for small things worth fixing in this project.', openAtMost: 3, repositoryIds: [scene.ctx.repositoryId] };
      await scene.stores.bots.save('bots', scene.bot);
      await scene.lead('Unused separator', 'WORKS', { kind: 'Small fixes' });
    }
  },
  'bot-long': {
    shows: 'A chat of ten thousand turns.',
    async seed(scene) {
      await scene.begin();
      const { taskId, id: botId } = scene.bot;
      const count = 10_000;
      const at = (index: number) => ago((count - index) * HOUR / 2);
      const words = (index: number) => ['how far is the export?', 'make the header smaller', 'what broke the checks last night?'][index % 3]!;
      const ids = Array.from({ length: count }, () => ({ message: randomUUID(), run: randomUUID() }));
      await scene.stores.tasks.updateChat(taskId, taskId, ({ messages }) => {
        ids.forEach(({ message, run }, index) => messages.push({
          id: message, chatId: taskId, taskId, order: index + 1, text: `${words(index)} (${index + 1})`, delivery: 'NEXT_STEP', state: 'READ', runId: run, createdAt: at(index), updatedAt: at(index)
        }));
      });
      await scene.stores.database.write(async () => {
        for (const [index, { run }] of ids.entries()) {
          await scene.stores.bots.save('said', { id: run, botId, runId: run, afterOrder: index + 1, at: at(index), text: `Codex is done with part ${index + 1}, and nothing is open.`, line: 'Read Export orders as CSV' });
        }
      });
      await scene.turn('and now?', 'Everything is merged.', 'Checked the tasks');
    }
  }
};

export interface BotSeedProfile {
  slug: string;
  shows: string;
  profileRoot: string;
  envFilePath: string;
}

/** Each profile spends nearly all of its time waiting for Git and the disk. More than four at once are no faster. */
const PROFILES_AT_ONCE = 4;

/** One profile whose main bot is in the state of this seed. */
async function seedProfile(rootDir: string, { repositoryPath, secondaryRepositoryPath }: Pick<SeedPaths, 'repositoryPath' | 'secondaryRepositoryPath'>, slug: string): Promise<BotSeedProfile> {
  const root = path.join(rootDir, slug);
  const paths: SeedPaths = {
    rootDir: root, profileRoot: path.join(root, 'profile'), repositoryPath, secondaryRepositoryPath, worktreeRoot: path.join(root, 'worktrees'), previewRoot: path.join(root, 'preview-runtime'),
    manifestPath: path.join(rootDir, 'manifest.json'), envFilePath: path.join(root, 'dev-api.env')
  };
  const { ctx, persistence } = await openSeedContext(paths, 'agent');
  try {
    await BOT_SEEDS[slug]!.seed(new Scene(ctx, persistence, slug));
    await endSeededServer(ctx);
  } finally {
    await persistence.close();
  }
  await fs.writeFile(paths.envFilePath, formatEnvFile({
    TASK_MANAGER_PROFILE_ROOT: paths.profileRoot, TASK_MANAGER_REPO_PATH: repositoryPath, TASK_MANAGER_WORKTREE_ROOT: paths.worktreeRoot, TASK_MANAGER_PREVIEW_ROOT: paths.previewRoot,
    TASK_MANAGER_PREVIEW_RECONCILE: '0', [DETERMINISTIC_DEV_SEED_ENV_VAR]: '1', TASK_MANAGER_DEV_SEED_MODE: '1'
  }), { mode: 0o600 });
  return { slug, shows: BOT_SEEDS[slug]!.shows, profileRoot: paths.profileRoot, envFilePath: paths.envFilePath };
}

/** Makes a profile of its own for each seed under `rootDir`, because each needs the main bot in another state. Those that are made one after the other share their projects. */
export async function seedBots(rootDir: string, slugs: readonly string[] = Object.keys(BOT_SEEDS)): Promise<BotSeedProfile[]> {
  const profiles: BotSeedProfile[] = [];
  const left = [...slugs.entries()];
  const made = await Promise.allSettled(Array.from({ length: Math.min(PROFILES_AT_ONCE, slugs.length) }, async (_, line) => {
    // Git cannot list the worktrees of a project while it adds another one there, so no two lines meet in one.
    const projects = path.join(rootDir, 'projects', String(line + 1));
    const [repositoryPath, secondaryRepositoryPath] = ['storefront', 'website'].map((name) => path.join(projects, name)) as [string, string];
    await initSeedRepository(projects, repositoryPath, 'storefront.git');
    await initSeedRepository(projects, secondaryRepositoryPath, 'website.git');
    for (let next = left.shift(); next; next = left.shift()) {
      const [index, slug] = next;
      // After a fault no other one begins.
      profiles[index] = await seedProfile(rootDir, { repositoryPath, secondaryRepositoryPath }, slug).catch((error: unknown) => { left.length = 0; throw error; });
    }
  }));
  for (const line of made) if (line.status === 'rejected') throw line.reason;
  await fs.writeFile(path.join(rootDir, 'manifest.json'), `${JSON.stringify(profiles, null, 2)}\n`, { mode: 0o600 });
  return profiles;
}
