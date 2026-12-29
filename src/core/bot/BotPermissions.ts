import { randomUUID } from 'node:crypto';
import type { Bot, BotAct, BotPermission, LeadStage } from '../../shared/bot';
import { backSince, leftAt, wasAway, withSign } from '../../shared/botAlive';
import { isCardOpen, LONGEST_PERMISSION_MS } from '../../shared/botRights';
import { comingTime } from '../../shared/comingTime';
import type { GiveBotPermissionRequest } from '../../shared/host/operations/bots';
import type { BotOperations } from '../../shared/host/operations';
import { UserFacingError } from '../../shared/userFacingError';
import { awayFacts, projectsOf } from './awayFacts';
import { BotPart, type BotHost } from './BotHost';
import type { BotPages } from './BotPages';
import { workWhile } from './permissionWork';

const MINUTE = 60_000;
/** Where work goes on by itself. In every other stage it waits for the person, and the computer may sleep. */
const GOES_ON: readonly LeadStage[] = ['WORKS', 'REVIEWS', 'ASKS', 'LIMIT', 'CHECKS_RUN', 'CHECKS_FAILED', 'SENT_BACK'];
const ACT_WORDS: Record<BotAct, string> = { APPROVE: 'approve commands', PREVIEW: 'run previews', PUSH: 'push', MERGE: 'merge' };

/**
 * What the person allows a bot, and until when. Only their press gives a right. It ends at its time by the clock of
 * the computer, at once by their press, with the bot, and with an app that was away.
 */
export class BotPermissions extends BotPart {
  override readonly operations: Partial<BotOperations> = {
    askForAway: ({ botId }) => this.askForAway(botId),
    giveBotPermission: (input) => this.give(input),
    takeBackBotPermission: ({ id }) => this.takeBack(id)
  };
  private clock?: NodeJS.Timeout;
  /** An absence before this app began was one of the app, and any other one of the computer. */
  private readonly begunAt = this.now();
  private stopped = true;

  constructor(host: BotHost, private readonly pages: BotPages) {
    super(host);
  }

  override async start(): Promise<void> {
    this.stopped = false;
    await this.look();
  }

  override async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.clock);
  }

  override async off(): Promise<void> {
    await this.look();
  }

  /** The permission that holds now. One that is over ends here, so nobody after this takes it for given. */
  async given(botId: string): Promise<BotPermission | undefined> {
    const { bots } = this.host.stores;
    const [given] = await bots.list('permissions', { bot_id: botId, state: 'GIVEN' });
    if (!given) return undefined;
    const bot = (await bots.bots()).find(({ id }) => id === botId);
    const now = this.now();
    const signs = { ...bot, aliveAt: bot?.aliveAt ?? given.givenAt! };
    const back = backSince(signs, now);
    // An app that was away, closed or asleep, comes back without the right, whoever saw first that it is back.
    if (now < given.endsAt! && back <= given.givenAt!) return given;
    const left = back > given.givenAt! ? leftAt(signs, now) : undefined;
    // From then on nothing was done, also where its time came later.
    const lapsed = left !== undefined && left < given.endsAt! && left <= now;
    await this.end(given, { state: 'ENDED', ...(lapsed ? { endedAt: left > given.givenAt! ? left : given.givenAt!, endedBecause: wasAway({ aliveAt: left }, this.begunAt) && left < this.begunAt ? 'APP_CLOSED' : 'SLEPT' }
      : now < given.endsAt! ? { endedAt: back, endedBecause: 'APP_CLOSED' } : { endedAt: given.endsAt!, endedBecause: 'TIME' }) });
    return undefined;
  }

  /** Puts the card into the chat that asks for a right. It gives nothing: only the person's press does. A new card takes the place of an open one. */
  async ask(bot: Bot, { id, acts, repositoryIds, endsAt }: { id: string; acts: BotAct[]; repositoryIds: string[]; endsAt?: string }): Promise<BotPermission> {
    const { bots, database } = this.host.stores;
    const at = this.now();
    const asked: BotPermission = { id, botId: bot.id, acts, repositoryIds, askedAt: at, ...(endsAt ? { endsAt } : {}), state: 'ASKED' };
    await database.write(async () => {
      for (const old of await bots.list('permissions', { bot_id: bot.id, state: 'ASKED' })) await bots.save('permissions', { ...old, state: 'ENDED', endedAt: at });
      await bots.save('permissions', asked);
    });
    this.host.changed({ botId: bot.id, what: 'PERMISSION' });
    return asked;
  }

  /** Ends the given permission of a bot by the person's word. */
  async endNow(botId: string): Promise<void> {
    for (const given of await this.host.stores.bots.list('permissions', { bot_id: botId, state: 'GIVEN' })) {
      await this.end(given, { state: 'TAKEN_BACK', endedAt: this.now(), endedBecause: 'PERSON' });
    }
  }

  /** The person goes away. The card comes at once, without a model, with what they chose the last time. */
  private async askForAway(botId: string): Promise<void> {
    const { bots, tasks } = this.host.stores;
    const bot = await this.botAtWork(botId);
    const known = await bots.list('permissions', { bot_id: botId });
    if (known.some((one) => isCardOpen(one, this.now()))) return;
    const all = await tasks.snapshot();
    const projects = projectsOf(bot, all).map(({ id }) => id);
    const { acts } = awayFacts(bot, [], all, []);
    const last = known.filter(({ givenAt }) => givenAt).sort((left, right) => left.givenAt!.localeCompare(right.givenAt!)).at(-1);
    const again = <T>(now: readonly T[], before: readonly T[] | undefined) => {
      const kept = now.filter((one) => before?.includes(one));
      return kept.length ? kept : [...now];
    };
    await this.ask(bot, { id: randomUUID(), acts: again(acts, last?.acts), repositoryIds: again(projects, last?.repositoryIds), ...(last?.endsAt ? { endsAt: sameTime(last.endsAt, this.host.now()) } : {}) });
  }

  /** The person's press. It gives exactly what the card showed, and takes the place of what was given before. */
  private async give({ id, acts, repositoryIds, endsAt }: GiveBotPermissionRequest): Promise<void> {
    const { bots, database, tasks } = this.host.stores;
    const all = await tasks.snapshot();
    const now = this.now();
    const same = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((one) => right.includes(one));
    const botId = await database.write(async () => {
      const asked = await bots.get('permissions', id);
      if (asked?.state === 'GIVEN' && same(asked.acts, acts) && same(asked.repositoryIds, repositoryIds) && asked.endsAt === endsAt) return undefined;
      if (!asked || !isCardOpen(asked, now)) throw new UserFacingError('This card is not open any more.');
      const bot = await this.botAtWork(asked.botId);
      const own = projectsOf(bot, all);
      if (!acts.length || new Set(acts).size !== acts.length) throw new UserFacingError('Choose what the bot may do.');
      if (!repositoryIds.length || repositoryIds.some((project) => !own.some((known) => known.id === project))) throw new UserFacingError('Choose one of the bot’s projects.');
      if (endsAt <= now) throw new UserFacingError('This time is over. Choose another one.');
      if (Date.parse(endsAt) - Date.parse(now) > LONGEST_PERMISSION_MS) throw new UserFacingError('A permission lasts 72 hours at most.');
      for (const old of await bots.list('permissions', { bot_id: bot.id, state: 'GIVEN' })) await bots.save('permissions', { ...old, state: 'ENDED', endedAt: now, endedBecause: 'PERSON' });
      await bots.save('permissions', { ...asked, acts, repositoryIds, endsAt, givenAt: now, state: 'GIVEN' });
      await bots.change(bot.id, (current) => withSign(current, now));
      const names = own.filter((project) => repositoryIds.includes(project.id)).map(({ name }) => name);
      await bots.log({ botId: bot.id, at: now, kind: 'PERMISSION', words: `Allowed until ${comingTime(endsAt, this.host.now().getTime())}`, note: [...acts.map((act) => ACT_WORDS[act]), ...names].join(', ').slice(0, 4_000) });
      return bot.id;
    });
    if (!botId) return;
    this.host.changed({ botId, what: 'PERMISSION' });
    await this.look();
  }

  /** "Nothing" on the card, or "End now" of what was given. */
  private async takeBack(id: string): Promise<void> {
    const { bots } = this.host.stores;
    const permission = await bots.get('permissions', id);
    if (!permission) throw new UserFacingError('This permission is gone.');
    if (permission.state === 'ASKED') await this.end(permission, { state: 'REFUSED', endedAt: this.now(), endedBecause: 'PERSON' });
    if (permission.state === 'GIVEN') await this.end(permission, { state: 'TAKEN_BACK', endedAt: this.now(), endedBecause: 'PERSON' });
  }

  private async end(known: BotPermission, how: Pick<BotPermission, 'state' | 'endedAt' | 'endedBecause'>): Promise<void> {
    const { bots, database } = this.host.stores;
    const ended = await database.write(async () => {
      const permission = await bots.get('permissions', known.id);
      if (permission?.state !== known.state) return false;
      await bots.save('permissions', { ...permission, ...how });
      // The bot hears of an end that nobody pressed for, where something was done under it.
      const { merged, opened, pushed } = await workWhile(bots, { ...permission, ...how });
      if (how.state === 'ENDED' && merged + opened + pushed > 0) {
        await bots.change(known.botId, (bot) => ({ ...bot, news: [...bot.news ?? [], { kind: 'PERMISSION', id: known.id }] }));
      }
      if (how.state === 'TAKEN_BACK') await bots.log({ botId: known.botId, at: how.endedAt!, kind: 'PERMISSION', words: 'You ended the permission' });
      return true;
    });
    if (!ended) return;
    this.host.changed({ botId: known.botId, what: 'PERMISSION' });
    if (known.state === 'GIVEN') await this.look();
  }

  /**
   * Compares the clock with every given permission, and says whether the computer has to stay awake. It looks again within a minute as long as something is given, and not at all otherwise.
   */
  private async look(): Promise<void> {
    clearTimeout(this.clock);
    const { bots } = this.host.stores;
    let [next, goesOn] = [Infinity, false];
    for (const { id, state } of await bots.bots()) {
      const given = state === 'ON' ? await this.given(id) : undefined;
      if (!given) continue;
      next = Math.min(next, MINUTE, Math.max(0, Date.parse(given.endsAt!) - this.host.now().getTime()));
      const { needs = [], now = [] } = (await this.pages.getBot({ botId: id }))?.work ?? {};
      goesOn ||= [...now, ...needs].some(({ stage }) => GOES_ON.includes(stage));
    }
    this.host.keepAwake(goesOn);
    if (this.stopped || next === Infinity) return;
    clearTimeout(this.clock);
    this.clock = setTimeout(() => void this.look().catch((error: unknown) => this.host.log(`The permissions were not looked at: ${String(error)}`)), next);
    this.clock.unref();
  }

  private async botAtWork(botId: string): Promise<Bot> {
    const bot = (await this.host.stores.bots.bots()).find(({ id }) => id === botId);
    if (bot?.state !== 'ON') throw new UserFacingError(bot ? `${bot.name} is off.` : 'This bot is gone.');
    return bot;
  }

  private now(): string {
    return this.host.now().toISOString();
  }
}

/** The next time that the clock shows what it showed then. */
function sameTime(then: string, now: Date): string {
  const before = new Date(then);
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), before.getHours(), before.getMinutes());
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.toISOString();
}
