import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import http2, { type ClientHttp2Session, type ClientHttp2Stream } from 'node:http2';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { HostStatus, ServerFailure, ServerSystem } from '../../shared/host/desktopHost';
import { LINE_WINDOW_BYTES, lineStream, STREAM_WINDOW_BYTES } from '../../shared/host/lineStream';
import { isOlder } from '../../shared/version';
import { installCommand, relayCommand, serverSystem, systemCommand, uninstallCommand } from './commands';
import { forwardPort } from './ports';
import { joinedLine, readAnswer, runSsh, type SshRun } from './ssh';

/** The parts of Electron's `MessagePortMain` that a page's port needs. */
export interface PagePort {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  postMessage(message: unknown): void;
  start(): void;
  close(): void;
}

export interface ServerLinkOptions {
  /** As the person's `ssh` knows it. */
  name: string;
  /** This app's version, whose program runs there. */
  version: string;
  onStatus(status: HostStatus): void;
  /** Builds this app's program for a server's system, as an archive that the link removes. */
  buildProgram(system: ServerSystem): Promise<string>;
}

/** After a break: at once, then with longer pauses, and as long as the person does not turn away. */
const PAUSES_MS = [0, 1_000, 2_000, 5_000, 10_000, 30_000];
/** A line that held for so long broke anew: the next try is at once again. */
const STEADY_MS = 30_000;
const WAKE_ANSWER_MS = 3_000;
const FIRST_ANSWER_MS = 15_000;
/** A command that said its last word ends by itself, and its exit code says how. */
const END_MS = 2_000;
/** No server answered for so long: the page says so, and the tries go on. */
const AWAY_MS = 30_000;
/** An older host that works is asked again so often. */
const WORK_AGAIN_MS = 30_000;

/**
 * One server's host, reached through `ssh`: one process, one HTTP/2 connection on its input and output,
 * and a stream for each page. For main it stands where This computer's `HostSupervisor` stands.
 *
 * It never sends a call again: one without an answer fails with the port, and the page reads again on
 * the next. It asks nothing of this computer for the server either: main passes on lines, unread.
 */
export class ServerLink {
  private current: HostStatus;
  private run: SshRun | undefined;
  private session: ClientHttp2Session | undefined;
  private timer: NodeJS.Timeout | undefined;
  /** Runs from the first try until a server answers. */
  private away: NodeJS.Timeout | undefined;
  /** Its host answered once, so a try is one to come back. */
  private met = false;
  private breaks = 0;
  private readyAt = Infinity;
  private closed = false;
  /** What this link did there since a host last answered. A server that asks for it once more is not believed. */
  private readonly did = new Set<'install' | 'replace'>();
  private stopWork = false;
  /** Its host is being deleted, so nothing connects to it. */
  private deleting = false;
  /** The ports of the server that this computer listens for, on this line. */
  private readonly ports = new Map<number, Promise<void>>();

  constructor(private readonly options: ServerLinkOptions) {
    this.current = { state: 'starting', server: options.name };
  }

  get name(): string {
    return this.options.name;
  }

  status(): HostStatus {
    return this.current;
  }

  /** Connects now, from a stop or in the middle of a pause. `stopWork`: an older host is stopped for the update though it works. */
  restart({ stopWork = false } = {}): void {
    // Also while the older host is asked again.
    this.stopWork ||= stopWork;
    // A try that no server answered yet is given up for a new one.
    if (this.closed || this.deleting || (this.run && !this.away)) return;
    clearTimeout(this.timer);
    this.answered();
    this.breaks = 0;
    if (this.current.state === 'stopped') this.wait();
    if (this.run) this.run.process.kill();
    else void this.open();
  }

  /** Joins a page's port with a stream of its own; false where there is no connection. */
  connect(port: PagePort): boolean {
    const { session, run } = this;
    if (!session || this.current.state !== 'ready') return false;
    const stream = session.request({ ':method': 'POST', ':path': '/host' });
    stream.on('error', () => undefined);
    const send = lineStream(stream, (line) => port.postMessage(line));
    let left = false;
    port.on('message', ({ data }) => { if (typeof data === 'string') send(data); });
    port.on('close', () => {
      left = true;
      stream.close();
    });
    stream.on('close', () => {
      port.close();
      // The page learns of a lost port by the status alone, so a stream that the server ends takes the line with it.
      if (!left) run?.process.kill();
    });
    port.start();
    return true;
  }

  /** Lets this computer's browser reach a port of the server under the same number, for as long as the line holds. */
  async forward(port: number): Promise<void> {
    const { session, ports } = this;
    if (!session || this.current.state !== 'ready') throw new Error(`${this.options.name} is not connected.`);
    const known = ports.get(port);
    if (known) return known;
    const drop = () => { if (ports.get(port) === opened) ports.delete(port); };
    const opened = forwardPort(session, port, drop);
    ports.set(port, opened);
    await opened.catch((error: unknown) => {
      drop();
      throw error;
    });
  }

  /** Opens the stream of a step on GitHub, which the host takes for the page's next call; undefined where there is no connection. */
  async step(path: string): Promise<ClientHttp2Stream | undefined> {
    if (!this.session || this.current.state !== 'ready') return undefined;
    const stream = this.session.request({ ':method': 'POST', ':path': path });
    stream.on('error', () => undefined);
    const status = await new Promise((resolve) => stream.once('response', (headers) => resolve(headers[':status'])).once('close', () => resolve(undefined)));
    return status === 200 ? stream : undefined;
  }

  /** The computer woke: a line that does not answer is given up now, not when `ssh` finds out. */
  wake(): void {
    if (!this.session) {
      if (this.away) this.restart();
      return;
    }
    const { run } = this;
    const late = setTimeout(() => run?.process.kill(), WAKE_ANSWER_MS);
    if (!this.session.ping(() => clearTimeout(late))) clearTimeout(late);
  }

  /** Stops the host, and deletes the program with its data from the server. A failure leaves the link as it was, connecting again. */
  async uninstall(): Promise<void> {
    const { run, options: { name } } = this;
    this.deleting = true;
    clearTimeout(this.timer);
    try {
      // Its own line goes first: the host's end would call for a new one.
      run?.process.kill();
      await run?.ended;
      if (!await this.ask('stop')) throw new Error(`There is no connection to ${name}. Nothing was deleted.`);
      const removal = this.run = runSsh(name, uninstallCommand());
      removal.process.stdout.resume();
      await removal.ended;
      if (removal.process.exitCode !== 0) throw new Error(`Task Monki could not be deleted from ${name}. ${removal.said()}`.trim());
    } catch (error) {
      this.deleting = false;
      this.run = undefined;
      this.restart();
      throw error;
    }
  }

  /** Ends the connection. The host on the server goes on. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.answered();
    this.run?.process.kill();
  }

  private async open(): Promise<void> {
    const { name, version } = this.options;
    this.away ??= setTimeout(() => this.stopped('AWAY', this.run?.said() ?? ''), AWAY_MS);
    const run = this.run = runSsh(name, relayCommand(version));
    const answer = await readAnswer(run);
    if (answer) this.answered();
    if (answer?.version === version && answer.failed === undefined && !this.closed) this.carry(run);
    else await end(run);
    const failure = await run.ended;
    if (this.closed) return;
    // `ssh` reached the server, and the program there ended without a word of its own.
    const { exitCode } = run.process;
    const damaged = answer ? answer.failed === 'DAMAGED' : exitCode !== null && exitCode !== 255;
    if (damaged) return this.mend(run, answer);
    if (answer?.system !== undefined && !this.did.has('install')) await this.install(answer);
    else if (answer?.failed === 'OTHER_VERSION' && !this.did.has('replace')) await this.replace(String(answer.version));
    else if (answer?.failed === 'ENDS_AT_LOGOUT') this.stop('LOGOUT');
    else this.lost(run, answer && answer.version !== version ? 'HOST' : failure, answer);
  }

  /** The program there is damaged: it is installed once more, and what it says after that is the person's to read. */
  private async mend(run: SshRun, answer: Record<string, unknown> = {}): Promise<void> {
    this.answered();
    if (this.did.has('install')) return this.lost(run, 'INSTALL', answer);
    const asked = this.run = runSsh(this.options.name, systemCommand());
    const system = await readAnswer(asked);
    asked.process.stdout.resume();
    const failure = await asked.ended;
    if (this.closed) return;
    if (system) await this.install(system, true);
    else this.lost(asked, failure ?? (asked.process.exitCode === 255 || asked.process.exitCode === null ? undefined : 'INSTALL'));
  }

  /** Sends this version's program and unpacks it beside the others: its folder appears by a rename, whole or not at all. */
  private async install(answer: Record<string, unknown>, replaces = false): Promise<void> {
    const { name, version, buildProgram } = this.options;
    const system = serverSystem(answer);
    if (!system) return this.stop('SYSTEM', `${String(answer.system)} ${String(answer.glibc)}`);
    this.wait(0);
    const archive = await buildProgram(system).catch((error: unknown) => {
      this.stop('DOWNLOAD', error instanceof Error ? error.message : String(error));
    });
    if (!archive) return;
    try {
      if (this.closed) return;
      const { size } = await fs.stat(archive);
      const run = this.run = runSsh(name, installCommand(version, replaces));
      let sent = 0;
      const count = new Transform({
        transform: (chunk: Buffer, _encoding, next) => {
          const before = percent(sent, size);
          sent += chunk.length;
          if (percent(sent, size) !== before) this.wait(percent(sent, size));
          next(null, chunk);
        }
      });
      await pipeline(createReadStream(archive), count, run.process.stdin).catch(() => run.process.kill());
      const failure = await run.ended;
      if (this.closed) return;
      const { exitCode } = run.process;
      // A line that broke is tried again. Any other end is the server's word.
      if (exitCode !== 0) return this.lost(run, failure ?? (exitCode === 255 || exitCode === null ? undefined : /No space left/u.test(run.said()) ? 'DISK_FULL' : 'INSTALL'));
      this.did.add('install');
    } finally {
      await fs.rm(archive, { force: true });
    }
    await this.open();
  }

  /** Another version's host runs there. An older one ends once it has no work, and this version's takes its place. */
  private async replace(running: string): Promise<void> {
    if (!isOlder(running, this.options.version)) return this.stop('APP_OLDER');
    const work = (await this.ask('work'))?.work;
    if (this.closed) return;
    if (work === true && !this.stopWork) {
      this.stop('WORK');
      this.timer = setTimeout(() => void this.open(), WORK_AGAIN_MS);
      return;
    }
    // Without an answer the line broke, or the host ended by itself: the next try sees which.
    if (work === undefined || !(await this.ask('stop'))?.stopping) return this.lost(this.run!, undefined);
    this.did.add('replace');
    if (!this.closed) await this.open();
  }

  private async ask(question: 'work' | 'stop'): Promise<Record<string, unknown> | undefined> {
    const run = this.run = runSsh(this.options.name, relayCommand(this.options.version, question));
    const answer = await readAnswer(run);
    run.process.stdout.resume();
    await run.ended;
    return answer;
  }

  private carry(run: SshRun): void {
    const line = joinedLine(run.process);
    const session = this.session = http2.connect('http://server', {
      createConnection: () => line,
      settings: { enablePush: false, initialWindowSize: STREAM_WINDOW_BYTES }
    });
    const late = setTimeout(() => run.process.kill(), FIRST_ANSWER_MS);
    session.once('remoteSettings', () => {
      clearTimeout(late);
      session.setLocalWindowSize(LINE_WINDOW_BYTES);
      this.readyAt = Date.now();
      this.settle();
      this.met = true;
      this.set({ state: 'ready' });
    });
    session.on('error', () => undefined);
    // Its end is the end of the line, however it came.
    session.on('close', () => {
      clearTimeout(late);
      run.process.kill();
    });
  }

  private settle(): void {
    this.did.clear();
    this.stopWork = false;
  }

  private stop(failure: ServerFailure, details = ''): void {
    this.run = undefined;
    this.settle();
    this.answered();
    this.stopped(failure, details);
  }

  private stopped(failure: ServerFailure, details: string): void {
    this.set({ state: 'stopped', reason: 'SERVER', server: this.options.name, failure, details });
  }

  private wait(installing?: number): void {
    this.set({ state: 'starting', server: this.options.name, ...(installing === undefined ? {} : { installing }) });
  }

  private answered(): void {
    clearTimeout(this.away);
    this.away = undefined;
  }

  /** The line is gone: the person's step where only that helps, and otherwise another try. */
  private lost(run: SshRun, failure: ServerFailure | undefined, answer: Record<string, unknown> = {}): void {
    this.run = this.session = undefined;
    if (this.closed) return;
    if (Date.now() - this.readyAt > STEADY_MS) this.breaks = 0;
    this.readyAt = Infinity;
    const details = [answer.failed, answer.message, run.said()].filter(Boolean).join('\n');
    if (failure) return this.stop(failure, details);
    if (this.current.state === 'stopped') this.stopped('AWAY', details);
    else if (this.met) this.set({ state: 'restarting', server: this.options.name, details });
    else this.wait();
    if (this.deleting) return;
    this.timer = setTimeout(() => void this.open(), PAUSES_MS[Math.min(this.breaks, PAUSES_MS.length - 1)]);
    this.breaks += 1;
  }

  private set(status: HostStatus): void {
    if (this.closed) return;
    this.current = status;
    this.options.onStatus(status);
  }
}

/** Ends a command that said nothing more. Its own end comes first, where its output is over. */
async function end({ process: child, ended }: SshRun): Promise<void> {
  if (child.stdout.readableEnded) await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, END_MS))]);
  child.kill();
}

function percent(sent: number, size: number): number {
  return Math.floor(sent / size * 100);
}
