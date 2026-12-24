import { command, object } from './spec';
import type { RemoteAskInput, RemoteRunInput, RemoteThreadInput } from './remoteInputs';
import type { AskSideQuestionRequest, EndSideThreadRequest, StopSideQuestionRequest, TaskInstruction } from '../../contracts';

/**
 * Side questions about a task and their threads. Through a hub a thread is its asker's alone:
 * who reads the repository asks, on the task's runtime and the operator's default model, and only
 * they read, stop or end it. Each acts on the worktree as it is now.
 */
export const SIDE_QUESTIONS_OPERATIONS = {
  askSideQuestion: command<AskSideQuestionRequest, TaskInstruction, RemoteAskInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live' }
  }),
  stopSideQuestion: command<StopSideQuestionRequest, void, RemoteRunInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live' }
  }),
  endSideThread: command<EndSideThreadRequest, void, RemoteThreadInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live' }
  }),
} as const;
