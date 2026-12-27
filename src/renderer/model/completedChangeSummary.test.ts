import { describe, expect, it } from 'vitest';
import type { AgentItemRecord, GitSnapshotRecord, RunRecord } from '../../shared/contracts';
import type { DiffFile } from './diffEvidence';
import {
  buildCompletedChangeSummary,
  filesChangedSince,
  selectCompletedRunChangeSnapshot
} from './completedChangeSummary';

describe('completed change summary model', () => {
  it('shows the snapshot of the turn itself, though an earlier one holds the same files', () => {
    const snapshots = [gitSnapshotFixture({ id: 'first', headSha: 'known-head', dirtyFingerprint: 'files-v1' }),
      gitSnapshotFixture({ id: 'same', headSha: 'known-head', dirtyFingerprint: 'files-v1', diffArtifactId: 'another-artifact' })];
    const runs = snapshots.map((snapshot, index) => runFixture({ id: `run-${index}`, afterGitSnapshotId: snapshot.id, startedAt: `2026-07-07T10:0${index}:00Z` }));
    expect(selectCompletedRunChangeSnapshot(runs[1], snapshots)?.id).toBe('same');
  });

  it('builds compact totals and a bounded file preview from parsed diff evidence', () => {
    const summary = buildCompletedChangeSummary([
      diffFile({ path: 'src/core/app/TaskManagerService.progress.integration.test.ts', additions: 6, deletions: 6 }),
      diffFile({ path: 'src/dev/seedData.integration.test.ts', additions: 4, deletions: 4 }),
      diffFile({ path: 'src/renderer/model/overviewRunActivity.test.ts', additions: 228, deletions: 0 }),
      diffFile({ path: 'src/renderer/ui/TaskDetail.tsx', additions: 40, deletions: 2 })
    ]);

    expect(summary).toEqual({
      fileCount: 4,
      title: '4 files changed',
      additions: 278,
      deletions: 12,
      previewFiles: [
        {
          path: 'src/core/app/TaskManagerService.progress.integration.test.ts',
          additions: 6,
          deletions: 6,
          status: 'modified'
        },
        {
          path: 'src/dev/seedData.integration.test.ts',
          additions: 4,
          deletions: 4,
          status: 'modified'
        },
        {
          path: 'src/renderer/model/overviewRunActivity.test.ts',
          additions: 228,
          deletions: 0,
          status: 'modified'
        }
      ],
      hiddenFiles: [
        {
          path: 'src/renderer/ui/TaskDetail.tsx',
          additions: 40,
          deletions: 2,
          status: 'modified'
        }
      ],
      hiddenFileCount: 1
    });
  });

  it('returns no summary when the captured diff has no file entries', () => {
    expect(buildCompletedChangeSummary([])).toBeUndefined();
  });

  it('selects only the completed run after-snapshot as the authoritative source', () => {
    const run = runFixture({
      status: 'COMPLETED',
      iterationId: 'iteration-previous',
      afterGitSnapshotId: 'after-run'
    });
    const latestTaskSnapshot = gitSnapshotFixture({
      id: 'latest-task-snapshot',
      capturedAt: '2026-07-07T10:12:00.000Z',
      diffArtifactId: 'latest-diff'
    });
    const afterRunSnapshot = gitSnapshotFixture({
      id: 'after-run',
      iterationId: 'iteration-previous',
      capturedAt: '2026-07-07T10:10:00.000Z',
      diffArtifactId: 'after-run-diff'
    });

    expect(selectCompletedRunChangeSnapshot(run, [latestTaskSnapshot, afterRunSnapshot])).toBe(
      afterRunSnapshot
    );
  });

  it('ignores running runs, mismatched snapshots, and provider file-change telemetry alone', () => {
    const running = runFixture({ status: 'RUNNING', afterGitSnapshotId: 'after-run' });
    const completedWithoutAfterSnapshot = runFixture({ status: 'COMPLETED' });
    const completedWithMismatchedSnapshot = runFixture({
      status: 'COMPLETED',
      afterGitSnapshotId: 'other-task-snapshot'
    });
    const providerFileChange = itemFixture({
      type: 'FILE_CHANGE',
      status: 'COMPLETED',
      payload: {
        changes: [
          {
            path: 'src/renderer/ui/TaskDetail.tsx',
            kind: { type: 'update' },
            diff: '--- a/src/renderer/ui/TaskDetail.tsx\n+++ b/src/renderer/ui/TaskDetail.tsx\n-old\n+new\n'
          }
        ]
      }
    });

    expect(providerFileChange.type).toBe('FILE_CHANGE');
    expect(selectCompletedRunChangeSnapshot(running, [gitSnapshotFixture({ id: 'after-run' })])).toBeUndefined();
    expect(selectCompletedRunChangeSnapshot(completedWithoutAfterSnapshot, [])).toBeUndefined();
    expect(
      selectCompletedRunChangeSnapshot(completedWithMismatchedSnapshot, [
        gitSnapshotFixture({ id: 'other-task-snapshot', taskId: 'task-2' })
      ])
    ).toBeUndefined();
  });

  it('marks only a later changed worktree observation as historical', () => {
    const captured = gitSnapshotFixture({
      id: 'captured',
      headSha: 'a'.repeat(40),
      dirtyFingerprint: 'clean',
      capturedAt: '2026-07-07T10:10:00.000Z'
    });
    const sameState = gitSnapshotFixture({
      id: 'same-state',
      headSha: captured.headSha,
      dirtyFingerprint: captured.dirtyFingerprint,
      capturedAt: '2026-07-07T10:11:00.000Z'
    });
    const newerHead = gitSnapshotFixture({
      id: 'newer-head',
      headSha: 'b'.repeat(40),
      dirtyFingerprint: captured.dirtyFingerprint,
      capturedAt: '2026-07-07T10:12:00.000Z'
    });
    const olderDifferentState = gitSnapshotFixture({
      id: 'older-different',
      headSha: 'c'.repeat(40),
      dirtyFingerprint: 'dirty',
      capturedAt: '2026-07-07T10:09:00.000Z'
    });

    expect(filesChangedSince(captured, [captured, sameState, olderDifferentState])).toBe(false);
    expect(filesChangedSince(captured, [captured, sameState, newerHead])).toBe(true);
  });

  it('does not take a commit of the same files for a change, only other files', () => {
    const captured = gitSnapshotFixture({ id: 'captured', dirtyFingerprint: 'two files not committed', treeSha: 'tree-1', capturedAt: '2026-07-07T10:10:00.000Z' });
    const committed = gitSnapshotFixture({ id: 'committed', headSha: 'b'.repeat(40), dirtyFingerprint: 'clean', treeSha: 'tree-1', capturedAt: '2026-07-07T10:11:00.000Z' });
    const edited = { ...committed, id: 'edited', dirtyFingerprint: 'one file', treeSha: 'tree-2', capturedAt: '2026-07-07T10:12:00.000Z' };
    const putBack = { ...committed, id: 'put-back', capturedAt: '2026-07-07T10:13:00.000Z' };
    expect(filesChangedSince(captured, [committed, captured])).toBe(false);
    expect(filesChangedSince(captured, [edited, committed, captured])).toBe(true);
    // What counts is what the worktree holds now.
    expect(filesChangedSince(captured, [putBack, edited, committed, captured])).toBe(false);
  });

  it('does not take a file that was left out of the commit for a change, only one that is edited', () => {
    const captured = gitSnapshotFixture({ id: 'captured', treeSha: 'work-and-scratch', capturedAt: '2026-07-07T10:10:00.000Z' });
    const leftOut = { ...captured, id: 'left-out', dirtyFingerprint: 'clean', leftOut: ['scratch.txt'], treeSha: 'work', wholeTreeSha: 'work-and-scratch', capturedAt: '2026-07-07T10:11:00.000Z' };
    expect(filesChangedSince(captured, [leftOut, captured])).toBe(false);
    const edited = { ...leftOut, id: 'edited', treeSha: 'work-2', wholeTreeSha: 'work-2-and-scratch', capturedAt: '2026-07-07T10:12:00.000Z' };
    expect(filesChangedSince(captured, [edited, leftOut, captured])).toBe(true);
    // Between two readings that leave out the same, only the work counts.
    const scribbled = { ...leftOut, id: 'scribbled', wholeTreeSha: 'work-and-other-scratch', capturedAt: '2026-07-07T10:12:00.000Z' };
    expect(filesChangedSince(leftOut, [scribbled, leftOut])).toBe(false);
  });
});

function diffFile(overrides: Partial<DiffFile>): DiffFile {
  return {
    id: overrides.path ?? 'src/app.ts',
    path: overrides.path ?? 'src/app.ts',
    status: overrides.status ?? 'modified',
    additions: overrides.additions ?? 0,
    deletions: overrides.deletions ?? 0,
    blocks: overrides.blocks ?? []
  };
}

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
    promptArtifactId: 'prompt',
    outputArtifactId: 'output',
    diagnosticArtifactId: 'diagnostic',
    startedAt: '2026-07-07T10:00:00.000Z',
    eventCount: 0,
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
    repoRoot: '/tmp/repo',
    gitCommonDir: '/tmp/repo/.git',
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
    dirtyFingerprint: 'fingerprint',
    status: 'COMMITTED_UNPUSHED',
    capturedAt: '2026-07-07T10:10:00.000Z',
    ...overrides
  };
}

function itemFixture(overrides: Partial<AgentItemRecord>): AgentItemRecord {
  return {
    id: 'item-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    runId: 'run-1',
    sessionId: 'session-1',
    providerItemId: 'provider-item-1',
    type: 'AGENT_MESSAGE',
    status: 'COMPLETED',
    payload: {},
    rawMessage: {
      serverInstanceId: 'server-1',
      sequence: 1,
      direction: 'INBOUND',
      recordedAt: '2026-07-07T10:00:00.000Z',
      byteOffset: 0,
      byteLength: 1,
      sha256: 'hash'
    },
    createdAt: '2026-07-07T10:00:00.000Z',
    updatedAt: '2026-07-07T10:00:00.000Z',
    ...overrides
  };
}
