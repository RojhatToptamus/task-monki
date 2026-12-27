import fs from 'node:fs/promises';
import path from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { LocalWorktreeSetup } from '../../shared/contracts';
import { WORKTREE_SETUP_LIMITS } from '../../shared/worktreeSetup';
import { UserFacingError } from '../../shared/userFacingError';
import { redactCredentialText } from '../agent/AgentCredentialRedaction';
import { withoutTerminalSequences } from '../agent/acp/AcpTerminalSignIn';
import { gitSucceeds } from '../git/gitCli';
import { spawnOwnedPortable } from '../process/ownedProcess';
import { terminatePortableProcessTree, waitForPortableProcessTreeExit } from '../process/portableChildProcess';
import { ignoredFiles, sameFile } from './WorktreeService';

/** The last part of what the command printed. */
const LOG_LENGTH = 16_000;
const LOG_EVERY_MS = 1_000;
const OFFERED_FILES = 200;

/** The files of the person's folder that a setup can copy: Git ignores them, and no tool makes them again. */
export async function listSetupFiles(repositoryPath: string): Promise<string[]> {
  return (await ignoredFiles(repositoryPath)).flatMap(({ files }) => files ?? []).slice(0, OFFERED_FILES);
}

/**
 * Copies the person's files into a new worktree. Each is judged in both places, because the branch can ignore other
 * files, track one of that name, or have a link in place of a folder: a copy never writes over anything, never enters a
 * commit by itself and never lands outside the worktree.
 */
export async function copySetupFiles(repositoryPath: string, worktreePath: string, files: readonly string[]): Promise<void> {
  for (const file of files) {
    const source = await inside(repositoryPath, file, false);
    const found = source && await fs.lstat(source).catch(() => undefined);
    if (!found) throw new UserFacingError(`${file} is not in your folder.`);
    if (!found.isFile()) throw new UserFacingError(`${file} is not a plain file.`);
    if (found.size > WORKTREE_SETUP_LIMITS.fileBytes) throw new UserFacingError(`${file} is larger than 10 MB.`);
    if (!await isIgnored(repositoryPath, file)) throw new UserFacingError(`Git does not ignore ${file} in your folder.`);
    const target = await inside(worktreePath, file, true);
    if (!target) throw new UserFacingError(`${file} would land outside the worktree.`);
    if (!await isIgnored(worktreePath, file)) throw new UserFacingError(`Git does not ignore ${file} on this branch.`);
    // An earlier try copied it.
    if (await sameFile(source, target)) continue;
    try {
      await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new UserFacingError(`The worktree has another ${file} already.`);
      throw error;
    }
    await fs.chmod(target, found.mode & 0o777);
  }
}

const isIgnored = (folder: string, file: string) => gitSucceeds(folder, ['check-ignore', '--quiet', '--', file]);

/** Where `file` lies once every link on the way to its folder is followed, or undefined where that is outside of `root`. `makes`: missing folders are made. */
async function inside(root: string, file: string, makes: boolean): Promise<string | undefined> {
  let folder = await fs.realpath(root);
  const top = folder;
  const parts = file.split('/');
  const name = parts.pop()!;
  for (const part of parts) {
    const next = path.join(folder, part);
    if (makes) await fs.mkdir(next).catch(() => undefined);
    const real = await fs.realpath(next).catch(() => undefined);
    if (!real || path.relative(top, real).split(path.sep)[0] === '..' || path.isAbsolute(path.relative(top, real))) return undefined;
    folder = real;
  }
  return path.join(folder, name);
}

/**
 * Runs the command in the system's shell, in the person's own environment with the PATH of their terminal and without the
 * app's variables. It resolves with
 * its exit code, or undefined where `signal` stopped it with everything that it started.
 */
export function runSetupCommand(input: { command: string; cwd: string; path: string; signal: AbortSignal; onLog(log: string): void }): Promise<{ exitCode?: number; log: string }> {
  const windows = process.platform === 'win32';
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:TASK_MONKI_|TASK_MANAGER_|ELECTRON_)/u.test(name)));
  // Windows spells it in its own way, and nothing asks a shell for it there.
  const env = windows ? own : { ...own, PATH: input.path };
  // Windows would quote the command again on its way, so it goes there by a variable.
  const child = spawnOwnedPortable(windows ? env.ComSpec ?? 'cmd.exe' : '/bin/sh', windows ? ['/d', '/c', '%SETUP_COMMAND%'] : ['-c', input.command], {
    cwd: input.cwd, env: windows ? { ...env, SETUP_COMMAND: input.command } : env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
  }) as ChildProcessWithoutNullStreams;
  let text = '';
  let timer: NodeJS.Timeout | undefined;
  const log = () => redactCredentialText(withoutTerminalSequences(text)).trim();
  const take = (chunk: string) => {
    text = (text + chunk).slice(-LOG_LENGTH);
    timer ??= setTimeout(() => { timer = undefined; input.onLog(log()); }, LOG_EVERY_MS);
  };
  child.stdout.setEncoding('utf8').on('data', take);
  child.stderr.setEncoding('utf8').on('data', take);
  child.stdin.on('error', () => undefined).end();
  const stop = async () => {
    await terminatePortableProcessTree(child, 'SIGTERM').catch(() => undefined);
    if (!await waitForPortableProcessTreeExit(child, 2_000)) await terminatePortableProcessTree(child, 'SIGKILL').catch(() => undefined);
  };
  return new Promise((resolve, reject) => {
    const end = () => { clearTimeout(timer); input.signal.removeEventListener('abort', onAbort); };
    const onAbort = () => void stop();
    child.once('error', (error) => { end(); reject(error); });
    child.once('close', (code) => { end(); resolve({ log: log(), ...(input.signal.aborted ? {} : { exitCode: code ?? 1 }) }); });
    input.signal.addEventListener('abort', onAbort, { once: true });
    if (input.signal.aborted) onAbort();
  });
}

/** Prepares a new worktree: the files first, then the command. */
export async function setUpWorktree(input: {
  setup: LocalWorktreeSetup; repositoryPath: string; worktreePath: string; signal: AbortSignal; onLog(log: string): void;
  /** The PATH of the person's terminal. A shell that hangs does not keep Stop waiting. */
  loginPath(): Promise<string>;
}): Promise<{ failed?: string; exitCode?: number; log?: string }> {
  try {
    await copySetupFiles(input.repositoryPath, input.worktreePath, input.setup.files);
    if (input.signal.aborted || !input.setup.command) return {};
    const path = await Promise.race([input.loginPath(), new Promise<undefined>((resolve) => { input.signal.addEventListener('abort', () => resolve(undefined), { once: true }); })]);
    if (path === undefined || input.signal.aborted) return {};
    const { exitCode, log } = await runSetupCommand({ command: input.setup.command, cwd: input.worktreePath, path, signal: input.signal, onLog: input.onLog });
    // A shell ends with 127 where it does not know the program.
    return { log, ...(exitCode === undefined ? {} : { exitCode }), ...(exitCode ? { failed: exitCode === 127 ? 'The command was not found.' : `Setup failed with exit code ${exitCode}.` } : {}) };
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}
