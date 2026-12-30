import { describe, expect, it } from 'vitest';
import type { Task } from '../../shared/contracts';
import { makeTaskRecord } from '../../testSupport/rendererRecords';
import { boardTasks, inboxOrder } from './taskList';

describe('the order of the Inbox', () => {
  const task = (id: string, projection: Partial<Task['projection']>) => makeTaskRecord({ id, title: id, workflowPhase: 'IN_PROGRESS', projection });
  const tasks = boardTasks({ local: [
    task('failed', { agentRun: 'FAILED' }),
    task('approval', { agentRun: 'AWAITING_APPROVAL' })
  ] });
  const bots = (...waits: { key: string; question?: unknown }[]) => ({ waits, quiet: new Set<string>() });
  const shown = (order: ReturnType<typeof inboxOrder>) => [order?.lead.key, ...(order?.groups ?? []).map(({ name, entries }) => `${name}: ${entries.map(({ key }) => key).join(' ')}`)];

  it('leads with what asks, and sorts the others by what they want', () => {
    expect(shown(inboxOrder(tasks, undefined, bots({ key: 'merge' }, { key: 'question', question: {} })))).toEqual([
      'question', 'Also waiting for you: approval', 'To look at: failed', 'To finish: merge'
    ]);
    expect(inboxOrder([], undefined, bots())).toBeUndefined();
  });

  it('keeps what leads in its place while it waits, whatever comes before it', () => {
    const later = bots({ key: 'question', question: {} });
    expect(shown(inboxOrder(tasks, undefined, later, 'approval'))[0]).toBe('approval');
    expect(shown(inboxOrder(tasks, undefined, later, 'answered'))[0]).toBe('question');
  });
});
