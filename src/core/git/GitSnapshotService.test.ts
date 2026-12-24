import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import type { WorktreeRecord } from '../../shared/contracts';
import { parseGitDiffEvidenceForScope } from '../../shared/diffEvidence';
import { buildDiffEvidence, inspectGitSnapshot, parseGitStatusPorcelain } from './GitSnapshotService';

const execFileAsync = promisify(execFile);

describe('parseGitStatusPorcelain', () => {
  it('extracts branch, ahead/behind, dirty, and untracked counts', () => {
    const parsed = parseGitStatusPorcelain(
      [
        '# branch.oid abc',
        '# branch.head feature',
        '# branch.upstream origin/feature',
        '# branch.ab +2 -1',
        '1 M. N... 100644 100644 100644 aaa bbb src/a.ts',
        '1 .M N... 100644 100644 100644 aaa bbb src/b.ts',
        '? notes.txt',
        ''
      ].join('\0')
    );

    expect(parsed).toMatchObject({
      headSha: 'abc',
      branch: 'feature',
      upstreamRef: 'origin/feature',
      aheadCount: 2,
      behindCount: 1,
      stagedCount: 1,
      unstagedCount: 1,
      untrackedPaths: ['notes.txt']
    });
  });
});

describe('inspectGitSnapshot', () => {
  it('captures dirty worktree status and diff evidence', async () => {
    const { dir, worktree } = await createCommittedRepoFixture();
    await fs.writeFile(path.join(dir, 'phase2-note.txt'), 'phase 2\n', 'utf8');

    const snapshot = await inspectGitSnapshot(worktree);
    const diffEvidence = await buildDiffEvidence(worktree);

    expect(snapshot.status).toBe('DIRTY');
    expect(snapshot.untrackedCount).toBe(1);
    expect(snapshot.workingDiffFileCount).toBe(1);
    expect(snapshot.diffStat).toContain('phase2-note.txt');
    expect(snapshot.dirtyFingerprint).toHaveLength(64);
    expect(diffEvidence).toContain('Git diff evidence');
    expect(diffEvidence).toContain('diff --git a/phase2-note.txt b/phase2-note.txt');
    expect(diffEvidence).toContain('new file mode');
    expect(diffEvidence).toContain('+phase 2');

    const parsedFiles = parseGitDiffEvidenceForScope(diffEvidence, 'uncommitted');
    expect(parsedFiles).toEqual([
      expect.objectContaining({
        path: 'phase2-note.txt',
        status: 'added',
        additions: 1,
        deletions: 0
      })
    ]);
  });

  it('captures empty untracked files as added files with no line changes', async () => {
    const { dir, worktree } = await createCommittedRepoFixture();
    await fs.writeFile(path.join(dir, 'empty.txt'), '', 'utf8');

    const snapshot = await inspectGitSnapshot(worktree);
    const diffEvidence = await buildDiffEvidence(worktree);

    expect(snapshot.status).toBe('DIRTY');
    expect(snapshot.untrackedCount).toBe(1);
    expect(snapshot.workingDiffFileCount).toBe(1);
    expect(snapshot.diffStat).toContain('empty.txt');
    expect(diffEvidence).toContain('diff --git a/empty.txt b/empty.txt');
    expect(diffEvidence).toContain('new file mode 100644');

    const parsedFiles = parseGitDiffEvidenceForScope(diffEvidence, 'uncommitted');
    expect(parsedFiles).toEqual([
      expect.objectContaining({
        path: 'empty.txt',
        status: 'added',
        additions: 0,
        deletions: 0
      })
    ]);
  });

  it('keeps the dirty fingerprint across a push and a fetch, and changes it on a file change', async () => {
    const { dir, worktree } = await createCommittedRepoFixture();
    const remote = await testDirectory('task-manager-git-snapshot-remote-');
    await git(remote, ['init', '--bare', '-b', 'main']);
    await git(dir, ['remote', 'add', 'origin', remote]);
    await fs.writeFile(path.join(dir, 'notes.txt'), 'kept\n', 'utf8');
    const beforePush = await inspectGitSnapshot(worktree);

    await git(dir, ['push', '-u', 'origin', 'main']);
    const afterPush = await inspectGitSnapshot(worktree);
    expect(afterPush.upstreamRef).toBe('origin/main');
    expect(afterPush.dirtyFingerprint).toBe(beforePush.dirtyFingerprint);

    const other = await testDirectory('task-manager-git-snapshot-other-');
    await git(other, ['clone', remote, '.']);
    await git(other, ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '--allow-empty', '-m', 'remote']);
    await git(other, ['push', 'origin', 'HEAD:main']);
    await git(dir, ['fetch', 'origin']);
    const afterFetch = await inspectGitSnapshot(worktree);
    expect(afterFetch.behindCount).toBe(1);
    expect(afterFetch.dirtyFingerprint).toBe(beforePush.dirtyFingerprint);

    await fs.writeFile(path.join(dir, 'notes.txt'), 'changed\n', 'utf8');
    expect((await inspectGitSnapshot(worktree)).dirtyFingerprint).not.toBe(beforePush.dirtyFingerprint);
  });

  it('captures nested untracked files instead of collapsed untracked directories', async () => {
    const { dir, worktree } = await createCommittedRepoFixture();

    await fs.mkdir(path.join(dir, 'alpha', 'one'), { recursive: true });
    await fs.mkdir(path.join(dir, 'beta', 'two'), { recursive: true });
    await fs.writeFile(path.join(dir, 'alpha', 'one', 'index.html'), '<h1>Alpha</h1>\n', 'utf8');
    await fs.writeFile(path.join(dir, 'beta', 'two', 'about.html'), '<h1>Beta</h1>\n', 'utf8');

    const snapshot = await inspectGitSnapshot(worktree);
    const diffEvidence = await buildDiffEvidence(worktree);

    expect(snapshot.status).toBe('DIRTY');
    expect(snapshot.untrackedCount).toBe(2);
    expect(snapshot.workingDiffFileCount).toBe(2);
    expect(snapshot.diffStat).toContain('alpha/one/index.html');
    expect(snapshot.diffStat).toContain('beta/two/about.html');
    expect(diffEvidence).toContain('## Unstaged diff');
    expect(diffEvidence).toContain('diff --git a/alpha/one/index.html b/alpha/one/index.html');
    expect(diffEvidence).toContain('diff --git a/beta/two/about.html b/beta/two/about.html');
    expect(diffEvidence).toContain('new file mode 100644');
    expect(diffEvidence).toContain('--- /dev/null');
    expect(diffEvidence).toContain('+++ b/alpha/one/index.html');
    expect(diffEvidence).toContain('+++ b/beta/two/about.html');
    expect(diffEvidence).toContain('+<h1>Alpha</h1>');
    expect(diffEvidence).toContain('+<h1>Beta</h1>');

    const parsedFiles = parseGitDiffEvidenceForScope(diffEvidence, 'uncommitted');
    expect(parsedFiles).toHaveLength(2);
    expect(parsedFiles.map((file) => file.path)).toEqual(['alpha/one/index.html', 'beta/two/about.html']);
    expect(parsedFiles).toEqual([
      expect.objectContaining({
        path: 'alpha/one/index.html',
        status: 'added',
        additions: 1,
        deletions: 0
      }),
      expect.objectContaining({
        path: 'beta/two/about.html',
        status: 'added',
        additions: 1,
        deletions: 0
      })
    ]);
    expect(parsedFiles.every((file) => file.blocks[0]?.source === 'unstaged')).toBe(true);
  });

  it('never reads commits as pushed while the pull request head they would be on is missing from the checkout', async () => {
    const { dir, worktree } = await createCommittedRepoFixture();
    const openedAt = (await git(dir, ['rev-parse', 'HEAD'])).trim();
    await fs.writeFile(path.join(dir, 'fix.txt'), 'fix\n', 'utf8');
    await git(dir, ['add', 'fix.txt']);
    await git(dir, ['commit', '-m', 'fix']);
    const head = { ref: 'refs/pull/7/head', knownSha: openedAt };

    // The pull request moved to a commit this checkout never fetched: the local fix is not on it.
    const moved = await inspectGitSnapshot(worktree, { pullRequestHead: { ...head, sha: 'f'.repeat(40) } });
    expect(moved).toMatchObject({ aheadCount: 1, behindCount: 1, status: 'DIVERGED' });

    // At the head it was opened at, the same fix reads as not yet pushed.
    expect(await inspectGitSnapshot(worktree, { pullRequestHead: { ...head, sha: openedAt } }))
      .toMatchObject({ aheadCount: 1, behindCount: 0, status: 'COMMITTED_UNPUSHED' });
  });

  it('does not report empty directories because Git has no file entry to diff', async () => {
    const { dir, worktree } = await createCommittedRepoFixture();
    await fs.mkdir(path.join(dir, 'empty-folder'), { recursive: true });

    const snapshot = await inspectGitSnapshot(worktree);
    const diffEvidence = await buildDiffEvidence(worktree);

    expect(snapshot.status).toBe('CLEAN');
    expect(snapshot.untrackedCount).toBe(0);
    expect(snapshot.workingDiffFileCount).toBe(0);
    expect(diffEvidence).toContain('No unstaged diff.');
    expect(parseGitDiffEvidenceForScope(diffEvidence, 'uncommitted')).toEqual([]);
  });
});

async function createCommittedRepoFixture(): Promise<{
  dir: string;
  worktree: WorktreeRecord;
}> {
  const dir = await testDirectory('task-manager-git-snapshot-');
  await git(dir, ['init', '-b', 'main']);
  await git(dir, ['config', 'user.email', 'test@example.com']);
  await git(dir, ['config', 'user.name', 'Test User']);
  await fs.writeFile(path.join(dir, 'README.md'), '# Repo\n', 'utf8');
  await git(dir, ['add', 'README.md']);
  await git(dir, ['commit', '-m', 'init']);

  return {
    dir,
    worktree: createWorktreeRecord(dir, (await git(dir, ['rev-parse', 'HEAD'])).trim())
  };
}

function createWorktreeRecord(dir: string, baseSha: string): WorktreeRecord {
  const timestamp = new Date().toISOString();
  return {
    id: 'worktree-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    repositoryId: dir,
    ownership: 'MANAGED' as const,
    worktreePath: dir,
    branchName: 'main',
    baseSha,
    status: 'PRESENT',
    createdAt: timestamp,
    updatedAt: timestamp
  };
}

async function git(cwd: string, argv: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', argv, { cwd });
  return stdout;
}
