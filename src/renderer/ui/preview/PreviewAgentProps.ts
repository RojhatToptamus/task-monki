import type { RefObject } from 'react';
import type { AcceptPreviewRecipeDraftResult, PreviewRecipeGenerationSnapshot, PreviewRecipeValidation } from '../../../shared/contracts';
import type { ChatRecords } from '../../model/chat/chatThread';
import type { ChatHost } from '../chat/chatHost';

/** The proposal the Preview agent left for review: validate, save, or discard it. */
export interface PreviewProposalActions {
  state?: PreviewRecipeGenerationSnapshot;
  validate(taskId: string, draftId: string, yaml: string): Promise<PreviewRecipeValidation>;
  accept(taskId: string, draftId: string, yaml: string): Promise<AcceptPreviewRecipeDraftResult>;
  discard(taskId: string): Promise<PreviewRecipeGenerationSnapshot>;
}

/** The chat of a task in which the Preview agent answers, and its records. */
export interface PreviewAgentChat {
  host: ChatHost;
  detail: ChatRecords;
}

/**
 * The task page's side sheet that shows the Preview agent, as for the reviewer
 * and side questions. The Preview owns the conversation and renders it into
 * `slot`; the page owns whether it is open, where it docks, and its toggle.
 */
export interface PreviewAgentHost {
  open: boolean;
  /** `focus` when the person asked for it, so a panel opened by a question never takes focus. */
  onOpenChange(open: boolean, focus?: boolean): void;
  slot: HTMLElement | null;
  docked: boolean;
  autoFocus: boolean;
  toggleRef: RefObject<HTMLElement | null>;
}
