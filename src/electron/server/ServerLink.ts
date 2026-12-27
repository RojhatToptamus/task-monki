import http2, { type ClientHttp2Session } from 'node:http2';
import { Duplex } from 'node:stream';
import type { HostStatus, ServerFailure } from '../../shared/host/desktopHost';
import { LINE_WINDOW_BYTES, lineStream, STREAM_WINDOW_BYTES } from '../../shared/host/lineStream';
import { readAnswer, runSsh, type SshRun } from './ssh';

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
}

/** After a break: at once, then with longer pauses, and as long as the person does not turn away. */
const PAUSES_MS = [0, 1_000, 2_000, 5_000, 10_000, 30_000];
/** A line that held for so long broke anew: the next try is at once again. */
const STEADY_MS = 30_000;
const WAKE_ANSWER_MS = 3_000;
const FIRST_ANSWER_MS = 15_000;

/** What the person reads, and does, for each failure. */
const FAILURES: Record<ServerFailure, (name: string) => string> = {
  SIGN_IN: (name) => `${name} refused the sign-in. Try "ssh ${name}" in a terminal: it must connect without a question, with a key or an agent that holds it.`,
  KEY_UNKNOWN: (name) => `This computer does not know ${name} yet. Run "ssh ${name}" in a terminal once, and compare its key.`,
  KEY_CHANGED: (name) => `${name} has another key than before. Find out why before you connect again.`,
  SSH: () => 'ssh could not start on this computer.',
  NOT_INSTALLED: (name) => `Task Monki is not installed on ${name}.`,
  OTHER_VERSION: (name) => `Another version of Task Monki runs on ${name}.`,
  HOST: (name) => `Task Monki could not start on ${name}.`
};

/**
 * One server's host, reached through `ssh`: one process, one HTTP/2 connection on its input and output,
 * and a stream for each page. For main it stands where This computer's `HostSupervisor` stands.
 *
 * It never sends a call again: one without an answer fails with the port, and the page reads again on
 * the next. It asks nothing of this computer for the server either: main passes on lines, unread.
 */
export class ServerLink {
  private current: HostStatus = { state: 'starting' };
  private run: SshRun | undefined;
  private session: ClientHttp2Session | undefined;
  private timer: NodeJS.Timeout | undefined;
  private breaks = 0;
  private readyAt = Infinity;
  private closed = false;

  constructor(private readonly options: ServerLinkOptions) {}

  status(): HostStatus {
    return this.current;
  }

  /** Connects now, from a stop or in the middle of a pause. */
  restart(): void {
    if (this.closed || this.run) return;
    clearTimeout(this.timer);
    this.breaks = 0;
    if (this.current.state === 'stopped') this.set({ state: 'starting' });
    void this.open();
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

  /** The computer woke: a line that does not answer is given up now, not when `ssh` finds out. */
  wake(): void {
    if (!this.session) {
      if (this.current.state === 'restarting') this.restart();
      return;
    }
    const { run } = this;
    const late = setTimeout(() => run?.process.kill(), WAKE_ANSWER_MS);
    if (!this.session.ping(() => clearTimeout(late))) clearTimeout(late);
  }

  /** Ends the connection. The host on the server goes on. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.run?.process.kill();
  }

  private async open(): Promise<void> {
    const { name, version } = this.options;
    const program = `.task-monki/server/${version}`;
    const run = this.run = runSsh(name, `exec sh -c 'cd "$HOME" && if [ -x "${program}/node" ]; then ` +
      `exec "${program}/node" "${program}/app/dist-electron/host/server/relay.js" "$HOME/.task-monki/server/data"; fi; printf "\\n%s\\n" "@@task-monki {\\"failed\\":\\"NOT_INSTALLED\\"}"'`);
    const answer = await readAnswer(run);
    if (answer?.version === version && !this.closed) this.carry(run);
    else run.process.kill();
    const failure = await run.ended;
    this.lost(run, answer?.failed === undefined ? failure : answer.failed === 'NOT_INSTALLED' || answer.failed === 'OTHER_VERSION' ? answer.failed : 'HOST', answer);
  }

  private carry(run: SshRun): void {
    const { stdout: readable, stdin: writable } = run.process;
    const line = Duplex.from({ readable, writable } as unknown as Iterable<never>);
    line.on('error', () => undefined);
    // The session ends with its line, never before it: Node ends the process when a session is destroyed while bytes wait.
    void run.ended.then(() => line.destroy());
    const session = this.session = http2.connect('http://server', {
      createConnection: () => line,
      settings: { enablePush: false, initialWindowSize: STREAM_WINDOW_BYTES }
    });
    const late = setTimeout(() => run.process.kill(), FIRST_ANSWER_MS);
    session.once('remoteSettings', () => {
      clearTimeout(late);
      session.setLocalWindowSize(LINE_WINDOW_BYTES);
      this.readyAt = Date.now();
      this.set({ state: 'ready' });
    });
    session.on('error', () => undefined);
    // Its end is the end of the line, however it came.
    session.on('close', () => {
      clearTimeout(late);
      run.process.kill();
    });
  }

  /** The line is gone: the person's step where only that helps, and otherwise another try. */
  private lost(run: SshRun, failure: ServerFailure | undefined, answer: Record<string, unknown> = {}): void {
    this.run = this.session = undefined;
    if (this.closed) return;
    if (Date.now() - this.readyAt > STEADY_MS) this.breaks = 0;
    this.readyAt = Infinity;
    const details = [answer.failed, answer.message, run.said()].filter(Boolean).join('\n');
    if (failure) {
      this.set({ state: 'stopped', reason: 'SERVER', failure, message: FAILURES[failure](this.options.name), details });
      return;
    }
    this.set({ state: 'restarting', details });
    this.timer = setTimeout(() => void this.open(), PAUSES_MS[Math.min(this.breaks, PAUSES_MS.length - 1)]);
    this.breaks += 1;
  }

  private set(status: HostStatus): void {
    this.current = status;
    this.options.onStatus(status);
  }
}
