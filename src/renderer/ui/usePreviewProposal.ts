import { useEffect, useState } from 'react';
import { eventTaskId, type PreviewRecipeGenerationSnapshot } from '../../shared/contracts';
import type { HostClient } from '../api/hostClient';
import { isHostReconnected } from '../api/hostTransports';
import { useHost } from './hostContext';
import type { PreviewProposalActions } from './preview/PreviewAgentProps';
import type { RendererOperations } from '../../shared/host/operations';

/** The proposal a Preview conversation left on its host, and what the page's own step left of it. */
export interface PreviewProposal {
  state?: PreviewRecipeGenerationSnapshot;
  set(state: PreviewRecipeGenerationSnapshot): void;
}

/**
 * The proposal a task's (or a repository Design's) Preview agent left, as its host holds it:
 * read while the page shows it, and read again each time the host says it changed
 * (`preview.recipe-generation.updated`, an invalidation from This computer and a runner alike) or
 * after the host reconnects. A read the host refuses keeps what was last read, so a runner that
 * drops away for a moment does not take the proposal off the page; none shows before the first.
 */
export function usePreviewProposal(client: Pick<HostClient, 'ops' | 'onEvent'>, taskId: string | undefined): PreviewProposal {
  const [held, setHeld] = useState<{ taskId: string; state: PreviewRecipeGenerationSnapshot }>();
  useEffect(() => {
    if (!taskId) return;
    let disposed = false;
    // Only the latest read lands: an earlier one may answer after a later one.
    let latest = 0;
    const read = () => {
      const mine = ++latest;
      client.ops.getPreviewRecipeGeneration({ taskId }).then(
        (state) => {
          if (!disposed && mine === latest) setHeld({ taskId, state });
        },
        () => undefined
      );
    };
    read();
    const stop = client.onEvent((event) => {
      if (isHostReconnected(event) || (event.type === 'preview.recipe-generation.updated' && eventTaskId(event) === taskId)) read();
    });
    return () => {
      disposed = true;
      stop();
    };
  }, [client, taskId]);
  return {
    ...(held && held.taskId === taskId ? { state: held.state } : {}),
    set: (state) => setHeld({ taskId: state.taskId, state })
  };
}

/** Where a Preview conversation's proposal is checked, saved or discarded: its host's operations, and what the page reads again after. */
export interface PreviewProposalSource {
  ops: Pick<RendererOperations, 'validatePreviewRecipeDraft' | 'acceptPreviewRecipeDraft' | 'discardPreviewRecipeDraft'>;
  track?<T>(work: () => Promise<T>): Promise<T>;
  refresh(): Promise<void>;
}

/**
 * The proposal the task's Preview conversation left (`usePreviewProposal` reads it): checked,
 * saved or discarded on its host. What a save or a discard leaves is known without the host's answer: no proposal.
 */
export function previewProposalActions(source: PreviewProposalSource, proposal: PreviewProposal): PreviewProposalActions {
  const { ops } = source;
  const track = source.track ?? ((work) => work());
  return {
    ...(proposal.state ? { state: proposal.state } : {}),
    validate: (id, draftId, yaml) => ops.validatePreviewRecipeDraft({ taskId: id, draftId, yaml }),
    accept: async (id, draftId, yaml) => {
      const result = await track(() => ops.acceptPreviewRecipeDraft({ taskId: id, draftId, yaml }));
      proposal.set({ taskId: id, status: 'EMPTY' });
      await source.refresh();
      // The Preview panel confirms the save once, the same way for proposals and manual edits.
      return result;
    },
    discard: async (id) => {
      await track(() => ops.discardPreviewRecipeDraft({ taskId: id }));
      const state = { taskId: id, status: 'EMPTY' as const };
      proposal.set(state);
      return state;
    }
  };
}

/**
 * The proposal's actions where the page shows it: read from the page's host while that part
 * shows, as a task's Preview tab does, and not before; none without a `source`.
 */
export function usePreviewProposalActions(source: PreviewProposalSource | undefined, taskId: string): PreviewProposalActions | undefined {
  const proposal = usePreviewProposal(useHost(), source ? taskId : undefined);
  return source ? previewProposalActions(source, proposal) : undefined;
}
