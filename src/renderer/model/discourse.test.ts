import { describe, expect, it } from 'vitest';
import type {
  DiscourseAgentJobRecord,
  DiscourseConversationAggregateRecord,
  DiscourseDraftRecord,
  DiscourseMessageRecord,
  DiscourseMentionCatalogSnapshot,
  DiscourseResponseWaveRecord
} from '../../shared/discourse';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import {
  CODEX_RUNTIME_DESCRIPTOR,
  codexCapabilities
} from '../../core/agent/codex/codexCapabilities';
import {
  composerTokensFromDraft,
  canDeleteAbandonedDiscourseShell,
  currentPinnedContext,
  currentDiscourseParticipantRevisions,
  defaultDiscourseAgentSelection,
  discourseAcceptedSendForClientMessage,
  discourseAgentSelectionFromCurrentRevision,
  discourseClientMessageWasPersisted,
  discourseConversationActionsDisabled,
  discourseDraftsAlreadySent,
  discourseMentionCandidates,
  discoursePendingSendFingerprint,
  discourseResponseReadiness,
  discourseWorkspaceLayout,
  discourseTerminalJobDetail,
  draftTokensFromComposer,
  eligibleDiscourseRuntimeCatalog,
  isNearScrollBottom,
  interruptedDiscourseAcceptedSends,
  recoverPendingDiscourseCreateForReplacement,
  retainedDiscourseComposerTokensAfterSend,
  shouldShowNewResponses,
  visibleDiscourseResponseWaves,
  visibleDiscourseResponseWavePlacements,
  visibleConversationSummaries
} from './discourse';

describe('discourse renderer model', () => {
  it('derives responsive Discourse layout from available workspace width', () => {
    expect(discourseWorkspaceLayout(549)).toEqual({
      compact: true,
      collapseHistoryForInspector: true
    });
    expect(discourseWorkspaceLayout(879)).toEqual({
      compact: true,
      collapseHistoryForInspector: true
    });
    expect(discourseWorkspaceLayout(880)).toEqual({
      compact: false,
      collapseHistoryForInspector: true
    });
    expect(discourseWorkspaceLayout(1219)).toEqual({
      compact: false,
      collapseHistoryForInspector: true
    });
    expect(discourseWorkspaceLayout(1220)).toEqual({
      compact: false,
      collapseHistoryForInspector: false
    });
  });

  it('keeps destructive conversation actions unavailable until runtime work settles', () => {
    expect(discourseConversationActionsDisabled({
      aggregate: { waves: [{ status: 'RUNNING' }] as DiscourseResponseWaveRecord[] },
      sending: false,
      responseDecisionPending: false
    })).toBe(true);
    expect(discourseConversationActionsDisabled({
      aggregate: { waves: [{ status: 'SETTLED' }] as DiscourseResponseWaveRecord[] },
      sending: false,
      responseDecisionPending: true
    })).toBe(true);
    expect(discourseConversationActionsDisabled({
      aggregate: { waves: [{ status: 'SETTLED' }] as DiscourseResponseWaveRecord[] },
      sending: false,
      responseDecisionPending: false
    })).toBe(false);
  });

  it('returns to the main agent after a sent or recovered peer check, clearing one-off recipients and context', () => {
    const tokens = [
      {
        key: 'AGENT:builtin.lead',
        kind: 'AGENT',
        entityId: 'builtin.lead',
        labelSnapshot: 'Lead',
        available: true
      },
      {
        key: 'REPOSITORY:repository-1',
        kind: 'REPOSITORY',
        entityId: 'repository-1',
        labelSnapshot: 'task-monki',
        available: true
      }
    ] as const;

    const peer = { ...tokens[0], key: 'AGENT:builtin.skeptic', entityId: 'builtin.skeptic', labelSnapshot: 'B' };
    expect(retainedDiscourseComposerTokensAfterSend('CHAT', [...tokens, peer], 'builtin.lead')).toEqual([tokens[0]]);
    expect(retainedDiscourseComposerTokensAfterSend('CHAT', [peer, ...tokens], 'builtin.lead')).toEqual([tokens[0]]);
    expect(retainedDiscourseComposerTokensAfterSend('CHAT', [peer], 'builtin.lead')).toEqual([]);
    expect(retainedDiscourseComposerTokensAfterSend('NONE', tokens, 'builtin.lead')).toEqual([]);
  });

  it.each([
    [{ policy: 'CHAT', selectedAgentCount: 0, selectedAgentsReady: true, configuredAgentsReady: true }, false],
    [{ policy: 'CHAT', selectedAgentCount: 1, selectedAgentsReady: true, configuredAgentsReady: true }, true],
    [{ policy: 'CHAT', selectedAgentCount: 2, selectedAgentsReady: true, configuredAgentsReady: true }, true],
    [{ policy: 'CHAT', selectedAgentCount: 3, selectedAgentsReady: true, configuredAgentsReady: true }, false],
    [{ policy: 'CHAT', selectedAgentCount: 1, selectedAgentsReady: false, configuredAgentsReady: true }, false],
    [{ policy: 'CHAT', selectedAgentCount: 1, selectedAgentsReady: true, configuredAgentsReady: false }, false]
  ] as const)('requires an available model for each selected Chat participant: %j', (input, ready) => {
    expect(discourseResponseReadiness(input).ready).toBe(ready);
    expect(Boolean(discourseResponseReadiness(input).requirement)).toBe(!ready);
  });

  it('recovers an ambiguously created replacement before a second edit moves on', async () => {
    const requests: unknown[] = [];
    const superseded = await recoverPendingDiscourseCreateForReplacement({
      pending: {
        clientOperationId: 'create-b',
        supersededConversationIds: ['conversation-a'],
        createRequest: {
          title: 'Replacement B',
          defaultPolicy: 'CHAT',
          agents: [{ agentProfileId: 'builtin.lead', runtimeId: 'codex', modelId: 'model-b' }]
        }
      },
      replay: async (request) => {
        requests.push(request);
        return { id: 'conversation-b' };
      }
    });

    expect(requests).toEqual([{
      title: 'Replacement B',
      defaultPolicy: 'CHAT',
      agents: [{ agentProfileId: 'builtin.lead', runtimeId: 'codex', modelId: 'model-b' }],
      clientOperationId: 'create-b'
    }]);
    expect(superseded).toEqual(['conversation-a', 'conversation-b']);
  });

  it('deletes only draftless abandoned first-send conversation shells', () => {
    expect(canDeleteAbandonedDiscourseShell({
      conversationId: 'conversation-1',
      latestOrdinal: 0,
      drafts: []
    })).toBe(true);
    expect(canDeleteAbandonedDiscourseShell({
      conversationId: 'conversation-1',
      latestOrdinal: 0,
      drafts: [{ conversationId: 'conversation-1' }] as DiscourseDraftRecord[]
    })).toBe(false);
    expect(canDeleteAbandonedDiscourseShell({
      conversationId: 'conversation-1',
      latestOrdinal: 1,
      drafts: []
    })).toBe(false);
  });

  it('finds interrupted accepted sends in one pass across a bounded large history', () => {
    const acceptedSends = Array.from({ length: 5_001 }, (_, index) => ({
      id: `accepted-${index}`,
      clientMessageId: `client-message-${index}`,
      triggerMessageId: `message-${index}`,
      status: 'PENDING' as const
    }));
    const aggregate = {
      acceptedSends,
      waves: Array.from({ length: 5_000 }, (_, index) => ({
        triggerMessageId: `message-${index}`
      }))
    } as DiscourseConversationAggregateRecord;

    expect(interruptedDiscourseAcceptedSends(aggregate)).toEqual([
      acceptedSends[5_000]
    ]);
    expect(discourseAcceptedSendForClientMessage(
      aggregate,
      'client-message-5000'
    )).toBe(acceptedSends[5_000]);
    const persistedHumanMessage = {
      author: { kind: 'USER' },
      clientMessageId: 'human-message-1'
    } as DiscourseMessageRecord;
    expect(discourseClientMessageWasPersisted(
      aggregate,
      [persistedHumanMessage],
      'human-message-1'
    )).toBe(true);
    expect(discourseDraftsAlreadySent(aggregate, [persistedHumanMessage], [
      { id: 'accepted-draft', pendingClientMessageId: 'client-message-5000' },
      { id: 'human-draft', pendingClientMessageId: 'human-message-1' },
      { id: 'ordinary-draft' }
    ] as never)).toEqual([
      expect.objectContaining({ id: 'accepted-draft' }),
      expect.objectContaining({ id: 'human-draft' })
    ]);
  });

  it('maps the global catalog into disambiguated typed picker candidates', () => {
    const candidates = discourseMentionCandidates(catalog(), [{
      id: 'recent-repository',
      kind: 'REPOSITORY',
      entityId: 'repository-1',
      labelSnapshot: 'task-monki'
    }]);
    expect(candidates).toMatchObject([
      { kind: 'AGENT', id: 'builtin.lead', description: ['Lead', 'gpt-test'] },
      { kind: 'TASK', id: 'task-1', description: ['#task-1', 'task-monki', 'in progress'] },
      {
        kind: 'REPOSITORY',
        id: 'repository-1',
        description: ['…/src/task-monki', '1 task', 'read-only files'],
        recentOrdinal: 1
      }
    ]);
  });

  it('lists a runner\'s catalog by name alone: neither its folders nor the model it chooses reach the picker', () => {
    const candidates = discourseMentionCandidates(catalog(), [], { details: false });
    expect(candidates.map((candidate) => [candidate.kind, candidate.description])).toEqual([
      ['AGENT', ['Lead']],
      ['TASK', ['#task-1', 'task-monki', 'in progress']],
      ['REPOSITORY', ['1 task', 'read-only files']]
    ]);
    const searched = candidates.flatMap((candidate) => [...candidate.description, ...candidate.searchAliases]).join('\n');
    expect(searched).not.toMatch(/src\/task-monki|gpt-test/);
  });

  it('round-trips authoritative structured draft tokens without parsing labels', () => {
    const draft = [{
      id: 'token-1',
      kind: 'TASK' as const,
      entityId: 'task-1',
      labelSnapshot: 'Readable label only'
    }];
    expect(draftTokensFromComposer(composerTokensFromDraft(draft))).toEqual([
      {
        kind: 'TASK',
        entityId: 'task-1',
        labelSnapshot: 'Readable label only'
      }
    ]);
  });

  it('derives editable selections from only the current participant revision', () => {
    const aggregate = {
      participants: [{
        id: 'participant-1',
        agentProfileId: 'builtin.lead',
        currentRevisionId: 'revision-2',
        enabled: true
      }],
      participantRevisions: [
        {
          id: 'revision-1',
          agentProfileId: 'builtin.lead',
          runtimeId: 'codex',
          model: 'gpt-old',
          modelProvider: 'openai'
        },
        {
          id: 'revision-2',
          agentProfileId: 'builtin.lead',
          runtimeId: 'codex',
          model: 'gpt-test',
          modelProvider: 'openai',
          reasoningEffort: 'medium'
        }
      ]
    } as unknown as DiscourseConversationAggregateRecord;
    const snapshot = catalog();

    expect(currentDiscourseParticipantRevisions(aggregate).map(({ id }) => id)).toEqual([
      'revision-2'
    ]);
    expect(discourseAgentSelectionFromCurrentRevision(
      aggregate,
      snapshot,
      'builtin.lead'
    )).toEqual({
      agentProfileId: 'builtin.lead',
      runtimeId: 'codex',
      modelId: 'codex:gpt-test',
      reasoningEffort: 'medium'
    });
    expect(defaultDiscourseAgentSelection(snapshot, 'builtin.lead')).toMatchObject({
      modelId: 'codex:gpt-test'
    });
    expect(eligibleDiscourseRuntimeCatalog(snapshot).runtimes.map(
      (runtime) => runtime.preflight.runtime.id
    )).toEqual(['codex']);
  });

  it('keeps an unchanged failed send on one retry identity and detects configuration changes', () => {
    const input = {
      body: 'Review the migration.',
      sourceMessageIds: ['message-1'],
      context: [{ entityKind: 'REPOSITORY' as const, entityId: 'repository-1' }],
      policy: 'CHAT' as const,
      agents: [{
        agentProfileId: 'builtin.lead' as const,
        runtimeId: 'codex',
        modelId: 'codex:gpt-test',
        reasoningEffort: 'medium'
      }]
    };
    const first = discoursePendingSendFingerprint(input);

    expect(discoursePendingSendFingerprint({ ...input })).toBe(first);
    expect(discoursePendingSendFingerprint({
      ...input,
      agents: [{ ...input.agents[0]!, modelId: 'codex:gpt-next' }]
    })).not.toBe(first);
  });

  it('selects only the latest pinned revision and filters conversation titles', () => {
    const aggregate = {
      conversation: { pinnedContextRevisionId: 'revision-2' },
      contextRevisions: [
        { id: 'revision-1', references: [{ contextLinkId: 'old' }] },
        { id: 'revision-2', references: [
          { contextLinkId: 'pinned', scope: 'PINNED' },
          { contextLinkId: 'message', scope: 'MESSAGE' }
        ] }
      ]
    } as unknown as DiscourseConversationAggregateRecord;
    expect(currentPinnedContext(aggregate)).toEqual([
      expect.objectContaining({ contextLinkId: 'pinned' })
    ]);
    expect(visibleConversationSummaries([
      { title: 'Architecture review' },
      { title: 'Release notes' }
    ] as never, 'ARCH')).toEqual([expect.objectContaining({ title: 'Architecture review' })]);
  });

  it('keeps reading position unless the user was already near the bottom', () => {
    expect(isNearScrollBottom({ scrollTop: 820, clientHeight: 120, scrollHeight: 1_000 })).toBe(true);
    expect(isNearScrollBottom({ scrollTop: 300, clientHeight: 120, scrollHeight: 1_000 })).toBe(false);
    expect(shouldShowNewResponses({ wasNearBottom: false, previousLatestOrdinal: 3, nextLatestOrdinal: 4 })).toBe(true);
    expect(shouldShowNewResponses({ wasNearBottom: true, previousLatestOrdinal: 3, nextLatestOrdinal: 4 })).toBe(false);
  });

  it('anchors an incomplete response to its own latest message, not a later answer', () => {
    const partial = responseWave('partial-1', 'SETTLED', 'PARTIAL');
    partial.triggerMessageId = 'question-1';
    const complete = responseWave('complete-2', 'SETTLED', 'COMPLETE');
    complete.triggerMessageId = 'question-2';
    const messages = [
      discourseMessage('question-1', 1),
      discourseMessage('peer-check', 2, 'partial-1'),
      discourseMessage('question-2', 3),
      discourseMessage('answer-2', 4, 'complete-2')
    ];

    expect(visibleDiscourseResponseWavePlacements({ waves: [partial, complete] }, messages))
      .toEqual([{ wave: partial, afterMessageId: 'peer-check' }]);
    expect(visibleDiscourseResponseWavePlacements({ waves: [partial, complete] }, messages.slice(2)))
      .toEqual([]);
  });

  it('keeps an unanchored active response visible while historical receipts stay paged', () => {
    const active = responseWave('active', 'RECOVERY_REQUIRED');
    active.triggerMessageId = 'prompt-outside-page';
    const historical = responseWave('history', 'SETTLED', 'PARTIAL');
    historical.triggerMessageId = 'older-prompt';

    expect(visibleDiscourseResponseWavePlacements(
      { waves: [historical, active] },
      [discourseMessage('newer-message', 100)]
    )).toEqual([{ wave: active }]);
  });

  it('keeps incomplete terminal receipts visible without adding a completed status card', () => {
    const failed = responseWave('failed-1', 'SETTLED', 'FAILED');
    const complete = responseWave('complete-2', 'SETTLED', 'COMPLETE');
    expect(visibleDiscourseResponseWaves({ waves: [failed, complete] }).map(({ id }) => id))
      .toEqual(['failed-1']);
  });

  it('keeps provider diagnostics out of the normal conversation receipt', () => {
    const failed = {
      ...agentJob('FAILED'),
      error: {
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Model provider codex not found: upstream-internal-id',
        detail: '{"rawProviderResponse":{"secret":"internal"}}',
        category: 'PROVIDER',
        retryable: true
      }
    } as DiscourseAgentJobRecord;

    const detail = discourseTerminalJobDetail([failed]);
    expect(detail).toBe(
      'The selected agent is unavailable. Check its connection in Settings, then try again.'
    );
    expect(detail).not.toContain('codex');
    expect(detail).not.toContain('rawProviderResponse');
  });
});

function responseWave(
  id: string,
  status: DiscourseResponseWaveRecord['status'],
  outcome?: DiscourseResponseWaveRecord['outcome']
): DiscourseResponseWaveRecord {
  return { id, status, outcome } as DiscourseResponseWaveRecord;
}

function discourseMessage(
  id: string,
  ordinal: number,
  waveId?: string
): DiscourseMessageRecord {
  return { id, ordinal, waveId } as DiscourseMessageRecord;
}

function agentJob(
  status: DiscourseAgentJobRecord['status']
): DiscourseAgentJobRecord {
  return {
    id: `job-${status}`,
    status,
    assignment: { displayNameSnapshot: 'Verifier' }
  } as DiscourseAgentJobRecord;
}

function catalog(): DiscourseMentionCatalogSnapshot {
  const models: DiscourseMentionCatalogSnapshot['runtimeCatalog']['models'] = [{
    id: 'codex:gpt-test',
    runtimeId: 'codex',
    modelProvider: 'openai',
    model: 'gpt-test',
    displayName: 'GPT Test',
    hidden: false,
    supportedReasoningEfforts: ['medium'],
    defaultReasoningEffort: 'medium',
    serviceTiers: [],
    inputModalities: ['text'],
    isDefault: true
  }];
  return {
    agents: [{
      profile: {
        id: 'builtin.lead',
        displayName: 'Lead',
        roleTemplate: 'LEAD',
        defaultModelPolicy: 'APP_DEFAULT_OR_PROVIDER_DEFAULT',
        defaultReasoningPolicy: 'APP_DEFAULT_OR_MODEL_DEFAULT',
        roleContractVersion: 1,
        revision: 1
      },
      availability: 'AVAILABLE',
      resolvedSettings: {
        runtimeId: 'codex',
        modelId: 'codex:gpt-test',
        model: 'gpt-test',
        modelProvider: 'openai'
      }
    }],
    runtimeCatalog: {
      defaultRuntimeId: 'codex',
      models,
      runtimes: [{
        preflight: {
          runtime: CODEX_RUNTIME_DESCRIPTOR,
          readiness: createRuntimeReadiness('READY', 'Codex is ready.'),
          capabilities: codexCapabilities()
        },
        models,
        refreshedAt: '2026-07-13T00:00:00.000Z'
      }],
      refreshedAt: '2026-07-13T00:00:00.000Z'
    },
    tasks: [{
      id: 'task-1',
      title: 'Context refactor',
      repositoryId: 'repository-1',
      repositoryName: 'task-monki',
      workflowPhase: 'IN_PROGRESS',
      availability: 'AVAILABLE',
      archived: false
    }],
    repositories: [{
      id: 'repository-1',
      displayName: 'task-monki',
      displayPath: '~/src/task-monki',
      taskCount: 1,
      availability: 'AVAILABLE',
      accessMode: 'FILESYSTEM_READ'
    }],
    refreshedAt: '2026-07-13T00:00:00.000Z'
  };
}
