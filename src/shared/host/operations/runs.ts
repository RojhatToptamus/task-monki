import { command, object } from './spec';
import type { RemoteInteractionInput, RemoteRunInput } from './remoteInputs';
import type { InteractionRequestRecord } from '../../agent';
import type { CancelRunRequest, RespondToInteractionRequest } from '../../contracts';

/** What an agent at work takes besides messages: a stop of one run, such as a review, and the person's answers. */
export const RUNS_OPERATIONS = {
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
