import { ShipWheel } from 'lucide-react';
import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { HostClient } from '../api/hostClient';
import type { DesignFrames } from '../api/platform/platform';
import { listedDesigns, runnerDesignRights, type RunnerDesignRights } from '../model/runnerDesigns';
import { runnerPresence, strandedExit } from '../model/team';
import { teamLabel } from '../model/teamAdmin';
import { ConfirmDialog } from './ConfirmDialog';
import { focusedWorkspaceHistoryCollapsed, focusedWorkspaceUsesCompactHistory, persistFocusedWorkspaceHistoryCollapsed } from '../model/workspaceLayout';
import { DesignExternalLinkModal } from './AppOverlays';
import type { DesignFrameSource } from './DesignFrame';
import { DesignsWorkspace, type DesignsWorkspaceProps } from './DesignsWorkspace';
import { HostContext } from './hostContext';
import type { RunnerDesignPlaces } from './designs/NewDesign';
import type { HubSession } from './team/useHubSession';
import { useNotify } from './NotifyContext';
import { useRunnerDesign, type RunnerDesignParts } from './designs/useRunnerDesign';
import type { HubHostClient } from '../api/hubHost';
import { Presence } from './presence';
import { failureMessage } from './ErrorDetail';

/** This computer's Designs as its workspace serves them: the workspace's props, and its host. */
export interface LocalDesigns {
  workspace: DesignsWorkspaceProps;
  host: HostClient;
}

/** A link a runner's Design asked to open from its frame. */
type LinkRequest = { designId: string; host: string; url: string };

/**
 * Designs: one list of This computer's Designs and runners' (the hub's directory's), each
 * opened where it lives. This computer's are its workspace's; a runner's is read and
 * acted on through that runner's client at the hub, by the person's rights, its preview in a
 * sandboxed frame on its preview origin.
 */
export function DesignsPage({ thisComputer, local, session, frames, openLink, covered, fallbackFocusRef }: {
  /** The page has This computer, whose Designs (`local`) come once its workspace is ready. */
  thisComputer: boolean;
  local?: LocalDesigns;
  session?: HubSession;
  frames?: DesignFrames;
  openLink(url: string): void;
  covered: boolean;
  fallbackFocusRef: RefObject<HTMLElement | null>;
}) {
  const [runnerDesignId, setRunnerDesignId] = useState<string | undefined>(() => frames?.designId);
  // Without This computer's workspace, which keeps it, the page keeps the history's state as that workspace does.
  const [historyCollapsed, setHistoryCollapsed] = useState(() =>
    focusedWorkspaceHistoryCollapsed('designs') || focusedWorkspaceUsesCompactHistory(window.innerWidth));
  const ownHistory = !local;
  useEffect(() => {
    if (!ownHistory) return undefined;
    let compact = focusedWorkspaceUsesCompactHistory(window.innerWidth);
    const resized = () => {
      const next = focusedWorkspaceUsesCompactHistory(window.innerWidth);
      if (next === compact) return;
      compact = next;
      setHistoryCollapsed(next || focusedWorkspaceHistoryCollapsed('designs'));
    };
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, [ownHistory]);
  const [link, setLink] = useState<LinkRequest>();
  // A Design being made, or refused, is never shown in place of the New Design form that sent it,
  // though the directory lists the place the hub reserved for it a moment.
  const [attempted, setAttempted] = useState<string>();
  const directory = session?.tasks;
  const designs = useMemo(
    () => listedDesigns({ ...(local ? { localHostId: local.host.facts.hostId, local: local.workspace.designs } : {}), ...(directory ? { directory } : {}) }),
    [directory, local]
  );
  const entry = runnerDesignId ? directory?.find((task) => task.taskId === runnerDesignId && task.kind === 'DESIGN') : undefined;
  // Where the page has no This computer, a runner's Design is shown where there is one (DESIGN.md §6.2).
  const first = !entry && !thisComputer && !frames?.designId
    ? directory?.find((task) => task.kind === 'DESIGN' && task.taskId !== attempted) : undefined;
  // The browser frames only the Design its page was loaded for, whose preview origin the hub's
  // policy for the page names: for any other, it loads the page for it and asks no entry.
  const shownRunner = entry ?? (frames ? undefined : first);
  const loadsFor = frames && first ? first.taskId : undefined;
  useEffect(() => {
    if (loadsFor) frames?.load(loadsFor);
  }, [frames, loadsFor]);

  /** A runner's Design, listed or just made: the browser frames only the one its page was loaded for (the hub's policy names its origin). */
  const openRunnerDesign = (designId: string) => {
    if (frames && frames.designId !== designId) frames.load(designId);
    else setRunnerDesignId(designId);
  };
  const select = (designId: string) => {
    const listed = designs.find((design) => design.id === designId);
    if (!listed) return;
    if (local && listed.hostId === local.host.facts.hostId) {
      setRunnerDesignId(undefined);
      local.workspace.onSelectDesign(designId);
      return;
    }
    openRunnerDesign(designId);
  };

  const shownRunnerId = shownRunner?.taskId;
  // The browser's frame for the runner's Design shown here: entered through the hub for each revision.
  const client = session?.client;
  const frame = useMemo<DesignFrameSource | undefined>(() => (frames && client && shownRunnerId && frames.designId === shownRunnerId ? {
    enter: (revision) => client.openPreview(shownRunnerId, { revision }),
    onLink: (frameLink) => setLink({ designId: shownRunnerId, ...frameLink })
  } : undefined), [client, frames, shownRunnerId]);

  const history = local ? {
    historyCollapsed: local.workspace.historyCollapsed ?? false,
    onHistoryCollapsedChange: local.workspace.onHistoryCollapsedChange
  } : {
    historyCollapsed,
    onHistoryCollapsedChange: (collapsed: boolean) => {
      setHistoryCollapsed(collapsed);
      persistFocusedWorkspaceHistoryCollapsed('designs', collapsed);
    }
  };
  const runners = session?.runners ?? [];
  // The teams the person may create a Design in, whose repositories New Design lists.
  const creating = new Map((session?.member?.memberships ?? []).filter((membership) => membership.canDrive && membership.repositoryRead)
    .map((membership) => [membership.organizationId, teamLabel(membership)]));
  // A runner's New Design: the teams' runners where the person may create, which New Design offers as places.
  const runnerDesigns: RunnerDesignPlaces | undefined = session && runners.some((runner) => creating.has(runner.organizationId)) ? {
    client: session.client, teams: creating, runners,
    onCreate: async (created) => {
      setAttempted(created.designId);
      await session.host(created.hostId).remote.createDesign({
        designId: created.designId, repositoryId: created.repositoryId, repositoryName: created.repositoryName, brief: created.brief
      });
      await session.reload();
      setAttempted(undefined);
      openRunnerDesign(created.designId);
    }
  } : undefined;
  const occluded = covered || Boolean(link);
  const shared = {
    ...history,
    designs,
    canvasOccluded: occluded,
    onSelectDesign: select,
    ...(runnerDesigns ? { runnerDesigns } : {})
  };

  // A revoked runner's Design is not read: only the hub's step out stands.
  const stranded = session && shownRunner && runnerPresence(shownRunner.host) === 'REVOKED' ? shownRunner : undefined;
  const [deleting, setDeleting] = useState(false);
  const notify = useNotify();
  const exit = stranded ? strandedExit(stranded, session?.member?.memberships.find((membership) => membership.organizationId === stranded.organizationId)) : undefined;
  const hubStep = (work: () => Promise<unknown>) => {
    if (!session) return;
    work().then(() => session.reload(), (caught: unknown) => notify(failureMessage(caught, 'Could not change the Design.'), 'error'));
  };
  const workspace = stranded && session ? (
    <DesignsWorkspace {...UNSELECTED} {...shared} selectedDesignId={stranded.taskId} models={[]} runtimes={[]} desktopCanvasAvailable={false}
      stranded={exit === 'ARCHIVE' ? { action: { label: 'Archive', onClick: () => hubStep(() => session.client.archiveTask(stranded.taskId)) } }
        : exit === 'DELETE' ? { action: { label: 'Delete…', onClick: () => setDeleting(true) } } : {}} />
  ) : session && shownRunner ? (
    <RunnerDesign
      key={shownRunner.taskId}
      host={session.host(shownRunner.host.hostId)}
      designId={shownRunner.taskId}
      rights={runnerDesignRights(shownRunner, session.member)}
      onTakeWheel={async () => {
        const events = session.events();
        if (!events) throw new Error('The hub is not connected.');
        await events.takeWheel(shownRunner.taskId, shownRunner.leaseVersion);
        await session.reload();
      }}
      online={shownRunner.host.state === 'ONLINE'}
      frame={frame}
      shared={shared}
      onDuplicated={(designId) => {
        void session.reload().then(() => openRunnerDesign(designId));
      }}
    />
  ) : local ? (
    <HostContext.Provider value={local.host}>
      <DesignsWorkspace {...local.workspace} {...shared} canvasOccluded={occluded || Boolean(local.workspace.canvasOccluded)} />
    </HostContext.Provider>
  ) : (
    <DesignsWorkspace {...UNSELECTED} {...shared} models={[]} runtimes={[]} desktopCanvasAvailable={false} loading={thisComputer} />
  );
  return (
    <>
      {workspace}
      <Presence>{deleting && stranded && exit === 'DELETE' ? (
        <ConfirmDialog title="Delete Design?" body="It is deleted from your team now." confirmLabel="Delete Design"
          onCancel={() => setDeleting(false)}
          onConfirm={() => { setDeleting(false); hubStep(() => session!.client.requestDeletion(stranded.taskId)); }} />
      ) : null}</Presence>
      <Presence>{link ? (
        <DesignExternalLinkModal
          key={link.url}
          destinationHost={link.host}
          onCancel={() => setLink(undefined)}
          onConfirm={async () => {
            setLink(undefined);
            openLink(link.url);
            return true;
          }}
          fallbackReturnFocusRef={fallbackFocusRef}
        />
      ) : null}</Presence>
    </>
  );
}

type SharedWorkspace = Pick<DesignsWorkspaceProps, 'designs' | 'historyCollapsed' | 'onHistoryCollapsedChange' | 'canvasOccluded' | 'onSelectDesign' | 'runnerDesigns'>;

/** One runner's Design, read through its runner's client, in the Designs workspace. */
function RunnerDesign({ host, designId, rights, onTakeWheel, online, frame, shared, onDuplicated }: {
  host: HubHostClient;
  designId: string;
  rights: RunnerDesignRights;
  /** Takes the wheel of the Design, for a member who may drive and does not. */
  onTakeWheel(): Promise<void>;
  online: boolean;
  frame?: DesignFrameSource;
  shared: SharedWorkspace;
  onDuplicated(designId: string): void;
}) {
  const notify = useNotify();
  const parts = useRunnerDesign({ host, designId, rights, notify, onDuplicated });
  const [taking, setTaking] = useState(false);
  const takeWheel = () => {
    setTaking(true);
    onTakeWheel().catch((caught: unknown) => notify(failureMessage(caught, 'Could not take the wheel.'), 'error'))
      .finally(() => setTaking(false));
  };
  return (
    <HostContext.Provider value={host}>
      <DesignsWorkspace
        {...parts}
        {...shared}
        selectedDesignId={designId}
        models={[]}
        runtimes={[]}
        agentCheckedByHost
        previewSetup={false}
        {...(rights.mayTakeWheel ? {
          headerExtra: (
            <button type="button" className="outline-button button--sm" disabled={taking || !online} onClick={takeWheel}>
              <ShipWheel size={16} aria-hidden="true" />Take the wheel
            </button>
          )
        } : {})}
        desktopCanvasAvailable={false}
        {...(frame ? { frame } : {})}
        onRefreshCanvas={() => Promise.resolve()}
      />
    </HostContext.Provider>
  );
}

const unselected = () => Promise.reject(new Error('Select a Design first.'));

/** The workspace's steps while no Design is open: none is reachable without one. */
const UNSELECTED: RunnerDesignParts & Pick<DesignsWorkspaceProps, 'onRefreshCanvas'> = {
  draft: null,
  onLoadEarlier: unselected,
  onReadDesignDraftAttachment: unselected,
  onSubmitRefinement: unselected,
  onStageAttachmentBatch: unselected,
  onDiscardAttachmentDraft: unselected,
  onAddReferences: unselected,
  onRemoveReference: unselected,
  onImportReferenceAsset: unselected,
  onStopTurn: unselected,
  onSaveDraft: unselected,
  onDeleteDraft: unselected,
  onRespondToInteraction: unselected,
  onRestartCanvas: unselected,
  onSelectRevision: unselected,
  onRestoreRevision: unselected,
  onDuplicateDesign: unselected,
  onArchiveDesign: unselected,
  onRefreshCanvas: unselected
};
