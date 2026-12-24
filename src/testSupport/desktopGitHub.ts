import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { TaskManagerService } from '../core/app/TaskManagerService';
import { configureGitHubApi } from '../core/github/GitHubApi';
import { DesktopGitHostLender, desktopGitHostAccess, GIT_HOST_STEPS, type DesktopGitHostMain } from '../host/desktop/desktopGitHostLender';

export type { DesktopGitHostMain } from '../host/desktop/desktopGitHostLender';
import type { GitHostLendRequest } from '../shared/host/desktopHost';
import type { GitHostAccess } from '../host/dispatcher';
import type { OperationName } from '../shared/host/operations';
import { FOLDER_HOSTS, type RemoteProvider } from '../shared/remoteWork';
import { createFakeGitHub, type FakeGitHub, type FakeGitHubApi, type FakeGitServer } from './fakeGitHub';

/** The app delivers folders to GitLab alone; these tests deliver to GitHub too. */
export function deliverFoldersToGitHub(): () => void {
  const hosts = FOLDER_HOSTS as Set<RemoteProvider>;
  hosts.add('GITHUB');
  return () => { hosts.delete('GITHUB'); };
}

/**
 * GitHub as This computer reaches it in tests: the fake's API and its Git server over TLS as
 * `github.com`, which Git trusts through a configuration file of the test's own, and main's link
 * as a stand-in that lends the signed-in person's token for each operation. `connected` false
 * refuses every loan, as main does with no link.
 */
export interface DesktopGitHub {
  github: FakeGitHub;
  server: FakeGitServer;
  api: FakeGitHubApi;
  login: string;
  identity: { name: string; email: string };
  main: DesktopGitHostMain & { connected: boolean; refusals: number; lent: GitHostLendRequest[] };
  /** The repository's https address on the fake, as a checkout's origin names it. */
  url(owner: string, repo: string): string;
  /** Lets the person push to these repositories, which the App's installation covers. */
  allow(repositories: string[]): Promise<void>;
  close(): Promise<void>;
}

export async function serveDesktopGitHub(root: string, setEnvironment: (name: string, value: string) => void): Promise<DesktopGitHub> {
  const github = await createFakeGitHub(path.join(root, 'github'));
  const server = await github.serveGit({ tls: true });
  const api = await github.serveApi();
  await reachFakeGitHost(root, server, setEnvironment);
  configureGitHubApi(api.apiUrl);
  const stopDelivering = deliverFoldersToGitHub();
  const login = 'dana';
  const identity = { name: 'Dana Reyes', email: '7+dana@users.noreply.github.com' };
  const access: Record<string, 'write'> = {};
  const main = lendingMain(github, server, login, identity);
  return {
    github, server, api, login, identity, main,
    url: (owner, repo) => server.url(owner, repo),
    async allow(repositories) {
      for (const repository of repositories) access[repository] = 'write';
      await github.setUser(login, { id: 7, name: identity.name, access: { ...access } });
      await github.setInstallation({ id: 176614235, repositories: Object.keys(access), account: { id: 7, login, type: 'User' } });
    },
    async close() {
      stopDelivering();
      configureGitHubApi('https://api.github.com');
      await server.close();
      await api.close();
    }
  };
}

/**
 * Electron main's side of This computer's GitHub link, as a stand-in signed in as `login`: it lends
 * that person's token for each operation, at the fake's address for the repository, with `identity`.
 */
export function lendingMain(github: FakeGitHub, server: FakeGitServer, login: string, identity: { name: string; email: string }): DesktopGitHub['main'] {
  const main: DesktopGitHub['main'] = {
    connected: true,
    refusals: 0,
    lent: [],
    async lend(request) {
      main.lent.push(request);
      if (!main.connected) return { ok: false, refusal: 'NOT_CONNECTED' };
      const base = server.url(request.repository.owner, request.repository.name);
      return {
        ok: true,
        loan: { token: await github.issueMemberToken(login), urls: [base, base.replace(/\.git$/u, '')], identity }
      };
    },
    refused() {
      main.refusals += 1;
    }
  };
  return main;
}

/**
 * Lets this process's Git reach a fake's TLS server as its host (`github.com`, `gitlab.com`), and
 * asks no helper of the machine's: the certificate is trusted through a configuration file of the
 * test's own, and the address resolved through this process's environment too, the only
 * resolution a command holding a loan keeps (`loanConnection`).
 */
export async function reachFakeGitHost(root: string, server: Pick<FakeGitServer, 'gitConfig'>, setEnvironment: (name: string, value: string) => void): Promise<void> {
  const globalConfig = path.join(root, 'gitconfig');
  await fs.writeFile(globalConfig, server.gitConfig.map(([key, value]) => {
    const [section, ...rest] = key.split('.');
    return `[${section}]\n\t${rest.join('.')} = ${value}\n`;
  }).join(''));
  setEnvironment('GIT_CONFIG_GLOBAL', globalConfig);
  setEnvironment('GIT_CONFIG_NOSYSTEM', '1');
  const resolve = server.gitConfig.filter(([key]) => key === 'http.curloptResolve');
  setEnvironment('GIT_CONFIG_COUNT', String(resolve.length));
  resolve.forEach(([key, value], index) => {
    setEnvironment(`GIT_CONFIG_KEY_${index}`, key);
    setEnvironment(`GIT_CONFIG_VALUE_${index}`, value);
  });
}

/** A pull request as GitHub's GraphQL API answers it: the fields Task Monki reads (`PULL_REQUEST_STATUS_QUERY`). */
export type CannedPullRequest = Record<string, unknown> & { number: number; headRefName?: string };

/**
 * GitHub's API answering one repository's pull requests as a test gives them, for what Task Monki
 * does with an answer rather than GitHub's own rules (for those, `serveDesktopGitHub`). Each answer
 * waits `delayMs`; `failing` makes each answer GitHub's 502. Main's stand-in lends a token for the
 * repository whenever asked.
 */
export async function serveCannedGitHub(input: {
  repository: { owner: string; name: string };
  pulls: () => readonly CannedPullRequest[];
  delayMs?: number;
  failing?: () => boolean;
  /** The repository's branches a new pull request may target. */
  branches?: readonly string[];
  /** Opens a pull request from its request's body, answering its number; undefined refuses it. */
  open?: (body: Record<string, unknown>) => number | undefined;
}) {
  const asked: Array<{ query: string; variables: Record<string, unknown> }> = [];
  const rest: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      const send = (status: number, value: unknown) => setTimeout(() => {
        if (input.failing?.()) {
          response.writeHead(502, { 'content-type': 'application/json' }).end('{"message":"Bad Gateway"}');
          return;
        }
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      }, input.delayMs ?? 0);
      const path = (request.url ?? '').replace(/^\/api/u, '');
      if (path !== '/graphql') {
        rest.push({ method: request.method ?? 'GET', path, body });
        const branch = /\/branches\/([^/]+)$/u.exec(path)?.[1];
        if (request.method === 'GET' && branch) {
          const name = decodeURIComponent(branch);
          return input.branches?.includes(name) ? send(200, { name }) : send(404, { message: 'Branch not found' });
        }
        if (request.method === 'POST' && path.endsWith('/pulls')) {
          const number = input.open?.(body);
          return number === undefined ? send(422, { message: 'Validation Failed' }) : send(201, { number });
        }
        return send(404, { message: 'Not Found' });
      }
      const query = typeof body.query === 'string' ? body.query : '';
      const variables = (body.variables ?? {}) as Record<string, unknown>;
      asked.push({ query, variables });
      const pulls = input.pulls();
      const answer = /pullRequests\(states: OPEN/u.test(query)
        ? { repository: { pullRequests: { nodes: pulls.filter((pull) => pull.headRefName === undefined || pull.headRefName === variables.head) } } }
        : /PullRequestStatus/u.test(query)
          ? { repository: { pullRequest: pulls.find((pull) => pull.number === variables.number) ?? null } }
          : { repository: { pullRequest: null } };
      return send(200, { data: answer });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  configureGitHubApi(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`);
  const stopDelivering = deliverFoldersToGitHub();
  const base = `https://github.com/${input.repository.owner}/${input.repository.name}`;
  const main: DesktopGitHostMain = {
    lend: async () => ({
      ok: true,
      loan: { token: `ghu_${'c'.repeat(36)}`, urls: [`${base}.git`, base], identity: { name: 'Dana Reyes', email: '7+dana@users.noreply.github.com' } }
    }),
    refused: () => undefined
  };
  return {
    main,
    /** The GraphQL queries asked, and the REST calls made, in order. */
    asked,
    rest,
    close: () => new Promise<void>((resolve) => {
      stopDelivering();
      configureGitHubApi('https://api.github.com');
      server.closeAllConnections();
      server.close(() => resolve());
    })
  };
}

/**
 * This computer's Git host access as composeHost builds it: the desktop lender over `main`,
 * for the service `service()` names once it is built.
 */
export function desktopAccess(main: DesktopGitHostMain, service: () => Pick<TaskManagerService, 'gitHostTarget'>): GitHostAccess {
  return desktopGitHostAccess({ gitHostTarget: (input) => service().gitHostTarget(input) }, new DesktopGitHostLender(main));
}

/** Service steps that reach a Git host outside the host's operations, which tests call directly: as delivering does. */
const DELIVERING_STEPS: Readonly<Record<string, string>> = { publishBranch: 'createPullRequest', preflightGitHub: 'createPullRequest' };

/**
 * `service` as This computer's dispatcher runs it: each call that reaches a Git host borrows from
 * `main` through the desktop lender (`desktopGitHostAccess`), as the host's own calls do.
 */
export function lendingService(service: TaskManagerService, access: GitHostAccess): TaskManagerService {
  return new Proxy(service, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (typeof property !== 'string' || typeof value !== 'function') return value;
      const op = DELIVERING_STEPS[property] ?? property;
      if (!GIT_HOST_STEPS[op as OperationName]) return (value as (...args: unknown[]) => unknown).bind(target);
      return (input: unknown, ...rest: unknown[]) =>
        access(op as never, input, () => (value as (...args: unknown[]) => Promise<unknown>).call(target, input, ...rest));
    }
  });
}
