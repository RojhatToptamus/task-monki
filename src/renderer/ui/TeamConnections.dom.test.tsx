import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  RUNNER_CONNECTION_WORDS,
  type ActiveConnections,
  type AddConnectionKeyRequest,
  type ConnectionSignInStep,
  type ConnectionSummary,
  type StartRunnerSignInRequest,
  type SubmitRunnerConnectionCodeRequest
} from '../../shared/connections';
import type { AppUpdateEvent } from '../../shared/contracts';
import type { RunnerConnectionOperations, TeamConnectionOperations } from '../api/connections';
import { HostRequestError } from '../api/hostTransports';
import type { TeamRunner } from '../api/hubClient';
import { createRunnerConnectionsStore, type RunnerIdentities } from '../api/runnerConnections';
import { testRunnerIdentity, type TestRunnerIdentity } from '../test/runnerIdentity';
import { AgentsSettings } from './AgentsSettings';

const HOST = 'host-1';
const PERSON = 'person-1';
const KEY = 'sk-ant-test-0000wxyz';
const PLACE = { kind: 'RUNNER', hostId: HOST } as const;
const SIGN_IN = '00000000-0000-4000-8000-0000000000aa';
const MY_KEY: ConnectionSummary = {
  id: '00000000-0000-4000-8000-000000000001', kind: 'anthropic-key', runtimeId: 'claude-agent-acp', place: PLACE,
  state: 'disconnected', runningTurns: 0, forgettable: false
};
const TEAM: ConnectionSummary = { id: 'system:claude-agent-acp', kind: 'system', runtimeId: 'claude-agent-acp', place: PLACE, state: 'connected', runningTurns: 0, forgettable: false };
const MY_PLAN: ConnectionSummary = {
  id: '00000000-0000-4000-8000-000000000002', kind: 'claude-plan', runtimeId: 'claude-agent-acp', place: PLACE,
  state: 'disconnected', runningTurns: 0, forgettable: false
};
const CODE = 'test-code#test-state';
const SIGN_IN_PAGE = 'https://claude.ai/oauth/authorize?code=true&state=test';
const MY_CHATGPT: ConnectionSummary = {
  id: '00000000-0000-4000-8000-000000000003', kind: 'chatgpt-plan', runtimeId: 'codex', place: PLACE, state: 'disconnected', runningTurns: 0, forgettable: false
};
const MY_OPENAI_KEY: ConnectionSummary = {
  id: '00000000-0000-4000-8000-000000000004', kind: 'openai-key', runtimeId: 'codex', place: PLACE, state: 'disconnected', runningTurns: 0, forgettable: false
};
const CODEX_TEAM: ConnectionSummary = { id: 'system:codex', kind: 'system', runtimeId: 'codex', place: PLACE, state: 'connected', runningTurns: 0, forgettable: false };
const OPENAI_KEY = 'sk-proj-test-0000abcd';
/** The team's key for Claude on the runner, as an admin reads it. */
const TEAM_KEY: ConnectionSummary = {
  id: '00000000-0000-4000-8000-000000000010', kind: 'anthropic-key', runtimeId: 'claude-agent-acp', place: PLACE, state: 'disconnected', runningTurns: 0, forgettable: false
};
const TEAM_KEY_VALUE = 'sk-ant-team-0000wxyz';

/** Pins kept in memory, as the desktop keeps them in its profile. */
function pins(initial: Record<string, string> = {}): RunnerIdentities & { held: Record<string, string> } {
  const held = { ...initial };
  return { held, pinned: (hostId) => held[hostId], pin: (hostId, key) => { held[hostId] = key; } };
}

/**
 * A runner of the person's team as the page reaches it through the hub: its facts in the directory,
 * the person's own connections there, which its operations answer as they now stand, and the person
 * events the hub sends them, after which the page reads them again.
 */
async function teamRunner(options: { answers?: Array<'ok' | 'stale'>; facts?: Partial<NonNullable<TeamRunner['connections']>> | null;
  state?: TeamRunner['state']; active?: ActiveConnections; connections?: ConnectionSummary[]; step?: ConnectionSignInStep } = {}) {
  const identity: TestRunnerIdentity = await testRunnerIdentity(HOST);
  let connections: ConnectionSummary[] = options.connections ?? [MY_KEY, TEAM];
  let active: ActiveConnections = options.active ?? {};
  const answers = options.answers ?? ['ok'];
  const challenges: string[] = [];
  const opened: string[] = [];
  let emit: ((event: AppUpdateEvent) => void) | undefined;
  const ops = {
    listConnections: vi.fn(async (_input?: { check?: boolean }) => connections),
    getActiveConnections: vi.fn(async () => active),
    getConnectionCatalog: vi.fn(async () => []),
    setActiveConnection: vi.fn(async (input: { runtimeId: string; connectionId: string }) => {
      active = { ...active, [input.runtimeId]: input.connectionId };
      return active;
    }),
    disconnectConnection: vi.fn(async (input: { connectionId: string }) => connections.find((connection) => connection.id === input.connectionId)!),
    forgetConnection: vi.fn(async (input: { connectionId: string }) => connections.find((connection) => connection.id === input.connectionId)!),
    getSealChallenge: vi.fn(async () => {
      const challenge = `challenge-${challenges.length}-${'y'.repeat(24)}`;
      challenges.push(challenge);
      return { challenge, expiresAt: '2026-11-21T00:05:00.000Z' };
    }),
    // The runner opens the seal for the context it rebuilds from the verified call; a stale one it refuses.
    addConnectionKey: vi.fn(async (input: AddConnectionKeyRequest) => {
      if ((answers.shift() ?? 'ok') === 'stale') throw new HostRequestError('The runner did not take that.', 'INVALID');
      opened.push(await identity.open(input.sealed, { personId: PERSON, connectionId: input.connectionId, challenge: challenges.at(-1)! }));
      connections = connections.map((connection) => (connection.id === input.connectionId ? { ...connection, state: 'connected', keyLastFour: 'wxyz' } : connection));
      const added = connections.find((connection) => connection.id === input.connectionId)!;
      // A key added where none is chosen becomes the person's source there.
      active = { ...active, [added.runtimeId]: active[added.runtimeId] ?? input.connectionId };
      return added;
    }),
    // The runner starts the plan's sign-in and answers with its first step.
    startConnectionSignIn: vi.fn(async (input: StartRunnerSignInRequest) => {
      connections = connections.map((connection) => (connection.id === input.connectionId ? { ...connection, state: 'connecting',
        signIn: { id: SIGN_IN, startedAt: '2026-11-21T00:00:00.000Z', step: options.step ?? { kind: 'PASTE_CODE', url: SIGN_IN_PAGE } } } : connection));
      return connections.find((connection) => connection.id === input.connectionId)!;
    }),
    // It opens the code as a code, for the sign-in's connection, and gives it to that sign-in alone.
    submitConnectionCode: vi.fn(async (input: SubmitRunnerConnectionCodeRequest) => {
      if ((answers.shift() ?? 'ok') === 'stale') throw new HostRequestError('The runner did not take that.', 'INVALID');
      opened.push(await identity.open(input.sealed, { purpose: 'connection-code', personId: PERSON, connectionId: input.connectionId, challenge: challenges.at(-1)! }));
      return connections.find((connection) => connection.id === input.connectionId)!;
    }),
    // The sign-in ends, and its connection is as it was before it.
    cancelConnectionSignIn: vi.fn(async (input: { signInId: string }) => {
      const signingIn = connections.find((connection) => connection.signIn?.id === input.signInId)!;
      const { signIn: _ended, ...ended } = { ...signingIn, state: 'disconnected' as const };
      connections = connections.map((connection) => (connection.id === ended.id ? ended : connection));
      return ended;
    })
  } satisfies RunnerConnectionOperations;
  // The team's connections there, which the runner answers an owner or admin alone.
  let teamConnections: ConnectionSummary[] = [TEAM_KEY, TEAM];
  const teamOps = {
    listTeamConnections: vi.fn(async () => teamConnections),
    getSealChallenge: ops.getSealChallenge,
    // The runner opens the seal as the admin's, and keeps the key as the team's.
    addTeamConnectionKey: vi.fn(async (input: AddConnectionKeyRequest) => {
      opened.push(await identity.open(input.sealed, { personId: PERSON, connectionId: input.connectionId, challenge: challenges.at(-1)! }));
      teamConnections = teamConnections.map((connection) => (connection.id === input.connectionId ? { ...connection, state: 'connected', keyLastFour: 'wxyz' } : connection));
      return teamConnections.find((connection) => connection.id === input.connectionId)!;
    }),
    removeTeamConnectionKey: vi.fn(async (input: { connectionId: string }) => {
      teamConnections = teamConnections.map((connection) => (connection.id === input.connectionId ? TEAM_KEY : connection));
      return TEAM_KEY;
    }),
    setMembersOwnAccounts: vi.fn(async (input: { allowed: boolean }) => input),
    readTeamUsage: vi.fn(async () => ({ month: '2026-11', people: [] }))
  } satisfies TeamConnectionOperations;
  const store = createRunnerConnectionsStore(ops, (listener) => {
    emit = listener;
    return () => { emit = undefined; };
  });
  const facts = options.facts === null ? undefined : { ...identity.facts, ...options.facts };
  const runner: TeamRunner = {
    hostId: HOST, organizationId: 'org-1', name: 'linux-runner', mayCreate: true, state: options.state ?? 'ONLINE',
    ...(options.state === 'OFFLINE' ? { offline: 'UNREACHABLE' as const, lastSeenAt: '2026-11-21T09:31:00.000Z' } : { lastSeenAt: null }),
    ...(facts ? { connections: facts } : {})
  };
  const readRunner = vi.fn(async () => runner);
  /** The runner said one of the person's own connections changed. */
  const changed = async (connection: ConnectionSummary) => {
    connections = connections.map((known) => (known.id === connection.id ? connection : known));
    await act(async () => {
      emit?.({ type: 'connection.updated', scope: { kind: 'APP' }, taskId: 'connections', payload: { connectionId: connection.id }, at: '' });
      await store.refresh();
    });
  };
  /** The Team section as the person reaches it; `admin`: they are an owner or admin of the runner's team. */
  const team = ({ admin, ...extra }: { identities?: RunnerIdentities; admin?: boolean } = {}) => ({
    runners: [runner],
    connections: { personId: PERSON, of: () => ({ store, ops }), readRunner, ...(admin ? { team: () => ({ ops: teamOps }) } : {}), ...extra }
  });
  return { identity, ops, teamOps, store, runner, readRunner, opened, changed, team };
}

/** An agent's row on the runner, opened in place: one row opens at a time. */
async function rowShown(name: string) {
  const head = await waitFor(() => {
    const group = screen.getByRole('group', { name });
    return within(group).queryByRole('button', { expanded: true }) ?? within(group).getByRole('button', { expanded: false });
  });
  if (head.getAttribute('aria-expanded') === 'false') fireEvent.click(head);
  return within(screen.getByRole('group', { name }));
}

function claude() {
  return within(screen.getByRole('group', { name: 'Claude on linux-runner' }));
}

function claudeShown() {
  return rowShown('Claude on linux-runner');
}

function codex() {
  return rowShown('Codex on linux-runner');
}

/** The ways an open row offers, and whether each is chosen. */
function ways(row: ReturnType<typeof within>) {
  return within(row.getByRole('group', { name: /^How .+ connects$/u })).getAllByRole('button')
    .map((way) => [way.textContent, way.getAttribute('aria-pressed')]);
}

/** Every value any of the runner's operations was called with, as the hub would carry it. */
function sent(ops: Record<string, { mock: { calls: unknown[][] } }>): string {
  return JSON.stringify(Object.values(ops).flatMap((op) => op.mock.calls));
}

describe.each([
  // The desktop pins a runner's host key on first use; the browser, which the hub serves, has nothing to pin.
  ['the desktop', true],
  ['the browser', false]
] as const)('Settings › Agents on a runner in %s', (_platform, desktop) => {
  it('adds a key sealed to the runner, never in the clear, and shows it kept', async () => {
    const runner = await teamRunner();
    const identities = desktop ? pins() : undefined;
    render(<AgentsSettings team={runner.team(identities ? { identities } : {})} />);
    // Nothing chosen: the team's account runs the person's turns there, as the row says.
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Claude on linux-runner' })).getByRole('button', { expanded: false }).textContent).toBe('ClaudeTeam account'));
    const card = await claudeShown();
    expect(ways(card)).toEqual([['API key', 'false'], ['Team account', 'true']]);
    // The team's account has no step of the person's.
    expect(card.queryByRole('button', { name: 'Save' })).toBeNull();
    // The runner named once, as its group.
    expect(screen.getByRole('heading', { name: 'linux-runner', level: 3 })).toBeTruthy();
    expect(runner.ops.listConnections).toHaveBeenCalledWith({ check: true });

    fireEvent.click(card.getByRole('button', { name: 'API key' }));
    await waitFor(() => expect(runner.ops.setActiveConnection).toHaveBeenCalledWith({ runtimeId: 'claude-agent-acp', connectionId: MY_KEY.id }));
    const field = await card.findByLabelText<HTMLInputElement>('Anthropic API key');
    expect(field.type).toBe('password');
    // Beside the field, who can read what is kept there.
    expect(card.getByRole('status').textContent).toBe(RUNNER_CONNECTION_WORDS.operatorCanRead);
    fireEvent.change(field, { target: { value: ` ${KEY} ` } });
    fireEvent.click(card.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(card.getByText('Key ending in wxyz')).toBeTruthy());
    expect(card.getByText('Your API key')).toBeTruthy();
    expect(runner.opened).toEqual([KEY]);
    expect(sent(runner.ops)).not.toContain(KEY);
    expect(card.getByRole('button', { name: 'Remove key' })).toBeTruthy();
    expect(card.queryByLabelText('Anthropic API key')).toBeNull();
    if (identities) expect(identities.held[HOST]).toBe(runner.identity.facts.hostPublicKey);
  });

  it('lets an admin keep the team\'s key sealed to the runner inside the open row, and remove it', async () => {
    const runner = await teamRunner();
    render(<AgentsSettings team={runner.team({ admin: true, ...(desktop ? { identities: pins() } : {}) })} />);
    const card = await claudeShown();
    const teamKey = within(await card.findByRole('group', { name: 'Team account' }));
    const field = await teamKey.findByLabelText<HTMLInputElement>('Anthropic API key');
    expect(field.type).toBe('password');
    // Which credential the team's account is, and who can read a key kept there.
    expect(teamKey.getByRole('status').textContent).toBe(`Runner's own account${RUNNER_CONNECTION_WORDS.operatorCanRead}`);
    // The person's own key is not chosen: its field is not this one.
    expect(card.getAllByLabelText('Anthropic API key')).toEqual([field]);
    fireEvent.change(field, { target: { value: TEAM_KEY_VALUE } });
    fireEvent.click(teamKey.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(teamKey.getByText('Key ending in wxyz')).toBeTruthy());
    expect(runner.opened).toEqual([TEAM_KEY_VALUE]);
    expect(sent(runner.teamOps)).not.toContain(TEAM_KEY_VALUE);
    expect(runner.ops.addConnectionKey).not.toHaveBeenCalled();
    // Read again after the runner answered.
    await waitFor(() => expect(runner.teamOps.listTeamConnections).toHaveBeenCalledTimes(2));

    fireEvent.click(teamKey.getByRole('button', { name: 'Remove key' }));
    await waitFor(() => expect(runner.teamOps.removeTeamConnectionKey).toHaveBeenCalledWith({ connectionId: TEAM_KEY.id }));
    expect(await teamKey.findByLabelText('Anthropic API key')).toBeTruthy();
    // Codex's team key was not listed: its row has none. The members' switch is the team's, in Settings › the team › Runners.
    expect((await codex()).queryByRole('group', { name: 'Team account' })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('offers a member neither the team\'s key nor, with own accounts off, anything of their own', async () => {
    const runner = await teamRunner({ facts: { membersOwnAccounts: false }, active: { 'claude-agent-acp': MY_KEY.id } });
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const row = within(await screen.findByRole('group', { name: 'Claude on linux-runner' }));
    expect(row.getByText(RUNNER_CONNECTION_WORDS.teamAccount)).toBeTruthy();
    // Open, it says the team's account is the only way there, and offers no step.
    fireEvent.click(row.getByRole('button', { name: /^Claude/u }));
    expect(row.getByText(RUNNER_CONNECTION_WORDS.teamAccountOnly)).toBeTruthy();
    expect(row.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByLabelText('Anthropic API key')).toBeNull();
    expect(runner.teamOps.listTeamConnections).not.toHaveBeenCalled();
  });

  it('says once that a runner is away, offers nothing there, and reads nothing there', async () => {
    const runner = await teamRunner({ state: 'OFFLINE' });
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const group = within(screen.getByRole('region', { name: 'linux-runner' }));
    expect(group.getByRole('status').textContent).toMatch(/^Unreachable since /u);
    expect(screen.queryByRole('group', { name: 'Claude on linux-runner' })).toBeNull();
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(runner.ops.listConnections).not.toHaveBeenCalled();
  });

  it('says a refused step in the runner\'s words beside its rows, never the transport\'s', async () => {
    const runner = await teamRunner({ active: { 'claude-agent-acp': MY_KEY.id } });
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const card = await claudeShown();
    await card.findByLabelText('Anthropic API key');
    runner.ops.setActiveConnection.mockRejectedValueOnce(new HostRequestError('hub said 429 rate', 'BUSY', true, 429));
    fireEvent.click(card.getByRole('button', { name: 'Team account' }));
    const group = within(screen.getByRole('region', { name: 'linux-runner' }));
    expect((await group.findByRole('alert')).textContent).toBe(RUNNER_CONNECTION_WORDS.busy);
    // The choice the runner did not take is not shown as made.
    expect(ways(card)).toEqual([['API key', 'true'], ['Team account', 'false']]);

    // A runner that turned out to keep no keys: why, as its facts say.
    runner.ops.addConnectionKey.mockRejectedValueOnce(new HostRequestError('', 'CONFLICT', false, 409));
    fireEvent.change(card.getByLabelText('Anthropic API key'), { target: { value: KEY } });
    fireEvent.click(card.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(card.getByRole('status').textContent).toBe(RUNNER_CONNECTION_WORDS.noKeyStore));

    await runner.changed({ ...MY_KEY, state: 'connected', keyLastFour: 'wxyz' });
    runner.ops.disconnectConnection.mockRejectedValueOnce(new HostRequestError('socket hang up', 'HOST_OFFLINE', true, 503));
    fireEvent.click(card.getByRole('button', { name: 'Remove key' }));
    // A step the row took says why it failed in the row's own line.
    await waitFor(() => expect(card.getByRole('status').textContent).toBe(RUNNER_CONNECTION_WORDS.runnerOffline));
  });

  it('says the team\'s account where a runner offers nothing of the person\'s own, and asks it nothing', async () => {
    const noAgentUser = await teamRunner({ facts: { personalKeys: 'NO_AGENT_USER' } });
    render(<AgentsSettings team={noAgentUser.team()} />);
    expect(claude().getByText(RUNNER_CONNECTION_WORDS.teamAccount)).toBeTruthy();
    fireEvent.click(claude().getByRole('button', { name: /^Claude/u }));
    expect(claude().getByText(RUNNER_CONNECTION_WORDS.teamAccountOnly)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(claude().getAllByRole('button')).toHaveLength(1);
    expect(noAgentUser.ops.listConnections).not.toHaveBeenCalled();
  });

  it('takes no key where this client cannot seal one, and says so', async () => {
    const runner = await teamRunner({ active: { 'claude-agent-acp': MY_KEY.id } });
    // A WebCrypto without X25519 or Ed25519.
    const generateKey = vi.spyOn(crypto.subtle, 'generateKey').mockRejectedValue(new DOMException('Unrecognized name.', 'NotSupportedError'));
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const card = await claudeShown();
    await waitFor(() => expect(card.getByRole('status').textContent).toBe(RUNNER_CONNECTION_WORDS.browserCannotSeal));
    generateKey.mockRestore();
    expect(card.queryByLabelText('Anthropic API key')).toBeNull();
    expect(runner.ops.getSealChallenge).not.toHaveBeenCalled();
  });

  it('reads the person\'s connections again when the runner says one of theirs changed', async () => {
    const runner = await teamRunner({ active: { 'claude-agent-acp': MY_KEY.id } });
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const card = await claudeShown();
    await card.findByLabelText('Anthropic API key');
    await runner.changed({ ...MY_KEY, state: 'connected', keyLastFour: 'abcd' });
    expect(card.getByText('Key ending in abcd')).toBeTruthy();
    // The provider refused it: a new key is asked for, the line saying why.
    await runner.changed({ ...MY_KEY, state: 'error', error: { code: 'KEY_REFUSED', message: '' } });
    expect(card.getByRole('status').textContent).toBe('Anthropic refused this key. Enter a new one.');
    expect(card.getByLabelText('Anthropic API key').getAttribute('aria-invalid')).toBe('true');
  });

  it('seals once more after the runner refuses a stale seal, and says a key that never got there', async () => {
    const once = await teamRunner({ answers: ['stale', 'ok'], active: { 'claude-agent-acp': MY_KEY.id } });
    const view = render(<AgentsSettings team={once.team(desktop ? { identities: pins() } : {})} />);
    fireEvent.change(await (await claudeShown()).findByLabelText('Anthropic API key'), { target: { value: KEY } });
    fireEvent.click(claude().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(claude().getByText('Key ending in wxyz')).toBeTruthy());
    expect(once.readRunner).toHaveBeenCalledTimes(1);
    expect(once.ops.getSealChallenge).toHaveBeenCalledTimes(2);
    view.unmount();

    const twice = await teamRunner({ answers: ['stale', 'stale'], active: { 'claude-agent-acp': MY_KEY.id } });
    render(<AgentsSettings team={twice.team(desktop ? { identities: pins() } : {})} />);
    const field = await (await claudeShown()).findByLabelText('Anthropic API key');
    fireEvent.change(field, { target: { value: KEY } });
    fireEvent.click(claude().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(claude().getByRole('status').textContent).toBe(RUNNER_CONNECTION_WORDS.keyNotSent));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(twice.ops.addConnectionKey).toHaveBeenCalledTimes(2);
    expect(sent(twice.ops)).not.toContain(KEY);
  });
});

describe.each([
  ['the desktop', true],
  ['the browser', false]
] as const)('a Claude plan on a runner in %s', (_platform, desktop) => {
  it('signs in on the runner: the person opens its page, and the code they paste reaches the runner only sealed', async () => {
    const runner = await teamRunner({ connections: [MY_PLAN, MY_KEY, TEAM], facts: { personalKeys: 'NO_KEY_STORE' } });
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const card = await claudeShown();
    // A runner that keeps no keys still signs plans in: the plan and the team's account, no key.
    expect(ways(card)).toEqual([['Claude plan', 'false'], ['Team account', 'true']]);
    fireEvent.click(card.getByRole('button', { name: 'Claude plan' }));
    await waitFor(() => expect(runner.ops.setActiveConnection).toHaveBeenCalledWith({ runtimeId: 'claude-agent-acp', connectionId: MY_PLAN.id }));

    fireEvent.click(await card.findByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(runner.ops.startConnectionSignIn).toHaveBeenCalledWith({ connectionId: MY_PLAN.id, method: 'BROWSER' }));
    // Nothing opens by itself: the page is a link the person opens, then the field for its code.
    const page = await card.findByRole<HTMLAnchorElement>('link', { name: 'Open page' });
    expect([page.href, page.target, page.rel]).toEqual([SIGN_IN_PAGE, '_blank', 'noopener noreferrer']);
    expect(card.getByRole('status').textContent).toBe('Paste the code from the sign-in page.');
    fireEvent.change(card.getByLabelText('Code from the sign-in page'), { target: { value: ` ${CODE} ` } });
    fireEvent.click(card.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(runner.opened).toEqual([CODE]));
    expect(runner.ops.submitConnectionCode.mock.calls[0]![0]).toMatchObject({ connectionId: MY_PLAN.id, signInId: SIGN_IN });
    expect(sent(runner.ops)).not.toContain(CODE);
    // The runner says it signed in: the account, and Sign out, as on This computer; the row names the plan as theirs.
    await runner.changed({ ...MY_PLAN, state: 'connected', account: { label: 'ali@example.invalid', plan: 'Max' } });
    expect(card.getByText('ali@example.invalid')).toBeTruthy();
    expect(card.getByText('Your Claude Max')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(card.queryByRole('link')).toBeNull();
  });

  it('offers the page before its code is asked for, and Cancel ends the sign-in on the runner', async () => {
    const runner = await teamRunner({ connections: [MY_PLAN, TEAM], active: { 'claude-agent-acp': MY_PLAN.id }, step: { kind: 'BROWSER', url: SIGN_IN_PAGE } });
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const card = await claudeShown();
    fireEvent.click(await card.findByRole('button', { name: 'Sign in' }));
    expect((await card.findByRole<HTMLAnchorElement>('link', { name: 'Open page' })).href).toBe(SIGN_IN_PAGE);
    expect(card.getByRole('status').textContent).toBe('Open the sign-in page.');
    expect(card.queryByLabelText('Code from the sign-in page')).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(runner.ops.cancelConnectionSignIn).toHaveBeenCalledWith({ signInId: SIGN_IN }));
    expect(await card.findByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it('seals a code once more after a stale seal, and says a code that never got there', async () => {
    const runner = await teamRunner({ connections: [MY_PLAN, MY_KEY, TEAM], active: { 'claude-agent-acp': MY_PLAN.id }, answers: ['stale', 'stale'] });
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const card = await claudeShown();
    fireEvent.click(await card.findByRole('button', { name: 'Sign in' }));
    fireEvent.change(await card.findByLabelText('Code from the sign-in page'), { target: { value: CODE } });
    fireEvent.click(card.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(card.getByRole('status').textContent).toBe(RUNNER_CONNECTION_WORDS.codeNotSent));
    expect(runner.ops.submitConnectionCode).toHaveBeenCalledTimes(2);
    expect(runner.ops.getSealChallenge).toHaveBeenCalledTimes(2);
    // The code stays in its field to send again.
    expect(card.getByLabelText<HTMLInputElement>('Code from the sign-in page').value).toBe(CODE);
    expect(sent(runner.ops)).not.toContain(CODE);
  });

  it('starts no sign-in where this client cannot seal its code, and says why', async () => {
    const runner = await teamRunner({ connections: [MY_PLAN, TEAM], active: { 'claude-agent-acp': MY_PLAN.id } });
    const generateKey = vi.spyOn(crypto.subtle, 'generateKey').mockRejectedValue(new DOMException('Unrecognized name.', 'NotSupportedError'));
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const card = await claudeShown();
    await waitFor(() => expect(card.getByRole('status').textContent).toBe(RUNNER_CONNECTION_WORDS.browserCannotSeal));
    generateKey.mockRestore();
    expect(card.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(runner.ops.startConnectionSignIn).not.toHaveBeenCalled();
  });
});

describe.each([
  ['the desktop', true],
  ['the browser', false]
] as const)('Codex on a runner in %s', (_platform, desktop) => {
  const DEVICE_PAGE = 'https://auth.openai.com/codex/device';
  const EXPIRES = new Date(Date.now() + 15 * 60_000).toISOString();

  it('signs a ChatGPT plan in by a device code: the person opens its page from here, copies its code, or cancels', async () => {
    const runner = await teamRunner({ connections: [MY_CHATGPT, MY_OPENAI_KEY, CODEX_TEAM, TEAM],
      step: { kind: 'DEVICE_CODE', url: DEVICE_PAGE, code: 'ABCD1234', expiresAt: EXPIRES } });
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const card = await codex();
    // The ways the runner declares for Codex, as Claude's: the plan, a key, and the team's account.
    expect(ways(card)).toEqual([['ChatGPT plan', 'false'], ['API key', 'false'], ['Team account', 'true']]);
    fireEvent.click(card.getByRole('button', { name: 'ChatGPT plan' }));
    await waitFor(() => expect(runner.ops.setActiveConnection).toHaveBeenCalledWith({ runtimeId: 'codex', connectionId: MY_CHATGPT.id }));
    await card.findByRole('button', { name: 'Sign in' });
    // On a runner, a browser sign-in would return to the runner's own address: the device code is the one way, so no second.
    expect(card.queryByRole('button', { name: 'Use a code instead' })).toBeNull();

    fireEvent.click(card.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(runner.ops.startConnectionSignIn).toHaveBeenCalledWith({ connectionId: MY_CHATGPT.id, method: 'DEVICE_CODE' }));
    const page = await card.findByRole<HTMLAnchorElement>('link', { name: 'Open page' });
    expect([page.href, page.target, page.rel]).toEqual([DEVICE_PAGE, '_blank', 'noopener noreferrer']);
    const line = card.getByRole('status').textContent ?? '';
    expect(line.startsWith('Enter this code at auth.openai.com/codex/device.')).toBe(true);
    expect(line).toContain('Expires ');
    expect(card.getByText('ABCD-1234')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Copy code' })).toBeTruthy();
    // Nothing is pasted back: no field, and nothing sealed.
    expect(card.queryByLabelText('Code from the sign-in page')).toBeNull();
    expect(runner.ops.getSealChallenge).not.toHaveBeenCalled();

    fireEvent.click(card.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(runner.ops.cancelConnectionSignIn).toHaveBeenCalledWith({ signInId: SIGN_IN }));
    expect(await card.findByRole('button', { name: 'Sign in' })).toBeTruthy();

    // Entered on the provider's page, the runner says it signed in: the account, Sign out, and the plan as theirs.
    await runner.changed({ ...MY_CHATGPT, state: 'connected', account: { label: 'ali@example.invalid', plan: 'Plus' } });
    expect(card.getByText('ali@example.invalid')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(card.getByText('Your ChatGPT Plus')).toBeTruthy();
  });

  it('adds an OpenAI key sealed to the runner, never in the clear, and says a key OpenAI refused', async () => {
    const runner = await teamRunner({ connections: [MY_CHATGPT, MY_OPENAI_KEY, CODEX_TEAM, TEAM] });
    render(<AgentsSettings team={runner.team(desktop ? { identities: pins() } : {})} />);
    const card = await codex();
    fireEvent.click(card.getByRole('button', { name: 'API key' }));
    const field = await card.findByLabelText<HTMLInputElement>('OpenAI API key');
    expect(field.type).toBe('password');
    expect(card.getByRole('status').textContent).toBe(RUNNER_CONNECTION_WORDS.operatorCanRead);
    fireEvent.change(field, { target: { value: OPENAI_KEY } });
    fireEvent.click(card.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(card.getByText('Key ending in wxyz')).toBeTruthy());
    expect(runner.opened).toEqual([OPENAI_KEY]);
    expect(sent(runner.ops)).not.toContain(OPENAI_KEY);
    // The runner read its model list and OpenAI refused it: its words, and the field to enter another.
    await runner.changed({ ...MY_OPENAI_KEY, state: 'error', error: { code: 'KEY_REFUSED', message: '' } });
    expect(card.getByRole('status').textContent).toBe('OpenAI refused this key. Enter a new one.');
    expect(card.getByLabelText('OpenAI API key')).toBeTruthy();
  });
});

describe('a runner whose identity changed, on the desktop', () => {
  it('stops sealing until the person trusts the new identity', async () => {
    const runner = await teamRunner({ active: { 'claude-agent-acp': MY_KEY.id } });
    const before = await testRunnerIdentity(HOST);
    const identities = pins({ [HOST]: before.facts.hostPublicKey });
    render(<AgentsSettings team={runner.team({ identities })} />);
    const card = await claudeShown();
    await waitFor(() => expect(card.getByRole('status').textContent).toBe(RUNNER_CONNECTION_WORDS.identityChanged));
    expect(card.queryByLabelText('Anthropic API key')).toBeNull();

    fireEvent.click(card.getByRole('button', { name: 'Trust new identity' }));
    expect(identities.held[HOST]).toBe(runner.identity.facts.hostPublicKey);
    const field = await card.findByLabelText('Anthropic API key');
    // The next step takes the focus the trusted step gave up.
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(runner.ops.getSealChallenge).not.toHaveBeenCalled();
  });
});

describe('the runners in Settings › Agents', () => {
  it('says the runners could not be read, with Try again, rather than that there are none', () => {
    const retry = vi.fn();
    render(<AgentsSettings team={{ unread: { retry } }} />);
    expect(screen.queryByText('No runners')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(RUNNER_CONNECTION_WORDS.runnersUnread);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('names each runner\'s team where the person is in more than one', async () => {
    const runner = await teamRunner({ facts: null });
    render(<AgentsSettings team={{ runners: [runner.runner], teams: { 'org-1': 'Acme team', 'org-2': 'Other team' } }} />);
    expect(within(screen.getByRole('region', { name: 'linux-runner' })).getByText('Acme team')).toBeTruthy();
  });
});
