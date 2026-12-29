import { expect, it } from 'vitest';
import type { AgentUsageSnapshotRecord, RunRecord } from '../../shared/contracts';
import { tokenShare } from './tokenShare';

const usage = (sessionId: string, observedAt: string, totalTokens: number) => ({ sessionId, observedAt, total: { totalTokens } }) as AgentUsageSnapshotRecord;
const runs = [{ chatId: 'bot', sessionId: 'talk' }, { chatId: 'task', sessionId: 'work' }] as RunRecord[];

it('counts what each session used since then, and not the sum that it reports', () => {
  const agentUsageSnapshots = [usage('work', '02', 9_000), usage('talk', '01', 900), usage('talk', '05', 1_000), usage('work', '06', 9_900)];
  expect(tokenShare('bot', { runs, agentUsageSnapshots }, '03')).toBe(10);
  // Nothing was used, so there is no share to name.
  expect(tokenShare('bot', { runs, agentUsageSnapshots }, '07')).toBeUndefined();
});
