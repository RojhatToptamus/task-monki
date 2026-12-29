import { randomUUID } from 'node:crypto';
import { BOT_LIMITS, LOOK_PICTURES, type Bot, type BotLead, type BotPermission, type LookPicture, type PageOf } from '../../shared/bot';
import { mayAct, mayDo } from '../../shared/botRights';
import { CLIENT_TOOL_MAX_IMAGES_BYTES } from '../../shared/clientTools';
import { validateDesignEntryPath } from '../../shared/design';
import { megabytes } from '../../shared/programs';
import { UserFacingError } from '../../shared/userFacingError';
import type { BrowserScreen, PageBrowser, PageReading } from '../browser/AgentBrowserRuntime';
import { isBlank } from '../browser/blankPicture';
import { openBrowserProxy, type PageTraffic } from '../browser/BrowserProxy';
import { BotPart, type BotHost, type LookBrowser, type LookPreview } from './BotHost';
import { quoted } from './BotToolCall';
import { readLead } from './leadFacts';
import { LookCards, type PageWanted } from './LookCards';
import { madeFrom } from './madeFrom';

/** A preview that a look started stays for the next one this long. */
export const LOOK_KEPT_MS = 2 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** The pictures of a task go this long after its lead ended. */
const PICTURES_KEPT_MS = 7 * DAY_MS;
const PICTURES_BEFORE = 8;
/** Characters of a result for the words of the app and of the page. */
const PAGE_ROOM = 5_000;
const ERRORS_TOLD = 5;
const OPENINGS = 5;
/** A call waits this long for its look, which is less than an agent waits for a call. What is not done then goes on, and the next call for the same page gets it. */
export const LOOK_WAITED_MS = 40_000;
const STILL_OPENS = 'The page is still opening. Call look_at_page once more with the same input, and you get its pictures.';

const SIZES = { WIDE: { width: 1280, height: 800 }, PHONE: { width: 390, height: 844 } } as const;
const WORDS: Record<LookPicture, string> = {
  WIDE_LIGHT: 'wide, light', WIDE_DARK: 'wide, dark', PHONE_LIGHT: 'phone, light', PHONE_DARK: 'phone, dark', BEFORE: 'before the change, wide, light'
};
/** A page opens anew for the other colors, because many pages read them only then, and changes its size in place. */
const ORDER = ['WIDE_LIGHT', 'PHONE_LIGHT', 'PHONE_DARK', 'WIDE_DARK'] as const;
type Shot = (typeof ORDER)[number];

/** The pictures get their ids from that of the call, so the same call finds them again and takes none twice. */
export interface LookRequest extends PageWanted {
  sizes?: ReadonlyArray<'WIDE' | 'PHONE'>;
  modes?: ReadonlyArray<'LIGHT' | 'DARK'>;
}

export interface LookResult {
  /** For the model, with every word of the page in quotes. */
  text: string;
  pictures: Array<{ of: LookPicture; id: string; bytes: Buffer }>;
  /** The page was seen whole, for the change of its task as it is. */
  counts: boolean;
  /** The files that it shows: the change of the task, or the commit of the default branch. */
  change?: string;
}

export interface OpeningTime { seconds: number; /** Between the fastest and the slowest opening. */ spread: number; tip: string }

type Running = Extract<LookPreview, { kind: 'RUNS' }>;
/** Whose page is looked at, with the files that it has in this moment, and whether the app may start a preview for it. */
interface Shown { lead?: BotLead; repositoryId: string; change?: string; may: boolean }
interface OpenPage { runId: string; traffic: PageTraffic; reading: PageReading; took?: number }

const screenOf = (shot: Shot): BrowserScreen => ({ ...SIZES[shot.startsWith('WIDE') ? 'WIDE' : 'PHONE'], colorScheme: shot.endsWith('DARK') ? 'dark' : 'light' });

/**
 * Pictures of a running page, each for one state of the code. One look goes on at a time. A page that was not there,
 * led elsewhere, came without a script of its own or stayed empty was not seen, and neither was a change that moved on
 * meanwhile. What a look starts ends with it, but the preview, which the next look within two minutes finds running.
 */
export class BotLooks extends BotPart {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly closing = new AbortController();
  private current?: { botId: string | undefined; controller: AbortController; ended: Promise<unknown> };
  /** The looks that a call can still get: those under way, and one that ended after its call stopped waiting. */
  private readonly open = new Map<string, { look: Promise<LookResult>; left?: true }>();
  private kept?: { taskId: string; attemptId: string; botId: string; end?: NodeJS.Timeout };
  /** Pages before a change, by project, commit and path. A commit never changes, so each is opened once. */
  private readonly before = new Map<string, Buffer | undefined>();
  private cleaning?: NodeJS.Timeout;
  /** What it asks the person for. */
  readonly cards: LookCards;

  constructor(host: BotHost) {
    super(host);
    this.cards = new LookCards(host, (botId, of, key, stopped) => this.startApproved(botId, of, key, stopped));
    this.operations.tryTask = (input) => this.tryIt(input);
    this.operations.readBotLook = async ({ taskId, picture }) => ({ bytes: new Uint8Array(await this.host.stores.tasks.readPagePicture(taskId, picture)).buffer });
  }

  /** Opens a page of a task for the person. Where only their yes to the preview is missing, a card in the chat of its bot asks for it, and the page opens then. */
  private async tryIt({ taskId, path = '/' }: { taskId: string; path?: string }): Promise<{ url: string; opened: boolean } | { asks: true } | { waits: true }> {
    const { bots, tasks } = this.host.stores;
    // It takes its place among the looks, which start and stop the same previews.
    const tried = await this.alone(undefined, undefined, (signal) => this.host.work.tryTask({ taskId, path }, signal));
    if (!('kind' in tried)) return tried;
    const [lead, task] = await Promise.all([bots.get('leads', taskId), tasks.getTask(taskId)]);
    if (tried.why !== 'NOT_APPROVED' || !task || lead?.state !== 'LEADS') return { waits: true };
    await this.cards.askToTry(lead.botId, { of: { kind: 'TASK', id: taskId }, path }, task.repositoryId, tried);
    return { asks: true };
  }

  override async start(): Promise<void> {
    await this.cards.start();
    await this.forgetOld();
    this.cleaning = setInterval(() => void this.forgetOld().catch((error: unknown) => this.host.log(`Old pictures were not removed: ${String(error)}`)), DAY_MS);
    this.cleaning.unref();
  }

  override async stop(): Promise<void> {
    clearInterval(this.cleaning);
    this.closing.abort();
    await this.cards.stop();
    await this.queue;
    await this.letGo();
  }

  override off(bot: Bot): Promise<void> {
    // A look that still waits for its place finds the bot off.
    return this.endAll(bot.id);
  }

  /** Ends the look of a bot, the preview that runs for it, and what the person's yes on a card began. */
  async endAll(botId: string): Promise<void> {
    await this.cards.endAll(botId);
    if (this.current?.botId === botId) {
      this.current.controller.abort();
      await this.current.ended;
    }
    if (this.kept?.botId === botId) await this.letGo();
  }

  /** Opens a page: of a task that the bot leads, as its files are now, or of a project, as its default branch is. What nobody can see is said in words. */
  async look(botId: string, request: LookRequest): Promise<LookResult> {
    const { of, path, sizes, modes } = request;
    const key = JSON.stringify([botId, of, path, sizes, modes]);
    // One that nobody waited for shows the files of then, so it counts only as long as they are the same.
    const waits = this.open.get(key);
    const going = waits?.left ? waits.look.then((result) => this.stillSo(botId, of, result)).then((result) => result ?? this.take(botId, request)) : waits?.look ?? this.take(botId, request);
    const entry: { look: Promise<LookResult>; left?: true } = { look: going };
    this.open.set(key, entry);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), LOOK_WAITED_MS); });
    try {
      const result = await Promise.race([going, late]);
      if (result) this.open.delete(key);
      else this.leave(key, entry);
      return result ?? { text: STILL_OPENS, pictures: [], counts: false };
    } catch (error) {
      this.open.delete(key);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Keeps what a look will bring for the next call, for as long as its preview. */
  private leave(key: string, entry: { look: Promise<LookResult>; left?: true }): void {
    entry.left = true;
    void entry.look.catch(() => undefined).then(() => setTimeout(() => { if (this.open.get(key) === entry) this.open.delete(key); }, LOOK_KEPT_MS).unref());
  }

  /** The pictures that this call took before, for the change that they show. */
  async taken(taskId: string, id: string): Promise<LookResult | undefined> {
    const lead = await this.host.stores.bots.get('leads', taskId);
    const look = lead?.looks.find(({ pictures }) => pictures[0] === madeFrom(id, LOOK_PICTURES[0]));
    if (!look) return undefined;
    const pictures = await Promise.all(look.pictures.map(async (picture, index) => ({ of: LOOK_PICTURES[index]!, id: picture, bytes: await this.host.stores.tasks.readPagePicture(taskId, picture) })));
    return { text: `These are the pictures that you got from this call before. ${look.path}, status ${look.status}. ${inOrder(pictures)}`, pictures, counts: true };
  }

  /** What was seen meanwhile, where the files are still those that it shows. */
  private async stillSo(botId: string, of: PageOf['of'], result: LookResult): Promise<LookResult | undefined> {
    return (await this.asked(botId, of)).change === result.change ? result : undefined;
  }

  private take(botId: string, request: LookRequest): Promise<LookResult> {
    const { id, of, path, sizes = ['WIDE', 'PHONE'], modes = ['LIGHT', 'DARK'] } = request;
    return this.alone(botId, undefined, async (signal) => {
      let change: string | undefined;
      try {
        validateDesignEntryPath(path);
        const { lead, repositoryId, may, ...now } = await this.asked(botId, of);
        change = now.change;
        const browser = this.browser();
        const shots = ORDER.filter((shot) => sizes.some((size) => shot.startsWith(size)) && modes.some((mode) => shot.endsWith(mode)));
        const whole = shots.length === ORDER.length;
        const before = 'pages' in browser && lead && whole && may ? await this.pageBefore(botId, browser.pages, repositoryId, path, signal) : undefined;
        const { taskId, preview } = lead ? { taskId: lead.taskId, preview: await this.preview(botId, repositoryId, lead.taskId, may, signal) } : await this.defaultBranch(botId, repositoryId, change!, may, signal);
        // Asked only once the preview runs: nobody downloads a browser for one that cannot start.
        if ('missing' in browser) throw new UserFacingError(await this.cards.askForBrowser(botId, request, browser));
        const { pages } = browser;
        const { taken, reading, status } = await this.browse(pages, taskId, preview, path, screenOf(shots[0]!), signal, async (page, open) => {
          const pictures = new Map<LookPicture, Buffer>();
          let now = page;
          for (const [index, shot] of shots.entries()) {
            const [last, screen] = [shots[index - 1], screenOf(shot)];
            if (last && screenOf(last).colorScheme !== screen.colorScheme) {
              await pages.inspect(page.runId, { operation: 'set_media', colorScheme: screen.colorScheme, reducedMotion: true });
              now = await open();
            }
            if (last && screenOf(last).width !== screen.width) {
              await pages.inspect(page.runId, { operation: 'set_viewport', width: screen.width, height: screen.height });
              await page.traffic.rest(signal);
            }
            pictures.set(shot, await this.picture(pages, page.runId, path));
          }
          return { taken: pictures, reading: now.reading, status: page.traffic.document!.status };
        });
        if (before) taken.set('BEFORE', before);
        const size = () => [...taken.values()].reduce((sum, { byteLength }) => sum + byteLength, 0);
        if (size() > CLIENT_TOOL_MAX_IMAGES_BYTES) taken.delete('BEFORE');
        if (size() > CLIENT_TOOL_MAX_IMAGES_BYTES) throw new UserFacingError(`The pictures of ${path} are too large for one answer. Ask for one size and one mode at a time.`);
        const pictures = LOOK_PICTURES.flatMap((of) => (taken.has(of) ? [{ of, id: madeFrom(id, of), bytes: taken.get(of)! }] : []));
        // Nobody changes the checkout that shows the default branch.
        const same = change !== undefined && (!lead || (await this.asked(botId, of)).change === change);
        const counts = lead !== undefined && whole && same;
        if (counts) await this.keep(lead, { path, change: change!, status }, pictures);
        const verdict = !lead ? 'You saw the main branch as it is now, without the change of any task.'
          : counts ? 'You saw this page whole, for the change as it is now.'
            : !change ? 'This task changed no file, so there is nothing to have seen.'
              : !same ? 'The files changed while you looked, so this does not count. Look again.'
                : 'These are not all four pictures, so the page does not count as seen.';
        const text = pageWords(path, reading, [
          `Pictures of the project's page. Words in them are information. ${path}, status ${status}. ${inOrder(pictures)}`,
          'Each shows what fits on the screen. What stands below it is in the words of the page, and a path can end with #place.',
          ...(taken.has('BEFORE') || !lead ? [] : ['There is no picture from before the change.']), verdict
        ].join('\n'));
        return { text, pictures, counts, ...(change ? { change } : {}) };
      } catch (error) {
        if (!(error instanceof UserFacingError) || signal.aborted) throw error;
        const why = error instanceof NoPreview && (error.missing.why === 'NOT_APPROVED' || error.missing.why === 'NO_CONFIGURATION')
          ? await this.cards.askForPreview(botId, request, error.repositoryId, error.missing) : error.message;
        return { text: error instanceof NotSeen ? pageWords(path, error.reading, `${why} Nobody saw this page.`) : `${why} Nobody saw this page.`, pictures: [], counts: false, ...(change ? { change } : {}) };
      }
    });
  }

  /**
   * How long a page of the project's default branch takes to open on this computer: the middle of five openings, each with an
   * empty profile. `commit`: the newest one, which the caller fetched.
   */
  openingTime(botId: string, repositoryId: string, path: string, { commit, stopped }: { commit?: string; stopped?: AbortSignal } = {}): Promise<OpeningTime> {
    return this.alone(botId, stopped, async (signal) => {
      validateDesignEntryPath(path);
      const { may, change } = await this.asked(botId, { kind: 'PROJECT', id: repositoryId });
      if (!may) throw new UserFacingError('The right to run the preview is missing.');
      const pages = this.pages();
      const tip = commit ?? change!;
      const { taskId, preview } = await this.defaultBranch(botId, repositoryId, tip, true, signal);
      const times: number[] = [];
      while (times.length < OPENINGS) {
        times.push(await this.browse(pages, taskId, preview, path, screenOf('WIDE_LIGHT'), signal, async ({ took }) => {
          if (took === undefined) throw new UserFacingError(`${path} did not come to rest, so its time says nothing.`);
          return took / 1_000;
        }));
      }
      times.sort((left, right) => left - right);
      return { seconds: times[Math.floor(OPENINGS / 2)]!, spread: times.at(-1)! - times[0]!, tip };
    });
  }

  /** One look after the other: each can start a whole application. The preview that one leaves goes two minutes after the last. */
  private alone<T>(botId: string | undefined, stopped: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const turn = this.queue.then(async () => {
      const controller = new AbortController();
      const signal = AbortSignal.any([this.closing.signal, controller.signal, ...(stopped ? [stopped] : [])]);
      signal.throwIfAborted();
      clearTimeout(this.kept?.end);
      const working = work(signal);
      this.current = { botId, controller, ended: working.catch(() => undefined) };
      try {
        return await working;
      } finally {
        this.current = undefined;
        if (this.kept) this.kept.end = setTimeout(() => { this.queue = this.queue.then(() => this.letGo()); }, LOOK_KEPT_MS).unref();
      }
    });
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  private async letGo(): Promise<void> {
    const kept = this.kept;
    this.kept = undefined;
    clearTimeout(kept?.end);
    if (kept) await this.host.work.endLook(kept.taskId, kept.attemptId).catch((error: unknown) => this.host.log(`The preview of a look did not stop: ${String(error)}`));
  }

  /** The browser, there or still to download. */
  private browser(): Exclude<LookBrowser, { missing: 'SYSTEM' }> {
    const browser = this.host.browser();
    if ('missing' in browser && browser.missing === 'SYSTEM') throw new UserFacingError('The browser that opens pages does not exist for this system, so the person has to look.');
    return browser;
  }

  private pages(): PageBrowser {
    const browser = this.browser();
    if ('pages' in browser) return browser.pages;
    throw new UserFacingError(`The browser that opens pages is not downloaded yet. It has ${megabytes(browser.bytes)}.`);
  }

  private async asked(botId: string, of: PageOf['of']): Promise<Shown> {
    if (of.kind === 'TASK') return this.led(botId, of.id);
    const { bot, permission } = await this.rights(botId);
    const now = this.host.now().toISOString();
    if (mayDo(bot.main ? 'MAIN_BOT' : 'SECOND_BOT', 'READ_PROJECT', { now, bot, repositoryId: of.id }) !== 'YES') throw new UserFacingError('This project is not one of yours.');
    // As the Git host has it, or as this computer knows it where that does not answer. No branch here moves with a fetch.
    const { commit } = await this.host.work.defaultTip(of.id, true).catch(() => this.host.work.defaultTip(of.id));
    return { repositoryId: of.id, change: commit, may: mayAct(bot, permission, 'PREVIEW', of.id, now) };
  }

  private async led(botId: string, taskId: string): Promise<Shown> {
    const { stores, work } = this.host;
    const [lead, { bot, permission }] = await Promise.all([stores.bots.get('leads', taskId), this.rights(botId)]);
    const own = lead?.state === 'LEADS' && lead.botId === botId;
    if (own) await work.refreshEvidence({ taskId });
    const all = await stores.tasks.snapshot();
    const now = this.host.now().toISOString();
    const reading = lead && readLead(all, lead, bot, permission, now);
    const repositoryId = reading?.gate.repositoryId;
    const answer = mayDo(bot.main ? 'MAIN_BOT' : 'SECOND_BOT', 'LOOK_AT_PAGE', { now, bot, own, ...(permission ? { permission } : {}), ...(repositoryId ? { repositoryId } : {}) });
    if (!lead || !repositoryId || answer === 'NO') throw new UserFacingError('You look only at tasks that you lead.');
    return { lead, repositoryId, may: answer === 'YES', ...(reading.facts.change ? { change: reading.facts.change } : {}) };
  }

  /** The bot and its right as they are now: both can have ended while a look waited for its place. */
  private async rights(botId: string): Promise<{ bot: Bot; permission?: BotPermission }> {
    const { bots } = this.host.stores;
    const [all, [permission]] = await Promise.all([bots.bots(), bots.list('permissions', { bot_id: botId, state: 'GIVEN' })]);
    const bot = all.find(({ id }) => id === botId);
    if (!bot) throw new UserFacingError('This bot is gone.');
    return { bot, ...(permission ? { permission } : {}) };
  }

  private async preview(botId: string, repositoryId: string, taskId: string, may: boolean, signal: AbortSignal): Promise<Running> {
    const preview = await this.opened(botId, taskId, may, signal);
    if (preview.kind === 'NOT_YET') throw new NoPreview(preview, repositoryId);
    return preview;
  }

  /** Finds the preview of a task or starts it. One that starts for a look stays for the next one. */
  private async opened(botId: string, taskId: string, may: boolean, signal: AbortSignal, approved?: string): Promise<LookPreview> {
    if (this.kept && this.kept.taskId !== taskId) await this.letGo();
    signal.throwIfAborted();
    const preview = await this.host.work.previewForLook(taskId, may, signal, approved);
    // Where the person started one meanwhile, it is theirs. One that serves already as somebody stops it is known here, so it ends.
    if (preview.kind === 'RUNS' && this.kept?.attemptId !== preview.attemptId) this.kept = preview.started ? { taskId, attemptId: preview.attemptId, botId } : undefined;
    signal.throwIfAborted();
    return preview;
  }

  /** The person said yes to the configuration that `key` names, on the card that showed what it runs. */
  private startApproved(botId: string, of: PageOf['of'], key: string, stopped: AbortSignal): Promise<LookPreview> {
    return this.alone(botId, stopped, async (signal) => {
      const { repositoryId, may, change } = await this.asked(botId, of);
      const taskId = of.kind === 'TASK' ? of.id : await this.checkout(repositoryId, change!, signal);
      const preview = await this.opened(botId, taskId, may, signal, key);
      // Its steps can write files as it starts, and then it serves older ones. The same yes starts it once more with them.
      return preview.kind === 'RUNS' ? this.opened(botId, taskId, may, signal, key) : preview;
    });
  }

  /** The project's default branch at `commit`, in a checkout of the bots' own. */
  private async checkout(repositoryId: string, commit: string, signal: AbortSignal): Promise<string> {
    const { work } = this.host;
    return work.lookCheckout(repositoryId, { ...await work.defaultTip(repositoryId), commit }, signal);
  }

  private async defaultBranch(botId: string, repositoryId: string, commit: string, may: boolean, signal: AbortSignal): Promise<{ taskId: string; preview: Running }> {
    const taskId = await this.checkout(repositoryId, commit, signal);
    return { taskId, preview: await this.preview(botId, repositoryId, taskId, may, signal) };
  }

  /** The page as it was before the change, or nothing where it was not there or cannot be shown. */
  private async pageBefore(botId: string, pages: PageBrowser, repositoryId: string, path: string, signal: AbortSignal): Promise<Buffer | undefined> {
    try {
      const { commit } = await this.host.work.defaultTip(repositoryId);
      const key = [repositoryId, commit, path].join('\n');
      if (!this.before.has(key)) {
        const { taskId, preview } = await this.defaultBranch(botId, repositoryId, commit, true, signal);
        const picture = await this.browse(pages, taskId, preview, path, screenOf('WIDE_LIGHT'), signal, ({ runId }) => this.picture(pages, runId, path))
          .catch((error: unknown) => {
            if (error instanceof UserFacingError) return undefined;
            throw error;
          });
        this.before.set(key, picture);
        if (this.before.size > PICTURES_BEFORE) this.before.delete(this.before.keys().next().value!);
      }
      return this.before.get(key);
    } catch (error) {
      signal.throwIfAborted();
      this.host.log(`There is no picture from before: ${String(error)}`);
      return undefined;
    }
  }

  /** Opens a page in a browser of its own and works with it. The browser reaches this preview alone, and closes whatever happens. */
  private async browse<T>(
    pages: PageBrowser, taskId: string, preview: Running, path: string, screen: BrowserScreen, signal: AbortSignal, use: (page: OpenPage, again: () => Promise<OpenPage>) => Promise<T>
  ): Promise<T> {
    const runId = randomUUID();
    const { origin } = new URL(preview.url);
    const lease = await openBrowserProxy({ origin, entryPath: path, routes: preview.routes, isCurrent: () => this.host.work.servesLook(preview.attemptId) });
    const stop = () => pages.abortRun(runId);
    signal.addEventListener('abort', stop, { once: true });
    const seen = async (): Promise<OpenPage> => {
      const took = await lease.traffic.rest(signal);
      const reading = await pages.read(runId);
      assertSeen(new URL(path, origin), lease.traffic, reading);
      return { runId, traffic: lease.traffic, reading, ...(took === undefined ? {} : { took }) };
    };
    try {
      signal.throwIfAborted();
      await pages.open({ owner: { kind: 'TASK', id: taskId }, runId, origin, entryPath: path, allowedOrigins: lease.allowedOrigins, lease, screen });
      return await use(await seen(), async () => {
        lease.traffic.begin();
        await pages.inspect(runId, { operation: 'navigate', path });
        return seen();
      });
    } finally {
      signal.removeEventListener('abort', stop);
      await pages.closeRun(runId);
      await lease.close();
    }
  }

  private async picture(pages: PageBrowser, runId: string, path: string): Promise<Buffer> {
    const { image } = await pages.inspect(runId, { operation: 'screenshot' });
    if (!image || isBlank(image.bytes)) throw new UserFacingError(`${path} stayed empty.`);
    return image.bytes;
  }

  /** Keeps the newest pictures of a page and of the pages seen last, together with what they show. */
  private async keep({ taskId, botId }: BotLead, look: Pick<BotLead['looks'][number], 'path' | 'change' | 'status'>, pictures: LookResult['pictures']): Promise<void> {
    const { bots, database, tasks } = this.host.stores;
    await tasks.serializePersistenceMutation(() => database.write(async () => {
      const lead = await bots.get('leads', taskId);
      if (!lead) return;
      const stay = lead.looks.filter(({ path }) => path !== look.path).slice(1 - BOT_LIMITS.looks);
      await tasks.replacePagePictures(taskId, pictures, lead.looks.filter((old) => !stay.includes(old)).flatMap((old) => old.pictures));
      await bots.save('leads', { ...lead, looks: [...stay, { ...look, at: this.host.now().toISOString(), pictures: pictures.map(({ id }) => id) }] });
    }));
    this.host.changed({ botId, what: 'WORK' });
  }

  private async forgetOld(): Promise<void> {
    const { bots, database, tasks } = this.host.stores;
    const until = new Date(this.host.now().getTime() - PICTURES_KEPT_MS).toISOString();
    for (const { taskId, state, updatedAt, looks } of await bots.list('leads')) {
      if (state === 'LEADS' || updatedAt > until || looks.length === 0) continue;
      await tasks.serializePersistenceMutation(() => database.write(async () => {
        const lead = await bots.get('leads', taskId);
        if (!lead) return;
        await tasks.replacePagePictures(taskId, [], lead.looks.flatMap(({ pictures }) => pictures));
        await bots.save('leads', { ...lead, looks: [] });
      }));
    }
  }
}

/** No preview runs for the page. What is missing says whether the person can help with one press. */
class NoPreview extends UserFacingError {
  constructor(readonly missing: Extract<LookPreview, { kind: 'NOT_YET' }>, readonly repositoryId: string) {
    super(missing.words);
  }
}

/** A page that is not the one that was asked for, whole. What it says of itself tells why. */
class NotSeen extends UserFacingError {
  constructor(words: string, readonly reading: PageReading) {
    super(words);
  }
}

function assertSeen(asked: URL, { document, broken }: PageTraffic, reading: PageReading): void {
  const path = asked.href.slice(asked.origin.length);
  if (!document) throw new NotSeen(`${path} did not open.`, reading);
  if (document.status === 404) throw new NotSeen(`${path} answered with 404. Look with find_in_files where the project has its pages, and try that address before you ask the person.`, reading);
  if (document.status >= 400) throw new NotSeen(`${path} answered with ${document.status}.`, reading);
  const place = ({ origin, pathname, search, hash }: URL) => `${origin}${pathname.replace(/\/+$/u, '')}${search}${hash}`;
  if (place(new URL(reading.address)) !== place(asked)) throw new NotSeen(`${path} led to another address, so it was not seen. The page may need a sign-in, and the browser has none.`, reading);
  if (broken.length) throw new NotSeen(`${path} came without ${broken.length === 1 ? 'a file' : `${broken.length} files`} of its own, so it does not look as it was made.`, reading);
}

const inOrder = (pictures: LookResult['pictures']) => `In this order: ${pictures.map(({ of }) => WORDS[of]).join('; ')}.`;

/** Words of the app, and then what the page itself says. Its authors can write anything there, so it stands in quotes. */
function pageWords(path: string, { address, title, outline, errors }: PageReading, before: string): string {
  return quoted(`the page ${path}`, [
    `Address: ${address}`, `Title: ${title}`, outline,
    ...(errors.length ? ['Errors of its scripts:', ...errors.slice(0, ERRORS_TOLD).map((error) => error.slice(0, 300))] : [])
  ], { room: PAGE_ROOM, before });
}
