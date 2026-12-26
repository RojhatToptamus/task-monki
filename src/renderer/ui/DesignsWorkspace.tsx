import { Icon, type IconName } from './Icon';
import type { CustomAgentProfile } from '../../shared/agentProfiles';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type SetStateAction
} from 'react';
import type {
  AgentInteractionDecision,
  AgentExecutionSettings,
  AgentModel,
  AgentRuntimeState,
  DesignDraftRecord,
  InteractionRequestRecord
} from '../../shared/contracts';
import { isWorkRepository } from '../../shared/contracts';
import {
  type AttachmentDraftSnapshot,
  type AttachmentContent,
  type ClipboardAttachmentImage,
  type DiscardTaskAttachmentDraftRequest,
  type StageTaskAttachmentBatchRequest
} from '../../shared/attachments';
import {
  designModelUnavailableReason,
  designWorkspaceLayout,
  type DesignProjectDetail,
  type DesignWorkspaceLayoutMode
} from '../model/designs';
import {
  DesignCanvas,
  DesignCanvasViewTools,
  type DesignCanvasCoverRequest,
  type DesignCanvasHideRequest,
  type DesignCanvasRefreshRequest,
  type DesignCanvasShowRequest
} from './DesignCanvas';
import type { DesignFrameSource } from './DesignFrame';
import { DesignRepositorySetup } from './DesignRepositorySetup';
import { Tooltip } from './Tooltip';
import type { PreviewAgentChat, PreviewProposalActions } from './preview/PreviewAgentProps';
import { DesignChat } from './designs/DesignChat';
import { DesignFilesDrawer } from './DesignFilesDrawer';
import { NewDesign, type CreateDesignInput, type RunnerDesignPlaces } from './designs/NewDesign';
import { ComposerSkeleton, ConversationSkeleton, Skeleton } from './Skeleton';
import type { ListFrame } from './chat/listFrame';
import { PanelResizeHandle } from './PanelResizeHandle';
import {
  focusedPanelWidth,
  persistDesignLayout,
  persistFocusedPanelWidth,
  savedDesignLayout
} from '../model/workspaceLayout';

export interface DesignsWorkspaceProps {
  onUpdateProject?(project: DesignProjectDetail): void;
  repositories?: readonly import('../../shared/contracts').Repository[];
  onInspectRepository?(repositoryId: string): Promise<import('../../shared/contracts').DesignRepositoryInspection>;

  agentProfiles?: readonly CustomAgentProfile[];
  /** The window's bar over the page, whose first part is the list's. */
  bar: ListFrame['bar'];
  /** New Design stands in place of the open one. */
  creating: boolean;
  onCreating(creating: boolean): void;
  /** There are Designs to go back to from New Design. */
  hasDesigns: boolean;
  /** The open runner's Design cannot continue: its runner was revoked. `action` is the hub's step out. */
  stranded?: { action?: { label: string; onClick(): void } };
  selectedDesignId?: string;
  project?: DesignProjectDetail;
  /** The selected repository Design's Preview conversation and proposal review, shared with tasks. */
  previewAgent?: PreviewAgentChat;
  previewProposals?: PreviewProposalActions;
  /** Confirms completed Preview actions, such as a saved preview.yaml. */
  draft?: DesignDraftRecord | null;
  models: AgentModel[];
  runtimes: AgentRuntimeState[];
  defaultAgentSettings?: AgentExecutionSettings;
  loading?: boolean;
  error?: string;
  desktopCanvasAvailable: boolean;
  /** A runner's Design in the browser: its preview in a sandboxed frame. */
  frame?: DesignFrameSource;
  /** The Design's host checks its agent when a turn starts, as a runner does: the page lists none. */
  agentCheckedByHost?: boolean;
  /**
   * The Preview panel in a repository Design's setup, where the person sets its application up and
   * approves its runs: This computer's; a runner sets its up and approves them itself.
   */
  previewSetup?: boolean;
  /** Beside the Design's own actions in its head: a runner's driver and its wheel. */
  headerExtra?: ReactNode;
  canvasOccluded?: boolean;
  /** This computer's New Design; absent where the page has no This computer. */
  onCreateDesign?(input: CreateDesignInput): Promise<void>;
  /** Where runners take Designs too: New Design offers them as places. */
  runnerDesigns?: RunnerDesignPlaces;
  onSubmitRefinement(
    designId: string,
    message: string,
    referenceIds: string[],
    attachmentDraftId?: string
  ): Promise<void>;
  onStageAttachmentBatch(input: StageTaskAttachmentBatchRequest): Promise<AttachmentDraftSnapshot>;
  onDiscardAttachmentDraft(input: DiscardTaskAttachmentDraftRequest): Promise<void>;
  onReadClipboardImage?(): Promise<ClipboardAttachmentImage | undefined>;
  onReadDesignDraftAttachment(
    designId: string,
    attachmentId: string
  ): Promise<AttachmentContent>;
  onReadAttachment?(attachmentId: string): Promise<AttachmentContent>;
  onAddReferences(designId: string, attachmentDraftId: string): Promise<string[]>;
  onRemoveReference(designId: string, referenceId: string): Promise<void>;
  onImportReferenceAsset(designId: string, referenceId: string): Promise<void>;
  onStopTurn(designId: string, turnId: string): Promise<void>;
  onLoadEarlier(designId: string): Promise<void>;
  onSaveDraft(
    designId: string,
    body: string,
    referenceIds: string[],
    attachmentDraftId: string | undefined,
    expectedRevision: number
  ): Promise<DesignDraftRecord>;
  onDeleteDraft(designId: string, expectedRevision: number): Promise<void>;
  onDiscoverAgentRuntimeModels?(runtimeId: string): Promise<void>;
  onRespondToInteraction(
    interaction: InteractionRequestRecord,
    decision: AgentInteractionDecision
  ): Promise<void>;
  onRefreshCanvas(request: DesignCanvasRefreshRequest): Promise<void>;
  onRestartCanvas(designId: string): Promise<void>;
  onSelectRevision(designId: string, revisionId: string): Promise<void>;
  onOpenCanvas?(taskId: string, generationId: string, routeId: string): Promise<void>;
  /** Opens the Design's folder on This computer; a runner's has none here. */
  onOpenDesignLocation?(designId: string, worktreeId: string): Promise<void>;
  onRestoreRevision(designId: string, revisionId: string): Promise<void>;
  onDuplicateDesign(designId: string, revisionId: string): Promise<void>;
  /** What one turn changed in the Design's files. */
  onReadTurnDiff?(designId: string, runId: string): Promise<string | undefined>;
  /** Keeps that the person saw how a Design's last turn ended; absent where nobody keeps it. */
  onSeen?(designId: string): Promise<void>;
  onShowCanvas?(request: DesignCanvasShowRequest): void | Promise<void>;
  onHideCanvas?(request: DesignCanvasHideRequest): void;
  onPictureCanvas?(designId: string): Promise<string | undefined>;
  onCoverCanvas?(request: DesignCanvasCoverRequest): void;
  onRetryLoad?(): void;
}

export function DesignsWorkspace({
  onUpdateProject,
  repositories = [],
  onInspectRepository,
  agentProfiles = [],
  bar,
  creating,
  onCreating,
  hasDesigns,
  selectedDesignId,
  project,
  previewAgent,
  previewProposals,
  draft = null,
  models,
  runtimes,
  defaultAgentSettings,
  loading = false,
  error,
  stranded,
  desktopCanvasAvailable,
  frame,
  agentCheckedByHost = false,
  previewSetup = true,
  headerExtra,
  canvasOccluded = false,
  onCreateDesign,
  runnerDesigns,
  onSubmitRefinement,
  onStageAttachmentBatch,
  onDiscardAttachmentDraft,
  onReadClipboardImage,
  onReadDesignDraftAttachment,
  onReadAttachment,
  onAddReferences,
  onRemoveReference,
  onImportReferenceAsset,
  onStopTurn,
  onLoadEarlier,
  onSaveDraft,
  onDeleteDraft,
  onDiscoverAgentRuntimeModels,
  onRespondToInteraction,
  onRefreshCanvas,
  onRestartCanvas,
  onSelectRevision,
  onOpenCanvas,
  onOpenDesignLocation,
  onRestoreRevision,
  onDuplicateDesign,
  onReadTurnDiff,
  onSeen,
  onShowCanvas,
  onHideCanvas,
  onPictureCanvas,
  onCoverCanvas,
  onRetryLoad
}: DesignsWorkspaceProps) {
  const workspaceRef = useRef<HTMLElement>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const [layout, setLayout] = useState<DesignWorkspaceLayoutMode>(() => savedDesignLayout());
  const [conversationWidth, setConversationWidth] = useState(() =>
    focusedPanelWidth('design-conversation', 380, 320, 640)
  );
  const [filesOpen, setFilesOpen] = useState(false);
  const [previewSetupModalOpen, setPreviewSetupModalOpen] = useState(false);
  const [attachmentPreviewOpen, setAttachmentPreviewOpen] = useState(false);
  const [referenceSelection, setReferenceSelection] = useState(() => ({
    designId: project?.design.id,
    draftRevision: draft?.recordRevision,
    ids: draft?.referenceIds ?? []
  }));
  if (
    referenceSelection.designId !== project?.design.id ||
    referenceSelection.draftRevision !== draft?.recordRevision
  ) {
    if (referenceSelection.designId !== project?.design.id) setFilesOpen(false);
    setReferenceSelection({
      designId: project?.design.id,
      draftRevision: draft?.recordRevision,
      ids: draft?.referenceIds ?? []
    });
  }
  const selectedReferenceIds = referenceSelection.ids.filter((id) =>
    project?.references.some((reference) => reference.id === id && reference.state === 'ACTIVE')
  );
  const setSelectedReferenceIds = (update: SetStateAction<string[]>) => {
    setReferenceSelection((current) => ({
      ...current,
      ids: typeof update === 'function' ? update(current.ids) : update
    }));
  };
  const projectModelDiscoveryRef = useRef<string | undefined>(undefined);
  const activeDesignId = project?.design.id ?? selectedDesignId;
  const filesWidth = filesOpen ? 300 : 0;
  const contentLayout = designWorkspaceLayout(workspaceWidth - filesWidth);
  const renderedLayout = contentLayout.availableModes.includes(layout) ? layout : filesOpen ? 'canvas' : 'chat';
  const maxConversationWidth = Math.max(320, contentLayout.mainWidth - 485);
  const renderedConversationWidth = Math.min(conversationWidth, maxConversationWidth);
  const projectRuntime = project
    ? runtimes.find(
        (runtime) => runtime.preflight.runtime.id === project.task.runtimeId
      )
    : undefined;
  const projectModel = project
    ? models.find(
        (model) =>
          model.runtimeId === project.task.runtimeId &&
          model.model === project.task.agentSettings.model &&
          (project.task.agentSettings.modelProvider === undefined ||
            model.modelProvider === project.task.agentSettings.modelProvider)
      )
    : undefined;
  const refineUnavailableReason = project && !agentCheckedByHost
    ? !projectRuntime
      ? 'This Design’s agent is not available.'
      : !projectRuntime.preflight.readiness.canStart
        ? projectRuntime.preflight.readiness.detail ||
          projectRuntime.preflight.readiness.summary
        : !projectModel
          ? 'This Design’s model is not available. Choose another.'
          : designModelUnavailableReason(projectRuntime, projectModel)
    : undefined;
  const latestEntry = project?.conversation.at(-1);
  const retryEntry =
    project?.actions.canRefine && !refineUnavailableReason && latestEntry &&
    ['FAILED', 'NEEDS_ATTENTION', 'CANCELED'].includes(latestEntry.turn.outcome ?? '')
      ? latestEntry
      : undefined;

  useEffect(() => {
    if (!project || !projectRuntime) return;

    const discoveryKey = `${project.design.id}:${projectRuntime.preflight.runtime.id}`;
    if (projectModel) {
      if (projectModelDiscoveryRef.current === discoveryKey) {
        projectModelDiscoveryRef.current = undefined;
      }
      return;
    }

    if (
      !projectRuntime.preflight.readiness.canStart ||
      projectRuntime.preflight.capabilities.modelCatalog.activation !== 'EXPLICIT' ||
      !onDiscoverAgentRuntimeModels
    ) {
      return;
    }
    if (projectModelDiscoveryRef.current === discoveryKey) return;
    projectModelDiscoveryRef.current = discoveryKey;
    void onDiscoverAgentRuntimeModels(projectRuntime.preflight.runtime.id).catch(
      () => {
        if (projectModelDiscoveryRef.current === discoveryKey) {
          projectModelDiscoveryRef.current = undefined;
        }
      }
    );
  }, [
    onDiscoverAgentRuntimeModels,
    project?.design.id,
    projectModel?.id,
    projectRuntime
  ]);

  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const update = () => {
      setWorkspaceWidth(workspace.getBoundingClientRect().width);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    workspace.style.setProperty('--design-conversation-width', `${renderedConversationWidth}px`);
    workspace.style.setProperty('--design-files-width', `${filesWidth}px`);
  }, [renderedConversationWidth, filesWidth]);

  // Only where the page may create: This computer's form, or a runner's.
  const showCreate = Boolean(onCreateDesign || runnerDesigns) &&
    (creating || (!loading && !error && !hasDesigns && !project));
  // The page stands as its skeleton while it is read, and says so.
  const reading = !showCreate && !error && loading;

  return (
    <main ref={workspaceRef} className="tm-detail tm-designs" aria-label="Designs workspace">
      <section className="tm-designs-main" aria-busy={reading || undefined}>
        {showCreate ? (() => {
          const done = () => onCreating(false);
          // A composer shown for an empty list stays while it sends: a Design listed meanwhile, such as
          // the place the hub reserves for it, does not take its place (DESIGN.md §6.3).
          const hold = () => onCreating(true);
          const sent = async (create: () => Promise<void>) => {
            hold();
            await create();
            done();
          };
          return (
            <NewDesign
              starts={creating}
              head={(busy) => <>
                {bar({ name: 'New Design', end: hasDesigns ? (
                  <Tooltip label="Close new Design"><button type="button" className="tm-iconbtn" aria-label="Close new Design" disabled={busy} onClick={done}><Icon name="close" /></button></Tooltip>
                ) : null })}
              </>}
              {...(onCreateDesign ? { local: {
                repositories, ...(onInspectRepository ? { onInspectRepository } : {}), agentProfiles, models, runtimes,
                ...(defaultAgentSettings ? { defaultAgentSettings } : {}),
                ...(onDiscoverAgentRuntimeModels ? { onDiscoverAgentRuntimeModels } : {}),
                onStageAttachmentBatch, onDiscardAttachmentDraft, ...(onReadClipboardImage ? { onReadClipboardImage } : {}),
                onCreate: (input) => sent(() => onCreateDesign(input))
              } } : {})}
              {...(runnerDesigns ? { runners: { ...runnerDesigns, onCreate: (input) => sent(() => runnerDesigns.onCreate(input)) } } : {})}
            />
          );
        })() : stranded ? (
          <WorkspaceState
            title="Runner removed"
            detail="This Design cannot continue"
            bar={bar}
            action={stranded.action}
          />
        ) : error ? (
          <WorkspaceState
            title="Could not load this Design"
            detail={error}
            bar={bar}
            action={onRetryLoad ? { label: 'Try again', onClick: onRetryLoad } : undefined}
          />
        ) : reading ? (
          <>
            {bar({ name: '', end: activeDesignId ? <DesignLayouts layout={renderedLayout} available={contentLayout.availableModes} filesOpen={filesOpen} /> : null })}
            <Skeleton>{activeDesignId ? <DesignContentSkeleton layout={renderedLayout} /> : null}</Skeleton>
          </>
        ) : !project ? (
          <WorkspaceState
            title="Select a Design"
            detail="Choose a Design from the list or create a blank Design."
            bar={bar}
          />
        ) : (
          <>
            {bar({
              name: project.design.title, ...(isWorkRepository(project.repository) ? { repository: project.repository.name } : {}),
              more: [
                ...(onOpenDesignLocation ? [{ id: 'folder', label: 'Open in Finder', disabled: project.currentWorktree?.status !== 'PRESENT', onSelect: () => {
                  if (project.currentWorktree) void onOpenDesignLocation(project.design.id, project.currentWorktree.id).catch(() => undefined);
                } }] : []),
                { id: 'duplicate', label: 'Duplicate this version', disabled: !project.actions.canDuplicate, onSelect: () => {
                  const revision = project.revisions.at(-1);
                  if (revision) void onDuplicateDesign(project.design.id, revision.id).catch(() => undefined);
                } }
              ],
              end: <>
                {headerExtra}
                <DesignLayouts layout={renderedLayout} available={contentLayout.availableModes} filesOpen={filesOpen}
                  references={project.references.filter((reference) => reference.state === 'ACTIVE').length}
                  onLayout={(next) => {
                    setLayout(next);
                    persistDesignLayout(next);
                  }}
                  onFiles={() => setFilesOpen((open) => !open)} />
              </>
            })}
            <div className="tm-designs-content">
            <div
              className={`tm-designs-split tm-designs-split--${renderedLayout}`}
            >
              {renderedLayout !== 'canvas' ? (
                <div
                  className="tm-designs-split__conversation"
                  id="design-conversation-panel"
                >
                  <DesignChat
                    key={project.design.id}
                    project={project}
                    draft={draft}
                    model={projectModel}
                    refineUnavailableReason={refineUnavailableReason}
                    selectedReferenceIds={selectedReferenceIds}
                    onSelectionChange={setSelectedReferenceIds}
                    onSubmit={(message, referenceIds, attachmentDraftId) =>
                      onSubmitRefinement(
                        project.design.id,
                        message,
                        referenceIds,
                        attachmentDraftId
                      )
                    }
                    onStageAttachmentBatch={onStageAttachmentBatch}
                    onDiscardAttachmentDraft={(draftId) =>
                      onDiscardAttachmentDraft({ draftId })
                    }
                    onReadClipboardImage={onReadClipboardImage}
                    onReadAttachment={onReadAttachment}
                    onPreviewOpenChange={setAttachmentPreviewOpen}
                    onReadDraftAttachment={(attachmentId) =>
                      onReadDesignDraftAttachment(project.design.id, attachmentId)
                    }
                    onStop={(turnId) => onStopTurn(project.design.id, turnId)}
                    onLoadEarlier={() => onLoadEarlier(project.design.id)}
                    onSaveDraft={(body, referenceIds, attachmentDraftId, expectedRevision) =>
                      onSaveDraft(
                        project.design.id,
                        body,
                        referenceIds,
                        attachmentDraftId,
                        expectedRevision
                      )
                    }
                    onDeleteDraft={(expectedRevision) =>
                      onDeleteDraft(project.design.id, expectedRevision)
                    }
                    onRespond={onRespondToInteraction}
                    onRestore={(revisionId) =>
                      onRestoreRevision(project.design.id, revisionId)
                    }
                    onDuplicate={(revisionId) =>
                      onDuplicateDesign(project.design.id, revisionId)
                    }
                    onOpenReferences={() => setFilesOpen(true)}
                    {...(onReadTurnDiff ? { onReadTurnDiff: (runId) => onReadTurnDiff(project.design.id, runId) } : {})}
                    {...(onSeen ? { onSeen: () => onSeen(project.design.id) } : {})}
                  />
                </div>
              ) : null}
              {renderedLayout === 'split' ? (
                <PanelResizeHandle
                  label="Resize Design conversation"
                  value={renderedConversationWidth}
                  min={320}
                  max={maxConversationWidth}
                  defaultValue={380}
                  controls="design-conversation-panel design-canvas-panel"
                  onChange={(width) => {
                    setConversationWidth(width);
                    persistFocusedPanelWidth('design-conversation', width);
                  }}
                />
              ) : null}
              {renderedLayout !== 'chat' ? (
                <div
                  className="tm-designs-split__canvas"
                  id="design-canvas-panel"
                >
                  <DesignCanvas
                    key={project.design.id}
                    project={project}
                    setup={isWorkRepository(project.repository) && project.task.workflowPhase !== 'ARCHIVED' && onUpdateProject ? (
                      <DesignRepositorySetup project={project} previewSetup={previewSetup} onUpdate={onUpdateProject} agent={previewAgent} proposals={previewProposals}
                        {...(onOpenDesignLocation ? { onOpenLocation: () => project.currentWorktree ? onOpenDesignLocation(project.design.id, project.currentWorktree.id) : Promise.resolve() } : {})}
                        onModalOpenChange={setPreviewSetupModalOpen} />
                    ) : undefined}
                    conversationVisible={renderedLayout === 'split'}
                    setupRequired={Boolean(project.repositorySetup?.blocker) || (project.revisions.length === 0 && project.turns.some((turn) => !turn.runId && !turn.outcome))}
                    desktopAvailable={desktopCanvasAvailable}
                    {...(frame ? { frame } : {})}
                    occluded={canvasOccluded || previewSetupModalOpen || attachmentPreviewOpen}
                    onShowCanvas={onShowCanvas}
                    onHideCanvas={onHideCanvas}
                    onPictureCanvas={onPictureCanvas}
                    onCoverCanvas={onCoverCanvas}
                    onRefresh={onRefreshCanvas}
                    onRestart={onRestartCanvas}
                    onRetryUpdate={retryEntry ? () => onSubmitRefinement(
                      project.design.id,
                      retryEntry.userMessage,
                      retryEntry.turn.referenceIds.filter((referenceId) =>
                        project.references.some((reference) =>
                          reference.id === referenceId && reference.state === 'ACTIVE'
                        )
                      )
                    ) : undefined}
                    onSelectRevision={(revisionId) =>
                      onSelectRevision(project.design.id, revisionId)
                    }
                    onRestore={(revisionId) =>
                      onRestoreRevision(project.design.id, revisionId)
                    }
                    onOpen={onOpenCanvas}
                  />
                </div>
              ) : null}
            </div>
            {filesOpen ? (
              <DesignFilesDrawer
                project={project}
                models={models}
                selectedReferenceIds={selectedReferenceIds}
                onSelectionChange={setSelectedReferenceIds}
                onClose={() => setFilesOpen(false)}
                onPreviewOpenChange={setAttachmentPreviewOpen}
                onStageAttachmentBatch={onStageAttachmentBatch}
                onDiscardAttachmentDraft={onDiscardAttachmentDraft}
                onReadClipboardImage={onReadClipboardImage}
                onAddReferences={async (draftId) => {
                  const referenceIds = await onAddReferences(project.design.id, draftId);
                  setSelectedReferenceIds((current) => [
                    ...current,
                    ...referenceIds.filter((referenceId) => !current.includes(referenceId))
                  ]);
                }}
                onRemoveReference={(referenceId) =>
                  onRemoveReference(project.design.id, referenceId)
                }
                onImportReferenceAsset={(referenceId) =>
                  onImportReferenceAsset(project.design.id, referenceId)
                }
              />
            ) : null}
            </div>
          </>
        )}
      </section>

    </main>
  );
}

/** A Design's panes while it is read, in its own split: its conversation and composer, and its canvas's frame. */
function DesignContentSkeleton({ layout }: { layout: DesignWorkspaceLayoutMode }) {
  return (
    <div className="tm-designs-content" aria-hidden="true">
      <div className={`tm-designs-split tm-designs-split--${layout}`}>
        {layout !== 'canvas' ? (
          <div className="tm-designs-split__conversation">
            <section className="tm-design-chat"><div className="tm-chat">
              <div className="tm-chat__scroll"><div className="tm-chat__thread"><ConversationSkeleton /></div></div>
              <div className="tm-chat__dock"><div className="tm-chat__column"><ComposerSkeleton /></div></div>
            </div></section>
          </div>
        ) : null}
        {layout === 'split' ? <span /> : null}
        {layout !== 'chat' ? (
          <div className="tm-designs-split__canvas">
            <section className="tm-design-canvas">
              <div className="tm-design-canvas__toolbar">
                <span />
                <div className="tm-design-canvas__tools" inert><DesignCanvasViewTools device="desktop" onDevice={() => undefined} /></div>
              </div>
              <div className="tm-design-canvas__stage"><div className="tm-design-canvas__viewport" /></div>
            </section>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** What only a Design has at the end of the bar: how its chat and its canvas share the sheet, and its references. Without steps they stand and wait. */
function DesignLayouts({ layout, available, filesOpen, references, onLayout, onFiles }: {
  layout: DesignWorkspaceLayoutMode;
  available: readonly DesignWorkspaceLayoutMode[];
  filesOpen: boolean;
  references?: number;
  onLayout?(layout: DesignWorkspaceLayoutMode): void;
  onFiles?(): void;
}) {
  return (
    <div className="tm-designs-tools" inert={onLayout ? undefined : true}>
      <div className="segmented tm-design-layout" role="group" aria-label="Design layout">
        {available.map((option) => (
          <Tooltip key={option} label={LAYOUTS[option].label}>
            <button type="button" className="segmented__btn" aria-pressed={layout === option} aria-label={LAYOUTS[option].label} onClick={() => onLayout?.(option)}><Icon name={LAYOUTS[option].icon} /></button>
          </Tooltip>
        ))}
      </div>
      <button type="button" className="ghost-button button--sm" aria-expanded={filesOpen} aria-controls="design-files-drawer" onClick={onFiles}>
        References{references ? <span className="tm-designs-tools__count">{references}</span> : null}
      </button>
    </div>
  );
}

function WorkspaceState({ title, detail, action, bar }: { title: string; detail: string; action?: { label: string; onClick(): void }; bar: ListFrame['bar'] }) {
  return (
    <div className="tm-designs-state">
      {bar({ name: '' })}
      <strong>{title}</strong>
      <p>{detail}</p>
      {action ? <button type="button" className="outline-button" onClick={action.onClick}>{action.label}</button> : null}
    </div>
  );
}

const LAYOUTS: Record<DesignWorkspaceLayoutMode, { icon: IconName; label: string }> = {
  chat: { icon: 'chats', label: 'Chat only' }, split: { icon: 'side-by-side', label: 'Chat and canvas' }, canvas: { icon: 'designs', label: 'Canvas only' }
};
