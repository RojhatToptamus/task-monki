import { afterEach, describe, expect, it } from 'vitest';
import { fakeGitHubToken } from '../../testSupport/fakeGitHub';
import { lentGitHubCredential, withLentCredential } from '../../testSupport/gitHostLoan';
import { configureGitHubApi, ghPullRequestView, GitHubApi, PULL_REQUEST_STATUS_QUERY } from './GitHubApi';

const API = 'https://api.github.test';
const repository = { owner: 'acme', name: 'widgets' };

afterEach(() => configureGitHubApi('https://api.github.com'));

/** GitHub's API redirecting a job's log to `target`, which streams `chunks` (one more each time it is pulled), or never ends. */
function redirectingTo(target: string, chunks: Array<string> | 'never', timeoutMs?: number): { api: GitHubApi; asked: string[] } {
  const asked: string[] = [];
  const fetcher = (async (url: string | URL, init?: RequestInit) => {
    asked.push(String(url));
    if (String(url).startsWith(API)) return new Response(null, { status: 302, headers: { location: target } });
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunks === 'never') return new Promise<void>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
        if (sent === chunks.length) controller.close();
        else controller.enqueue(new TextEncoder().encode(chunks[sent++]!));
        return undefined;
      }
    });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
  return { api: new GitHubApi({ fetch: fetcher, ...(timeoutMs ? { timeoutMs } : {}) }), asked };
}

function scoped<T>(work: () => Promise<T>): Promise<T> {
  configureGitHubApi(API);
  const credential = lentGitHubCredential({ token: fakeGitHubToken('gho'), repository, urls: ['https://github.com/acme/widgets.git'] });
  return withLentCredential(credential, work);
}

describe('a call GitHub refuses', () => {
  const refusing = (status: number, headers: Record<string, string>, message = 'refused') =>
    new GitHubApi({ fetch: (async () => new Response(JSON.stringify({ message }), { status, headers })) as typeof fetch });

  // The person acts on the condition's words; an expired sign-in keeps the code its lender hears.
  it('names the condition a refusal carries: an expired sign-in, or single sign-on', async () => {
    await expect(scoped(() => refusing(401, {}).rest(repository, 'GET', 'pulls'))).rejects.toMatchObject({
      code: 'SIGNED_OUT', message: 'Your GitHub access expired. Connect GitHub again.'
    });
    await expect(scoped(() => refusing(403, { 'x-github-sso': 'required; url=https://github.com/orgs/acme/sso?authorization_request=1' }).rest(repository, 'GET', 'pulls')))
      .rejects.toThrow('Authorize your GitHub access for acme single sign-on.');
  });

  it('says any other refusal in GitHub\'s own words, with what the token was not given', async () => {
    await expect(scoped(() => refusing(403, {}, 'Resource not accessible by personal access token').rest(repository, 'GET', 'pulls')))
      .rejects.toMatchObject({ code: 'FAILED', message: 'GitHub answered 403: Resource not accessible by personal access token.' });
  });

  it('sends nothing without a loan for the repository', async () => {
    await expect(refusing(200, {}).rest(repository, 'GET', 'pulls')).rejects.toThrow('Connect GitHub to read acme/widgets.');
  });
});

describe('checks a token may not read', () => {
  const pull = (errors: unknown[]) => new GitHubApi({ fetch: (async () => new Response(JSON.stringify({
    data: { repository: { pullRequest: { number: 7, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { nodes: [null, null] } } } }] } } } }, errors
  }), { status: 200 })) as typeof fetch });
  const at = ['repository', 'pullRequest', 'commits', 'nodes', 0, 'commit', 'statusCheckRollup'];
  const read = (api: GitHubApi) => scoped(() => api.graphql<{ repository: { pullRequest: Parameters<typeof ghPullRequestView>[0] } }>(repository, PULL_REQUEST_STATUS_QUERY, { number: 7 }));

  // GitHub gives fine-grained tokens no permission for checks. Read as "no checks", a failing head would look ready to merge.
  it('reads the pull request with GitHub\'s verdict in one row where each check run is refused', async () => {
    const data = await read(pull([0, 1].map((index) => ({ type: 'FORBIDDEN', path: [...at, 'contexts', 'nodes', index], message: 'Resource not accessible by personal access token' }))));
    expect(ghPullRequestView(data.repository.pullRequest).checks).toEqual([expect.objectContaining({ name: 'Checks', bucket: 'fail' })]);
  });

  it('fails the read where GitHub refuses more than single check runs', async () => {
    await expect(read(pull([{ type: 'FORBIDDEN', path: at, message: 'Resource not accessible by personal access token' }]))).rejects.toThrow('GitHub refused');
  });
});

describe('a job\'s log from GitHub\'s API', () => {
  // A log cut to its end begins inside a line, which must not read as a whole one.
  it('keeps the last bytes of a log as it streams, and says whether there were more', async () => {
    const { api } = redirectingTo('https://pipelines.actions.test/log?sig=1', ['first line\nsec', 'ond line\nth', 'ird line\n']);
    await expect(scoped(() => api.downloadTail(repository, 'actions/jobs/1/logs', 14))).resolves.toEqual({ text: 'ne\nthird line\n', cut: true });
    const exact = redirectingTo('https://pipelines.actions.test/log?sig=1', ['first line\nsec', 'ond line\nth', 'ird line\n']);
    await expect(scoped(() => exact.api.downloadTail(repository, 'actions/jobs/1/logs', 34))).resolves.toEqual({ text: 'first line\nsecond line\nthird line\n', cut: false });
  });

  it('follows the redirect only to https, and stops once no one waits for the read', async () => {
    const plain = redirectingTo('http://pipelines.actions.test/log?sig=1', ['log']);
    await expect(scoped(() => plain.api.downloadTail(repository, 'actions/jobs/1/logs', 100))).rejects.toThrow(/does not follow/);
    expect(plain.asked).toHaveLength(1);

    // A download that would run on past the timeout ends with it.
    const endless = redirectingTo('https://pipelines.actions.test/log?sig=1', 'never', 200);
    const started = Date.now();
    await expect(scoped(() => endless.api.downloadTail(repository, 'actions/jobs/1/logs', 100))).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
