import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionAccount, ConnectionSignInStep } from '../../shared/connections';
import type {
  AgentConnectionLaunch,
  AgentConnectionSignIn,
  AgentConnectionSignInResult,
  AgentRuntimeConnectionSupport
} from '../agent/AgentRuntimeAdapter';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { TaskMonkiScenarioRegistry, type TaskMonkiScenario } from '../../testSupport/taskMonkiScenario';
import { startedTurn } from '../../testSupport/startedTurn';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(async () => {
  await scenarios.dispose();
});

/** Codex's sign-in for the scenario's connections, finishing as the person would, with the account given. */
class StandInSignIns implements AgentRuntimeConnectionSupport {
  next: { account: ConnectionAccount; accountHash: string } = { account: { label: 'maya@example.com', plan: 'Plus' }, accountHash: 'hash-maya' };
  readonly signedOut: string[] = [];
  readonly homes = new Set<string>();
  /** The person's own install, as the runtime's executable finds it. */
  install: { found: boolean; version?: string } = { found: false };

  async readAccount() {
    return { signedIn: false };
  }

  async startSignIn(launch: AgentConnectionLaunch): Promise<AgentConnectionSignIn> {
    if (launch.home) {
      this.homes.add(launch.home);
      // The runtime keeps its sign-in in the connection's home.
      await fs.writeFile(path.join(launch.home, 'auth.json'), '{}');
    }
    const result: AgentConnectionSignInResult = { ok: true, ...this.next };
    return {
      id: `sign-in-${launch.connectionId}`,
      onStep: (_listener: (step: ConnectionSignInStep) => void) => () => undefined,
      cancel: async () => undefined,
      done: Promise.resolve(result)
    };
  }

  async listModels() {
    return [];
  }

  async signOut(launch: AgentConnectionLaunch) {
    this.signedOut.push(launch.connectionId);
  }

  async stopConnection() {}
  async ownInstall() {
    return this.install;
  }
}

async function connectedScenario() {
  const scenario = await scenarios.create({ name: 'task-monki-connections', connections: {} });
  const signIns = new StandInSignIns();
  scenario.agent.connections = signIns;
  const chatgpt = (await scenario.service.listConnections()).find((connection) => connection.kind === 'chatgpt-plan')!;
  const signIn = async (account: StandInSignIns['next']) => {
    signIns.next = account;
    await scenario.service.startConnectionSignIn({ connectionId: chatgpt.id, method: 'BROWSER' });
    await vi.waitFor(async () => expect((await scenario.service.listConnections()).find((connection) => connection.id === chatgpt.id)?.state).toBe('connected'));
  };
  const task = await scenario.createTask({ title: 'Billed work', prompt: 'Add hello.txt.' });
  await prepareTestWorktree(scenario.service, task.id);
  return { scenario, signIns, chatgpt, signIn, task };
}

async function session(scenario: TaskMonkiScenario, sessionId: string) {
  return (await scenario.taskRuntime.getAgentSession(sessionId))!;
}

describe('TaskManagerService connections', () => {
  it('records what each run was billed to as it starts, and starts a new session for another connection, not for the same account', async () => {
    const { scenario, chatgpt, signIn, task } = await connectedScenario();
    const first = await scenario.service.startRun({ taskId: task.id });
    expect(first.billing).toEqual({ connectionId: 'system:codex', kind: 'system' });
    expect((await session(scenario, first.sessionId)).connectionId).toBeUndefined();
    await scenario.completeRun(first.id);

    // A model of the ChatGPT plan, picked on the task: a new session on it, given the handoff's prompt.
    await signIn({ account: { label: 'maya@example.com', plan: 'Plus' }, accountHash: 'hash-maya' });
    const second = await startedTurn(scenario.service, scenario.service.continueRun({ taskId: task.id, runId: first.id, instruction: 'Go on.', settings: { connectionId: chatgpt.id } }));
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(await session(scenario, second.sessionId)).toMatchObject({ connectionId: chatgpt.id, accountHash: 'hash-maya' });
    // Billed to its kind and plan: SQLite holds no account name.
    expect(second.billing).toEqual({ connectionId: chatgpt.id, kind: 'chatgpt-plan', plan: 'Plus', accountHash: 'hash-maya' });
    expect(scenario.agent.startedTurns.at(-1)?.prompt).toContain('Commits since the base');
    await scenario.completeRun(second.id);

    // The same connection and account: the session goes on.
    const third = await startedTurn(scenario.service, scenario.service.continueRun({ taskId: task.id, runId: second.id, instruction: 'And on.' }));
    expect(third.sessionId).toBe(second.sessionId);
  });

  it('refuses a turn on a signed-out connection, and starts a new session for another account while the earlier run still names who paid', async () => {
    const { scenario, chatgpt, signIn, task } = await connectedScenario();
    const first = await scenario.service.startRun({ taskId: task.id });
    await scenario.completeRun(first.id);
    await signIn({ account: { label: 'maya@example.com', plan: 'Plus' }, accountHash: 'hash-maya' });
    const second = await startedTurn(scenario.service, scenario.service.continueRun({ taskId: task.id, runId: first.id, instruction: 'Go on.', settings: { connectionId: chatgpt.id } }));
    await scenario.completeRun(second.id);

    // Signed out, a turn on it is refused in fixed words, and nothing runs on another connection.
    await scenario.service.disconnectConnection({ connectionId: chatgpt.id });
    const runs = (await scenario.store.snapshot()).runs.length;
    await expect(startedTurn(scenario.service, scenario.service.continueRun({ taskId: task.id, runId: second.id, instruction: 'Once more.' })))
      .rejects.toThrow('Sign in to ChatGPT again, then retry.');
    expect((await scenario.store.snapshot()).runs.length).toBe(runs);

    // Signed in again as another account: a new session, and the earlier run still names who paid.
    await signIn({ account: { label: 'priya@example.com', plan: 'Pro' }, accountHash: 'hash-priya' });
    const fourth = await startedTurn(scenario.service, scenario.service.continueRun({ taskId: task.id, runId: second.id, instruction: 'As Priya.' }));
    expect(fourth.sessionId).not.toBe(second.sessionId);
    expect(fourth.billing).toMatchObject({ plan: 'Pro', accountHash: 'hash-priya' });
    expect((await scenario.store.getRun(second.id))?.billing).toMatchObject({ plan: 'Plus', accountHash: 'hash-maya' });
  });

  it('says each connection\'s own readiness: a connected plan starts while the person\'s own login is signed out', async () => {
    const { scenario, chatgpt, signIn, task } = await connectedScenario();
    await signIn({ account: { label: 'maya@example.com', plan: 'Plus' }, accountHash: 'hash-maya' });
    // The person's own Codex is signed out: its runtime cannot start.
    const ready = await scenario.agent.preflight();
    vi.spyOn(scenario.agent, 'preflight').mockResolvedValue({
      ...ready,
      readiness: { ...ready.readiness, status: 'AUTHENTICATION_REQUIRED', canStart: false, summary: 'Sign in to Codex.', detail: 'Codex is not signed in.' }
    });
    const catalog = await scenario.service.getConnectionCatalog();
    const byId = (id: string) => catalog.find((entry) => entry.connectionId === id);
    expect(byId('system:codex')).toMatchObject({ startable: false, unavailableReason: 'Codex is not signed in.' });
    expect(byId(chatgpt.id)).toMatchObject({ state: 'connected', startable: true });
    expect(byId(chatgpt.id)?.unavailableReason).toBeUndefined();
    const openai = (await scenario.service.listConnections()).find((connection) => connection.kind === 'openai-key')!;
    expect(byId(openai.id)).toMatchObject({ state: 'disconnected', startable: false, unavailableReason: 'Add your OpenAI key again, then retry.' });
    // And the turn reaches its runtime on its own connection.
    const run = await scenario.service.startRun({ taskId: task.id, settings: { connectionId: chatgpt.id } });
    expect(run.billing?.connectionId).toBe(chatgpt.id);
  });

  // The card must not keep "Custom executable not found" once the person names one that works.
  it('re-reads an agent\'s own login once its executable is named, and says so without a Recheck', async () => {
    const { scenario, signIns } = await connectedScenario();
    const own = async (check = false) => (await scenario.service.listConnections({ check })).find((connection) => connection.id === 'system:codex')?.own;
    expect(await own(true)).toEqual({ found: false, usable: false, reason: 'NOT_FOUND' });
    // The runtime finds what its executable names.
    Object.defineProperty(scenario.agent, 'configureRuntime', {
      value: async ({ executable }: { executable?: string }) => {
        signIns.install = executable === '/opt/codex' ? { found: true, version: '0.160.0' } : { found: false };
      }
    });
    const updates: string[] = [];
    const unsubscribe = scenario.events.on((event) => {
      if (event.type === 'connection.updated') updates.push((event.payload as { connectionId: string }).connectionId);
    });
    try {
      await scenario.service.updateAppSettings({ runtimeExecutablePaths: { codex: '/opt/codex' } });
      expect(await own()).toEqual({ found: true, version: '0.160.0', usable: false, reason: 'SIGNED_OUT' });
      expect(updates).toContain('system:codex');
    } finally {
      unsubscribe();
    }
  });

  it('runs each turn that names no connection on its provider\'s active source, from each task\'s next turn', async () => {
    const { scenario, chatgpt, signIn, task } = await connectedScenario();
    expect(await scenario.service.getActiveConnections()).toEqual({});
    // Signed in with none chosen, the plan becomes Codex's active source.
    await signIn({ account: { label: 'maya@example.com', plan: 'Plus' }, accountHash: 'hash-maya' });
    expect(await scenario.service.getActiveConnections()).toEqual({ codex: chatgpt.id });
    const first = await scenario.service.startRun({ taskId: task.id });
    expect(first.billing).toMatchObject({ connectionId: chatgpt.id, plan: 'Plus' });
    await scenario.completeRun(first.id);

    // The person's own login chosen: the task's next turn runs on it, in a new session.
    expect(await scenario.service.setActiveConnection({ runtimeId: 'codex', connectionId: 'system:codex' })).toEqual({ codex: 'system:codex' });
    const second = await startedTurn(scenario.service, scenario.service.continueRun({ taskId: task.id, runId: first.id, instruction: 'Go on.' }));
    expect(second.billing).toMatchObject({ connectionId: 'system:codex', kind: 'system' });
    expect(second.sessionId).not.toBe(first.sessionId);
    await scenario.completeRun(second.id);
    const third = await startedTurn(scenario.service, scenario.service.continueRun({ taskId: task.id, runId: second.id, instruction: 'And on.' }));
    expect(third.sessionId).toBe(second.sessionId);
    await scenario.completeRun(third.id);

    // A source of another provider, or one this host does not have, is refused.
    await expect(scenario.service.setActiveConnection({ runtimeId: 'codex', connectionId: 'system:claude-agent-acp' })).rejects.toThrow('not one of this agent');
    await expect(scenario.service.setActiveConnection({ runtimeId: 'codex', connectionId: 'forgotten' })).rejects.toThrow('not one of this agent');
    // Signing in again does not change a source already chosen.
    await scenario.service.disconnectConnection({ connectionId: chatgpt.id });
    await signIn({ account: { label: 'maya@example.com', plan: 'Plus' }, accountHash: 'hash-maya' });
    expect(await scenario.service.getActiveConnections()).toEqual({ codex: 'system:codex' });
  });

  it('refuses a turn whose provider\'s active source is not connected, with no fallback to the own login', async () => {
    const { scenario, chatgpt, signIn, task } = await connectedScenario();
    await signIn({ account: { label: 'maya@example.com' }, accountHash: 'hash-maya' });
    await scenario.service.disconnectConnection({ connectionId: chatgpt.id });
    expect(await scenario.service.getActiveConnections()).toEqual({ codex: chatgpt.id });
    await expect(scenario.service.startRun({ taskId: task.id })).rejects.toThrow('Sign in to ChatGPT again, then retry.');
    expect((await scenario.store.snapshot()).runs.filter((run) => run.taskId === task.id)).toEqual([]);
    // A turn that names the own login still runs on it.
    expect((await scenario.service.startRun({ taskId: task.id, settings: { connectionId: 'system:codex' } })).billing)
      .toMatchObject({ connectionId: 'system:codex', kind: 'system' });
  });

  it('turns a connection the provider refused expired, ends the turn in its words and refuses the next before it starts', async () => {
    const { scenario, chatgpt, signIn, task } = await connectedScenario();
    await signIn({ account: { label: 'maya@example.com' }, accountHash: 'hash-maya' });
    scenario.agent.refuseNextTurn = 'SIGN_IN';
    await expect(scenario.service.startRun({ taskId: task.id, settings: { connectionId: chatgpt.id } }))
      .rejects.toThrow('Sign in to ChatGPT again, then retry.');
    const refused = (await scenario.store.snapshot()).runs.find((run) => run.taskId === task.id)!;
    expect(refused.status).toBe('FAILED');
    expect(refused.terminalReason).toBe('Sign in to ChatGPT again, then retry.');
    expect((await scenario.service.listConnections()).find((connection) => connection.id === chatgpt.id)?.state).toBe('expired');
    // The worktree and its evidence stay; the next turn is refused before anything starts.
    expect((await scenario.store.getWorktree(refused.worktreeId))?.status).toBe('PRESENT');
    const started = scenario.agent.startedTurns.length;
    await expect(startedTurn(scenario.service, scenario.service.retryRun({ taskId: task.id, runId: refused.id, strategy: 'SAME_SESSION' })))
      .rejects.toThrow('Sign in to ChatGPT again, then retry.');
    expect(scenario.agent.startedTurns.length).toBe(started);
  });

  it('turns a connection expired when its provider refuses a turn after it started, and not for a usage limit', async () => {
    const { scenario, chatgpt, signIn, task } = await connectedScenario();
    await signIn({ account: { label: 'maya@example.com' }, accountHash: 'hash-maya' });
    const state = async () => (await scenario.service.listConnections()).find((connection) => connection.id === chatgpt.id)?.state;
    // The provider ends the turn for its usage window: a limit is not a refusal.
    const limited = await scenario.service.startRun({ taskId: task.id, settings: { connectionId: chatgpt.id } });
    await scenario.transitionRun(limited.id, { status: 'FAILED', terminalReason: 'You have hit your usage limit.', endedAt: new Date().toISOString() });
    scenario.events.emit({ type: 'run.terminal', taskId: task.id, runId: limited.id, payload: { status: 'failed' }, at: new Date().toISOString() });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await state()).toBe('connected');
    expect((await scenario.store.getRun(limited.id))?.terminalReason).toBe('You have hit your usage limit.');

    // The provider refuses the sign-in mid-turn, as Codex marks it on the turn's end.
    const refused = await startedTurn(scenario.service, scenario.service.retryRun({ taskId: task.id, runId: limited.id, strategy: 'SAME_SESSION' }));
    await scenario.transitionRun(refused.id, { status: 'FAILED', terminalReason: 'unexpected status 401 Unauthorized', endedAt: new Date().toISOString() });
    scenario.events.emit({ type: 'run.terminal', taskId: task.id, runId: refused.id, payload: { status: 'failed', connectionRefusal: 'SIGN_IN' }, at: new Date().toISOString() });
    await vi.waitFor(async () => expect(await state()).toBe('expired'));
    await vi.waitFor(async () => expect((await scenario.store.getRun(refused.id))?.terminalReason).toBe('Sign in to ChatGPT again, then retry.'));
    // Nothing runs on another connection in its place.
    const runs = (await scenario.store.snapshot()).runs.length;
    await expect(startedTurn(scenario.service, scenario.service.retryRun({ taskId: task.id, runId: refused.id, strategy: 'SAME_SESSION' })))
      .rejects.toThrow('Sign in to ChatGPT again, then retry.');
    expect((await scenario.store.snapshot()).runs.length).toBe(runs);
  });

  it('asks on the task session\'s connection, refuses it when it is not connected, and records a refusal after it started', async () => {
    const { scenario, chatgpt, signIn, task } = await connectedScenario();
    await signIn({ account: { label: 'maya@example.com', plan: 'Plus' }, accountHash: 'hash-maya' });
    const turn = await scenario.service.startRun({ taskId: task.id, settings: { connectionId: chatgpt.id } });
    await scenario.completeRun(turn.id);
    const model = { runtimeId: 'codex', model: 'scenario-model', connectionId: chatgpt.id };
    scenario.agent.nextRuntimeTurnResult = { output: 'It is in hello.txt.' };
    const asked = await scenario.service.askSideQuestion({ taskId: task.id, threadId: randomUUID(), messageId: randomUUID(), text: 'Where is it?', model });
    await vi.waitFor(async () => expect((await scenario.persistence.agentRuntime.getRun(asked.runId!))?.status).toBe('COMPLETED'));
    const side = (await scenario.persistence.agentRuntime.getRun(asked.runId!))!;
    expect(side.billing).toMatchObject({ connectionId: chatgpt.id, kind: 'chatgpt-plan' });
    expect((await scenario.persistence.agentRuntime.getSession(side.sessionId))?.connectionId).toBe(chatgpt.id);

    // A refusal after the answer started: the connection turns expired, the answer ends in its words.
    scenario.agent.nextRuntimeTurnResult = { output: '', status: 'failed', error: '401 Unauthorized', connectionRefusal: 'SIGN_IN' };
    const refused = await scenario.service.askSideQuestion({ taskId: task.id, threadId: randomUUID(), messageId: randomUUID(), text: 'And now?', model });
    await vi.waitFor(async () => expect((await scenario.service.listConnections()).find((connection) => connection.id === chatgpt.id)?.state).toBe('expired'));
    await vi.waitFor(async () => expect((await scenario.persistence.agentRuntime.getRun(refused.runId!))?.terminalReason).toBe('Sign in to ChatGPT again, then retry.'));

    // Not connected, an Ask on it is refused, and none runs on another connection.
    const started = scenario.agent.startedRuntimeTurns.length;
    await expect(scenario.service.askSideQuestion({ taskId: task.id, threadId: randomUUID(), messageId: randomUUID(), text: 'Once more?', model }))
      .rejects.toThrow('Sign in to ChatGPT again, then retry.');
    expect(scenario.agent.startedRuntimeTurns.length).toBe(started);
  });

  it('disconnects by stopping the connection\'s turns and keeping its home, and forgets it only once its tasks are archived', async () => {
    const { scenario, signIns, chatgpt, signIn, task } = await connectedScenario();
    await signIn({ account: { label: 'maya@example.com' }, accountHash: 'hash-maya' });
    const running = await scenario.service.startRun({ taskId: task.id, settings: { connectionId: chatgpt.id } });
    expect((await scenario.service.listConnections()).find((connection) => connection.id === chatgpt.id)).toMatchObject({ runningTurns: 1, forgettable: false });
    const [home] = [...signIns.homes];

    const disconnected = await scenario.service.disconnectConnection({ connectionId: chatgpt.id });
    expect(disconnected).toMatchObject({ state: 'disconnected', runningTurns: 0 });
    expect(signIns.signedOut).toEqual([chatgpt.id]);
    expect(['INTERRUPTED', 'INTERRUPTING', 'FAILED']).toContain((await scenario.store.getRun(running.id))?.status);
    expect((await fs.stat(home!)).isDirectory()).toBe(true);

    await expect(scenario.service.forgetConnection({ connectionId: chatgpt.id })).rejects.toThrow('Archive it first.');
    await scenario.service.transitionTask({ taskId: task.id, toPhase: 'ARCHIVED' });
    const replacement = await scenario.service.forgetConnection({ connectionId: chatgpt.id });
    expect(replacement).toMatchObject({ kind: 'chatgpt-plan', state: 'disconnected' });
    await expect(fs.stat(home!)).rejects.toThrow();
  });
});
