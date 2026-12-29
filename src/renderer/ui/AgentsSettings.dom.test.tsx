import { LOCAL_FACTS } from '../api/hostClient';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ANTIGRAVITY_ACP_PROFILE, OPENCODE_ACP_PROFILE } from '../../core/agent/acp/AcpRuntimeProfiles';
import { CLAUDE_WITH_EVERY_WAY } from '../../testSupport/claudeProfile';
import { createRuntimeReadiness, notDownloadedReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { codexCapabilities, CODEX_RUNTIME_DESCRIPTOR } from '../../core/agent/codex/codexCapabilities';
import { DEFAULT_TASK_MANAGER_APP_SETTINGS, type AgentRuntimeDescriptor } from '../../shared/agent';
import { type ConnectionSummary } from '../../shared/connections';
import type { AgentRuntimeState, AppUpdateEvent, TaskManagerAppSettings, UpdateAppSettingsRequest } from '../../shared/contracts';
import { createConnectionsStore, type ConnectionOperations } from '../api/connections';
import { createDownloadsStore } from '../api/downloads';
import type { TeamRunner } from '../api/hubClient';
import type { ProgramDownload, ProgramDownloadStates } from '../../shared/programs';
import { RUNNER_CLAUDE, RUNNER_CODEX } from '../test/runnerIdentity';
import { AgentsSettings } from './AgentsSettings';
import { pick } from '../../testSupport/pick';
import { pieces } from '../parts/piece';
import { rankOf, waits } from '../test/rank';

const THIS_COMPUTER = { kind: 'THIS_COMPUTER' } as const;

/** `forgettable` is core's to say (something to remove, no task needs it): each case names it. */
function summary(overrides: Partial<ConnectionSummary> & Pick<ConnectionSummary, 'id' | 'kind' | 'runtimeId' | 'forgettable'>): ConnectionSummary {
  return { place: THIS_COMPUTER, state: 'disconnected', runningTurns: 0, ...overrides };
}

// Never signed in: nothing to remove.
const CHATGPT = summary({ id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', forgettable: false });
const CLAUDE = summary({ id: 'conn-claude', kind: 'claude-plan', runtimeId: 'claude-agent-acp', forgettable: false });
const OPENAI_KEY = summary({ id: 'conn-openai', kind: 'openai-key', runtimeId: 'codex', forgettable: false });
const ANTHROPIC_KEY = summary({ id: 'conn-anthropic', kind: 'anthropic-key', runtimeId: 'claude-agent-acp', forgettable: false });
const CODEX_LOGIN = summary({ id: 'system:codex', kind: 'system', runtimeId: 'codex', state: 'connected', account: { label: 'dana@example.com', plan: 'Plus' }, forgettable: false });
const CLAUDE_LOGIN = summary({ id: 'system:claude-agent-acp', kind: 'system', runtimeId: 'claude-agent-acp', state: 'expired', forgettable: false });

/** A runner that keeps no one's keys: its agents, as its `facts` declare them. */
const RUNNER: TeamRunner = {
  hostId: 'host_1', organizationId: 'org_1', name: 'linux-runner', mayCreate: true, state: 'ONLINE', lastSeenAt: null,
  connections: { personalKeys: 'NO_AGENT_USER', hostPublicKey: 'MCowBQYDK2VwAyEA0000000000000000000000000000',
    agents: [RUNNER_CODEX, RUNNER_CLAUDE] }
};

function runtime(descriptor: AgentRuntimeDescriptor, readiness = createRuntimeReadiness('READY', 'Ready.')): AgentRuntimeState {
  return { preflight: { runtime: descriptor, readiness, capabilities: { ...codexCapabilities(), runtimeId: descriptor.id } }, models: [], refreshedAt: '' };
}

const RUNTIMES = [runtime(CODEX_RUNTIME_DESCRIPTOR), runtime(CLAUDE_WITH_EVERY_WAY.descriptor)];

/**
 * This computer's host as the page reaches it: its connection operations, which answer with the
 * connection as it then stands, and `connection.updated`, after which the page reads the list again.
 */
function thisComputer(initial: ConnectionSummary[], chosen: Record<string, string> = { codex: CHATGPT.id, 'claude-agent-acp': CLAUDE.id }) {
  let connections = initial;
  // The active source per provider, as the host keeps it; choosing one writes it, and the store takes the answer.
  let active = chosen;
  let emit: ((event: AppUpdateEvent) => void) | undefined;
  const current = (input: { connectionId?: string; signInId?: string }) =>
    connections.find((connection) => connection.id === input.connectionId || connection.signIn?.id === input.signInId)!;
  const ops = {
    listConnections: vi.fn(async (_input?: { check?: boolean }) => connections),
    getConnectionCatalog: vi.fn(async () => []),
    getActiveConnections: vi.fn(async () => active),
    startConnectionSignIn: vi.fn(async (input: Parameters<ConnectionOperations['startConnectionSignIn']>[0]) => current(input as { connectionId: string })),
    submitConnectionCode: vi.fn(async (input: { signInId: string; code: string }) => current(input)),
    cancelConnectionSignIn: vi.fn(async (input: { signInId: string }) => current(input)),
    disconnectConnection: vi.fn(async (input: { connectionId: string }) => current(input)),
    forgetConnection: vi.fn(async (input: { connectionId: string }) => ({ ...current(input), id: `${input.connectionId}-new` }))
  } satisfies ConnectionOperations;
  const store = createConnectionsStore(ops, (listener) => {
    emit = listener;
    return () => { emit = undefined; };
  });
  const keys = { available: vi.fn(async () => true), save: vi.fn(async () => ({ lastFour: 'wxyz' })) };
  const updated = async (connection: ConnectionSummary) => {
    connections = connections.map((known) => (known.id === connection.id ? connection : known));
    await act(async () => {
      emit?.({ type: 'connection.updated', scope: { kind: 'APP' }, payload: { connectionId: connection.id }, at: '' } as AppUpdateEvent);
      // The read the event started.
      await store.refresh();
    });
  };
  const onChooseSource = vi.fn(async (runtimeId: string, connectionId: string) => {
    active = { ...active, [runtimeId]: connectionId };
    store.takeActive(active);
  });
  let changed: ((event: AppUpdateEvent) => void) | undefined;
  let missing: ProgramDownloadStates = {};
  const downloadOps = {
    listProgramDownloads: vi.fn(async (): Promise<ProgramDownloadStates> => missing),
    startProgramDownload: vi.fn(async (_input: { id: string }) => undefined),
    cancelProgramDownload: vi.fn(async (_input: { id: string }) => undefined)
  };
  const downloads = createDownloadsStore({ ops: downloadOps, onEvent: (listener) => { changed = listener; return () => { changed = undefined; }; } });
  /** What an agent still downloads changes; as every event, this one only says so. */
  const downloading = (id: string, download?: ProgramDownload) => act(async () => {
    missing = download ? { [id]: download } : {};
    changed?.({ type: 'download.updated', scope: { kind: 'APP' }, payload: null, at: '' });
  });
  let settings: TaskManagerAppSettings = structuredClone(DEFAULT_TASK_MANAGER_APP_SETTINGS);
  const onSetAppSettings = vi.fn(async (input: UpdateAppSettingsRequest) => {
    settings = { ...settings, ...(input.disabledRuntimeIds ? { disabledRuntimeIds: input.disabledRuntimeIds } : {}) };
  });
  const onRecheck = vi.fn(async () => undefined);
  const local = (extra: { keys?: typeof keys; runtimes?: AgentRuntimeState[]; settings?: Partial<TaskManagerAppSettings> } = {}) => ({
    facts: LOCAL_FACTS, store, ops, downloads, onChooseSource, onSetAppSettings, onRecheck, runtimes: extra.runtimes ?? RUNTIMES, runtimesLoading: false,
    settings: { ...settings, ...extra.settings },
    ...(extra.keys ? { keys: extra.keys } : {})
  });
  return { ops, store, keys, updated, downloadOps, downloading, onChooseSource, onSetAppSettings, onRecheck, local };
}

/** An agent's row on the page, opened in place: one row opens at a time. */
function card(agent: string) {
  const closed = within(screen.getByRole('group', { name: agent })).queryByRole('button', { expanded: false });
  if (closed) fireEvent.click(closed);
  return within(screen.getByRole('group', { name: agent }));
}

/** An agent's row, once the page shows it, opened. */
async function cardShown(agent: string) {
  await screen.findByRole('group', { name: agent });
  return card(agent);
}

/** The state an agent's row says at its right. */
function rowState(agent: string) {
  return screen.getByRole('group', { name: agent }).querySelector(`[aria-expanded] ${pieces('state')}`)?.textContent;
}

/** The ways an open row offers, and whether each is chosen. */
function ways(row: ReturnType<typeof within>) {
  return within(row.getByRole('radiogroup', { name: /^How .+ connects$/u })).getAllByRole('radio')
    .map((way) => [way.firstChild?.textContent, way.getAttribute('aria-checked') === 'true']);
}

describe('Settings › Agents', () => {
  it('says nothing of a sign-in before the agent on this computer was asked, and offers none in its place', async () => {
    const { own: _own, ...asked } = CODEX_LOGIN;
    const host = thisComputer([{ ...asked, state: 'disconnected', unread: true }, OPENAI_KEY, CHATGPT], {});
    render(<AgentsSettings local={host.local({ keys: host.keys })} />);
    await cardShown('Codex');
    expect(rowState('Codex')).toBe('Looking…');
    expect(card('Codex').queryByRole('button', { name: 'Sign in' })).toBeNull();
    // It can be switched off meanwhile.
    expect(card('Codex').getByRole('switch', { name: 'Codex' })).toBeTruthy();
  });

  it('checks This computer\'s connections once as it opens, and shows one row per agent with the ways it declares', async () => {
    const host = thisComputer([CLAUDE_LOGIN, ANTHROPIC_KEY, CODEX_LOGIN, OPENAI_KEY, CLAUDE, CHATGPT]);
    render(<AgentsSettings local={host.local({ keys: host.keys })} team={{ runners: [RUNNER] }} />);
    await screen.findByRole('group', { name: 'Codex' });
    expect(host.ops.listConnections).toHaveBeenCalledTimes(1);
    expect(host.ops.listConnections).toHaveBeenCalledWith({ check: true });
    // Each row says what its agent runs on, naming the chosen source that does not run yet.
    expect(rowState('Codex')).toBe('Not connected');
    expect(ways(card('Codex'))).toEqual([['ChatGPT plan', true], ['API key', false], ['Codex on this computer', false]]);
    // Not connected, the chosen plan's one step, with the code sign-in its runtime declares beside it as a quiet one.
    expect(rankOf(card('Codex').getByRole('button', { name: 'Sign in' }))).toBe('lead');
    expect(rankOf(card('Codex').getByRole('button', { name: 'Use a code instead' }))).toBe('plain');
    expect(card('Codex').getByRole('switch', { name: 'Codex' }).getAttribute('aria-checked')).toBe('true');
    expect(ways(card('Claude')).map(([name]) => name)).toEqual(['Claude plan', 'API key', 'Claude on this computer']);
    expect(card('Claude').getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(card('Claude').queryByRole('button', { name: 'Use a code instead' })).toBeNull();
    // One row is open at a time.
    expect(screen.queryByRole('switch', { name: 'Codex' })).toBeNull();

    // The runner: its own group, a row per agent it declares on the team's account, each opening as
    // This computer's do, with no switch of its own.
    const runner = within(screen.getByRole('region', { name: 'linux-runner' }));
    expect(runner.getAllByRole('group').map((row) => row.getAttribute('aria-label'))).toEqual(['Codex on linux-runner', 'Claude on linux-runner']);
    expect(runner.getAllByText('Team account')).toHaveLength(2);
    expect(runner.getAllByRole('button').map((button) => button.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
    expect(runner.queryAllByRole('switch')).toEqual([]);
  });

  it('offers the person\'s own login as its check found it: signed out still chosen, one that could not run disabled with why', async () => {
    const failed = summary({ id: 'system:codex', kind: 'system', runtimeId: 'codex', state: 'error', forgettable: false,
      error: { code: 'RUNTIME_UNAVAILABLE', message: '' }, own: { found: true, version: '0.200.0', usable: false, reason: 'FAILED' } });
    const signedOut = summary({ ...CLAUDE_LOGIN, own: { found: true, version: '2.1.328', usable: false, reason: 'SIGNED_OUT' } });
    const host = thisComputer([failed, OPENAI_KEY, CHATGPT, CLAUDE, signedOut], { codex: CHATGPT.id, 'claude-agent-acp': signedOut.id });
    render(<AgentsSettings local={host.local({ keys: host.keys })} />);
    const own = (await cardShown('Codex')).getByRole<HTMLButtonElement>('radio', { name: 'Codex on this computer' });
    expect(waits(own)).toBe(true);
    expect(own.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(own.getAttribute('aria-describedby')!)?.textContent).toBe('Codex 0.200.0 Could not run');
    expect(ways(card('Codex'))[0]).toEqual(['ChatGPT plan', true]);
    // Signed out, it stays chosen, the row in the waiting ink, and the chosen source's line says what to do.
    expect(ways(card('Claude'))[1]).toEqual(['Claude on this computer', true]);
    expect(rowState('Claude')).toBe('Not connected');
    expect(card('Claude').getByText('Your Claude is signed out. Choose Claude plan to sign in here.')).toBeTruthy();
  });

  it('says what an agent downloads before its sign-in, how far it is, and why it ended', async () => {
    const connecting = { ...CHATGPT, state: 'connecting' as const, signIn: { id: 'sign-in-1', startedAt: '' } };
    const own = summary({ id: 'system:codex', kind: 'system', runtimeId: 'codex', state: 'error', forgettable: false,
      error: { code: 'RUNTIME_TOO_OLD', message: '' }, own: { found: true, version: '0.150.0', usable: false } });
    const host = thisComputer([own, OPENAI_KEY, CHATGPT, CLAUDE]);
    const missing: ProgramDownload = { bytes: 147_801_584, diskBytes: 536_323_614 };
    render(<AgentsSettings local={host.local({ keys: host.keys })} />);
    const codex = await cardShown('Codex');
    expect(codex.queryByText(/Downloads/u)).toBeNull();
    await host.downloading('codex', missing);
    expect(codex.getByText('Downloads 148 MB')).toBeTruthy();
    expect(codex.getByText('You use your own account, under the provider\'s terms.')).toBeTruthy();
    fireEvent.click(codex.getByRole('button', { name: 'Sign in' }));
    expect(host.ops.startConnectionSignIn).toHaveBeenCalledWith({ connectionId: CHATGPT.id, method: 'BROWSER' });

    // Its row says how far it is, open or closed, and Cancel ends the sign-in that waits for it.
    await host.updated(connecting);
    await host.downloading('codex', { ...missing, percent: 42 });
    expect(codex.getByText('Downloading Codex, 42%')).toBeTruthy();
    expect(codex.getByRole('progressbar', { name: 'Codex download progress' }).getAttribute('aria-valuenow')).toBe('42');
    expect(rowState('Codex')).toBe('Downloading, 42%');
    fireEvent.click(codex.getByRole('button', { name: 'Cancel' }));
    expect(host.ops.cancelConnectionSignIn).toHaveBeenCalledWith({ signInId: 'sign-in-1' });

    // The download's end is read before the sign-in's: the row and its line say one thing in between.
    await host.downloading('codex', { ...missing, error: 'DISK_FULL' });
    expect(codex.getByText('Codex needs 536 MB of free space.')).toBeTruthy();
    expect(rowState('Codex')).toBe('Not connected');
    await host.updated(CHATGPT);
    expect(rowState('Codex')).toBe('Not connected');
    expect(await codex.findByRole('button', { name: 'Try again' })).toBeTruthy();

    // An own Codex too old to run is a way again: the download runs with its login.
    await host.downloading('codex', missing);
    fireEvent.click(codex.getByRole('radio', { name: 'Codex on this computer' }));
    fireEvent.click(await codex.findByRole('button', { name: 'Download Codex' }));
    expect(host.downloadOps.startProgramDownload).toHaveBeenCalledWith({ id: 'codex' });
  });

  it('says why the person\'s own agent does not run, beside the download that replaces it', async () => {
    const descriptor = OPENCODE_ACP_PROFILE.descriptor;
    const waiting = summary({ id: 'system:opencode', kind: 'system', runtimeId: 'opencode', state: 'expired', forgettable: false, own: { found: true, usable: false, reason: 'SIGNED_OUT' } });
    const host = thisComputer([waiting]);
    render(<AgentsSettings local={host.local({ runtimes: [runtime(descriptor, notDownloadedReadiness(descriptor, '1.18.34'))] })} />);
    await screen.findByRole('group', { name: 'OpenCode' });
    await host.downloading('opencode', { bytes: 114_000_000, diskBytes: 349_000_000 });
    expect(card('OpenCode').getByText('Your OpenCode 1.18.34 does not work with Task Monki.')).toBeTruthy();
    expect(card('OpenCode').getByRole('button', { name: 'Download OpenCode' })).toBeTruthy();
  });

  it('shows an agent with one way by its state alone, one not found as such with its Options, and one off with its switch', async () => {
    const openCode = summary({ id: 'system:opencode', kind: 'system', runtimeId: 'opencode', state: 'connected', forgettable: false,
      own: { found: true, version: '1.2.3', usable: true } });
    const grok: AgentRuntimeDescriptor = { ...OPENCODE_ACP_PROFILE.descriptor, id: 'grok-acp', displayName: 'Grok' };
    const missing = summary({ id: 'system:grok-acp', kind: 'system', runtimeId: 'grok-acp', state: 'error', forgettable: false,
      error: { code: 'RUNTIME_UNAVAILABLE', message: '' }, own: { found: false, usable: false, reason: 'NOT_FOUND' } });
    const antigravity = ANTIGRAVITY_ACP_PROFILE.descriptor;
    const signedOut = summary({ id: `system:${antigravity.id}`, kind: 'system', runtimeId: antigravity.id, state: 'expired', forgettable: false,
      own: { found: true, version: '1.6.4', usable: false, reason: 'SIGNED_OUT', signInCommand: 'agy login' } });
    const host = thisComputer([CODEX_LOGIN, OPENAI_KEY, CHATGPT, openCode, missing, signedOut]);
    render(<AgentsSettings local={host.local({ runtimes: [runtime(grok, createRuntimeReadiness('NOT_INSTALLED', 'Grok was not found.')), RUNTIMES[0]!, runtime(OPENCODE_ACP_PROFILE.descriptor), runtime(antigravity)],
      settings: { disabledRuntimeIds: ['codex'] } })} />);
    await screen.findByRole('group', { name: 'OpenCode' });
    expect(screen.getAllByRole('group').map((row) => row.getAttribute('aria-label')).filter(Boolean)).toEqual(['Grok', 'Codex', 'OpenCode', 'Antigravity']);
    expect(rowState('OpenCode')).toBe('On this computer');
    expect(card('OpenCode').queryByRole('group', { name: /connects$/u })).toBeNull();
    // Signed out, with nothing to choose: the row says what to run.
    expect(rowState('Antigravity')).toBe('Not connected');
    expect(card('Antigravity').getByRole('status').textContent).toBe('Sign in with this command, then check again: agy login');
    expect(card('Antigravity').getByRole('button', { name: 'Copy command' })).toBeTruthy();
    // Off: its switch to turn it on, and nothing else.
    expect(rowState('Codex')).toBe('Off');
    expect(card('Codex').queryByRole('group', { name: /connects$/u })).toBeNull();
    expect(card('Codex').queryByText('Options')).toBeNull();
    fireEvent.click(card('Codex').getByRole('switch', { name: 'Codex' }));
    await waitFor(() => expect(host.onSetAppSettings).toHaveBeenCalledWith({ disabledRuntimeIds: [] }));
    // Not found, with nothing to download here: Options to name it. Where there is a download, that is its step.
    expect(rowState('Grok')).toBe('Not found');
    expect(card('Grok').getByText('Options')).toBeTruthy();
    await host.downloading('grok-acp', { bytes: 150_000_000, diskBytes: 480_000_000 });
    expect(rowState('Grok')).toBe('Not downloaded');
    expect(card('Grok').getByText('Downloads 150 MB')).toBeTruthy();
    fireEvent.click(card('Grok').getByRole('button', { name: 'Download Grok' }));
    expect(host.downloadOps.startProgramDownload).toHaveBeenCalledWith({ id: 'grok-acp' });
  });

  it('stands ready to sign in on an agent\'s first way where nothing is chosen, and stores no choice for it', async () => {
    const none = summary({ ...CODEX_LOGIN, state: 'error', error: { code: 'RUNTIME_UNAVAILABLE', message: '' }, own: { found: false, usable: false, reason: 'NOT_FOUND' } });
    const host = thisComputer([none, OPENAI_KEY, CHATGPT], {});
    render(<AgentsSettings local={host.local({
      runtimes: [runtime(CODEX_RUNTIME_DESCRIPTOR, createRuntimeReadiness('NOT_INSTALLED', 'Codex was not found.'))]
    })} />);
    await host.downloading('codex', { bytes: 147_801_584, diskBytes: 536_323_614 });
    const codex = await cardShown('Codex');
    expect(rowState('Codex')).toBe('Not connected');
    expect(ways(codex)).toEqual([['ChatGPT plan', true], ['API key', false]]);
    expect(codex.getByText('Downloads 148 MB')).toBeTruthy();
    fireEvent.click(codex.getByRole('button', { name: 'Sign in' }));
    expect(host.ops.startConnectionSignIn).toHaveBeenCalledWith({ connectionId: CHATGPT.id, method: 'BROWSER' });
    expect(host.onChooseSource).not.toHaveBeenCalled();
    await host.updated({ ...CHATGPT, state: 'connecting', signIn: { id: 'sign-in-1', startedAt: '' } });
    await host.downloading('codex');
    expect(rowState('Codex')).toBe('Signing in…');
  });

  it('holds the switch while turns run, says why beside it, and blocks every way while a named executable cannot run', async () => {
    const failing = summary({ ...CODEX_LOGIN, state: 'error', error: { code: 'RUNTIME_UNAVAILABLE', message: '' }, runningTurns: 2,
      own: { found: true, version: '0.141.0', usable: false, reason: 'FAILED' } });
    const host = thisComputer([failing, OPENAI_KEY, CHATGPT]);
    render(<AgentsSettings local={host.local({ settings: { runtimeExecutablePaths: { codex: '/opt/codex' } } })} />);
    const codex = await cardShown('Codex');
    const toggle = codex.getByRole('switch', { name: 'Codex' }) as HTMLButtonElement;
    expect(waits(toggle)).toBe(true);
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toBe('2 turns running');
    // A turn whose recovery waits holds it too, as the core refuses it; none, and it is free.
    await host.updated({ ...failing, runningTurns: 0, recoveringTurns: 1 });
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toBe('Recovery required');
    await host.updated({ ...failing, runningTurns: 0 });
    expect(waits(toggle)).toBe(false);
    expect(rowState('Codex')).toBe('Custom executable could not run');
    expect(codex.queryByRole('group', { name: /connects$/u })).toBeNull();
    expect((codex.getByText('Options').closest('details') as HTMLDetailsElement).open).toBe(true);
    expect(codex.getByText('Custom executable')).toBeTruthy();
  });

  it('applies an agent\'s declared options on change, and says a restart they wait for', async () => {
    const restarting = runtime(CODEX_RUNTIME_DESCRIPTOR, createRuntimeReadiness('READY', 'Ready.', {
      diagnostics: [{ code: 'RUNTIME_RESTART_REQUIRED', severity: 'WARNING', stage: 'CONFIGURATION', message: 'Codex restarts with these settings once its turns end.' }]
    }));
    const host = thisComputer([CODEX_LOGIN, OPENAI_KEY, CHATGPT]);
    render(<AgentsSettings local={host.local({ runtimes: [restarting], settings: { runtimeOptions: { codex: { webSearch: 'cached' } } } })} />);
    const codex = await cardShown('Codex');
    expect(codex.getByRole('combobox', { name: 'Internet access' }).textContent).toBe('Cached search');
    await pick(codex.getByRole('combobox', { name: 'Internet access' }), /^Live/u);
    fireEvent.click(codex.getByRole('switch', { name: 'MCP servers' }));
    await waitFor(() => expect(host.onSetAppSettings.mock.calls).toEqual([
      [{ runtimeOptions: { codex: { webSearch: 'live' } } }], [{ runtimeOptions: { codex: { mcpServers: 'on' } } }]
    ]));
    expect(codex.getByText('Codex restarts with these settings once its turns end.')).toBeTruthy();
  });

  it('holds an option the browser development boundary does not allow at its default, saying why', async () => {
    const host = thisComputer([CODEX_LOGIN, OPENAI_KEY, CHATGPT]);
    render(<AgentsSettings local={host.local({ runtimes: [{ ...runtime(CODEX_RUNTIME_DESCRIPTOR), optionsHeld: 'Desktop app only' }] })} />);
    const codex = await cardShown('Codex');
    for (const control of [codex.getByRole('combobox', { name: 'Internet access' }), codex.getByRole('switch', { name: 'MCP servers' })]) {
      expect(waits(control)).toBe(true);
      expect(document.getElementById(control.getAttribute('aria-describedby')!)?.textContent).toBe('Desktop app only');
    }
  });

  it('says a provider-inert profile\'s reason on every row in place of its ways', async () => {
    const inert = 'Agents are off while deterministic seed scenarios are loaded.';
    const host = thisComputer([CODEX_LOGIN, OPENAI_KEY, CHATGPT]);
    render(<AgentsSettings local={host.local({ runtimes: [runtime(CODEX_RUNTIME_DESCRIPTOR, createRuntimeReadiness('DISABLED', inert))] })} />);
    const codex = await cardShown('Codex');
    expect(rowState('Codex')).toBe(inert);
    expect(codex.queryByRole('group', { name: /connects$/u })).toBeNull();
  });

  it('rechecks the runtimes and every connection', async () => {
    const host = thisComputer([CODEX_LOGIN, OPENAI_KEY, CHATGPT]);
    render(<AgentsSettings local={host.local()} />);
    await cardShown('Codex');
    fireEvent.click(screen.getByRole('button', { name: 'Recheck' }));
    await waitFor(() => expect(host.onRecheck).toHaveBeenCalledTimes(1));
    expect(host.ops.listConnections).toHaveBeenLastCalledWith({ check: true });
    expect(host.ops.listConnections).toHaveBeenCalledTimes(2);
  });

  it('makes a chosen source its agent\'s active one, and shows its step at once', async () => {
    const host = thisComputer([CODEX_LOGIN, OPENAI_KEY, CHATGPT, CLAUDE_LOGIN, CLAUDE], {});
    render(<AgentsSettings local={host.local({ keys: host.keys })} />);
    // Nothing chosen and the own login signed out: the first way stands ready, and the agent says it is not connected.
    const anthropic = await cardShown('Claude');
    expect(ways(anthropic)).toEqual([['Claude plan', true], ['Claude on this computer', false]]);
    expect(rowState('Claude')).toBe('Not connected');
    fireEvent.click((await cardShown('Codex')).getByRole('radio', { name: 'API key' }));
    expect(ways(card('Codex'))[1]).toEqual(['API key', true]);
    expect(card('Codex').getByLabelText('OpenAI API key')).toBeTruthy();
    await waitFor(() => expect(host.onChooseSource).toHaveBeenCalledWith('codex', OPENAI_KEY.id));
  });

  it('shows each sign-in step in the chosen source\'s area: the browser, a device code to copy, and a pasted code that did not work', async () => {
    const host = thisComputer([CHATGPT, CODEX_LOGIN, CLAUDE, CLAUDE_LOGIN]);
    render(<AgentsSettings local={host.local()} />);
    fireEvent.click(await (await cardShown('Codex')).findByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(host.ops.startConnectionSignIn).toHaveBeenCalledWith({ connectionId: 'conn-chatgpt', method: 'BROWSER' }));

    await host.updated({ ...CHATGPT, state: 'connecting', signIn: { id: 's1', startedAt: '', step: { kind: 'BROWSER', url: 'https://auth.openai.com/oauth/authorize' } } });
    // Main opened the page; a person who closed it opens it again.
    expect(card('Codex').getByText('Finish the sign-in in your browser.')).toBeTruthy();
    expect(card('Codex').getByRole<HTMLAnchorElement>('link', { name: 'Open page' }).href).toBe('https://auth.openai.com/oauth/authorize');
    fireEvent.click(card('Codex').getByRole('button', { name: 'Use a code instead' }));
    await waitFor(() => expect(host.ops.startConnectionSignIn).toHaveBeenLastCalledWith({ connectionId: 'conn-chatgpt', method: 'DEVICE_CODE' }));
    // The core takes one sign-in at a time: the browser's ends first.
    expect(host.ops.cancelConnectionSignIn).toHaveBeenCalledWith({ signInId: 's1' });
    expect(host.ops.cancelConnectionSignIn.mock.invocationCallOrder[0]).toBeLessThan(host.ops.startConnectionSignIn.mock.invocationCallOrder.at(-1)!);

    await host.updated({ ...CHATGPT, state: 'connecting', signIn: { id: 's1', startedAt: '',
      step: { kind: 'DEVICE_CODE', url: 'https://auth.openai.com/codex/device', code: 'ABCD1234', expiresAt: '' } } });
    expect(card('Codex').getByText('Enter this code at auth.openai.com/codex/device.')).toBeTruthy();
    expect(card('Codex').getByText('ABCD-1234')).toBeTruthy();
    // Groups of the provider's own stay: its page asks for what a person reads here.
    await host.updated({ ...CHATGPT, state: 'connecting', signIn: { id: 's1', startedAt: '',
      step: { kind: 'DEVICE_CODE', url: 'https://auth.openai.com/codex/device', code: 'PWS1-VA8YY', expiresAt: '' } } });
    expect(card('Codex').getByText('PWS1-VA8YY')).toBeTruthy();
    expect(card('Codex').getByRole('button', { name: 'Copy code' })).toBeTruthy();
    // The page a code is entered on, opened outside the app as any link is.
    expect(card('Codex').getByRole<HTMLAnchorElement>('link', { name: 'Open page' }).href).toBe('https://auth.openai.com/codex/device');
    fireEvent.click(card('Codex').getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(host.ops.cancelConnectionSignIn).toHaveBeenLastCalledWith({ signInId: 's1' }));

    // Claude's sign-in page shows a code, which goes only to the sign-in on This computer.
    await host.updated({ ...CLAUDE, state: 'connecting', signIn: { id: 's2', startedAt: '', step: { kind: 'PASTE_CODE', url: 'https://claude.ai/oauth/authorize' } } });
    expect(card('Claude').getByText('Paste the code from the sign-in page.')).toBeTruthy();
    fireEvent.change(card('Claude').getByRole('textbox', { name: 'Code from the sign-in page' }), { target: { value: ' code#state ' } });
    fireEvent.click(card('Claude').getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(host.ops.submitConnectionCode).toHaveBeenCalledWith({ signInId: 's2', code: 'code#state' }));
    await host.updated({ ...CLAUDE, state: 'connecting', signIn: { id: 's2', startedAt: '', step: { kind: 'PASTE_CODE', url: 'https://claude.ai/oauth/authorize', rejected: true } } });
    expect(card('Claude').getByText('That code didn\'t work. Paste it again.')).toBeTruthy();

    await host.updated({ ...CLAUDE, state: 'connected', account: { label: 'dana@example.com', plan: 'Max' } });
    expect(card('Claude').getByText('dana@example.com')).toBeTruthy();
    expect(rowState('Claude')).toBe('Claude Max');
    expect(card('Claude').getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(card('Claude').queryByRole('textbox')).toBeNull();
  });

  it('says how many running turns signing out stops before it stops them, and asks nothing when none run', async () => {
    const host = thisComputer([
      { ...CLAUDE, state: 'connected', account: { label: 'dana@example.com', plan: 'Max' }, runningTurns: 2 },
      { ...CHATGPT, state: 'connected', account: { label: 'dana@example.com', plan: 'Plus' } }, CODEX_LOGIN, CLAUDE_LOGIN
    ]);
    render(<AgentsSettings local={host.local()} />);
    fireEvent.click(await (await cardShown('Claude')).findByRole('button', { name: 'Sign out' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Sign out of Claude plan?' }));
    expect(dialog.getByText('It stops 2 running turns.')).toBeTruthy();
    expect(host.ops.disconnectConnection).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(host.ops.disconnectConnection).toHaveBeenCalledWith({ connectionId: 'conn-claude' }));

    fireEvent.click(card('Codex').getByRole('button', { name: 'Sign out' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(host.ops.disconnectConnection).toHaveBeenCalledWith({ connectionId: 'conn-chatgpt' }));
  });

  it('takes a sign-out that failed on the way again', async () => {
    const host = thisComputer([{ ...CLAUDE, state: 'revoked', error: { code: 'RUNTIME_UNAVAILABLE', message: '' } }, CLAUDE_LOGIN, CHATGPT, CODEX_LOGIN]);
    render(<AgentsSettings local={host.local()} />);
    expect(await (await cardShown('Claude')).findByText('Sign-out didn\'t finish.')).toBeTruthy();
    fireEvent.click(card('Claude').getByRole('button', { name: 'Sign out again' }));
    await waitFor(() => expect(host.ops.disconnectConnection).toHaveBeenCalledWith({ connectionId: 'conn-claude' }));
  });

  it('gives a key to the desktop\'s bridge alone, never to a host operation, and takes none without a keychain', async () => {
    const host = thisComputer([OPENAI_KEY, CHATGPT, { ...ANTHROPIC_KEY, state: 'error', error: { code: 'KEY_REFUSED', message: '' } }, CLAUDE],
      { codex: OPENAI_KEY.id, 'claude-agent-acp': ANTHROPIC_KEY.id });
    const view = render(<AgentsSettings local={host.local({ keys: host.keys })} />);
    expect((await cardShown('Claude')).getByText('Anthropic refused this key. Enter a new one.')).toBeTruthy();
    const field = await card('Codex').findByLabelText('OpenAI API key') as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: 'sk-test-0000wxyz' } });
    fireEvent.click(card('Codex').getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(host.keys.save).toHaveBeenCalledWith({ connectionId: 'conn-openai', key: 'sk-test-0000wxyz' }));
    const sent = Object.values(host.ops).flatMap((op) => op.mock.calls.flat());
    expect(JSON.stringify(sent)).not.toContain('sk-test-0000wxyz');
    view.unmount();

    // A system without an OS keychain keeps no keys: no field to type one into, and the reason in its place.
    cleanup();
    const linux = thisComputer([OPENAI_KEY, CHATGPT], { codex: OPENAI_KEY.id });
    linux.keys.available.mockResolvedValue(false);
    render(<AgentsSettings local={linux.local({ keys: linux.keys })} />);
    await screen.findByRole('group', { name: 'Codex' });
    await waitFor(() => expect(linux.keys.available).toHaveBeenCalled());
    expect(card('Codex').queryByLabelText('OpenAI API key')).toBeNull();
    expect(await card('Codex').findByText('This computer can\'t keep keys safely. Use your ChatGPT plan instead.')).toBeTruthy();
  });

  it('forgets a source the core says has something to remove, from the quiet overflow, which comes back under a new id', async () => {
    const host = thisComputer([{ ...CHATGPT, state: 'expired', forgettable: true }, CODEX_LOGIN]);
    render(<AgentsSettings local={host.local()} />);
    fireEvent.keyDown(await (await cardShown('Codex')).findByRole('button', { name: 'More for ChatGPT plan' }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Forget…' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Forget ChatGPT plan?' })).getByRole('button', { name: 'Forget ChatGPT plan' }));
    await waitFor(() => expect(host.ops.forgetConnection).toHaveBeenCalledWith({ connectionId: 'conn-chatgpt' }));
    await waitFor(() => expect(host.store.state().connections?.map((connection) => connection.id)).toEqual(['system:codex', 'conn-chatgpt-new']));
  });
});
