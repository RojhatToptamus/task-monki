import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import {
  loadPreviewSpec,
  resolvePreviewFile,
  type PreviewSpec,
  type PreviewStatus
} from 'previewhost';
import {
  eventTaskId,
  type OpenPreviewRequest,
  type PreviewGenerationRecord,
  type PreviewRouteRecord,
  type Task,
  type TaskIteration,
  type WorktreeRecord
} from '../../shared/contracts';
import type { AppEventBus } from '../runner/AppEventBus';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';
import { PreviewSourcePreparer } from '../preview/PreviewSourcePreparer';
import { canonicalProspectivePath } from '../preview/PreviewPaths';
import type { PreviewHost } from '../preview/PreviewHost';
import { designCanvasRevision } from '../../shared/design';
import {
  openDesignBrowserProxy,
  type DesignBrowserLease
} from './DesignBrowserProxy';
import { asPreviewFailure, PreviewFailure } from '../preview/PreviewFailure';
import { UserFacingError } from '../../shared/userFacingError';

export interface DesignPreviewContext {
  task: Task;
  iteration: TaskIteration;
  worktree: WorktreeRecord;
}

type DesignPreviewSettlement =
  | { kind: 'AGENT_TURN'; turnId: string; runId: string }
  | { kind: 'RESTORE'; actionId: string }
  | { kind: 'DUPLICATE'; actionId: string };

interface RestartDesignPreviewInput {
  context: DesignPreviewContext;
  commitSha: string;
  designRevisionId: string;
}

/** A Design's canvas route: the revision its canvas shows now. It is the same route for every revision; a cutover switches what it serves. */
interface DesignCanvasRoute {
  designId: string;
  revision: string;
  generationId: string;
  routeId: string;
  entryPath: string;
}

interface DesignPreviewServiceOptions {
  now?: () => number;
  /** Where the host records why a Design candidate failed or stopped, Previewhost's words included. */
  log?: (message: string) => void;
}

/** How long a route is kept before it is read again; any change to the Design forgets it at once. */
const ROUTE_TTL_MS = 2_000;

interface PreparedDesignPreview {
  generation: PreviewGenerationRecord;
  sourcePath: string;
  controller: AbortController;
  spec: PreviewSpec;
}

/** Design owns exact source and publication; Previewhost owns application resources. */
export class DesignPreviewService {
  private readonly preparing = new Map<
    string,
    { controller: AbortController; managed: boolean }
  >();
  private readonly leases = new Map<string, Set<DesignBrowserLease>>();
  private readonly publishedCandidates = new Set<string>();
  private readonly sources: PreviewSourcePreparer;
  /** Each Design's canvas route as last read, by Design; forgotten on any change to it. */
  private readonly routes = new Map<string, { at: number; route: Promise<DesignCanvasRoute | undefined> }>();
  /** Designs whose route is switching revision: none is served until the switch is recorded. */
  private readonly switching = new Set<string>();
  private readonly unsubscribe: () => void;
  private readonly now: () => number;
  private readonly log: DesignPreviewServiceOptions['log'];
  constructor(
    private readonly store: SqliteTaskStore,
    private readonly events: AppEventBus,
    /** The preview host, opened if it is not. */
    private readonly host: () => Promise<PreviewHost>,
    sourceRoot: string,
    options: DesignPreviewServiceOptions = {}
  ) {
    this.now = options.now ?? Date.now;
    this.log = options.log;
    this.sources = new PreviewSourcePreparer(
      sourceRoot,
      store.getStoreIdentity()
    );
    this.unsubscribe = events.on((event) => {
      const taskId = eventTaskId(event);
      if (taskId) this.routes.delete(taskId);
    });
  }

  async init(): Promise<void> {
    const snapshot = await this.store.snapshot();
    for (const generation of snapshot.previewGenerations) {
      await this.cleanSource(generation);
    }
    await this.sources.cleanupOrphanedGenerations(
      new Set(snapshot.previewGenerations.map((generation) => generation.id))
    );
  }

  async inspectConfiguration(context: DesignPreviewContext) {
    const owner = await this.host();
    await owner.allowSources(
      [context.worktree.worktreePath],
      new AbortController().signal
    );
    const spec = await loadConfiguration(context.worktree.worktreePath, await owner.sourceRoots());
    spec.name = `tm-${context.worktree.id}`;
    return owner.inspect(spec);
  }

  async authorizes(spec: PreviewSpec): Promise<boolean> {
    if (spec.type !== 'static') return false;
    for (const [id, { controller, managed }] of this.preparing) {
      if (controller.signal.aborted || !managed) continue;
      const generation = await this.require(id);
      if (
        spec.name === generation.previewKey &&
        spec.directory ===
          (await fs.realpath(
            path.join(
              this.sources.getGenerationPath(generation.taskId, id),
              'source'
            )
          ))
      )
        return true;
    }
    return false;
  }

  async prepareManagedDesignExactCommit(input: {
    context: DesignPreviewContext;
    commitSha: string;
    designRevisionId?: string;
    runId?: string;
  }): Promise<PreparedDesignPreview> {
    const { context } = input;
    if (
      context.task.kind !== 'DESIGN' ||
      context.worktree.taskId !== context.task.id ||
      context.worktree.repositoryId !== context.task.repositoryId ||
      context.iteration.taskId !== context.task.id ||
      !/^[0-9a-f]{40,64}$/.test(input.commitSha)
    ) {
      throw new Error(
        'Design preview requires one matching task, worktree, and exact commit.'
      );
    }
    const id = randomUUID();
    const repository = (await this.store.snapshot()).repositories.find(
      (value) => value.id === context.task.repositoryId
    );
    if (!repository) throw new Error('Design repository is unavailable.');
    const now = new Date().toISOString();
    const previous = (
      await this.store.getPreviewGenerations(context.task.id)
    ).find((item) => item.state === 'READY' && item.routingState === 'ACTIVE');
    let generation = await this.store.savePreviewGeneration({
      id,
      previewKey: `tm-${context.worktree.id}`,
      taskId: context.task.id,
      iterationId: context.iteration.id,
      worktreeId: context.worktree.id,
      source: {
        type: 'EXACT_COMMIT',
        repositoryId: context.task.repositoryId,
        commitSha: input.commitSha,
        designRevisionId: input.designRevisionId
      },
      workspacePath: this.sources.getGenerationPath(context.task.id, id),
      state: 'PREPARING_SOURCE',
      routingState: 'CANDIDATE',
      replacesGenerationId: previous?.id,
      routes: [],
      createdAt: now,
      updatedAt: now
    });
    const controller = new AbortController();
    this.preparing.set(id, {
      controller,
      managed: repository.kind === 'DESIGN_MANAGED'
    });
    try {
      const prepared = await this.sources.prepareExactCommit({
        repositoryPath: context.worktree.worktreePath,
        taskId: generation.taskId,
        generationId: id,
        commitSha: input.commitSha,
        signal: controller.signal
      });
      if (prepared.commitSha !== input.commitSha)
        throw new Error('Design source capture returned a different commit.');
      if (
        repository.kind === 'DESIGN_MANAGED' &&
        !(await fs.stat(path.join(prepared.sourcePath, 'index.html'))).isFile()
      ) {
        throw new UserFacingError('The Design needs an index.html entry page.');
      }
      const owner = await this.host();
      await owner.allowSources(
        [prepared.sourcePath],
        controller.signal
      );
      const spec: PreviewSpec =
        repository.kind === 'DESIGN_MANAGED'
          ? {
              name: generation.previewKey,
              type: 'static',
              directory: prepared.sourcePath
            }
          : await loadConfiguration(prepared.sourcePath, await owner.sourceRoots());
      spec.name = generation.previewKey;
      return { generation, sourcePath: prepared.sourcePath, controller, spec };
    } catch (error) {
      this.preparing.delete(id);
      generation = await this.save({
        ...generation,
        state: 'FAILED',
        failureReason: reason(error)
      });
      await this.cleanSource(generation);
      throw error;
    }
  }

  async executeManagedDesignCandidate(
    prepared: PreparedDesignPreview,
    input: {
      designId: string;
      onCandidateReady(generation: PreviewGenerationRecord): Promise<void>;
    }
  ): Promise<PreviewGenerationRecord> {
    let generation = prepared.generation;
    if (generation.taskId !== input.designId)
      throw new Error('Design candidate belongs to another task.');
    const owner = await this.host();
    const signal = prepared.controller.signal;
    let attemptId: string | undefined;
    try {
      if (signal.aborted) throw new Error('Design candidate was canceled.');
      const pending = await owner.prepareCandidate(prepared.spec);
      if (!pending.candidate)
        throw new Error('Previewhost did not create a Design candidate.');
      attemptId = pending.candidate.id;
      generation = await this.save({
        ...generation,
        runtimeAttemptId: attemptId,
        state: 'WAITING_READY'
      });
      if (signal.aborted) throw new Error('Design candidate was canceled.');
      let ready: Awaited<ReturnType<PreviewHost['wait']>>;
      for (;;) {
        try {
          ready = await owner.wait(generation.previewKey, attemptId, { signal });
          break;
        } catch (error) {
          // An observation deadline does not cancel the runtime's pending work.
          if (!(error instanceof PreviewFailure && error.code === 'TIMEOUT') || signal.aborted)
            throw error;
        }
      }
      if (ready.state !== 'ready')
        throw new Error(
          ready.error?.message ?? 'Design candidate did not become ready.'
        );
      const status = await owner.get(generation.previewKey);
      generation = await this.save({
        ...generation,
        state: 'READY',
        readyAt: ready.readyAt,
        routes: applicationRoutes(status, attemptId)
      });
      await input.onCandidateReady(generation);
      return generation;
    } catch (error) {
      if (attemptId) {
        const status = await owner.get(generation.previewKey);
        this.log?.(`Design ${input.designId}'s candidate ${generation.id} failed: ${reason(error)}${previewhostAttempt(status, attemptId)}`);
        if (status.candidate?.id === attemptId)
          await owner.cancel(status.name, attemptId);
      } else {
        this.log?.(`Design ${input.designId}'s candidate ${generation.id} failed: ${reason(error)}`);
      }
      generation = await this.save({
        ...generation,
        state: 'FAILED',
        failureReason: reason(error)
      });
      await this.cleanSource(generation);
      throw error;
    } finally {
      this.preparing.delete(generation.id);
    }
  }

  async requireLiveDesignCandidate(
    generationId: string
  ): Promise<PreviewGenerationRecord> {
    const generation = await this.require(generationId);
    if (generation.state !== 'READY' || generation.routingState !== 'CANDIDATE')
      throw new Error('The inspected Design candidate is no longer available.');
    await (await this.host()).candidateUrl(
      generation.previewKey,
      this.attempt(generation)
    );
    return generation;
  }

  async openManagedDesignBrowserLease(
    generationId: string
  ): Promise<DesignBrowserLease> {
    return this.openLease(await this.requireLiveDesignCandidate(generationId));
  }

  /**
   * A browser's network lease to one attempt of the generation: the agent's browser checks a
   * candidate through one; the canvas shows a revision through one bound to that revision too
   * (`canvasRevision`), which ends as the route switches.
   */
  private async openLease(
    generation: PreviewGenerationRecord,
    canvasRevision?: string
  ): Promise<DesignBrowserLease> {
    const owner = await this.host();
    const status = await owner.get(generation.previewKey);
    const attemptId = this.attempt(generation);
    const isCandidate = status.candidate?.id === attemptId;
    if (!isCandidate && status.active?.id !== attemptId)
      throw new UserFacingError('The Design route is no longer available.');
    const port = isCandidate
      ? new URL(await owner.candidateUrl(generation.previewKey, attemptId)).port
      : undefined;
    const target = (await this.store.getTask(generation.taskId))
      ?.designPreviewTarget;
    const routeId = target?.routeId ?? 'app';
    const selected = generation.routes.find((value) => value.id === routeId);
    if (!selected)
      throw new UserFacingError(
        'The selected Design application is not declared by this configuration.'
      );
    const routes = Object.fromEntries(
      generation.routes.map((value) => {
        const url = new URL(value.url);
        if (port) url.port = port;
        return [new URL(value.url).origin, url.origin];
      })
    );
    const lease = await openDesignBrowserProxy({
      origin: new URL(selected.url).origin,
      entryPath: target?.entryPath ?? '/',
      routes,
      isCurrent: async () => {
        if (canvasRevision !== undefined && (await this.currentCanvasRoute(generation.taskId))?.revision !== canvasRevision) return false;
        const current = await owner.get(generation.previewKey);
        return isCandidate
          ? current.candidate?.id === attemptId &&
              current.candidate.state === 'ready'
          : current.active?.id === attemptId &&
              current.active.state === 'ready';
      }
    });
    const leases = this.leases.get(generation.id) ?? new Set();
    leases.add(lease);
    this.leases.set(generation.id, leases);
    return {
      ...lease,
      close: async () => {
        await lease.close();
        leases.delete(lease);
        if (!leases.size) this.leases.delete(generation.id);
      }
    };
  }

  /**
   * The Design's canvas route now: the revision its canvas shows, served by that revision's
   * attempt while it is ready, or none: while a cutover switches it, or when nothing is ready. Each
   * request through the route reads it, so it is kept briefly.
   */
  currentCanvasRoute(designId: string): Promise<DesignCanvasRoute | undefined> {
    if (this.switching.has(designId)) return Promise.resolve(undefined);
    const cached = this.routes.get(designId);
    if (cached && this.now() - cached.at < ROUTE_TTL_MS) return cached.route;
    const route = this.readCanvasRoute(designId).catch(() => undefined);
    if (this.routes.size >= 256) this.routes.clear();
    this.routes.set(designId, { at: this.now(), route });
    return route;
  }

  private async readCanvasRoute(designId: string): Promise<DesignCanvasRoute | undefined> {
    const detail = await this.store.getDesignDetail(designId);
    const target = detail.canvas.target;
    if (!target || detail.task.kind !== 'DESIGN') return undefined;
    const generation = await this.require(target.generationId);
    if (generation.taskId !== designId || generation.state !== 'READY') return undefined;
    const route = generation.routes.find((value) => value.id === target.routeId && value.state === 'ATTACHED');
    if (!route) return undefined;
    const owner = await this.host();
    const status = await owner.get(generation.previewKey);
    const attemptId = this.attempt(generation);
    const published = generation.routingState === 'ACTIVE';
    const attempt = published ? status.active : status.candidate;
    if (attempt?.id !== attemptId || attempt.state !== 'ready') return undefined;
    return {
      designId,
      revision: designCanvasRevision(generation.id, published),
      generationId: generation.id,
      routeId: route.id,
      entryPath: detail.task.designPreviewTarget?.entryPath ?? '/'
    };
  }

  async publishManagedDesignCandidateCanvas(
    generationId: string
  ): Promise<void> {
    await this.requireLiveDesignCandidate(generationId);
    this.publishedCandidates.add(generationId);
  }

  async resolveExternalUrl(input: OpenPreviewRequest): Promise<string> {
    const generation = await this.require(input.generationId);
    const route = generation.routes.find(
      (value) => value.id === input.routeId && value.state === 'ATTACHED'
    );
    if (generation.taskId !== input.taskId || !route)
      throw new Error('Design route is unavailable.');
    const owner = await this.host();
    const status = await owner.get(generation.previewKey);
    const url = new URL(route.url);
    if (
      status.candidate?.id === generation.runtimeAttemptId &&
      this.publishedCandidates.has(generation.id)
    ) {
      url.port = new URL(
        await owner.candidateUrl(generation.previewKey, this.attempt(generation))
      ).port;
    } else if (status.active?.id !== generation.runtimeAttemptId)
      throw new Error('Design route is no longer current.');
    const target = (await this.store.getTask(generation.taskId))
      ?.designPreviewTarget;
    return new URL(target?.entryPath ?? '/', url).href;
  }

  /** The canvas's route for the revision it asks for, through a network lease bound to that revision. */
  async resolveDesignCanvasRoute(input: OpenPreviewRequest & { revision: string }) {
    const route = await this.currentCanvasRoute(input.taskId);
    if (
      !route ||
      route.revision !== input.revision ||
      route.generationId !== input.generationId ||
      route.routeId !== input.routeId
    )
      throw new Error('The Design canvas route is not current.');
    const generation = await this.require(route.generationId);
    const lease = await this.openLease(generation, route.revision);
    return {
      taskId: generation.taskId,
      generationId: generation.id,
      routeId: input.routeId,
      revision: route.revision,
      url: new URL(lease.entryPath, lease.origin).href,
      origin: lease.origin,
      allowedOrigins: lease.allowedOrigins,
      networkLease: lease
    };
  }

  /**
   * Publishes a ready candidate: Previewhost promotes it and the store records it together,
   * while the Design's route serves nothing; then the route serves the new revision, and the host
   * says so with `design.updated`. A canvas still showing the old revision is refused by its lease
   * and loads the new one afresh.
   */
  async cutoverManagedDesignCandidate(input: {
    generationId: string;
    designId: string;
    settlement?: DesignPreviewSettlement;
  }): Promise<PreviewGenerationRecord> {
    let generation = await this.require(input.generationId);
    if (
      generation.taskId !== input.designId ||
      generation.routingState !== 'CANDIDATE' ||
      generation.source.type !== 'EXACT_COMMIT'
    )
      throw new Error('Design cutover requires its exact-source candidate.');
    const owner = await this.host();
    const name = generation.previewKey;
    const attemptId = this.attempt(generation);
    await owner.candidateUrl(name, attemptId);
    const replaced = generation.replacesGenerationId
      ? await this.require(generation.replacesGenerationId)
      : undefined;
    const routeId =
      (await this.store.getTask(input.designId))?.designPreviewTarget
        ?.routeId ?? 'app';
    let committed = false;
    const failures: unknown[] = [];
    this.switching.add(input.designId);
    try {
      const status = await owner.get(name);
      if (!status.url) throw new Error('Design route is unavailable.');
      const at = new Date().toISOString();
      const candidate: PreviewGenerationRecord = {
        ...generation,
        routes: applicationRoutes(status, attemptId),
        routingState: 'ACTIVE',
        cutoverAt: at,
        updatedAt: at
      };
      await owner.promote(name, attemptId, async () => {
        const cutover = await this.store.cutoverPreviewGenerations({
          candidate,
          replaced: replaced && {
            ...replaced,
            routingState: 'RETIRED',
            routes: replaced.routes.map((item) => ({
              ...item,
              state: 'DETACHED'
            })),
            updatedAt: at
          },
          designSettlement: input.settlement && {
            designId: input.designId,
            commitSha:
              generation.source.type === 'EXACT_COMMIT'
                ? generation.source.commitSha
                : '',
            routeId,
            settlement: input.settlement
          }
        });
        generation = cutover.candidate;
        committed = true;
      });
    } catch (error) {
      if (!committed) throw error;
      failures.push(error);
    } finally {
      this.routes.delete(input.designId);
      this.switching.delete(input.designId);
    }
    this.publishedCandidates.delete(generation.id);
    this.emit(generation);
    this.events.emit({
      type: 'design.updated',
      scope: { kind: 'DESIGN', designId: input.designId },
      payload: { reason: 'canvas-switched' },
      at: new Date().toISOString()
    });
    if (replaced) {
      try {
        await this.cleanSource(await this.require(replaced.id));
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length)
      throw new AggregateError(
        failures,
        'Design was published, but its previous source needs cleanup.'
      );
    return generation;
  }

  async restartManagedDesign(
    input: RestartDesignPreviewInput
  ): Promise<PreviewGenerationRecord> {
    const prepared = await this.prepareManagedDesignExactCommit(input);
    await this.executeManagedDesignCandidate(prepared, {
      designId: input.context.task.id,
      onCandidateReady: async () => undefined
    });
    return this.cutoverManagedDesignCandidate({
      generationId: prepared.generation.id,
      designId: input.context.task.id
    });
  }

  async abortManagedDesignCandidateStartups(runId: string): Promise<void> {
    const snapshot = await this.store.snapshot();
    const run = snapshot.runs.find(
      (item) => item.id === runId && item.mode === 'DESIGN'
    );
    if (
      !run ||
      run.status === 'COMPLETED' ||
      snapshot.tasks.find((task) => task.id === run.taskId)?.currentRunId !==
        runId ||
      !snapshot.designTurns.some(
        (turn) => turn.id === run.generationKey && !turn.outcome
      )
    )
      return;
    for (const generation of snapshot.previewGenerations) {
      if (
        generation.taskId === run.taskId &&
        generation.worktreeId === run.worktreeId &&
        generation.routingState === 'CANDIDATE' &&
        generation.source.type === 'EXACT_COMMIT' &&
        !generation.source.designRevisionId
      )
        this.preparing.get(generation.id)?.controller.abort();
    }
  }

  /** Stops the verification candidate for `cause`, which the host's log records beside what Previewhost says of its run. */
  async stopManagedDesignCandidate(generationId: string, cause: string): Promise<void> {
    const generation = await this.require(generationId);
    if (generation.routingState !== 'CANDIDATE')
      throw new Error('Only the verification candidate can be canceled.');
    this.preparing.get(generationId)?.controller.abort();
    const owner = await this.host();
    const status = (await owner.list()).find(
      (item) => item.name === generation.previewKey
    );
    this.log?.(`Design ${generation.taskId}'s candidate ${generation.id} stopped: ${cause}${previewhostAttempt(status, generation.runtimeAttemptId)}`);
    if (
      status?.candidate &&
      status.candidate.id === generation.runtimeAttemptId
    )
      await owner.cancel(status.name, status.candidate.id);
    await this.cleanSource(generation);
  }

  async stopTask(taskId: string): Promise<void> {
    const worktree = await this.store.getCurrentWorktree(taskId);
    const names = new Set(
      (await this.store.getPreviewGenerations(taskId)).map(
        (value) => value.previewKey
      )
    );
    if (worktree) {
      names.add(`tm-${worktree.id}`);
      const owner = await this.host();
      for (const status of await owner.list())
        if (names.has(status.name)) await owner.stop(status.name);
    }
    for (const generation of await this.store.getPreviewGenerations(taskId)) {
      await this.cleanSource(generation);
    }
  }

  async shutdown(): Promise<void> {
    this.unsubscribe();
    this.routes.clear();
    for (const { controller } of this.preparing.values()) controller.abort();
    const designs = await this.store.listDesigns();
    const results = await Promise.allSettled(
      designs.map((design) => this.stopTask(design.id))
    );
    const failed = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    if (failed.length)
      throw new AggregateError(
        failed.map((result) => result.reason),
        'Some Design preview sources remain in use.'
      );
  }

  private async cleanSource(
    generation: PreviewGenerationRecord
  ): Promise<void> {
    if (
      await canonicalProspectivePath(generation.workspacePath) !==
      await canonicalProspectivePath(this.sources.getGenerationPath(generation.taskId, generation.id))
    ) {
      throw new Error('Design source path does not match its owned capture.');
    }
    const owner = await this.host();
    const status = (await owner.list()).find(
      (item) => item.name === generation.previewKey
    );
    const source = await fs
      .realpath(path.join(generation.workspacePath, 'source'))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT')
          return path.join(generation.workspacePath, 'source');
        throw error;
      });
    if (
      [status?.active, status?.candidate].some((item) =>
        item?.sources.includes(source)
      ) ||
      status?.cleanup?.some((item) => item.sources.includes(source))
    ) {
      throw new Error(
        'Stop the owned Design preview before removing its source.'
      );
    }
    try {
      for (const lease of this.leases.get(generation.id) ?? [])
        await lease.close();
      this.leases.delete(generation.id);
      this.publishedCandidates.delete(generation.id);
      await owner.releaseSources([source]);
      await this.sources.cleanupOwnedGeneration({
        taskId: generation.taskId,
        generationId: generation.id
      });
      await this.save({
        ...generation,
        state: 'STOPPED',
        routes: generation.routes.map((item) => ({
          ...item,
          state: 'DETACHED'
        })),
        stoppedAt: new Date().toISOString(),
        cleanupReason: undefined
      });
    } catch (error) {
      await this.save({
        ...generation,
        state: 'CLEANUP_INCOMPLETE',
        cleanupReason: reason(error)
      });
      throw error;
    }
  }

  private attempt(generation: PreviewGenerationRecord): string {
    if (!generation.runtimeAttemptId)
      throw new Error('Design preview has no runtime attempt.');
    return generation.runtimeAttemptId;
  }
  private async require(id: string): Promise<PreviewGenerationRecord> {
    const generation = await this.store.getPreviewGeneration(id);
    if (!generation) throw new Error('Design preview is unavailable.');
    return generation;
  }
  private async save(generation: PreviewGenerationRecord) {
    const saved = await this.store.savePreviewGeneration({
      ...generation,
      updatedAt: new Date().toISOString()
    });
    this.emit(saved);
    return saved;
  }
  private emit(generation: PreviewGenerationRecord) {
    this.events.emit({
      type: 'preview.updated',
      taskId: generation.taskId,
      iterationId: generation.iterationId,
      worktreeId: generation.worktreeId,
      payload: generation,
      at: new Date().toISOString()
    });
  }
}

function route(value: string, id = 'app'): PreviewRouteRecord {
  const url = new URL(value);
  return { id, url: url.href, state: 'ATTACHED' };
}
function reason(error: unknown): string {
  return (
    error instanceof Error ? error.message : 'Design preview failed.'
  ).slice(0, 1024);
}

/** How much of Previewhost's account of a run the host's log keeps. */
const PREVIEWHOST_DETAIL_CHARACTERS = 1_000;

/**
 * What Previewhost says of one run, for the host's log only: its state and error, and each
 * service's. Empty where Previewhost no longer holds the run.
 */
function previewhostAttempt(status: PreviewStatus | undefined, attemptId: string | undefined): string {
  const attempt = attemptId
    ? [status?.candidate, status?.active, status?.latest, ...(status?.history ?? [])].find((item) => item?.id === attemptId)
    : undefined;
  if (!attempt) return '';
  const services = Object.entries(attempt.services ?? {})
    .map(([id, service]) => `${id} ${service.state}${service.error ? ` (${service.error.message})` : ''}`);
  const detail = ` Previewhost: run ${attempt.id} ${attempt.state}${attempt.error ? ` (${attempt.error.message})` : ''}${services.length > 0 ? `; ${services.join(', ')}` : ''}.`;
  return detail.length > PREVIEWHOST_DETAIL_CHARACTERS ? `${detail.slice(0, PREVIEWHOST_DETAIL_CHARACTERS - 3)}...` : detail;
}

function applicationRoutes(
  status: PreviewStatus,
  attemptId: string
): PreviewRouteRecord[] {
  const attempt = [status.active, status.candidate].find(
    (value) => value?.id === attemptId
  );
  if (!status.url || !attempt)
    throw new Error('Design application routes are unavailable.');
  return [
    route(status.url),
    ...Object.entries(attempt.services ?? {}).flatMap(([id, service]) =>
      service.browserUrl && id !== 'app' ? [route(service.browserUrl, id)] : []
    )
  ];
}

/** The configuration file a repository's folder holds, with Previewhost's refusal of it for the person. */
async function loadConfiguration(directory: string, allowedRoots: string[]): Promise<PreviewSpec> {
  try {
    return await loadPreviewSpec(await resolvePreviewFile(directory), { allowedRoots });
  } catch (error) {
    throw asPreviewFailure(error);
  }
}
