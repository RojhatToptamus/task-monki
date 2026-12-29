import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOOK_PICTURES } from '../../shared/bot';
import { seenWhole } from '../../shared/botGate';
import { makeLead } from '../../testSupport/botRecords';
import { serveDesktopGitHub } from '../../testSupport/desktopGitHub';
import { deterministicAcpEnvironment } from '../../testSupport/deterministicAcpHost';
import { calls, openToolKit } from '../../testSupport/botToolKit';
import { openBotHost } from '../../testSupport/deterministicBotHost';
import { hasBrowser, PROGRAMS, withBrowser } from '../../testSupport/pinnedBrowser';
import { testDirectory } from '../../testSupport/testDirectory';
import { AgentBrowserRuntime } from '../browser/AgentBrowserRuntime';
import { LOOK_KEPT_MS, LOOK_WAITED_MS } from './BotLooks';
import { SET_UP_LOOK_MS } from './LookCards';

const run = promisify(execFile);
/** Leave the pictures here for a person to look at. */
const SHOWN = process.env.TASK_MONKI_LOOKS_SHOWN;

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
}, 60_000);

const STYLE = `<style>
  :root { color-scheme: light dark } body { margin: 0; font: 18px/1.5 system-ui; background: light-dark(#fafaf7, #15171a); color: light-dark(#1b1d20, #ececea) }
  main { max-width: 960px; margin: 0 auto; padding: 72px 24px } h1 { font-size: 44px; margin: 0 0 12px } .plans { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; margin-top: 40px }
  .plans > div { padding: 24px; border-radius: 14px; background: light-dark(#fff, #20242a) } @media (max-width: 600px) { .plans { grid-template-columns: 1fr } h1 { font-size: 34px } }
</style>`;
const page = (title: string, text: string) => `<!doctype html><meta name="viewport" content="width=device-width"><title>${title}</title>${STYLE}<main><h1>${title}</h1><p>${text}</p>
<div class="plans"><div>Small<br>For one shop</div><div>Team<br>For five people</div><div>Large<br>For everybody</div></div></main>`;

/** An application that builds its page once, as it starts, like one with a production build. */
const SERVER = `
const fs = require('fs'), built = fs.readFileSync('pricing.html');
if (process.env.WRITES) fs.writeFileSync('written-by-the-start.txt', process.env.WRITES);
const shell = (body) => '<!doctype html><title>Page</title><body>' + body;
const pages = {
  '/pricing': [200, built], '/login': [200, shell('<h1>Sign in</h1>')], '/crash': [500, shell('<h1>Something failed</h1>')], '/empty': [200, shell('')],
  '/unstyled': [200, shell('<link rel=stylesheet href=/gone.css><h1>Bare</h1>')], '/guarded': [200, shell('<h1>Orders</h1><script>history.replaceState(null, "", "/login")</script>')],
  '/new': fs.existsSync('new.html') ? [200, fs.readFileSync('new.html')] : undefined, '/reaches': [200, shell('<h1>Reaches out</h1>' + process.env.REACHES)]
};
const server = require('http').createServer((request, response) => {
  if (request.url === '/moved') return response.writeHead(302, { location: '/login' }).end();
  if (request.url === '/busy') fs.appendFileSync('pricing.html', ' ');
  const [status, body] = pages[request.url === '/busy' ? '/pricing' : request.url] ?? [404, shell('<h1>Not here</h1>')];
  response.writeHead(status, { 'content-type': 'text/html' }).end(body);
});
setTimeout(() => server.listen(Number(process.env.PORT), '127.0.0.1'), Number(process.env.WAITS ?? 0));`;
const preview = (more: object = {}) => JSON.stringify({ name: 'shop', type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'], readyPath: '/login', env: { REACHES: '' }, ...more });

/** A host with a shop, a bot that leads a task in it, and the real browser. */
async function shop(options: { configuration?: string; /** The browser is still to download. */ noBrowser?: true; gitHost?: true } = {}) {
  const desk = options.gitHost ? await serveDesktopGitHub(await testDirectory('task-monki-look-git-host-'), (name, value) => vi.stubEnv(name, value)) : undefined;
  if (desk) {
    cleanups.push(() => desk.close());
    await desk.allow(['acme/shop']);
  }
  const environment = await deterministicAcpEnvironment();
  const programsRoot = options.noBrowser ? path.join(environment.root, 'programs') : PROGRAMS;
  const { root, repository: folder } = environment;
  /** What the app opened in the person's own browser. */
  const opened: string[] = [];
  /** Its command names the folder of the test, so `running` finds it. */
  const marked = (configuration: string) => configuration.replace('"server.cjs"', `"server.cjs",${JSON.stringify(root)}`);
  const write = (place: string, files: Record<string, string>) => Promise.all(Object.entries(files).map(([name, text]) => fs.writeFile(path.join(place, name), text)));
  const git = (...args: string[]) => run('git', ['-c', 'user.name=Local test', '-c', 'user.email=test@example.invalid', ...args], { cwd: folder });
  await write(folder, { 'server.cjs': SERVER, 'pricing.html': page('Prices', 'What it cost before.'), 'preview.yaml': marked(options.configuration ?? preview()), '.gitignore': '.installed\n' });
  await git('add', '.');
  await git('commit', '-m', 'A shop');
  await git('config', 'user.name', 'Local test');
  await git('config', 'user.email', 'test@example.invalid');
  if (desk) {
    await desk.github.publish('acme', 'shop', folder);
    await git('remote', 'add', 'origin', desk.url('acme', 'shop'));
  }

  const { service, persistence, close } = await openBotHost(environment, { ...(desk ? { gitHosts: desk.main } : {}), more: (host) => ({ ...withBrowser(cleanups, programsRoot)(host), previewOpenHost: { openExternal: async (url: string) => { opened.push(url); } } }) });
  cleanups.push(close);
  const { bots, tasks } = persistence;
  const { id: botId } = (await bots.bots())[0]!;
  const may = (always: Array<'PREVIEW'>) => bots.change(botId, (bot) => ({ ...bot, state: 'ON', always }));
  await may(['PREVIEW']);
  const { id: repositoryId } = await service.addRepository(folder);
  const { id: taskId } = await service.createTask({ title: 'New prices', prompt: 'Change them.', repositoryId });
  const base = (await git('rev-parse', 'main')).stdout.trim();
  const { worktree } = await service.prepareWorktree({ taskId, intent: 'CREATE', baseRef: 'refs/heads/main', expectedBaseSha: base }) as { worktree: { worktreePath: string } };
  await bots.save('leads', makeLead({ taskId, botId, startMessageId: randomUUID() }));
  await write(worktree.worktreePath, { 'pricing.html': page('New prices', 'What it costs from today on.') });

  const state = () => service.getApplicationPreview({ taskId });
  /** The person starts the preview and approves what it runs. */
  const start = async () => {
    const id = (await service.startApplicationPreview({ taskId })).status!.candidate!.id;
    await expect.poll(async () => (await state()).approval?.attemptId).toBe(id);
    await service.approveApplicationPreview({ taskId, attemptId: id });
    // Its start ends when it ends: on a busy computer that says nothing about the rule.
    await vi.waitFor(async () => expect((await state()).status?.candidate).toBeUndefined(), { timeout: 60_000, interval: 50 });
    expect(await state()).toMatchObject({ status: { active: { id, state: 'ready' } } });
    return id;
  };
  const stop = async () => {
    const { active, candidate, latest } = (await state()).status!;
    await service.stopApplicationPreview({ taskId, expected: { active: active?.id ?? null, candidate: candidate?.id ?? null, latest: latest?.id ?? null } });
  };
  return {
    marked, desk,
    service, bots, tasks, botId, taskId, repositoryId, root, folder, programsRoot, opened, may, start, stop, state, git,
    change: (files: Record<string, string>) => write(worktree.worktreePath, files),
    look: (at: string, more: object = {}) => service.bots!.looks.look(botId, { id: randomUUID(), of: { kind: 'TASK', id: taskId }, path: at, ...more }),
    lead: async () => (await bots.get('leads', taskId))!,
    /** Every program of a browser or a preview that belongs to this test. */
    running: async () => (await run('ps', ['-Ao', 'command'], { maxBuffer: 8 * 1024 * 1024 })).stdout.split('\n').filter((line) => line.includes(root) && /Chrome|agent-browser|server\.cjs/u.test(line))
  };
}

const show = async (name: string, bytes: Buffer | string) => {
  if (!SHOWN) return;
  await fs.mkdir(SHOWN, { recursive: true });
  await fs.writeFile(path.join(SHOWN, name), bytes);
};
const png = (bytes: Buffer) => [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];

describe.skipIf(!hasBrowser)('a look at a page', () => {
  it('has four pictures and the one from before, counts for exactly this change, and never shows an old build', async () => {
    const s = await shop();
    await s.start();
    await s.stop();
    const { text, pictures, counts } = await s.look('/pricing');
    expect(text).toContain('What it costs from today on.');
    expect([counts, pictures.map(({ of }) => of)]).toEqual([true, [...LOOK_PICTURES]]);
    expect(pictures.map(({ bytes }) => png(bytes))).toEqual([[1280, 800], [1280, 800], [390, 844], [390, 844], [1280, 800]]);
    expect(new Set(pictures.map(({ bytes }) => bytes.toString('base64'))).size).toBe(5);
    for (const { of, bytes } of pictures) await show(`${of.toLowerCase().replace('_', '-')}.png`, bytes);
    await show('look.txt', text);

    const seen = await s.lead();
    expect(seen.looks).toMatchObject([{ path: '/pricing', status: 200 }]);
    const [first] = seen.looks;
    expect(seenWhole(seen, first!.change)).toBe(true);
    const { bytes } = await s.service.bots!.operations.readBotLook!({ taskId: s.taskId, picture: first!.pictures[1]! });
    expect(Buffer.from(bytes).equals(pictures[1]!.bytes)).toBe(true);

    // The application goes on serving what it built. The next look starts it anew, and the first one proves nothing for these files.
    await s.change({ 'pricing.html': page('New prices', 'What it costs from tomorrow on.') });
    const again = await s.look('/pricing');
    expect(again.text).toContain('from tomorrow on');
    const after = await s.lead();
    expect(after.looks).toHaveLength(1);
    expect(after.looks[0]!.change).not.toBe(first!.change);
    expect(seenWhole(after, first!.change)).toBe(false);
    await expect(s.service.bots!.operations.readBotLook!({ taskId: s.taskId, picture: first!.pictures[1]! })).rejects.toThrow('This picture is gone.');

    // Fewer pictures than all four prove nothing.
    const part = await s.look('/pricing', { sizes: ['PHONE'] });
    expect([part.counts, part.pictures.map(({ of }) => of)]).toEqual([false, ['PHONE_LIGHT', 'PHONE_DARK']]);
  }, 120_000);

  it('shows the page before the change as the default branch has it now, from a checkout that no list shows', async () => {
    const s = await shop();
    await s.start();
    await s.stop();
    // What the person saved for each new worktree of the project prepares that checkout too.
    await s.service.saveWorktreeSetup({ repositoryId: s.repositoryId, files: [], command: 'echo ready >> .installed' });
    // A page that was not there before has none.
    await s.change({ 'new.html': page('Brand new', 'Nobody saw this.') });
    const fresh = await s.look('/new');
    expect([fresh.counts, fresh.pictures.length]).toEqual([true, 4]);
    const first = await s.look('/pricing');
    // The checkout moves with the branch, and is prepared again.
    await fs.writeFile(path.join(s.folder, 'pricing.html'), page('Prices', 'What somebody else merged.'));
    await s.git('commit', '-am', 'Other prices');
    const moved = await s.look('/pricing');
    expect([moved.counts, moved.pictures[4]!.bytes.equals(first.pictures[4]!.bytes)]).toEqual([true, false]);
    const checkout = (await s.tasks.snapshot()).tasks.find(({ botCheckout }) => botCheckout)!;
    const tree = (await s.tasks.getCurrentWorktree(checkout.id))!;
    expect([tree.headSha, await fs.readFile(path.join(tree.worktreePath, '.installed'), 'utf8')]).toEqual([(await s.git('rev-parse', 'main')).stdout.trim(), 'ready\nready\n']);

    expect((await s.lead()).looks.map(({ path: place }) => place)).toEqual(['/new', '/pricing']);
    expect(JSON.stringify([await s.service.getBoardSnapshot(), await s.service.listChats({}), await s.service.listApplicationPreviews()])).not.toContain(checkout.id);
    const { bases } = await s.service.inspectWorktreePreparation({ taskId: (await s.service.createTask({ title: 'Another', prompt: 'Work.', repositoryId: s.repositoryId })).id }) as { bases: Array<{ refName?: string }> };
    expect(bases.map(({ refName }) => refName)).not.toContain(`refs/heads/${tree.branchName}`);
  }, 120_000);

  it('never counts for an error, another address, an empty page, one without its styles or files that change meanwhile', async () => {
    const s = await shop();
    await s.start();
    // The person's own preview needs no right, and without one no picture from before is taken, which says nothing here.
    await s.may([]);
    const log: string[] = [];
    for (const [place, why] of [
      ['/nowhere', '/nowhere answered with 404.'], ['/crash', '/crash answered with 500.'], ['/moved', '/moved led to another address'], ['/guarded', '/guarded led to another address'],
      ['/empty', '/empty stayed empty.'], ['/unstyled', '/unstyled came without a file of its own'], ['//example.com/', 'must begin with /'], ['/busy', 'The files changed while you looked']
    ] as const) {
      const { text, counts } = await s.look(place);
      expect([place, counts]).toEqual([place, false]);
      expect(text).toContain(why);
      log.push(`look at ${place}\n${text}`);
    }
    expect((await s.lead()).looks).toEqual([]);
    await show('refusals.txt', log.join('\n\n'));
  }, 120_000);

  it('starts no preview that the person never approved, that runs something else now, or without the right', async () => {
    const s = await shop();
    const log: string[] = [];
    const refused = async (why: string) => {
      const { text, counts } = await s.look('/pricing');
      expect(text).toContain(why);
      expect([counts, (await s.state()).status?.active, (await s.state()).approval]).toEqual([false, undefined, undefined]);
      log.push(text);
    };
    await refused('The preview of repository does not run.');
    // A press on a page of the task gives no approval either: that one stands where the person sees what would run.
    expect(await s.service.bots!.operations.tryTask!({ taskId: s.taskId })).toEqual({ asks: true });
    expect((await s.state()).status?.active).toBeUndefined();
    await s.start();
    await s.stop();
    await s.may([]);
    await refused('The preview of repository does not run.');
    await s.may(['PREVIEW']);
    await s.change({ 'preview.yaml': preview({ env: { REACHES: '', MORE: '1' } }) });
    await refused('The preview of repository does not run.');
    await fs.rm(path.join((await s.state()).projectDirectory!, 'preview.yaml'));
    await refused('repository has no preview, so its pages cannot be opened.');
    await show('refusals-to-start.txt', log.join('\n\n'));

    // One that the person runs can be looked at without a right, and stays theirs.
    await s.change({ 'preview.yaml': preview() });
    const id = await s.start();
    await s.may([]);
    expect((await s.look('/pricing')).counts).toBe(true);
    expect((await s.state()).status?.active?.id).toBe(id);
    // With files that are newer than what it serves, it would have to start anew.
    await s.change({ 'pricing.html': page('New prices', 'Later.') });
    expect((await s.look('/pricing')).text).toContain('The preview of repository does not run.');
    expect((await s.state()).status?.active?.id).toBe(id);
  }, 120_000);

  it('reaches the bot with every picture, once for the same call also after a restart, and lets it hand in what it saw', async () => {
    const opened = vi.spyOn(AgentBrowserRuntime.prototype, 'open');
    const s = await openToolKit(cleanups, { more: withBrowser(cleanups) });
    const files = { 'server.cjs': SERVER, 'pricing.html': page('Prices', 'What it cost before.'), 'preview.yaml': preview() };
    for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(s.environment.repository, name), text);
    const git = (...args: string[]) => run('git', ['-c', 'user.name=Local test', '-c', 'user.email=test@example.invalid', ...args], { cwd: s.environment.repository });
    await git('add', '.');
    await git('commit', '-m', 'A shop');
    const { task, ref, first, lead } = await s.led('New prices');
    await first();
    const { worktreePath } = (await s.tasks.getCurrentWorktree(task.id))!;
    await fs.writeFile(path.join(worktreePath, 'pricing.html'), '<!doctype html><title>New</title><h1>New [[task:t1]]</h1>');
    const attempt = (await s.service.startApplicationPreview({ taskId: task.id })).status!.candidate!.id;
    await expect.poll(async () => (await s.service.getApplicationPreview({ taskId: task.id })).approval?.attemptId, s.WAIT).toBe(attempt);
    await s.service.approveApplicationPreview({ taskId: task.id, attemptId: attempt });
    await vi.waitFor(async () => expect((await s.service.getApplicationPreview({ taskId: task.id })).status?.active?.id).toBe(attempt), s.WAIT);
    // The app reads the files at the end of a turn, and this change came after it.
    await s.service.refreshEvidence({ taskId: task.id });

    const look = calls('look_at_page', { task: ref, path: '/pricing' }, 'look-1');
    const hand = calls('deliver_task', { task: ref, through: 'PUSH' });
    const { said: [early, seen, again, handed, gone], run: turn } = await s.ask('Is it ready?', [hand, look, look, hand, calls('look_at_page', { project: 'repository', path: '/gone' })]);
    expect(early).toContain('you have not seen its pages');
    // One picture for each size and mode. None is from before, because the bot has no right to start a preview.
    expect(seen!.match(/\(a picture\)/gu)).toHaveLength(4);
    expect(seen).toContain('You saw this page whole, for the change as it is now.');
    expect(seen).not.toContain('[[task:');
    expect(again).toBe(seen);
    expect(handed).not.toContain('you have not seen its pages');
    expect(gone).toContain('The preview of repository does not run. A card in this chat asks the person to start it');
    expect(opened).toHaveBeenCalledTimes(1);
    expect((await s.bots.turnEntry(s.main.id, turn.id))?.steps?.filter(({ act }) => act === 'LOOKED_AT_PAGE')).toMatchObject([
      // The person reads why, and not what the model is told to do.
      { state: 'DONE', path: '/pricing' }, { state: 'FAILED', path: '/gone', note: 'The preview of repository does not run.', about: [{ kind: 'PROJECT' }] }
    ]);

    const { pictures } = (await lead()).looks[0]!;
    await s.restart();
    const { images, text } = await s.service.bots!.callTool('look_at_page', { runId: turn.id, callId: 'look-1', arguments: look.arguments });
    expect([images?.length, opened.mock.calls.length, (await lead()).looks[0]!.pictures]).toEqual([4, 1, pictures]);
    expect(text).toContain('from this call before');
  }, 120_000);

  it('shows a page as the default branch has it now, for a project in place of a task', async () => {
    const s = await shop({ configuration: preview({ env: { REACHES: '', WRITES: 'a' } }) });
    await s.may([]);
    const project = { of: { kind: 'PROJECT' as const, id: s.repositoryId } };
    // The same rule as for a task: what the person never approved does not start.
    expect((await s.look('/pricing', project)).text).toContain('The preview of repository does not run. A card in this chat asks the person to start it');
    const [card] = await s.bots.list('questions', { bot_id: s.botId, state: 'OPEN' });
    await s.service.bots!.operations.answerBotQuestion!({ id: card!.id, index: 2 });
    await vi.waitFor(async () => expect((await s.bots.get('questions', card!.id))!.state).toBe('ANSWERED'), { timeout: 60_000, interval: 50 });
    const { text, pictures, counts } = await s.look('/pricing', project);
    expect(text).toContain('What it cost before.');
    expect(text).toContain('You saw the main branch as it is now, without the change of any task.');
    // It says nothing for the change of a task.
    expect([counts, pictures.map(({ of }) => of), (await s.lead()).looks]).toEqual([false, LOOK_PICTURES.slice(0, 4), []]);
    await fs.writeFile(path.join(s.folder, 'pricing.html'), page('Prices', 'What somebody else merged.'));
    await s.git('commit', '-am', 'Other prices');
    await s.may(['PREVIEW']);
    expect((await s.look('/pricing', project)).text).toContain('What somebody else merged.');
  }, 120_000);

  it('asks once for a browser that is not there, and looks by itself at all that waited for it', async () => {
    const s = await shop({ noBrowser: true });
    const fetched = globalThis.fetch;
    // The maker's address answers when the test says so.
    let asked = 0;
    let fail: (error: Error) => void = () => undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation((address, init) => (String(address).startsWith('https:')
      ? new Promise((_resolve, reject) => { asked += 1; fail = reject; init?.signal?.addEventListener('abort', () => reject(new Error('Stopped'))); }) : fetched(address, init)));
    const cards = async () => (await s.bots.list('questions', { bot_id: s.botId })).filter(({ kind }) => kind === 'BROWSER');
    const answer = (id: string, index: number) => s.service.bots!.operations.answerBotQuestion!({ id, index });
    const download = async () => (await s.service.listProgramDownloads())['design-browser'];

    // A page that cannot open for another reason needs no browser.
    expect((await s.look('/pricing')).text).toContain('The preview of repository does not run.');
    expect(await cards()).toEqual([]);
    await s.start();
    await s.stop();
    expect(await s.look('/pricing')).toMatchObject({ counts: false, text: expect.stringContaining('A card in this chat asks the person to download it') });
    const [first] = await cards();
    expect(first).toMatchObject({ state: 'OPEN', words: 'Download the browser?', answers: ['Not now', 'Download'], about: { pages: [{ path: '/pricing' }] } });

    // After a no the app asks again only where the person asks for a page themself.
    await answer(first!.id, 0);
    expect((await s.look('/pricing')).text).toContain('The person said "Not now" to it');
    expect((await cards()).filter(({ state }) => state === 'OPEN')).toEqual([]);
    await s.look('/pricing', { personAsks: true });
    await s.look('/new', { of: { kind: 'PROJECT', id: s.repositoryId } });
    const open = async () => (await cards()).filter(({ state }) => state === 'OPEN');
    const [card, ...more] = await open();
    expect([more, card!.about!.pages!.map(({ of, path: place }) => [of.kind, place])]).toEqual([[], [['TASK', '/pricing'], ['PROJECT', '/new']]]);
    expect((await download())!.percent).toBeUndefined();

    // The yes keeps the card. A download that fails or is stopped asks again on the same one.
    const yes = async () => {
      const before = asked;
      await answer(card!.id, 1);
      await vi.waitFor(() => expect(asked).toBe(before + 1));
    };
    for (const end of [() => fail(new Error('No network')), () => void s.service.cancelProgramDownload({ id: 'design-browser' })]) {
      await yes();
      expect((await open())[0]!.answer?.index).toBe(1);
      expect((await download())!.percent).toBe(0);
      end();
      await vi.waitFor(async () => expect((await open())[0]!.answer).toBeUndefined());
    }

    await yes();
    for (const name of ['agent-browser', 'chrome']) await fs.symlink(path.join(PROGRAMS, name), path.join(s.programsRoot, name));
    fail(new Error('Somebody else brought it'));
    await vi.waitFor(async () => expect(await open()).toEqual([]));
    const calls = (await s.tasks.snapshot()).chatMessages.filter(({ wake }) => wake?.notices.some((notice) => notice.includes('is there now')));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.wake!.notices[0]).toMatch(/Look at \/pricing of \[\[task:t\d+\]\] "New prices", and at \/new of \[\[project:p\d+\]\]/u);
    expect(await s.look('/pricing')).toMatchObject({ counts: true });
  }, 120_000);

  it('asks once for the yes to a start, starts exactly what stood on the card, and looks by itself after it', async () => {
    // Its start writes a file, as many do.
    const s = await shop({ configuration: preview({ env: { REACHES: '', WRITES: 'a' } }) });
    // Without the right each start needs a press, and with it the first one of each configuration.
    await s.may([]);
    const cards = async (state = 'OPEN') => (await s.bots.list('questions', { bot_id: s.botId, state })).filter(({ kind }) => kind === 'PREVIEW');
    const answer = (id: string, index: number) => s.service.bots!.operations.answerBotQuestion!({ id, index });
    const called = async () => (await s.tasks.snapshot()).chatMessages.flatMap(({ wake }) => wake?.notices.filter((notice) => notice.includes('with look_at_page')) ?? []);
    await s.look('/pricing');
    await s.look('/new');
    const [card, ...more] = await cards();
    expect(more).toEqual([]);
    expect(card).toMatchObject({
      words: 'Start the repository preview?', answers: ['Not now', 'Always start it', 'Start'], lines: expect.stringContaining('Always start it covers every preview that you approved once.'),
      about: { pages: [{ path: '/pricing' }, { path: '/new' }], preview: { step: 'START', runs: [{ name: 'Application', words: expect.stringContaining('server.cjs'), code: true, facts: ['ready once /login answers'] }] } }
    });

    // An agent changed what it runs after the card came: the yes was not for that. The same card shows it, and asks again.
    await s.change({ 'preview.yaml': preview({ env: { REACHES: '', WRITES: 'b' }, readyPath: '/pricing' }) });
    await answer(card!.id, 2);
    await vi.waitFor(async () => expect((await cards())[0]).toMatchObject({ about: { preview: { failed: expect.stringContaining('changed since you saw this card'), runs: [{ facts: ['ready once /pricing answers'] }] } } }), { timeout: 60_000 });
    expect([(await cards())[0]!.answer, (await s.state()).status?.active, (await s.tasks.getRepository(s.repositoryId))?.approvedPreviews ?? []]).toEqual([undefined, undefined, []]);

    await answer(card!.id, 2);
    await vi.waitFor(async () => expect(await cards()).toEqual([]), { timeout: 60_000, interval: 50 });
    expect((await s.state()).status?.active).toMatchObject({ state: 'ready' });
    // It is the same approval as the press on the page of the preview, kept in the same place.
    expect((await s.tasks.getRepository(s.repositoryId))!.approvedPreviews).toHaveLength(1);
    expect(await called()).toEqual([expect.stringMatching(/The preview that you needed runs now\. Look at \/pricing of \[\[task:t\d+\]\] "New prices", and at \/new of /u)]);
    expect((await s.look('/pricing')).counts).toBe(true);

    // After a no the card comes back only where the person asks for a page themself, for another place of the project too.
    await s.change({ 'pricing.html': page('New prices', 'Later.') });
    await s.look('/pricing');
    await answer((await cards())[0]!.id, 0);
    expect((await s.look('/pricing')).text).toContain('The person said "Not now" to it');
    await s.look('/pricing', { of: { kind: 'PROJECT', id: s.repositoryId } });
    expect(await cards()).toEqual([]);
    await s.look('/pricing', { personAsks: true });
    const [again] = await cards();

    // One press for good: this start, and each later one of what was approved once. Nothing else is allowed by it.
    expect((await s.bots.bots())[0]!.always).toEqual([]);
    await answer(again!.id, 1);
    await vi.waitFor(async () => expect(await cards()).toEqual([]), { timeout: 60_000, interval: 50 });
    expect((await s.bots.bots())[0]!.always).toEqual(['PREVIEW']);
    await s.change({ 'pricing.html': page('New prices', 'Much later.') });
    expect((await s.look('/pricing')).text).toContain('Much later.');
    await s.change({ 'preview.yaml': preview({ env: { REACHES: '', WRITES: 'c' } }) });
    await s.look('/pricing');
    expect((await cards()).map(({ answers }) => answers)).toEqual([['Not now', 'Start']]);
  }, 240_000);

  it('opens the page for the person after their yes, where they pressed to see it before any start', async () => {
    const s = await shop();
    const cards = async () => s.bots.list('questions', { bot_id: s.botId, state: 'OPEN' });
    const answer = async (index: number) => s.service.bots!.operations.answerBotQuestion!({ id: (await cards())[0]!.id, index });
    const tryIt = () => s.service.bots!.operations.tryTask!({ taskId: s.taskId, path: '/pricing' });
    // The "no" to a look of the bot is no "no" to their own.
    await s.look('/pricing');
    await answer(0);
    expect(await tryIt()).toEqual({ asks: true });
    expect(await cards()).toMatchObject([{ words: 'Start the repository preview?', lines: expect.stringContaining('Then /pricing opens in your browser.'), about: { pages: [], preview: { tries: '/pricing' } } }]);
    expect([s.opened, (await s.state()).status?.active]).toEqual([[], undefined]);
    await answer(1);
    await vi.waitFor(async () => expect(await cards()).toEqual([]), { timeout: 60_000, interval: 50 });
    expect(s.opened.map((url) => new URL(url).pathname)).toEqual(['/pricing']);
    // The bot asked for nothing, so nobody calls it. From now on one press is enough.
    expect((await s.tasks.snapshot()).chatMessages.filter(({ wake }) => wake)).toEqual([]);
    expect(await tryIt()).toMatchObject({ opened: true });
  }, 120_000);

  it('lets the Preview agent draft a missing configuration after one press, and looks once the page can be opened', async () => {
    const s = await shop();
    await s.change({ 'preview.yaml': '' });
    await fs.rm(path.join((await s.state()).projectDirectory!, 'preview.yaml'));
    await fs.rm(path.join(s.folder, 'preview.yaml'));
    await s.git('commit', '-am', 'No preview');
    const cards = async () => (await s.bots.list('questions', { bot_id: s.botId, state: 'OPEN' })).filter(({ kind }) => kind === 'PREVIEW');
    const called = async () => (await s.tasks.snapshot()).chatMessages.flatMap(({ wake }) => wake?.notices.filter((notice) => notice.includes('with look_at_page')) ?? []);
    expect((await s.look('/pricing', { of: { kind: 'PROJECT', id: s.repositoryId } })).text).toContain('A card in this chat asks the person to set one up');
    await s.look('/pricing');
    const [card, ...more] = await cards();
    expect([more, card!.words, card!.answers, card!.about!.pages!.map(({ of }) => of.kind)]).toEqual([[], 'Set up a preview for repository?', ['Not now', 'Set up preview'], ['PROJECT', 'TASK']]);

    // The project gets a task of its own, whose Preview agent has the request. A second press makes no second one.
    const press = () => s.service.bots!.operations.answerBotQuestion!({ id: card!.id, index: 1 });
    // The commit in a terminal tells the app nothing, so it looks by itself. The test does not wait a minute for that.
    const later = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void, ms?: number, ...args: []) => later(work, ms === SET_UP_LOOK_MS ? 500 : ms, ...args)) as typeof setTimeout);
    const { opens } = await press();
    expect(await press()).toEqual({ opens });
    const all = await s.tasks.snapshot();
    expect(all.tasks.find(({ id }) => id === opens)).toMatchObject({ title: 'Set up the preview', kind: 'NORMAL', repositoryId: s.repositoryId });
    expect(all.chatMessages.filter(({ taskId }) => taskId === opens).map(({ text }) => text)).toEqual(['Draft a preview configuration for this project.']);
    expect(all.chats.filter(({ taskId }) => taskId === opens).map(({ kind }) => kind)).toContain('PREVIEW');
    expect(await called()).toEqual([]);

    // The configuration reached the default branch, so its page can be opened there. That of the task still cannot.
    await fs.writeFile(path.join(s.folder, 'preview.yaml'), preview());
    await s.git('add', '.');
    await s.git('commit', '-m', 'A preview');
    // Its start needs the yes, so that card comes at once, and no turn of the bot finds out only that.
    await vi.waitFor(async () => expect(await cards()).toMatchObject([{ about: { pages: [{ of: { kind: 'TASK' } }] } }, { words: 'Start the repository preview?', about: { pages: [{ of: { kind: 'PROJECT' } }] } }]), { timeout: 60_000, interval: 100 });
    expect(await called()).toEqual([]);
    await s.service.bots!.operations.answerBotQuestion!({ id: (await cards())[1]!.id, index: (await cards())[1]!.answers.length - 1 });
    await vi.waitFor(async () => expect(await called()).toEqual([expect.stringMatching(/Look at \/pricing of \[\[project:p\d+\]\] "repository" with look_at_page/u)]), { timeout: 60_000, interval: 100 });
    // The page of the task can be opened once the person started its preview there.
    await s.change({ 'preview.yaml': preview() });
    await s.start();
    await vi.waitFor(async () => expect(await cards()).toEqual([]), { timeout: 60_000, interval: 100 });
    expect((await called())[1]).toMatch(/Look at \/pricing of \[\[task:t\d+\]\] "New prices" with look_at_page/u);
  }, 180_000);

  /** The project lost its preview, the bot wants to see a page, and the person said yes to the set-up, saved its file and started it. */
  const setUp = async (s: Awaited<ReturnType<typeof shop>>, more: Record<string, string> = {}) => {
    await fs.rm(path.join(s.folder, 'preview.yaml'));
    await s.git('commit', '-am', 'No preview');
    await s.desk?.github.pushRef('acme', 'shop', s.folder, 'main', 'refs/heads/main');
    await s.look('/pricing', { of: { kind: 'PROJECT', id: s.repositoryId } });
    const [card] = await s.bots.list('questions', { bot_id: s.botId, state: 'OPEN' });
    const taskId = (await s.service.bots!.operations.answerBotQuestion!({ id: card!.id, index: 1 })).opens!;
    await vi.waitFor(async () => expect((await s.tasks.getCurrentWorktree(taskId))?.status).toBe('PRESENT'), { timeout: 60_000, interval: 100 });
    const { worktreePath, branchName } = (await s.tasks.getCurrentWorktree(taskId))!;
    const rowOf = async () => Object.values((await s.service.bots!.operations.getBot!({ botId: s.botId }))!.work).flat().find((row) => row.taskId === taskId)?.step;
    expect(await rowOf()).toMatch(/preview$/u);
    for (const [name, text] of Object.entries({ 'preview.yaml': s.marked(preview()), ...more })) await fs.writeFile(path.join(worktreePath, name), text);
    await s.service.refreshEvidence({ taskId });
    // Before it serves, nobody knows that it works.
    expect((await s.bots.get('leads', taskId))).toMatchObject({ state: 'LEADS', botId: s.botId });
    const attempt = (await s.service.startApplicationPreview({ taskId })).status!.candidate!.id;
    await expect.poll(async () => (await s.service.getApplicationPreview({ taskId })).approval?.attemptId).toBe(attempt);
    expect((await s.bots.get('leads', taskId))!.deliver).toBeUndefined();
    await s.service.approveApplicationPreview({ taskId, attemptId: attempt });
    return { taskId, branchName };
  };

  it('hands in the preview that the person set up, says when it looks, and looks once the file is on the main branch', async () => {
    const s = await shop();
    const wakes = async () => (await s.tasks.snapshot()).chatMessages.flatMap(({ wake }) => wake?.notices ?? []);
    const { taskId, branchName } = await setUp(s);
    const keep = async () => (await s.bots.list('questions', { bot_id: s.botId, state: 'OPEN' })).find(({ kind }) => kind === 'STEP');
    await vi.waitFor(async () => expect(await keep()).toMatchObject({ words: 'Keep “Set up the preview”?', taskId }), { timeout: 60_000, interval: 100 });
    expect((await s.bots.list('said', { bot_id: s.botId })).map(({ text }) => text)).toEqual(['The preview works. Once its file is on the main branch, I look at /pricing.']);
    // The person read it, so nobody reviews it, and no turn of the bot was needed.
    expect([(await s.tasks.snapshot()).runs.filter(({ mode }) => mode === 'REVIEW'), await wakes()]).toEqual([[], []]);
    await s.service.bots!.operations.answerBotQuestion!({ id: (await keep())!.id, index: 1 });
    await vi.waitFor(async () => expect((await s.tasks.getTask(taskId))?.workflowPhase).toBe('DONE'), { timeout: 60_000, interval: 100 });
    expect((await s.git('show', '--name-only', '--format=', branchName)).stdout.trim()).toBe('preview.yaml');

    await s.git('merge', branchName);
    // The project's own preview starts with the yes that the person gave to the same configuration, and the bot is called.
    await s.service.refreshEvidence({ taskId: s.taskId });
    await vi.waitFor(async () => expect((await wakes()).filter((notice) => notice.includes('look_at_page'))).toEqual([expect.stringContaining('Look at /pricing')]), { timeout: 90_000, interval: 200 });
  }, 240_000);

  it('sees a set-up that somebody merged on the Git host, although nothing here was fetched, and looks at what is there', async () => {
    const s = await shop({ gitHost: true });
    // A minute between two looks at the default branch is no matter of this test.
    const later = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void, ms?: number, ...args: []) => later(work, ms === SET_UP_LOOK_MS ? 500 : ms, ...args)) as typeof setTimeout);
    const { taskId } = await setUp(s);
    const push = async () => (await s.bots.list('questions', { bot_id: s.botId, state: 'OPEN' })).find(({ kind }) => kind === 'STEP');
    await vi.waitFor(async () => expect(await push()).toMatchObject({ words: 'Push “Set up the preview” and open a pull request?', taskId }), { timeout: 60_000, interval: 100 });

    // Somebody else brings it in by a way of their own, from another computer.
    const theirs = path.join(s.root, 'theirs');
    await s.git('worktree', 'add', '--detach', theirs, 'main');
    await fs.writeFile(path.join(theirs, 'preview.yaml'), s.marked(preview()));
    await fs.writeFile(path.join(theirs, 'pricing.html'), page('Their prices', 'Merged on the Git host.'));
    await s.git('-C', theirs, 'add', '.');
    await s.git('-C', theirs, 'commit', '-m', 'A preview');
    const merged = (await s.git('-C', theirs, 'rev-parse', 'HEAD')).stdout.trim();
    await s.desk!.github.pushRef('acme', 'shop', theirs, merged, 'refs/heads/main');
    const wakes = async () => (await s.tasks.snapshot()).chatMessages.flatMap(({ wake }) => wake?.notices.filter((notice) => notice.includes('look_at_page')) ?? []);
    const clock = (s.service.bots as unknown as { host: { now: () => Date } }).host;
    clock.now = () => new Date(Date.now() + 2 * 60_000);
    await vi.waitFor(async () => expect(await wakes()).toEqual([expect.stringContaining('Look at /pricing')]), { timeout: 90_000, interval: 200 });
    // No branch here moved, and the look shows the merged page all the same.
    expect((await s.git('ls-tree', '--name-only', 'main', 'preview.yaml')).stdout).toBe('');
    const seen = await s.look('/pricing', { of: { kind: 'PROJECT', id: s.repositoryId } });
    expect(seen.text).toContain('Merged on the Git host.');
  }, 240_000);

  it('hands in nothing that nobody read: what the start wrote beside the preview goes to the bot first', async () => {
    const s = await shop();
    const { taskId } = await setUp(s, { 'pricing.html': page('Other prices', 'Written by an install step.') });
    await vi.waitFor(async () => expect((await s.tasks.snapshot()).chatMessages.flatMap(({ wake }) => wake?.notices ?? [])).toEqual([expect.stringContaining('also changed 1 other file: pricing.html.')]), { timeout: 60_000, interval: 100 });
    expect((await s.bots.get('leads', taskId))!.deliver).toBeUndefined();
  }, 180_000);

  it('ends what a yes began with Stop all: a preview that starts, a draft, and the call that would come after them', async () => {
    // It serves long after this test is over.
    const s = await shop({ configuration: preview({ env: { REACHES: '', WAITS: '600000' } }) });
    const project = { of: { kind: 'PROJECT' as const, id: s.repositoryId } };
    const cards = async (state: string) => (await s.bots.list('questions', { bot_id: s.botId, state })).filter(({ kind }) => kind === 'PREVIEW');
    const press = async () => s.service.bots!.operations.answerBotQuestion!({ id: (await cards('OPEN'))[0]!.id, index: 1 });
    const stopAll = () => s.service.bots!.operations.stopAll!({ botId: s.botId });
    await s.look('/pricing', project);
    await press();
    await vi.waitFor(async () => expect(await s.running()).not.toEqual([]), { timeout: 60_000, interval: 50 });
    expect(await stopAll()).toEqual({ working: [] });
    await vi.waitFor(async () => expect(await s.running()).toEqual([]), { timeout: 30_000, interval: 100 });
    expect([(await cards('OPEN')).length, (await cards('WITHDRAWN')).length]).toEqual([0, 1]);

    await fs.rm(path.join(s.folder, 'preview.yaml'));
    await s.git('commit', '-am', 'No preview');
    await s.look('/pricing', project);
    const stops = vi.spyOn(s.service, 'stopChat');
    const { opens } = await press();
    await stopAll();
    const draft = (await s.tasks.snapshot()).chats.find(({ taskId, kind }) => taskId === opens && kind === 'PREVIEW')!;
    expect(stops).toHaveBeenCalledWith({ taskId: opens, chatId: draft.id });
    expect([(await cards('OPEN')).length, (await cards('WITHDRAWN')).length]).toEqual([0, 2]);
    expect((await s.tasks.snapshot()).chatMessages.flatMap(({ wake }) => wake?.notices ?? [])).toEqual([]);
    // Nothing that the person did not answer is taken from them.
    await s.look('/pricing', project);
    await stopAll();
    expect(await cards('OPEN')).toHaveLength(1);
  }, 180_000);

  it('goes on where it takes longer than a call waits, and the next call gets it as long as the files are the same', async () => {
    const s = await shop();
    await s.start();
    await s.may([]);
    const opened = vi.spyOn(AgentBrowserRuntime.prototype, 'open');
    const wait = globalThis.setTimeout;
    const lookWithoutWaiting = async () => {
      const short = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void, ms?: number, ...more: []) => wait(work, ms === LOOK_WAITED_MS ? 1 : ms, ...more)) as typeof setTimeout);
      const late = await s.look('/pricing');
      short.mockRestore();
      expect([late.pictures, late.counts, late.text]).toEqual([[], false, expect.stringContaining('still opening')]);
    };
    await lookWithoutWaiting();
    expect(await s.look('/pricing')).toMatchObject({ counts: true, pictures: [{}, {}, {}, {}] });
    expect(opened).toHaveBeenCalledTimes(1);
    // What nobody waited for shows the files of then. This look waits for its place, so that one is over.
    await lookWithoutWaiting();
    await s.look('/new');
    await s.change({ 'pricing.html': page('Newer prices', 'What it costs from tomorrow on.') });
    await s.may(['PREVIEW']);
    const newer = await s.look('/pricing');
    expect([newer.counts, newer.text]).toEqual([true, expect.stringContaining('from tomorrow on')]);
  }, 120_000);

  it('leaves nothing running two minutes after the last one', async () => {
    const s = await shop();
    await s.start();
    await s.stop();
    const ends: Array<() => void> = [];
    const later = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void, ms?: number, ...more: unknown[]) => {
      if (ms === LOOK_KEPT_MS) ends.push(work);
      return later(work, ms, ...more);
    }) as typeof setTimeout);
    // Git gets as long for some of its commands, so it is the timer that the last look set.
    const twoMinutesLater = () => ends.at(-1)!();
    await s.look('/pricing');
    // The browser closed with the look. Of the previews only that of the task is left for the next one, which finds it running.
    const left = await s.running();
    expect(left.filter((line) => !line.includes('server.cjs'))).toEqual([]);
    const id = (await s.state()).status?.active?.id;
    await s.look('/pricing');
    expect((await s.state()).status?.active?.id).toBe(id);
    twoMinutesLater();
    await expect.poll(async () => (await s.state()).status?.active, { timeout: 10_000 }).toBeUndefined();
    expect(await s.running()).toEqual([]);

    // The person opened it meanwhile: it is theirs now.
    await s.look('/pricing');
    const { url } = await s.service.bots!.operations.tryTask!({ taskId: s.taskId, path: '/pricing' }) as { url: string };
    expect([new URL(url).pathname, (await fetch(url)).status]).toEqual(['/pricing', 200]);
    twoMinutesLater();
    await new Promise((resolve) => { later(resolve, 500); });
    expect((await s.state()).status?.active).toBeDefined();
    await s.stop();
    // A bot that is turned off looks no more, and takes what it started with it.
    await s.look('/pricing');
    await s.service.bots!.operations.updateBot!({ botId: s.botId, state: 'OFF' });
    expect([(await s.state()).status?.active, await s.running()]).toEqual([undefined, []]);
    expect((await s.look('/pricing')).text).toContain('You look only at tasks that you lead.');
  }, 120_000);

  it('reaches the preview and nothing else on this computer', async () => {
    const asked: string[] = [];
    const other = http.createServer((request, response) => { asked.push(request.url ?? ''); response.end('secret'); });
    await new Promise<void>((resolve) => { other.listen(0, '127.0.0.1', resolve); });
    cleanups.push(() => new Promise((resolve) => { other.close(resolve); other.closeAllConnections(); }));
    const at = `127.0.0.1:${(other.address() as AddressInfo).port}`;
    const s = await shop({ configuration: preview({ env: { REACHES: `<img src=http://${at}/img><iframe src=http://${at}/frame></iframe><script>fetch('http://${at}/fetch', { mode: 'no-cors' }); new WebSocket('ws://${at}/socket'); navigator.sendBeacon('http://${at}/beacon')</script>` } }) });
    await s.start();
    const { counts, text } = await s.look('/reaches');
    expect([counts, asked]).toEqual([true, []]);
    expect(text).not.toContain('secret');
  }, 60_000);

  it('says how long a page of the default branch takes to open, from five openings', async () => {
    const s = await shop();
    const time = () => s.service.bots!.looks.openingTime(s.botId, s.repositoryId, '/pricing');
    await expect(time()).rejects.toThrow('never started the preview');
    await s.start();
    await s.stop();
    const { seconds, spread, tip } = await time();
    expect(tip).toBe((await s.git('rev-parse', 'main')).stdout.trim());
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThan(5);
    expect(spread).toBeGreaterThanOrEqual(0);
    await s.may([]);
    await expect(time()).rejects.toThrow('The right to run the preview is missing.');
  }, 60_000);
});

it.runIf(!hasBrowser)(`needs the pinned browser in ${existsSync(PROGRAMS) ? 'a newer version in ' : ''}.local/programs`, ({ skip }) => skip());
