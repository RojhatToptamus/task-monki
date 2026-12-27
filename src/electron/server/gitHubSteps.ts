import http from 'node:http';
import http2, { type ClientHttp2Stream, type IncomingHttpHeaders, type ServerHttp2Stream } from 'node:http2';
import https from 'node:https';
import type { ServerStepDelivery } from '../../shared/host/desktopHost';
import { LINE_WINDOW_BYTES, STREAM_WINDOW_BYTES } from '../../shared/host/lineStream';
import { isServerStep, SERVER_STEPS, stepPath, type StepAnswer, type StepQuestion } from '../../shared/host/serverSteps';
import { taskBranchPrefix } from '../../shared/taskBranch';
import type { GitHostLink } from '../gitHostLink';
import { pushedRef } from './pushedRef';

/** So long a step can use GitHub at most, also when the server never answers the page. */
const STEP_MS = 10 * 60_000;
const GET_MS = 60 * 60_000;
const MAX_QUESTION_BYTES = 1024 * 1024;
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/u;
const READS = new Set(['GET /git/info/refs?service=git-upload-pack', 'POST /git/git-upload-pack']);
/** What of a request of Git's goes on to GitHub, beside the person's access. */
const GIT_HEADERS = ['accept', 'content-type', 'content-encoding', 'git-protocol'];

export interface GitHubStepsOptions {
  /** Opens a stream to the server that shows; undefined without a connection. */
  open(path: string): Promise<ClientHttp2Stream | undefined>;
  github(): GitHostLink;
  /** Has this computer's host do on GitHub what the server asked for: main itself passes on Git alone. */
  deliver(step: ServerStepDelivery): Promise<unknown>;
  /** Whether the person said yes to this repository on the server that shows. */
  allowed(repository: string): boolean;
  allow(repository: string): Promise<void>;
}

interface Step {
  stream: ClientHttp2Stream;
  timer: NodeJS.Timeout;
  /** The repository that the person typed to get it. */
  gets?: string;
  /** A repository that the server asked for without the person's yes. */
  wanted?: string;
}

/**
 * GitHub for work on a person's server. A stream that the app opens for one step of the page is the whole
 * permission: the server cannot open one, holds nothing that outlives it, and never gets the person's access.
 * What it asks on the stream, this computer checks and does itself.
 */
export class GitHubSteps {
  private readonly steps = new Map<number, Step>();
  private last = 0;
  /** Moves with each `endAll`: a step that still opens then has no page either. */
  private pages = 0;

  constructor(private readonly options: GitHubStepsOptions) {}

  /** Opens the step of a call that the page makes next: its operation, and its task or the repository that it gets. */
  async begin({ op, subject }: { op?: unknown; subject?: unknown }): Promise<number> {
    if (!isServerStep(op) || typeof subject !== 'string') throw new Error('This is not a step on GitHub.');
    const gets = op === 'getGitHubRepository';
    if (gets ? !REPOSITORY.test(subject) : !/^[0-9a-f]{8}-[0-9a-f-]{27}$/u.test(subject)) throw new Error(gets ? 'Write it as owner/name.' : 'This is not a task or a project.');
    const { pages } = this;
    const stream = await this.options.open(stepPath(op, subject));
    if (pages !== this.pages) stream?.close();
    if (!stream || pages !== this.pages) throw new Error('There is no connection to the server.');
    const id = ++this.last;
    const step: Step = { stream, timer: setTimeout(() => stream.close(), gets ? GET_MS : STEP_MS), ...(gets ? { gets: subject } : {}) };
    this.steps.set(id, step);
    serve(stream, {
      github: this.options.github(),
      deliver: this.options.deliver,
      ...(SERVER_STEPS[op] === 'PUSH' ? { branches: taskBranchPrefix(subject) } : {}),
      // The person typed the one that they get.
      allows: (repository) => (gets ? same(repository, subject) : this.options.allowed(repository)),
      onRefused: (repository) => { step.wanted = repository; }
    });
    return id;
  }

  /** Ends a step with all that runs in it. `done`: it worked. A repository that the person typed and got is one that they said yes to. */
  async end(id: unknown, done?: unknown): Promise<{ wanted?: string }> {
    const step = this.steps.get(id as number);
    if (!step) return {};
    this.steps.delete(id as number);
    clearTimeout(step.timer);
    step.stream.close();
    if (step.gets && done === true) await this.options.allow(step.gets);
    return step.wanted ? { wanted: step.wanted } : {};
  }

  /** The person said yes to a repository on the server that shows. */
  async allow(repository: unknown): Promise<void> {
    if (typeof repository !== 'string' || !REPOSITORY.test(repository)) throw new Error('This is not a repository.');
    await this.options.allow(repository);
  }

  /** The page is gone, or the person took their yes back. */
  endAll(): void {
    this.pages += 1;
    for (const id of [...this.steps.keys()]) void this.end(id);
  }
}

interface Permission extends Pick<GitHubStepsOptions, 'deliver'> {
  github: GitHostLink;
  /** How the names of the branches begin that a push may move. Without it nothing is pushed. */
  branches?: string;
  allows(repository: string): boolean;
  onRefused(repository: string): void;
}

/** Answers the server on one step's stream, which carries HTTP/2 in the other direction. */
function serve(stream: ClientHttp2Stream, permission: Permission): void {
  /** What the first question opened: Git's address with the person's access, and what this computer's host does there. */
  let access: { git: string; authorization: string; deliver(method: unknown, ask: unknown): Promise<unknown> } | undefined;
  let asked = false;
  const { github, branches } = permission;
  const http2Server = http2.createServer({ settings: { enablePush: false, initialWindowSize: STREAM_WINDOW_BYTES } });
  http2Server.on('session', (session) => session.setLocalWindowSize(LINE_WINDOW_BYTES));
  http2Server.on('sessionError', () => undefined);
  http2Server.on('stream', (request: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
    // One that breaks ends alone.
    request.on('error', () => undefined);
    void answer(request, headers).catch(() => request.close(http2.constants.NGHTTP2_INTERNAL_ERROR));
  });
  http2Server.emit('connection', stream);

  async function answer(request: ServerHttp2Stream, headers: IncomingHttpHeaders): Promise<void> {
    const route = `${String(headers[':method'])} ${String(headers[':path'])}`;
    if (route === 'POST /ask') return say(request, await ask(await question(request)));
    if (route === 'POST /delivery' && access) {
      const { method, ask: input } = await question(request) as { method?: unknown; ask?: unknown };
      return say(request, await access.deliver(method, input).then((value) => ({ value }), (error: Error) => ({ error: error.message })));
    }
    if (access && READS.has(route)) return send(request, headers, access);
    if (access && branches && route === 'GET /git/info/refs?service=git-receive-pack') return send(request, headers, access);
    if (access && branches && route === 'POST /git/git-receive-pack' && !headers['content-encoding']) return push(request, headers, access, branches);
    refuse(request, 'Task Monki does not do this in this step.');
  }

  /** Whether this step may use a repository, once: its stream is for no other one. */
  async function ask({ owner, name, operation }: Partial<StepQuestion>): Promise<StepAnswer> {
    const repository = `${owner}/${name}`;
    if (asked || !owner || !name || !operation || !REPOSITORY.test(repository)) return { message: 'This step is for another repository.' };
    asked = true;
    const lent = await github.lend({ provider: 'GITHUB', repository: { owner, name }, operation });
    if (!lent.ok) return { refusal: lent.refusal };
    if (!permission.allows(repository)) {
      permission.onRefused(repository);
      return { refusal: 'NOT_ALLOWED' };
    }
    const { token, urls, login } = lent.loan;
    const deliver = (method: unknown, asks?: unknown) => permission.deliver({ repository, ...(branches ? { branches } : {}), method, ask: asks });
    try {
      const about = await deliver('about') as { fork: boolean } | { movedTo: string };
      if ('movedTo' in about) {
        return { message: `${repository} is ${about.movedTo} on GitHub now. Change the address in its folder: git remote set-url origin https://github.com/${about.movedTo}.git` };
      }
      access = { git: urls[0]!, authorization: `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`, deliver };
      return { fork: about.fork, ...(login ? { login } : {}) };
    } catch (error) {
      return { message: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Reads what a push would move before any of it goes on. */
  async function push(request: ServerHttp2Stream, headers: IncomingHttpHeaders, to: NonNullable<typeof access>, prefix: string): Promise<void> {
    let start = Buffer.alloc(0);
    for (;;) {
      const chunk = await next(request);
      if (chunk) start = Buffer.concat([start, chunk]);
      const read = pushedRef(start);
      if (read === 'MORE' && chunk) continue;
      if (read === 'NOTHING') return send(request, headers, to, start.subarray(0, 4), true);
      if (typeof read === 'string' || !read.ref.startsWith(`refs/heads/${prefix}`)) return refuse(request, 'A step pushes the task\'s own branch and nothing else.');
      return send(request, headers, to, start);
    }
  }

  /** Sends a request of the server's Git to GitHub as this computer's own. A redirect is an answer that is not passed on. */
  function send(request: ServerHttp2Stream, headers: IncomingHttpHeaders, { git, authorization }: NonNullable<typeof access>, start?: Buffer, whole = false): void {
    const url = new URL(git + String(headers[':path']).slice('/git'.length));
    const upstream = (url.protocol === 'http:' ? http : https).request(url, {
      method: String(headers[':method']),
      headers: { authorization, 'user-agent': 'git/2.0 (task-monki)', ...Object.fromEntries(GIT_HEADERS.flatMap((name) => (headers[name] ? [[name, String(headers[name])]] : []))) }
    }, (response) => {
      if (request.destroyed) return void response.destroy();
      const status = response.statusCode!;
      if (status === 401) void github.refused();
      if (status >= 300 && status < 400) {
        response.destroy();
        return refuse(request, 'GitHub sent this address elsewhere.');
      }
      request.respond({ ':status': status, 'content-type': response.headers['content-type'] ?? 'text/plain' });
      response.on('error', () => request.close(http2.constants.NGHTTP2_INTERNAL_ERROR)).pipe(request);
    });
    upstream.on('error', () => request.close(http2.constants.NGHTTP2_INTERNAL_ERROR));
    // The end of the step ends it on GitHub's side too, where a push without its end moves nothing.
    request.on('close', () => upstream.destroy());
    if (start) upstream.write(start);
    if (whole || headers[':method'] === 'GET') upstream.end();
    else request.pipe(upstream);
  }
}

function refuse(request: ServerHttp2Stream, words: string): void {
  if (request.destroyed) return;
  request.respond({ ':status': 403, 'content-type': 'text/plain' });
  // The rest of a push is not read.
  request.end(words, () => request.close());
}

function say(request: ServerHttp2Stream, value: unknown): void {
  if (request.destroyed) return;
  request.respond({ ':status': 200, 'content-type': 'application/json' });
  request.end(JSON.stringify(value));
}

async function question(request: ServerHttp2Stream): Promise<Record<string, unknown>> {
  let text = Buffer.alloc(0);
  for (let chunk = await next(request); chunk; chunk = await next(request)) {
    text = Buffer.concat([text, chunk]);
    if (text.length > MAX_QUESTION_BYTES) throw new Error('The question is too long.');
  }
  const value: unknown = JSON.parse(text.toString('utf8'));
  if (!value || typeof value !== 'object') throw new Error('The question has no form.');
  return value as Record<string, unknown>;
}

/** The next bytes, which leaves the stream open; undefined at its end. */
async function next(request: ServerHttp2Stream): Promise<Buffer | undefined> {
  for (;;) {
    const chunk = request.read() as Buffer | null;
    if (chunk) return chunk;
    if (request.readableEnded || request.destroyed) return undefined;
    await new Promise<void>((resolve) => {
      const go = () => { for (const event of ['readable', 'end', 'close']) request.off(event, go); resolve(); };
      for (const event of ['readable', 'end', 'close']) request.on(event, go);
    });
  }
}

function same(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}
