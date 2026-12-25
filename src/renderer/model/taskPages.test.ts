import { describe, expect, it } from 'vitest';
import type { TaskDetailSnapshot } from '../../shared/contracts';
import type { TaskDetailPage } from '../../shared/taskDetailPage';
import { earlierPage, mergeTaskPages, withNewestPage } from './taskPages';

function page(runIds: string[], olderBeforeRunId: string | null, title = 'Round the coupon'): TaskDetailPage {
  const records = (prefix: string) => runIds.map((runId) => ({ id: `${prefix}-${runId}`, runId }));
  const detail = {
    task: { id: 'task-1', title },
    runs: runIds.map((id) => ({ id })),
    agentSessions: [{ id: 'session-1' }],
    agentItems: records('item'), agentPlanRevisions: [], agentUsageSnapshots: [],
    agentSettingsObservations: [], agentSubagentObservations: [], interactionRequests: [], artifacts: [],
    taskInstructions: records('instruction'), gitSnapshots: [], events: records('event'), attachments: [],
    textExcerpts: runIds.map((runId) => ({ collection: 'agentItems', recordId: `item-${runId}`, fieldPath: 'payload.text' }))
  } as unknown as TaskDetailSnapshot;
  return { kind: 'FULL', detail, paging: { totalRuns: 6, includedRuns: runIds.length, olderBeforeRunId, omittedAgentItems: 0, omittedTaskEvents: 0, bytes: 1 } };
}

describe('pages of a task\'s detail', () => {
  it('joins older pages to the newest one, oldest first, each record once, with the newest task state', () => {
    const newest = page(['r4', 'r5', 'r6'], 'r4', 'Round the coupon (renamed)');
    const older = page(['r1', 'r2', 'r3', 'r4'], null);
    const merged = mergeTaskPages([newest, older]);
    expect(merged.task.title).toBe('Round the coupon (renamed)');
    expect(merged.runs.map((run) => run.id)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
    expect(merged.agentItems.map((item) => item.id)).toEqual(['item-r1', 'item-r2', 'item-r3', 'item-r4', 'item-r5', 'item-r6']);
    expect(merged.agentSessions).toHaveLength(1);
    expect(merged.textExcerpts).toHaveLength(6);
  });

  it('reads a record on several pages as the newest page has it, such as a review that finished since an earlier page', () => {
    const page = (status: string, endedAt?: string) => ({
      detail: { task: { id: 't' }, runs: [{ id: 'review-1', status, ...(endedAt ? { endedAt } : {}) }], textExcerpts: [],
        ...Object.fromEntries(['agentSessions', 'agentItems', 'agentPlanRevisions', 'agentUsageSnapshots', 'agentSettingsObservations',
          'agentSubagentObservations', 'interactionRequests', 'artifacts', 'taskInstructions', 'gitSnapshots', 'events', 'attachments'].map((key) => [key, []])) },
      paging: { totalRuns: 1, includedRuns: 1, olderBeforeRunId: null, omittedAgentItems: 0, omittedTaskEvents: 0, bytes: 1 }
    }) as unknown as TaskDetailPage;
    const merged = mergeTaskPages([page('COMPLETED', '2026-10-28T10:06:00.000Z'), page('RUNNING')]);
    expect(merged.runs).toEqual([{ id: 'review-1', status: 'COMPLETED', endedAt: '2026-10-28T10:06:00.000Z' }]);
  });

  it('drops a message no run carries once the newest page no longer lists it, though an older page read before still does', () => {
    const withRefused = (read: TaskDetailPage): TaskDetailPage => ({ ...read, detail: { ...read.detail,
      taskInstructions: [...read.detail.taskInstructions, { id: 'refused', runId: 'never-started' } as never] } });
    const older = withRefused(page(['r1', 'r2'], null));
    const listed = (pages: TaskDetailPage[]) => mergeTaskPages(pages).taskInstructions.map((instruction) => instruction.id);
    expect(listed([withRefused(page(['r3'], 'r3')), older])).toEqual(['instruction-r1', 'instruction-r2', 'instruction-r3', 'refused']);
    expect(listed([page(['r3'], 'r3'), older])).toEqual(['instruction-r1', 'instruction-r2', 'instruction-r3']);
  });

  it('keeps an older page while it holds runs the newest no longer covers, and pages back from the oldest read', () => {
    const first = page(['r2', 'r3'], 'r2');
    // A new turn pushes r2 out of the newest page: the page before still holds it.
    let pages = withNewestPage([first], page(['r3', 'r4'], 'r3'));
    expect(pages.map((held) => held.detail.runs.map((run) => run.id))).toEqual([['r3', 'r4'], ['r2', 'r3']]);
    expect(earlierPage(pages)).toBe('r2');
    pages = [...pages, page(['r1'], null)];
    expect(mergeTaskPages(pages).runs.map((run) => run.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(earlierPage(pages)).toBeUndefined();
    // Read again with nothing new, the newest page alone covers what the last newest held.
    expect(withNewestPage([page(['r3', 'r4'], 'r3')], page(['r3', 'r4'], 'r3'))).toHaveLength(1);
  });
});
