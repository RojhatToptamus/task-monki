import { command, object, query } from './spec';
import type { RemotePreviewDraftInput, RemotePreviewMessageInput, TaskInput } from './remoteInputs';
import type { TaskInstruction } from '../../contracts';
import type { AcceptPreviewRecipeDraftRequest, AcceptPreviewRecipeDraftResult, DiscardPreviewRecipeDraftRequest, GetPreviewRecipeGenerationRequest, PreviewRecipeGenerationSnapshot, PreviewRecipeValidation, SendPreviewAgentMessageRequest, StopPreviewAgentRequest, ValidatePreviewRecipeDraftRequest } from '../../preview';

/**
 * The agent that writes a preview recipe. Through a hub its conversation is the driver's, on
 * the runtime and model the runner's operator chose, and its proposal is read by those who
 * read the repository.
 */
export const PREVIEW_AGENT_OPERATIONS = {
  getPreviewRecipeGeneration: query<GetPreviewRecipeGenerationRequest, PreviewRecipeGenerationSnapshot, TaskInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  sendPreviewAgentMessage: command<SendPreviewAgentMessageRequest, TaskInstruction, RemotePreviewMessageInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  stopPreviewAgent: command<StopPreviewAgentRequest, void, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** The driver's own check of the proposal they edit; it changes nothing. */
  validatePreviewRecipeDraft: query<ValidatePreviewRecipeDraftRequest, PreviewRecipeValidation, RemotePreviewDraftInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  }),
  acceptPreviewRecipeDraft: command<AcceptPreviewRecipeDraftRequest, AcceptPreviewRecipeDraftResult, RemotePreviewDraftInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  discardPreviewRecipeDraft: command<DiscardPreviewRecipeDraftRequest, PreviewRecipeGenerationSnapshot, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
} as const;
