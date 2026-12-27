import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExecutionSettings } from '../../../shared/contracts';
import type { ConnectionSignInStep } from '../../../shared/connections';
import type { AgentConnectionLaunch } from '../AgentRuntimeAdapter';
import type { AgentRuntimeTurnEvent } from '../AgentRuntimeCoordinator';
import { createAgentSessionAccessEpoch } from '../AgentRuntimeOwnership';
import { TurnCapacityError } from '../AgentOrchestrator';
import type { AgentRuntimeStore } from '../AgentRuntimeStore';
import { AppEventBus } from '../../runner/AppEventBus';
import type { spawnOwnedPortable } from '../../process/ownedProcess';
import { spawnPortable } from '../../process/portableChildProcess';
import type { ApplicationPersistence } from '../../storage/sqlite/ApplicationPersistence';
import { openTestPersistence } from '../../../testSupport/persistenceFixture';
import { addTestRepository } from '../../../testSupport/repositoryFixture';
import { TEST_ACP_PROFILE } from '../../../testSupport/acpRuntimeProfile';
import { writeNodeExecutable } from '../../../testSupport/fakeExecutable';
import { testDirectory } from '../../../testSupport/testDirectory';
import { AcpRuntimeAdapter } from './AcpRuntimeAdapter';
import { CLAUDE_AGENT_ACP_LOADER_NAME, OLDEST_CLAUDE_CODE_VERSION } from './AcpConnectionLaunch';
import { accountHashOf } from './AcpConnectionAccounts';
import { CLAUDE_WITH_EVERY_WAY } from '../../../testSupport/claudeProfile';
import type { AcpRuntimeProfile } from './AcpRuntimeProfiles';
import {
  DETERMINISTIC_SIGN_IN_ADDRESS,
  DETERMINISTIC_SIGN_IN_CODE,
  DETERMINISTIC_SIGN_IN_EMAIL,
  DETERMINISTIC_TEST_ANTHROPIC_KEY_PREFIX,
  deterministicAcpSource
} from '../../../dev/deterministicAcpRuntime';

const RUNTIME_ID = 'claude-agent-acp';
/** Claude Agent ACP's profile, whose read-only turns use the deterministic agent's read-only mode for Claude's plan mode. */
const PROFILE: AcpRuntimeProfile = {
  ...CLAUDE_WITH_EVERY_WAY,
  readOnlyTurnPolicy: {
    kind: 'SESSION_MODE',
    modeId: 'read-only',
    policyId: 'deterministic-acp/read-only@v1',
    detail: 'The deterministic agent answers read-only turns in its read-only mode.'
  }
};
const SETTINGS: AgentExecutionSettings = {
  runtimeId: RUNTIME_ID,
  model: 'deterministic',
  modelProvider: 'anthropic',
  sandbox: 'DANGER_FULL_ACCESS',
  networkAccess: true,
  approvalPolicy: 'never',
  approvalsReviewer: 'user'
};
const KEY = `${DETERMINISTIC_TEST_ANTHROPIC_KEY_PREFIX}${randomUUID()}`;
/** What a provider process of a connection must not get from the host. */
const HOST_CREDENTIALS = {
  ANTHROPIC_AUTH_TOKEN: 'host-auth-token',
  CLAUDE_CODE_OAUTH_TOKEN: 'host-oauth-token',
  ANTHROPIC_BASE_URL: 'https://proxy.example.invalid',
  CLAUDE_CODE_USE_BEDROCK: '1',
  AWS_ACCESS_KEY_ID: 'host-aws-id',
  CLAUDE_CONFIG_DIR: '/Users/person/.claude'
};

interface Launch {
  argv: string[];
  env: NodeJS.ProcessEnv;
  child: ChildProcess;
}

/** Every provider process the adapter starts, as it starts it. */
const spawned = vi.hoisted(() => [] as Launch[]);
vi.mock('../../process/ownedProcess', async (load) => ({
  ...await load<typeof import('../../process/ownedProcess')>(),
  // Started directly, so its process id is the provider's own.
  spawnOwnedPortable: ((executable, argv, options) => {
    const child = spawnPortable(executable, argv, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    spawned.push({ argv, env: options.env ?? {}, child });
    return child;
  }) as typeof spawnOwnedPortable
}));

interface LogEntry {
  pid: number;
  event: string;
  method?: string;
  oauthToken?: string | null;
  meta?: { claudeCode?: { options?: { settings?: Record<string, unknown> } } };
  names?: string[];
  args?: string[];
  browser?: string | null;
  electronRunAsNode?: boolean;
  claudeCodeExecutable?: string | null;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  spawned.length = 0;
});

/**
 * A session store whose sessions name their connection: the test names them over the store it has.
 */
function withSessionConnections(store: AgentRuntimeStore, connections: Map<string, string>): AgentRuntimeStore {
  const named = <T extends { id: string }>(session: T) =>
    connections.has(session.id) ? { ...session, connectionId: connections.get(session.id) } : session;
  return new Proxy(store, {
    get(target, property) {
      if (property === 'getSession') {
        return async (sessionId: string) => {
          const session = await target.getSession(sessionId);
          return session && named(session);
        };
      }
      if (property === 'snapshot') {
        return async () => {
          const state = await target.snapshot();
          return { ...state, sessions: state.sessions.map(named) };
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    }
  });
}

/**
 * Claude Agent ACP's own profile over the deterministic agent, which stands in for the adapter
 * and Claude Code's CLI, each of its launches recorded.
 * `bundled`: launched as the app launches its bundled adapter, through the loader.
 */
async function connectionsFixture(options: {
  bundled?: boolean;
  signInTimeoutMs?: number;
  /** The version of the person's own Claude Code. */
  personalVersion?: string;
  /** Over the host's environment: the person's own setup. */
  host?: Record<string, string>;
} = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-connections-'));
  const persistence: ApplicationPersistence = await openTestPersistence(path.join(directory, 'store'));
  const script = path.join(directory, 'agent.cjs');
  const logPath = path.join(directory, 'agent.jsonl');
  // Its sessions open under the fixture: a task's worktree, or the runtime's own folder for a model list.
  await fs.writeFile(script, deterministicAcpSource(directory, logPath), { mode: 0o600 });
  // The person's own Claude Code on their PATH, which only says its version: the adapter that would run it is a stand-in.
  const personalBin = path.join(directory, 'bin');
  const personalRan = path.join(directory, 'personal-claude-ran');
  await fs.mkdir(personalBin);
  const installPersonal = (version: string) =>
    fs.writeFile(path.join(personalBin, 'claude'), `#!/bin/sh\nif [ "$1" = --version ]; then echo "${version} (Claude Code)"; else touch ${JSON.stringify(personalRan)}; fi\n`, { mode: 0o755 });
  await installPersonal(options.personalVersion ?? OLDEST_CLAUDE_CODE_VERSION);
  // The stand-in adapter imports no Agent SDK, so its file need not exist.
  const downloaded: { sdk?: string; claudeCode?: string } = { sdk: path.join(directory, 'sdk.mjs') };
  const home = path.join(directory, 'home');
  const homes = { plan: path.join(directory, 'connections', 'conn-plan'), key: path.join(directory, 'connections', 'conn-key') };
  /** The key main keeps for the key connection now: the person may replace it. */
  const keys = { current: KEY };
  const launchesByConnection: Record<string, AgentConnectionLaunch> = {
    'conn-plan': { connectionId: 'conn-plan', kind: 'claude-plan', home: homes.plan },
    'conn-key': { connectionId: 'conn-key', kind: 'anthropic-key', home: homes.key, readKey: async () => keys.current }
  };
  const sessionConnections = new Map<string, string>();
  const events = new AppEventBus();
  const terminalPayloads = new Map<string, Record<string, unknown>>();
  events.on((event) => {
    if (event.type === 'run.terminal' && event.runId) terminalPayloads.set(event.runId, event.payload as Record<string, unknown>);
  });
  const providerRuntime = withSessionConnections(persistence.agentRuntime, sessionConnections);
  const adapter = new AcpRuntimeAdapter(
    persistence.taskRuntime,
    providerRuntime,
    events,
    PROFILE,
    {
      cwd: directory,
      environment: { PATH: `${personalBin}${path.delimiter}${process.env.PATH ?? ''}`, HOME: home, ...HOST_CREDENTIALS, ...options.host },
      requestTimeoutMs: 5_000,
      interruptCompletionTimeoutMs: 200,
      connectionResolver: async (connectionId) => launchesByConnection[connectionId],
      ...(options.signInTimeoutMs ? { signInTimeoutMs: options.signInTimeoutMs } : {}),
      ...(options.bundled
        ? {
            bundled: {
              node: process.execPath, loader: path.join(__dirname, CLAUDE_AGENT_ACP_LOADER_NAME), adapterEntry: script,
              sdk: () => downloaded.sdk, claudeCode: () => downloaded.claudeCode
            }
          }
        : {
            runtimeResolver: async () => ({
              executable: process.execPath,
              version: process.version,
              launchPrefixArgv: [script],
              diagnostics: {
                selectedExecutable: process.execPath,
                selectedSource: 'test',
                selectedVersion: process.version,
                selectedLaunchArgv: [script],
                requiredCapabilities: ['ACP protocolVersion=1'],
                probes: []
              }
            })
          })
    }
  );
  cleanups.push(async () => {
    await adapter.shutdown().catch(() => undefined);
    await persistence.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  await adapter.initialize();
  const store = persistence.tasks;
  const repository = await addTestRepository(store, directory);

  const createTask = async (name: string, connectionId?: string) => {
    const worktreePath = path.join(directory, 'worktrees', name);
    await fs.mkdir(worktreePath, { recursive: true });
    const settings = { ...SETTINGS, ...(connectionId ? { connectionId } : {}) };
    const task = await store.createTask({ title: name, prompt: 'Work.', repositoryId: repository.id, runtimeId: RUNTIME_ID, agentSettings: settings });
    const { iteration, worktree } = await store.createIterationAndWorktree({
      task, branchName: `task-monki/${name}`, worktreePath, baseSha: 'base'
    });
    const sessionId = randomUUID();
    if (connectionId) sessionConnections.set(sessionId, connectionId);
    const operationId = `connections-session:${sessionId}`;
    const session = await persistence.taskRuntime.createTaskSession({
      id: sessionId,
      taskId: task.id,
      iterationId: iteration.id,
      worktreeId: worktree.id,
      worktreePath,
      runtimeId: RUNTIME_ID,
      requestedSettings: settings,
      executionContext: {
        attestation: { status: 'ATTESTED' },
        primaryCwd: worktreePath,
        repositoryAccess: 'WRITE',
        readRoots: [{ canonicalPath: worktreePath, kind: 'WORKTREE', entityId: worktree.id }],
        managedAttachments: [],
        permissionProfileHash: 'a'.repeat(64),
        modelSettings: settings,
        externalTools: { network: true, webSearch: 'live', mcpServers: false, apps: false, dynamicTools: false },
        clientOperationId: operationId
      },
      operationId
    });
    await store.recordAgentSessionCreated(session);
    return { task, iteration, worktree, worktreePath, sessionId, settings };
  };

  const startTurn = async (target: Awaited<ReturnType<typeof createTask>>, prompt: string, settings = target.settings) => {
    const runId = randomUUID();
    const run = await persistence.taskRuntime.createTaskRun({
      id: runId,
      taskId: target.task.id,
      iterationId: target.iteration.id,
      worktreeId: target.worktree.id,
      sessionId: target.sessionId,
      mode: 'IMPLEMENTATION',
      prompt,
      generationKey: `connections:${runId}`,
      requestedSettings: settings,
      operationId: `connections-run:${runId}`
    });
    await store.recordAgentRunStarted(run);
    await adapter.startTurn({
      localRunId: runId,
      session: { localSessionId: target.sessionId },
      mode: 'IMPLEMENTATION',
      prompt,
      settings,
      attachments: []
    });
    return runId;
  };
  const runStatus = async (runId: string) => (await persistence.taskRuntime.getRun(runId))?.status;
  const interrupt = async (target: Awaited<ReturnType<typeof createTask>>, runId: string) => {
    const run = (await persistence.taskRuntime.getRun(runId))!;
    await adapter.interruptTurn({ session: { localSessionId: target.sessionId }, providerTurnId: run.providerTurnId! });
  };
  /** The task turn's AGENT_RUN_FAILED payload and its run.terminal payload. */
  const failure = async (taskId: string, runId: string) => ({
    event: (await store.getTaskDetail(taskId)).events
      .find((event) => event.type === 'AGENT_RUN_FAILED' && event.runId === runId)?.payload as Record<string, unknown> | undefined,
    terminal: terminalPayloads.get(runId)
  });
  const runtimeTerminals: Array<Extract<AgentRuntimeTurnEvent, { type: 'TERMINAL' }> & { connectionRefusal?: string }> = [];
  adapter.onRuntimeTurnEvent((event) => {
    if (event.type === 'TERMINAL') runtimeTerminals.push(event);
  });
  /** A read-only runtime turn on the task, as an Ask: on the task session's connection. */
  const startReview = async (target: Awaited<ReturnType<typeof createTask>>, prompt: string) => {
    const sessionId = randomUUID();
    const runId = randomUUID();
    if (target.settings.connectionId) sessionConnections.set(sessionId, target.settings.connectionId);
    const owner = { kind: 'TASK' as const, taskId: target.task.id };
    const executionContext = await adapter.buildExecutionContext({
      sessionId,
      primaryCwd: target.worktreePath,
      readRoots: [{ canonicalPath: target.worktreePath, kind: 'WORKTREE', entityId: target.worktree.id }],
      modelSettings: target.settings,
      clientOperationId: `connections-review-context:${sessionId}`
    });
    const prepared = await persistence.agentRuntime.prepareRuntimeTurn({
      session: {
        id: sessionId,
        owner,
        accessEpoch: createAgentSessionAccessEpoch({ owner, sessionId, epoch: 1, runtimeId: RUNTIME_ID, model: 'deterministic', executionContext }),
        executionContext,
        clientOperationId: `connections-review-session:${sessionId}`,
        runtimeId: RUNTIME_ID,
        role: 'REVIEW',
        relationshipState: 'ROOT',
        status: 'NOT_MATERIALIZED',
        materialized: false,
        requestedSettings: executionContext.modelSettings,
        taskContext: { iterationId: target.iteration.id, worktreeId: target.worktree.id, worktreePath: target.worktreePath }
      },
      run: {
        id: runId,
        owner,
        scope: { kind: 'TASK', taskId: target.task.id, iterationId: target.iteration.id, worktreeId: target.worktree.id },
        sessionId,
        sessionAccessEpoch: 1,
        purpose: 'TASK_REVIEW',
        taskReviewTarget: { type: 'UNCOMMITTED_CHANGES' },
        generationKey: `connections-review:${runId}`,
        clientOperationId: `connections-review-run:${runId}`,
        requestedSettings: executionContext.modelSettings,
        promptArtifactId: `prompt-${runId}`,
        outputArtifactId: `output-${runId}`,
        diagnosticArtifactId: `diagnostic-${runId}`
      },
      prompt,
      priority: 'TASK_FOREGROUND',
      queueOperationId: `connections-review-queue:${runId}`
    });
    const starting = await persistence.agentRuntime.updateRun(runId, prepared.run.recordRevision, {
      status: 'STARTING', delivery: 'SENDING', startedAt: new Date().toISOString()
    }, `connections-review-starting:${runId}`);
    const session = (await providerRuntime.getSession(sessionId))!;
    await adapter.startRuntimeTurn({ session, run: starting, executionContext, prompt, attachments: [] });
    return runId;
  };
  const log = async (): Promise<LogEntry[]> => (await fs.readFile(logPath, 'utf8').catch(() => ''))
    .split('\n').filter(Boolean).map((line) => JSON.parse(line) as LogEntry);
  /** Every file the store keeps: its database, journals and artifacts. */
  const storedText = async () => {
    const files = await fs.readdir(path.join(directory, 'store'), { recursive: true, withFileTypes: true });
    const contents = await Promise.all(files.filter((file) => file.isFile())
      .map((file) => fs.readFile(path.join(file.parentPath, file.name)).then((buffer) => buffer.toString('latin1'))));
    return contents.join('\n');
  };
  return {
    adapter, launches: spawned, homes, home, launchesByConnection, createTask, startTurn, runStatus, log, storedText, script, personalRan, installPersonal, downloaded,
    failure, startReview, runtimeTerminals, keys, interrupt
  };
}

async function waitFor<T>(read: () => Promise<T | undefined> | T | undefined, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for the condition.');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const exited = (launch: Launch) => launch.child.exitCode !== null || launch.child.signalCode !== null;
const settingsMeta = (entries: LogEntry[], pid: number | undefined) =>
  entries.find((entry) => entry.pid === pid && entry.method === 'session/new')?.meta?.claudeCode?.options?.settings;
const commandNames = (entries: LogEntry[], pid: number | undefined) =>
  entries.find((entry) => entry.pid === pid && entry.event === 'agent-command-environment')?.names;

describe("Claude connections' processes on This computer", () => {
  // A plan's or a key's session never runs in the process of the person's own login, or of another
  // connection: it would bill an account the person did not pick, or its key would reach a process
  // and an agent's commands it was never meant for.
  it('runs each connection\'s sessions in a process of its own, with its own folder or key and its pins', async () => {
    const fixture = await connectionsFixture();
    const system = await fixture.createTask('system');
    const plan = await fixture.createTask('plan', 'conn-plan');
    const key = await fixture.createTask('key', 'conn-key');
    const runs = [];
    for (const target of [system, plan, key]) runs.push(await fixture.startTurn(target, '[agent-test:env] Report.'));
    for (const runId of runs) await waitFor(async () => (await fixture.runStatus(runId)) === 'COMPLETED');

    expect(fixture.launches).toHaveLength(3);
    const [systemLaunch, planLaunch, keyLaunch] = fixture.launches;
    // The system connection is the person's own setup.
    expect(systemLaunch!.env).toMatchObject(HOST_CREDENTIALS);
    expect(systemLaunch!.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    for (const [launch, folder] of [[planLaunch!, fixture.homes.plan], [keyLaunch!, fixture.homes.key]] as const) {
      expect(launch.env.CLAUDE_CONFIG_DIR).toBe(folder);
      expect(launch.env.HOME).toBe(fixture.home);
      for (const name of Object.keys(HOST_CREDENTIALS).filter((each) => each !== 'CLAUDE_CONFIG_DIR')) {
        expect(launch.env).not.toHaveProperty(name);
      }
    }
    expect(planLaunch!.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(keyLaunch!.env.ANTHROPIC_API_KEY).toBe(KEY);
    expect(Object.values(keyLaunch!.env).filter((value) => value === KEY)).toHaveLength(1);
    expect(keyLaunch!.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe('1');

    const entries = await fixture.log();
    // Each session's turn ran in its connection's process.
    expect(commandNames(entries, systemLaunch!.child.pid)).toEqual(expect.arrayContaining(['ANTHROPIC_AUTH_TOKEN']));
    expect(commandNames(entries, planLaunch!.child.pid)).toEqual(expect.arrayContaining(['CLAUDE_CONFIG_DIR']));
    // The key connection turns Claude Code's subprocess scrub on: its agent's commands lack the key.
    expect(commandNames(entries, keyLaunch!.child.pid)).not.toContain('ANTHROPIC_API_KEY');
    expect(commandNames(entries, keyLaunch!.child.pid)).toContain('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB');
    // A connection's sessions are pinned where a repository cannot move them; the system's are not.
    expect(settingsMeta(entries, systemLaunch!.child.pid)).toBeUndefined();
    expect(settingsMeta(entries, planLaunch!.child.pid)).toMatchObject({
      forceLoginMethod: 'claudeai',
      apiKeyHelper: '',
      env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com', CLAUDE_CODE_USE_BEDROCK: '0' }
    });
    expect(settingsMeta(entries, keyLaunch!.child.pid)).toMatchObject({ forceLoginMethod: 'console' });
    // Neither the database, the protocol journals nor the artifacts hold the key.
    expect(await fixture.storedText()).not.toContain(KEY);
  }, 40_000);

  // Neither the first connection's session nor the person's own login takes such a turn.
  it('refuses a turn on another connection than its session\'s, and a connection it cannot find, without falling back', async () => {
    const fixture = await connectionsFixture();
    const plan = await fixture.createTask('plan', 'conn-plan');
    await expect(fixture.startTurn(plan, '[agent-test:env] Report.', { ...plan.settings, connectionId: 'conn-key' }))
      .rejects.toThrow(/another connection/u);
    const missing = await fixture.createTask('missing', 'conn-missing');
    await expect(fixture.startTurn(missing, '[agent-test:env] Report.')).rejects.toThrow(/no connection conn-missing/u);
    expect(fixture.launches).toHaveLength(0);
  }, 40_000);

  // A refused connection must not stay "connected", or the next turn meets the same refusal.
  it('marks a task turn Claude refused for its sign-in or key, and no usage limit', async () => {
    const fixture = await connectionsFixture();
    const cases = [
      { name: 'plan-refused', connectionId: 'conn-plan', prompt: '[agent-test:auth-refused] Work.', refusal: 'SIGN_IN' },
      { name: 'key-refused', connectionId: 'conn-key', prompt: '[agent-test:auth-refused] Work.', refusal: 'KEY' },
      { name: 'plan-limit', connectionId: 'conn-plan', prompt: '[agent-test:usage-limit] Work.', refusal: undefined },
      { name: 'system-refused', connectionId: undefined, prompt: '[agent-test:auth-refused] Work.', refusal: 'SIGN_IN' }
    ];
    for (const each of cases) {
      const target = await fixture.createTask(each.name, each.connectionId);
      const runId = await fixture.startTurn(target, each.prompt);
      await waitFor(async () => (await fixture.runStatus(runId)) === 'FAILED');
      const { event, terminal } = await waitFor(async () => {
        const found = await fixture.failure(target.task.id, runId);
        return found.event && found.terminal ? found : undefined;
      });
      expect([each.name, event!.connectionRefusal]).toEqual([each.name, each.refusal]);
      expect([each.name, terminal!.connectionRefusal]).toEqual([each.name, each.refusal]);
    }
  }, 40_000);

  // An updated agent can refuse the sign-in an older one made as soon as a session opens.
  it('refuses a turn whose session does not open for its sign-in or key, and runs it once its process starts signed in', async () => {
    const own = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-own-'));
    cleanups.push(() => fs.rm(own, { recursive: true, force: true }));
    const fixture = await connectionsFixture({ host: { CLAUDE_CONFIG_DIR: own } });
    const connections = fixture.adapter.connections!;
    const system = { connectionId: `system:${RUNTIME_ID}`, kind: 'system' } as const;
    const signIn: Record<string, () => Promise<unknown>> = {
      'conn-plan': () => connections.refreshConnection!('conn-plan'),
      'conn-key': () => connections.refreshConnection!('conn-key'),
      // The person signs in by themselves; Task Monki sees it as it reads the account.
      system: async () => {
        await fs.writeFile(path.join(own, '.deterministic-credentials.json'), JSON.stringify({ email: 'own@example.com', subscriptionType: 'pro' }));
        await connections.readAccount(system);
      }
    };
    for (const { name, home, refusal } of [
      { name: 'conn-plan', home: fixture.homes.plan, refusal: 'SIGN_IN' },
      { name: 'conn-key', home: fixture.homes.key, refusal: 'KEY' },
      { name: 'system', home: own, refusal: 'SIGN_IN' }
    ]) {
      const target = await fixture.createTask(name, name === 'system' ? undefined : name);
      const signedOut = path.join(home, 'agent-test-signed-out');
      await fs.mkdir(home, { recursive: true });
      await fs.writeFile(signedOut, '');
      await expect(fixture.startTurn(target, '[agent-test:env] Report.'), name)
        .rejects.toMatchObject({ name: 'AgentConnectionRefusedError', reason: refusal });
      await fs.rm(signedOut);
      await signIn[name]!();
      const runId = await fixture.startTurn(target, '[agent-test:env] Report.');
      await waitFor(async () => (await fixture.runStatus(runId)) === 'COMPLETED');
    }
    // A session that opened before is refused the same way when it is loaded again.
    const resumed = await fixture.createTask('resumed', 'conn-plan');
    const first = await fixture.startTurn(resumed, '[agent-test:env] Report.');
    await waitFor(async () => (await fixture.runStatus(first)) === 'COMPLETED');
    await fs.writeFile(path.join(fixture.homes.plan, 'agent-test-signed-out'), '');
    await connections.refreshConnection!('conn-plan');
    await expect(fixture.startTurn(resumed, '[agent-test:env] Report again.'))
      .rejects.toMatchObject({ name: 'AgentConnectionRefusedError', reason: 'SIGN_IN' });
  }, 60_000);

  it('marks a connection\'s runtime turn Claude refused, and not a usage limit', async () => {
    const fixture = await connectionsFixture();
    const plan = await fixture.createTask('plan', 'conn-plan');
    const key = await fixture.createTask('key', 'conn-key');
    const refused = await fixture.startReview(plan, '[agent-test:auth-refused] Why?');
    const keyRefused = await fixture.startReview(key, '[agent-test:auth-refused] Why?');
    const limited = await fixture.startReview(plan, '[agent-test:usage-limit] Why?');
    const terminal = (runId: string) => waitFor(() => fixture.runtimeTerminals.find((event) => event.runId === runId));
    expect(await terminal(refused)).toMatchObject({ status: 'failed', connectionRefusal: 'SIGN_IN' });
    expect(await terminal(keyRefused)).toMatchObject({ status: 'failed', connectionRefusal: 'KEY' });
    // The agent's words and nothing before them, as in a chat.
    expect(await terminal(limited)).toMatchObject({ status: 'failed', error: expect.not.stringContaining('ACP') });
    expect(await terminal(limited)).not.toHaveProperty('connectionRefusal');
  }, 40_000);

  // An idle process lives for minutes and a busy one until its turns end: left running, it would
  // bill the replaced key.
  it('restarts a key connection\'s process with its replaced key, and runs no new turn on the old one meanwhile', async () => {
    const fixture = await connectionsFixture();
    const held = await fixture.createTask('held', 'conn-key');
    const refused = await fixture.createTask('refused', 'conn-key');
    const next = await fixture.createTask('next', 'conn-key');
    const heldRun = await fixture.startTurn(held, '[agent-test:cancel] Wait.');
    await waitFor(async () => (await fixture.runStatus(heldRun)) === 'RUNNING');
    const replaced = `${DETERMINISTIC_TEST_ANTHROPIC_KEY_PREFIX}${randomUUID()}`;
    fixture.keys.current = replaced;
    await fixture.adapter.connections!.refreshConnection!('conn-key');

    // The old process finishes its turn, and takes none more.
    await expect(fixture.startTurn(refused, '[agent-test:env] Report.')).rejects.toBeInstanceOf(TurnCapacityError);
    expect(exited(fixture.launches[0]!)).toBe(false);
    await fixture.interrupt(held, heldRun);
    await waitFor(async () => (await fixture.runStatus(heldRun)) === 'INTERRUPTED');
    await waitFor(() => exited(fixture.launches[0]!));

    const nextRun = await fixture.startTurn(next, '[agent-test:env] Report.');
    await waitFor(async () => (await fixture.runStatus(nextRun)) === 'COMPLETED');
    expect(fixture.launches.map((launch) => launch.env.ANTHROPIC_API_KEY)).toEqual([KEY, replaced]);

    // An idle process restarts at once.
    const third = `${DETERMINISTIC_TEST_ANTHROPIC_KEY_PREFIX}${randomUUID()}`;
    fixture.keys.current = third;
    await fixture.adapter.connections!.refreshConnection!('conn-key');
    expect(exited(fixture.launches[1]!)).toBe(true);
    const lastRun = await fixture.startTurn(next, '[agent-test:env] Report again.');
    await waitFor(async () => (await fixture.runStatus(lastRun)) === 'COMPLETED');
    expect(fixture.launches.map((launch) => launch.env.ANTHROPIC_API_KEY)).toEqual([KEY, replaced, third]);
  }, 40_000);

  // The person's own login is no connection Task Monki runs, and its account is not read as one.
  it('reads the system connection\'s account from the person\'s own Claude folder', async () => {
    const person = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-person-'));
    cleanups.push(() => fs.rm(person, { recursive: true, force: true }));
    const fixture = await connectionsFixture({ host: { CLAUDE_CONFIG_DIR: person } });
    const system = { connectionId: 'system:claude-agent-acp', kind: 'system' as const };
    expect(await fixture.adapter.connections!.readAccount(system)).toEqual({ signedIn: false });
    await fs.writeFile(path.join(person, '.deterministic-credentials.json'), JSON.stringify({ email: 'me@example.test', subscriptionType: 'pro' }));
    expect(await fixture.adapter.connections!.readAccount(system)).toEqual({
      signedIn: true,
      account: { label: 'me@example.test', plan: 'Pro' },
      accountHash: accountHashOf('me@example.test')
    });
    // Read without a connection's folder or pins, and with no process left behind.
    expect(fixture.launches).toHaveLength(0);
  }, 40_000);

  // The picker's models of a connection never come from the person's own login.
  it('lists a connection\'s models from its own process, once, and stops that process on request', async () => {
    const fixture = await connectionsFixture();
    const connections = fixture.adapter.connections!;
    const models = await connections.listModels(fixture.launchesByConnection['conn-plan']!);
    expect(models.map((model) => model.model)).toEqual(expect.arrayContaining(['deterministic', 'deterministic-quick']));
    expect(fixture.launches).toHaveLength(1);
    expect(fixture.launches[0]!.env.CLAUDE_CONFIG_DIR).toBe(fixture.homes.plan);
    expect(await connections.listModels(fixture.launchesByConnection['conn-plan']!)).toEqual(models);
    expect(fixture.launches).toHaveLength(1);

    await connections.stopConnection('conn-plan');
    await waitFor(() => exited(fixture.launches[0]!));
  }, 40_000);

  // A lane is gone when its launch failed or its idle process stopped. The runtime's own process
  // never held that session. Stopping it would drop the models it read, and a turn on the system
  // connection would be refused for a reasoning level its model offers.
  it('keeps the runtime\'s own process and its models when a session of a lane that is gone is released', async () => {
    const fixture = await connectionsFixture();
    await fixture.adapter.discoverModels();
    const models = await fixture.adapter.listModels();
    expect(models.find((model) => model.model === 'deterministic')?.supportedReasoningEfforts).toEqual(['low', 'medium', 'high']);
    const missing = await fixture.createTask('missing', 'conn-missing');

    await fixture.adapter.releaseSession!({ localSessionId: missing.sessionId });
    expect(fixture.launches).toHaveLength(1);
    expect(exited(fixture.launches[0]!)).toBe(false);
    expect(await fixture.adapter.listModels()).toEqual(models);
  }, 40_000);
});

describe("a Claude plan connection's sign-in", () => {
  const planLaunch = (fixture: Awaited<ReturnType<typeof connectionsFixture>>) => fixture.launchesByConnection['conn-plan']!;
  const nextStep = (steps: ConnectionSignInStep[], count: number) => waitFor(() => (steps.length >= count ? steps[count - 1] : undefined));

  // A pasted code that Claude refuses leaves the sign-in open, so the person can finish it from the
  // page.
  it('says the address, takes a pasted code, says a refused one, and ends signed in as the account', async () => {
    const fixture = await connectionsFixture();
    const connections = fixture.adapter.connections!;
    expect(await connections.readAccount(planLaunch(fixture))).toEqual({ signedIn: false });
    await expect(connections.startSignIn(planLaunch(fixture), 'DEVICE_CODE')).rejects.toThrow(/no device code/u);

    const signIn = await connections.startSignIn(planLaunch(fixture), 'BROWSER');
    const steps: ConnectionSignInStep[] = [];
    signIn.onStep((step) => steps.push(step));
    expect(await nextStep(steps, 1)).toEqual({ kind: 'BROWSER', url: DETERMINISTIC_SIGN_IN_ADDRESS });
    expect(await nextStep(steps, 2)).toEqual({ kind: 'PASTE_CODE', url: DETERMINISTIC_SIGN_IN_ADDRESS });
    await signIn.submitCode!('not-a-whole-code');
    expect(await nextStep(steps, 3)).toEqual({ kind: 'PASTE_CODE', url: DETERMINISTIC_SIGN_IN_ADDRESS, rejected: true });
    await signIn.submitCode!(DETERMINISTIC_SIGN_IN_CODE);
    const account = { account: { label: DETERMINISTIC_SIGN_IN_EMAIL, plan: 'Max 5x' }, accountHash: accountHashOf(DETERMINISTIC_SIGN_IN_EMAIL) };
    expect(await signIn.done).toEqual({ ok: true, ...account });
    expect(await connections.readAccount(planLaunch(fixture))).toEqual({ signedIn: true, ...account });

    // The sign-in ran in the connection's folder, with no browser of its own: main opens the address.
    const login = (await fixture.log()).find((entry) => entry.event === 'cli' && entry.args?.[1] === 'login');
    expect(login).toMatchObject({ args: ['auth', 'login', '--claudeai'], browser: '/usr/bin/true' });
    await expect(fs.access(path.join(fixture.homes.plan, '.deterministic-credentials.json'))).resolves.toBeUndefined();

    await connections.signOut(planLaunch(fixture));
    expect(await connections.readAccount(planLaunch(fixture))).toEqual({ signedIn: false });
  }, 40_000);

  // Its process would otherwise wait for a code forever.
  it('ends its process when cancelled and when its time runs out', async () => {
    for (const ending of ['cancel', 'timeout'] as const) {
      const fixture = await connectionsFixture(ending === 'timeout' ? { signInTimeoutMs: 1_500 } : {});
      const signIn = await fixture.adapter.connections!.startSignIn(planLaunch(fixture), 'BROWSER');
      const steps: ConnectionSignInStep[] = [];
      signIn.onStep((step) => steps.push(step));
      await nextStep(steps, 2);
      const login = await waitFor(async () => (await fixture.log()).find((entry) => entry.event === 'cli' && entry.args?.[1] === 'login'));
      if (ending === 'cancel') await signIn.cancel();
      expect(await signIn.done).toMatchObject({ ok: false, code: 'SIGN_IN_FAILED' });
      await waitFor(() => {
        try {
          process.kill(login.pid, 0);
          return false;
        } catch {
          return true;
        }
      });
      await expect(signIn.submitCode!(DETERMINISTIC_SIGN_IN_CODE)).rejects.toThrow(/ended/u);
      expect(await fixture.adapter.connections!.readAccount(planLaunch(fixture))).toEqual({ signedIn: false });
    }
  }, 40_000);

  it('reads a key connection\'s account from its key alone', async () => {
    const fixture = await connectionsFixture();
    expect(await fixture.adapter.connections!.readAccount(fixture.launchesByConnection['conn-key']!)).toEqual({ signedIn: true });
    await expect(fixture.adapter.connections!.startSignIn(fixture.launchesByConnection['conn-key']!, 'BROWSER'))
      .rejects.toThrow(/Only a Claude plan/u);
  }, 40_000);
});

describe('the bundled Claude Agent ACP', () => {
  // The app's binary runs the adapter as Node only with ELECTRON_RUN_AS_NODE, which must not reach
  // the commands an agent runs or a sign-in's Claude Code.
  it('runs on the app\'s binary through the loader, and no agent command or sign-in sees ELECTRON_RUN_AS_NODE', async () => {
    const fixture = await connectionsFixture({ bundled: true });
    const system = await fixture.createTask('system');
    const runId = await fixture.startTurn(system, '[agent-test:env] Report.');
    await waitFor(async () => (await fixture.runStatus(runId)) === 'COMPLETED');

    const [launch] = fixture.launches;
    expect(launch!.argv).toEqual([path.join(__dirname, CLAUDE_AGENT_ACP_LOADER_NAME), fixture.script, fixture.downloaded.sdk]);
    expect(launch!.env.ELECTRON_RUN_AS_NODE).toBe('1');
    // Work in the background would go on after the turn's end.
    expect(launch!.env).toMatchObject({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', CLAUDE_CODE_DISABLE_CRON: '1' });
    // The person's own Claude Code is new enough, so every connection runs it.
    expect(launch!.env.CLAUDE_CODE_EXECUTABLE).toBe(path.join(path.dirname(fixture.personalRan), 'bin', 'claude'));
    const entries = await fixture.log();
    const names = commandNames(entries, launch!.child.pid);
    expect(names).toContain('CLAUDE_CODE_EXECUTABLE');
    expect(names).not.toContain('ELECTRON_RUN_AS_NODE');

    const signIn = await fixture.adapter.connections!.startSignIn(fixture.launchesByConnection['conn-plan']!, 'BROWSER');
    const login = await waitFor(async () => (await fixture.log()).find((entry) => entry.event === 'cli' && entry.args?.[1] === 'login'));
    await signIn.cancel();
    expect(login).toMatchObject({ electronRunAsNode: false, claudeCodeExecutable: launch!.env.CLAUDE_CODE_EXECUTABLE });
    await fixture.adapter.connections!.readAccount({ connectionId: 'system:claude-agent-acp', kind: 'system' });
    const status = (await fixture.log()).find((entry) => entry.event === 'cli' && entry.args?.[1] === 'status');
    expect(status).toMatchObject({ electronRunAsNode: false, claudeCodeExecutable: launch!.env.CLAUDE_CODE_EXECUTABLE });
    await expect(fs.access(fixture.personalRan)).rejects.toThrow();
  }, 40_000);

  // The person signs in by themselves: Task Monki reads whether they did, and says how for the program that runs.
  it('reads the login of an agent that signs in nowhere else, and names the command for the person\'s program or the download', async () => {
    const directory = await testDirectory('task-monki-acp-own-login-');
    const signedIn = path.join(directory, 'signed-in');
    const install = (folder: string) => writeNodeExecutable(path.join(directory, folder), 'test-acp', `
const said = process.argv.slice(2).join(' ');
if (said === '--version') console.log('test-acp 1.0.0');
else if (said === '--help') console.log('Usage: test-acp --acp');
else process.exit(said === 'login --status' && process.env.AGENT_UPDATES === 'off' && require('node:fs').existsSync(${JSON.stringify(signedIn)}) ? 0 : 1);`);
    const downloaded = await install('it\'s downloaded');
    const persistence = await openTestPersistence(path.join(directory, 'store'));
    const profile: AcpRuntimeProfile = { ...TEST_ACP_PROFILE, environment: { AGENT_UPDATES: 'off' }, ownLogin: { statusArgv: ['login', '--status'], signInArgv: ['login'] } };
    const system = { connectionId: `system:${profile.descriptor.id}`, kind: 'system' } as const;
    const adapters: AcpRuntimeAdapter[] = [];
    const open = () => {
      const adapter = new AcpRuntimeAdapter(persistence.taskRuntime, persistence.agentRuntime, new AppEventBus(), profile, {
        cwd: directory, environment: { ...process.env, PATH: `${path.join(directory, 'own')}${path.delimiter}${process.env.PATH ?? ''}` }, downloadedExecutable: () => downloaded
      });
      adapters.push(adapter);
      return adapter.connections!;
    };
    try {
      const onDownload = open();
      const quoted = process.platform === 'win32' ? `& '${downloaded.replaceAll("'", "''")}'` : `'${downloaded.replaceAll("'", `'\\''`)}'`;
      expect(await onDownload.ownInstall()).toEqual({ found: false, signInCommand: `${quoted} login` });
      expect(await onDownload.readAccount(system)).toEqual({ signedIn: false });
      await fs.writeFile(signedIn, '');
      expect(await onDownload.readAccount(system)).toEqual({ signedIn: true });

      await install('own');
      const onOwn = open();
      expect(await onOwn.ownInstall()).toEqual({ found: true, version: '1.0.0', signInCommand: 'test-acp login' });
      expect(await onOwn.readAccount(system)).toEqual({ signedIn: true });
    } finally {
      for (const adapter of adapters) await adapter.shutdown();
      await persistence.close();
    }
  });

  it('names what it misses, and runs the downloaded Claude Code while the person\'s own is too old', async () => {
    const fixture = await connectionsFixture({ bundled: true, personalVersion: '2.1.300' });
    const connections = fixture.adapter.connections!;
    const system = { connectionId: 'system:claude-agent-acp', kind: 'system' as const };
    const { sdk } = fixture.downloaded;
    delete fixture.downloaded.sdk;
    expect(await fixture.adapter.missingPrograms()).toEqual(['claude-agent-sdk', 'claude-code']);
    fixture.downloaded.sdk = sdk!;
    expect(await fixture.adapter.missingPrograms()).toEqual(['claude-code']);
    expect(await connections.ownInstall()).toEqual({ found: true, version: '2.1.300' });
    await expect(connections.readAccount(system)).rejects.toThrow('Claude is not downloaded yet.');
    expect(fixture.launches).toEqual([]);

    // The own login and a plan both run on the download, until the person updates their own.
    fixture.downloaded.claudeCode = path.join(path.dirname(fixture.personalRan), 'downloaded-claude');
    expect(await fixture.adapter.missingPrograms()).toEqual([]);
    for (const connectionId of [undefined, 'conn-plan']) {
      const run = await fixture.startTurn(await fixture.createTask(connectionId ?? 'own', connectionId), '[agent-test:env] Report.');
      await waitFor(async () => (await fixture.runStatus(run)) === 'COMPLETED');
    }
    expect(fixture.launches.map((launch) => launch.env.CLAUDE_CODE_EXECUTABLE)).toEqual([fixture.downloaded.claudeCode, fixture.downloaded.claudeCode]);
    await fixture.installPersonal(OLDEST_CLAUDE_CODE_VERSION);
    await connections.readAccount(system);
    const status = (await fixture.log()).filter((entry) => entry.event === 'cli').at(-1);
    expect(status).toMatchObject({ claudeCodeExecutable: path.join(path.dirname(fixture.personalRan), 'bin', 'claude') });
  }, 40_000);
});
