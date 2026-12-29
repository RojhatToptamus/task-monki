import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, vi } from 'vitest';
import type { BotHost } from '../core/bot/BotHost';
import { HostDispatcher } from '../host/dispatcher';
import { deterministicAcpEnvironment } from './deterministicAcpHost';
import { openBotHost } from './deterministicBotHost';
import { desktopAccess, serveDesktopGitHub } from './desktopGitHub';
import { withBrowser } from './pinnedBrowser';
import { testDirectory } from './testDirectory';

const run = promisify(execFile);
const HOUR = 60 * 60_000;

/** A shop whose page takes as long as its picture: `picture.txt` holds the milliseconds. */
const SERVER = `
const fs = require('fs'), wait = Number(fs.readFileSync('picture.txt', 'utf8'));
require('http').createServer((request, response) => {
  if (request.url === '/picture.svg') return setTimeout(() => response.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="teal"/></svg>'), wait);
  response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Receipt</title><h1>Receipt</h1><img src="/picture.svg" alt="The shop">');
}).listen(Number(process.env.PORT), '127.0.0.1');`;

/** The bot, a project on a Git host whose preview the person approved once, and the real browser. The clock of the bots is behind and moves by hand. */
export async function openGoalShop(cleanups: Array<() => Promise<unknown>>, behind = 6 * HOUR) {
  const desk = await serveDesktopGitHub(await testDirectory('task-monki-goal-git-host-'), (name, value) => vi.stubEnv(name, value));
  cleanups.push(() => desk.close());
  await desk.allow(['acme/shop']);
  const environment = await deterministicAcpEnvironment();
  const { repository: folder } = environment;
  const git = async (where: string, ...args: string[]) => (await run('git', ['-c', 'user.name=Local test', '-c', 'user.email=test@example.invalid', ...args], { cwd: where })).stdout.trim();
  await fs.writeFile(path.join(folder, 'server.cjs'), SERVER);
  await fs.writeFile(path.join(folder, 'picture.txt'), '1500');
  await fs.writeFile(path.join(folder, 'preview.yaml'), JSON.stringify({ name: 'shop', type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'], readyPath: '/' }));
  await git(folder, 'add', '.');
  await git(folder, 'commit', '-m', 'A shop');
  await git(folder, 'config', 'user.name', 'Local test');
  await git(folder, 'config', 'user.email', 'test@example.invalid');
  await desk.github.publish('acme', 'shop', folder);
  await git(folder, 'remote', 'add', 'origin', desk.url('acme', 'shop'));

  const host = await openBotHost(environment, { gitHosts: desk.main, more: withBrowser(cleanups) });
  cleanups.push(host.close);
  const { service, persistence: { bots, tasks } } = host;
  const parts = service.bots!;
  /** The presses of the person, which borrow their Git host as on the page. */
  const dispatcher = new HostDispatcher(service, desktopAccess(desk.main, () => service), parts.operations);
  dispatcher.open();
  dispatcher.ready();
  const clock = (parts as unknown as { host: { now: BotHost['now'] } }).host;
  clock.now = () => new Date(Date.now() - behind);
  const botId = (await bots.bots())[0]!.id;
  // Nothing is reviewed, so that what the bot leads is ready as its agent is done.
  await bots.change(botId, (bot) => ({ ...bot, state: 'ON', language: 'en', always: ['PREVIEW'], reviews: false }));
  const { id: repositoryId } = await service.addRepository(folder);
  const worktree = async (taskId: string) => (await tasks.getCurrentWorktree(taskId))!;

  /** The person starts the preview of a task once, and allows what it runs. */
  const { id: tried } = await service.createTask({ title: 'Try the shop', prompt: 'Look around.', repositoryId });
  await service.prepareWorktree({ taskId: tried, intent: 'CREATE', baseRef: 'refs/heads/main', expectedBaseSha: await git(folder, 'rev-parse', 'main') });
  const attempt = (await service.startApplicationPreview({ taskId: tried })).status!.candidate!.id;
  const state = () => service.getApplicationPreview({ taskId: tried });
  await expect.poll(async () => (await state()).approval?.attemptId).toBe(attempt);
  await service.approveApplicationPreview({ taskId: tried, attemptId: attempt });
  await vi.waitFor(async () => expect((await state()).status?.active?.state).toBe('ready'), { timeout: 60_000, interval: 50 });
  const { active, latest } = (await state()).status!;
  await service.stopApplicationPreview({ taskId: tried, expected: { active: active?.id ?? null, candidate: null, latest: latest?.id ?? null } });

  const goalId = randomUUID();
  return {
    ...host, dispatcher, desk, folder, git, botId, repositoryId, goalId, worktree,
    goal: async () => (await bots.get('goals', goalId))!,
    /** Time passes for the bots, and the watch does all that is due then. */
    pass: async (ms: number) => {
      behind -= ms;
      await parts.watch.settled();
    },
    /** The bot suggests the goal, with a card. */
    suggest: async () => {
      const [bot] = await bots.bots();
      const card = randomUUID();
      await parts.goals.propose(bot!, {
        id: goalId, title: 'The receipt opens fast', good: 'The receipt opens in under a second.', repositoryId, looks: 'CHANGES', then: 'PROPOSE', ends: false,
        measure: { kind: 'PAGE', path: '/' }, target: { is: 'UNDER', value: 1 }
      }, card);
      return card;
    },
    /** The agent of a task makes the picture smaller, and the person merges that on the Git host. */
    merge: async (taskId: string) => {
      const tree = await worktree(taskId);
      await fs.writeFile(path.join(tree.worktreePath, 'picture.txt'), '100');
      await dispatcher.call('createDeliveryCommit', { taskId }, 'renderer');
      await dispatcher.call('createPullRequest', { taskId, title: 'Smaller picture' }, 'renderer');
      await dispatcher.call('markPullRequestReady', { taskId }, 'renderer');
      const head = await git(tree.worktreePath, 'rev-parse', 'HEAD');
      await dispatcher.call('mergePullRequest', { taskId, method: 'MERGE', expectedHeadSha: head, deleteBranch: false }, 'renderer');
      await desk.github.pushRef('acme', 'shop', tree.worktreePath, head, 'refs/heads/main');
      return head;
    }
  };
}
