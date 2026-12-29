import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeLead, makePermission, minutes, NOW } from '../../testSupport/botRecords';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { addTestRepository } from '../../testSupport/repositoryFixture';
import { testDirectory } from '../../testSupport/testDirectory';
import type { ApplicationPreviewInstance } from '../../shared/applicationPreview';
import type { BotNote } from '../../shared/bot';
import { BotPages } from './BotPages';
import { BotSheet } from './BotSheet';
import { goesOnBlock, sheetText, wakeText, type SheetFacts, type SheetNote } from './botPrompts';
import { ensureMainBot } from './addBot';

const at = (index: number, count: number, length: number): SheetNote[] => Array.from({ length: count }, (_, note) => ({ ref: `n${index + note}`, text: 'w'.repeat(length) }));

/** Every part as long as it can become, and longer. */
const full: SheetFacts = {
  now: NOW, zone: 'UTC', language: 'Turkish', personAt: minutes(-30),
  wants: at(1, 40, 240),
  projects: Array.from({ length: 20 }, (_, index) => ({ ref: `p${index + 1}`, name: `project-${index + 1}`, line: 'Branch main. '.repeat(10), wants: at(100 * (index + 1), 20, 240), noticed: [], others: index > 5 ? 12 : 0 })),
  agents: Array.from({ length: 5 }, () => 'a'.repeat(900)), rules: ['Interface: Claude.'],
  work: Array.from({ length: 80 }, (_, index) => ({ ref: `t${index + 1}`, title: `Task ${index + 1}`, project: 'project-1', own: index < 12, line: 'Works. '.repeat(20), decided: ['d'.repeat(200), 'e'.repeat(200)], brief: 'b'.repeat(400) })),
  open: Array.from({ length: 5 }, (_, index) => `Question q${index + 1}: "How?"`),
  since: Array.from({ length: 90 }, (_, index) => `05:${index} merged something`),
  said: Array.from({ length: 60 }, (_, index) => ({ who: index % 2 ? 'BOT' as const : 'PERSON' as const, at: minutes(index - 120), text: `${index}: ${'s'.repeat(index === 58 ? 30_000 : 1_000)}` }))
};
/** The lines from one heading to the next. */
const partOf = (sheet: string, heading: string, next: string) => sheet.slice(sheet.indexOf(heading), next ? sheet.indexOf(next, sheet.indexOf(heading)) : undefined);

describe('the sheet', () => {
  const sheet = sheetText(full);

  it('gives each part its own room, and says how much of it is left out', () => {
    expect(sheet.length).toBeLessThanOrEqual(46_500);
    // What the person wants everywhere is never cut.
    expect(partOf(sheet, 'WHAT THE PERSON WANTS, IN ALL PROJECTS', '\nPROJECTS\n').match(/w{240}/gu)).toHaveLength(40);
    for (const [heading, next, room, rest] of [
      ['\nPROJECTS\n', 'WHAT THE PERSON WANTS IN', 2_100, /… \d+ more: use read_project\./u], ['WHAT THE PERSON WANTS IN', '\nAGENTS\n', 8_100, /… \d+ more lines: use recall\./u],
      ['\nAGENTS\n', '\nWORK\n', 3_100, /… use look_at_agents\./u], ['\nWORK\n', 'OPEN.', 7_100, /… \d+ more: use look_at_work\./u], ['SINCE THE PERSON', 'THE LAST WORDS', 1_600, /… \d+ more before these\./u]
    ] as const) {
      const text = partOf(sheet, heading, next);
      expect([heading, text.length <= room, rest.test(text)]).toEqual([heading, true, true]);
    }
  });

  it('holds the newest words of both sides, however long one of them is', () => {
    const words = partOf(sheet, 'THE LAST WORDS', '');
    expect(words).toMatch(/Person, \d\d:\d\d:\n58: s{4000,}\n\(It goes on\.\)\nYou, \d\d:\d\d:\n59: s{1000}\n/u);
    expect(words.length).toBeLessThanOrEqual(12_300);
  });

  it('leaves out what is empty', () => {
    const bare = sheetText({ now: NOW, zone: 'UTC', language: 'English', wants: [], projects: [], agents: [], rules: [], work: [], open: [], since: [], said: [] });
    expect(bare).toBe('[From Task Monki: your sheet. Monday, 28 December 2026, 20:00, UTC. The person last wrote at never.\nThe person writes English. Write to them in English, spelled properly, also with tell_person and ask_person.]');
  });

  it('names the language, as the block and the wake do', () => {
    for (const text of [sheet, goesOnBlock({ now: NOW, zone: 'UTC', language: 'Turkish', changes: [] }), wakeText({ language: 'Turkish', notices: ['A task ended.'], again: false })]) expect(text).toContain('The person writes Turkish.');
  });
});

describe('what a bot knows from the records of the app', () => {
  it('has what it did and decided without a word, what the person allows, and which notes count where', async () => {
    const root = await testDirectory('task-monki-bot-sheet-');
    const stores = await openTestPersistence(path.join(root, 'profile'));
    await stores.tasks.init();
    const [shop, parser] = [await addTestRepository(stores.tasks, path.join(root, 'storefront')), await addTestRepository(stores.tasks, path.join(root, 'parser'))];
    const empty = await stores.tasks.addRepository({ path: path.join(root, 'no-project'), root: path.join(root, 'no-project'), status: 'VALID', headSha: 'test-head', branch: 'main', remotes: [], checkedAt: NOW }, { noProject: true });
    await ensureMainBot(stores, async () => empty);
    const bot = await stores.bots.change((await stores.bots.bots())[0]!.id, (current) => ({ ...current, state: 'ON', always: ['PUSH'] }));
    const note = (text: string, more: Partial<BotNote>): Promise<void> => stores.bots.save('notes', { id: randomUUID(), scope: 'PROJECT', text, source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', givenTo: 0, createdAt: NOW, updatedAt: NOW, ...more });
    await note('No tiny gray text', { scope: 'PERSON', exceptIn: [parser.id] });
    await note('Count money in whole cents', { repositoryId: shop.id });
    await note('Tests need a database', { repositoryId: shop.id, source: { kind: 'NOTICED', at: NOW } });
    await note('No dependencies', { repositoryId: parser.id });

    const led = await stores.tasks.createTask({ title: 'Export orders as CSV', prompt: 'Export.', repositoryId: shop.id });
    const other = await stores.tasks.createTask({ title: 'Address form', prompt: 'Form.', repositoryId: shop.id });
    await stores.tasks.createTask({ title: 'Default branch', prompt: 'Shows how a page was.', repositoryId: shop.id, botCheckout: true });
    await stores.bots.save('leads', makeLead({ taskId: led.id, botId: bot.id, brief: 'Add an "Export" button.', startMessageId: randomUUID(), use: { agent: 'codex', model: 'gpt-6.3', effort: 'high', access: 'ASK', by: 'RULE', why: 'Your rule', since: NOW } }));
    await stores.tasks.updateChat(led.id, led.id, ({ messages }) => {
      messages.push({ id: randomUUID(), chatId: led.id, taskId: led.id, order: 1, text: 'Use the payment date.', delivery: 'NEXT_STEP', state: 'WAITING', fromBot: { botId: bot.id, name: 'Monki', noteIds: [] }, createdAt: NOW, updatedAt: NOW });
    });
    await stores.bots.log({ botId: bot.id, at: NOW, kind: 'DECIDED', taskId: led.id, words: 'File names start with the date' });
    await stores.bots.save('permissions', makePermission({ id: randomUUID(), botId: bot.id, acts: ['PUSH', 'MERGE'], repositoryIds: [shop.id] }));

    await stores.tasks.rememberApprovedPreview(shop.id, 'approved');
    const ran = (taskId: string, state: 'ready' | 'failed'): ApplicationPreviewInstance => {
      const attempt = { id: taskId, type: 'command' as const, state, startedAt: NOW, sources: [] };
      return { taskId, worktreeId: taskId, isCurrentWorktree: true, title: '', kind: 'task', repositoryName: '', branch: '', projectDirectory: '', approvalPending: false, status: { name: taskId, busy: false, latest: attempt, ...(state === 'ready' ? { active: attempt } : {}) } };
    };
    let state: 'ready' | 'failed' = 'failed';
    const listApplicationPreviews = async () => [ran(led.id, state), ran(other.id, 'failed')];
    // Git does not answer for one of the projects.
    const hasPreview = async ({ repositoryId }: { repositoryId: string }) => { if (repositoryId === parser.id) throw new Error('git'); return true; };

    const host = { stores, now: () => new Date(NOW), work: { listApplicationPreviews } };
    const read = async (text: string) => sheetText(await new BotSheet(host, new BotPages(stores, host.now), { sheetLines: async () => ['Codex: ready.'] }, { hasPreview }).read(bot, { id: 'next', text }, 'English'));
    const sheet = await read('How is it going?');
    expect(sheet).toContain('n1 No tiny gray text (not in: parser)');
    expect(sheet).toMatch(/WHAT THE PERSON WANTS IN storefront, and nowhere else\nn\d Count money in whole cents\nNOTICED IN storefront, not checked\nn\d Tests need a database \(/u);
    expect(sheet).toContain('parser: 1 notes, use recall');
    expect(sheet).toMatch(/storefront\. .*0 pull requests\. Has a preview, and the person started it before\. 2 notes\.\n.*parser\. .*Whether it has a preview is not known\. 1 note\./u);
    expect(sheet).not.toContain('No dependencies');
    expect(await read('And parser?')).toContain('No dependencies');
    expect(sheet).toMatch(/\[\[task:t1\]\] "Export orders as CSV", storefront, you lead\. Codex gpt-6\.3 high, by a rule\. Works on what you wrote at .*: "Use the payment date\." Its preview failed at \S+\. You decided: File names start with the date\. Asked: Add an 'Export' button\./u);
    expect(sheet).toMatch(/\[\[task:t1\]\] .* Its preview failed at \S+\./u);
    expect(sheet.match(/Its preview/gu)).toHaveLength(1);
    state = 'ready';
    expect(await read('And now?')).toMatch(/\[\[task:t1\]\] .* Its preview runs since \S+\./u);
    expect(sheet).toMatch(/\[\[task:t2\]\] "Address form", storefront, the person leads\. .*Not started\./u);
    expect(sheet).toMatch(/Permission until .*: push, merge\. storefront\.\nAlways: push\./u);
    // The app's own checkout is nobody's work.
    expect(sheet).not.toContain('Default branch');
    for (const id of [led.id, other.id, shop.id, bot.id]) expect(sheet).not.toContain(id);
  });
});
