import { command, object, query } from './spec';
import type { RemotePreviewDraftInput, TaskInput } from './remoteInputs';
import type { AcceptPreviewRecipeDraftRequest, AcceptPreviewRecipeDraftResult, DiscardPreviewRecipeDraftRequest, GetPreviewRecipeGenerationRequest, PreviewRecipeGenerationSnapshot, PreviewRecipeValidation, ValidatePreviewRecipeDraftRequest } from '../../preview';

/** The configuration that the preview's side chat proposes. Through a hub, those who read the repository read it. */
export const PREVIEW_AGENT_OPERATIONS = {
  getPreviewRecipeGeneration: query<GetPreviewRecipeGenerationRequest, PreviewRecipeGenerationSnapshot, TaskInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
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
