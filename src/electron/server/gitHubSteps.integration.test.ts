import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http2, { type ClientHttp2Session, type ServerHttp2Stream } from 'node:http2';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureGitHubApi } from '../../core/github/GitHubApi';
import { stepDelivery } from '../../core/github/stepDelivery';
import { currentGitHostCredential } from '../../core/githost/GitHostLender';
import { publishBranch } from '../../core/remote/BranchPublisher';
import { ServerGitHub } from '../../host/server/gitHubSteps';
import type { Task, WorktreeRecord } from '../../shared/contracts';
import { SERVER_STEPS } from '../../shared/host/serverSteps';
import { createFakeGitHub, type FakeGitHub, type FakeGitHubApi, type FakeGitServer } from '../../testSupport/fakeGitHub';
import { lentGitHubCredential, withLentCredential } from '../../testSupport/gitHostLoan';
import { testDirectory } from '../../testSupport/testDirectory';
import type { GitHostLink } from '../gitHostLink';
import { GitHubSteps } from './gitHubSteps';
import { pushedRef } from './pushedRef';

/** Both sides of a step with the real Git and a stand-in for GitHub; between them one HTTP/2 connection, as `ssh` carries it. */
const run = promisify(execFile);
const TASK = '12345678-0000-4000-8000-000000000001';
const BRANCH = 'task-monki/task-12345678-work';
const MB = 1024 * 1024;
let folder: string;
let checkout: string;
let github: FakeGitHub;
let gitServer: FakeGitServer;
let api: FakeGitHubApi;
let token: string;
let hold: (() => Promise<void>) | undefined;
let server: ServerGitHub;
let line: ClientHttp2Session;
let door: net.Server;
let steps: GitHubSteps;
/** The host's side of the connection that opened the last step. */
let caller: ServerHttp2Stream['session'];
const yes = new Set<string>();
const refused = vi.fn();

const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd, maxBuffer: 64 * MB })).stdout.trim();

beforeEach(async () => {
  folder = await testDirectory('tm-steps-');
  hold = undefined;
  yes.clear();
  refused.mockClear();
  github = await createFakeGitHub(path.join(folder, 'github'));
  gitServer = await github.serveGit({ holdPush: async () => hold?.() });
  api = await github.serveApi();
  configureGitHubApi(api.apiUrl);
  checkout = path.join(folder, 'shop');
  await fs.mkdir(checkout);
  await git(checkout, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'Dana'], ['user.email', 'dana@example.com']]) await git(checkout, 'config', key!, value!);
  await commit('one');
  for (const name of ['shop', 'secret']) await github.publish('dana', name, checkout);
  await github.setUser('dana', { id: 7, name: 'Dana', access: { 'dana/shop': 'write', 'dana/secret': 'write', 'team/store': 'write' } });
  token = await github.issueToken('dana');
  await git(checkout, 'remote', 'add', 'origin', 'https://github.com/dana/shop.git');
  await git(checkout, 'checkout', '-q', '-b', BRANCH);

  server = new ServerGitHub();
  const http = http2.createServer();
  http.on('sessionError', () => undefined);
  http.on('stream', (stream: ServerHttp2Stream, headers) => {
    stream.on('error', () => undefined);
    stream.respond({ ':status': 200 });
    caller = stream.session;
    server.offer(String(headers[':path']), stream);
  });
  door = net.createServer((socket) => { socket.on('error', () => undefined); http.emit('connection', socket); });
  await once(door.listen(0, '127.0.0.1'), 'listening');
  line = connect();
  steps = new GitHubSteps({
    open: async (at) => {
      const stream = line.request({ ':method': 'POST', ':path': at }).on('error', () => undefined);
      await once(stream, 'response');
      return stream;
    },
    github: () => ({
      lend: async ({ repository: { owner, name } }: Parameters<GitHostLink['lend']>[0]) => ({ ok: true, loan: { token, urls: [gitServer.url(owner, name)], login: 'dana' } }), refused
    }) as unknown as GitHostLink,
    // As this computer's host answers main, in a loan of its own.
    deliver: ({ repository, branches, method, ask }) => {
      const [owner, name] = repository.split('/') as [string, string];
      return withLentCredential(lentGitHubCredential({ token, repository: { owner, name }, urls: [gitServer.url(owner, name)] }), () => stepDelivery({ owner, name }, branches)(method, ask));
    },
    allowed: (repository) => yes.has(repository),
    allow: async (repository) => { yes.add(repository); }
  });
});

afterEach(async () => {
  steps.endAll();
  line.destroy();
  door.close();
  await Promise.all([gitServer.close(), api.close()]);
  configureGitHubApi('https://api.github.com');
  delete process.env.http_proxy;
});

describe('a step on GitHub from a server', () => {
  it('pushes the task\'s branch with the shipped push, also many megabytes, and leaves no access there', async () => {
    yes.add('dana/shop');
    await commit('two', randomBytes(6 * MB));
    // The server's own proxy serves other addresses, and not the one on this machine.
    process.env.http_proxy = 'http://127.0.0.1:9';
    expect(await step('createPullRequest', push)).toMatchObject({ status: 'PUSHED' });
    expect(await onGitHub(BRANCH)).toBe(await git(checkout, 'rev-parse', 'HEAD'));
    expect((await run('grep', ['-rlF', token, checkout]).catch(() => ({ stdout: '' }))).stdout).toBe('');
  });

  it('pushes from a shallow clone', async () => {
    yes.add('dana/shop');
    const shallow = path.join(folder, 'shallow');
    await commit('two');
    await git(checkout, 'push', '-q', github.barePath('dana', 'shop'), `${BRANCH}:main`);
    await git(folder, 'clone', '-q', '--depth', '1', `file://${github.barePath('dana', 'shop')}`, shallow);
    checkout = shallow;
    await git(checkout, 'checkout', '-q', '-b', BRANCH);
    await commit('three');
    await step('createPullRequest', () => push('HEAD', { raw: true }));
    expect(await onGitHub(BRANCH)).toBe(await git(checkout, 'rev-parse', 'HEAD'));
  });

  it.each([
    ['another branch', ['HEAD:refs/heads/main']],
    ['a tag', ['HEAD:refs/tags/v1']],
    ['a second branch', [`HEAD:refs/heads/${BRANCH}`, 'HEAD:refs/heads/other']],
    ['another task\'s branch', ['HEAD:refs/heads/task-monki/task-99999999-work']],
    ['a deletion', [`:refs/heads/${BRANCH}`]]
  ])('moves nothing for %s', async (_name, refs) => {
    yes.add('dana/shop');
    await git(checkout, 'push', '-q', github.barePath('dana', 'shop'), `HEAD:refs/heads/${BRANCH}`);
    const before = await git(github.barePath('dana', 'shop'), 'show-ref');
    await commit('two');
    await expect(step('createPullRequest', () => push(refs, { raw: true }))).rejects.toThrow('403');
    expect(await git(github.barePath('dana', 'shop'), 'show-ref')).toBe(before);
  });

  it('reaches no other repository, and pushes nothing in a step that reads', async () => {
    yes.add('dana/shop');
    await expect(step('createPullRequest', () => push('HEAD', { raw: true, to: 'dana/secret' }))).rejects.toThrow();
    for (const op of Object.entries(SERVER_STEPS).flatMap(([name, may]) => (may === 'READ' && name !== 'getGitHubRepository' ? [name] : []))) {
      await expect(step(op, () => push('HEAD', { raw: true })), op).rejects.toThrow('403');
    }
    expect(gitServer.requests().filter(({ service }) => service === 'git-receive-pack')).toEqual([]);
  });

  it('does nothing without the person\'s yes, and says which repository was asked for', async () => {
    const work = vi.fn();
    await expect(step('createPullRequest', work)).rejects.toThrow();
    expect(work).not.toHaveBeenCalled();
    expect(await steps.end(1)).toEqual({ wanted: 'dana/shop' });
    expect([api.requests(), gitServer.requests()]).toEqual([[], []]);
    // Without a step of the page the server has no way to ask at all.
    yes.add('dana/shop');
    await expect(server.from(caller, () => server.access(target)('createPullRequest', { taskId: TASK }, work))).rejects.toThrow('Could not reach GitHub.');
    expect(work).not.toHaveBeenCalled();
  });

  it('lends only to the calls of its own connection, also where another app shows the same task', async () => {
    yes.add('dana/shop');
    const work = vi.fn(async () => 'done');
    await steps.begin({ op: 'createPullRequest', subject: TASK });
    const mine = caller;
    // Another person's app presses, whose own step did not come.
    const other = connect();
    const stream = other.request({ ':method': 'POST', ':path': '/another' }).on('error', () => undefined);
    await once(stream, 'response');
    const create = () => server.access(target)('createPullRequest', { taskId: TASK }, work);
    await expect(server.from(caller, create)).rejects.toThrow('Could not reach GitHub.');
    expect(await server.from(mine, create)).toBe('done');
    other.destroy();
  });

  it('gives nothing to a call that goes on after its step', async () => {
    yes.add('dana/shop');
    await commit('two');
    await step('createPullRequest', async () => {
      await steps.end(1);
      expect(await push()).toMatchObject({ status: 'AMBIGUOUS' });
    });
    expect(await onGitHub(BRANCH)).toBeUndefined();
  });

  it('opens no step for a page that is gone meanwhile', async () => {
    const opening = steps.begin({ op: 'createPullRequest', subject: TASK });
    steps.endAll();
    await expect(opening).rejects.toThrow('There is no connection to the server.');
    const work = vi.fn();
    await expect(server.from(caller, () => server.access(target)('createPullRequest', { taskId: TASK }, work))).rejects.toThrow('GitHub');
    expect(work).not.toHaveBeenCalled();
  });

  it('lands no push whose line breaks, and the next one goes through', async () => {
    yes.add('dana/shop');
    await commit('two');
    const held = new Promise<void>((resolve) => {
      hold = async () => { resolve(); await new Promise((go) => setTimeout(go, 300)); };
    });
    const broken = step('createPullRequest', push);
    await held;
    line.destroy();
    expect(await broken).toMatchObject({ status: 'AMBIGUOUS' });
    hold = undefined;
    line = connect();
    expect(await step('createPullRequest', push)).toMatchObject({ status: 'PUSHED' });
  });

  it('opens and reads the pull request of the task\'s branch alone', async () => {
    yes.add('dana/shop');
    await commit('two');
    const worktree = record();
    const opened = await step('createPullRequest', async () => {
      await push();
      await expect(server.delivery.createOrFindDraftPullRequest({ worktree: { ...worktree, branchName: 'main' }, title: 'T', body: 'B', baseRef: 'main' })).rejects.toThrow('Only the task\'s own branch');
      return server.delivery.createOrFindDraftPullRequest({ worktree, title: 'Two', body: 'Words', baseRef: 'main' });
    });
    expect(opened.pullRequest).toMatchObject({ number: 1, status: 'OPEN_DRAFT', headRefName: BRANCH, taskId: TASK, worktreeId: worktree.id });
    expect(await step('refreshGitHub', () => server.delivery.viewPullRequest(worktree, 1))).toMatchObject({ pullRequest: { title: 'Two' } });
    await expect(step('refreshGitHub', () => server.delivery.createOrFindDraftPullRequest({ worktree: { ...worktree, branchName: `${BRANCH}-2` }, title: 'T', body: 'B', baseRef: 'main' }))).rejects.toThrow('Only the task\'s own branch');
  });

  it('gives the log of a failed check without the secrets that it printed', async () => {
    yes.add('dana/shop');
    const secret = `ghp_${'a1'.repeat(18)}`;
    const head = await git(checkout, 'rev-parse', 'HEAD');
    await git(checkout, 'push', '-q', github.barePath('dana', 'shop'), `HEAD:refs/heads/${BRANCH}`);
    await github.setItem({
      owner: 'dana', repo: 'shop', number: 4, kind: 'PULL_REQUEST', title: 'Two', headRefName: BRANCH, headRefOid: head, baseRefName: 'main',
      checks: [{ name: 'test', bucket: 'fail', workflow: 'CI', link: 'https://github.com/dana/shop/actions/runs/5/job/6' }],
      jobLogs: { '6': `first\n${secret}\n##[error]no such file\n` }
    } as Parameters<FakeGitHub['setItem']>[0]);
    const log = await step('readPullRequestCheckLogs', async () => {
      const read = await server.delivery.checkLogReader(record(), { number: 4, url: '' }, head);
      return read({ name: 'test', link: 'https://github.com/dana/shop/actions/runs/5/job/6' } as never);
    });
    expect(log!.text).toContain('no such file');
    expect(log!.text).not.toContain(secret);
  });

  it('says what helps where the repository has another name now, and hears that GitHub refused the access', async () => {
    yes.add('dana/shop');
    await github.move('dana/shop', 'team/store');
    await expect(step('createPullRequest', push)).rejects.toThrow('dana/shop is team/store on GitHub now. Change the address in its folder: git remote set-url origin https://github.com/team/store.git');
    await github.revokeToken(token);
    await expect(step('createPullRequest', push)).rejects.toThrow('Your GitHub access expired. Connect GitHub again.');
  });

  it('tells the sign-in on this computer that GitHub refused it to Git', async () => {
    yes.add('dana/shop');
    await commit('two');
    await expect(step('createPullRequest', async () => {
      await github.revokeToken(token);
      expect(await push()).toMatchObject({ status: 'FAILED', refused: { refused: { condition: 'EXPIRED' } } });
      throw new Error('over');
    })).rejects.toThrow('over');
    expect(refused).toHaveBeenCalled();
  });
});

it('reads one ref from the start of a push, and refuses every form that it does not know', () => {
  const [from, to] = ['1'.repeat(40), '2'.repeat(40)];
  const lines = (...all: string[]) => Buffer.from(`${all.map((text) => (text.length + 4).toString(16).padStart(4, '0') + text).join('')}0000PACK`);
  const command = `${from} ${to} refs/heads/a\0 report-status`;
  expect(pushedRef(lines(command))).toEqual({ ref: 'refs/heads/a' });
  expect(pushedRef(lines(`shallow ${from}\n`, command))).toEqual({ ref: 'refs/heads/a' });
  // Words that only look alike are not that one.
  expect(pushedRef(lines(`${from} ${to} refs/heads/a\0agent=git/2.50-push-options no-push-options`))).toEqual({ ref: 'refs/heads/a' });
  expect(pushedRef(Buffer.from('0000'))).toBe('NOTHING');
  expect(pushedRef(lines(command).subarray(0, 30))).toBe('MORE');
  expect(pushedRef(Buffer.concat([Buffer.from('fff0'), Buffer.alloc(70_000, 'x')]).subarray(0, 60_000))).toBe('MORE');
  for (const other of [
    lines(command, `${from} ${to} refs/heads/b`), lines(`${from} ${'0'.repeat(40)} refs/heads/a\0`), lines(`push-cert\0 report-status`), lines(`shallow ${from}`),
    ...['push-options', ' push-options', 'atomic\tpush-options', 'atomic\npush-options', 'atomic push-options\n', '\rpush-options\r', 'push-options=1 atomic'].map((words) => lines(`${from} ${to} refs/heads/a\0${words}`)), lines(`${from} ${to} refs/heads/a b\0`), Buffer.from('0001'), Buffer.from('GET /')
  ]) expect(pushedRef(other), other.toString('latin1')).toBe('REFUSED');
});

const target = { gitHostTarget: async () => ({ repositoryPath: checkout, provider: 'GITHUB' as const, repository: { owner: 'dana', name: 'shop' } }) };

/** A call of the page with its step, as `callWithSteps` and the host's dispatcher make it. */
async function step<T>(op: string, work: () => Promise<T>): Promise<T> {
  const id = await steps.begin({ op, subject: TASK });
  const value = await server.from(caller, () => server.access(target)(op, { taskId: TASK }, work)) as T;
  await steps.end(id);
  return value;
}

/** The shipped push, or with `raw` what a program on the server can try with the same access. */
async function push(refs: string | string[] = 'HEAD', { raw = false, to = 'dana/shop' } = {}): Promise<unknown> {
  if (!raw) return publishBranch({ task: { id: TASK } as Task, worktree: record(), expectedHeadSha: await git(checkout, 'rev-parse', 'HEAD'), pushUrl: 'https://github.com/dana/shop.git' });
  const { token: pass, urls: [url] } = currentGitHostCredential()!;
  const names = refs === 'HEAD' ? [`HEAD:refs/heads/${BRANCH}`] : [refs].flat();
  return git(checkout, '-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`x-access-token:${pass}`).toString('base64')}`, 'push', '--force', url!.replace('dana/shop', to), ...names);
}

function record(): WorktreeRecord {
  return { id: 'worktree', taskId: TASK, iterationId: 'iteration', repositoryId: 'repository', ownership: 'MANAGED', worktreePath: checkout, branchName: BRANCH, baseSha: base, status: 'PRESENT', createdAt: '', updatedAt: '' };
}

let base = '';
async function commit(name: string, content: string | Buffer = name): Promise<void> {
  await fs.writeFile(path.join(checkout, name), content);
  await git(checkout, 'add', '.');
  await git(checkout, '-c', 'user.name=Dana', '-c', 'user.email=dana@example.com', 'commit', '-q', '-m', name);
  if (name === 'one') base = await git(checkout, 'rev-parse', 'HEAD');
}

function onGitHub(branch: string): Promise<string | undefined> {
  return github.refSha('dana', 'shop', `refs/heads/${branch}`);
}

function connect(): ClientHttp2Session {
  return http2.connect(`http://127.0.0.1:${(door.address() as net.AddressInfo).port}`).on('error', () => undefined);
}
