import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesignDraftRecord } from '../../../shared/design';
import { eventTaskId, type DesignDetailSnapshot } from '../../../shared/contracts';
import { attachmentBatchCall, readRemoteAttachment, type HubHostClient } from '../../api/hubHost';
import { mergeDesignConversationPage, mergeDesignDetailHistory } from '../../model/designs';
import { designForRights, type RunnerDesignRights } from '../../model/runnerDesigns';
import { createUpdateRefreshScheduler } from '../../model/updateRefreshScheduler';
import type { NotificationTone } from '../AppOverlays';
import type { DesignsWorkspaceProps } from '../DesignsWorkspace';
import { failureMessage } from '../ErrorDetail';

/** Why a member without the team's repository read sees no runner's Design: it carries the repository's code. */
const NOT_READ = 'Reading this Design needs repository read in its team.';

/** As This computer's Designs: a burst of a runner's events is one read. */
const AUTHORITATIVE_REFRESH_DELAY_MS = 50;

/** What a runner's Design gives the Designs workspace: itself as the person may act on it, and its steps. */
export type RunnerDesignParts = Pick<DesignsWorkspaceProps,
  'project' | 'draft' | 'loading' | 'error' | 'onRetryLoad' | 'onLoadEarlier' | 'onReadAttachment' | 'onReadDesignDraftAttachment'
  | 'onSubmitRefinement' | 'onStageAttachmentBatch' | 'onDiscardAttachmentDraft' | 'onAddReferences' | 'onRemoveReference'
  | 'onImportReferenceAsset' | 'onStopTurn' | 'onSaveDraft' | 'onDeleteDraft' | 'onRespondToInteraction' | 'onRestartCanvas'
  | 'onSelectRevision' | 'onRestoreRevision' | 'onDuplicateDesign' | 'onRenameDesign' | 'onArchiveDesign' | 'onUpdateProject'>;

/**
 * A runner's Design read and acted on through its runner's client at the hub, as This
 * computer's own is through its host: read when it opens and again as its runner says it changed;
 * its driver's steps sent as the runner's operations, each followed by a read, since a command
 * through the hub answers whether it was applied. A person who does not drive it reads it.
 */
export function useRunnerDesign(input: {
  host: HubHostClient;
  designId: string;
  rights: RunnerDesignRights;
  notify(message: string, tone?: NotificationTone): void;
  /** A copy the driver made, which they drive, opens in its place. */
  onDuplicated(designId: string): void;
}): RunnerDesignParts {
  const { host, designId, rights, notify, onDuplicated } = input;
  const { ops, remote } = host;
  const [held, setHeld] = useState<{ designId: string; detail?: DesignDetailSnapshot; draft: DesignDraftRecord | null; error?: string }>(
    () => ({ designId, draft: null })
  );
  const reads = useRef(0);
  const read = useCallback(async () => {
    const reading = ++reads.current;
    try {
      const [detail, draft] = await Promise.all([
        ops.getDesign({ designId }),
        // The draft is its driver's: who does not drive it has none to read.
        rights.drives ? ops.getDesignDraft({ designId }) : Promise.resolve(null)
      ]);
      if (reading !== reads.current) return;
      setHeld((current) => ({
        designId,
        detail: mergeDesignDetailHistory(current.designId === designId ? current.detail : undefined, detail),
        draft
      }));
    } catch (caught) {
      if (reading !== reads.current) return;
      setHeld((current) => ({ ...(current.designId === designId ? current : { designId, draft: null }), error: messageOf(caught, 'Could not load this Design.') }));
    }
  }, [designId, ops, rights.drives]);

  useEffect(() => {
    const refresh = createUpdateRefreshScheduler({
      delayMs: AUTHORITATIVE_REFRESH_DELAY_MS,
      refresh: read,
      setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimer: (handle) => window.clearTimeout(handle as number)
    });
    // Followed from before the read, so nothing that changes in between is missed.
    const unwatch = host.watch(designId);
    const stop = host.onEvent((event) => {
      if (rights.reads && eventTaskId(event) === designId && event.type !== 'run.output' && event.type !== 'preview.log.updated') refresh.request();
    });
    if (rights.reads) void read();
    return () => {
      stop();
      unwatch();
      refresh.dispose();
      reads.current += 1;
    };
  }, [designId, host, read, rights.reads]);

  const step = async (work: () => Promise<unknown>, failure: string, success?: string) => {
    try {
      await work();
      if (success) notify(success, 'success');
    } catch (caught) {
      const message = messageOf(caught, failure);
      notify(message, 'error');
      throw caught instanceof Error ? caught : new Error(message);
    } finally {
      await read();
    }
  };
  const shown = held.designId === designId ? held : undefined;
  const project = shown?.detail ? designForRights(shown.detail, rights) : undefined;
  const readFile = (attachmentId: string, draftId?: string) => readRemoteAttachment(
    (file) => ops.readTaskAttachment(file as never), { taskId: designId, attachmentId, ...(draftId ? { draftId } : {}) }
  );
  const parts: RunnerDesignParts = {
    ...(project ? { project } : {}),
    draft: shown?.draft ?? null,
    loading: rights.reads && !shown?.detail && !shown?.error,
    ...(!rights.reads ? { error: NOT_READ } : shown?.error && !shown.detail ? { error: shown.error } : {}),
    onRetryLoad: () => void read(),
    onLoadEarlier: async () => {
      const cursor = shown?.detail?.previousConversationCursor;
      if (!cursor) return;
      const page = await ops.listDesignConversation({ designId, beforeCursor: cursor });
      setHeld((current) => current.designId === designId && current.detail ? { ...current, detail: mergeDesignConversationPage(current.detail, page) } : current);
    },
    onReadAttachment: (attachmentId) => readFile(attachmentId),
    onReadDesignDraftAttachment: (_design, attachmentId) => readRemoteAttachment(
      (file) => ops.readDesignDraftAttachment({ designId, attachmentId: file.attachmentId, offset: file.offset } as never),
      { taskId: designId, attachmentId }
    ),
    onSubmitRefinement: (_design, message, referenceIds, attachmentDraftId) => step(
      () => remote.submitDesignTurn({ designId, message, referenceIds, ...(attachmentDraftId ? { attachmentDraftId } : {}) }),
      'Could not send the refinement.'
    ),
    onStageAttachmentBatch: async (request) => {
      const { input: batch, bytes } = await attachmentBatchCall(designId, request);
      return remote.stageTaskAttachmentBatch(batch, { bytes });
    },
    onDiscardAttachmentDraft: ({ draftId }) => remote.discardTaskAttachmentDraft({ taskId: designId, draftId }),
    onAddReferences: async (_design, attachmentDraftId) => {
      await step(() => remote.addDesignReferences({ designId, attachmentDraftId }), 'Could not add references.');
      const detail = await ops.getDesign({ designId });
      return detail.references.filter((reference) => reference.sourceDraftId === attachmentDraftId).map((reference) => reference.id);
    },
    onRemoveReference: (_design, referenceId) => step(() => remote.removeDesignReference({ designId, referenceId }),
      'Could not remove the reference.'),
    onImportReferenceAsset: (_design, referenceId) => step(() => remote.importDesignReferenceAsset({ designId, referenceId }),
      'Could not import the asset.', 'Project asset imported.'),
    onStopTurn: (_design, turnId) => step(() => remote.cancelDesignTurn({ designId, turnId }), 'Could not stop work.'),
    onSaveDraft: async (_design, body, referenceIds, attachmentDraftId, expectedRevision) => {
      const saved = { ...await remote.saveDesignDraft({ designId, body, referenceIds, expectedRevision, ...(attachmentDraftId ? { attachmentDraftId } : {}) }), body };
      setHeld((current) => (current.designId === designId ? { ...current, draft: saved } : current));
      return saved;
    },
    onDeleteDraft: async (_design, expectedRevision) => {
      await remote.deleteDesignDraft({ designId, expectedRevision });
      setHeld((current) => (current.designId === designId ? { ...current, draft: null } : current));
    },
    onRespondToInteraction: (interaction, decision) => step(
      () => remote.respondToInteraction({ taskId: designId, runId: interaction.runId, interactionRequestId: interaction.id, decision }),
      'Could not submit the response.'
    ),
    onRestartCanvas: () => step(() => remote.restartDesignPreview({ designId }), 'Could not restart the preview.'),
    onSelectRevision: (_design, revisionId) => step(() => remote.restartDesignPreview({ designId, revisionId }), 'Could not show this version.'),
    onRestoreRevision: (_design, revisionId) => step(() => remote.restoreDesignRevision({ designId, revisionId }), 'Could not restore this version.'),
    onDuplicateDesign: async (_design, revisionId) => {
      let copy: string | undefined;
      await step(async () => {
        copy = (await remote.duplicateDesign({ designId, revisionId }))?.designId;
      }, 'Could not duplicate the Design.', 'Design duplicated.');
      if (copy) onDuplicated(copy);
    },
    ...(rights.drives ? {
      onRenameDesign: (_design: string, title: string) => step(() => remote.renameDesign({ designId, title }), 'Could not rename the Design.'),
      // Its setup, the driver's: the application to design and Start Design, read again after each step.
      onUpdateProject: (detail: DesignDetailSnapshot) => setHeld((current) => (current.designId === designId ? { ...current, detail } : current))
    } : {}),
    onArchiveDesign: () => step(() => remote.archiveDesign({ designId }), 'Could not archive the Design.', 'Design archived.')
  };
  return parts;
}

function messageOf(caught: unknown, fallback: string): string {
  return failureMessage(caught, fallback);
}
