import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import http2, { type ClientHttp2Session, type Http2Session, type ServerHttp2Stream } from 'node:http2';
import type { AddressInfo } from 'node:net';
import type { TaskManagerService } from '../../core/app/TaskManagerService';
import { StepGitHubDelivery, type AskStep } from '../../core/github/stepDelivery';
import { GitHostConditionError, unavailableWords } from '../../core/githost/GitHostLender';
import { RemoteWorkError } from '../../core/remote/RemoteWorkError';
import { HostError } from '../../shared/host/errors';
import { LINE_WINDOW_BYTES, STREAM_WINDOW_BYTES } from '../../shared/host/lineStream';
import { isServerStep, stepPath, stepSubject, WITHOUT_GITHUB, type StepAnswer, type StepQuestion } from '../../shared/host/serverSteps';
import { UserFacingError } from '../../shared/userFacingError';
import { desktopGitHostAccess, GIT_HOST_STEPS, type DesktopLoan, type DesktopLoanRequest } from '../desktop/desktopGitHostLender';
import type { GitHostAccess } from '../dispatcher';

/** What reaches GitHub here. A worktree and a refinement do not: no task on a server begins from a pull request. */
const { prepareWorktree: _worktree, refinePrompt: _refinement, ...REACHES } = GIT_HOST_STEPS;
const STEPS = { ...REACHES, inspectDesignRepository: 'FETCH' } as const;
const GIT_HEADERS = ['accept', 'content-type', 'content-encoding', 'git-protocol'];

/** An open step: the way to the app, and the address on this machine that Git uses for it. */
interface OpenStep {
  session: ClientHttp2Session;
  listener: http.Server;
  fork: boolean;
}

/**
 * GitHub on a person's server, which holds no access of its own. The app opens a stream for a step of its
 * page, and the call of that step finds it here. For the length of the call, Git has an address on this
 * machine and a random pass for it; each request goes through the stream to the app, which does it.
 */
export class ServerGitHub {
  /** Streams whose call did not come yet. */
  private readonly offered = new Set<{ path: string; stream: ServerHttp2Stream; session: Http2Session | undefined }>();
  /** The app's connection that a call came on. */
  private readonly caller = new AsyncLocalStorage<Http2Session | undefined>();
  /** The steps under way, by the pass that Git has in place of a token. */
  private readonly open = new Map<string, OpenStep>();

  /** GitHub's delivery for this host's service. */
  readonly delivery = new StepGitHubDelivery(((pass, method, ask) => this.ask(pass, method, ask)) as AskStep, (pass) => this.open.get(pass)!.fork);

  /** Keeps the stream of a step for its call, which the page makes next. */
  offer(path: string, stream: ServerHttp2Stream): void {
    const offer = { path, stream, session: stream.session };
    this.offered.add(offer);
    stream.on('close', () => this.offered.delete(offer));
  }

  /** Runs what came on an app's connection. Two apps can show the same task, and each lends only to its own calls. */
  from<T>(session: Http2Session | undefined, work: () => T): T {
    return this.caller.run(session, work);
  }

  /** Runs each call that reaches GitHub in the step that the page opened for it. */
  access(service: Pick<TaskManagerService, 'gitHostTarget'>): GitHostAccess {
    return (op, input, run) => {
      const path = isServerStep(op) ? stepPath(op, stepSubject(input)) : undefined;
      const stream = path && this.take(path);
      return desktopGitHostAccess(service, {
        lend: (request) => this.lend(stream || undefined, request),
        release: (loan) => this.close(loan.token)
      }, { steps: STEPS, stops: (call) => !WITHOUT_GITHUB.has(call) })(op, input, run);
    };
  }

  private take(path: string): ServerHttp2Stream | undefined {
    const session = this.caller.getStore();
    const offer = session && [...this.offered].find((one) => one.path === path && one.session === session);
    if (offer) this.offered.delete(offer);
    return offer?.stream;
  }

  private async lend(stream: ServerHttp2Stream | undefined, { provider, repository, operation }: DesktopLoanRequest): Promise<DesktopLoan> {
    if (provider !== 'GITHUB') throw new UserFacingError('Task Monki reaches only GitHub from a server. Push the branch yourself.');
    if (!stream || stream.destroyed) throw new RemoteWorkError('FAILED', unavailableWords(provider));
    const session = http2.connect('http://app', { createConnection: () => stream, settings: { enablePush: false, initialWindowSize: STREAM_WINDOW_BYTES } });
    session.on('error', () => undefined);
    session.on('connect', () => session.setLocalWindowSize(LINE_WINDOW_BYTES));
    try {
      const answer = await askApp(session, '/ask', { owner: repository.owner, name: repository.name, operation } satisfies StepQuestion) as StepAnswer;
      if ('message' in answer) throw new UserFacingError(answer.message);
      if ('refusal' in answer) {
        if (answer.refusal === 'UNAVAILABLE') throw new RemoteWorkError('FAILED', unavailableWords(provider));
        // The app asks the person, and the page makes the call again.
        if (answer.refusal === 'NOT_ALLOWED') throw new HostError('NOT_AUTHORIZED', `${repository.owner}/${repository.name} is not open to this server.`);
        throw new GitHostConditionError(answer.refusal, { provider, owner: repository.owner, repository: repository.name });
      }
      const pass = randomBytes(24).toString('hex');
      const own = `/${repository.owner}/${repository.name}.git`;
      const listener = await listen(session, own, `Basic ${Buffer.from(`x-access-token:${pass}`).toString('base64')}`);
      this.open.set(pass, { session, listener, fork: answer.fork });
      return {
        provider, repository, host: 'github.com', username: 'x-access-token', token: pass,
        urls: [`http://127.0.0.1:${(listener.address() as AddressInfo).port}${own}`], ...(answer.login ? { login: answer.login } : {})
      };
    } catch (error) {
      session.destroy();
      throw error;
    }
  }

  private close(pass: string): void {
    const step = this.open.get(pass);
    this.open.delete(pass);
    step?.listener.close();
    step?.listener.closeAllConnections();
    step?.session.destroy();
  }

  private async ask(pass: string, method: string, ask: unknown): Promise<unknown> {
    const { value, error } = await askApp(this.open.get(pass)!.session, '/delivery', { method, ask }) as { value?: unknown; error?: string };
    if (error !== undefined) throw new UserFacingError(error);
    return value;
  }
}

/** Git's address for one step. Another account of this machine can reach the port, but does not have the pass. */
async function listen(session: ClientHttp2Session, own: string, authorization: string): Promise<http.Server> {
  const listener = http.createServer((request, response) => {
    if (request.headers.authorization !== authorization) {
      response.writeHead(401, { 'www-authenticate': 'Basic realm="Task Monki"' }).end();
      return;
    }
    if (!request.url!.startsWith(`${own}/`) || session.closed || session.destroyed) return void request.socket.destroy();
    const reads = request.method === 'GET';
    const stream = session.request({
      ':method': request.method!, ':path': `/git${request.url!.slice(own.length)}`,
      ...Object.fromEntries(GIT_HEADERS.flatMap((name) => (request.headers[name] ? [[name, String(request.headers[name])]] : [])))
    }, { endStream: reads });
    stream.on('error', () => undefined);
    stream.on('response', (headers) => {
      response.writeHead(Number(headers[':status']), { 'content-type': String(headers['content-type']) });
      stream.pipe(response);
    });
    // One that broke must not read as whole.
    stream.on('close', () => { if (!stream.readableEnded) request.socket.destroy(); });
    response.on('close', () => stream.close());
    if (!reads) request.pipe(stream);
  });
  await new Promise<void>((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  return listener;
}

async function askApp(session: ClientHttp2Session, path: string, value: unknown): Promise<unknown> {
  const lost = () => new RemoteWorkError('FAILED', 'The step ended before GitHub answered.');
  if (session.closed || session.destroyed) throw lost();
  const stream = session.request({ ':method': 'POST', ':path': path });
  stream.end(JSON.stringify(value));
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw lost();
  }
}
