import type { CustomAgentProfile } from '../../shared/agentProfiles';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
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
  designProjectStatus,
  designStatusView,
  designWorkspaceLayout,
  formatDesignUpdatedAt,
  visibleDesignProjects,
  type DesignHistoryFilter,
  type DesignProjectDetail,
  type DesignProjectSummary,
  type DesignProjectStatus,
  type DesignWorkspaceLayoutMode
} from '../model/designs';
import {
  DesignCanvas,
  DesignCanvasViewTools,
  type DesignCanvasHideRequest,
  type DesignCanvasRefreshRequest,
  type DesignCanvasShowRequest
} from './DesignCanvas';
import type { DesignFrameSource } from './DesignFrame';
import { DesignRepositorySetup } from './DesignRepositorySetup';
import { Tooltip } from './Tooltip';
import type { PreviewAgentChat, PreviewProposalActions } from './preview/PreviewAgentProps';
import { DesignConversation } from './DesignConversation';
import { DesignFilesDrawer } from './DesignFilesDrawer';
import { NewDesign, type CreateDesignInput, type RunnerDesignPlaces } from './designs/NewDesign';
import { useDialogFocusBoundary } from './dialogFocus';
import { Presence, usePresence, usePresenceProps } from './presence';
import { ComposerSkeleton, ConversationSkeleton } from './ChatSkeleton';
import { Bone, ListRailRowsSkeleton, Skeleton } from './Skeleton';
import { ActionButton, ActionError, useAction } from './useAction';
import { DesignProjectMenu } from './DesignActionsMenu';
import { StatusGlyph } from './StatusBadge';
import { PanelResizeHandle } from './PanelResizeHandle';
import { PanelIcon } from './AppNavigation';
import {
  UiCloseIcon,
  UiFolderIcon,
  UiLayoutIcon,
  UiPlusIcon,
  UiSearchIcon
} from './UiIcons';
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
  historyCollapsed?: boolean;
  onHistoryCollapsedChange?(collapsed: boolean): void;
  /** `runnerName`: a runner's Design, listed with where it lives. */
  designs: readonly (DesignProjectSummary & { runnerName?: string; stranded?: { label: string; tone: 'error' } })[];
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
  onSelectDesign(designId: string): void;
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
  /** Absent where the person may not rename it. */
  onRenameDesign?(designId: string, title: string): Promise<void>;
  onArchiveDesign(designId: string): Promise<void>;
  /** Absent where the Design's host deletes none for the page (a runner's). */
  onDeleteDesign?(designId: string, removeWorktree?: boolean): Promise<void>;
  onShowCanvas?(request: DesignCanvasShowRequest): void | Promise<void>;
  onHideCanvas?(request: DesignCanvasHideRequest): void;
  onRetryLoad?(): void;
}

export function DesignsWorkspace({
  onUpdateProject,
  repositories = [],
  onInspectRepository,
  agentProfiles = [],
  historyCollapsed = false,
  onHistoryCollapsedChange,
  designs,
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
  onSelectDesign,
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
  onRenameDesign,
  onArchiveDesign,
  onDeleteDesign,
  onShowCanvas,
  onHideCanvas,
  onRetryLoad
}: DesignsWorkspaceProps) {
  const workspaceRef = useRef<HTMLElement>(null);
  const historyRailRef = useRef<HTMLElement>(null);
  const historySearchRef = useRef<HTMLInputElement>(null);
  const [creatingBlank, setCreatingBlank] = useState(false);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const [layout, setLayout] = useState<DesignWorkspaceLayoutMode>(() => savedDesignLayout());
  const [historyWidth, setHistoryWidth] = useState(() =>
    focusedPanelWidth('design-history', 268, 220, 360)
  );
  const [conversationWidth, setConversationWidth] = useState(() =>
    focusedPanelWidth('design-conversation', 380, 320, 640)
  );
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyFilter, setHistoryFilter] = useState<DesignHistoryFilter>('active');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [previewSetupModalOpen, setPreviewSetupModalOpen] = useState(false);
  const [attachmentPreviewOpen, setAttachmentPreviewOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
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
  const visibleDesigns = visibleDesignProjects(designs, historyQuery, historyFilter);
  const activeDesignId = project?.design.id ?? selectedDesignId;
  const layoutView = designWorkspaceLayout(workspaceWidth, historyCollapsed, historyWidth);
  const filesWidth = filesOpen ? 300 : 0;
  const contentLayout = designWorkspaceLayout(layoutView.mainWidth - filesWidth, true);
  const renderedLayout = contentLayout.availableModes.includes(layout) ? layout : filesOpen ? 'canvas' : 'chat';
  const compact = workspaceWidth > 0 && !layoutView.splitAvailable;
  const maxConversationWidth = Math.max(320, contentLayout.mainWidth - 485);
  const renderedConversationWidth = Math.min(conversationWidth, maxConversationWidth);
  const historyModalOpen = compact && !historyCollapsed;
  const historyScrim = usePresence(historyModalOpen);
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

  useDialogFocusBoundary({
    dialogRef: historyRailRef,
    initialFocusRef: historySearchRef,
    busy: false,
    onClose: () => onHistoryCollapsedChange?.(true),
    active: historyModalOpen
  });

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
    workspace.style.setProperty('--design-history-width', `${historyWidth}px`);
    workspace.style.setProperty('--design-conversation-width', `${renderedConversationWidth}px`);
    workspace.style.setProperty('--design-files-width', `${filesWidth}px`);
  }, [historyWidth, renderedConversationWidth, filesWidth]);

  // Only where the page may create: This computer's form, or a runner's.
  const showCreate = Boolean(onCreateDesign || runnerDesigns) &&
    (creatingBlank || (!loading && !error && designs.length === 0 && !project));
  // The page stands as its skeleton while it is read, and says so.
  const reading = !showCreate && !error && loading && !project;

  return (
    <main
      ref={workspaceRef}
      className={`tm-designs ${compact ? 'tm-designs--compact' : ''} ${
        historyCollapsed ? 'tm-designs--history-collapsed' : ''
      }`}
      aria-label="Designs workspace"
    >
      {historyScrim.mounted ? (
        <button
          {...historyScrim.props}
          type="button"
          className="tm-designs-rail__scrim"
          aria-label="Dismiss Design history"
          onClick={() => onHistoryCollapsedChange?.(true)}
        />
      ) : null}
      {!historyCollapsed ? <aside
        id="design-history-panel"
        ref={historyRailRef}
        className={`tm-designs-rail ${historyModalOpen ? 'tm-designs-rail--open' : ''}`}
        aria-label="Designs"
        aria-modal={historyModalOpen ? true : undefined}
        role={historyModalOpen ? 'dialog' : undefined}
        tabIndex={historyModalOpen ? -1 : undefined}
      >
        <header className="tm-listrail__head">
          <h2>Designs</h2>
          <div className="tm-listrail__head-actions">
            {onCreateDesign || runnerDesigns ? (
              <button
                type="button"
                className="tm-listrail__new"
                onClick={() => {
                  setCreatingBlank(true);
                  if (historyModalOpen) onHistoryCollapsedChange?.(true);
                }}
              >
                <UiPlusIcon />
                <span>New</span>
              </button>
            ) : null}
            {historyModalOpen ? (
              <Tooltip label="Close Design history"><button
                type="button"
                className="tm-iconbtn tm-designs-rail__close"
                aria-label="Close Design history"
                onClick={() => onHistoryCollapsedChange?.(true)}
              >
                <PanelIcon />
              </button></Tooltip>
            ) : null}
          </div>
        </header>

        <label className="tm-listrail__search">
          <UiSearchIcon />
          <span className="tm-visually-hidden">Search Designs</span>
          <input
            ref={historySearchRef}
            type="search"
            value={historyQuery}
            placeholder="Search Designs"
            onChange={(event) => setHistoryQuery(event.target.value)}
          />
        </label>
        <div className="segmented segmented--fill tm-listrail__filter" role="group" aria-label="Design status">
          {(['active', 'all', 'archived'] as const).map((filter) => (
            <button
              type="button"
              className="segmented__btn"
              key={filter}
              aria-pressed={historyFilter === filter}
              onClick={() => setHistoryFilter(filter)}
            >
              {filter === 'active' ? 'Recent' : filter === 'all' ? 'All' : 'Archive'}
            </button>
          ))}
        </div>

        <nav className="tm-listrail__list" aria-label="Recent Designs" aria-busy={loading && designs.length === 0 ? true : undefined}>
          {visibleDesigns.length === 0 && loading && designs.length === 0 ? (
            <Skeleton><ListRailRowsSkeleton /></Skeleton>
          ) : visibleDesigns.length === 0 ? (
            <p className="tm-listrail__empty">
              {designs.length === 0 ? 'No Designs' : 'No Designs match this view'}
            </p>
          ) : (
            visibleDesigns.map((design) => {
              const displayStatus: DesignProjectStatus =
                project?.design.id === design.id ? designProjectStatus(project) : design.status;
              const status = design.stranded ?? designStatusView(displayStatus);
              const selected = !showCreate && activeDesignId === design.id;
              return (
                <button
                  type="button"
                  className={`tm-listrail__item ${selected ? 'tm-listrail__item--active' : ''}`}
                  aria-current={selected ? 'page' : undefined}
                  key={design.id}
                  onClick={() => {
                    setCreatingBlank(false);
                    onSelectDesign(design.id);
                    if (historyModalOpen) onHistoryCollapsedChange?.(true);
                  }}
                >
                  <span className="tm-listrail__item-title">{design.title}</span>
                  <span className="tm-listrail__item-meta">
                    <span data-tone={status.tone}>{status.label}</span>
                    {design.runnerName ? (
                      <span className="tm-listrail__item-place" title={design.runnerName}>{design.runnerName}</span>
                    ) : (
                      <time dateTime={design.updatedAt}>
                        {formatDesignUpdatedAt(design.updatedAt)}
                      </time>
                    )}
                  </span>
                </button>
              );
            })
          )}
        </nav>
      </aside> : null}
      {!historyCollapsed && !compact ? (
        <PanelResizeHandle
          label="Resize Design history"
          value={historyWidth}
          min={220}
          max={360}
          defaultValue={268}
          controls="design-history-panel"
          onChange={(width) => {
            setHistoryWidth(width);
            persistFocusedPanelWidth('design-history', width);
          }}
        />
      ) : null}

      <section className="tm-designs-main" inert={historyModalOpen ? true : undefined} aria-busy={reading || undefined}>
        {showCreate ? (() => {
          const done = () => setCreatingBlank(false);
          // A composer shown for an empty list stays while it sends: a Design listed meanwhile, such as
          // the place the hub reserves for it, does not take its place (DESIGN.md §6.3).
          const hold = () => setCreatingBlank(true);
          const sent = async (create: () => Promise<void>) => {
            hold();
            await create();
            done();
          };
          return (
            <NewDesign
              head={(busy) => (
                <header className="tm-design-create__intro">
                  <div className="tm-design-create__intro-leading">
                    <DesignHistoryToggle collapsed={historyCollapsed} onChange={onHistoryCollapsedChange} />
                    <h1>New Design</h1>
                  </div>
                  {designs.length > 0 ? (
                    <Tooltip label="Close new Design"><button type="button" className="tm-iconbtn" aria-label="Close new Design" disabled={busy} onClick={done}>
                      <UiCloseIcon />
                    </button></Tooltip>
                  ) : null}
                </header>
              )}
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
            historyCollapsed={historyCollapsed}
            onHistoryCollapsedChange={onHistoryCollapsedChange}
            action={stranded.action}
          />
        ) : error ? (
          <WorkspaceState
            title="Could not load this Design"
            detail={error}
            historyCollapsed={historyCollapsed}
            onHistoryCollapsedChange={onHistoryCollapsedChange}
            action={onRetryLoad ? { label: 'Try again', onClick: onRetryLoad } : undefined}
          />
        ) : reading ? (
          <>
            {/* Until the list is read, no Design is known to open: only the history toggle stands. */}
            {activeDesignId ? (
              <DesignHeader listed={designs.find((design) => design.id === activeDesignId)} historyCollapsed={historyCollapsed} layout={renderedLayout} availableLayouts={contentLayout.availableModes}
                filesOpen={filesOpen} {...(onHistoryCollapsedChange ? { onHistoryCollapsedChange } : {})} onLayoutChange={() => undefined}
                onToggleFiles={() => undefined} onDuplicate={() => undefined} onArchive={() => undefined} onMenuOpenChange={setProjectMenuOpen} />
            ) : (
              <header className="tm-designs-header">
                <div className="tm-designs-header__leading"><DesignHistoryToggle collapsed={historyCollapsed} onChange={onHistoryCollapsedChange} /></div>
              </header>
            )}
            <Skeleton>{activeDesignId ? <DesignContentSkeleton layout={renderedLayout} /> : null}</Skeleton>
          </>
        ) : !project ? (
          <WorkspaceState
            title="Select a Design"
            detail="Choose a Design from the list or create a blank Design."
            historyCollapsed={historyCollapsed}
            onHistoryCollapsedChange={onHistoryCollapsedChange}
          />
        ) : (
          <>
            <DesignHeader
              project={project}
              historyCollapsed={historyCollapsed}
              layout={renderedLayout}
              availableLayouts={contentLayout.availableModes}
              filesOpen={filesOpen}
              onMenuOpenChange={setProjectMenuOpen}
              onHistoryCollapsedChange={onHistoryCollapsedChange}
              onLayoutChange={(nextLayout) => {
                setLayout(nextLayout);
                persistDesignLayout(nextLayout);
              }}
              onToggleFiles={() => setFilesOpen((open) => !open)}
              {...(onOpenDesignLocation ? {
                onOpenInFinder: () => {
                  if (project.currentWorktree) {
                    void onOpenDesignLocation(
                      project.design.id,
                      project.currentWorktree.id
                    ).catch(() => undefined);
                  }
                }
              } : {})}
              extra={headerExtra}
              onDuplicate={() => {
                const revision = project.revisions.at(-1);
                if (revision) {
                  void onDuplicateDesign(project.design.id, revision.id).catch(() => undefined);
                }
              }}
              {...(onRenameDesign ? { onRename: () => setRenameOpen(true) } : {})}
              onArchive={() =>
                void onArchiveDesign(project.design.id).catch(() => undefined)
              }
              {...(onDeleteDesign ? { onDelete: () => setDeleteOpen(true) } : {})}
            />
            <div className="tm-designs-content">
            <div
              className={`tm-designs-split tm-designs-split--${renderedLayout}`}
            >
              {renderedLayout !== 'canvas' ? (
                <div
                  className="tm-designs-split__conversation"
                  id="design-conversation-panel"
                >
                  <DesignConversation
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
                    occluded={projectMenuOpen || canvasOccluded || historyModalOpen || deleteOpen || renameOpen || previewSetupModalOpen || attachmentPreviewOpen}
                    onShowCanvas={onShowCanvas}
                    onHideCanvas={onHideCanvas}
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

      <Presence>{deleteOpen && project && onDeleteDesign ? (
        <DeleteDesignDialog
          designTitle={project.design.title}
          retainedWorkspace={isWorkRepository(project.repository) ? project.currentWorktree?.worktreePath : undefined}
          onCancel={() => setDeleteOpen(false)}
          onDelete={async (removeWorktree) => {
            await onDeleteDesign(project.design.id, removeWorktree);
            setDeleteOpen(false);
          }}
        />
      ) : null}</Presence>
      <Presence>{renameOpen && project && onRenameDesign ? (
        <RenameDesignDialog
          designTitle={project.design.title}
          onCancel={() => setRenameOpen(false)}
          onRename={async (title) => {
            await onRenameDesign(project.design.id, title);
            setRenameOpen(false);
          }}
        />
      ) : null}</Presence>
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
            <section className="tm-design-conversation">
              <div className="tm-conversation tm-design-conversation__log"><div className="tm-conversation__viewport"><div className="tm-conversation__content">
                <div className="tm-design-conversation__transcript"><ConversationSkeleton /></div>
              </div></div></div>
              <div className="tm-design-composer"><ComposerSkeleton /></div>
            </section>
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

function DesignHeader({
  project,
  listed,
  historyCollapsed,
  layout,
  availableLayouts,
  filesOpen,
  onHistoryCollapsedChange,
  onLayoutChange,
  onToggleFiles,
  onOpenInFinder,
  onDuplicate,
  onRename,
  onArchive,
  onDelete,
  onMenuOpenChange,
  extra
}: {
  /** The Design; while it is read, what the list says of it stands and its controls wait. */
  project?: DesignProjectDetail;
  listed?: Pick<DesignProjectSummary, 'title' | 'status'> | undefined;
  historyCollapsed: boolean;
  layout: DesignWorkspaceLayoutMode;
  availableLayouts: readonly DesignWorkspaceLayoutMode[];
  filesOpen: boolean;
  onHistoryCollapsedChange?(collapsed: boolean): void;
  onLayoutChange(layout: DesignWorkspaceLayoutMode): void;
  onToggleFiles(): void;
  onOpenInFinder?(): void;
  onDuplicate(): void;
  onRename?(): void;
  onArchive(): void;
  onDelete?(): void;
  onMenuOpenChange(open: boolean): void;
  extra?: ReactNode;
}) {
  const known = project?.design ?? listed;
  const status = project ? designStatusView(designProjectStatus(project)) : listed ? designStatusView(listed.status) : undefined;
  const revision = project?.revisions.at(-1)?.ordinal;
  const activeReferenceCount = project?.references.filter((reference) => reference.state === 'ACTIVE').length;
  return (
    <header className="tm-designs-header">
      <div className="tm-designs-header__leading">
        <DesignHistoryToggle
          collapsed={historyCollapsed}
          onChange={onHistoryCollapsedChange}
        />
        {known && status ? <div className="tm-designs-header__identity">
          <h1>{known.title}</h1>
          <p>
            <span className="tm-design-status" data-tone={status.tone}>
              <StatusGlyph kind={status.tone} />
              {status.label}
            </span>
            {revision ? <span>Revision {revision}</span> : null}
          </p>
        </div> : <div className="tm-designs-header__identity" aria-hidden="true"><h1><Bone size="medium" /></h1><p><Bone size="short" /></p></div>}
      </div>
      {/* Known before the Design is read, its controls stand from the start and wait for it. */}
      <div className="tm-designs-header__actions" inert={project ? undefined : true}>
        {extra}
        <div className="segmented tm-design-layout" role="group" aria-label="Design layout">
          {availableLayouts.map((option) => (
            <Tooltip key={option} label={layoutLabel(option)}><button
              type="button"
              className="segmented__btn"
              aria-pressed={layout === option}
              aria-label={layoutLabel(option)}
              onClick={() => onLayoutChange(option)}
            >
              <UiLayoutIcon layout={option} />
            </button></Tooltip>
          ))}
        </div>
        <button
          type="button"
          className="outline-button button--sm tm-designs-header__files"
          aria-expanded={filesOpen}
          aria-controls="design-files-drawer"
          onClick={onToggleFiles}
        >
          <UiFolderIcon />
          References
          {activeReferenceCount ? <span>{activeReferenceCount}</span> : null}
        </button>
        <DesignProjectMenu
          title={project?.design.title ?? ''}
          canOpenInFinder={project?.currentWorktree?.status === 'PRESENT'}
          canDuplicate={Boolean(project?.actions.canDuplicate)}
          canArchive={Boolean(project?.actions.canArchive)}
          canDelete={Boolean(project?.actions.canDelete)}
          {...(onOpenInFinder ? { onOpenInFinder } : {})}
          onDuplicate={onDuplicate}
          {...(onRename ? { onRename } : {})}
          onArchive={onArchive}
          {...(onDelete ? { onDelete } : {})}
          onOpenChange={onMenuOpenChange}
        />
      </div>
    </header>
  );
}

function RenameDesignDialog({
  designTitle,
  onCancel,
  onRename
}: {
  designTitle: string;
  onCancel(): void;
  onRename(title: string): Promise<void>;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(designTitle);
  const rename = useAction();
  const saving = Boolean(rename.running);
  const presence = usePresenceProps();
  useDialogFocusBoundary({
    dialogRef,
    initialFocusRef: inputRef,
    busy: saving,
    onClose: onCancel
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (title.trim()) void rename.run(() => onRename(title));
  };
  return (
    <div
      ref={dialogRef}
      {...presence} className="tm-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rename-design-title"
      tabIndex={-1}
    >
      <button
        type="button"
        className="tm-modal__scrim"
        aria-label="Cancel Design rename"
        disabled={saving}
        onClick={onCancel}
      />
      <form className="tm-modal__panel tm-design-delete tm-design-rename" onSubmit={submit}>
        <h3 id="rename-design-title">Rename Design</h3>
        <label className="tm-modal__field" htmlFor="rename-design-input">
          <span>Name</span>
          <input
            ref={inputRef}
            id="rename-design-input"
            value={title}
            maxLength={120}
            disabled={saving}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <ActionError error={rename.error} className="tm-modal__error" />
        <div className="tm-modal__actions">
          <button type="button" className="outline-button" disabled={saving} onClick={onCancel}>
            Cancel
          </button>
          <ActionButton action={rename} type="submit" className="primary-button" label="Rename" busyLabel="Saving…" disabled={!title.trim()} />
        </div>
      </form>
    </div>
  );
}

function DeleteDesignDialog({
  designTitle,
  retainedWorkspace,
  onCancel,
  onDelete
}: {
  designTitle: string;
  retainedWorkspace?: string;
  onCancel(): void;
  onDelete(removeWorktree: boolean): Promise<void>;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const deletion = useAction();
  const deleting = Boolean(deletion.running);
  const [removeWorktree, setRemoveWorktree] = useState(!retainedWorkspace);
  const presence = usePresenceProps();
  useDialogFocusBoundary({
    dialogRef,
    initialFocusRef: cancelRef,
    busy: deleting,
    onClose: onCancel
  });

  return (
    <div
      ref={dialogRef}
      {...presence} className="tm-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-design-title"
      tabIndex={-1}
    >
      <button
        type="button"
        className="tm-modal__scrim"
        aria-label="Cancel Design deletion"
        disabled={deleting}
        onClick={onCancel}
      />
      <div className="tm-modal__panel tm-design-delete">
        <h3 id="delete-design-title">Delete “{designTitle}”?</h3>
        {retainedWorkspace ? <>
          <p>The repository and Design branch are kept. The workspace stays at <code>{retainedWorkspace}</code>.</p>
          <label><input type="checkbox" checked={removeWorktree} disabled={deleting} onChange={(event) => setRemoveWorktree(event.target.checked)} /> Also remove the workspace if it has no unsaved, untracked, or ignored files.</label>
        </> : <p>Its conversation and versions are deleted.</p>}
        <ActionError error={deletion.error} className="tm-modal__error" />
        <div className="tm-modal__actions">
          <button
            ref={cancelRef}
            type="button"
            className="outline-button"
            disabled={deleting}
            onClick={onCancel}
          >
            Cancel
          </button>
          <ActionButton action={deletion} className="danger-button" label="Delete Design" busyLabel="Deleting…" onRun={() => onDelete(removeWorktree)} />
        </div>
      </div>
    </div>
  );
}

function WorkspaceState({
  title,
  detail,
  action,
  historyCollapsed,
  onHistoryCollapsedChange
}: {
  title: string;
  detail: string;
  action?: { label: string; onClick(): void };
  historyCollapsed: boolean;
  onHistoryCollapsedChange?(collapsed: boolean): void;
}) {
  return <>
    <header className="tm-designs-header">
      <div className="tm-designs-header__leading"><DesignHistoryToggle collapsed={historyCollapsed} onChange={onHistoryCollapsedChange} /></div>
    </header>
    <div className="tm-designs-state">
      <strong>{title}</strong>
      <p>{detail}</p>
      {action ? (
        <button type="button" className="outline-button" onClick={action.onClick}>
          {action.label}
        </button>
      ) : null}
    </div>
  </>;
}

export function DesignHistoryToggle({
  collapsed,
  onChange
}: {
  collapsed: boolean;
  onChange?(collapsed: boolean): void;
}) {
  const label = collapsed ? 'Show Design history' : 'Hide Design history';
  return (
    <Tooltip label={label}>
      <button
        type="button"
        className="tm-iconbtn tm-mode-history-toggle"
        aria-label={label}
        aria-expanded={!collapsed}
        aria-controls="design-history-panel"
        onClick={() => onChange?.(!collapsed)}
      >
        <PanelIcon />
      </button>
    </Tooltip>
  );
}

function layoutLabel(layout: DesignWorkspaceLayoutMode): string {
  if (layout === 'chat') return 'Conversation only';
  if (layout === 'canvas') return 'Canvas only';
  return 'Split view';
}
