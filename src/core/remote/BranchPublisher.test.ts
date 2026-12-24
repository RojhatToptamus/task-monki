import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { WorktreeRecord } from '../../shared/contracts';
import { makeTaskRecord } from '../../testSupport/rendererRecords';
import { testDirectory } from '../../testSupport/testDirectory';
import { publishBranch, reconcileBranchPublication } from './BranchPublisher';

const execFileAsync = promisify(execFile);

describe('branch publication', { timeout: 15_000 }, () => {
  it('pushes a committed task branch to a local bare remote', async () => {
    const dir = await testDirectory('task-manager-publish-');
    const remote = path.join(dir, 'remote.git');
    const repo = path.join(dir, 'repo');
    await git(dir, ['init', '--bare', remote]);
    await fs.mkdir(repo);
    await git(repo, ['init']);
    await git(repo, ['config', 'user.email', 'test@example.com']);
    await git(repo, ['config', 'user.name', 'Test User']);
    await git(repo, ['remote', 'add', 'origin', remote]);
    await fs.writeFile(path.join(repo, 'README.md'), '# Repo\n', 'utf8');
    await git(repo, ['add', 'README.md']);
    await git(repo, ['commit', '-m', 'init']);
    const base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
    await git(repo, ['checkout', '-b', 'codex/task-test']);
    await fs.writeFile(path.join(repo, 'change.txt'), 'change\n', 'utf8');
    await git(repo, ['add', 'change.txt']);
    await git(repo, ['commit', '-m', 'change']);

    const result = await publishBranch({
      task: makeTaskRecord(),
      worktree: worktreeFixture(repo, base),
      remoteName: 'origin',
      expectedHeadSha: (await git(repo, ['rev-parse', 'HEAD'])).trim()
    });

    expect(result.status).toBe('PUSHED');
    await expect(git(repo, ['ls-remote', '--heads', 'origin', 'codex/task-test'])).resolves.toContain(
      'refs/heads/codex/task-test'
    );
  });

  it('normalizes non-fast-forward push rejections', async () => {
    const dir = await testDirectory('task-manager-publish-reject-');
    const remote = path.join(dir, 'remote.git');
    const repo = path.join(dir, 'repo');
    const peer = path.join(dir, 'peer');
    await git(dir, ['init', '--bare', remote]);
    await fs.mkdir(repo);
    await git(repo, ['init']);
    await git(repo, ['config', 'user.email', 'test@example.com']);
    await git(repo, ['config', 'user.name', 'Test User']);
    await git(repo, ['remote', 'add', 'origin', remote]);
    await fs.writeFile(path.join(repo, 'README.md'), '# Repo\n', 'utf8');
    await git(repo, ['add', 'README.md']);
    await git(repo, ['commit', '-m', 'init']);
    const base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
    await git(repo, ['checkout', '-b', 'codex/task-test']);
    await fs.writeFile(path.join(repo, 'first.txt'), 'first\n', 'utf8');
    await git(repo, ['add', 'first.txt']);
    await git(repo, ['commit', '-m', 'first']);
    await git(repo, ['push', '--set-upstream', 'origin', 'HEAD']);

    await git(dir, ['clone', remote, peer]);
    await git(peer, ['config', 'user.email', 'peer@example.com']);
    await git(peer, ['config', 'user.name', 'Peer User']);
    await git(peer, ['checkout', 'codex/task-test']);
    await fs.writeFile(path.join(peer, 'remote.txt'), 'remote\n', 'utf8');
    await git(peer, ['add', 'remote.txt']);
    await git(peer, ['commit', '-m', 'remote update']);
    await git(peer, ['push', 'origin', 'HEAD']);

    await fs.writeFile(path.join(repo, 'local.txt'), 'local\n', 'utf8');
    await git(repo, ['add', 'local.txt']);
    await git(repo, ['commit', '-m', 'local update']);

    const result = await publishBranch({
      task: makeTaskRecord(),
      worktree: worktreeFixture(repo, base),
      remoteName: 'origin',
      expectedHeadSha: (await git(repo, ['rev-parse', 'HEAD'])).trim()
    });

    expect(result.status).toBe('FAILED');
    expect(result.error).toBe(
      'Remote branch has newer commits'
    );
  }, 15_000);

  it('blocks an interrupted publication when the remote ref differs or cannot be inspected', async () => {
    const dir = await testDirectory('task-manager-publish-reconcile-');
    const remote = path.join(dir, 'remote.git');
    const repo = path.join(dir, 'repo');
    await git(dir, ['init', '--bare', remote]);
    await fs.mkdir(repo);
    await git(repo, ['init']);
    await git(repo, ['config', 'user.email', 'test@example.com']);
    await git(repo, ['config', 'user.name', 'Test User']);
    await git(repo, ['remote', 'add', 'origin', remote]);
    await fs.writeFile(path.join(repo, 'README.md'), '# Repo\n', 'utf8');
    await git(repo, ['add', 'README.md']);
    await git(repo, ['commit', '-m', 'init']);
    await git(repo, ['checkout', '-b', 'codex/task-test']);
    const remoteHead = (await git(repo, ['rev-parse', 'HEAD'])).trim();
    await git(repo, ['push', '--set-upstream', 'origin', 'HEAD']);

    const mismatched = await reconcileBranchPublication({
      task: makeTaskRecord(),
      worktree: worktreeFixture(repo),
      remoteName: 'origin',
      expectedHeadSha: '1111111111111111111111111111111111111111'
    });
    expect(mismatched).toMatchObject({
      status: 'AMBIGUOUS',
      headSha: '1111111111111111111111111111111111111111'
    });
    expect(mismatched.error).toContain(remoteHead.slice(0, 12));

    const unavailable = await reconcileBranchPublication({
      task: makeTaskRecord(),
      worktree: worktreeFixture(repo),
      remoteName: 'missing',
      expectedHeadSha: remoteHead
    });
    expect(unavailable.status).toBe('AMBIGUOUS');
    expect(unavailable.error).toMatch(/not clear whether the last push arrived/iu);
  });
});

function worktreeFixture(worktreePath: string, baseSha = 'base'): WorktreeRecord {
  const now = '2026-06-20T10:00:00.000Z';
  return {
    id: 'worktree-1', taskId: 'task-1', iterationId: 'iteration-1', repositoryId: 'repository-1', ownership: 'MANAGED',
    worktreePath, branchName: 'codex/task-test', baseSha, status: 'PRESENT', createdAt: now, updatedAt: now
  };
}

async function git(cwd: string, argv: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', argv, { cwd });
  return stdout;
}
