import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { BotAct } from '../../shared/bot';
import { isTurnUnderWay } from '../../shared/chat';
import { serveDesktopGitHub } from '../../testSupport/desktopGitHub';
import { HOUR, ledWork, MINUTE, PASSED } from '../../testSupport/ledWork';
import { testDirectory } from '../../testSupport/testDirectory';
import { git } from '../git/gitCli';
import { GitHubService } from '../github/GitHubService';

/** One project on a Git host whose base moves with every merge and whose checks take two minutes, a bot that hands in each change once it is reviewed, and a clock that the test moves. */
async function night() {
  const root = await testDirectory('task-monki-night-');
  const desk = await serveDesktopGitHub(root, (name, value) => vi.stubEnv(name, value));
  onTestFinished(async () => {
    await desk.close();
    vi.unstubAllEnvs();
  });
  await desk.allow(['acme/shop']);
  const work = await ledWork({ gitHosts: desk.main });
  const { service, bots, store, repositoryPath: folder } = work;
  for (const [key, value] of [['user.name', 'Dana Reyes'], ['user.email', 'dana@example.com']]) await git(folder, ['config', key!, value!]);
  await desk.github.publish('acme', 'shop', folder);
  await git(folder, ['remote', 'add', 'origin', desk.url('acme', 'shop')]);
  await service.addRepository(folder);
  const host = path.join(root, 'host');
  await git(root, ['clone', '-q', desk.github.barePath('acme', 'shop'), host]);

  // A call to the Git host takes a moment, also on this clock: two of its answers never have the same time.
  const lend = desk.main.lend.bind(desk.main);
  vi.spyOn(desk.main, 'lend').mockImplementation(async (request) => {
    vi.setSystemTime(Date.now() + 1);
    return lend(request);
  });
  // Every review reads its change and finds nothing.
  const { agent } = work;
  const start = agent.startRuntimeTurn.bind(agent);
  let last: Promise<unknown> = Promise.resolve();
  vi.spyOn(agent, 'startRuntimeTurn').mockImplementation((input) => {
    const turn = last.then(() => {
      if (input.run.purpose === 'TASK_REVIEW') agent.nextRuntimeTurnResult = { output: PASSED };
      return start(input);
    });
    last = turn.catch(() => undefined);
    return turn;
  });

  const titles = new Map<string, string>();
  const red = new Set<string>();
  const without = new Set<string>();
  const checked = new Map<string, number>();
  const moved = new Set<number>();
  const n = {
    work, desk, red, without,
    title: (taskId: string) => titles.get(taskId)!,
    /** A task whose agent wrote these files. */
    task: async (title: string, files: Record<string, string>) => {
      const { task } = await work.lead(title);
      titles.set(task.id, title);
      await n.writes(task.id, files);
      return task.id;
    },
    writes: async (taskId: string, files: Record<string, string>) => {
      const { worktreePath } = (await service.getTaskDetail(taskId)).worktrees[0]!;
      for (const [file, text] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(worktreePath, file)), { recursive: true });
        await fs.writeFile(path.join(worktreePath, file), text);
      }
      await work.finish(taskId, { file: null });
    },
    /** What the bot does on its own: it reads each finished change and hands it in. */
    handsIn: async () => {
      const { runs, gitSnapshots } = await store.snapshot();
      for (const lead of await bots.list('leads', { state: 'LEADS' })) {
        if (runs.some(({ taskId, status }) => taskId === lead.taskId && isTurnUnderWay(status))) continue;
        const { changeId: now } = gitSnapshots.filter(({ taskId }) => taskId === lead.taskId).reduce((last, one) => (one.capturedAt > last.capturedAt ? one : last));
        if (!now || lead.deliver?.change === now) continue;
        const unseen = n.title(lead.taskId) === 'Landing page' ? { unseen: 'the page' } : {};
        await bots.changeLead(lead.taskId, (current) => ({ ...current, deliver: { through: 'MERGE', change: now, ...unseen, at: new Date().toISOString() } }));
      }
    },
    /** What the Git host does on its own: checks run for each new commit, and a merge is a commit on the base. */
    hostWorks: async () => {
      for (const item of await Promise.all([1, 2, 3, 4, 5, 6].map((number) => desk.github.item('acme', 'shop', number)))) {
        if (!item) continue;
        const ref = `refs/pull/${item.number}/head`;
        const head = (await desk.github.refSha('acme', 'shop', ref))!;
        if (item.state === 'MERGED') {
          if (moved.has(item.number)) continue;
          moved.add(item.number);
          await git(host, ['fetch', '-q', 'origin', 'main', ref]);
          await git(host, ['checkout', '-q', '-B', 'main', 'origin/main']);
          await git(host, ['merge', '-q', '--squash', head]);
          await git(host, ['-c', 'user.name=Host', '-c', 'user.email=host@example.com', 'commit', '-qm', item.title]);
          await git(host, ['push', '-q', 'origin', 'main']);
          continue;
        }
        if (without.has(item.title)) continue;
        const since = checked.get(head) ?? Date.now();
        checked.set(head, since);
        const over = Date.now() - since >= 2 * MINUTE;
        const fails = over && red.has(item.title);
        await desk.github.setItem({ ...item, headRefOid: head, checksOf: head, checks: [{ name: 'test', bucket: over ? fails ? 'fail' : 'pass' : 'pending' }] });
      }
    },
    /** Time passes. Everybody does what is theirs: the reviewer, the bot, the Git host and the agents. */
    passes: async (ms: number, step = MINUTE) => {
      for (let left = ms; left > 0; left -= step) {
        await work.pass(Math.min(step, left));
        await work.watch.settled();
        for (const run of (await store.snapshot()).runs.filter(({ status }) => status === 'RUNNING')) {
          if (run.mode === 'REVIEW') continue;
          if (run.mode === 'BOT') await work.completeRun(run.id, '');
          // The agent hears of the red check and repairs it.
          else {
            red.delete(n.title(run.taskId));
            await n.writes(run.taskId, { 'export.ts': 'export const total = 2;\n' });
          }
        }
        await n.handsIn();
        await n.hostWorks();
      }
    },
    rows: async (kinds: readonly string[]) => (await bots.logPage(work.chatId ? (await work.bot()).id : '')).reverse().filter(({ kind }) => kinds.includes(kind)),
    merges: () => desk.api.requests().filter(({ method, path: at }) => method === 'PUT' && /\/merge$/u.test(at))
  };
  return n;
}

it('a night under a permission: what is clear merges by itself, one after the other, what is not waits, and the morning says what was done and by which right', async () => {
  const n = await night();
  const { work, desk } = n;
  const { bots, service } = work;
  const operations = service.bots!.operations;
  const repositoryId = (await work.store.snapshot()).repositories.find(({ noProject }) => !noProject)!.id;
  const allow = async (acts: BotAct[], ms: number) => {
    await operations.askForAway!({ botId: (await work.bot()).id });
    const [asked] = await bots.list('permissions', { state: 'ASKED' });
    const endsAt = new Date(Date.now() + ms).toISOString();
    await operations.giveBotPermission!({ id: asked!.id, acts, repositoryIds: [repositoryId], endsAt });
    return endsAt;
  };
  const ends = await allow(['PUSH', 'MERGE'], 11 * HOUR);
  n.red.add('Export orders');
  n.without.add('Read me');

  const orders = await n.task('Order numbers', { 'src/order.ts': 'export const order = 1;\n' });
  const exports = await n.task('Export orders', { 'export.ts': 'export const total = 1;\n' });
  const readme = await n.task('Read me', { 'docs/start.md': 'Begin here.\n' });
  const checks = await n.task('Faster checks', { '.github/workflows/ci.yml': 'on: push\n' });
  const landing = await n.task('Landing page', { 'start/index.html': '<h1>Hello</h1>\n' });

  // The answer to the first merge is lost on its way.
  const merge = GitHubService.prototype.mergePullRequest;
  vi.spyOn(GitHubService.prototype, 'mergePullRequest').mockImplementationOnce(async function (this: GitHubService, ...input) {
    await merge.apply(this, input);
    throw new Error('socket hang up');
  });
  await n.passes(25 * MINUTE);
  await n.passes(11 * HOUR, 9 * MINUTE);

  const state = async (taskId: string) => (await service.getTaskDetail(taskId)).task.projection.githubPullRequest;
  expect(await Promise.all([orders, exports, readme, checks, landing].map(state))).toEqual(['MERGED', 'MERGED', 'MERGED', 'OPEN_READY', 'OPEN_READY']);
  // Each merge was asked for once, and each at a commit that holds all that was merged before it.
  expect(n.merges().map(({ status }) => status)).toEqual([200, 200, 200]);
  expect((await git(desk.github.barePath('acme', 'shop'), ['log', '--format=%s', 'main'])).trim().split('\n').slice(0, 3).sort()).toEqual(['Export orders', 'Order numbers', 'Read me']);

  const said = (await n.rows(['PR_OPENED', 'PUSHED', 'MERGED', 'NOT_MERGED', 'SENT_BACK'])).map(({ kind, words, note }) => `${words}: ${kind} ${note}`);
  const until = /You allowed it until .+$/u.exec(said.find((row) => row.includes('PR_OPENED'))!)![0];
  expect(said.filter((row) => row.includes('MERGED')).sort()).toEqual([
    `Export orders: MERGED Merged. 1 of 1 checks passed, reviewed by Codex. ${until}`, 'Faster checks: NOT_MERGED Changes how the checks run', 'Landing page: NOT_MERGED Nobody saw its pages',
    `Order numbers: MERGED Merged. 1 of 1 checks passed, reviewed by Codex. ${until}`, `Read me: MERGED Merged. Documents only. ${until}`
  ]);
  expect(said.filter((row) => row.includes('SENT_BACK'))).toEqual(['Export orders: SENT_BACK Sent back: test']);

  // The right ended by itself, and the bot heard of it once.
  expect(await bots.list('permissions')).toMatchObject([{ state: 'ENDED', endedBecause: 'TIME', endedAt: ends }]);
  const news = (await work.wakes()).flatMap(({ wake }) => wake!.notices).filter((line) => line.includes('The permission ended'));
  expect(news).toEqual([expect.stringMatching(/Under it: 3 merged, \d+ pushed\.$/u)]);

  // What is ready in the morning asks the person again, and nothing of it leaves this computer.
  const late = await n.task('Dark receipt', { 'src/receipt.ts': 'export const dark = true;\n' });
  await n.passes(20 * MINUTE);
  expect((await bots.list('questions', { task_id: late })).map(({ words, state: is }) => [words, is])).toEqual([['Push “Dark receipt” and open a pull request?', 'OPEN']]);
  const { branchName } = (await service.getTaskDetail(late)).worktrees[0]!;
  expect(await desk.github.refSha('acme', 'shop', `refs/heads/${branchName}`)).toBeUndefined();
}, 300_000);

it('a Git host that cannot be reached for an hour gives the change back to the bot, which hears of it', async () => {
  const n = await night();
  const { work, desk } = n;
  const { bots } = work;
  await work.turnOn({ always: ['PUSH'], reviews: false });
  const { task } = await work.lead('Order numbers');
  await n.writes(task.id, { 'docs/order.md': 'Numbers.\n' });
  const { changeId } = await work.service.refreshEvidence({ taskId: task.id });
  await bots.changeLead(task.id, (lead) => ({ ...lead, deliver: { through: 'PUSH', change: changeId!, at: new Date().toISOString() } }));
  desk.main.connected = false;
  const rests = async (ms: number) => {
    for (let left = ms; left > 0; left -= 5 * MINUTE) {
      await work.pass(5 * MINUTE);
      await work.watch.settled();
    }
  };
  await rests(40 * MINUTE);
  expect((await work.leadOf(task.id)).deliver).toBeDefined();
  await rests(60 * MINUTE);
  expect((await work.leadOf(task.id)).deliver).toBeUndefined();
  expect((await n.rows(['NOT_MERGED'])).map(({ note }) => note)).toEqual([expect.stringMatching(/^It did not go out: Connect GitHub/u)]);
  expect((await work.hearAll()).join('\n')).toContain('"Order numbers"');
}, 120_000);
