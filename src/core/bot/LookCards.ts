import { randomUUID } from 'node:crypto';
import { BOT_LIMITS, isAsked, type BotQuestion, type PageOf, type PreviewAsked } from '../../shared/bot';
import { shortName } from '../../shared/botReferences';
import { stepAnswer, stepAnswers } from '../../shared/botSteps';
import { DRAFT_REQUEST } from '../../shared/applicationPreview';
import { EVERYTHING_ELSE } from '../../shared/botAgents';
import type { AppUpdateEvent, Task } from '../../shared/contracts';
import { DESIGN_BROWSER, megabytes } from '../../shared/programs';
import { UserFacingError } from '../../shared/userFacingError';
import { counted } from './BotSheet';
import { BotPart, type BotHost, type LookBrowser, type LookPreview } from './BotHost';
import { oneLine } from './botPrompts';
import { allowAlways } from './BotSteps';
import { askHostEvery } from './hostRhythm';
import { changedFiles, readLead } from './leadFacts';
import { madeFrom } from './madeFrom';

/** The person said yes to a set-up, and no preview came of it for this long: the bot does not wait for it any more. */
const SET_UP_MS = 7 * 24 * 60 * 60_000;
/** Events that come together are one reason to look whether a set-up is done. */
const SOON_MS = 1_000;
/** So often the default branch is looked at while a set-up is open: a commit in a terminal tells the app nothing. Without one there is no clock. */
export const SET_UP_LOOK_MS = 60_000;
const NAMES = ['preview.yaml', 'preview.yml'] as const;
/** So many of the other files a notice names. */
const FILES_NAMED = 5;
/** A change that went out is mostly merged within this time, so its host is asked often. */
const SOON_MERGED_MS = 60 * 60_000;

export interface PageWanted extends PageOf {
  /** Of the call that asks: a repeat of it asks nothing twice. */
  id: string;
  /** The person's own words opened the turn. After a "Not now" only these bring the card once more. */
  personAsks?: boolean;
}

type NotYet = Extract<LookPreview, { kind: 'NOT_YET' }>;
type Asked = 'ASKS' | 'GOES_ON' | 'DECLINED';
interface Card { kind: 'BROWSER' | 'PREVIEW'; words: string; lines: string; answers: string[]; preview?: PreviewAsked; /** What it asks for is under way already. */ runs?: true }

/**
 * The cards for what a look needs from the person: the browser of the app, a configuration of the project's preview, or
 * the yes to start it. Pages that wait for the same thing share a card, and the app calls the bot to them once they can
 * be opened. A yes stays on its card as an answer until then (`isAsked`). A no counts until the person asks for a page.
 */
export class LookCards extends BotPart {
  private work: Promise<unknown> = Promise.resolve();
  /** The previews that a card starts now. */
  private readonly starts = new Map<string, { controller: AbortController; ended: Promise<void> }>();
  /** The set-ups under way, by the project that they are for. */
  private readonly setUps = new Map<string, string>();
  private readonly closing = new AbortController();
  private endWatch?: () => void;
  private timer?: NodeJS.Timeout;
  private timerAt = Infinity;
  /** A preview began or ended since the tasks of the set-ups were looked at. */
  private moved = true;
  /** A Git host told of a change, so the default branch can be further than this computer knows. */
  private merged = false;
  /** When the host of a project was asked last for its default branch. */
  private readonly hostAsked = new Map<string, number>();

  /** `start`: starts a preview for a look with the yes to the configuration that `key` names. */
  constructor(host: BotHost, private readonly startPreview: (botId: string, of: PageOf['of'], key: string, signal: AbortSignal) => Promise<LookPreview>) {
    super(host);
  }

  override async start(): Promise<void> {
    this.endWatch = this.host.onEvent((event) => this.hear(event));
    for (const question of await this.host.stores.bots.list('questions', { state: 'OPEN' })) {
      const preview = question.about?.preview;
      if (!question.answer || !preview) continue;
      // No start outlives the app. A set-up is work of the person, and goes on.
      if (preview.step === 'START') await this.save({ ...question, answer: undefined });
      else this.setUps.set(question.id, preview.repositoryId);
    }
    // The browser can be there since the app closed.
    await this.settleBrowser();
    if (this.setUps.size) this.soon();
  }

  override async stop(): Promise<void> {
    this.endWatch?.();
    clearTimeout(this.timer);
    this.closing.abort();
    await this.work;
  }

  /** Asks for the browser. Says to the bot what became of it. */
  async askForBrowser(botId: string, page: PageWanted, { bytes, runs }: Extract<LookBrowser, { missing: 'DOWNLOAD' }>): Promise<string> {
    const asked = await this.ask(botId, page, {
      kind: 'BROWSER', words: 'Download the browser?', lines: `I need it to look at pages. It has ${megabytes(bytes)}.`, answers: ['Not now', 'Download'], ...(runs ? { runs } : {})
    });
    return said('The browser that opens pages is not here yet.', asked, `download it, ${megabytes(bytes)}`);
  }

  /** Asks for a preview of the project, or for the yes to start the one that it has. */
  async askForPreview(botId: string, page: PageWanted, repositoryId: string, missing: Extract<NotYet, { why: 'NOT_APPROVED' | 'NO_CONFIGURATION' }>): Promise<string> {
    const { project, task } = await this.namesOf(repositoryId, page);
    if (missing.why === 'NOT_APPROVED') return said(`The preview of ${project} does not run.`, await this.ask(botId, page, await this.startCard(botId, repositoryId, page, missing)), 'start it');
    return said(`${project} has no preview, so its pages cannot be opened.`, await this.ask(botId, page, {
      kind: 'PREVIEW', words: `Set up a preview for ${project}?`, answers: ['Not now', 'Set up preview'], preview: { repositoryId, step: 'SET_UP' },
      lines: `Then I can see its pages. An agent drafts it${task === undefined ? ' in a task of its own' : ''}, and nothing runs before you approve it.`
    }), 'set one up');
  }

  /** The person pressed to see a page themself, so their own card comes in any case. */
  async askToTry(botId: string, page: PageOf, repositoryId: string, missing: Extract<NotYet, { why: 'NOT_APPROVED' }>): Promise<void> {
    await this.ask(botId, { ...page, id: randomUUID(), personAsks: true }, await this.startCard(botId, repositoryId, page, missing, true));
  }

  private async startCard(botId: string, repositoryId: string, page: PageOf, { key, runs }: Extract<NotYet, { why: 'NOT_APPROVED' }>, tries = false): Promise<Card> {
    const has = (await this.host.stores.bots.bots()).find(({ id }) => id === botId)?.always.includes('PREVIEW');
    // What the person opens for themself is no right of the bot, and one that it has already needs no second yes.
    const { answers, lines: covers } = stepAnswers('PREVIEW');
    const lasting = !tries && !has;
    const { project, task } = await this.namesOf(repositoryId, page);
    return {
      kind: 'PREVIEW', words: `Start the ${project} preview?`, answers: lasting ? answers : ['Not now', 'Start'], preview: { repositoryId, step: 'START', of: page.of, key, runs, ...(tries ? { tries: page.path } : {}) },
      lines: `${tries ? `Then ${pageName(page.path)} opens in your browser` : `I want to look at ${pageName(page.path)}`}. This runs on your computer, ${task === undefined ? 'in a copy of the main branch' : `in the folder of “${task}”`}.${lasting ? ` ${covers}` : ''}`
    };
  }

  private async namesOf(repositoryId: string, { of }: PageOf): Promise<{ project: string; task?: string }> {
    const { tasks, repositories } = await this.host.stores.tasks.snapshot();
    const task = of.kind === 'TASK' ? tasks.find(({ id }) => id === of.id)?.title : undefined;
    return { project: oneLine(repositories.find(({ id }) => id === repositoryId)?.name ?? 'project', 80), ...(task === undefined ? {} : { task: oneLine(task, 100) }) };
  }

  /** The press on one of these cards. `opens`: the task in whose preview the person goes on. */
  async answer(question: BotQuestion, index: number): Promise<{ opens?: string }> {
    const preview = question.about?.preview;
    if (index === 0) await this.decline(question);
    else if (!preview) {
      await this.sayYes(question);
      await this.host.downloadBrowser();
      this.browserMoved();
    } else if (preview.step === 'START') {
      if (this.starts.has(question.id)) return {};
      if (stepAnswer(question, index) === 'ALWAYS') await allowAlways(this.host, question.botId, 'PREVIEW');
      await this.begin(question, preview);
    } else return { opens: preview.taskId ?? await this.setUp(question, preview) };
    return {};
  }

  /** Ends what a yes of the person began for a bot, by their word to stop. A card that nobody answered begins nothing, and stays. */
  async endAll(botId: string): Promise<void> {
    const { bots } = this.host.stores;
    const [begun, ends] = await this.inTurn(async () => {
      const open = (await bots.list('questions', { bot_id: botId, state: 'OPEN' })).filter((question) => question.answer && (question.kind === 'BROWSER' || question.kind === 'PREVIEW'));
      const running = open.flatMap(({ id }) => this.starts.get(id) ?? []);
      for (const question of open) await this.save({ ...question, state: 'WITHDRAWN' });
      for (const { controller } of running) controller.abort();
      return [open, running.map(({ ended }) => ended)];
    });
    // The draft that the press asked for. A chat with the Preview agent that was there before is the person's own.
    for (const { id, about } of begun) {
      if (about?.preview?.step === 'SET_UP' && about.preview.taskId) await this.host.work.stopChat({ taskId: about.preview.taskId, chatId: madeFrom(id, 'chat') });
    }
    await Promise.all(ends);
  }

  // Asking

  private ask(botId: string, { id, of, path, personAsks }: PageWanted, { runs, preview, ...card }: Card): Promise<Asked> {
    return this.inTurn(async () => {
      const { bots } = this.host.stores;
      const [own, at] = [madeFrom(id, card.kind, preview?.step ?? ''), this.now()];
      const all = (await bots.list('questions', { bot_id: botId })).filter(({ kind, about }) => kind === card.kind && about?.preview?.repositoryId === preview?.repositoryId);
      // A project gets one set-up, and each place that it is shown from its own start.
      const open = all.find(({ state, about }) => state === 'OPEN' && about?.preview?.step === preview?.step && (about?.preview?.step !== 'START' || about.preview.of.id === of.id));
      const last = all.reduce<BotQuestion['answer']>((newest, { answer }) => (answer && (!newest || answer.at > newest.at) ? answer : newest), undefined);
      if (!open && (all.some((known) => known.id === own) || (last?.index === 0 && !personAsks && !runs))) return 'DECLINED';
      const goesOn = open?.answer !== undefined;
      const pages = open?.about?.pages ?? [];
      const [before, wants] = [open?.about?.preview, preview?.step === 'START' ? preview.tries : undefined];
      const tries = wants ?? (before?.step === 'START' ? before.tries : undefined);
      const about = goesOn ? before : preview;
      await this.save({
        ...(open ?? { id: own, botId, waits: [], state: 'OPEN', createdAt: at }), ...(goesOn ? { kind: card.kind, words: open!.words, answers: open!.answers } : card),
        ...(runs && !goesOn ? { answer: { index: 1, at } } : {}), about: {
          ...(about ? { preview: about.step === 'START' && tries !== undefined ? { ...about, tries } : about } : {}),
          // What the person wants to see themself is no look of the bot.
          pages: wants !== undefined ? pages : [...pages.filter((page) => page.path !== path || page.of.id !== of.id), { of, path }].slice(-BOT_LIMITS.looks)
        }
      });
      return goesOn || runs ? 'GOES_ON' : 'ASKS';
    });
  }

  private sayYes(question: BotQuestion, preview?: PreviewAsked): Promise<void> {
    return this.save({ ...question, answer: { index: 1, at: this.now() }, ...(preview ? { about: { ...question.about, preview } } : {}) });
  }

  /** Nobody asks for a preview of this project again, on another card either. */
  private decline(question: BotQuestion): Promise<void> {
    return this.inTurn(async () => {
      const project = question.about?.preview?.repositoryId;
      for (const other of project ? await this.host.stores.bots.list('questions', { bot_id: question.botId, state: 'OPEN' }) : []) {
        if (other.id !== question.id && other.about?.preview?.repositoryId === project && isAsked(other)) await this.save({ ...other, state: 'WITHDRAWN' });
      }
      await this.save({ ...question, state: 'ANSWERED', answer: { index: 0, at: this.now() } });
      this.starts.get(question.id)?.controller.abort();
    });
  }

  // The browser

  /** The download ended, or never began because there is nothing to download any more. */
  private browserMoved(): void {
    const browser = this.host.browser();
    if ('missing' in browser && browser.missing === 'DOWNLOAD' && browser.runs) return;
    void this.inTurn(() => this.settleBrowser()).catch((error: unknown) => this.host.log(`No bot was told of the browser: ${String(error)}`));
  }

  /** Where the browser is there, every bot that waited for it looks. Where its download ended without it, the card asks again. */
  private async settleBrowser(): Promise<void> {
    const here = 'pages' in this.host.browser();
    for (const question of await this.host.stores.bots.list('questions', { state: 'OPEN' })) {
      if (question.kind !== 'BROWSER' || (!here && isAsked(question))) continue;
      if (here) await this.done(question, 'The browser that you needed is there now.');
      else await this.save({ ...question, answer: undefined });
    }
  }

  // The start of a preview

  private async begin(question: BotQuestion, { failed: _failed, ...preview }: Extract<PreviewAsked, { step: 'START' }>): Promise<void> {
    // Stored first: the end of a start that fails at once takes the yes back.
    await this.sayYes(question, preview);
    this.run(question, preview.of, preview.key, (result) => this.began(question.id, result));
  }

  /** Starts the preview that a card is about, outside of the turns of the cards: a look can wait for its card meanwhile. */
  private run({ id, botId }: BotQuestion, of: PageOf['of'], key: string, ended: (result: LookPreview) => Promise<void>): void {
    const controller = new AbortController();
    const running = this.startPreview(botId, of, key, AbortSignal.any([controller.signal, this.closing.signal]))
      .catch((error: unknown): NotYet => {
        if (error instanceof UserFacingError) return { kind: 'NOT_YET', why: 'FAILED', words: error.message };
        throw error;
      })
      .then((result) => this.inTurn(() => ended(result)))
      .catch((error: unknown) => { if (!controller.signal.aborted && !this.closing.signal.aborted) this.host.log(`The preview of a card did not start: ${String(error)}`); })
      .finally(() => { this.starts.delete(id); });
    this.starts.set(id, { controller, ended: running });
  }

  private async began(id: string, result: LookPreview): Promise<void> {
    const question = await this.host.stores.bots.get('questions', id);
    const preview = question?.about?.preview;
    // A no came meanwhile.
    if (question?.state !== 'OPEN' || preview?.step !== 'START') return;
    if (result.kind === 'RUNS') {
      if (preview.tries !== undefined) {
        await this.host.work.tryTask({ taskId: preview.of.id, path: preview.tries }, this.closing.signal).catch((error: unknown) => this.host.log(`The page did not open: ${String(error)}`));
      }
      return this.done(question, 'The preview that you needed runs now.');
    }
    const asks = result.why === 'NOT_APPROVED'
      ? { ...preview, key: result.key, runs: result.runs, failed: 'What it runs changed since you saw this card. Look at it once more.' } : { ...preview, failed: result.words.slice(0, 1_000) };
    await this.save({ ...question, answer: undefined, about: { ...question.about, preview: asks } });
  }

  // The set-up of a preview

  /** The Preview agent drafts the configuration, in the task whose page is wanted or in a new one of the project. What it proposes is the person's to save, to start and to approve. */
  private async setUp(question: BotQuestion, preview: Extract<PreviewAsked, { step: 'SET_UP' }>): Promise<string> {
    const { stores, work } = this.host;
    const page = question.about!.pages![0]!.of;
    const prompt = 'Add a preview.yaml, so that the app can start this project and open its pages.';
    const taskId = page.kind === 'TASK' ? page.id : (await work.createBotTask({
      creationToken: madeFrom(question.id, 'task'), title: 'Set up the preview', prompt, repositoryId: preview.repositoryId
    }, (task) => this.leads(question.botId, task, prompt))).id;
    const chat = (await stores.tasks.snapshot()).chats.find((known) => known.taskId === taskId && known.kind === 'PREVIEW');
    // One that the person talks with already knows what they want.
    if (!chat) await work.sendChatMessage({ taskId, chatId: madeFrom(question.id, 'chat'), side: 'PREVIEW', id: madeFrom(question.id, 'draft'), text: DRAFT_REQUEST }, {});
    await this.sayYes(question, { ...preview, taskId });
    this.setUps.set(question.id, preview.repositoryId);
    this.soon(SET_UP_LOOK_MS);
    return taskId;
  }

  /** The bot that needs the preview brings it to the main branch. The words of the task go to no agent: the Preview agent drafts, and the person says yes. */
  private async leads(botId: string, task: Task, brief: string): Promise<void> {
    const { bots } = this.host.stores;
    const bot = (await bots.bots()).find(({ id }) => id === botId);
    if (!bot) return;
    const at = this.now();
    const { runtimeId, model, modelProvider, reasoningEffort } = task.agentSettings;
    await bots.save('leads', {
      taskId: task.id, botId, state: 'LEADS', brief, noteIds: [], kind: EVERYTHING_ELSE, before: [], startMessageId: task.id, told: 0, repairs: 0, looks: [], createdAt: at, updatedAt: at,
      use: { agent: runtimeId ?? task.runtimeId, ...(model ? { model } : {}), ...(modelProvider ? { modelProvider } : {}), ...(reasoningEffort ? { effort: reasoningEffort } : {}), access: bot.access, by: 'DEFAULT', why: 'Your default', since: at }
    });
    await bots.log({ botId, taskId: task.id, repositoryId: task.repositoryId, at, kind: 'STARTED', words: oneLine(task.title, 200), note: 'Started' });
  }

  /**
   * Hands in what the person saved and started, once it serves. They read the file and said yes to all that it runs, which
   * counts as its review. What the start wrote beside it nobody read, so the bot settles that with the agent of the task.
   */
  private async handIn({ id, botId, about }: BotQuestion, taskId: string): Promise<void> {
    const { stores: { bots, tasks }, work } = this.host;
    const [lead, bot] = [await bots.get('leads', taskId), (await bots.bots()).find((candidate) => candidate.id === botId)];
    if (bot?.state !== 'ON' || lead?.state !== 'LEADS' || lead.botId !== botId || lead.deliver || !await work.servesFiles(taskId)) return;
    await work.refreshEvidence({ taskId });
    const all = await tasks.snapshot();
    const reading = readLead(all, lead, bot, undefined, this.now());
    if (!reading?.facts.change || !reading.diffArtifactId || reading.facts.run) return;
    const others = changedFiles(await tasks.readArtifact(reading.diffArtifactId)).map(({ path }) => path).filter((path) => !NAMES.some((name) => name === path));
    const name = `[[task:${shortName(await bots.shortId(botId, 't', taskId))}]]`;
    if (others.length) {
      const notice = `The preview that you needed runs in ${name}. Its start also changed ${counted(others.length, 'other file')}: ${others.slice(0, FILES_NAMED).map((path) => oneLine(path, 100)).join(', ')}. Write to the task what is to become of them, so that only what belongs to the preview is left, and hand it in then.`;
      await work.sendChatMessage({ taskId: bot.taskId, id: madeFrom(id, 'others'), text: 'A preview is set up' }, { wake: { notices: [notice], taskIds: [taskId] } });
      return;
    }
    const at = this.now();
    await bots.changeLead(taskId, (current) => ({ ...current, deliver: { through: 'MERGE', change: reading.facts.change!, at, read: true } }));
    const order = Math.max(0, ...all.chatMessages.filter(({ chatId }) => chatId === bot.taskId).map((message) => message.order));
    await bots.save('said', {
      id: madeFrom(id, 'works'), botId, afterOrder: order, at, text: `The preview works. Once its file is on the main branch, I look at ${pageName(about!.pages!.find(({ of }) => of.kind === 'PROJECT')!.path)}.`
    });
    this.host.changed({ botId, what: 'WORK' });
  }

  /** What can end a wait: the end of a download, a preview that serves, or a change that reached the default branch. */
  private hear(event: AppUpdateEvent): void {
    if (event.type === 'download.updated') {
      if ((event.payload as { id?: string }).id === DESIGN_BROWSER) this.browserMoved();
    } else if (this.setUps.size && ['preview.updated', 'git.updated', 'github.updated'].includes(event.type)) {
      this.moved ||= event.type === 'preview.updated';
      this.merged ||= event.type === 'github.updated';
      this.soon();
    }
  }

  private soon(ms = SOON_MS): void {
    const at = performance.now() + ms;
    // A new reason brings it nearer and never puts it off.
    if (this.closing.signal.aborted || at >= this.timerAt) return;
    clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timerAt = Infinity;
      void this.inTurn(() => this.settleSetUps()).catch((error: unknown) => this.host.log(`The set-up of a preview was not looked at: ${String(error)}`))
        .finally(() => { if (this.setUps.size) this.soon(SET_UP_LOOK_MS); });
    }, ms).unref();
  }

  private async settleSetUps(): Promise<void> {
    const [moved, merged] = [this.moved, this.merged];
    [this.moved, this.merged] = [false, false];
    /** What this pass read of the default branch of each project. */
    const there = new Map<string, boolean>();
    const onDefault = async (question: BotQuestion, repositoryId: string): Promise<boolean> => {
      const known = there.get(repositoryId);
      const fresh = !known && await this.asksHost(question, repositoryId, merged && known === undefined);
      const found = known === undefined || fresh ? await this.hasPreview(repositoryId, fresh) : known;
      there.set(repositoryId, found);
      return found;
    };
    for (const id of [...this.setUps.keys()]) {
      if (this.closing.signal.aborted) return;
      const question = await this.host.stores.bots.get('questions', id);
      if (question?.state !== 'OPEN' || !question.answer) this.setUps.delete(id);
      else if (this.host.now().getTime() - Date.parse(question.answer.at) >= SET_UP_MS) await this.save({ ...question, state: 'WITHDRAWN' });
      else {
        const pages = question.about?.pages ?? [];
        const can: PageOf[] = [];
        if (this.starts.has(id)) {
          this.moved ||= moved;
          continue;
        }
        for (const page of pages) if (page.of.kind === 'TASK' ? moved && await this.host.work.servesFiles(page.of.id) : await onDefault(question, page.of.id)) can.push(page);
        const project = can.filter(({ of }) => of.kind === 'PROJECT');
        const { preview } = question.about ?? {};
        if (moved && !project.length && preview?.step === 'SET_UP' && preview.taskId && pages.some(({ of }) => of.kind === 'PROJECT')) await this.handIn(question, preview.taskId);
        // That of a task runs already. The one of the project starts first, or asks for the yes to it, so that no turn finds only that.
        if (project.length) {
          this.moved ||= moved;
          this.run(question, project[0]!.of, '', (result) => this.setUpEnded(id, project, result));
        } else if (can.length) await this.done(question, 'The preview that you needed runs now.', can);
      }
    }
  }

  private async setUpEnded(id: string, pages: PageOf[], result: LookPreview): Promise<void> {
    const question = await this.host.stores.bots.get('questions', id);
    if (question?.state !== 'OPEN' || question.about?.preview?.step !== 'SET_UP') return;
    // What else is missing the bot finds with its look, and says it.
    if (result.kind !== 'NOT_YET' || result.why !== 'NOT_APPROVED') return this.done(question, 'The preview that you needed is there now.', pages);
    const { preview, ...card } = await this.startCard(question.botId, question.about.preview.repositoryId, pages[0]!, result);
    await this.save({ id: madeFrom(id, 'start'), botId: question.botId, waits: [], state: 'OPEN', createdAt: this.now(), ...card, about: { preview: preview!, pages } });
    await this.end(question, pages);
  }

  /** Whether the Git host is asked again: as often as about a pull request, from when the change went out, and at once where it told of one (`moved`). */
  private async asksHost({ answer, about }: BotQuestion, repositoryId: string, moved: boolean): Promise<boolean> {
    const { taskId } = about?.preview?.step === 'SET_UP' ? about.preview : {};
    const [now, lead] = [this.host.now().getTime(), taskId && await this.host.stores.bots.get('leads', taskId)];
    const out = Date.parse((lead && lead.deliver?.at) || answer!.at);
    if (!moved && now - (this.hostAsked.get(repositoryId) ?? 0) < askHostEvery(now - out, now - out < SOON_MERGED_MS)) return false;
    this.hostAsked.set(repositoryId, now);
    return true;
  }

  /** Whether the default branch of a project has a configuration for a preview. `fresh`: as its Git host has it. */
  private async hasPreview(repositoryId: string, fresh: boolean): Promise<boolean> {
    const { stores, work } = this.host;
    const folder = (await stores.tasks.snapshot()).repositories.find(({ id }) => id === repositoryId)?.path;
    try {
      const { commit } = await work.defaultTip(repositoryId, fresh).catch(() => work.defaultTip(repositoryId));
      return folder !== undefined && (await work.readGit(folder, ['ls-tree', '--name-only', commit, ...NAMES])).trim() !== '';
    } catch (error) {
      if (error instanceof UserFacingError) return false;
      throw error;
    }
  }

  // The end of a wait

  /** Calls the bot to the pages that can be opened now. */
  private async done(question: BotQuestion, because: string, pages = question.about?.pages ?? []): Promise<void> {
    try {
      await this.callToLook(question, because, pages);
      await this.end(question, pages);
    } catch (error) {
      // Its card stays, and the next reason calls it again. The other bots look meanwhile.
      this.host.log(`${question.botId} was not called to a page: ${String(error)}`);
    }
  }

  /** These pages wait no more. A card ends with the last of its own. */
  private end(question: BotQuestion, pages: readonly PageOf[]): Promise<void> {
    const left = (question.about?.pages ?? []).filter((page) => !pages.some(({ of, path }) => of.id === page.of.id && path === page.path));
    return this.save(left.length ? { ...question, about: { ...question.about, pages: left } } : { ...question, state: 'ANSWERED', answer: { index: 1, at: this.now() } });
  }

  /** The message has an id of its card and its pages, so one that went out as the app closed goes out once. */
  private async callToLook({ id, botId }: BotQuestion, because: string, wanted: readonly PageOf[]): Promise<void> {
    const { bots, tasks } = this.host.stores;
    const bot = (await bots.bots()).find((candidate) => candidate.id === botId);
    if (bot?.state !== 'ON') return;
    const all = await tasks.snapshot();
    const pages: string[] = [];
    for (const { of, path } of wanted) {
      const name = of.kind === 'TASK' ? all.tasks.find((task) => task.id === of.id)?.title : all.repositories.find((project) => project.id === of.id)?.name;
      if (name === undefined) continue;
      const kind = of.kind === 'TASK' ? 't' as const : 'p' as const;
      pages.push(`${oneLine(path, 500)} of [[${kind === 't' ? 'task' : 'project'}:${shortName(await bots.shortId(botId, kind, of.id))}]] "${oneLine(name, 100)}"`);
    }
    if (!pages.length) return;
    const notice = `${because} Look at ${pages.join(', and at ')} with look_at_page. The person waits for it: tell them with tell_person what you see.${wanted.some(({ of }) => of.kind === 'TASK') ? ' If the work is done and right, put its card under that with show_task, so that they have the next step.' : ''}`;
    await this.host.work.sendChatMessage({ taskId: bot.taskId, id: madeFrom(id, 'there', JSON.stringify(wanted)), text: 'A page can be opened' }, {
      wake: { notices: [notice], taskIds: wanted.flatMap(({ of }) => (of.kind === 'TASK' ? [of.id] : [])) }
    });
  }

  private async save({ answer, ...question }: Omit<BotQuestion, 'updatedAt'>): Promise<void> {
    await this.host.stores.bots.save('questions', { ...question, ...(answer ? { answer } : {}), updatedAt: this.now() });
    if (question.state !== 'OPEN') this.setUps.delete(question.id);
    this.host.changed({ botId: question.botId, what: 'QUESTION' });
  }

  /** One step after the other, so that a card that is read stays as it was until it is stored. */
  private inTurn<T>(step: () => Promise<T>): Promise<T> {
    const turn = this.work.then(step);
    this.work = turn.catch(() => undefined);
    return turn;
  }

  private now(): string {
    return this.host.now().toISOString();
  }
}

const pageName = (path: string): string => (path === '/' ? 'the start page' : oneLine(path, 100));

/** What a card means for the bot. The first sentence is the reason that the person reads in the step. */
function said(missing: string, asked: Asked, does: string): string {
  if (asked === 'DECLINED') return `${missing} The person said "Not now" to it, so leave it.`;
  return `${missing} ${asked === 'GOES_ON' ? 'It is on its way.' : `A card in this chat asks the person to ${does}, so don't ask them yourself.`} The app calls you once the page can be opened, and you look then.`;
}
