/** What a new pull request goes out with, as the dialog shows it. */
export interface PullRequestDraft {
  title: string;
  /** Absent where the host writes the description itself. */
  description?: string;
  /** Asked for only where the task works in the person's own checkout. */
  baseBranch: string;
}

/** What the person changed in it, by host and task, for as long as the page lives. The rest is proposed anew each time. */
const changed = new WeakMap<object, Map<string, Partial<PullRequestDraft>>>();

export function keptPullRequestDraft(host: object, taskId: string): Partial<PullRequestDraft> {
  return changed.get(host)?.get(taskId) ?? {};
}

export function keepPullRequestDraft(host: object, taskId: string, change: Partial<PullRequestDraft>): void {
  const tasks = changed.get(host) ?? new Map<string, Partial<PullRequestDraft>>();
  changed.set(host, tasks);
  tasks.set(taskId, { ...tasks.get(taskId), ...change });
}

/** It went out, so the next one of the task begins anew. */
export function forgetPullRequestDraft(host: object, taskId: string): void {
  changed.get(host)?.delete(taskId);
}
