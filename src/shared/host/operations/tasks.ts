import { command, id, none, object, query } from './spec';
import type { RemoteAgentDraftInput, RemoteCreateTaskInput, RemotePromptInput, RemoteRefinePromptInput, RemoteRefinementInput, RemoteReviewDraftInput, RemoteTransitionInput, TaskInput } from './remoteInputs';
import { refinementResult, type TaskDetailInput } from './remoteInputs';
import type { TaskDetailRead } from '../../taskDetailPage';
import type { Board, BoardSnapshot, CancelPromptRefinementRequest, CreateBoardRequest, CreateTaskRequest, DeleteTaskRequest, DeleteTaskResult, ImportPreview, ImportTaskRequest, PreviewImportRequest, RefinePromptRequest, RefinePromptResponse, ReopenTaskRequest, SaveTaskAgentDraftRequest, SaveTaskPromptRequest, Task, TransitionTaskRequest, UpdateBoardRequest } from '../../contracts';
import type { SaveTaskReviewDraftRequest } from '../../reviewDraft';
import { exactKeys, record, uuid } from '../validation';

function taskDetailInput(value: unknown): TaskDetailInput {
  const input = record(value, 'the request');
  exactKeys(input, ['taskId'], ['beforeRunId'], 'the request');
  uuid(input, 'taskId');
  if (input.beforeRunId !== undefined) uuid(input, 'beforeRunId');
  return { taskId: input.taskId as string, ...(input.beforeRunId !== undefined ? { beforeRunId: input.beforeRunId as string } : {}) };
}

/** Tasks, boards and the task list: create, read, import, draft and move. */
export const TASKS_OPERATIONS = {
  getBoardSnapshot: query<void, BoardSnapshot>({ parse: none }),
  /**
   * A page of the task's detail: its newest whole runs within 1 MiB, or those before
   * `beforeRunId`. Through a hub a member without repository read gets the safe view.
   */
  getTaskDetail: query<TaskDetailInput, TaskDetailRead, TaskDetailInput>({
    parse: taskDetailInput,
    remote: { access: 'read' }
  }),
  createBoard: command<CreateBoardRequest, Board>({ parse: object('the request') }),
  updateBoard: command<UpdateBoardRequest, Board>({ parse: object('the request') }),
  deleteBoard: command<string, void>({ parse: id('the id') }),
  /** A checkout of This computer's own: importing one stays its owner's. */
  previewImport: query<PreviewImportRequest, ImportPreview>({ parse: object('the request') }),
  importTask: command<ImportTaskRequest, Task>({ parse: object('the request') }),
  /**
   * Through a hub, under the task id the hub reserved, on the runtime and settings the runner's
   * operator chose; from an issue of the repository's GitHub repository, read with the hub's
   * read-only access.
   */
  createTask: command<CreateTaskRequest, Task, RemoteCreateTaskInput>({
    parse: object('the request'),
    remote: { access: 'create', delivery: 'held' }
  }),
  /**
   * Through a hub on the runtime and default model the runner's tasks run on, for a member who may
   * drive there, within the runner's bounds; answered by its call, never kept.
   */
  refinePrompt: command<RefinePromptRequest, RefinePromptResponse, RemoteRefinePromptInput, RefinePromptResponse>({
    parse: object('the request'),
    remote: { access: 'create', delivery: 'live', onHost: { access: 'create' }, result: refinementResult }
  }),
  /** Through a hub, only the sender's own refinement. */
  cancelPromptRefinement: command<CancelPromptRefinementRequest, void, RemoteRefinementInput>({
    parse: object('the request'),
    remote: { access: 'create', delivery: 'live', onHost: { access: 'create' } }
  }),
  /**
   * A person's own drafts on the task: through a hub its sender's, read back only by them;
   * a member who reads the repository keeps one, whoever drives.
   */
  saveTaskAgentDraft: command<SaveTaskAgentDraftRequest, void, RemoteAgentDraftInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live' }
  }),
  saveTaskReviewDraft: command<SaveTaskReviewDraftRequest, void, RemoteReviewDraftInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live' }
  }),
  /** Through a hub, only until the task's first turn starts. */
  saveTaskPrompt: command<SaveTaskPromptRequest, void, RemotePromptInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Through a hub, to review, done or the archive. */
  transitionTask: command<TransitionTaskRequest, Task, RemoteTransitionInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Through a hub too: the runner reopens an archived task to the phase it was archived from. */
  reopenTask: command<ReopenTaskRequest, Task, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  deleteTask: command<DeleteTaskRequest, DeleteTaskResult>({ parse: object('the request') }),
} as const;
