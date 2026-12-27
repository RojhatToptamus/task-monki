import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunRecord } from '../../shared/contracts';
import { sendTurn } from '../../testSupport/chatTurn';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());

/** The host's own word to the desktop, in the order it was said. */
async function host() {
  const said: boolean[] = [];
  const s = await scenarios.create({ name: 'keep-awake', keepAwake: (on) => said.push(on) });
  const work = async (prompt: string) => sendTurn(s.service, { taskId: (await s.createTask({ prompt })).id });
  return { ...s, said, work };
}

describe('Keeping the computer awake', () => {
  it('lasts from the first turn that works to the end of the last one', async () => {
    const s = await host();
    expect(s.said).toEqual([]);
    const first = await s.work('One.');
    const second = await s.work('Two.');
    await s.completeRun(first.id);
    expect(s.said).toEqual([true]);
    await s.completeRun(second.id);
    expect(s.said).toEqual([true, false]);
  });

  it.each<RunRecord['status']>(['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST', 'RECOVERY_REQUIRED'])('ends with a turn that is %s', async (status) => {
    const s = await host();
    const run = await s.work('One.');
    await s.transitionRun(run.id, { status });
    expect(s.said).toEqual([true, false]);
  });

  it.each<RunRecord['status']>(['AWAITING_APPROVAL', 'AWAITING_USER_INPUT'])('rests while every turn is %s, and goes on with the answer', async (status) => {
    const s = await host();
    const [first, second] = [await s.work('One.'), await s.work('Two.')];
    await s.transitionRun(first.id, { status });
    expect(s.said).toEqual([true]);
    await s.transitionRun(second.id, { status });
    expect(s.said).toEqual([true, false]);
    await s.transitionRun(first.id, { status: 'RUNNING' });
    expect(s.said).toEqual([true, false, true]);
  });

  it('ends as the person stops the turn, and as they turn it off', async () => {
    const s = await host();
    const run = await s.work('One.');
    await s.service.updateAppSettings({ keepAwake: false });
    expect(s.said).toEqual([true, false]);
    await s.service.updateAppSettings({ keepAwake: true });
    expect(s.said).toEqual([true, false, true]);
    await s.service.stopChat({ taskId: run.taskId });
    await vi.waitFor(() => expect(s.said).toEqual([true, false, true, false]));
  });

  it('ends as the host stops, before the turn does', async () => {
    const s = await host();
    await s.work('One.');
    const stopped = s.service.shutdown();
    expect(s.said).toEqual([true, false]);
    await stopped;
    expect(s.said).toEqual([true, false]);
  });
});
