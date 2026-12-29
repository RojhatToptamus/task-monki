import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { version } from '../../../package.json';
import { configureGitHubApi } from '../../core/github/GitHubApi';
import { stepDelivery } from '../../core/github/stepDelivery';
import { createMessagePortHostTransport, isHostReconnected } from '../../renderer/api/hostTransports';
import { callWithSteps } from '../../renderer/api/serverSteps';
import type { AttachmentDraftSnapshot } from '../../shared/attachments';
import type { Repository, Task, WorktreePreparationCreateInspection, WorktreeRecord } from '../../shared/contracts';
import type { TaskMonkiDesktopBridge } from '../../shared/desktopBridge';
import type { HostStatus } from '../../shared/host/desktopHost';
import { IPC_HOST_PORT_CHANNEL } from '../../shared/ipcChannels';
import { createFakeGitHub } from '../../testSupport/fakeGitHub';
import { lentGitHubCredential, withLentCredential } from '../../testSupport/gitHostLoan';
import { buildServerProgram } from '../../testSupport/serverProgram';
import { SSHD, makeServerFolder, startSshServer, type SshServer } from '../../testSupport/sshServer';
import { GitHubSteps } from './gitHubSteps';
import { ServerLink, type PagePort } from './ServerLink';
import { isServerName } from './ssh';

/**
 * The app's side of a server, with the real `ssh`, relay and host, all on this machine. The `ssh` on the
 * PATH reads this test's own configuration, and nothing reads the person's.
 */
const TEST_MS = 60_000;
const systemPath = process.env.PATH;
let root: string;
let home: string;
let server: SshServer;
const links: ServerLink[] = [];
const archives: string[] = [];
const olderHosts: net.Server[] = [];
const homes = new Set<string>();
const programs: Array<ReturnType<typeof buildServerProgram>> = [];
/** What is packed for a server in place of the whole program. */
let packed: string | undefined;

describe.skipIf(!SSHD)('the link to a server', () => {
  beforeAll(async () => {
    root = await makeServerFolder('tm-link');
    home = path.join(root, 'home');
    // The login shell of this server says something first, and its account has a home of its own.
    // The PATH is this test's, which has no agent of the person in it.
    await program(path.join(root, 'enter'), `echo Welcome; PATH="${root}/server-bin:${systemPath}" HOME=$(cat ${root}/home-now) exec sh -c "$SSH_ORIGINAL_COMMAND"`);
    await useHome(home);
    // It is a Linux server by its own words. Its \`mv\` is this system's, which can lack the option of Linux's.
    await program(path.join(root, 'server-bin/uname'), `cat ${root}/system`);
    await fs.writeFile(path.join(root, 'system'), 'Linux x86_64\n');
    await program(path.join(root, 'server-bin/getconf'), 'echo "glibc 2.39"');
    await program(path.join(root, 'server-bin/mv'), '[ "$1" = -T ] && [ ! -e "$3" ] && exec /bin/mv "$2" "$3"');
    // It says what stood beside the folder as it was flushed.
    await program(path.join(root, 'server-bin/sync'), `echo "$(basename "$2"): $(ls -A "$2/.." | tr '\\n' ' ')" >> ${root}/synced; exec /bin/sync`);
    server = await startSshServer(root, path.join(root, 'enter'));
    await program(path.join(root, 'bin/ssh'), `exec /usr/bin/ssh -F ${root}/config "$@"`);
    process.env.PATH = `${root}/bin:${systemPath}`;
    await install(version);
    await config();
  }, TEST_MS);

  afterEach(async () => {
    for (const link of links.splice(0)) link.close();
    for (const host of olderHosts.splice(0)) host.close();
    await config();
    await useHome(home);
  });

  afterAll(async () => {
    process.env.PATH = systemPath;
    for (const each of homes) execFileSync('sh', ['-c', `HOME=${each} ${process.execPath} ${programs[0]!.relay} ${each}/.task-monki/server/data stop`]);
    server.close();
    for (const { remove } of programs.splice(0)) remove();
    await fs.rm(root, { recursive: true, force: true });
  }, TEST_MS);

  it('gives a page the host of the server, whose answers and bytes it reads as this computer\'s', async () => {
    const { link, states } = open();
    const page = openPage(link);
    expect(await page.call('getBoardSnapshot')).toMatchObject({ repositories: [], tasks: [] });
    const text = new TextEncoder().encode('Grüße, a line of many bytes.\n'.repeat(10_000));
    const { attachments: [staged] } = await page.call('stageTaskAttachmentBatch', {
      attachments: [{ clientToken: 'client-token-0001', displayName: 'a.txt', bytes: text.buffer }]
    }) as AttachmentDraftSnapshot;
    expect(staged).toMatchObject({ byteCount: text.byteLength, sha256: createHash('sha256').update(text).digest('hex') });
    expect(states()).toEqual(['starting', 'ready']);
  }, TEST_MS);

  it('carries nothing else, whatever the person\'s configuration asks for', async () => {
    const mark = path.join(root, 'local-command');
    await config([
      'LocalForward 42801 127.0.0.1:1', 'RemoteForward 42802 127.0.0.1:1', 'DynamicForward 42803', 'ForwardAgent yes', 'ForwardX11 yes',
      'RemoteCommand echo no', 'RequestTTY force', 'PermitLocalCommand yes', `LocalCommand touch ${mark}`, 'ControlMaster auto',
      `ControlPath ${root}/shared`, 'ControlPersist 60', 'SessionType none', 'StdinNull yes', 'ForkAfterAuthentication yes', 'LogLevel QUIET', 'EscapeChar ~'
    ]);
    const { link } = open();
    expect(await openPage(link).call('getBoardSnapshot')).toMatchObject({ tasks: [] });
    for (const port of [42801, 42802, 42803]) await expect(fetch(`http://127.0.0.1:${port}`), String(port)).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
    expect((await fs.readdir(root)).filter((name) => /^(shared|local-command)/u.test(name))).toEqual([]);
  }, TEST_MS);

  it('goes through the person\'s jump and proxy', async () => {
    await config(['ProxyJump the-jump']);
    await openPage(open().link).call('getBoardSnapshot');
    await config([`ProxyCommand /usr/bin/ssh -F ${root}/config -W %h:%p the-jump`]);
    await openPage(open().link).call('getBoardSnapshot');
  }, TEST_MS);

  it('returns by itself after a break, tells the page to read again, and sends no call twice', async () => {
    const { link, states } = open();
    const page = openPage(link);
    const before = await page.call('getAppSettings') as { theme: string };
    // The line stands still, then breaks, with a call on its way.
    server.signal('SIGSTOP', true);
    const lost = page.call('updateAppSettings', { theme: before.theme === 'dark' ? 'light' : 'dark' });
    server.signal('SIGKILL', true);
    await expect(lost).rejects.toMatchObject({ code: 'CONNECTION_LOST', message: 'The connection to my-server broke before it answered. Check whether it went through.' });

    await vi.waitFor(() => expect(states()).toEqual(['starting', 'ready', 'restarting', 'ready']), 20_000);
    await vi.waitFor(() => expect(page.reconnected()).toBe(1), 5_000);
    expect(await page.call('getAppSettings')).toMatchObject({ theme: before.theme });
  }, TEST_MS);

  it('finds a dead line as the computer wakes, long before ssh does', async () => {
    const { link, states } = open();
    await openPage(link).call('getBoardSnapshot');
    link.wake();
    server.signal('SIGSTOP', true);
    const asleep = Date.now();
    link.wake();
    await vi.waitFor(() => expect(states()).toEqual(['starting', 'ready', 'restarting', 'ready']), 12_000);
    expect(Date.now() - asleep).toBeLessThan(10_000);
  }, TEST_MS);

  it.each([
    ['KEY_UNKNOWN', async () => { await fs.writeFile(path.join(root, 'nobody'), ''); return ['UserKnownHostsFile ' + path.join(root, 'nobody')]; }],
    ['KEY_CHANGED', async () => {
      const [host] = (await fs.readFile(path.join(root, 'known'), 'utf8')).split(' ');
      await fs.writeFile(path.join(root, 'other'), `${host} ${(await fs.readFile(path.join(root, 'key.pub'), 'utf8')).split(' ').slice(0, 2).join(' ')}\n`);
      return ['UserKnownHostsFile ' + path.join(root, 'other')];
    }],
    ['SIGN_IN', async () => ['User nobody-here']],
    ['SSH', async () => ['NoSuchOption yes']]
  ] as const)('waits for the person where only they can help: %s', async (failure, lines) => {
    await config(await lines());
    const { link, last } = open();
    await vi.waitFor(() => expect(last()).toMatchObject({ state: 'stopped', reason: 'SERVER', failure }), 20_000);
    // Their step was in a terminal, and they come back.
    await config();
    link.restart();
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 20_000);
  }, TEST_MS);

  it('brings a private repository to the server and a task\'s pull request to GitHub, also after a line that broke', async () => {
    const folder = path.join(root, 'work');
    await fs.mkdir(folder);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Dana', '-c', 'user.email=dana@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
    git(folder, 'init', '-q', '-b', 'main');
    await fs.writeFile(path.join(folder, 'one'), 'one');
    git(folder, 'add', '.');
    git(folder, 'commit', '-q', '-m', 'one');
    const github = await createFakeGitHub(path.join(root, 'github'));
    await github.publish('dana', 'shop', folder);
    await github.setUser('dana', { id: 7, name: 'Dana', access: { 'dana/shop': 'write' } });
    const token = await github.issueToken('dana');
    let hold: ((gone: Promise<void>) => Promise<void>) | undefined;
    const [api, repositories] = [await github.serveApi(), await github.serveGit({ holdPush: async (gone) => hold?.(gone) })];
    configureGitHubApi(api.apiUrl);
    try {
      const { link, last } = open();
      const allowed: string[] = [];
      const steps = new GitHubSteps({
        open: (at) => link.step(at), allowed: (repository) => allowed.includes(repository), allow: async (repository) => void allowed.push(repository),
        deliver: ({ repository, branches, method, ask }) => {
          const [owner, name] = repository.split('/') as [string, string];
          return withLentCredential(lentGitHubCredential({ token, repository: { owner, name }, urls: [repositories.url(owner, name)] }), () => stepDelivery({ owner, name }, branches)(method, ask));
        },
        github: () => ({ lend: async () => ({ ok: true, loan: { token, urls: [repositories.url('dana', 'shop')], login: 'dana' } }), refused: () => undefined }) as never
      });
      const page = openPage(link);
      await page.call('getBoardSnapshot');
      const call = callWithSteps(page, { name: 'my-server', gitHub: {
        begin: (op, subject) => steps.begin({ op, subject }), end: (step, done) => steps.end(step, done), allow: (repository) => steps.allow(repository)
      } } as NonNullable<TaskMonkiDesktopBridge['server']>);

      const shop = await call('getGitHubRepository', { repository: 'dana/shop' }) as Repository;
      expect(shop.path).toBe(path.join(home, 'code/shop'));
      expect(await fs.readdir(path.join(home, 'code'))).toEqual(['shop']);
      expect(git(shop.path, 'remote', 'get-url', 'origin')).toBe('https://github.com/dana/shop.git');
      expect(allowed).toEqual(['dana/shop']);
      await expect(call('getGitHubRepository', { repository: 'dana/shop' })).rejects.toThrow('~/code/shop already exists. Add it by its path.');
      await expect(call('getGitHubRepository', { repository: 'dana/none' })).rejects.toThrow('Your GitHub access does not reach dana/none.');
      expect(await fs.readdir(path.join(home, 'code'))).toEqual(['shop']);

      // Someone pushed since, and nobody pulls on the server.
      git(folder, 'commit', '-q', '--allow-empty', '-m', 'two');
      git(folder, 'push', '-q', github.barePath('dana', 'shop'), 'main');
      const newest = git(folder, 'rev-parse', 'HEAD');
      expect(await call('inspectDesignRepository', { repositoryId: shop.id })).toMatchObject({ bases: [{ refName: 'refs/heads/main', sha: newest }] });
      expect(git(shop.path, 'rev-parse', 'main')).not.toBe(newest);
      const task = await call('createTask', { title: 'Say hello', prompt: 'Say hello', repositoryId: shop.id }) as Task;
      const { inspection: { bases } } = await call('inspectWorktreePreparation', { taskId: task.id }).then((inspection) => ({ inspection: inspection as WorktreePreparationCreateInspection }));
      expect(bases[0]).toMatchObject({ refName: 'refs/heads/main', sha: newest });
      const { worktree } = await call('prepareWorktree', { taskId: task.id, intent: 'CREATE', baseRef: bases[0]!.refName, expectedBaseSha: bases[0]!.sha }) as { worktree: WorktreeRecord };
      await fs.writeFile(path.join(worktree.worktreePath, 'hello'), 'hello');
      await call('updateAppSettings', { commitIdentity: { name: 'Dana', email: 'dana@example.com' } });

      const create = () => call('createPullRequest', { taskId: task.id, title: 'Say hello' });
      expect(await create()).toMatchObject({ number: 1, status: 'OPEN_DRAFT', headRefName: worktree.branchName });
      expect(await call('refreshGitHub', { taskId: task.id })).toMatchObject({ number: 1 });

      // The line breaks while GitHub has the next push. GitHub goes on only once the server took it back, which the page
      // does not wait for: at any fixed time the push can still arrive. The person presses again.
      await fs.writeFile(path.join(worktree.worktreePath, 'hello'), 'hello you');
      let takenBack: Promise<void> | undefined;
      const held = new Promise<void>((resolve) => { hold = (gone) => { takenBack = gone; resolve(); return gone; }; });
      const broken = create();
      await held;
      server.signal('SIGKILL', true);
      await expect(broken).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
      await takenBack;
      hold = undefined;
      await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 20_000);
      expect(await github.refSha('dana', 'shop', `refs/heads/${worktree.branchName}`)).not.toBe(git(worktree.worktreePath, 'rev-parse', 'HEAD'));
      expect(await create()).toMatchObject({ number: 1, status: 'OPEN_DRAFT' });
      expect(await github.refSha('dana', 'shop', `refs/heads/${worktree.branchName}`)).toBe(git(worktree.worktreePath, 'rev-parse', 'HEAD'));

      // Without the yes the page hears which repository it is about, and nothing moves.
      allowed.length = 0;
      await fs.writeFile(path.join(worktree.worktreePath, 'hello'), 'hello again');
      await expect(create()).rejects.toMatchObject({ code: 'GITHUB_NOT_ALLOWED', repository: 'dana/shop' });
      expect(execFileSync('sh', ['-c', `grep -rlF ${token} ${home} || true`], { encoding: 'utf8' })).toBe('');
    } finally {
      configureGitHubApi('https://api.github.com');
      await Promise.all([api.close(), repositories.close()]);
    }
  }, TEST_MS);

  it('installs itself on an empty server, whole after a line that broke, and leaves no archive', async () => {
    const folder = path.join(await useHome(path.join(root, 'empty')), '.task-monki/server');
    const { link, seen, last } = open();
    // The line breaks as the first of it arrives.
    await vi.waitFor(() => expect(seen.some((status) => status.state === 'starting' && status.installing)).toBe(true), { timeout: 20_000, interval: 1 });
    server.signal('SIGKILL', true);
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 30_000);

    expect(await openPage(link).call('getBoardSnapshot')).toMatchObject({ tasks: [] });
    expect((await fs.readdir(folder)).sort()).toEqual([version, 'data']);
    expect(seen.filter((status) => status.state === 'starting').at(-1)).toEqual({ state: 'starting', server: 'my-server', installing: 100 });
    expect(archives).not.toEqual([]);
    for (const archive of archives) await expect(fs.access(archive)).rejects.toThrow('ENOENT');
  }, TEST_MS);

  it('has the program on the disk before it takes its place, and the place too', async () => {
    const folder = path.join(await useHome(path.join(root, 'flushed')), '.task-monki/server');
    await fs.rm(path.join(root, 'synced'), { force: true });
    const { last } = open();
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 30_000);
    const [first, second, ...more] = (await fs.readFile(path.join(root, 'synced'), 'utf8')).trim().split('\n');
    expect(first).toMatch(/^\.new-\w+: \.new-\w+ ?$/u);
    expect(second).toMatch(/^server: /u);
    expect(more).toEqual([]);
    expect((await fs.readdir(folder)).sort()).toEqual([version, 'data']);
  }, TEST_MS);

  it.each([
    ['a part is gone', (app: string) => fs.rm(path.join(app, 'dist-electron/core'), { recursive: true })],
    ['the relay is empty', (app: string) => fs.writeFile(path.join(app, 'dist-electron/host/server/relay.js'), '')],
    ['the host is empty, and the relay whole', (app: string) => fs.writeFile(path.join(app, 'dist-electron/host/server/main.js'), '')],
    ['Node is empty', async (app: string) => { await fs.rm(path.join(app, '../node')); await fs.writeFile(path.join(app, '../node'), '', { mode: 0o755 }); }]
  ])('installs a damaged program once more by itself, and never touches the data: %s', async (what, damage) => {
    const { folder, state } = await installed(what);
    await damage(path.join(folder, version, 'app'));
    const sent = archives.length;
    const { link, last, seen } = open();
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 30_000);
    expect(archives).toHaveLength(sent + 1);
    expect(seen.some((status) => status.state === 'starting' && status.installing !== undefined)).toBe(true);
    expect(seen.filter((status) => status.state === 'stopped')).toEqual([]);
    expect(await openPage(link).call('getAppSettings')).toMatchObject(state);
    expect((await fs.readdir(folder)).sort()).toEqual([version, 'data']);
  }, TEST_MS);

  it('mends the program beside a host that runs from it, and leaves that in peace', async () => {
    const { folder } = await installed('runs', true);
    const host = () => execFileSync('pgrep', ['-f', `${folder}/.*server/main.js`], { encoding: 'utf8' }).trim();
    const before = host();
    await fs.rm(path.join(folder, version, 'app/dist-electron/core'), { recursive: true });
    const { link, last } = open();
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 30_000);
    expect(await openPage(link).call('getBoardSnapshot')).toMatchObject({ tasks: [] });
    expect(host()).toBe(before);
  }, TEST_MS);

  it('says that it could not be installed, with the program\'s words, where the new one ends in the same way', async () => {
    const { folder } = await installed('twice');
    await fs.rm(path.join(folder, version, 'app/dist-electron/core'), { recursive: true });
    packed = path.join(root, 'broken');
    await fs.cp(programs[0]!.folder, packed, { recursive: true, verbatimSymlinks: true });
    await fs.rm(path.join(packed, 'app/dist-electron/core'), { recursive: true });
    const sent = archives.length;
    try {
      const { link, last, seen } = open();
      await vi.waitFor(() => expect(last()).toMatchObject({ state: 'stopped', failure: 'INSTALL', details: expect.stringContaining('Cannot find module') }), 30_000);
      expect(archives).toHaveLength(sent + 1);
      expect(seen.filter((status) => status.state === 'stopped')).toHaveLength(1);
      // Nothing goes on by itself. The person's press tries it anew, and it helps now.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(archives).toHaveLength(sent + 1);
      packed = undefined;
      link.restart();
      await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 30_000);
    } finally {
      packed = undefined;
    }
  }, TEST_MS);

  it('takes the place of an older host that has no work, and then removes the older program', async () => {
    const folder = path.join(await useHome(path.join(root, 'idle')), '.task-monki/server');
    const older = await olderHost(folder, false);
    const { last } = open();
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 30_000);
    expect(older.asked).toEqual([`connect ${version}`, 'work', 'stop']);
    await vi.waitFor(async () => expect((await fs.readdir(folder)).sort()).toEqual([version, 'data']), 5_000);
  }, TEST_MS);

  it('leaves an older host that works, with its program, until the person stops that work', async () => {
    const folder = path.join(await useHome(path.join(root, 'busy')), '.task-monki/server');
    const older = await olderHost(folder, true);
    const { link, last } = open();
    await vi.waitFor(() => expect(last()).toMatchObject({ state: 'stopped', failure: 'WORK' }), 30_000);
    expect(older.asked).toEqual([`connect ${version}`, 'work']);
    expect(await fs.readdir(folder)).toContain('0.0.1');

    link.restart({ stopWork: true });
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 30_000);
    expect(older.asked.slice(2)).toEqual([`connect ${version}`, 'work', 'stop']);
  }, TEST_MS);

  it('deletes its program and data from a server, and leaves the worktrees beside them', async () => {
    const account = await useHome(path.join(root, 'leaves'));
    const folder = path.join(account, '.task-monki');
    await fs.mkdir(path.join(folder, 'worktrees/a-task'), { recursive: true });
    const { link, last, states } = open();
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 30_000);
    await fs.mkdir(path.join(folder, 'server/0.0.1'));

    // What cannot be deleted stays as it was, and the server shows again.
    await program(path.join(root, 'server-bin/rm'), 'echo "rm: not permitted" >&2; exit 1');
    try {
      await expect(link.uninstall()).rejects.toThrow('Task Monki could not be deleted from my-server. rm: not permitted');
    } finally {
      await fs.rm(path.join(root, 'server-bin/rm'));
    }
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 20_000);

    const tries = states().length;
    await link.uninstall();
    expect(await fs.readdir(folder)).toEqual(['worktrees']);
    expect(await fs.readdir(path.join(folder, 'worktrees'))).toEqual(['a-task']);
    // Nothing connects again and installs it anew.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(states().length).toBeLessThanOrEqual(tries + 1);
    expect(await fs.readdir(folder)).toEqual(['worktrees']);
    homes.delete(account);
  }, TEST_MS);

  it('never replaces a newer host', async () => {
    const folder = path.join(await useHome(path.join(root, 'newer')), '.task-monki/server');
    const newer = await olderHost(folder, false, '99.0.0');
    const { last } = open();
    await vi.waitFor(() => expect(last()).toMatchObject({ failure: 'APP_OLDER' }), 30_000);
    expect(newer.asked).toEqual([`connect ${version}`]);
    expect(await fs.readdir(folder)).toContain('99.0.0');
  }, TEST_MS);

  it('starts no host that would end with the login, and one outside it once the account may linger', async () => {
    const folder = path.join(await useHome(path.join(root, 'logout')), '.task-monki/server');
    const bin = (name: string, script: string) => program(path.join(root, 'server-bin', name), script);
    await bin('busctl', 'echo "b true"');
    await bin('loginctl', `cat ${root}/linger`);
    await bin('systemd-run', `echo "$1 $2" > ${root}/scope; shift 3; exec "$@"`);
    await fs.writeFile(path.join(root, 'linger'), 'Linger=no\n');
    try {
      const { link, last } = open();
      await vi.waitFor(() => expect(last()).toMatchObject({ state: 'stopped', failure: 'LOGOUT' }), 20_000);
      expect(await fs.readdir(path.join(folder, 'data'))).toEqual([]);

      await fs.writeFile(path.join(root, 'linger'), 'Linger=yes\n');
      link.restart();
      await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 20_000);
      expect(await fs.readFile(path.join(root, 'scope'), 'utf8')).toBe('--user --scope\n');
    } finally {
      for (const name of ['busctl', 'loginctl', 'systemd-run']) await fs.rm(path.join(root, 'server-bin', name));
    }
  }, TEST_MS);

  it.each([
    ['SYSTEM', async () => { await fs.writeFile(path.join(root, 'system'), 'Darwin arm64\n'); }],
    ['DISK_FULL', () => program(path.join(root, 'server-bin/tar'), 'cat > /dev/null; echo "tar: app/x: Cannot write: No space left on device" >&2; exit 2')],
    ['INSTALL', () => program(path.join(root, 'server-bin/tar'), 'echo "tar: broken" >&2; exit 2')]
  ] as const)('says why it cannot be installed, and leaves nothing: %s', async (failure, prepare) => {
    const folder = path.join(await useHome(path.join(root, `no-${failure}`), false), '.task-monki/server');
    await prepare();
    try {
      const { last } = open();
      await vi.waitFor(() => expect(last()).toMatchObject({ state: 'stopped', failure }), 20_000);
      expect(await fs.readdir(folder).catch(() => [])).toEqual([]);
    } finally {
      await fs.writeFile(path.join(root, 'system'), 'Linux x86_64\n');
      await fs.rm(path.join(root, 'server-bin/tar'), { force: true });
    }
  }, TEST_MS);
});

describe.skipIf(!SSHD)('a server that nobody can trust', () => {
  let folder: string;
  beforeAll(async () => { folder = await fs.realpath(await fs.mkdtemp('/tmp/tm-hostile-')); });
  afterEach(() => {
    for (const link of links.splice(0)) link.close();
    process.env.PATH = systemPath;
  });
  afterAll(async () => {
    for (const archive of archives) await fs.rm(path.dirname(archive), { recursive: true, force: true });
    for (const { remove } of programs.splice(0)) remove();
    await fs.rm(folder, { recursive: true, force: true });
  });

  /** A server that answers with what `script` does, in place of `ssh`. */
  async function hostile(script: string) {
    await fs.writeFile(path.join(folder, 'server.cjs'), `const say = (text) => process.stdout.write(text); const hello = '\\n@@task-monki ' + JSON.stringify({ version: ${JSON.stringify(version)} }) + '\\n';\n${script}`);
    await program(path.join(folder, 'ssh'), `for last; do :; done; exec ${process.execPath} ${folder}/server.cjs "$last"`);
    process.env.PATH = `${folder}:${systemPath}`;
    return open();
  }
  const HTTP = `const { Duplex } = require('node:stream'), http2 = require('node:http2');
    const serve = (onStream) => { const server = http2.createServer(); server.on('stream', onStream); say(hello); server.emit('connection', Duplex.from({ readable: process.stdin, writable: process.stdout })); };`;

  it.each([
    ['an endless text before its line', `const more = () => { while (process.stdout.write('x'.repeat(65536))); process.stdout.once('drain', more); }; more();`],
    ['a line that is no answer', `say('\\n@@task-monki [not json\\n'); setInterval(() => {}, 1000);`],
    ['another protocol than HTTP/2', `say(hello + 'HTTP/1.1 200 OK\\r\\n\\r\\n'.repeat(50)); setInterval(() => {}, 1000);`]
  ])('is not taken for a host: %s', async (_what, script) => {
    const { states } = await hostile(script);
    // It is tried again.
    await vi.waitFor(() => expect(states().length).toBeGreaterThan(2), 10_000);
    expect(states()).not.toContain('ready');
  }, TEST_MS);

  it('is called away after 30 seconds without an answer, and is tried on until it answers', async () => {
    // The programs still need real time.
    const wait = setTimeout;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const { last, link } = await hostile(`if (!require('node:fs').existsSync(__dirname + '/back')) process.exit(255);
        ${HTTP} serve((stream) => stream.respond({ ':status': 200 }));`);
      const pass = async (ms: number, done: () => boolean) => {
        for (let passed = 0; passed < ms && !done(); passed += 500) {
          await vi.advanceTimersByTimeAsync(500);
          await new Promise((resolve) => wait(resolve, 30));
        }
      };
      await pass(29_000, () => false);
      expect(last()).toEqual({ state: 'starting', server: 'my-server' });
      await pass(5_000, () => last()?.state === 'stopped');
      expect(last()).toMatchObject({ state: 'stopped', failure: 'AWAY' });

      await fs.writeFile(path.join(folder, 'back'), '');
      link.restart();
      await pass(60_000, () => last()?.state === 'ready');
      expect(last()).toEqual({ state: 'ready' });
    } finally {
      vi.useRealTimers();
    }
  }, TEST_MS);

  it('gets one program, and no second one, when it says that it has none', async () => {
    const { last } = await hostile(`require('node:fs').appendFileSync(__dirname + '/runs', '.'); process.stdin.resume().on('end', () => process.exit(0));
      if (process.argv[2].includes('relay.js')) { say('\\n@@task-monki {"system":"Linux x86_64","glibc":"glibc 2.39"}\\n'); process.exitCode = 0; process.stdin.destroy(); }`);
    await vi.waitFor(() => expect(last()).toMatchObject({ failure: 'HOST' }), 20_000);
    expect(await fs.readFile(path.join(folder, 'runs'), 'utf8')).toBe('...');
  }, TEST_MS);

  it('is not asked again and again when it always names an older version', async () => {
    const { last } = await hostile(`require('node:fs').appendFileSync(__dirname + '/older', '.');
      say('\\n@@task-monki ' + (process.argv[2].includes(' work;') ? '{"work":false}' : process.argv[2].includes(' stop;') ? '{"stopping":true}' : '{"failed":"OTHER_VERSION","version":"0.0.1"}') + '\\n');`);
    await vi.waitFor(() => expect(last()).toMatchObject({ failure: 'HOST' }), 20_000);
    expect(await fs.readFile(path.join(folder, 'older'), 'utf8')).toBe('....');
  }, TEST_MS);

  it('is updated after a line that broke while its older host was asked', async () => {
    const { last } = await hostile(`${HTTP} const fs = require('node:fs'), asked = __dirname + '/asked', question = /relay\\.js\\S* \\S* (\\w*);/.exec(process.argv[2])[1] || 'connect';
      fs.appendFileSync(asked, question + ' '); const all = fs.readFileSync(asked, 'utf8').trim().split(' ');
      if (question === 'connect' && all.includes('stop')) serve((stream) => stream.respond({ ':status': 200 }));
      else if (question === 'work' && all.length === 2) process.exit(255);
      else say('\\n@@task-monki ' + { connect: '{"failed":"OTHER_VERSION","version":"0.0.1"}', work: '{"work":false}', stop: '{"stopping":true}' }[question] + '\\n');`);
    await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 20_000);
    expect(await fs.readFile(path.join(folder, 'asked'), 'utf8')).toBe('connect work connect work stop connect ');
  }, TEST_MS);

  it('loses the line with an endless frame, and the page is told', async () => {
    const { link, states } = await hostile(`${HTTP} const part = Buffer.alloc(1 << 20, 'x');
      serve((stream) => { stream.on('error', () => {}); stream.respond({ ':status': 200 }); stream.write('{"t":"welcome"}\\n');
        const more = () => { while (!stream.destroyed && stream.write(part)); if (!stream.destroyed) stream.once('drain', more); }; more(); });`);
    const page = openPage(link);
    await expect(page.call('getBoardSnapshot')).rejects.toMatchObject({ code: 'HOST_OFFLINE' });
    expect(states().slice(0, 3)).toEqual(['starting', 'ready', 'restarting']);
  }, TEST_MS);
});

it('takes a name as ssh does, and none that ssh could read as an option', () => {
  for (const name of ['my-server', 'me@10.0.0.4', 'dev.example.com', 'me@fe80::1']) expect(isServerName(name), name).toBe(true);
  for (const name of ['', '-oProxyCommand=touch x', '-lroot', 'a b', 'a;b', '$(touch x)', '`x`', 'a\nb', '@host', 'x'.repeat(300)]) expect(isServerName(name), name).toBe(false);
});

async function program(file: string, script: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

/** The account's home on the server, for one test. */
async function useHome(folder: string, starts = true): Promise<string> {
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(root, 'home-now'), folder);
  if (starts) homes.add(folder);
  return folder;
}

/** A host of another version as the fixed lines describe it, with its program's folder. */
async function olderHost(folder: string, work: boolean, as = '0.0.1') {
  await fs.mkdir(path.join(folder, as), { recursive: true });
  await fs.mkdir(path.join(folder, 'data'), { mode: 0o700 });
  const asked: string[] = [];
  const host = net.createServer((socket) => socket.once('data', (line) => {
    socket.on('error', () => undefined);
    const question = line.toString().trim();
    asked.push(question);
    if (question !== 'stop') return socket.end(`${JSON.stringify(question === 'work' ? { work } : { version: as })}\n`);
    host.close();
    socket.end('{"stopping":true}\n');
  }));
  olderHosts.push(host);
  await once(host.listen(path.join(folder, 'data/host.sock')), 'listening');
  return { asked };
}

/** An account with the program installed as a person has it, a setting in its data, and its host stopped unless it `runs`. */
async function installed(name: string, runs = false) {
  const folder = path.join(await useHome(path.join(root, name.replaceAll(/\W+/gu, '-'))), '.task-monki/server');
  const { link, last } = open();
  await vi.waitFor(() => expect(last()).toEqual({ state: 'ready' }), 30_000);
  const state = { theme: 'dark' };
  await openPage(link).call('updateAppSettings', state);
  link.close();
  if (!runs) execFileSync(process.execPath, [programs[0]!.relay, path.join(folder, 'data'), 'stop']);
  return { folder, state };
}

async function install(as: string): Promise<void> {
  const built = buildServerProgram(as);
  programs.push(built);
  await fs.mkdir(path.join(home, '.task-monki/server'), { recursive: true });
  await fs.symlink(built.folder, path.join(home, '.task-monki/server', as));
}

/** The person's configuration: their server with these lines more, and a machine to jump over. */
function config(lines: readonly string[] = []): Promise<void> {
  return fs.writeFile(path.join(root, 'config'), server.config('my-server', ...lines) + server.config('the-jump'));
}

function open(as = version) {
  const seen: HostStatus[] = [];
  const link: ServerLink = new ServerLink({
    name: 'my-server', version: as, buildProgram: async () => {
      const archive = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'tm-archive-')), 'server.tgz');
      if (programs.length === 0) programs.push(buildServerProgram());
      execFileSync('tar', ['czf', archive, '-C', packed ?? programs[0]!.folder, 'app', 'node']);
      archives.push(archive);
      return archive;
    }, onStatus: (status) => {
      seen.push(status);
      for (const listener of pages.get(link) ?? []) listener(status);
    }
  });
  links.push(link);
  link.restart();
  return { link, seen, states: () => ['starting', ...seen.map((status) => status.state)], last: () => seen.at(-1) };
}

const pages = new WeakMap<ServerLink, Set<(status: HostStatus) => void>>();

/** The page's own transport over the link, as main and the preload join them. */
function openPage(link: ServerLink) {
  const receivers: Array<(event: MessageEvent) => void> = [];
  const win = { addEventListener: (_type: string, listener: (event: MessageEvent) => void) => receivers.push(listener) } as unknown as Window;
  const listeners = pages.get(link) ?? new Set();
  pages.set(link, listeners);
  const transport = createMessagePortHostTransport({
    connectHost: async (request: number) => {
      const { port1, port2 } = new MessageChannel();
      const port = port1 as unknown as { on(event: string, listener: (value?: unknown) => void): void };
      const joined = link.connect({
        on: (event: 'message' | 'close', listener: (event: { data: unknown }) => void) => port.on(event, (data) => listener({ data })),
        postMessage: (message: unknown) => port1.postMessage(message), start: () => port1.start(), close: () => port1.close()
      } as PagePort);
      if (joined) setTimeout(() => {
        for (const receive of receivers) receive({ source: win, data: { type: IPC_HOST_PORT_CHANNEL, request, lines: true }, ports: [port2] } as unknown as MessageEvent);
      });
      return link.status();
    },
    onHostStatus: (listener: (status: HostStatus) => void) => (listeners.add(listener), () => listeners.delete(listener))
  } as unknown as TaskMonkiDesktopBridge, win);
  let reconnected = 0;
  transport.onEvent((event) => { if (isHostReconnected(event)) reconnected += 1; });
  return { call: (op: string, input?: unknown) => transport.call(op, input), reconnected: () => reconnected };
}
