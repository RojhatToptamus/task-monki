import { validateAgentProfile } from '../../shared/agentProfiles';
import {
  AGENT_REVIEW_FINDING_SEVERITIES,
  ARTIFACT_KINDS,
  ATTACHMENT_MAX_COUNT,
  DOMAIN_EVENT_TYPES,
  REVIEW_FINDING_DECISION_LIMIT,
  REVIEW_FINDING_DISMISS_REASONS,
  REVIEW_FINDING_TEXT_MAX_LENGTH,
  REVIEW_REQUEST_ITEM_DECISION_LIMIT,
  REVIEW_REQUEST_ITEM_LIMIT,
  TASK_STORE_SCHEMA_VERSION,
  isTaskCreationToken,
  reviewDraftProblem
} from '../../shared/contracts';
import type { AgentRunMode, AgentSessionRole } from '../../shared/agent';
import { CHAT_MESSAGE_MAX_LENGTH, CHAT_REFERENCE_LIMIT } from '../../shared/chat';
import { PULL_REQUEST_FEEDBACK_LIMITS, PULL_REQUEST_REVIEWER_STATES } from '../../shared/pullRequestFeedback';
import { parseRemoteRepositoryUrl } from '../../shared/remoteWork';
import { assertReviewRequestRecord } from '../../shared/reviewRounds';
import { REVIEW_WALKTHROUGH_UNAVAILABLE_REASONS } from '../../shared/reviewWalkthrough';
import type { StoreState } from '../projection/reducer';

const WORKFLOW_PHASES = [
  'BACKLOG', 'READY', 'IN_PROGRESS', 'REVIEW', 'IN_REVIEW', 'DONE',
  'BLOCKED', 'CANCELED', 'ARCHIVED'
] as const;
const RESOLUTIONS = [
  'NONE', 'COMPLETED', 'CANCELED', 'NOT_PLANNED', 'DUPLICATE', 'SUPERSEDED'
] as const;
const COMPLETION_POLICIES = [
  'ARTIFACT_ACCEPTANCE', 'LOCAL_ACCEPTANCE', 'MERGED', 'MERGED_AND_VERIFIED', 'MANUAL'
] as const;
// Records keyed by the contract unions, so a new mode or role cannot be left out.
const RUN_MODES = Object.keys({
  ANALYSIS: true, IMPLEMENTATION: true, FOLLOW_UP: true, REVIEW: true,
  SIDE_QUESTION: true, DESIGN: true, PREVIEW: true, BOT: true, COMPACTION: true, SUBAGENT: true
} satisfies Record<AgentRunMode, true>);
const RUN_STATUSES = [
  'QUEUED', 'STARTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT',
  'INTERRUPTING', 'COMPLETED', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'
] as const;
const RECOVERY_STATES = [
  'NONE', 'RECONCILING', 'RECOVERED', 'REQUIRES_USER_ACTION', 'UNRECOVERABLE'
] as const;
const SERVER_STATUSES = [
  'STARTING', 'READY', 'RUNNING', 'DEGRADED', 'STOPPING', 'EXITED', 'FAILED', 'LOST'
] as const;
const SESSION_ROLES = Object.keys({
  PRIMARY: true, ALTERNATIVE: true, REVIEW: true, PREVIEW: true, SIDE: true, SUBAGENT: true
} satisfies Record<AgentSessionRole, true>);
const SESSION_STATUSES = [
  'NOT_MATERIALIZED', 'NOT_LOADED', 'IDLE', 'ACTIVE', 'AWAITING_APPROVAL',
  'AWAITING_USER_INPUT', 'SYSTEM_ERROR', 'ARCHIVED', 'DELETED', 'UNKNOWN'
] as const;
const RELATIONSHIP_STATES = ['ROOT', 'RESOLVED', 'UNRESOLVED', 'CONTRADICTORY'] as const;
const INTERACTION_STATUSES = [
  'PENDING', 'RESPONDING', 'RESOLVED', 'DECLINED', 'CANCELED',
  'ABORTED_SERVER_LOST', 'STALE'
] as const;
const WORKTREE_STATUSES = [
  'NOT_CREATED', 'CREATING', 'PRESENT', 'LOCKED', 'PRUNABLE', 'MISSING',
  'REMOVING', 'REMOVED', 'ERROR', 'UNKNOWN'
] as const;
const GIT_STATUSES = [
  'NOT_INSPECTED', 'CLEAN', 'DIRTY', 'COMMITTED_UNPUSHED', 'PUSHED',
  'CONFLICTED', 'DIVERGED', 'UNAVAILABLE', 'UNKNOWN'
] as const;
const AGENT_RUNTIME_KINDS = ['APP_SERVER', 'HTTP_AGENT', 'ACP_AGENT'] as const;
const AGENT_TRANSPORTS = ['STDIO', 'HTTP_SSE'] as const;
const AGENT_ITEM_TYPES = [
  'USER_MESSAGE', 'AGENT_MESSAGE', 'REASONING_SUMMARY', 'PLAN',
  'COMMAND_EXECUTION', 'FILE_CHANGE', 'MCP_TOOL_CALL', 'DYNAMIC_TOOL_CALL',
  'WEB_SEARCH', 'CONTEXT_COMPACTION', 'REVIEW', 'SUBAGENT', 'OTHER'
] as const;
const AGENT_ITEM_STATUSES = [
  'STARTED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'DECLINED',
  'INTERRUPTED', 'UNKNOWN'
] as const;
const INTERACTION_TYPES = [
  'COMMAND_APPROVAL', 'FILE_CHANGE_APPROVAL', 'PERMISSION_APPROVAL',
  'MCP_ELICITATION', 'USER_INPUT', 'DYNAMIC_TOOL'
] as const;
const INTERACTION_ACTIONS = [
  'ACCEPT', 'ACCEPT_FOR_SESSION', 'ACCEPT_EXEC_POLICY_AMENDMENT',
  'APPLY_NETWORK_POLICY_AMENDMENT', 'GRANT_TURN', 'GRANT_SESSION',
  'ANSWER', 'DECLINE', 'DECLINE_FOR_SESSION', 'CANCEL'
] as const;
const PROVIDER_PERMISSION_ACTIONS = [
  'ACCEPT', 'DECLINE'
] as const;
const PLAN_STEP_STATUSES = ['PENDING', 'IN_PROGRESS', 'COMPLETED'] as const;
const SETTINGS_OBSERVATION_SOURCES = [
  'TASK_MONKI_RESOLUTION', 'THREAD_START_RESPONSE', 'THREAD_RESUME_RESPONSE',
  'THREAD_FORK_RESPONSE', 'THREAD_SETTINGS_NOTIFICATION',
  'MODEL_REROUTED_NOTIFICATION', 'RECOVERY_RESUME_RESPONSE'
] as const;
const SUBAGENT_SOURCES = [
  'THREAD_STARTED_PARENT', 'THREAD_STARTED_FORK', 'THREAD_STARTED_SOURCE',
  'COLLAB_RECEIVER', 'COLLAB_STATE', 'SUBAGENT_ACTIVITY'
] as const;
const SUBAGENT_STATUSES = [
  'PENDING_INIT', 'RUNNING', 'INTERRUPTED', 'COMPLETED', 'ERRORED',
  'SHUTDOWN', 'NOT_FOUND', 'UNKNOWN'
] as const;
const DOMAIN_EVENT_SOURCES = [
  'ui', 'provider', 'process', 'storage', 'repository', 'projection', 'git',
  'github', 'prompt', 'preview'
] as const;
const REQUESTED_ACTION_STATUSES = [
  'NONE', 'REQUESTED', 'STARTING', 'SUCCEEDED', 'FAILED',
  'CANCEL_REQUESTED', 'CANCELED'
] as const;
const REPOSITORY_PREFLIGHT_STATUSES = ['VALID', 'INVALID', 'UNKNOWN'] as const;
const GITHUB_REPOSITORY_STATUSES = [
  'NOT_CHECKED', 'READY', 'MISSING_REMOTE',
  'NOT_CONNECTED', 'FORK', 'LFS_FILES', 'ERROR', 'UNKNOWN'
] as const;
const BRANCH_PUBLICATION_STATUSES = [
  'NOT_PUSHED', 'PUSHING', 'PUSHED', 'FAILED', 'AMBIGUOUS', 'UNKNOWN'
] as const;
const PULL_REQUEST_STATUSES = [
  'UNLINKED', 'NOT_CREATED', 'OPEN_DRAFT', 'OPEN_READY', 'CLOSED_UNMERGED',
  'MERGED', 'UNKNOWN'
] as const;
const CI_CHECK_STATUSES = [
  'NOT_APPLICABLE', 'NO_CHECKS', 'PENDING',
  'PASSING', 'FAILING', 'CANCELED', 'BLOCKED', 'STALE', 'UNKNOWN'
] as const;
const GITHUB_CHECK_STATUSES = ['passed', 'failed', 'pending', 'skipped', 'canceled'] as const;
const REVIEW_STATUSES = [
  'NOT_APPLICABLE', 'NOT_REQUESTED', 'REQUESTED', 'PENDING',
  'CHANGES_REQUESTED', 'APPROVED', 'SATISFIED', 'STALE', 'UNKNOWN'
] as const;
const REVIEW_GATE_STATUSES = [
  'NOT_RUN', 'RUNNING', 'PASSED', 'NEEDS_CHANGES', 'INCONCLUSIVE', 'FAILED',
  'CANCELED', 'STALE'
] as const;
const MERGE_STATUSES = [
  'NOT_APPLICABLE', 'NOT_MERGED', 'COMPUTING', 'MERGEABLE', 'BLOCKED',
  'QUEUED', 'MERGED', 'CLOSED_UNMERGED', 'UNKNOWN'
] as const;
const HEALTH_STATUSES = ['HEALTHY', 'INFO', 'WARNING', 'ERROR', 'BLOCKED'] as const;
const SANDBOXES = ['READ_ONLY', 'WORKSPACE_WRITE', 'DANGER_FULL_ACCESS'] as const;
const APPROVALS_REVIEWERS = ['user', 'auto_review', 'guardian_subagent'] as const;
const PROTOCOL_DIRECTIONS = ['INBOUND', 'OUTBOUND'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const GIT_OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

/**
 * Validates persisted current-schema records before domain code can observe
 * them. Cross-record and managed-file checks remain in SqliteTaskStore, which
 * has the required database and filesystem context.
 */
export function validateCurrentStoreRecords(state: StoreState): void {
  const externalTaskIds = new Set(state.worktrees.filter((worktree) => worktree?.ownership === 'EXTERNAL').map((worktree) => worktree.taskId));
  validateCollection(state.tasks, 'tasks', (task) => {
    strings(task, 'tasks', ['runtimeId', 'title']);
    // Imported checkouts and work opened from GitHub or GitLab can start without a description.
    stringField(task, 'prompt', 'tasks', task.prompt === '' && (externalTaskIds.has(task.id) || task.remoteSource !== undefined));
    if (task.remoteSource !== undefined) {
      // Only a task opened from the item holds it; an alternative keeps the issue through its prompt.
      if (task.kind !== 'NORMAL' || task.forkedFromTaskId !== undefined) invalid('tasks');
      validateTaskRemoteSource(task.remoteSource);
    }
    if (task.agentProfile !== undefined) {
      validateAgentProfile(task.agentProfile);
    }
    if (task.namedByFirstWords !== undefined && task.namedByFirstWords !== true) invalid('tasks');
    if (task.botCheckout !== undefined && task.botCheckout !== true) invalid('tasks');
    if (task.reviewDraft !== undefined && reviewDraftProblem(task.reviewDraft)) invalid('tasks');
    uuidFields(task, 'tasks', ['id', 'repositoryId']);
    enumField(task, 'kind', ['NORMAL', 'DESIGN', 'TALK'] as const, 'tasks');
    enumField(task, 'workflowPhase', WORKFLOW_PHASES, 'tasks');
    enumField(task, 'resolution', RESOLUTIONS, 'tasks');
    enumField(task, 'completionPolicy', COMPLETION_POLICIES, 'tasks');
    integer(task, 'phaseVersion', 'tasks', 1);
    optionalStrings(task, 'tasks', ['creationToken', 'creationRequestFingerprint']);
    optionalUuidFields(task, 'tasks', [
      'currentRunId', 'currentAgentSessionId', 'currentIterationId',
      'currentWorktreeId', 'forkedFromTaskId', 'forkedFromRunId',
      'sourceDesignId', 'sourceDesignRevisionId', 'botId'
    ]);
    uuidArray(task, 'forkedAlternativeTaskIds', 'tasks');
    settings(task.agentSettings, 'tasks.agentSettings');
    timestamp(task, 'createdAt', 'tasks');
    timestamp(task, 'updatedAt', 'tasks');
    projection(task.projection);
  });

  validateCollection(state.chats, 'chats', (chat) => {
    uuidFields(chat, 'chats', ['id', 'taskId']);
    optionalUuidFields(chat, 'chats', ['sessionId']);
    enumField(chat, 'kind', ['MAIN', 'SIDE', 'PREVIEW'], 'chats');
    timestamp(chat, 'createdAt', 'chats');
    timestamp(chat, 'updatedAt', 'chats');
    validateChat(chat);
    if (!state.tasks.some((task) => task.id === chat.taskId) || (chat.kind === 'MAIN') !== (chat.id === chat.taskId)) {
      throw new Error('A chat does not belong to its task.');
    }
  });
  const chatTasks = new Map(state.chats.map((chat) => [chat.id, chat.taskId]));
  validateCollection(state.chatMessages, 'chatMessages', (message) => {
    uuidFields(message, 'chatMessages', ['id', 'chatId', 'taskId']);
    integer(message, 'order', 'chatMessages', 1);
    timestamp(message, 'createdAt', 'chatMessages');
    timestamp(message, 'updatedAt', 'chatMessages');
    validateChatMessage(message);
    if (chatTasks.get(message.chatId) !== message.taskId) throw new Error('A message does not belong to a chat of its task.');
  });

  validateCollection(state.iterations, 'iterations', (iteration) => {
    strings(iteration, 'iterations', ['branchName', 'baseSha']);
    optionalStrings(iteration, 'iterations', ['baseRef']);
    uuidFields(iteration, 'iterations', [
      'id', 'taskId', 'actionRequestId', 'generationKey'
    ]);
    optionalUuidFields(iteration, 'iterations', ['worktreeId']);
    enumField(
      iteration,
      'status',
      ['ACTIVE', 'SUPERSEDED', 'COMPLETED', 'CANCELED'] as const,
      'iterations'
    );
    timestamp(iteration, 'createdAt', 'iterations');
    timestamp(iteration, 'updatedAt', 'iterations');
  });

  validateCollection(state.worktrees, 'worktrees', (worktree) => {
    strings(worktree, 'worktrees', [
      'worktreePath', 'branchName', 'baseSha'
    ]);
    optionalStrings(worktree, 'worktrees', ['baseRef', 'headSha', 'error'], new Set(['error']));
    uuidFields(worktree, 'worktrees', ['id', 'taskId', 'iterationId', 'repositoryId']);
    enumField(worktree, 'status', WORKTREE_STATUSES, 'worktrees');
    enumField(worktree, 'ownership', ['MANAGED', 'EXTERNAL'] as const, 'worktrees');
    timestamp(worktree, 'createdAt', 'worktrees');
    timestamp(worktree, 'updatedAt', 'worktrees');
    optionalTimestamp(worktree, 'lastVerifiedAt', 'worktrees');
  });

  validateCollection(state.gitSnapshots, 'gitSnapshots', (snapshot) => {
    strings(snapshot, 'gitSnapshots', [
      'worktreePath', 'repoRoot', 'gitCommonDir', 'diffStat', 'dirtyFingerprint'
    ], new Set(['diffStat']));
    optionalStrings(snapshot, 'gitSnapshots', [
      'headSha', 'branch', 'baseRef', 'baseSha', 'upstreamRef', 'upstreamSha',
      'operationInProgress', 'treeSha', 'wholeTreeSha', 'changeId'
    ]);
    uuidFields(snapshot, 'gitSnapshots', ['id', 'taskId', 'iterationId', 'worktreeId']);
    optionalUuidFields(snapshot, 'gitSnapshots', ['diffArtifactId']);
    if (snapshot.leftOut !== undefined) stringArray(snapshot, 'leftOut', 'gitSnapshots');
    enumField(snapshot, 'status', GIT_STATUSES, 'gitSnapshots');
    for (const key of [
      'aheadCount', 'behindCount', 'stagedCount', 'unstagedCount', 'untrackedCount',
      'conflictedCount', 'commitsAheadOfBase', 'committedDiffFileCount',
      'workingDiffFileCount'
    ] as const) integer(snapshot, key, 'gitSnapshots', 0);
    timestamp(snapshot, 'capturedAt', 'gitSnapshots');
  });

  validateCollection(state.runs, 'runs', (run) => {
    strings(run, 'runs', ['runtimeId']);
    enumField(run, 'mode', RUN_MODES, 'runs');
    enumField(run, 'origin', ['TASK_MONKI', 'PROVIDER_SUBAGENT'] as const, 'runs');
    enumField(run, 'status', RUN_STATUSES, 'runs');
    enumField(run, 'recoveryState', RECOVERY_STATES, 'runs');
    uuidFields(run, 'runs', [
      'id', 'taskId', 'iterationId', 'worktreeId', 'sessionId',
      'promptArtifactId', 'outputArtifactId', 'diagnosticArtifactId'
    ]);
    optionalStrings(run, 'runs', [
      'providerTurnId', 'generationKey', 'terminalReason', 'lastEventType', 'finalMessage'
    ], new Set(['finalMessage']));
    optionalUuidFields(run, 'runs', [
      'serverInstanceId', 'parentRunId', 'retryOfRunId', 'continuedFromRunId',
      'beforeGitSnapshotId', 'afterGitSnapshotId', 'finalArtifactId'
    ]);
    optionalEnumField(
      run,
      'providerTerminalSource',
      ['TURN_COMPLETED_NOTIFICATION', 'RECOVERY_RESUME_RESPONSE'] as const,
      'runs'
    );
    settings(run.requestedSettings, 'runs.requestedSettings');
    if (run.observedSettings !== undefined) settings(run.observedSettings, 'runs.observedSettings');
    integer(run, 'eventCount', 'runs', 0);
    timestamp(run, 'startedAt', 'runs');
    optionalTimestamp(run, 'lastEventAt', 'runs');
    optionalTimestamp(run, 'endedAt', 'runs');
    if (run.providerTerminalRawMessage !== undefined) {
      protocolReference(run.providerTerminalRawMessage, 'runs.providerTerminalRawMessage');
    }
    if (!Array.isArray(run.attachmentSelection)) invalid('runs');
    if (run.attachmentSelection.length > ATTACHMENT_MAX_COUNT) invalid('runs');
    const selection = run.attachmentSelection.map((attachment) =>
      persistedRecord(attachment, 'runs')
    );
    const attachmentIds = new Set<string>();
    const attachmentOrdinals = new Set<number>();
    for (const record of selection) {
      strings(record, 'runs', ['attachmentId', 'kind', 'mediaType', 'sha256']);
      sha256Field(record, 'sha256', 'runs');
      enumField(record, 'kind', ['image', 'text', 'file'] as const, 'runs');
      integer(record, 'ordinal', 'runs', 0);
      integer(record, 'byteCount', 'runs', 0);
      if (
        attachmentIds.has(record.attachmentId as string) ||
        attachmentOrdinals.has(record.ordinal as number)
      ) invalid('runs');
      attachmentIds.add(record.attachmentId as string);
      attachmentOrdinals.add(record.ordinal as number);
    }
    if (run.attachmentSubmissions !== undefined) {
      if (!Array.isArray(run.attachmentSubmissions)) invalid('runs');
      if (run.attachmentSubmissions.length !== selection.length) invalid('runs');
      for (const [index, submission] of run.attachmentSubmissions.entries()) {
        const record = persistedRecord(submission, 'runs');
        strings(record, 'runs', [
          'attachmentId', 'kind', 'mediaType', 'sha256', 'transport',
          'verifiedAt', 'submittedAt'
        ]);
        sha256Field(record, 'sha256', 'runs');
        enumField(record, 'kind', ['image', 'text', 'file'] as const, 'runs');
        enumField(
          record,
          'transport',
          [
            'native-image', 'native-file', 'embedded-resource',
            'managed-path'
          ] as const,
          'runs'
        );
        const correlation = persistedRecord(record.correlation, 'runs');
        strings(correlation, 'runs', ['kind', 'id']);
        enumField(
          correlation,
          'kind',
          ['provider-turn', 'provider-message', 'client-request'] as const,
          'runs'
        );
        integer(record, 'ordinal', 'runs', 0);
        integer(record, 'byteCount', 'runs', 0);
        timestamp(record, 'verifiedAt', 'runs');
        timestamp(record, 'submittedAt', 'runs');
        const selected = selection[index];
        if (
          !selected ||
          record.attachmentId !== selected.attachmentId ||
          record.ordinal !== selected.ordinal ||
          record.kind !== selected.kind ||
          record.mediaType !== selected.mediaType ||
          record.byteCount !== selected.byteCount ||
          record.sha256 !== selected.sha256 ||
          (correlation.kind === 'provider-turn' &&
            run.providerTurnId !== undefined &&
            correlation.id !== run.providerTurnId)
        ) invalid('runs');
      }
    }
  });

  validateCollection(state.agentServers, 'agentServers', (server) => {
    strings(server, 'agentServers', [
      'runtimeId', 'executable', 'protocolJournalPath'
    ]);
    enumField(server, 'status', SERVER_STATUSES, 'agentServers');
    uuidField(server, 'id', 'agentServers');
    enumField(server, 'runtimeKind', AGENT_RUNTIME_KINDS, 'agentServers');
    enumField(server, 'transport', AGENT_TRANSPORTS, 'agentServers');
    stringArray(server, 'argv', 'agentServers');
    optionalStrings(server, 'agentServers', [
      'runtimeVersion', 'schemaVersion', 'schemaHash', 'exitReason'
    ]);
    optionalNullableString(server, 'signal', 'agentServers');
    optionalInteger(server, 'pid', 'agentServers', 1);
    optionalNullableInteger(server, 'exitCode', 'agentServers');
    timestamp(server, 'startedAt', 'agentServers');
    for (const key of [
      'initializedAt', 'lastHealthAt', 'disconnectedAt', 'exitedAt'
    ] as const) optionalTimestamp(server, key, 'agentServers');
    if (server.runtimeResolution !== undefined) {
      const resolution = persistedRecord(server.runtimeResolution, 'agentServers');
      strings(resolution, 'agentServers', ['selectedExecutable', 'selectedSource']);
      optionalStrings(resolution, 'agentServers', ['selectedVersion']);
      optionalStringArray(resolution, 'selectedLaunchArgv', 'agentServers');
      stringArray(resolution, 'requiredCapabilities', 'agentServers');
      if (!Array.isArray(resolution.probes)) invalid('agentServers');
      for (const probe of resolution.probes) {
        const diagnostic = persistedRecord(probe, 'agentServers');
        strings(diagnostic, 'agentServers', [
          'executable',
          'source',
          'detail'
        ], new Set(['detail']));
        booleanField(diagnostic, 'explicit', 'agentServers');
        booleanField(diagnostic, 'compatible', 'agentServers');
        optionalStrings(diagnostic, 'agentServers', [
          'version',
          'launchForm'
        ]);
        optionalStringArray(diagnostic, 'launchArgv', 'agentServers');
        optionalStringArray(diagnostic, 'missingCapabilities', 'agentServers');
      }
    }
  });

  validateCollection(state.agentSessions, 'agentSessions', (session) => {
    strings(session, 'agentSessions', ['runtimeId', 'worktreePath']);
    enumField(session, 'role', SESSION_ROLES, 'agentSessions');
    enumField(session, 'relationshipState', RELATIONSHIP_STATES, 'agentSessions');
    enumField(session, 'status', SESSION_STATUSES, 'agentSessions');
    uuidFields(session, 'agentSessions', ['id', 'taskId', 'iterationId', 'worktreeId']);
    enumField(session, 'ownership', ['TASK_MONKI'] as const, 'agentSessions');
    booleanField(session, 'materialized', 'agentSessions');
    optionalStrings(session, 'agentSessions', [
      'providerSessionId', 'providerSessionTreeId', 'providerParentSessionId',
      'providerForkedFromSessionId', 'relationshipDetail', 'providerNickname',
      'providerRole', 'delegatedPrompt', 'agentPath'
    ], new Set(['relationshipDetail', 'delegatedPrompt']));
    optionalUuidFields(session, 'agentSessions', [
      'parentSessionId', 'forkedFromSessionId', 'parentRunId'
    ]);
    optionalEnumField(session, 'subagentStatus', SUBAGENT_STATUSES, 'agentSessions');
    settings(session.requestedSettings, 'agentSessions.requestedSettings');
    if (session.observedSettings !== undefined) {
      settings(session.observedSettings, 'agentSessions.observedSettings');
    }
    timestamp(session, 'createdAt', 'agentSessions');
    timestamp(session, 'updatedAt', 'agentSessions');
    optionalTimestamp(session, 'lastAttachedAt', 'agentSessions');
  });

  validateCollection(state.agentItems, 'agentItems', (item) => {
    strings(item, 'agentItems', ['providerItemId']);
    uuidFields(item, 'agentItems', ['id', 'taskId', 'iterationId', 'runId', 'sessionId']);
    optionalUuidFields(item, 'agentItems', ['outputArtifactId']);
    enumField(item, 'type', AGENT_ITEM_TYPES, 'agentItems');
    enumField(item, 'status', AGENT_ITEM_STATUSES, 'agentItems');
    optionalTimestamp(item, 'providerStartedAt', 'agentItems');
    optionalTimestamp(item, 'providerCompletedAt', 'agentItems');
    timestamp(item, 'createdAt', 'agentItems');
    timestamp(item, 'updatedAt', 'agentItems');
    if (item.rawMessage !== undefined) protocolReference(item.rawMessage, 'agentItems.rawMessage');
  });

  validateAgentObservations(state);
  validateInteractions(state);
  validateEvents(state);
  validateGitHubRecords(state);
  validateDesignRecords(state);
  validatePreviewRecords(state);
  validateArtifacts(state);
}

function validateDesignRecords(state: StoreState): void {
  validateCollection(state.designTurns, 'designTurns', (turn) => {
    uuidFields(turn, 'designTurns', ['id', 'designId']);
    strings(turn, 'designTurns', ['clientMessageId']);
    integer(turn, 'order', 'designTurns', 1);
    enumField(
      turn,
      'messageSource',
      ['TASK_PROMPT', 'INLINE_MESSAGE'] as const,
      'designTurns'
    );
    optionalUuidFields(turn, 'designTurns', ['messageArtifactId', 'runId']);
    optionalStrings(turn, 'designTurns', ['attachmentDraftId']);
    uuidArray(turn, 'referenceIds', 'designTurns');
    if (turn.checkpoint !== undefined) validateDesignTurnCheckpoint(turn.checkpoint);
    if (turn.finalOpenedCandidate !== undefined) {
      const opened = persistedRecord(turn.finalOpenedCandidate, 'designTurns');
      validateDesignSourceCheckpoint(opened.source, true);
      uuidField(opened, 'previewGenerationId', 'designTurns');
    }
    optionalEnumField(
      turn,
      'outcome',
      ['READY', 'NO_CHANGE', 'FAILED', 'CANCELED', 'NEEDS_ATTENTION'] as const,
      'designTurns'
    );
    optionalStrings(turn, 'designTurns', ['failureReason'], new Set(['failureReason']));
    timestamp(turn, 'createdAt', 'designTurns');
    optionalTimestamp(turn, 'settledAt', 'designTurns');
    if (
      (turn.messageSource === 'TASK_PROMPT' && turn.messageArtifactId !== undefined) ||
      (turn.messageSource === 'INLINE_MESSAGE' && turn.messageArtifactId === undefined) ||
      (turn.outcome === undefined) !== (turn.settledAt === undefined) ||
      (turn.outcome === undefined) !== (turn.checkpoint !== undefined) ||
      (turn.outcome !== undefined && turn.finalOpenedCandidate !== undefined) ||
      ((turn.outcome === 'FAILED' || turn.outcome === 'NEEDS_ATTENTION') &&
        turn.failureReason === undefined)
    ) {
      invalid('designTurns');
    }
  });

  validateCollection(state.designReferences, 'designReferences', (reference) => {
    uuidFields(reference, 'designReferences', ['id', 'designId', 'attachmentId']);
    enumField(
      reference,
      'role',
      ['REFERENCE', 'PROJECT_ASSET_SOURCE'] as const,
      'designReferences'
    );
    enumField(
      reference,
      'state',
      ['ACTIVE', 'INACTIVE'] as const,
      'designReferences'
    );
    optionalStrings(
      reference,
      'designReferences',
      ['sourceDraftId', 'projectAssetPath']
    );
    optionalTimestamp(reference, 'firstDeliveredAt', 'designReferences');
    timestamp(reference, 'createdAt', 'designReferences');
    optionalTimestamp(reference, 'deactivatedAt', 'designReferences');
    if (
      (reference.state === 'ACTIVE') !== (reference.deactivatedAt === undefined) ||
      (reference.role === 'PROJECT_ASSET_SOURCE') !==
        (reference.projectAssetPath !== undefined)
    ) {
      invalid('designReferences');
    }
  });

  validateCollection(state.designRevisions, 'designRevisions', (revision) => {
    uuidFields(revision, 'designRevisions', ['id', 'designId']);
    integer(revision, 'ordinal', 'designRevisions', 1);
    gitObjectIdField(revision, 'commitSha', 'designRevisions');
    enumField(
      revision,
      'changeSource',
      ['AGENT_TURN', 'RESTORE', 'DUPLICATE'] as const,
      'designRevisions'
    );
    if (revision.changeSource === 'AGENT_TURN') {
      uuidFields(revision, 'designRevisions', ['turnId', 'runId']);
    } else if (revision.changeSource === 'RESTORE') {
      uuidField(revision, 'sourceRevisionId', 'designRevisions');
      creationTokenField(revision, 'clientActionId', 'designRevisions');
    }
    strings(revision, 'designRevisions', ['routeId']);
    timestamp(revision, 'createdAt', 'designRevisions');
  });

  validateCollection(state.designSourceActions, 'designSourceActions', (action) => {
    uuidFields(action, 'designSourceActions', [
      'id',
      'designId',
      'sourceRevisionId'
    ]);
    creationTokenField(action, 'clientActionId', 'designSourceActions');
    enumField(action, 'kind', ['RESTORE', 'DUPLICATE'] as const, 'designSourceActions');
    optionalStrings(
      action,
      'designSourceActions',
      ['failureReason'],
      new Set(['failureReason'])
    );
    timestamp(action, 'createdAt', 'designSourceActions');
    timestamp(action, 'updatedAt', 'designSourceActions');
    const checkpoint = persistedRecord(action.checkpoint, 'designSourceActions');
    if (action.kind === 'RESTORE') {
      validateDesignRestoreCheckpoint(checkpoint);
    } else {
      uuidField(action, 'targetDesignId', 'designSourceActions');
      validateDesignDuplicateCheckpoint(checkpoint);
    }
  });
}

function validateDesignRestoreCheckpoint(
  checkpoint: Record<string, unknown>
): void {
  enumField(
    checkpoint,
    'boundary',
    [
      'RECORDED',
      'SOURCE_CAPTURED',
      'COMMIT_PUBLISHED',
      'WORKTREE_MATERIALIZED',
      'PREVIEW_CANDIDATE_READY'
    ] as const,
    'designSourceActions'
  );
  if (
    checkpoint.boundary === 'SOURCE_CAPTURED' ||
    checkpoint.boundary === 'COMMIT_PUBLISHED'
  ) {
    gitObjectIdField(checkpoint, 'expectedParentCommit', 'designSourceActions');
    gitObjectIdField(checkpoint, 'treeSha', 'designSourceActions');
  }
  if (
    checkpoint.boundary === 'COMMIT_PUBLISHED' ||
    checkpoint.boundary === 'WORKTREE_MATERIALIZED' ||
    checkpoint.boundary === 'PREVIEW_CANDIDATE_READY'
  ) {
    gitObjectIdField(checkpoint, 'targetCommitSha', 'designSourceActions');
  }
  if (checkpoint.boundary === 'PREVIEW_CANDIDATE_READY') {
    uuidField(checkpoint, 'previewGenerationId', 'designSourceActions');
  }
}

function validateDesignDuplicateCheckpoint(
  checkpoint: Record<string, unknown>
): void {
  enumField(
    checkpoint,
    'boundary',
    ['TARGET_CREATED', 'WORKTREE_CREATED', 'PREVIEW_CANDIDATE_READY'] as const,
    'designSourceActions'
  );
  if (checkpoint.boundary === 'PREVIEW_CANDIDATE_READY') {
    uuidField(checkpoint, 'previewGenerationId', 'designSourceActions');
  }
}

function validateDesignTurnCheckpoint(value: unknown): void {
  const checkpoint = persistedRecord(value, 'designTurns');
  enumField(
    checkpoint,
    'boundary',
    [
      'QUEUED',
      'RUN_LINKED',
      'POST_RUN_EVIDENCE_RECORDED',
      'SOURCE_CAPTURED',
      'REF_UPDATED_INDEX_PENDING',
      'INDEX_REPAIRED',
      'PREVIEW_CANDIDATE_READY'
    ] as const,
    'designTurns'
  );
  switch (checkpoint.boundary) {
    case 'QUEUED':
    case 'RUN_LINKED':
      return;
    case 'POST_RUN_EVIDENCE_RECORDED':
      uuidField(checkpoint, 'gitSnapshotId', 'designTurns');
      return;
    case 'SOURCE_CAPTURED':
    case 'REF_UPDATED_INDEX_PENDING':
    case 'INDEX_REPAIRED':
      validateDesignSourceCheckpoint(
        checkpoint.source,
        checkpoint.boundary !== 'SOURCE_CAPTURED'
      );
      return;
    case 'PREVIEW_CANDIDATE_READY':
      uuidField(checkpoint, 'previewGenerationId', 'designTurns');
      gitObjectIdField(checkpoint, 'commitSha', 'designTurns');
      return;
    default:
      invalid('designTurns');
  }
}

function validateDesignSourceCheckpoint(value: unknown, requireCandidate: boolean): void {
  const source = persistedRecord(value, 'designTurns');
  uuidFields(source, 'designTurns', ['repositoryId', 'worktreeId']);
  strings(source, 'designTurns', ['branchName']);
  gitObjectIdField(source, 'expectedParentCommit', 'designTurns');
  gitObjectIdField(source, 'treeSha', 'designTurns');
  if (requireCandidate) {
    gitObjectIdField(source, 'candidateCommitSha', 'designTurns');
  } else if (source.candidateCommitSha !== undefined) {
    gitObjectIdField(source, 'candidateCommitSha', 'designTurns');
  }
}

function validatePreviewRecords(state: StoreState): void {
  validateCollection(state.previewGenerations, 'previewGenerations', (generation) => {
    optionalUuidFields(generation, 'previewGenerations', ['runtimeAttemptId']);
    const source = persistedRecord(generation.source, 'previewGenerations');
    enumField(source, 'type', ['EXACT_COMMIT'] as const, 'previewGenerations');
    uuidField(source, 'repositoryId', 'previewGenerations');
    gitObjectIdField(source, 'commitSha', 'previewGenerations');
    optionalUuidFields(source, 'previewGenerations', ['designRevisionId']);
  });
}

function validateAgentObservations(state: StoreState): void {
  for (const [collection, records] of [
    ['agentPlanRevisions', state.agentPlanRevisions],
    ['agentUsageSnapshots', state.agentUsageSnapshots],
    ['agentSettingsObservations', state.agentSettingsObservations],
    ['agentSubagentObservations', state.agentSubagentObservations]
  ] as ReadonlyArray<readonly [string, readonly unknown[]]>) {
    for (const value of records) {
      const record = persistedRecord(value, collection);
      strings(record, collection, ['runtimeId']);
      uuidFields(record, collection, ['id', 'taskId', 'iterationId', 'sessionId']);
      timestamp(record, 'observedAt', collection);
      if ('rawMessage' in record && record.rawMessage !== undefined) {
        protocolReference(record.rawMessage, `${collection}.rawMessage`);
      }
    }
  }

  for (const record of state.agentPlanRevisions) {
    uuidField(record, 'runId', 'agentPlanRevisions');
    optionalStrings(record, 'agentPlanRevisions', ['explanation'], new Set(['explanation']));
    integer(record, 'revision', 'agentPlanRevisions', 1);
    if (!Array.isArray(record.steps)) invalid('agentPlanRevisions');
    for (const step of record.steps) {
      const value = persistedRecord(step, 'agentPlanRevisions');
      strings(value, 'agentPlanRevisions', ['step', 'status']);
      enumField(value, 'status', PLAN_STEP_STATUSES, 'agentPlanRevisions');
    }
  }
  for (const record of state.agentUsageSnapshots) {
    if (record.runId !== undefined) uuidField(record, 'runId', 'agentUsageSnapshots');
    tokenUsage(record.total, 'agentUsageSnapshots');
    tokenUsage(record.last, 'agentUsageSnapshots');
    optionalInteger(record, 'modelContextWindow', 'agentUsageSnapshots', 1);
  }
  for (const record of state.agentSettingsObservations) {
    if (record.runId !== undefined) uuidField(record, 'runId', 'agentSettingsObservations');
    enumField(
      record,
      'source',
      SETTINGS_OBSERVATION_SOURCES,
      'agentSettingsObservations'
    );
    optionalStrings(record, 'agentSettingsObservations', ['detail'], new Set(['detail']));
    settings(record.settings, 'agentSettingsObservations.settings');
  }
  for (const record of state.agentSubagentObservations) {
    strings(record, 'agentSubagentObservations', ['providerChildSessionId']);
    optionalStrings(record, 'agentSubagentObservations', [
      'providerParentSessionId', 'providerForkedFromSessionId', 'delegatedPrompt',
      'providerNickname', 'providerRole', 'agentPath', 'detail'
    ], new Set(['delegatedPrompt', 'detail']));
    uuidField(record, 'parentSessionId', 'agentSubagentObservations');
    optionalUuidFields(record, 'agentSubagentObservations', ['parentRunId']);
    enumField(record, 'source', SUBAGENT_SOURCES, 'agentSubagentObservations');
    enumField(
      record,
      'relationshipState',
      RELATIONSHIP_STATES,
      'agentSubagentObservations'
    );
    optionalEnumField(record, 'status', SUBAGENT_STATUSES, 'agentSubagentObservations');
    if (record.requestedSettings !== undefined) {
      settings(record.requestedSettings, 'agentSubagentObservations.requestedSettings');
    }
  }
}

function validateInteractions(state: StoreState): void {
  validateCollection(state.interactionRequests, 'interactionRequests', (request) => {
    strings(request, 'interactionRequests', ['runtimeId']);
    uuidFields(request, 'interactionRequests', [
      'id', 'serverInstanceId', 'taskId', 'iterationId', 'runId', 'sessionId'
    ]);
    if (
      (typeof request.providerRequestId !== 'string' || !request.providerRequestId) &&
      (typeof request.providerRequestId !== 'number' || !Number.isFinite(request.providerRequestId))
    ) invalid('interactionRequests');
    enumField(request, 'status', INTERACTION_STATUSES, 'interactionRequests');
    enumField(request, 'type', INTERACTION_TYPES, 'interactionRequests');
    optionalStrings(request, 'interactionRequests', ['providerTurnId', 'providerItemId']);
    enumArray(
      request,
      'allowedActions',
      allowedInteractionActions(request.type as string),
      'interactionRequests'
    );
    stringArray(request, 'policyWarnings', 'interactionRequests', true);
    interactionRequestPayload(request.type as string, request.request);
    if (request.decision !== undefined) {
      interactionDecision(request.type as string, request.decision, request.request);
    }
    optionalEnumField(request, 'answeredBy', ['APP'], 'interactionRequests');
    protocolReference(request.requestRawMessage, 'interactionRequests.requestRawMessage');
    if (request.requestRawMessage.direction !== 'INBOUND') invalid('interactionRequests');
    if (request.responseRawMessage !== undefined) {
      protocolReference(request.responseRawMessage, 'interactionRequests.responseRawMessage');
      if (request.responseRawMessage.direction !== 'OUTBOUND') invalid('interactionRequests');
    }
    timestamp(request, 'requestedAt', 'interactionRequests');
    optionalTimestamp(request, 'respondedAt', 'interactionRequests');
    optionalTimestamp(request, 'resolvedAt', 'interactionRequests');
  });
}

function allowedInteractionActions(type: string): readonly string[] {
  switch (type) {
    case 'COMMAND_APPROVAL':
      return [
        'ACCEPT',
        'ACCEPT_FOR_SESSION',
        'ACCEPT_EXEC_POLICY_AMENDMENT',
        'APPLY_NETWORK_POLICY_AMENDMENT',
        'DECLINE',
        'DECLINE_FOR_SESSION',
        'CANCEL'
      ];
    case 'FILE_CHANGE_APPROVAL':
      return ['ACCEPT', 'ACCEPT_FOR_SESSION', 'DECLINE', 'CANCEL'];
    case 'PERMISSION_APPROVAL':
      return ['GRANT_TURN', 'GRANT_SESSION', 'DECLINE'];
    case 'MCP_ELICITATION':
      return ['ACCEPT', 'DECLINE', 'CANCEL'];
    case 'USER_INPUT':
      return ['ANSWER'];
    case 'DYNAMIC_TOOL':
      return [];
    default:
      return INTERACTION_ACTIONS;
  }
}

function interactionRequestPayload(type: string, value: unknown): void {
  const request = persistedRecord(value, 'interactionRequests');
  switch (type) {
    case 'COMMAND_APPROVAL':
      finiteNumberField(request, 'startedAtMs', 'interactionRequests', 0);
      optionalStrings(
        request,
        'interactionRequests',
        ['approvalId', 'reason', 'command', 'cwd'],
        new Set(['reason', 'command', 'cwd'])
      );
      if (request.commandActions !== undefined) {
        jsonArray(request.commandActions, 'interactionRequests');
      }
      if (request.networkApprovalContext !== undefined) {
        const context = persistedRecord(
          request.networkApprovalContext,
          'interactionRequests'
        );
        optionalStrings(context, 'interactionRequests', ['host', 'protocol']);
      }
      optionalStringArray(request, 'paths', 'interactionRequests');
      optionalStringArray(request, 'proposedExecPolicyAmendment', 'interactionRequests');
      if (request.proposedNetworkPolicyAmendments !== undefined) {
        if (!Array.isArray(request.proposedNetworkPolicyAmendments)) {
          invalid('interactionRequests');
        }
        for (const amendment of request.proposedNetworkPolicyAmendments) {
          networkPolicyAmendment(amendment);
        }
      }
      if (request.providerOptions !== undefined) {
        if (!Array.isArray(request.providerOptions)) {
          invalid('interactionRequests');
        }
        const optionIds = new Set<string>();
        for (const option of request.providerOptions) {
          const record = persistedRecord(option, 'interactionRequests');
          strings(record, 'interactionRequests', ['id', 'label']);
          enumField(record, 'action', PROVIDER_PERMISSION_ACTIONS, 'interactionRequests');
          booleanField(record, 'providerRemembersChoice', 'interactionRequests');
          if (optionIds.has(record.id as string)) invalid('interactionRequests');
          optionIds.add(record.id as string);
        }
      }
      return;
    case 'FILE_CHANGE_APPROVAL':
      finiteNumberField(request, 'startedAtMs', 'interactionRequests', 0);
      optionalStrings(
        request,
        'interactionRequests',
        ['reason', 'grantRoot'],
        new Set(['reason'])
      );
      if (request.changes !== undefined) {
        if (!Array.isArray(request.changes)) invalid('interactionRequests');
        for (const change of request.changes) {
          strings(
            persistedRecord(change, 'interactionRequests'),
            'interactionRequests',
            ['path', 'kind', 'diff'],
            new Set(['diff'])
          );
        }
      }
      return;
    case 'PERMISSION_APPROVAL':
      finiteNumberField(request, 'startedAtMs', 'interactionRequests', 0);
      stringField(request, 'cwd', 'interactionRequests', true);
      optionalStrings(
        request,
        'interactionRequests',
        ['environmentId', 'reason'],
        new Set(['reason'])
      );
      permissionProfile(request.permissions);
      return;
    case 'MCP_ELICITATION':
      enumField(request, 'mode', ['form', 'url'] as const, 'interactionRequests');
      strings(request, 'interactionRequests', ['serverName', 'message'], new Set(['message']));
      if (request.metadata !== undefined) jsonValue(request.metadata, 'interactionRequests');
      if (request.mode === 'form') {
        persistedRecord(request.requestedSchema, 'interactionRequests');
        jsonValue(request.requestedSchema, 'interactionRequests');
      } else {
        strings(request, 'interactionRequests', ['url', 'elicitationId']);
      }
      return;
    case 'USER_INPUT':
      if (!Array.isArray(request.questions)) invalid('interactionRequests');
      for (const question of request.questions) {
        const record = persistedRecord(question, 'interactionRequests');
        strings(
          record,
          'interactionRequests',
          ['id', 'header', 'question'],
          new Set(['header', 'question'])
        );
        booleanField(record, 'isOther', 'interactionRequests');
        booleanField(record, 'isSecret', 'interactionRequests');
        if (record.allowsMultiple !== undefined) {
          booleanField(record, 'allowsMultiple', 'interactionRequests');
        }
        if (record.options !== undefined) {
          if (!Array.isArray(record.options)) invalid('interactionRequests');
          for (const option of record.options) {
            strings(
              persistedRecord(option, 'interactionRequests'),
              'interactionRequests',
              ['label', 'description'],
              new Set(['description'])
            );
          }
        }
      }
      optionalInteger(request, 'autoResolutionMs', 'interactionRequests', 0);
      return;
    case 'DYNAMIC_TOOL':
      strings(request, 'interactionRequests', ['callId', 'tool']);
      optionalStrings(request, 'interactionRequests', ['namespace']);
      jsonValue(request.arguments, 'interactionRequests');
      return;
    default:
      invalid('interactionRequests');
  }
}

function interactionDecision(type: string, value: unknown, requestValue: unknown): void {
  const decision = persistedRecord(value, 'interactionRequests');
  enumField(decision, 'interactionType', [type], 'interactionRequests');
  switch (type) {
    case 'COMMAND_APPROVAL':
      enumField(
        decision,
        'action',
        [
          'ACCEPT',
          'ACCEPT_FOR_SESSION',
          'ACCEPT_EXEC_POLICY_AMENDMENT',
          'APPLY_NETWORK_POLICY_AMENDMENT',
          'DECLINE',
          'DECLINE_FOR_SESSION',
          'CANCEL'
        ] as const,
        'interactionRequests'
      );
      {
        const request = persistedRecord(requestValue, 'interactionRequests');
        const providerOptions = request.providerOptions;
        if (providerOptions !== undefined) {
          if (!['ACCEPT', 'DECLINE'].includes(decision.action as string)) {
            if (decision.action !== 'CANCEL') invalid('interactionRequests');
            if (decision.providerOptionId !== undefined) invalid('interactionRequests');
            return;
          }
          stringField(decision, 'providerOptionId', 'interactionRequests');
          const selected = (providerOptions as unknown[])
            .map((option) => persistedRecord(option, 'interactionRequests'))
            .find((option) => option.id === decision.providerOptionId);
          if (
            !selected ||
            selected.action !== decision.action
          ) {
            invalid('interactionRequests');
          }
          return;
        }
      }
      if (decision.providerOptionId !== undefined) {
        invalid('interactionRequests');
      }
      if (decision.action === 'ACCEPT_EXEC_POLICY_AMENDMENT') {
        stringArray(decision, 'amendment', 'interactionRequests');
      } else if (decision.action === 'APPLY_NETWORK_POLICY_AMENDMENT') {
        networkPolicyAmendment(decision.amendment);
      }
      return;
    case 'FILE_CHANGE_APPROVAL':
      enumField(
        decision,
        'action',
        ['ACCEPT', 'ACCEPT_FOR_SESSION', 'DECLINE', 'CANCEL'] as const,
        'interactionRequests'
      );
      return;
    case 'PERMISSION_APPROVAL':
      enumField(
        decision,
        'action',
        ['GRANT_TURN', 'GRANT_SESSION', 'DECLINE'] as const,
        'interactionRequests'
      );
      if (decision.action === 'GRANT_TURN' || decision.action === 'GRANT_SESSION') {
        permissionProfile(decision.permissions);
      }
      return;
    case 'MCP_ELICITATION':
      enumField(
        decision,
        'action',
        ['ACCEPT', 'DECLINE', 'CANCEL'] as const,
        'interactionRequests'
      );
      if (decision.action === 'ACCEPT') jsonValue(decision.content, 'interactionRequests');
      return;
    case 'USER_INPUT': {
      enumField(decision, 'action', ['ANSWER'] as const, 'interactionRequests');
      const answers = persistedRecord(decision.answers, 'interactionRequests');
      for (const answer of Object.values(answers)) {
        if (!Array.isArray(answer) || answer.some((item) => typeof item !== 'string')) {
          invalid('interactionRequests');
        }
      }
      return;
    }
    case 'DYNAMIC_TOOL':
      enumField(
        decision,
        'action',
        ['REJECT_UNREGISTERED'] as const,
        'interactionRequests'
      );
      return;
    default:
      invalid('interactionRequests');
  }
}

function permissionProfile(value: unknown): void {
  const permissions = persistedRecord(value, 'interactionRequests');
  if (permissions.network !== undefined) {
    const network = persistedRecord(permissions.network, 'interactionRequests');
    optionalBoolean(network, 'enabled', 'interactionRequests');
  }
  if (permissions.fileSystem === undefined) return;
  const fileSystem = persistedRecord(permissions.fileSystem, 'interactionRequests');
  optionalStringArray(fileSystem, 'read', 'interactionRequests');
  optionalStringArray(fileSystem, 'write', 'interactionRequests');
  optionalInteger(fileSystem, 'globScanMaxDepth', 'interactionRequests', 0);
  if (fileSystem.entries === undefined) return;
  if (!Array.isArray(fileSystem.entries)) invalid('interactionRequests');
  for (const entry of fileSystem.entries) {
    const record = persistedRecord(entry, 'interactionRequests');
    jsonValue(record.path, 'interactionRequests');
    enumField(record, 'access', ['read', 'write', 'deny'] as const, 'interactionRequests');
  }
}

function networkPolicyAmendment(value: unknown): void {
  const amendment = persistedRecord(value, 'interactionRequests');
  strings(amendment, 'interactionRequests', ['host']);
  enumField(amendment, 'action', ['allow', 'deny'] as const, 'interactionRequests');
}

function validateEvents(state: StoreState): void {
  validateCollection(state.events, 'events', (event) => {
    strings(event, 'events', ['sourceEventId']);
    uuidFields(event, 'events', ['id', 'taskId']);
    optionalUuidFields(event, 'events', [
      'iterationId', 'runId', 'agentSessionId', 'serverInstanceId',
      'agentItemId', 'interactionRequestId', 'worktreeId'
    ]);
    optionalStrings(event, 'events', ['previewGenerationId']);
    enumField(event, 'type', DOMAIN_EVENT_TYPES, 'events');
    enumField(event, 'source', DOMAIN_EVENT_SOURCES, 'events');
    timestamp(event, 'occurredAt', 'events');
    timestamp(event, 'receivedAt', 'events');
    if (event.type === 'AGENT_REVIEW_FINDING_DECIDED') {
      validateReviewFindingDecision(persistedRecord(event.payload, 'events').decision, 'events');
    }
    if (event.type === 'REVIEW_REQUEST_ITEM_DECIDED') {
      validateReviewRequestItemDecision(persistedRecord(event.payload, 'events').decision, 'events');
    }
  });
}

function validateGitHubRecords(state: StoreState): void {
  for (const [collection, records] of [
    ['githubRepositories', state.githubRepositories],
    ['branchPublications', state.branchPublications],
    ['pullRequests', state.pullRequests],
    ['ciRollups', state.ciRollups],
    ['reviewRollups', state.reviewRollups],
    ['mergeSnapshots', state.mergeSnapshots]
  ] as ReadonlyArray<readonly [string, readonly unknown[]]>) {
    for (const value of records) {
      const record = persistedRecord(value, collection);
      uuidFields(record, collection, ['id', 'taskId', 'iterationId', 'worktreeId']);
    }
  }
  for (const record of state.githubRepositories) {
    optionalStrings(record, 'githubRepositories', [
      'remoteName', 'remoteUrl', 'host', 'owner', 'repo', 'error'
    ], new Set(['error']));
    if (record.headSha !== undefined) gitObjectIdField(record, 'headSha', 'githubRepositories');
    enumField(record, 'status', GITHUB_REPOSITORY_STATUSES, 'githubRepositories');
    timestamp(record, 'checkedAt', 'githubRepositories');
  }
  for (const record of state.branchPublications) {
    strings(record, 'branchPublications', ['remoteName', 'branchName', 'remoteRef']);
    optionalStrings(record, 'branchPublications', ['remoteUrl', 'headSha', 'error'], new Set(['error']));
    if (record.previousRemoteSha !== undefined) gitObjectIdField(record, 'previousRemoteSha', 'branchPublications');
    enumField(record, 'status', BRANCH_PUBLICATION_STATUSES, 'branchPublications');
    timestamp(record, 'requestedAt', 'branchPublications');
    timestamp(record, 'updatedAt', 'branchPublications');
  }
  for (const record of state.pullRequests) pullRequestRecord(record);
  for (const record of state.ciRollups) ciRollupRecord(record);
  for (const record of state.reviewRollups) reviewRollupRecord(record);
  for (const record of state.mergeSnapshots) mergeSnapshotRecord(record);
}

/**
 * One pull request observation, checked before it is stored: a value the
 * platform reported that the store could not load fails the refresh, not the
 * next startup.
 */
export function validatePullRequestObservation(observation: {
  pullRequest: object; ci: object; reviews: object; merge: object;
}): void {
  pullRequestRecord(observation.pullRequest);
  ciRollupRecord(observation.ci);
  reviewRollupRecord(observation.reviews);
  mergeSnapshotRecord(observation.merge);
}

function pullRequestRecord(record: object): void {
  optionalInteger(record, 'number', 'pullRequests', 1);
  optionalStrings(record, 'pullRequests', [
    'url', 'state', 'headRefName', 'headRefOid', 'baseRefName', 'mergedBy', 'title'
  ], new Set(['title']));
  enumField(record, 'status', PULL_REQUEST_STATUSES, 'pullRequests');
  optionalUuidFields(record, 'pullRequests', ['bodyArtifactId']);
  optionalBoolean(record, 'isDraft', 'pullRequests');
  optionalNullableTimestamp(record, 'mergedAt', 'pullRequests');
  timestamp(record, 'observedAt', 'pullRequests');
}

function ciRollupRecord(record: object): void {
  const fields = record as Record<string, unknown>;
  optionalInteger(record, 'pullRequestNumber', 'ciRollups', 1);
  optionalStrings(record, 'ciRollups', ['headSha']);
  strings(record, 'ciRollups', ['requiredStatus']);
  enumField(record, 'status', CI_CHECK_STATUSES, 'ciRollups');
  enumField(record, 'requiredStatus', CI_CHECK_STATUSES, 'ciRollups');
  for (const key of [
    'totalCount', 'pendingCount', 'passingCount', 'failingCount', 'skippedCount', 'canceledCount'
  ] as const) integer(record, key, 'ciRollups', 0);
  if (!Array.isArray(fields.checkDetails)) invalid('ciRollups');
  for (const detail of fields.checkDetails as unknown[]) {
    const value = persistedRecord(detail, 'ciRollups');
    strings(value, 'ciRollups', ['name', 'status']);
    enumField(value, 'status', GITHUB_CHECK_STATUSES, 'ciRollups');
    optionalStrings(value, 'ciRollups', [
      'state', 'workflow', 'link', 'description', 'event', 'startedAt', 'completedAt'
    ], new Set(['description']));
  }
  timestamp(record, 'observedAt', 'ciRollups');
}

function reviewRollupRecord(record: object): void {
  optionalInteger(record, 'pullRequestNumber', 'reviewRollups', 1);
  optionalStrings(record, 'reviewRollups', ['headSha', 'reviewDecision']);
  enumField(record, 'status', REVIEW_STATUSES, 'reviewRollups');
  timestamp(record, 'observedAt', 'reviewRollups');
  const feedback = (record as Record<string, unknown>).feedback;
  if (feedback !== undefined) validatePullRequestFeedbackSummary(feedback);
}

/**
 * What a review observation keeps of its feedback, checked on its own before it
 * is written, so feedback the store could not load is left out of an
 * observation rather than failing it.
 */
export function validatePullRequestFeedbackSummary(value: unknown): void {
  const summary = persistedRecord(value, 'reviewRollups');
  uuidField(summary, 'artifactId', 'reviewRollups');
  sha256Field(summary, 'digest', 'reviewRollups');
  integer(summary, 'unresolvedCount', 'reviewRollups', 0);
  integer(summary, 'discussionCount', 'reviewRollups', 0);
  if (!Array.isArray(summary.reviewers) || summary.reviewers.length > PULL_REQUEST_FEEDBACK_LIMITS.reviewers) {
    invalid('reviewRollups');
  }
  for (const reviewer of summary.reviewers as unknown[]) {
    const entry = persistedRecord(reviewer, 'reviewRollups');
    strings(entry, 'reviewRollups', ['name']);
    enumField(entry, 'state', PULL_REQUEST_REVIEWER_STATES, 'reviewRollups');
    optionalBoolean(entry, 'bot', 'reviewRollups');
  }
  optionalStrings(summary, 'reviewRollups', ['viewer']);
  optionalTimestamp(summary, 'lastViewerCommentAt', 'reviewRollups');
  optionalTimestamp(summary, 'lastOtherCommentAt', 'reviewRollups');
}

function mergeSnapshotRecord(record: object): void {
  optionalInteger(record, 'pullRequestNumber', 'mergeSnapshots', 1);
  optionalStrings(record, 'mergeSnapshots', ['headSha']);
  enumField(record, 'status', MERGE_STATUSES, 'mergeSnapshots');
  optionalNullableTimestamp(record, 'mergedAt', 'mergeSnapshots');
  timestamp(record, 'observedAt', 'mergeSnapshots');
}

function validateArtifacts(state: StoreState): void {
  validateCollection(state.artifacts, 'artifacts', (artifact) => {
    strings(artifact, 'artifacts', ['path']);
    uuidFields(artifact, 'artifacts', ['id', 'taskId']);
    optionalUuidFields(artifact, 'artifacts', ['runId']);
    enumField(artifact, 'kind', ARTIFACT_KINDS, 'artifacts');
    integer(artifact, 'byteCount', 'artifacts', 0);
    timestamp(artifact, 'createdAt', 'artifacts');
    timestamp(artifact, 'updatedAt', 'artifacts');
  });
}

function projection(value: unknown): void {
  const record = persistedRecord(value, 'tasks.projection');
  stringField(record, 'summary', 'tasks.projection', true);
  enumField(record, 'requestedAction', REQUESTED_ACTION_STATUSES, 'tasks.projection');
  enumField(record, 'agentRun', [...RUN_STATUSES, 'IDLE'] as const, 'tasks.projection');
  enumField(
    record,
    'repositoryPreflight',
    REPOSITORY_PREFLIGHT_STATUSES,
    'tasks.projection'
  );
  enumField(record, 'worktree', WORKTREE_STATUSES, 'tasks.projection');
  enumField(record, 'git', GIT_STATUSES, 'tasks.projection');
  enumField(
    record,
    'githubRepository',
    GITHUB_REPOSITORY_STATUSES,
    'tasks.projection'
  );
  enumField(
    record,
    'branchPublication',
    BRANCH_PUBLICATION_STATUSES,
    'tasks.projection'
  );
  enumField(record, 'githubPullRequest', PULL_REQUEST_STATUSES, 'tasks.projection');
  enumField(record, 'ciChecks', CI_CHECK_STATUSES, 'tasks.projection');
  enumField(record, 'reviews', REVIEW_STATUSES, 'tasks.projection');
  enumField(record, 'merge', MERGE_STATUSES, 'tasks.projection');
  enumField(record, 'health', HEALTH_STATUSES, 'tasks.projection');
  optionalInteger(record, 'githubPullRequestNumber', 'tasks.projection', 1);
  optionalStrings(record, 'tasks.projection', ['githubPullRequestUrl']);
  timestamp(record, 'updatedAt', 'tasks.projection');
  if (!Array.isArray(record.findings)) invalid('tasks.projection');
  for (const finding of record.findings) {
    const item = persistedRecord(finding, 'tasks.projection');
    strings(item, 'tasks.projection', ['id', 'code']);
    stringField(item, 'message', 'tasks.projection', true);
    enumField(item, 'severity', HEALTH_STATUSES, 'tasks.projection');
    timestamp(item, 'createdAt', 'tasks.projection');
    optionalTimestamp(item, 'clearedAt', 'tasks.projection');
  }
  if (record.agentReview !== undefined) {
    const review = persistedRecord(record.agentReview, 'tasks.projection');
    enumField(review, 'status', REVIEW_GATE_STATUSES, 'tasks.projection');
    optionalStrings(review, 'tasks.projection', [
      'reviewedHeadSha', 'reviewedDirtyFingerprint', 'reviewedTreeSha', 'reviewedChangeId', 'summary'
    ], new Set(['summary']));
    optionalUuidFields(review, 'tasks.projection', [
      'runId', 'sourceRunId', 'reviewedGitSnapshotId', 'finalArtifactId'
    ]);
    optionalTimestamp(review, 'updatedAt', 'tasks.projection');
    if (review.requestAnswer !== undefined) {
      const answer = persistedRecord(review.requestAnswer, 'tasks.projection');
      booleanField(answer, 'awaitingDecision', 'tasks.projection');
      uuidField(answer, 'messageId', 'tasks.projection');
      if (!Array.isArray(answer.decisionItems) ||
        answer.decisionItems.some((item) => !Number.isSafeInteger(item) || (item as number) < 1 || (item as number) > REVIEW_REQUEST_ITEM_LIMIT)) {
        invalid('tasks.projection');
      }
    }
    if (review.result !== undefined) reviewResult(review.result);
    if (review.walkthrough !== undefined) reviewWalkthrough(review.walkthrough);
    if (review.findingDecisions !== undefined) {
      if (
        !Array.isArray(review.findingDecisions) ||
        review.findingDecisions.length > REVIEW_FINDING_DECISION_LIMIT
      ) invalid('tasks.projection');
      for (const decision of review.findingDecisions) {
        validateReviewFindingDecision(decision, 'tasks.projection');
      }
    }
    if (review.requestItemDecisions !== undefined) {
      if (
        !Array.isArray(review.requestItemDecisions) ||
        review.requestItemDecisions.length > REVIEW_REQUEST_ITEM_DECISION_LIMIT
      ) invalid('tasks.projection');
      for (const decision of review.requestItemDecisions) {
        validateReviewRequestItemDecision(decision, 'tasks.projection');
      }
    }
  }
}

function reviewResult(value: unknown): void {
  const record = persistedRecord(value, 'tasks.projection');
  enumField(record, 'schemaVersion', ['agent-review/v1'] as const, 'tasks.projection');
  enumField(
    record,
    'verdict',
    ['PASSED', 'NEEDS_CHANGES', 'INCONCLUSIVE'] as const,
    'tasks.projection'
  );
  stringField(record, 'summary', 'tasks.projection', true);
  if (!Array.isArray(record.findings)) invalid('tasks.projection');
  for (const finding of record.findings) {
    const item = persistedRecord(finding, 'tasks.projection');
    strings(item, 'tasks.projection', ['id', 'title', 'explanation']);
    enumField(item, 'severity', AGENT_REVIEW_FINDING_SEVERITIES, 'tasks.projection');
    optionalStrings(item, 'tasks.projection', ['path', 'recommendation', 'previousFindingId']);
    optionalInteger(item, 'line', 'tasks.projection', 1);
    optionalInteger(item, 'endLine', 'tasks.projection', 1);
  }
  if (record.resolvedFindings !== undefined) {
    if (!Array.isArray(record.resolvedFindings)) invalid('tasks.projection');
    for (const resolved of record.resolvedFindings) {
      const item = persistedRecord(resolved, 'tasks.projection');
      strings(item, 'tasks.projection', ['previousFindingId', 'title']);
      optionalStrings(item, 'tasks.projection', ['note']);
    }
  }
}

/** A stored walkthrough names its review run, artifact and counts; an unavailable one, only why. */
function reviewWalkthrough(value: unknown): void {
  const collection = 'tasks.projection';
  const walkthrough = persistedRecord(value, collection);
  enumField(walkthrough, 'status', ['STORED', 'UNAVAILABLE'] as const, collection);
  if (walkthrough.status === 'UNAVAILABLE') {
    enumField(walkthrough, 'reason', REVIEW_WALKTHROUGH_UNAVAILABLE_REASONS, collection);
    if (Object.keys(walkthrough).some((key) => !['status', 'reason'].includes(key))) invalid(collection);
    return;
  }
  uuidFields(walkthrough, collection, ['reviewRunId', 'artifactId']);
  if (Object.keys(walkthrough).some((key) => !['status', 'reviewRunId', 'artifactId'].includes(key))) invalid(collection);
}

/** A dismissal carries its reason and, optionally, a note; a restore carries neither. */
function validateReviewFindingDecision(value: unknown, collection: string): void {
  const decision = persistedRecord(value, collection);
  uuidFields(decision, collection, ['id', 'reviewRunId']);
  stringField(decision, 'findingId', collection);
  timestamp(decision, 'createdAt', collection);
  enumField(decision, 'kind', ['DISMISS', 'RESTORE'] as const, collection);
  if (decision.kind === 'RESTORE') {
    if (decision.note !== undefined || decision.dismissReason !== undefined) invalid(collection);
    return;
  }
  enumField(decision, 'dismissReason', REVIEW_FINDING_DISMISS_REASONS, collection);
  if (decision.note !== undefined) {
    stringField(decision, 'note', collection);
    if ((decision.note as string).length > REVIEW_FINDING_TEXT_MAX_LENGTH) invalid(collection);
  }
}

/** A decision on an answer names its review, the message that carried the request, and the item's number. */
function validateReviewRequestItemDecision(value: unknown, collection: string): void {
  const decision = persistedRecord(value, collection);
  if (Object.keys(decision).some((key) => !['id', 'reviewRunId', 'messageId', 'item', 'kind', 'createdAt'].includes(key))) {
    invalid(collection);
  }
  uuidFields(decision, collection, ['id', 'reviewRunId', 'messageId']);
  integer(decision, 'item', collection, 1);
  if ((decision.item as number) > REVIEW_REQUEST_ITEM_LIMIT) invalid(collection);
  enumField(decision, 'kind', ['ACCEPT', 'REOPEN'] as const, collection);
  timestamp(decision, 'createdAt', collection);
}

/** The files and chats that a message, or unsent words, point at. */
function chatReferences(values: unknown, collection: string): void {
  if (!Array.isArray(values) || values.length > CHAT_REFERENCE_LIMIT) invalid(collection);
  for (const value of values as unknown[]) {
    const reference = persistedRecord(value, collection);
    enumField(reference, 'kind', ['CHAT', 'FILE', 'PULL_REQUEST'] as const, collection);
    if (reference.kind === 'CHAT') { uuidField(reference, 'chatId', collection); stringField(reference, 'title', collection); }
    else if (reference.kind === 'FILE') stringField(reference, 'path', collection);
    else { integer(reference, 'number', collection, 1); stringField(reference, 'title', collection); stringField(reference, 'url', collection); }
  }
}

/** A chat's own fields, checked again at each change of it. */
export function validateChat(chat: Record<string, unknown>): void {
  const collection = 'chats';
  optionalStrings(chat, collection, ['title', 'draftAttachmentId']);
  if (chat.draft !== undefined) {
    stringField(chat, 'draft', collection, true);
    if ((chat.draft as string).length > CHAT_MESSAGE_MAX_LENGTH) invalid(collection);
  }
  if (chat.draftReferences !== undefined) chatReferences(chat.draftReferences, collection);
  if (chat.settings !== undefined) settings(chat.settings, 'chats.settings');
  if (chat.fresh !== undefined && chat.fresh !== true) invalid(collection);
  optionalTimestamp(chat, 'readAt', collection);
  if (chat.pinned !== undefined) integer(chat, 'pinned', collection, 1);
  for (const from of ['startsFrom', 'origin'] as const) {
    if (chat[from] === undefined) continue;
    const start = persistedRecord(chat[from], collection);
    for (const key of ['taskId', 'chatId', 'sessionId', 'runId']) uuidField(start, key, collection);
  }
  for (const key of ['cameFrom', 'askedBy'] as const) {
    if (chat[key] === undefined) continue;
    const from = persistedRecord(chat[key], collection);
    uuidField(from, 'chatId', collection);
    stringField(from, 'title', collection);
  }
  if (chat.versions !== undefined) {
    if (!Array.isArray(chat.versions)) invalid(collection);
    for (const value of chat.versions as unknown[]) {
      const version = persistedRecord(value, collection);
      uuidField(version, 'id', collection);
      timestamp(version, 'at', collection);
      if (!Array.isArray(version.stood) || version.stood.some((id) => typeof id !== 'string')) invalid(collection);
      if (version.pause !== undefined) validateChatPause(version.pause, collection);
      optionalUuidFields(version, collection, ['sessionId']);
      optionalStrings(version, collection, ['tree']);
    }
  }
  if (chat.conflicts !== undefined) {
    if (!Array.isArray(chat.conflicts)) invalid(collection);
    for (const value of chat.conflicts as unknown[]) {
      const conflict = persistedRecord(value, collection);
      uuidField(conflict, 'chatId', collection);
      stringField(conflict, 'title', collection);
      if (!Array.isArray(conflict.files) || conflict.files.some((file) => typeof file !== 'string')) invalid(collection);
    }
  }
  if (chat.pause !== undefined) validateChatPause(chat.pause, collection);
  if (chat.goesOn !== undefined) {
    const plan = persistedRecord(chat.goesOn, collection);
    timestamp(plan, 'at', collection);
    uuidField(plan, 'runId', collection);
    if (plan.began !== undefined && plan.began !== true) invalid(collection);
    if (plan.tries !== undefined) integer(plan, 'tries', collection, 1);
    if (plan.fromBot !== undefined) botAuthor(plan.fromBot, collection);
  }
}

function validateChatPause(value: unknown, collection: 'chats'): void {
  const pause = persistedRecord(value, collection);
  enumField(pause, 'cause', ['STOPPED', 'FAILED', 'SIGNED_OUT', 'LIMIT', 'APP_CLOSED'] as const, collection);
  optionalStrings(pause, collection, ['detail', 'runtimeId']);
  optionalTimestamp(pause, 'until', collection);
  timestamp(pause, 'at', collection);
}

/** A message's own fields, checked again at each change of it. */
function botAuthor(value: unknown, collection: string): void {
  const author = persistedRecord(value, collection);
  uuidField(author, 'botId', collection);
  stringField(author, 'name', collection);
  uuidArray(author, 'noteIds', collection);
  if (author.asked !== undefined) uuidArray(author, 'asked', collection);
  if (author.says !== undefined) stringField(author, 'says', collection);
  if (author.begins !== undefined && author.begins !== true) invalid(collection);
}

export function validateChatMessage(message: Record<string, unknown>): void {
  const collection = 'chatMessages';
  stringField(message, 'text', collection, true);
  if ((message.text as string).length > CHAT_MESSAGE_MAX_LENGTH) invalid(collection);
  enumField(message, 'delivery', ['NEXT_STEP', 'AFTER_TURN'] as const, collection);
  enumField(message, 'state', ['WAITING', 'HANDED_OVER', 'READ', 'NOT_SENT', 'NOT_KNOWN'] as const, collection);
  optionalUuidFields(message, collection, ['runId', 'sessionId']);
  optionalStrings(message, collection, ['detail', 'output']);
  // Only a waiting message can be held, and what an agent has names the turn that carried it.
  if (message.held !== undefined && (message.held !== true || message.state !== 'WAITING')) invalid(collection);
  if (['HANDED_OVER', 'READ', 'NOT_KNOWN'].includes(message.state as string) && message.runId === undefined) invalid(collection);
  if (message.settings !== undefined) settings(message.settings, 'chatMessages.settings');
  if (message.sender !== undefined) {
    const sender = persistedRecord(message.sender, collection);
    uuidField(sender, 'chatId', collection);
    stringField(sender, 'title', collection);
  }
  if (message.wake !== undefined) {
    const wake = persistedRecord(message.wake, collection);
    stringArray(wake, 'notices', collection);
    uuidArray(wake, 'taskIds', collection);
    optionalUuidFields(wake, collection, ['rewrites']);
  }
  if (message.fromBot !== undefined) {
    botAuthor(message.fromBot, collection);
  }
  // One message has one author: the person, a chat's agent, a bot or the app.
  if ([message.sender, message.wake, message.fromBot].filter((author) => author !== undefined).length > 1) invalid(collection);
  if (message.needsYes !== undefined && (message.needsYes !== true || message.state !== 'WAITING' || message.sender === undefined)) invalid(collection);
  optionalUuidFields(message, collection, ['replyTo']);
  if (message.subject !== undefined) askSubject(message.subject);
  if (message.setAside !== undefined) uuidField(persistedRecord(message.setAside, collection), 'version', collection);
  if (message.references !== undefined) chatReferences(message.references, collection);
  if (message.reviewRequest !== undefined) {
    try {
      assertReviewRequestRecord(message.reviewRequest);
    } catch {
      invalid(collection);
    }
  }
}

/**
 * An Ask subject: a finding of a review, a line range of the diff, a section of
 * a review's walkthrough, a changed file, or a thread of the pull request.
 */
function askSubject(value: unknown): void {
  const collection = 'chatMessages';
  const subject = persistedRecord(value, collection);
  enumField(subject, 'kind', ['FINDING', 'LINES', 'STAGE', 'FILE', 'THREAD'] as const, collection);
  const keys: Record<string, readonly string[]> = {
    FINDING: ['kind', 'reviewRunId', 'findingId'],
    LINES: ['kind', 'path', 'side', 'line', 'endLine'],
    STAGE: ['kind', 'reviewRunId', 'section'],
    FILE: ['kind', 'path'],
    THREAD: ['kind', 'discussionId']
  };
  if (Object.keys(subject).some((key) => !keys[subject.kind as string]!.includes(key))) invalid(collection);
  switch (subject.kind) {
    case 'FINDING':
      uuidField(subject, 'reviewRunId', collection);
      stringField(subject, 'findingId', collection);
      return;
    case 'LINES':
      stringField(subject, 'path', collection);
      enumField(subject, 'side', ['NEW', 'OLD'] as const, collection);
      integer(subject, 'line', collection, 1);
      optionalInteger(subject, 'endLine', collection, 1);
      if (subject.endLine !== undefined && (subject.endLine as number) <= (subject.line as number)) invalid(collection);
      return;
    case 'STAGE':
      uuidField(subject, 'reviewRunId', collection);
      integer(subject, 'section', collection, 0);
      return;
    case 'FILE':
      stringField(subject, 'path', collection);
      return;
    case 'THREAD':
      stringField(subject, 'discussionId', collection);
  }
}

/** A task's issue or pull request, checked before the task is stored. */
export function validateTaskRemoteSource(value: unknown): void {
  const collection = 'tasks.remoteSource';
  const source = persistedRecord(value, collection);
  enumField(source, 'provider', ['GITHUB', 'GITLAB'] as const, collection);
  enumField(source, 'kind', ['ISSUE', 'PULL_REQUEST'] as const, collection);
  strings(source, collection, ['host', 'repositoryPath', 'url', 'title']);
  integer(source, 'number', collection, 1);
  uuidField(source, 'snapshotArtifactId', collection);
  timestamp(source, 'capturedAt', collection);
  // The identity must name a supported repository, and the link must be on its host.
  const identity = parseRemoteRepositoryUrl(`https://${String(source.host)}/${String(source.repositoryPath)}`);
  if (!identity || identity.provider !== source.provider || identity.host !== source.host ||
      identity.path !== source.repositoryPath || !String(source.url).startsWith(`https://${identity.host}/`)) {
    invalid(collection);
  }
  if (source.kind === 'PULL_REQUEST') {
    const pullRequest = persistedRecord(source.pullRequest, collection);
    strings(pullRequest, collection, ['headRefName', 'baseRefName']);
    optionalStrings(pullRequest, collection, ['headRepositoryPath']);
    booleanField(pullRequest, 'crossRepository', collection);
    gitObjectIdField(pullRequest, 'headSha', collection);
    gitObjectIdField(pullRequest, 'mergeBaseSha', collection);
  } else if (source.pullRequest !== undefined) {
    invalid(collection);
  }
}

function settings(value: unknown, collection: string): void {
  const record = persistedRecord(value, collection);
  optionalStrings(record, collection, [
    'runtimeId', 'model', 'modelProvider', 'reasoningEffort', 'serviceTier',
    'approvalPolicy'
  ]);
  optionalEnumField(record, 'sandbox', SANDBOXES, collection);
  optionalEnumField(record, 'approvalsReviewer', APPROVALS_REVIEWERS, collection);
  optionalBoolean(record, 'networkAccess', collection);
  if (record.runtimeOptions !== undefined) {
    persistedRecord(record.runtimeOptions, collection);
    jsonValue(record.runtimeOptions, collection);
  }
}

function tokenUsage(value: unknown, collection: string): void {
  const record = persistedRecord(value, collection);
  for (const key of [
    'totalTokens', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'
  ] as const) integer(record, key, collection, 0);
}

function protocolReference(value: unknown, collection: string): void {
  const record = persistedRecord(value, collection);
  uuidField(record, 'serverInstanceId', collection);
  enumField(record, 'direction', PROTOCOL_DIRECTIONS, collection);
  sha256Field(record, 'sha256', collection);
  timestamp(record, 'recordedAt', collection);
  integer(record, 'sequence', collection, 1);
  integer(record, 'byteOffset', collection, 0);
  integer(record, 'byteLength', collection, 1);
  optionalInteger(record, 'segment', collection, 0);
}

function validateCollection<T>(
  values: readonly T[],
  collection: string,
  validate: (record: T & Record<string, unknown>) => void
): void {
  for (const value of values) validate(persistedRecord(value, collection) as T & Record<string, unknown>);
}

function persistedRecord(value: unknown, collection: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(collection);
  return value as Record<string, unknown>;
}

function strings(
  record: object,
  collection: string,
  keys: readonly string[],
  allowEmpty: ReadonlySet<string> = new Set()
): void {
  for (const key of keys) stringField(record, key, collection, allowEmpty.has(key));
}

function stringField(
  record: object,
  key: string,
  collection: string,
  allowEmpty = false
): void {
  const value = (record as Record<string, unknown>)[key];
  if (
    typeof value !== 'string' ||
    (!allowEmpty && (value.length === 0 || value.trim() !== value))
  ) invalid(collection);
}

function optionalStrings(
  record: object,
  collection: string,
  keys: readonly string[],
  allowEmpty: ReadonlySet<string> = new Set()
): void {
  const fields = record as Record<string, unknown>;
  for (const key of keys) {
    if (fields[key] !== undefined) stringField(record, key, collection, allowEmpty.has(key));
  }
}

function optionalNullableString(
  record: object,
  key: string,
  collection: string
): void {
  const value = (record as Record<string, unknown>)[key];
  if (value !== undefined && value !== null) stringField(record, key, collection);
}

function stringArray(
  record: object,
  key: string,
  collection: string,
  allowEmpty = false
): void {
  const value = (record as Record<string, unknown>)[key];
  if (
    !Array.isArray(value) ||
    value.some((item) =>
      typeof item !== 'string' || (!allowEmpty && (item.length === 0 || item.trim() !== item))
    )
  ) invalid(collection);
}

function optionalStringArray(
  record: object,
  key: string,
  collection: string
): void {
  if ((record as Record<string, unknown>)[key] !== undefined) stringArray(record, key, collection);
}

function uuidFields(
  record: object,
  collection: string,
  keys: readonly string[]
): void {
  for (const key of keys) uuidField(record, key, collection);
}

function uuidField(record: object, key: string, collection: string): void {
  const value = (record as Record<string, unknown>)[key];
  if (typeof value !== 'string' || !UUID.test(value)) invalid(collection);
}

function optionalUuidFields(
  record: object,
  collection: string,
  keys: readonly string[]
): void {
  const fields = record as Record<string, unknown>;
  for (const key of keys) {
    if (fields[key] !== undefined) uuidField(record, key, collection);
  }
}

function uuidArray(record: object, key: string, collection: string): void {
  const value = (record as Record<string, unknown>)[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !UUID.test(item))) {
    invalid(collection);
  }
}

function integer(
  record: object,
  key: string,
  collection: string,
  minimum: number
): void {
  const value = (record as Record<string, unknown>)[key];
  if (!Number.isSafeInteger(value) || (value as number) < minimum) invalid(collection);
}

function optionalInteger(
  record: object,
  key: string,
  collection: string,
  minimum: number
): void {
  if ((record as Record<string, unknown>)[key] !== undefined) integer(record, key, collection, minimum);
}

function optionalNullableInteger(
  record: object,
  key: string,
  collection: string
): void {
  const value = (record as Record<string, unknown>)[key];
  if (value !== undefined && value !== null) integer(record, key, collection, Number.MIN_SAFE_INTEGER);
}

function finiteNumberField(
  record: object,
  key: string,
  collection: string,
  minimum: number
): void {
  const value = (record as Record<string, unknown>)[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) {
    invalid(collection);
  }
}

function jsonArray(value: unknown, collection: string): void {
  if (!Array.isArray(value)) invalid(collection);
  for (const item of value) jsonValue(item, collection);
}

function jsonValue(value: unknown, collection: string, depth = 0): void {
  if (depth > 64) invalid(collection);
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalid(collection);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) jsonValue(item, collection, depth + 1);
    return;
  }
  if (!value || typeof value !== 'object') invalid(collection);
  for (const item of Object.values(value)) {
    jsonValue(item, collection, depth + 1);
  }
}

function booleanField(record: object, key: string, collection: string): void {
  if (typeof (record as Record<string, unknown>)[key] !== 'boolean') invalid(collection);
}

function optionalBoolean(record: object, key: string, collection: string): void {
  if ((record as Record<string, unknown>)[key] !== undefined) booleanField(record, key, collection);
}

function timestamp(record: object, key: string, collection: string): void {
  if (!isCanonicalTimestamp((record as Record<string, unknown>)[key])) invalid(collection);
}

function optionalTimestamp(record: object, key: string, collection: string): void {
  if ((record as Record<string, unknown>)[key] !== undefined) timestamp(record, key, collection);
}

function optionalNullableTimestamp(
  record: object,
  key: string,
  collection: string
): void {
  const value = (record as Record<string, unknown>)[key];
  if (value !== undefined && value !== null) timestamp(record, key, collection);
}

function enumField(
  record: object,
  key: string,
  allowed: readonly string[],
  collection: string
): void {
  const value = (record as Record<string, unknown>)[key];
  if (typeof value !== 'string' || !allowed.includes(value)) invalid(collection);
}

function optionalEnumField(
  record: object,
  key: string,
  allowed: readonly string[],
  collection: string
): void {
  if ((record as Record<string, unknown>)[key] !== undefined) {
    enumField(record, key, allowed, collection);
  }
}

function enumArray(
  record: object,
  key: string,
  allowed: readonly string[],
  collection: string
): void {
  const value = (record as Record<string, unknown>)[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !allowed.includes(item))) {
    invalid(collection);
  }
}

function sha256Field(record: object, key: string, collection: string): void {
  const value = (record as Record<string, unknown>)[key];
  if (typeof value !== 'string' || !SHA256.test(value)) invalid(collection);
}

function gitObjectIdField(record: object, key: string, collection: string): void {
  const value = (record as Record<string, unknown>)[key];
  if (typeof value !== 'string' || !GIT_OBJECT_ID.test(value)) invalid(collection);
}

function creationTokenField(record: object, key: string, collection: string): void {
  const value = (record as Record<string, unknown>)[key];
  if (typeof value !== 'string' || !isTaskCreationToken(value)) invalid(collection);
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function invalid(collection: string): never {
  throw new Error(
    `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: ${collection} contains a malformed record.`
  );
}
