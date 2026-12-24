import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TASK_MANAGER_APP_SETTINGS, TASK_STORE_SCHEMA_VERSION } from '../../shared/contracts';
import { DEFAULT_PERSON_APPEARANCE } from '../../shared/personPreferences';
import type { DiscourseConversationAggregateRecord, DiscourseConversationSummary, DiscourseMentionCatalogSnapshot } from '../../shared/discourse';
import type { HubCallBody } from '../../shared/host/clientLink';
import { HostRequestError } from '../api/hostTransports';
import { AgentProfileCatalog } from '../../core/discourse/AgentProfileCatalog';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import type { HubClient, HubSignal, TeamMember, TeamRunner } from '../api/hubClient';
import { createWebPlatform } from '../api/platform/web';
import { localTestPlatform, renderApp, testHost, testHubAccount } from '../../testSupport/hostTestKit';

/**
 * The runner's Discourse, as the hub's call on it answers each operation; another runner's
 * by its id (`others`), and the runners that are away, whose calls the hub refuses.
 */
const runner = vi.hoisted(() => ({
  ops: {} as Record<string, ReturnType<typeof vi.fn>>,
  others: {} as Record<string, Record<string, ReturnType<typeof vi.fn>>>,
  away: new Set<string>()
}));
// The browser's hub client, as the hub serves the app to a member signed in there.
const web = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('../api/hubClient', async (actual) => ({ ...(await actual<object>()), createHubClient: () => web.client }));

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

const theTotals = conversation('3c1e0a7f-0d47-4bb4-8f4f-7b0e8d1c2a10', 'Why the totals drift', '2026-11-06T11:00:00.000Z');
const theTax = conversation('5d2f1b80-1e58-4cc5-9a50-8c1f9e2d3b21', 'Rounding the tax');
const member: TeamMember = {
  user: { id: 'usr_sam', email: 'sam@example.invalid', name: 'Sam' }, invitations: [],
  memberships: [{ organizationId: 'org_acme', organizationName: 'Acme team', role: 'member', canDrive: true, repositoryRead: true }]
};
const buildRunner: TeamRunner = {
  hostId: 'host_1', organizationId: 'org_acme', name: 'build-01', mayCreate: true, state: 'ONLINE', lastSeenAt: null,
  previewApproval: 'NONE'
};

/** What the hub's connection last said to the app. */
let signal: (next: HubSignal) => void = () => undefined;

/** The team's hub, with the runners the person reads and drives on: one by default. */
function teamHub(runners: TeamRunner[] = [buildRunner]): HubClient {
  return {
    me: async () => member,
    tasks: async () => [],
    runners: async () => runners,
    connect: (listener: (next: HubSignal) => void) => {
      signal = listener;
      return { watch() {}, unwatch() {}, close() {}, takeWheel: async () => ({}) };
    },
    // A call on the runner for the person's own Discourse, answered by its call.
    call: async (hostId: string, op: string, body: HubCallBody) => {
      if (runner.away.has(hostId)) throw new HostRequestError('The runner holding this is offline.', 'HOST_OFFLINE', true, 503);
      const ops = runner.others[hostId] ?? runner.ops;
      if (!Object.hasOwn(ops, op)) throw new Error(`The test hub does not answer ${op}.`);
      return { value: await (ops[op] as unknown as (input: unknown) => Promise<unknown>)(body.input) };
    },
    requests: async () => ({ requests: [], others: 0, driving: false }),
    kept: async () => [],
    notes: async () => [],
    team: async (organizationId: string) => ({ organizationId, organizationName: 'Acme team', role: 'member', members: [], invitations: [], runners: [] }),
    devices: async () => [],
    preferences: async () => ({ appearance: DEFAULT_PERSON_APPEARANCE, views: [], revision: 0 })
  } as unknown as HubClient;
}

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
  runner.ops = {};
  runner.others = {};
  runner.away.clear();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('Discourse where a host offers it', () => {
  it('lists This computer\'s conversations and the runner\'s in one rail on the desktop, each opened and started on its own host', async () => {
    const local = discourse([theTax]);
    runner.ops = discourse([theTotals], runnerCatalog());
    renderApp(localTestPlatform(thisComputer(local), { hub: testHubAccount({ hubUrl: 'https://hub.example.test', state: 'SIGNED_IN' }, teamHub()) }));
    fireEvent.click(rail().getByRole('button', { name: 'Discourse' }));

    // This computer's shows first; the runner's is listed beside it, newest first, named by its runner.
    await waitFor(() => expect(local.getDiscourseConversation).toHaveBeenCalledWith({ conversationId: theTax.id }));
    const totals = await history().findByRole('button', { name: /Why the totals drift/ });
    expect(totals.querySelector('.tm-listrail__item-place')?.textContent).toBe('build-01');
    expect(history().getByRole('button', { name: /Rounding the tax/ }).querySelector('.tm-listrail__item-place')).toBeNull();
    expect(history().getAllByRole('button', { name: /Why the totals drift|Rounding the tax/ }).map((row) => row.querySelector('.tm-listrail__item-title')?.textContent))
      .toEqual(['Why the totals drift', 'Rounding the tax']);

    // The runner's opens on the runner, read through its hub, with no model to choose and no files;
    // the page keeps its rail and the title while the runner is read.
    fireEvent.click(totals);
    expect(screen.queryByRole('main', { name: 'Loading Discourse' })).toBeNull();
    expect(history().getByRole('button', { name: /Rounding the tax/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Why the totals drift' })).toBeTruthy();
    await waitFor(() => expect(runner.ops.getDiscourseConversation).toHaveBeenCalledWith({ conversationId: theTotals.id }));
    expect(await screen.findByRole('button', { name: 'Why the totals drift' })).toBeTruthy();
    expect(local.getDiscourseConversation).not.toHaveBeenCalledWith({ conversationId: theTotals.id });
    expect(screen.queryByRole('button', { name: 'Add files' })).toBeNull();
    expect(screen.queryByRole('button', { name: /provider and model/ })).toBeNull();

    // A new conversation lives where its place says, chosen as New task and New Design choose theirs.
    fireEvent.click(history().getByRole('button', { name: 'New' }));
    const place = within(screen.getByRole('group', { name: 'Where the conversation lives' }));
    expect(place.getByRole('button', { name: 'Runner' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByRole('combobox', { name: 'Message' }), { target: { value: 'Is the tax rounded twice?' } });
    fireEvent.click(place.getByRole('button', { name: 'This computer' }));
    // This computer's own composer takes the words, its files and model offered again.
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('value', 'Is the tax rounded twice?'));
    expect(within(screen.getByRole('group', { name: 'Where the conversation lives' })).getByRole('button', { name: 'This computer' })
      .getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Add files' })).toBeTruthy();
  });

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

  it('offers the runner\'s Discourse in the browser, which asks no local host for anything', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      asked.push(input instanceof Request ? input.url : String(input));
      return new Response('{}', { status: 404 });
    }));
    web.client = teamHub();
    runner.ops = discourse([theTotals], runnerCatalog());
    renderApp(createWebPlatform(window));

    fireEvent.click(await rail().findByRole('button', { name: 'Discourse' }));
    expect(rail().queryByRole('button', { name: 'Previews' })).toBeNull();
    await waitFor(() => expect(runner.ops.getDiscourseConversation).toHaveBeenCalledWith({ conversationId: theTotals.id }));
    // One host: its rows carry no place, and a new conversation has none to choose.
    const row = await history().findByRole('button', { name: /Why the totals drift/ });
    expect(row.querySelector('.tm-listrail__item-place')).toBeNull();
    fireEvent.click(history().getByRole('button', { name: 'New' }));
    expect(screen.queryByRole('group', { name: 'Where the conversation lives' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add files' })).toBeNull();

    // The hub replays no Discourse event after its link comes back: the page reads the runner again.
    fireEvent.click(row);
    await waitFor(() => expect(runner.ops.getDiscourseConversation).toHaveBeenCalledTimes(2));
    act(() => signal({ kind: 'connected' }));
    await waitFor(() => expect(runner.ops.getDiscourseConversation).toHaveBeenCalledTimes(3));
    expect(asked.filter((url) => new URL(url, window.location.href).pathname.startsWith('/api'))).toEqual([]);
  });

  it('keeps every other host\'s Discourse reachable while one runner is away, and opens on one that is online', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    const away = { ...buildRunner, hostId: 'host_0', name: 'alpha', state: 'OFFLINE' as const, lastSeenAt: at };
    const online = { ...buildRunner, name: 'beta' };
    runner.away.add(away.hostId);
    runner.ops = discourse([theTotals], runnerCatalog());
    web.client = teamHub([away, online]);
    renderApp(createWebPlatform(window));
    fireEvent.click(await rail().findByRole('button', { name: 'Discourse' }));

    // The first runner listed is away: the page opens on the one that is online.
    await waitFor(() => expect(runner.ops.getDiscourseConversation).toHaveBeenCalledWith({ conversationId: theTotals.id }));
    fireEvent.click(history().getByRole('button', { name: 'New' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Runner' }), { target: { value: away.hostId } });
    // The runner away keeps its place, held, and every other host stays in reach.
    expect(within(await screen.findByRole('alert')).getByText(/^alpha is unreachable since /u)).toBeTruthy();
    expect(history().getByRole('button', { name: /Why the totals drift/ })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Runner' })).toHaveProperty('value', away.hostId);
    fireEvent.change(screen.getByRole('combobox', { name: 'Runner' }), { target: { value: online.hostId } });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('disabled', false));
    fireEvent.click(history().getByRole('button', { name: /Why the totals drift/ }));
    await waitFor(() => expect(runner.ops.getDiscourseConversation).toHaveBeenCalledTimes(2));
  });

  it('lets the desktop go back to This computer from a runner that is away', async () => {
    const local = discourse([theTax]);
    runner.away.add(buildRunner.hostId);
    renderApp(localTestPlatform(thisComputer(local), {
      hub: testHubAccount({ hubUrl: 'https://hub.example.test', state: 'SIGNED_IN' }, teamHub([{ ...buildRunner, state: 'OFFLINE', lastSeenAt: at }]))
    }));
    fireEvent.click(rail().getByRole('button', { name: 'Discourse' }));
    await waitFor(() => expect(local.getDiscourseConversation).toHaveBeenCalledWith({ conversationId: theTax.id }));
    fireEvent.click(history().getByRole('button', { name: 'New' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Where the conversation lives' })).getByRole('button', { name: 'Runner' }));
    expect(within(await screen.findByRole('alert')).getByText(/^build-01 is unreachable since /u)).toBeTruthy();
    // Its composer waits with the reason; This computer's place and conversations are still there.
    expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('disabled', true);
    fireEvent.click(within(screen.getByRole('group', { name: 'Where the conversation lives' })).getByRole('button', { name: 'This computer' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('disabled', false));
    fireEvent.click(history().getByRole('button', { name: /Rounding the tax/ }));
    await waitFor(() => expect(local.getDiscourseConversation).toHaveBeenCalledTimes(2));
  });
});

/** What a runner's catalog is as it crosses the hub: its agents and names, no runtime's state, no path. */
function runnerCatalog(): DiscourseMentionCatalogSnapshot {
  const profile = (id: 'builtin.lead' | 'builtin.skeptic', displayName: string) => ({
    profile: { id, displayName, roleTemplate: 'GENERAL' as const, defaultModelPolicy: 'APP_DEFAULT_OR_PROVIDER_DEFAULT' as const,
      defaultReasoningPolicy: 'APP_DEFAULT_OR_MODEL_DEFAULT' as const, roleContractVersion: 4, revision: 2 },
    availability: 'AVAILABLE' as const
  });
  return {
    agents: [profile('builtin.lead', 'A'), profile('builtin.skeptic', 'B')],
    runtimeCatalog: { runtimes: [], models: [], defaultRuntimeId: 'deterministic', refreshedAt: at },
    tasks: [],
    repositories: [{ id: '8e1f2a3b-4c5d-4e6f-9a7b-8c9d0e1f2a3b', displayName: 'web-app', taskCount: 0, availability: 'AVAILABLE', accessMode: 'FILESYSTEM_READ' }],
    refreshedAt: at
  } as unknown as DiscourseMentionCatalogSnapshot;
}

function catalog(): DiscourseMentionCatalogSnapshot {
  const model = { id: 'exact-model', runtimeId: 'codex', model: 'exact-model', displayName: 'Exact model',
    hidden: false, supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'low', serviceTiers: [],
    inputModalities: ['text' as const], isDefault: true };
  const runtimeCatalog = { defaultRuntimeId: 'codex', refreshedAt: at, models: [model],
    runtimes: [{ preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Ready'), capabilities: codexCapabilities() }, models: [model], refreshedAt: at }] };
  return { agents: new AgentProfileCatalog().list(runtimeCatalog).profiles, runtimeCatalog, tasks: [], repositories: [], refreshedAt: at };
}
