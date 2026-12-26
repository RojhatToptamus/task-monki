import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GitSnapshotRecord } from '../../shared/contracts';
import type { CompletedChangeSummary } from '../model/completedChangeSummary';
import { CompletedChangeSummaryCard } from './CompletedChangeSummaryCard';

describe('CompletedChangeSummaryCard', () => {
  it('lists the changed files, the first ones at once and the rest on request', () => {
    const html = renderToStaticMarkup(
      <CompletedChangeSummaryCard summary={summaryFixture()} captureStatus="CAPTURED" snapshot={gitSnapshotFixture()} onViewDiff={() => {}} />
    );

    expect(words(html)).toContain('4 files changed');
    expect(html).toContain('+278');
    expect(html).toContain('−12');
    for (const file of [...summaryFixture().previewFiles, ...summaryFixture().hiddenFiles]) expect(words(html)).toContain(file.path);
    expect(html).toContain('Show 1 more file');
    expect(html).toContain('title="modified"');
    expect(html).toContain('View diff');
  });

  it('omits the disclosure and the sum when one file is all there is', () => {
    const html = renderToStaticMarkup(
      <CompletedChangeSummaryCard
        summary={{ ...summaryFixture(), fileCount: 1, additions: 2, deletions: 1, hiddenFiles: [], hiddenFileCount: 0,
          previewFiles: [{ path: 'src/app.ts', additions: 2, deletions: 1, status: 'modified' }] }}
        captureStatus="CAPTURED"
        onViewDiff={() => {}}
      />
    );

    expect(words(html)).toContain('1 file changed');
    expect(html).not.toContain('<details');
    expect(html.split('+2')).toHaveLength(2);
  });

  it('says what a capture holds, or why it holds nothing', () => {
    const states = [
      ['CAPTURE_PENDING', 'Reading the changes…'],
      ['DIFF_UNAVAILABLE', 'The changes could not be read.'],
      ['READ_FAILED', 'The changes could not be read.'],
      ['UNINTERPRETABLE', 'The changes could not be read.'],
      ['NO_CHANGES', 'No file changes'],
      ['TURN_UNCHANGED', 'No file changes this turn']
    ] as const;
    for (const [captureStatus, expected] of states) {
      expect(renderToStaticMarkup(<CompletedChangeSummaryCard captureStatus={captureStatus} />)).toContain(expected);
    }
  });

  it('keeps partial paths, and says that they are incomplete or older than the worktree', () => {
    const html = renderToStaticMarkup(
      <CompletedChangeSummaryCard summary={summaryFixture()} captureStatus="CAPTURED" snapshot={gitSnapshotFixture()} incomplete historical onViewDiff={() => {}} />
    );

    expect(html).toContain('Changed again after this turn, Incomplete');
    expect(words(html)).toContain('src/renderer/ui/TaskDetail.tsx');
  });
});

/** What a person reads of it. */
const words = (html: string) => html.replace(/<[^>]*>/gu, '');

function summaryFixture(): CompletedChangeSummary {
  return {
    fileCount: 4,
    title: 'Changes in 4 files',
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
  };
}

function gitSnapshotFixture(
  overrides: Partial<GitSnapshotRecord> = {}
): GitSnapshotRecord {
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
    committedDiffFileCount: 4,
    workingDiffFileCount: 0,
    diffStat: '4 files changed',
    dirtyFingerprint: 'clean',
    status: 'COMMITTED_UNPUSHED',
    capturedAt: '2026-07-07T10:10:00.000Z',
    ...overrides
  };
}
