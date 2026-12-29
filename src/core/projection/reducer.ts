import { isTurnUnderWay } from '../../shared/chat';
import type {
  DomainEvent,
  AgentReviewFinding,
  AgentReviewResolvedFinding,
  AgentReviewResult,
  ReviewFindingDecision,
  ReviewRequestItemDecision,
  ReviewWalkthroughState,
  Finding,
  HealthStatus,
  RunRecord,
  StatusProjection,
  Task,
  TaskSnapshot,
  PullRequestSnapshotRecord
} from '../../shared/contracts';
import {
  REVIEW_FINDING_DECISION_LIMIT,
  REVIEW_REQUEST_ITEM_DECISION_LIMIT,
  REVIEW_WALKTHROUGH_UNAVAILABLE_REASONS,
  TASK_STORE_SCHEMA_VERSION,
  awaitsDecision,
  createInitialProjection,
  isDetachedRunMode,
  isImplementationRunMode,
  reviewGateStatusFromResult
} from '../../shared/contracts';

export interface StoreState extends TaskSnapshot {}

export function createEmptyState(): StoreState {
  return {
    schemaVersion: TASK_STORE_SCHEMA_VERSION,
    repositories: [],
    boards: [],
    tasks: [],
    chats: [],
    chatMessages: [],
    designTurns: [],
    designReferences: [],
    designRevisions: [],
    designSourceActions: [],
    iterations: [],
    worktrees: [],
    gitSnapshots: [],
    githubRepositories: [],
    branchPublications: [],
    pullRequests: [],
    ciRollups: [],
    reviewRollups: [],
    mergeSnapshots: [],
    runs: [],
    agentServers: [],
    agentSessions: [],
    agentItems: [],
    agentPlanRevisions: [],
    agentUsageSnapshots: [],
    agentSettingsObservations: [],
    agentSubagentObservations: [],
    interactionRequests: [],
    previewGenerations: [],
    events: [],
    artifacts: [],
    attachments: []
  };
}

export function applyEventToState(state: StoreState, event: DomainEvent): StoreState {
  const next: StoreState = {
    schemaVersion: state.schemaVersion,
    repositories: [...state.repositories],
    boards: [...state.boards],
    tasks: [...state.tasks],
    chats: [...state.chats],
    chatMessages: [...state.chatMessages],
    designTurns: [...state.designTurns],
    designReferences: [...state.designReferences],
    designRevisions: [...state.designRevisions],
    designSourceActions: [...state.designSourceActions],
    iterations: [...state.iterations],
    worktrees: [...state.worktrees],
    gitSnapshots: [...state.gitSnapshots],
    githubRepositories: [...state.githubRepositories],
    branchPublications: [...state.branchPublications],
    pullRequests: [...state.pullRequests],
    ciRollups: [...state.ciRollups],
    reviewRollups: [...state.reviewRollups],
    mergeSnapshots: [...state.mergeSnapshots],
    runs: [...state.runs],
    agentServers: [...state.agentServers],
    agentSessions: [...state.agentSessions],
    agentItems: [...state.agentItems],
    agentPlanRevisions: [...state.agentPlanRevisions],
    agentUsageSnapshots: [...state.agentUsageSnapshots],
    agentSettingsObservations: [...state.agentSettingsObservations],
    agentSubagentObservations: [...state.agentSubagentObservations],
    interactionRequests: [...state.interactionRequests],
    previewGenerations: [...state.previewGenerations],
    events: [...state.events, event],
    artifacts: [...state.artifacts],
    attachments: [...state.attachments]
  };

  const taskIndex = next.tasks.findIndex((task) => task.id === event.taskId);
  const runIndex = event.runId ? next.runs.findIndex((run) => run.id === event.runId) : -1;

  if (taskIndex === -1 && event.type !== 'TASK_CREATED') {
    return next;
  }

  if (event.type === 'TASK_CREATED') {
    return next;
  }

  // Preview is an independent Task Monki domain. Its lifecycle is persisted in
  // preview collections and must never advance or rewrite task workflow truth.
  if (event.type.startsWith('PREVIEW_')) {
    return next;
  }

  if (runIndex >= 0) {
    next.runs[runIndex] = reduceRun(next.runs[runIndex], event);
  }

  if (taskIndex >= 0) {
    const task = next.tasks[taskIndex];
    const eventTargetsCurrentIteration =
      !event.iterationId || !task.currentIterationId || event.iterationId === task.currentIterationId;
    if (!eventTargetsCurrentIteration) {
      return next;
    }
    const currentRun = event.runId
      ? next.runs.find((run) => run.id === event.runId)
      : next.runs.find((run) => run.id === task.currentRunId);
    if (
      event.runId &&
      event.runId !== task.currentRunId &&
      isAgentRunScopedEvent(event.type) &&
      !isDetachedRunEvent(task, event, currentRun)
    ) {
      return next;
    }
    // A Preview conversation or a question in Ask is telemetry beside
    // the task: it never changes the task's workflow, run projection, or review gate.
    if (isConversationRunEvent(event, currentRun)) {
      return next;
    }

    next.tasks[taskIndex] = {
      ...task,
      workflowPhase: reduceWorkflowPhase(task, event, currentRun),
      projection: reduceProjection(task.projection, event, currentRun),
      updatedAt: event.receivedAt
    };
  }

  return next;
}

function isAgentRunScopedEvent(eventType: DomainEvent['type']): boolean {
  return (
    eventType.startsWith('AGENT_') ||
    eventType === 'IMPLEMENTATION_OUTCOME_READY' ||
    eventType === 'TURN_FILES_CHANGED' ||
    eventType === 'ARTIFACT_CREATED' ||
    eventType === 'CANCEL_REQUESTED'
  );
}

export function reduceRun(run: RunRecord, event: DomainEvent): RunRecord {
  switch (event.type) {
    case 'AGENT_ACTIVITY_RECEIVED': {
      const terminalStatus = getString(event.payload, 'terminalStatus');
      const eventType = getString(event.payload, 'eventType');
      const messageText = getString(event.payload, 'messageText');

      return {
        ...run,
        eventCount: run.eventCount + 1,
        lastEventAt: event.receivedAt,
        lastEventType: eventType ?? run.lastEventType,
        status:
          terminalStatus === 'completed'
            ? 'COMPLETED'
            : terminalStatus === 'failed'
              ? 'FAILED'
              : terminalStatus === 'interrupted'
                ? 'INTERRUPTED'
                : [
                      'QUEUED',
                      'STARTING'
                    ].includes(run.status) && isAuthoritativeAgentProgress(eventType)
                  ? 'RUNNING'
                  : ['AWAITING_APPROVAL', 'AWAITING_USER_INPUT'].includes(run.status) &&
                      getBoolean(event.payload, 'interactionPending') !== true &&
                      (getBoolean(event.payload, 'resumeConfirmed') === true ||
                        isAuthoritativeAgentProgress(eventType))
                    ? 'RUNNING'
                  : run.status,
        finalMessage: messageText ?? run.finalMessage
      };
    }
    case 'AGENT_INTERACTION_REQUESTED':
      return {
        ...run,
        status:
          getString(event.payload, 'type') === 'USER_INPUT'
            ? 'AWAITING_USER_INPUT'
            : 'AWAITING_APPROVAL',
        lastEventAt: event.receivedAt
      };
    case 'AGENT_INTERACTION_RESOLVED':
      return {
        ...run,
        status: getBoolean(event.payload, 'resumeConfirmed') ? 'RUNNING' : run.status,
        lastEventAt: event.receivedAt
      };
    case 'AGENT_RUN_COMPLETED':
      return {
        ...run,
        status: 'COMPLETED',
        recoveryState: 'NONE',
        endedAt: run.endedAt ?? event.occurredAt,
        finalArtifactId: getString(event.payload, 'finalArtifactId') ?? run.finalArtifactId,
        terminalReason: getString(event.payload, 'terminalReason') ?? run.terminalReason
      };
    case 'AGENT_RUN_FAILED':
      return {
        ...run,
        status: 'FAILED',
        recoveryState: 'NONE',
        endedAt: run.endedAt ?? event.occurredAt,
        finalArtifactId: getString(event.payload, 'finalArtifactId') ?? run.finalArtifactId,
        terminalReason:
          getString(event.payload, 'error') ??
          getString(event.payload, 'terminalReason') ??
          run.terminalReason
      };
    case 'AGENT_RUN_INTERRUPTED':
      return {
        ...run,
        status: 'INTERRUPTED',
        recoveryState: 'NONE',
        endedAt: run.endedAt ?? event.occurredAt,
        finalArtifactId: getString(event.payload, 'finalArtifactId') ?? run.finalArtifactId,
        terminalReason:
          getString(event.payload, 'terminalReason') ??
          getString(event.payload, 'signal') ??
          // A turn whose program ended under it was cut by that, and not by anyone's Stop.
          (run.status === 'RECOVERY_REQUIRED' ? run.terminalReason : undefined) ??
          'interrupted'
      };
    case 'ARTIFACT_CREATED':
      return getString(event.payload, 'kind') === 'agent-final'
        ? {
            ...run,
            finalArtifactId: getString(event.payload, 'artifactId') ?? run.finalArtifactId
          }
        : run;
    case 'AGENT_MUTATION_AMBIGUOUS':
      return {
        ...run,
        status: 'RECOVERY_REQUIRED',
        recoveryState: 'REQUIRES_USER_ACTION',
        terminalReason:
          getString(event.payload, 'reason') ??
          'It is not clear whether the agent got the message.'
      };
    case 'AGENT_RUNTIME_LOST':
      return {
        ...run,
        status: 'RECOVERY_REQUIRED',
        recoveryState: 'RECONCILING',
        terminalReason: getString(event.payload, 'reason') ?? 'The connection to the agent was lost.'
      };
    case 'AGENT_RUNTIME_RECONCILED':
      return {
        ...run,
        status:
          (getString(event.payload, 'status') as RunRecord['status'] | undefined) ??
          run.status,
        recoveryState:
          (getString(
            event.payload,
            'recoveryState'
          ) as RunRecord['recoveryState'] | undefined) ?? run.recoveryState,
        endedAt:
          getBoolean(event.payload, 'terminal') === true
            ? run.endedAt ?? event.occurredAt
            : run.endedAt
      };
    case 'CANCEL_REQUESTED':
      return {
        ...run,
        status: run.status === 'COMPLETED' ? run.status : 'INTERRUPTING'
      };
    default:
      return run;
  }
}

function isAuthoritativeAgentProgress(eventType: string | undefined): boolean {
  return (
    eventType === 'turn/started' ||
    eventType === 'turn/plan/updated' ||
    eventType === 'model/rerouted' ||
    eventType?.startsWith('item/') === true
  );
}

function reduceWorkflowPhase(task: Task, event: DomainEvent, run?: RunRecord): Task['workflowPhase'] {
  if (task.kind === 'DESIGN') {
    return task.workflowPhase;
  }
  switch (event.type) {
    case 'TRANSITION_REQUESTED':
      if (isDetachedRunEvent(task, event, run)) {
        return task.workflowPhase;
      }
      return (getString(event.payload, 'toPhase') as Task['workflowPhase'] | undefined) ?? 'IN_PROGRESS';
    // A message alone does not move finished work: a question about it leaves it where it stands.
    // A request from a review does, and so does the first file a turn changes.
    case 'AGENT_RUN_STARTED':
      return isDetachedRunEvent(task, event, run) ||
        (FINISHED_WORK_PHASES.has(task.workflowPhase) && getBoolean(event.payload, 'reviewRequest') !== true)
        ? task.workflowPhase : 'IN_PROGRESS';
    case 'TURN_FILES_CHANGED':
      return FINISHED_WORK_PHASES.has(task.workflowPhase) ? 'IN_PROGRESS' : task.workflowPhase;
    // A provider's completion, or a reconciliation that finds one, is telemetry: the turn keeps
    // the phase until Task Monki's own Git outcome decides it. A stopped implementation is not
    // review-ready either, so Continue work stays the next action. One that changed no file since the
    // last completed turn leaves that turn's work in Review.
    case 'IMPLEMENTATION_OUTCOME_READY':
      return run &&
        isImplementationRunMode(run.mode) &&
        (run.status === 'COMPLETED' || (!isTurnUnderWay(run.status) && getBoolean(event.payload, 'turnChanged') === false)) &&
        task.workflowPhase === 'IN_PROGRESS'
        ? 'REVIEW'
        : task.workflowPhase;
    case 'TRANSITION_COMPLETED':
      return getString(event.payload, 'toPhase') as Task['workflowPhase'] ?? task.workflowPhase;
    default:
      return task.workflowPhase;
  }
}

const FINISHED_WORK_PHASES: ReadonlySet<Task['workflowPhase']> = new Set(['REVIEW', 'IN_REVIEW', 'DONE']);

const CONVERSATION_RUN_MODES: ReadonlySet<string> = new Set(['PREVIEW', 'SIDE_QUESTION']);

function isConversationRunEvent(event: DomainEvent, run?: RunRecord): boolean {
  const eventMode = getString(event.payload, 'mode');
  return (
    (run !== undefined && CONVERSATION_RUN_MODES.has(run.mode)) ||
    (eventMode !== undefined && CONVERSATION_RUN_MODES.has(eventMode))
  );
}

/** Reviews, questions in Ask, and Preview agent turns run beside the task; their events never move its workflow phase. */
function isDetachedRunEvent(task: Task, event: DomainEvent, run?: RunRecord): boolean {
  const eventMode = getString(event.payload, 'mode');
  return (
    (run !== undefined && isDetachedRunMode(run.mode)) ||
    eventMode === 'REVIEW' ||
    (eventMode !== undefined && CONVERSATION_RUN_MODES.has(eventMode)) ||
    Boolean(event.runId && task.projection.agentReview?.runId === event.runId)
  );
}

export function reduceProjection(
  projection: StatusProjection | undefined,
  event: DomainEvent,
  run?: RunRecord
): StatusProjection {
  const current = projection ?? createInitialProjection(event.receivedAt);
  const base = current;
  const findings = mergeFindings(base.findings, findingsForEvent(event, run));
  if (isAgentReviewProjectionEvent(base, event, run)) {
    return reduceReviewProjection(base, event, run, findings);
  }

  switch (event.type) {
    case 'REPOSITORY_PREFLIGHT_COMPLETED':
      return {
        ...base,
        repositoryPreflight: getString(event.payload, 'status') === 'VALID' ? 'VALID' : 'INVALID',
        health: getString(event.payload, 'status') === 'VALID' ? 'INFO' : 'ERROR',
        summary:
          getString(event.payload, 'status') === 'VALID'
            ? 'Repository preflight passed.'
            : 'The folder could not be read as a Git repository.',
        findings,
        updatedAt: event.receivedAt
      };
    // Preparing a worktree asks nothing of the agent: its turn is requested when it starts
    // (TRANSITION_REQUESTED), so a prepared task is not held as if one were pending.
    case 'TASK_ITERATION_CREATED':
      return {
        ...base,
        worktree: 'CREATING',
        git: 'NOT_INSPECTED',
        summary: 'Task iteration created; preparing isolated worktree.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'WORKTREE_ATTACHED':
      return {
        ...base,
        requestedAction: 'NONE',
        worktree: 'PRESENT',
        health: 'INFO',
        summary: 'Existing work is attached.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'WORKTREE_CREATE_REQUESTED':
      return {
        ...base,
        worktree: 'CREATING',
        summary: 'Creating isolated Git worktree for this task.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'WORKTREE_CREATED':
    case 'WORKTREE_VERIFIED': {
      const status = getString(event.payload, 'status');
      return {
        ...base,
        worktree: isWorktreeProjectionStatus(status) ? status : 'PRESENT',
        // Absent again with the next look at it.
        worktreeDamaged: (event.payload as { damaged?: unknown } | undefined)?.damaged === true ? true : undefined,
        health: status === 'ERROR' || status === 'MISSING' ? 'ERROR' : base.health,
        summary:
          event.type === 'WORKTREE_CREATED'
            ? 'Isolated worktree is ready.'
            : 'Worktree verification completed.',
        findings,
        updatedAt: event.receivedAt
      };
    }
    case 'WORKTREE_FAILED':
      return {
        ...base,
        worktree: 'ERROR',
        health: 'ERROR',
        summary: 'The worktree could not be set up.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'TRANSITION_REQUESTED':
      return {
        ...base,
        requestedAction: 'REQUESTED',
        summary: 'Agent turn requested.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'TRANSITION_COMPLETED':
      return {
        ...base,
        requestedAction: 'SUCCEEDED',
        summary: transitionCompletedSummary(event.payload),
        findings,
        updatedAt: event.receivedAt
      };
    case 'TRANSITION_BLOCKED':
      return {
        ...base,
        requestedAction: 'FAILED',
        health: 'BLOCKED',
        summary: getString(event.payload, 'reason') ?? 'The task could not move on.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_RUN_STARTED':
      return {
        ...base,
        requestedAction: 'STARTING',
        agentRun: 'STARTING',
        agentReview: reduceAgentReview(base.agentReview, event, run),
        summary:
          getString(event.payload, 'mode') === 'IMPLEMENTATION'
            ? 'Starting an implementation turn in the task worktree.'
            : getString(event.payload, 'mode') === 'REVIEW'
              ? 'Starting an agent review of the current diff.'
            : 'Starting an agent turn.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'GIT_SNAPSHOT_CAPTURED': {
      const gitStatus = getGitStatus(event.payload);
      const agentReview = reduceAgentReview(base.agentReview, event, run);
      return {
        ...base,
        git: gitStatus ?? base.git,
        agentReview,
        health:
          gitStatus === 'CONFLICTED' || gitStatus === 'UNAVAILABLE'
            ? 'ERROR'
            : healthAfterReading(base, { git: gitStatus ?? base.git }),
        summary: gitSnapshotSummary(base, agentReview, gitStatus),
        findings,
        updatedAt: event.receivedAt
      };
    }
    case 'REVIEW_REQUEST_ANSWERED':
      return {
        ...base,
        agentReview: reduceAgentReview(base.agentReview, event, run),
        updatedAt: event.receivedAt
      };
    case 'DELIVERY_COMMIT_CREATED':
      return {
        ...base,
        git: 'COMMITTED_UNPUSHED',
        ciChecks: base.githubPullRequest === 'UNLINKED' ? base.ciChecks : 'STALE',
        agentReview: reduceAgentReview(base.agentReview, event, run),
        health: maxHealth(base.health, 'WARNING'),
        summary: 'Delivery commit created. Push and refresh PR status for current GitHub evidence.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'GITHUB_PREFLIGHT_COMPLETED':
      return {
        ...base,
        githubRepository: getGitHubRepositoryStatus(event.payload) ?? base.githubRepository,
        health: preflightNeedsAttention(event.payload) ? maxHealth(base.health, 'WARNING') : base.health,
        summary: preflightNeedsAttention(event.payload) ? 'GitHub or GitLab could not be read.'
          : getGitHubRepositoryStatus(event.payload) === 'READY' ? 'The Git host is ready.' : base.summary,
        findings,
        updatedAt: event.receivedAt
      };
    case 'BRANCH_PUBLISH_REQUESTED':
      return {
        ...base,
        branchPublication: 'PUSHING',
        summary: 'Publishing task branch to remote.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'BRANCH_PUBLISHED':
      return {
        ...base,
        branchPublication: 'PUSHED',
        git: 'PUSHED',
        health: healthAfterReading(base, { branchPublication: 'PUSHED', git: 'PUSHED' }),
        summary: 'Task branch was pushed to the remote.',
        // A push that landed ends the failure an earlier one recorded.
        findings: findings.filter((finding) => finding.code !== 'BRANCH_PUBLISH_FAILED'),
        updatedAt: event.receivedAt
      };
    case 'BRANCH_PUBLISH_FAILED':
      return {
        ...base,
        branchPublication: getString(event.payload, 'status') === 'AMBIGUOUS' ? 'AMBIGUOUS' : 'FAILED',
        health: 'ERROR',
        summary: 'The push failed.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'PR_CREATE_REQUESTED':
      return {
        ...base,
        // Push update takes this path too: an open pull request stays open while its update goes out.
        githubPullRequest: base.githubPullRequest === 'OPEN_DRAFT' || base.githubPullRequest === 'OPEN_READY' ? base.githubPullRequest : 'NOT_CREATED',
        summary: 'Creating or locating a draft pull request.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'PR_SNAPSHOT_CAPTURED':
      return {
        ...base,
        githubPullRequest: getPullRequestStatus(event.payload) ?? base.githubPullRequest,
        githubPullRequestNumber: getNumber(event.payload, 'number') ?? base.githubPullRequestNumber,
        githubPullRequestUrl: getString(event.payload, 'url') ?? base.githubPullRequestUrl,
        summary: `Pull request status: ${getPullRequestStatus(event.payload) ?? 'UNKNOWN'}.`,
        findings,
        updatedAt: event.receivedAt
      };
    case 'CI_ROLLUP_CAPTURED':
      return {
        ...base,
        ciChecks: getCiChecksStatus(event.payload) ?? base.ciChecks,
        health:
          getCiChecksStatus(event.payload) === 'FAILING' || getCiChecksStatus(event.payload) === 'BLOCKED'
            ? 'ERROR'
            : healthAfterReading(base, { ciChecks: getCiChecksStatus(event.payload) ?? base.ciChecks }),
        summary: `GitHub checks: ${getCiChecksStatus(event.payload) ?? 'UNKNOWN'}.`,
        findings,
        updatedAt: event.receivedAt
      };
    case 'REVIEW_ROLLUP_CAPTURED':
      return {
        ...base,
        reviews: getReviewStatus(event.payload) ?? base.reviews,
        health: getReviewStatus(event.payload) === 'CHANGES_REQUESTED' ? 'WARNING' : base.health,
        summary: `GitHub reviews: ${getReviewStatus(event.payload) ?? 'UNKNOWN'}.`,
        findings,
        updatedAt: event.receivedAt
      };
    case 'MERGE_SNAPSHOT_CAPTURED': {
      const merge = getMergeStatus(event.payload) ?? base.merge;
      return {
        ...base,
        merge,
        health:
          merge === 'MERGED'
            ? base.health
            : merge === 'CLOSED_UNMERGED' || merge === 'BLOCKED'
              ? 'ERROR'
              : healthAfterReading(base, { merge }),
        summary:
          merge === 'MERGED'
            ? 'GitHub reports the pull request merged.'
            : `GitHub merge state: ${merge}.`,
        findings,
        updatedAt: event.receivedAt
      };
    }
    case 'GITHUB_SYNC_FAILED':
      return {
        ...base,
        health: maxHealth(base.health, 'WARNING'),
        summary: 'GitHub sync failed; last-known remote state may be stale.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_INTERACTION_REQUESTED':
      return {
        ...base,
        agentRun:
          getString(event.payload, 'type') === 'USER_INPUT'
            ? 'AWAITING_USER_INPUT'
            : 'AWAITING_APPROVAL',
        health: 'WARNING',
        summary:
          getString(event.payload, 'type') === 'USER_INPUT'
            ? 'Agent turn is waiting for user input.'
            : 'Agent turn is waiting for an approval decision.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_INTERACTION_RESOLVED':
      return {
        ...base,
        agentRun: run?.status ?? base.agentRun,
        summary:
          run?.status === 'RUNNING'
            ? 'Agent interaction was resolved and the turn resumed.'
            : 'Agent interaction was resolved; waiting for authoritative turn progress.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_ACTIVITY_RECEIVED':
      return {
        ...base,
        agentRun: run?.status ?? base.agentRun,
        health: run?.status === 'RUNNING' ? 'INFO' : base.health,
        summary: `Latest agent event: ${getString(event.payload, 'eventType') ?? 'unknown'}.`,
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_PROTOCOL_INCIDENT':
      return {
        ...base,
        health: maxHealth(base.health, 'WARNING'),
        summary: 'The agent sent something Task Monki could not read.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'CANCEL_REQUESTED':
      return {
        ...base,
        requestedAction: 'CANCEL_REQUESTED',
        agentRun: base.agentRun === 'COMPLETED' ? base.agentRun : 'INTERRUPTING',
        health: 'WARNING',
        summary: 'Interruption requested; waiting for an authoritative terminal event.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_RUN_COMPLETED':
      return {
        ...base,
        requestedAction: 'SUCCEEDED',
        agentRun: 'COMPLETED',
        agentReview: reduceAgentReview(base.agentReview, event, run),
        health: findings.some((finding) => finding.severity === 'WARNING') ? 'WARNING' : 'HEALTHY',
        summary: 'Agent turn completed. Review the provider result and independent Git evidence.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_RUN_FAILED':
      return {
        ...base,
        requestedAction: 'FAILED',
        agentRun: 'FAILED',
        agentReview: reduceAgentReview(base.agentReview, event, run),
        health: 'ERROR',
        summary: 'The agent failed.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_RUN_INTERRUPTED':
      return {
        ...base,
        requestedAction: 'CANCELED',
        agentRun: 'INTERRUPTED',
        agentReview: reduceAgentReview(base.agentReview, event, run),
        health: 'WARNING',
        summary: 'The agent was stopped.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'ARTIFACT_CREATED':
      return getString(event.payload, 'kind') === 'agent-final'
        ? {
            ...base,
            findings,
            updatedAt: event.receivedAt
          }
        : base;
    case 'AGENT_MUTATION_AMBIGUOUS':
      return {
        ...base,
        requestedAction: 'FAILED',
        agentRun: 'RECOVERY_REQUIRED',
        agentReview: reduceAgentReview(base.agentReview, event, run),
        health: 'WARNING',
        summary:
          'It is not clear whether the agent got the message.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_REVIEW_FINDING_DECIDED':
    case 'REVIEW_REQUEST_ITEM_DECIDED':
      return {
        ...base,
        agentReview: reduceAgentReview(base.agentReview, event, run),
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_RUNTIME_LOST':
      return {
        ...base,
        requestedAction: 'FAILED',
        agentRun: 'RECOVERY_REQUIRED',
        agentReview: reduceAgentReview(base.agentReview, event, run),
        health: 'WARNING',
        summary: 'The connection to the agent was lost.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_RUNTIME_RECONCILED':
      return {
        ...base,
        agentRun:
          (getString(event.payload, 'status') as StatusProjection['agentRun'] | undefined) ??
          base.agentRun,
        agentReview: reduceAgentReview(base.agentReview, event, run),
        health:
          getString(event.payload, 'recoveryState') === 'RECOVERED'
            ? base.health
            : 'WARNING',
        summary:
          getString(event.payload, 'recoveryState') === 'RECOVERED'
            ? 'Agent session state was reconciled after runtime restart.'
            : 'The connection to the agent was lost.',
        findings,
        updatedAt: event.receivedAt
      };
    default:
      return {
        ...base,
        findings,
        updatedAt: event.receivedAt
      };
  }
}

function isAgentReviewProjectionEvent(
  projection: StatusProjection,
  event: DomainEvent,
  run?: RunRecord
): boolean {
  return (
    getString(event.payload, 'mode') === 'REVIEW' ||
    Boolean(
      event.runId &&
        (run?.mode === 'REVIEW' || projection.agentReview?.runId === event.runId)
    )
  );
}

function reduceReviewProjection(
  base: StatusProjection,
  event: DomainEvent,
  run: RunRecord | undefined,
  findings: Finding[]
): StatusProjection {
  // Retain late events in the run history without changing the current review.
  if (
    event.type !== 'AGENT_RUN_STARTED' &&
    (base.agentReview?.runId !== (event.runId ?? run?.id) ||
      base.agentReview?.status === 'STALE')
  ) {
    return base;
  }
  switch (event.type) {
    case 'AGENT_RUN_STARTED':
    case 'AGENT_RUN_COMPLETED':
    case 'AGENT_RUN_FAILED':
    case 'AGENT_RUN_INTERRUPTED':
    case 'ARTIFACT_CREATED':
    case 'AGENT_MUTATION_AMBIGUOUS':
    case 'AGENT_RUNTIME_LOST':
    case 'AGENT_RUNTIME_RECONCILED': {
      const agentReview = reduceAgentReview(base.agentReview, event, run);
      return {
        ...base,
        agentReview,
        findings,
        summary: agentReview?.summary ?? base.summary,
        updatedAt: event.receivedAt
      };
    }
    case 'REVIEW_SNAPSHOT_RECORDED':
      return { ...base, agentReview: reduceAgentReview(base.agentReview, event, run), updatedAt: event.receivedAt };
    case 'AGENT_ACTIVITY_RECEIVED':
      return {
        ...base,
        summary: `Latest agent review event: ${getString(event.payload, 'eventType') ?? 'unknown'}.`,
        findings,
        updatedAt: event.receivedAt
      };
    case 'CANCEL_REQUESTED':
      return {
        ...base,
        summary: 'Agent review stop requested; waiting for the review turn to end.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'AGENT_INTERACTION_REQUESTED':
    case 'AGENT_INTERACTION_RESOLVED':
      return {
        ...base,
        summary: 'Agent review interaction state changed.',
        findings,
        updatedAt: event.receivedAt
      };
    case 'TRANSITION_REQUESTED':
      return {
        ...base,
        findings,
        updatedAt: event.receivedAt
      };
    default:
      return {
        ...base,
        findings,
        updatedAt: event.receivedAt
      };
  }
}

function reduceAgentReview(
  review: StatusProjection['agentReview'] | undefined,
  event: DomainEvent,
  run?: RunRecord
): StatusProjection['agentReview'] {
  const base = review ?? { status: 'NOT_RUN' as const };
  const eventMode = getString(event.payload, 'mode') ?? run?.mode;
  const eventRunId = event.runId ?? run?.id;
  const targetsReviewRun =
    run?.mode === 'REVIEW' ||
    eventMode === 'REVIEW' ||
    (Boolean(base.runId) && Boolean(eventRunId) && base.runId === eventRunId);

  switch (event.type) {
    case 'AGENT_RUN_STARTED': {
      if (eventMode === 'REVIEW') {
        return {
          status: 'RUNNING',
          runId: eventRunId,
          sourceRunId: run?.continuedFromRunId,
          reviewedGitSnapshotId:
            getString(event.payload, 'beforeGitSnapshotId') ?? run?.beforeGitSnapshotId,
          reviewedHeadSha: getString(event.payload, 'reviewedHeadSha'),
          reviewedDirtyFingerprint: getString(event.payload, 'reviewedDirtyFingerprint'),
          summary: 'The agent is reading the changes.',
          findingDecisions: [],
          // A stored walkthrough stays as earlier context until this review's own outcome.
          ...(base.walkthrough?.status === 'STORED' ? { walkthrough: base.walkthrough } : {}),
          updatedAt: event.receivedAt
        };
      }
      // An implementation turn (a follow-up or retry) continues the reviewed work,
      // so the review stays current until the diff differs from the reviewed one,
      // which the next Git snapshot decides. Any other turn leaves the review with
      // no implementation run to belong to, so it becomes earlier context.
      const startedMode = (run?.mode ?? eventMode) as RunRecord['mode'] | undefined;
      if (startedMode && isImplementationRunMode(startedMode)) {
        // The person replied to the agent, so its answer no longer waits on them.
        if (!base.requestAnswer) return base;
        const { requestAnswer: _answered, ...rest } = base;
        return rest;
      }
      if (base.status !== 'NOT_RUN' && base.status !== 'RUNNING') {
        return {
          ...base,
          status: 'STALE',
          summary: 'The agent worked on after this review.',
          updatedAt: event.receivedAt
        };
      }
      return base;
    }
    case 'AGENT_RUN_COMPLETED':
      if (!targetsReviewRun) {
        return base;
      }
      const result = getAgentReviewResult(event.payload);
      const walkthrough = getReviewWalkthroughState(event.payload);
      return {
        ...base,
        status:
          reviewGateStatusFromPayload(event.payload) ??
          reviewGateStatusFromResult(result) ??
          'INCONCLUSIVE',
        finalArtifactId: getString(event.payload, 'finalArtifactId') ?? base.finalArtifactId,
        result,
        summary:
          result?.summary ??
          'The review finished without a clear verdict.',
        ...(walkthrough ? { walkthrough } : {}),
        updatedAt: event.receivedAt
      };
    case 'AGENT_RUN_FAILED':
    case 'AGENT_MUTATION_AMBIGUOUS':
    case 'AGENT_RUNTIME_LOST':
      if (!targetsReviewRun) {
        return base;
      }
      return {
        ...base,
        status: 'FAILED',
        finalArtifactId: getString(event.payload, 'finalArtifactId') ?? base.finalArtifactId,
        summary:
          getString(event.payload, 'error') ??
          getString(event.payload, 'terminalReason') ??
          getString(event.payload, 'reason') ??
          'The review did not finish.',
        updatedAt: event.receivedAt
      };
    case 'ARTIFACT_CREATED':
      if (!targetsReviewRun || getString(event.payload, 'kind') !== 'agent-final') {
        return base;
      }
      return {
        ...base,
        finalArtifactId: getString(event.payload, 'artifactId') ?? base.finalArtifactId,
        updatedAt: event.receivedAt
      };
    case 'AGENT_RUN_INTERRUPTED':
      if (!targetsReviewRun) {
        return base;
      }
      return {
        ...base,
        status: 'CANCELED',
        summary: 'The review was stopped.',
        updatedAt: event.receivedAt
      };
    case 'AGENT_RUNTIME_RECONCILED':
      if (!targetsReviewRun || getBoolean(event.payload, 'terminal') !== true) {
        return base;
      }
      return {
        ...base,
        status:
          getString(event.payload, 'status') === 'COMPLETED'
            ? 'INCONCLUSIVE'
            : getString(event.payload, 'status') === 'INTERRUPTED'
              ? 'CANCELED'
              : 'FAILED',
        summary: 'Agent review state was reconciled after runtime restart.',
        updatedAt: event.receivedAt
      };
    case 'GIT_SNAPSHOT_CAPTURED':
      // A diff back to exactly what was reviewed makes the review current again.
      if (base.status === 'STALE' && base.result && reviewedStateRecorded(base) && !snapshotDiffersFromReview(base, event.payload)) {
        return {
          ...base,
          status: reviewGateStatusFromResult(base.result) ?? 'INCONCLUSIVE',
          summary: base.result.summary,
          updatedAt: event.receivedAt
        };
      }
      if (!isTerminalReviewGate(base) || !snapshotDiffersFromReview(base, event.payload)) {
        return base;
      }
      return {
        ...base,
        status: 'STALE',
        summary: 'The code changed since this review.',
        updatedAt: event.receivedAt
      };
    case 'AGENT_REVIEW_FINDING_DECIDED': {
      // Decisions belong to exactly one review; a decision for another review changes nothing.
      const decision = getReviewFindingDecision(event.payload);
      const decisions = base.findingDecisions ?? [];
      if (
        !decision ||
        !base.runId ||
        decision.reviewRunId !== base.runId ||
        decisions.length >= REVIEW_FINDING_DECISION_LIMIT ||
        decisions.some((candidate) => candidate.id === decision.id)
      ) {
        return base;
      }
      return { ...base, findingDecisions: [...decisions, decision] };
    }
    // A decision on an answer belongs to the review its request followed; one for another review changes nothing.
    case 'REVIEW_REQUEST_ITEM_DECIDED': {
      const decision = getReviewRequestItemDecision(event.payload);
      const decisions = base.requestItemDecisions ?? [];
      if (
        !decision ||
        !base.runId ||
        decision.reviewRunId !== base.runId ||
        decisions.length >= REVIEW_REQUEST_ITEM_DECISION_LIMIT ||
        decisions.some((candidate) => candidate.id === decision.id)
      ) {
        return base;
      }
      const requestItemDecisions = [...decisions, decision];
      // The reply waits on the person while an answer it left to them is not accepted.
      const answer = base.requestAnswer;
      return {
        ...base,
        requestItemDecisions,
        ...(answer?.messageId === decision.messageId
          ? { requestAnswer: { ...answer, awaitingDecision: awaitsDecision(answer, requestItemDecisions) } }
          : {})
      };
    }
    // The exact code the review read was kept.
    case 'REVIEW_SNAPSHOT_RECORDED': {
      const tree = getString(event.payload, 'tree');
      if (!tree || !base.runId || base.runId !== event.runId) return base;
      const change = getString(event.payload, 'changeId');
      return { ...base, reviewedTreeSha: tree, ...(change ? { reviewedChangeId: change } : {}) };
    }
    // The agent's reply to the request after this review settled. The person may have accepted an answer
    // already, while the reply's evidence was still being captured: the wait counts every decision recorded.
    // `needsDecision`, the count of the items, is for the task's activity.
    case 'REVIEW_REQUEST_ANSWERED': {
      const messageId = getString(event.payload, 'messageId');
      const items = (event.payload as Record<string, unknown>).decisionItems;
      if (base.runId !== getString(event.payload, 'reviewRunId') || !messageId || !Array.isArray(items) ||
        !items.every((item) => Number.isSafeInteger(item) && item > 0)) return base;
      const answer = { messageId, decisionItems: items as number[] };
      return {
        ...base,
        requestAnswer: { ...answer, awaitingDecision: awaitsDecision(answer, base.requestItemDecisions ?? []) },
        updatedAt: event.receivedAt
      };
    }
    // Committing the reviewed changes moves the reviewed state to the new commit;
    // the clean tree's fingerprint keeps edits made after it counting.
    case 'DELIVERY_COMMIT_CREATED': {
      const headSha = getString(event.payload, 'headSha');
      if (!isTerminalReviewGate(base) || !headSha) {
        return base;
      }
      // A commit without a file that the review read is not what it read.
      const treeSha = getString(event.payload, 'treeSha');
      if (treeSha && base.reviewedTreeSha && treeSha !== base.reviewedTreeSha) {
        return { ...base, status: 'STALE', summary: 'The commit does not hold all that was reviewed.', updatedAt: event.receivedAt };
      }
      return {
        ...base,
        reviewedHeadSha: headSha,
        reviewedDirtyFingerprint: getString(event.payload, 'dirtyFingerprint'),
        updatedAt: event.receivedAt
      };
    }
    default:
      return base;
  }
}

function gitSnapshotSummary(
  base: StatusProjection,
  agentReview: StatusProjection['agentReview'] | undefined,
  gitStatus: StatusProjection['git'] | undefined
): string {
  if (
    agentReview?.status === 'STALE' &&
    base.agentReview?.status !== 'STALE' &&
    agentReview.summary
  ) {
    return agentReview.summary;
  }
  if (
    agentReview &&
    isTerminalReviewGate(agentReview) &&
    agentReview.summary
  ) {
    return agentReview.summary;
  }
  return `Git snapshot captured: ${gitStatus ?? 'UNKNOWN'}.`;
}

function isTerminalReviewGate(
  review: StatusProjection['agentReview'] | undefined
): boolean {
  return Boolean(
    review &&
      [
        'PASSED',
        'NEEDS_CHANGES',
        'INCONCLUSIVE',
        'FAILED',
        'CANCELED'
      ].includes(review.status)
  );
}

function reviewedStateRecorded(review: NonNullable<StatusProjection['agentReview']>): boolean {
  return Boolean(review.reviewedHeadSha || review.reviewedDirtyFingerprint);
}

function snapshotDiffersFromReview(
  review: NonNullable<StatusProjection['agentReview']>,
  payload: unknown
): boolean {
  if (getBoolean(payload, 'comparisonChanged') === true) return true;
  const headSha = getString(payload, 'headSha');
  const dirtyFingerprint = getString(payload, 'dirtyFingerprint');
  if (review.reviewedHeadSha || review.reviewedDirtyFingerprint) {
    return (
      (Boolean(review.reviewedHeadSha) && review.reviewedHeadSha !== headSha) ||
      (Boolean(review.reviewedDirtyFingerprint) &&
        review.reviewedDirtyFingerprint !== dirtyFingerprint)
    );
  }

  const snapshotId = getString(payload, 'id');
  return Boolean(review.reviewedGitSnapshotId && snapshotId && review.reviewedGitSnapshotId !== snapshotId);
}

function reviewGateStatusFromPayload(
  payload: unknown
): Extract<
  NonNullable<StatusProjection['agentReview']>['status'],
  'PASSED' | 'NEEDS_CHANGES' | 'INCONCLUSIVE'
> | undefined {
  const value = getString(payload, 'agentReviewStatus');
  if (value === 'PASSED' || value === 'NEEDS_CHANGES' || value === 'INCONCLUSIVE') {
    return value;
  }
  return undefined;
}

function getReviewFindingDecision(payload: unknown): ReviewFindingDecision | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const value = (payload as Record<string, unknown>).decision;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const decision = value as ReviewFindingDecision;
  return typeof decision.id === 'string' &&
    typeof decision.reviewRunId === 'string' &&
    typeof decision.findingId === 'string'
    ? structuredClone(decision)
    : undefined;
}

function getReviewRequestItemDecision(payload: unknown): ReviewRequestItemDecision | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const value = (payload as Record<string, unknown>).decision;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const decision = value as ReviewRequestItemDecision;
  return typeof decision.id === 'string' &&
    typeof decision.reviewRunId === 'string' &&
    typeof decision.messageId === 'string' &&
    Number.isInteger(decision.item) &&
    (decision.kind === 'ACCEPT' || decision.kind === 'REOPEN')
    ? structuredClone(decision)
    : undefined;
}

function getAgentReviewResult(payload: unknown): AgentReviewResult | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const value = (payload as Record<string, unknown>).agentReviewResult;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const verdict = isOneOf(getString(record, 'verdict'), [
    'PASSED',
    'NEEDS_CHANGES',
    'INCONCLUSIVE'
  ]);
  const summary = getString(record, 'summary');
  const findingsValue = record.findings;
  if (!verdict || !summary || !Array.isArray(findingsValue)) {
    return undefined;
  }
  const findings = findingsValue
    .map(getAgentReviewFinding)
    .filter((finding): finding is AgentReviewFinding => Boolean(finding));
  const resolvedFindings = (Array.isArray(record.resolvedFindings) ? record.resolvedFindings : [])
    .map(getResolvedFinding)
    .filter((finding): finding is AgentReviewResolvedFinding => Boolean(finding));
  return {
    schemaVersion: 'agent-review/v1',
    verdict,
    summary,
    findings,
    ...(resolvedFindings.length > 0 ? { resolvedFindings } : {})
  };
}

function getAgentReviewFinding(value: unknown): AgentReviewFinding | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const severity = isOneOf(getString(record, 'severity'), [
    'BLOCKER',
    'MAJOR',
    'MINOR',
    'NIT'
  ]);
  const id = getString(record, 'id');
  const title = getString(record, 'title');
  const explanation = getString(record, 'explanation');
  if (!severity || !id || !title || !explanation) {
    return undefined;
  }
  return {
    id,
    severity,
    title,
    explanation,
    path: getString(record, 'path'),
    line: getNumber(record, 'line'),
    endLine: getNumber(record, 'endLine'),
    recommendation: getString(record, 'recommendation'),
    ...(getString(record, 'previousFindingId') ? { previousFindingId: getString(record, 'previousFindingId') } : {})
  };
}

function getResolvedFinding(value: unknown): AgentReviewResolvedFinding | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const previousFindingId = getString(value, 'previousFindingId');
  const title = getString(value, 'title');
  if (!previousFindingId || !title) return undefined;
  const note = getString(value, 'note');
  return { previousFindingId, title, ...(note ? { note } : {}) };
}

/** The walkthrough a review outcome carries, only in a shape the store loads. */
function getReviewWalkthroughState(payload: unknown): ReviewWalkthroughState | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const value = (payload as Record<string, unknown>).agentReviewWalkthrough;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  if (getString(value, 'status') === 'UNAVAILABLE') {
    const reason = isOneOf(getString(value, 'reason'), REVIEW_WALKTHROUGH_UNAVAILABLE_REASONS);
    return reason ? { status: 'UNAVAILABLE', reason } : undefined;
  }
  const reviewRunId = getString(value, 'reviewRunId');
  const artifactId = getString(value, 'artifactId');
  return getString(value, 'status') === 'STORED' && reviewRunId && artifactId ? { status: 'STORED', reviewRunId, artifactId } : undefined;
}

function findingsForEvent(event: DomainEvent, run?: RunRecord): Finding[] {
  if (event.type === 'AGENT_PROTOCOL_INCIDENT') {
    return [
      {
        id: `${event.id}:protocol`,
        code: 'AGENT_PROTOCOL_INCIDENT',
        severity: 'WARNING',
        message:
          getString(event.payload, 'parseError') ??
          'The agent sent something Task Monki could not read.',
        createdAt: event.receivedAt
      }
    ];
  }

  if (event.type === 'AGENT_MUTATION_AMBIGUOUS') {
    return [
      {
        id: `${event.id}:ambiguous-mutation`,
        code: 'AGENT_MUTATION_AMBIGUOUS',
        severity: 'WARNING',
        message:
          getString(event.payload, 'reason') ??
          'It is not clear whether the agent got the message.',
        createdAt: event.receivedAt
      }
    ];
  }

  if (event.type === 'WORKTREE_FAILED') {
    return [
      {
        id: `${event.id}:worktree`,
        code: 'WORKTREE_OPERATION_FAILED',
        severity: 'ERROR',
        message: getString(event.payload, 'error') ?? 'The worktree could not be set up.',
        createdAt: event.receivedAt
      }
    ];
  }

  if (event.type === 'TRANSITION_BLOCKED') {
    return [
      {
        id: `${event.id}:transition-blocked`,
        code: 'WORKFLOW_TRANSITION_BLOCKED',
        severity: 'BLOCKED',
        message: getString(event.payload, 'reason') ?? 'Transition blocked.',
        createdAt: event.receivedAt
      }
    ];
  }

  if (event.type === 'GITHUB_PREFLIGHT_COMPLETED' && preflightNeedsAttention(event.payload)) {
    return [
      {
        id: `${event.id}:github-preflight`,
        code: 'GITHUB_PREFLIGHT_NOT_READY',
        severity: 'WARNING',
        message: getString(event.payload, 'error') ?? 'GitHub or GitLab could not be read.',
        createdAt: event.receivedAt
      }
    ];
  }

  if (event.type === 'BRANCH_PUBLISH_FAILED') {
    return [
      {
        id: `${event.id}:branch-publish`,
        code: 'BRANCH_PUBLISH_FAILED',
        severity: 'ERROR',
        message: getString(event.payload, 'error') ?? 'The push failed.',
        createdAt: event.receivedAt
      }
    ];
  }

  if (event.type === 'MERGE_SNAPSHOT_CAPTURED' && getString(event.payload, 'status') === 'CLOSED_UNMERGED') {
    return [
      {
        id: `${event.id}:closed-unmerged`,
        code: 'PR_CLOSED_WITHOUT_MERGE',
        severity: 'ERROR',
        message: 'GitHub reports the pull request was closed without merge.',
        createdAt: event.receivedAt
      }
    ];
  }

  return [];
}

function mergeFindings(existing: Finding[], additions: Finding[]): Finding[] {
  if (additions.length === 0) {
    return existing;
  }

  const byCode = new Map(existing.map((finding) => [finding.code, finding]));
  for (const finding of additions) {
    byCode.set(finding.code, finding);
  }
  return [...byCode.values()];
}

/** Delivery readings that make a task ERROR while they hold. */
const DELIVERY_PROBLEMS = {
  git: ['CONFLICTED', 'UNAVAILABLE'],
  ciChecks: ['FAILING', 'BLOCKED'],
  merge: ['BLOCKED', 'CLOSED_UNMERGED'],
  branchPublication: ['FAILED', 'AMBIGUOUS']
} as const satisfies Partial<Record<keyof StatusProjection, readonly string[]>>;

type DeliveryReading = Partial<Pick<StatusProjection, keyof typeof DELIVERY_PROBLEMS>>;

function isDeliveryProblem(field: keyof typeof DELIVERY_PROBLEMS, value: string): boolean {
  return (DELIVERY_PROBLEMS[field] as readonly string[]).includes(value);
}

/**
 * Health after a delivery reading. A reading that clears a problem (conflicts
 * resolved, checks passing, a merge no longer blocked, a push that landed)
 * leaves an ERROR task with the health of what still stands; health is
 * otherwise kept, as no other reading says what raised it.
 */
function healthAfterReading(base: StatusProjection, reading: DeliveryReading): HealthStatus {
  const cleared = (Object.keys(reading) as Array<keyof typeof DELIVERY_PROBLEMS>)
    .some((field) => isDeliveryProblem(field, base[field]) && !isDeliveryProblem(field, reading[field]!));
  return cleared && base.health === 'ERROR' ? standingHealth({ ...base, ...reading }) : base.health;
}

/** The health of what a task still holds, as a finished agent turn sets it for its own findings. */
function standingHealth(projection: StatusProjection): HealthStatus {
  const failed =
    projection.agentRun === 'FAILED' || projection.agentRun === 'LOST' || projection.agentRun === 'RECOVERY_REQUIRED' ||
    projection.repositoryPreflight === 'INVALID' || projection.worktree === 'MISSING' || projection.worktree === 'ERROR' ||
    (Object.keys(DELIVERY_PROBLEMS) as Array<keyof typeof DELIVERY_PROBLEMS>).some((field) => isDeliveryProblem(field, projection[field]));
  if (failed) return 'ERROR';
  return projection.reviews === 'CHANGES_REQUESTED' || projection.findings.some((finding) => finding.severity === 'WARNING')
    ? 'WARNING'
    : 'HEALTHY';
}

function maxHealth(a: HealthStatus, b: HealthStatus): HealthStatus {
  const order: HealthStatus[] = ['HEALTHY', 'INFO', 'WARNING', 'ERROR', 'BLOCKED'];
  return order.indexOf(b) > order.indexOf(a) ? b : a;
}

function getString(payload: unknown, key: string): string | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

function getBoolean(payload: unknown, key: string): boolean | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'boolean' ? value : undefined;
}

function getGitStatus(payload: unknown): StatusProjection['git'] | undefined {
  const value = getString(payload, 'status');
  if (
    value === 'NOT_INSPECTED' ||
    value === 'CLEAN' ||
    value === 'DIRTY' ||
    value === 'COMMITTED_UNPUSHED' ||
    value === 'PUSHED' ||
    value === 'CONFLICTED' ||
    value === 'DIVERGED' ||
    value === 'UNAVAILABLE' ||
    value === 'UNKNOWN'
  ) {
    return value;
  }
  return undefined;
}

function isWorktreeProjectionStatus(value: string | undefined): value is StatusProjection['worktree'] {
  return (
    value === 'NOT_CREATED' ||
    value === 'CREATING' ||
    value === 'PRESENT' ||
    value === 'LOCKED' ||
    value === 'PRUNABLE' ||
    value === 'MISSING' ||
    value === 'REMOVING' ||
    value === 'REMOVED' ||
    value === 'ERROR' ||
    value === 'UNKNOWN'
  );
}

function getGitHubRepositoryStatus(payload: unknown): StatusProjection['githubRepository'] | undefined {
  const value = getString(payload, 'status');
  return isOneOf(value, [
    'NOT_CHECKED',
    'READY',
    'MISSING_REMOTE',
    'NOT_CONNECTED',
    'FORK',
    'LFS_FILES',
    'ERROR',
    'UNKNOWN'
  ]);
}

/** Whether a delivery check found something to put right; a branch the person pushes themselves is as it was, committed. */
function preflightNeedsAttention(payload: unknown): boolean {
  return !['READY', 'FORK', 'LFS_FILES'].includes(getString(payload, 'status') ?? '');
}

function getPullRequestStatus(payload: unknown): PullRequestSnapshotRecord['status'] | undefined {
  const value = getString(payload, 'status');
  return isOneOf(value, [
    'UNLINKED',
    'NOT_CREATED',
    'OPEN_DRAFT',
    'OPEN_READY',
    'CLOSED_UNMERGED',
    'MERGED',
    'UNKNOWN'
  ]);
}

function getCiChecksStatus(payload: unknown): StatusProjection['ciChecks'] | undefined {
  const value = getString(payload, 'status');
  return isOneOf(value, [
    'NOT_APPLICABLE',
    'NO_CHECKS',
    'PENDING',
    'PASSING',
    'FAILING',
    'CANCELED',
    'BLOCKED',
    'STALE',
    'UNKNOWN'
  ]);
}

function getReviewStatus(payload: unknown): StatusProjection['reviews'] | undefined {
  const value = getString(payload, 'status');
  return isOneOf(value, [
    'NOT_APPLICABLE',
    'NOT_REQUESTED',
    'REQUESTED',
    'PENDING',
    'CHANGES_REQUESTED',
    'APPROVED',
    'SATISFIED',
    'STALE',
    'UNKNOWN'
  ]);
}

function getMergeStatus(payload: unknown): StatusProjection['merge'] | undefined {
  const value = getString(payload, 'status');
  return isOneOf(value, [
    'NOT_APPLICABLE',
    'NOT_MERGED',
    'COMPUTING',
    'MERGEABLE',
    'BLOCKED',
    'QUEUED',
    'MERGED',
    'CLOSED_UNMERGED',
    'UNKNOWN'
  ]);
}

function isOneOf<const T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {
  return allowed.includes(value as T) ? (value as T) : undefined;
}

function transitionCompletedSummary(payload: unknown): string {
  const toPhase = getString(payload, 'toPhase');
  return `Workflow moved to ${toPhase ?? 'the requested phase'}.`;
}

function getNumber(payload: unknown, key: string): number | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'number' ? value : undefined;
}
