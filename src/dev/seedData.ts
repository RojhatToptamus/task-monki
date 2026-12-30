import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  AgentExecutionSettings,
  AgentInteractionRequestPayload,
  AgentProtocolMessageReference,
  AgentRunMode,
  BranchPublicationStatus,
  CiChecksStatus,
  AgentReviewResult,
  CompletionPolicy,
  DomainEvent,
  GitHubCheckDetailRecord,
  GitSnapshotRecord,
  InteractionRequestRecord,
  InteractionRequestType,
  MergeStatus,
  PullRequestStatus,
  ReviewStatus,
  RunRecord,
  Task,
  TaskIteration,
  WorktreeRecord
} from '../shared/contracts';
import { TASK_STORE_SCHEMA_VERSION } from '../shared/contracts';
import { buildDiffEvidence, captureExistingWorkEvidence, inspectGitSnapshot } from '../core/git/GitSnapshotService';
import { git } from '../core/git/gitCli';
import type { TaskAgentRuntimeAccess } from '../core/agent/AgentRuntimeStore';
import { buildInteractionPolicy } from '../core/agent/AgentInteractionPolicy';
import { SqliteAgentRuntimeStore } from '../core/storage/SqliteAgentRuntimeStore';
import { SqliteTaskStore } from '../core/storage/SqliteTaskStore';
import { ApplicationPersistence } from '../core/storage/sqlite/ApplicationPersistence';
import { DesignSourceService } from '../core/design/DesignSourceService';
import { createDomainEvent } from '../core/storage/domainEvent';
import { inspectExistingWorktree, WorktreeService } from '../core/worktree/WorktreeService';
import { validateRepositoryPath } from '../core/repository/RepositoryPreflight';
import { DETERMINISTIC_DEV_SEED_ENV_VAR } from './devSeedEnvironment';
import {
  DEV_SEED_SCENARIOS,
  type DevSeedScenarioDefinition,
  type DevSeedScenarioGroup
} from './seedScenarios';

export const TASK_MONKI_DEV_SEED_VERSION = 'task-monki-dev-seed/v9';
export const TASK_MONKI_DEV_SEED_MARKER = '.task-monki-dev-seed';

export type DevSeedScenarioSet = 'all' | DevSeedScenarioGroup;

export interface DevSeedManifestScenario extends DevSeedScenarioDefinition {
  taskId: string;
  relatedTaskIds?: string[];
}

export interface DevSeedManifest {
  catalogVersion: typeof TASK_MONKI_DEV_SEED_VERSION;
  storeSchemaVersion: typeof TASK_STORE_SCHEMA_VERSION;
  generatedAt: string;
  deterministicContract: string;
  scenarioSet: DevSeedScenarioSet;
  rootDir: string;
  profileRoot: string;
  databasePath: string;
  repositoryPath: string;
  secondaryRepositoryPath: string;
  worktreeRoot: string;
  previewRoot: string;
  designRepositoryRoot: string;
  manifestPath: string;
  envFilePath: string;
  env: {
    TASK_MANAGER_PROFILE_ROOT: string;
    TASK_MANAGER_REPO_PATH: string;
    TASK_MANAGER_WORKTREE_ROOT: string;
    TASK_MANAGER_PREVIEW_ROOT: string;
    TASK_MANAGER_PREVIEW_RECONCILE: '0';
    TASK_MANAGER_DETERMINISTIC_SEED: '1';
    TASK_MANAGER_DEV_SEED_MODE: '1';
  };
  counts: {
    tasks: number;
    scenarios: number;
    runs: number;
    worktrees: number;
    events: number;
    designs: number;
  };
  scenarios: DevSeedManifestScenario[];
}

export interface SeedTaskMonkiDevelopmentDataOptions {
  rootDir?: string;
  profileRoot?: string;
  repositoryPath?: string;
  secondaryRepositoryPath?: string;
  worktreeRoot?: string;
  previewRoot?: string;
  scenarioSet?: DevSeedScenarioSet;
  reset?: boolean;
}

/** Seeded tasks use the runtime's default access, auto review. */
export const DEFAULT_AGENT_SETTINGS: AgentExecutionSettings = {
  model: 'scenario-model',
  reasoningEffort: 'low',
  sandbox: 'WORKSPACE_WRITE',
  networkAccess: false,
  approvalPolicy: 'on-request',
  approvalsReviewer: 'auto_review'
};

export interface SeedPaths {
  rootDir: string;
  profileRoot: string;
  repositoryPath: string;
  secondaryRepositoryPath: string;
  worktreeRoot: string;
  previewRoot: string;
  manifestPath: string;
  envFilePath: string;
}

export interface SeedContext extends SeedPaths {
  agentProfile: import('../shared/agentProfiles').CustomAgentProfile;
  scenarioSet: DevSeedScenarioSet;
  store: SqliteTaskStore;
  runtimeStore: SqliteAgentRuntimeStore;
  designRepositoryRoot: string;
  designWorktreeRoot: string;
  taskRuntime: TaskAgentRuntimeAccess;
  repositoryId: string;
  secondaryRepositoryId: string;
  worktrees: WorktreeService;
  serverInstanceId: string;
  baseSha: string;
  scenarios: DevSeedManifestScenario[];
  turnCounter: number;
  protocolCounter: number;
  prCounter: number;
}

export interface SeededTaskState {
  task: Task;
  iteration: TaskIteration;
  worktree: WorktreeRecord;
  gitSnapshot?: GitSnapshotRecord;
  run?: RunRecord;
}

interface SeededScenarioResult {
  task: Task;
  relatedTaskIds?: string[];
}

export function defaultDevSeedRoot(cwd = process.cwd()): string {
  return path.resolve(cwd, '.local/task-monki-dev-seed');
}

export async function seedTaskMonkiDevelopmentData(
  options: SeedTaskMonkiDevelopmentDataOptions = {}
): Promise<DevSeedManifest> {
  const scenarioSet = options.scenarioSet ?? 'all';
  assertValidScenarioSet(scenarioSet);
  const paths = resolveSeedPaths(options);

  if (options.reset) {
    await resetSeedRoot(paths.rootDir);
  } else {
    const existing = await readExistingManifest(paths.manifestPath);
    if (existing) {
      return existing;
    }
    await assertEmptyOrMissing(paths.rootDir);
  }

  await fs.mkdir(paths.rootDir, { recursive: true });
  await fs.writeFile(
    path.join(paths.rootDir, TASK_MONKI_DEV_SEED_MARKER),
    `${TASK_MONKI_DEV_SEED_VERSION}\n`,
    { encoding: 'utf8', mode: 0o600 }
  );

  await initSeedRepository(paths.rootDir, paths.secondaryRepositoryPath, 'remote-secondary.git');
  await initSeedRepository(paths.rootDir, paths.repositoryPath, 'remote.git');

  const { ctx, persistence } = await openSeedContext(paths, scenarioSet);
  const { store } = ctx;
  try {
    for (const definition of scenariosForSet(scenarioSet)) {
      const result = await seedScenario(ctx, definition);
      ctx.scenarios.push({
        ...definition,
        taskId: result.task.id,
        relatedTaskIds: result.relatedTaskIds
      });
    }
    if (scenarioSet === 'all') {
      await seedDesignScenarios(ctx);
    }
    if (scenarioSet === 'all' || scenarioSet === 'board') {
      const checkout = path.join(ctx.rootDir, 'external-checkouts', 'import-preview');
      await fs.mkdir(path.dirname(checkout), { recursive: true });
      await git(ctx.repositoryPath, ['worktree', 'add', '-b', 'feature/import-preview', checkout, ctx.baseSha]);
      await fs.writeFile(path.join(checkout, 'import-feature.txt'), 'Existing work ready to import.\n');
      await git(checkout, ['add', 'import-feature.txt']);
      await git(checkout, ['commit', '-m', 'Add existing import feature']);
      await fs.writeFile(path.join(checkout, 'import-feature.txt'), 'Staged follow-up.\n');
      await git(checkout, ['add', 'import-feature.txt']);
      await fs.writeFile(path.join(checkout, 'import-feature.txt'), 'Unstaged follow-up.\n');
      await fs.writeFile(path.join(checkout, 'import-notes.txt'), 'Untracked notes.\n');
    }
    await store.createBoard({
      name: 'Secondary repository',
      repositoryIds: [ctx.secondaryRepositoryId],
      workflowPhases: [],
      locations: ['LOCAL']
    });
    await store.createBoard({
      name: 'Review across repositories',
      repositoryIds: [],
      workflowPhases: ['REVIEW', 'IN_REVIEW'],
      locations: []
    });
    await endSeededServer(ctx);

    const snapshot = await store.snapshot();
    const manifest: DevSeedManifest = {
      catalogVersion: TASK_MONKI_DEV_SEED_VERSION,
      storeSchemaVersion: TASK_STORE_SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      deterministicContract:
        'Scenario slugs, titles, and manifest entries are stable. Store IDs and timestamps are generated by SqliteTaskStore and must be read from this manifest.',
      scenarioSet,
      ...paths,
      databasePath: persistence.paths.databasePath,
      designRepositoryRoot: persistence.paths.designRepositoryRoot,
      env: {
        TASK_MANAGER_PROFILE_ROOT: paths.profileRoot,
        TASK_MANAGER_REPO_PATH: paths.repositoryPath,
        TASK_MANAGER_WORKTREE_ROOT: paths.worktreeRoot,
        TASK_MANAGER_PREVIEW_ROOT: paths.previewRoot,
        TASK_MANAGER_PREVIEW_RECONCILE: '0',
        [DETERMINISTIC_DEV_SEED_ENV_VAR]: '1',
        TASK_MANAGER_DEV_SEED_MODE: '1'
      },
      counts: {
        tasks: snapshot.tasks.length,
        scenarios: ctx.scenarios.length,
        runs: snapshot.runs.length,
        worktrees: snapshot.worktrees.length,
        events: snapshot.events.length,
        designs: (await store.listDesigns()).length
      },
      scenarios: ctx.scenarios
    };

    await fs.writeFile(paths.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    });
    await fs.writeFile(paths.envFilePath, formatEnvFile(manifest.env), {
      encoding: 'utf8',
      mode: 0o600
    });
    await Promise.all([
      fs.chmod(paths.manifestPath, 0o600),
      fs.chmod(paths.envFilePath, 0o600)
    ]);
    return manifest;
  } finally {
    await persistence.close();
  }
}

/** A new profile with the projects at `paths`, the person's settings and the record of an agent's program that never ran. */
export async function openSeedContext(paths: SeedPaths, scenarioSet: DevSeedScenarioSet): Promise<{ ctx: SeedContext; persistence: ApplicationPersistence }> {
  const persistence = await ApplicationPersistence.open({
    profileRoot: paths.profileRoot,
    appVersion: TASK_MONKI_DEV_SEED_VERSION
  });
  const store = persistence.tasks;
  const runtimeStore = persistence.agentRuntime;
  try {
    const taskRuntime = persistence.taskRuntime;
    await runtimeStore.init();
    await store.init();
    const secondaryRepository = await store.addRepository(
      await validateRepositoryPath(paths.secondaryRepositoryPath)
    );
    const repository = await store.addRepository(
      await validateRepositoryPath(paths.repositoryPath)
    );
    await persistence.settings.update({
      firstLaunchSetupCompleted: true,
      defaultModel: DEFAULT_AGENT_SETTINGS.model ?? null,
      defaultReasoningEffort: DEFAULT_AGENT_SETTINGS.reasoningEffort ?? null,
      reviewModel: DEFAULT_AGENT_SETTINGS.model ?? null,
      reviewReasoningEffort: DEFAULT_AGENT_SETTINGS.reasoningEffort ?? null,
      selectedRepositoryId: repository.id
    });

    const profileSettings = await persistence.settings.saveAgentProfile({
      name: 'Protocol specialist',
      description: 'Trace requests, ownership, and recovery.',
      instructions: 'Inspect the protocol contract and both consumers. Verify actual requests and persisted results. Keep provider claims separate from application evidence.'
    });

    const server = await runtimeStore.createAgentServer({
      runtimeId: 'codex',
      runtimeKind: 'APP_SERVER',
      transport: 'STDIO',
      executable: 'codex-seed-runtime',
      argv: ['codex-seed-runtime', '--deterministic-scenarios'],
      runtimeVersion: TASK_MONKI_DEV_SEED_VERSION,
      schemaVersion: 'seed'
    });
    await runtimeStore.updateAgentServer(server.id, {
      status: 'READY',
      initializedAt: new Date().toISOString(),
      lastHealthAt: new Date().toISOString()
    });

    const ctx: SeedContext = {
      agentProfile: profileSettings.agentProfiles[0]!,
      ...paths,
      scenarioSet,
      store,
      runtimeStore,
      designRepositoryRoot: persistence.paths.designRepositoryRoot,
      designWorktreeRoot: persistence.paths.designWorktreeRoot,
      taskRuntime,
      repositoryId: repository.id,
      secondaryRepositoryId: secondaryRepository.id,
      worktrees: new WorktreeService(paths.worktreeRoot),
      serverInstanceId: server.id,
      baseSha: (await git(paths.repositoryPath, ['rev-parse', 'HEAD'])).trim(),
      scenarios: [],
      turnCounter: 0,
      protocolCounter: 0,
      prCounter: 100
    };
    return { ctx, persistence };
  } catch (error) {
    await persistence.close();
    throw error;
  }
}

/** The program ended before the profile is used: no live process stands behind a seed. */
export async function endSeededServer({ runtimeStore, serverInstanceId }: Pick<SeedContext, 'runtimeStore' | 'serverInstanceId'>): Promise<void> {
  await runtimeStore.updateAgentServer(serverInstanceId, {
    status: 'EXITED',
    exitedAt: new Date().toISOString(),
    exitReason: 'Seeded App Server record; no live provider process is attached.'
  });
}

async function seedDesignScenarios(ctx: SeedContext): Promise<void> {
  const source = new DesignSourceService({
    repositoryRoot: ctx.designRepositoryRoot,
    worktreeRoot: ctx.designWorktreeRoot
  });
  const definitions = [
    {
      slug: 'design-starting',
      brief:
        '[seed:design-starting] Create a calm release dashboard with a compact summary, one primary action, and a clear activity timeline.'
    },
    {
      slug: 'design-needs-attention',
      brief:
        '[seed:design-needs-attention] Refine a focused task review surface with restrained status treatment and readable findings.',
      outcome: 'NEEDS_ATTENTION' as const,
      failureReason: 'The seeded Design turn requires provider recovery.'
    }
  ];

  for (const definition of definitions) {
    const creationToken = `seed-${definition.slug}-create`;
    let repository = await source.prepareBlankRepository({ creationToken });
    if (definition.slug === 'design-starting') {
      await fs.writeFile(
        path.join(repository.path, 'index.html'),
        [
          '<!doctype html>',
          '<html lang="en">',
          '<meta charset="utf-8">',
          '<title>Calm release dashboard</title>',
          '<link rel="stylesheet" href="./styles.css">',
          '<main><h1>Release dashboard</h1><p>Seeded Design canvas.</p></main>',
          '<script src="./app.js" defer></script>',
          '</html>',
          ''
        ].join('\n'),
        'utf8'
      );
      await fs.writeFile(
        path.join(repository.path, 'styles.css'),
        'body { margin: 0; font-family: system-ui, sans-serif; }\n',
        'utf8'
      );
      await fs.writeFile(
        path.join(repository.path, 'app.js'),
        'document.documentElement.dataset.seeded = "true";\n',
        'utf8'
      );
      await git(repository.path, ['add', 'index.html', 'styles.css', 'app.js']);
      await git(repository.path, ['commit', '-m', 'Seed Design canvas']);
      repository = {
        ...repository,
        headSha: (await git(repository.path, ['rev-parse', 'HEAD'])).trim(),
        checkedAt: new Date().toISOString()
      };
    }
    const created = await ctx.store.createDesignBundle({
      request: {
        brief: definition.brief,
        creationToken,
        runtimeId: 'codex',
        model: DEFAULT_AGENT_SETTINGS.model,
        reasoningEffort: DEFAULT_AGENT_SETTINGS.reasoningEffort
      },
      agentSettings: { ...DEFAULT_AGENT_SETTINGS, runtimeId: 'codex' },
      repository
    });
    if (definition.slug === 'design-starting') {
      if (!created.repository.headSha) {
        throw new Error('Seeded Design repository is missing its head commit.');
      }
      const designWorktrees = new WorktreeService(ctx.designWorktreeRoot);
      const worktreeSpec = designWorktrees.buildSpecFromBase(created.task, {
        baseRef: created.repository.branch,
        baseSha: created.repository.headSha
      });
      const iteration = await ctx.store.createIterationAndWorktree({
        task: created.task,
        ...worktreeSpec
      });
      const worktree = await designWorktrees.create(
        iteration.worktree,
        created.repository.path
      );
      await ctx.store.updateWorktree(worktree, 'WORKTREE_CREATED');
      const referenceDraft = await ctx.store.createAttachmentDraft();
      await ctx.store.stageTaskAttachment({
        draftId: referenceDraft.id,
        clientToken: 'seed-design-reference-image',
        displayName: 'release-dashboard.png',
        declaredMediaType: 'image/png',
        bytes: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64'
        )
      });
      await ctx.store.stageTaskAttachment({
        draftId: referenceDraft.id,
        clientToken: 'seed-design-reference-notes',
        displayName: 'release-notes.txt',
        declaredMediaType: 'text/plain',
        bytes: Buffer.from('Keep the dashboard calm, compact, and focused on the next action.\n')
      });
      await ctx.store.addDesignReferences({
        designId: created.task.id,
        attachmentDraftId: referenceDraft.id
      });
    }
    if (definition.outcome) {
      await ctx.store.settleDesignTurn({
        designId: created.task.id,
        turnId: created.turn.id,
        outcome: definition.outcome,
        failureReason: definition.failureReason
      });
    }
  }
}

function scenariosForSet(set: DevSeedScenarioSet): DevSeedScenarioDefinition[] {
  return set === 'all'
    ? DEV_SEED_SCENARIOS
    : DEV_SEED_SCENARIOS.filter((scenarioDefinition) => scenarioDefinition.group === set);
}

function assertValidScenarioSet(value: string): asserts value is DevSeedScenarioSet {
  if (![
    'all',
    'board',
    'agent',
    'review',
    'delivery',
    'completion',
    'workflow',
    'preview'
  ].includes(value)) {
    throw new Error(`Unknown seed scenario set: ${value}`);
  }
}

function resolveSeedPaths(options: SeedTaskMonkiDevelopmentDataOptions): SeedPaths {
  const rootDir = path.resolve(options.rootDir ?? defaultDevSeedRoot());
  return {
    rootDir,
    profileRoot: path.resolve(options.profileRoot ?? path.join(rootDir, 'profile')),
    repositoryPath: path.resolve(options.repositoryPath ?? path.join(rootDir, 'repo')),
    secondaryRepositoryPath: path.resolve(
      options.secondaryRepositoryPath ?? path.join(rootDir, 'repo-secondary')
    ),
    worktreeRoot: path.resolve(options.worktreeRoot ?? path.join(rootDir, 'worktrees')),
    previewRoot: path.resolve(options.previewRoot ?? path.join(rootDir, 'preview-runtime')),
    manifestPath: path.join(rootDir, 'manifest.json'),
    envFilePath: path.join(rootDir, 'dev-api.env')
  };
}

async function resetSeedRoot(rootDir: string): Promise<void> {
  if (!(await pathExists(rootDir))) {
    return;
  }
  const entries = await fs.readdir(rootDir);
  if (entries.length === 0) {
    await fs.rm(rootDir, { recursive: true, force: true });
    return;
  }
  const marker = path.join(rootDir, TASK_MONKI_DEV_SEED_MARKER);
  const manifest = path.join(rootDir, 'manifest.json');
  if (!(await pathExists(marker)) && !(await readExistingManifest(manifest))) {
    throw new Error(
      `Refusing to reset ${rootDir}; it is not marked as Task Monki seed-owned data.`
    );
  }
  await fs.rm(rootDir, { recursive: true, force: true });
}

async function assertEmptyOrMissing(rootDir: string): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.readdir(rootDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw error;
  }
  if (entries.length > 0) {
    throw new Error(
      `${rootDir} already contains files. Re-run with --reset if it is seed-owned data.`
    );
  }
}

async function readExistingManifest(manifestPath: string): Promise<DevSeedManifest | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as DevSeedManifest;
    return parsed.catalogVersion === TASK_MONKI_DEV_SEED_VERSION ? parsed : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    return undefined;
  }
}

async function seedScenario(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition
): Promise<SeededScenarioResult> {
  switch (definition.slug) {
    case 'external-idle':
    case 'external-review-needs-changes':
    case 'external-checkout-missing':
      return { task: (await createExternalWorkScenario(ctx, definition)).task };
    case 'board-backlog': {
      const task = await createSeedTask(ctx, definition);
      return { task: await ctx.store.transitionTask(task.id, 'BACKLOG', 'Seed backlog state') };
    }
    case 'board-ready':
      return { task: await createSeedTask(ctx, definition) };
    case 'worktree-clean': {
      const state = await createWorktreeState(ctx, definition, 'clean');
      return { task: state.task };
    }
    case 'worktree-missing':
      return { task: (await createWorktreeState(ctx, definition, 'missing')).task };
    case 'worktree-error':
      return { task: (await createWorktreeState(ctx, definition, 'error')).task };
    case 'agent-running':
      return { task: (await createAgentScenario(ctx, definition, 'running')).task };
    case 'agent-awaiting-approval':
      return { task: (await createAgentScenario(ctx, definition, 'approval')).task };
    case 'agent-awaiting-approval-warning':
      return { task: (await createAgentScenario(ctx, definition, 'approval-warning')).task };
    case 'agent-awaiting-user-input':
      return { task: (await createAgentScenario(ctx, definition, 'user-input')).task };
    case 'agent-interrupted':
      return { task: (await createAgentScenario(ctx, definition, 'interrupted')).task };
    case 'agent-failed':
      return { task: (await createAgentScenario(ctx, definition, 'failed')).task };
    case 'agent-answered':
      return { task: (await createAgentScenario(ctx, definition, 'answered')).task };
    case 'agent-runtime-lost':
      return { task: (await createAgentScenario(ctx, definition, 'runtime-lost')).task };
    case 'agent-ambiguous-mutation':
      return { task: (await createAgentScenario(ctx, definition, 'ambiguous')).task };
    case 'interaction-stale':
      return { task: (await createAgentScenario(ctx, definition, 'interaction-stale')).task };
    case 'review-not-run':
    case 'review-running':
    case 'review-passed':
    case 'review-needs-changes':
    case 'review-finding-dismissed':
    case 'review-inconclusive':
    case 'review-failed':
    case 'review-canceled':
    case 'review-stale-after-follow-up':
    case 'review-follow-up-active':
      return { task: (await createReviewScenario(ctx, definition)).task };
    case 'no-pr-git-not-inspected':
    case 'no-pr-clean':
    case 'no-pr-dirty':
    case 'no-pr-conflicted':
    case 'no-pr-unavailable':
    case 'no-pr-unknown':
    case 'no-pr-publish-in-progress':
    case 'no-pr-publish-failed-retryable':
    case 'no-pr-publish-failed-remote-newer':
    case 'delivery-branch-pushed-no-pr':
      return { task: (await createNoPrScenario(ctx, definition)).task };
    case 'delivery-draft-pr':
    case 'delivery-open-pr':
    case 'delivery-checks-pending':
    case 'delivery-checks-failed':
    case 'delivery-checks-canceled':
    case 'delivery-no-required-checks':
    case 'delivery-review-waiting':
    case 'delivery-changes-requested':
    case 'delivery-ready-to-merge':
    case 'delivery-merged':
    case 'delivery-closed-unmerged':
    case 'delivery-stale-evidence':
    case 'delivery-local-not-pushed':
    case 'delivery-not-pushed-needs-re-review':
    case 'delivery-pr-newer-commits':
    case 'delivery-branch-diverged':
      return { task: (await createDeliveryScenario(ctx, definition)).task };
    case 'completion-merged-and-verified-failing':
    case 'completion-merged-and-verified-stale':
    case 'completion-merged-and-verified-passing':
    case 'completion-manual-merged':
      return { task: (await createCompletionScenario(ctx, definition)).task };
    case 'workflow-fork-alternative':
      return createForkScenario(ctx, definition);
    case 'task-canceled': {
      const state = await createImplementedTask(ctx, definition);
      return { task: await ctx.store.transitionTask(state.task.id, 'CANCELED', 'Seed canceled state') };
    }
    case 'task-archived': {
      const state = await createImplementedTask(ctx, definition);
      return { task: await ctx.store.transitionTask(state.task.id, 'ARCHIVED', 'Seed archived state') };
    }
    default:
      throw new Error(`No seed builder registered for ${definition.slug}`);
  }
}

/** A request that a person has to be able to read to its end before the work starts. */
const LONG_REQUEST = [
  'Give each person a page where they see what a month costs them.',
  '',
  'Today the numbers stand in three places, and nobody can add them up. The page has to answer one question at a glance: is this month more or less than the last one?',
  '',
  ...['The page', 'The table', 'The file to keep', 'What stays as it is'].flatMap((part) => [
    `## ${part}`,
    '',
    ...Array.from({ length: 11 }, (_, index) => `${index + 1}. ${part}, point ${index + 1}: it works with no entry, with one entry and with a thousand entries.`),
    ''
  ]),
  'Look at the three files before you begin. The picture shows the page that people know today.'
].join('\n');

const REQUEST_PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function stageRequestFiles(ctx: SeedContext): Promise<{ attachmentDraftId: string }> {
  const draft = await ctx.store.createAttachmentDraft();
  for (const [displayName, declaredMediaType, bytes] of [
    ['page-today.png', 'image/png', Buffer.from(REQUEST_PICTURE, 'base64')],
    ['costs-november.csv', 'text/csv', Buffer.from('day,entry,amount\n2026-11-02,Hosting,41.00\n2026-11-09,Mail,12.50\n')],
    ['questions-from-support.md', 'text/markdown', Buffer.from('# What people ask\n\n- Why is this month higher?\n- Where is the bill?\n')]
  ] as const) {
    await ctx.store.stageTaskAttachment({ draftId: draft.id, clientToken: randomUUID(), displayName, declaredMediaType, bytes: new Uint8Array(bytes) });
  }
  return { attachmentDraftId: draft.id };
}

async function createSeedTask(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition,
  completionPolicy: CompletionPolicy = 'LOCAL_ACCEPTANCE'
): Promise<Task> {
  const longRequest = definition.slug === 'board-backlog';
  return ctx.store.createTask({
    ...(longRequest ? await stageRequestFiles(ctx) : {}),
    ...(['board-ready', 'agent-running', 'review-not-run'].includes(definition.slug)
      ? { agentProfile: ctx.agentProfile } : {}),
    title: `[seed:${definition.slug}] ${definition.title}`,
    prompt: longRequest ? LONG_REQUEST : [
      `Seed scenario: ${definition.slug}`,
      definition.description,
      '',
      'This task exists so agents can verify UI and workflow states without inventing local state.'
    ].join('\n'),
    repositoryId:
      longRequest ? ctx.secondaryRepositoryId : ctx.repositoryId,
    completionPolicy,
    agentSettings: DEFAULT_AGENT_SETTINGS
  });
}

async function createExternalWorkScenario(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition
): Promise<SeededTaskState> {
  const branchName = `feature/${definition.slug}`;
  const checkout = path.join(ctx.rootDir, 'external-checkouts', definition.slug);
  await fs.mkdir(path.dirname(checkout), { recursive: true });
  await git(ctx.repositoryPath, ['worktree', 'add', '-b', branchName, checkout, ctx.baseSha]);
  await fs.writeFile(path.join(checkout, 'external-feature.txt'), 'A committed change from an editor.\n');
  await git(checkout, ['add', 'external-feature.txt']);
  await git(checkout, ['commit', '-m', 'Existing external feature']);
  await fs.writeFile(path.join(checkout, 'external-notes.txt'), 'Uncommitted follow-up work.\n');
  const inspected = await inspectExistingWorktree(ctx.repositoryPath, checkout, branchName);
  const evidence = await captureExistingWorkEvidence({
    ...inspected, baseRef: 'main', baseSha: ctx.baseSha
  });
  let task = await ctx.store.importTask({
    repositoryId: ctx.repositoryId,
    worktreePath: inspected.worktreePath,
    branchName,
    baseRef: 'main',
    title: `[seed:${definition.slug}] ${definition.title}`,
    prompt: definition.description,
    agentSettings: DEFAULT_AGENT_SETTINGS
  }, evidence);
  const snapshot = await ctx.store.snapshot();
  const state: SeededTaskState = {
    task,
    worktree: snapshot.worktrees.find((record) => record.id === task.currentWorktreeId)!,
    iteration: snapshot.iterations.find((record) => record.id === task.currentIterationId)!,
    gitSnapshot: snapshot.gitSnapshots.find((record) => record.taskId === task.id)
  };
  if (definition.slug === 'external-review-needs-changes') {
    task = await ctx.store.transitionTask(task.id, 'REVIEW', 'Review imported work.');
    return createReviewScenario(ctx, { ...definition, slug: 'review-needs-changes' }, { ...state, task });
  }
  if (definition.slug === 'external-checkout-missing') {
    await git(ctx.repositoryPath, ['worktree', 'move', checkout, `${checkout}-moved`]);
    state.worktree = await ctx.store.updateWorktree(await ctx.worktrees.verify(state.worktree, ctx.repositoryPath), 'WORKTREE_VERIFIED');
  }
  return { ...state, task: await requireTask(ctx, task.id) };
}

export async function createWorktreeState(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition,
  gitState: 'none' | 'clean' | 'dirty' | 'committed' | 'missing' | 'error',
  completionPolicy: CompletionPolicy = 'LOCAL_ACCEPTANCE'
): Promise<SeededTaskState> {
  let task = await createSeedTask(ctx, definition, completionPolicy);
  const branchName = `codex/seed-${definition.slug}`;
  const { iteration, worktree } = await ctx.store.createIterationAndWorktree({
    task,
    branchName,
    worktreePath: path.join(ctx.worktreeRoot, definition.slug),
    baseRef: 'main',
    baseSha: ctx.baseSha
  });

  if (gitState === 'error') {
    const failed = await ctx.store.updateWorktree(
      {
        ...worktree,
        status: 'ERROR',
        error: 'Seeded worktree setup failure.'
      },
      'WORKTREE_FAILED'
    );
    return { task: await requireTask(ctx, task.id), iteration, worktree: failed };
  }

  const created = await ctx.worktrees.create(worktree, ctx.repositoryPath);
  let storedWorktree = await ctx.store.updateWorktree(created, 'WORKTREE_CREATED');

  if (gitState === 'missing') {
    storedWorktree = await ctx.store.updateWorktree(
      {
        ...storedWorktree,
        status: 'MISSING',
        error: 'Seeded worktree missing from disk.'
      },
      'WORKTREE_VERIFIED'
    );
    return { task: await requireTask(ctx, task.id), iteration, worktree: storedWorktree };
  }

  let gitSnapshot: GitSnapshotRecord | undefined;
  if (gitState === 'dirty') {
    await writeWorktreeFile(storedWorktree, `scenarios/${definition.slug}.txt`, 'Uncommitted seed change.\n');
    gitSnapshot = await captureGitSnapshot(ctx, storedWorktree);
  } else if (gitState === 'committed') {
    await commitWorktreeFile(storedWorktree, `scenarios/${definition.slug}.txt`, 'Committed seed change.\n');
    storedWorktree = await refreshStoredWorktree(ctx, storedWorktree);
    gitSnapshot = await captureGitSnapshot(ctx, storedWorktree);
  } else if (gitState === 'clean') {
    gitSnapshot = await captureGitSnapshot(ctx, storedWorktree);
  }

  task = await requireTask(ctx, task.id);
  return { task, iteration, worktree: storedWorktree, gitSnapshot };
}

async function createImplementedTask(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition,
  completionPolicy: CompletionPolicy = 'LOCAL_ACCEPTANCE'
): Promise<SeededTaskState> {
  const state = await createWorktreeState(ctx, definition, 'committed', completionPolicy);
  const started = await createRun(ctx, state, 'IMPLEMENTATION', `Implement ${definition.slug}.`);
  await seedActiveRunProgress(ctx, started, {
    steps: [
      { step: 'Read task context', status: 'COMPLETED' },
      { step: 'Implement seeded change', status: 'COMPLETED' },
      { step: 'Verify local state', status: 'COMPLETED' }
    ],
    message: 'Progress: Summarizing completed seed implementation.',
    explanation: 'Implementation completed.',
    verificationStatus: 'COMPLETED'
  });
  await completeRun(ctx, started, 'Seed implementation completed.', state.gitSnapshot?.id);
  await recordReadyOutcome(ctx, started, state.gitSnapshot?.id);
  return { ...state, task: await requireTask(ctx, state.task.id), run: await requireRun(ctx, started.id) };
}

async function createAgentScenario(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition,
  variant:
    | 'running'
    | 'approval'
    | 'approval-warning'
    | 'user-input'
    | 'interrupted'
    | 'failed'
    | 'answered'
    | 'runtime-lost'
    | 'ambiguous'
    | 'interaction-stale'
): Promise<SeededTaskState> {
  const state = await createWorktreeState(ctx, definition, 'dirty');
  const run = await createRun(ctx, state, 'IMPLEMENTATION', `Exercise ${definition.slug}.`);
  if (variant === 'running') {
    await seedActiveRunProgress(ctx, run);
    return { ...state, task: await requireTask(ctx, state.task.id), run: await requireRun(ctx, run.id) };
  }
  if (
    variant === 'approval' ||
    variant === 'approval-warning' ||
    variant === 'user-input' ||
    variant === 'interaction-stale'
  ) {
    const request = await createInteraction(
      ctx,
      run,
      variant === 'user-input' ? 'USER_INPUT' : 'COMMAND_APPROVAL',
      // The main checkout is outside the task worktree, which policy flags.
      variant === 'approval-warning' ? { commandCwd: ctx.repositoryPath } : {}
    );
    if (variant !== 'interaction-stale') {
      await seedActiveRunProgress(ctx, await requireRun(ctx, run.id), {
        steps: [
          { step: 'Prepare interaction request', status: 'COMPLETED' },
          { step: 'Wait for user response', status: 'IN_PROGRESS' },
          { step: 'Continue implementation', status: 'PENDING' }
        ],
        message: 'Progress: Waiting for the interaction response before continuing implementation.',
        verificationStatus: 'COMPLETED'
      });
    }
    if (variant === 'interaction-stale') {
      await ctx.taskRuntime.transitionInteractionRequest(
        request.id,
        'PENDING',
        {
          status: 'STALE',
          resolvedAt: new Date().toISOString()
        },
        `seed-interaction-stale:${request.id}`
      );
    }
    return { ...state, task: await requireTask(ctx, state.task.id), run: await requireRun(ctx, run.id) };
  }
  if (variant === 'interrupted') {
    await appendRunEvent(ctx, run, 'CANCEL_REQUESTED', { reason: 'Seeded interruption request.' }, 'ui');
    await appendRunEvent(ctx, run, 'AGENT_RUN_INTERRUPTED', { terminalReason: 'Seeded interruption.' });
  } else if (variant === 'failed') {
    await appendRunEvent(ctx, run, 'AGENT_RUN_FAILED', {
      error: 'Seeded provider process exited with a definitive failure.'
    });
  } else if (variant === 'answered') {
    await completeRun(ctx, run, 'The panel reads the plan of the current turn. No file has to change for that.', state.gitSnapshot?.id);
  } else if (variant === 'runtime-lost') {
    await appendRunEvent(ctx, run, 'AGENT_RUNTIME_LOST', { reason: 'Seeded runtime loss.' });
  } else {
    await appendRunEvent(ctx, run, 'AGENT_MUTATION_AMBIGUOUS', {
      reason: 'Seeded provider mutation could not be confirmed.'
    });
  }
  return { ...state, task: await requireTask(ctx, state.task.id), run: await requireRun(ctx, run.id) };
}

async function seedActiveRunProgress(
  ctx: SeedContext,
  run: RunRecord,
  input: {
    steps?: Array<{ step: string; status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' }>;
    message?: string;
    explanation?: string;
    verificationStatus?: 'IN_PROGRESS' | 'COMPLETED';
  } = {}
): Promise<void> {
  const steps = input.steps ?? [
    { step: 'Read task context', status: 'COMPLETED' },
    { step: 'Update overview progress panel', status: 'IN_PROGRESS' },
    { step: 'Verify seeded UI state', status: 'PENDING' }
  ];
  const message =
    input.message ??
    'Progress: Updated the overview panel and will verify the seeded UI next.';
  await ctx.taskRuntime.recordAgentPlanRevision(
    {
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      sessionId: run.sessionId,
      runtimeId: 'codex',
      explanation: input.explanation ?? 'Implementation is in progress.',
      steps,
      rawMessage: await rawMessage(ctx, 'INBOUND', {
        type: 'turn/plan/updated',
        runId: run.id
      })
    },
    `seed-plan:${run.id}`
  );
  await seedCommandExecution(ctx, run, {
    suffix: 'read',
    status: 'COMPLETED',
    command: "sed -n '1,80p' src/renderer/ui/TaskDetail.tsx",
    commandActions: [
      {
        type: 'read',
        command: "sed -n '1,80p' src/renderer/ui/TaskDetail.tsx",
        name: 'TaskDetail.tsx',
        path: `${ctx.repositoryPath}/src/renderer/ui/TaskDetail.tsx`
      }
    ],
    aggregatedOutput: Array.from({ length: 12 }, (_, index) => `seed overview line ${index + 1}`).join('\n'),
    durationMs: 180
  });
  await seedFileChange(ctx, run);
  await seedCommandExecution(ctx, run, {
    suffix: 'verify',
    status: input.verificationStatus ?? 'IN_PROGRESS',
    command: 'npm run typecheck',
    commandActions: [{ type: 'unknown', command: 'npm run typecheck' }],
    durationMs: input.verificationStatus === 'COMPLETED' ? 320 : null
  });
  await seedAgentMessage(ctx, run, message);
}

export async function seedCommandExecution(
  ctx: SeedContext,
  run: RunRecord,
  input: {
    suffix: string;
    status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
    command: string;
    commandActions: Array<Record<string, unknown>>;
    aggregatedOutput?: string;
    durationMs?: number | null;
  }
): Promise<void> {
  await ctx.taskRuntime.upsertAgentItem({
    taskId: run.taskId,
    iterationId: run.iterationId,
    runId: run.id,
    sessionId: run.sessionId,
    providerItemId: `seed-command-${input.suffix}-${run.id}`,
    type: 'COMMAND_EXECUTION',
    status: input.status,
    payload: {
      type: 'commandExecution',
      id: `seed-command-${input.suffix}-${run.id}`,
      command: input.command,
      cwd: ctx.repositoryPath,
      commandActions: input.commandActions,
      aggregatedOutput: input.aggregatedOutput ?? null,
      exitCode: input.status === 'FAILED' ? 1 : input.status === 'COMPLETED' ? 0 : null,
      durationMs: input.durationMs ?? null
    },
    rawMessage: await rawMessage(ctx, 'INBOUND', {
      type: 'item/commandExecution',
      runId: run.id
    }),
    providerStartedAt: new Date().toISOString(),
    providerCompletedAt: input.status === 'IN_PROGRESS' ? undefined : new Date().toISOString()
  }, `seed-item:command:${input.suffix}:${run.id}`);
}

async function seedFileChange(ctx: SeedContext, run: RunRecord): Promise<void> {
  await ctx.taskRuntime.upsertAgentItem({
    taskId: run.taskId,
    iterationId: run.iterationId,
    runId: run.id,
    sessionId: run.sessionId,
    providerItemId: `seed-file-change-${run.id}`,
    type: 'FILE_CHANGE',
    status: 'COMPLETED',
    payload: {
      type: 'fileChange',
      id: `seed-file-change-${run.id}`,
      changes: [
        {
          path: 'src/renderer/model/runProgress.ts',
          kind: { type: 'update', move_path: null },
          diff: [
            '--- a/src/renderer/model/runProgress.ts',
            '+++ b/src/renderer/model/runProgress.ts',
            '-export const oldActivity = true;',
            '+export const activityTail = true;',
            '+export const activityMetrics = true;'
          ].join('\n')
        }
      ]
    },
    rawMessage: await rawMessage(ctx, 'INBOUND', {
      type: 'item/fileChange',
      runId: run.id
    }),
    providerStartedAt: new Date().toISOString(),
    providerCompletedAt: new Date().toISOString()
  }, `seed-item:file-change:${run.id}`);
}

async function seedAgentMessage(
  ctx: SeedContext,
  run: RunRecord,
  message: string,
  suffix = 'progress'
): Promise<void> {
  await ctx.taskRuntime.upsertAgentItem({
    taskId: run.taskId,
    iterationId: run.iterationId,
    runId: run.id,
    sessionId: run.sessionId,
    providerItemId: `seed-${suffix}-${run.id}`,
    type: 'AGENT_MESSAGE',
    status: 'COMPLETED',
    payload: {
      type: 'agentMessage',
      id: `seed-${suffix}-${run.id}`,
      text: message
    },
    rawMessage: await rawMessage(ctx, 'INBOUND', {
      type: 'item/agentMessage',
      runId: run.id
    }),
    providerCompletedAt: new Date().toISOString()
  }, `seed-item:message:${suffix}:${run.id}`);
}

async function createReviewScenario(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition,
  importedState?: SeededTaskState
): Promise<SeededTaskState> {
  const state = importedState ?? await createImplementedTask(ctx, definition);
  if (definition.slug === 'review-not-run') {
    return { ...state, task: await requireTask(ctx, state.task.id) };
  }

  const review = await createRun(ctx, state, 'REVIEW', `Review ${definition.slug}.`, {
    role: 'REVIEW',
    continuedFromRunId: state.run?.id,
    beforeGitSnapshotId: state.gitSnapshot?.id
  });
  if (definition.slug === 'review-running') {
    await seedCommandExecution(ctx, review, {
      suffix: 'review-search',
      status: 'COMPLETED',
      command: 'rg review src/renderer',
      commandActions: [
        { type: 'search', query: 'review', path: 'src/renderer' }
      ],
      durationMs: 90
    });
    return { ...state, task: await requireTask(ctx, state.task.id), run: review };
  }

  if (definition.slug === 'review-failed') {
    const artifact = await ctx.taskRuntime.writeFinalArtifact(
      state.task.id,
      review.id,
      'Seed review failed.',
      `seed-final-artifact:${review.id}`
    );
    await appendRunEvent(ctx, review, 'AGENT_RUN_FAILED', {
      error: 'Seeded review failure.',
      finalArtifactId: artifact.id
    });
    return { ...state, task: await requireTask(ctx, state.task.id), run: await requireRun(ctx, review.id) };
  }

  if (definition.slug === 'review-canceled') {
    await appendRunEvent(ctx, review, 'CANCEL_REQUESTED', { reason: 'Seeded review cancellation.' }, 'ui');
    await appendRunEvent(ctx, review, 'AGENT_RUN_INTERRUPTED', {
      terminalReason: 'Seeded review cancellation.'
    });
    return { ...state, task: await requireTask(ctx, state.task.id), run: await requireRun(ctx, review.id) };
  }

  if (definition.slug === 'review-finding-dismissed') {
    return createReviewFindingDismissedScenario(ctx, state);
  }

  const result = reviewResultFor(definition.slug);
  const finalMessage =
    definition.slug === 'review-needs-changes'
      ? [
          result.summary,
          '',
          'This intentionally long retained review exercises display excerpt authority.',
          'Seeded retained review detail. '.repeat(6_000)
        ].join('\n')
      : result.summary;
  await completeRun(ctx, review, finalMessage, state.gitSnapshot?.id, {
    agentReviewResult: result
  });

  if (
    definition.slug === 'review-stale-after-follow-up' ||
    definition.slug === 'review-follow-up-active'
  ) {
    const followUp = await createRun(ctx, { ...state, task: await requireTask(ctx, state.task.id) }, 'FOLLOW_UP', 'Apply review feedback.');
    // The follow-up changes the diff; that, not the turn starting, makes the review stale.
    const changed = await recordSyntheticGitSnapshot(ctx, state, {
      dirtyFingerprint: `${state.gitSnapshot?.dirtyFingerprint ?? 'seed'}:follow-up`
    });
    if (definition.slug === 'review-stale-after-follow-up') {
      await completeRun(ctx, followUp, 'Seed follow-up completed.', changed.id);
      await recordReadyOutcome(ctx, followUp, changed.id);
    }
  }

  return { ...state, task: await requireTask(ctx, state.task.id), run: await requireRun(ctx, review.id) };
}

const SEED_RATE_LIMIT_SOURCE = [
  "import type { RequestHandler } from 'express';",
  "import { fresh, refill, msUntilNextToken, type Limits } from './tokens';",
  '',
  'const buckets = new Map<string, ReturnType<typeof fresh>>();',
  '',
  'export function rateLimit(options: Limits): RequestHandler {',
  '  return (req, res, next) => {',
  "    const key = req.header('x-api-key');",
  '    if (!key) return next();',
  '    const now = Date.now();',
  '    const bucket = buckets.get(key) ?? fresh(options, now);',
  '    const updated = refill(bucket, options, now);',
  '    buckets.set(key, updated);',
  '    if (updated.tokens >= 1) {',
  '      updated.tokens -= 1;',
  '      return next();',
  '    }',
  '    res.status(429);',
  "    res.setHeader('Retry-After', String(msUntilNextToken(updated, options)));",
  "    res.json({ error: 'rate_limited' });",
  '  };',
  '}',
  ''
].join('\n');

/**
 * A review whose findings sit on real diff lines, one of which the person
 * dismissed with its reason and a note.
 */
async function createReviewFindingDismissedScenario(ctx: SeedContext, state: SeededTaskState): Promise<SeededTaskState> {
  await writeWorktreeFile(state.worktree, 'src/middleware/rateLimit.ts', SEED_RATE_LIMIT_SOURCE);
  const gitSnapshot = await captureGitSnapshot(ctx, state.worktree);
  const review = await createRun(ctx, { ...state, gitSnapshot }, 'REVIEW', 'Review review-finding-dismissed.', {
    role: 'REVIEW',
    continuedFromRunId: state.run?.id,
    beforeGitSnapshotId: gitSnapshot.id
  });
  const result: AgentReviewResult = {
    schemaVersion: 'agent-review/v1',
    verdict: 'NEEDS_CHANGES',
    summary: 'The limiter keeps its buckets in process memory, so replicas each allow the full rate.',
    findings: [
      {
        id: 'limiter-per-process', severity: 'MAJOR', title: 'Limiter state is per process',
        explanation: 'Buckets live in process memory, so each of the four API replicas allows its own 60 requests a minute.',
        path: 'src/middleware/rateLimit.ts', line: 11, endLine: 13,
        recommendation: 'Keep buckets in the shared Redis client with a one-window expiry.'
      },
      {
        id: 'retry-after-ms', severity: 'MINOR', title: 'Retry-After is in milliseconds',
        explanation: 'The header expects seconds; msUntilNextToken looks like it returns milliseconds.',
        path: 'src/middleware/rateLimit.ts', line: 19
      },
      {
        id: 'missing-key-test', severity: 'MINOR', title: 'No test for a missing API key',
        explanation: 'Nothing checks that a request without a key passes through.',
        path: 'src/middleware/rateLimit.ts', line: 9
      }
    ]
  };
  await completeRun(ctx, review, result.summary, gitSnapshot.id, { agentReviewResult: result });

  await ctx.store.recordReviewFindingDecision(state.task.id, () => (
    { id: randomUUID(), reviewRunId: review.id, findingId: 'missing-key-test', kind: 'DISMISS', dismissReason: 'ACCEPTED',
      note: 'Covered by the auth tests', createdAt: new Date().toISOString() }
  ));
  return { ...state, gitSnapshot, task: await requireTask(ctx, state.task.id), run: await requireRun(ctx, review.id) };
}

async function createNoPrScenario(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition
): Promise<SeededTaskState> {
  const gitState =
    definition.slug === 'no-pr-git-not-inspected' ? 'none'
    : definition.slug === 'no-pr-clean' ? 'clean'
    : definition.slug === 'no-pr-dirty' ? 'dirty'
    : 'committed';
  const state = await createWorktreeState(ctx, definition, gitState);
  if (definition.slug === 'no-pr-conflicted') {
    await recordSyntheticGitSnapshot(ctx, state, { status: 'CONFLICTED', conflictedCount: 2 });
  } else if (definition.slug === 'no-pr-unavailable') {
    await recordSyntheticGitSnapshot(ctx, state, { status: 'UNAVAILABLE' });
  } else if (definition.slug === 'no-pr-unknown') {
    await recordSyntheticGitSnapshot(ctx, state, { status: 'UNKNOWN' });
  } else if (definition.slug === 'no-pr-publish-failed-retryable') {
    await recordBranchPublication(ctx, state, 'FAILED', 'GitHub authentication required.');
  } else if (definition.slug === 'no-pr-publish-failed-remote-newer') {
    await recordBranchPublication(
      ctx,
      state,
      'FAILED',
      'Remote branch has newer commits'
    );
  } else if (definition.slug === 'no-pr-publish-in-progress') {
    await recordBranchPublication(ctx, state, 'PUSHING');
  } else if (definition.slug === 'delivery-branch-pushed-no-pr') {
    await recordBranchPublication(ctx, state, 'PUSHED');
  }
  return { ...state, task: await requireTask(ctx, state.task.id) };
}

async function createDeliveryScenario(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition
): Promise<SeededTaskState> {
  const state =
    definition.slug === 'delivery-pr-newer-commits'
      ? await createWorktreeState(ctx, definition, 'clean')
      : await createImplementedTask(ctx, definition);
  const task = await requireTask(ctx, state.task.id);
  const headSha = state.gitSnapshot?.headSha ?? ctx.baseSha;
  await recordBranchPublication(ctx, state, 'PUSHED', undefined, headSha);
  if (definition.slug !== 'delivery-pr-newer-commits') await recordPushedGitSnapshot(ctx, state, headSha);

  if (definition.slug === 'delivery-local-not-pushed' || definition.slug === 'delivery-not-pushed-needs-re-review') {
    await recordPr(ctx, state, { pullRequestStatus: 'OPEN_READY', headSha });
    await writeWorktreeFile(state.worktree, `scenarios/${definition.slug}-local.txt`, 'Local change after PR.\n');
    const changed = { ...state, gitSnapshot: await captureGitSnapshot(ctx, state.worktree), task: await requireTask(ctx, task.id) };
    return definition.slug === 'delivery-local-not-pushed' ? changed
      : createReviewScenario(ctx, { ...definition, slug: 'review-stale-after-follow-up' }, changed);
  }

  if (definition.slug === 'delivery-pr-newer-commits') {
    await recordPr(ctx, state, {
      pullRequestStatus: 'OPEN_READY',
      headSha: 'seed-remote-pr-head'
    });
    return { ...state, task: await requireTask(ctx, task.id) };
  }

  if (definition.slug === 'delivery-branch-diverged') {
    await recordSyntheticGitSnapshot(ctx, state, {
      status: 'DIVERGED',
      aheadCount: 1,
      behindCount: 1
    });
    await recordPr(ctx, state, { pullRequestStatus: 'OPEN_READY', headSha });
    return { ...state, task: await requireTask(ctx, task.id) };
  }

  const prOptions = deliveryPrOptions(definition.slug, headSha);
  await recordPr(ctx, state, prOptions);
  return { ...state, task: await requireTask(ctx, task.id) };
}

async function createCompletionScenario(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition
): Promise<SeededTaskState> {
  const completionPolicy: CompletionPolicy =
    definition.slug === 'completion-manual-merged' ? 'MANUAL' : 'MERGED_AND_VERIFIED';
  const state = await createImplementedTask(ctx, definition, completionPolicy);
  const headSha = state.gitSnapshot?.headSha ?? ctx.baseSha;
  await recordBranchPublication(ctx, state, 'PUSHED', undefined, headSha);
  // Nothing the pull request lacks, so the merge's completion policy alone decides the task.
  await recordPushedGitSnapshot(ctx, state, headSha);
  const ciStatus: CiChecksStatus =
    definition.slug === 'completion-merged-and-verified-passing'
      ? 'PASSING'
      : definition.slug === 'completion-merged-and-verified-stale'
        ? 'STALE'
        : 'FAILING';
  await recordPr(ctx, state, {
    pullRequestStatus: 'MERGED',
    state: 'MERGED',
    headSha,
    ciStatus,
    reviewStatus: 'APPROVED',
    mergeStatus: 'MERGED',
    mergedAt: new Date().toISOString(),
    checkDetails:
      ciStatus === 'FAILING'
        ? [{ name: 'seed-verification', status: 'failed', workflow: 'CI' }]
        : []
  });
  return { ...state, task: await requireTask(ctx, state.task.id) };
}

async function createForkScenario(
  ctx: SeedContext,
  definition: DevSeedScenarioDefinition
): Promise<SeededScenarioResult> {
  const source = await createImplementedTask(ctx, definition);
  if (!source.run) {
    throw new Error('Fork seed source run was not created.');
  }
  const alternative = await ctx.store.createForkedAlternativeTask({
    title: `[seed:${definition.slug}:alternative] Alternative approach`,
    prompt: 'Seeded fork alternative for UI coverage.',
    repositoryId: ctx.repositoryId,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    sourceTaskId: source.task.id,
    sourceRunId: source.run.id
  });
  return { task: await requireTask(ctx, source.task.id), relatedTaskIds: [alternative.id] };
}

function deliveryPrOptions(slug: string, headSha: string): RecordPrOptions {
  switch (slug) {
    case 'delivery-draft-pr':
      return { pullRequestStatus: 'OPEN_DRAFT', isDraft: true, headSha };
    case 'delivery-checks-pending':
      return {
        pullRequestStatus: 'OPEN_READY',
        headSha,
        ciStatus: 'PENDING',
        passingCount: 1,
        pendingCount: 2
      };
    case 'delivery-checks-failed':
      return {
        pullRequestStatus: 'OPEN_READY',
        headSha,
        ciStatus: 'FAILING',
        passingCount: 2,
        failingCount: 1,
        checkDetails: [
          {
            name: 'lint-and-test',
            status: 'failed',
            workflow: 'CI',
            link: 'https://github.com/example/task-monki/actions/runs/seed-failed',
            event: 'pull_request'
          },
          { name: 'typecheck', status: 'passed', workflow: 'CI' }
        ]
      };
    case 'delivery-checks-canceled':
      return {
        pullRequestStatus: 'OPEN_READY',
        headSha,
        ciStatus: 'CANCELED',
        canceledCount: 1,
        checkDetails: [{ name: 'e2e', status: 'canceled', workflow: 'CI' }]
      };
    case 'delivery-no-required-checks':
      return {
        pullRequestStatus: 'OPEN_READY',
        headSha,
        ciStatus: 'NO_CHECKS',
        totalCount: 2,
        skippedCount: 2,
        checkDetails: [
          { name: 'docs-only', status: 'skipped', workflow: 'CI' },
          { name: 'optional-preview', status: 'skipped', workflow: 'Preview' }
        ]
      };
    case 'delivery-review-waiting':
      return { pullRequestStatus: 'OPEN_READY', headSha, reviewStatus: 'REQUESTED' };
    case 'delivery-changes-requested':
      return { pullRequestStatus: 'OPEN_READY', headSha, reviewStatus: 'CHANGES_REQUESTED', comments: [
        { author: 'alice', line: 1, body: 'This line says what changed, and not why. Can you say why?' },
        { author: 'bob', line: 1, body: 'Please also keep the old name for one more release.' }
      ] };
    case 'delivery-ready-to-merge':
      return {
        pullRequestStatus: 'OPEN_READY',
        headSha,
        ciStatus: 'PASSING',
        passingCount: 3,
        reviewStatus: 'APPROVED',
        mergeStatus: 'MERGEABLE'
      };
    case 'delivery-merged':
      return {
        pullRequestStatus: 'MERGED',
        state: 'MERGED',
        headSha,
        ciStatus: 'PASSING',
        passingCount: 3,
        reviewStatus: 'APPROVED',
        mergeStatus: 'MERGED',
        mergedAt: new Date().toISOString()
      };
    case 'delivery-closed-unmerged':
      return {
        pullRequestStatus: 'CLOSED_UNMERGED',
        state: 'CLOSED',
        headSha,
        mergeStatus: 'CLOSED_UNMERGED'
      };
    case 'delivery-stale-evidence':
      return {
        pullRequestStatus: 'OPEN_READY',
        headSha: 'seed-new-pr-head',
        ciHeadSha: 'seed-old-ci-head',
        ciStatus: 'PASSING',
        passingCount: 2
      };
    default:
      return { pullRequestStatus: 'OPEN_READY', headSha };
  }
}

export async function createRun(
  ctx: SeedContext,
  state: SeededTaskState,
  mode: AgentRunMode,
  prompt: string,
  options: {
    role?: 'PRIMARY' | 'REVIEW';
    chatId?: string;
    continuedFromRunId?: string;
    beforeGitSnapshotId?: string;
  } = {}
): Promise<RunRecord> {
  const task = await requireTask(ctx, state.task.id);
  const sessionId = randomUUID();
  const sessionOperationId = `seed-session:${sessionId}`;
  const requestedSettings = {
    ...DEFAULT_AGENT_SETTINGS,
    runtimeId: 'codex'
  };
  const permissionProfileHash = createHash('sha256')
    .update(
      JSON.stringify({
        sessionId,
        primaryCwd: state.worktree.worktreePath,
        requestedSettings
      })
    )
    .digest('hex');
  let session = await ctx.taskRuntime.createTaskSession({
    id: sessionId,
    taskId: task.id,
    iterationId: state.iteration.id,
    worktreeId: state.worktree.id,
    worktreePath: state.worktree.worktreePath,
    runtimeId: 'codex',
    role: options.role ?? (mode === 'REVIEW' ? 'REVIEW' : 'PRIMARY'),
    requestedSettings,
    executionContext: {
      attestation: { status: 'ATTESTED' },
      repositoryAccess: 'WRITE',
      primaryCwd: state.worktree.worktreePath,
      readRoots: [
        {
          canonicalPath: state.worktree.worktreePath,
          kind: 'WORKTREE',
          entityId: state.worktree.id
        }
      ],
      managedAttachments: [],
      permissionProfileHash,
      modelSettings: requestedSettings,
      externalTools: {
        network: false,
        webSearch: 'disabled',
        mcpServers: false,
        apps: false,
        dynamicTools: false
      },
      clientOperationId: sessionOperationId
    },
    operationId: sessionOperationId
  });
  await ctx.store.recordAgentSessionCreated(session);
  session = await ctx.taskRuntime.updateAgentSession(
    session.id,
    {
      providerSessionId: `seed-thread-${state.task.id.slice(0, 8)}-${ctx.turnCounter + 1}`,
      providerSessionTreeId: `seed-tree-${state.task.id.slice(0, 8)}`,
      status: 'ACTIVE',
      materialized: true,
      lastAttachedAt: new Date().toISOString()
    },
    `seed-session-materialized:${session.id}`
  );
  let run = await ctx.taskRuntime.createTaskRun({
    id: randomUUID(),
    taskId: task.id,
    iterationId: state.iteration.id,
    worktreeId: state.worktree.id,
    sessionId: session.id,
    mode,
    prompt,
    chatId: options.chatId,
    continuedFromRunId: options.continuedFromRunId,
    beforeGitSnapshotId: options.beforeGitSnapshotId,
    requestedSettings,
    reviewTarget: mode === 'REVIEW' ? { type: 'UNCOMMITTED_CHANGES' } : undefined,
    operationId: `seed-run:${session.id}`
  });
  await ctx.store.recordAgentRunStarted(run);
  ctx.turnCounter += 1;
  run = await ctx.taskRuntime.updateRun(
    run.id,
    {
      serverInstanceId: ctx.serverInstanceId,
      status: 'STARTING',
      lastEventAt: new Date().toISOString()
    },
    `seed-run-starting:${run.id}`
  );
  run = await ctx.taskRuntime.updateRun(
    run.id,
    {
      providerTurnId: `seed-turn-${ctx.turnCounter}`,
      status: 'RUNNING',
      lastEventAt: new Date().toISOString()
    },
    `seed-run-running:${run.id}`
  );
  await appendRunEvent(ctx, run, 'AGENT_ACTIVITY_RECEIVED', { eventType: 'turn/started' });
  return requireRun(ctx, run.id);
}

export async function completeRun(
  ctx: SeedContext,
  run: RunRecord,
  finalMessage: string,
  afterGitSnapshotId?: string,
  extraPayload: Record<string, unknown> = {}
): Promise<void> {
  const finalArtifact = await ctx.taskRuntime.writeFinalArtifact(
    run.taskId,
    run.id,
    finalMessage,
    `seed-final-artifact:${run.id}`
  );
  await ctx.taskRuntime.updateRun(
    run.id,
    {
      afterGitSnapshotId,
      finalArtifactId: finalArtifact.id,
      finalMessage
    },
    `seed-run-final:${run.id}`
  );
  await appendRunEvent(ctx, run, 'AGENT_RUN_COMPLETED', {
    terminalStatus: 'completed',
    finalArtifactId: finalArtifact.id,
    ...extraPayload
  });
}

/** Task Monki's Git outcome of a seeded completed turn that changed the worktree: it enters Review. */
export async function recordReadyOutcome(ctx: SeedContext, run: RunRecord, afterGitSnapshotId: string | undefined): Promise<void> {
  await appendRunEvent(ctx, run, 'IMPLEMENTATION_OUTCOME_READY', {
    ...(afterGitSnapshotId ? { afterGitSnapshotId } : {}),
    turnChanged: true
  }, 'git');
}

export async function createInteraction(
  ctx: SeedContext,
  run: RunRecord,
  type: InteractionRequestType,
  options: { commandCwd?: string } = {}
): Promise<InteractionRequestRecord> {
  const requestRawMessage = await rawMessage(ctx, 'INBOUND', { type, runId: run.id });
  const providerRequestId = `seed-request-${++ctx.protocolCounter}`;
  const session = await ctx.taskRuntime.getAgentSession(run.sessionId);
  if (!session) {
    throw new Error(`Seed run ${run.id} has no agent session.`);
  }
  const request: AgentInteractionRequestPayload =
    type === 'USER_INPUT'
      ? {
        questions: [
          {
            id: 'seed_choice',
            header: 'Choice',
            question: 'Choose how the seeded task should proceed.',
            isOther: true,
            isSecret: false,
            options: [
              { label: 'Proceed', description: 'Continue the seeded flow.' },
              { label: 'Pause', description: 'Leave the seeded flow paused.' }
            ]
          },
          {
            id: 'seed_checks',
            header: 'Checks',
            question: 'Which checks should run before the agent hands this task back for review?',
            isOther: true,
            isSecret: false,
            allowsMultiple: true,
            options: [
              { label: 'Focused tests', description: 'Check the affected behavior.' },
              { label: 'Desktop walkthrough', description: 'Exercise keyboard navigation, long answers, and recovery in the running desktop app.' }
            ]
          },
          {
            id: 'seed_detail',
            header: 'Details',
            question: 'What should the agent preserve while it continues?',
            isOther: false,
            isSecret: false
          }
        ],
        autoResolutionMs: 120_000
        }
      : {
        startedAtMs: Date.now(),
        approvalId: `seed-approval-${ctx.protocolCounter}`,
        reason: 'Seeded command approval.',
        command: 'npm test',
        cwd: options.commandCwd ?? session.worktreePath,
        commandActions: [{ type: 'unknown', command: 'npm test' }]
        };
  // Allowed actions and warnings come from the policy a live provider request
  // passes through, so a seeded request can never offer what production cannot.
  const policy = buildInteractionPolicy({ type, request, session, run });
  const interaction = await ctx.taskRuntime.createInteractionRequest(
    {
      runtimeId: run.runtimeId,
      serverInstanceId: ctx.serverInstanceId,
      providerRequestId,
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      sessionId: run.sessionId,
      providerTurnId: run.providerTurnId,
      type,
      request,
      allowedActions: policy.allowedActions,
      policyWarnings: policy.warnings,
      requestRawMessage
    },
    `seed-interaction:${providerRequestId}`
  );
  return interaction;
}

export async function appendRunEvent(
  ctx: SeedContext,
  run: RunRecord,
  type: Extract<
    DomainEvent['type'],
    | 'AGENT_ACTIVITY_RECEIVED'
    | 'AGENT_RUN_COMPLETED'
    | 'AGENT_RUN_FAILED'
    | 'AGENT_RUN_INTERRUPTED'
    | 'IMPLEMENTATION_OUTCOME_READY'
    | 'AGENT_MUTATION_AMBIGUOUS'
    | 'AGENT_RUNTIME_LOST'
    | 'CANCEL_REQUESTED'
  >,
  payload: Record<string, unknown>,
  source: DomainEvent['source'] = 'provider'
): Promise<void> {
  const event = createDomainEvent({
      type,
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      agentSessionId: run.sessionId,
      serverInstanceId: ctx.serverInstanceId,
      source,
      payload
    });
  await ctx.taskRuntime.applyTaskRuntimeEvent(
    event,
    `seed-run-event:${run.id}:${type}:${event.id}`
  );
}

async function captureGitSnapshot(
  ctx: SeedContext,
  worktree: WorktreeRecord
): Promise<GitSnapshotRecord> {
  return ctx.store.recordGitSnapshot(
    await inspectGitSnapshot(worktree),
    await buildDiffEvidence(worktree)
  );
}

async function recordSyntheticGitSnapshot(
  ctx: SeedContext,
  state: SeededTaskState,
  overrides: Partial<Omit<GitSnapshotRecord, 'id' | 'capturedAt' | 'diffArtifactId'>>
): Promise<GitSnapshotRecord> {
  const base = state.gitSnapshot
    ? stripGeneratedGitFields(state.gitSnapshot)
    : await inspectGitSnapshot(state.worktree);
  return ctx.store.recordGitSnapshot(
    {
      ...base,
      ...overrides,
      taskId: state.task.id,
      iterationId: state.iteration.id,
      worktreeId: state.worktree.id,
      worktreePath: state.worktree.worktreePath
    },
    [
      '# Synthetic seed Git evidence',
      '',
      `Scenario task: ${state.task.title}`,
      `Status: ${overrides.status ?? base.status}`,
      ''
    ].join('\n')
  );
}

/** The worktree as Task Monki observes it after a push: its head published, nothing left in it. */
function recordPushedGitSnapshot(ctx: SeedContext, state: SeededTaskState, headSha: string): Promise<GitSnapshotRecord> {
  return recordSyntheticGitSnapshot(ctx, state, {
    headSha, upstreamSha: headSha, status: 'PUSHED', aheadCount: 0, behindCount: 0, stagedCount: 0, unstagedCount: 0,
    untrackedCount: 0, conflictedCount: 0, workingDiffFileCount: 0, dirtyFingerprint: 'pushed'
  });
}

function stripGeneratedGitFields(
  snapshot: GitSnapshotRecord
): Omit<GitSnapshotRecord, 'id' | 'capturedAt' | 'diffArtifactId'> {
  const { id: _id, capturedAt: _capturedAt, diffArtifactId: _diffArtifactId, ...record } = snapshot;
  return record;
}

export async function recordBranchPublication(
  ctx: SeedContext,
  state: SeededTaskState,
  status: BranchPublicationStatus,
  error?: string,
  headSha = state.gitSnapshot?.headSha
): Promise<void> {
  await ctx.store.recordBranchPublication({
    taskId: state.task.id,
    iterationId: state.iteration.id,
    worktreeId: state.worktree.id,
    remoteName: 'origin',
    branchName: state.worktree.branchName,
    remoteRef: `origin/${state.worktree.branchName}`,
    headSha,
    status,
    error
  });
}

export interface RecordPrOptions {
  pullRequestStatus: PullRequestStatus;
  state?: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft?: boolean;
  headSha?: string;
  ciHeadSha?: string;
  ciStatus?: CiChecksStatus;
  requiredStatus?: CiChecksStatus;
  totalCount?: number;
  pendingCount?: number;
  passingCount?: number;
  failingCount?: number;
  skippedCount?: number;
  canceledCount?: number;
  checkDetails?: GitHubCheckDetailRecord[];
  reviewStatus?: ReviewStatus;
  mergeStatus?: MergeStatus;
  mergedAt?: string | null;
  /** Threads that nobody resolved, on a line of the scenario's file. */
  comments?: ReadonlyArray<{ author: string; line: number; body: string }>;
}

export async function recordPr(
  ctx: SeedContext,
  state: SeededTaskState,
  options: RecordPrOptions
): Promise<void> {
  const number = ++ctx.prCounter;
  const headSha = options.headSha ?? state.gitSnapshot?.headSha ?? ctx.baseSha;
  const ciHeadSha = options.ciHeadSha ?? headSha;
  const ciStatus = options.ciStatus ?? 'NOT_APPLICABLE';
  const totalCount = totalCheckCount(options);
  await ctx.store.recordGitHubPreflight({
    taskId: state.task.id,
    iterationId: state.iteration.id,
    worktreeId: state.worktree.id,
    remoteName: 'origin',
    remoteUrl: path.join(ctx.rootDir, 'remote.git'),
    host: 'github.com',
    owner: 'example',
    repo: 'task-monki-seed',
    status: 'READY'
  });
  await ctx.store.recordPullRequestSync({
    pullRequest: {
      taskId: state.task.id,
      iterationId: state.iteration.id,
      worktreeId: state.worktree.id,
      number,
      url: `https://github.com/example/task-monki-seed/pull/${number}`,
      status: options.pullRequestStatus,
      state:
        options.state ??
        (options.pullRequestStatus === 'MERGED'
          ? 'MERGED'
          : options.pullRequestStatus === 'CLOSED_UNMERGED'
            ? 'CLOSED'
            : 'OPEN'),
      isDraft: options.isDraft ?? options.pullRequestStatus === 'OPEN_DRAFT',
      headRefName: state.worktree.branchName,
      headRefOid: headSha,
      baseRefName: 'main',
      mergedAt: options.mergedAt,
      title: state.task.title.replace(/^\[seed:[^\]]+\]\s*/, '')
    },
    ci: {
      taskId: state.task.id,
      iterationId: state.iteration.id,
      worktreeId: state.worktree.id,
      pullRequestNumber: number,
      headSha: ciHeadSha,
      status: ciStatus,
      requiredStatus: options.requiredStatus ?? ciStatus,
      totalCount,
      pendingCount: options.pendingCount ?? 0,
      passingCount: options.passingCount ?? (ciStatus === 'PASSING' ? totalCount || 1 : 0),
      failingCount: options.failingCount ?? (ciStatus === 'FAILING' ? totalCount || 1 : 0),
      skippedCount: options.skippedCount ?? 0,
      canceledCount: options.canceledCount ?? (ciStatus === 'CANCELED' ? totalCount || 1 : 0),
      checkDetails: options.checkDetails ?? []
    },
    reviews: {
      taskId: state.task.id,
      iterationId: state.iteration.id,
      worktreeId: state.worktree.id,
      pullRequestNumber: number,
      headSha,
      status: options.reviewStatus ?? 'NOT_REQUESTED',
      reviewDecision:
        options.reviewStatus === 'APPROVED'
          ? 'APPROVED'
          : options.reviewStatus === 'CHANGES_REQUESTED'
            ? 'CHANGES_REQUESTED'
            : undefined
    },
    merge: {
      taskId: state.task.id,
      iterationId: state.iteration.id,
      worktreeId: state.worktree.id,
      pullRequestNumber: number,
      headSha,
      status: options.mergeStatus ?? 'NOT_MERGED',
      mergedAt: options.mergedAt
    },
    ...(options.comments ? { feedback: {
      schema: 'task-monki/pull-request-feedback/v1', provider: 'GITHUB', number, headSha, capturedAt: new Date().toISOString(), viewer: 'seed-owner', truncated: false,
      reviewers: [{ name: options.comments[0]!.author, state: 'CHANGES_REQUESTED' }],
      discussions: options.comments.map(({ author, line, body }, index) => ({
        id: `PRRT_seed_${number}_${index}`, kind: 'THREAD', path: `scenarios/${/^\[seed:([^\]]+)\]/u.exec(state.task.title)?.[1]}.txt`, side: 'NEW', line, resolvable: true, resolved: false, outdated: false,
        comments: [{ author, body, createdAt: new Date().toISOString(), truncated: false }], commentCount: 1
      }))
    } } : {})
  });
}

function reviewResultFor(slug: string): AgentReviewResult {
  if (slug === 'review-needs-changes' || slug === 'review-stale-after-follow-up' || slug === 'review-follow-up-active') {
    return {
      schemaVersion: 'agent-review/v1',
      verdict: 'NEEDS_CHANGES',
      summary: 'Seed review found changes that should be addressed.',
      findings: [
        {
          id: 'seed-review-major',
          severity: 'MAJOR',
          title: 'Seeded review finding',
          explanation: 'This finding exists to exercise request-changes UI.',
          path: 'src/seeded/example.ts',
          line: 12,
          recommendation: 'Address the seeded finding before accepting the work.'
        }
      ]
    };
  }
  if (slug === 'review-inconclusive') {
    return {
      schemaVersion: 'agent-review/v1',
      verdict: 'INCONCLUSIVE',
      summary: 'Seed review could not reach a confident verdict.',
      findings: []
    };
  }
  return {
    schemaVersion: 'agent-review/v1',
    verdict: 'PASSED',
    summary: 'Seed review passed.',
    findings: []
  };
}

function totalCheckCount(options: RecordPrOptions): number {
  if (options.totalCount !== undefined) {
    return options.totalCount;
  }
  const explicitCount =
    (options.pendingCount ?? 0) +
    (options.passingCount ?? 0) +
    (options.failingCount ?? 0) +
    (options.skippedCount ?? 0) +
    (options.canceledCount ?? 0);
  return explicitCount || options.checkDetails?.length || 0;
}

export async function initSeedRepository(
  rootDir: string,
  repositoryPath: string,
  remoteName: string
): Promise<void> {
  const remotePath = path.join(rootDir, remoteName);
  await fs.mkdir(repositoryPath, { recursive: true });
  await fs.mkdir(remotePath, { recursive: true });
  await git(remotePath, ['init', '--bare']);
  await git(repositoryPath, ['init']);
  await git(repositoryPath, ['config', 'user.email', 'task-monki-seed@example.invalid']);
  await git(repositoryPath, ['config', 'user.name', 'Task Monki Seed']);
  await fs.writeFile(
    path.join(repositoryPath, 'README.md'),
    '# Task Monki seed repository\n\nThis repository is generated by `npm run dev:seed`.\n',
    'utf8'
  );
  await git(repositoryPath, ['add', 'README.md']);
  await git(repositoryPath, ['commit', '-m', 'Initial seed commit']);
  await git(repositoryPath, ['branch', '-M', 'main']);
  await git(repositoryPath, ['remote', 'add', 'origin', remotePath]);
  await git(repositoryPath, ['push', '-u', 'origin', 'main']);
}

async function writeWorktreeFile(
  worktree: WorktreeRecord,
  relativePath: string,
  content: string
): Promise<void> {
  const filePath = path.join(worktree.worktreePath, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}

export async function commitWorktreeFile(
  worktree: WorktreeRecord,
  relativePath: string,
  content: string
): Promise<string> {
  await writeWorktreeFile(worktree, relativePath, content);
  await git(worktree.worktreePath, ['add', relativePath]);
  await git(worktree.worktreePath, ['commit', '-m', `Seed ${path.basename(relativePath)}`]);
  return (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
}

async function refreshStoredWorktree(
  ctx: SeedContext,
  worktree: WorktreeRecord
): Promise<WorktreeRecord> {
  return ctx.store.updateWorktree(
    await ctx.worktrees.verify(worktree, ctx.repositoryPath),
    'WORKTREE_VERIFIED'
  );
}

async function rawMessage(
  ctx: SeedContext,
  direction: AgentProtocolMessageReference['direction'],
  payload: unknown
): Promise<AgentProtocolMessageReference> {
  return ctx.runtimeStore.appendProtocolMessage(
    ctx.serverInstanceId,
    direction,
    JSON.stringify({ seed: true, payload }),
    { seed: true }
  );
}

export async function requireTask(ctx: SeedContext, taskId: string): Promise<Task> {
  const task = await ctx.store.getTask(taskId);
  if (!task) {
    throw new Error(`Seed task not found: ${taskId}`);
  }
  return task;
}

export async function requireRun(ctx: SeedContext, runId: string): Promise<RunRecord> {
  const run = await ctx.taskRuntime.getRun(runId);
  if (!run) {
    throw new Error(`Seed run not found: ${runId}`);
  }
  return run;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function formatEnvFile(env: DevSeedManifest['env']): string {
  return `${Object.entries(env)
    .map(([key, value]) => `export ${key}=${JSON.stringify(value)}`)
    .join('\n')}\n`;
}
