import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppUpdateEvent } from '../../shared/contracts';
import type { AgentPreflight, AgentRuntimeDescriptor, AgentRuntimeReadiness } from '../../shared/agent';
import { type ConnectionAccount, type ConnectionSignInStep, type ConnectionSummary, type OwnLogin } from '../../shared/connections';
import { CLAUDE_WITH_EVERY_WAY } from '../../testSupport/claudeProfile';
import { tooOldReadiness } from '../agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR } from '../agent/codex/codexCapabilities';
import { OPENCODE_ACP_PROFILE } from '../agent/acp/AcpRuntimeProfiles';
import type {
  AgentConnectionLaunch,
  AgentConnectionSignIn,
  AgentConnectionSignInResult,
  AgentRuntimeAdapter,
  AgentRuntimeConnectionSupport
} from '../agent/AgentRuntimeAdapter';
import { AgentConnectionRefusedError, ConnectionRefusedError } from '../agent/AgentConnectionRefusal';
import { AppEventBus } from '../runner/AppEventBus';
import { ConnectionService, type ConnectionKeyAccess, type ConnectionServiceOptions } from './ConnectionService';
import { MemoryConnectionStore } from './ConnectionStore';
import { nextConnectionState, SIGN_IN_TIMEOUT_MS } from './connectionStateMachine';
import type { ConnectionUsage } from './connectionUsage';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

/** A runtime's stand-in sign-in: steps, a pasted code and an end, each driven by the test. */
class FakeSignIn implements AgentConnectionSignIn {
  readonly id: string;
  readonly codes: string[] = [];
  cancelled = false;
  private readonly listeners = new Set<(step: ConnectionSignInStep) => void>();
  private settle!: (result: AgentConnectionSignInResult) => void;
  readonly done = new Promise<AgentConnectionSignInResult>((resolve) => { this.settle = resolve; });

  constructor(readonly launch: AgentConnectionLaunch, readonly method: 'BROWSER' | 'DEVICE_CODE', count: number) {
    this.id = `sign-in-${count}`;
  }

  onStep(listener: (step: ConnectionSignInStep) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  step(step: ConnectionSignInStep): void {
    for (const listener of this.listeners) listener(step);
  }

  async submitCode(code: string): Promise<void> {
    this.codes.push(code);
    // A wrong code leaves the sign-in waiting, and says so.
    if (code !== 'right-code') this.step({ kind: 'PASTE_CODE', url: 'https://claude.ai/oauth', rejected: true });
    else this.settle({ ok: true, account: { label: 'maya@example.com', plan: 'Max' }, accountHash: 'hash-maya' });
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
  }

  end(result: AgentConnectionSignInResult): void {
    this.settle(result);
  }
}

class FakeSupport implements AgentRuntimeConnectionSupport {
  readonly signIns: FakeSignIn[] = [];
  readonly signedOut: string[] = [];
  readonly stopped: string[] = [];
  readonly refreshed: string[] = [];
  readonly launches: AgentConnectionLaunch[] = [];
  accounts = new Map<string, { signedIn: boolean; account?: ConnectionAccount; accountHash?: string }>();
  failRead = false;
  /** The error an account reading throws while `failRead`; the runtime's own, with its code. */
  readFailure: Error = new Error('the runtime could not start');
  /** The person's own install, as the system connection's last start found it; absent where the runtime says nothing. */
  own?: Pick<OwnLogin, 'found' | 'version'>;
  /** Times stopConnection refuses before it stops, as a process does while a turn runs. */
  refuseStops = 0;
  /** Times signOut fails before it signs out. */
  failSignOuts = 0;
  /** Holds each account reading until the test lets it land. */
  readGate?: Promise<void>;

  constructor(private readonly order: string[] = []) {}

  async readAccount(launch: AgentConnectionLaunch) {
    this.launches.push(launch);
    if (this.readGate) await this.readGate;
    if (this.failRead) throw this.readFailure;
    if (launch.readKey) await launch.readKey();
    return this.accounts.get(launch.connectionId) ?? { signedIn: false };
  }

  async startSignIn(launch: AgentConnectionLaunch, method: 'BROWSER' | 'DEVICE_CODE') {
    const signIn = new FakeSignIn(launch, method, this.signIns.length + 1);
    this.signIns.push(signIn);
    return signIn;
  }

  async listModels() {
    return [];
  }

  async signOut(launch: AgentConnectionLaunch) {
    if (this.failSignOuts > 0) {
      this.failSignOuts -= 1;
      throw new Error('Codex could not start.');
    }
    this.order.push(`signOut:${launch.connectionId}`);
    this.signedOut.push(launch.connectionId);
  }

  async stopConnection(connectionId: string) {
    if (this.refuseStops > 0) {
      this.refuseStops -= 1;
      throw new Error('A turn of this connection is running.');
    }
    this.order.push(`stop:${connectionId}`);
    this.stopped.push(connectionId);
  }

  async refreshConnection(connectionId: string) {
    this.refreshed.push(connectionId);
  }

  async ownInstall(): Promise<Pick<OwnLogin, 'found' | 'version'>> {
    if (!this.own) throw new Error('This runtime says nothing of its own install.');
    return { ...this.own };
  }
}

/** Codex's download, which the test ends: until then Codex misses it. */
class FakeDownloads {
  missing = true;
  percent?: number;
  private running?: Promise<void>;
  private settle?: { resolve(): void; reject(error: Error): void };

  needs(): void {}

  misses(id: string): boolean {
    return this.missing && id === 'codex';
  }

  state(id: string) {
    return id === 'codex' && (this.missing || this.percent !== undefined)
      ? { bytes: 148, diskBytes: 540, ...(this.percent === undefined ? {} : { percent: this.percent }) } : undefined;
  }

  download(_id: string, use?: () => Promise<void>): Promise<void> {
    if (this.percent !== undefined) return this.running!;
    this.percent = 0;
    this.running = new Promise<void>((resolve, reject) => { this.settle = { resolve, reject }; }).then(async () => {
      await use?.();
      this.percent = undefined;
    });
    return this.running;
  }

  async cancel(): Promise<void> {
    this.percent = undefined;
    this.settle?.reject(new Error('Stopped.'));
  }

  end(): void {
    this.missing = false;
    this.settle!.resolve();
  }
}

/** A runtime by what it declares, with its sign-ins where it has any, and its preflight's readiness. */
function adapter(descriptor: AgentRuntimeDescriptor, connections?: AgentRuntimeConnectionSupport, preflight?: () => AgentPreflight): AgentRuntimeAdapter {
  return { descriptor, ...(connections ? { connections } : {}), ...(preflight ? { preflight: async () => preflight() } : {}) } as unknown as AgentRuntimeAdapter;
}

/** OpenCode's own login, as its runtime's last start found it: ready on its version, or signed out. */
function openCodePreflight(ready: boolean): AgentPreflight {
  return {
    runtime: OPENCODE_ACP_PROFILE.descriptor,
    runtimeVersion: '1.2.3',
    readiness: { status: ready ? 'READY' : 'AUTHENTICATION_REQUIRED', canStart: ready, summary: '', detail: '', diagnostics: [],
      checks: { discovery: 'FOUND', compatibility: 'COMPATIBLE', initialization: 'INITIALIZED', authentication: 'PROVIDER_MANAGED', modelCatalog: 'AVAILABLE' } }
  } as unknown as AgentPreflight;
}

interface HarnessOptions {
  catalogs?: ConnectionServiceOptions['catalogs'];
  /** Called with each Stop Disconnect asks for, and how many it has asked for. */
  onStopTurns?: (runs: string[], count: number) => void;
  inert?: string;
  keys?: ConnectionKeyAccess;
  store?: MemoryConnectionStore;
  /** Codex as another release declares it. */
  codex?: AgentRuntimeDescriptor;
  downloads?: FakeDownloads;
  /** How long a Disconnect waits before it looks again without a turn's end. */
  turnEndTickMs?: number;
  root?: string;
  now?: () => Date;
}

async function harness(options: HarnessOptions = {}) {
  const root = options.root ?? await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-connections-'));
  if (!options.root) roots.push(root);
  const order: string[] = [];
  const codex = new FakeSupport(order);
  const claude = new FakeSupport(order);
  const openCode: { ready: boolean; readiness?: AgentRuntimeReadiness } = { ready: true };
  const adapters = [
    adapter(options.codex ?? CODEX_RUNTIME_DESCRIPTOR, codex),
    adapter(CLAUDE_WITH_EVERY_WAY.descriptor, claude),
    adapter(OPENCODE_ACP_PROFILE.descriptor, undefined, () => ({ ...openCodePreflight(openCode.ready), ...(openCode.readiness ? { readiness: openCode.readiness } : {}) }))
  ];
  const timers: Array<{ ms: number; run: () => void; cleared: boolean }> = [];
  const events: AppUpdateEvent[] = [];
  const bus = new AppEventBus();
  bus.on((event) => events.push(event));
  const usage = new Map<string, ConnectionUsage>();
  const stoppedRuns: string[] = [];
  const opened: string[] = [];
  const store = options.store ?? new MemoryConnectionStore();
  const service = new ConnectionService({
    store,
    events: bus,
    runtimes: {
      list: () => adapters,
      has: (id) => adapters.some((candidate) => candidate.descriptor.id === id),
      require: (id) => adapters.find((candidate) => candidate.descriptor.id === id)!
    },
    root: path.join(root, 'connections'),
    ...(options.keys ? { keys: options.keys } : {}),
    openSignInPage: async (url) => void opened.push(url),
    usage: async () => usage,
    // Stop asks; a turn ends later, with its own event (`endTurns`).
    stopTurns: async (runs) => {
      order.push(`stopTurns:${runs.map((run) => run.runId).join(',')}`);
      stoppedRuns.push(...runs.map((run) => run.runId));
      options.onStopTurns?.(runs.map((run) => run.runId), stoppedRuns.length);
    },
    ...(options.catalogs ? { catalogs: options.catalogs } : {}),
    ...(options.downloads ? { downloads: options.downloads } : {}),
    restopMs: 30,
    ...(options.inert ? { providerStartupDisabledReason: options.inert } : {}),
    ...(options.now ? { now: options.now } : {}),
    turnEndTickMs: options.turnEndTickMs ?? 20,
    setTimer: (run, ms) => {
      const timer = { ms, run, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      (handle as { cleared: boolean }).cleared = true;
    }
  });
  await service.init();
  const byKind = async (kind: ConnectionSummary['kind']) => (await service.list()).find((summary) => summary.kind === kind)!;
  /** The stopped turns end, as their runs settle, and say so. */
  const endTurns = (connectionId: string) => {
    usage.set(connectionId, { runningTurns: 0, recoveringTurns: 0, runningRuns: [], unarchivedTasks: usage.get(connectionId)?.unarchivedTasks ?? 0 });
    bus.emit({ type: 'run.terminal', taskId: 'task-1', runId: 'run-1', payload: { status: 'interrupted' }, at: new Date().toISOString() });
  };
  return { root, service, store, codex, claude, openCode, timers, events, usage, stoppedRuns, opened, byKind, order, endTurns, bus };
}

/** Lets work that arrives on its own promise, such as a sign-in's end, reach the service. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Waits until a connection reaches a state. */
async function reaches(service: ConnectionService, connectionId: string, state: ConnectionSummary['state']): Promise<void> {
  await vi.waitFor(async () => expect((await service.get(connectionId)).state).toBe(state));
}

async function signedIn(service: ConnectionService, support: FakeSupport, connectionId: string, account: ConnectionAccount = { label: 'maya@example.com', plan: 'Plus' }) {
  await service.startSignIn({ connectionId, method: 'BROWSER' });
  support.signIns.at(-1)!.end({ ok: true, account, accountHash: 'hash-maya' });
  await reaches(service, connectionId, 'connected');
}

function memoryKeys() {
  const kept = new Map<string, string>();
  const keys: ConnectionKeyAccess = {
    read: async (id) => {
      const key = kept.get(id);
      if (!key) throw new Error('No key is kept for this connection.');
      return key;
    },
    lastFour: async (id) => kept.get(id)?.slice(-4),
    delete: async (id) => void kept.delete(id)
  };
  return { kept, keys };
}

describe('connection state machine', () => {
  it('moves each kind by its own steps, and refuses every other step', () => {
    expect(nextConnectionState('chatgpt-plan', 'disconnected', { type: 'SIGN_IN_STARTED' })).toEqual({ state: 'connecting' });
    expect(nextConnectionState('chatgpt-plan', 'expired', { type: 'SIGN_IN_STARTED' })).toEqual({ state: 'connecting' });
    expect(nextConnectionState('chatgpt-plan', 'error', { type: 'SIGN_IN_STARTED' })).toEqual({ state: 'connecting' });
    expect(() => nextConnectionState('chatgpt-plan', 'connected', { type: 'SIGN_IN_STARTED' })).toThrow('Disconnect it first');
    expect(() => nextConnectionState('chatgpt-plan', 'connecting', { type: 'SIGN_IN_STARTED' })).toThrow('already in progress');
    expect(nextConnectionState('claude-plan', 'connected', { type: 'SIGNED_OUT' })).toEqual({ state: 'expired' });
    expect(nextConnectionState('openai-key', 'connected', { type: 'FAILED', code: 'KEY_REFUSED' })).toEqual({ state: 'error', errorCode: 'KEY_REFUSED' });
    expect(nextConnectionState('claude-plan', 'connected', { type: 'DISCONNECT_STARTED' })).toEqual({ state: 'revoked' });
    // A revoked connection becomes disconnected once its turns stopped; nothing else moves it.
    expect(nextConnectionState('claude-plan', 'revoked', { type: 'ACCOUNT_READ' })).toEqual({ state: 'revoked' });
    expect(nextConnectionState('claude-plan', 'revoked', { type: 'DISCONNECTED' })).toEqual({ state: 'disconnected' });
    // A system connection is the person's own login: never signed in or out here.
    expect(() => nextConnectionState('system', 'expired', { type: 'SIGN_IN_STARTED' })).toThrow('never signs in');
    expect(() => nextConnectionState('system', 'connected', { type: 'DISCONNECT_STARTED' })).toThrow('never signs out');
    expect(nextConnectionState('system', 'connected', { type: 'SIGNED_OUT' })).toEqual({ state: 'expired' });
    expect(SIGN_IN_TIMEOUT_MS).toEqual({ DEVICE_CODE: 15 * 60_000, BROWSER: 10 * 60_000 });
  });
});

describe('ConnectionService', () => {
  it('keeps one disconnected connection of each kind, and checks each runtime\'s own login once as the app starts', async () => {
    const { service, codex, claude } = await harness();
    const listed = await service.list();
    // A fresh Mac: no login is known to be signed in until its runtime says so.
    expect(listed.map(({ kind, runtimeId, state }) => ({ kind, runtimeId, state })).sort((a, b) => `${a.kind}${a.runtimeId}`.localeCompare(`${b.kind}${b.runtimeId}`))).toEqual([
      { kind: 'anthropic-key', runtimeId: 'claude-agent-acp', state: 'disconnected' },
      { kind: 'chatgpt-plan', runtimeId: 'codex', state: 'disconnected' },
      { kind: 'claude-plan', runtimeId: 'claude-agent-acp', state: 'disconnected' },
      { kind: 'openai-key', runtimeId: 'codex', state: 'disconnected' },
      { kind: 'system', runtimeId: 'claude-agent-acp', state: 'disconnected' },
      { kind: 'system', runtimeId: 'codex', state: 'disconnected' },
      { kind: 'system', runtimeId: 'opencode', state: 'disconnected' }
    ]);
    expect(codex.launches).toEqual([]);
    // Nobody asked yet, and that is no "signed out". Afterwards each answer is one.
    const unread = async () => (await service.list()).filter((summary) => summary.unread).map(({ id }) => id).sort();
    expect(await unread()).toEqual(['system:claude-agent-acp', 'system:codex', 'system:opencode']);
    codex.accounts.set('system:codex', { signedIn: true, account: { label: 'own@example.com', plan: 'Pro' }, accountHash: 'hash-own' });
    await service.startup();
    expect(await unread()).toEqual([]);
    expect((await service.get('system:codex')).state).toBe('connected');
    expect((await service.get('system:claude-agent-acp')).state).toBe('disconnected');
    expect([codex.launches.length, claude.launches.length]).toEqual([1, 1]);
    // OpenCode signs in nowhere here: its own login is what its runtime found, and its turns run on it.
    expect(await service.get('system:opencode')).toMatchObject({ state: 'connected', own: { found: true, version: '1.2.3', usable: true } });
    await expect(service.startSignIn({ connectionId: 'system:codex', method: 'BROWSER' })).rejects.toThrow('never signs in');
    await expect(service.disconnect('system:codex')).rejects.toThrow('never signs out');
    await expect(service.forget('system:codex')).rejects.toThrow('never forgets');
    expect(codex.signIns).toEqual([]);
    // Core writes only declared kinds: one no runtime declares is refused.
    await expect(service.startSignIn({ kind: 'grok-plan', method: 'BROWSER' })).rejects.toThrow('not a kind of connection');
    await expect(service.setActiveSource('opencode', 'system:opencode')).rejects.toThrow('no sources to choose between');
  });

  it('signs a ChatGPT plan in through its home, opens its page once, and bills its kind and plan, never the account\'s name', async () => {
    const { service, codex, byKind, opened, root, events } = await harness();
    const chatgpt = await byKind('chatgpt-plan');
    const started = await service.startSignIn({ kind: 'chatgpt-plan', method: 'BROWSER' });
    expect(started).toMatchObject({ id: chatgpt.id, state: 'connecting', signIn: { id: expect.any(String) } });
    const signIn = codex.signIns[0]!;
    // Its own home, private to the person, outside the profile's storage.
    expect(signIn.launch).toEqual({ connectionId: chatgpt.id, kind: 'chatgpt-plan', home: path.join(root, 'connections', chatgpt.id) });
    if (process.platform !== 'win32') expect((await fs.stat(signIn.launch.home!)).mode & 0o777).toBe(0o700);
    const url = 'https://auth.openai.com/oauth?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback';
    expect(service.signInPorts()).toEqual([]);
    signIn.step({ kind: 'BROWSER', url });
    signIn.step({ kind: 'BROWSER', url });
    expect(opened).toEqual([url]);
    expect((await service.get(chatgpt.id)).signIn?.step).toEqual({ kind: 'BROWSER', url });
    expect(service.signInPorts()).toEqual([1455]);
    signIn.end({ ok: true, account: { label: 'maya@example.com', plan: 'Plus' }, accountHash: 'hash-maya' });
    await reaches(service, chatgpt.id, 'connected');
    expect(service.signInPorts()).toEqual([]);
    // The page shows the account, from memory; a run's billing holds the kind and plan alone.
    expect((await service.get(chatgpt.id)).account).toEqual({ label: 'maya@example.com', plan: 'Plus' });
    const admitted = await service.admitTurn({ runtimeId: 'codex', connectionId: chatgpt.id });
    expect(admitted).toMatchObject({
      connectionId: chatgpt.id,
      accountHash: 'hash-maya',
      billing: { connectionId: chatgpt.id, kind: 'chatgpt-plan', plan: 'Plus', accountHash: 'hash-maya' }
    });
    expect(JSON.stringify(admitted.billing)).not.toContain('maya@example.com');
    admitted.release();
    expect(events.every((event) => event.type === 'connection.updated' && event.scope.kind === 'APP')).toBe(true);
  });

  it('returns a cancelled or timed-out sign-in to where it was: 15 minutes for a device code, 10 for the browser', async () => {
    let now = Date.parse('2026-11-20T20:00:00.000Z');
    const { service, codex, claude, timers, byKind } = await harness({ now: () => new Date(now) });
    const chatgpt = await byKind('chatgpt-plan');
    await signedIn(service, codex, chatgpt.id);
    await service.turnRefused({ runtimeId: 'codex', connectionId: chatgpt.id, reason: 'SIGN_IN' });
    expect((await service.get(chatgpt.id)).state).toBe('expired');
    const device = await service.startSignIn({ connectionId: chatgpt.id, method: 'DEVICE_CODE' });
    expect(timers.at(-1)!.ms).toBe(15 * 60_000);
    codex.signIns[1]!.step({ kind: 'DEVICE_CODE', url: 'https://auth.openai.com/codex/device', code: 'ABCD-1234', expiresAt: '2026-11-20T23:00:00.000Z' });
    timers.at(-1)!.run();
    await settle();
    expect(codex.signIns[1]!.cancelled).toBe(true);
    expect((await service.get(chatgpt.id)).state).toBe('expired');
    await expect(service.cancelSignIn({ signInId: device.signIn!.id })).rejects.toThrow('has ended');

    // A runtime whose own clock ends the sign-in, failed, at its time: a Cancel, not an error.
    await service.startSignIn({ connectionId: chatgpt.id, method: 'BROWSER' });
    now += 10 * 60_000;
    codex.signIns[2]!.end({ ok: false, code: 'SIGN_IN_FAILED', detail: 'timed out' });
    await settle();
    expect(await service.get(chatgpt.id)).toMatchObject({ state: 'expired' });
    expect(codex.signIns[2]!.cancelled).toBe(true);

    const claudePlan = await byKind('claude-plan');
    const browser = await service.startSignIn({ connectionId: claudePlan.id, method: 'BROWSER' });
    expect(timers.at(-1)!.ms).toBe(10 * 60_000);
    // A wrong pasted code leaves it connecting, and says so; the code goes only to the sign-in.
    claude.signIns[0]!.step({ kind: 'PASTE_CODE', url: 'https://claude.ai/oauth' });
    expect((await service.submitCode({ signInId: browser.signIn!.id, code: 'wrong-code' })).signIn?.step).toEqual({ kind: 'PASTE_CODE', url: 'https://claude.ai/oauth', rejected: true });
    expect((await service.get(claudePlan.id)).state).toBe('connecting');
    const cancelled = await service.cancelSignIn({ signInId: browser.signIn!.id });
    expect(cancelled.state).toBe('disconnected');
    expect(cancelled.signIn).toBeUndefined();
    expect(claude.signIns[0]!.cancelled).toBe(true);
    expect(timers.at(-1)!.cleared).toBe(true);
    // A late end of a cancelled sign-in changes nothing.
    claude.signIns[0]!.end({ ok: true, accountHash: 'late' });
    await settle();
    expect((await service.get(claudePlan.id)).state).toBe('disconnected');

    // A sign-in that failed in its time is an error, in fixed words; Try again signs in again.
    await service.startSignIn({ connectionId: claudePlan.id, method: 'BROWSER' });
    claude.signIns[1]!.end({ ok: false, code: 'SIGN_IN_FAILED', detail: 'secret detail' });
    await reaches(service, claudePlan.id, 'error');
    expect((await service.get(claudePlan.id)).error).toEqual({ code: 'SIGN_IN_FAILED', message: 'Sign-in did not finish.' });
    const retried = await service.startSignIn({ connectionId: claudePlan.id, method: 'BROWSER' });
    await service.submitCode({ signInId: retried.signIn!.id, code: 'right-code' });
    await reaches(service, claudePlan.id, 'connected');
  });

  it('checks connections only when asked, and refuses a turn on one that is not connected, with no fallback', async () => {
    const { service, codex, claude, openCode, byKind } = await harness();
    claude.accounts.set('system:claude-agent-acp', { signedIn: true, account: { label: 'own@example.com' } });
    // OpenCode's own login is signed out, so nothing else runs once Codex and Claude's are refused.
    openCode.ready = false;
    const chatgpt = await byKind('chatgpt-plan');
    await signedIn(service, codex, chatgpt.id);
    const reads = codex.launches.length;
    // Nothing polls: listing reads no account.
    await service.list();
    expect(codex.launches.length).toBe(reads);
    // The page opens: the runtime now reports no account.
    codex.accounts.set('system:codex', { signedIn: true, account: { label: 'own@example.com' }, accountHash: 'hash-own' });
    await service.list({ check: true });
    expect((await service.get(chatgpt.id)).state).toBe('expired');
    expect((await service.get('system:codex')).account).toEqual({ label: 'own@example.com' });
    await expect(service.admitTurn({ runtimeId: 'codex', connectionId: chatgpt.id })).rejects.toEqual(
      new ConnectionRefusedError('Sign in to ChatGPT again, then retry.', chatgpt.id)
    );
    // A connection that does not exist is refused too, and none is chosen in its place.
    await expect(service.admitTurn({ runtimeId: 'codex', connectionId: 'forgotten' })).rejects.toThrow('That AI account is not connected.');
    // A turn that names none runs on its runtime's own login.
    expect(await service.admitTurn({ runtimeId: 'codex' })).toMatchObject({ billing: { connectionId: 'system:codex', kind: 'system' }, accountHash: 'hash-own' });
    expect(await service.admitTurn({ runtimeId: 'opencode' })).toMatchObject({ billing: { connectionId: 'system:opencode', kind: 'system' } });
    // Your own login, refused for sign-in, is expired; its turns stay its runtime's to decide.
    expect((await service.turnRefused({ runtimeId: 'codex', reason: 'SIGN_IN' })).message).toBe('Sign in with your own Codex, then retry.');
    expect((await service.get('system:codex')).state).toBe('expired');
    expect((await service.admitTurn({ runtimeId: 'codex' })).billing.connectionId).toBe('system:codex');
    // Signed in again outside of the app: a whole turn that began since proves it, and one from before does not.
    const refusedAt = Date.now();
    await service.turnTaken({ runtimeId: 'codex', startedAt: new Date(refusedAt - 60_000).toISOString() });
    expect((await service.get('system:codex')).state).toBe('expired');
    await service.turnTaken({ runtimeId: 'codex', startedAt: new Date(refusedAt + 60_000).toISOString() });
    expect((await service.get('system:codex')).state).toBe('connected');
    await service.turnRefused({ runtimeId: 'codex', reason: 'SIGN_IN' });
    await service.turnRefused({ runtimeId: 'claude-agent-acp', reason: 'SIGN_IN' });
    expect((await service.turnRefused({ runtimeId: 'codex', reason: 'SIGN_IN' })).message).toBe('Connect an AI account to start.');
    await service.list({ check: true });
    expect((await service.get('system:codex')).state).toBe('connected');
    // A runtime that cannot start puts it in error, in fixed words.
    codex.failRead = true;
    await service.list({ check: true });
    expect((await service.get('system:codex')).error).toEqual({ code: 'RUNTIME_UNAVAILABLE', message: 'Codex could not start.' });
  });

  // The page says what was found of the person's own login, and why it does not run: the
  // runtime's refusal keeps its code, and the check reads the install it found.
  it('says the person\'s own login: found, its version, whether it runs, and why not', async () => {
    const { service, codex } = await harness();
    // Before any check, nothing is known of the person's own install.
    expect((await service.get('system:codex')).own).toBeUndefined();
    codex.failRead = true;
    codex.readFailure = Object.assign(new Error('Codex 0.200.0 is newer than Task Monki supports (0.180.0).'), { code: 'RUNTIME_TOO_NEW' });
    codex.own = { found: true, version: '0.200.0' };
    await service.list({ check: true });
    expect(await service.get('system:codex')).toMatchObject({
      state: 'error',
      error: { code: 'RUNTIME_TOO_NEW' },
      own: { found: true, version: '0.200.0', usable: false, reason: 'TOO_NEW' }
    });
    codex.readFailure = Object.assign(new Error('Too old.'), { code: 'RUNTIME_TOO_OLD' });
    codex.own = { found: true, version: '0.150.0' };
    await service.list({ check: true });
    expect(await service.get('system:codex')).toMatchObject({
      error: { code: 'RUNTIME_TOO_OLD', message: 'This Codex is older than Task Monki supports. Choose another executable in Settings › Agents.' },
      own: { found: true, version: '0.150.0', usable: false, reason: 'TOO_OLD' }
    });
    // Found, signed out: still the person's to choose.
    codex.failRead = false;
    codex.own = { found: true, version: '0.180.0' };
    await service.list({ check: true });
    expect((await service.get('system:codex')).own).toEqual({ found: true, version: '0.180.0', usable: false, reason: 'SIGNED_OUT' });
    // None of the person's found, where a start fails.
    codex.failRead = true;
    codex.readFailure = Object.assign(new Error('No Codex.'), { code: 'RUNTIME_UNAVAILABLE' });
    codex.own = { found: false };
    await service.list({ check: true });
    expect((await service.get('system:codex')).own).toEqual({ found: false, usable: false, reason: 'NOT_FOUND' });
    // Signed in: the version it runs, and the facts follow the check that read them.
    codex.failRead = false;
    codex.accounts.set('system:codex', { signedIn: true, account: { label: 'own@example.com' } });
    codex.own = { found: true, version: '0.180.0' };
    await service.list({ check: true });
    expect(await service.get('system:codex')).toMatchObject({ state: 'connected', own: { found: true, version: '0.180.0', usable: true } });
    // A connection Task Monki signs in is not the person's own install.
    expect((await service.list()).filter((summary) => summary.own).map((summary) => summary.id).sort()).toEqual(['system:codex', 'system:opencode']);
  });

  it('says why the own login of an agent that signs in nowhere else does not run', async () => {
    const { service, openCode } = await harness();
    openCode.readiness = tooOldReadiness(OPENCODE_ACP_PROFILE.descriptor);
    await service.list({ check: true });
    expect(await service.get('system:opencode')).toMatchObject({ state: 'error', error: { code: 'RUNTIME_TOO_OLD' }, own: { found: true, usable: false, reason: 'TOO_OLD' } });
  });

  it('downloads the agent a sign-in needs first, then signs in, and Cancel stops either', async () => {
    const downloads = new FakeDownloads();
    const { service, codex, byKind } = await harness({ downloads });
    const { id } = await byKind('chatgpt-plan');
    const first = await service.startSignIn({ connectionId: id, method: 'BROWSER' });
    expect(first.state).toBe('connecting');
    expect(codex.signIns).toEqual([]);
    expect((await service.cancelSignIn({ signInId: first.signIn!.id })).state).toBe('disconnected');
    expect(downloads.percent).toBeUndefined();
    await settle();
    expect(codex.signIns).toEqual([]);

    await service.startSignIn({ connectionId: id, method: 'DEVICE_CODE' });
    await expect(service.admitTurn({ runtimeId: 'codex', connectionId: id })).rejects.toThrow('Codex is still downloading. Try again when it is done.');
    downloads.end();
    await vi.waitFor(() => expect(codex.signIns).toMatchObject([{ method: 'DEVICE_CODE' }]));
    codex.signIns[0]!.end({ ok: true, account: { label: 'maya@example.com' }, accountHash: 'hash-maya' });
    await reaches(service, id, 'connected');
    await expect(service.admitTurn({ runtimeId: 'codex', connectionId: id })).resolves.toMatchObject({ connectionId: id });
  });

  it('keeps an added key while its agent downloads, and downloads again for what was connected', async () => {
    const { kept, keys } = memoryKeys();
    const downloads = new FakeDownloads();
    const store = new MemoryConnectionStore();
    const first = await harness({ downloads, keys, store });
    const { id } = await first.byKind('openai-key');
    kept.set(id, 'sk-test-1234');
    first.codex.accounts.set(id, { signedIn: true });
    // Kept, and not connected: the field is not asked for again.
    expect((await first.service.keyAdded(id)).state).toBe('error');
    expect(downloads.percent).toBe(0);
    downloads.end();
    await reaches(first.service, id, 'connected');

    // An update of the app needs another version: it comes without a click, and no turn starts meanwhile.
    const updated = new FakeDownloads();
    const second = await harness({ downloads: updated, keys, store, root: first.root });
    second.codex.accounts.set(id, { signedIn: true });
    await second.service.startup();
    expect(updated.percent).toBe(0);
    await expect(second.service.admitTurn({ runtimeId: 'codex', connectionId: id })).rejects.toThrow('still downloading');
    // A turn that waits for it, as its task starts, runs after it.
    const turn = second.service.awaitProgram('codex', id).then(() => second.service.admitTurn({ runtimeId: 'codex', connectionId: id }));
    updated.end();
    await expect(turn).resolves.toMatchObject({ connectionId: id });
    await vi.waitFor(async () => expect(second.codex.launches.some((launch) => launch.connectionId === id)).toBe(true));
    expect((await second.service.get(id)).state).toBe('connected');
  });

  // One line removed from an agent's ways switches that way off, for what was connected on it too.
  it('lists and runs no connection of a way its agent no longer offers, the own login included', async () => {
    const { service } = await harness({ codex: { ...CODEX_RUNTIME_DESCRIPTOR, ways: [{ kind: 'openai-key', way: 'KEY' }] } });
    expect((await service.list()).filter((summary) => summary.runtimeId === 'codex').map((summary) => summary.kind)).toEqual(['openai-key']);
    await expect(service.admitTurn({ runtimeId: 'codex' })).rejects.toThrow('Task Monki no longer offers this way to connect. Choose another in Settings › Agents.');
  });

  it('says each connection\'s own readiness, never another login\'s', async () => {
    const { service, codex, byKind } = await harness();
    const chatgpt = await byKind('chatgpt-plan');
    await signedIn(service, codex, chatgpt.id);
    expect(service.readiness(await service.get(chatgpt.id))).toEqual({ startable: true });
    expect(service.readiness(await byKind('openai-key'))).toEqual({ startable: false, unavailableReason: 'Add your OpenAI key again, then retry.' });
    expect(service.readiness(await byKind('claude-plan'))).toEqual({ startable: false, unavailableReason: 'Sign in to Claude again, then retry.' });
  });

  it('moves a session only when its connection, or an account it recorded, changes', async () => {
    const { service, codex, byKind } = await harness();
    const chatgpt = await byKind('chatgpt-plan');
    await signedIn(service, codex, chatgpt.id);
    expect(await service.movesSession({ runtimeId: 'codex' }, undefined)).toBe(false);
    expect(await service.movesSession({ runtimeId: 'codex' }, 'system:codex')).toBe(false);
    expect(await service.movesSession({ runtimeId: 'codex' }, chatgpt.id)).toBe(true);
    expect(await service.movesSession({ runtimeId: 'codex', connectionId: chatgpt.id, accountHash: 'hash-maya' }, chatgpt.id)).toBe(false);
    expect(await service.movesSession({ runtimeId: 'codex', connectionId: chatgpt.id, accountHash: 'hash-priya' }, chatgpt.id)).toBe(true);
    // A session with no recorded account goes on.
    expect(await service.movesSession({ runtimeId: 'codex', connectionId: chatgpt.id }, chatgpt.id)).toBe(false);
  });

  it('disconnects by closing admission at once, stopping every turn, admitted ones included, and only then signing out', async () => {
    const { kept, keys } = memoryKeys();
    const { service, codex, byKind, usage, stoppedRuns, order, endTurns } = await harness({ keys });
    const openai = await byKind('openai-key');
    kept.set(openai.id, 'sk-test-0123456789wxyz');
    codex.accounts.set(openai.id, { signedIn: true, accountHash: 'hash-key' });
    await service.keyAdded(openai.id);
    const home = codex.launches.at(-1)!.home!;
    await fs.writeFile(path.join(home, 'session.jsonl'), '{}');
    // A turn admitted whose run is not recorded yet, and one running.
    const admitted = await service.admitTurn({ runtimeId: 'codex', connectionId: openai.id });
    usage.set(openai.id, { runningTurns: 1, recoveringTurns: 0, runningRuns: [{ runId: 'run-1', taskId: 'task-1' }], unarchivedTasks: 1 });

    const disconnecting = service.disconnect(openai.id);
    // Admission is closed, the key gone, and the connection revoked, before any turn has stopped.
    await expect(service.admitTurn({ runtimeId: 'codex', connectionId: openai.id })).rejects.toThrow('Add your OpenAI key again, then retry.');
    await vi.waitFor(async () => expect((await service.get(openai.id)).state).toBe('revoked'));
    expect(kept.has(openai.id)).toBe(false);
    await settle();
    // It waits for the admitted turn's run to be recorded, then stops it with the other.
    expect(stoppedRuns).toEqual([]);
    usage.set(openai.id, { runningTurns: 2, recoveringTurns: 0, runningRuns: [{ runId: 'run-1', taskId: 'task-1' }, { runId: 'run-2', taskId: 'task-1' }], unarchivedTasks: 1 });
    admitted.release();
    await vi.waitFor(() => expect(stoppedRuns.slice(0, 2)).toEqual(['run-1', 'run-2']));
    expect(new Set(stoppedRuns)).toEqual(new Set(['run-1', 'run-2']));
    // Revoked while the stopped turns have not ended, however long: no give-up, no sign-out yet.
    await settle();
    expect((await service.get(openai.id)).state).toBe('revoked');
    expect(codex.signedOut).toEqual([]);
    codex.refuseStops = 1;
    endTurns(openai.id);
    const disconnected = await disconnecting;
    expect(disconnected).toMatchObject({ state: 'disconnected', runningTurns: 0 });
    expect(disconnected.keyLastFour).toBeUndefined();
    // Then it signs out, and its process stops, asked again after it refused once.
    expect(order.filter((step) => !step.startsWith('stopTurns'))).toEqual([`signOut:${openai.id}`, `stop:${openai.id}`]);
    // Its home holds its sessions, and stays; Forget waits for its tasks.
    expect(await fs.readFile(path.join(home, 'session.jsonl'), 'utf8')).toBe('{}');
    expect(disconnected.forgettable).toBe(false);
    await expect(service.forget(openai.id)).rejects.toThrow('Archive it first.');
    usage.set(openai.id, { runningTurns: 0, recoveringTurns: 0, runningRuns: [], unarchivedTasks: 0 });
    expect((await service.get(openai.id)).forgettable).toBe(true);
    const replacement = await service.forget(openai.id);
    await expect(fs.stat(home)).rejects.toThrow();
    expect(replacement).toMatchObject({ kind: 'openai-key', state: 'disconnected', forgettable: false });
    expect(replacement.id).not.toBe(openai.id);
    await expect(service.get(openai.id)).rejects.toThrow('no longer exists');
  });

  it('offers Forget only where the connection\'s home holds a sign-in or sessions', async () => {
    const { service, byKind } = await harness();
    const claudePlan = await byKind('claude-plan');
    expect(claudePlan.forgettable).toBe(false);
    await expect(service.forget(claudePlan.id)).rejects.toThrow('nothing to forget');
  });

  it('finishes a Disconnect a stop cut short as the app starts, and never connects a disconnected key by itself', async () => {
    const { kept, keys } = memoryKeys();
    const store = new MemoryConnectionStore();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-connections-'));
    roots.push(root);
    const first = await harness({ keys, store, root });
    const anthropic = await first.byKind('anthropic-key');
    const claudePlan = await first.byKind('claude-plan');
    kept.set(anthropic.id, 'sk-ant-0123456789abcd');
    first.claude.accounts.set(anthropic.id, { signedIn: true });
    await first.service.keyAdded(anthropic.id);
    await signedIn(first.service, first.claude, claudePlan.id);
    // Both Disconnects begin; their turns have not ended when the host stops.
    for (const connection of [anthropic, claudePlan]) {
      first.usage.set(connection.id, { runningTurns: 1, recoveringTurns: 0, runningRuns: [{ runId: `run-${connection.id}` }], unarchivedTasks: 1 });
      void first.service.disconnect(connection.id).catch(() => undefined);
    }
    await vi.waitFor(async () => expect((await store.list()).filter((record) => record.state === 'revoked')).toHaveLength(2));

    // The host starts again: still revoked, admitting nothing, until startup finishes them.
    const second = await harness({ keys, store, root });
    expect((await second.service.get(anthropic.id)).state).toBe('revoked');
    await expect(second.service.admitTurn({ runtimeId: 'claude-agent-acp', connectionId: claudePlan.id })).rejects.toThrow();
    await second.service.startup();
    expect((await second.service.get(anthropic.id)).state).toBe('disconnected');
    expect((await second.service.get(claudePlan.id)).state).toBe('disconnected');
    expect(kept.has(anthropic.id)).toBe(false);
    expect(second.claude.signedOut).toContain(claudePlan.id);
    // A page check reads no account for a disconnected key connection, whatever is kept.
    kept.set(anthropic.id, 'sk-ant-stale-key-9999');
    second.claude.accounts.set(anthropic.id, { signedIn: true });
    await second.service.list({ check: true });
    expect((await second.service.get(anthropic.id)).state).toBe('disconnected');
  });

  it('checks an added key once, restarts its process for a replaced one, and refuses a refused key', async () => {
    const { kept, keys } = memoryKeys();
    const { service, codex, byKind } = await harness({ keys });
    const openai = await byKind('openai-key');
    await expect(service.startSignIn({ connectionId: openai.id, method: 'BROWSER' })).rejects.toThrow('Add a key');
    kept.set(openai.id, 'sk-test-0123456789wxyz');
    codex.accounts.set(openai.id, { signedIn: true, account: { label: 'API key' }, accountHash: 'hash-key' });
    const added = await service.keyAdded(openai.id);
    expect(added).toMatchObject({ state: 'connected', keyLastFour: 'wxyz' });
    expect(JSON.stringify(added)).not.toContain('sk-test');
    expect(codex.launches.at(-1)).toMatchObject({ connectionId: openai.id, kind: 'openai-key', home: expect.stringContaining(openai.id) });
    // The first turn proves the key: a refusal turns the connection to error, and refuses the next.
    expect((await service.turnRefused({ runtimeId: 'codex', connectionId: openai.id, reason: 'KEY' })).message).toBe('The key was refused.');
    expect((await service.get(openai.id)).error).toEqual({ code: 'KEY_REFUSED', message: 'The key was refused.' });
    await expect(service.admitTurn({ runtimeId: 'codex', connectionId: openai.id })).rejects.toThrow('The key was refused.');
    // A runtime that cannot judge the key reads the connection as signed in by its key alone: a
    // page check keeps the refusal, or the next turn would be refused again.
    await service.list({ check: true });
    expect((await service.get(openai.id)).error?.code).toBe('KEY_REFUSED');
    // The person's own login refused for a key in their environment is read again, since nothing adds
    // a key to it: they fix their environment, and the next check finds it signed in.
    codex.accounts.set('system:codex', { signedIn: true, account: { label: 'API key' } });
    await service.turnRefused({ runtimeId: 'codex', connectionId: 'system:codex', reason: 'KEY' });
    expect((await service.get('system:codex')).error?.code).toBe('KEY_REFUSED');
    await service.list({ check: true });
    expect((await service.get('system:codex')).state).toBe('connected');
    // Replace key: the connection's process starts again on the new key, which is checked again.
    kept.set(openai.id, 'sk-test-9876543210abcd');
    expect((await service.keyAdded(openai.id)).state).toBe('connected');
    expect(codex.refreshed).toEqual([openai.id, openai.id]);
  });

  it('records one change at a time per connection, and a sign-in that cannot be recorded raises nothing unhandled', async () => {
    const { service, codex, store, byKind } = await harness();
    const chatgpt = await byKind('chatgpt-plan');
    await signedIn(service, codex, chatgpt.id);
    // A page check and two refusals at once: each reads the state the one before left.
    codex.accounts.set(chatgpt.id, { signedIn: false });
    await Promise.all([
      service.turnRefused({ runtimeId: 'codex', connectionId: chatgpt.id, reason: 'SIGN_IN' }),
      service.turnRefused({ runtimeId: 'codex', connectionId: chatgpt.id, reason: 'SIGN_IN' }),
      service.list({ check: true })
    ]);
    expect((await service.get(chatgpt.id)).state).toBe('expired');
    // The store refuses the sign-in's end: logged, and the connection is where it was.
    await service.startSignIn({ connectionId: chatgpt.id, method: 'BROWSER' });
    const update = store.update.bind(store);
    store.update = async () => { throw new Error('the disk is full'); };
    codex.signIns.at(-1)!.end({ ok: true, accountHash: 'hash-maya' });
    await settle();
    store.update = update;
    expect((await service.get(chatgpt.id)).state).toBe('expired');
  });

  it('sees a turn that ends while it is asked to stop, without waiting for a tick', async () => {
    const ended = { by: (_connectionId: string) => {}, id: '' };
    const { service, codex, usage, byKind, endTurns } = await harness({ turnEndTickMs: 60_000, onStopTurns: () => ended.by(ended.id) });
    const chatgpt = await byKind('chatgpt-plan');
    Object.assign(ended, { by: endTurns, id: chatgpt.id });
    await signedIn(service, codex, chatgpt.id);
    usage.set(chatgpt.id, { runningTurns: 1, recoveringTurns: 0, runningRuns: [{ runId: 'run-1', taskId: 'task-1' }], unarchivedTasks: 1 });
    expect(await service.disconnect(chatgpt.id)).toMatchObject({ state: 'disconnected' });
  });

  it('asks a turn still running to stop again, until it has', async () => {
    let endTurns: (connectionId: string) => void = () => undefined;
    let claudePlanId = '';
    const { service, claude, byKind, usage, ...rest } = await harness({
      onStopTurns: (_runs, count) => { if (count >= 2) endTurns(claudePlanId); }
    });
    endTurns = rest.endTurns;
    claudePlanId = (await byKind('claude-plan')).id;
    await signedIn(service, claude, claudePlanId);
    usage.set(claudePlanId, { runningTurns: 1, recoveringTurns: 0, runningRuns: [{ runId: 'run-1', ownerKind: 'PROMPT_REFINEMENT' }], unarchivedTasks: 0 });
    expect((await service.disconnect(claudePlanId)).state).toBe('disconnected');
    // Its first Stop did not end it: the turn was asked again.
    expect(rest.stoppedRuns).toEqual(['run-1', 'run-1']);
  });

  it('says that a connection changed once its models are there, not only once its account is', async () => {
    let arrived: () => void = () => undefined;
    const catalogs = { read: () => new Promise<'READ'>((resolve) => { arrived = () => resolve('READ'); }), forget: () => undefined };
    const { service, claude, byKind, events } = await harness({ catalogs });
    const claudePlan = await byKind('claude-plan');
    const connecting = signedIn(service, claude, claudePlan.id);
    await reaches(service, claudePlan.id, 'connected');
    const before = events.length;
    arrived();
    await connecting;
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(before));
    expect(events.at(-1)).toMatchObject({ type: 'connection.updated', payload: { connectionId: claudePlan.id } });
  });

  it('does not keep a sign-in connected that ended: read as the app starts, as its agent changes, and with its models', async () => {
    let read: () => Promise<'READ'> = async () => 'READ';
    let reads = 0;
    const catalogs = { read: () => { reads += 1; return read(); }, forget: () => undefined };
    const { service, claude, byKind } = await harness({ catalogs });
    const { id } = await byKind('claude-plan');
    const account = { signedIn: true, account: { label: 'maya@example.com' }, accountHash: 'hash-maya' };
    const state = async () => (await service.get(id)).state;
    await signedIn(service, claude, id);
    // A process that started before the sign-in starts again with it.
    await vi.waitFor(() => expect(claude.refreshed).toEqual([id]));
    await vi.waitFor(() => expect(reads).toBe(1));

    // The app starts: the account alone, with no process for its models.
    claude.accounts.set(id, { signedIn: false });
    await service.startup();
    expect(await state()).toBe('expired');
    claude.accounts.set(id, account);
    await service.startup();
    expect(await state()).toBe('connected');
    // Offline, say, an account that cannot be read ends no sign-in.
    claude.failRead = true;
    await service.startup();
    claude.failRead = false;
    expect(await state()).toBe('connected');
    expect(reads).toBe(1);

    claude.accounts.set(id, { signedIn: false });
    await service.recheckRuntime('claude-agent-acp');
    expect(await state()).toBe('expired');

    // The agent reports the account, and its provider no longer takes it.
    claude.accounts.set(id, account);
    read = async () => { throw new AgentConnectionRefusedError('SIGN_IN'); };
    await service.list({ check: true });
    expect(await state()).toBe('expired');
  });

  it('drops an account reading that lands after a Disconnect began, and reads no models for it', async () => {
    let reads = 0;
    const catalogs = { read: async () => { reads += 1; return 'READ' as const; }, forget: () => undefined };
    const { service, claude, byKind } = await harness({ catalogs });
    const claudePlan = await byKind('claude-plan');
    await signedIn(service, claude, claudePlan.id);
    reads = 0;
    let land: () => void = () => undefined;
    claude.readGate = new Promise((resolve) => { land = resolve; });
    claude.accounts.set(claudePlan.id, { signedIn: true, accountHash: 'hash-maya' });
    const page = service.list({ check: true });
    await vi.waitFor(() => expect(claude.launches.some((launch) => launch.connectionId === claudePlan.id)).toBe(true));
    claude.readGate = undefined;
    const disconnecting = service.disconnect(claudePlan.id);
    land();
    expect((await disconnecting).state).toBe('disconnected');
    await page;
    expect((await service.get(claudePlan.id)).state).toBe('disconnected');
    expect(reads).toBe(0);
  });

  it('keeps a replaced key\'s models while its process waits to restart, and reads them once it is idle', async () => {
    const results: Array<'READ' | 'BUSY'> = ['BUSY', 'READ'];
    let reads = 0;
    const catalogs = { read: async () => { reads += 1; return results.shift() ?? 'READ'; }, forget: () => undefined };
    const { kept, keys } = memoryKeys();
    const { service, codex, byKind, usage, endTurns } = await harness({ keys, catalogs });
    const openai = await byKind('openai-key');
    kept.set(openai.id, 'sk-test-0123456789wxyz');
    codex.accounts.set(openai.id, { signedIn: true, accountHash: 'hash-key' });
    usage.set(openai.id, { runningTurns: 1, recoveringTurns: 0, runningRuns: [{ runId: 'run-1', taskId: 'task-1' }], unarchivedTasks: 1 });
    // Replace key while a turn runs: its process restarts once the turn ends.
    expect((await service.keyAdded(openai.id)).state).toBe('connected');
    expect(reads).toBe(1);
    expect(codex.refreshed).toEqual([openai.id]);
    endTurns(openai.id);
    await vi.waitFor(() => expect(reads).toBe(2));
    expect((await service.get(openai.id)).state).toBe('connected');
  });

  it('leaves a Disconnect that failed revoked with its reason, and finishes it when asked again', async () => {
    const { service, codex, byKind } = await harness();
    const chatgpt = await byKind('chatgpt-plan');
    await signedIn(service, codex, chatgpt.id);
    codex.failSignOuts = 1;
    await expect(service.disconnect(chatgpt.id)).rejects.toThrow('Disconnect again.');
    expect(await service.get(chatgpt.id)).toMatchObject({
      state: 'revoked',
      error: { code: 'RUNTIME_UNAVAILABLE', message: 'Codex could not start. Disconnect again.' }
    });
    await expect(service.admitTurn({ runtimeId: 'codex', connectionId: chatgpt.id })).rejects.toThrow();
    const finished = await service.disconnect(chatgpt.id);
    expect(finished.state).toBe('disconnected');
    expect(finished.error).toBeUndefined();
    expect(codex.signedOut).toEqual([chatgpt.id]);
  });

  it('runs no sign-in, status or sign-out in a provider-inert profile', async () => {
    const { service, codex, byKind } = await harness({ inert: 'Providers are off in this profile.' });
    const chatgpt = await byKind('chatgpt-plan');
    await expect(service.startSignIn({ connectionId: chatgpt.id, method: 'BROWSER' })).rejects.toThrow('Providers are off in this profile.');
    await expect(service.disconnect(chatgpt.id)).rejects.toThrow('Providers are off in this profile.');
    await service.list({ check: true });
    await service.startup();
    expect(codex.launches).toEqual([]);
    expect(codex.signIns).toEqual([]);
  });
});
