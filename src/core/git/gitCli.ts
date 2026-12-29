import { realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileOwnedPortable } from '../process/ownedProcess';
import { execFilePortable } from '../process/portableChildProcess';
import { GitHostTokenRefusedError, hostRefusedCredential, refusedLoanAuthentication } from '../githost/GitHostLender';
import { UserFacingError } from '../../shared/userFacingError';
import { redactCredentialText } from '../agent/AgentCredentialRedaction';
import { gitCommandCredentials } from './gitHostCredentials';

let configuredGitExecutable: string | undefined;

export interface GitResult {
  stdout: string;
  stderr: string;
}

export interface GitExecutionOptions {
  timeout?: number;
  env?: NodeJS.ProcessEnv;
  stdin?: string | Buffer;
  /** Hears the error output of a command that reaches a remote as it comes. */
  onStderr?(text: string): void;
}

export function configureGitExecutablePath(executable: string | undefined): void {
  configuredGitExecutable = executable?.trim() || undefined;
}

export function getGitExecutablePath(): string {
  return configuredGitExecutable ?? 'git';
}

/** Git without the person's or the system's settings. Git for Windows cannot open Node's own name of the null device as a file. */
export const NO_GIT_SETTINGS_ENV: NodeJS.ProcessEnv = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : os.devNull
};

/** No repository hook runs: hooks can live in the checked-out tree (a relative `core.hooksPath`). */
export const GIT_HOOKS_OFF_ENV: NodeJS.ProcessEnv = {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.hooksPath',
  GIT_CONFIG_VALUE_0: os.devNull
};

/**
 * Git with no one at it: no repository hook runs, nor the file-system monitor a repository can name,
 * which Git runs as one.
 */
export const UNATTENDED_GIT_ENV: NodeJS.ProcessEnv = {
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'core.hooksPath',
  GIT_CONFIG_VALUE_0: os.devNull,
  GIT_CONFIG_KEY_1: 'core.fsmonitor',
  GIT_CONFIG_VALUE_1: 'false'
};

/**
 * Checking out or moving to code Task Monki did not write must not run it: no
 * repository hook runs, and LFS files stay pointers, since a checked-out
 * `.lfsconfig` could point LFS downloads anywhere.
 */
export const UNTRUSTED_CHECKOUT_GIT_ENV: NodeJS.ProcessEnv = {
  ...GIT_HOOKS_OFF_ENV,
  GIT_LFS_SKIP_SMUDGE: '1'
};

/** A full Git object id, SHA-1 or SHA-256. */
export function isGitObjectId(value: string | undefined): value is string {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value);
}

export async function git(
  cwd: string,
  argv: string[],
  timeoutOrOptions: number | GitExecutionOptions = 15_000
): Promise<string> {
  const { stdout } = await executeGit(cwd, argv, normalizeOptions(timeoutOrOptions));
  return stdout;
}

/** For each repository, by its common Git folder, when the last work on its list of worktrees ends. */
const worktreeLines = new Map<string, Promise<void>>();

/**
 * Does work that reads or changes a repository's list of worktrees once no other such work runs there. Git writes
 * the files of a new worktree one after the other, and a command that reads the list meanwhile fails on them.
 * `git worktree` and `git branch -D` wait here by themselves, so `work` runs neither. How the work before ended
 * does not matter, and the time limit of a command begins with the command.
 */
export async function inWorktreeLine<T>(repositoryPath: string, work: () => Promise<T>): Promise<T> {
  const repository = await gitCommonDirOf(repositoryPath) ?? path.resolve(repositoryPath);
  const result = (worktreeLines.get(repository) ?? Promise.resolve()).then(work);
  const ended = result.then(() => undefined, () => undefined);
  worktreeLines.set(repository, ended);
  void ended.then(() => {
    if (worktreeLines.get(repository) === ended) worktreeLines.delete(repository);
  });
  return result;
}

/** A checkout's Git common directory, resolved, or undefined when Git cannot say. */
export async function gitCommonDirOf(checkoutPath: string): Promise<string | undefined> {
  try {
    return await realpath(path.resolve(checkoutPath, (await git(checkoutPath, ['rev-parse', '--git-common-dir'])).trim()));
  } catch {
    return undefined;
  }
}

/** The failures of Git itself. Its words stand in the error, and whoever tells a person knows by this whose they are. */
const failedInGit = new WeakSet<object>();

/** What a person reads where Git failed, and its own words behind that. Nothing for a failure of anything else. */
export function gitFailure(error: unknown): { words: string; output: string } | undefined {
  if (!(error instanceof Error)) return undefined;
  if (!failedInGit.has(error)) return gitFailure(error.cause);
  const output = redactCredentialText(error.message).trim().slice(0, 4_000);
  return {
    words: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'Git is not installed, or cannot be found'
      : /xcode license/iu.test(output) ? 'Git waits until you accept the Xcode license' : 'Git failed',
    output
  };
}

function executeGit(cwd: string, argv: string[], options: Parameters<typeof runGit>[2]): Promise<GitResult> {
  const command = gitSubcommand(argv);
  const usesWorktrees = command === 'worktree' || (command === 'branch' && argv.includes('-D'));
  const result = usesWorktrees ? inWorktreeLine(cwd, () => runGit(cwd, argv, options)) : runGit(cwd, argv, options);
  return result.catch((error: unknown) => {
    // What the app says itself of a failure stands as it is.
    if (error instanceof Error && !(error instanceof UserFacingError)) failedInGit.add(error);
    throw error;
  });
}

async function runGit(
  cwd: string,
  argv: string[],
  options: Required<Pick<GitExecutionOptions, 'timeout'>> &
    Omit<GitExecutionOptions, 'timeout'>
): Promise<GitResult> {
  const execute = requiresCrashOwnership(argv)
    ? execFileOwnedPortable
    : execFilePortable;
  // Git host credentials come only from a loan, on every host: no helper but its own is asked, and a
  // fetch, push or listing gets the loan's token on a pipe, never in its environment.
  const credentials = gitCommandCredentials({
    configCount: options.env?.GIT_CONFIG_COUNT ?? process.env.GIT_CONFIG_COUNT,
    loaned: LOANED_GIT_COMMANDS.has(gitSubcommand(argv) ?? ''),
    writes: WORK_WRITING_COMMANDS.has(gitSubcommand(argv) ?? '')
  });
  // A worktree's files can lie deeper than Windows' 260 characters.
  if (process.platform === 'win32') argv = ['-c', 'core.longpaths=true', ...argv];
  options = { ...options, env: { ...options.env, ...credentials.env } };
  const executable = getGitExecutablePath();
  const execOptions = {
    cwd,
    timeout: options.timeout,
    maxBuffer: 20 * 1024 * 1024,
    onStderr: options.onStderr,
    // Observation must not refresh the user's index. Required mutation locks
    // remain enabled for explicit Git writes.
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...options.env }
  };
  if (credentials.descriptor3 !== undefined) {
    // Every command that reaches a remote is owned (`requiresCrashOwnership`), whose launcher writes the pipe.
    // Git's refusal of the loan's token, for the loan's own address, is the host's 401.
    return execFileOwnedPortable(executable, argv, { ...execOptions, descriptor3: credentials.descriptor3 }, options.stdin).catch((error: unknown) => {
      const stderr = error instanceof Error ? String((error as { stderr?: unknown }).stderr ?? '') : '';
      if (!(error instanceof Error) || !refusedLoanAuthentication(stderr, credentials.urls ?? [])) throw error;
      // The loan's lender hears it when the loan ends (`hostRefusedCredential`).
      hostRefusedCredential();
      throw new GitHostTokenRefusedError(error);
    });
  }
  return execute(executable, argv, execOptions, options.stdin);
}

export async function gitResult(
  cwd: string,
  argv: string[],
  timeoutOrOptions: number | GitExecutionOptions = 15_000
): Promise<GitResult> {
  return executeGit(cwd, argv, normalizeOptions(timeoutOrOptions));
}

export async function gitSucceeds(cwd: string, argv: string[], timeout = 15_000): Promise<boolean> {
  try {
    await git(cwd, argv, { timeout });
    return true;
  } catch {
    return false;
  }
}

/**
 * The commands a loan's token reaches (`gitCommandCredentials`). A clone or pull would also check out
 * or merge, running filters and drivers a configuration names; Task Monki runs neither in a loan.
 */
const LOANED_GIT_COMMANDS = new Set(['fetch', 'ls-remote', 'push']);

/** The commands that write a commit or a reference which nothing else has. What a fetch brings can come again. */
const WORK_WRITING_COMMANDS = new Set(['add', 'commit', 'commit-tree', 'merge', 'update-ref', 'worktree', 'write-tree']);

const MUTATING_GIT_COMMANDS = new Set([
  'add',
  'am',
  'apply',
  'branch',
  'checkout',
  'cherry-pick',
  'clean',
  'clone',
  'commit',
  'commit-tree',
  'config',
  'fetch',
  'init',
  'merge',
  'mv',
  'pull',
  'push',
  'rebase',
  'remote',
  'read-tree',
  'reset',
  'restore',
  'revert',
  'rm',
  'stash',
  'switch',
  'symbolic-ref',
  'tag',
  'update-ref',
  'write-tree'
]);

/** The forms of a command above that only read: nothing is left half written if one is cut off. */
function onlyReads([command, ...rest]: string[]): boolean {
  switch (command) {
    case 'branch': return rest[0] === '--show-current';
    case 'remote': return rest.length === 0 || rest[0] === '-v' || rest[0] === 'get-url';
    // Given a second name, it points the first one there.
    case 'symbolic-ref': return rest.filter((argument) => !argument.startsWith('-')).length === 1 && !rest.includes('--delete') && !rest.includes('-d');
    default: return false;
  }
}

function normalizeOptions(
  value: number | GitExecutionOptions
): Required<Pick<GitExecutionOptions, 'timeout'>> & Omit<GitExecutionOptions, 'timeout'> {
  return typeof value === 'number'
    ? { timeout: value }
    : { ...value, timeout: value.timeout ?? 15_000 };
}

function requiresCrashOwnership(argv: string[]): boolean {
  const command = argv[0];
  if (!command || onlyReads(argv)) return false;
  if (MUTATING_GIT_COMMANDS.has(command) || command === 'ls-remote') {
    return true;
  }
  if (command !== 'worktree') return false;
  return argv[1] !== 'list';
}

/** The Git subcommand of an argument list, past Git's own options (`-c name=value` and flags). */
function gitSubcommand(argv: readonly string[]): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === '-c' || argument === '-C') index += 1;
    else if (!argument.startsWith('-')) return argument;
  }
  return undefined;
}
