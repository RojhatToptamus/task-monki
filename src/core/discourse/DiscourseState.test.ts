import { describe, expect, it } from 'vitest';
import type {
  AgentAssignmentSnapshot,
  ContextSnapshotRecord,
  DiscourseAgentJobRecord,
  DiscourseDeliveryStatus,
  DiscourseJobResult,
  DiscourseJobStatus,
  DiscourseMessageRecord,
  DiscourseResponseWaveRecord,
  DiscourseWaveStatus
} from '../../shared/discourse';
import {
  assertContextSnapshotTransition,
  assertContextSnapshotRecord,
  assertDiscourseDeliveryTransition,
  assertDiscourseJobRecord,
  assertDiscourseJobTransition,
  assertDiscourseWaveRecord,
  assertDiscourseWaveTransition,
  deriveDiscourseWaveAggregate,
  reconcileDiscourseDelivery,
  resolveContextSnapshot,
  resolveDiscourseIdempotency,
  assertDiscourseMessageAppend
} from './DiscourseState';
import { discourseDeadline, discourseTimeExpired } from './DiscourseResponses';

describe('discourse state transitions', () => {
  it('keeps a Chat deadline tied to the persisted start across restart and author handoff', () => {
    const response = { ...wave(), startedAt: '2026-09-14T10:00:00.000Z' };
    expect(discourseDeadline(response)).toBe(Date.parse('2026-09-14T10:20:00.000Z'));
    expect(discourseTimeExpired(response, '2026-09-14T10:19:59.999Z')).toBe(false);
    expect(discourseTimeExpired({ ...response, phase: 'ANSWER' }, '2026-09-14T10:20:00.000Z')).toBe(true);
    expect(discourseDeadline({ ...response, startedAt: undefined })).toBeUndefined();
  });

  it('enumerates every context snapshot transition and keeps resolved snapshots immutable', () => {
    const states = ['RESOLVING', 'READY', 'PARTIAL', 'BLOCKED'] as const;
    const allowed = {
      RESOLVING: ['READY', 'PARTIAL', 'BLOCKED'],
      READY: [],
      PARTIAL: [],
      BLOCKED: []
    } satisfies Record<(typeof states)[number], readonly (typeof states)[number][]>;

    expectTransitionMatrix(states, allowed, assertContextSnapshotTransition);

    const snapshot = contextSnapshot();
    const resolved = resolveContextSnapshot(snapshot, 'READY', '2026-07-13T10:01:00.000Z');
    expect(resolved).toMatchObject({
      status: 'READY',
      recordRevision: 2,
      sources: snapshot.sources
    });
    expect(snapshot.status).toBe('RESOLVING');
    expect(snapshot).not.toHaveProperty('resolvedAt');
    expect(() => resolveContextSnapshot(resolved, 'PARTIAL', 'later')).toThrow(
      'Invalid context snapshot transition'
    );
  });

  it('enumerates every response-wave transition', () => {
    const states = [
      'PLANNED',
      'SNAPSHOTTING',
      'QUEUED',
      'RUNNING',
      'STOP_REQUESTED',
      'STOPPING',
      'RECOVERY_REQUIRED',
      'SETTLED'
    ] as const;
    const allowed = {
      PLANNED: ['SNAPSHOTTING', 'STOP_REQUESTED', 'SETTLED'],
      SNAPSHOTTING: ['QUEUED', 'STOP_REQUESTED', 'RECOVERY_REQUIRED', 'SETTLED'],
      QUEUED: ['RUNNING', 'STOP_REQUESTED', 'RECOVERY_REQUIRED', 'SETTLED'],
      RUNNING: ['STOP_REQUESTED', 'RECOVERY_REQUIRED', 'SETTLED'],
      STOP_REQUESTED: ['STOPPING', 'RECOVERY_REQUIRED', 'SETTLED'],
      STOPPING: ['RECOVERY_REQUIRED', 'SETTLED'],
      RECOVERY_REQUIRED: ['RUNNING', 'STOPPING', 'SETTLED'],
      SETTLED: []
    } satisfies Record<DiscourseWaveStatus, readonly DiscourseWaveStatus[]>;

    expectTransitionMatrix(states, allowed, assertDiscourseWaveTransition);
  });

  it('enumerates every agent-job transition without a waiting-for-input state', () => {
    const states = [
      'QUEUED',
      'RESOLVING_CONTEXT',
      'STARTING',
      'RUNNING',
      'CANCEL_REQUESTED',
      'RECOVERY_REQUIRED',
      'COMPLETED',
      'FAILED',
      'CANCELED',
      'CONTEXT_STALE'
    ] as const;
    const allowed = {
      QUEUED: ['RESOLVING_CONTEXT', 'RECOVERY_REQUIRED', 'CANCELED'],
      RESOLVING_CONTEXT: [
        'STARTING',
        'CANCEL_REQUESTED',
        'RECOVERY_REQUIRED',
        'FAILED',
        'CONTEXT_STALE'
      ],
      STARTING: ['RUNNING', 'CANCEL_REQUESTED', 'RECOVERY_REQUIRED', 'FAILED', 'CONTEXT_STALE'],
      RUNNING: [
        'CANCEL_REQUESTED',
        'RECOVERY_REQUIRED',
        'COMPLETED',
        'FAILED',
        'CONTEXT_STALE'
      ],
      CANCEL_REQUESTED: ['RECOVERY_REQUIRED', 'COMPLETED', 'CANCELED'],
      RECOVERY_REQUIRED: ['CANCEL_REQUESTED', 'COMPLETED', 'FAILED', 'CANCELED'],
      COMPLETED: [],
      FAILED: [],
      CANCELED: [],
      CONTEXT_STALE: []
    } satisfies Record<DiscourseJobStatus, readonly DiscourseJobStatus[]>;

    expectTransitionMatrix(states, allowed, assertDiscourseJobTransition);
  });

  it('enumerates provider delivery transitions and permits only explicit ambiguous reconciliation', () => {
    const states = [
      'NOT_SENT',
      'SENDING',
      'ACKNOWLEDGED',
      'NOT_DELIVERED',
      'AMBIGUOUS',
      'TERMINAL'
    ] as const;
    const allowed = {
      NOT_SENT: ['SENDING'],
      SENDING: ['ACKNOWLEDGED', 'NOT_DELIVERED', 'AMBIGUOUS'],
      ACKNOWLEDGED: ['TERMINAL'],
      NOT_DELIVERED: [],
      AMBIGUOUS: [],
      TERMINAL: []
    } satisfies Record<DiscourseDeliveryStatus, readonly DiscourseDeliveryStatus[]>;

    expectTransitionMatrix(states, allowed, assertDiscourseDeliveryTransition);
    expect(() => reconcileDiscourseDelivery('AMBIGUOUS', 'ACKNOWLEDGED')).not.toThrow();
    expect(() => reconcileDiscourseDelivery('SENDING', 'ACKNOWLEDGED')).toThrow(
      'Only ambiguous delivery'
    );
  });
});

describe('discourse record invariants', () => {
  it('requires complete settlement evidence only on settled waves', () => {
    expect(() =>
      assertDiscourseWaveRecord({
        ...wave(),
        status: 'SETTLED',
        phase: 'COMPLETE',
        outcome: 'COMPLETE',
        settlementReason: 'COMPLETED',
        settledAt: '2026-07-13T10:02:00.000Z'
      })
    ).not.toThrow();
    expect(() =>
      assertDiscourseWaveRecord({ ...wave(), outcome: 'COMPLETE' })
    ).toThrow('Only a settled discourse wave');
    expect(() =>
      assertDiscourseWaveRecord({
        ...wave(),
        status: 'SETTLED',
        outcome: 'COMPLETE'
      })
    ).toThrow('requires an outcome');
    expect(() =>
      assertDiscourseWaveRecord({
        ...wave(),
        status: 'SETTLED',
        phase: 'COMPLETE',
        outcome: 'COMPLETE',
        settlementReason: 'FAILED',
        settledAt: '2026-07-13T10:02:00.000Z'
      })
    ).toThrow('Invalid discourse wave settlement');
    expect(() =>
      assertDiscourseWaveRecord({ ...wave(), phase: 'COMPLETE' })
    ).toThrow('active discourse wave');
  });

  it('allows a result only on a completed job, with the message it wrote', () => {
    expect(() => assertDiscourseJobRecord(answerJob())).not.toThrow();
    expect(() => assertDiscourseJobRecord(job('lead', 'RUNNING', { outputMessageId: 'message-lead' })))
      .toThrow('Only a completed discourse job');
    expect(() => assertDiscourseJobRecord(job('lead', 'COMPLETED', { outputMessageId: '   ' })))
      .toThrow('nonblank output');
  });

  it('takes one author and at most one peer, each once', () => {
    const [author, peer] = checkedWave().assignments;
    for (const assignments of [
      [],
      [peer!],
      [author!, author!],
      [author!, { ...peer!, stableParticipantId: author!.stableParticipantId }],
      [author!, peer!, assignment('third', 'REVIEWER')]
    ]) {
      expect(() => assertDiscourseWaveRecord({ ...wave(), assignments })).toThrow();
    }
    expect(() => assertDiscourseWaveRecord(checkedWave())).not.toThrow();
  });

  it('validates immutable context resolution manifests before they become usable', () => {
    const optionalMetadata = {
      ...contextSnapshot(),
      sources: [
        {
          contextLinkId: 'context-link-1',
          entityKind: 'REPOSITORY' as const,
          entityId: 'repository-1',
          labelSnapshot: 'Repository',
          required: false,
          availability: 'AVAILABLE' as const,
          accessMode: 'METADATA_ONLY' as const,
          exclusionReasons: ['Secondary roots are metadata-only.']
        }
      ],
      budget: {
        ...contextSnapshot().budget,
        sourceCount: 1
      }
    };
    expect(
      resolveContextSnapshot(optionalMetadata, 'PARTIAL', '2026-07-13T10:01:00.000Z')
        .status
    ).toBe('PARTIAL');
    expect(() =>
      assertContextSnapshotRecord({
        ...contextSnapshot(),
        sources: [optionalMetadata.sources[0]!, optionalMetadata.sources[0]!],
        budget: { ...contextSnapshot().budget, sourceCount: 2 }
      })
    ).toThrow('unique by context link');

    const requiredMissing = {
      ...optionalMetadata,
      sources: [{ ...optionalMetadata.sources[0]!, required: true }]
    };
    expect(() =>
      resolveContextSnapshot(requiredMissing, 'PARTIAL', '2026-07-13T10:01:00.000Z')
    ).toThrow('only optional degraded');
    expect(
      resolveContextSnapshot(
        requiredMissing,
        'BLOCKED',
        '2026-07-13T10:01:00.000Z',
        {
          code: 'CONTEXT_UNAVAILABLE',
          message: 'Required repository is unavailable.',
          category: 'CONTEXT',
          retryable: true
        }
      ).status
    ).toBe('BLOCKED');
  });

  it('replays only an identical client operation and rejects key reuse with changed content', () => {
    expect(
      resolveDiscourseIdempotency({
        clientOperationId: 'operation-1',
        requestFingerprint: 'fingerprint-1'
      })
    ).toBe('NEW');
    expect(
      resolveDiscourseIdempotency({
        existingOperation: {
          clientOperationId: 'operation-1',
          requestFingerprint: 'fingerprint-1'
        },
        clientOperationId: 'operation-1',
        requestFingerprint: 'fingerprint-1'
      })
    ).toBe('REPLAY');
    expect(() =>
      resolveDiscourseIdempotency({
        existingOperation: {
          clientOperationId: 'operation-1',
          requestFingerprint: 'fingerprint-1'
        },
        clientOperationId: 'operation-1',
        requestFingerprint: 'fingerprint-changed'
      })
    ).toThrow('REQUEST_CONFLICT');
  });

  it('enforces append-only ordinals, exact reply links, and same-author corrections', () => {
    const root = message('message-1', 1);
    const reply = message('message-2', 2, { replyToMessageId: root.id });
    expect(() =>
      assertDiscourseMessageAppend({
        conversationId: 'conversation-1',
        latestOrdinal: 1,
        existingMessages: [root],
        message: reply
      })
    ).not.toThrow();
    expect(() =>
      assertDiscourseMessageAppend({
        conversationId: 'conversation-1',
        latestOrdinal: 2,
        existingMessages: [root, reply],
        message: message('message-3', 3, { replyToMessageId: reply.id })
      })
    ).not.toThrow();
    expect(() =>
      assertDiscourseMessageAppend({
        conversationId: 'conversation-1',
        latestOrdinal: 1,
        existingMessages: [root],
        message: {
          ...message('message-agent', 2, { supersedesMessageId: root.id }),
          author: {
            kind: 'AGENT',
            stableParticipantId: 'lead',
            participantRevisionId: 'revision-lead',
            displayNameSnapshot: 'Lead'
          },
          clientMessageId: undefined,
          requestFingerprint: undefined
        }
      })
    ).toThrow('cannot change the author kind');
  });
});

describe('discourse wave aggregation', () => {
  it('makes any child recovery requirement authoritative for the parent', () => {
    expect(
      deriveDiscourseWaveAggregate({
        wave: wave(),
        jobs: [job('lead', 'RECOVERY_REQUIRED')]
      })
    ).toEqual({ status: 'RECOVERY_REQUIRED' });
    expect(
      deriveDiscourseWaveAggregate({
        wave: { ...wave(), status: 'STOPPING' },
        jobs: [job('lead', 'RECOVERY_REQUIRED')]
      })
    ).toEqual({ status: 'STOPPING' });
  });

  it('blocks downstream work when terminal freshness cannot be inspected', () => {
    expect(
      deriveDiscourseWaveAggregate({
        wave: wave(),
        jobs: [{ ...answerJob(), freshnessAtCompletion: 'UNKNOWN' }]
      })
    ).toEqual({ status: 'RECOVERY_REQUIRED' });
  });

  it('preserves a completion that wins a cancel race but starts no downstream work', () => {
    expect(
      deriveDiscourseWaveAggregate({
        wave: { ...wave(), status: 'STOP_REQUESTED' },
        jobs: [answerJob()]
      })
    ).toEqual({ status: 'SETTLED', outcome: 'PARTIAL', settlementReason: 'STOPPED' });
    expect(
      deriveDiscourseWaveAggregate({
        wave: { ...wave(), status: 'STOP_REQUESTED' },
        jobs: [job('lead', 'CANCELED')]
      })
    ).toEqual({
      status: 'SETTLED',
      outcome: 'CANCELED',
      settlementReason: 'USER_CANCELED'
    });
  });

  it('settles stale before dispatch without treating it as an agent failure', () => {
    expect(
      deriveDiscourseWaveAggregate({
        wave: wave(),
        jobs: [job('lead', 'QUEUED')],
        contextChangedBeforeStart: true
      })
    ).toEqual({
      status: 'SETTLED',
      outcome: 'STALE',
      settlementReason: 'CONTEXT_CHANGED'
    });
  });

  it('hands a peer check to its author only when the peer asks for a response', () => {
    const peerJob = (requestAuthorResponse?: boolean): DiscourseAgentJobRecord => ({
      ...answerJob('peer'),
      assignment: assignment('peer', 'REVIEWER'),
      result: { outputMessageId: 'message-peer', ...(requestAuthorResponse === undefined ? {} : { requestAuthorResponse }) }
    });
    const reply = { ...answerJob(), phase: 2 };
    const derive = (...jobs: DiscourseAgentJobRecord[]) => deriveDiscourseWaveAggregate({ wave: checkedWave(), jobs });

    expect(derive(peerJob(true))).toEqual({ status: 'RUNNING', nextPhase: 'ANSWER' });
    expect(derive(peerJob(false))).toEqual({ status: 'SETTLED', outcome: 'COMPLETE', settlementReason: 'COMPLETED' });
    expect(derive(peerJob(true), reply)).toEqual({ status: 'SETTLED', outcome: 'COMPLETE', settlementReason: 'COMPLETED' });
    expect(derive(peerJob(true), { ...job('lead', 'FAILED'), phase: 2 }))
      .toEqual({ status: 'SETTLED', outcome: 'PARTIAL', settlementReason: 'FAILED' });
    expect(() => derive(peerJob())).toThrow('author-response decision');
    expect(() => derive(peerJob(true), answerJob())).toThrow('its place in the response');
  });

  it('rejects rogue and duplicate jobs', () => {
    expect(() => deriveDiscourseWaveAggregate({ wave: wave(), jobs: [answerJob('rogue')] }))
      .toThrow('immutable assignment');
    expect(() => deriveDiscourseWaveAggregate({
      wave: wave(),
      jobs: [answerJob(), { ...answerJob(), id: 'job-lead-duplicate' }]
    })).toThrow('duplicate jobs');
  });

  it('preserves an answer whose context changed during execution', () => {
    expect(
      deriveDiscourseWaveAggregate({
        wave: wave(),
        jobs: [{ ...answerJob(), freshnessAtCompletion: 'CHANGED_DURING_JOB' }]
      })
    ).toEqual({
      status: 'SETTLED',
      outcome: 'STALE',
      settlementReason: 'CONTEXT_CHANGED'
    });
  });
});

function expectTransitionMatrix<T extends string>(
  states: readonly T[],
  allowed: Readonly<Record<T, readonly T[]>>,
  assertTransition: (current: T, next: T) => void
): void {
  for (const current of states) {
    for (const next of states) {
      if (allowed[current].includes(next)) {
        expect(() => assertTransition(current, next), `${current} -> ${next}`).not.toThrow();
      } else {
        expect(() => assertTransition(current, next), `${current} -> ${next}`).toThrow('Invalid');
      }
    }
  }
}

function wave(): DiscourseResponseWaveRecord {
  return {
    id: 'wave-1',
    conversationId: 'conversation-1',
    triggerMessageId: 'message-user',
    assignments: [assignment('lead', 'PRIMARY')],
    sourceMessageIds: ['message-user'],
    plannedContextRevisionId: 'context-revision-1',
    contextSnapshotId: 'context-snapshot-1',
    attempt: 1,
    recordRevision: 1,
    status: 'RUNNING',
    phase: 'ANSWER',
    clientOperationId: 'operation-1',
    requestFingerprint: 'fingerprint-1',
    dispatchGate: {
      status: 'READY',
      previewFingerprint: 'preview-fingerprint-1',
      confirmedAtRevision: 1
    },
    createdAt: '2026-07-13T10:00:00.000Z'
  };
}

/** A wave in which a peer checks the author's answer. */
function checkedWave(): DiscourseResponseWaveRecord {
  return { ...wave(), assignments: [assignment('lead', 'PRIMARY'), assignment('peer', 'REVIEWER')] };
}

function assignment(
  id: string,
  assignmentRole: AgentAssignmentSnapshot['assignmentRole']
): AgentAssignmentSnapshot {
  return {
    stableParticipantId: id,
    participantRevisionId: `revision-${id}`,
    agentProfileId: `profile-${id}`,
    profileRevision: 1,
    displayNameSnapshot: id,
    runtimeId: 'codex',
    model: 'gpt-test',
    modelProvider: 'openai',
    configuredRole: 'GENERAL',
    roleContractVersion: 1,
    roleContractHash: 'role-contract-hash',
    assignmentRole
  };
}

function job(
  id: string,
  status: DiscourseJobStatus,
  result?: DiscourseJobResult
): DiscourseAgentJobRecord {
  const terminal = ['COMPLETED', 'FAILED', 'CANCELED', 'CONTEXT_STALE'].includes(status);
  return {
    id: `job-${id}`,
    conversationId: 'conversation-1',
    waveId: 'wave-1',
    assignment: assignment(id, 'PRIMARY'),
    phase: 1,
    targetMessageIds: [],
    visibleMessageIds: ['message-user'],
    contextSnapshotId: 'context-snapshot-1',
    attemptId: `attempt-${id}`,
    generationKey: `generation-${id}`,
    recordRevision: 1,
    status,
    delivery:
      status === 'COMPLETED'
        ? 'TERMINAL'
        : status === 'RUNNING' || status === 'CANCEL_REQUESTED'
          ? 'ACKNOWLEDGED'
          : status === 'STARTING'
            ? 'SENDING'
            : status === 'RECOVERY_REQUIRED'
              ? 'AMBIGUOUS'
              : 'NOT_SENT',
    result,
    ...(status === 'COMPLETED'
      ? { freshnessAtCompletion: 'FRESH' as const }
      : {}),
    ...(status === 'FAILED'
      ? {
          error: {
            code: 'INTERNAL_FAILURE' as const,
            message: 'The test job failed.',
            category: 'INTERNAL' as const,
            retryable: false
          }
        }
      : {}),
    createdAt: '2026-07-13T10:00:00.000Z',
    finishedAt:
      terminal
        ? '2026-07-13T10:01:00.000Z'
        : undefined
  };
}

function answerJob(id = 'lead'): DiscourseAgentJobRecord {
  return job(id, 'COMPLETED', {
    outputMessageId: `message-${id}`
  });
}

function contextSnapshot(): ContextSnapshotRecord {
  return {
    id: 'context-snapshot-1',
    conversationId: 'conversation-1',
    waveId: 'wave-1',
    contextRevisionId: 'context-revision-1',
    recordRevision: 1,
    status: 'RESOLVING',
    sources: [],
    transcriptOrdinals: [1],
    attachmentIds: [],
    budget: {
      inputBytes: 100,
      estimatedInputTokens: 25,
      reservedOutputTokens: 1000,
      sourceCount: 0
    },
    exclusions: [],
    contextSchemaVersion: 1,
    promptPolicyVersion: 1,
    createdAt: '2026-07-13T10:00:00.000Z'
  };
}

function message(
  id: string,
  ordinal: number,
  overrides: Partial<DiscourseMessageRecord> = {}
): DiscourseMessageRecord {
  return {
    id,
    conversationId: 'conversation-1',
    ordinal,
    author: { kind: 'USER' },
    body: 'Message body',
    status: 'VISIBLE',
    sourceMessageIds: [],
    clientMessageId: `client-${id}`,
    requestFingerprint: `fingerprint-${id}`,
    createdAt: '2026-07-13T10:00:00.000Z',
    ...overrides
  };
}
