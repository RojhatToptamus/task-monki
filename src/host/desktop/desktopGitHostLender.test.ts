import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { git } from '../../core/git/gitCli';
import { currentGitHostCredential, GitHostTokenRefusedError, hostRefusedCredential } from '../../core/githost/GitHostLender';
import { GitLabApi } from '../../core/gitlab/GitLabApi';
import { gitHostRefusalWords } from '../../shared/gitHost';
import type { GitHostLendRequest, GitHostLoan, GitHostLoanRefusal } from '../../shared/host/desktopHost';
import type { RemoteProvider } from '../../shared/remoteWork';
import { fakeGitHubToken } from '../../testSupport/fakeGitHub';
import { DesktopGitHostLender, desktopGitHostAccess } from './desktopGitHostLender';

/**
 * This computer's calls borrowing GitHub access from Electron main, with main and the service's
 * repository lookup standing in: what borrows, what goes ahead without a loan, and what stops.
 */
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function desktop(answer: { ok: true; loan: GitHostLoan } | { ok: false; refusal: GitHostLoanRefusal }, provider: RemoteProvider = 'GITHUB') {
  const repositoryPath = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-desktop-access-'));
  cleanups.push(() => fs.rm(repositoryPath, { recursive: true, force: true }));
  await git(repositoryPath, ['init', '-q']);
  const asked: GitHostLendRequest[] = [];
  const refusals: RemoteProvider[] = [];
  const lender = new DesktopGitHostLender({
    lend: async (request) => {
      asked.push(request);
      return answer;
    },
    refused: (provider) => refusals.push(provider)
  });
  const service = {
    gitHostTarget: async () => ({ repositoryPath, provider, repository: { owner: 'acme', name: 'widgets' } })
  };
  const access = desktopGitHostAccess(service, lender);
  /** Runs `op` as the dispatcher does, and says whether it ran holding a loan. */
  const call = async (op: string, input: unknown, work: () => Promise<unknown> = async () => undefined) => {
    let lent: boolean | undefined;
    await access(op, input, async () => {
      lent = currentGitHostCredential() !== undefined;
      return work();
    });
    return lent;
  };
  return { asked, call, refusals };
}

describe('This computer\'s calls that reach GitHub', () => {
  // Main refreshes the sign-in for the first loan after a start, so without github.com every loan
  // fails.
  it('keeps local work going when main cannot reach github.com: a plain task and a recovered worktree borrow nothing, and a read runs without a loan', async () => {
    const { asked, call } = await desktop({ ok: false, refusal: 'UNAVAILABLE' });

    expect(await call('createTask', { repositoryId: 'repo', title: 'Local' })).toBe(false);
    expect(await call('prepareWorktree', { taskId: 'task', intent: 'RECOVER' })).toBe(false);
    expect(asked).toEqual([]);
    expect(await call('createTask', { repositoryId: 'repo', issue: { kind: 'ISSUE', number: 4 } })).toBe(false);
    expect(await call('refreshGitHub', { taskId: 'task' })).toBe(false);
    expect(asked.map((request) => request.operation)).toEqual(['ISSUE', 'REFRESH']);
  });

  it('stops a step that acts as the person with main\'s words, without running it', async () => {
    const { call } = await desktop({ ok: false, refusal: 'UNAVAILABLE' });
    let ran = false;

    await expect(call('createPullRequest', { taskId: 'task' }, async () => { ran = true; })).rejects.toThrow('Could not reach GitHub. Try again.');
    expect(ran).toBe(false);
  });

  // A call can handle a refusal itself, as a listing that shows it does. Main must hear it all the
  // same, or a token its host ended stays connected.
  it('tells main the host refused the token lent, though the call handled the refusal, and runs the call once', async () => {
    const { call, refusals } = await desktop({
      ok: true,
      loan: { token: fakeGitHubToken('gho'), urls: ['https://github.com/acme/widgets.git'] }
    });
    let runs = 0;
    // As an API's 401 or Git's failed authentication says it, in the loan.
    const refused = async () => {
      runs += 1;
      hostRefusedCredential();
    };

    await call('listRemoteWork', { repositoryId: 'repo', kind: 'ISSUE' }, refused);
    await expect(call('createPullRequest', { taskId: 'task' }, async () => {
      await refused();
      throw new Error('refused');
    })).rejects.toThrow('refused');
    await call('refreshGitHub', { taskId: 'task' });
    expect(runs).toBe(2);
    expect(refusals).toEqual(['GITHUB', 'GITHUB']);
  });

  it('says in words that the access expired where Git itself was refused the token lent', async () => {
    const { call } = await desktop({
      ok: true,
      loan: { token: fakeGitHubToken('gho'), urls: ['https://github.com/acme/widgets.git'] }
    });
    await expect(call('createPullRequest', { taskId: 'task' }, async () => {
      throw new GitHostTokenRefusedError(new Error("fatal: Authentication failed for 'https://github.com/acme/widgets.git'"));
    })).rejects.toThrow(gitHostRefusalWords({ condition: 'EXPIRED' }, { provider: 'GITHUB' }));
  });

  // "Connect GitLab to read …" would be wrong for a token that has expired.
  it('says why a read holds no loan in the words of main\'s refusal: an expired link as every surface says it', async () => {
    const project = { provider: 'GITLAB' as const, host: 'gitlab.com', path: 'acme/widgets' };
    const list = () => new GitLabApi({ fetch: async () => { throw new Error('nothing reaches GitLab without a token'); } })
      .request({ repository: project, endpoint: 'projects/acme%2Fwidgets/issues' });

    const expired = await desktop({ ok: false, refusal: 'EXPIRED' }, 'GITLAB');
    await expect(expired.call('listRemoteWork', { repositoryId: 'repo', kind: 'ISSUE' }, list))
      .rejects.toThrow(gitHostRefusalWords({ condition: 'EXPIRED' }, { provider: 'GITLAB' }));
    const notConnected = await desktop({ ok: false, refusal: 'NOT_CONNECTED' }, 'GITLAB');
    await expect(notConnected.call('listRemoteWork', { repositoryId: 'repo', kind: 'ISSUE' }, list)).rejects.toThrow('Connect GitLab to read acme/widgets.');
    const unreachable = await desktop({ ok: false, refusal: 'UNAVAILABLE' }, 'GITLAB');
    await expect(unreachable.call('listRemoteWork', { repositoryId: 'repo', kind: 'ISSUE' }, list)).rejects.toThrow('Could not reach GitLab. Try again.');
  });
});
