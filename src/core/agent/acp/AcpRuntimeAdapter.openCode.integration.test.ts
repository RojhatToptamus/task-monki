import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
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
import { OPENCODE_CONFIG } from './AcpOpenCodeLaunch';
import { AcpRuntimeAdapter } from './AcpRuntimeAdapter';
import { AcpStdioSupervisor } from './AcpStdioSupervisor';
import programs from '../../programs/programs.json';
import { OPENCODE_ACP_PROFILE } from './AcpRuntimeProfiles';
import { sendTurn } from '../../../testSupport/chatTurn';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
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
  method?: string;
  mode?: string;
  model?: string;
  effort?: string;
  openCodeConfig?: string | null;
  readsProject?: boolean;
  pid?: number;
}

/**
 * The app's OpenCode over a stand-in for its program, which answers its version and its help and is the
 * deterministic agent as `opencode acp`. `on`: where the program is, the person's own on their PATH, or the
 * app's download beside an own one that updated itself to another protocol. `held`: each process reads nothing
 * before the test lets it go or ends it.
 */
async function openCodeHost(on: 'PATH' | 'DOWNLOAD' = 'PATH', { held = false } = {}) {
  let downloaded = false;
  const environment = await deterministicAcpEnvironment();
  const { root } = environment;
  const logPath = path.join(root, 'runtime', 'provider.log');
  await fs.writeFile(environment.providerScriptPath, deterministicAcpSource(root, logPath, { openCode: true }), { mode: 0o600 });
  const program = (folder: string, version: string, acp: string) => writeNodeExecutable(path.join(root, folder), 'opencode', `
const said = process.argv.slice(2).join(' ');
if (said === '--version') console.log('opencode v${version}');
else if (said === 'acp --help') console.log('DESCRIPTION\\n  Start an Agent Client Protocol server\\n\\nUSAGE\\n  opencode acp [flags]');
else { ${acp} }`);
  const executable = await program('bin', programs.opencode.version, `
  const fs = require('node:fs');
  fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ event: 'launched', pid: process.pid }) + '\\n');
  const word = ${JSON.stringify(path.join(root, 'runtime', 'word-'))} + process.pid;
  const go = () => {
    if (${held} && !fs.existsSync(word)) return setTimeout(go, 5);
    if (${held} && fs.readFileSync(word, 'utf8') === 'end') process.exit(1);
    require(${JSON.stringify(environment.providerScriptPath)});
  };
  go();`);
  const own = on === 'PATH' ? executable : await program('own', '99.0.0', `
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line);
    if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 99, agentCapabilities: {}, authMethods: [] } }));
  });`);
  const home = path.join(root, 'runtime', 'home');
  const hostEnvironment = {
    PATH: `${path.dirname(own)}${path.delimiter}${process.env.PATH ?? ''}`,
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
      downloadedExecutable: () => (downloaded ? executable : undefined),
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
    /** Lets a held process read, or ends it. */
    say: async (pid: number, word: 'go' | 'end') => {
      const file = path.join(root, 'runtime', `word-${pid}`);
      await fs.writeFile(`${file}.new`, word);
      await fs.rename(`${file}.new`, file);
    },
    download: () => { downloaded = true; },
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

describe('OpenCode through its ACP server', () => {
  it('runs the download in place of an own program that updated itself to another protocol, and says so until it is there', async () => {
    const host = await openCodeHost('DOWNLOAD');
    const { service } = await host.open();
    // Newer than the app knows: it runs until it shows that it does not work.
    expect((await openCodeOf(service)).readiness.canStart).toBe(true);
    const task = await host.createTask(service, '[agent-test:complete] Write the file.');
    const words = 'Your OpenCode 99.0.0 does not work with Task Monki. Download OpenCode in Settings › Agents.';
    const refused = await sendTurn(service, { taskId: task.id }).then((run) => settled(service, task.id, run.id, 'FAILED').then(() => runOf(service, task.id, run.id)), (error: Error) => ({ error: error.message }));
    expect(JSON.stringify(refused)).toContain(words);
    expect((await openCodeOf(service)).readiness).toMatchObject({ canStart: false, detail: words, nextAction: { kind: 'DOWNLOAD' } });

    host.download();
    const run = await sendTurn(service, { taskId: task.id });
    await settled(service, task.id, run.id, 'COMPLETED');
  }, 90_000);

  it('lists one model of two providers as two, runs the chosen one, asks as OpenCode asks, and resumes after a restart', async () => {
    const host = await openCodeHost();
    const { service, close } = await host.open();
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
    const started = log.filter((entry) => entry.event === 'started');
    expect(started.map((entry) => JSON.parse(entry.openCodeConfig ?? 'null') as unknown)).toEqual([OPENCODE_CONFIG, OPENCODE_CONFIG, OPENCODE_CONFIG]);
    // The review ran where nothing of the repository's own configuration is loaded, as its plugins are code.
    const readsProject = (pid: number | undefined) => started.find((entry) => entry.pid === pid)?.readsProject;
    expect(log.filter((entry) => entry.event === 'turn').map((entry) => readsProject(entry.pid))).toEqual([true, true, false]);
  }, 90_000);

  // In a new home, OpenCode sets itself up at its first start. Where two do so at once, one ends and never answers.
  it.each(['answered', 'failed', 'was stopped'] as const)('starts the process of its other lane only once the first start %s', async (end) => {
    const host = await openCodeHost('PATH', { held: true });
    const { adapter } = await host.open();
    type Lane = { ensureClient(): Promise<unknown>; startInTurn(): Promise<unknown>; supervisor?: { shutdown(): Promise<void> } };
    const work = adapter as unknown as Lane;
    const reading = (adapter as unknown as { readOnlyLane: Lane }).readOnlyLane;
    const launched = async (count: number) => vi.waitFor(async () => {
      const pids = (await host.log()).filter((entry) => entry.event === 'launched').map((entry) => entry.pid!);
      expect(pids).toHaveLength(count);
      return pids;
    }, { timeout: 20_000, interval: 10 });
    const asked = vi.spyOn(reading, 'startInTurn');
    const starts = vi.spyOn(AcpStdioSupervisor.prototype, 'start');

    const first = work.ensureClient().then(() => 'answered', () => 'did not');
    const [one] = await launched(1);
    const second = reading.ensureClient();
    // The other lane asked for its start, and only the test decides when the first one ends.
    await vi.waitFor(() => expect(asked).toHaveBeenCalled(), { timeout: 20_000, interval: 10 });
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(starts.mock.contexts).toEqual([work.supervisor]);
    if (end === 'answered') await host.say(one!, 'go');
    else if (end === 'failed') await host.say(one!, 'end');
    else await work.supervisor!.shutdown();
    expect(await first).toBe(end === 'answered' ? 'answered' : 'did not');
    const [, two] = await launched(2);
    await host.say(two!, 'go');
    await second;

    const said = (await host.log()).flatMap(({ event, method, pid }) =>
      event === 'launched' ? [`${pid === one ? 'first' : 'second'} launched`] : method === 'initialize' ? [`${pid === one ? 'first' : 'second'} asked`] : []);
    expect(said).toEqual(['first launched', ...end === 'answered' ? ['first asked'] : [], 'second launched', 'second asked']);
  }, 60_000);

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
    const log = await host.log();
    const turn = log.find((entry) => entry.event === 'turn');
    expect(turn).toMatchObject({ mode: 'plan' });
    expect(log.find((entry) => entry.event === 'started' && entry.pid === turn!.pid)).toMatchObject({ readsProject: false });
  }, 90_000);
});
