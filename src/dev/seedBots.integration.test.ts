import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BotPages } from '../core/bot/BotPages';
import { LeadReader } from '../core/bot/leadFacts';
import { ApplicationPersistence } from '../core/storage/sqlite/ApplicationPersistence';
import type { BotPage, BotWork, BotWorkRow } from '../shared/bot';
import { runningOf } from '../shared/botWork';
import { BOT_SEEDS, seedBots, type BotSeedProfile } from './seedBots';

/** Where the led tasks of each seed stand: what needs the person, what goes on, what waits, what ended today. */
const STAGES: Record<string, Partial<Record<keyof BotWork, string[]>>> = {
  'bot-new': {}, 'bot-first': {}, 'bot-quiet': {}, 'bot-no-agent': {}, 'bot-no-project': {}, 'bot-open-work': {},
  'bot-no-host': { needs: ['READY'] },
  'bot-minute': { now: ['REVIEWS', 'WORKS', 'CHECKS_FAILED', 'WORKS'] },
  'bot-life': { now: ['WORKS'], today: ['MERGED'] },
  'bot-working': { now: ['WORKS', 'WORKS', 'REVIEWS', 'WORKS'], next: ['WAITS_FOR_TASK', 'WAITS_FOR_TASK'], today: ['MERGED'] },
  'bot-asks': { needs: ['ASKS'], now: ['WORKS', 'WORKS'], next: ['WAITS_FOR_TASK', 'WAITS_FOR_TASK'], today: ['MERGED', 'MERGED'] },
  'bot-push': { needs: ['READY'] },
  'bot-command': { needs: ['NEEDS_APPROVAL'], now: ['WORKS'] },
  'bot-away': { now: ['WORKS', 'REVIEWS'] },
  'bot-seen': { needs: ['CAN_MERGE'] },
  'bot-shown': { needs: ['CAN_MERGE'], today: ['MERGED'] },
  'bot-unseen': { needs: ['CAN_MERGE'] },
  'bot-lines': { needs: ['CAN_MERGE'] },
  'bot-several': { needs: ['CAN_MERGE', 'CAN_MERGE', 'CAN_MERGE'] },
  'bot-asks-browser': {}, 'bot-asks-preview': {},
  'bot-handover': { now: ['WORKS'] },
  'bot-answers': {},
  'bot-agent-out': { needs: ['OUT'] },
  'bot-goal-cards': {},
  'bot-agent-limit': { needs: ['LIMIT'] },
  'bot-goals': { now: ['WORKS', 'WORKS'], today: ['MERGED', 'MERGED'] },
  'bot-knows': { now: ['WORKS', 'WORKS'] },
  'bot-conflict': { needs: ['READY'], now: ['WORKS'] },
  'bot-failed': { needs: ['FAILED'] },
  'bot-limit': { now: ['LIMIT', 'LIMIT'] },
  'bot-break': { now: ['ASKS'] },
  'bot-many': {
    needs: ['CAN_MERGE', 'NEEDS_APPROVAL', 'READY'], now: ['ASKS', 'CHECKS_FAILED', 'CHECKS_RUN', 'LIMIT', 'REVIEWS', 'STOPPED', 'WORKS', 'WORKS'], next: ['WAITS_FOR_TASK'], today: ['MERGED']
  },
  'bot-turn-running': { now: ['WORKS', 'WORKS'] },
  'bot-night': { now: ['CHECKS_RUN', 'WORKS'] },
  'bot-morning': { needs: ['CAN_MERGE'], today: ['MERGED'] },
  'bot-slept': { needs: ['CAN_MERGE'], today: ['MERGED'] },
  'bot-two': { now: ['WORKS'] },
  'bot-long': {}
};

let root: string;
let profiles: Map<string, BotSeedProfile>;

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-bot-seeds-'));
  profiles = new Map((await seedBots(root)).map((profile) => [profile.slug, profile]));
}, 240_000);
afterAll(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }), 60_000);

async function readPages(slug: string, placeInLine: (taskId: string) => number = () => -1): Promise<BotPage[]> {
  const persistence = await ApplicationPersistence.open({ profileRoot: profiles.get(slug)!.profileRoot, appVersion: 'bot-seeds-test' });
  try {
    await persistence.tasks.init();
    const pages = new BotPages(persistence, undefined, Object.assign(new LeadReader(persistence), { placeInLine }));
    return await Promise.all((await pages.listBots()).map(async ({ id }) => (await pages.getBot({ botId: id }))!));
  } finally {
    await persistence.close();
  }
}

describe('the seeds of the bots', () => {
  it.each(Object.keys(BOT_SEEDS))('%s opens and shows its state', async (slug) => {
    const [page, second] = await readPages(slug);
    expect(page!.damaged).toBeUndefined();
    // Three agents answered, and none of these chats is work.
    expect(page!.work.asked).toHaveLength(slug === 'bot-answers' ? 3 : 0);
    const stages = Object.fromEntries(Object.entries({ ...page!.work, asked: [] }).flatMap(([place, rows]) => (rows.length ? [[place, (rows as BotWorkRow[]).map(({ stage }) => stage).sort()]] : [])));
    expect(stages).toEqual(Object.fromEntries(Object.entries(STAGES[slug]!).map(([place, rows]) => [place, [...rows].sort()])));
    // A drop for each agent that works, and for no other row.
    expect(runningOf(page!.work)).toBe(page!.work.now.filter(({ stage }) => stage === 'WORKS' || stage === 'REVIEWS').length);
    expect(second?.work.now.map(({ title }) => title)).toEqual(slug === 'bot-two' ? ['Unused separator'] : undefined);
  }, 30_000);

  it('ask nothing more of a merge that the person pressed for and that waits for its turn', async () => {
    const [page] = await readPages('bot-several', () => 0);
    expect([page!.work.needs, page!.work.now.map(({ step }) => step)]).toEqual([[], ['Merging', 'Merging', 'Merging']]);
  }, 30_000);

  it('show a page as the bot saw it for the change, with real pictures, and say so where nobody did', async () => {
    const row = async (slug: string) => (await readPages(slug))[0]!.work.needs[0]!;
    expect(await row('bot-unseen')).toMatchObject({ unseen: true });
    const { taskId, seen, unseen } = await row('bot-seen');
    expect([unseen, seen?.map(({ path: page, pictures }) => [page, pictures.length])]).toEqual([undefined, [['/start/', 5]]]);
    const persistence = await ApplicationPersistence.open({ profileRoot: profiles.get('bot-seen')!.profileRoot, appVersion: 'bot-seeds-test' });
    try {
      await persistence.tasks.init();
      const sizes = await Promise.all(seen![0]!.pictures.map((id) => persistence.tasks.readPagePicture(taskId, id))).then((pictures) => pictures.map((png) => [png.readUInt32BE(16), png.readUInt32BE(20)]));
      expect(sizes).toEqual([[1280, 800], [1280, 800], [390, 844], [390, 844], [1280, 800]]);
    } finally {
      await persistence.close();
    }
  }, 30_000);

  it('show the character as it is in each of them', async () => {
    const presence = async (slug: string) => (await readPages(slug))[0]!.presence;
    expect(await Promise.all(['bot-new', 'bot-asks', 'bot-working', 'bot-limit', 'bot-turn-running'].map(presence))).toEqual(['here', 'asks', 'here', 'resting', 'thinking']);
  }, 30_000);
});
