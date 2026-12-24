import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TASK_MANAGER_APP_SETTINGS, TASK_STORE_SCHEMA_VERSION } from '../../shared/contracts';
import type { DiscourseConversationAggregateRecord, DiscourseConversationSummary, DiscourseMentionCatalogSnapshot } from '../../shared/discourse';
import { AgentProfileCatalog } from '../../core/discourse/AgentProfileCatalog';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import { localTestPlatform, renderApp, testHost } from '../../testSupport/hostTestKit';

const at = '2026-11-06T10:00:00.000Z';
const conversation = (id: string, title: string, updatedAt = at): DiscourseConversationSummary => ({
  id, title, status: 'OPEN', defaultPolicy: 'CHAT', participantIds: [], latestOrdinal: 0, readOrdinal: 0,
  unreadCount: 0, needsAttention: false, activeWaveCount: 0, createdAt: updatedAt, updatedAt
});
const aggregate = (summary: DiscourseConversationSummary): DiscourseConversationAggregateRecord => ({
  conversation: { ...summary, recordRevision: 1 }, participants: [], participantRevisions: [], acceptedSends: [], contextLinks: [],
  contextRevisions: [], contextSnapshots: [], waves: [], jobs: [], drafts: [], latestEventSequence: 0
});

/** A host's Discourse with its conversations, each read whole as asked for, and its mention catalog. */
function discourse(conversations: DiscourseConversationSummary[], mentions: DiscourseMentionCatalogSnapshot = catalog()) {
  return {
    listDiscourseConversations: vi.fn(async () => ({ conversations })),
    getDiscourseMentionCatalog: vi.fn(async () => mentions),
    listDiscourseDrafts: vi.fn(async () => []),
    getDiscourseConversation: vi.fn(async ({ conversationId }: { conversationId: string }) =>
      aggregate(conversations.find((candidate) => candidate.id === conversationId)!)),
    listDiscourseMessages: vi.fn(async () => ({ messages: [] })),
    getDiscourseMessageByClientId: vi.fn(async () => null),
    saveDiscourseDraft: vi.fn(async () => ({ id: 'draft', recordRevision: 1, body: '', policy: 'CHAT', sourceMessageIds: [], tokens: [], agentSelections: [], updatedAt: at }))
  };
}

const theTax = conversation('5d2f1b80-1e58-4cc5-9a50-8c1f9e2d3b21', 'Rounding the tax');
/** This computer, with its Discourse as given. */
function thisComputer(ops: ReturnType<typeof discourse>) {
  return testHost({
    getAgentRuntimeCatalog: async () => ({ runtimes: [], models: [], defaultRuntimeId: 'codex', refreshedAt: at }),
    getAppSettings: async () => ({ ...DEFAULT_TASK_MANAGER_APP_SETTINGS, firstLaunchSetupCompleted: true }),
    getExternalToolStatus: async () => ({ tools: {}, refreshedAt: at }),
    getBoardSnapshot: async () => ({ schemaVersion: TASK_STORE_SCHEMA_VERSION, repositories: [], boards: [], tasks: [], interactionRequests: [] }),
    listDesigns: async () => [],
    ...ops
  });
}

const rail = () => within(screen.getByRole('navigation', { name: 'Primary' }));
// The test document has no width, so the rail is the compact one: a dialog while it is open.
const history = () => within(screen.queryByRole('complementary', { name: 'Discourse' }) ?? screen.getByRole('dialog', { name: 'Discourse' }));

beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('Discourse where a host offers it', () => {
  it('keeps This computer\'s Discourse as it was where no runner offers one', async () => {
    const local = discourse([theTax]);
    renderApp(localTestPlatform(thisComputer(local)));
    fireEvent.click(rail().getByRole('button', { name: 'Discourse' }));
    await waitFor(() => expect(local.getDiscourseConversation).toHaveBeenCalledWith({ conversationId: theTax.id }));
    const row = await history().findByRole('button', { name: /Rounding the tax/ });
    // One host: no place on its rows, none to choose for a new one.
    expect(row.querySelector('.tm-listrail__item-place')).toBeNull();
    // Its owner chooses the agents' model, in the conversation's settings, and attaches files.
    expect(screen.getByRole('button', { name: 'Add files' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation settings' }));
    expect((await screen.findAllByRole('button', { name: /A provider and model/ })).length).toBeGreaterThan(0);
    fireEvent.click(history().getByRole('button', { name: 'New' }));
    expect(screen.queryByRole('group', { name: 'Where the conversation lives' })).toBeNull();
  });
});

function catalog(): DiscourseMentionCatalogSnapshot {
  const model = { id: 'exact-model', runtimeId: 'codex', model: 'exact-model', displayName: 'Exact model',
    hidden: false, supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'low', serviceTiers: [],
    inputModalities: ['text' as const], isDefault: true };
  const runtimeCatalog = { defaultRuntimeId: 'codex', refreshedAt: at, models: [model],
    runtimes: [{ preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Ready'), capabilities: codexCapabilities() }, models: [model], refreshedAt: at }] };
  return { agents: new AgentProfileCatalog().list(runtimeCatalog).profiles, runtimeCatalog, tasks: [], repositories: [], refreshedAt: at };
}
