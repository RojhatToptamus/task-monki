import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { git } from '../core/git/gitCli';
import { createFakeGitHub, type FakeGitServer } from './fakeGitHub';

/**
 * The Git credential tests rest on this stand-in for github.com: if its Git server served any
 * token, or none, they would pass whatever Task Monki sent.
 */
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// No helper of the machine's (a keychain) is asked or told about these tokens.
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };

async function hostedRepositories() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-fake-github-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  await git(root, ['init', '-q', '-b', 'main', source]);
  await fs.writeFile(path.join(source, 'README.md'), 'Widgets.\n');
  await git(source, ['add', '.']);
  await git(source, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'Start']);
  const github = await createFakeGitHub(root);
  await github.publish('octo', 'app', source);
  await github.publish('octo', 'other', source);
  const server = await github.serveGit();
  cleanups.push(() => server.close());
  return { github, server, source };
}

/** The address with a token in it, as Git sends it: Basic, `x-access-token:<token>`. */
function address(server: FakeGitServer, repo: string, token?: string): string {
  const url = server.url('octo', repo);
  return token ? url.replace('http://', `http://x-access-token:${token}@`) : url;
}

function run(cwd: string, argv: string[]) {
  return git(cwd, ['-c', 'credential.helper=', ...argv], { timeout: 30_000, env: GIT_ENV });
}

describe('the fake GitHub\'s Git server', () => {
  it('serves an installation token only its repositories, and takes a push only from one that may write', async () => {
    const { github, server, source } = await hostedRepositories();
    const reader = await github.issueInstallationToken({ repositories: ['octo/app'], permissions: { contents: 'read' } });
    const writer = await github.issueInstallationToken({ repositories: ['octo/app'], permissions: { contents: 'write' } });

    await expect(run(source, ['ls-remote', address(server, 'app')])).rejects.toThrow();
    await expect(run(source, ['ls-remote', address(server, 'app', reader)])).resolves.toContain('refs/heads/main');
    await expect(run(source, ['push', address(server, 'app', reader), 'main:refs/heads/by-reader'])).rejects.toThrow();
    await run(source, ['push', address(server, 'app', writer), 'main:refs/heads/by-writer']);
    await expect(run(source, ['push', address(server, 'other', writer), 'main:refs/heads/by-writer'])).rejects.toThrow();
    await github.revokeToken(writer);
    await expect(run(source, ['push', address(server, 'app', writer), 'main:refs/heads/after-revoke'])).rejects.toThrow();

    expect(await github.refSha('octo', 'app', 'refs/heads/by-writer')).toBeDefined();
    for (const ref of ['by-reader', 'after-revoke']) expect(await github.refSha('octo', 'app', `refs/heads/${ref}`)).toBeUndefined();
    expect(await github.refSha('octo', 'other', 'refs/heads/by-writer')).toBeUndefined();
    expect(server.requests().filter((request) => request.repository === 'octo/other').map((request) => request.status)).toContain(403);
  }, 60_000);

  it('serves a member token where both the member and the installation reach, at the member\'s own level', async () => {
    const { github, server, source } = await hostedRepositories();
    await github.setInstallation({ id: 176614235, repositories: ['octo/app'] });
    await github.setUser('dana', { id: 7, access: { 'octo/app': 'write', 'octo/other': 'write' } });
    await github.setUser('lee', { id: 8, access: { 'octo/app': 'read' } });
    const dana = await github.issueMemberToken('dana');
    const lee = await github.issueMemberToken('lee');

    await run(source, ['push', address(server, 'app', dana), 'main:refs/heads/by-dana']);
    // Dana may write octo/other, but the installation does not reach it.
    await expect(run(source, ['push', address(server, 'other', dana), 'main:refs/heads/by-dana'])).rejects.toThrow();
    await expect(run(source, ['ls-remote', address(server, 'app', lee)])).resolves.toContain('refs/heads/main');
    await expect(run(source, ['push', address(server, 'app', lee), 'main:refs/heads/by-lee'])).rejects.toThrow();

    expect(await github.refSha('octo', 'app', 'refs/heads/by-dana')).toBeDefined();
    expect(await github.refSha('octo', 'other', 'refs/heads/by-dana')).toBeUndefined();
    expect(await github.refSha('octo', 'app', 'refs/heads/by-lee')).toBeUndefined();
  }, 60_000);
});
