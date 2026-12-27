import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http2 from 'node:http2';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { Duplex } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import programs from '../../core/programs/programs.json';
import { deterministicAcpSource } from '../../dev/deterministicAcpRuntime';
import type { AppUpdateEvent, RunOutputPayload } from '../../shared/contracts';
import type { FromHostFrame } from '../../shared/host/frames';
import type { HostOperations, InputOf, OperationName, OutputOf } from '../../shared/host/operations';
import type { TaskDetailPage } from '../../shared/taskDetailPage';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { writeNodeExecutable } from '../../testSupport/fakeExecutable';

/**
 * The host on a server as a person's computer reaches it: the built relay and host, a real `ssh` to an
 * SSH server of this test's own on this machine, and a stand-in for an agent's program. The folders
 * and keys are this test's own.
 */
const SSHD = ['/usr/sbin/sshd', '/usr/bin/sshd'].find((candidate) => spawnSync(candidate, ['-?']).error === undefined);
const RELAY = path.resolve('dist-tools/host/server/relay.js');
const TEST_MS = 60_000;
/** The delay by which the agent's program knows a turn that goes on only as the test lets it. */
const PACED_MS = 37;

let root: string;
let home: string;
let data: string;
let sshPort: number;
let sshd: ChildProcess;
const links: Link[] = [];

describe.skipIf(!SSHD || process.platform === 'win32')('a host on a server, through ssh', () => {
  beforeAll(async () => {
    execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.tools.json']);
    // Not in the system's temporary folder: a socket's path is at most 103 bytes long on macOS.
    root = await fs.realpath(await fs.mkdtemp('/tmp/tm-ssh-'));
    home = path.join(root, 'home');
    data = path.join(home, 'data');
    await fs.mkdir(home);
    await startSshServer();
    await writeAgent(path.join(home, 'agents'));
    // The agent is found only as in the person's terminal, whose shell prints a text as well.
    for (const file of ['.bashrc', '.bash_profile', '.zshrc']) {
      await fs.writeFile(path.join(home, file), 'echo "Welcome to my-server"\nexport PATH="$HOME/agents:$PATH"\n');
    }
    const repository = path.join(home, 'shop');
    const git = (...argv: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...argv], { cwd: repository });
    await fs.mkdir(repository);
    await fs.writeFile(path.join(repository, 'server.cjs'), `require('http').createServer((q, r) => r.end('the shop')).listen(Number(process.env.PORT), '127.0.0.1');`);
    await fs.writeFile(path.join(repository, 'preview.yaml'), JSON.stringify({ name: 'app', type: 'command', cwd: '.', command: [process.execPath, 'server.cjs'] }));
    git('init', '-q', '--initial-branch=main');
    git('add', '.');
    git('commit', '-q', '-m', 'First');
  }, TEST_MS);

  afterEach(() => {
    for (const link of links.splice(0)) link.cut();
  });

  afterAll(async () => {
    await ask('stop').catch(() => undefined);
    sshd?.kill();
    await fs.rm(root, { recursive: true, force: true });
  }, TEST_MS);

  it('gives two connections that start together one host, with the programs of the login shell', async () => {
    expect(await ask('work')).toEqual({ running: false });

    const [one, two] = await Promise.all([Link.open(), Link.open()]);
    const { id } = await one.call('addRepository', path.join(home, 'shop'));
    expect((await two.call('getBoardSnapshot')).repositories.map((repository) => repository.id)).toEqual([id]);
    expect(await ask('version')).toEqual({ version: one.answer.version });
    expect((await fs.stat(data)).mode & 0o777).toBe(0o700);
  }, TEST_MS);

  it('goes on with a turn when the connection is cut, and shows each word once after it', async () => {
    const before = await Link.open();
    const task = await before.task('Long turn');
    await letAgentWrite(3);
    await before.send(task, `[agent-stress:stream chunks=${16 * 20} delay=${PACED_MS}]`);
    const words = (link: Link, parts: number, read = '') => vi.waitFor(() => {
      expect(link.words(read).match(/^chunk-\d{5}/gmu)).toHaveLength(16 * parts);
      return link.words(read);
    }, { timeout: 20_000, interval: 20 });
    const first = await words(before, 3);
    before.cut();

    // Another computer, or the same one again: the words from the beginning, and then those that come.
    const after = await Link.open();
    const read = await after.detail(task);
    expect(read.liveOutput!.map((event) => event.payload)).toEqual([expect.objectContaining({ from: 0, text: first })]);
    expect(await ask('work')).toEqual({ work: true });
    await letAgentWrite(6);
    const shown = await words(after, 6, first);
    after.cut();
    await after.closed;

    // Nobody is connected when it ends.
    await letAgentWrite(100);
    await vi.waitFor(async () => expect(await ask('work')).toEqual({ work: false }), { timeout: 30_000, interval: 500 });
    const { detail } = await (await Link.open()).detail(task);
    expect(detail.runs.at(-1)!.status).toBe('COMPLETED');
    expect(detail.runs.at(-1)!.finalMessage!.startsWith(shown)).toBe(true);
  }, TEST_MS);

  it('keeps a question open while nobody is connected, and takes the answer', async () => {
    const before = await Link.open();
    const task = await before.task('Asks', { approvalPolicy: 'on-request' });
    await before.send(task, '[agent-test:approval]');
    const asked = async (link: Link) => (await link.detail(task)).detail.interactionRequests.find((request) => request.status === 'PENDING');
    await vi.waitFor(async () => expect(await asked(before)).toBeDefined(), { timeout: 20_000, interval: 100 });
    before.cut();

    const after = await Link.open();
    const question = (await asked(after))!;
    await after.call('respondToInteraction', {
      taskId: task, runId: question.runId, interactionRequestId: question.id,
      decision: { interactionType: 'COMMAND_APPROVAL', action: 'ACCEPT', providerOptionId: 'allow' }
    });
    await vi.waitFor(async () => expect((await after.detail(task)).detail.runs.at(-1)!.status).toBe('COMPLETED'), { timeout: 20_000, interval: 100 });
  }, TEST_MS);

  // Previewhost asks lsof who listens.
  it.skipIf(spawnSync('/usr/bin/lsof', ['-v']).error && spawnSync('/usr/sbin/lsof', ['-v']).error)('carries a running preview, and no other port', async () => {
    const link = await Link.open();
    const taskId = await link.task('Preview');
    const read = () => link.call('getApplicationPreview', { taskId });
    await link.call('startApplicationPreview', { taskId });
    const { attemptId } = await vi.waitUntil(async () => (await read()).approval, { timeout: 20_000, interval: 100 });
    await link.call('approveApplicationPreview', { taskId, attemptId });
    const { url } = await vi.waitUntil(async () => {
      const { status } = await read();
      if (status?.latest?.state === 'failed') throw new Error(JSON.stringify(status.latest));
      return status?.active && status.url ? { url: new URL(status.url) } : undefined;
    }, { timeout: 20_000, interval: 100 });

    expect(await link.get(url)).toContain('the shop');
    await expect(link.get(new URL(`http://127.0.0.1:${sshPort}/`))).rejects.toThrow('404');
    // A preview that runs loses nothing by a stop: one click starts it again.
    expect(await ask('work')).toEqual({ work: false });
  }, TEST_MS);

  it('starts again after a hard stop, though another program has the number of the old host', async () => {
    const before = await Link.open();
    const task = await before.task('Cut short');
    await letAgentWrite(1);
    await before.send(task, `[agent-stress:stream chunks=100 delay=${PACED_MS}]`);
    const lock = path.join(data, '.task-monki-storage.owner.lock');
    const lease = JSON.parse(await fs.readFile(lock, 'utf8')) as { pid: number };
    process.kill(lease.pid, 'SIGKILL');
    await before.closed;
    await fs.writeFile(lock, JSON.stringify({ ...lease, pid: process.pid }));

    const after = await Link.open();
    const { detail } = await after.detail(task);
    expect(detail.runs.at(-1)!.status).not.toBe('RUNNING');
    expect(detail.chatMessages).toHaveLength(1);
  }, TEST_MS);

  it.skipIf(spawnSync('fish', ['--version']).status !== 0)('is reached through fish', async () => {
    const link = await Link.open((command) => `fish -c "${command}"`);
    expect((await link.call('getBoardSnapshot')).repositories).toHaveLength(1);
  }, TEST_MS);

  it('says that it stopped once it ended, and refuses what needs its screen', async () => {
    const link = await Link.open();
    const target = { type: 'repository' as const, repositoryId: (await link.call('getBoardSnapshot')).repositories[0]!.id };
    for (const action of ['open', 'reveal', 'openTerminal'] as const) {
      await expect(link.call('executeOpenTargetAction', { target, action })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    // A path is copied on the person's own computer.
    expect(await link.call('executeOpenTargetAction', { target, action: 'copyPath' })).toEqual({ ok: true, clipboardText: path.join(home, 'shop') });
    await expect(link.call('createDesign', {} as InputOf<'createDesign'>)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const { pid } = JSON.parse(await fs.readFile(path.join(data, '.task-monki-storage.owner.lock'), 'utf8')) as { pid: number };
    expect(await ask('stop')).toEqual({ stopping: true });
    expect(() => process.kill(pid, 0)).toThrow('ESRCH');
    await link.closed;
    expect(await ask('version')).toEqual({ running: false });
  }, TEST_MS);
});

/** One connection as the app makes it: one `ssh`, one HTTP/2 connection on its input and output, one stream of frames. */
class Link {
  private readonly calls = new Map<number, { resolve(value: never): void; reject(error: unknown): void }>();
  private readonly events: AppUpdateEvent[] = [];
  private next = 0;

  private constructor(readonly answer: { version: string }, private readonly ssh: ChildProcess, private readonly session: http2.ClientHttp2Session, private readonly frames: http2.ClientHttp2Stream, readonly closed: Promise<void>) {
    readline.createInterface({ input: frames }).on('line', (line) => {
      const frame = JSON.parse(line) as FromHostFrame;
      if (frame.t === 'event') this.events.push(frame.event);
      if (frame.t !== 'result') return;
      const call = this.calls.get(frame.id)!;
      if (frame.ok) call.resolve(frame.value as never);
      else call.reject(frame.error);
    });
  }

  static async open(within: (command: string) => string = (command) => command): Promise<Link> {
    const ssh = remote(within(relayCommand()));
    const answer = await relayAnswer(ssh) as { version: string };
    expect(answer).toEqual({ version: expect.any(String) });
    const session = http2.connect('http://host', {
      createConnection: () => Duplex.from({ readable: ssh.stdout!, writable: ssh.stdin! } as unknown as Iterable<never>)
    });
    session.on('error', () => undefined);
    const frames = session.request({ ':method': 'POST', ':path': '/host' });
    frames.on('error', () => undefined);
    const link = new Link(answer, ssh, session, frames, new Promise((resolve) => ssh.once('exit', () => resolve())));
    links.push(link);
    return link;
  }

  call<K extends OperationName>(op: K, ...input: Parameters<HostOperations[K]>): Promise<OutputOf<K>> {
    return new Promise((resolve, reject) => {
      this.calls.set(++this.next, { resolve, reject });
      this.frames.write(`${JSON.stringify({ t: 'call', id: this.next, op, input: input[0] })}\n`);
    });
  }

  /** What a browser gets from an address of the server, over a stream to its port. */
  async get({ port, host }: URL): Promise<string> {
    const stream = this.session.request({ ':method': 'POST', ':path': `/port/${port}` });
    const [headers] = await once(stream, 'response');
    if (headers[':status'] !== 200) throw new Error(String(headers[':status']));
    stream.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    let answer = '';
    for await (const chunk of stream) answer += chunk;
    return answer;
  }

  /** As when the laptop's lid closes: nothing is said. */
  cut(): void {
    this.ssh.kill('SIGKILL');
  }

  detail(taskId: string): Promise<TaskDetailPage> {
    return this.call('getTaskDetail', { taskId }) as Promise<TaskDetailPage>;
  }

  async task(title: string, settings: object = {}): Promise<string> {
    const { repositories } = await this.call('getBoardSnapshot');
    const { id: taskId } = await this.call('createTask', {
      title, prompt: title, repositoryId: repositories[0]!.id, runtimeId: 'opencode',
      agentSettings: { runtimeId: 'opencode', sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'never', approvalsReviewer: 'user', ...settings }
    } as InputOf<'createTask'>);
    await prepareTestWorktree({
      inspectWorktreePreparation: (input) => this.call('inspectWorktreePreparation', input),
      prepareWorktree: (input) => this.call('prepareWorktree', input)
    }, taskId);
    return taskId;
  }

  async send(taskId: string, text: string): Promise<void> {
    await this.call('sendChatMessage', { id: randomUUID(), taskId, text } as InputOf<'sendChatMessage'>);
    await vi.waitUntil(async () => {
      const { detail } = await this.detail(taskId);
      const { state, held, detail: why } = detail.chatMessages.at(-1)!;
      if (held || state === 'NOT_SENT') throw new Error(`The turn did not start: ${why ?? detail.chats[0]!.pause?.detail}`);
      return detail.runs.length > 0;
    }, { timeout: 20_000, interval: 100 });
  }

  /** What the agent said, from the words that were `read` and those that came as events. */
  words(read = ''): string {
    return this.events.reduce((text, event) => {
      const payload = event.payload as RunOutputPayload | null;
      if (event.type !== 'run.output' || payload?.kind !== 'MESSAGE') return text;
      // No gap: each part begins where the words are, or before.
      expect(payload.from).toBeLessThanOrEqual(text.length);
      return text + payload.text.slice(text.length - payload.from!);
    }, read);
  }
}

function relayCommand(question = ''): string {
  return `echo Welcome; env HOME=${home} TASK_MONKI_OPENCODE_BIN=opencode ${process.execPath} ${RELAY} ${data} ${question}`;
}

function remote(command: string): ChildProcess {
  return spawn('ssh', [
    '-F', '/dev/null', '-T', '-p', String(sshPort), '-i', path.join(root, 'key'),
    ...['BatchMode=yes', 'IdentitiesOnly=yes', 'IdentityAgent=none', 'StrictHostKeyChecking=accept-new', 'LogLevel=ERROR', `UserKnownHostsFile=${path.join(root, 'known')}`].flatMap((option) => ['-o', option]),
    '127.0.0.1', command
  ], { stdio: ['pipe', 'pipe', 'inherit'] });
}

/** The relay's line, wherever it stands. What comes after it stays in the output. */
async function relayAnswer(ssh: ChildProcess): Promise<unknown> {
  let said = Buffer.alloc(0);
  for (;;) {
    const chunk = ssh.stdout!.read() as Buffer | null;
    if (!chunk) {
      if (ssh.stdout!.readableEnded) throw new Error(`The relay said nothing: ${said.toString()}`);
      await Promise.race([once(ssh.stdout!, 'readable'), once(ssh.stdout!, 'end')]);
      continue;
    }
    said = Buffer.concat([said, chunk]);
    const match = /\n@@task-monki (.*)\n/u.exec(said.toString('latin1'));
    if (!match) continue;
    ssh.stdout!.unshift(said.subarray(match.index + match[0].length));
    return JSON.parse(match[1]!);
  }
}

async function ask(question: string): Promise<unknown> {
  const ssh = remote(relayCommand(question));
  const answer = await relayAnswer(ssh);
  const ended = once(ssh, 'close');
  ssh.stdout!.resume();
  await ended;
  return answer;
}

async function startSshServer(): Promise<void> {
  for (const key of ['key', 'host_key']) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(root, key)]);
  const free = net.createServer().listen(0, '127.0.0.1');
  await once(free, 'listening');
  sshPort = (free.address() as net.AddressInfo).port;
  await new Promise((resolve) => free.close(resolve));
  await fs.writeFile(path.join(root, 'sshd_config'), [
    'ListenAddress 127.0.0.1', `Port ${sshPort}`, `HostKey ${path.join(root, 'host_key')}`, `AuthorizedKeysFile ${path.join(root, 'key.pub')}`,
    'PidFile none', 'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', ''
  ].join('\n'));
  sshd = spawn(SSHD!, ['-D', '-e', '-f', path.join(root, 'sshd_config')], { stdio: ['ignore', 'ignore', 'pipe'] });
  for await (const line of readline.createInterface({ input: sshd.stderr! })) if (line.includes('listening on')) break;
  sshd.stderr!.resume();
}

/** The agent writes so many parts of a paced turn, 16 lines each, and then waits: the first at once, the others as its program counts them. */
async function letAgentWrite(parts: number): Promise<void> {
  await fs.writeFile(path.join(home, 'pace.next'), String(parts - 1));
  await fs.rename(path.join(home, 'pace.next'), path.join(home, 'pace'));
}

/** OpenCode's program for the host: its version, its help, and as `opencode acp` the deterministic agent. */
async function writeAgent(folder: string): Promise<void> {
  const script = path.join(home, 'agent.cjs');
  await fs.writeFile(script, deterministicAcpSource(home, path.join(home, 'agent.log'), { openCode: true }));
  await writeNodeExecutable(folder, 'opencode', `
const said = process.argv.slice(2).join(' ');
if (said === '--version') console.log('opencode v${programs.opencode.version}');
else if (said === 'acp --help') console.log('Start an Agent Client Protocol server\\n\\nUSAGE\\n  opencode acp [flags]');
else {
  const wait = globalThis.setTimeout;
  let written = 0;
  const step = (run) => (written < Number(require('node:fs').readFileSync(${JSON.stringify(path.join(home, 'pace'))}, 'utf8')) ? (written += 1, run()) : wait(() => step(run), 10));
  globalThis.setTimeout = (run, ms, ...rest) => (ms === ${PACED_MS} ? step(run) : wait(run, ms, ...rest));
  require(${JSON.stringify(script)});
}`);
}
