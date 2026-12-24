import fs from 'node:fs/promises';
import { testServiceExecutables } from '../testSupport/serviceExecutables';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentRuntimeAdapter } from '../core/agent/AgentRuntimeAdapter';
import {
  CODEX_RUNTIME_DESCRIPTOR,
  codexCapabilities
} from '../core/agent/codex/codexCapabilities';
import { TaskManagerService } from '../core/app/TaskManagerService';
import { posixModeMatches } from '../core/filesystem/secureFilesystem';
import { ApplicationPersistence } from '../core/storage/sqlite/ApplicationPersistence';
import type { Task, TaskSnapshot } from '../shared/contracts';
import { TASK_STORE_SCHEMA_VERSION } from '../shared/contracts';
import { selectBoardTasks } from '../renderer/model/boards';
import {
  TASK_MONKI_DEV_SEED_VERSION,
  seedTaskMonkiDevelopmentData,
  type DevSeedManifest
} from './seedData';
import { DEV_SEED_SCENARIOS } from './seedScenarios';
import { DEV_SEED_AGENTS_DISABLED_REASON } from '../shared/devSeed';
import { deterministicDevSeedProviderDisabledReason } from './devSeedEnvironment';

describe('Task Monki development seed data', () => {
  let rootDir: string;
  let manifest: DevSeedManifest;
  let snapshot: TaskSnapshot;

  beforeAll(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-dev-seed-test-'));
    manifest = await seedTaskMonkiDevelopmentData({ rootDir, reset: true });
    snapshot = await readStoreSnapshot(manifest.profileRoot);
  }, 180_000);

  afterAll(async () => {
    if (rootDir) {
      await fs.rm(rootDir, {
        recursive: true,
        force: true,
        maxRetries: process.platform === 'win32' ? 10 : 0,
        retryDelay: 100
      });
    }
  }, 30_000);

  it('creates a current-schema deterministic scenario catalog', async () => {
    const persistence = await openSeedPersistence(manifest.profileRoot);
    try {
      const settings = await persistence.settings.get();
      expect(manifest.catalogVersion).toBe(TASK_MONKI_DEV_SEED_VERSION);
      expect(snapshot.schemaVersion).toBe(TASK_STORE_SCHEMA_VERSION);
      expect(settings.firstLaunchSetupCompleted).toBe(true);
      expect(settings.agentProfiles).toHaveLength(1);
      expect(snapshot.tasks.find((task) => task.title.startsWith('[seed:board-ready]'))?.agentProfile).toEqual(settings.agentProfiles[0]);
      expect(snapshot.repositories).toHaveLength(4);
      expect(
        snapshot.repositories.filter((repository) => repository.kind === 'DESIGN_MANAGED')
      ).toHaveLength(2);
      const primaryRepository = snapshot.repositories.find(
        (repository) => repository.name === path.basename(manifest.repositoryPath)
      );
      const secondaryRepository = snapshot.repositories.find(
        (repository) => repository.name === path.basename(manifest.secondaryRepositoryPath)
      );
      expect(settings.selectedRepositoryId).toBe(primaryRepository?.id);
      expect(primaryRepository?.path).toBe(await fs.realpath(manifest.repositoryPath));
      expect(secondaryRepository?.path).toBe(await fs.realpath(manifest.secondaryRepositoryPath));
      expect(secondaryRepository).toMatchObject({ status: 'AVAILABLE' });
      expect(await pathExists(manifest.manifestPath)).toBe(true);
      expect(await pathExists(manifest.envFilePath)).toBe(true);
      expect(manifest.env).toMatchObject({
        TASK_MANAGER_PROFILE_ROOT: manifest.profileRoot,
        TASK_MANAGER_REPO_PATH: manifest.repositoryPath,
        TASK_MANAGER_WORKTREE_ROOT: manifest.worktreeRoot,
      TASK_MANAGER_PREVIEW_ROOT: manifest.previewRoot,
      TASK_MANAGER_DISCOURSE_WORKSPACE_ROOT: manifest.discourseWorkspaceRoot,
        TASK_MANAGER_PREVIEW_RECONCILE: '0',
        TASK_MANAGER_DETERMINISTIC_SEED: '1',
        TASK_MANAGER_DEV_SEED_MODE: '1'
      });
      expect(deterministicDevSeedProviderDisabledReason(manifest.env)).toBe(
        DEV_SEED_AGENTS_DISABLED_REASON
      );
      expect(posixModeMatches(await fs.stat(manifest.envFilePath), 0o600)).toBe(true);

      expect(manifest.scenarios.map((scenario) => scenario.slug)).toEqual(
        DEV_SEED_SCENARIOS.map((scenario) => scenario.slug)
      );
      expect(new Set(manifest.scenarios.map((scenario) => scenario.slug)).size).toBe(
        manifest.scenarios.length
      );

      for (const scenario of manifest.scenarios) {
        if (scenario.group === 'discourse') {
          expect(scenario.conversationId).toBeTruthy();
          const aggregate = await persistence.discourse.getConversation(
            scenario.conversationId!
          );
          expect(aggregate.conversation.title).toContain(`[seed:${scenario.slug}]`);
          continue;
        }
        const task = taskForScenario(manifest, snapshot, scenario.slug);
        expect(task.title).toContain(`[seed:${scenario.slug}]`);
      }

      expect(taskForScenario(manifest, snapshot, 'board-backlog').repositoryId).toBe(
        secondaryRepository?.id
      );
      expect(snapshot.boards.map((board) => board.name)).toEqual([
        'Review across repositories',
        'Secondary repository'
      ]);
      expect(snapshot.boards.map((board) => board.color)).toEqual(['BLUE', 'VIOLET']);
      const secondaryBoard = snapshot.boards.find(
        (board) => board.name === 'Secondary repository'
      );
      expect(secondaryBoard?.repositoryIds).toEqual([secondaryRepository?.id]);
      expect(selectBoardTasks(snapshot.tasks, secondaryBoard).map((task) => task.id)).toEqual([
        taskForScenario(manifest, snapshot, 'board-backlog').id
      ]);
    } finally {
      await persistence.close();
    }
  });

  it('preserves every seeded scenario during provider-inert initialization', async () => {
    const persistence = await openSeedPersistence(manifest.profileRoot);
    const store = persistence.tasks;
    const runtimeStore = persistence.agentRuntime;
    const taskRuntime = persistence.taskRuntime;
    const before = await store.snapshot();
    const beforeDiscourse = await persistence.discourse.getConversation('seed-discourse-peer-complete');
    const initialize = vi.fn(async () => undefined);
    const adapter = {
      descriptor: CODEX_RUNTIME_DESCRIPTOR,
      initialize,
      capabilities: vi.fn(async () => codexCapabilities()),
      shutdown: vi.fn(async () => undefined)
    } as unknown as AgentRuntimeAdapter;
    const disabledReason =
      'Codex is disabled while deterministic development seed scenarios are loaded.';
    const service = new TaskManagerService(store, manifest.repositoryPath, undefined, { ...testServiceExecutables(),
      appSettingsStore: persistence.settings,
      agentRuntimeAdapters: [adapter],
      agentRuntimeStore: runtimeStore,
      taskRuntimeAccess: taskRuntime,
      discourseStore: persistence.discourse,
      discourseWorkspaceRoot: manifest.discourseWorkspaceRoot,
      allowAgentNetworkAccess: false,
      agentProviderStartupDisabledReason: disabledReason,
      codexPath: path.join(rootDir, 'missing-codex')
    });

    await service.init();
    try {
      const after = await store.snapshot();
      expect(await persistence.discourse.getConversation('seed-discourse-peer-complete')).toEqual(beforeDiscourse);
      expect(initialize).not.toHaveBeenCalled();
      await expect(service.getAgentRuntimeCatalog()).resolves.toMatchObject({
        runtimes: [
          {
            preflight: {
              readiness: {
                status: 'DISABLED',
                canStart: false,
                detail: disabledReason
              }
            },
            models: []
          }
        ],
        models: []
      });
      expect(seedLifecycleSnapshot(after)).toEqual(seedLifecycleSnapshot(before));
      const excerptTask = taskForScenario(
        manifest,
        after,
        'review-needs-changes'
      );
      const excerptDetail = await service.getTaskDetail(excerptTask.id);
      const excerptRun = excerptDetail.runs.find(
        (run) => run.mode === 'REVIEW'
      );
      const excerptMetadata = excerptDetail.textExcerpts.find(
        (excerpt) =>
          excerpt.collection === 'runs' &&
          excerpt.recordId === excerptRun?.id &&
          excerpt.fieldPath === 'finalMessage'
      );
      expect(excerptRun?.finalMessage).toContain('Task Monki omitted');
      expect(excerptMetadata).toMatchObject({
        originalByteCount: expect.any(Number),
        displayedByteCount: expect.any(Number),
        availableContent: {
          kind: 'BOUNDED_ARTIFACT',
          artifactId: excerptRun?.finalArtifactId
        }
      });
      expect({
        tasks: after.tasks.length,
        runs: after.runs.length,
        worktrees: after.worktrees.length,
        events: after.events.length
      }).toEqual({
        tasks: manifest.counts.tasks,
        runs: manifest.counts.runs,
        worktrees: manifest.counts.worktrees,
        events: manifest.counts.events
      });
      // Seeded runs use the runtime's default access, auto review.
      for (const run of after.runs) {
        expect(run.requestedSettings).toMatchObject({
          sandbox: 'WORKSPACE_WRITE',
          networkAccess: false,
          approvalPolicy: 'on-request',
          approvalsReviewer: 'auto_review'
        });
      }

      const readyTask = taskForScenario(manifest, after, 'board-ready');
      await expect(service.startRun({ taskId: readyTask.id })).rejects.toThrow(
        disabledReason
      );
      const runningTask = taskForScenario(manifest, after, 'agent-running');
      await expect(
        service.cancelRun({ runId: runningTask.currentRunId! })
      ).rejects.toThrow(disabledReason);
      await expect(
        service.refinePrompt({
          repositoryId: before.repositories[0]!.id,
          input: 'Do not start Codex from fixture mode.'
        })
      ).rejects.toThrow(disabledReason);
      expect(seedLifecycleSnapshot(await store.snapshot())).toEqual(
        seedLifecycleSnapshot(before)
      );
    } finally {
      await service.shutdown();
      await persistence.close();
    }
  });

  it('refuses to reset non-seed-owned non-empty directories', async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-dev-seed-safety-'));
    try {
      await fs.writeFile(path.join(rootDir, 'user-file.txt'), 'not seed data', 'utf8');

      await expect(seedTaskMonkiDevelopmentData({ rootDir, reset: true })).rejects.toThrow(
        'not marked as Task Monki seed-owned data'
      );
    } finally {
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  });
});

function seedLifecycleSnapshot(snapshot: TaskSnapshot) {
  return {
    tasks: snapshot.tasks.map((task) => ({
      id: task.id,
      currentRunId: task.currentRunId,
      projection: task.projection
    })),
    runs: snapshot.runs.map((run) => ({
      id: run.id,
      status: run.status,
      recoveryState: run.recoveryState,
      terminalReason: run.terminalReason
    })),
    sessions: snapshot.agentSessions.map((session) => ({
      id: session.id,
      status: session.status,
      requestedSettings: session.requestedSettings,
      observedSettings: session.observedSettings
    })),
    interactions: snapshot.interactionRequests.map((interaction) => ({
      id: interaction.id,
      status: interaction.status,
      resolution: interaction.resolution
    })),
    counts: {
      tasks: snapshot.tasks.length,
      runs: snapshot.runs.length,
      worktrees: snapshot.worktrees.length,
      events: snapshot.events.length,
      sessions: snapshot.agentSessions.length,
      interactions: snapshot.interactionRequests.length,
      servers: snapshot.agentServers.length
    }
  };
}

function taskForScenario(manifest: DevSeedManifest, snapshot: TaskSnapshot, slug: string): Task {
  const scenario = manifest.scenarios.find((candidate) => candidate.slug === slug);
  if (!scenario) {
    throw new Error(`Scenario not found: ${slug}`);
  }
  const task = snapshot.tasks.find((candidate) => candidate.id === scenario.taskId);
  if (!task) {
    throw new Error(`Task not found for scenario: ${slug}`);
  }
  return task;
}

async function readStoreSnapshot(profileRoot: string): Promise<TaskSnapshot> {
  const persistence = await openSeedPersistence(profileRoot);
  try {
    return await persistence.tasks.snapshot();
  } finally {
    await persistence.close();
  }
}

function openSeedPersistence(profileRoot: string): Promise<ApplicationPersistence> {
  return ApplicationPersistence.open({
    profileRoot,
    appVersion: 'seed-data-integration-test'
  });
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
