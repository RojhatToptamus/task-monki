import { describe, expect, it } from 'vitest';
import type { TaskDetailSnapshot } from '../../shared/contracts';
import { pageTaskDetail } from './TaskDetailPaging';

/** A task with `runs` runs in one session, each with `items` agent items of `itemBytes` text and one event. */
function taskWith(runs: number, items: number, itemBytes = 100): TaskDetailSnapshot {
  const runRecords = Array.from({ length: runs }, (_, index) => ({
    id: `run-${index}`, sessionId: 'session-1', startedAt: new Date(Date.UTC(2026, 9, 26, 0, index)).toISOString(),
    beforeGitSnapshotId: `git-${index}`, afterGitSnapshotId: `git-${index + 1}`
  }));
  const agentItems = runRecords.flatMap((run) => Array.from({ length: items }, (_, index) => ({
    id: `${run.id}-item-${index}`, runId: run.id, sessionId: 'session-1', payload: { text: 'x'.repeat(itemBytes) }
  })));
  return {
    task: { id: 'task-1', title: 'Paged task', currentIterationId: 'iteration-1' },
    // A follow-up is sent during one run and starts the next; the last one is queued, not started yet.
    taskInstructions: [
      ...runRecords.slice(1).map((run, index) => ({ id: `${run.id}-instruction`, runId: run.id, sourceRunId: runRecords[index]!.id })),
      { id: 'queued-instruction', sourceRunId: runRecords.at(-1)!.id }
    ],
    runs: [...runRecords].reverse(),
    agentSessions: [{ id: 'session-1' }],
    agentItems,
    agentPlanRevisions: runRecords.map((run) => ({ id: `${run.id}-plan`, runId: run.id, sessionId: 'session-1' })),
    agentUsageSnapshots: [],
    agentSettingsObservations: [],
    agentSubagentObservations: [],
    interactionRequests: [],
    artifacts: [],
    // Newest first, as the store lists them; the newest was recorded after the last run, by a delivery commit.
    gitSnapshots: Array.from({ length: runs + 2 }, (_, index) => ({
      id: `git-${index}`, iterationId: 'iteration-1', capturedAt: new Date(Date.UTC(2026, 9, 26, 0, index)).toISOString()
    })).reverse(),
    events: [
      ...runRecords.map((run) => ({ id: `${run.id}-event`, runId: run.id })),
      ...Array.from({ length: 300 }, (_, index) => ({ id: `task-event-${index}` }))
    ],
    textExcerpts: agentItems.map((item) => ({ collection: 'agentItems', recordId: item.id })),
    iterations: [], worktrees: [], githubRepositories: [], branchPublications: [], pullRequests: [], ciRollups: [],
    reviewRollups: [], mergeSnapshots: [], agentServers: [], previewGenerations: [], attachments: []
  } as unknown as TaskDetailSnapshot;
}

const ids = (records: Array<{ id: string }>) => records.map((record) => record.id);

describe('paged task detail', () => {
  it('carries the current agent review on every page, however many turns came after it', () => {
    const task = taskWith(12, 1);
    // Run 2 reviewed the worktree as git-3 recorded it; ten turns and a walkthrough later, it is still the review.
    task.task = { ...task.task, projection: { agentReview: { status: 'STALE', runId: 'run-2', reviewedGitSnapshotId: 'git-3' } } } as never;
    task.artifacts = [{ id: 'walkthrough', runId: 'run-2', kind: 'review-walkthrough' }, { id: 'old-output', runId: 'run-1', kind: 'agent-final' }] as never;
    for (const page of [pageTaskDetail(task), pageTaskDetail(task, { beforeRunId: 'run-7' })]) {
      expect(ids(page.detail.runs)).toContain('run-2');
      expect(ids(page.detail.artifacts)).toEqual(['walkthrough']);
      expect(ids(page.detail.gitSnapshots)).toContain('git-3');
    }
  });

  it('keeps what the task\'s controls act on, however many side runs came after it: the current run, the review before the current one, the queue, review rounds and replies', () => {
    const task = taskWith(12, 1);
    // Run 1 is the turn under way; runs 2 to 11 are side questions, previews and subagents since. Runs 0
    // and 3 were reviews; 3 is the current one.
    task.task = { ...task.task, currentRunId: 'run-1', projection: { agentReview: { status: 'CURRENT', runId: 'run-3' } } } as never;
    task.runs = task.runs.map((run) => (run.id === 'run-0' || run.id === 'run-3' ? { ...run, mode: 'REVIEW' } : run)) as never;
    // A message queued during run 0, and one that answered a review, started in run 2.
    task.taskInstructions = [
      { id: 'held-message', sourceRunId: 'run-0' },
      { id: 'answered-review', runId: 'run-2', sourceRunId: 'run-1', reviewRequest: { reviewRunId: 'run-0', items: [] } }
    ] as never;
    const newer = Array.from({ length: 300 }, (_, index) => ({ id: `newer-${index}`, type: 'TASK_UPDATED' }));
    task.events = [{ id: 'replied', type: 'PR_REPLIES_POSTED' }, ...task.events.filter((event) => event.runId), ...newer] as never;

    const latest = pageTaskDetail(task);
    expect(ids(latest.detail.runs)).toEqual(expect.arrayContaining(['run-1', 'run-3', 'run-0']));
    expect(ids(latest.detail.taskInstructions).sort()).toEqual(['answered-review', 'held-message']);
    expect(ids(latest.detail.events)).toContain('replied');
    expect(latest.paging).toMatchObject({ includedRuns: 5, olderBeforeRunId: 'run-7' });
  });

  it('keeps every message no run carries, refused before its turn or still being sent, and leaves a message whose run is on an older page there', () => {
    const task = taskWith(12, 1);
    // A message names the run reserved for it before that run exists.
    task.taskInstructions = [
      { id: 'refused', status: 'FAILED', detail: 'No agent is free.', runId: 'never-started', sourceRunId: 'run-11' },
      { id: 'sending', status: 'SENDING', runId: 'not-started-yet', sourceRunId: 'run-11' },
      { id: 'old', status: 'SUBMITTED', runId: 'run-2', sourceRunId: 'run-1' }
    ] as never;
    expect(pageTaskDetail(task).detail.taskInstructions).toEqual([
      expect.objectContaining({ id: 'refused', detail: 'No agent is free.' }), expect.objectContaining({ id: 'sending' })
    ]);
    expect(ids(pageTaskDetail(task, { beforeRunId: 'run-5' }).detail.taskInstructions)).toContain('old');
  });

  it('holds whole runs, newest first, with what was recorded for them, and walks back to the first run', () => {
    const task = taskWith(12, 3);
    const latest = pageTaskDetail(task);
    expect(ids(latest.detail.runs).sort()).toEqual(['run-10', 'run-11', 'run-7', 'run-8', 'run-9']);
    expect(latest.detail.agentItems).toHaveLength(15);
    expect(new Set(latest.detail.agentItems.map((item) => item.runId))).toEqual(new Set(ids(latest.detail.runs)));
    // Each run's instruction stays with the run it started, though it was sent during the run before.
    expect(ids(latest.detail.taskInstructions).sort()).toEqual(['queued-instruction', 'run-10-instruction', 'run-11-instruction', 'run-7-instruction', 'run-8-instruction', 'run-9-instruction']);
    expect(ids(latest.detail.agentPlanRevisions)).toHaveLength(5);
    // The worktree as it is now comes with the page, though no run recorded it.
    expect(ids(latest.detail.gitSnapshots).sort()).toEqual(['git-10', 'git-11', 'git-12', 'git-13', 'git-7', 'git-8', 'git-9']);
    expect(latest.detail.textExcerpts).toHaveLength(15);
    expect(latest.paging).toMatchObject({ totalRuns: 12, includedRuns: 5, olderBeforeRunId: 'run-7', omittedAgentItems: 0, omittedTaskEvents: 100 });

    const seen = new Set(ids(latest.detail.runs));
    let cursor = latest.paging.olderBeforeRunId;
    while (cursor) {
      const page = pageTaskDetail(task, { beforeRunId: cursor });
      for (const run of page.detail.runs) {
        expect(seen.has(run.id)).toBe(false);
        seen.add(run.id);
      }
      cursor = page.paging.olderBeforeRunId;
    }
    expect(seen.size).toBe(12);
  });

  it('shrinks the window to fit the size budget, and trims only the oldest items of a single oversized run', () => {
    const task = taskWith(6, 20, 2_000);
    const fitted = pageTaskDetail(task, { maxBytes: 100_000 });
    expect(fitted.paging.bytes).toBeLessThanOrEqual(100_000);
    expect(fitted.paging.includedRuns).toBeLessThan(5);
    expect(fitted.paging.omittedAgentItems).toBe(0);
    expect(fitted.paging.olderBeforeRunId).not.toBeNull();

    const single = pageTaskDetail(task, { maxBytes: 20_000 });
    expect(single.paging).toMatchObject({ includedRuns: 1 });
    expect(single.paging.bytes).toBeLessThanOrEqual(20_000);
    expect(single.paging.omittedAgentItems).toBeGreaterThan(0);
    const kept = ids(single.detail.agentItems);
    expect(kept.at(-1)).toBe('run-5-item-19');
    expect(single.detail.textExcerpts.map((excerpt) => excerpt.recordId)).toEqual(kept);
  });

  it('refuses a cursor that names another task\'s run', () => {
    expect(() => pageTaskDetail(taskWith(3, 1), { beforeRunId: 'run-elsewhere' })).toThrow('not part of this task');
  });
});
