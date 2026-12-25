import {
  createInitialProjection,
  type AgentItemRecord,
  type AgentUserInputRequest,
  type GitSnapshotRecord,
  type InteractionRequestRecord,
  type RunRecord,
  type StatusProjection,
  type Task
} from '../shared/contracts';
import type { AgentProtocolMessageReference } from '../shared/agent';
import { mainChat, type ChatMessage } from '../shared/chat';
import type { ChatRecords } from '../renderer/model/chat/chatThread';

export const TEST_NOW = '2026-07-19T12:00:00.000Z';

type TaskOverrides = Omit<Partial<Task>, 'projection'> & {
  projection?: Partial<StatusProjection>;
};

export function makeTaskRecord(overrides: TaskOverrides = {}): Task {
  const { projection, ...taskOverrides } = overrides;
  const now = taskOverrides.createdAt ?? TEST_NOW;
  return {
    id: 'task-1',
    kind: 'NORMAL',
    title: 'Test task',
    prompt: 'Implement the requested change.',
    repositoryId: 'repository-1',
    runtimeId: 'codex',
    workflowPhase: 'BACKLOG',
    resolution: 'NONE',
    completionPolicy: 'LOCAL_ACCEPTANCE',
    phaseVersion: 1,
    forkedAlternativeTaskIds: [],
    agentSettings: {},
    createdAt: now,
    updatedAt: now,
    ...taskOverrides,
    projection: {
      ...createInitialProjection(now),
      ...projection
    }
  };
}

export function makeRunRecord(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run-1',
    runtimeId: 'codex',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    sessionId: 'session-1',
    mode: 'IMPLEMENTATION',
    origin: 'TASK_MONKI',
    status: 'RUNNING',
    recoveryState: 'NONE',
    requestedSettings: {},
    promptArtifactId: 'prompt-1',
    outputArtifactId: 'output-1',
    diagnosticArtifactId: 'diagnostic-1',
    attachmentSelection: [],
    startedAt: TEST_NOW,
    eventCount: 0,
    ...overrides
  };
}

export function makeRawMessage(
  overrides: Partial<AgentProtocolMessageReference> = {}
): AgentProtocolMessageReference {
  return {
    serverInstanceId: 'server-1',
    sequence: 1,
    direction: 'INBOUND',
    recordedAt: TEST_NOW,
    byteOffset: 0,
    byteLength: 1,
    sha256: 'test-message',
    ...overrides
  };
}

export function makeAgentItemRecord(
  overrides: Partial<AgentItemRecord> = {}
): AgentItemRecord {
  return {
    id: 'item-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    runId: 'run-1',
    sessionId: 'session-1',
    providerItemId: 'provider-item-1',
    type: 'AGENT_MESSAGE',
    status: 'COMPLETED',
    payload: { text: 'Progress: Working.' },
    rawMessage: makeRawMessage(),
    createdAt: TEST_NOW,
    updatedAt: TEST_NOW,
    ...overrides
  };
}

export function makeGitSnapshotRecord(
  overrides: Partial<GitSnapshotRecord> = {}
): GitSnapshotRecord {
  return {
    id: 'git-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    worktreePath: '/tmp/task-monki-test',
    repoRoot: '/tmp/task-monki-test',
    gitCommonDir: '/tmp/task-monki-test/.git',
    branch: 'task/test-task',
    aheadCount: 0,
    behindCount: 0,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    conflictedCount: 0,
    commitsAheadOfBase: 0,
    committedDiffFileCount: 0,
    workingDiffFileCount: 0,
    diffStat: '',
    dirtyFingerprint: 'clean',
    status: 'CLEAN',
    capturedAt: TEST_NOW,
    ...overrides
  };
}

/** A message of the task's main chat that its agent read. */
export function makeChatMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  const order = overrides.order ?? 1;
  return {
    id: `message-${order}`,
    chatId: 'task-1',
    taskId: 'task-1',
    order,
    text: 'Round the total.',
    delivery: 'NEXT_STEP',
    state: 'READ',
    createdAt: TEST_NOW,
    updatedAt: TEST_NOW,
    ...overrides
  };
}

/** The records of a task with one main chat and nothing said in it. */
export function makeChatRecords(overrides: Partial<ChatRecords> = {}): ChatRecords {
  const task = overrides.task ?? makeTaskRecord();
  return {
    task,
    chats: [mainChat(task)],
    chatMessages: [],
    chatDrafts: {},
    runs: [],
    agentItems: [],
    agentPlanRevisions: [],
    agentSessions: [],
    interactionRequests: [],
    attachments: [],
    worktrees: [],
    events: [],
    ...overrides
  };
}

/** What an agent asks in `run-1`: leave to run a command, unless `overrides` asks something else. */
export function makeInteractionRequest(overrides: Partial<InteractionRequestRecord> = {}): InteractionRequestRecord {
  return {
    id: 'request-1',
    runtimeId: 'codex',
    serverInstanceId: 'server-1',
    providerRequestId: 1,
    taskId: 'task-1',
    iterationId: 'iteration-1',
    runId: 'run-1',
    sessionId: 'session-1',
    type: 'COMMAND_APPROVAL',
    status: 'PENDING',
    request: { startedAtMs: 0, command: 'npm ci' },
    allowedActions: ['ACCEPT', 'DECLINE'],
    policyWarnings: [],
    requestRawMessage: makeRawMessage(),
    requestedAt: TEST_NOW,
    ...overrides
  };
}

/** An agent's questions, each with the given choices. */
export function makeQuestionRequest(
  questions: Array<Partial<AgentUserInputRequest['questions'][number]> & { question: string }>,
  overrides: Partial<InteractionRequestRecord> = {}
): InteractionRequestRecord {
  return makeInteractionRequest({
    type: 'USER_INPUT',
    allowedActions: ['ANSWER'],
    request: { questions: questions.map((question, index) => ({ id: `question-${index + 1}`, header: '', isOther: true, isSecret: false, ...question })) },
    ...overrides
  });
}
