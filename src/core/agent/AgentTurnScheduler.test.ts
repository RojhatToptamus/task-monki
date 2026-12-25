import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AGENT_RUNTIME_STORE_SCHEMA_VERSION,
  type AgentExecutionContext,
  type AgentOwnerScope,
  type AgentRunScope,
  type AgentRuntimeRunRecord,
  type AgentRuntimeStoreState,
  type AgentSchedulerQueueEntry
} from '../../shared/agentRuntime';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { testDirectory } from '../../testSupport/testDirectory';
import type { SqliteAgentRuntimeStore } from '../storage/SqliteAgentRuntimeStore';
import { createAgentSessionAccessEpoch } from './AgentRuntimeOwnership';
import { AgentTurnScheduler, selectNextAgentTurn } from './AgentTurnScheduler';

const now = '2026-07-13T00:10:00.000Z';

describe('selectNextAgentTurn', () => {
  it('leases the turn enqueued first among owners that waited alike', () => {
    const first = queued('first', refinementOwner('request-1'), refinementScope('request-1'), 1, 0);
    const second = queued('second', taskOwner('task-1'), taskScope('task-1'), 2, 60_000);
    expect(selectNextAgentTurn(state([second, first]), now)?.id).toBe('first');
  });

  it('round-robins owners at the same effective priority', () => {
    const previouslyLeased = {
      ...queued('a-old', taskOwner('task-a'), taskScope('task-a'), 1, 60_000),
      status: 'SETTLED' as const,
      leasedAt: '2026-07-13T00:09:30.000Z',
      settledAt: '2026-07-13T00:09:40.000Z'
    };
    const nextA = queued('a-next', taskOwner('task-a'), taskScope('task-a'), 2, 30_000);
    const nextB = queued('b-next', taskOwner('task-b'), taskScope('task-b'), 3, 30_000);
    expect(selectNextAgentTurn(state([previouslyLeased, nextA, nextB]), now)?.id).toBe('b-next');
  });

  it('runs one turn of a session at a time, and another session of the same owner beside it', () => {
    const active = {
      ...queued('active', taskOwner('task-1'), taskScope('task-1'), 1, 0, 'session-active'),
      status: 'LEASED' as const,
      leasedAt: '2026-07-13T00:09:59.000Z'
    };
    const sameSession = queued('same-session', taskOwner('task-1'), taskScope('task-1'), 2, 0, 'session-active');
    const otherSession = queued('other-session', taskOwner('task-1'), taskScope('task-1'), 3, 0, 'session-other');
    expect(selectNextAgentTurn(state([active, sameSession]), now)).toBeUndefined();
    expect(selectNextAgentTurn(state([active, sameSession, otherSession]), now)?.id).toBe('other-session');
  });

  it('holds global capacity until leases are explicitly settled and respects not-before', () => {
    const entries = [1, 2].map((ordinal) => ({
      ...queued(
        `active-${ordinal}`,
        taskOwner(`task-${ordinal}`),
        taskScope(`task-${ordinal}`),
        ordinal,
        0,
        `session-${ordinal}`
      ),
      status: 'LEASED' as const,
      leasedAt: '2026-07-13T00:09:00.000Z'
    }));
    const waiting = queued(
      'waiting',
      taskOwner('task-3'),
      taskScope('task-3'),
      3,
      0,
      'session-3'
    );
    expect(selectNextAgentTurn(state([...entries, waiting]), now)).toBeUndefined();
    const future = { ...waiting, notBefore: '2026-07-13T00:11:00.000Z' };
    expect(selectNextAgentTurn(state([future]), now)).toBeUndefined();
  });

  it('does not lease after the durable shutdown latch', () => {
    const snapshot = state([
      queued('task', taskOwner('task-1'), taskScope('task-1'), 1, 0)
    ]);
    snapshot.shutdownLatched = true;
    expect(selectNextAgentTurn(snapshot, now)).toBeUndefined();
  });
});

describe('AgentTurnScheduler', () => {
  it('leases up to its capacity, only for the owners asked for, and opens after a shutdown only once nothing is leased', async () => {
    const persistence = await openTestPersistence(await testDirectory('task-monki-scheduler-'));
    const store = persistence.agentRuntime;
    for (const index of [1, 2, 3]) await enqueueRefinement(store, `request-${index}`);
    const scheduler = new AgentTurnScheduler(store);

    await expect(scheduler.leaseAvailable('tasks', { ownerKinds: ['TASK'] })).resolves.toEqual([]);
    const leased = await scheduler.leaseAvailable('dispatch');
    expect(leased.map((entry) => entry.owner)).toEqual([refinementOwner('request-1'), refinementOwner('request-2')]);
    await expect(scheduler.leaseAvailable('dispatch')).resolves.toEqual([]);

    await scheduler.latchShutdown('shutdown');
    await expect(scheduler.reopenAfterRecovery('reopen')).rejects.toThrow('still needs reconciliation');
    for (const entry of leased) await store.settleQueueEntry(entry.id, entry.recordRevision, `settle:${entry.id}`);
    await expect(scheduler.leaseAvailable('latched')).resolves.toEqual([]);
    await scheduler.reopenAfterRecovery('reopen');
    await expect(scheduler.leaseAvailable('reopened')).resolves.toMatchObject([{ owner: refinementOwner('request-3') }]);
    await persistence.close();
  });
});

async function enqueueRefinement(store: SqliteAgentRuntimeStore, requestId: string): Promise<void> {
  const sessionId = `${requestId}-session`;
  const primaryCwd = path.join(path.parse(process.cwd()).root, 'tmp', 'scheduler');
  const modelSettings = { model: 'gpt-test', sandbox: 'READ_ONLY', approvalPolicy: 'NEVER', networkAccess: false } as const;
  const executionContext: AgentExecutionContext = {
    attestation: { status: 'ATTESTED' }, repositoryAccess: 'READ_ONLY', primaryCwd,
    readRoots: [{ canonicalPath: primaryCwd, kind: 'EMPTY_MANAGED' }], managedAttachments: [], permissionProfileHash: 'a'.repeat(64),
    modelSettings, externalTools: { network: false, webSearch: 'disabled', mcpServers: false, apps: false, dynamicTools: false },
    clientOperationId: `${requestId}-context`
  };
  const owner = refinementOwner(requestId);
  await store.prepareRuntimeTurn({
    session: {
      id: sessionId, owner, executionContext, clientOperationId: `${requestId}-create`, runtimeId: 'codex', role: 'PRIMARY',
      accessEpoch: createAgentSessionAccessEpoch({ owner, sessionId, epoch: 1, runtimeId: 'codex', model: 'gpt-test', executionContext }),
      relationshipState: 'ROOT', status: 'NOT_MATERIALIZED', materialized: false, requestedSettings: modelSettings
    },
    run: {
      id: `${requestId}-run`, owner, scope: refinementScope(requestId), sessionId, sessionAccessEpoch: 1, purpose: 'PROMPT_REFINEMENT',
      generationKey: requestId, clientOperationId: `${requestId}-run`, requestedSettings: modelSettings,
      promptArtifactId: `${requestId}-prompt`, outputArtifactId: `${requestId}-output`, diagnosticArtifactId: `${requestId}-diagnostics`
    },
    prompt: 'Refine.', priority: 'TASK_FOREGROUND', queueOperationId: `${requestId}-enqueue`
  });
}

function state(entries: AgentSchedulerQueueEntry[]): AgentRuntimeStoreState {
  const runs = entries.map((entry) => runtimeRun(entry));
  return {
    schemaVersion: AGENT_RUNTIME_STORE_SCHEMA_VERSION,
    revision: 1,
    nextEventOrdinal: 1,
    nextQueueOrdinal: Math.max(0, ...entries.map((entry) => entry.enqueueOrdinal)) + 1,
    shutdownLatched: false,
    servers: [],
    sessions: [],
    runs,
    queueEntries: entries,
    artifacts: [],
    items: [],
    interactions: [],
    planRevisions: [],
    usageSnapshots: [],
    settingsObservations: [],
    subagentObservations: [],
    telemetryRecords: [],
    events: []
  };
}

function runtimeRun(entry: AgentSchedulerQueueEntry): AgentRuntimeRunRecord {
  return {
    id: entry.runId,
    owner: entry.owner,
    scope: entry.scope,
    sessionId: entry.sessionId,
    sessionAccessEpoch: 1,
    purpose: entry.scope.kind === 'TASK' ? 'TASK_IMPLEMENTATION' : 'PROMPT_REFINEMENT',
    generationKey: `${entry.id}-generation`,
    clientOperationId: `${entry.id}-operation`,
    requestFingerprint: 'a'.repeat(64),
    status: 'QUEUED',
    delivery: 'NOT_SENT',
    recoveryState: 'NONE',
    requestedSettings: {},
    promptArtifactId: `${entry.id}-prompt`,
    outputArtifactId: `${entry.id}-output`,
    diagnosticArtifactId: `${entry.id}-diagnostics`,
    attachmentSelection: [],
    recordRevision: 1,
    createdAt: entry.enqueuedAt
  };
}

function queued(
  id: string,
  owner: AgentOwnerScope,
  scope: AgentRunScope,
  enqueueOrdinal: number,
  ageMs: number,
  sessionId = `${id}-session`
): AgentSchedulerQueueEntry {
  return {
    id,
    runId: `${id}-run`,
    clientOperationId: `${id}-enqueue`,
    requestFingerprint: 'b'.repeat(64),
    owner,
    scope,
    sessionId,
    priority: 'TASK_FOREGROUND',
    status: 'QUEUED',
    enqueueOrdinal,
    recordRevision: 1,
    enqueuedAt: new Date(Date.parse(now) - ageMs).toISOString()
  };
}

function taskOwner(taskId: string): AgentOwnerScope {
  return { kind: 'TASK', taskId };
}

function refinementOwner(requestId: string): AgentOwnerScope {
  return { kind: 'PROMPT_REFINEMENT', requestId };
}

function taskScope(taskId: string): AgentRunScope {
  return {
    kind: 'TASK',
    taskId,
    iterationId: `${taskId}-iteration`,
    worktreeId: `${taskId}-worktree`
  };
}

function refinementScope(requestId: string): AgentRunScope {
  return { kind: 'PROMPT_REFINEMENT', requestId };
}
