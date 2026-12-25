import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentInteractionDecision,
  CreateDesignRequest,
  DesignDetailSnapshot,
  DesignDraftRecord,
  DesignListItem,
  InteractionRequestRecord
} from '../../../shared/contracts';
import type {
  DesignCanvasApi,
  HideDesignCanvasRequest,
  RefreshDesignCanvasRequest,
  ShowDesignCanvasRequest
} from '../../../shared/designCanvas';
import type { HostClient } from '../../api/hostClient';
import {
  designCanvasClientEvent,
  mergeDesignConversationPage,
  mergeDesignDetailHistory,
  type DesignCanvasExternalLinkRequest
} from '../../model/designs';
import { creationRequiresUnchangedRetry } from '../../model/taskAttachmentComposer';
import { createUpdateRefreshScheduler } from '../../model/updateRefreshScheduler';
import { failureMessage, failureNotice } from '../ErrorDetail';
import type { Notify } from '../NotifyContext';

const AUTHORITATIVE_REFRESH_DELAY_MS = 50;
const SELECTED_ACTIVITY_REFRESH_DELAY_MS = 1_000;
const DESIGN_CANVAS_LOAD_FAILED_NOTICE =
  'The Design preview could not load. Reload the preview to retry.';

/**
 * This computer's Designs: the list, the Design open in the workspace with its draft, and
 * every step on it, read from This computer's host and kept current by its events while the
 * workspace is mounted. The desktop's canvas shows the open Design's preview where it has one.
 */
export function useLocalDesigns({ host, canvas, notify, showing }: {
  host: HostClient;
  canvas: DesignCanvasApi | undefined;
  notify: Notify;
  /** Whether Designs is the page shown now: only then does the canvas's request to open a link count. */
  showing(): boolean;
}) {
  const { ops } = host;
  const [designs, setDesigns] = useState<DesignListItem[]>([]);
  const [selectedDesignId, setSelectedDesignId] = useState<string | undefined>();
  const [designDetail, setDesignDetail] = useState<DesignDetailSnapshot>();
  const [designDraft, setDesignDraft] = useState<DesignDraftRecord | null>(null);
  // Until the list was read once, whether there is a Design to open is not known.
  const [designsLoading, setDesignsLoading] = useState(true);
  /** The list as last read; undefined until then. */
  const listRef = useRef<DesignListItem[]>(undefined);
  const [designsError, setDesignsError] = useState<string | undefined>();
  const [externalLinkRequest, setExternalLinkRequest] = useState<DesignCanvasExternalLinkRequest>();
  const selectedDesignIdRef = useRef<string | undefined>(undefined);
  const designListReadGenerationRef = useRef(0);
  const designReadGenerationRef = useRef(0);
  const designDraftReadRef = useRef<{
    designId: string;
    promise: Promise<DesignDraftRecord | null>;
  } | undefined>(undefined);
  const pendingDesignTurnRef = useRef<{
    designId: string;
    message: string;
    referenceIds: string[];
    attachmentDraftId?: string;
    clientMessageId: string;
  } | undefined>(undefined);
  const pendingDesignActionIdsRef = useRef(new Map<string, string>());
  const designCanvasErrorRef = useRef<string | undefined>(undefined);
  const showingRef = useRef(showing);
  showingRef.current = showing;

  const upsertDesignSummary = useCallback((next: DesignListItem) => {
    setDesigns((current) => [
      next,
      ...current.filter((candidate) => candidate.id !== next.id)
    ]);
  }, []);
  const refreshDesignList = useCallback(async () => {
    const generation = ++designListReadGenerationRef.current;
    try {
      const next = await ops.listDesigns();
      if (generation !== designListReadGenerationRef.current) {
        return undefined;
      }
      setDesigns(next);
      listRef.current = next;
      const currentDesignId = selectedDesignIdRef.current;
      if (
        currentDesignId &&
        !next.some((candidate) => candidate.id === currentDesignId)
      ) {
        designReadGenerationRef.current += 1;
        selectedDesignIdRef.current = undefined;
        setSelectedDesignId(undefined);
        setDesignDetail(undefined);
        setDesignDraft(null);
        setExternalLinkRequest((current) =>
          current?.designId === currentDesignId ? undefined : current
        );
        setDesignsLoading(false);
        setDesignsError(undefined);
      } else if (!currentDesignId) {
        setDesignsError(undefined);
      }
      return next;
    } catch (caught) {
      if (generation === designListReadGenerationRef.current) {
        const message =
          failureMessage(caught, 'Could not load Designs.');
        setDesignsError(message);
      }
      return undefined;
    }
  }, [ops]);
  const loadDesign = useCallback(
    async (
      designId: string,
      options: { select?: boolean; showLoading?: boolean } = {}
    ) => {
      const select = options.select ?? false;
      const showLoading = options.showLoading ?? false;
      if (select) {
        selectedDesignIdRef.current = designId;
        setSelectedDesignId(designId);
        setDesignDetail((current) =>
          current?.design.id === designId ? current : undefined
        );
        setDesignDraft(null);
      } else if (selectedDesignIdRef.current !== designId) {
        return;
      }

      const generation = ++designReadGenerationRef.current;
      if (select || showLoading) {
        designDraftReadRef.current = {
          designId,
          promise: ops.getDesignDraft({ designId })
        };
      }
      // Background detail updates must finish the selection's draft read before
      // mounting the composer with its saved text, attachments, and revision.
      const draftRead = designDraftReadRef.current?.designId === designId
        ? designDraftReadRef.current
        : undefined;
      if (showLoading) {
        setDesignsLoading(true);
        setDesignsError(undefined);
      }
      try {
        const [detail, draft] = await Promise.all([
          ops.getDesign({ designId }),
          draftRead?.promise
        ]);
        if (
          generation !== designReadGenerationRef.current ||
          selectedDesignIdRef.current !== designId
        ) {
          return;
        }
        setDesignDetail((current) => mergeDesignDetailHistory(current, detail));
        if (draft !== undefined) {
          setDesignDraft(draft);
          if (designDraftReadRef.current === draftRead) {
            designDraftReadRef.current = undefined;
          }
        }
        upsertDesignSummary(detail.design);
        setDesignsError(undefined);
      } catch (caught) {
        if (
          generation === designReadGenerationRef.current &&
          selectedDesignIdRef.current === designId
        ) {
          const { message, action } = failureNotice(caught, 'Could not load this Design.');
          if (draftRead) setDesignDetail(undefined);
          setDesignsError(message);
          if (showLoading) {
            notify(message, 'error', action);
          }
        }
      } finally {
        if (generation === designReadGenerationRef.current) {
          setDesignsLoading(false);
        }
      }
    },
    [notify, ops, upsertDesignSummary]
  );
  const applyDesignActionDetail = useCallback(
    (detail: DesignDetailSnapshot, select: boolean) => {
      designListReadGenerationRef.current += 1;
      upsertDesignSummary(detail.design);
      if (select || selectedDesignIdRef.current === detail.design.id) {
        designReadGenerationRef.current += 1;
        selectedDesignIdRef.current = detail.design.id;
        setSelectedDesignId(detail.design.id);
        setDesignDetail((current) => mergeDesignDetailHistory(current, detail));
        if (select) setDesignDraft(null);
        setDesignsLoading(false);
        setDesignsError(undefined);
      }
    },
    [upsertDesignSummary]
  );
  /** Designs opens on the Design shown last, or the newest; a link the canvas asked to open before is dropped. */
  const openDesignWorkspace = useCallback(async () => {
    setExternalLinkRequest(undefined);
    setDesignsError(undefined);
    // The Design shown last still stands and is read again under it; else the newest one known opens
    // at once. Neither waits for the list, which is read beside them.
    const listed = refreshDesignList();
    const held = selectedDesignIdRef.current !== undefined && designDetail?.design.id === selectedDesignIdRef.current;
    const known = selectedDesignIdRef.current ?? designs[0]?.id;
    if (known) await loadDesign(known, held ? {} : { select: true, showLoading: true });
    else setDesignsLoading(!listRef.current);
    // Nothing was known, or what was is gone: the newest the list holds.
    await listed;
    const newest = listRef.current?.[0]?.id;
    if (selectedDesignIdRef.current) return;
    if (newest) await loadDesign(newest, { select: true, showLoading: true });
    else setDesignsLoading(false);
  }, [designDetail, designs, loadDesign, refreshDesignList]);
  const createDesign = useCallback(
    async (
      input: Pick<
        CreateDesignRequest,
        | 'source'
        | 'agentProfileId'
        | 'brief'
        | 'creationToken'
        | 'runtimeId'
        | 'model'
        | 'modelProvider'
        | 'reasoningEffort'
        | 'attachmentDraftId'
      >
    ) => {
      const brief = input.brief.trim();
      try {
        const detail = await ops.createDesign({
          ...input,
          brief,
          creationToken: input.creationToken,
          runtimeId: input.runtimeId,
          model: input.model,
          modelProvider: input.modelProvider,
          reasoningEffort: input.reasoningEffort,
          ...(input.attachmentDraftId
            ? { attachmentDraftId: input.attachmentDraftId }
            : {})
        });
        applyDesignActionDetail(detail, true);
        void refreshDesignList();
      } catch (caught) {
        const { message, action } = failureNotice(caught, 'Could not create the Design.');
        notify(message, 'error', action);
        throw caught instanceof Error ? caught : new Error(message);
      }
    },
    [applyDesignActionDetail, notify, ops, refreshDesignList]
  );
  const submitDesignRefinement = useCallback(
    async (
      designId: string,
      message: string,
      referenceIds: string[],
      attachmentDraftId?: string
    ) => {
      const pending =
        pendingDesignTurnRef.current?.designId === designId &&
        pendingDesignTurnRef.current.message === message &&
        pendingDesignTurnRef.current.referenceIds.length === referenceIds.length &&
        pendingDesignTurnRef.current.referenceIds.every(
          (referenceId, index) => referenceId === referenceIds[index]
        ) &&
        pendingDesignTurnRef.current.attachmentDraftId === attachmentDraftId
          ? pendingDesignTurnRef.current
          : {
              designId,
              message,
              referenceIds: [...referenceIds],
              attachmentDraftId,
              clientMessageId: crypto.randomUUID()
            };
      pendingDesignTurnRef.current = pending;
      try {
        const detail = await ops.submitDesignTurn({
          designId,
          clientMessageId: pending.clientMessageId,
          message,
          referenceIds: pending.referenceIds,
          ...(pending.attachmentDraftId
            ? { attachmentDraftId: pending.attachmentDraftId }
            : {})
        });
        if (pendingDesignTurnRef.current === pending) {
          pendingDesignTurnRef.current = undefined;
        }
        applyDesignActionDetail(detail, false);
        void refreshDesignList();
      } catch (caught) {
        if (!creationRequiresUnchangedRetry(caught) && pendingDesignTurnRef.current === pending) {
          pendingDesignTurnRef.current = undefined;
        }
        const { message: errorMessage, action } = failureNotice(caught, 'The message could not be sent.');
        notify(errorMessage, 'error', action);
        throw caught instanceof Error ? caught : new Error(errorMessage);
      }
    },
    [applyDesignActionDetail, notify, ops, refreshDesignList]
  );
  /** One step on a Design that answers with its detail, announced as it succeeds. */
  const designStep = useCallback(
    async (
      work: () => Promise<DesignDetailSnapshot>,
      failure: string,
      options: { success?: string; select?: boolean; relist?: boolean } = {}
    ) => {
      try {
        const detail = await work();
        applyDesignActionDetail(detail, options.select ?? false);
        if (options.success) notify(options.success, 'success');
        if (options.relist ?? true) void refreshDesignList();
        return detail;
      } catch (caught) {
        const { message, action } = failureNotice(caught, failure);
        notify(message, 'error', action);
        throw caught instanceof Error ? caught : new Error(message);
      }
    },
    [applyDesignActionDetail, notify, refreshDesignList]
  );
  const addDesignReferences = useCallback(
    async (designId: string, attachmentDraftId: string) => {
      const detail = await designStep(() => ops.addDesignReferences({ designId, attachmentDraftId }), 'Could not add references.');
      return detail.references
        .filter((reference) => reference.sourceDraftId === attachmentDraftId)
        .map((reference) => reference.id);
    },
    [designStep, ops]
  );
  const removeDesignReference = useCallback(
    async (designId: string, referenceId: string) => {
      await designStep(() => ops.removeDesignReference({ designId, referenceId }), 'Could not remove the reference.');
    },
    [designStep, ops]
  );
  const importDesignReferenceAsset = useCallback(
    async (designId: string, referenceId: string) => {
      await designStep(() => ops.importDesignReferenceAsset({ designId, referenceId }), 'The file could not be added.',
        { success: 'Added to the project.' });
    },
    [designStep, ops]
  );
  const stopDesignTurn = useCallback(
    async (designId: string, turnId: string) => {
      try {
        applyDesignActionDetail(await ops.cancelDesignTurn({ designId, turnId }), false);
      } catch (caught) {
        const { message, action } = failureNotice(caught, 'Could not stop work.');
        notify(message, 'error', action);
        throw caught instanceof Error ? caught : new Error(message);
      }
    },
    [applyDesignActionDetail, notify, ops]
  );
  const loadEarlierDesignConversation = useCallback(
    async (designId: string) => {
      const cursor =
        designDetail?.design.id === designId
          ? designDetail.previousConversationCursor
          : undefined;
      if (!cursor) return;
      try {
        const page = await ops.listDesignConversation({
          designId,
          beforeCursor: cursor
        });
        setDesignDetail((current) =>
          current?.design.id === designId
            ? mergeDesignConversationPage(current, page)
            : current
        );
      } catch (caught) {
        const { message, action } = failureNotice(caught, 'Could not load earlier messages.');
        notify(message, 'error', action);
        throw caught instanceof Error ? caught : new Error(message);
      }
    },
    [designDetail, notify, ops]
  );
  const saveDesignDraft = useCallback(
    async (
      designId: string,
      body: string,
      referenceIds: string[],
      attachmentDraftId: string | undefined,
      expectedRevision: number
    ) => {
      const saved = await ops.saveDesignDraft({
        designId,
        body,
        referenceIds,
        ...(attachmentDraftId ? { attachmentDraftId } : {}),
        expectedRevision
      });
      if (selectedDesignIdRef.current === designId) setDesignDraft(saved);
      return saved;
    },
    [ops]
  );
  const deleteDesignDraft = useCallback(
    async (designId: string, expectedRevision: number) => {
      await ops.deleteDesignDraft({ designId, expectedRevision });
      if (selectedDesignIdRef.current === designId) setDesignDraft(null);
    },
    [ops]
  );
  const respondToDesignInteraction = useCallback(
    async (
      interaction: InteractionRequestRecord,
      decision: AgentInteractionDecision
    ) => {
      try {
        await ops.respondToInteraction({
          taskId: interaction.taskId,
          runId: interaction.runId,
          interactionRequestId: interaction.id,
          decision
        });
        await loadDesign(interaction.taskId, { showLoading: false });
        void refreshDesignList();
      } catch (caught) {
        const message =
          failureMessage(caught, 'The answer could not be sent.');
        throw caught instanceof Error ? caught : new Error(message);
      }
    },
    [loadDesign, ops, refreshDesignList]
  );
  const restartDesignCanvas = useCallback(
    async (designId: string) => {
      await designStep(() => ops.restartDesignPreview({ designId }), 'Could not restart the preview.');
    },
    [designStep, ops]
  );
  const showDesignRevision = useCallback(
    async (designId: string, revisionId: string) => {
      await designStep(() => ops.restartDesignPreview({ designId, revisionId }), 'Could not show this version.', { relist: false });
    },
    [designStep, ops]
  );
  const openDesignLocation = useCallback(
    async (designId: string, worktreeId: string) => {
      try {
        const result = await ops.executeOpenTargetAction({
          target: { type: 'worktree', worktreeId, taskId: designId },
          action: 'open'
        });
        if (!result.ok) {
          throw new Error(result.message ?? 'Could not open the Design folder.');
        }
      } catch (caught) {
        const { message, action } = failureNotice(caught, 'Could not open the Design folder.');
        notify(message, 'error', action);
        throw caught instanceof Error ? caught : new Error(message);
      }
    },
    [notify, ops]
  );
  /** A step retried with the same id until it is answered, so the host applies it once. */
  const onceStep = useCallback(
    async (key: string, work: (clientActionId: string) => Promise<DesignDetailSnapshot>, failure: string, success: string, select: boolean) => {
      const clientActionId = pendingDesignActionIdsRef.current.get(key) ?? crypto.randomUUID();
      pendingDesignActionIdsRef.current.set(key, clientActionId);
      await designStep(async () => {
        const detail = await work(clientActionId);
        pendingDesignActionIdsRef.current.delete(key);
        return detail;
      }, failure, { success, select });
    },
    [designStep]
  );
  const restoreDesignRevision = useCallback(
    (designId: string, revisionId: string) => onceStep(`restore:${designId}:${revisionId}`,
      (clientActionId) => ops.restoreDesignRevision({ designId, revisionId, clientActionId }),
      'Could not restore this version.', 'Earlier version restored.', false),
    [onceStep, ops]
  );
  const duplicateDesign = useCallback(
    (designId: string, revisionId: string) => onceStep(`duplicate:${designId}:${revisionId}`,
      (clientActionId) => ops.duplicateDesign({ designId, revisionId, clientActionId }),
      'Could not duplicate the Design.', 'Design duplicated.', true),
    [onceStep, ops]
  );
  const renameDesign = useCallback(
    async (designId: string, title: string) => {
      await designStep(() => ops.renameDesign({ designId, title }), 'Could not rename the Design.');
    },
    [designStep, ops]
  );
  const archiveDesign = useCallback(
    async (designId: string) => {
      await designStep(() => ops.archiveDesign({ designId }), 'Could not archive the Design.', { success: 'Design archived.' });
    },
    [designStep, ops]
  );
  const deleteDesign = useCallback(
    async (designId: string, removeWorktree = false) => {
      try {
        const result = await ops.deleteTask({ taskId: designId, removeWorktree });
        designListReadGenerationRef.current += 1;
        designReadGenerationRef.current += 1;
        const remainingDesigns = designs.filter(
          (candidate) => candidate.id !== designId
        );
        setDesigns(remainingDesigns);
        if (pendingDesignTurnRef.current?.designId === designId) {
          pendingDesignTurnRef.current = undefined;
        }
        if (selectedDesignIdRef.current === designId) {
          selectedDesignIdRef.current = undefined;
          setSelectedDesignId(undefined);
          setDesignDetail(undefined);
          setDesignDraft(null);
          setExternalLinkRequest((current) =>
            current?.designId === designId ? undefined : current
          );
          const nextDesign = remainingDesigns[0];
          if (nextDesign) {
            await loadDesign(nextDesign.id, { select: true, showLoading: true });
          } else {
            setDesignsLoading(false);
            setDesignsError(undefined);
          }
        }
        notify(result.retainedWorktrees?.length ? `Design deleted. Its files stay at ${result.retainedWorktrees.map((item) => item.path).join(', ')}.` : 'Design deleted.', 'success');
        void refreshDesignList();
      } catch (caught) {
        const { message, action } = failureNotice(caught, 'Could not delete the Design.');
        notify(message, 'error', action);
        throw caught instanceof Error ? caught : new Error(message);
      }
    },
    [designs, loadDesign, notify, ops, refreshDesignList]
  );
  const reportDesignCanvasError = useCallback(
    (caught: unknown, fallback: string) => {
      const { message, action } = failureNotice(caught, fallback);
      if (designCanvasErrorRef.current !== message) {
        designCanvasErrorRef.current = message;
        notify(message, 'error', action);
      }
      return message;
    },
    [notify]
  );
  const showDesignCanvas = useCallback(
    (input: ShowDesignCanvasRequest) => {
      if (!canvas) return;
      return canvas
        .show(input)
        .then(() => {
          designCanvasErrorRef.current = undefined;
        })
        .catch(() => {
          reportDesignCanvasError(undefined, DESIGN_CANVAS_LOAD_FAILED_NOTICE);
          throw new Error(DESIGN_CANVAS_LOAD_FAILED_NOTICE);
        });
    },
    [canvas, reportDesignCanvasError]
  );
  const hideDesignCanvas = useCallback(
    (input: HideDesignCanvasRequest) => {
      if (!canvas) return;
      void canvas
        .hide(input)
        .then(() => {
          designCanvasErrorRef.current = undefined;
        })
        .catch((caught) => {
          reportDesignCanvasError(caught, 'Could not hide the Design canvas.');
        });
    },
    [canvas, reportDesignCanvasError]
  );
  const refreshDesignCanvas = useCallback(
    async (input: RefreshDesignCanvasRequest) => {
      if (!canvas) {
        const error = new Error('The Design canvas is available in the desktop app.');
        reportDesignCanvasError(error, error.message);
        throw error;
      }
      try {
        await canvas.refresh(input);
        designCanvasErrorRef.current = undefined;
      } catch (caught) {
        const message = reportDesignCanvasError(
          caught,
          'Could not refresh the Design canvas.'
        );
        throw caught instanceof Error ? caught : new Error(message);
      }
    },
    [canvas, reportDesignCanvasError]
  );
  const approveExternalLink = useCallback(
    async (request: DesignCanvasExternalLinkRequest) => {
      if (!canvas) {
        throw new Error('External Design links are available in the desktop app.');
      }
      return canvas.approveExternal({
        designId: request.designId,
        pendingId: request.pendingId
      });
    },
    [canvas]
  );
  const dismissExternalLink = useCallback(
    (request: DesignCanvasExternalLinkRequest) => {
      setExternalLinkRequest((current) =>
        current?.designId === request.designId &&
        current.pendingId === request.pendingId
          ? undefined
          : current
      );
    },
    []
  );
  const refreshSelectedDesign = useCallback(async () => {
    const designId = selectedDesignIdRef.current;
    if (!designId) return;
    await loadDesign(designId, { showLoading: false });
  }, [loadDesign]);
  const retryLoad = useCallback(() => {
    const designId = selectedDesignIdRef.current;
    if (designId) {
      void loadDesign(designId, { showLoading: true });
    } else {
      void openDesignWorkspace();
    }
  }, [loadDesign, openDesignWorkspace]);

  // The host's events keep the list and the open Design current; the canvas's own say what it asks.
  useEffect(() => {
    const schedule = (delayMs: number, refresh: () => Promise<unknown>) => createUpdateRefreshScheduler({
      delayMs,
      refresh: async () => { await refresh(); },
      setTimer: (callback, ms) => window.setTimeout(callback, ms),
      clearTimer: (handle) => window.clearTimeout(handle as number)
    });
    const designListRefresh = schedule(AUTHORITATIVE_REFRESH_DELAY_MS, refreshDesignList);
    const designDetailRefresh = schedule(AUTHORITATIVE_REFRESH_DELAY_MS, refreshSelectedDesign);
    const designActivityRefresh = schedule(SELECTED_ACTIVITY_REFRESH_DELAY_MS, refreshSelectedDesign);
    const stopCanvasEvents = canvas?.onEvent((event) => {
      const canvasEvent = designCanvasClientEvent(event);
      if (
        canvasEvent?.kind === 'EXTERNAL_LINK_REQUESTED' &&
        showingRef.current() &&
        canvasEvent.request.designId === selectedDesignIdRef.current
      ) {
        setExternalLinkRequest((current) =>
          current?.designId === canvasEvent.request.designId &&
          current.pendingId === canvasEvent.request.pendingId
            ? current
            : canvasEvent.request
        );
      } else if (canvasEvent?.kind === 'LOAD_FAILED') {
        reportDesignCanvasError(undefined, DESIGN_CANVAS_LOAD_FAILED_NOTICE);
      }
    });
    const unsubscribe = host.onEvent((event) => {
      const selectedDesignId = selectedDesignIdRef.current;
      if (event.scope.kind === 'APP' && event.type === 'projection.updated') {
        designListRefresh.request();
        if (selectedDesignId) {
          designDetailRefresh.request();
        }
      }
      const designEventId =
        event.scope.kind === 'DESIGN'
          ? event.scope.designId
          : event.scope.kind === 'TASK' && event.scope.taskId === selectedDesignId
            ? event.scope.taskId
            : undefined;
      if (designEventId) {
        if (event.type === 'run.output' || event.type === 'preview.log.updated') {
          return;
        }
        if (event.type === 'run.activity') {
          designActivityRefresh.request();
          return;
        }
        designListRefresh.request();
        if (designEventId === selectedDesignId && event.type !== 'task.deleted') {
          designActivityRefresh.cancelPending();
          designDetailRefresh.request();
        }
        return;
      }
      if (event.type === 'task.deleted') {
        designListRefresh.request();
      }
    });
    return () => {
      stopCanvasEvents?.();
      unsubscribe();
      designListRefresh.dispose();
      designDetailRefresh.dispose();
      designActivityRefresh.dispose();
    };
  }, [canvas, host, refreshDesignList, refreshSelectedDesign, reportDesignCanvasError]);

  return {
    designs,
    selectedDesignId,
    selectedDesignIdRef,
    /** The open Design's detail, once read. */
    detail: designDetail?.design.id === selectedDesignId ? designDetail : undefined,
    draft: designDraft,
    loading: designsLoading,
    error: designsError,
    /** A link the canvas asked to open while Designs showed; its dialog holds the app until answered. */
    externalLinkRequest,
    refreshDesignList,
    loadDesign,
    openDesignWorkspace,
    applyDesignActionDetail,
    createDesign,
    submitDesignRefinement,
    addDesignReferences,
    removeDesignReference,
    importDesignReferenceAsset,
    stopDesignTurn,
    loadEarlierDesignConversation,
    saveDesignDraft,
    deleteDesignDraft,
    respondToDesignInteraction,
    restartDesignCanvas,
    showDesignRevision,
    openDesignLocation,
    restoreDesignRevision,
    duplicateDesign,
    renameDesign,
    archiveDesign,
    deleteDesign,
    ...(canvas ? { showDesignCanvas, hideDesignCanvas } : {}),
    refreshDesignCanvas,
    approveExternalLink,
    dismissExternalLink,
    retryLoad
  };
}
