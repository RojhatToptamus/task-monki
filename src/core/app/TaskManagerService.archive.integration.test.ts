import { afterEach, describe, expect, it, vi } from 'vitest';
import { archiveHeld } from '../../renderer/model/teamDriving';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import { sendTurn } from '../../testSupport/chatTurn';

const scenarios = new TaskMonkiScenarioRegistry();

afterEach(async () => {
  await scenarios.dispose();
});

/**
 * Preparing a task's worktree asks nothing of its agent, so a task prepared for its first turn
 * archives as one before it or after it does: its host takes the archive, and a Runner task's
 * menu, which reads the same projection, offers it.
 */
describe('archiving a task', () => {
  it('archives a task whose worktree is prepared and that has had no turn', async () => {
    const scenario = await scenarios.create({ name: 'task-archive-prepared' });
    const task = await scenario.createTask({ title: 'Prepared, never run' });
    await prepareTestWorktree(scenario.service, task.id);

    const prepared = (await scenario.service.getTaskDetail(task.id)).task;
    expect(archiveHeld({ host: { name: 'linux-runner', state: 'ONLINE', offline: null, lastSeenAt: null }, attention: null }, prepared.projection)).toBeUndefined();

    await scenario.service.transitionTask({ taskId: task.id, toPhase: 'ARCHIVED' });
    expect((await scenario.service.getTaskDetail(task.id)).task.workflowPhase).toBe('ARCHIVED');
  });

  it('releases its agent\'s session as it archives, keeping the worktree', async () => {
    const scenario = await scenarios.create({ name: 'task-archive-release' });
    const task = await scenario.createTask({ title: 'Archived after a turn' });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await sendTurn(scenario.service, { taskId: task.id });
    await scenario.completeRun(run.id, 'Done.');
    // The agent's runtime releases the task's sessions, stopping a process kept for them.
    const released = vi.fn(async () => undefined);
    Object.assign(scenario.agent, { releaseTask: released });

    await scenario.service.transitionTask({ taskId: task.id, toPhase: 'ARCHIVED' });

    expect(released).toHaveBeenCalledWith(task.id);
    expect((await scenario.service.getTaskDetail(task.id)).worktrees[0]?.status).toBe('PRESENT');
  });

  it('reopens an archived task to the phase it was archived from, and to no other', async () => {
    const scenario = await scenarios.create({ name: 'task-archive-reopen' });
    const task = await scenario.createTask({ title: 'Archived by mistake' });
    await prepareTestWorktree(scenario.service, task.id);
    const before = (await scenario.service.getTaskDetail(task.id)).task.workflowPhase;
    await expect(scenario.service.reopenTask({ taskId: task.id })).rejects.toThrow('not archived');

    await scenario.service.transitionTask({ taskId: task.id, toPhase: 'ARCHIVED' });
    const elsewhere = before === 'IN_PROGRESS' ? 'REVIEW' : 'IN_PROGRESS';
    await expect(scenario.service.transitionTask({ taskId: task.id, toPhase: elsewhere })).rejects.toThrow('Reopen the task first');
    await scenario.service.reopenTask({ taskId: task.id });

    expect((await scenario.service.getTaskDetail(task.id)).task.workflowPhase).toBe(before);
  });
});
