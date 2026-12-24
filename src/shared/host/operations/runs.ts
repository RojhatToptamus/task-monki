import { command, object, query } from './spec';
import type { RemoteContinueInput, RemoteEditInstructionInput, RemoteInstructionInput, RemoteInteractionInput, RemoteQueueInput, RemoteRetryInput, RemoteRunInput, RemoteSendInstructionInput, RemoteStartRunInput, RetryResult, TaskInput } from './remoteInputs';
import { retryResult } from './remoteInputs';
import type { InteractionRequestRecord } from '../../agent';
import type { CancelRunRequest, ContinueRunRequest, EditTaskInstructionRequest, QueueTaskInstructionRequest, RespondToInteractionRequest, RetryRunRequest, RunRecord, SendTaskInstructionRequest, StartRunRequest, SteerRunRequest, TaskInstruction, TurnReceipt } from '../../contracts';

/** Agent runs: starting, instructing, steering, continuing, retrying, cancelling and answering. */
export const RUNS_OPERATIONS = {
  /**
   * Through a hub, the driver's start of a turn on the worktree they prepared, on `choice` where the
   * operator allows it or the runner's default. Live, as the preparation before it: it starts
   * on the checkout as it is now.
   */
  startRun: command<StartRunRequest, RunRecord, RemoteStartRunInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  queueTaskInstruction: command<QueueTaskInstructionRequest, TaskInstruction, RemoteQueueInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'held' }
  }),
  /** Without `instruction`, withdraws a queued message: through a hub only its author changes its words, the driver withdraws anyone's. */
  editTaskInstruction: command<EditTaskInstructionRequest, void, RemoteEditInstructionInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'held' }
  }),
  sendTaskInstruction: command<SendTaskInstructionRequest, TurnReceipt, RemoteSendInstructionInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'held' }
  }),
  steerRun: command<SteerRunRequest, void, RemoteInstructionInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /**
   * With `reviewRequest`, the instruction answers a review: the request item by item. A message
   * answers once the host holds it; its turn starts after (`TurnReceipt`).
   */
  continueRun: command<ContinueRunRequest, TurnReceipt, RemoteContinueInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'held' }
  }),
  /**
   * Through a hub, in the same session where the host's retry rules allow it, or as an alternative
   * task on the same runner, which its sender drives (`FORK`); it answers the task its turn runs in.
   */
  retryRun: command<RetryRunRequest, TurnReceipt, RemoteRetryInput, RetryResult>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live', result: retryResult }
  }),
  /**
   * Its agent's process up and its session loaded ahead of its driver's next message: the
   * driver's open page and composer ask, and through a hub only the lease holder may. It answers at
   * once, and the host does it only where nothing else holds the task and a process slot is free.
   */
  warmTask: query<{ taskId: string }, void, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  }),
  /** Through a hub it names the task too: the run must be its, and its turn still under way. */
  cancelRun: command<CancelRunRequest, void, RemoteRunInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  respondToInteraction: command<RespondToInteractionRequest, InteractionRequestRecord, RemoteInteractionInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
} as const;
