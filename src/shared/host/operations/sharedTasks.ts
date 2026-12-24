import { command, object } from './spec';
import {
  type AcceptRequestInput,
  type ConversationSharingInput,
  type JudgeRequestInput,
  type TaskInput
} from './remoteInputs';

/**
 * What a runner serves its hub beyond This computer's own operations: what only the hub
 * composes from what it holds, and what exists only where a team shares a task. A host with no hub
 * link serves none of them.
 */
export const SHARED_TASK_OPERATIONS = {
  /**
   * The sender shares their conversation on the task, or stops: everyone who reads the task reads
   * their turns, past and future, or one row for each. Their own setting, as a draft is,
   * so it needs no wheel; it acts on the runner's record now.
   */
  setConversationSharing: command<ConversationSharingInput, void, ConversationSharingInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live' }
  }),
  /**
   * The driver passes a member's request to the agent: quoted, with the requester the hub verified
   * as its author. Steering acts on the running turn, so it is live; queuing and continuing wait.
   */
  acceptRequest: command<AcceptRequestInput, void, AcceptRequestInput>({
    parse: object('the request'),
    remote: { access: 'drive', hubComposed: true, delivery: (input) => (input.mode === 'STEER' ? 'live' : 'held') }
  }),
  /** The request's author says whether the change does what they asked. */
  judgeRequest: command<JudgeRequestInput, void, JudgeRequestInput>({
    parse: object('the request'),
    remote: { access: 'author', hubComposed: true, delivery: 'held' }
  }),
  /**
   * Deletes an archived task, its records and its worktree unless that holds uncommitted work, once
   * an admin's 30 days have passed.
   */
  deleteArchivedTask: command<TaskInput, void, TaskInput>({
    parse: object('the request'),
    remote: { access: 'admin', hubComposed: true, delivery: 'held' }
  })
} as const;
