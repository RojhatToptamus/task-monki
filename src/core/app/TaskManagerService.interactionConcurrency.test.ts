import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { testServiceExecutables } from '../../testSupport/serviceExecutables';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { addTestRepository } from '../../testSupport/repositoryFixture';
import type { AgentExecutionSettings } from '../../shared/agent';
import {
  openScriptedTaskManagerPersistence,
  createTaskMonkiScenario
} from '../../testSupport/taskMonkiScenario';
import { TaskManagerService } from './TaskManagerService';
import { settledMessage } from '../../testSupport/chatTurn';

describe('TaskManagerService interaction and cancellation coordination', () => {
  it('takes Stop while the agent is still starting, and keeps the words it never got', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-cancel-queued-service'
    });
    let releaseSession = () => {};
    onTestFinished(async () => {
      releaseSession();
      await scenario.dispose();
    });
    const task = await scenario.createTask({
      title: 'Cancel queued Task start',
      prompt: 'These words reach no agent before Stop.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const createSession = scenario.agent.createSession.bind(scenario.agent);
    let markSessionStarted!: () => void;
    const sessionStarted = new Promise<void>((resolve) => {
      markSessionStarted = resolve;
    });
    const sessionGate = new Promise<void>((resolve) => {
      releaseSession = resolve;
    });
    vi.spyOn(scenario.agent, 'createSession').mockImplementation(async (input) => {
      markSessionStarted();
      await sessionGate;
      return createSession(input);
    });

    const sent = await scenario.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text: task.prompt });
    await sessionStarted;
    const queued = (await scenario.store.snapshot()).runs.find(
      (candidate) => candidate.taskId === task.id
    )!;
    expect(queued.status).toBe('QUEUED');
    expect(queued.providerTurnId).toBeUndefined();

    await expect(
      scenario.service.cancelRun({ runId: queued.id })
    ).resolves.toBeUndefined();
    releaseSession();

    const held = await settledMessage(scenario.service, task.id, sent.id);
    expect(held).toMatchObject({ text: task.prompt, state: 'WAITING', held: true });
    expect(held.runId).toBeUndefined();
    expect((await scenario.store.getRun(queued.id))?.status).toBe('INTERRUPTED');
    expect(scenario.agent.startedTurns).toEqual([]);

    await scenario.service.resumeChat({ taskId: task.id });
    expect((await settledMessage(scenario.service, task.id, sent.id)).state).toBe('READ');
    expect(scenario.agent.startedTurns.map((turn) => turn.prompt)).toEqual([task.prompt]);
  }, 20_000);

  it('does not deliver a positive approval while cancellation owns the task', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'task-monki-interaction-cancel-')
    );
    onTestFinished(() => fs.rm(directory, { recursive: true, force: true }));
    const opened = await openScriptedTaskManagerPersistence(
      path.join(directory, 'store')
    );
    const { store, ...scriptedRuntime } = opened;
    const adapter = scriptedRuntime.adapter;
    const service = new TaskManagerService(store, directory, undefined, { ...testServiceExecutables(),
      ...scriptedRuntime.serviceOptions
    });
    let releaseCancellation = () => {};
    let cancellation: Promise<void> | undefined;
    onTestFinished(async () => {
      releaseCancellation();
      await cancellation?.catch(() => undefined);
      await service.shutdown();
    });
    const settings: AgentExecutionSettings = {
      runtimeId: 'codex',
      model: 'scenario-model',
      modelProvider: 'openai',
      sandbox: 'WORKSPACE_WRITE',
      networkAccess: false,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user'
    };
    const task = await store.createTask({
      title: 'Cancel an approval',
      prompt: 'Do not execute after cancellation.',
      repositoryId: (await addTestRepository(store, directory)).id,
      runtimeId: 'codex',
      agentSettings: settings
    });
    const { iteration, worktree } = await store.createIterationAndWorktree({
      task,
      branchName: 'codex/cancel-approval',
      worktreePath: directory,
      baseSha: 'base'
    });
    const createdSession = await scriptedRuntime.createSession({
      task,
      iteration,
      worktree,
      runtimeId: 'codex',
      settings
    });
    const session = await scriptedRuntime.taskRuntime.updateAgentSession(
      createdSession.id,
      {
        providerSessionId: 'thread-one',
        providerSessionTreeId: 'thread-one',
        status: 'ACTIVE',
        materialized: true
      },
      `interaction-session-active:${createdSession.id}`
    );
    const server = await scriptedRuntime.runtimeStore.createAgentServer({
      runtimeId: 'codex',
      runtimeKind: 'APP_SERVER',
      transport: 'STDIO',
      executable: 'codex',
      argv: ['app-server', '--stdio']
    });
    const createdRun = await scriptedRuntime.createRun({
      task,
      session,
      mode: 'IMPLEMENTATION',
      prompt: task.prompt
    });
    await scriptedRuntime.taskRuntime.updateRun(
      createdRun.id,
      { serverInstanceId: server.id, status: 'STARTING' },
      `interaction-run-starting:${createdRun.id}`
    );
    const run = await scriptedRuntime.transitionRun(
      createdRun.id,
      { providerTurnId: 'turn-one', status: 'RUNNING' },
      `interaction-run-running:${createdRun.id}`
    );
    const requestRawMessage = await scriptedRuntime.runtimeStore.appendProtocolMessage(
      server.id,
      'INBOUND',
      '{"method":"item/commandExecution/requestApproval","id":1}'
    );
    const interaction = await scriptedRuntime.taskRuntime.createInteractionRequest(
      {
        runtimeId: 'codex',
        serverInstanceId: server.id,
        providerRequestId: 1,
        taskId: task.id,
        iterationId: iteration.id,
        runId: run.id,
        sessionId: session.id,
        providerTurnId: run.providerTurnId,
        type: 'COMMAND_APPROVAL',
        request: {
          startedAtMs: Date.now(),
          command: 'npm test',
          cwd: directory
        },
        allowedActions: ['ACCEPT', 'DECLINE', 'CANCEL'],
        policyWarnings: [],
        requestRawMessage
      },
      `interaction-request:${run.id}`
    );

    const cancellationReleased = new Promise<void>((resolve) => {
      releaseCancellation = resolve;
    });
    let markCancellationStarted!: () => void;
    const cancellationStarted = new Promise<void>((resolve) => {
      markCancellationStarted = resolve;
    });
    vi.spyOn(adapter, 'interruptTurn').mockImplementationOnce(async () => {
      markCancellationStarted();
      await cancellationReleased;
    });
    const respond = vi.spyOn(adapter, 'respondToInteraction');

    cancellation = service.cancelRun({ runId: run.id });
    await Promise.race([
      cancellationStarted,
      cancellation.then(() => {
        throw new Error('Cancellation finished before it tried to interrupt the provider.');
      })
    ]);

    const approval = {
      taskId: task.id,
      runId: run.id,
      interactionRequestId: interaction.id,
      decision: {
        interactionType: 'COMMAND_APPROVAL' as const,
        action: 'ACCEPT' as const
      }
    };
    await expect(service.respondToInteraction(approval)).rejects.toThrow('cannot resume');
    expect(respond).not.toHaveBeenCalled();

    releaseCancellation();
    await cancellation;
    await expect(service.respondToInteraction(approval)).rejects.toThrow('cannot resume');
    expect(respond).not.toHaveBeenCalled();
  });
});
