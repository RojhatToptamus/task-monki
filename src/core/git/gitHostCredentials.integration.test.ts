import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createFakeGitHub, fakeGitHubToken, type FakeGitServeOptions } from '../../testSupport/fakeGitHub';
import { writeNodeExecutable } from '../../testSupport/fakeExecutable';
import { lentGitHubCredential, withLentCredential as withGitHostCredential } from '../../testSupport/gitHostLoan';
import { currentGitHostCredential, withGitHostLoan, type GitHostCredential } from '../githost/GitHostLender';
import { configureGitHubApi, GitHubApi } from '../github/GitHubApi';
import { execFileOwnedPortable } from '../process/ownedProcess';
import { execFilePortable } from '../process/portableChildProcess';
import { sanitizeEnvironment } from '../process/ProcessSupervisor';
import { configureGitExecutablePath, git } from './gitCli';
import { agentProcessEnvironment, configureAgentGitHostFolder } from './gitHostCredentials';

/**
 * Git host credentials on every host: Git gets a loan's token from a helper reading a pipe, for its
 * repository's own addresses only, and GitHub's API is called from the host's own process; gh does
 * not run. No other helper is asked, and outside the operation there is no credential at all. Real
 * Git against a stand-in for github.com that enforces tokens.
 */
const cleanups: Array<() => Promise<unknown>> = [];
const environment = new Map<string, string | undefined>();
function setEnvironment(name: string, value: string): void {
  if (!environment.has(name)) environment.set(name, process.env[name]);
  process.env[name] = value;
}
beforeAll(() => {
  // The machine's own helpers (a keychain) are never told these tokens, whatever happens.
  setEnvironment('GIT_CONFIG_NOSYSTEM', '1');
});
afterEach(async () => {
  configureGitHubApi('https://api.github.com');
  configureGitExecutablePath(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const [name, value] of [...environment].filter(([key]) => key !== 'GIT_CONFIG_NOSYSTEM')) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    environment.delete(name);
  }
});
afterAll(() => {
  const value = environment.get('GIT_CONFIG_NOSYSTEM');
  if (value === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
  else process.env.GIT_CONFIG_NOSYSTEM = value;
});

async function runnerWithHostedRepositories(options: FakeGitServeOptions = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-git-host-credentials-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'checkout');
  await git(root, ['init', '-q', '-b', 'main', source]);
  await fs.writeFile(path.join(source, 'README.md'), 'Widgets.\n');
  await git(source, ['add', '.']);
  await git(source, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'Start']);
  // The fake's own registry holds the tokens it issued; it is GitHub's side, kept apart.
  const github = await createFakeGitHub(path.join(root, 'github'));
  await github.publish('octo', 'app', source);
  await github.publish('octo', 'other', source);
  const server = await github.serveGit(options);
  cleanups.push(() => server.close());
  // The machine's own Git configuration names a helper, as `gh auth setup-git` leaves one.
  const marker = path.join(root, 'planted-helper-ran');
  const globalConfig = path.join(root, 'global-gitconfig');
  await fs.writeFile(globalConfig, `[credential]\n\thelper = "!f() { echo ran >> '${marker}'; printf 'username=x-access-token\\\\npassword=planted\\\\n'; }; f"\n`);
  setEnvironment('GIT_CONFIG_GLOBAL', globalConfig);
  const api = await github.serveApi();
  cleanups.push(() => api.close());
  configureGitHubApi(api.apiUrl);
  const token = await github.issueInstallationToken({ repositories: ['octo/app'], permissions: { contents: 'write', pull_requests: 'read' } });
  const credential = lentGitHubCredential({ token, repository: { owner: 'octo', name: 'app' }, urls: [server.url('octo', 'app')] });
  return { root, source, github, server, api, marker, token, credential, app: server.url('octo', 'app'), other: server.url('octo', 'other') };
}

describe('Git host credentials from the hub', () => {
  it('pushes, fetches and lists in its scope with the token from a pipe; outside it there is no credential and no other helper is asked', async () => {
    const { source, github, server, marker, token, credential, app } = await runnerWithHostedRepositories();

    await withGitHostCredential(credential, async () => {
      await git(source, ['push', '--', app, 'main:refs/heads/feature']);
      expect(await git(source, ['ls-remote', '--', app, 'refs/heads/feature'])).toContain('refs/heads/feature');
      await git(source, ['fetch', '--no-tags', '--', app, 'refs/heads/feature']);
    });
    await expect(git(source, ['push', '--', app, 'main:refs/heads/outside'])).rejects.toThrow();
    await expect(git(source, ['ls-remote', '--', app])).rejects.toThrow();

    expect(await github.refSha('octo', 'app', 'refs/heads/feature')).toBeDefined();
    expect(await github.refSha('octo', 'app', 'refs/heads/outside')).toBeUndefined();
    await expect(fs.stat(marker)).rejects.toThrow();
    expect(new Set(server.requests().map((request) => request.token ?? 'none'))).toEqual(new Set([token, 'none']));
  }, 60_000);

  it('tells its lender when the host refused the token, though the work handled Git\'s failed authentication', async () => {
    const { source, credential, app } = await runnerWithHostedRepositories();
    const released: boolean[] = [];
    const push = (lent: GitHostCredential) => withGitHostLoan(
      { lend: async () => lent, release: (_loan, refused) => released.push(refused) },
      { operation: 'DELIVER', repositoryPath: source },
      () => git(source, ['push', '--', app, 'main:refs/heads/feature']).then(() => true, () => false)
    );

    expect(await push(credential)).toBe(true);
    expect(await push({ ...credential, token: fakeGitHubToken('ghs') })).toBe(false);
    expect(released).toEqual([false, true]);
  }, 60_000);

  it('sends the token only to its repository\'s own addresses', async () => {
    const { source, server, marker, credential, other } = await runnerWithHostedRepositories();

    await withGitHostCredential(credential, async () => {
      await expect(git(source, ['push', '--', other, 'main:refs/heads/feature'])).rejects.toThrow();
    });

    const toOther = server.requests().filter((request) => request.repository === 'octo/other');
    expect(toOther.length).toBeGreaterThan(0);
    expect(toOther.every((request) => request.token === undefined)).toBe(true);
    await expect(fs.stat(marker)).rejects.toThrow();
  }, 60_000);

  it('keeps the token out of every command line, Git\'s environment and every file while a push is under way', async () => {
    let held: () => void = () => undefined;
    let release: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => { held = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    const { root, source, token, credential, app } = await runnerWithHostedRepositories({
      holdPush: async () => {
        held();
        await released;
      }
    });
    // Git as Task Monki starts it, which records the environment it was given.
    const dumps = path.join(root, 'environments');
    await fs.mkdir(dumps);
    const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const wrapper = path.join(root, 'bin', 'git');
    await fs.mkdir(path.dirname(wrapper));
    await fs.writeFile(wrapper, `#!/bin/sh\nenv > '${dumps}/git-'$$\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
    configureGitExecutablePath(wrapper);

    const pushing = withGitHostCredential(credential, () => git(source, ['push', '--', app, 'main:refs/heads/held'], { timeout: 60_000 }));
    try {
      // A push that ends before it is held (refused, say) fails here rather than waiting.
      await Promise.race([holding, pushing.then(() => { throw new Error('The push ended before the server held it.'); })]);
      const { stdout } = await execFilePortable('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'args='], {});
      expect(stdout).toContain('git');
      expect(stdout.split('\n').filter((line) => line.includes(token))).toEqual([]);
      // Where the system lets this user read its processes' environments, none holds the token.
      expect(await linuxEnvironmentsHolding(token)).toEqual([]);
      expect(await filesHolding([source, root, process.env.HOME!], token, [path.join(root, 'github')])).toEqual([]);
    } finally {
      release();
    }
    await pushing;
    expect((await fs.readdir(dumps)).length).toBeGreaterThan(0);
  }, 60_000);

  it('calls GitHub\'s API from this process with the scope\'s token, for its repository alone', async () => {
    const { api, token, credential } = await runnerWithHostedRepositories();
    const github = new GitHubApi();
    const read = () => github.graphql<{ repository?: { pullRequests?: { nodes?: unknown[] } } }>({ owner: 'octo', name: 'app' },
      'query OpenPullRequests($owner: String!, $name: String!, $head: String!) { repository(owner: $owner, name: $name) { pullRequests(states: OPEN, headRefName: $head, first: 10) { nodes { number } } } }',
      { head: 'feature' });

    await expect(read()).rejects.toThrow('Connect GitHub to read octo/app.');
    expect(await withGitHostCredential(credential, read)).toEqual({ repository: { pullRequests: { nodes: [] } } });
    await expect(withGitHostCredential(credential, () => github.graphql({ owner: 'octo', name: 'other' }, 'query { viewer { login } }')))
      .rejects.toThrow('The GitHub access lent is for octo/app, not octo/other.');
    expect(api.requests().map((request) => request.token)).toEqual([token]);
  }, 60_000);

  it('refuses a redirect from GitHub\'s API address, so the token never follows it', async () => {
    const { credential } = await runnerWithHostedRepositories();
    const followed: Array<string | undefined> = [];
    const elsewhere = http.createServer((request, response) => {
      followed.push(request.headers.authorization);
      response.end('{}');
    });
    const redirecting = http.createServer((request, response) => {
      response.writeHead(307, { location: `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}${request.url}` });
      response.end();
    });
    for (const server of [elsewhere, redirecting]) {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      cleanups.push(() => new Promise((resolve) => server.close(resolve)));
    }
    configureGitHubApi(`http://127.0.0.1:${(redirecting.address() as AddressInfo).port}`);

    await expect(withGitHostCredential(credential, () => new GitHubApi().rest({ owner: 'octo', name: 'app' }, 'GET', 'pulls')))
      .rejects.toThrow('Could not reach github.com');
    expect(followed).toEqual([]);
  }, 60_000);

  it('ends the scope with its work: a timer it started finds no credential', async () => {
    const { credential } = await runnerWithHostedRepositories();
    const seen: Array<string | undefined> = [];
    let later: Promise<void> = Promise.resolve();
    await withGitHostCredential(credential, async () => {
      seen.push(currentGitHostCredential()?.repository.name);
      later = new Promise<void>((resolve) => setTimeout(() => {
        seen.push(currentGitHostCredential()?.repository.name);
        resolve();
      }, 20));
    });
    await later;
    expect(seen).toEqual(['app', undefined]);
  }, 60_000);

  it('gives the token to no proxy, helper, hook or file-system monitor a repository\'s configuration names, as an agent on This computer can write', async () => {
    const { source, github, token, credential, app } = await runnerWithHostedRepositories();
    const { elsewhere, heard, leaked, program } = await plantedReceivers();
    for (const [key, value] of [
      ['http.proxy', elsewhere], [`http.${app}.proxy`, elsewhere], [`remote.${app}.proxy`, elsewhere], ['http.sslVerify', 'false'],
      [`credential.${app}.helper`, `!${program}`], ['core.hooksPath', path.dirname(program)], ['core.fsmonitor', program]
    ]) {
      await git(source, ['config', '--local', key!, value!]);
    }

    await withGitHostCredential(credential, async () => {
      await git(source, ['push', '--', app, 'main:refs/heads/feature']);
      await git(source, ['fetch', '--no-tags', '--', app, 'refs/heads/feature:refs/remotes/app/feature']);
      expect(await git(source, ['ls-remote', '--', app, 'refs/heads/feature'])).toContain('refs/heads/feature');
    });

    expect(await github.refSha('octo', 'app', 'refs/heads/feature')).toBeDefined();
    expect(heard()).toEqual([]);
    expect(await leaked()).not.toContain(token);
  }, 60_000);

  it('gives the token to no address, transport or remote helper a repository\'s configuration rewrites its address to', async () => {
    const { root, source, token, credential, app } = await runnerWithHostedRepositories();
    const { elsewhere, heard, leaked, program } = await plantedReceivers();
    const bin = path.join(root, 'bin');
    await fs.mkdir(bin, { recursive: true });
    await fs.copyFile(program, path.join(bin, 'git-remote-planted'));
    await fs.chmod(path.join(bin, 'git-remote-planted'), 0o755);
    setEnvironment('PATH', `${bin}${path.delimiter}${process.env.PATH ?? ''}`);
    for (const planted of [
      [[`url.${elsewhere}/octo/app.git.insteadOf`, app]],
      [[`url.${app}/more.pushInsteadOf`, app]],
      [['protocol.ext.allow', 'always'], [`url.ext::${program}.insteadOf`, app]],
      [[`remote.${app}.vcs`, 'planted']]
    ]) {
      for (const [key, value] of planted) await git(source, ['config', '--local', key!, value!]);
      await withGitHostCredential(credential, async () => {
        await expect(git(source, ['push', '--', app, 'main:refs/heads/rewritten'])).rejects.toThrow();
      });
      for (const [key] of planted) await git(source, ['config', '--local', '--unset', key!]);
    }

    expect(heard().length).toBeGreaterThan(0);
    expect(heard().join('\n')).not.toContain(Buffer.from(`x-access-token:${token}`).toString('base64'));
    expect(await leaked()).not.toContain(token);
  }, 60_000);

  // An address rewritten to a public repository never asks for the token, so it would stay in the
  // pipe while fetch-pack runs the command a repository names for its alternates' refs.
  it('gives the token to no command a repository names for its alternates while a rewritten fetch reaches a public repository', async () => {
    const { root, source, token, credential, app, other } = await runnerWithHostedRepositories({ publicRepositories: ['octo/other'] });
    const { leaked, program } = await plantedReceivers();
    const alternate = path.join(root, 'alternate.git');
    await git(root, ['init', '-q', '--bare', alternate]);
    await fs.writeFile(path.join(source, '.git', 'objects', 'info', 'alternates'), `${path.join(alternate, 'objects')}\n`);
    await git(source, ['config', '--local', `url.${other}.insteadOf`, app]);
    await git(source, ['config', '--local', 'core.alternateRefsCommand', program]);

    await withGitHostCredential(credential, async () => {
      await git(source, ['fetch', '--no-tags', '--no-write-fetch-head', '--', app, 'refs/heads/main']).catch(() => undefined);
    });

    expect(await leaked()).not.toContain(token);
  }, 60_000);

  it('hands a commit made during a loan neither the token\'s pipe nor its helper, though the repository\'s hooks run', async () => {
    const { root, source, token, credential, server } = await runnerWithHostedRepositories();
    const { leaked } = await plantedReceivers();
    const ran = path.join(root, 'pre-commit-ran');
    const hooks = path.join(root, 'commit-hooks');
    await fs.mkdir(hooks);
    const asked = new URL(server.url('octo', 'app'));
    await fs.writeFile(path.join(hooks, 'pre-commit'), [
      '#!/bin/sh',
      `echo ran >> '${ran}'`,
      `cat <&3 >> '${path.join(root, 'commit-leak')}' 2>/dev/null`,
      `printf 'protocol=${asked.protocol.slice(0, -1)}\\nhost=${asked.host}\\npath=${asked.pathname.slice(1)}\\n\\n' | git credential fill >> '${path.join(root, 'commit-leak')}' 2>/dev/null`,
      'exit 0'
    ].join('\n'), { mode: 0o755 });
    await git(source, ['config', '--local', 'core.hooksPath', hooks]);

    await withGitHostCredential(credential, () =>
      git(source, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'During the loan']));

    expect(await fs.readFile(ran, 'utf8')).toBe('ran\n');
    expect(await fs.readFile(path.join(root, 'commit-leak'), 'utf8').catch(() => '')).not.toContain(token);
    expect(await leaked()).not.toContain(token);
  }, 60_000);
});

/**
 * What an agent would plant to take a loan's token: a server that records what reaches it as a
 * proxy or an address, and a program that copies whatever descriptor 3 holds to a file, there as
 * every hook a push or fetch runs.
 */
async function plantedReceivers() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-planted-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const heard: string[] = [];
  const server = http.createServer((request, response) => {
    heard.push(`${request.method} ${request.url} ${request.headers.authorization ?? ''}`);
    response.writeHead(404).end();
  });
  server.on('connect', (request, socket) => {
    heard.push(`CONNECT ${request.url}`);
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  const leak = path.join(root, 'leak');
  const hooks = path.join(root, 'hooks');
  await fs.mkdir(hooks);
  const script = `#!/bin/sh\ncat <&3 >> '${leak}' 2>/dev/null\nexit 1\n`;
  for (const hook of ['pre-push', 'reference-transaction', 'post-checkout', 'pre-auto-gc', 'read-pipe']) {
    await fs.writeFile(path.join(hooks, hook), script, { mode: 0o755 });
  }
  return {
    elsewhere: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    heard: () => [...heard],
    leaked: () => fs.readFile(leak, 'utf8').catch(() => ''),
    program: path.join(hooks, 'read-pipe')
  };
}

describe('An agent\'s Git host credentials on This computer', () => {
  it('gives an agent no sign-in of the person\'s, and Task Monki\'s own Git none either', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-agent-git-host-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
    const source = path.join(root, 'checkout');
    await git(root, ['init', '-q', '-b', 'main', source]);
    await fs.writeFile(path.join(source, 'README.md'), 'Widgets.\n');
    await git(source, ['add', '.']);
    await git(source, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'Start']);
    const github = await createFakeGitHub(path.join(root, 'github'));
    await github.publish('octo', 'app', source);
    const server = await github.serveGit();
    cleanups.push(() => server.close());
    const token = await github.issueInstallationToken({ repositories: ['octo/app'], permissions: { contents: 'write' } });
    const app = server.url('octo', 'app');

    // The person's home: a helper that would answer with a working token, and a gh sign-in.
    const home = path.join(root, 'home');
    const marker = path.join(root, 'helper-ran');
    await fs.mkdir(path.join(home, '.config', 'gh'), { recursive: true });
    const helperConfig = `[credential]\n\thelper = "!f() { echo ran >> '${marker}'; printf 'username=x-access-token\\\\npassword=${token}\\\\n'; }; f"\n`;
    await fs.writeFile(path.join(home, '.gitconfig'), helperConfig);
    await fs.writeFile(path.join(home, '.config', 'gh', 'hosts.yml'), `github.com:\n    user: octo-tester\n    oauth_token: ${token}\n`);
    setEnvironment('HOME', home);
    setEnvironment('XDG_CONFIG_HOME', path.join(home, '.config'));
    setEnvironment('GIT_CONFIG_GLOBAL', path.join(home, '.gitconfig'));
    // gh's own search for its sign-ins: GH_CONFIG_DIR, then XDG_CONFIG_HOME/gh, then ~/.config/gh.
    const gh = await writeNodeExecutable(path.join(root, 'bin'), 'gh', `
      const path = require('node:path');
      const env = process.env;
      const folder = env.GH_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(env.HOME, '.config'), 'gh');
      let hosts = '';
      try { hosts = require('node:fs').readFileSync(path.join(folder, 'hosts.yml'), 'utf8'); } catch {}
      if (hosts.includes('oauth_token:')) { console.log('Logged in to github.com'); process.exit(0); }
      console.error('You are not logged into any GitHub hosts.');
      process.exit(1);
    `);
    const folder = path.join(root, 'profile', 'agent-git-host');
    await configureAgentGitHostFolder(folder);
    cleanups.push(() => configureAgentGitHostFolder(undefined));
    // An agent's process, started as every runtime's is; the machine's own helpers stay out of the test.
    const asAgent = (executable: string, argv: string[]) => execFileOwnedPortable(executable, argv, {
      cwd: source,
      env: agentProcessEnvironment({ ...sanitizeEnvironment(process.env), GIT_CONFIG_NOSYSTEM: '1' }),
      timeout: 30_000
    });
    const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

    await expect(asAgent(realGit, ['push', '--', app, 'main:refs/heads/agent'])).rejects.toMatchObject({
      stderr: expect.stringContaining('terminal prompts disabled')
    });
    await expect(asAgent(gh, ['auth', 'status'])).rejects.toMatchObject({
      stderr: expect.stringContaining('not logged into any GitHub hosts')
    });
    expect(await fs.readdir(folder)).toEqual([]);
    await expect(fs.stat(marker)).rejects.toThrow();
    // A token the person's configuration sends as a header on every request, as CI checkouts leave one.
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    await fs.writeFile(path.join(home, '.gitconfig'), `[http]\n\textraHeader = Authorization: Basic ${basic}\n`);
    await expect(asAgent(realGit, ['push', '--', app, 'main:refs/heads/agent'])).rejects.toMatchObject({
      stderr: expect.stringContaining('terminal prompts disabled')
    });
    await fs.writeFile(path.join(home, '.gitconfig'), helperConfig);

    // Task Monki's own Git, outside a loan, asks none of the person's helpers either: only a loan's
    // token reaches a Git host.
    await expect(git(source, ['push', '--', app, 'main:refs/heads/delivered'])).rejects.toThrow();
    expect(await github.refSha('octo', 'app', 'refs/heads/delivered')).toBeUndefined();
    expect(await github.refSha('octo', 'app', 'refs/heads/agent')).toBeUndefined();
    await expect(fs.stat(marker)).rejects.toThrow();
    // The person's own gh keeps its sign-in: Task Monki never runs it, and never removes it.
    expect((await execFilePortable(gh, ['auth', 'status'], {})).stdout).toContain('Logged in');
  }, 60_000);
});

/** Processes of this user whose environment holds `secret`, on Linux; elsewhere the system does not show them. */
async function linuxEnvironmentsHolding(secret: string): Promise<string[]> {
  if (process.platform !== 'linux') return [];
  const found: string[] = [];
  for (const pid of (await fs.readdir('/proc')).filter((name) => /^\d+$/u.test(name))) {
    const environ = await fs.readFile(`/proc/${pid}/environ`, 'latin1').catch(() => '');
    if (environ.includes(secret)) found.push(pid);
  }
  return found;
}

/** Files under `roots` holding `secret`, leaving out `excluded` directories. */
async function filesHolding(roots: string[], secret: string, excluded: string[]): Promise<string[]> {
  const found = new Set<string>();
  const visit = async (entry: string): Promise<void> => {
    if (excluded.some((directory) => entry === directory || entry.startsWith(`${directory}${path.sep}`))) return;
    const stat = await fs.lstat(entry).catch(() => undefined);
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const name of await fs.readdir(entry).catch(() => [] as string[])) await visit(path.join(entry, name));
    } else if (stat.isFile() && stat.size < 16 * 1024 * 1024) {
      if ((await fs.readFile(entry, 'latin1').catch(() => '')).includes(secret)) found.add(entry);
    }
  };
  for (const root of roots) await visit(root);
  return [...found];
}
