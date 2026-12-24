import { describe, expect, it } from 'vitest';
import type { DiscourseConversationSummary } from '../../shared/discourse';
import { carriedDraftText, discourseEventConversation, discourseRefusal, discourseRunners, placedConversations } from './discourseHosts';

describe('Discourse on a runner', () => {
  it('words each refusal the runner gives a person for Discourse by its code, never in a task\'s words', () => {
    // What the runner refuses, and why, for the step the person took.
    expect([
      ['sendDiscourseMessage', 'BUSY'],
      ['sendDiscourseMessage', 'LIMIT_REACHED'],
      ['resumeDiscourseAcceptedSend', 'LIMIT_REACHED'],
      ['createDiscourseConversation', 'LIMIT_REACHED'],
      ['getDiscourseConversation', 'NOT_FOUND'],
      ['renameDiscourseConversation', 'NOT_AUTHORIZED'],
      ['setPinnedDiscourseContext', 'INVALID']
    ].map(([op, code]) => discourseRefusal(code!, op!))).toEqual([
      'The runner is answering others, or yours is still running. Try again shortly.',
      'You reached a limit on messages on this runner.',
      'You reached a limit on answers on this runner. Try again later.',
      'You keep as many conversations as the runner allows. Delete one to start another.',
      'That conversation is no longer there.',
      'That conversation is not yours.',
      'Only this runner\'s tasks and repositories can be pinned.'
    ]);
    // A code it does not word is said by the step's own words; the hub's for a runner away name it and its state.
    expect(discourseRefusal('FAILED', 'sendDiscourseMessage')).toBeUndefined();
    expect(discourseRefusal('HOST_OFFLINE', 'stopDiscourseWave')).toBeUndefined();
  });

  it('finds a hub-relayed event\'s conversation by its routing key, and no conversation in another event', () => {
    expect(discourseEventConversation({ type: 'discourse.wave.updated', scope: { kind: 'DISCOURSE', conversationId: 'c-1' }, taskId: 'discourse:c-1' })).toBe('c-1');
    expect(discourseEventConversation({ type: 'discourse.message.appended', scope: { kind: 'APP' }, taskId: 'discourse:c-2' })).toBe('c-2');
    expect(discourseEventConversation({ type: 'task.updated', scope: { kind: 'TASK', taskId: 'discourse:c-3' }, taskId: 'discourse:c-3' })).toBeUndefined();
    expect(discourseEventConversation({ type: 'discourse.delta', scope: { kind: 'APP' }, taskId: 'task-1' })).toBeUndefined();
  });

  it('offers the runners where the person reads, each once and by name, and no revoked one', () => {
    const host = (hostId: string, name: string, revokedAt: string | null = null) => ({ hostId, name, state: 'ONLINE' as const, lastSeenAt: null, revokedAt });
    expect(discourseRunners({
      // Those the person may create on: they drive and read there.
      runners: [host('h-2', 'build-02')],
      tasks: [
        // A team where they read, though they do not drive: anyone who reads holds conversations.
        { organizationId: 'org-read', host: host('h-1', 'build-01') },
        { organizationId: 'org-read', host: host('h-2', 'build-02') },
        // A team where they only see tasks' places, and a runner an admin revoked.
        { organizationId: 'org-watch', host: host('h-3', 'build-03') },
        { organizationId: 'org-read', host: host('h-4', 'build-04', '2026-11-01T00:00:00Z') }
      ],
      memberships: [{ organizationId: 'org-read', repositoryRead: true }, { organizationId: 'org-watch', repositoryRead: false }]
    })).toEqual([{ hostId: 'h-1', name: 'build-01' }, { hostId: 'h-2', name: 'build-02' }]);
  });

  it('lists several hosts\' conversations newest first, a runner\'s with its name', () => {
    const summary = (id: string, at: string, lastMessageAt?: string): DiscourseConversationSummary => ({
      id, title: id, status: 'OPEN', defaultPolicy: 'CHAT', participantIds: [], latestOrdinal: 0, readOrdinal: 0, recordRevision: 1,
      createdAt: at, updatedAt: at, ...(lastMessageAt ? { lastMessageAt } : {}), unreadCount: 0, needsAttention: false, activeWaveCount: 0
    } as DiscourseConversationSummary);
    const placed = placedConversations([
      { hostId: 'local', conversations: [summary('mine-old', '2026-11-01T10:00:00Z'), summary('mine-new', '2026-11-01T09:00:00Z', '2026-11-05T09:00:00Z')] },
      { hostId: 'h-1', place: 'build-01', conversations: [summary('runner', '2026-11-03T10:00:00Z')] }
    ]);
    expect(placed.map((conversation) => [conversation.id, conversation.hostId, conversation.place])).toEqual([
      ['mine-new', 'local', undefined],
      ['runner', 'h-1', 'build-01'],
      ['mine-old', 'local', undefined]
    ]);
  });

  it('brings a new conversation\'s words to another host without losing the draft it kept there, or doubling either', () => {
    expect([
      // Nothing kept there: the words alone.
      carriedDraftText('', 'Is the tax rounded twice?'),
      // Words of its own: both, the kept ones first.
      carriedDraftText('Check the coupon first.', 'Is the tax rounded twice?'),
      // Back and forth between places: the words already there are not added again.
      carriedDraftText('Is the tax rounded twice?', 'Is the tax rounded twice?'),
      // Written on from the kept words elsewhere: the longer words take their place.
      carriedDraftText('Is the tax', 'Is the tax rounded twice?'),
      // Nothing carried: the kept draft as it was.
      carriedDraftText('Check the coupon first.', '  ')
    ]).toEqual([
      'Is the tax rounded twice?',
      'Check the coupon first.\n\nIs the tax rounded twice?',
      'Is the tax rounded twice?',
      'Is the tax rounded twice?',
      'Check the coupon first.'
    ]);
  });
});
