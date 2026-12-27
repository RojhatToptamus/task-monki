import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { GitSnapshotRecord, GitStatus, WorktreeRecord } from '../../shared/contracts';
import { git } from './gitCli';
import { UserFacingError } from '../../shared/userFacingError';

interface ParsedStatus {
  headSha?: string;
  branch?: string;
  upstreamRef?: string;
  aheadCount: number;
  behindCount: number;
  stagedCount: number;
  unstagedCount: number;
  untrackedPaths: string[];
  conflictedCount: number;
}

type GitComparison = Pick<WorktreeRecord, 'worktreePath' | 'branchName' | 'baseRef' | 'baseSha'>;
export type GitObservation = Omit<GitSnapshotRecord, 'id' | 'capturedAt' | 'diffArtifactId' | 'taskId' | 'iterationId' | 'worktreeId'>;

const GIT_STATUS_ARGS = [
  'status',
  '--porcelain=v2',
  '--branch',
  '--untracked-files=all',
  '-z'
] as const;

/**
 * The head of the pull request a task was opened from. It stands in for the
 * branch's upstream: Task Monki never configures one for these branches.
 */
export interface PullRequestHead {
  ref: string;
  sha: string;
  /** A head the checkout is known to hold, such as the one it was opened at, for when it lacks `sha`. */
  knownSha: string;
}

export async function inspectGitSnapshot(
  worktree: WorktreeRecord,
  options: { pullRequestHead?: PullRequestHead; leftOut?: readonly string[] } = {}
): Promise<Omit<GitSnapshotRecord, 'id' | 'capturedAt' | 'diffArtifactId'>> {
  return {
    ...await inspectWorkingCopy(worktree, options.pullRequestHead, options.leftOut),
    taskId: worktree.taskId,
    iterationId: worktree.iterationId,
    worktreeId: worktree.id
  };
}

/** Reads the folder. Files the person left out of a commit (`leftOut`) wait for nobody: the counts and the status say what else there is. */
async function inspectWorkingCopy(worktree: GitComparison, pullRequestHead?: PullRequestHead, leftOut: readonly string[] = []): Promise<GitObservation> {
  // One status answers for the head, the branch, the upstream and the untracked files alike.
  const statusOutput = await git(worktree.worktreePath, [...GIT_STATUS_ARGS]);
  const rest = withoutLeftOut(statusOutput, leftOut);
  const parsedStatus = parseGitStatusPorcelain(rest.status);
  const [
    repoRoot,
    gitCommonDir,
    upstreamSha,
    committedDiffNames,
    workingDiffNames,
    diffStat,
    dirtyFingerprint,
    commitsAheadOfBase
  ] = await Promise.all([
    git(worktree.worktreePath, ['rev-parse', '--show-toplevel']),
    git(worktree.worktreePath, ['rev-parse', '--git-common-dir']),
    parsedStatus.upstreamRef
      ? git(worktree.worktreePath, ['rev-parse', '--verify', '--quiet', '@{upstream}']).catch(() => '')
      : '',
    git(worktree.worktreePath, ['diff', '--name-only', `${worktree.baseSha}..HEAD`]).catch(() => ''),
    git(worktree.worktreePath, ['diff', '--name-only', ...rest.only]).catch(() => ''),
    buildDiffStat(worktree, parseGitStatusPorcelain(statusOutput).untrackedPaths),
    computeDirtyFingerprint(worktree.worktreePath, rest),
    git(worktree.worktreePath, ['rev-list', '--count', `${worktree.baseSha}..HEAD`])
      .then((value) => Number(value.trim()) || 0)
      .catch(() => 0)
  ]);

  const relation = pullRequestHead
    ? await relateToPullRequestHead(worktree.worktreePath, pullRequestHead)
    : undefined;
  if (relation) Object.assign(parsedStatus, relation);
  const committedDiffFileCount = countLines(committedDiffNames);
  const workingDiffFileCount = new Set([
    ...workingDiffNames.split('\n').filter(Boolean),
    ...parsedStatus.untrackedPaths
  ]).size;

  return {
    worktreePath: worktree.worktreePath,
    repoRoot: repoRoot.trim(),
    gitCommonDir: path.resolve(worktree.worktreePath, gitCommonDir.trim()),
    headSha: parsedStatus.headSha,
    branch: parsedStatus.branch,
    baseRef: worktree.baseRef,
    baseSha: worktree.baseSha,
    upstreamRef: parsedStatus.upstreamRef,
    upstreamSha: relation ? pullRequestHead!.sha : upstreamSha.trim() || undefined,
    aheadCount: parsedStatus.aheadCount,
    behindCount: parsedStatus.behindCount,
    stagedCount: parsedStatus.stagedCount,
    unstagedCount: parsedStatus.unstagedCount,
    untrackedCount: parsedStatus.untrackedPaths.length,
    conflictedCount: parsedStatus.conflictedCount,
    operationInProgress: await detectOperationInProgress(worktree.worktreePath),
    commitsAheadOfBase,
    committedDiffFileCount,
    workingDiffFileCount,
    diffStat,
    dirtyFingerprint,
    status: deriveGitStatus({
      ...parsedStatus,
      committedDiffFileCount,
      commitsAheadOfBase
    })
  };
}

export async function inspectExistingWorkSnapshot(worktree: GitComparison): Promise<GitObservation> {
  const before = await inspectGitWorkingTreeFingerprint(worktree.worktreePath);
  const snapshot = await inspectWorkingCopy(worktree);
  const after = await inspectGitWorkingTreeFingerprint(worktree.worktreePath);
  if (before !== after || snapshot.dirtyFingerprint !== before || snapshot.branch !== worktree.branchName) {
    throw new UserFacingError('The checkout changed meanwhile. Try again.');
  }
  return snapshot;
}

export async function captureExistingWorkEvidence(
  worktree: GitComparison,
  snapshot?: GitObservation
): Promise<{ snapshot: GitObservation; diffEvidence: string }> {
  snapshot ??= await inspectExistingWorkSnapshot(worktree);
  const diffEvidence = await buildDiffEvidence(worktree, true);
  if (snapshot.dirtyFingerprint !== await inspectGitWorkingTreeFingerprint(worktree.worktreePath)) {
    throw new UserFacingError('The checkout changed meanwhile. Try again.');
  }
  return { snapshot, diffEvidence };
}

export async function buildDiffEvidence(worktree: GitComparison, strict = false): Promise<string> {
  const reportError = (label: string, error: unknown): string => {
    if (strict) throw error;
    return formatGitError(label, error);
  };
  const untrackedPaths = await getUntrackedPaths(worktree.worktreePath);
  const [committed, staged, unstaged, untracked, stat] = await Promise.all([
    git(worktree.worktreePath, ['diff', `${worktree.baseSha}..HEAD`]).catch((error) =>
      reportError('Committed diff', error)
    ),
    git(worktree.worktreePath, ['diff', '--cached']).catch((error) =>
      reportError('Staged diff', error)
    ),
    git(worktree.worktreePath, ['diff']).catch((error) => reportError('Unstaged diff', error)),
    buildUntrackedDiff(worktree.worktreePath, untrackedPaths, strict),
    buildDiffStat(worktree, untrackedPaths)
  ]);
  const unstagedAndUntracked = [unstaged.trim(), untracked.trim()].filter(Boolean).join('\n');

  return [
    '# Git diff evidence',
    '',
    `Worktree: ${worktree.worktreePath}`,
    `Branch: ${worktree.branchName}`,
    `Base: ${worktree.baseSha}`,
    '',
    '## Diff stat',
    '',
    stat || 'No diff stat.',
    '',
    '## Committed diff',
    '',
    committed || 'No committed diff.',
    '',
    '## Staged diff',
    '',
    staged || 'No staged diff.',
    '',
    '## Unstaged diff',
    '',
    unstagedAndUntracked || 'No unstaged diff.',
    ''
  ].join('\n');
}

export function parseGitStatusPorcelain(output: string): ParsedStatus {
  const parsed: ParsedStatus = {
    aheadCount: 0,
    behindCount: 0,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedPaths: [],
    conflictedCount: 0
  };

  for (const record of output.split('\0').filter(Boolean)) {
    if (record.startsWith('# branch.oid ')) {
      parsed.headSha = record.slice('# branch.oid '.length).trim();
      continue;
    }
    if (record.startsWith('# branch.head ')) {
      parsed.branch = record.slice('# branch.head '.length).trim();
      continue;
    }
    if (record.startsWith('# branch.upstream ')) {
      parsed.upstreamRef = record.slice('# branch.upstream '.length).trim();
      continue;
    }
    if (record.startsWith('# branch.ab ')) {
      const match = /\+(\d+)\s+-(\d+)/.exec(record);
      parsed.aheadCount = match ? Number(match[1]) : 0;
      parsed.behindCount = match ? Number(match[2]) : 0;
      continue;
    }

    if (record.startsWith('? ')) {
      parsed.untrackedPaths.push(record.slice(2));
      continue;
    }

    if (record.startsWith('u ')) {
      parsed.conflictedCount += 1;
      continue;
    }

    if (record.startsWith('1 ') || record.startsWith('2 ')) {
      const xy = record.slice(2, 4);
      if (xy.includes('U')) {
        parsed.conflictedCount += 1;
        continue;
      }
      if (xy[0] && xy[0] !== '.') {
        parsed.stagedCount += 1;
      }
      if (xy[1] && xy[1] !== '.') {
        parsed.unstagedCount += 1;
      }
    }
  }

  return parsed;
}

async function buildDiffStat(worktree: GitComparison, untrackedPaths: string[]): Promise<string> {
  const [committed, working, untracked] = await Promise.all([
    git(worktree.worktreePath, ['diff', '--stat', `${worktree.baseSha}..HEAD`]).catch(() => ''),
    git(worktree.worktreePath, ['diff', '--stat']).catch(() => ''),
    buildUntrackedDiffStat(worktree.worktreePath, untrackedPaths)
  ]);
  return [committed.trim(), working.trim(), untracked.trim()].filter(Boolean).join('\n');
}

async function buildUntrackedDiff(worktreePath: string, paths: string[], strict = false): Promise<string> {
  const chunks: string[] = [];

  for (const relativePath of paths) {
    try {
      const diff = await gitDiffAllowingChanges(worktreePath, [
        'diff',
        '--no-index',
        '--',
        '/dev/null',
        relativePath
      ]);
      const normalizedDiff = hasDiffFileHeader(diff)
        ? diff.trimEnd()
        : syntheticAddedFileDiff(relativePath);
      chunks.push(normalizedDiff);
    } catch (error) {
      if (strict) throw error;
      chunks.push(formatGitError(`Untracked diff for ${relativePath}`, error));
    }
  }

  return chunks.join('\n');
}

function hasDiffFileHeader(diff: string): boolean {
  return /^diff --git /m.test(diff);
}

function syntheticAddedFileDiff(relativePath: string): string {
  return [
    `diff --git a/${relativePath} b/${relativePath}`,
    'new file mode 100644',
    'index 0000000..0000000',
    '--- /dev/null',
    `+++ b/${relativePath}`
  ].join('\n');
}

async function buildUntrackedDiffStat(worktreePath: string, paths: string[]): Promise<string> {
  const chunks: string[] = [];

  for (const relativePath of paths) {
    const stat = await gitDiffAllowingChanges(worktreePath, [
      'diff',
      '--no-index',
      '--stat',
      '--',
      '/dev/null',
      relativePath
    ]).catch(() => '');
    if (stat.trim()) {
      chunks.push(stat.trimEnd());
    }
  }

  return chunks.join('\n');
}

async function getUntrackedPaths(worktreePath: string): Promise<string[]> {
  const statusOutput = await git(worktreePath, [...GIT_STATUS_ARGS]).catch(() => '');
  return parseGitStatusPorcelain(statusOutput).untrackedPaths.sort();
}

async function gitDiffAllowingChanges(cwd: string, argv: string[]): Promise<string> {
  try {
    return await git(cwd, argv);
  } catch (error) {
    const gitError = error as { code?: unknown; stdout?: unknown };
    if (gitError.code === 1 && typeof gitError.stdout === 'string') {
      return gitError.stdout;
    }
    throw error;
  }
}

async function computeDirtyFingerprint(worktreePath: string, { status, only }: StatusRest): Promise<string> {
  const [unstaged, staged] = await Promise.all([
    git(worktreePath, ['diff', '--binary', ...only]).catch(() => ''),
    git(worktreePath, ['diff', '--cached', '--binary', ...only]).catch(() => '')
  ]);
  return hashDirtyFingerprint(worktreePath, status, unstaged, staged);
}

/** A status without the files the person left out of a commit, and what keeps the tracked ones of them out of a diff. */
interface StatusRest {
  status: string;
  only: string[];
}

function withoutLeftOut(statusOutput: string, leftOut: readonly string[]): StatusRest {
  if (!leftOut.length) return { status: statusOutput, only: [] };
  const out = new Set(leftOut);
  const tracked: string[] = [];
  const kept = statusEntries(statusOutput).filter(({ record, paths }) => {
    if (!paths.length || !paths.every((path) => out.has(path))) return true;
    if (!record.startsWith('? ')) tracked.push(...paths);
    return false;
  });
  return {
    status: kept.map(({ record }) => `${record}\0`).join(''),
    only: tracked.length ? ['--', '.', ...tracked.map((path) => `:(top,exclude,literal)${path}`)] : []
  };
}

/** Each entry of a status with the paths it is about: both ends of a file that moved, and none for a header or a conflict. */
function statusEntries(statusOutput: string): { record: string; paths: string[] }[] {
  const records = statusOutput.split('\0').filter(Boolean);
  const entries: { record: string; paths: string[] }[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    // `1 XY sub mH mI mW hH hI path`; one field more before the path of a moved file, and its old place after it.
    if (record.startsWith('? ')) entries.push({ record, paths: [record.slice(2)] });
    else if (record.startsWith('1 ')) entries.push({ record, paths: [record.split(' ').slice(8).join(' ')] });
    else if (record.startsWith('2 ')) {
      index += 1;
      entries.push({ record: `${record}\0${records[index]}`, paths: [record.split(' ').slice(9).join(' '), records[index]!] });
    } else entries.push({ record, paths: [] });
  }
  return entries;
}

/** The files of a worktree that no commit has as they are, new ones too, and whether Git tracks each. */
export async function uncommittedFiles(worktreePath: string): Promise<{ path: string; tracked: boolean }[]> {
  const output = await git(worktreePath, [...GIT_STATUS_ARGS]);
  return statusEntries(output).filter(({ record }) => !record.startsWith('# '))
    .flatMap(({ record, paths }) => (paths.length ? paths : [record]).map((path) => ({ path, tracked: !record.startsWith('? ') })));
}

/** Those of `paths` that stay left out: all but the ones that the last commit holds as they are. */
export async function stillLeftOut(worktreePath: string, paths: readonly string[]): Promise<string[]> {
  if (!paths.length) return [];
  const [status, head] = await Promise.all([
    git(worktreePath, [...GIT_STATUS_ARGS]),
    git(worktreePath, ['ls-tree', '-r', '--name-only', '-z', 'HEAD'])
  ]);
  const changed = new Set(statusEntries(status).flatMap((entry) => entry.paths));
  const held = new Set(head.split('\0'));
  return paths.filter((path) => changed.has(path) || !held.has(path));
}

/**
 * Captures the live Git working tree that a read-only turn must leave unchanged.
 * Unlike the workflow snapshot helper above, inspection failures are not
 * converted into an apparently stable empty fingerprint: the check must fail
 * closed when Git evidence cannot be observed.
 */
export async function inspectGitWorkingTreeFingerprint(worktreePath: string, leftOut: readonly string[] = []): Promise<string> {
  const { status, only } = withoutLeftOut(await git(worktreePath, [...GIT_STATUS_ARGS]), leftOut);
  const [unstaged, staged] = await Promise.all([
    git(worktreePath, ['diff', '--binary', ...only]),
    git(worktreePath, ['diff', '--cached', '--binary', ...only])
  ]);
  return hashDirtyFingerprint(worktreePath, status, unstaged, staged);
}

/**
 * The status without its remote-tracking headers. The upstream and the ahead/behind counts say
 * where the remote stands, not what the checkout holds, so a push or a fetch keeps the fingerprint.
 */
function checkoutStatus(statusOutput: string): string {
  return statusOutput
    .split('\0')
    .filter((record) => !record.startsWith('# branch.upstream ') && !record.startsWith('# branch.ab '))
    .join('\0');
}

async function hashDirtyFingerprint(
  worktreePath: string,
  statusOutput: string,
  unstaged: string,
  staged: string
): Promise<string> {
  const parsed = parseGitStatusPorcelain(statusOutput);
  const hash = createHash('sha256');
  hash.update(checkoutStatus(statusOutput));
  hash.update('\0unstaged\0');
  hash.update(unstaged);
  hash.update('\0staged\0');
  hash.update(staged);

  for (const relativePath of parsed.untrackedPaths.sort()) {
    const absolutePath = path.resolve(worktreePath, relativePath);
    if (!absolutePath.startsWith(path.resolve(worktreePath))) {
      continue;
    }
    try {
      const stat = await fs.stat(absolutePath);
      if (stat.isFile() && stat.size <= 1024 * 1024) {
        hash.update('\0untracked\0');
        hash.update(relativePath);
        hash.update(await fs.readFile(absolutePath));
      } else {
        hash.update(`\0untracked-meta\0${relativePath}:${stat.size}:${stat.mtimeMs}`);
      }
    } catch {
      hash.update(`\0untracked-missing\0${relativePath}`);
    }
  }

  return hash.digest('hex');
}

export async function detectOperationInProgress(worktreePath: string): Promise<string | undefined> {
  const gitDir = (await git(worktreePath, ['rev-parse', '--git-dir'])).trim();
  const markers: Array<[string, string]> = [
    ['MERGE_HEAD', 'merge'],
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
    ['BISECT_LOG', 'bisect']
  ];

  for (const [marker, label] of markers) {
    try {
      await fs.access(path.resolve(worktreePath, gitDir, marker));
      return label;
    } catch {
      // continue
    }
  }

  return undefined;
}

/**
 * Commits on each side of the pull request head. A head that is not present
 * locally has at least one commit this checkout lacks, and the checkout's own
 * commits are counted against the head it is known to hold: without the head to
 * prove it, no local commit is taken as pushed.
 */
async function relateToPullRequestHead(
  worktreePath: string,
  head: PullRequestHead
): Promise<Pick<ParsedStatus, 'upstreamRef' | 'aheadCount' | 'behindCount'>> {
  const sides = (sha: string) => git(worktreePath, ['rev-list', '--left-right', '--count', `HEAD...${sha}`])
    .then((value) => value.trim().split(/\s+/u).map(Number))
    .then((counts) => (counts.length === 2 && counts.every(Number.isSafeInteger) ? counts : undefined))
    .catch(() => undefined);
  const counts = await sides(head.sha);
  if (counts) return { upstreamRef: head.ref, aheadCount: counts[0]!, behindCount: counts[1]! };
  const known = head.knownSha !== head.sha ? await sides(head.knownSha) : undefined;
  return { upstreamRef: head.ref, aheadCount: known ? known[0]! : 1, behindCount: Math.max(known?.[1] ?? 0, 1) };
}

function deriveGitStatus(input: ParsedStatus & { committedDiffFileCount: number; commitsAheadOfBase: number }): GitStatus {
  if (input.conflictedCount > 0) {
    return 'CONFLICTED';
  }
  if (input.aheadCount > 0 && input.behindCount > 0) {
    return 'DIVERGED';
  }
  if (input.stagedCount > 0 || input.unstagedCount > 0 || input.untrackedPaths.length > 0) {
    return 'DIRTY';
  }
  if (input.aheadCount > 0 || input.commitsAheadOfBase > 0) {
    return input.upstreamRef && input.aheadCount === 0 ? 'PUSHED' : 'COMMITTED_UNPUSHED';
  }
  return 'CLEAN';
}

function countLines(value: string): number {
  return value.split('\n').filter(Boolean).length;
}

function formatGitError(label: string, error: unknown): string {
  return `## ${label} unavailable\n\n${error instanceof Error ? error.message : String(error)}`;
}
