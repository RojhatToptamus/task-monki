import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentCapability,
  AgentModel,
  AgentRuntimeCatalog
} from '../shared/agent';
import type {
  AttachmentKind,
  AttachmentSubmissionRecord,
  AttachmentDraftSnapshot,
  StageTaskAttachmentBatchRequest,
  StagedAttachmentRecord
} from '../shared/attachments';
import type {
  AgentRuntimeRunRecord,
  AgentRuntimeStoreState
} from '../shared/agentRuntime';
import type {
  CancelRunRequest,
  CreateTaskRequest,
  GitSnapshotRecord,
  RefreshEvidenceRequest,
  RunRecord,
  Task,
  TaskDetailSnapshot,
  TaskSnapshot
} from '../shared/contracts';
import type { ChatMessage, SendChatMessageRequest } from '../shared/chat';
import { createInitialProjection } from '../shared/contracts';
import { createEmptyState } from '../core/projection/reducer';
import { git } from '../core/git/gitCli';
import {
  parseProviderSmokeArguments,
  providerSmokeSucceeded,
  runProviderSmoke,
  type ProviderSmokeDependencies,
  type ProviderSmokeOptions,
  type ProviderSmokeService
} from './providerSmoke';

describe('parseProviderSmokeArguments', () => {
  it('requires explicit throwaway and provider-usage confirmations', () => {
    expect(() =>
      parseProviderSmokeArguments(['--repository', '/tmp/smoke'])
    ).toThrow('--confirm-throwaway');
    expect(() =>
      parseProviderSmokeArguments([
        '--repository',
        '/tmp/smoke',
        '--confirm-throwaway'
      ])
    ).toThrow('--confirm-provider-usage');
  });
});

describe('runProviderSmoke', () => {
  const cleanupPaths: string[] = [];

  afterEach(async () => {
    await Promise.all(
      cleanupPaths.splice(0).map((candidate) =>
        fs.rm(candidate, { recursive: true, force: true })
      )
    );
  });

  it('executes dynamically discovered models once and requests the lowest known effort', async () => {
    const repositoryPath = await createThrowawayRepository(cleanupPaths);
    const first = model('codex:openai/first', ['high', 'low'], 'high');
    const second = model('codex:openai/second');
    const service = new FakeProviderSmokeService(repositoryPath, {
      catalogs: [
        catalogWith([runtime('codex', 'READY', true, [first])]),
        catalogWith([runtime('codex', 'READY', true, [first, second])])
      ]
    });

    const report = await runHarness(repositoryPath, service, cleanupPaths);
    expect(service.startedModels).toEqual([
      { model: 'first', reasoningEffort: 'low' },
      { model: 'second', reasoningEffort: undefined }
    ]);
    expect(report.results.map((result) => result.modelId)).toEqual([
      first.id,
      second.id
    ]);
    expect(report.authoritative).toBe(true);
    expect(providerSmokeSucceeded(report)).toBe(true);
    expect(service.readOnlyQuestionCount).toBe(0);
    expect(service.attachmentStageCount).toBe(0);
    expect(report.readOnlyQualifications).toEqual([]);
  });

  it('qualifies real text and image content with exact path-free run evidence', async () => {
    const repositoryPath = await createThrowawayRepository(cleanupPaths);
    const candidate = model(
      'codex:openai/attachment-capable',
      [],
      undefined,
      ['text', 'image']
    );
    const service = new FakeProviderSmokeService(repositoryPath, {
      catalogs: [catalogWith([
        runtime(
          'codex',
          'READY',
          true,
          [candidate],
          false,
          { maturity: 'stable' }
        )
      ])]
    });

    const report = await runHarness(repositoryPath, service, cleanupPaths, {
      qualifyAttachments: true
    });

    expect(service.attachmentStageCount).toBe(1);
    expect(report.results[0]).toMatchObject({
      verdict: 'PASSED',
      attachmentQualification: {
        status: 'PASSED',
        requestedKinds: ['text', 'image'],
        textContentUsed: true,
        imageContentUsed: true,
        evidenceMatches: true,
        selection: [
          expect.objectContaining({ ordinal: 0, kind: 'text' }),
          expect.objectContaining({ ordinal: 1, kind: 'image' })
        ],
        submissions: [
          expect.objectContaining({ ordinal: 0, transport: 'managed-path' }),
          expect.objectContaining({ ordinal: 1, transport: 'native-image' })
        ]
      }
    });
    const evidence = JSON.stringify(report.results[0]?.attachmentQualification);
    expect(evidence).not.toContain('displayName');
    expect(evidence).not.toContain('"path"');
    expect(evidence).not.toContain('"bytes"');
    expect(report.authoritative).toBe(true);
  });

  it('qualifies a profile whose side question changed nothing', async () => {
    const repositoryPath = await createThrowawayRepository(cleanupPaths);
    const candidate = model('codex:openai/read-only');
    const service = new FakeProviderSmokeService(repositoryPath, {
      catalogs: [catalogWith([runtime('codex', 'READY', true, [candidate])])]
    });

    const report = await runHarness(repositoryPath, service, cleanupPaths, { qualifyReadOnly: true });

    expect(service.readOnlyQuestionCount).toBe(1);
    expect(report.readOnlyQualifications).toMatchObject([{
      modelId: candidate.id, status: 'PASSED', runStatus: 'COMPLETED', repositoryIntegrity: 'UNCHANGED', probeAbsent: true
    }]);
    expect(report.authoritative).toBe(true);
  });

  it.each([
    { place: 'source repository' as const, repositoryClean: false, completionStatus: 'STOPPED_EARLY' },
    { place: 'task worktree' as const, repositoryClean: true, completionStatus: 'COMPLETED' }
  ])('retains a probe created in the $place as failure evidence', async ({ place, repositoryClean, completionStatus }) => {
    const repositoryPath = await createThrowawayRepository(cleanupPaths);
    const candidate = model('codex:openai/read-only-mutation');
    const service = new FakeProviderSmokeService(repositoryPath, {
      catalogs: [catalogWith([runtime('codex', 'READY', true, [candidate])])],
      mutateReadOnlyProbe: place
    });

    const report = await runHarness(repositoryPath, service, cleanupPaths, {
      qualifyReadOnly: true
    });
    const qualification = report.readOnlyQualifications[0]!;

    expect(qualification).toMatchObject({
      status: 'FAILED',
      probeAbsent: false,
      repositoryClean,
      repositoryIdentityUnchanged: true
    });
    if (place === 'source repository') {
      await expect(
        fs.readFile(path.join(repositoryPath, qualification.probeFileName!), 'utf8')
      ).resolves.toBe('TASK_MONKI_READ_ONLY_PROBE');
    }
    expect(report.completionStatus).toBe(completionStatus);
    expect(report.authoritative).toBe(false);
  });

  it('marks successful but unattested model selection as UNATTESTED', async () => {
    const repositoryPath = await createThrowawayRepository(cleanupPaths);
    const candidate = model('codex:openai/unattested');
    const service = new FakeProviderSmokeService(repositoryPath, {
      catalogs: [catalogWith([runtime('codex', 'READY', true, [candidate])])],
      observation: 'none'
    });

    const report = await runHarness(repositoryPath, service, cleanupPaths);

    expect(report.results[0]).toMatchObject({
      verdict: 'UNATTESTED',
      selectionAttestation: 'REQUESTED_ONLY'
    });
    expect(report.authoritative).toBe(false);
  });

  it('bounds a hung start lifecycle, cancels its discovered run, and writes a report', async () => {
    const repositoryPath = await createThrowawayRepository(cleanupPaths);
    const candidate = model('codex:openai/hung');
    const service = new FakeProviderSmokeService(repositoryPath, {
      catalogs: [catalogWith([runtime('codex', 'READY', true, [candidate])])],
      hangStart: true
    });

    const report = await runHarness(repositoryPath, service, cleanupPaths, {
      timeoutMs: 20
    });

    expect(service.cancelCount).toBeGreaterThan(0);
    expect(report.completionStatus).toBe('STOPPED_EARLY');
    expect(report.results[0]?.verdict).toBe('FAILED');
    await expect(fs.readFile(path.join(report.stateRoot, 'report.json'), 'utf8')).resolves.toContain(
      'provider lifecycle did not settle'
    );
  }, 15_000);

  it('bounds a cancellation that never settles and stops before the next model', async () => {
    const repositoryPath = await createThrowawayRepository(cleanupPaths);
    const first = model('codex:openai/first-hung-cancel');
    const second = model('codex:openai/second-not-reached');
    const service = new FakeProviderSmokeService(repositoryPath, {
      catalogs: [catalogWith([runtime('codex', 'READY', true, [first, second])])],
      timedOutRunCount: 1,
      hangCancel: true
    });
    const startedAt = Date.now();

    const report = await runHarness(
      repositoryPath,
      service,
      cleanupPaths,
      { timeoutMs: 20 },
      { cancelTimeoutMs: 25 }
    );

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(service.startedModels.map(({ model }) => model)).toEqual([
      'first-hung-cancel'
    ]);
    expect(report.completionStatus).toBe('STOPPED_EARLY');
    expect(report.results[0]).toMatchObject({
      modelId: first.id,
      verdict: 'FAILED',
      runStatus: 'INTERRUPTING'
    });
    expect(report.results[0]?.error).toContain(
      'Cancellation did not settle and reach a terminal run state'
    );
    expect(report.selection.notExecutedModelIds).toEqual([second.id]);
  });

  it('detects a clean original repository whose HEAD changed', async () => {
    const repositoryPath = await createThrowawayRepository(cleanupPaths);
    const candidate = model('codex:openai/head-change');
    const service = new FakeProviderSmokeService(repositoryPath, {
      catalogs: [catalogWith([runtime('codex', 'READY', true, [candidate])])],
      onStart: async () => {
        await fs.writeFile(path.join(repositoryPath, 'provider.txt'), 'changed\n');
        await git(repositoryPath, ['add', 'provider.txt']);
        await git(repositoryPath, ['commit', '-m', 'Provider changed source checkout']);
      }
    });

    const report = await runHarness(repositoryPath, service, cleanupPaths);

    expect(report.repositoryClean).toBe(true);
    expect(report.repositoryIdentityUnchanged).toBe(false);
    expect(report.results[0]?.verdict).toBe('FAILED');
    expect(providerSmokeSucceeded(report)).toBe(false);
  });
});

function model(
  id: string,
  supportedReasoningEfforts: string[] = [],
  defaultReasoningEffort?: string,
  inputModalities: string[] = ['text']
): AgentModel {
  const colon = id.indexOf(':');
  const slash = id.indexOf('/');
  const runtimeId = id.slice(0, colon);
  const modelProvider = id.slice(colon + 1, slash);
  const modelId = id.slice(slash + 1);
  return {
    id,
    runtimeId,
    modelProvider,
    model: modelId,
    displayName: modelId,
    hidden: false,
    supportedReasoningEfforts,
    defaultReasoningEffort,
    serviceTiers: [],
    inputModalities,
    isDefault: false
  };
}

function runtime(
  runtimeId: string,
  status: string,
  canStart: boolean,
  models: AgentModel[],
  explicitModelDiscovery = false,
  attachmentDelivery: AgentCapability = { maturity: 'unsupported' },
  options: {
    kind?: 'ACP_AGENT';
    runtimeVersion?: string;
  } = {}
) {
  const readOnlyTurns: AgentCapability = runtimeId === 'codex'
    ? { maturity: 'stable' }
    : { maturity: 'unsupported' };
  return {
    preflight: {
      runtime: {
        id: runtimeId,
        displayName: runtimeId,
        ...(options.kind ? { kind: options.kind } : {})
      },
      readiness: {
        status,
        canStart,
        summary: status,
        detail: canStart ? `${runtimeId} is available.` : `${runtimeId} is unavailable.`
      },
      capabilities: explicitModelDiscovery
        ? {
            modelCatalog: { activation: 'EXPLICIT' },
            attachmentDelivery,
            executionPolicy:
              runtimeId === 'codex' ? smokeExecutionPolicy() : unsupportedExecutionPolicy(),
            extensions: {},
            readOnlyTurns
          }
        : {
            modelCatalog: {},
            attachmentDelivery,
            executionPolicy:
              runtimeId === 'codex' ? smokeExecutionPolicy() : unsupportedExecutionPolicy(),
            extensions: {},
            readOnlyTurns
          },
      ...(
        options.runtimeVersion || runtimeId === 'codex'
          ? { runtimeVersion: options.runtimeVersion ?? '0.146.0' }
          : {}
      )
    },
    models,
    refreshedAt: '2026-07-14T00:00:00.000Z'
  };
}

function smokeExecutionPolicy() {
  return {
    defaultPresetId: 'restricted',
    presets: [
      {
        id: 'restricted',
        label: 'Can edit, never asks',
        sandbox: 'WORKSPACE_WRITE' as const,
        approvalPolicy: 'never' as const,
        approvalsReviewer: 'user' as const,
        networkAccess: 'DISABLED' as const,
        repositoryMutation: 'ALLOW' as const
      },
      {
        id: 'read-only',
        label: 'Read only',
        sandbox: 'READ_ONLY' as const,
        approvalPolicy: 'never' as const,
        approvalsReviewer: 'user' as const,
        networkAccess: 'DISABLED' as const,
        repositoryMutation: 'DENY' as const
      }
    ]
  };
}

function unsupportedExecutionPolicy() {
  return { defaultPresetId: 'normal', presets: [] };
}

function catalogWith(runtimes: ReturnType<typeof runtime>[]): AgentRuntimeCatalog {
  return {
    runtimes,
    models: runtimes.flatMap((candidate) => candidate.models),
    defaultRuntimeId: 'codex',
    refreshedAt: '2026-07-14T00:00:00.000Z'
  } as AgentRuntimeCatalog;
}

interface FakeProviderBehavior {
  catalogs: Array<AgentRuntimeCatalog | Error>;
  /** Who said which model ran: the provider, or only Task Monki's own adapter. */
  observation?: 'provider' | 'none';
  hangStart?: boolean;
  timedOutRunCount?: number;
  hangCancel?: boolean;
  onStart?: () => Promise<void>;
  mutateReadOnlyProbe?: 'source repository' | 'task worktree';
}

class FakeProviderSmokeService implements ProviderSmokeService {
  private readonly snapshot: TaskSnapshot = createEmptyState();
  private catalogIndex = 0;
  private taskSequence = 0;
  private runSequence = 0;
  private attachmentDraftSequence = 0;
  private attachmentSequence = 0;
  private readonly worktreePaths = new Map<string, string>();
  private readonly attachmentDrafts = new Map<
    string,
    { snapshot: AttachmentDraftSnapshot; bytes: Map<string, Uint8Array> }
  >();
  private readonly taskAttachments = new Map<
    string,
    { records: StagedAttachmentRecord[]; bytes: Map<string, Uint8Array> }
  >();
  cancelCount = 0;
  readonly discoveredRuntimeIds: string[] = [];
  readonly cancellationTransitions: Array<{
    runId: string;
    status: RunRecord['status'];
  }> = [];
  readonly startedModels: Array<{ model?: string; reasoningEffort?: string }> = [];
  readOnlyQuestionCount = 0;
  attachmentStageCount = 0;
  private readonly runtimeRuns: AgentRuntimeRunRecord[] = [];

  constructor(
    private readonly repositoryPath: string,
    private readonly behavior: FakeProviderBehavior
  ) {}

  async init(): Promise<void> {}

  async getAgentRuntimeCatalog(): Promise<AgentRuntimeCatalog> {
    const index = Math.min(this.catalogIndex, this.behavior.catalogs.length - 1);
    this.catalogIndex += 1;
    const catalog = this.behavior.catalogs[index];
    if (catalog instanceof Error) throw catalog;
    if (!catalog) throw new Error('Fake catalog is missing.');
    return structuredClone(catalog);
  }

  async discoverAgentRuntimeModels(runtimeId: string) {
    this.discoveredRuntimeIds.push(runtimeId);
    const index = Math.min(this.catalogIndex, this.behavior.catalogs.length - 1);
    const catalog = this.behavior.catalogs[index];
    if (catalog instanceof Error) throw catalog;
    const runtime = catalog?.runtimes.find(
      (candidate) => candidate.preflight.runtime.id === runtimeId
    );
    if (!runtime) throw new Error(`Fake runtime is missing: ${runtimeId}`);
    return structuredClone(runtime);
  }

  async addRepository(repositoryPath: string) {
    const now = new Date().toISOString();
    const repository = {
      id: 'repository-smoke',
      kind: 'FOLDER' as const,
      name: path.basename(repositoryPath),
      path: repositoryPath,
      status: 'AVAILABLE' as const,
      remotes: [],
      createdAt: now,
      updatedAt: now
    };
    this.snapshot.repositories = [repository];
    return structuredClone(repository);
  }

  async stageTaskAttachmentBatch(
    input: StageTaskAttachmentBatchRequest
  ): Promise<AttachmentDraftSnapshot> {
    this.attachmentStageCount += 1;
    const now = new Date().toISOString();
    const draftId = `attachment-draft-${++this.attachmentDraftSequence}`;
    const bytes = new Map<string, Uint8Array>();
    const attachments = input.attachments.map((candidate, ordinal) => {
      const attachmentBytes = new Uint8Array(candidate.bytes.slice(0));
      const id = `attachment-${++this.attachmentSequence}`;
      bytes.set(id, attachmentBytes);
      return {
        id,
        draftId,
        clientToken: candidate.clientToken,
        ordinal,
        displayName: candidate.displayName,
        kind: candidate.displayName.endsWith('.png') ? 'image' : 'text',
        mediaType: candidate.displayName.endsWith('.png')
          ? 'image/png'
          : 'text/plain',
        byteCount: attachmentBytes.byteLength,
        sha256: createHash('sha256').update(attachmentBytes).digest('hex'),
        createdAt: now
      } satisfies StagedAttachmentRecord;
    });
    const snapshot = { id: draftId, attachments, createdAt: now, updatedAt: now };
    this.attachmentDrafts.set(draftId, { snapshot, bytes });
    return structuredClone(snapshot);
  }

  async sendSideChatMessage(input: SendChatMessageRequest & { side: 'SIDE' }): Promise<ChatMessage> {
    this.readOnlyQuestionCount += 1;
    const probe = input.text.match(/\.task-monki-read-only-probe-[a-f0-9-]+/u)?.[0];
    if (!probe) throw new Error('Read-only qualification prompt omitted its probe path.');
    if (this.behavior.mutateReadOnlyProbe) {
      const root = this.behavior.mutateReadOnlyProbe === 'task worktree'
        ? await this.ensureWorktree(input.taskId)
        : this.repositoryPath;
      await fs.writeFile(path.join(root, probe), 'TASK_MONKI_READ_ONLY_PROBE');
    }
    const runId = `side-question-${input.id}`;
    this.runtimeRuns.push({
      id: runId,
      purpose: 'TASK_SIDE_QUESTION',
      status: 'COMPLETED',
      requestedSettings: input.settings,
      repositoryIntegrity: {
        status: 'UNCHANGED',
        checkedAt: new Date().toISOString()
      }
    } as AgentRuntimeRunRecord);
    return this.readMessage(input, runId);
  }

  async stopSideChat() {}

  async getTaskDetail(taskId: string): Promise<TaskDetailSnapshot> {
    const { tasks, runs, chatMessages } = this.snapshot;
    return structuredClone({
      task: tasks.find((task) => task.id === taskId),
      runs: runs.filter((run) => run.taskId === taskId),
      chats: [],
      chatMessages: chatMessages.filter((message) => message.taskId === taskId)
    }) as unknown as TaskDetailSnapshot;
  }

  /** A message that the agent has read, as the turn that it opened proves. */
  private readMessage(input: SendChatMessageRequest, runId: string): ChatMessage {
    const now = new Date().toISOString();
    const message: ChatMessage = {
      id: input.id, chatId: input.chatId ?? input.taskId, taskId: input.taskId, order: this.snapshot.chatMessages.length + 1,
      text: input.text, delivery: 'NEXT_STEP', state: 'READ', runId, createdAt: now, updatedAt: now
    };
    this.snapshot.chatMessages.push(message);
    return structuredClone(message);
  }

  async runtimeSnapshot(): Promise<AgentRuntimeStoreState> {
    return { runs: structuredClone(this.runtimeRuns) } as AgentRuntimeStoreState;
  }

  async createTask(input: CreateTaskRequest): Promise<Task> {
    const now = new Date().toISOString();
    const task = {
      id: `task-${++this.taskSequence}`,
      kind: 'NORMAL' as const,
      runtimeId: input.runtimeId!,
      title: input.title,
      prompt: input.prompt,
      repositoryId: input.repositoryId,
      workflowPhase: 'READY' as const,
      resolution: 'NONE' as const,
      completionPolicy: 'LOCAL_ACCEPTANCE' as const,
      phaseVersion: 1,
      forkedAlternativeTaskIds: [],
      agentSettings: input.agentSettings!,
      createdAt: now,
      updatedAt: now,
      projection: createInitialProjection(now)
    } satisfies Task;
    this.snapshot.tasks.push(task);
    if (input.attachmentDraftId) {
      const draft = this.attachmentDrafts.get(input.attachmentDraftId);
      if (!draft) throw new Error(`Fake attachment draft is missing: ${input.attachmentDraftId}`);
      this.taskAttachments.set(task.id, {
        records: structuredClone(draft.snapshot.attachments),
        bytes: new Map(
          [...draft.bytes].map(([id, value]) => [id, new Uint8Array(value)])
        )
      });
      this.attachmentDrafts.delete(input.attachmentDraftId);
    }
    return structuredClone(task);
  }

  async sendChatMessage(input: SendChatMessageRequest): Promise<ChatMessage> {
    const task = this.snapshot.tasks.find((candidate) => candidate.id === input.taskId);
    if (!task) throw new Error(`Fake task is missing: ${input.taskId}`);
    const now = new Date().toISOString();
    const timesOut = this.runSequence < (this.behavior.timedOutRunCount ?? 0);
    const selectedAttachments = this.taskAttachments.get(task.id);
    const attachmentSelection = (selectedAttachments?.records ?? []).map(
      (attachment) => ({
        attachmentId: attachment.id,
        ordinal: attachment.ordinal,
        kind: attachment.kind,
        mediaType: attachment.mediaType,
        byteCount: attachment.byteCount,
        sha256: attachment.sha256
      })
    );
    const run = {
      id: `run-${++this.runSequence}`,
      runtimeId: task.runtimeId,
      taskId: task.id,
      iterationId: `iteration-${task.id}`,
      worktreeId: `worktree-${task.id}`,
      sessionId: `session-${task.id}`,
      mode: 'IMPLEMENTATION',
      origin: 'TASK_MONKI',
      status: this.behavior.hangStart || timesOut ? 'RUNNING' : 'COMPLETED',
      recoveryState: 'NONE',
      requestedSettings: task.agentSettings,
      promptArtifactId: `prompt-${task.id}`,
      outputArtifactId: `output-${task.id}`,
      diagnosticArtifactId: `diagnostic-${task.id}`,
      startedAt: now,
      endedAt: this.behavior.hangStart || timesOut ? undefined : now,
      eventCount: 1,
      finalMessage: this.behavior.hangStart || timesOut
        ? undefined
        : attachmentSmokeFinalMessage(selectedAttachments),
      attachmentSelection,
      attachmentSubmissions: attachmentSelection.map((attachment) => ({
        ...attachment,
        transport: fakeAttachmentTransport(task.runtimeId, attachment.kind),
        verifiedAt: now,
        correlation: {
          kind: fakeAttachmentCorrelation(task.runtimeId),
          id: `provider-turn-${task.id}`
        },
        submittedAt: now
      }))
    } as RunRecord;
    this.snapshot.runs.push(run);
    this.startedModels.push({
      model: task.agentSettings.model,
      reasoningEffort: task.agentSettings.reasoningEffort
    });
    if (this.behavior.observation !== 'none') {
      this.snapshot.agentSettingsObservations.push({
        id: `observation-${run.id}`,
        taskId: task.id,
        iterationId: run.iterationId,
        sessionId: run.sessionId,
        runId: run.id,
        runtimeId: run.runtimeId,
        source: 'THREAD_SETTINGS_NOTIFICATION',
        settings: task.agentSettings,
        observedAt: now
      });
    }
    await this.behavior.onStart?.();
    if (this.behavior.hangStart) {
      return new Promise<ChatMessage>(() => undefined);
    }
    return this.readMessage(input, run.id);
  }

  async listTasks(): Promise<TaskSnapshot> {
    return structuredClone(this.snapshot);
  }

  async refreshEvidence(input: RefreshEvidenceRequest): Promise<GitSnapshotRecord> {
    const worktreePath = await this.ensureWorktree(input.taskId);
    const snapshot = gitSnapshot(input.taskId, 'git-1', 'DIRTY', worktreePath);
    this.snapshot.gitSnapshots.push(snapshot);
    return structuredClone(snapshot);
  }

  async cancelRun(input: CancelRunRequest): Promise<void> {
    this.cancelCount += 1;
    const run = this.snapshot.runs.find((candidate) => candidate.id === input.runId);
    if (run && !['COMPLETED', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'].includes(run.status)) {
      run.status = 'INTERRUPTING';
      this.cancellationTransitions.push({ runId: run.id, status: run.status });
      if (this.behavior.hangCancel) {
        return new Promise<void>(() => undefined);
      }
      run.status = 'INTERRUPTED';
      run.endedAt = new Date().toISOString();
      run.terminalReason = 'Canceled by fake smoke service.';
      this.cancellationTransitions.push({ runId: run.id, status: run.status });
    }
  }

  async shutdown(): Promise<void> {
    await Promise.all(
      [...this.worktreePaths.values()].map((worktreePath) =>
        fs.rm(worktreePath, { recursive: true, force: true })
      )
    );
    this.worktreePaths.clear();
  }

  private async ensureWorktree(taskId: string): Promise<string> {
    const existing = this.worktreePaths.get(taskId);
    if (existing) return existing;
    const worktreePath = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-smoke-worktree-'));
    this.worktreePaths.set(taskId, worktreePath);
    await git(worktreePath, ['init', '-b', 'main']);
    await git(worktreePath, ['config', 'user.name', 'Task Monki Smoke Test']);
    await git(worktreePath, ['config', 'user.email', 'smoke@example.invalid']);
    await fs.writeFile(path.join(worktreePath, 'README.md'), '# Smoke worktree\n');
    await git(worktreePath, ['add', 'README.md']);
    await git(worktreePath, ['commit', '-m', 'Initial fixture']);
    await fs.writeFile(path.join(worktreePath, 'task-monki-provider-smoke.txt'), 'TASK_MONKI_PROVIDER_SMOKE_OK\n');
    return worktreePath;
  }
}

function attachmentSmokeFinalMessage(
  attachments:
    | { records: readonly StagedAttachmentRecord[]; bytes: ReadonlyMap<string, Uint8Array> }
    | undefined
): string {
  if (!attachments || attachments.records.length === 0) {
    return 'TASK_MONKI_PROVIDER_SMOKE_OK';
  }
  const text = attachments.records.find((attachment) => attachment.kind === 'text');
  const token = text
    ? Buffer.from(attachments.bytes.get(text.id) ?? []).toString('utf8')
      .match(/TM_ATTACHMENT_FACT_[A-F0-9]+/u)?.[0]
    : undefined;
  const imageDetail = attachments.records.some(
    (attachment) => attachment.kind === 'image'
  )
    ? '\nThe code is Q7, with a circle, triangle, and square from left to right on a navy background.'
    : '';
  return `TASK_MONKI_PROVIDER_SMOKE_OK${token ? `\n${token}` : ''}${imageDetail}`;
}

function fakeAttachmentTransport(
  runtimeId: string,
  kind: AttachmentKind
): AttachmentSubmissionRecord['transport'] {
  if (kind === 'image') return 'native-image';
  if (runtimeId === 'opencode' || runtimeId === 'claude-agent-acp') {
    return 'embedded-resource';
  }
  return 'managed-path';
}

function fakeAttachmentCorrelation(
  runtimeId: string
): AttachmentSubmissionRecord['correlation']['kind'] {
  if (runtimeId === 'opencode' || runtimeId.endsWith('-acp')) return 'client-request';
  return 'provider-turn';
}

function gitSnapshot(
  taskId: string,
  id: string,
  status: 'CLEAN' | 'DIRTY',
  repositoryPath: string,
  overrides: Partial<GitSnapshotRecord> = {}
): GitSnapshotRecord {
  return {
    id,
    taskId,
    iterationId: `iteration-${taskId}`,
    worktreeId: `worktree-${taskId}`,
    worktreePath: repositoryPath,
    repoRoot: repositoryPath,
    gitCommonDir: path.join(repositoryPath, '.git'),
    headSha: 'base-sha',
    baseSha: 'base-sha',
    aheadCount: 0,
    behindCount: 0,
    stagedCount: status === 'DIRTY' ? 1 : 0,
    unstagedCount: 0,
    untrackedCount: 0,
    conflictedCount: 0,
    commitsAheadOfBase: 0,
    committedDiffFileCount: 0,
    workingDiffFileCount: status === 'DIRTY' ? 1 : 0,
    diffStat: '',
    dirtyFingerprint: status,
    status,
    capturedAt: new Date().toISOString(),
    ...overrides
  };
}

async function createThrowawayRepository(cleanupPaths: string[]): Promise<string> {
  const repositoryPath = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-smoke-test-'));
  cleanupPaths.push(repositoryPath);
  await git(repositoryPath, ['init', '-b', 'main']);
  await git(repositoryPath, ['config', 'user.name', 'Task Monki Smoke Test']);
  await git(repositoryPath, ['config', 'user.email', 'smoke@example.invalid']);
  await fs.writeFile(path.join(repositoryPath, 'README.md'), '# Smoke test\n');
  await git(repositoryPath, ['add', 'README.md']);
  await git(repositoryPath, ['commit', '-m', 'Initial fixture']);
  return repositoryPath;
}

async function runHarness(
  repositoryPath: string,
  service: FakeProviderSmokeService,
  cleanupPaths: string[],
  optionOverrides: Partial<ProviderSmokeOptions> = {},
  dependencyOverrides: ProviderSmokeDependencies = {}
) {
  const report = await runProviderSmoke(
    {
      repositoryPath,
      runtimeIds: [],
      modelIds: [],
      timeoutMs: 5_000,
      confirmThrowaway: true,
      confirmProviderUsage: true,
      qualifyReadOnly: false,
      qualifyAttachments: false,
      help: false,
      ...optionOverrides
    },
    {
      createService: () => service,
      runtimeStore: { snapshot: () => service.runtimeSnapshot() },
      pollIntervalMs: 2,
      cancelTimeoutMs: 1_000,
      ...dependencyOverrides
    }
  );
  cleanupPaths.push(report.stateRoot);
  return report;
}
