import type { AgentUsageSnapshotRecord, RunRecord } from '../../shared/contracts';

/**
 * How many percent of all tokens that agents used since a time went to the turns of one chat. An agent reports the sum of its
 * whole session, so each session counts with what it grew by.
 */
export function tokenShare(chatId: string, { runs, agentUsageSnapshots }: { runs: readonly RunRecord[]; agentUsageSnapshots: readonly AgentUsageSnapshotRecord[] }, since: string): number | undefined {
  const own = new Set(runs.filter((run) => run.chatId === chatId).map(({ sessionId }) => sessionId));
  const sums = new Map<string, number>();
  let [all, mine] = [0, 0];
  for (const { sessionId, total, observedAt } of [...agentUsageSnapshots].sort((left, right) => left.observedAt.localeCompare(right.observedAt))) {
    const before = sums.get(sessionId) ?? 0;
    sums.set(sessionId, total.totalTokens);
    if (observedAt < since) continue;
    // A session that was made smaller counts from its new sum on.
    const grew = total.totalTokens >= before ? total.totalTokens - before : total.totalTokens;
    all += grew;
    if (own.has(sessionId)) mine += grew;
  }
  return all ? Math.round((mine / all) * 100) : undefined;
}
