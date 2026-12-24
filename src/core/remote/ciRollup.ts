import type { CiChecksStatus, CiRollupRecord, GitHubCheckDetailRecord, GitHubCheckStatus, WorktreeRecord } from '../../shared/contracts';
import { INVISIBLE_CHARACTERS } from '../../shared/remoteWork';

/** At most this many checks are kept on a record, failures first; every check still counts. */
const MAX_CHECK_DETAILS = 80;

/** One check as a host's adapter read it: its outcome in Task Monki's terms, and the host's own words. */
export type CheckRow = { status: GitHubCheckStatus } & { [Key in Exclude<keyof GitHubCheckDetailRecord, 'status'>]?: string | null };

/**
 * The CI evidence of a pull request's head from its checks, on every host: each check counts, the
 * record keeps a bounded list, failures first. `statuses` stands in for a host's rollup where it
 * listed no check; otherwise each listed check's status is the rollup.
 */
export function ciRollup(input: {
  worktree: WorktreeRecord;
  pullRequestNumber?: number;
  headSha?: string;
  checks: readonly CheckRow[];
  statuses?: readonly GitHubCheckStatus[];
  raw?: unknown;
}): Omit<CiRollupRecord, 'id' | 'observedAt'> {
  const allDetails = input.checks.map(checkDetail);
  const checkDetails = allDetails.length > MAX_CHECK_DETAILS
    ? [...allDetails.filter((check) => check.status === 'failed'), ...allDetails.filter((check) => check.status !== 'failed')].slice(0, MAX_CHECK_DETAILS)
    : allDetails;
  const statuses = allDetails.length > 0 ? allDetails.map((check) => check.status) : input.statuses ?? [];
  const count = (status: GitHubCheckStatus) => statuses.filter((each) => each === status).length;
  const passingCount = count('passed');
  const failingCount = count('failed');
  const skippedCount = count('skipped');
  const canceledCount = count('canceled');
  const pendingCount = count('pending');
  const totalCount = statuses.length;
  const status: CiChecksStatus = totalCount - skippedCount === 0 ? 'NO_CHECKS'
    : failingCount > 0 ? 'FAILING'
      : canceledCount > 0 ? 'CANCELED'
        : pendingCount > 0 ? 'PENDING'
          : 'PASSING';
  return {
    taskId: input.worktree.taskId,
    iterationId: input.worktree.iterationId,
    worktreeId: input.worktree.id,
    pullRequestNumber: input.pullRequestNumber,
    headSha: input.headSha,
    status,
    requiredStatus: 'UNKNOWN',
    totalCount,
    pendingCount,
    passingCount,
    failingCount,
    skippedCount,
    canceledCount,
    checkDetails,
    raw: input.raw
  };
}

/**
 * A check as the record keeps it. Host text is stored trimmed, and an empty value is no value: the
 * store loads neither. Names are labels people read and agents are sent, so they keep only what a
 * reader sees. A link is kept as given: logs and re-runs find a check's job by it.
 */
function checkDetail(row: CheckRow): GitHubCheckDetailRecord {
  const text = (value: string | null | undefined) => value?.trim() || undefined;
  const label = (value: string | null | undefined) => value?.replace(INVISIBLE_CHARACTERS, '').trim() || undefined;
  return {
    name: label(row.name) ?? 'Unnamed check',
    status: row.status,
    state: text(row.state),
    workflow: label(row.workflow),
    link: text(row.link),
    description: row.description ?? undefined,
    event: text(row.event),
    startedAt: text(row.startedAt),
    completedAt: text(row.completedAt)
  };
}
