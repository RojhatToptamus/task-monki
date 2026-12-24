import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ConnectionSignInStep } from '../../../shared/connections';
import { redactProcessDiagnostic } from '../../process/ProcessSupervisor';
import { execFileOwnedPortable, spawnOwnedPortable } from '../../process/ownedProcess';
import {
  terminatePortableProcessTree,
  waitForPortableProcessTreeExit
} from '../../process/portableChildProcess';
import type { AgentConnectionSignIn, AgentConnectionSignInResult } from '../AgentRuntimeAdapter';
import {
  ACP_PROTOCOL_VERSION,
  ACP_TERMINAL_AUTH_CLIENT_CAPABILITIES
} from './AcpProtocol';

const AUTH_METHODS_TIMEOUT_MS = 30_000;
const CLI_COMMAND_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_CODE_LENGTH = 4096;

/** A command a connection runs: its runtime's launch, with the connection's environment. */
export interface AcpCommandLaunch {
  executable: string;
  /** The runtime's launch prefix, a bundled loader and entry, which the agent's ACP arguments or a CLI command follows. */
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** What its output must never show: the connection's key. */
  sensitiveValues: readonly string[];
}

/**
 * The CLI arguments of the agent's Claude subscription sign-in, from its `authMethods`: what
 * `_meta["terminal-auth"]` names (or the method's own `args`), from `--cli` on. What comes
 * before it, the command and the agent's script, is the agent's launch, which Task Monki
 * replaces with its own. Undefined when the agent offers no such sign-in.
 */
export function claudeSubscriptionSignInArgs(authMethods: readonly unknown[], methodId: string): string[] | undefined {
  for (const candidate of authMethods) {
    if (!isRecord(candidate) || candidate.id !== methodId) continue;
    const terminalAuth = isRecord(candidate._meta) ? candidate._meta['terminal-auth'] : undefined;
    const args = isRecord(terminalAuth) && Array.isArray(terminalAuth.args)
      ? terminalAuth.args
      : Array.isArray(candidate.args) ? candidate.args : undefined;
    if (!args || !args.every((arg): arg is string => typeof arg === 'string')) return undefined;
    const at = args.indexOf('--cli');
    if (at < 0) return undefined;
    const cli = args.slice(at);
    // Only a sign-in, with flags: nothing else the agent names runs here.
    if (cli[1] !== 'auth' || cli[2] !== 'login' || !cli.slice(3).every((arg) => /^--[a-z][a-z-]{0,63}$/u.test(arg))) {
      return undefined;
    }
    return cli;
  }
  return undefined;
}

/**
 * Starts the agent with `_meta["terminal-auth"]` in its client capabilities, reads the sign-in
 * methods its `initialize` answers with, and stops it. ACP terminals stay off.
 */
export async function readAcpAuthMethods(
  launch: AcpCommandLaunch,
  agentArgv: readonly string[],
  timeoutMs = AUTH_METHODS_TIMEOUT_MS
): Promise<unknown[]> {
  const child = spawnOwnedPortable(launch.executable, [...launch.argv, ...agentArgv], {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true
  }) as ChildProcessWithoutNullStreams;
  try {
    return await new Promise<unknown[]>((resolve, reject) => {
      let buffered = '';
      let bytes = 0;
      const timer = setTimeout(() => reject(new Error('The agent did not answer with its sign-in methods in time.')), timeoutMs);
      timer.unref();
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      child.once('error', () => fail(new Error('The agent could not start.')));
      child.once('close', () => fail(new Error('The agent ended before it named its sign-in methods.')));
      // A process that ends early closes its input under the request: its close says so.
      child.stdin.on('error', () => undefined);
      child.stderr.resume();
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.byteLength;
        if (bytes > MAX_OUTPUT_BYTES) {
          fail(new Error('The agent answered with more than a sign-in needs.'));
          return;
        }
        buffered += chunk.toString('utf8');
        let newline = buffered.indexOf('\n');
        while (newline >= 0) {
          const line = buffered.slice(0, newline).trim();
          buffered = buffered.slice(newline + 1);
          newline = buffered.indexOf('\n');
          if (!line) continue;
          let message: unknown;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if (!isRecord(message) || message.id !== 1) continue;
          clearTimeout(timer);
          const result = isRecord(message.result) ? message.result : undefined;
          if (!result) {
            reject(new Error('The agent refused to start its sign-in.'));
            return;
          }
          resolve(Array.isArray(result.authMethods) ? result.authMethods : []);
          return;
        }
      });
      child.stdin.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: ACP_TERMINAL_AUTH_CLIENT_CAPABILITIES,
          clientInfo: { name: 'task-monki', title: 'Task Monki' }
        }
      })}\n`);
    });
  } finally {
    await stopProcess(child);
  }
}

/**
 * Runs one of a connection's CLI commands (its contract's `commands`) with the connection's
 * environment, for an account reading or a sign-out: `args` follow the runtime's launch prefix.
 * Its exit code is returned with its output: Claude's `auth status` says "signed out" by exiting 1.
 */
export async function runConnectionCommand(
  launch: AcpCommandLaunch,
  args: readonly string[],
  timeoutMs = CLI_COMMAND_TIMEOUT_MS
): Promise<{ exitCode: number; stdout: string }> {
  try {
    const { stdout } = await execFileOwnedPortable(launch.executable, [...launch.argv, ...args], {
      cwd: launch.cwd,
      env: launch.env,
      timeout: timeoutMs,
      maxBuffer: MAX_OUTPUT_BYTES
    });
    return { exitCode: 0, stdout };
  } catch (cause) {
    const failure = cause as { code?: unknown; stdout?: unknown };
    if (typeof failure.code === 'number' && typeof failure.stdout === 'string') {
      return { exitCode: failure.code, stdout: failure.stdout };
    }
    const named = args.filter((arg) => !arg.startsWith('-')).slice(0, 2).join(' ');
    throw new Error(`The agent's ${named || 'command'} could not run: ${redactProcessDiagnostic(
      cause instanceof Error ? cause.message : String(cause),
      launch.sensitiveValues
    )}`);
  }
}

/** The words Claude Code answers a pasted code it cannot use with, and keeps waiting. */
const REJECTED_CODE_PATTERN =
  /invalid code|doesn't look like the full code|that's a web address|only works in a browser|looks like a verification code|not from this sign-in/iu;
const PASTE_PROMPT_PATTERN = /paste code here/iu;
/** A device code alone on its line, as OAuth's `user_code` is printed: upper-case letters and digits in dash-joined groups. */
const DEVICE_CODE_PATTERN = /^[A-Z0-9]{3,12}(?:-[A-Z0-9]{3,12}){0,3}$/u;
const SIGN_IN_ADDRESS_PATTERN = /https:\/\/[^\s"'<>\u0000-\u001f\u007f]+/u;
/**
 * Terminal sequences Claude Code may print around the address even into a pipe: an OSC 8
 * hyperlink (`ESC ] 8 ;; url BEL text ESC ] 8 ;; BEL`) and colours. Its text stays.
 */
const TERMINAL_SEQUENCE_PATTERN = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]/gu;

/**
 * One plan sign-in, its CLI's sign-in run over plain pipes. Claude Code's `auth login --claudeai`
 * prints an address, which main opens, then asks for the code its sign-in page shows
 * (`PASTE_CODE`): a code goes only to this process, and one it refuses is said as `rejected` while
 * it keeps waiting. Grok prints an address and the code to enter there (`DEVICE_CODE`). Exit 0 ends
 * the sign-in, and the account is read.
 */
export class TerminalSignIn implements AgentConnectionSignIn {
  readonly id = randomUUID();
  readonly done: Promise<AgentConnectionSignInResult>;

  private readonly listeners = new Set<(step: ConnectionSignInStep) => void>();
  private step?: ConnectionSignInStep;
  private address?: string;
  private stdout = '';
  private stderr = '';
  private outputBytes = 0;
  private codeSubmitted = false;
  private ended?: AgentConnectionSignInResult;
  private finish!: (result: AgentConnectionSignInResult) => void;
  private readonly timer: NodeJS.Timeout;
  private readonly name: string;
  private readonly method: TerminalSignInMethod;
  private readonly expiresAt: string;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    readAccount: () => Promise<AgentConnectionSignInResult>,
    options: { name: string; method: TerminalSignInMethod; timeoutMs: number }
  ) {
    this.name = options.name;
    this.method = options.method;
    const timeoutMs = options.timeoutMs;
    // A device code's CLI says no end of its own: it lasts as long as this sign-in does.
    this.expiresAt = new Date(Date.now() + timeoutMs).toISOString();
    this.done = new Promise<AgentConnectionSignInResult>((resolve) => {
      this.finish = resolve;
    });
    this.timer = setTimeout(() => {
      void this.end({ ok: false, code: 'SIGN_IN_FAILED', detail: 'The sign-in did not finish in time.' });
    }, timeoutMs);
    this.timer.unref();
    child.stdin.on('error', () => undefined);
    child.stdout.on('data', (chunk: Buffer) => this.readOutput('stdout', chunk));
    child.stderr.on('data', (chunk: Buffer) => this.readOutput('stderr', chunk));
    child.once('error', () => {
      void this.end({ ok: false, code: 'RUNTIME_UNAVAILABLE', detail: `${this.name} could not start its sign-in.` });
    });
    child.once('close', (exitCode) => {
      if (this.ended) return;
      if (exitCode !== 0) {
        void this.end({ ok: false, code: 'SIGN_IN_FAILED', detail: `${this.name} did not finish signing in.` });
        return;
      }
      clearTimeout(this.timer);
      void readAccount().then(
        (result) => this.end(result),
        () => this.end({ ok: false, code: 'SIGN_IN_FAILED', detail: `${this.name} signed in, but its account could not be read.` })
      );
    });
  }

  onStep(listener: (step: ConnectionSignInStep) => void): () => void {
    this.listeners.add(listener);
    if (this.step) listener(this.step);
    return () => this.listeners.delete(listener);
  }

  async submitCode(code: string): Promise<void> {
    if (this.ended) throw new Error('This sign-in has ended.');
    if (this.step?.kind !== 'PASTE_CODE') throw new Error('This sign-in does not take a code yet.');
    const trimmed = code.trim();
    if (!trimmed || trimmed.length > MAX_CODE_LENGTH || /[\0\r\n]/u.test(trimmed)) {
      throw new Error('That is not a code this sign-in takes.');
    }
    this.codeSubmitted = true;
    // The code goes to this process alone, and nowhere else: no log, no record.
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(`${trimmed}\n`, (error) => (error ? reject(new Error(`The code could not reach ${this.name}.`)) : resolve()));
    });
  }

  async cancel(): Promise<void> {
    await this.end({ ok: false, code: 'SIGN_IN_FAILED', detail: 'The sign-in was cancelled.' });
  }

  private readOutput(stream: 'stdout' | 'stderr', chunk: Buffer): void {
    if (this.ended) return;
    this.outputBytes += chunk.byteLength;
    if (this.outputBytes > MAX_OUTPUT_BYTES) {
      void this.end({ ok: false, code: 'SIGN_IN_FAILED', detail: `${this.name} said more than a sign-in needs.` });
      return;
    }
    const text = chunk.toString('utf8');
    // A device code may come on either stream: both are read as one.
    if (this.method === 'DEVICE_CODE') {
      this.stdout = withoutTerminalSequences(this.stdout + text);
      this.readDeviceCode();
    } else if (stream === 'stdout') {
      this.stdout = withoutTerminalSequences(this.stdout + text);
      this.readStdout();
    } else {
      this.stderr = withoutTerminalSequences(this.stderr + text);
      this.readStderr();
    }
  }

  private readStdout(): void {
    if (!this.address) {
      const found = SIGN_IN_ADDRESS_PATTERN.exec(this.stdout);
      // The address ends with its line: wait for the line until the prompt shows it is whole.
      const end = found ? this.stdout.indexOf('\n', found.index) : -1;
      if (found && (end >= 0 || PASTE_PROMPT_PATTERN.test(this.stdout))) {
        this.address = found[0];
        this.emit({ kind: 'BROWSER', url: this.address });
      }
    }
    if (this.address && this.step?.kind === 'BROWSER' && PASTE_PROMPT_PATTERN.test(this.stdout)) {
      this.emit({ kind: 'PASTE_CODE', url: this.address });
    }
    // Only what follows the last line it read is kept.
    const lastLine = this.stdout.lastIndexOf('\n');
    if (lastLine >= 0 && this.address) this.stdout = this.stdout.slice(lastLine + 1);
  }

  /** The address, then the code on a line of its own after it, each once its line is whole. */
  private readDeviceCode(): void {
    if (this.step) return;
    const lines = this.stdout.split('\n');
    // The last piece has no line end yet.
    const whole = lines.slice(0, -1).map((line) => line.trim());
    const at = whole.findIndex((line) => SIGN_IN_ADDRESS_PATTERN.test(line));
    if (at < 0) return;
    const code = whole.slice(at + 1).find((line) => DEVICE_CODE_PATTERN.test(line));
    if (!code) return;
    this.address = SIGN_IN_ADDRESS_PATTERN.exec(whole[at]!)![0];
    this.stdout = '';
    this.emit({ kind: 'DEVICE_CODE', url: this.address, code, expiresAt: this.expiresAt });
  }

  private readStderr(): void {
    let newline = this.stderr.indexOf('\n');
    while (newline >= 0) {
      const line = this.stderr.slice(0, newline);
      this.stderr = this.stderr.slice(newline + 1);
      newline = this.stderr.indexOf('\n');
      if (this.codeSubmitted && this.address && REJECTED_CODE_PATTERN.test(line)) {
        this.codeSubmitted = false;
        this.emit({ kind: 'PASTE_CODE', url: this.address, rejected: true });
      }
    }
  }

  private emit(step: ConnectionSignInStep): void {
    this.step = step;
    for (const listener of [...this.listeners]) {
      try {
        listener(step);
      } catch {
        // A listener's failure is its own; the sign-in goes on.
      }
    }
  }

  private async end(result: AgentConnectionSignInResult): Promise<void> {
    if (this.ended) return;
    this.ended = result;
    clearTimeout(this.timer);
    await stopProcess(this.child);
    this.listeners.clear();
    this.finish(result);
  }
}

/**
 * How a sign-in's CLI asks: an address to open, then a code to paste from it (`PASTE_CODE`, Claude's
 * terminal sign-in); or an address and a code to enter there (`DEVICE_CODE`).
 */
export type TerminalSignInMethod = 'PASTE_CODE' | 'DEVICE_CODE';

/** Starts a plan sign-in's process: the runtime's launch prefix, then the sign-in's CLI arguments. */
export function spawnTerminalSignIn(launch: AcpCommandLaunch, cliArgs: readonly string[]): ChildProcessWithoutNullStreams {
  return spawnOwnedPortable(launch.executable, [...launch.argv, ...cliArgs], {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true
  }) as ChildProcessWithoutNullStreams;
}

async function stopProcess(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.stdin.end();
  await terminatePortableProcessTree(child, 'SIGTERM').catch(() => undefined);
  if (!(await waitForPortableProcessTreeExit(child, 2_000))) {
    await terminatePortableProcessTree(child, 'SIGKILL').catch(() => undefined);
    await waitForPortableProcessTreeExit(child, 2_000);
  }
}

/** The text without complete terminal sequences; one cut by a chunk's end stays until it is whole. */
export function withoutTerminalSequences(text: string): string {
  return text.replace(TERMINAL_SEQUENCE_PATTERN, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
