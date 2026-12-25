import { readTaskUserContext } from '../prompt/TaskUserContext';
import type {
  AgentExecutionSettings,
  DesignDetailSnapshot,
  DesignSourceAction,
  DesignOpenedCandidateCheckpoint,
  DesignTurn,
  DuplicateDesignRequest,
  GitSnapshotRecord,
  PreviewGenerationRecord,
  RestoreDesignRevisionRequest,
  RunRecord,
  Task,
  WorktreeRecord
} from '../../shared/contracts';
import {
  buildDesignTurnPrompt,
  buildInitialDesignPrompt
} from '../../shared/promptTemplates';
import { isWorkRepository } from '../../shared/contracts';
import { AgentOrchestrator } from '../agent/AgentOrchestrator';
import type { DesignPreviewContext } from './DesignPreviewService';
import type { DesignPreviewService } from './DesignPreviewService';
import { AppEventBus } from '../runner/AppEventBus';
import { SqliteTaskStore } from '../storage/SqliteTaskStore';
import {
  type DesignBrowserOwner,
  type DesignBrowserToolResult,
  type InspectDesignOperation
} from './AgentBrowserRuntime';
import {
  DesignSourceService,
  type DesignSourceOwnership,
  type PublishedDesignCandidateCheckpoint
} from './DesignSourceService';
import { UserFacingError } from '../../shared/userFacingError';

const ACTIVE_RUN_STATUSES: ReadonlySet<RunRecord['status']> = new Set([
  'QUEUED',
  'STARTING',
  'RUNNING',
  'AWAITING_APPROVAL',
  'AWAITING_USER_INPUT',
  'INTERRUPTING',
  'RECOVERY_REQUIRED'
]);

class RecoverableCheckpointWriteError extends Error {
  constructor(
    readonly boundary: 'REF_UPDATED_INDEX_PENDING' | 'INDEX_REPAIRED',
    writeError: unknown
  ) {
    super(`Design source recovery is waiting at ${boundary}.`, {
      cause: writeError
    });
    this.name = 'RecoverableCheckpointWriteError';
  }
}

export interface DesignUpdateCoordinatorOptions {
  store: SqliteTaskStore;
  agents: AgentOrchestrator;
  previews: Pick<DesignPreviewService, 'prepareManagedDesignExactCommit' | 'executeManagedDesignCandidate' | 'cutoverManagedDesignCandidate' | 'stopManagedDesignCandidate' | 'abortManagedDesignCandidateStartups' | 'openManagedDesignBrowserLease' | 'publishManagedDesignCandidateCanvas' | 'restartManagedDesign' | 'requireLiveDesignCandidate'>;
  source: DesignSourceService;
  browser: DesignBrowserOwner;
  events: AppEventBus;
  resolveExecutionSettings(task: Task): Promise<AgentExecutionSettings>;
  refreshGitEvidence(designId: string): Promise<GitSnapshotRecord>;
  prepareTurn?(detail: DesignDetailSnapshot, before: GitSnapshotRecord): Promise<string | undefined>;
  ensurePostRunEvidence(runId: string): Promise<void>;
  ensureDesignWorktree(designId: string): Promise<WorktreeRecord>;
}

/**
 * Serializes the one Design-specific sequence that existing owners cannot
 * cover alone: turn, evidence, commit, Preview, and durable ready revision.
 */
export class DesignUpdateCoordinator {
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly terminalAdmissions = new Set<Promise<void>>();
  private accepting = false;
  private shuttingDown = false;
  private terminalAdmissionClosed = false;

  constructor(private readonly options: DesignUpdateCoordinatorOptions) {}

  open(): void {
    if (this.shuttingDown) {
      throw new Error('Design updates cannot reopen during shutdown.');
    }
    this.accepting = true;
  }

  async recover(): Promise<void> {
    if (this.shuttingDown) return;
    const designs = await this.options.store.listDesigns();
    for (const design of designs) {
      await this.withDesignLock(design.id, async () => {
        const detail = await this.options.store.getDesignDetail(design.id);
        if (detail.task.workflowPhase === 'ARCHIVED') return;
        const unsettled = detail.turns.find((turn) => turn.outcome === undefined);
        if (unsettled) {
          await this.recoverTurn(detail, unsettled);
        }
        const refreshed = await this.options.store.getDesignDetail(design.id);
        if (
          refreshed.repository.kind === 'DESIGN_MANAGED' &&
          refreshed.revisions.length > 0 &&
          !isActiveReadyGeneration(refreshed.currentPreview)
        ) {
          await this.restartReadyRevisionUnlocked(refreshed).catch(() => undefined);
        }
      });
    }
    this.open();
    for (const design of designs) {
      const detail = await this.options.store.getDesignDetail(design.id);
      const queued = detail.turns.find(
        (turn) =>
          turn.outcome === undefined &&
          turn.checkpoint?.boundary === 'QUEUED' &&
          !turn.runId
      );
      if (queued) await this.dispatch(design.id);
    }
  }

  dispatch(designId: string): Promise<void> {
    this.assertAccepting();
    return this.withDesignLock(designId, () => this.dispatchUnlocked(designId));
  }

  handleRunTerminal(runId: string): Promise<void> {
    if (this.terminalAdmissionClosed) return Promise.resolve();
    const work = this.options.store.getRun(runId).then(async (run) => {
      if (!run || run.mode !== 'DESIGN') return;
      return this.withDesignLock(run.taskId, () => this.settleRunUnlocked(run.id));
    });
    this.terminalAdmissions.add(work);
    return work.finally(() => this.terminalAdmissions.delete(work));
  }

  restartReadyRevision(designId: string, revisionId?: string): Promise<void> {
    this.assertAccepting();
    return this.withDesignLock(designId, async () => {
      const detail = await this.options.store.getDesignDetail(designId);
      await this.restartReadyRevisionUnlocked(detail, revisionId);
      this.emitUpdated(designId, { reason: 'preview-restarted' });
    });
  }

  restoreRevision(input: RestoreDesignRevisionRequest): Promise<void> {
    this.assertAccepting();
    return this.withDesignLock(input.designId, async () => {
      const started = await this.options.store.beginRestoreDesignAction(input);
      if (!started.action) return;
      await this.processSourceAction(started.action);
    });
  }

  duplicateDesign(input: DuplicateDesignRequest): Promise<string> {
    this.assertAccepting();
    return this.withDesignLock(input.designId, async () => {
      const started = await this.options.store.beginDuplicateDesignAction(input);
      if (!started.action) return started.task.id;
      await this.processSourceAction(started.action);
      return started.task.id;
    });
  }

  async recoverSourceActions(): Promise<void> {
    if (this.shuttingDown) return;
    const snapshot = await this.options.store.snapshot();
    for (const action of snapshot.designSourceActions) {
      if (action.failureReason) continue;
      await this.withDesignLock(action.designId, () =>
        this.processSourceAction(action).catch(async (error) => {
          await this.options.store.failDesignSourceAction(
            action.id,
            boundedReason(error, 'Task Monki could not recover the Design action.')
          );
        })
      );
    }
  }

  async cancelTurn(designId: string, turnId: string): Promise<void> {
    this.assertAccepting();
    // Provider startup and candidate verification own the Design lock. Stop
    // must reach the run before those operations finish; terminal settlement
    // retains the lock while cleaning up and advancing the queue.
    const pending = await this.options.store.getDesignDetail(designId);
    const pendingTurn = pending.turns.find((candidate) => candidate.id === turnId);
    if (!pendingTurn) throw new Error('Design turn not found.');
    if (pendingTurn.outcome !== undefined) return;
    const pendingRun = await this.options.store.getRunByGenerationKey(designId, turnId);
    if (pendingRun && ACTIVE_RUN_STATUSES.has(pendingRun.status)) {
      await this.interruptDesignRun(pendingRun, turnId);
      return;
    }
    return this.withDesignLock(designId, async () => {
      const detail = await this.options.store.getDesignDetail(designId);
      const turn = detail.turns.find((candidate) => candidate.id === turnId);
      if (!turn) throw new Error('Design turn not found.');
      if (turn.outcome !== undefined) return;

      const run = await this.options.store.getRunByGenerationKey(designId, turnId);
      if (!run && !turn.runId) {
        await this.options.store.settleDesignTurn({
          designId,
          turnId,
          outcome: 'CANCELED'
        });
        this.emitUpdated(designId, { reason: 'turn-canceled', turnId });
        await this.dispatchNextUnlocked(designId);
        return;
      }

      if (!run) {
        throw new Error('The active Design turn lost its agent run.');
      }
      if (ACTIVE_RUN_STATUSES.has(run.status)) {
        await this.interruptDesignRun(run, turnId);
        return;
      }
      await this.settleRunUnlocked(run.id);
    });
  }

  private async interruptDesignRun(run: RunRecord, turnId: string): Promise<void> {
    this.options.browser.abortRun(run.id);
    await this.options.previews.abortManagedDesignCandidateStartups(run.id);
    await this.options.agents.interruptRun(run.id);
    // An open may have entered while the interrupt was being recorded.
    this.options.browser.abortRun(run.id);
    this.emitUpdated(run.taskId, {
      reason: 'turn-cancel-requested', turnId, runId: run.id
    });
  }

  withExclusiveAccess<T>(designId: string, operation: () => Promise<T>): Promise<T> {
    this.assertAccepting();
    return this.withDesignLock(designId, operation);
  }

  async inspectDesign(input: {
    runId: string;
    operation: InspectDesignOperation;
  }): Promise<DesignBrowserToolResult> {
    this.assertAccepting();
    const run = await this.requireActiveDesignRun(input.runId);
    if (input.operation.operation !== 'open_candidate') {
      const detail = await this.options.store.getDesignDetail(run.taskId);
      const turn = detail.turns.find((candidate) => candidate.id === run.generationKey);
      if (!turn?.finalOpenedCandidate || turn.outcome !== undefined) {
        throw new Error('This Design Run has no current verified candidate.');
      }
      const opened = turn.finalOpenedCandidate;
      try {
        await this.options.previews.requireLiveDesignCandidate(opened.previewGenerationId);
        const result = await this.options.browser.inspect(run.id, input.operation);
        await this.options.previews.requireLiveDesignCandidate(opened.previewGenerationId);
        return result;
      } catch (error) {
        await this.closeBrowserRun(run.id);
        throw error;
      }
    }
    return this.withDesignLock(run.taskId, () => this.openCandidateUnlocked(run));
  }

  async beginShutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.accepting = false;
    this.shuttingDown = true;
    const failures: unknown[] = [];
    const [browserResult, snapshotResult] = await Promise.allSettled([
      this.options.browser.shutdown(),
      this.options.store.snapshot()
    ]);
    if (browserResult.status === 'rejected') failures.push(browserResult.reason);
    if (snapshotResult.status === 'rejected') {
      failures.push(snapshotResult.reason);
    } else {
      const candidateResults = await Promise.allSettled(
        snapshotResult.value.designTurns
          .filter((turn) => turn.outcome === undefined && turn.finalOpenedCandidate)
          .map((turn) =>
            this.options.previews.stopManagedDesignCandidate(
              turn.finalOpenedCandidate!.previewGenerationId,
              'Task Monki is shutting down.'
            )
          )
      );
      const interruptResults = await Promise.allSettled(
        snapshotResult.value.runs
          .filter(
            (run) => run.mode === 'DESIGN' && ACTIVE_RUN_STATUSES.has(run.status)
          )
          .map((run) => this.options.agents.interruptRun(run.id))
      );
      failures.push(...rejectedReasons(candidateResults), ...rejectedReasons(interruptResults));
    }
    this.terminalAdmissionClosed = true;
    try {
      await this.drain();
    } catch (cause) {
      failures.push(cause);
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Design shutdown did not complete cleanly.');
    }
  }

  async drain(): Promise<void> {
    while (this.locks.size > 0 || this.terminalAdmissions.size > 0) {
      await Promise.allSettled([
        ...this.locks.values(),
        ...this.terminalAdmissions.values()
      ]);
    }
  }

  private async processSourceAction(actionInput: DesignSourceAction): Promise<void> {
    try {
      if (actionInput.kind === 'RESTORE') {
        await this.processRestoreAction(actionInput);
      } else {
        await this.processDuplicateAction(actionInput);
      }
    } catch (error) {
      await this.options.store.failDesignSourceAction(
        actionInput.id,
        boundedReason(error, 'The Design action did not finish.')
      );
      this.emitUpdated(actionInput.designId, {
        reason: 'source-action-failed',
        actionId: actionInput.id
      });
      throw error;
    }
  }

  private async processRestoreAction(
    initial: Extract<DesignSourceAction, { kind: 'RESTORE' }>
  ): Promise<void> {
    let action = initial;
    const detail = await this.options.store.getDesignDetail(action.designId);
    const context = requireReadyContext(detail);
    const sourceRevision = detail.revisions.find(
      (revision) => revision.id === action.sourceRevisionId
    );
    if (!sourceRevision) throw new Error('The selected Design ready state is unavailable.');
    const ownership = {
      designId: detail.design.id,
      repository: detail.repository,
      worktree: context.worktree,
      actionId: action.id,
      sourceRevisionId: sourceRevision.id
    };

    if (action.checkpoint.boundary === 'RECORDED') {
      const captured = await this.options.source.captureRestoreSource({
        ...ownership,
        selectedCommitSha: sourceRevision.commitSha
      });
      action = (await this.options.store.updateDesignSourceAction({
        ...action,
        checkpoint: { boundary: 'SOURCE_CAPTURED', ...captured },
        updatedAt: new Date().toISOString()
      })) as typeof action;
    }
    if (action.checkpoint.boundary === 'SOURCE_CAPTURED') {
      const published = await this.options.source.prepareRestoreCommit({
        ...ownership,
        ...action.checkpoint
      });
      await this.options.source.publishRestoreCommit({ ...ownership, ...published });
      action = (await this.options.store.updateDesignSourceAction({
        ...action,
        checkpoint: { boundary: 'COMMIT_PUBLISHED', ...published },
        updatedAt: new Date().toISOString()
      })) as typeof action;
    }
    if (action.checkpoint.boundary === 'COMMIT_PUBLISHED') {
      await this.options.source.materializeRestoreCommit({
        ...ownership,
        targetCommitSha: action.checkpoint.targetCommitSha
      });
      await this.options.refreshGitEvidence(action.designId);
      action = (await this.options.store.updateDesignSourceAction({
        ...action,
        checkpoint: {
          boundary: 'WORKTREE_MATERIALIZED',
          targetCommitSha: action.checkpoint.targetCommitSha
        },
        updatedAt: new Date().toISOString()
      })) as typeof action;
    }
    const commitSha = requireSourceActionCommit(action);
    const generation = await this.ensureSourceActionCandidate({
      action,
      designId: action.designId,
      context,
      commitSha
    });
    await this.options.previews.cutoverManagedDesignCandidate({
      generationId: generation.id,
      designId: action.designId,
      settlement: { kind: 'RESTORE', actionId: action.id }
    });
    this.emitUpdated(action.designId, {
      reason: 'ready-state-restored',
      sourceRevisionId: action.sourceRevisionId
    });
  }

  private async processDuplicateAction(
    initial: Extract<DesignSourceAction, { kind: 'DUPLICATE' }>
  ): Promise<void> {
    let action = initial;
    const sourceDetail = await this.options.store.getDesignDetail(action.designId);
    const sourceRevision = sourceDetail.revisions.find(
      (revision) => revision.id === action.sourceRevisionId
    );
    if (!sourceRevision) throw new Error('The selected Design ready state is unavailable.');
    if (action.checkpoint.boundary === 'TARGET_CREATED') {
      await this.options.ensureDesignWorktree(action.targetDesignId);
      action = (await this.options.store.updateDesignSourceAction({
        ...action,
        checkpoint: { boundary: 'WORKTREE_CREATED' },
        updatedAt: new Date().toISOString()
      })) as typeof action;
    }
    const targetDetail = await this.options.store.getDesignDetail(
      action.targetDesignId
    );
    if (isWorkRepository(targetDetail.repository)) {
      const observed = await this.options.refreshGitEvidence(action.targetDesignId);
      await this.options.store.acceptDesignWorkspaceSnapshot(action.targetDesignId, observed.id);
      await this.options.store.completeRepositoryDesignDuplicate(action.id);
      this.emitUpdated(action.targetDesignId, { reason: 'design-duplicated' });
      return;
    }
    const context = requireReadyContext(targetDetail);
    const generation = await this.ensureSourceActionCandidate({
      action,
      designId: action.targetDesignId,
      context,
      commitSha: sourceRevision.commitSha
    });
    await this.options.previews.cutoverManagedDesignCandidate({
      generationId: generation.id,
      designId: action.targetDesignId,
      settlement: { kind: 'DUPLICATE', actionId: action.id }
    });
    this.emitUpdated(action.designId, {
      reason: 'design-duplicated',
      targetDesignId: action.targetDesignId
    });
    this.emitUpdated(action.targetDesignId, { reason: 'duplicate-ready' });
  }

  private async ensureSourceActionCandidate(input: {
    action: DesignSourceAction;
    designId: string;
    context: DesignPreviewContext;
    commitSha: string;
  }): Promise<PreviewGenerationRecord> {
    if (input.action.checkpoint.boundary === 'PREVIEW_CANDIDATE_READY') {
      const existing = await this.options.store.getPreviewGeneration(
        input.action.checkpoint.previewGenerationId
      );
      if (
        existing?.taskId === input.designId &&
        existing.state === 'READY' &&
        existing.routingState === 'CANDIDATE' &&
        existing.source.type === 'EXACT_COMMIT' &&
        existing.source.commitSha === input.commitSha &&
        existing.source.designRevisionId === undefined
      ) {
        return existing;
      }
    }
    const prepared = await this.options.previews.prepareManagedDesignExactCommit({
      context: input.context,
      commitSha: input.commitSha
    });
    const generation = await this.options.previews.executeManagedDesignCandidate(
      prepared,
      { designId: input.designId, onCandidateReady: async () => undefined }
    );
    const checkpoint =
      input.action.kind === 'RESTORE'
        ? {
            boundary: 'PREVIEW_CANDIDATE_READY' as const,
            targetCommitSha: input.commitSha,
            previewGenerationId: generation.id
          }
        : {
            boundary: 'PREVIEW_CANDIDATE_READY' as const,
            previewGenerationId: generation.id
          };
    try {
      await this.options.store.updateDesignSourceAction({
        ...input.action,
        checkpoint,
        updatedAt: new Date().toISOString()
      } as DesignSourceAction);
    } catch (error) {
      await this.options.previews
        .stopManagedDesignCandidate(generation.id, `its source action was not recorded: ${errorText(error)}`)
        .catch(() => undefined);
      throw error;
    }
    return generation;
  }

  private async dispatchUnlocked(designId: string): Promise<void> {
    this.assertAccepting();
    const detail = await this.options.store.getDesignDetail(designId);
    if (detail.task.workflowPhase === 'ARCHIVED') return;
    const turn = detail.turns.find((candidate) => candidate.outcome === undefined);
    if (!turn) return;
    const existing = await this.options.store.getRunByGenerationKey(designId, turn.id);
    if (existing) {
      if (!turn.runId) {
        await this.options.store.linkDesignTurnRun({
          designId,
          turnId: turn.id,
          runId: existing.id
        });
      }
      if (!ACTIVE_RUN_STATUSES.has(existing.status)) {
        await this.settleRunUnlocked(existing.id);
      }
      return;
    }
    if (turn.checkpoint?.boundary !== 'QUEUED') {
      throw new Error('A dispatched Design turn has an invalid durable checkpoint.');
    }

    let run: RunRecord | undefined;
    try {
      await this.options.browser.attest();
      if (detail.currentRun && !ACTIVE_RUN_STATUSES.has(detail.currentRun.status)) {
        await this.closeBrowserRun(detail.currentRun.id);
      }
      const context = requireReadyContext(detail);
      const before = await this.options.refreshGitEvidence(designId);
      if (!before.headSha) {
        throw new Error('Design worktree does not have a readable source commit.');
      }
      if (await this.options.prepareTurn?.(detail, before)) {
        this.emitUpdated(designId, { reason: 'setup-required' });
        return;
      }
      const userContext = await readTaskUserContext(this.options.store, designId, { beforeDesignTurnOrder: turn.order });
      const prompt = promptForTurn(detail, turn, context, before.headSha, userContext);
      run = await this.options.agents.startTurn({
        task: context.task,
        iteration: context.iteration,
        worktree: context.worktree,
        mode: 'DESIGN',
        prompt,
        instructionProfile: 'DESIGN',
        settings: await this.options.resolveExecutionSettings(context.task),
        generationKey: turn.id,
        beforeGitSnapshotId: before.id
      });
    } catch (error) {
      run = await this.options.store.getRunByGenerationKey(designId, turn.id);
      if (run && !turn.runId) {
        await this.options.store.linkDesignTurnRun({
          designId,
          turnId: turn.id,
          runId: run.id
        });
      }
      if (run && !ACTIVE_RUN_STATUSES.has(run.status)) {
        await this.settleTerminalFailure(designId, turn.id, run);
      } else if (!run) {
        await this.options.store.settleDesignTurn({
          designId,
          turnId: turn.id,
          outcome: 'FAILED',
          failureReason: boundedReason(error, 'The Design agent could not start.')
        });
      }
      this.emitUpdated(designId, { reason: 'agent-start-failed' });
      if (!run || !ACTIVE_RUN_STATUSES.has(run.status)) {
        await this.dispatchNextUnlocked(designId);
      }
      throw error;
    }
    await this.options.store.linkDesignTurnRun({
      designId,
      turnId: turn.id,
      runId: run.id
    });
    this.emitUpdated(designId, { reason: 'run-started', runId: run.id });
  }

  private async settleRunUnlocked(runId: string): Promise<void> {
    let run = await this.options.store.getRun(runId);
    if (!run || run.mode !== 'DESIGN') return;
    const detail = await this.options.store.getDesignDetail(run.taskId);
    const turn = detail.turns.find(
      (candidate) => candidate.id === run!.generationKey
    );
    if (!turn || turn.outcome !== undefined) return;
    if (!turn.runId) {
      await this.options.store.linkDesignTurnRun({
        designId: run.taskId,
        turnId: turn.id,
        runId: run.id
      });
    }
    if (ACTIVE_RUN_STATUSES.has(run.status)) return;
    try {
      await this.closeBrowserRun(run.id);
    } catch (error) {
      await this.stopOpenedCandidate(turn).catch(() => undefined);
      const failureReason = `The Design browser could not close. Retry the update to finish cleanup. ${boundedReason(error, 'Browser cleanup failed.')}`;
      for (const pending of detail.turns.filter((candidate) => candidate.outcome === undefined)) {
        await this.options.store.settleDesignTurn({
          designId: run.taskId,
          turnId: pending.id,
          outcome: 'NEEDS_ATTENTION',
          failureReason
        });
      }
      this.emitUpdated(run.taskId, { reason: 'browser-cleanup-failed', runId });
      return;
    }
    if (run.status !== 'COMPLETED') {
      await this.stopOpenedCandidate(turn).catch(() => undefined);
      await this.settleTerminalFailure(run.taskId, turn.id, run);
      this.emitUpdated(run.taskId, { reason: 'run-failed', runId });
      await this.dispatchNextUnlocked(run.taskId);
      return;
    }

    try {
      await this.options.ensurePostRunEvidence(run.id);
      run = (await this.options.store.getRun(run.id)) ?? run;
      if (!run.afterGitSnapshotId) {
        throw new Error('The completed Design run has no post-run Git evidence.');
      }
      let currentTurn = (
        await this.options.store.getDesignDetail(run.taskId)
      ).turns.find((candidate) => candidate.id === turn.id)!;
      if (currentTurn.checkpoint?.boundary === 'RUN_LINKED') {
        currentTurn = await this.options.store.updateDesignTurnCheckpoint({
          designId: run.taskId,
          turnId: turn.id,
          checkpoint: {
            boundary: 'POST_RUN_EVIDENCE_RECORDED',
            gitSnapshotId: run.afterGitSnapshotId
          }
        });
      }
      await this.acceptRunObservation(run);
      await this.finishSourceAndPreview(run, currentTurn);
      this.emitUpdated(run.taskId, { reason: 'turn-settled', runId });
      await this.dispatchNextUnlocked(run.taskId);
    } catch (error) {
      if (error instanceof RecoverableCheckpointWriteError) {
        this.emitUpdated(run.taskId, {
          reason: 'source-recovery-deferred',
          runId,
          boundary: error.boundary
        });
        return;
      }
      const latest = await this.options.store.getDesignDetail(run.taskId);
      const unsettled = latest.turns.find((candidate) => candidate.id === turn.id);
      if (unsettled && unsettled.outcome === undefined) {
        await this.stopOpenedCandidate(unsettled).catch(() => undefined);
        await this.options.store.settleDesignTurn({
          designId: run.taskId,
          turnId: turn.id,
          outcome: 'NEEDS_ATTENTION',
          failureReason: boundedReason(
            error,
            'The update could not produce a ready preview.'
          )
        });
      }
      this.emitUpdated(run.taskId, { reason: 'candidate-failed', runId });
      await this.dispatchNextUnlocked(run.taskId);
    }
  }

  private async finishSourceAndPreview(
    run: RunRecord,
    initialTurn: DesignTurn
  ): Promise<void> {
    const detail = await this.options.store.getDesignDetail(run.taskId);
    const context = requireReadyContext(detail);
    const state = await this.options.store.snapshot();
    const before = state.gitSnapshots.find(
      (candidate) => candidate.id === run.beforeGitSnapshotId
    );
    if (!before || before.taskId !== run.taskId || before.worktreeId !== run.worktreeId) {
      throw new Error('Design run start evidence is unavailable.');
    }
    if (!before.headSha) {
      throw new Error('The Design run started without a source commit.');
    }
    const ownership: DesignSourceOwnership = {
      designId: run.taskId,
      repository: detail.repository,
      worktree: context.worktree,
      turnId: initialTurn.id,
      runId: run.id
    };
    let turn = initialTurn;
    let commitSha: string;
    let opened = turn.finalOpenedCandidate;

    if (turn.checkpoint?.boundary === 'POST_RUN_EVIDENCE_RECORDED') {
      const captured = await this.options.source.captureCandidate({
        ...ownership,
        expectedParentCommit: before.headSha
      });
      if (captured.kind === 'NO_CHANGE') {
        if (detail.revisions.length > 0 && this.canKeepReadyWithoutChange(detail)) {
          await this.stopOpenedCandidate(turn).catch(() => undefined);
          await this.options.store.settleDesignTurn({
            designId: run.taskId,
            turnId: turn.id,
            outcome: 'NO_CHANGE'
          });
          return;
        }
        opened = requireFinalOpenedCandidate(turn);
        assertOpenedSourceMatchesCapture(opened, {
          repositoryId: detail.repository.id,
          worktreeId: context.worktree.id,
          branchName: context.worktree.branchName,
          expectedParentCommit: before.headSha,
          treeSha: captured.treeSha,
          candidateCommitSha: captured.commitSha
        });
        commitSha = captured.commitSha;
      } else {
        opened = requireFinalOpenedCandidate(turn);
        assertOpenedSourceMatchesCapture(opened, captured.checkpoint);
        turn = await this.options.store.updateDesignTurnCheckpoint({
          designId: run.taskId,
          turnId: turn.id,
          checkpoint: { boundary: 'SOURCE_CAPTURED', source: opened.source }
        });
        commitSha = await this.publishAndRepair(ownership, turn, opened);
        turn = (await this.options.store.getDesignDetail(run.taskId)).turns.find(
          (candidate) => candidate.id === turn.id
        )!;
      }
    } else if (
      turn.checkpoint?.boundary === 'SOURCE_CAPTURED' ||
      turn.checkpoint?.boundary === 'REF_UPDATED_INDEX_PENDING'
    ) {
      opened = requireFinalOpenedCandidate(turn);
      commitSha = await this.publishAndRepair(ownership, turn, opened);
      turn = (await this.options.store.getDesignDetail(run.taskId)).turns.find(
        (candidate) => candidate.id === turn.id
      )!;
    } else if (turn.checkpoint?.boundary === 'INDEX_REPAIRED') {
      opened = requireFinalOpenedCandidate(turn);
      assertOpenedSourceMatchesCapture(opened, turn.checkpoint.source);
      commitSha = turn.checkpoint.source.candidateCommitSha;
    } else if (turn.checkpoint?.boundary === 'PREVIEW_CANDIDATE_READY') {
      opened = requireFinalOpenedCandidate(turn);
      if (
        turn.checkpoint.commitSha !== opened.source.candidateCommitSha ||
        turn.checkpoint.previewGenerationId !== opened.previewGenerationId
      ) {
        throw new Error('The ready Preview candidate does not match the verified source.');
      }
      commitSha = turn.checkpoint.commitSha;
    } else {
      throw new Error('The Design turn cannot resume from its stored checkpoint.');
    }

    opened = requireFinalOpenedCandidate(turn);
    if (JSON.stringify(opened.target) !== JSON.stringify(detail.task.designPreviewTarget)) {
      throw new Error('The selected application changed after browser inspection.');
    }
    if (opened.source.candidateCommitSha !== commitSha) {
      throw new Error('The final source does not match the final verified candidate.');
    }
    if (isWorkRepository(detail.repository)) {
      const observed = await this.options.refreshGitEvidence(run.taskId);
      if (observed.headSha !== commitSha || observed.branch !== context.worktree.branchName ||
          observed.stagedCount || observed.unstagedCount || observed.untrackedCount ||
          observed.conflictedCount || observed.operationInProgress || ['UNAVAILABLE', 'UNKNOWN'].includes(observed.status)) {
        throw new Error('The workspace changed after inspection. Its changes were preserved; inspect it again before Ready.');
      }
      await this.options.store.acceptDesignWorkspaceSnapshot(run.taskId, observed.id);
    }
    const generation = await this.ensureOpenedCandidateAvailable({
      designId: run.taskId,
      opened
    });
    if (turn.checkpoint?.boundary !== 'PREVIEW_CANDIDATE_READY') {
      turn = await this.options.store.updateDesignTurnCheckpoint({
        designId: run.taskId,
        turnId: turn.id,
        checkpoint: {
          boundary: 'PREVIEW_CANDIDATE_READY',
          previewGenerationId: generation.id,
          commitSha
        }
      });
    }
    await this.options.previews.cutoverManagedDesignCandidate({
      generationId: generation.id,
      designId: run.taskId,
      settlement: { kind: 'AGENT_TURN', turnId: turn.id, runId: run.id }
    });
  }

  private async publishAndRepair(
    ownership: DesignSourceOwnership,
    initialTurn: DesignTurn,
    opened: DesignOpenedCandidateCheckpoint
  ): Promise<string> {
    let turn = initialTurn;
    let published: PublishedDesignCandidateCheckpoint;
    if (turn.checkpoint?.boundary === 'SOURCE_CAPTURED') {
      assertOpenedSourceMatchesCapture(opened, turn.checkpoint.source);
      published = await this.options.source.publishPreparedCandidateCommit({
        ...ownership,
        checkpoint: opened.source
      });
      try {
        turn = await this.options.store.updateDesignTurnCheckpoint({
          designId: ownership.designId,
          turnId: ownership.turnId,
          checkpoint: { boundary: 'REF_UPDATED_INDEX_PENDING', source: published }
        });
      } catch (error) {
        throw new RecoverableCheckpointWriteError(
          'REF_UPDATED_INDEX_PENDING',
          error
        );
      }
    } else if (turn.checkpoint?.boundary === 'REF_UPDATED_INDEX_PENDING') {
      assertOpenedSourceMatchesCapture(opened, turn.checkpoint.source);
      published = turn.checkpoint.source;
    } else {
      throw new Error('Design source publication has an invalid checkpoint.');
    }
    await this.options.source.repairCandidateIndex({
      ...ownership,
      checkpoint: published
    });
    try {
      await this.options.store.updateDesignTurnCheckpoint({
        designId: ownership.designId,
        turnId: ownership.turnId,
        checkpoint: { boundary: 'INDEX_REPAIRED', source: published }
      });
    } catch (error) {
      throw new RecoverableCheckpointWriteError('INDEX_REPAIRED', error);
    }
    const observed = await this.options.refreshGitEvidence(ownership.designId);
    if (isWorkRepository(ownership.repository) && observed.headSha === published.candidateCommitSha &&
        !observed.stagedCount && !observed.unstagedCount && !observed.untrackedCount && !observed.conflictedCount && !observed.operationInProgress) {
      await this.options.store.acceptDesignWorkspaceSnapshot(ownership.designId, observed.id);
    }
    return published.candidateCommitSha;
  }

  private async openCandidateUnlocked(runInput: RunRecord): Promise<DesignBrowserToolResult> {
    const run = await this.requireActiveDesignRun(runInput.id);
    const detail = await this.options.store.getDesignDetail(run.taskId);
    const turn = detail.turns.find((candidate) => candidate.id === run.generationKey);
    if (!turn || turn.outcome !== undefined) {
      throw new Error('The active Design turn is unavailable.');
    }
    const context = requireReadyContext(detail);
    const snapshot = await this.options.store.snapshot();
    const before = snapshot.gitSnapshots.find(
      (candidate) => candidate.id === run.beforeGitSnapshotId
    );
    if (!before?.headSha || before.taskId !== run.taskId || before.worktreeId !== run.worktreeId) {
      throw new Error('Design run start evidence is unavailable.');
    }
    const ownership: DesignSourceOwnership = {
      designId: run.taskId,
      repository: detail.repository,
      worktree: context.worktree,
      turnId: turn.id,
      runId: run.id
    };
    const captured = await this.options.source.captureCandidate({
      ...ownership,
      expectedParentCommit: before.headSha
    });
    const source: PublishedDesignCandidateCheckpoint =
      captured.kind === 'NO_CHANGE'
        ? {
            repositoryId: detail.repository.id,
            worktreeId: context.worktree.id,
            branchName: context.worktree.branchName,
            expectedParentCommit: before.headSha,
            treeSha: captured.treeSha,
            candidateCommitSha: captured.commitSha
          }
        : await this.options.source.prepareCandidateCommit({
            ...ownership,
            checkpoint: {
              ...captured.checkpoint,
              // Reopening unchanged source must keep the commit already inspected.
              // prepareCandidateCommit verifies its tree, parent, and ownership.
              candidateCommitSha:
                turn.finalOpenedCandidate?.source.treeSha === captured.checkpoint.treeSha &&
                turn.finalOpenedCandidate.source.expectedParentCommit === captured.checkpoint.expectedParentCommit
                  ? turn.finalOpenedCandidate.source.candidateCommitSha
                  : undefined
            }
          });

    await this.closeBrowserRun(run.id);
    let generation = await this.reusableOpenedGeneration(turn, source, detail);
    if (!generation) {
      await this.stopOpenedCandidate(turn).catch(() => undefined);
      const prepared = await this.options.previews.prepareManagedDesignExactCommit({
        context,
        commitSha: source.candidateCommitSha,
        runId: run.id
      });
      try {
        await this.requireActiveDesignRun(run.id);
      } catch (error) {
        await this.options.previews.stopManagedDesignCandidate(prepared.generation.id, errorText(error));
        throw error;
      }
      generation = await this.options.previews.executeManagedDesignCandidate(prepared, {
        designId: run.taskId,
        onCandidateReady: async () => undefined
      });
    }
    let lease: Awaited<ReturnType<DesignPreviewService['openManagedDesignBrowserLease']>> | undefined;
    try {
      await this.requireActiveDesignRun(run.id);
      lease = await this.options.previews.openManagedDesignBrowserLease(generation.id);
      await this.requireActiveDesignRun(run.id);
      const observation = await this.options.browser.openCandidate({
        designId: run.taskId,
        runId: run.id,
        generationId: generation.id,
        origin: lease.origin,
        entryPath: lease.entryPath,
        allowedOrigins: lease.allowedOrigins,
        lease
      });
      await this.requireActiveDesignRun(run.id);
      await this.options.previews.publishManagedDesignCandidateCanvas(generation.id);
      await this.options.store.updateDesignOpenedCandidate({
        designId: run.taskId,
        turnId: turn.id,
        candidate: { source, previewGenerationId: generation.id, target: detail.task.designPreviewTarget }
      });
      this.emitUpdated(run.taskId, {
        reason: 'candidate-opened-for-verification',
        runId: run.id
      });
      return { text: formatBrowserObservation(observation) };
    } catch (error) {
      const failures: unknown[] = [];
      try {
        await lease?.close();
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
      try {
        await this.closeBrowserRun(run.id);
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
      if (generation.id !== turn.finalOpenedCandidate?.previewGenerationId) {
        try {
          await this.options.previews.stopManagedDesignCandidate(generation.id, `its opening failed: ${errorText(error)}`);
        } catch (cleanupError) {
          failures.push(cleanupError);
        }
      }
      if (failures.length > 0) {
        throw new AggregateError(
          [error, ...failures],
          'The failed Design candidate did not clean up completely.'
        );
      }
      throw error;
    }
  }

  private async reusableOpenedGeneration(
    turn: DesignTurn,
    source: PublishedDesignCandidateCheckpoint,
    detail: DesignDetailSnapshot
  ): Promise<PreviewGenerationRecord | undefined> {
    const opened = turn.finalOpenedCandidate;
    if (!opened || !sameSource(opened.source, source) || JSON.stringify(opened.target) !== JSON.stringify(detail.task.designPreviewTarget)) return undefined;
    const generation = await this.options.store.getPreviewGeneration(
      opened.previewGenerationId
    );
    if (!isLiveVerificationCandidate(generation, turn.designId, source)) return undefined;
    try { return await this.options.previews.requireLiveDesignCandidate(generation.id); }
    catch { return undefined; }
  }

  private async ensureOpenedCandidateAvailable(input: {
    designId: string;
    opened: DesignOpenedCandidateCheckpoint;
  }): Promise<PreviewGenerationRecord> {
    const existing = await this.options.store.getPreviewGeneration(
      input.opened.previewGenerationId
    );
    if (isLiveVerificationCandidate(existing, input.designId, input.opened.source)) {
      await this.options.previews.requireLiveDesignCandidate(existing.id);
      return existing;
    }
    throw new Error('The inspected Preview generation stopped. Inspect the new candidate before Ready.');
  }

  private async requireActiveDesignRun(runId: string): Promise<RunRecord> {
    const run = await this.options.store.getRun(runId);
    if (
      !run ||
      run.mode !== 'DESIGN' ||
      !['RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT'].includes(run.status)
    ) {
      throw new Error('inspect_design requires the current active Design Run.');
    }
    const detail = await this.options.store.getDesignDetail(run.taskId);
    const turn = detail.turns.find((candidate) => candidate.id === run.generationKey);
    if (
      detail.task.kind !== 'DESIGN' ||
      !turn ||
      turn.outcome !== undefined ||
      turn.runId !== run.id ||
      detail.currentWorktree?.id !== run.worktreeId
    ) {
      throw new Error('inspect_design does not own this Design workspace.');
    }
    return run;
  }

  private async stopOpenedCandidate(turn: DesignTurn): Promise<void> {
    if (!turn.finalOpenedCandidate) return;
    const generation = await this.options.store.getPreviewGeneration(
      turn.finalOpenedCandidate.previewGenerationId
    );
    if (generation?.routingState === 'CANDIDATE') {
      await this.options.previews.stopManagedDesignCandidate(generation.id, 'a new candidate replaces it.');
    }
  }

  private async recoverTurn(
    detail: DesignDetailSnapshot,
    turn: DesignTurn
  ): Promise<void> {
    let run = await this.options.store.getRunByGenerationKey(detail.design.id, turn.id);
    if (!run) {
      if (turn.checkpoint?.boundary === 'QUEUED') {
        if (this.accepting) await this.dispatchUnlocked(detail.design.id);
        return;
      }
      await this.options.store.settleDesignTurn({
        designId: detail.design.id,
        turnId: turn.id,
        outcome: 'NEEDS_ATTENTION',
        failureReason: 'The Design update lost its durable agent run.'
      });
      return;
    }
    if (!turn.runId) {
      await this.options.store.linkDesignTurnRun({
        designId: detail.design.id,
        turnId: turn.id,
        runId: run.id
      });
    }
    run = (await this.options.store.getRun(run.id)) ?? run;
    if (ACTIVE_RUN_STATUSES.has(run.status)) return;
    await this.settleRunUnlocked(run.id);
  }

  private async restartReadyRevisionUnlocked(
    detail: DesignDetailSnapshot,
    revisionId?: string
  ): Promise<void> {
    const revision = revisionId
      ? detail.revisions.find((candidate) => candidate.id === revisionId)
      : detail.revisions.at(-1);
    if (!revision) {
      throw new Error(
        revisionId
          ? 'The selected Design version is unavailable.'
          : 'This Design does not have a ready revision to restart.'
      );
    }
    if (detail.task.workflowPhase === 'ARCHIVED') throw new UserFacingError('Archived Designs do not restart Preview.');
    if (detail.turns.some((turn) => !turn.outcome)) throw new UserFacingError('Wait for the Design turn before changing versions.');
    const context = requireReadyContext(detail);
    await this.options.previews.restartManagedDesign({
      context: { ...context, task: { ...context.task, designPreviewTarget: revision.target ?? context.task.designPreviewTarget } },
      commitSha: revision.commitSha,
      designRevisionId: revision.id
    });
  }

  private async acceptRunObservation(run: RunRecord): Promise<void> {
    const state = await this.options.store.snapshot();
    const task = state.tasks.find((item) => item.id === run.taskId);
    if (!isWorkRepository(state.repositories.find((item) => item.id === task?.repositoryId))) return;
    const before = state.gitSnapshots.find((item) => item.id === run.beforeGitSnapshotId);
    const after = state.gitSnapshots.find((item) => item.id === run.afterGitSnapshotId);
    if (after && before && after.headSha === before.headSha && after.branch === before.branch &&
        after.gitCommonDir === before.gitCommonDir && !after.conflictedCount && !after.operationInProgress) {
      await this.options.store.acceptDesignWorkspaceSnapshot(run.taskId, after.id);
    }
  }

  private canKeepReadyWithoutChange(detail: DesignDetailSnapshot): boolean {
    const previous = detail.revisions.at(-1);
    if (!previous || JSON.stringify(previous.target) !== JSON.stringify(detail.task.designPreviewTarget)) return false;
    // The captured commit includes its configuration; unchanged source and target
    // keep the same verified result without introducing a second configuration owner.
    return true;
  }

  private async settleTerminalFailure(
    designId: string,
    turnId: string,
    run: RunRecord
  ): Promise<void> {
    await this.options.ensurePostRunEvidence(run.id);
    await this.acceptRunObservation((await this.options.store.getRun(run.id)) ?? run);
    await this.options.store.settleDesignTurn({
      designId,
      turnId,
      outcome: run.status === 'INTERRUPTED' ? 'CANCELED' : 'FAILED',
      failureReason:
        run.status === 'INTERRUPTED'
          ? undefined
          : boundedReason(run.terminalReason, 'The Design agent did not complete the update.')
    });
  }

  private emitUpdated(designId: string, payload: unknown): void {
    this.options.events.emit({
      type: 'design.updated',
      scope: { kind: 'DESIGN', designId },
      payload,
      at: new Date().toISOString()
    });
  }

  private async dispatchNextUnlocked(designId: string): Promise<void> {
    if (!this.accepting || this.shuttingDown) return;
    await this.dispatchUnlocked(designId);
  }

  private assertAccepting(): void {
    if (!this.accepting || this.shuttingDown) {
      throw new Error('Design updates are not accepting work.');
    }
  }

  private async closeBrowserRun(runId: string): Promise<void> {
    try {
      await this.options.browser.closeRun(runId);
    } catch {
      // The browser owner keeps failed cleanup state so one bounded retry can
      // finish a transient daemon or filesystem failure in this process.
      await this.options.browser.closeRun(runId);
    }
  }

  private withDesignLock<T>(designId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(designId) ?? Promise.resolve();
    const operation = previous.catch(() => undefined).then(work);
    this.locks.set(designId, operation);
    return operation.finally(() => {
      if (this.locks.get(designId) === operation) this.locks.delete(designId);
    });
  }
}

function rejectedReasons(results: readonly PromiseSettledResult<unknown>[]): unknown[] {
  return results
    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    .map((result) => result.reason);
}

function requireReadyContext(detail: DesignDetailSnapshot): DesignPreviewContext {
  if (
    detail.task.kind !== 'DESIGN' ||
    !detail.currentIteration ||
    !detail.currentWorktree ||
    detail.currentWorktree.status !== 'PRESENT'
  ) {
    throw new Error('Design workspace is not ready.');
  }
  return {
    task: detail.task,
    iteration: detail.currentIteration,
    worktree: detail.currentWorktree
  };
}

function promptForTurn(
  detail: DesignDetailSnapshot,
  turn: DesignTurn,
  context: DesignPreviewContext,
  currentCommitSha: string,
  userContext: string
): string {
  const referenceContext = turn.referenceIds.map((referenceId) => {
    const reference = detail.references.find(
      (candidate) => candidate.id === referenceId
    );
    const attachment = reference
      ? detail.attachments.find(
          (candidate) => candidate.id === reference.attachmentId
        )
      : undefined;
    if (!reference || !attachment) {
      throw new Error('Design refinement reference context is unavailable.');
    }
    return reference.projectAssetPath
      ? `${attachment.displayName} (editable project asset: ${reference.projectAssetPath})`
      : attachment.displayName;
  });
  if (turn.messageSource === 'TASK_PROMPT') {
    return buildInitialDesignPrompt({
      task: context.task,
      worktree: context.worktree,
      initialCommitSha: currentCommitSha,
      userContext,
      referenceContext
    });
  }
  const entry = detail.conversation.find((candidate) => candidate.turn.id === turn.id);
  if (!entry) throw new Error('Design refinement message is unavailable.');
  const latestReadyCommitSha = detail.revisions.at(-1)?.commitSha ?? currentCommitSha;
  return buildDesignTurnPrompt({
    task: context.task,
    worktree: context.worktree,
    message: entry.userMessage,
    latestReadyCommitSha,
    userContext,
    referenceContext,
    recentConversation: detail.conversation
      .filter((candidate) => candidate.turn.order < turn.order)
      .slice(-6)
      .map((candidate) =>
        [
          candidate.assistantMessage
            ? `Design agent: ${candidate.assistantMessage}`
            : undefined,
          candidate.turn.failureReason
            ? `Task Monki update failure: ${candidate.turn.failureReason}`
            : undefined
        ]
          .filter(Boolean)
          .join('\n')
      ),
    readyStateContext: detail.readyContext
      .filter((candidate) => candidate.revision.id !== detail.revisions.at(-1)?.id)
      .map((candidate) => {
        const source = candidate.sourceRevisionOrdinal
          ? ` restored from Ready state ${candidate.sourceRevisionOrdinal}`
          : '';
        const request = candidate.userRequest
          ? ` — request: ${boundedReadyRequest(candidate.userRequest)}`
          : '';
        return `Ready state ${candidate.revision.ordinal}${source}, ${candidate.revision.createdAt}, commit ${candidate.revision.commitSha}${request}`;
      })
  });
}

function boundedReadyRequest(value: string): string {
  const compact = value.replace(/\s+/gu, ' ').trim();
  return compact.length <= 800 ? compact : `${compact.slice(0, 797)}...`;
}

function isActiveReadyGeneration(
  generation: PreviewGenerationRecord | undefined
): boolean {
  return generation?.state === 'READY' && generation.routingState === 'ACTIVE';
}

function requireFinalOpenedCandidate(
  turn: DesignTurn
): DesignOpenedCandidateCheckpoint {
  if (!turn.finalOpenedCandidate) {
    throw new Error(
      'The Design agent did not open and verify its final source candidate.'
    );
  }
  return turn.finalOpenedCandidate;
}

function requireSourceActionCommit(
  action: Extract<DesignSourceAction, { kind: 'RESTORE' }>
): string {
  if (
    action.checkpoint.boundary !== 'WORKTREE_MATERIALIZED' &&
    action.checkpoint.boundary !== 'PREVIEW_CANDIDATE_READY'
  ) {
    throw new Error('Design restore source is not ready for Preview.');
  }
  return action.checkpoint.targetCommitSha;
}

function assertOpenedSourceMatchesCapture(
  opened: DesignOpenedCandidateCheckpoint,
  captured: {
    repositoryId: string;
    worktreeId: string;
    branchName: string;
    expectedParentCommit: string;
    treeSha: string;
    candidateCommitSha?: string;
  }
): void {
  if (
    opened.source.repositoryId !== captured.repositoryId ||
    opened.source.worktreeId !== captured.worktreeId ||
    opened.source.branchName !== captured.branchName ||
    opened.source.expectedParentCommit !== captured.expectedParentCommit ||
    opened.source.treeSha !== captured.treeSha ||
    (captured.candidateCommitSha !== undefined &&
      opened.source.candidateCommitSha !== captured.candidateCommitSha)
  ) {
    throw new Error(
      'The final Design source changed after the final candidate was opened.'
    );
  }
}

function sameSource(
  left: DesignOpenedCandidateCheckpoint['source'],
  right: DesignOpenedCandidateCheckpoint['source']
): boolean {
  return (
    left.repositoryId === right.repositoryId &&
    left.worktreeId === right.worktreeId &&
    left.branchName === right.branchName &&
    left.expectedParentCommit === right.expectedParentCommit &&
    left.treeSha === right.treeSha &&
    left.candidateCommitSha === right.candidateCommitSha
  );
}

function isLiveVerificationCandidate(
  generation: PreviewGenerationRecord | undefined,
  designId: string,
  source: DesignOpenedCandidateCheckpoint['source']
): generation is PreviewGenerationRecord {
  return Boolean(
    generation &&
      generation.taskId === designId &&
      generation.state === 'READY' &&
      generation.routingState === 'CANDIDATE' &&
      generation.source.type === 'EXACT_COMMIT' &&
      generation.source.commitSha === source.candidateCommitSha &&
      generation.source.designRevisionId === undefined
  );
}

function formatBrowserObservation(observation: {
  snapshot: string;
  console: string;
  errors: string;
}): string {
  return [
    `Snapshot:\n${observation.snapshot}`,
    `Console:\n${observation.console}`,
    `Runtime errors:\n${observation.errors}`
  ].join('\n\n');
}

function boundedReason(error: unknown, fallback: string): string {
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : fallback;
  return message.length <= 1_000 ? message : `${message.slice(0, 997)}...`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
