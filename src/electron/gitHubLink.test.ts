import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gitHubTokens } from '../core/github/gitHubAccount';
import type { GitHostLinkStatus } from '../shared/gitHost';
import type { GitHostLendRequest } from '../shared/host/desktopHost';
import { writeNodeExecutable } from '../testSupport/fakeExecutable';
import { createFakeGitHub } from '../testSupport/fakeGitHub';
import { testDirectory } from '../testSupport/testDirectory';
import type { ConnectionKeyEncryption } from './connectionKeys';
import { GitHubLink } from './gitHubLink';

/** This computer's GitHub link in Electron main, with a `gh` that answers what `signIn` last set, and a reversible stand-in for `safeStorage`. */
const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const encryption: ConnectionKeyEncryption = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => Buffer.from(`sealed:${[...plain].reverse().join('')}`),
  decryptString: (sealed: Buffer) => [...sealed.toString().slice('sealed:'.length)].reverse().join('')
};

const request: GitHostLendRequest = { provider: 'GITHUB', repository: { owner: 'acme', name: 'widgets' }, operation: 'DELIVER' };
const webUrl = 'https://github.com';

async function gitHubLink() {
  const root = await testDirectory('tm-github-link-');
  const github = await createFakeGitHub(path.join(root, 'github'));
  const api = await github.serveApi();
  cleanups.push(() => api.close());
  await github.setUser('dana', { id: 7, name: 'Dana Reyes', access: { 'acme/widgets': 'write' } });
  const bin = path.join(root, 'bin');
  const signedIn = path.join(root, 'gh-token');
  const calls = path.join(root, 'gh-calls');
  // Its own token, or gh's words and exit code with none.
  const install = () => writeNodeExecutable(bin, 'gh', `
    const fs = require('node:fs');
    fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify([process.argv.slice(2), process.cwd()]) + '\\n');
    try { process.stdout.write(fs.readFileSync(${JSON.stringify(signedIn)}, 'utf8') + '\\n'); } catch { console.error('no oauth token found for github.com'); process.exit(1); }
  `);
  const previous = process.env.PATH;
  // The machine's own gh is never asked: only Node's folder and this one are on the path.
  process.env.PATH = [bin, path.dirname(process.execPath)].join(path.delimiter);
  cleanups.push(() => { process.env.PATH = previous; });
  const file = path.join(root, 'github-link.json');
  const statuses: GitHostLinkStatus[] = [];
  const cwd = await fs.realpath(root);
  const link = new GitHubLink({
    file, key: 'github', encryption, cwd, tokens: gitHubTokens({ webUrl, apiUrl: api.apiUrl }), emitStatus: (status) => statuses.push(status)
  });
  await link.load();
  return {
    link, github, api, file, statuses, cwd, install,
    signIn: async (token: string | undefined) => { await install(); await (token ? fs.writeFile(signedIn, token) : fs.rm(signedIn, { force: true })); },
    calls: async () => (await fs.readFile(calls, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as [string[], string])
  };
}

// Windows starts no `.cmd` stand-in without a shell, which the link never uses.
describe.skipIf(process.platform === 'win32')('GitHub on This computer through GitHub CLI', () => {
  it('lends the sign-in gh holds for each operation, from the app\'s own folder, and writes it nowhere', async () => {
    const { link, github, api, file, cwd, signIn, calls } = await gitHubLink();
    const token = await github.issueToken('dana');
    await signIn(token);

    expect(await link.status()).toEqual({ state: 'connected', cli: 'SIGNED_IN', account: { login: 'dana' } });
    const loan = {
      ok: true,
      loan: { token, urls: [`${webUrl}/acme/widgets.git`, `${webUrl}/acme/widgets`], login: 'dana' }
    };
    expect(await link.lend(request)).toEqual(loan);
    expect(await link.lend(request)).toEqual(loan);

    expect(new Set((await calls()).map((call) => JSON.stringify(call)))).toEqual(new Set([JSON.stringify([['auth', 'token', '--hostname', 'github.com'], cwd])]));
    // GitHub says once whose a sign-in is, not before every operation.
    expect(api.requests().map((sent) => sent.path)).toEqual(['/api/user']);
    await expect(fs.stat(file)).rejects.toThrow();
  });

  it('follows gh as the person signs in, switches account and signs out in a terminal', async () => {
    const { link, github, signIn, statuses } = await gitHubLink();
    expect(await link.status()).toEqual({ state: 'disconnected', cli: 'MISSING' });
    // Why a paste failed is over once gh signs in.
    expect(await link.connect('not a token')).toMatchObject({ state: 'error', error: 'TOKEN_MALFORMED' });
    await signIn(await github.issueToken('dana'));
    expect(await link.status()).toEqual({ state: 'connected', cli: 'SIGNED_IN', account: { login: 'dana' } });
    await signIn(undefined);
    expect(await link.status()).toEqual({ state: 'disconnected', cli: 'SIGNED_OUT' });
    expect(await link.lend(request)).toEqual({ ok: false, refusal: 'NOT_CONNECTED' });

    await signIn(await github.issueToken('dana'));
    expect(await link.lend(request)).toMatchObject({ ok: true, loan: { login: 'dana' } });
    expect(statuses.at(-1)).toMatchObject({ state: 'connected', account: { login: 'dana' } });
    await github.setUser('lee', { id: 8, access: { 'acme/widgets': 'write' } });
    await signIn(await github.issueToken('lee'));
    expect(await link.lend(request)).toMatchObject({ ok: true, loan: { login: 'lee' } });
    expect(statuses.at(-1)).toMatchObject({ account: { login: 'lee' } });
    await signIn(undefined);
    expect(await link.lend(request)).toEqual({ ok: false, refusal: 'NOT_CONNECTED' });
    expect(statuses.at(-1)).toEqual({ state: 'disconnected', cli: 'SIGNED_OUT' });
  });

  it('expires when GitHub ends the sign-in it lent, and says GitHub cannot be reached rather than that nothing is connected', async () => {
    const { link, github, api, signIn, statuses } = await gitHubLink();
    const token = await github.issueToken('dana');
    await signIn(token);
    await link.lend(request);
    await github.revokeToken(token);
    await link.refused();
    expect(statuses.at(-1)).toEqual({ state: 'expired', cli: 'SIGNED_OUT' });
    expect(await link.lend(request)).toEqual({ ok: false, refusal: 'EXPIRED' });

    await signIn(await github.issueToken('dana'));
    await api.close();
    expect(await link.lend(request)).toEqual({ ok: false, refusal: 'UNAVAILABLE' });
  });

  it('puts a pasted token before gh, keeps gh when a paste is refused, and goes back to it on Disconnect', async () => {
    const { link, github, file, signIn } = await gitHubLink();
    const own = await github.issueToken('dana');
    await signIn(own);
    await link.status();

    expect(await link.connect('gho_notapersonaltoken0123456789')).toMatchObject({ state: 'connected', cli: 'SIGNED_IN', error: 'TOKEN_MALFORMED' });
    expect(await link.connect(await github.issueToken('dana', { classic: ['gist'] }))).toMatchObject({ state: 'connected', error: 'TOKEN_SCOPES' });
    expect(await link.lend(request)).toMatchObject({ ok: true, loan: { token: own } });

    const pasted = await github.issueToken('dana', { fineGrained: { repositories: ['acme/widgets'], permissions: { contents: 'write' } } });
    expect(await link.connect(pasted)).toEqual({ state: 'connected', account: { login: 'dana' }, grantPage: `${webUrl}/settings/personal-access-tokens` });
    expect(await link.lend(request)).toMatchObject({ ok: true, loan: { token: pasted } });
    expect(await fs.readFile(file, 'utf8')).not.toContain(pasted);

    expect(await link.disconnect()).toMatchObject({ state: 'connected', cli: 'SIGNED_IN', grantPage: `${webUrl}/settings/personal-access-tokens` });
    expect(await link.lend(request)).toMatchObject({ ok: true, loan: { token: own } });
  });
});
