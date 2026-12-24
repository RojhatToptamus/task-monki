import type {
  ContextSnapshotRecord,
  ContextSnapshotStatus,
  DiscourseAgentJobRecord,
  DiscourseDefaultPolicy,
  DiscourseDeliveryStatus,
  DiscourseJobStatus,
  DiscourseMessageRecord,
  DiscourseResponseWaveRecord,
  DiscourseWavePhase,
  DiscourseWaveOutcome,
  DiscourseWaveSettlementReason,
  DiscourseWaveStatus,
  StructuredDiscourseError
} from '../../shared/discourse';

const CONTEXT_TRANSITIONS: Readonly<Record<ContextSnapshotStatus, readonly ContextSnapshotStatus[]>> = {
  RESOLVING: ['READY', 'PARTIAL', 'BLOCKED'],
  READY: [],
  PARTIAL: [],
  BLOCKED: []
};

const WAVE_TRANSITIONS: Readonly<Record<DiscourseWaveStatus, readonly DiscourseWaveStatus[]>> = {
  PLANNED: ['SNAPSHOTTING', 'STOP_REQUESTED', 'SETTLED'],
  SNAPSHOTTING: ['QUEUED', 'STOP_REQUESTED', 'RECOVERY_REQUIRED', 'SETTLED'],
  QUEUED: ['RUNNING', 'STOP_REQUESTED', 'RECOVERY_REQUIRED', 'SETTLED'],
  RUNNING: ['STOP_REQUESTED', 'RECOVERY_REQUIRED', 'SETTLED'],
  STOP_REQUESTED: ['STOPPING', 'RECOVERY_REQUIRED', 'SETTLED'],
  STOPPING: ['RECOVERY_REQUIRED', 'SETTLED'],
  RECOVERY_REQUIRED: ['RUNNING', 'STOPPING', 'SETTLED'],
  SETTLED: []
};

const JOB_TRANSITIONS: Readonly<Record<DiscourseJobStatus, readonly DiscourseJobStatus[]>> = {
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
};

const DELIVERY_TRANSITIONS: Readonly<
  Record<DiscourseDeliveryStatus, readonly DiscourseDeliveryStatus[]>
> = {
  NOT_SENT: ['SENDING'],
  SENDING: ['ACKNOWLEDGED', 'NOT_DELIVERED', 'AMBIGUOUS'],
  ACKNOWLEDGED: ['TERMINAL'],
  NOT_DELIVERED: [],
  AMBIGUOUS: [],
  TERMINAL: []
};

const TERMINAL_JOB_STATUSES: ReadonlySet<DiscourseJobStatus> = new Set([
  'COMPLETED',
  'FAILED',
  'CANCELED',
  'CONTEXT_STALE'
]);

export function assertContextSnapshotTransition(
  current: ContextSnapshotStatus,
  next: ContextSnapshotStatus
): void {
  assertTransition('context snapshot', current, next, CONTEXT_TRANSITIONS[current]);
}

export function resolveContextSnapshot(
  snapshot: ContextSnapshotRecord,
  status: Exclude<ContextSnapshotStatus, 'RESOLVING'>,
  resolvedAt: string,
  error?: StructuredDiscourseError
): ContextSnapshotRecord {
  assertContextSnapshotRecord(snapshot);
  assertContextSnapshotTransition(snapshot.status, status);
  const { status: _status, resolvedAt: _resolvedAt, error: _error, ...base } = snapshot;
  if (status === 'BLOCKED') {
    if (!error) {
      throw new Error('A blocked context snapshot requires a structured error.');
    }
    const resolved: ContextSnapshotRecord = {
      ...base,
      recordRevision: base.recordRevision + 1,
      status,
      resolvedAt,
      error
    };
    assertContextSnapshotRecord(resolved);
    return resolved;
  }
  if (error) {
    throw new Error('A ready or partial context snapshot cannot carry an error.');
  }
  const resolved: ContextSnapshotRecord = {
    ...base,
    recordRevision: base.recordRevision + 1,
    status,
    resolvedAt
  };
  assertContextSnapshotRecord(resolved);
  return resolved;
}

export function assertContextSnapshotRecord(snapshot: ContextSnapshotRecord): void {
  if (snapshot.budget.sourceCount !== snapshot.sources.length) {
    throw new Error('Context snapshot budget source count does not match its manifest.');
  }
  const linkIds = new Set<string>();
  let hasDegradedOptionalSource = false;
  let hasBlockedRequiredSource = false;
  for (const source of snapshot.sources) {
    if (linkIds.has(source.contextLinkId)) {
      throw new Error('Context snapshot sources must be unique by context link.');
    }
    linkIds.add(source.contextLinkId);
    const filesystemReady =
      source.availability === 'AVAILABLE' &&
      source.accessMode === 'FILESYSTEM_READ' &&
      Boolean(source.generation && source.inspectedAt);
    if (source.accessMode === 'FILESYSTEM_READ' && !filesystemReady) {
      throw new Error('Filesystem context requires available generation evidence.');
    }
    if (!filesystemReady) {
      if (source.required) hasBlockedRequiredSource = true;
      else hasDegradedOptionalSource = true;
    }
  }
  if (snapshot.status === 'READY' && (hasDegradedOptionalSource || hasBlockedRequiredSource)) {
    throw new Error('A ready context snapshot cannot contain degraded sources.');
  }
  if (
    snapshot.status === 'PARTIAL' &&
    (hasBlockedRequiredSource || !hasDegradedOptionalSource)
  ) {
    throw new Error('A partial context snapshot requires only optional degraded sources.');
  }
  if (
    snapshot.status === 'BLOCKED' &&
    !hasBlockedRequiredSource &&
    snapshot.error.code !== 'CONTEXT_TOO_LARGE' &&
    snapshot.error.code !== 'CONTEXT_UNSAFE'
  ) {
    throw new Error('A blocked context snapshot requires blocking source or budget evidence.');
  }
}

export function assertDiscourseWaveTransition(
  current: DiscourseWaveStatus,
  next: DiscourseWaveStatus
): void {
  assertTransition('discourse wave', current, next, WAVE_TRANSITIONS[current]);
}

export function assertDiscourseJobTransition(
  current: DiscourseJobStatus,
  next: DiscourseJobStatus
): void {
  assertTransition('discourse job', current, next, JOB_TRANSITIONS[current]);
}

export function assertDiscourseDeliveryTransition(
  current: DiscourseDeliveryStatus,
  next: DiscourseDeliveryStatus
): void {
  assertTransition('discourse delivery', current, next, DELIVERY_TRANSITIONS[current]);
}

export function reconcileDiscourseDelivery(
  current: DiscourseDeliveryStatus,
  authoritative: 'ACKNOWLEDGED' | 'NOT_DELIVERED' | 'TERMINAL'
): void {
  if (current !== 'AMBIGUOUS') {
    throw new Error('Only ambiguous delivery may use authoritative reconciliation.');
  }
  if (!['ACKNOWLEDGED', 'NOT_DELIVERED', 'TERMINAL'].includes(authoritative)) {
    throw new Error('Invalid authoritative delivery reconciliation.');
  }
}

export function assertDiscourseWaveRecord(record: DiscourseResponseWaveRecord): void {
  assertWaveAssignments(record);
  if (
    record.dispatchGate.status === 'RECONFIRMATION_REQUIRED' &&
    !['PLANNED', 'SETTLED'].includes(record.status)
  ) {
    throw new Error('A wave requiring preview reconfirmation cannot be dispatched.');
  }
  if (record.status === 'SETTLED') {
    if (!record.outcome || !record.settlementReason || !record.settledAt) {
      throw new Error('A settled discourse wave requires an outcome, reason, and settled timestamp.');
    }
    if (record.phase !== 'COMPLETE') {
      throw new Error('A settled discourse wave must use the COMPLETE phase.');
    }
    assertWaveSettlementPair(record.outcome, record.settlementReason);
    return;
  }
  if (record.phase === 'COMPLETE') {
    throw new Error('An active discourse wave cannot use the COMPLETE phase.');
  }
  if (record.outcome || record.settlementReason || record.settledAt) {
    throw new Error('Only a settled discourse wave may carry settlement fields.');
  }
}

export function assertDiscourseJobRecord(record: DiscourseAgentJobRecord): void {
  const terminal = TERMINAL_JOB_STATUSES.has(record.status);
  if (terminal !== Boolean(record.finishedAt)) {
    throw new Error(
      terminal
        ? 'A terminal discourse job requires a finished timestamp.'
        : 'An active discourse job cannot carry a finished timestamp.'
    );
  }
  if (record.status === 'COMPLETED') {
    if (!record.result) {
      throw new Error('A completed discourse job requires a typed result and finished timestamp.');
    }
    if (record.delivery !== 'TERMINAL') {
      throw new Error('A completed discourse job requires terminal provider delivery.');
    }
    if (record.error) {
      throw new Error('A completed discourse job cannot carry a terminal error.');
    }
    if (!record.freshnessAtCompletion) {
      throw new Error('A completed discourse job requires explicit context freshness evidence.');
    }
    if (!record.result.outputMessageId.trim()) {
      throw new Error('A discourse result requires a nonblank output message id.');
    }
    return;
  }
  if (record.freshnessAtCompletion && !terminal) {
    throw new Error('An active discourse job cannot carry completion freshness evidence.');
  }
  if (record.result) {
    throw new Error('Only a completed discourse job may carry a typed result.');
  }
  if (record.status === 'FAILED' && !record.error) {
    throw new Error('A failed discourse job requires a structured error.');
  }
  if (
    (record.status === 'QUEUED' || record.status === 'RESOLVING_CONTEXT') &&
    record.delivery !== 'NOT_SENT'
  ) {
    throw new Error('An undispatched discourse job cannot carry provider delivery evidence.');
  }
  if (record.status === 'RUNNING' && record.delivery !== 'ACKNOWLEDGED') {
    throw new Error('A running discourse job requires acknowledged provider delivery.');
  }
}

export interface DiscourseWaveAggregate {
  status: DiscourseWaveStatus;
  nextPhase?: DiscourseWavePhase;
  outcome?: DiscourseWaveOutcome;
  settlementReason?: DiscourseWaveSettlementReason;
}

export interface DeriveDiscourseWaveAggregateInput {
  wave: DiscourseResponseWaveRecord;
  jobs: readonly DiscourseAgentJobRecord[];
  contextChangedBeforeStart?: boolean;
}

/**
 * Derives parent state solely from durable children and immutable freshness
 * evidence. The scheduler may persist this result, but it must not infer
 * semantic success from provider delivery or free-form text.
 */
export function deriveDiscourseWaveAggregate(
  input: DeriveDiscourseWaveAggregateInput
): DiscourseWaveAggregate {
  const { wave, jobs } = input;
  assertWaveAssignments(wave);
  if (wave.dispatchGate.status === 'RECONFIRMATION_REQUIRED') {
    return { status: 'PLANNED' };
  }
  const participants = new Set<string>();
  for (const job of jobs) {
    if (job.waveId !== wave.id || job.conversationId !== wave.conversationId) {
      throw new Error('A discourse wave cannot aggregate jobs owned by another wave.');
    }
    const plannedAssignment = wave.assignments.find(
      (assignment) =>
        assignment.stableParticipantId === job.assignment.stableParticipantId &&
        assignment.participantRevisionId === job.assignment.participantRevisionId
    );
    if (!plannedAssignment || JSON.stringify(plannedAssignment) !== JSON.stringify(job.assignment)) {
      throw new Error('A discourse job must use an immutable assignment from its wave.');
    }
    assertJobMatchesAssignment(wave, job);
    if (participants.has(job.assignment.stableParticipantId)) {
      throw new Error('A discourse wave cannot create duplicate jobs for one assignment.');
    }
    participants.add(job.assignment.stableParticipantId);
    assertDiscourseJobRecord(job);
    if (job.status === 'COMPLETED' && job.assignment.assignmentRole === 'REVIEWER' &&
        typeof job.result?.requestAuthorResponse !== 'boolean') {
      throw new Error('A completed peer message requires its author-response decision.');
    }
  }

  if (wave.status === 'SETTLED') {
    assertDiscourseWaveRecord(wave);
    return {
      status: 'SETTLED',
      outcome: wave.outcome,
      settlementReason: wave.settlementReason
    };
  }

  const stopRequested = wave.status === 'STOP_REQUESTED' || wave.status === 'STOPPING';
  if (jobs.some((job) => job.status === 'RECOVERY_REQUIRED')) {
    return { status: stopRequested ? 'STOPPING' : 'RECOVERY_REQUIRED' };
  }
  if (
    jobs.some(
      (job) => job.status === 'COMPLETED' && job.freshnessAtCompletion === 'UNKNOWN'
    )
  ) {
    return { status: 'RECOVERY_REQUIRED' };
  }

  const activeJobs = jobs.filter((job) => !TERMINAL_JOB_STATUSES.has(job.status));
  if (stopRequested) {
    if (activeJobs.length > 0) {
      return { status: 'STOPPING' };
    }
    if (wave.requestedStopReason === 'TIME_LIMIT') return settled('PARTIAL', 'TIME_LIMIT');
    return hasUsableContribution(jobs)
      ? settled('PARTIAL', 'STOPPED')
      : settled('CANCELED', 'USER_CANCELED');
  }

  if (input.contextChangedBeforeStart) {
    return settled('STALE', 'CONTEXT_CHANGED');
  }

  if (activeJobs.length > 0) {
    return {
      status: jobs.some((job) => job.status !== 'QUEUED') ? 'RUNNING' : 'QUEUED'
    };
  }

  if (jobs.length === 0) {
    return wave.status === 'PLANNED' || wave.status === 'SNAPSHOTTING'
      ? { status: wave.status }
      : settled('FAILED', 'FAILED');
  }

  if (jobs.some((job) => jobContextChanged(job))) return settled('STALE', 'CONTEXT_CHANGED');
  if (jobs.some((job) => job.status !== 'COMPLETED')) return settled(hasUsableContribution(jobs) ? 'PARTIAL' : 'NO_RESPONSE', 'FAILED');
  const peer = jobs.find((job) => job.assignment.assignmentRole === 'REVIEWER');
  if (peer?.result?.requestAuthorResponse === true && !jobs.some((job) => job.assignment.assignmentRole === 'PRIMARY')) {
    return { status: 'RUNNING', nextPhase: 'ANSWER' };
  }
  return settled('COMPLETE', 'COMPLETED');
}

export function resolveDiscourseIdempotency(input: {
  existingOperation?: { clientOperationId: string; requestFingerprint: string };
  clientOperationId: string;
  requestFingerprint: string;
}): 'NEW' | 'REPLAY' {
  if (!input.existingOperation) return 'NEW';
  if (input.existingOperation.clientOperationId !== input.clientOperationId) return 'NEW';
  if (input.existingOperation.requestFingerprint !== input.requestFingerprint) {
    throw new Error('REQUEST_CONFLICT: the client operation id was reused with different content.');
  }
  return 'REPLAY';
}

export function assertDiscourseMessageAppend(input: {
  conversationId: string;
  latestOrdinal: number;
  existingMessages?: readonly DiscourseMessageRecord[];
  findExistingMessage?: (messageId: string) => DiscourseMessageRecord | undefined;
  message: DiscourseMessageRecord;
}): void {
  const { message } = input;
  const findExistingMessage =
    input.findExistingMessage ??
    ((messageId: string) =>
      input.existingMessages?.find((candidate) => candidate.id === messageId));
  if (message.conversationId !== input.conversationId) {
    throw new Error('A discourse message cannot cross conversation ownership.');
  }
  if (message.ordinal !== input.latestOrdinal + 1) {
    throw new Error('A discourse message must append at the next durable ordinal.');
  }
  if (message.author.kind === 'USER') {
    if (!message.clientMessageId || !message.requestFingerprint) {
      throw new Error('A user discourse message requires idempotency evidence.');
    }
  } else if (message.clientMessageId || message.requestFingerprint) {
    throw new Error('Only a user discourse message may carry client idempotency evidence.');
  }
  if (message.replyToMessageId) {
    const target = findExistingMessage(message.replyToMessageId);
    if (!target || target.conversationId !== input.conversationId) {
      throw new Error('A discourse reply requires an existing message in the same conversation.');
    }
  }
  if (message.supersedesMessageId) {
    const target = findExistingMessage(message.supersedesMessageId);
    if (!target || target.conversationId !== input.conversationId) {
      throw new Error('A discourse correction requires an existing message in the same conversation.');
    }
    if (target.author.kind !== message.author.kind) {
      throw new Error('A discourse correction cannot change the author kind.');
    }
    if (
      target.author.kind === 'AGENT' &&
      message.author.kind === 'AGENT' &&
      target.author.stableParticipantId !== message.author.stableParticipantId
    ) {
      throw new Error('A discourse correction cannot change the agent identity.');
    }
  }
}

function hasUsableContribution(jobs: readonly DiscourseAgentJobRecord[]): boolean {
  return jobs.some((job) => job.status === 'COMPLETED' && Boolean(job.result?.outputMessageId));
}

function jobContextChanged(job: DiscourseAgentJobRecord): boolean {
  return job.freshnessAtCompletion === 'CHANGED_DURING_JOB';
}

/** Chat asks one agent, or a peer whose answer returns to the author. */
export function assertDiscourseRoster(policy: DiscourseDefaultPolicy, participantCount: number): void {
  const valid = policy === 'NONE' ? participantCount === 0 : participantCount >= 1 && participantCount <= 2;
  if (!valid) throw new Error('The Discourse roster is incomplete.');
}

function assertWaveAssignments(wave: DiscourseResponseWaveRecord): void {
  const [author, peer] = wave.assignments;
  assertDiscourseRoster('CHAT', wave.assignments.length);
  if (author!.assignmentRole !== 'PRIMARY' || (peer && peer.assignmentRole !== 'REVIEWER')) {
    throw new Error('Chat requires one author and at most one peer.');
  }
  if (author!.stableParticipantId === peer?.stableParticipantId) {
    throw new Error('A discourse wave cannot assign the same participant twice.');
  }
}

/** The peer works first, and the author answers after it. */
function assertJobMatchesAssignment(wave: DiscourseResponseWaveRecord, job: DiscourseAgentJobRecord): void {
  const phase = job.assignment.assignmentRole === 'PRIMARY' && wave.assignments.length === 2 ? 2 : 1;
  if (job.phase !== phase) throw new Error('A discourse job does not match its place in the response.');
}

function assertWaveSettlementPair(
  outcome: DiscourseWaveOutcome,
  reason: DiscourseWaveSettlementReason
): void {
  const allowed: Readonly<Record<DiscourseWaveOutcome, readonly DiscourseWaveSettlementReason[]>> = {
    COMPLETE: ['COMPLETED'],
    PARTIAL: ['FAILED', 'STOPPED', 'SUPERSEDED', 'TIME_LIMIT'],
    NO_RESPONSE: ['FAILED'],
    CANCELED: ['USER_CANCELED', 'STOPPED', 'SUPERSEDED'],
    STALE: ['CONTEXT_CHANGED'],
    FAILED: ['FAILED']
  };
  if (!allowed[outcome].includes(reason)) {
    throw new Error(`Invalid discourse wave settlement: ${outcome} / ${reason}`);
  }
}

function settled(
  outcome: DiscourseWaveOutcome,
  settlementReason: DiscourseWaveSettlementReason
): DiscourseWaveAggregate {
  return { status: 'SETTLED', outcome, settlementReason };
}

function assertTransition<T extends string>(
  label: string,
  current: T,
  next: T,
  allowed: readonly T[]
): void {
  if (!allowed.includes(next)) {
    throw new Error(`Invalid ${label} transition: ${current} -> ${next}`);
  }
}
