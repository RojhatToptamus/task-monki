import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtifactDescriptor, GitSnapshotRecord, RunRecord } from '../../shared/contracts';
import { CompletedChangeSummaryPanel } from './CompletedChangeSummaryCard';
import { renderWithHost, testHost } from '../../testSupport/hostTestKit';

const api = {
  readArtifact: vi.fn()
};

const render = renderWithHost(testHost(api));

describe('CompletedChangeSummaryPanel', () => {
  beforeEach(() => {
    api.readArtifact.mockReset();
  });

  it('shows loading before rendering the exact captured diff', async () => {
    const pending = deferred<string>();
    api.readArtifact.mockReturnValueOnce(pending.promise);
    render(
      <CompletedChangeSummaryPanel
        run={runFixture()}
        gitSnapshots={[gitSnapshotFixture()]}
        artifacts={[artifactFixture()]}
        onViewDiff={() => undefined}
      />
    );

    expect(screen.getByText('Loading')).toBeDefined();
    expect(screen.queryByText('No file changes')).toBeNull();

    await act(async () => {
      pending.resolve(diffEvidence());
      await pending.promise;
    });

    expect(screen.getByText('1 file changed')).toBeDefined();
    expect(screen.getByText('app.ts')).toBeDefined();
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('opens the response capture even when newer worktree evidence exists', async () => {
    api.readArtifact.mockResolvedValue(diffEvidence());
    const onViewDiff = vi.fn();
    render(<CompletedChangeSummaryPanel run={runFixture()} artifacts={[artifactFixture()]}
      gitSnapshots={[gitSnapshotFixture(), gitSnapshotFixture({ id: 'newer', capturedAt: '2026-07-07T11:00:00Z', dirtyFingerprint: 'changed' })]}
      onViewDiff={onViewDiff} />);
    fireEvent.click(await screen.findByText('1 file changed'));
    expect(screen.getByText('Changed again after this turn')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View diff' }));
    expect(onViewDiff).toHaveBeenCalledWith('git-1');
  });

  it('does not say that the files changed since once the same files are committed', async () => {
    api.readArtifact.mockResolvedValue(diffEvidence());
    const written = gitSnapshotFixture({ dirtyFingerprint: 'one file not committed', treeSha: 'tree-1' });
    const committed = gitSnapshotFixture({ id: 'committed', capturedAt: '2026-07-07T11:00:00Z', headSha: 'c'.repeat(40), dirtyFingerprint: 'clean', treeSha: 'tree-1' });
    render(<CompletedChangeSummaryPanel run={runFixture()} artifacts={[artifactFixture()]} gitSnapshots={[committed, written]} />);
    expect(await screen.findByText('1 file changed')).toBeDefined();
    expect(screen.queryByText('Changed again after this turn')).toBeNull();
  });

  it('counts only what is part of the change, and names what was left out of the commits', async () => {
    api.readArtifact.mockResolvedValue(diffEvidence().replace('## Committed diff', '## Untouched').replace('## Unstaged diff', '## Other').replace('## Untouched', '## Unstaged diff'));
    const panel = (leftOut: string[]) => <CompletedChangeSummaryPanel run={runFixture()} artifacts={[artifactFixture()]} gitSnapshots={[gitSnapshotFixture()]} leftOut={leftOut} />;
    const { rerender } = render(panel(['other.txt']));
    expect(await screen.findByText('1 file changed')).toBeDefined();
    expect(screen.queryByText(/left out of the commits/u)).toBeNull();
    rerender(panel(['src/app.ts']));
    expect(screen.getByText('src/app.ts is left out of the commits')).toBeDefined();
    expect(screen.getByText('No file changes')).toBeDefined();
  });

  it('says a run that left the worktree as it found it changed no files, without listing the branch it started on', async () => {
    api.readArtifact.mockResolvedValue(diffEvidence());
    const before = gitSnapshotFixture({ id: 'before', capturedAt: '2026-07-07T10:00:00.000Z', diffArtifactId: undefined });
    const panel = (snapshots: GitSnapshotRecord[]) => <CompletedChangeSummaryPanel run={runFixture({ beforeGitSnapshotId: 'before' })}
      artifacts={[artifactFixture()]} gitSnapshots={snapshots} onViewDiff={() => undefined} />;
    const { rerender } = render(panel([before, gitSnapshotFixture()]));
    await act(async () => undefined);
    // Said of the turn: the worktree may hold earlier changes, which the task's Tree line counts.
    expect(screen.getByText('No file changes this turn')).toBeDefined();
    expect(screen.queryByText('1 file changed')).toBeNull();
    expect(screen.queryByRole('button', { name: 'View diff' })).toBeNull();

    // A run that committed keeps its list, though it left no uncommitted changes either.
    rerender(panel([{ ...before, headSha: 'c'.repeat(40) }, gitSnapshotFixture()]));
    expect(await screen.findByText('1 file changed')).toBeDefined();
    expect(screen.queryByText('No file changes this turn')).toBeNull();
  });

  it('does not convert an artifact read failure into an empty capture', async () => {
    api.readArtifact.mockRejectedValueOnce(new Error('artifact unavailable'));
    render(
      <CompletedChangeSummaryPanel
        run={runFixture()}
        gitSnapshots={[gitSnapshotFixture()]}
        artifacts={[artifactFixture()]}
        onViewDiff={() => undefined}
      />
    );

    expect(
      await screen.findByText('The changes could not be read.')
    ).toBeDefined();
    expect(screen.queryByText('No file changes')).toBeNull();
  });

  it('says nothing of a completed run whose post-run Git capture is missing, and reads nothing', () => {
    const { container } = render(
      <CompletedChangeSummaryPanel run={runFixture({ afterGitSnapshotId: undefined })} gitSnapshots={[]} artifacts={[]} onViewDiff={() => undefined} />
    );

    expect(container.textContent).toBe('');
    expect(api.readArtifact).not.toHaveBeenCalled();
  });

  it('distinguishes an active post-run capture from missing evidence', () => {
    render(
      <CompletedChangeSummaryPanel
        run={runFixture({ afterGitSnapshotId: undefined })}
        capturePending
        gitSnapshots={[]}
        artifacts={[]}
        onViewDiff={() => undefined}
      />
    );

    expect(screen.getByText('Reading the changes…')).toBeDefined();
  });
});

function runFixture(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run-1',
    runtimeId: 'codex',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    sessionId: 'session-1',
    mode: 'IMPLEMENTATION',
    origin: 'TASK_MONKI',
    status: 'COMPLETED',
    recoveryState: 'NONE',
    requestedSettings: {
      model: 'gpt-5-codex',
      reasoningEffort: 'high',
      sandbox: 'WORKSPACE_WRITE',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      networkAccess: false
    },
    promptArtifactId: 'prompt-1',
    outputArtifactId: 'output-1',
    diagnosticArtifactId: 'diagnostic-1',
    afterGitSnapshotId: 'git-1',
    startedAt: '2026-07-07T10:00:00.000Z',
    endedAt: '2026-07-07T10:10:00.000Z',
    eventCount: 1,
    ...overrides,
    attachmentSelection: overrides.attachmentSelection ?? []
  };
}

function gitSnapshotFixture(overrides: Partial<GitSnapshotRecord> = {}): GitSnapshotRecord {
  return {
    id: 'git-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    worktreePath: '/tmp/worktree',
    repoRoot: '/tmp/repository',
    gitCommonDir: '/tmp/repository/.git',
    headSha: 'a'.repeat(40),
    branch: 'codex/task-1',
    baseRef: 'main',
    baseSha: 'b'.repeat(40),
    aheadCount: 0,
    behindCount: 0,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    conflictedCount: 0,
    commitsAheadOfBase: 1,
    committedDiffFileCount: 1,
    workingDiffFileCount: 0,
    diffStat: '1 file changed',
    dirtyFingerprint: 'clean',
    status: 'COMMITTED_UNPUSHED',
    capturedAt: '2026-07-07T10:10:00.000Z',
    diffArtifactId: 'diff-1',
    ...overrides
  };
}

function artifactFixture(): ArtifactDescriptor {
  return {
    id: 'diff-1',
    taskId: 'task-1',
    runId: 'run-1',
    kind: 'diff',
    byteCount: 256,
    createdAt: '2026-07-07T10:10:00.000Z',
    updatedAt: '2026-07-07T10:10:00.000Z'
  };
}

function diffEvidence(): string {
  return [
    '# Git diff evidence',
    '',
    '## Committed diff',
    '',
    'diff --git a/src/app.ts b/src/app.ts',
    'index 1111111..2222222 100644',
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    '',
    '## Staged diff',
    '',
    'No staged diff.',
    '',
    '## Unstaged diff',
    '',
    'No unstaged diff.',
    ''
  ].join('\n');
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
