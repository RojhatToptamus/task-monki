import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Duplex } from 'node:stream';
import type { ServerFailure } from '../../shared/host/desktopHost';

/**
 * What every connection sets, whatever the person's configuration says: it carries the relay's bytes
 * and nothing else. Their addresses, keys, jumps and proxies stay theirs, and so does the check of the
 * host's key, which nothing here touches.
 */
const OPTIONS = [
  // An `ssh` from before one of these takes it as unknown, and has nothing to switch off.
  'IgnoreUnknown=SessionType,StdinNull,ForkAfterAuthentication',
  // It never asks: a key without a question, or an agent that holds it.
  'BatchMode=yes',
  'ClearAllForwardings=yes', 'ForwardAgent=no', 'ForwardX11=no', 'Tunnel=no',
  'RemoteCommand=none', 'PermitLocalCommand=no', 'SessionType=default', 'RequestTTY=no', 'EscapeChar=none',
  'StdinNull=no', 'ForkAfterAuthentication=no',
  // A line of its own, which ends with this process.
  'ControlMaster=no', 'ControlPath=none',
  'LogLevel=ERROR', 'ConnectTimeout=15', 'ServerAliveInterval=5', 'ServerAliveCountMax=3'
];
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._@:-]*$/u;
const MARK = '@@task-monki ';
const MAX_NOISE_BYTES = 64 * 1024;
/** The relay itself waits for a host for at most two minutes. */
const ANSWER_TIME_MS = 150_000;
const KEPT_OUTPUT = 4 * 1024;
const OUTPUT_TIME_MS = 500;

/** A name as `ssh` takes it, `my-server` or `me@host`, and never one that it could read as an option. */
export function isServerName(name: string): boolean {
  return name.length <= 255 && NAME.test(name);
}

export interface SshRun {
  process: ChildProcessWithoutNullStreams;
  /** The end of what `ssh` and the command said beside their output. */
  said(): string;
  /** Settles when `ssh` ended, with why it failed where that asks for a step of the person's. */
  ended: Promise<ServerFailure | undefined>;
}

/** Runs one command on a server through the person's own `ssh`. */
export function runSsh(name: string, command: string): SshRun {
  if (!isServerName(name)) throw new Error(`${JSON.stringify(name)} is not a server's name.`);
  const child = spawn('ssh', [...OPTIONS.flatMap((option) => ['-o', option]), '--', name, command], {
    // A jump's own `ssh` does not get the options, and must not ask either.
    env: { ...process.env, SSH_ASKPASS_REQUIRE: 'never' }, windowsHide: true
  });
  let said = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => { said = (said + text).slice(-KEPT_OUTPUT); });
  child.stdin.on('error', () => undefined);
  const ended = new Promise<ServerFailure | undefined>((resolve) => {
    child.on('error', (error) => {
      said = error.message;
      resolve('SSH');
    });
    // 255 is `ssh`'s own failure, and any other code the command's. A program of a proxy can hold the output open.
    const settle = () => resolve(child.exitCode === 255 ? sshFailure(said) : undefined);
    child.on('exit', () => setTimeout(settle, OUTPUT_TIME_MS)).on('close', settle);
  });
  return { process: child, said: () => said.trim(), ended };
}

/**
 * The line that the command says for the app, wherever it stands: the login shell can print a text
 * before it. What comes after it stays in the output. Undefined where the command ended without one.
 */
export async function readAnswer({ process: child }: SshRun): Promise<Record<string, unknown> | undefined> {
  const late = setTimeout(() => child.kill(), ANSWER_TIME_MS);
  let said = Buffer.alloc(0);
  try {
    // Not `for await`: that would end the output with the loop.
    for (;;) {
      const chunk = child.stdout.read() as Buffer | null;
      if (!chunk) {
        if (child.stdout.readableEnded || child.stdout.destroyed) return undefined;
        await new Promise<void>((resolve) => {
          const go = () => { for (const event of ['readable', 'end', 'close']) child.stdout.off(event, go); resolve(); };
          for (const event of ['readable', 'end', 'close']) child.stdout.on(event, go);
        });
        continue;
      }
      said = Buffer.concat([said, chunk]);
      const at = said.indexOf(`\n${MARK}`);
      const end = at < 0 ? -1 : said.indexOf(10, at + 1);
      if (end < 0) {
        if (said.length > MAX_NOISE_BYTES) return undefined;
        continue;
      }
      if (end + 1 < said.length) child.stdout.unshift(said.subarray(end + 1));
      const answer: unknown = JSON.parse(said.toString('utf8', at + 1 + MARK.length, end));
      return answer && typeof answer === 'object' ? answer as Record<string, unknown> : undefined;
    }
  } catch {
    return undefined;
  } finally {
    clearTimeout(late);
  }
}

/**
 * The input and output of `ssh` as one line. However it ends, the session on it hears one thing: it is closed.
 * After an end or an error, Node's session shuts the line down, can still write to it, and that ends this process.
 * A closed line ends both streams: `ssh` waits for good while its output has no reader.
 */
export function joinedLine({ stdin, stdout }: Pick<SshRun['process'], 'stdin' | 'stdout'>): Duplex {
  const line = new Duplex({
    read: () => void stdout.resume(),
    write: (chunk, _encoding, done) => void stdin.write(chunk, (error) => { if (!error) done(); }),
    final: (done) => void stdin.end(done),
    destroy: (error, done) => {
      stdin.destroy();
      stdout.destroy();
      done(error);
    }
  });
  const close = () => void line.destroy();
  stdin.on('error', close);
  stdout.on('data', (chunk) => { if (!line.push(chunk)) stdout.pause(); }).on('error', close).on('close', close);
  return line;
}

/** What the person has to do before `ssh` can connect, from its words; undefined where it can work by itself later. */
function sshFailure(said: string): ServerFailure | undefined {
  if (/IDENTIFICATION HAS CHANGED/u.test(said)) return 'KEY_CHANGED';
  if (/Host key verification failed/u.test(said)) return 'KEY_UNKNOWN';
  if (/Permission denied|Too many authentication failures/u.test(said)) return 'SIGN_IN';
  if (/Bad configuration option|Bad owner or permissions|terminating, \d+ bad configuration/u.test(said)) return 'SSH';
  return undefined;
}
