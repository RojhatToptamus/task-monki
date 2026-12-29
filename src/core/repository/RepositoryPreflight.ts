import type { RepositoryPreflight, WorktreeBaseOption } from '../../shared/contracts';
import fs from 'node:fs/promises';
import { git } from '../git/gitCli';
import { UserFacingError } from '../../shared/userFacingError';

export async function validateRepositoryPath(repositoryPath: string): Promise<RepositoryPreflight> {
  const checkedAt = new Date().toISOString();

  try {
    const stat = await fs.stat(repositoryPath);
    if (!stat.isDirectory()) {
      return {
        path: repositoryPath,
        status: 'INVALID',
        remotes: [],
        error: 'The folder was moved or deleted.',
        checkedAt
      };
    }
    const [root, headSha, branch, remoteOutput] = await Promise.all([
      git(repositoryPath, ['rev-parse', '--show-toplevel']),
      git(repositoryPath, ['rev-parse', 'HEAD']),
      git(repositoryPath, ['branch', '--show-current']),
      git(repositoryPath, ['remote', '-v'])
    ]);

    return {
      path: repositoryPath,
      status: 'VALID',
      root: root.trim(),
      headSha: headSha.trim(),
      branch: branch.trim() || undefined,
      remotes: parseRemotes(remoteOutput),
      checkedAt
    };
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    return {
      path: repositoryPath,
      status: missing ? 'MISSING' : 'INVALID',
      remotes: [],
      error: error instanceof Error ? error.message : 'The folder could not be read.',
      checkedAt
    };
  }
}

/** Refuses a folder Git could not read as a repository, with Git's words behind the refusal. */
export function requireValidRepository(preflight: RepositoryPreflight): void {
  if (preflight.status === 'VALID') return;
  if (preflight.status === 'MISSING') throw new UserFacingError('The folder was moved or deleted.');
  throw new UserFacingError('Git could not read this folder as a repository.', { detail: preflight.error });
}

/** The branches that Task Monki makes for its tasks (`WorktreeService.buildSpecFromBase`). */
const TASK_BRANCHES = 'refs/heads/task-monki/';

/**
 * What new work can start from, in the order that a person looks for it: what is checked out, the repository's default
 * branch, the others by their newest commit, and last the branches of tasks.
 */
export async function inspectRepositoryWorktreePreparation(
  repositoryPath: string
): Promise<WorktreeBaseOption[]> {
  const preflight = await validateRepositoryPath(repositoryPath);
  requireValidRepository(preflight);
  const root = preflight.root ?? repositoryPath;
  const [headOutput, currentRef, defaultRef, branchOutput] = await Promise.all([
    git(root, ['rev-parse', '--verify', 'HEAD^{commit}']),
    readCurrentBranchRef(root),
    readDefaultBranchRef(root),
    git(root, [
      'for-each-ref',
      '--sort=refname',
      '--sort=-committerdate',
      '--format=%(refname)%00%(refname:short)%00%(objectname)%00%(objecttype)',
      'refs/heads'
    ])
  ]);
  const headSha = requireFullObjectId(headOutput.trim());
  const branchOptions = parseLocalBranchOptions(branchOutput, currentRef);
  const place = ({ refName, current, ofTask }: WorktreeBaseOption) => (current ? 0 : refName === defaultRef ? 1 : ofTask ? 3 : 2);
  branchOptions.sort((left, right) => place(left) - place(right));
  const bases = currentRef
    ? branchOptions
    : [
        {
          displayName: 'Detached HEAD',
          sha: headSha,
          current: true
        },
        ...branchOptions
      ];
  if (bases.length === 0) {
    throw new UserFacingError('This repository has no commits yet. Make one first.');
  }

  return bases;
}

function parseRemotes(output: string): RepositoryPreflight['remotes'] {
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const match = /^(?<name>\S+)\s+(?<url>\S+)\s+\((?<direction>fetch|push)\)$/.exec(line);
      if (!match?.groups) {
        return [];
      }
      return [
        {
          name: match.groups.name,
          url: match.groups.url,
          direction: match.groups.direction as 'fetch' | 'push'
        }
      ];
    });
}

async function readCurrentBranchRef(repositoryPath: string): Promise<string | undefined> {
  try {
    const refName = (
      await git(repositoryPath, ['symbolic-ref', '--quiet', 'HEAD'])
    ).trim();
    return refName || undefined;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) {
      return undefined;
    }
    throw error;
  }
}

/**
 * The branch that a project's finished work is on, whichever is checked out: the one that its clone began with, or else
 * the one that is named as such, or else the one checked out.
 */
export async function defaultBranchOf(repositoryPath: string): Promise<string> {
  const known = await readDefaultBranchRef(repositoryPath);
  if (known) return known.slice('refs/heads/'.length);
  const heads = (await git(repositoryPath, ['for-each-ref', '--format=%(refname)', 'refs/heads/main', 'refs/heads/master'])).split('\n').filter(Boolean);
  const branch = heads[0] ?? await readCurrentBranchRef(repositoryPath);
  if (!branch) throw new UserFacingError('This project has no branch to start from.');
  return branch.slice('refs/heads/'.length);
}

/** The local branch of the one that a clone began with, where Git knows it. */
async function readDefaultBranchRef(repositoryPath: string): Promise<string | undefined> {
  const heads = (await git(repositoryPath, ['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/remotes/*/HEAD'])).split('\n').filter(Boolean)
    .map((line) => line.split('\0') as [head: string, points: string]);
  const [head, points] = heads.find(([name]) => name === 'refs/remotes/origin/HEAD') ?? heads[0] ?? [];
  const remote = head?.slice(0, -'HEAD'.length);
  return remote && points?.startsWith(remote) ? `refs/heads/${points.slice(remote.length)}` : undefined;
}

function parseLocalBranchOptions(
  output: string,
  currentRef: string | undefined
): WorktreeBaseOption[] {
  return output
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .flatMap((line) => {
      const [refName, displayName, rawSha, objectType] = line.split('\0');
      if (
        !refName?.startsWith('refs/heads/') ||
        !displayName ||
        !rawSha ||
        objectType !== 'commit'
      ) {
        return [];
      }
      return [
        {
          refName,
          displayName,
          sha: requireFullObjectId(rawSha),
          current: refName === currentRef,
          ...(refName.startsWith(TASK_BRANCHES) ? { ofTask: true as const } : {})
        }
      ];
    });
}

function requireFullObjectId(value: string): string {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)) {
    throw new Error('Git returned an invalid commit object ID.');
  }
  return value;
}
