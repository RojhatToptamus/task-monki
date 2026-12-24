import { describe, expect, it } from 'vitest';
import type { ConnectionBilling, ConnectionSummary } from '../../shared/connections';
import type { AgentRuntimeState } from '../../shared/contracts';
import { billedTo, sameBilling, signInMethods, sourceName, sourceView } from './connections';
import { agentSourceState } from './agentSourceState';
import { RUNNER_CONNECTION_WORDS } from '../../shared/connections';
import { runnerCard, runnerPicker, runnerTaskRuntimes, type RunnerCard } from './runnerConnections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import { RUNNER_CLAUDE, RUNNER_CODEX } from '../test/runnerIdentity';
const RUNNER = { kind: 'RUNNER', hostId: 'host-1' } as const;

function onRunner(overrides: Partial<ConnectionSummary> & Pick<ConnectionSummary, 'id' | 'kind'>): ConnectionSummary {
  return { runtimeId: 'claude-agent-acp', place: RUNNER, state: 'disconnected', runningTurns: 0, forgettable: false, ...overrides };
}

const KEY = onRunner({ id: '00000000-0000-4000-8000-000000000001', kind: 'anthropic-key' });
const TEAM = onRunner({ id: 'system:claude-agent-acp', kind: 'system', state: 'connected' });

function card(input: Partial<Parameters<typeof runnerCard>[0]> = {}): RunnerCard {
  return runnerCard({ agent: RUNNER_CLAUDE, online: true, facts: { personalKeys: 'AVAILABLE' }, read: { connections: [KEY, TEAM] }, ...input });
}

describe('an agent\'s row on a runner', () => {
  it('offers nothing while the runner is offline, or went away as it was read', () => {
    expect(card({ online: false })).toEqual({ kind: 'OFFLINE' });
    expect(card({ read: { error: { offline: true } } })).toEqual({ kind: 'OFFLINE' });
  });

  it('runs on the team\'s account where nothing of the person\'s own is offered', () => {
    // An agent that declares no way of a person's own there; a runner that says nothing of keys.
    expect(card({ agent: { ...RUNNER_CODEX, ways: [] } })).toEqual({ kind: 'TEAM' });
    expect(runnerCard({ agent: RUNNER_CLAUDE, online: true, read: {} })).toEqual({ kind: 'TEAM' });
    // Where the runner takes none, no plan signs in and no key is kept; nor where the admins turned members' own accounts off.
    expect(card({ facts: { personalKeys: 'NO_AGENT_USER' } })).toEqual({ kind: 'TEAM' });
    const keyOnly = { ...RUNNER_CLAUDE, ways: RUNNER_CLAUDE.ways.filter((way) => way.way === 'KEY') };
    expect(card({ agent: keyOnly, facts: { personalKeys: 'NO_KEY_STORE' } })).toEqual({ kind: 'TEAM' });
    expect(card({ facts: { personalKeys: 'AVAILABLE', membersOwnAccounts: false } })).toEqual({ kind: 'TEAM' });
    expect(card({ facts: { personalKeys: 'AVAILABLE', membersOwnAccounts: true } }).kind).toBe('SOURCES');
  });

  it('reads the person\'s own connections first, and says so when they could not be read', () => {
    expect(card({ read: {} })).toEqual({ kind: 'CHECKING' });
    expect(card({ read: { error: { offline: false } } })).toEqual({ kind: 'UNREAD' });
  });

  it('offers the person\'s own key and the team\'s account, the team\'s chosen until they choose, as the runner resolves a turn\'s source', () => {
    const shown = card() as Extract<RunnerCard, { kind: 'SOURCES' }>;
    expect(shown.sources.map((source) => sourceName(source, RUNNER_CLAUDE))).toEqual(['API key', 'Team account']);
    expect(shown.chosen?.id).toBe(TEAM.id);
    // Chosen, the key is what pays, kept or not: nothing falls back to the team's account.
    expect((card({ read: { connections: [KEY, TEAM], active: { 'claude-agent-acp': KEY.id } } }) as typeof shown).chosen?.id).toBe(KEY.id);
  });

  it('offers the person\'s own plan where the runner takes people\'s accounts, and a key only where it keeps keys', () => {
    const plan = onRunner({ id: '00000000-0000-4000-8000-000000000002', kind: 'claude-plan' });
    const kinds = (input: Partial<Parameters<typeof runnerCard>[0]>) => (card({ read: { connections: [plan, KEY, TEAM] }, ...input }) as Extract<RunnerCard, { kind: 'SOURCES' }>)
      .sources.map((source) => [source.kind, sourceName(source, RUNNER_CLAUDE)]);
    expect(kinds({})).toEqual([['claude-plan', 'Claude plan'], ['anthropic-key', 'API key'], ['system', 'Team account']]);
    expect(kinds({ facts: { personalKeys: 'NO_KEY_STORE' } })).toEqual([['claude-plan', 'Claude plan'], ['system', 'Team account']]);
    // A way the runner does not declare for people is never offered, whatever it lists.
    expect(kinds({ agent: { ...RUNNER_CLAUDE, ways: RUNNER_CLAUDE.ways.filter((way) => way.way === 'KEY') } })).toEqual([['anthropic-key', 'API key'], ['system', 'Team account']]);
    // The row says the person's own as theirs, by the plan the runner read, and the team's account by its one name.
    expect(agentSourceState({ ...plan, state: 'connected', account: { label: 'ali@example.invalid', plan: 'Max' } }, RUNNER_CLAUDE)).toEqual({ text: 'Your Claude Max' });
    expect(agentSourceState({ ...KEY, state: 'connected' }, RUNNER_CLAUDE)).toEqual({ text: 'Your API key' });
    expect(agentSourceState(TEAM, RUNNER_CLAUDE)).toEqual({ text: 'Team account' });
    expect(agentSourceState({ ...TEAM, state: 'error' }, RUNNER_CLAUDE)).toEqual({ text: 'Team account not working', tone: 'blocked' });
    // The chosen source that does not run is named, never a bare state beside one that does.
    expect(agentSourceState(plan, RUNNER_CLAUDE)).toEqual({ text: 'Claude plan not connected', tone: 'waiting' });
    expect(agentSourceState(undefined, RUNNER_CLAUDE)).toEqual({ text: 'Not connected', tone: 'waiting' });
  });

  it('signs a plan in on a runner by the ways the runner declares: a device code, or the page whose code is pasted back', () => {
    // The runner declares a device code alone for a plan that has one: a browser sign-in there may return
    // to the runner's own address, which the person's browser never reaches. The page follows it.
    const codexPlan = onRunner({ id: '00000000-0000-4000-8000-000000000003', kind: 'chatgpt-plan', runtimeId: 'codex' });
    const claudePlan = onRunner({ id: '00000000-0000-4000-8000-000000000002', kind: 'claude-plan' });
    expect(signInMethods(codexPlan, RUNNER_CODEX)).toEqual(['DEVICE_CODE']);
    expect(signInMethods(claudePlan, RUNNER_CLAUDE)).toEqual(['BROWSER']);
    // The page keeps no rule of its own beside the runner's: what it declares is what it offers.
    const declaresBoth = { ...RUNNER_CODEX, ways: [{ kind: 'chatgpt-plan', way: 'PLAN' as const, signIn: ['BROWSER' as const, 'DEVICE_CODE' as const], runner: true as const }] };
    expect(signInMethods(codexPlan, declaresBoth)).toEqual(['BROWSER', 'DEVICE_CODE']);
    // One way, so no second offered beside Sign in.
    expect(sourceView(codexPlan, RUNNER_CODEX)).toMatchObject({ primary: 'SIGN_IN', secondary: [] });
    // Its step says where to enter the code, and until when.
    const step = { kind: 'DEVICE_CODE' as const, url: 'https://auth.openai.com/codex/device', code: 'ABCD1234', expiresAt: new Date(Date.now() + 900_000).toISOString() };
    const signing = sourceView({ ...codexPlan, state: 'connecting', signIn: { id: 's1', startedAt: '', step } }, RUNNER_CODEX);
    expect(signing.line[0]).toBe('Enter this code at auth.openai.com/codex/device.');
    expect(signing.line[1]).toMatch(/^Expires \S/u);
    expect(signing.secondary).toEqual(['CANCEL']);
  });

  it('says the team\'s account as a member reads it: whether it runs, never the operator\'s steps', () => {
    expect(sourceView(TEAM, RUNNER_CLAUDE)).toMatchObject({ line: [], secondary: [], keyField: false });
    expect(sourceView({ ...TEAM, state: 'error', error: { code: 'RUNTIME_UNAVAILABLE', message: '' } }, RUNNER_CLAUDE))
      .toMatchObject({ line: [RUNNER_CONNECTION_WORDS.teamAccountDown], tone: 'blocked', secondary: [], keyField: false });
    // A team key that does not work is an admin's to fix, as its turns' refusal says.
    expect(sourceView({ ...TEAM, state: 'disconnected', error: { code: 'KEY_REFUSED', message: RUNNER_CONNECTION_WORDS.teamAccountDown } }, RUNNER_CLAUDE))
      .toMatchObject({ line: [RUNNER_CONNECTION_WORDS.teamAccountDown], tone: 'blocked' });
  });
});

describe('whom a runner turn billed, in its source\'s few words', () => {
  const key: ConnectionBilling = { connectionId: KEY.id, kind: 'anthropic-key' };
  const team: ConnectionBilling = { connectionId: 'system:claude-agent-acp', kind: 'system' };

  it('names a key by its provider and the runner\'s own login as the team\'s account, and is said again only when the account changes', () => {
    const agents = [RUNNER_CLAUDE, RUNNER_CODEX];
    expect(billedTo(key, agents)).toBe('Anthropic API key');
    expect(billedTo(team, agents)).toBe('Team account');
    expect(sameBilling(key, { ...key })).toBe(true);
    expect(sameBilling(key, team)).toBe(false);
    expect(sameBilling(key, undefined)).toBe(false);
  });
});

describe('the runtimes a runner task may take', () => {
  const runtime = (id: string) => ({ preflight: { runtime: { id } }, models: [] }) as unknown as AgentRuntimeState;
  const claude = runtime('claude-agent-acp');
  const codex = runtime('codex');
  const plan = onRunner({ id: '00000000-0000-4000-8000-000000000003', kind: 'chatgpt-plan', runtimeId: 'codex', state: 'connected' });
  const codexTeam = onRunner({ id: 'system:codex', kind: 'system', runtimeId: 'codex', state: 'connected' });
  const claudeTeam = onRunner({ id: 'system:claude-agent-acp', kind: 'system', runtimeId: 'claude-agent-acp', state: 'disconnected' });
  const ids = (shown: AgentRuntimeState[]) => shown.map((candidate) => candidate.preflight.runtime.id);

  it('offers each runtime whose active source for the person is connected, the team\'s or their own', () => {
    expect(ids(runnerTaskRuntimes([claude, codex], [plan, codexTeam, claudeTeam], { codex: plan.id }))).toEqual(['codex']);
    expect(ids(runnerTaskRuntimes([claude, codex], [plan, codexTeam, claudeTeam], { codex: codexTeam.id }))).toEqual(['codex']);
    expect(ids(runnerTaskRuntimes([claude, codex], [plan, codexTeam, { ...claudeTeam, state: 'connected' }], {}))).toEqual(['claude-agent-acp', 'codex']);
    // Chosen but signed out.
    expect(ids(runnerTaskRuntimes([claude, codex], [{ ...plan, state: 'expired' }, codexTeam, claudeTeam], { codex: plan.id }))).toEqual([]);
    // A runtime with no connection here runs on the runner's own account.
    expect(ids(runnerTaskRuntimes([claude, codex], [plan, codexTeam], { codex: plan.id }))).toEqual(['claude-agent-acp', 'codex']);
    // A runner that keeps no connections offers every runtime it has.
    expect(ids(runnerTaskRuntimes([claude, codex], undefined, {}))).toEqual(['claude-agent-acp', 'codex']);
  });

  // A runner that takes people's accounts sends its runtimes with no models of their own: the team's
  // catalogs list them.
  it('offers the team\'s live models beside the person\'s own where the runtimes bring none', () => {
    const model = (runtimeId: string, name: string, connectionId: string) => ({ id: `${runtimeId}:${name}`, runtimeId, model: name, connectionId }) as unknown as ConnectionCatalog['models'][number];
    const catalog = (connectionId: string, runtimeId: string, names: string[]) => ({ connectionId, runtimeId, models: names.map((name) => model(runtimeId, name, connectionId)), state: 'connected', startable: true }) as ConnectionCatalog;
    const picker = runnerPicker([claude, codex], {
      connections: [plan, codexTeam, { ...claudeTeam, state: 'connected' }],
      catalogs: [catalog(plan.id, 'codex', ['gpt-5.4-mini']), catalog(codexTeam.id, 'codex', ['gpt-5.5']), catalog(claudeTeam.id, 'claude-agent-acp', ['opus', 'sonnet'])]
    });
    expect(picker.models.map((entry) => [entry.model, (entry as { connectionId?: string }).connectionId])).toEqual([
      ['gpt-5.4-mini', plan.id], ['gpt-5.5', 'system:codex'], ['opus', 'system:claude-agent-acp'], ['sonnet', 'system:claude-agent-acp']
    ]);
  });
});
