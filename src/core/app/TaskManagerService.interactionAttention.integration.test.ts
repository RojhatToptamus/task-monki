import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExecutionSettings, InteractionRequestRecord } from '../../shared/contracts';
import { boardTasks, listedCardVM, listInbox } from '../../renderer/model/taskList';
import { AppEventBus } from '../runner/AppEventBus';
import { ApplicationPersistence } from '../storage/sqlite/ApplicationPersistence';
import { taskManagerPersistenceOptions } from '../../testSupport/persistenceFixture';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { deterministicAcpEnvironment, deterministicAcpRuntimes } from '../../testSupport/deterministicAcpHost';
import { TaskManagerService } from './TaskManagerService';
import { sendTurn } from '../../testSupport/chatTurn';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The deterministic agent asks before it writes ([agent-test:approval]) under this policy. */
const asking: AgentExecutionSettings = {
  runtimeId: 'deterministic-acp',
  modelProvider: 'task-monki-test',
  model: 'deterministic',
  sandbox: 'DANGER_FULL_ACCESS',
  networkAccess: true,
  approvalPolicy: 'on-request',
  approvalsReviewer: 'user'
};

/**
 * Every runtime's wait reaches the task the same way: an ACP agent's request is the task's
 * own wait, as a Codex one is, so This computer's card and Inbox read it from the task.
 */
describe('a task whose ACP agent waits for the person', () => {
  it('is in the Inbox as needing approval, and its card says so, until the person answers', async () => {
    const environment = await deterministicAcpEnvironment();
    const persistence = await ApplicationPersistence.open({ profileRoot: path.join(environment.root, 'profile'), appVersion: 'test-1.0.0' });
    cleanups.push(() => persistence.close());
    const events = new AppEventBus();
    const service = new TaskManagerService(persistence.tasks, environment.repository, events, {
      ...taskManagerPersistenceOptions(persistence),
      worktreeRoot: path.join(environment.root, 'worktrees'),
      agentRuntimeAdapters: await deterministicAcpRuntimes(environment, { persistence, events }),
      codexPath: path.join(environment.root, 'codex-not-available')
    });
    cleanups.push(() => service.shutdown());

    const repositoryId = (await service.addRepository(environment.repository)).id;
    const task = await service.createTask({
      title: 'Write once allowed',
      prompt: '[agent-test:approval] Write the file once allowed.',
      repositoryId,
      runtimeId: 'deterministic-acp',
      agentSettings: asking
    });
    await prepareTestWorktree(service, task.id);
    const run = await sendTurn(service, { taskId: task.id });

    const pending = await vi.waitFor(async () => {
      const interaction = (await service.getTaskDetail(task.id)).interactionRequests.find(
        (candidate) => candidate.runId === run.id && candidate.status === 'PENDING'
      );
      expect(interaction).toBeDefined();
      return interaction!;
    }, { timeout: 30_000, interval: 50 });

    const listed = async () => boardTasks({ local: (await service.getBoardSnapshot()).tasks });
    const waiting = (await listed()).find((item) => item.id === task.id)!;
    expect(listInbox(await listed(), undefined).map((item) => item.id)).toEqual([task.id]);
    expect(listedCardVM(waiting, { mixed: false })).toMatchObject({ stateLabel: 'Needs approval' });

    await service.respondToInteraction({
      taskId: task.id,
      runId: run.id,
      interactionRequestId: pending.id,
      decision: allow(pending)
    });
    await vi.waitFor(async () => {
      expect((await service.getTaskDetail(task.id)).runs.find((candidate) => candidate.id === run.id)?.status).toBe('COMPLETED');
    }, { timeout: 30_000, interval: 50 });

    expect((await service.getTaskDetail(task.id)).task.projection.agentRun).toBe('COMPLETED');
    const answered = (await listed()).find((item) => item.id === task.id)!;
    expect(listedCardVM(answered, { mixed: false }).stateLabel).not.toBe('Needs approval');
    expect(listInbox(await listed(), undefined).map((item) => item.id)).not.toContain(task.id);
  }, 90_000);
});

function allow(interaction: InteractionRequestRecord) {
  const option = (interaction.request as { providerOptions?: Array<{ id: string; action: string }> }).providerOptions
    ?.find((candidate) => candidate.action === 'ACCEPT');
  return { interactionType: 'COMMAND_APPROVAL' as const, action: 'ACCEPT' as const, ...(option ? { providerOptionId: option.id } : {}) };
}
