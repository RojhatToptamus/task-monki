import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GitHostLinkStatus } from '../shared/gitHost';
import { createFakeGitLab } from '../testSupport/fakeGitLab';
import type { ConnectionKeyEncryption } from './connectionKeys';
import { gitLabTokens } from '../core/gitlab/gitLabAccount';
import { GitHostTokenLink } from './gitHostLink';

/** A pasted token's link in Electron main, here GitLab's, with a vault sealed by a reversible stand-in for `safeStorage`. */
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const encryption: ConnectionKeyEncryption = {
  isEncryptionAvailable: () => true,
  encryptString: (plain: string) => Buffer.from(`sealed:${[...plain].reverse().join('')}`),
  decryptString: (sealed: Buffer) => {
    const text = sealed.toString();
    if (!text.startsWith('sealed:')) throw new Error('not sealed');
    return [...text.slice('sealed:'.length)].reverse().join('');
  }
};

async function gitlabLink(options: { platform?: NodeJS.Platform; encryption?: Partial<ConnectionKeyEncryption> } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-gitlab-link-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const gitlab = await createFakeGitLab(path.join(root, 'gitlab'));
  cleanups.push(() => gitlab.close());
  const file = path.join(root, 'gitlab-link.json');
  const statuses: GitHostLinkStatus[] = [];
  const endpoints = { webUrl: gitlab.webUrl, apiUrl: gitlab.apiUrl };
  const open = () => new GitHostTokenLink({
    file, key: 'gitlab', encryption: { ...encryption, ...options.encryption }, ...(options.platform ? { platform: options.platform } : {}),
    tokens: gitLabTokens(endpoints), emitStatus: (status) => statuses.push(status)
  });
  const link = open();
  await link.load();
  return { file, gitlab, endpoints, link, open, statuses };
}

const project = { owner: 'group/sub', name: 'widgets' };

describe('GitLab on This computer through a pasted token', () => {
  it('checks a token once with GitLab, keeps it sealed, and lends it with its addresses', async () => {
    const { file, gitlab, endpoints, link, open, statuses } = await gitlabLink();

    expect(await link.connect(gitlab.token)).toEqual({
      state: 'connected', account: { login: 'lab-tester' }, grantPage: `${endpoints.webUrl}/-/user_settings/personal_access_tokens`
    });
    expect(statuses.at(-1)?.state).toBe('connected');
    expect((await gitlab.calls()).map((call) => `${call.method} ${call.endpoint}`).sort()).toEqual(['GET personal_access_tokens/self', 'GET user']);
    const stored = await fs.readFile(file, 'utf8');
    expect(stored).not.toContain(gitlab.token);
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    const loan = {
      ok: true,
      loan: {
        token: gitlab.token,
        urls: [`${endpoints.webUrl}/group/sub/widgets.git`, `${endpoints.webUrl}/group/sub/widgets`],
        login: 'lab-tester'
      }
    };
    expect(await link.lend({ provider: 'GITLAB', repository: project, operation: 'DELIVER' })).toEqual(loan);
    // A restart lends the token it kept, without asking GitLab again.
    const restarted = open();
    await restarted.load();
    expect(await restarted.status()).toMatchObject({ state: 'connected', account: { login: 'lab-tester' } });
    expect(await restarted.lend({ provider: 'GITLAB', repository: project, operation: 'FETCH' })).toEqual(loan);
    expect(await gitlab.calls()).toHaveLength(2);
  });

  // Such a token would connect and then fail every delivery at its push. Each says it needs the
  // scopes, not that GitLab refused it: GitLab read it.
  it('refuses a token without the api and write_repository scopes, and checks the account alone where GitLab lacks the token endpoint', async () => {
    const { gitlab, link } = await gitlabLink();

    expect(await link.connect(gitlab.issueToken({ scopes: ['read_api', 'read_repository'] }))).toEqual({ state: 'error', error: 'TOKEN_SCOPES' });
    expect(await link.connect(gitlab.issueToken({ scopes: ['api'] }))).toEqual({ state: 'error', error: 'TOKEN_SCOPES' });
    expect(await link.connect(gitlab.issueToken({ scopes: ['write_repository'] }))).toEqual({ state: 'error', error: 'TOKEN_SCOPES' });
    // Neither api nor read_api: GitLab's token endpoint answers 403.
    expect(await link.connect(gitlab.issueToken({ scopes: ['read_user'] }))).toEqual({ state: 'error', error: 'TOKEN_SCOPES' });
    expect(await link.lend({ provider: 'GITLAB', repository: project, operation: 'FETCH' })).toEqual({ ok: false, refusal: 'NOT_CONNECTED' });

    expect(await link.connect(gitlab.issueToken({ scopes: [], described: false }))).toMatchObject({ state: 'connected', account: { login: 'lab-tester' } });
  });

  it('refuses a token GitLab does not take (401), and a paste that is no GitLab token without sending it, keeping nothing', async () => {
    const { file, gitlab, link } = await gitlabLink();
    gitlab.revoke(gitlab.token);

    expect(await link.connect(gitlab.token)).toEqual({ state: 'error', error: 'TOKEN_REFUSED' });
    // Decided here, so its words never say GitLab refused it.
    expect(await link.connect('ghp_notagitlabtoken0123456789')).toEqual({ state: 'error', error: 'TOKEN_MALFORMED' });

    expect(await gitlab.calls()).toHaveLength(0);
    expect(await fs.readFile(file, 'utf8').catch(() => undefined)).toBeUndefined();
    expect(await link.lend({ provider: 'GITLAB', repository: project, operation: 'FETCH' })).toEqual({ ok: false, refusal: 'NOT_CONNECTED' });
  });

  it('expires when GitLab refuses the token it lent and no longer says whose it is, and is still expired after a restart', async () => {
    const { gitlab, link, open } = await gitlabLink();
    await link.connect(gitlab.token);
    // GitLab also answers 401 to an account that may not do a step: a token it still takes stays connected.
    await link.refused();
    expect((await link.status()).state).toBe('connected');

    gitlab.revoke(gitlab.token);
    await link.refused();

    expect(await link.status()).toMatchObject({ state: 'expired', account: { login: 'lab-tester' } });
    expect(await link.lend({ provider: 'GITLAB', repository: project, operation: 'DELIVER' })).toEqual({ ok: false, refusal: 'EXPIRED' });
    const restarted = open();
    await restarted.load();
    expect(await restarted.status()).toMatchObject({ state: 'expired', account: { login: 'lab-tester' } });
  });

  it('disconnects: later loans are refused, the sealed token is gone, and the card links to the person\'s tokens on GitLab', async () => {
    const { file, gitlab, endpoints, link, open } = await gitlabLink();
    await link.connect(gitlab.token);

    expect(await link.disconnect()).toEqual({ state: 'disconnected', grantPage: `${endpoints.webUrl}/-/user_settings/personal_access_tokens` });

    expect(await link.lend({ provider: 'GITLAB', repository: project, operation: 'FETCH' })).toEqual({ ok: false, refusal: 'NOT_CONNECTED' });
    expect(await fs.readFile(file, 'utf8')).not.toContain('sealed:');
    const restarted = open();
    await restarted.load();
    expect(await restarted.status()).toEqual({ state: 'disconnected' });
  });

  it('keeps no token where this computer has no keychain, and never sends it', async () => {
    const { gitlab, link } = await gitlabLink({ platform: 'linux', encryption: { getSelectedStorageBackend: () => 'basic_text' } });

    expect(await link.connect(gitlab.token)).toEqual({ state: 'error', error: 'KEYCHAIN_UNAVAILABLE' });
    expect(await gitlab.calls()).toEqual([]);
  });
});
