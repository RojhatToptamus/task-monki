import type { LocalWorktreeSetup, Repository, Task, WorktreeSetup } from './contracts';

export interface SaveWorktreeSetupRequest extends LocalWorktreeSetup {
  repositoryId: string;
}

export const WORKTREE_SETUP_LIMITS = { files: 20, fileBytes: 10 * 1024 * 1024, commandLength: 1_000 } as const;

/** The reason of a setup that the person stopped, which is no failure to them. */
export const SETUP_STOPPED = 'You stopped the setup.';

/** Why `value` cannot be saved, in the words that the person reads. */
export function worktreeSetupProblem({ files, command }: LocalWorktreeSetup): string | undefined {
  if (!Array.isArray(files) || typeof command !== 'string') return 'A setup is files and a command.';
  if (files.length > WORKTREE_SETUP_LIMITS.files) return `A setup copies at most ${WORKTREE_SETUP_LIMITS.files} files.`;
  for (const file of files) {
    const parts = typeof file === 'string' ? file.split('/') : [];
    if (!parts.length || /[\0\r\n\\:]/u.test(file) || parts.some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
      return `${typeof file === 'string' && file ? file : 'A file'} is not a file in the repository.`;
    }
  }
  if (new Set(files).size < files.length) return 'A file stands there twice.';
  if (/[\0\r\n]/u.test(command)) return 'The command must be one line.';
  if (command.length > WORKTREE_SETUP_LIMITS.commandLength) return 'The command is too long.';
  return undefined;
}

export const setsUpWorktrees = (repository: Pick<Repository, 'worktreeSetup'> | undefined) =>
  Boolean(repository?.worktreeSetup && (repository.worktreeSetup.files.length || repository.worktreeSetup.command));

/**
 * Whether a message waits for the person's word on the setup: it failed, or the folder holds the code of a pull
 * request, which a command such as an install would run, and nobody started it yet.
 */
export function setupNeedsPerson(setup: WorktreeSetup | undefined, task: Pick<Task, 'remoteSource'>): boolean {
  return setup?.status === 'FAILED' || (setup?.status === 'WAITING' && !setup.allowed && task.remoteSource?.kind === 'PULL_REQUEST');
}
