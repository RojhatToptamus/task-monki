import type { TaskDetailSnapshot } from '../../shared/contracts';
import type { TaskDetailPage } from '../../shared/taskDetailPage';

/**
 * A task's detail as read so far, newest page first: the newest page read again keeps the
 * older pages that still hold runs it no longer covers, as a new turn pushes the oldest out of it.
 */
export function withNewestPage(pages: readonly TaskDetailPage[], newest: TaskDetailPage): TaskDetailPage[] {
  const runs = new Set(newest.detail.runs.map((run) => run.id));
  return [newest, ...pages.filter((page) => page.detail.runs.some((run) => !runs.has(run.id)))];
}

/** Where the next older page starts, or undefined once the pages reach the first run. */
export function earlierPage(pages: readonly TaskDetailPage[]): string | undefined {
  return pages.at(-1)?.paging.olderBeforeRunId ?? undefined;
}

const PAGED_RECORDS = [
  'runs', 'agentSessions', 'agentItems', 'agentPlanRevisions', 'agentUsageSnapshots',
  'agentSettingsObservations', 'agentSubagentObservations', 'interactionRequests', 'artifacts', 'taskInstructions',
  'gitSnapshots', 'events', 'attachments'
] as const satisfies ReadonlyArray<keyof TaskDetailSnapshot>;

/**
 * One task detail from pages fetched newest first: the newest page's task and records, plus
 * the records of older runs from earlier pages, each once.
 */
export function mergeTaskPages(newestFirst: readonly TaskDetailPage[]): TaskDetailSnapshot {
  const [newest, ...older] = newestFirst;
  if (!newest) throw new Error('No page to show.');
  const merged: TaskDetailSnapshot = { ...newest.detail };
  // The newest page holds every message no run carries, so one an older page still lists was withdrawn.
  const recordsOf = (page: TaskDetailPage, key: (typeof PAGED_RECORDS)[number]): Array<{ id: string }> =>
    key === 'taskInstructions' && page !== newest
      ? page.detail.taskInstructions.filter((instruction) => page.detail.runs.some((run) => run.id === instruction.runId))
      : page.detail[key];
  for (const key of PAGED_RECORDS) {
    // A record on several pages, such as the current review, reads as the newest page has it, in
    // the order the pages first list it.
    const latest = new Map<string, { id: string }>();
    for (const page of newestFirst) {
      for (const record of recordsOf(page, key)) if (!latest.has(record.id)) latest.set(record.id, record);
    }
    const seen = new Set<string>();
    const records = [...older].reverse().flatMap((page) => recordsOf(page, key))
      .concat(recordsOf(newest, key))
      .filter((record) => !seen.has(record.id) && Boolean(seen.add(record.id)))
      .map((record) => latest.get(record.id)!);
    (merged as unknown as Record<string, unknown>)[key] = records;
  }
  const excerpts = new Map<string, TaskDetailSnapshot['textExcerpts'][number]>();
  for (const page of [...older].reverse().concat(newest)) {
    for (const excerpt of page.detail.textExcerpts) excerpts.set(`${excerpt.collection}:${excerpt.recordId}:${excerpt.fieldPath}`, excerpt);
  }
  merged.textExcerpts = [...excerpts.values()];
  return merged;
}

/**
 * The turns the person reads as one row each, across the pages read: as the newest page
 * says of the runs it holds, and as an older page said of the rest.
 */
export function summaryRunIds(newestFirst: readonly TaskDetailPage[]): string[] {
  const said = new Set<string>();
  const ids = new Set<string>();
  for (const page of newestFirst) {
    const summarized = new Set(page.summaryRunIds ?? []);
    for (const run of page.detail.runs) {
      if (said.has(run.id)) continue;
      said.add(run.id);
      if (summarized.has(run.id)) ids.add(run.id);
    }
  }
  return [...ids];
}
