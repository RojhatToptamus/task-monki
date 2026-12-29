import { codexExecutionSettings } from '../core/agent/codex/CodexToolConfig';
import fs from 'node:fs/promises';
import { testServiceExecutables } from './serviceExecutables';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type {
  AgentExecutionSettings,
  AgentModel,
  AgentPreflight,
  AgentReviewTarget,
  AgentRunMode,
  AgentRuntimeCapabilities,
  AgentRuntimeDescriptor,
  AgentSessionRecord,
  AgentSessionSnapshot,
  AppUpdateEvent,
  DomainEvent,
  RunRecord,
  Task,
  TaskIteration,
  TaskSnapshot,
  WorktreeRecord
} from '../shared/contracts';
import {
  AgentMutationAmbiguousError,
  AgentRuntimeDeliveryError
} from '../core/agent/AgentRuntimeAdapter';
import { createRuntimeReadiness } from '../core/agent/AgentRuntimeReadiness';
import { AgentConnectionRefusedError } from '../core/agent/AgentConnectionRefusal';
import type {
  AgentRuntimeAdapter,
  AgentReconciliationResult,
  AgentSessionRef,
  AgentTurn,
  CreateAgentSession,
  InterruptAgentTurn,
  StartAgentTurn,
  SteerAgentTurn,
  ResolveAgentExecution,
  ResolvedAgentExecution
} from '../core/agent/AgentRuntimeAdapter';
import {
  CODEX_RUNTIME_DESCRIPTOR,
  codexCapabilities
} from '../core/agent/codex/codexCapabilities';
import { git } from '../core/git/gitCli';
import { AppEventBus } from '../core/runner/AppEventBus';
import { createDomainEvent } from '../core/storage/domainEvent';
import type { TaskAgentRuntimeAccess } from '../core/agent/AgentRuntimeStore';
import { SqliteAgentRuntimeStore } from '../core/storage/SqliteAgentRuntimeStore';
import { SqliteTaskStore } from '../core/storage/SqliteTaskStore';
import { ApplicationPersistence } from '../core/storage/sqlite/ApplicationPersistence';
import { TaskManagerService } from '../core/app/TaskManagerService';
import {
  assertModelSupportsAttachments,
  completeAttachmentSubmissions
} from '../core/agent/AgentAttachmentDelivery';
import type { PreviewRecipeGenerationService } from '../core/preview/generation/PreviewRecipeGenerationService';
import type { AgentRuntimeTurnEvent } from '../core/agent/AgentRuntimeCoordinator';
import type { AgentExecutionContext } from '../shared/agentRuntime';
import { acpCapabilities, ANTIGRAVITY_ACP_PROFILE } from '../core/agent/acp/AcpRuntimeProfiles';
import { openTestPersistence } from './persistenceFixture';
import { desktopAccess, lendingService, type DesktopGitHostMain } from './desktopGitHub';

export interface ScenarioOptions {
  name?: string;
  /** A second agent here, which only works on tasks: it can answer in no chat that reads. */
  tasksOnlyAgent?: true;
  previewEnabled?: boolean;
  previewRecipeGenerator?: PreviewRecipeGenerationService;
  designMode?: boolean;
  allowCandidateDesignModels?: boolean;
  /** `false` applies the browser development server's agent boundary. */
  allowAgentNetworkAccess?: boolean;
  /** The host's own log. */
  log?: (message: string) => void;
  /** The PATH of the person's terminal. */
  loginPath?: () => Promise<string>;
  /** Told when the computer has to stay awake, and when it can sleep. */
  keepAwake?: (on: boolean) => void;
  /** This computer's connections: managed connections' homes below the scenario's root. */
  connections?: { keys?: import('../core/connections/ConnectionService').ConnectionKeyAccess; openSignInPage?: (url: string) => Promise<void> };
  /** This computer's Git host links in Electron main (`serveDesktopGitHub`, `serveDesktopGitLab`): the service borrows from them as the desktop host does. */
  gitHosts?: DesktopGitHostMain;
  /** The person's bots live here too. They are started by the test, once the main one is as it wants it. */
  bots?: true;
}

interface CreateScenarioTaskInput {
  title?: string;
  prompt?: string;
  agentSettings?: Task['agentSettings'];
}

export interface TaskMonkiScenario {
  rootDir: string;
  repositoryPath: string;
  repositoryId: string;
  worktreeRoot: string;
  previewRoot: string;
  persistence: ApplicationPersistence;
  store: SqliteTaskStore;
  runtimeStore: SqliteAgentRuntimeStore;
  taskRuntime: TaskAgentRuntimeAccess;
  events: AppEventBus;
  agent: ScriptedAgentRuntimeAdapter;
  service: TaskManagerService;
  /** Creates a task-owned session directly in both stores, as the orchestrator would. */
  createSession: ScriptedAgentRuntimeFixture['createSession'];
  dispose(): Promise<void>;
  createTask(input?: CreateScenarioTaskInput): Promise<Task>;
  commitFile(relativePath: string, content: string, message?: string): Promise<string>;
  /** Leaves a change in the task's worktree, as an agent's edit does; a turn without one has nothing to review. */
  editWorktree(taskId: string, relativePath?: string): Promise<void>;
  completeRun(runId: string, finalMessage?: string): Promise<RunRecord>;
  transitionRun(
    runId: string,
    update: Partial<RunRecord> & { status: RunRecord['status'] },
    operationId?: string
  ): Promise<RunRecord>;
  waitForEvent(
    predicate: (event: AppUpdateEvent) => boolean,
    timeoutMs?: number
  ): Promise<AppUpdateEvent>;
  waitForSnapshot(
    predicate: (snapshot: TaskSnapshot) => boolean,
    timeoutMs?: number
  ): Promise<TaskSnapshot>;
}

export interface ScriptedAgentRuntimeFixture {
  adapter: ScriptedAgentRuntimeAdapter;
  runtimeStore: SqliteAgentRuntimeStore;
  taskRuntime: TaskAgentRuntimeAccess;
  serviceOptions: ReturnType<typeof testServiceExecutables> & {
    agentRuntimeAdapters: readonly AgentRuntimeAdapter[];
    agentRuntimeStore: SqliteAgentRuntimeStore;
    taskRuntimeAccess: TaskAgentRuntimeAccess;
    appSettingsStore: ApplicationPersistence['settings'];
    connectionStore: ApplicationPersistence['connections'];
  };
  createSession(input: {
    task: Task;
    iteration: TaskIteration;
    worktree: WorktreeRecord;
    runtimeId?: string;
    role?: AgentSessionRecord['role'];
    settings?: AgentExecutionSettings;
  }): Promise<AgentSessionRecord>;
  createRun(input: {
    task: Task;
    session: AgentSessionRecord;
    mode: AgentRunMode;
    prompt: string;
    generationKey?: string;
    settings?: AgentExecutionSettings;
    beforeGitSnapshotId?: string;
    reviewTarget?: AgentReviewTarget;
  }): Promise<RunRecord>;
  transitionRun(
    runId: string,
    update: Partial<RunRecord> & { status: RunRecord['status'] },
    operationId?: string
  ): Promise<RunRecord>;
}

export interface ScriptedTaskManagerPersistence
  extends ScriptedAgentRuntimeFixture {
  persistence: ApplicationPersistence;
  store: SqliteTaskStore;
}

/** Opens one profile with its shared Task and runtime stores. */
export async function openScriptedTaskManagerPersistence(
  profileRoot: string
): Promise<ScriptedTaskManagerPersistence> {
  const persistence = await openTestPersistence(profileRoot);
  return {
    persistence,
    store: persistence.tasks,
    ...createScriptedAgentRuntimeFixture(persistence)
  };
}

/** Uses one profile's Task and runtime stores with the scripted provider. */
export function createScriptedAgentRuntimeFixture(
  persistence: ApplicationPersistence
): ScriptedAgentRuntimeFixture {
  const store = persistence.tasks;
  const runtimeStore = persistence.agentRuntime;
  const taskRuntime = persistence.taskRuntime;
  const adapter = new ScriptedAgentRuntimeAdapter(taskRuntime, runtimeStore);
  return {
    adapter,
    runtimeStore,
    taskRuntime,
    serviceOptions: {
      agentRuntimeAdapters: [adapter],
      agentRuntimeStore: runtimeStore,
      taskRuntimeAccess: taskRuntime,
      appSettingsStore: persistence.settings,
      connectionStore: persistence.connections,
      ...testServiceExecutables()
    },
    async createSession(input) {
      const id = randomUUID();
      const runtimeId = input.runtimeId ?? input.task.runtimeId;
      const settings = {
        model: 'scenario-model',
        reasoningEffort: 'low' as const,
        ...input.task.agentSettings,
        ...input.settings,
        runtimeId
      };
      const operationId = `scenario-fixture-session:${id}`;
      const executionContext = {
        attestation: { status: 'ATTESTED' as const },
        repositoryAccess: 'WRITE' as const,
        primaryCwd: input.worktree.worktreePath,
        readRoots: [
          {
            canonicalPath: input.worktree.worktreePath,
            kind: 'WORKTREE' as const,
            entityId: input.worktree.id
          }
        ],
        managedAttachments: [],
        permissionProfileHash: createHash('sha256')
          .update(
            JSON.stringify({
              id,
              runtimeId,
              worktreePath: input.worktree.worktreePath,
              settings
            })
          )
          .digest('hex'),
        modelSettings: settings,
        externalTools: {
          network: settings.networkAccess === true,
          webSearch: 'disabled' as const,
          mcpServers: false,
          apps: false,
          dynamicTools: false
        },
        clientOperationId: operationId
      };
      const session = await taskRuntime.createTaskSession({
        id,
        taskId: input.task.id,
        iterationId: input.iteration.id,
        worktreeId: input.worktree.id,
        worktreePath: input.worktree.worktreePath,
        runtimeId,
        role: input.role,
        requestedSettings: settings,
        executionContext,
        operationId
      });
      await store.recordAgentSessionCreated(session);
      return session;
    },
    async createRun(input) {
      const run = await taskRuntime.createTaskRun({
        id: randomUUID(),
        taskId: input.task.id,
        iterationId: input.session.iterationId,
        worktreeId: input.session.worktreeId,
        sessionId: input.session.id,
        mode: input.mode,
        prompt: input.prompt,
        generationKey: input.generationKey,
        requestedSettings: input.settings,
        beforeGitSnapshotId: input.beforeGitSnapshotId,
        reviewTarget:
          input.mode === 'REVIEW'
            ? input.reviewTarget ?? { type: 'UNCOMMITTED_CHANGES' }
            : undefined,
        operationId: `scenario-fixture-run:${randomUUID()}`
      });
      await store.recordAgentRunStarted(run);
      return run;
    },
    transitionRun(runId, update, operationId) {
      return transitionScriptedRun(
        taskRuntime,
        runId,
        update,
        operationId ?? `scenario-fixture-run-transition:${runId}:${randomUUID()}`
      );
    }
  };
}

export class TaskMonkiScenarioRegistry {
  private readonly scenarios = new Set<TaskMonkiScenario>();

  async create(options: ScenarioOptions = {}): Promise<TaskMonkiScenario> {
    const scenario = await createTaskMonkiScenario(options);
    this.scenarios.add(scenario);
    return scenario;
  }

  async dispose(): Promise<void> {
    const scenarios = [...this.scenarios];
    this.scenarios.clear();
    const results = await Promise.allSettled(
      scenarios.map((scenario) => scenario.dispose())
    );
    const errors = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    );
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) {
      throw new AggregateError(errors, 'Multiple Task Monki scenarios failed to dispose.');
    }
  }
}

export async function createTaskMonkiScenario(
  options: ScenarioOptions = {}
): Promise<TaskMonkiScenario> {
  const rootDir = await fs.mkdtemp(
    path.join(os.tmpdir(), `${options.name ?? 'task-monki-scenario'}-`)
  );
  const repositoryPath = path.join(rootDir, 'repo');
  const worktreeRoot = path.join(rootDir, 'worktrees');
  const previewRoot = path.join(rootDir, 'preview-runtime');
  try {
    await fs.mkdir(repositoryPath, { recursive: true });
    await initRepository(repositoryPath);
  } catch (error) {
    return cleanupFailedScenarioCreation(undefined, undefined, rootDir, error);
  }

  let persistence: ApplicationPersistence | undefined;
  try {
    persistence = await openTestPersistence(path.join(rootDir, 'profile'));
  } catch (error) {
    return cleanupFailedScenarioCreation(undefined, undefined, rootDir, error);
  }
  const store = persistence.tasks;
  const scriptedRuntime = createScriptedAgentRuntimeFixture(persistence);
  const { adapter: agent, taskRuntime } = scriptedRuntime;
  const events = new AppEventBus();
  agent.onInterrupted = (run) => events.emit({
    type: 'run.terminal', taskId: run.taskId, iterationId: run.iterationId, runId: run.id, worktreeId: run.worktreeId,
    payload: { status: 'INTERRUPTED' }, at: new Date().toISOString()
  });
  let service: TaskManagerService | undefined;
  const gitHostAccess = options.gitHosts ? desktopAccess(options.gitHosts, () => service!) : undefined;
  let repository: Awaited<ReturnType<TaskManagerService['addRepository']>> | undefined;
  try {
    service = new TaskManagerService(store, repositoryPath, events, {
      ...(gitHostAccess ? { gitHostAccess } : {}),
      ...scriptedRuntime.serviceOptions,
      ...(options.tasksOnlyAgent ? { agentRuntimeAdapters: [agent, new TasksOnlyAgentAdapter(taskRuntime)] } : {}),
      worktreeRoot,
      previewRecipeGenerator: options.previewRecipeGenerator,
      previewEnabled: options.previewEnabled,
      previewRoot,
      ...(options.log ? { log: options.log } : {}),
      ...(options.bots ? { bots: persistence, noProjectRoot: path.join(rootDir, 'no-project') } : {}),
      ...(options.loginPath ? { loginPath: options.loginPath } : {}),
      ...(options.keepAwake ? { keepAwake: options.keepAwake } : {}),
      ...(options.connections ? { connections: { root: path.join(rootDir, 'profile', 'connections'), ...options.connections } } : {}),
      allowCandidateDesignModels: options.allowCandidateDesignModels,
      ...(options.allowAgentNetworkAccess === undefined ? {} : { allowAgentNetworkAccess: options.allowAgentNetworkAccess }),
      ...(options.designMode
        ? {
            designRepositoryRoot: persistence.paths.designRepositoryRoot,
            designWorktreeRoot: persistence.paths.designWorktreeRoot,
            designDraftStore: persistence.designDrafts,
            designBrowserRuntime: {
              async attest() {},
              async recover() {},
              async open() {
                return {
                  snapshot: 'test page',
                  console: '(no output)',
                  errors: '(no output)'
                };
              },
              async inspect() {
                return { text: 'test page' };
              },
              async read() { return { address: '', title: '', outline: '', errors: [] }; },
              abortRun() {},
              async closeRun() {},
              async shutdown() {}
            }
          }
        : {})
    });
    await service.init();
    repository = await service.addRepository(repositoryPath);
  } catch (error) {
    return cleanupFailedScenarioCreation(service, persistence, rootDir, error);
  }
  if (!service || !repository) {
    return cleanupFailedScenarioCreation(
      service,
      persistence,
      rootDir,
      new Error('Scenario initialization did not produce a service and repository.')
    );
  }
  let disposeWork: Promise<void> | undefined;
  // As This computer's dispatcher runs it, borrowing GitHub access for each call that reaches GitHub.
  const served = gitHostAccess ? lendingService(service, gitHostAccess) : service;

  return {
    rootDir,
    repositoryPath,
    repositoryId: repository.id,
    worktreeRoot,
    previewRoot,
    persistence,
    store,
    runtimeStore: scriptedRuntime.runtimeStore,
    taskRuntime,
    events,
    agent,
    service: served,
    createSession: scriptedRuntime.createSession,
    dispose() {
      disposeWork ??= disposeScenario(service, persistence, rootDir);
      return disposeWork;
    },
    createTask(input = {}) {
      return served.createTask({
        title: input.title ?? 'Scenario task',
        prompt: input.prompt ?? 'Exercise the task workflow.',
        repositoryId: repository.id,
        agentSettings: input.agentSettings ?? {
          model: 'scenario-model',
          reasoningEffort: 'low'
        }
      });
    },
    async commitFile(relativePath, content, message = `Update ${relativePath}`) {
      const filePath = path.join(repositoryPath, relativePath);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, content, 'utf8');
      await git(repositoryPath, ['add', relativePath]);
      await git(repositoryPath, ['commit', '-m', message]);
      return (await git(repositoryPath, ['rev-parse', 'HEAD'])).trim();
    },
    async editWorktree(taskId, relativePath = 'implemented.txt') {
      const worktree = await store.getCurrentWorktree(taskId);
      if (!worktree) throw new Error('The scenario task has no worktree to edit.');
      await fs.writeFile(path.join(worktree.worktreePath, relativePath), `${randomUUID()}\n`, 'utf8');
    },
    async completeRun(runId, finalMessage = 'Scenario run completed.') {
      const run = await requireRun(taskRuntime, runId);
      if (run.mode === 'DESIGN') {
        const detail = await store.getDesignDetail(run.taskId);
        const worktree = await store.getWorktree(run.worktreeId);
        const sourceChanged = worktree
          ? (await git(worktree.worktreePath, [
              'status',
              '--porcelain=v1',
              '--untracked-files=all'
            ])).trim().length > 0
          : false;
        if (detail.revisions.length === 0 || sourceChanged) {
          await inspectDesignCandidateForScriptedRun(service, runId).catch(() => undefined);
        }
      }
      const artifact = await taskRuntime.writeFinalArtifact(
        run.taskId,
        run.id,
        finalMessage,
        `scenario-final-artifact:${run.id}`
      );
      await appendRunEvent(taskRuntime, run, 'AGENT_RUN_COMPLETED', {
        terminalStatus: 'completed',
        finalArtifactId: artifact.id
      });
      events.emit({
        type: 'run.terminal',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        payload: { status: 'COMPLETED' },
        at: new Date().toISOString()
      });
      return requireRun(taskRuntime, runId);
    },
    transitionRun(runId, update, operationId) {
      return scriptedRuntime.transitionRun(runId, update, operationId);
    },
    waitForEvent(predicate, timeoutMs = 3_000) {
      return waitForEvent(events, predicate, timeoutMs);
    },
    waitForSnapshot(predicate, timeoutMs = 3_000) {
      return waitForSnapshot(store, predicate, timeoutMs);
    }
  };
}

async function disposeScenario(
  service: TaskManagerService,
  persistence: ApplicationPersistence,
  rootDir: string
): Promise<void> {
  const shutdownErrors: unknown[] = [];
  try {
    await service.bots?.stop();
    await service.shutdown();
  } catch (error) {
    shutdownErrors.push(error);
  }
  try {
    await persistence.close();
  } catch (error) {
    shutdownErrors.push(error);
  }

  try {
    await removeScenarioRoot(rootDir);
  } catch (cleanupError) {
    if (shutdownErrors.length > 0) {
      throw new AggregateError(
        [...shutdownErrors, cleanupError],
        `Scenario shutdown and cleanup failed for ${rootDir}.`
      );
    }
    throw cleanupError;
  }

  if (shutdownErrors.length === 1) throw shutdownErrors[0];
  if (shutdownErrors.length > 1) {
    throw new AggregateError(shutdownErrors, `Scenario shutdown failed for ${rootDir}.`);
  }
}

async function cleanupFailedScenarioCreation(
  service: TaskManagerService | undefined,
  persistence: ApplicationPersistence | undefined,
  rootDir: string,
  creationError: unknown
): Promise<never> {
  try {
    if (service && persistence) await disposeScenario(service, persistence, rootDir);
    else {
      await persistence?.close();
      await removeScenarioRoot(rootDir);
    }
  } catch (cleanupError) {
    throw new AggregateError(
      [creationError, cleanupError],
      `Scenario creation and cleanup failed for ${rootDir}.`
    );
  }
  throw creationError;
}

function removeScenarioRoot(rootDir: string): Promise<void> {
  return fs.rm(rootDir, {
    recursive: true,
    force: true,
    maxRetries: process.platform === 'win32' ? 5 : 1,
    retryDelay: 50
  });
}

/** Models the custom tool call that the scripted runtime cannot issue itself. */
function inspectDesignCandidateForScriptedRun(
  service: TaskManagerService,
  runId: string
): Promise<unknown> {
  return (
    service as unknown as {
      inspectDesignForAgent(input: {
        runId: string;
        operation: { operation: 'open_candidate' };
      }): Promise<unknown>;
    }
  ).inspectDesignForAgent({ runId, operation: { operation: 'open_candidate' } });
}

export function commandLine(...argv: string[]): string {
  return argv.map(quoteCommandLineArg).join(' ');
}

export class ScriptedAgentRuntimeAdapter implements AgentRuntimeAdapter {
  readonly descriptor: AgentRuntimeDescriptor = CODEX_RUNTIME_DESCRIPTOR;
  readonly executionSettings = codexExecutionSettings;
  /** A scenario's stand-in sign-in for its connections; none unless a test sets one. */
  connections?: import('../core/agent/AgentRuntimeAdapter').AgentRuntimeConnectionSupport;
  readonly startedTurns: StartAgentTurn[] = [];
  readonly startedReviews: unknown[] = [];
  readonly startedRuntimeTurns: Array<
    Parameters<NonNullable<AgentRuntimeAdapter['startRuntimeTurn']>>[0]
  > = [];
  readonly steeredTurns: SteerAgentTurn[] = [];
  ambiguousStart = false;
  /** The runtime's own login, as its readiness says it. */
  ownLogin: 'READY' | 'AUTHENTICATION_REQUIRED' = 'READY';
  /** The provider refuses the next turn for its connection's sign-in or key. */
  refuseNextTurn?: 'SIGN_IN' | 'KEY';
  ambiguousInterrupt = false;
  /** Tells the host that a turn ended by a stop, as a runtime does. */
  onInterrupted?: (run: RunRecord) => void;
  ambiguousRuntimeInterrupt = false;
  nextRuntimeTurnResult?: {
    output: string;
    status?: 'completed' | 'failed';
    error?: string;
    /** The provider refused the turn for its connection after it started. */
    connectionRefusal?: 'SIGN_IN' | 'KEY';
  };
  beforeNextRuntimeTurnTerminal?: () => Promise<void>;
  private runtimeServer?: Promise<string>;
  private threadCounter = 0;
  private turnCounter = 0;
  private readonly runtimeTurnListeners = new Set<
    (event: AgentRuntimeTurnEvent) => void
  >();
  /** Scripted turns still finishing; shutdown waits for them, as a runtime stops its turns. */
  private readonly runtimeTurnCompletions = new Set<Promise<void>>();

  constructor(
    private readonly runtime: TaskAgentRuntimeAccess,
    private readonly rawRuntime?: SqliteAgentRuntimeStore
  ) {}

  initialize(): Promise<void> {
    return Promise.resolve();
  }

  preflight(): Promise<AgentPreflight> {
    return Promise.resolve({
      runtime: this.descriptor,
      readiness: this.ownLogin === 'READY'
        ? createRuntimeReadiness('READY', 'Scenario runtime is ready.')
        : createRuntimeReadiness('AUTHENTICATION_REQUIRED', 'Scenario runtime is signed out.'),
      capabilities: codexCapabilities(),
    });
  }

  capabilities(): Promise<AgentRuntimeCapabilities> {
    return Promise.resolve(codexCapabilities());
  }

  listModels(): Promise<AgentModel[]> {
    return Promise.resolve([
      {
        id: 'codex:openai/scenario-model',
        runtimeId: 'codex',
        modelProvider: 'openai',
        model: 'scenario-model',
        displayName: 'Scenario model',
        hidden: false,
        supportedReasoningEfforts: ['low', 'medium', 'high'],
        defaultReasoningEffort: 'low',
        serviceTiers: [],
        inputModalities: ['text', 'image'],
        designSupport: { maturity: 'stable' },
        isDefault: true
      }
    ]);
  }

  async resolveExecution(input: ResolveAgentExecution): Promise<ResolvedAgentExecution> {
    const model = (await this.listModels())[0];
    assertModelSupportsAttachments(model, input.attachments);
    return {
      model,
      settings: {
        ...input.settings,
        runtimeId: this.descriptor.id,
        model: model.model,
        modelProvider: model.modelProvider,
        reasoningEffort: input.settings.reasoningEffort ?? model.defaultReasoningEffort
      }
    };
  }

  buildExecutionContext(
    input: Parameters<NonNullable<AgentRuntimeAdapter['buildExecutionContext']>>[0]
  ): Promise<AgentExecutionContext> {
    return Promise.resolve({
      attestation: { status: 'ATTESTED' as const },
      repositoryAccess: 'READ_ONLY' as const,
      primaryCwd: input.primaryCwd,
      readRoots: input.readRoots,
      managedAttachments: [],
      permissionProfileHash: createHash('sha256')
        .update(JSON.stringify({
          sessionId: input.sessionId,
          readRoots: input.readRoots
        }))
        .digest('hex'),
      modelSettings: {
        ...input.modelSettings,
        runtimeId: this.descriptor.id,
        sandbox: 'READ_ONLY' as const,
        approvalPolicy: 'NEVER' as const,
        networkAccess: false
      },
      externalTools: {
        network: false,
        webSearch: 'disabled' as const,
        mcpServers: false,
        apps: false,
        dynamicTools: false
      },
      clientOperationId: input.clientOperationId
    });
  }

  async createSession(input: CreateAgentSession): Promise<AgentSessionRecord> {
    this.threadCounter += 1;
    return this.runtime.updateAgentSession(
      input.localSessionId,
      {
        providerSessionId: `scenario-thread-${this.threadCounter}`,
        providerSessionTreeId: `scenario-thread-${this.threadCounter}`,
        status: 'IDLE',
        materialized: true,
        requestedSettings: input.settings
      },
      `scenario-session-materialized:${input.localSessionId}`
    );
  }

  async attachSession(ref: AgentSessionRef): Promise<AgentSessionRecord> {
    const session = await this.runtime.getAgentSession(ref.localSessionId);
    if (!session) {
      throw new Error(`Agent session not found: ${ref.localSessionId}`);
    }
    return session;
  }

  async readSession(ref: AgentSessionRef): Promise<AgentSessionSnapshot> {
    const session = await this.attachSession(ref);
    const snapshot = await this.runtime.snapshot();
    return {
      session,
      runs: snapshot.runs
        .filter((run) => run.sessionId === session.id)
        .map((run) => ({
          id: run.id,
          providerTurnId: run.providerTurnId,
          status: run.status
        }))
    };
  }

  async startTurn(input: StartAgentTurn): Promise<AgentTurn> {
    this.startedTurns.push(input);
    if (this.refuseNextTurn) {
      const reason = this.refuseNextTurn;
      this.refuseNextTurn = undefined;
      throw new AgentConnectionRefusedError(reason);
    }
    if (this.ambiguousStart) {
      throw new AgentMutationAmbiguousError(
        'turn/start',
        'Scenario provider lost the start response.'
      );
    }
    return this.startRun(input.localRunId, input.session.localSessionId, 'scenario-turn');
  }

  steerTurn(input: SteerAgentTurn): Promise<void> {
    this.steeredTurns.push(input);
    return Promise.resolve();
  }

  async interruptTurn(input: InterruptAgentTurn): Promise<void> {
    if (this.ambiguousInterrupt) {
      throw new AgentMutationAmbiguousError(
        'turn/interrupt',
        'Scenario provider lost the interrupt response.'
      );
    }
    const run = await this.runtime.getRunByProviderTurnId(
      this.descriptor.id,
      input.providerTurnId
    );
    if (run) {
      await appendRunEvent(this.runtime, run, 'AGENT_RUN_INTERRUPTED', {
        terminalReason: 'interrupted'
      });
      this.onInterrupted?.(run);
    }
  }

  async startRuntimeTurn(
    input: Parameters<NonNullable<AgentRuntimeAdapter['startRuntimeTurn']>>[0]
  ) {
    this.startedRuntimeTurns.push(input);
    if (input.run.purpose === 'TASK_REVIEW') this.startedReviews.push(input);
    this.threadCounter += 1;
    this.turnCounter += 1;
    const serverInstanceId = this.rawRuntime
      ? await (this.runtimeServer ??= this.createRuntimeServer())
      : 'scenario-server';
    const started = {
      serverInstanceId,
      providerSessionId: `scenario-thread-${this.threadCounter}`,
      providerTurnId: `scenario-runtime-turn-${this.turnCounter}`,
      startedAt: new Date().toISOString()
    };
    const attachmentSubmissions = completeAttachmentSubmissions(
      input.attachments.map((attachment) => ({
        attachmentId: attachment.attachmentId,
        ordinal: attachment.ordinal,
        kind: attachment.kind,
        mediaType: attachment.mediaType,
        byteCount: attachment.byteCount,
        sha256: attachment.sha256,
        transport: attachment.kind === 'image' ? 'native-image' : 'managed-path',
        verifiedAt: attachment.verifiedAt
      })),
      { kind: 'provider-turn', id: started.providerTurnId },
      started.startedAt
    );
    if (this.rawRuntime) {
      const session = await this.rawRuntime.getSession(input.session.id);
      if (session && !session.providerSessionId) {
        await this.rawRuntime.updateSession(
          session.id,
          session.recordRevision,
          {
            providerSessionId: started.providerSessionId,
            status: 'ACTIVE',
            materialized: true,
            lastAttachedAt: started.startedAt
          },
          `scenario-runtime-session:${input.run.id}`
        );
      }
      const run = await this.rawRuntime.getRun(input.run.id);
      if (run?.status === 'STARTING') {
        await this.rawRuntime.updateRun(
          run.id,
          run.recordRevision,
          {
            serverInstanceId: started.serverInstanceId,
            providerTurnId: started.providerTurnId,
            status: 'RUNNING',
            delivery: 'ACKNOWLEDGED',
            ...(attachmentSubmissions.length > 0 ? { attachmentSubmissions } : {}),
            lastEventAt: started.startedAt
          },
          `scenario-runtime-started:${input.run.id}`
        );
      }
    }
    const result = this.nextRuntimeTurnResult;
    const beforeTerminal = this.beforeNextRuntimeTurnTerminal;
    this.nextRuntimeTurnResult = undefined;
    this.beforeNextRuntimeTurnTerminal = undefined;
    if (result && this.rawRuntime) {
      // The turn finishes after startTurn returns, as a provider's does.
      const completion = new Promise<void>((resolve) => setImmediate(resolve)).then(() =>
        this.completeRuntimeTurn(input.run.id, started.providerTurnId, result, undefined, beforeTerminal)
      );
      this.runtimeTurnCompletions.add(completion);
      // A completion that fails still fails the test; only its bookkeeping ends here.
      completion.then(
        () => this.runtimeTurnCompletions.delete(completion),
        (error: unknown) => {
          this.runtimeTurnCompletions.delete(completion);
          throw error;
        }
      );
    }
    return {
      ...started,
      ...(attachmentSubmissions.length > 0 ? { attachmentSubmissions } : {})
    };
  }

  private async createRuntimeServer(): Promise<string> {
    const server = await this.rawRuntime!.createAgentServer({
      runtimeId: this.descriptor.id,
      runtimeKind: this.descriptor.kind,
      transport: this.descriptor.transport,
      executable: 'scenario-runtime',
      argv: ['scenario-runtime']
    });
    await this.rawRuntime!.updateAgentServer(server.id, {
      status: 'READY',
      initializedAt: new Date().toISOString(),
      lastHealthAt: new Date().toISOString()
    });
    return server.id;
  }

  onRuntimeTurnEvent(listener: (event: AgentRuntimeTurnEvent) => void): () => void {
    this.runtimeTurnListeners.add(listener);
    return () => this.runtimeTurnListeners.delete(listener);
  }

  emitRuntimeTurnEvent(event: AgentRuntimeTurnEvent): void {
    for (const listener of this.runtimeTurnListeners) listener(event);
  }

  async interruptRuntimeTurn(
    input: Parameters<NonNullable<AgentRuntimeAdapter['interruptRuntimeTurn']>>[0]
  ): Promise<void> {
    if (this.ambiguousRuntimeInterrupt) {
      throw new AgentRuntimeDeliveryError(
        'AMBIGUOUS',
        'The scripted runtime could not confirm interruption.'
      );
    }
    if (!this.rawRuntime || !input.run.providerTurnId) return;
    await this.completeRuntimeTurn(input.run.id, input.run.providerTurnId, {
      output: '',
      status: 'failed',
      error: 'interrupted'
    }, 'interrupted');
  }

  respondToInteraction(): Promise<void> {
    return Promise.resolve();
  }

  reconcile(): Promise<AgentReconciliationResult> {
    return Promise.resolve({
      reconciledSessionIds: [],
      recoveryRequiredSessionIds: []
    });
  }

  /** Nothing the adapter started writes after shutdown, so the stores can close behind it. */
  async shutdown(): Promise<void> {
    await Promise.allSettled([...this.runtimeTurnCompletions]);
  }

  private async completeRuntimeTurn(
    runId: string,
    providerTurnId: string,
    result: { output: string; status?: 'completed' | 'failed'; error?: string; connectionRefusal?: 'SIGN_IN' | 'KEY' },
    forcedStatus?: 'interrupted',
    beforeTerminal?: () => Promise<void>
  ): Promise<void> {
    if (!this.rawRuntime) return;
    await beforeTerminal?.();
    let run = await this.rawRuntime.getRun(runId);
    if (!run || ['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(run.status)) {
      return;
    }
    if (result.output) {
      const artifact = await this.rawRuntime.getArtifact(run.outputArtifactId);
      if (artifact) {
        await this.rawRuntime.updateArtifact({
          artifactId: artifact.id,
          expectedRevision: artifact.recordRevision,
          clientOperationId: `scenario-runtime-output:${run.id}`,
          content: result.output
        });
      }
    }
    const status = forcedStatus ?? result.status ?? 'completed';
    const completedAt = new Date().toISOString();
    run = await this.rawRuntime.updateRun(
      run.id,
      run.recordRevision,
      {
        status:
          status === 'completed'
            ? 'COMPLETED'
            : status === 'interrupted'
              ? 'INTERRUPTED'
              : 'FAILED',
        delivery: 'TERMINAL',
        recoveryState: 'NONE',
        providerTerminalSource: 'SCRIPTED_RUNTIME',
        terminalReason: result.error,
        lastEventAt: completedAt,
        endedAt: completedAt
      },
      `scenario-runtime-terminal:${run.id}`
    );
    const session = await this.rawRuntime.getSession(run.sessionId);
    if (session && session.status !== 'IDLE') {
      await this.rawRuntime.updateSession(
        session.id,
        session.recordRevision,
        { status: 'IDLE' },
        `scenario-runtime-session-idle:${run.id}`
      );
    }
    const event: AgentRuntimeTurnEvent = {
      type: 'TERMINAL',
      runId: run.id,
      providerTurnId,
      status,
      ...(result.error ? { error: result.error } : {}),
      ...(result.connectionRefusal && status === 'failed' ? { connectionRefusal: result.connectionRefusal } : {}),
      completedAt
    };
    this.emitRuntimeTurnEvent(event);
  }

  private async startRun(
    localRunId: string,
    localSessionId: string,
    prefix: string
  ): Promise<AgentTurn> {
    this.turnCounter += 1;
    const providerTurnId = `${prefix}-${localRunId}`;
    const run = await requireRun(this.runtime, localRunId);
    await this.runtime.updateAgentSession(
      localSessionId,
      { status: 'ACTIVE' },
      `scenario-session-active:${localSessionId}:${localRunId}`
    );
    await this.runtime.updateRun(
      localRunId,
      {
        providerTurnId,
        status: 'STARTING',
        lastEventAt: new Date().toISOString()
      },
      `scenario-run-starting:${localRunId}`
    );
    await appendRunEvent(this.runtime, run, 'AGENT_ACTIVITY_RECEIVED', { eventType: 'turn/started' });
    return { localRunId, providerTurnId };
  }
}

async function transitionScriptedRun(
  runtime: TaskAgentRuntimeAccess,
  runId: string,
  update: Partial<RunRecord> & { status: RunRecord['status'] },
  operationId: string
): Promise<RunRecord> {
  const { status, endedAt: _endedAt, recoveryState: _recoveryState, ...fields } =
    update;
  let run = await requireRun(runtime, runId);
  if (status === 'COMPLETED' && !run.providerTurnId && !fields.providerTurnId) {
    fields.providerTurnId = `scenario-turn-${runId}`;
  }
  if (Object.keys(fields).length > 0) {
    run = await runtime.updateRun(runId, fields, `${operationId}:fields`);
  }
  if (status === 'STARTING') {
    return runtime.updateRun(runId, { status }, `${operationId}:starting`);
  }
  if (
    run.status === 'QUEUED' &&
    (status === 'RUNNING' || status === 'COMPLETED')
  ) {
    run = await runtime.updateRun(
      runId,
      { status: 'STARTING' },
      `${operationId}:starting`
    );
  }

  const type =
    status === 'RUNNING'
      ? 'AGENT_ACTIVITY_RECEIVED'
      : status === 'COMPLETED'
        ? 'AGENT_RUN_COMPLETED'
        : status === 'FAILED'
          ? 'AGENT_RUN_FAILED'
          : status === 'INTERRUPTED'
            ? 'AGENT_RUN_INTERRUPTED'
            : status === 'RECOVERY_REQUIRED'
              ? update.recoveryState === 'REQUIRES_USER_ACTION'
                ? 'AGENT_MUTATION_AMBIGUOUS'
                : 'AGENT_RUNTIME_LOST'
              : undefined;
  if (!type) {
    return runtime.updateRun(runId, { status }, `${operationId}:status`);
  }
  const event = createDomainEvent({
    type,
    taskId: run.taskId,
    iterationId: run.iterationId,
    runId: run.id,
    worktreeId: run.worktreeId,
    agentSessionId: run.sessionId,
    serverInstanceId: run.serverInstanceId,
    source: 'provider',
    payload: {
      ...(type === 'AGENT_ACTIVITY_RECEIVED' ? { eventType: 'turn/started' } : {}),
      ...(update.finalArtifactId ? { finalArtifactId: update.finalArtifactId } : {}),
      ...(update.terminalReason
        ? type === 'AGENT_RUN_FAILED'
          ? { error: update.terminalReason }
          : { terminalReason: update.terminalReason, reason: update.terminalReason }
        : {})
    }
  });
  await runtime.applyTaskRuntimeEvent(event, `${operationId}:event`);
  return requireRun(runtime, runId);
}

/** The files of a new scenario repository, made by Git once per test file and written for each scenario. */
let initialRepository: Promise<ReadonlyArray<{ name: string; bytes: Buffer }>> | undefined;

async function initRepository(repositoryPath: string): Promise<void> {
  if (!initialRepository) {
    initialRepository = createRepository(repositoryPath).then(() => readFiles(repositoryPath));
    await initialRepository;
    return;
  }
  for (const { name, bytes } of await initialRepository) {
    await fs.mkdir(path.dirname(path.join(repositoryPath, name)), { recursive: true });
    await fs.writeFile(path.join(repositoryPath, name), bytes);
  }
}

async function readFiles(root: string): Promise<Array<{ name: string; bytes: Buffer }>> {
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
  return Promise.all(entries.filter((entry) => entry.isFile() && !entry.name.endsWith('.sample')).map(async (entry) => {
    const file = path.join(entry.parentPath, entry.name);
    return { name: path.relative(root, file), bytes: await fs.readFile(file) };
  }));
}

async function createRepository(repositoryPath: string): Promise<void> {
  await git(repositoryPath, ['init', '-b', 'main']);
  await git(repositoryPath, ['config', 'user.email', 'task-monki@example.invalid']);
  await git(repositoryPath, ['config', 'user.name', 'Task Monki']);
  await fs.writeFile(path.join(repositoryPath, 'README.md'), '# Scenario\n', 'utf8');
  await git(repositoryPath, ['add', 'README.md']);
  await git(repositoryPath, ['commit', '-m', 'Initial scenario commit']);
}

async function requireRun(
  runtime: TaskAgentRuntimeAccess,
  runId: string
): Promise<RunRecord> {
  const run = await runtime.getRun(runId);
  if (!run) {
    throw new Error(`Run not found: ${runId}`);
  }
  return run;
}

async function appendRunEvent(
  runtime: TaskAgentRuntimeAccess,
  run: RunRecord,
  type: Extract<
    DomainEvent['type'],
    'AGENT_ACTIVITY_RECEIVED' | 'AGENT_RUN_COMPLETED' | 'AGENT_RUN_INTERRUPTED'
  >,
  payload: Record<string, unknown>
): Promise<void> {
  const event = createDomainEvent({
    type,
    taskId: run.taskId,
    iterationId: run.iterationId,
    runId: run.id,
    worktreeId: run.worktreeId,
    agentSessionId: run.sessionId,
    serverInstanceId: run.serverInstanceId,
    source: 'provider',
    payload
  });
  await runtime.applyTaskRuntimeEvent(
    event,
    `scenario-run-event:${run.id}:${type}:${event.id}`
  );
}

function waitForEvent(
  events: AppEventBus,
  predicate: (event: AppUpdateEvent) => boolean,
  timeoutMs: number
): Promise<AppUpdateEvent> {
  return new Promise((resolve, reject) => {
    let unsubscribe: () => void = () => undefined;
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting ${timeoutMs}ms for app event.`));
    }, timeoutMs);

    unsubscribe = events.on((event) => {
      if (!predicate(event)) {
        return;
      }
      clearTimeout(timeout);
      unsubscribe();
      resolve(event);
    });
  });
}

function waitForSnapshot(
  store: SqliteTaskStore,
  predicate: (snapshot: TaskSnapshot) => boolean,
  timeoutMs: number
): Promise<TaskSnapshot> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = async () => {
      try {
        const snapshot = await store.snapshot();
        if (predicate(snapshot)) {
          resolve(snapshot);
          return;
        }
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting ${timeoutMs}ms for store state.`));
          return;
        }
        setTimeout(() => void check(), 10);
      } catch (error) {
        reject(error);
      }
    };
    void check();
  });
}

function quoteCommandLineArg(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) {
    return value;
  }
  return `"${value.replace(/(["\\])/g, '\\$1')}"`;
}

export class TasksOnlyAgentAdapter extends ScriptedAgentRuntimeAdapter {
  override readonly descriptor = ANTIGRAVITY_ACP_PROFILE.descriptor;

  override async preflight(): Promise<AgentPreflight> {
    return { ...await super.preflight(), capabilities: await this.capabilities() };
  }

  override capabilities(): Promise<AgentRuntimeCapabilities> {
    return Promise.resolve(acpCapabilities(ANTIGRAVITY_ACP_PROFILE, { platform: process.platform }));
  }

  override async listModels(): Promise<AgentModel[]> {
    return (await super.listModels()).map(({ modelProvider: _provider, ...model }) => ({ ...model, id: `${this.descriptor.id}:scenario-model`, runtimeId: this.descriptor.id }));
  }
}
