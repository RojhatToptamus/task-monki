import { describe, expect, it } from 'vitest';
import type { AppUpdateEvent } from '../shared/contracts';
import { projectAppUpdateEventForClient } from './events';

describe('projectAppUpdateEventForClient', () => {
  const common = {
    scope: { kind: 'TASK' as const, taskId: 'task-1' },
    taskId: 'task-1',
    at: '2026-07-26T00:00:00.000Z'
  };

  it('removes provider output other than the agent\'s message from the Electron/browser event projection', () => {
    const projected = projectAppUpdateEventForClient({
      ...common,
      type: 'run.output',
      runId: 'run-1',
      payload: { kind: 'OTHER', itemId: 'command-1', text: 'x'.repeat(1024 * 1024) }
    });

    expect(projected.payload).toBeNull();
    expect(Buffer.byteLength(JSON.stringify(projected), 'utf8')).toBeLessThan(512);
    // The agent's words reach the open turn as they stream.
    const message = { kind: 'MESSAGE', itemId: 'message-1', text: 'Hello' };
    expect(projectAppUpdateEventForClient({ ...common, type: 'run.output', runId: 'run-1', payload: message }).payload).toEqual(message);
  });

  it('retains payloads consumed directly by renderer workflows, and sends a proposal\'s change as an invalidation', () => {
    // The page reads a Preview agent's proposal again from its host.
    const proposal = projectAppUpdateEventForClient({
      ...common,
      type: 'preview.recipe-generation.updated',
      payload: { taskId: 'task-1', status: 'READY', draft: { yaml: 'name: coupons' } }
    } as AppUpdateEvent);
    expect(proposal.payload).toBeNull();

    const delta = { jobId: 'job-1', publication: { text: 'bounded delta' } };
    expect(
      projectAppUpdateEventForClient({
        type: 'discourse.delta',
        scope: {
          kind: 'DISCOURSE',
          conversationId: 'conversation-1',
          jobId: 'job-1'
        },
        taskId: 'discourse:conversation-1',
        payload: delta,
        at: common.at
      }).payload
    ).toEqual(delta);
  });
});
