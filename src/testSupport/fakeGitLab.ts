import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { configureGitLabApi } from '../core/gitlab/GitLabApi';
import { git } from '../core/git/gitCli';
import type { GitHostLendRequest } from '../shared/host/desktopHost';
import { reachFakeGitHost, type DesktopGitHostMain } from './desktopGitHub';
import { basicCredentials, changedInGit, hostCertificate, runGitBackend } from './fakeGitHub';

export interface FakeGitLabItem {
  project: string;
  iid: number;
  kind: 'ISSUE' | 'MERGE_REQUEST';
  title: string;
  description?: string;
  state?: 'opened' | 'closed' | 'merged';
  author?: string;
  notes?: Array<{ author: string; body: string; created_at: string; system?: boolean }>;
  /** Merge requests. */
  draft?: boolean;
  sourceBranch?: string;
  targetBranch?: string;
  sourceProject?: string;
  /** The merge request's own "Delete source branch" choice, which a merge follows unless told otherwise. */
  forceRemoveSourceBranch?: boolean;
  /** The head pipeline's jobs: each job's name, stage and status, from which the pipeline's own status follows. */
  jobs?: Array<{ id?: number; name: string; stage: string; status: string; allow_failure?: boolean }>;
  /** GitLab's first reason it cannot merge; a draft reports `draft_status` unless set. */
  detailedMergeStatus?: string;
  /** Merge request discussions, as the discussions API returns them. */
  discussions?: FakeGitLabDiscussion[];
  reviewers?: Array<{ username: string; state: string }>;
  /** Job logs by job id, as the trace API returns them. */
  jobTraces?: Record<string, string>;
  /** Whether the fake squashed when it merged. */
  mergedWith?: { squash: boolean; removedBranch: boolean };
}

/** A project's merge settings, as `GET /projects/:id` reports them. */
export interface FakeGitLabProjectSettings {
  squash_option: 'never' | 'always' | 'default_on' | 'default_off';
}

export interface FakeGitLabDiscussion {
  id: string;
  /** A single comment on the merge request rather than a thread. */
  individualNote?: boolean;
  /** A diff thread: its file and line on the new side, or on the old side. */
  path?: string;
  newLine?: number;
  oldLine?: number;
  /** The head the note was written on; the merge request's head when absent. */
  headSha?: string;
  resolved?: boolean;
  notes: Array<{ id: number; author: string; body: string; created_at: string; system?: boolean }>;
}

/** One call of GitLab's REST API: its method, its path below `/api/v4/`, and its JSON body. */
export interface FakeGitLabCall {
  method: string;
  endpoint: string;
  body: Record<string, unknown>;
}

/** One request to the Git server: the project, the service, and the credential Git sent. */
export interface FakeGitLabGitRequest {
  project: string;
  service: string;
  username?: string;
  token?: string;
  status: number;
}

/**
 * A local stand-in for gitlab.com: bare repositories reached over Git's smart HTTP on TLS as
 * `gitlab.com` (`oauth2` and an access token, as GitLab asks), and GitLab's REST API on loopback
 * answering from fixture state with GitLab's token rules: a token GitLab issued and has not
 * revoked, else 401.
 */
export interface FakeGitLab {
  /** The person's own access token, which they paste into Task Monki. */
  token: string;
  user: { id: number; username: string; name: string };
  /** GitLab's API (`…/api/v4`), which `configureGitLabApi` names. */
  apiUrl: string;
  /** The web origin, where Git reaches a project over TLS: `https://gitlab.com:<port>`. */
  webUrl: string;
  /** Git configuration that sends `gitlab.com` to this server and trusts its certificate. */
  gitConfig: Array<[string, string]>;
  /** A project's SSH address, as a checkout cloned over SSH names it. */
  remoteUrl(project: string): string;
  /** A project's https address on the fake. */
  httpsUrl(project: string): string;
  barePath(project: string): string;
  publish(project: string, sourceRepository: string): Promise<void>;
  fork(project: string, fork: string): Promise<void>;
  pushRef(project: string, sourceRepository: string, sha: string, ref: string): Promise<void>;
  refSha(project: string, ref: string): Promise<string | undefined>;
  setItem(item: FakeGitLabItem): Promise<void>;
  setProjectSettings(project: string, settings: FakeGitLabProjectSettings): Promise<void>;
  items(): Promise<FakeGitLabItem[]>;
  calls(): Promise<FakeGitLabCall[]>;
  gitRequests(): FakeGitLabGitRequest[];
  /** Ends a token, as revoking it on GitLab, or its expiry, does. */
  revoke(token: string): void;
  /**
   * Issues another token of the person's with `scopes`; `described` false answers 404 for it at
   * `personal_access_tokens/self`, as a GitLab without that endpoint does. A token with neither
   * `api` nor `read_api` gets GitLab's 403 there.
   */
  issueToken(input: { scopes: string[]; described?: boolean }): string;
  close(): Promise<void>;
}

export async function createFakeGitLab(rootDir: string): Promise<FakeGitLab> {
  const hostRoot = path.join(rootDir, 'fake-gitlab');
  await fs.mkdir(hostRoot, { recursive: true });
  const user = { id: 42, username: 'lab-tester', name: 'Lab Tester' };
  const newToken = () => `glpat-${randomBytes(15).toString('hex')}`;
  const token = newToken();
  const tokens = new Map<string, { revoked: boolean; scopes: string[]; described: boolean }>([
    [token, { revoked: false, scopes: ['api', 'write_repository'], described: true }]
  ]);
  const state: { projects: string[]; items: FakeGitLabItem[]; settings: Record<string, FakeGitLabProjectSettings> } = { projects: [], items: [], settings: {} };
  const calls: FakeGitLabCall[] = [];
  const gitRequests: FakeGitLabGitRequest[] = [];
  const barePath = (project: string) => path.join(hostRoot, `${project}.git`);
  const valid = (sent: string | undefined) => sent !== undefined && tokens.get(sent)?.revoked === false;

  const api = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const send = (status: number, value: unknown, text = false) => {
        response.writeHead(status, { 'content-type': text ? 'text/plain' : 'application/json' }).end(text ? String(value) : JSON.stringify(value));
      };
      const sent = /^Bearer\s+(\S+)$/iu.exec(request.headers.authorization ?? '')?.[1];
      if (!valid(sent)) return send(401, { message: '401 Unauthorized' });
      const url = new URL(request.url ?? '/', 'http://fake-gitlab.invalid');
      const endpoint = url.pathname.replace(/^\/api\/v4\//u, '');
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      calls.push({ method: request.method ?? 'GET', endpoint: `${endpoint}${url.search}`, body });
      if (endpoint === 'personal_access_tokens/self') {
        const held = tokens.get(sent!)!;
        if (held.described && !held.scopes.some((scope) => scope === 'api' || scope === 'read_api')) return send(403, { error: 'insufficient_scope' });
        return held.described ? send(200, { id: 1, name: 'Task Monki', revoked: false, active: true, scopes: held.scopes, user_id: user.id, expires_at: null })
          : send(404, { message: '404 Not found' });
      }
      try {
        const [status, value, text] = answer(state, user, barePath, request.method ?? 'GET', endpoint, url.searchParams, body);
        send(status, value, text);
      } catch (error) {
        send(500, { message: error instanceof Error ? error.message : String(error) });
      }
    });
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/v4`;

  const certificate = await hostCertificate(rootDir, 'gitlab.com');
  const gitServer = https.createServer({ key: certificate.key, cert: certificate.cert }, (request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'https://gitlab.com');
      const match = /^\/(.+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/u.exec(url.pathname);
      const service = match?.[2] === 'info/refs' ? url.searchParams.get('service') : match?.[2];
      if (!match || (service !== 'git-upload-pack' && service !== 'git-receive-pack')) return void response.writeHead(404).end('Not Found');
      const [, project, route] = match as unknown as [string, string, string];
      const credentials = basicCredentials(request.headers.authorization);
      const record: FakeGitLabGitRequest = { project, service, ...(credentials ? { username: credentials.username, token: credentials.password } : {}), status: 0 };
      gitRequests.push(record);
      // GitLab takes an access token with any user name; Task Monki sends `oauth2`, as GitLab documents.
      if (!credentials || !valid(credentials.password)) {
        record.status = 401;
        return void response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="GitLab"' }).end('HTTP Basic: Access denied');
      }
      if (!state.projects.includes(project)) {
        record.status = 404;
        return void response.writeHead(404).end('The project you were looking for could not be found.');
      }
      record.status = await runGitBackend(request, response, hostRoot, `/${project}.git/${route}`, url.search.slice(1));
    })().catch((error: unknown) => {
      if (!response.headersSent) response.writeHead(500);
      response.end(error instanceof Error ? error.message : String(error));
    });
  });
  await new Promise<void>((resolve) => gitServer.listen(0, '127.0.0.1', resolve));
  const gitPort = (gitServer.address() as AddressInfo).port;
  const webUrl = `https://gitlab.com:${gitPort}`;

  return {
    token,
    user,
    apiUrl,
    webUrl,
    gitConfig: [['http.curloptResolve', `gitlab.com:${gitPort}:127.0.0.1`], ['http.sslCAInfo', certificate.path]],
    remoteUrl: (project) => `ssh://git@gitlab.com/${project}.git`,
    httpsUrl: (project) => `${webUrl}/${project}.git`,
    barePath,
    async publish(project, sourceRepository) {
      await fs.mkdir(path.dirname(barePath(project)), { recursive: true });
      await git(rootDir, ['init', '--bare', '-b', 'main', barePath(project)]);
      await git(sourceRepository, ['push', barePath(project), 'main:refs/heads/main']);
      state.projects.push(project);
    },
    async fork(project, forkPath) {
      await fs.mkdir(path.dirname(barePath(forkPath)), { recursive: true });
      await git(rootDir, ['clone', '--bare', '--quiet', barePath(project), barePath(forkPath)]);
      state.projects.push(forkPath);
    },
    async pushRef(project, sourceRepository, sha, ref) {
      await git(sourceRepository, ['push', '--force', barePath(project), `${sha}:${ref}`]);
    },
    async refSha(project, ref) {
      return git(barePath(project), ['rev-parse', '--verify', '--quiet', ref]).then((value) => value.trim(), () => undefined);
    },
    async setItem(item) {
      state.items = [...state.items.filter((candidate) => !(candidate.project === item.project && candidate.iid === item.iid && candidate.kind === item.kind)), item];
    },
    async setProjectSettings(project, settings) {
      state.settings[project] = settings;
    },
    async items() {
      return state.items;
    },
    async calls() {
      return [...calls];
    },
    gitRequests: () => gitRequests.map((request) => ({ ...request })),
    revoke(revoked) {
      const held = tokens.get(revoked);
      if (held) held.revoked = true;
    },
    issueToken({ scopes, described = true }) {
      const issued = newToken();
      tokens.set(issued, { revoked: false, scopes, described });
      return issued;
    },
    close: async () => {
      for (const server of [api, gitServer]) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  };
}

type Answer = [status: number, value: unknown, text?: boolean];

/** GitLab's REST API over the fixture state, as gitlab.com answers each path Task Monki calls. */
function answer(
  state: { projects: string[]; items: FakeGitLabItem[]; settings: Record<string, FakeGitLabProjectSettings> },
  user: { id: number; username: string; name: string },
  barePath: (project: string) => string,
  method: string,
  endpoint: string,
  query: URLSearchParams,
  body: Record<string, unknown>
): Answer {
  const notFound: Answer = [404, { message: '404 Not found' }];
  const rev = (project: string, ref: string) => {
    try {
      return execFileSync('git', ['--git-dir', barePath(project), 'rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8' }).trim();
    } catch {
      return undefined;
    }
  };
  const idOf = (project: string) => state.projects.indexOf(project) + 1;
  const projectOf = (segment: string) => /^\d+$/u.test(segment) ? state.projects[Number(segment) - 1] : decodeURIComponent(segment);
  const url = (item: FakeGitLabItem) => `https://gitlab.com/${item.project}/-/${item.kind === 'ISSUE' ? 'issues' : 'merge_requests'}/${item.iid}`;
  // As GitLab composes a pipeline's status from its jobs: a job still to run keeps it running, then a failure not allowed to fail fails it.
  const pipelineStatus = (jobs: NonNullable<FakeGitLabItem['jobs']>) => jobs.some((job) => ['created', 'pending', 'running'].includes(job.status)) ? 'running'
    : jobs.some((job) => job.status === 'failed' && !job.allow_failure) ? 'failed'
      : jobs.some((job) => job.status === 'canceled') ? 'canceled' : 'success';
  const mergeRequest = (item: FakeGitLabItem) => {
    const source = item.sourceProject ?? item.project;
    const head = rev(source, `refs/heads/${item.sourceBranch}`) ?? rev(item.project, `refs/merge-requests/${item.iid}/head`);
    if (head && (item.state ?? 'opened') === 'opened') {
      execFileSync('git', ['--git-dir', barePath(item.project), 'fetch', '--quiet', barePath(source), `+${head}:refs/merge-requests/${item.iid}/head`]);
    }
    const target = rev(item.project, `refs/heads/${item.targetBranch ?? 'main'}`);
    const base = head && target ? execFileSync('git', ['--git-dir', barePath(item.project), 'merge-base', target, head], { encoding: 'utf8' }).trim() : undefined;
    return {
      iid: item.iid, title: item.title, description: item.description ?? '', state: item.state ?? 'opened', web_url: url(item),
      author: { username: item.author ?? 'someone' }, labels: [], user_notes_count: (item.notes ?? []).length, updated_at: '2026-10-01T00:00:00Z',
      draft: Boolean(item.draft), source_branch: item.sourceBranch, target_branch: item.targetBranch ?? 'main',
      source_project_id: idOf(source), target_project_id: idOf(item.project), sha: head, force_remove_source_branch: item.forceRemoveSourceBranch ?? null,
      diff_refs: base ? { base_sha: base, head_sha: head, start_sha: target } : null,
      detailed_merge_status: item.detailedMergeStatus ?? (item.draft ? 'draft_status' : 'mergeable'), merged_at: item.state === 'merged' ? '2026-10-02T00:00:00.000Z' : null,
      head_pipeline: item.jobs ? {
        id: 900 + item.iid, project_id: idOf(item.project), sha: head, status: pipelineStatus(item.jobs),
        web_url: `https://gitlab.com/${item.project}/-/pipelines/${900 + item.iid}`
      } : null
    };
  };
  const issue = (item: FakeGitLabItem) => ({
    iid: item.iid, title: item.title, description: item.description ?? '', state: item.state ?? 'opened',
    web_url: url(item), author: { username: item.author ?? 'someone' }, labels: [], user_notes_count: (item.notes ?? []).length, updated_at: '2026-10-01T00:00:00Z'
  });
  const text = (field: string) => (typeof body[field] === 'string' ? body[field] as string : '');
  const parts = endpoint.split('/');
  if (endpoint === 'user') return [200, user];
  if (parts[0] !== 'projects') return notFound;
  const project = projectOf(parts[1] ?? '');
  if (!project || !state.projects.includes(project)) return notFound;
  const items = state.items.filter((item) => item.project === project);
  if (parts.length === 2) {
    return [200, { id: idOf(project), path_with_namespace: project, default_branch: 'main', merge_method: 'merge', squash_option: state.settings[project]?.squash_option ?? 'default_off' }];
  }
  if (parts[2] === 'jobs' && parts[4] === 'trace') {
    const trace = state.items.map((candidate) => candidate.jobTraces?.[parts[3]!]).find((value) => value !== undefined);
    return trace === undefined ? notFound : [200, trace, true];
  }
  if (parts[2] === 'jobs' && parts[4] === 'retry' && method === 'POST') return [201, { id: Number(parts[3]) + 1000, status: 'pending' }];
  if (parts[2] === 'repository' && parts[3] === 'branches') {
    const name = decodeURIComponent(parts[4] ?? '');
    return rev(project, `refs/heads/${name}`) ? [200, { name }] : notFound;
  }
  if (parts[2] === 'pipelines' && parts[4] === 'jobs') {
    const item = state.items.find((candidate) => 900 + candidate.iid === Number(parts[3]));
    return [200, (item?.jobs ?? []).map((job) => ({ ...job, web_url: `https://gitlab.com/${project}/-/jobs/${job.id ?? 1}`, started_at: null, finished_at: null }))];
  }
  const kind = parts[2] === 'issues' ? 'ISSUE' : parts[2] === 'merge_requests' ? 'MERGE_REQUEST' : undefined;
  if (!kind) return notFound;
  if (kind === 'MERGE_REQUEST' && method === 'POST' && parts.length === 3) {
    const targetProject = typeof body.target_project_id === 'number' ? state.projects[body.target_project_id - 1]! : project;
    const iid = Math.max(0, ...state.items.filter((item) => item.project === targetProject && item.kind === 'MERGE_REQUEST').map((item) => item.iid)) + 1;
    const created: FakeGitLabItem = {
      project: targetProject, iid, kind: 'MERGE_REQUEST', title: text('title').replace(/^Draft:\s*/u, ''), description: text('description'),
      draft: /^Draft:/u.test(text('title')), sourceBranch: text('source_branch'), targetBranch: text('target_branch'),
      ...(targetProject === project ? {} : { sourceProject: project })
    };
    state.items.push(created);
    return [201, mergeRequest(created)];
  }
  if (parts.length === 3) {
    const list = items.filter((item) => item.kind === kind && (!query.get('state') || (item.state ?? 'opened') === query.get('state')) &&
      (!query.get('source_branch') || item.sourceBranch === query.get('source_branch')) &&
      (!query.get('search') || item.title.toLowerCase().includes(query.get('search')!.toLowerCase())));
    return [200, list.map((item) => (kind === 'ISSUE' ? issue(item) : mergeRequest(item)))];
  }
  const item = items.find((candidate) => candidate.kind === kind && candidate.iid === Number(parts[3]));
  if (!item) return notFound;
  if (parts.length === 4 && method === 'PUT' && kind === 'MERGE_REQUEST') {
    const title = text('title');
    item.title = title.replace(/^\s*(?:draft:|\[draft\]|\(draft\))\s*/iu, '');
    item.draft = /^\s*(?:draft:|\[draft\]|\(draft\))/iu.test(title);
    return [200, mergeRequest(item)];
  }
  if (parts[4] === 'merge' && method === 'PUT') {
    const current = mergeRequest(item);
    if ((item.state ?? 'opened') !== 'opened' || item.draft) return [405, { message: '405 Method Not Allowed' }];
    if (body.sha !== current.sha) return [409, { message: 'SHA does not match HEAD of source branch' }];
    item.state = 'merged';
    item.mergedWith = {
      squash: body.squash === true,
      removedBranch: body.should_remove_source_branch === undefined ? Boolean(item.forceRemoveSourceBranch) : body.should_remove_source_branch === true
    };
    if (item.mergedWith.removedBranch) execFileSync('git', ['--git-dir', barePath(item.sourceProject ?? item.project), 'update-ref', '-d', `refs/heads/${item.sourceBranch}`]);
    return [200, { ...current, state: 'merged' }];
  }
  if (parts[4] === 'diffs' && kind === 'MERGE_REQUEST') {
    const refs = mergeRequest(item).diff_refs;
    const [page, size] = [Number(query.get('page') ?? 1), Number(query.get('per_page') ?? 20)];
    return [200, (refs ? changedInGit(barePath(item.project), refs.base_sha, refs.head_sha!) : []).slice((page - 1) * size, page * size).map((file) => ({
      old_path: file.oldPath ?? file.path, new_path: file.path, diff: file.patch ? `${file.patch}\n` : '', new_file: file.status === 'added', renamed_file: file.status === 'renamed', deleted_file: file.status === 'deleted'
    }))];
  }
  const now = new Date().toISOString();
  if (parts[4] === 'notes' && method === 'POST') {
    item.notes = [...(item.notes ?? []), { author: user.username, body: text('body'), created_at: now }];
    item.discussions = [...(item.discussions ?? []), { id: `note-${Date.now()}`, individualNote: true, notes: [{ id: Date.now(), author: user.username, body: text('body'), created_at: now }] }];
    return [201, { id: Date.now(), body: text('body') }];
  }
  if (parts[4] === 'discussions' && parts[5]) {
    const discussion = (item.discussions ?? []).find((candidate) => candidate.id === decodeURIComponent(parts[5]!));
    if (!discussion) return notFound;
    if (parts[6] === 'notes' && method === 'POST') {
      discussion.notes.push({ id: Date.now(), author: user.username, body: text('body'), created_at: now });
      return [201, { id: Date.now(), body: text('body') }];
    }
    if (!parts[6] && method === 'PUT') {
      discussion.resolved = body.resolved === true;
      return [200, { id: discussion.id, resolved: discussion.resolved }];
    }
  }
  if (parts[4] === 'notes') {
    return [200, [...(item.notes ?? [])].reverse().map((note) => ({ body: note.body, system: Boolean(note.system), created_at: note.created_at, author: { username: note.author } }))];
  }
  // As gitlab.com answers for a project without approval rules: approved before anyone approves.
  if (parts[4] === 'approvals') {
    return [200, {
      approved: true, approvals_left: 0,
      approved_by: (item.reviewers ?? []).filter((reviewer) => reviewer.state === 'approved').map((reviewer) => ({ user: { username: reviewer.username } }))
    }];
  }
  if (parts[4] === 'reviewers') {
    return [200, (item.reviewers ?? []).map((reviewer) => ({ user: { username: reviewer.username }, state: reviewer.state, created_at: '2026-10-01T00:00:00Z' }))];
  }
  if (parts[4] === 'discussions') {
    const head = mergeRequest(item).sha;
    // As on GitLab: 20 a page unless asked, oldest first.
    const perPage = Number(query.get('per_page') ?? 20);
    const page = Number(query.get('page') ?? 1);
    return [200, (item.discussions ?? []).slice((page - 1) * perPage, page * perPage).map((discussion) => ({
      id: discussion.id,
      individual_note: Boolean(discussion.individualNote),
      notes: discussion.notes.map((note) => ({
        id: note.id, type: discussion.individualNote ? null : discussion.path ? 'DiffNote' : 'DiscussionNote', body: note.body,
        author: { username: note.author }, created_at: note.created_at, system: Boolean(note.system),
        resolvable: !discussion.individualNote && !note.system, resolved: Boolean(discussion.resolved),
        position: discussion.path ? {
          position_type: 'text', new_path: discussion.path, old_path: discussion.path, head_sha: discussion.headSha ?? head,
          new_line: discussion.newLine ?? null, old_line: discussion.newLine ? null : discussion.oldLine ?? null
        } : null
      }))
    }))];
  }
  return [200, kind === 'ISSUE' ? issue(item) : mergeRequest(item)];
}

/**
 * GitLab as This computer reaches it in tests: the fake's API, its Git server over TLS as
 * `gitlab.com`, which Git trusts through a configuration file of the test's own, and main's GitLab
 * link as a stand-in that lends the person's pasted token for each operation, as main does. `connected` false refuses every loan, as main does with no link.
 */
export interface DesktopGitLab {
  gitlab: FakeGitLab;
  main: DesktopGitHostMain & { connected: boolean; refusals: number; lent: GitHostLendRequest[] };
  close(): Promise<void>;
}

export async function serveDesktopGitLab(root: string, setEnvironment: (name: string, value: string) => void): Promise<DesktopGitLab> {
  const gitlab = await createFakeGitLab(root);
  await reachFakeGitHost(root, gitlab, setEnvironment);
  configureGitLabApi(gitlab.apiUrl);
  const main: DesktopGitLab['main'] = {
    connected: true,
    refusals: 0,
    lent: [],
    async lend(request) {
      main.lent.push(request);
      if (!main.connected || request.provider !== 'GITLAB') return { ok: false, refusal: 'NOT_CONNECTED' };
      const base = `${gitlab.webUrl}/${request.repository.owner}/${request.repository.name}`;
      return { ok: true, loan: { token: gitlab.token, urls: [`${base}.git`, base] } };
    },
    refused() {
      main.refusals += 1;
    }
  };
  return {
    gitlab, main,
    async close() {
      configureGitLabApi('https://gitlab.com/api/v4');
      await gitlab.close();
    }
  };
}
