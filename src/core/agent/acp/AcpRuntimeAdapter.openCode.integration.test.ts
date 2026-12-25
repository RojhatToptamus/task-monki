import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExecutionSettings } from '../../../shared/contracts';
import { deterministicAcpSource } from '../../../dev/deterministicAcpRuntime';
import { deterministicAcpEnvironment } from '../../../testSupport/deterministicAcpHost';
import { writeNodeExecutable } from '../../../testSupport/fakeExecutable';
import { taskManagerPersistenceOptions } from '../../../testSupport/persistenceFixture';
import { prepareTestWorktree } from '../../../testSupport/prepareWorktree';
import { TaskManagerService } from '../../app/TaskManagerService';
import { AppEventBus } from '../../runner/AppEventBus';
import { ApplicationPersistence } from '../../storage/sqlite/ApplicationPersistence';
import { openCodeDatabasePath } from './AcpOpenCodeData';
import { OPENCODE_CONFIG } from './AcpOpenCodeLaunch';
import { AcpRuntimeAdapter } from './AcpRuntimeAdapter';
import { OPENCODE_ACP_PROFILE, OPENCODE_CONSENT_OPTION } from './AcpRuntimeProfiles';
import { sendTurn } from '../../../testSupport/chatTurn';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The one model that both providers serve, from the second of them. */
const SETTINGS: AgentExecutionSettings = {
  runtimeId: 'opencode',
  modelProvider: 'zenith',
  model: 'deterministic',
  reasoningEffort: 'high',
  sandbox: 'DANGER_FULL_ACCESS',
  networkAccess: true,
  approvalPolicy: 'on-request',
  approvalsReviewer: 'user'
};

interface LogEntry {
  event: string;
  mode?: string;
  model?: string;
  effort?: string;
  openCodeConfig?: string | null;
}

/**
 * The app's OpenCode over a stand-in for version 2's program, which answers its version and its help and is the
 * deterministic agent as `opencode acp`. `on`: where the program is, the person's own on their PATH or the
 * app's download.
 */
async function openCodeHost(on: 'PATH' | 'DOWNLOAD' = 'PATH') {
  const environment = await deterministicAcpEnvironment();
  const { root } = environment;
  const logPath = path.join(root, 'runtime', 'provider.log');
  const startsPath = path.join(root, 'runtime', 'starts.log');
  await fs.writeFile(environment.providerScriptPath, deterministicAcpSource(root, logPath, { openCode: true }), { mode: 0o600 });
  const executable = await writeNodeExecutable(path.join(root, 'bin'), 'opencode', `
const said = process.argv.slice(2).join(' ');
require('node:fs').appendFileSync(${JSON.stringify(startsPath)}, said + '\\n');
if (said === '--version') console.log('opencode v${OPENCODE_ACP_PROFILE.oldestVersion}');
else if (said === 'acp --help') console.log('DESCRIPTION\\n  Start an Agent Client Protocol server\\n\\nUSAGE\\n  opencode acp [flags]');
else require(${JSON.stringify(environment.providerScriptPath)});`);
  const home = path.join(root, 'runtime', 'home');
  const hostEnvironment = {
    PATH: on === 'PATH' ? `${path.dirname(executable)}${path.delimiter}${process.env.PATH ?? ''}` : process.env.PATH,
    HOME: home,
    USERPROFILE: home
  };

  /** The app on its profile: opened again, it is the app after a restart. */
  const open = async () => {
    const persistence = await ApplicationPersistence.open({ profileRoot: path.join(root, 'profile'), appVersion: 'test-1.0.0' });
    await persistence.settings.update({ defaultRuntimeId: 'opencode' });
    const events = new AppEventBus();
    const adapter = new AcpRuntimeAdapter(persistence.taskRuntime, persistence.agentRuntime, events, OPENCODE_ACP_PROFILE, {
      cwd: root,
      environment: hostEnvironment,
      requestTimeoutMs: 5_000,
      interruptCompletionTimeoutMs: 5_000,
      downloadedExecutable: () => (on === 'DOWNLOAD' ? executable : undefined),
      clientToolBridge: {
        createSessionGrant: async () => ({ id: 'grant', launch: { executablePath: process.execPath, argv: [], environment: {} } }),
        activateGrant: async () => undefined,
        revokeGrant: async () => undefined,
        releaseSessionGrant: async () => undefined
      }
    });
    const service = new TaskManagerService(persistence.tasks, environment.repository, events, {
      ...taskManagerPersistenceOptions(persistence),
      worktreeRoot: path.join(root, 'worktrees'),
      agentRuntimeAdapters: [adapter],
      codexPath: path.join(root, 'codex-not-available')
    });
    const close = async () => {
      await service.shutdown();
      await persistence.close();
    };
    cleanups.push(close);
    await service.init();
    return { service, adapter, persistence, close };
  };
  const createTask = async (service: TaskManagerService, prompt: string) => {
    const repositoryId = (await service.addRepository(environment.repository)).id;
    const task = await service.createTask({ title: 'OpenCode task', prompt, repositoryId, runtimeId: 'opencode', agentSettings: SETTINGS });
    await prepareTestWorktree(service, task.id);
    return task;
  };
  const lines = async (file: string) => (await fs.readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean);
  return {
    open,
    createTask,
    database: openCodeDatabasePath(hostEnvironment, root),
    /** What the program was started with, in order. */
    starts: () => lines(startsPath),
    log: async () => (await lines(logPath)).map((line) => JSON.parse(line) as LogEntry)
  };
}

const openCodeOf = async (service: TaskManagerService) => {
  const { preflight, models } = (await service.getAgentRuntimeCatalog()).runtimes[0]!;
  const connection = (await service.listConnections({ check: true })).find((candidate) => candidate.id === 'system:opencode');
  return { readiness: preflight.readiness, models, connection };
};
const runOf = async (service: TaskManagerService, taskId: string, runId: string) =>
  (await service.getTaskDetail(taskId)).runs.find((candidate) => candidate.id === runId);
const settled = (service: TaskManagerService, taskId: string, runId: string, status: string) =>
  vi.waitFor(async () => expect((await runOf(service, taskId, runId))?.status).toBe(status), { timeout: 30_000, interval: 50 });

const pendingInteraction = (service: TaskManagerService, taskId: string, runId: string) => vi.waitFor(async () => {
  const asked = (await service.getTaskDetail(taskId)).interactionRequests.find((candidate) => candidate.runId === runId && candidate.status === 'PENDING');
  expect(asked).toBeDefined();
  return asked!;
}, { timeout: 30_000, interval: 50 });

describe('OpenCode 2 through its ACP server', () => {
  // Version 2 converts version 1's data as its server starts, and nothing converts it back.
  it.each(['PATH', 'DOWNLOAD'] as const)('starts nothing over OpenCode 1\'s data before the person agreed, once (its program from %s)', async (on) => {
    const host = await openCodeHost(on);
    await fs.mkdir(path.dirname(host.database), { recursive: true });
    const version1 = new DatabaseSync(host.database);
    version1.exec('CREATE TABLE session (id TEXT PRIMARY KEY)');
    version1.close();
    const before = await fs.readFile(host.database);
    const { service, close } = await host.open();

    expect(await openCodeOf(service)).toMatchObject({
      readiness: { status: 'CONSENT_REQUIRED', canStart: false, detail: 'OpenCode waits for your consent in Settings › Agents.' },
      connection: { own: { found: true, usable: false } }
    });
    const task = await host.createTask(service, '[agent-test:complete] Write the file.');
    await expect(service.discoverAgentRuntimeModels('opencode')).rejects.toThrow('OpenCode waits for your consent in Settings › Agents.');
    await expect(sendTurn(service, { taskId: task.id })).rejects.toThrow('OpenCode waits for your consent in Settings › Agents.');
    // Its version and help alone ran, and neither they nor the check touched the data.
    expect(new Set(await host.starts())).toEqual(new Set(['--version', 'acp --help']));
    expect(await fs.readFile(host.database)).toEqual(before);
    expect(await fs.readdir(path.dirname(host.database))).toEqual([path.basename(host.database)]);

    await service.updateAppSettings({ runtimeOptions: { opencode: { [OPENCODE_CONSENT_OPTION]: 'on' } } });
    expect(await openCodeOf(service)).toMatchObject({ readiness: { canStart: true }, connection: { state: 'connected', own: { usable: true } } });
    const run = await sendTurn(service, { taskId: task.id });
    await settled(service, task.id, run.id, 'COMPLETED');
    expect(await host.starts()).toContain('acp');
    await close();

    // Asked once: the app does not ask again as it starts.
    const { service: reopened } = await host.open();
    expect((await openCodeOf(reopened)).readiness.canStart).toBe(true);
  }, 90_000);

  it('lists one model of two providers as two, runs the chosen one, asks as OpenCode asks, and resumes after a restart', async () => {
    const host = await openCodeHost();
    const { service, close } = await host.open();
    // No data of OpenCode 1 here: nothing to ask.
    expect((await openCodeOf(service)).readiness).toMatchObject({ status: 'DISCOVERED', canStart: true });
    // Before OpenCode listed its models, its own default names no provider.
    expect((await openCodeOf(service)).models).toEqual([expect.objectContaining({ id: 'opencode:default', model: 'default', isDefault: true })]);

    await service.discoverAgentRuntimeModels('opencode');
    expect((await openCodeOf(service)).models).toEqual([
      expect.objectContaining({ id: 'opencode:acme/deterministic', modelProvider: 'acme', model: 'deterministic', displayName: 'Acme / Deterministic', supportedReasoningEfforts: [], isDefault: true }),
      expect.objectContaining({ id: 'opencode:zenith/deterministic', modelProvider: 'zenith', model: 'deterministic', displayName: 'Zenith / Deterministic', supportedReasoningEfforts: ['low', 'medium', 'high'], isDefault: false }),
      // OpenCode read its list again meanwhile: the model that it no longer has is gone, and its new one is here.
      expect.objectContaining({ id: 'opencode:acme/new', displayName: 'Acme / New', isDefault: false })
    ]);

    const task = await host.createTask(service, '[agent-test:complete] Write the file.');
    const run = await sendTurn(service, { taskId: task.id });
    await settled(service, task.id, run.id, 'COMPLETED');
    expect((await runOf(service, task.id, run.id))?.requestedSettings).toMatchObject({ modelProvider: 'zenith', model: 'deterministic' });
    await close();

    const { service: reopened } = await host.open();
    const { id: runId } = await sendTurn(reopened, { taskId: task.id, text: '[agent-test:question] Which rounding?' });
    const question = await pendingInteraction(reopened, task.id, runId);
    expect(question).toMatchObject({ type: 'USER_INPUT', request: { questions: [{ id: 'q0', header: 'Rounding', isOther: true, options: [{ label: 'Half up' }, { label: 'Down' }] }] } });
    await reopened.respondToInteraction({
      taskId: task.id, runId: runId, interactionRequestId: question.id,
      decision: { interactionType: 'USER_INPUT', action: 'ANSWER', answers: { q0: ['Down'] } }
    });
    await settled(reopened, task.id, runId, 'COMPLETED');
    const { agentSessions } = await reopened.getTaskDetail(task.id);
    expect(agentSessions).toHaveLength(1);
    expect(agentSessions[0]?.observedSettings).toMatchObject({ modelProvider: 'zenith', model: 'deterministic', reasoningEffort: 'high', runtimeOptions: { opencode: { modeId: 'build' } } });

    // A review reads in the agent that can only read, with the task's model.
    const review = await reopened.startReview({ taskId: task.id });
    await settled(reopened, task.id, review.id, 'COMPLETED');

    const log = await host.log();
    const turn = { event: 'turn', mode: 'build', model: 'zenith/deterministic', effort: 'high' };
    expect(log.filter((entry) => entry.event === 'turn')).toEqual([
      expect.objectContaining(turn), expect.objectContaining(turn), expect.objectContaining({ ...turn, mode: 'task-monki-read-only' })
    ]);
    // Each process got the rules that make OpenCode ask.
    expect(log.filter((entry) => entry.event === 'started').map((entry) => JSON.parse(entry.openCodeConfig ?? 'null') as unknown)).toEqual([OPENCODE_CONFIG, OPENCODE_CONFIG]);
  }, 90_000);

  it('stops a turn that waits for the person, and offers no choice that OpenCode would remember', async () => {
    const host = await openCodeHost();
    const { service } = await host.open();
    const task = await host.createTask(service, '[agent-test:approval] Write the file once allowed.');
    const run = await sendTurn(service, { taskId: task.id });
    const approval = await pendingInteraction(service, task.id, run.id);
    expect(approval.request).toMatchObject({ providerOptions: [{ id: 'allow', action: 'ACCEPT' }, { id: 'reject', action: 'DECLINE' }] });
    await service.cancelRun({ runId: run.id });
    await settled(service, task.id, run.id, 'INTERRUPTED');
  }, 90_000);

  // Preview's person can answer, so its read-only turns run in the mode that may ask.
  it('runs the Preview conversation in the mode that can ask', async () => {
    const host = await openCodeHost();
    const { service, adapter, persistence } = await host.open();
    const task = await host.createTask(service, 'Draft a preview.');
    const { iterations, worktrees } = await service.getTaskDetail(task.id);
    const settings: AgentExecutionSettings = { ...SETTINGS, approvalPolicy: 'NEVER', runtimeOptions: { opencode: { modeId: 'task-monki-read-only' } } };
    const ids = { taskId: task.id, iterationId: iterations[0]!.id, worktreeId: worktrees[0]!.id };
    const worktreePath = worktrees[0]!.worktreePath;
    const session = await persistence.taskRuntime.createTaskSession({
      ...ids, id: randomUUID(), worktreePath, runtimeId: 'opencode', role: 'PREVIEW', requestedSettings: settings, operationId: 'preview-session',
      executionContext: {
        attestation: { status: 'ATTESTED' }, primaryCwd: worktreePath, repositoryAccess: 'READ_ONLY',
        readRoots: [{ canonicalPath: worktreePath, kind: 'WORKTREE', entityId: ids.worktreeId }], managedAttachments: [],
        permissionProfileHash: 'a'.repeat(64), modelSettings: settings,
        externalTools: { network: true, webSearch: 'disabled', mcpServers: true, apps: false, dynamicTools: false }, clientOperationId: 'preview-session'
      }
    });
    const prompt = '[agent-test:question] Which backend?';
    const run = await persistence.taskRuntime.createTaskRun({
      ...ids, id: randomUUID(), sessionId: session.id, mode: 'PREVIEW', prompt, generationKey: 'preview-run', requestedSettings: settings,
      clientToolGrants: ['inspect_preview', 'propose_preview_configuration'], operationId: 'preview-run'
    });
    await adapter.startTurn({ localRunId: run.id, session: { localSessionId: session.id }, mode: 'PREVIEW', prompt, settings, attachments: [] });
    expect(await pendingInteraction(service, task.id, run.id)).toMatchObject({ type: 'USER_INPUT' });
    expect((await host.log()).filter((entry) => entry.event === 'turn')).toEqual([expect.objectContaining({ mode: 'plan' })]);
  }, 90_000);
});
