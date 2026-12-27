import { describe, expect, it } from 'vitest';
import type { AppUpdateEvent } from '../shared/contracts';
import { projectAppUpdateEventForClient } from './events';

describe('projectAppUpdateEventForClient', () => {
  const common = {
    scope: { kind: 'TASK' as const, taskId: 'task-1' },
    at: '2026-07-26T00:00:00.000Z'
  };

  it('removes provider output that no page shows from the Electron/browser event projection', () => {
    const projected = projectAppUpdateEventForClient({
      ...common,
      type: 'run.output',
      runId: 'run-1',
      payload: { kind: 'OTHER', itemId: 'reasoning-1', text: 'x'.repeat(1024 * 1024) }
    });

    expect(projected.payload).toBeNull();
    expect(Buffer.byteLength(JSON.stringify(projected), 'utf8')).toBeLessThan(512);
    // The agent's words and its command's output reach the open turn as they stream.
    for (const shown of [{ kind: 'MESSAGE', itemId: 'message-1', text: 'Hello' }, { kind: 'COMMAND', itemId: 'command-1', text: '12 passed' }]) {
      expect(projectAppUpdateEventForClient({ ...common, type: 'run.output', runId: 'run-1', payload: shown }).payload).toEqual(shown);
    }
  });

  it('retains payloads consumed directly by renderer workflows, and sends a proposal\'s change as an invalidation', () => {
    // The page reads a Preview agent's proposal again from its host.
    const proposal = projectAppUpdateEventForClient({
      ...common,
      type: 'preview.recipe-generation.updated',
      payload: { taskId: 'task-1', status: 'READY', draft: { yaml: 'name: coupons' } }
    } as AppUpdateEvent);
    expect(proposal.payload).toBeNull();

    const arriving = { repository: 'dana/shop', percent: 40 };
    expect(projectAppUpdateEventForClient({ type: 'repository.arriving', scope: { kind: 'APP' }, payload: arriving, at: common.at }).payload).toEqual(arriving);

    const design = { revision: 2 };
    expect(
      projectAppUpdateEventForClient({
        type: 'design.updated',
        scope: { kind: 'DESIGN', designId: 'design-1' },
        payload: design,
        at: common.at
      }).payload
    ).toEqual(design);
  });
});
