import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import type { CustomAgentProfile } from '../../shared/agentProfiles';
import { Fragment, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type SetStateAction } from 'react';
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
import type { PreviewAgentChat, PreviewProposalActions } from './preview/PreviewAgentProps';
import { useWriting, useWritingDesk } from './chat/writing';
import { DesignChat } from './designs/DesignChat';
import { designReferenceIds, designReferences, useDesignPlace } from './designs/designPlace';
import { HostContext } from './hostContext';
import { DesignFilesDrawer } from './DesignFilesDrawer';
import { NewDesign, type CreateDesignInput, type RunnerDesignPlaces } from './designs/NewDesign';
import { ChatSkeleton } from './ChatSkeleton';
import { Skeleton } from '../parts/Skeleton';
import { Columns } from '../parts/Columns';
import { Empty } from '../parts/Empty';
import { Frame } from '../parts/Frame';
import { Notice } from '../parts/Notice';
import { Page } from '../parts/Page';
import { DockedPane, Pane, resizeSheet, type SheetLayout } from '../parts/Pane';
import { Presence } from '../parts/presence';
import { shortcut } from '../parts/shortcut';
import { ExpandToggle } from './ExpandToggle';
import { isWorkShortcut } from './TaskHead';
import type { ListFrame } from './chat/listFrame';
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
  /** The first line of the page. */
  strip: ListFrame['strip'];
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
  /** The agents are still being read: nothing is known of what this Design's can do. */
  agentsReading?: boolean;
  /**
   * The Preview panel in a repository Design's setup, where the person sets its application up and
   * approves its runs: This computer's; a runner sets its up and approves them itself.
   */
  previewSetup?: boolean;
  /** Beside the Design's own actions in its head: a runner's driver and its wheel. */
  headerExtra?: ReactNode;
  canvasOccluded?: boolean;
  /** This computer's New Design; absent where the page has no This computer. */
  onCreateDesign?(input: CreateDesignInput, shows?: () => boolean): Promise<void>;
  /** Where runners take Designs too: New Design offers them as places. */
  runnerDesigns?: RunnerDesignPlaces;
  /** The same `messageId` again is the same message. */
  onSubmitRefinement(
    designId: string,
    messageId: string,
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
  strip,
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
  agentsReading = false,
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
  const shownDesignId = project?.design.id;
  const [filesOf, setFilesOf] = useState(shownDesignId);
  if (filesOf !== shownDesignId) {
    setFilesOf(shownDesignId);
    setFilesOpen(false);
  }
  // What is not sent for the Design: its words, files and chosen references, wherever the page shows them.
  // The page stands before its host does, with no Design to write for.
  const place = useWritingDesk().place(`${useContext(HostContext)?.facts.hostId ?? ''}/design/${shownDesignId ?? ''}`);
  useDesignPlace(place, shownDesignId, draft, {
    save: (body, referenceIds, attachmentDraftId, revision) => onSaveDraft(shownDesignId!, body, referenceIds, attachmentDraftId, revision),
    remove: (revision) => onDeleteDraft(shownDesignId!, revision)
  });
  const selectedReferenceIds = designReferenceIds(useWriting(place).references).filter((id) =>
    project?.references.some((reference) => reference.id === id && reference.state === 'ACTIVE')
  );
  const setSelectedReferenceIds = (update: SetStateAction<string[]>) => {
    place.refer(designReferences(typeof update === 'function' ? update(designReferenceIds(place.read().references)) : update));
  };
  const projectModelDiscoveryRef = useRef<string | undefined>(undefined);
  const activeDesignId = project?.design.id ?? selectedDesignId;
  const contentLayout = designWorkspaceLayout(workspaceWidth);
  const renderedLayout = contentLayout.availableModes.includes(layout) ? layout : 'chat';
  const canvasShows = renderedLayout !== 'chat';
  const covers = renderedLayout === 'canvas' || (filesOpen && !contentLayout.splitAvailable);
  const maxConversationWidth = Math.max(CHAT_LEAST, contentLayout.mainWidth - CANVAS_LEAST);
  // The person chose how wide the chat is. The sheet beside it has the rest, or the width of a list of files while it holds only those.
  const chatWidth = Math.min(conversationWidth, maxConversationWidth);
  const filesAlone = filesOpen && (!canvasShows || (covers ? contentLayout.mainWidth : contentLayout.mainWidth - chatWidth) < CANVAS_LEAST + FILES_WIDTH);
  const sheet: SheetLayout = {
    docked: contentLayout.splitAvailable, room: contentLayout.mainWidth,
    ...(filesOpen && !canvasShows ? { width: FILES_WIDTH, minWidth: FILES_WIDTH, maxWidth: FILES_WIDTH, usual: FILES_WIDTH, setWidth: () => undefined } : {
      width: contentLayout.mainWidth - chatWidth, minWidth: CANVAS_LEAST, maxWidth: contentLayout.mainWidth - CHAT_LEAST, usual: contentLayout.mainWidth - 380,
      setWidth: (width) => {
        setConversationWidth(contentLayout.mainWidth - width);
        persistFocusedPanelWidth('design-conversation', contentLayout.mainWidth - width);
      }
    })
  };
  const chooseLayout = (next: DesignWorkspaceLayoutMode) => {
    setLayout(next);
    persistDesignLayout(next);
  };
  // One step at one place shows the canvas and puts it away, so the focus goes over to its other half.
  const canvasSheet = useRef<HTMLDivElement>(null);
  const door = useRef<HTMLButtonElement>(null);
  const shut = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  const toggleCanvas = () => {
    pressed.current = true;
    chooseLayout(canvasShows ? 'chat' : contentLayout.splitAvailable ? 'split' : 'canvas');
  };
  useLayoutEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    (canvasShows ? shut : door).current?.focus({ preventScroll: true });
  }, [canvasShows]);
  const onCanvasKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !project || !isWorkShortcut(event)) return;
    event.preventDefault();
    toggleCanvas();
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onCanvasKey(event);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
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
  const refineUnavailableReason = project && !agentCheckedByHost && !agentsReading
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
    project?.actions.canRefine && !agentsReading && !refineUnavailableReason && latestEntry &&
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
    // From where the page begins to the edge of the window, whatever stands beside the chat now.
    const update = () => setWorkspaceWidth(window.innerWidth - workspace.getBoundingClientRect().left - SHEET_AIR);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(workspace);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  // Only where the page may create: This computer's form, or a runner's.
  const showCreate = Boolean(onCreateDesign || runnerDesigns) &&
    (creating || (!loading && !error && !hasDesigns && !project));
  // The page stands as its skeleton while it is read, and says so.
  const reading = !showCreate && !error && loading && !project;

  const bare = (said: ReactNode, notice?: ReactNode) => <Page ref={workspaceRef} notice={notice} strip={strip({ name: '' })}>{said}</Page>;
  if (showCreate) {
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
        <NewDesign ref={workspaceRef}
          strip={(busy) => strip({ name: 'New Design', end: hasDesigns ? (
            <IconButton icon="close" label="Close new Design" disabled={busy} onPress={done} />
          ) : null })}
          {...(onCreateDesign ? { local: {
            repositories, ...(onInspectRepository ? { onInspectRepository } : {}), agentProfiles, models, runtimes, agentsReading,
            ...(defaultAgentSettings ? { defaultAgentSettings } : {}),
            ...(onDiscoverAgentRuntimeModels ? { onDiscoverAgentRuntimeModels } : {}),
            onStageAttachmentBatch, onDiscardAttachmentDraft, ...(onReadClipboardImage ? { onReadClipboardImage } : {}),
            onCreate: (input, shows) => sent(() => onCreateDesign(input, shows))
          } } : {})}
          {...(runnerDesigns ? { runners: { ...runnerDesigns, onCreate: (input, shows) => sent(() => runnerDesigns.onCreate(input, shows)) } } : {})}
        />
    );
  }
  if (stranded) return bare(null, <Notice action={stranded.action ? <Button onPress={stranded.action.onClick}>{stranded.action.label}</Button> : null}>Its runner was removed, so this Design cannot continue.</Notice>);
  if (error) return bare(null, <Notice action={onRetryLoad ? <Button onPress={onRetryLoad}>Try again</Button> : null}>{error}</Notice>);
  if (reading) {
    return (
      <Fragment>
        <Page ref={workspaceRef} fills busy strip={strip({ name: '' })}>
          <Skeleton>{activeDesignId ? <ChatSkeleton placeholder="Describe the next change" /> : null}</Skeleton>
        </Page>
        {activeDesignId && canvasShows ? (
          <DockedPane layout={sheet} covers={covers} label="the canvas">
            <Pane label="Design canvas" fills views={<></>} steps={<DesignCanvasViewTools device="desktop" />}><Skeleton><Frame label="Preview" device="desktop" /></Skeleton></Pane>
          </DockedPane>
        ) : null}
      </Fragment>
    );
  }
  if (!project) return bare(<Empty>Choose a Design from the list, or make a new one.</Empty>);
  const references = project.references.filter((reference) => reference.state === 'ACTIVE').length;
  const files = <Button opens={filesOpen} controls="design-files-drawer" onPress={() => setFilesOpen((open) => !open)}>{references ? `References ${references}` : 'References'}</Button>;
  const sheetSteps = <>
    {covers ? files : null}
    {contentLayout.splitAvailable ? <ExpandToggle expanded={covers} subject="the canvas" onToggle={(animate) => resizeSheet(canvasSheet.current, () => chooseLayout(covers ? 'split' : 'canvas'), animate)} /> : null}
    <CanvasDoor ref={shut} open onPress={toggleCanvas} />
  </>;
  return <>
    <Page ref={workspaceRef} fills strip={strip({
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
        end: <>{headerExtra}{files}</>,
        ...(canvasShows ? {} : { door: <CanvasDoor ref={door} open={false} onPress={toggleCanvas} /> })
      })}>
      <DesignChat
        key={project.design.id}
        project={project}
        place={place}
        model={projectModel}
        refineUnavailableReason={refineUnavailableReason}
        held={agentsReading}
        onSubmit={(id, message, referenceIds, attachmentDraftId) =>
          onSubmitRefinement(
            project.design.id,
            id,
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
    </Page>
    <Presence>{canvasShows || filesOpen ? (
      <DockedPane ref={canvasSheet} layout={sheet} covers={covers} label="the canvas">
        <Columns kind="panes">
          {filesAlone ? null : (
            <DesignCanvas
              key={`canvas:${project.design.id}`}
              project={project}
              setup={isWorkRepository(project.repository) && project.task.workflowPhase !== 'ARCHIVED' && onUpdateProject ? (
                <DesignRepositorySetup project={project} previewSetup={previewSetup} onUpdate={onUpdateProject} agent={previewAgent} proposals={previewProposals}
                  {...(onOpenDesignLocation ? { onOpenLocation: () => project.currentWorktree ? onOpenDesignLocation(project.design.id, project.currentWorktree.id) : Promise.resolve() } : {})}
                  onModalOpenChange={setPreviewSetupModalOpen} />
              ) : undefined}
              conversationVisible={!covers}
              {...(covers ? { name: { title: project.design.title } } : {})}
              sheetSteps={sheetSteps}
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
              onRetryUpdate={retryEntry ? () => place.desk.once(`${place.key}:again`, retryEntry.turn.id, () => retryEntry.userMessage, (id, message) => onSubmitRefinement(
                project.design.id,
                id,
                message,
                retryEntry.turn.referenceIds.filter((referenceId) =>
                  project.references.some((reference) =>
                    reference.id === referenceId && reference.state === 'ACTIVE'
                  )
                )
              )) : undefined}
              onSelectRevision={(revisionId) =>
                onSelectRevision(project.design.id, revisionId)
              }
              onRestore={(revisionId) =>
                onRestoreRevision(project.design.id, revisionId)
              }
              onOpen={onOpenCanvas}
            />
          )}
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
        </Columns>
      </DockedPane>
    ) : null}</Presence>
  </>;
}

/** Shows the canvas beside the chat and puts it away, at one place of the window: the end of its first line. */
function CanvasDoor({ ref, open, onPress }: { ref: Ref<HTMLButtonElement>; open: boolean; onPress(): void }) {
  return <IconButton ref={ref} icon="panel" label={open ? 'Hide the canvas' : 'Show the canvas'} shortcut={shortcut('B', { shift: true })} opens={open} onPress={onPress} />;
}

/** The ground at the edge of the window. */
const SHEET_AIR = 8;
const CHAT_LEAST = 320;
const CANVAS_LEAST = 460;
const FILES_WIDTH = 300;
