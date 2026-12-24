import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import type {
  AgentRuntimeAdapter,
  StartAgentRuntimeTurn,
  StartedAgentRuntimeTurn
} from '../agent/AgentRuntimeAdapter';
import type {
  AgentRuntimeTurnEvent,
  BuildAgentRuntimeExecutionContextInput
} from '../agent/AgentRuntimeCoordinator';
import { AppEventBus } from '../runner/AppEventBus';
import { SqliteAgentRuntimeStore } from '../storage/SqliteAgentRuntimeStore';
import { ScriptedAgentRuntimeAdapter } from '../../testSupport/taskMonkiScenario';
import {
  openTestPersistence,
  taskManagerPersistenceOptions
} from '../../testSupport/persistenceFixture';
import type {
  BuiltInAgentProfileId,
  DiscourseAgentSelectionInput
} from '../../shared/discourse';
import { TaskManagerService } from './TaskManagerService';

function selections(
  ...agentProfileIds: BuiltInAgentProfileId[]
): DiscourseAgentSelectionInput[] {
  return agentProfileIds.map((agentProfileId) => ({ agentProfileId }));
}

class DiscourseCapableRuntimeAdapter extends ScriptedAgentRuntimeAdapter {
  readonly runtimeStarts: StartAgentRuntimeTurn[] = [];
  readonly interruptedRunIds: string[] = [];
  private readonly runtimeListeners = new Set<
    (event: AgentRuntimeTurnEvent) => void
  >();

  constructor(private readonly runtimeStore: SqliteAgentRuntimeStore) {
    super(runtimeStore.taskAgentRuntimeAccess());
  }

  async buildExecutionContext(input: BuildAgentRuntimeExecutionContextInput) {
    return {
      attestation: { status: 'ATTESTED' as const },
      repositoryAccess: 'READ_ONLY' as const,
      primaryCwd: input.primaryCwd,
      readRoots: input.readRoots,
      managedAttachments: [],
      permissionProfileHash: 'a'.repeat(64),
      modelSettings: {
        ...input.modelSettings,
        runtimeId: this.descriptor.id,
        sandbox: 'READ_ONLY' as const,
        networkAccess: false,
        approvalPolicy: 'NEVER'
      },
      externalTools: {
        network: false,
        webSearch: 'disabled' as const,
        mcpServers: false,
        apps: false,
        dynamicTools: false
      },
      clientOperationId: input.clientOperationId
    };
  }

  async forkSession(): Promise<never> {
    throw new Error('Discourse does not fork Task sessions.');
  }

  async startRuntimeTurn(
    input: StartAgentRuntimeTurn
  ): Promise<StartedAgentRuntimeTurn> {
    this.runtimeStarts.push(input);
    const sequence = this.runtimeStarts.length;
    return {
      serverInstanceId: 'server-discourse',
      providerSessionId: input.session.providerSessionId ?? `thread-${sequence}`,
      providerTurnId: `turn-${sequence}`,
      startedAt: new Date().toISOString()
    };
  }

  async interruptRuntimeTurn(input: Parameters<
    NonNullable<AgentRuntimeAdapter['interruptRuntimeTurn']>
  >[0]): Promise<void> {
    this.interruptedRunIds.push(input.run.id);
  }

  onRuntimeTurnEvent(listener: (event: AgentRuntimeTurnEvent) => void): () => void {
    this.runtimeListeners.add(listener);
    return () => this.runtimeListeners.delete(listener);
  }

  emit(event: AgentRuntimeTurnEvent): void {
    for (const listener of this.runtimeListeners) listener(event);
  }

  async complete(runId: string, body: string): Promise<void> {
    let run = await this.requireRuntimeRun(runId);
    const output = await this.runtimeStore.getArtifact(run.outputArtifactId);
    if (!output) throw new Error(`Runtime output artifact not found: ${run.outputArtifactId}`);
    await this.runtimeStore.updateArtifact({
      artifactId: output.id,
      expectedRevision: output.recordRevision,
      clientOperationId: `test-output:${run.id}`,
      content: body
    });
    run = await this.requireRuntimeRun(run.id);
    const completedAt = new Date().toISOString();
    run = await this.runtimeStore.updateRun(
      run.id,
      run.recordRevision,
      {
        status: 'COMPLETED',
        delivery: 'TERMINAL',
        recoveryState: 'NONE',
        providerTerminalSource: 'TEST_RUNTIME_EVENT',
        lastEventAt: completedAt,
        endedAt: completedAt
      },
      `test-terminal:${run.id}`
    );
    this.emit({
      type: 'TERMINAL',
      runId: run.id,
      providerTurnId: requireProviderTurnId(run.providerTurnId),
      status: 'completed',
      completedAt
    });
  }

  async confirmInterrupted(runId: string): Promise<void> {
    let run = await this.requireRuntimeRun(runId);
    const completedAt = new Date().toISOString();
    run = await this.runtimeStore.updateRun(
      run.id,
      run.recordRevision,
      {
        status: 'INTERRUPTED',
        delivery: 'TERMINAL',
        interruptDelivery: 'TERMINAL',
        recoveryState: 'NONE',
        terminalReason: 'Provider confirmed interruption.',
        providerTerminalSource: 'TEST_RUNTIME_EVENT',
        lastEventAt: completedAt,
        endedAt: completedAt
      },
      `test-interrupted:${run.id}`
    );
    this.emit({
      type: 'TERMINAL',
      runId: run.id,
      providerTurnId: requireProviderTurnId(run.providerTurnId),
      status: 'interrupted',
      error: 'Provider confirmed interruption.',
      completedAt
    });
  }

  private async requireRuntimeRun(runId: string) {
    const run = await this.runtimeStore.getRun(runId);
    if (!run) throw new Error(`Runtime run not found: ${runId}`);
    return run;
  }
}

describe('TaskManagerService discourse runtime composition', () => {
  it('recovers a clean shutdown latch on startup and latches before closing', async () => {
    const root = await testDirectory('task-monki-lifecycle-');
    const persistence = await openTestPersistence(path.join(root, 'profile'));
    const taskStore = persistence.tasks;
    const runtimeStore = persistence.agentRuntime;
    const discourseStore = persistence.discourse;
    await runtimeStore.init();
    await runtimeStore.setShutdownLatched(true, 'previous-process-shutdown');
    const runtimeAdapter = new DiscourseCapableRuntimeAdapter(runtimeStore);
    const service = new TaskManagerService(taskStore, root, undefined, {
      ...taskManagerPersistenceOptions(persistence),
      agentRuntimeAdapters: [runtimeAdapter],
      discourseStore
    });

    await service.init();
    expect((await runtimeStore.snapshot()).shutdownLatched).toBe(false);

    await service.shutdown();
    await persistence.close();
    const reopened = await openTestPersistence(path.join(root, 'profile'));
    expect((await reopened.agentRuntime.snapshot()).shutdownLatched).toBe(true);
    await reopened.close();
  });

  it('hands peer output directly to its author through the shared runtime host', async () => {
    const fixture = await createFixture('peer-dispatch');
    try {
      const { conversationId } = await sendChatMessage(fixture, 'Does a per-worker retry count give a global bound?');
      await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 1);
      const first = fixture.runtimeAdapter.runtimeStarts[0]!.run;
      await waitForActiveJob(fixture, conversationId, first.id);
      await fixture.runtimeAdapter.complete(first.id, 'A per-worker count is sufficient.');
      await waitFor(async () => (await fixture.discourseStore.getConversation(conversationId)).waves.every((wave) => wave.status === 'SETTLED'));
      const answer = (await fixture.discourseStore.listMessages({ conversationId, limit: 100 })).messages.at(-1)!;
      const preview = await fixture.service.previewDiscourseContext({ conversationId, messageContext: [] });
      await fixture.service.sendDiscourseMessage({ conversationId, body: 'Check this answer across workers.',
        context: [], clientMessageId: 'peer-check', policy: 'CHAT', replyToMessageId: answer.id,
        agents: selections('builtin.lead', 'builtin.skeptic'), previewFingerprint: preview.fingerprint });
      await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 2);
      const peer = fixture.runtimeAdapter.runtimeStarts[1]!.run;
      await waitForActiveJob(fixture, conversationId, peer.id);
      await fixture.runtimeAdapter.complete(peer.id, JSON.stringify({ message: 'A, local counters do not enforce a shared bound. What prevents two workers from retrying?', requestAuthorResponse: true }));
      await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 3);
      const author = fixture.runtimeAdapter.runtimeStarts[2]!.run;
      await waitForActiveJob(fixture, conversationId, author.id);
      await fixture.runtimeAdapter.complete(author.id, 'I revise the answer: use a shared, durable attempt budget.');
      await waitFor(async () => (await fixture.discourseStore.getConversation(conversationId)).waves.every((wave) => wave.status === 'SETTLED'));
      expect(fixture.runtimeAdapter.runtimeStarts).toHaveLength(3);
      expect(author.sessionId).toBe(first.sessionId);
      expect(peer.sessionId).not.toBe(first.sessionId);
      expect(fixture.runtimeAdapter.runtimeStarts[2]!.session.providerSessionId).toBe('thread-1');
      const messages = (await fixture.discourseStore.listMessages({ conversationId, limit: 100 })).messages;
      expect(messages.at(-1)?.replyToMessageId).toBe(messages.at(-2)?.id);
      expect(messages.find((message) => message.id === answer.id)?.body).toBe(answer.body);
    } finally { await fixture.service.shutdown(); }
  });

  it('continues each participant separately and starts a fresh peer examination for a new target', async () => {
    const fixture = await createFixture('session-continuity');
    try {
      const { conversationId } = await sendChatMessage(fixture, 'Explain the tradeoff.');
      const finish = async (count: number, body: string) => {
        await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === count);
        const run = fixture.runtimeAdapter.runtimeStarts[count - 1]!.run;
        await waitForActiveJob(fixture, conversationId, run.id);
        await fixture.runtimeAdapter.complete(run.id, body);
        await waitFor(async () => (await fixture.discourseStore.getConversation(conversationId)).waves.every((wave) => wave.status === 'SETTLED'));
        return (await fixture.discourseStore.listMessages({ conversationId, limit: 100 })).messages.at(-1)!;
      };
      const send = async (id: string, agents: BuiltInAgentProfileId[], replyToMessageId?: string) => {
        const preview = await fixture.service.previewDiscourseContext({ conversationId, messageContext: [] });
        await fixture.service.sendDiscourseMessage({ conversationId, body: id, context: [],
          clientMessageId: id, policy: 'CHAT', agents: selections(...agents),
          replyToMessageId, previewFingerprint: preview.fingerprint });
      };
      await finish(1, 'The tradeoff is latency versus certainty.');
      await send('Explain latency.', ['builtin.lead']);
      const answer = await finish(2, 'Here is the latency detail.');
      expect(fixture.runtimeAdapter.runtimeStarts[1]!.run.sessionId).toBe(fixture.runtimeAdapter.runtimeStarts[0]!.run.sessionId);
      await send('Check the detail.', ['builtin.lead', 'builtin.skeptic'], answer.id);
      const peer = await finish(3, JSON.stringify({ message: 'No correction needed.', requestAuthorResponse: false }));
      await send('Why do you agree?', ['builtin.skeptic'], peer.id);
      await finish(4, 'The bounds in the answer match the assumptions.');
      expect(fixture.runtimeAdapter.runtimeStarts[3]!.run.sessionId).toBe(fixture.runtimeAdapter.runtimeStarts[2]!.run.sessionId);
      await send('Make a new check.', ['builtin.lead', 'builtin.skeptic'], answer.id);
      await finish(5, JSON.stringify({ message: 'The answer remains sound.', requestAuthorResponse: false }));
      expect(fixture.runtimeAdapter.runtimeStarts[4]!.run.sessionId).not.toBe(fixture.runtimeAdapter.runtimeStarts[2]!.run.sessionId);
    } finally { await fixture.service.shutdown(); }
  });

  it('answers on a connected plan while the person\'s own login is signed out, and Disconnect stops that answer', async () => {
    const fixture = await createFixture('connection-readiness', undefined, { connectionsRoot: true });
    try {
      // The person's own Codex is signed out: its runtime cannot start.
      const ready = await fixture.runtimeAdapter.preflight();
      vi.spyOn(fixture.runtimeAdapter, 'preflight').mockResolvedValue({
        ...ready,
        readiness: { ...ready.readiness, status: 'AUTHENTICATION_REQUIRED', canStart: false, summary: 'Sign in to Codex.', detail: 'Codex is not signed in.' }
      });
      // A ChatGPT plan is connected, and its own process lists its models.
      const models = await fixture.runtimeAdapter.listModels();
      fixture.runtimeAdapter.connections = {
        readAccount: async () => ({ signedIn: true, account: { label: 'maya@example.com', plan: 'Plus' }, accountHash: 'hash-maya' }),
        startSignIn: async () => { throw new Error('No sign-in here.'); },
        listModels: async () => models,
        signOut: async () => undefined,
        stopConnection: async () => undefined,
        ownInstall: async () => ({ found: true })
      };
      const chatgpt = (await fixture.service.listConnections()).find((connection) => connection.kind === 'chatgpt-plan')!;
      const record = (await fixture.persistence.connections.get(chatgpt.id))!;
      await fixture.persistence.connections.update(record.id, record.recordRevision, { state: 'connected', accountHash: 'hash-maya' });
      await fixture.service.listConnections({ check: true });
      await fixture.service.setActiveConnection({ runtimeId: 'codex', connectionId: chatgpt.id });

      const { conversationId } = await sendChatMessage(fixture, 'Explain the tradeoff.');
      await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 1);
      const run = fixture.runtimeAdapter.runtimeStarts[0]!.run;
      expect(run.billing).toMatchObject({ connectionId: chatgpt.id, kind: 'chatgpt-plan', plan: 'Plus' });
      await waitForActiveJob(fixture, conversationId, run.id);

      // Disconnect stops the answer through its runtime turn; once the provider confirms, it signs out.
      const disconnecting = fixture.service.disconnectConnection({ connectionId: chatgpt.id });
      await waitFor(() => fixture.runtimeAdapter.interruptedRunIds.includes(run.id));
      expect((await fixture.service.listConnections()).find((connection) => connection.id === chatgpt.id)?.state).toBe('revoked');
      await fixture.runtimeAdapter.confirmInterrupted(run.id);
      const disconnected = await disconnecting;
      expect(disconnected.state).toBe('disconnected');
      expect(['INTERRUPTED', 'FAILED']).toContain((await fixture.runtimeStore.getRun(run.id))?.status);
    } finally { await fixture.service.shutdown(); }
  }, 30_000);

  it('starts a participant\'s fresh session when its connection\'s account changed, as a task turn does', async () => {
    const fixture = await createFixture('account-change');
    try {
      // The person's own Codex login, signed in as one account.
      const own = await fixture.persistence.connections.create({ id: 'system:codex', kind: 'system', runtimeId: 'codex', state: 'connected' });
      const signedIn = await fixture.persistence.connections.update(own.id, own.recordRevision, { accountHash: 'hash-maya' });
      const { conversationId } = await sendChatMessage(fixture, 'Explain the tradeoff.');
      const finish = async (count: number, body: string) => {
        await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === count);
        const run = fixture.runtimeAdapter.runtimeStarts[count - 1]!.run;
        await waitForActiveJob(fixture, conversationId, run.id);
        await fixture.runtimeAdapter.complete(run.id, body);
        await waitFor(async () => (await fixture.discourseStore.getConversation(conversationId)).waves.every((wave) => wave.status === 'SETTLED'));
      };
      const send = async (id: string) => {
        const preview = await fixture.service.previewDiscourseContext({ conversationId, messageContext: [] });
        await fixture.service.sendDiscourseMessage({ conversationId, body: id, context: [],
          clientMessageId: id, policy: 'CHAT', agents: selections('builtin.lead'), previewFingerprint: preview.fingerprint });
      };
      await finish(1, 'Latency versus certainty.');
      const first = fixture.runtimeAdapter.runtimeStarts[0]!.run;
      expect((await fixture.runtimeStore.getSession(first.sessionId))?.accountHash).toBe('hash-maya');
      // The login now reports another account: the participant's next answer starts a new session.
      await fixture.persistence.connections.update(own.id, signedIn.recordRevision, { accountHash: 'hash-priya' });
      await send('Explain latency.');
      await finish(2, 'Here is the latency detail.');
      const second = fixture.runtimeAdapter.runtimeStarts[1]!.run;
      expect(second.sessionId).not.toBe(first.sessionId);
      expect((await fixture.runtimeStore.getSession(second.sessionId))?.accountHash).toBe('hash-priya');
      // The same account again: that session goes on.
      await send('And certainty?');
      await finish(3, 'Here is the certainty detail.');
      expect(fixture.runtimeAdapter.runtimeStarts[2]!.run.sessionId).toBe(second.sessionId);
    } finally { await fixture.service.shutdown(); }
  });

  it('resumes the saved participant session after application restart', async () => {
    let fixture = await createFixture('resume-restart');
    try {
      const { conversationId } = await sendChatMessage(fixture, 'Remember this discussion.');
      await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 1);
      const first = fixture.runtimeAdapter.runtimeStarts[0]!.run;
      await waitForActiveJob(fixture, conversationId, first.id);
      await fixture.runtimeAdapter.complete(first.id, 'The original answer.');
      await waitFor(async () => (await fixture.discourseStore.getConversation(conversationId)).waves.every((wave) => wave.status === 'SETTLED'));
      await fixture.service.shutdown();
      await fixture.persistence.close();
      fixture = await createFixture('resume-restart', fixture.root);
      const preview = await fixture.service.previewDiscourseContext({ conversationId, messageContext: [] });
      await fixture.service.sendDiscourseMessage({ conversationId, body: 'Continue.', context: [],
        clientMessageId: 'after-restart', policy: 'CHAT', agents: selections('builtin.lead'),
        previewFingerprint: preview.fingerprint });
      await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 1);
      const continued = fixture.runtimeAdapter.runtimeStarts[0]!;
      expect(continued.run.sessionId).toBe(first.sessionId);
      expect(continued.session.providerSessionId).toBe('thread-1');
      await waitForActiveJob(fixture, conversationId, continued.run.id);
      await fixture.runtimeAdapter.complete(continued.run.id, 'A continued answer.');
      await waitFor(async () => (await fixture.discourseStore.getConversation(conversationId)).waves.every((wave) => wave.status === 'SETTLED'));
      const messages = (await fixture.discourseStore.listMessages({ conversationId, limit: 100 })).messages;
      expect(messages.filter((message) => message.author.kind === 'AGENT').map((message) => message.body))
        .toEqual(['The original answer.', 'A continued answer.']);
    } finally { await fixture.service.shutdown(); }
  });

  it.each(['removed-message', 'settings', 'interrupted'] as const)(
    'does not continue provider memory after %s', async (change) => {
      const fixture = await createFixture(`resume-${change}`);
      try {
        const { conversationId, waveId } = await sendChatMessage(fixture, 'An initial question.');
        await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 1);
        const first = fixture.runtimeAdapter.runtimeStarts[0]!.run;
        await waitForActiveJob(fixture, conversationId, first.id);
        if (change === 'interrupted') {
          await fixture.service.stopDiscourseWave({ conversationId, waveId,
            clientOperationId: 'stop-before-followup', reason: 'User stopped the response.' });
          await fixture.runtimeAdapter.confirmInterrupted(first.id);
        } else {
          await fixture.runtimeAdapter.complete(first.id, 'The initial answer.');
        }
        await waitFor(async () => (await fixture.discourseStore.getConversation(conversationId)).waves.every((wave) => wave.status === 'SETTLED'));
        if (change === 'removed-message') {
          const aggregate = await fixture.discourseStore.getConversation(conversationId);
          const message = (await fixture.discourseStore.listMessages({ conversationId, limit: 100 })).messages.find((value) => value.author.kind === 'USER')!;
          await fixture.service.tombstoneDiscourseMessage({ conversationId, messageId: message.id,
            expectedConversationRevision: aggregate.conversation.recordRevision,
            clientOperationId: 'remove-before-followup' });
        }
        const preview = await fixture.service.previewDiscourseContext({ conversationId, messageContext: [] });
        await fixture.service.sendDiscourseMessage({ conversationId, body: 'Continue.', context: [],
          clientMessageId: 'changed-followup', policy: 'CHAT',
          agents: [{ agentProfileId: 'builtin.lead', ...(change === 'settings' ? {
            reasoningEffort: first.requestedSettings.reasoningEffort === 'high' ? 'low' : 'high'
          } : {}) }],
          previewFingerprint: preview.fingerprint });
        await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 2);
        const next = fixture.runtimeAdapter.runtimeStarts[1]!.run;
        expect(next.sessionId).not.toBe(first.sessionId);
        await waitForActiveJob(fixture, conversationId, next.id);
        await fixture.runtimeAdapter.complete(next.id, 'A fresh answer.');
        await waitFor(async () => (await fixture.discourseStore.getConversation(conversationId)).waves.every((wave) => wave.status === 'SETTLED'));
      } finally { await fixture.service.shutdown(); }
    }
  );

  it('projects a provider terminal from the shared runtime into the conversation', async () => {
    const fixture = await createFixture('terminal');
    try {
      const { conversationId } = await sendChatMessage(fixture, 'Complete this answer.');
      await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 1);
      const run = fixture.runtimeAdapter.runtimeStarts[0]!.run;
      await waitForActiveJob(fixture, conversationId, run.id);

      await fixture.runtimeAdapter.complete(run.id, 'A complete provider answer.');

      await waitFor(async () => {
        const aggregate = await fixture.discourseStore.getConversation(conversationId);
        return (
          aggregate.jobs[0]?.status === 'COMPLETED' &&
          aggregate.waves[0]?.status === 'SETTLED'
        );
      });
      const aggregate = await fixture.discourseStore.getConversation(conversationId);
      const messages = await fixture.discourseStore.listMessages({
        conversationId,
        limit: 100
      });
      expect(messages.messages.at(-1)).toMatchObject({
        author: { kind: 'AGENT' },
        body: 'A complete provider answer.'
      });
      expect(aggregate.waves[0]).toMatchObject({ status: 'SETTLED' });
      expect(await fixture.runtimeStore.getRun(run.id)).toMatchObject({
        status: 'COMPLETED',
        delivery: 'TERMINAL'
      });
    } finally {
      await fixture.service.shutdown();
    }
  });

  it('persists a stop through the shared runtime and settles on provider interruption', async () => {
    const fixture = await createFixture('interrupt');
    try {
      const { conversationId, waveId } = await sendChatMessage(
        fixture,
        'Keep working until stopped.'
      );
      await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 1);
      const run = fixture.runtimeAdapter.runtimeStarts[0]!.run;
      await waitForActiveJob(fixture, conversationId, run.id);

      await expect(fixture.service.stopDiscourseWave({
        conversationId,
        waveId,
        clientOperationId: 'stop-active-wave',
        reason: 'User stopped the response.'
      })).resolves.toMatchObject({ status: 'STOPPING' });
      expect(fixture.runtimeAdapter.interruptedRunIds).toEqual([run.id]);
      expect(await fixture.runtimeStore.getRun(run.id)).toMatchObject({
        status: 'INTERRUPTING',
        interruptDelivery: 'ACKNOWLEDGED'
      });

      await fixture.runtimeAdapter.confirmInterrupted(run.id);
      await waitFor(async () => {
        const aggregate = await fixture.discourseStore.getConversation(conversationId);
        return aggregate.waves[0]?.status === 'SETTLED';
      });
      expect(await fixture.runtimeStore.getRun(run.id)).toMatchObject({
        status: 'INTERRUPTED',
        delivery: 'TERMINAL',
        interruptDelivery: 'TERMINAL'
      });
      expect(await fixture.discourseStore.getConversation(conversationId)).toMatchObject({
        waves: [{ status: 'SETTLED', outcome: 'CANCELED' }],
        jobs: [{ status: 'CANCELED', delivery: 'TERMINAL' }]
      });
    } finally {
      await fixture.service.shutdown();
    }
  });

  it('joins an admitted Discourse deletion before latching runtime shutdown', async () => {
    const fixture = await createFixture('delete-shutdown');
    const conversation = await fixture.service.createDiscourseConversation({
      title: 'Delete while shutting down',
      defaultPolicy: 'NONE',
      agents: [],
      clientOperationId: 'create-delete-shutdown'
    });
    let releaseDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    let markDeleteStarted!: () => void;
    const deleteStarted = new Promise<void>((resolve) => {
      markDeleteStarted = resolve;
    });
    const deleteConversation = fixture.discourseStore.deleteConversation.bind(
      fixture.discourseStore
    );
    const delayedDelete = vi.spyOn(fixture.discourseStore, 'deleteConversation').mockImplementation(
      async (input) => {
        markDeleteStarted();
        await deleteGate;
        return deleteConversation(input);
      }
    );

    const deletion = fixture.service.deleteDiscourseConversation({
      conversationId: conversation.id,
      expectedRevision: conversation.recordRevision,
      clientOperationId: 'delete-during-shutdown'
    });
    await deleteStarted;
    let shutdownSettled = false;
    const shutdown = fixture.service.shutdown().then(() => {
      shutdownSettled = true;
    });
    expect(() => fixture.runtimeAdapter.emit({
      type: 'DELTA',
      runId: 'late-run',
      providerTurnId: 'late-turn',
      text: 'late shutdown output',
      observedAt: new Date().toISOString()
    })).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shutdownSettled).toBe(false);

    releaseDelete();
    await expect(deletion).resolves.toBeUndefined();
    await shutdown;
    await fixture.persistence.close();
    const reopened = await openTestPersistence(
      fixture.persistence.paths.profileRoot
    );
    expect(await reopened.discourse.getConversationTombstone(conversation.id)).toMatchObject({
      conversationId: conversation.id
    });
    expect((await reopened.agentRuntime.snapshot()).shutdownLatched).toBe(true);
    await reopened.close();
    delayedDelete.mockRestore();
  });

  it('joins a fired Discourse delta flush before closing runtime storage', async () => {
    const fixture = await createFixture('delta-flush-shutdown');
    let releaseFlush: () => void = () => undefined;
    const deltaEvents: unknown[] = [];
    let storeClosed = false;
    let readAfterClose = false;
    let eventAfterClose = false;
    let restoreGetRun: (() => void) | undefined;
    const disposeEvents = fixture.events.on((event) => {
      if (event.type !== 'discourse.delta') return;
      deltaEvents.push(event);
      if (storeClosed) eventAfterClose = true;
    });
    const readRun = fixture.runtimeStore.getRun.bind(fixture.runtimeStore);
    const closeStore = fixture.runtimeStore.close.bind(fixture.runtimeStore);
    const flushGate = new Promise<void>((resolve) => {
      releaseFlush = resolve;
    });
    let markFlushStarted!: () => void;
    const flushStarted = new Promise<void>((resolve) => {
      markFlushStarted = resolve;
    });
    let matchingReads = 0;
    const close = vi.spyOn(fixture.runtimeStore, 'close').mockImplementation(
      async () => {
        storeClosed = true;
        await closeStore();
      }
    );

    try {
      const { conversationId } = await sendChatMessage(
        fixture,
        'Stream an answer while shutdown starts.'
      );
      await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 1);
      const run = fixture.runtimeAdapter.runtimeStarts[0]!.run;
      await waitForActiveJob(fixture, conversationId, run.id);
      const activeRun = await fixture.runtimeStore.getRun(run.id);
      const providerTurnId = requireProviderTurnId(activeRun?.providerTurnId);
      const getRun = vi.spyOn(fixture.runtimeStore, 'getRun').mockImplementation(
        async (runId) => {
          if (runId === run.id) {
            matchingReads += 1;
            if (matchingReads === 2) {
              markFlushStarted();
              await flushGate;
              if (storeClosed) readAfterClose = true;
            }
          }
          return readRun(runId);
        }
      );
      restoreGetRun = () => getRun.mockRestore();

      fixture.runtimeAdapter.emit({
        type: 'DELTA',
        runId: run.id,
        providerTurnId,
        text: 'A durable partial answer.',
        observedAt: new Date().toISOString()
      });
      await flushStarted;

      let shutdownSettled = false;
      const shutdown = fixture.service.shutdown().then(() => {
        shutdownSettled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(shutdownSettled).toBe(false);
      expect(storeClosed).toBe(false);
      expect(deltaEvents).toEqual([]);

      releaseFlush();
      await shutdown;

      expect(storeClosed).toBe(true);
      expect(readAfterClose).toBe(false);
      expect(eventAfterClose).toBe(false);
      expect(deltaEvents).toHaveLength(1);

      fixture.runtimeAdapter.emit({
        type: 'DELTA',
        runId: run.id,
        providerTurnId,
        text: 'Output after shutdown.',
        observedAt: new Date().toISOString()
      });
      expect(matchingReads).toBe(2);
      expect(deltaEvents).toHaveLength(1);
    } finally {
      releaseFlush();
      await fixture.service.shutdown();
      disposeEvents();
      restoreGetRun?.();
      close.mockRestore();
    }
  });

  it('backs off and retries a recovered provider dispatch instead of spinning', async () => {
    const fixture = await createFixture('retry');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const readConversation = fixture.discourseStore.getConversation.bind(
      fixture.discourseStore
    );
    const leaseQueueEntry = fixture.runtimeStore.leaseQueueEntry.bind(
      fixture.runtimeStore
    );
    let releaseLease!: () => void;
    const leaseGate = new Promise<void>((resolve) => {
      releaseLease = resolve;
    });
    const lease = vi
      .spyOn(fixture.runtimeStore, 'leaseQueueEntry')
      .mockImplementation(async (...args) => {
        await leaseGate;
        return leaseQueueEntry(...args);
      });
    let failNextLeasedRead = true;
    const storeRead = vi.spyOn(fixture.discourseStore, 'getConversation').mockImplementation(
      async (conversationId) => {
        const runtime = await fixture.runtimeStore.snapshot();
        if (
          failNextLeasedRead &&
          runtime.queueEntries.some((entry) => entry.status === 'LEASED')
        ) {
          failNextLeasedRead = false;
          throw new Error('Temporary discourse-store read failure.');
        }
        return readConversation(conversationId);
      }
    );
    try {
      await sendChatMessage(fixture, 'Retry this after the transient failure.');
      releaseLease();

      await waitFor(() => fixture.runtimeAdapter.runtimeStarts.length === 1);
      const run = fixture.runtimeAdapter.runtimeStarts[0]!.run;
      await waitFor(async () =>
        (await fixture.runtimeStore.getRun(run.id))?.status === 'RUNNING'
      );
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('retrying in 125ms'),
        expect.any(Error)
      );
      expect((await fixture.runtimeStore.snapshot()).runs).toEqual([
        expect.objectContaining({ status: 'RUNNING' })
      ]);
    } finally {
      releaseLease();
      await fixture.service.shutdown();
      lease.mockRestore();
      storeRead.mockRestore();
      error.mockRestore();
    }
  });
});

async function createFixture(name: string, existingRoot?: string, options: { connectionsRoot?: boolean } = {}) {
  const root = existingRoot ?? await testDirectory(`task-monki-discourse-${name}-`);
  const persistence = await openTestPersistence(path.join(root, 'profile'));
  const taskStore = persistence.tasks;
  const runtimeStore = persistence.agentRuntime;
  const discourseStore = persistence.discourse;
  const runtimeAdapter = new DiscourseCapableRuntimeAdapter(runtimeStore);
  const events = new AppEventBus();
  const service = new TaskManagerService(taskStore, root, events, {
    ...taskManagerPersistenceOptions(persistence),
    agentRuntimeAdapters: [runtimeAdapter],
    discourseStore,
    discourseWorkspaceRoot: path.join(root, 'discourse-workspaces'),
    ...(options.connectionsRoot ? { connections: { root: path.join(root, 'profile', 'connections') } } : {})
  });
  await service.init();
  return {
    root,
    persistence,
    taskStore,
    runtimeStore,
    discourseStore,
    runtimeAdapter,
    events,
    service
  };
}

async function sendChatMessage(
  fixture: Awaited<ReturnType<typeof createFixture>>,
  body: string
): Promise<{ conversationId: string; waveId: string }> {
  const conversation = await fixture.service.createDiscourseConversation({
    title: 'Direct response',
    defaultPolicy: 'CHAT',
    agents: selections('builtin.lead'),
    clientOperationId: `create-${body}`
  });
  const preview = await fixture.service.previewDiscourseContext({
    conversationId: conversation.id,
    messageContext: []
  });
  const sent = await fixture.service.sendDiscourseMessage({
    conversationId: conversation.id,
    body,
    context: [],
    clientMessageId: `message-${body}`,
    policy: 'CHAT',
    agents: selections('builtin.lead'),
    previewFingerprint: preview.fingerprint
  });
  if (!sent.wave) throw new Error('Agent Discourse send did not create a response wave.');
  const sentWaveId = sent.wave.id;
  const aggregate = await fixture.discourseStore.getConversation(conversation.id);
  const wave = aggregate.waves.find((candidate) => candidate.id === sentWaveId);
  if (!wave) throw new Error('Discourse wave was not persisted.');
  return { conversationId: conversation.id, waveId: wave.id };
}

function requireProviderTurnId(providerTurnId: string | undefined): string {
  if (!providerTurnId) throw new Error('Runtime run has no provider turn id.');
  return providerTurnId;
}

async function waitForActiveJob(
  fixture: Awaited<ReturnType<typeof createFixture>>,
  conversationId: string,
  runId: string
): Promise<void> {
  await waitFor(async () => {
    const [run, aggregate] = await Promise.all([
      fixture.runtimeStore.getRun(runId),
      fixture.discourseStore.getConversation(conversationId)
    ]);
    return (
      run?.status === 'RUNNING' &&
      aggregate.jobs.some(
        (job) => job.runId === runId && job.status === 'RUNNING'
      )
    );
  });
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for asynchronous dispatch.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
