import { describe, expect, it } from 'vitest';
import type {
  AgentAssignmentSnapshot,
  ContextSnapshotRecord,
  DiscourseAgentJobRecord,
  DiscourseConversationAggregateRecord,
  DiscourseMessageRecord
} from '../../shared/discourse';
import {
  assembleDiscoursePrompt,
  buildDiscoursePrompt
} from './DiscoursePromptBuilder';

describe('DiscoursePromptBuilder', () => {
  it('gives the peer the exact answer without exposing messages outside its selected context', () => {
    const assignment = assignmentFor('builtin.skeptic', 'reviewer-1', 'Skeptic', 'REVIEWER');
    const job = jobFor(assignment, ['lead-message'], ['trigger', 'lead-message']);
    const prompt = buildDiscoursePrompt({
      aggregate: aggregateFor(job),
      job,
      snapshot: snapshotFor([1]),
      messages: [
        messageFor('trigger', 1, 'Question', { kind: 'USER' }),
        messageFor('lead-message', 2, 'Lead answer', agentAuthor('lead-1', 'Lead')),
        messageFor('peer-review', 3, 'Poisoned peer review', agentAuthor('reviewer-2', 'Verifier'))
      ]
    });

    expect(prompt).toContain('Target message ids: lead-message');
    expect(prompt).toContain('Lead answer');
    expect(prompt).not.toContain('Poisoned peer review');
    expect(prompt).toContain('requestAuthorResponse');
    expect(prompt.match(/Do not modify files\./g)).toHaveLength(1);
  });

  it('keeps the recent snapshot within the background transcript count', () => {
    const assignment = assignmentFor('builtin.skeptic', 'reviewer-1', 'Skeptic', 'REVIEWER');
    const job = jobFor(assignment, ['lead-message'], ['trigger', 'lead-message']);
    const history = Array.from({ length: 79 }, (_, index) =>
      messageFor(`history-${index + 1}`, index + 1, `History ${index + 1}`, { kind: 'USER' })
    );
    const trigger = messageFor('trigger', 80, 'Current question', { kind: 'USER' });
    const lead = messageFor('lead-message', 81, 'Lead answer', agentAuthor('lead-1', 'Lead'));
    const assembly = assembleDiscoursePrompt({
      aggregate: aggregateFor(job),
      job,
      snapshot: snapshotFor(Array.from({ length: 80 }, (_, index) => index + 1)),
      messages: [...history, trigger, lead]
    });

    expect(assembly.budgetSections.transcript.messageCount).toBe(79);
    expect(assembly.budgetSections.humanMessage.bytes).toBe(
      Buffer.byteLength(trigger.body, 'utf8')
    );
    expect(assembly.budgetSections.exactTargets.bytes).toBe(
      Buffer.byteLength(lead.body, 'utf8')
    );
    expect(totalBudgetBytes(assembly.budgetSections)).toBe(
      Buffer.byteLength(assembly.prompt, 'utf8')
    );
  });
});

function totalBudgetBytes(
  sections: ReturnType<typeof assembleDiscoursePrompt>['budgetSections']
): number {
  return sections.systemAndRole.bytes +
    sections.humanMessage.bytes +
    sections.exactTargets.bytes +
    sections.contextReferences.reduce((total, reference) => total + reference.bytes, 0) +
    sections.transcript.bytes +
    sections.phaseVisibleOutputs.bytes;
}

function assignmentFor(
  agentProfileId: AgentAssignmentSnapshot['agentProfileId'],
  stableParticipantId: string,
  displayNameSnapshot: string,
  assignmentRole: AgentAssignmentSnapshot['assignmentRole']
): AgentAssignmentSnapshot {
  return {
    stableParticipantId,
    participantRevisionId: `${stableParticipantId}-revision`,
    agentProfileId,
    profileRevision: 1,
    displayNameSnapshot,
    runtimeId: 'codex',
    model: 'gpt-test',
    modelProvider: 'openai',
    configuredRole: 'GENERAL',
    roleContractVersion: 4,
    roleContractHash: 'a'.repeat(64),
    assignmentRole
  };
}

function jobFor(
  assignment: AgentAssignmentSnapshot,
  targetMessageIds: string[],
  visibleMessageIds: string[]
): DiscourseAgentJobRecord {
  return {
    id: 'answer-job',
    conversationId: 'conversation-1',
    waveId: 'wave-1',
    assignment,
    phase: 1,
    targetMessageIds,
    visibleMessageIds,
    contextSnapshotId: 'snapshot-1',
    attemptId: 'attempt-1',
    generationKey: 'answer-generation',
    recordRevision: 1,
    status: 'QUEUED',
    delivery: 'NOT_SENT',
    createdAt: '2026-07-13T00:00:00.000Z'
  };
}

function aggregateFor(job: DiscourseAgentJobRecord): DiscourseConversationAggregateRecord {
  return {
    conversation: {
      id: 'conversation-1',
      title: 'Prompt isolation test',
      status: 'OPEN',
      defaultPolicy: 'CHAT',
      participantIds: [],
      recordRevision: 1,
      latestOrdinal: 3,
      readOrdinal: 0,
      createdAt: '2026-07-13T00:00:00.000Z',
      updatedAt: '2026-07-13T00:00:00.000Z'
    },
    participants: [],
    participantRevisions: [],
    acceptedSends: [],
    contextLinks: [],
    contextRevisions: [],
    contextSnapshots: [],
    waves: [{
      id: 'wave-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'trigger',
      assignments: [],
      sourceMessageIds: ['trigger'],
      plannedContextRevisionId: 'context-revision-1',
      contextSnapshotId: 'snapshot-1',
      attempt: 1,
      recordRevision: 1,
      status: 'RUNNING',
      phase: 'ANSWER',
      clientOperationId: 'wave-operation',
      requestFingerprint: 'b'.repeat(64),
      dispatchGate: { status: 'READY', previewFingerprint: 'preview', confirmedAtRevision: 1 },
      createdAt: '2026-07-13T00:00:00.000Z'
    }],
    jobs: [job],
    drafts: [],
    latestEventSequence: 1
  };
}

function snapshotFor(transcriptOrdinals: number[]): ContextSnapshotRecord {
  return {
    id: 'snapshot-1',
    conversationId: 'conversation-1',
    waveId: 'wave-1',
    contextRevisionId: 'context-revision-1',
    recordRevision: 1,
    status: 'READY',
    sources: [],
    transcriptOrdinals,
    attachmentIds: [],
    budget: { inputBytes: 1, estimatedInputTokens: 1, reservedOutputTokens: 1, sourceCount: 0 },
    exclusions: [],
    contextSchemaVersion: 1,
    promptPolicyVersion: 1,
    createdAt: '2026-07-13T00:00:00.000Z',
    resolvedAt: '2026-07-13T00:00:00.000Z'
  };
}

function messageFor(
  id: string,
  ordinal: number,
  body: string,
  author: DiscourseMessageRecord['author']
): DiscourseMessageRecord {
  return {
    id,
    conversationId: 'conversation-1',
    ordinal,
    author,
    body,
    status: 'VISIBLE',
    sourceMessageIds: [],
    createdAt: '2026-07-13T00:00:00.000Z'
  };
}

function agentAuthor(stableParticipantId: string, displayNameSnapshot: string) {
  return {
    kind: 'AGENT' as const,
    stableParticipantId,
    participantRevisionId: `${stableParticipantId}-revision`,
    displayNameSnapshot
  };
}
