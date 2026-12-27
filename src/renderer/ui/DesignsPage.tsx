import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { DesignListItem } from '../../shared/design';
import type { HostClient } from '../api/hostClient';
import type { DesignFrames } from '../api/platform/platform';
import { designRow, keepRows, type ChatRow, type ListStep } from '../model/chat/chatList';
import { sortedDesignProjects } from '../model/designs';
import { listedDesigns, runnerDesignRights, type RunnerDesignRights } from '../model/runnerDesigns';
import { runnerPresence, strandedExit } from '../model/team';
import { teamLabel } from '../model/teamAdmin';
import { Button } from '../parts/Button';
import { ConfirmDialog } from '../parts/Dialog';
import { useListFrame } from './chat/listFrame';
import type { ListWords } from './chat/useListSteps';
import { DesignExternalLinkModal } from './AppOverlays';
import type { DesignFrameSource } from './DesignFrame';
import { WritingDeskProvider, type WritingDesk } from './chat/writing';
import { DesignsWorkspace, type DesignsWorkspaceProps } from './DesignsWorkspace';
import { HostContext } from './hostContext';
import type { RunnerDesignPlaces } from './designs/NewDesign';
import type { HubSession } from './team/useHubSession';
import { useNotify } from './NotifyContext';
import { useRunnerDesign, type RunnerDesignParts } from './designs/useRunnerDesign';
import type { HubHostClient } from '../api/hubHost';
import { Presence } from '../parts/presence';
import { failureMessage } from '../model/failureMessage';

/** This computer's Designs as its workspace serves them: the workspace's props, and its host. */
export interface LocalDesigns {
  workspace: Omit<DesignsWorkspaceProps, keyof Framed>;
  host: HostClient;
  list: {
    designs: readonly DesignListItem[];
    /** The list was read once. */
    read: boolean;
    error?: string;
    repositoryName(id: string): string | undefined;
    open(designId: string): void;
    find(): void;
    refresh(): Promise<unknown>;
  };
}

/** What the page around the workspace knows: the list beside it, and whether New Design stands. */
type Framed = Pick<DesignsWorkspaceProps, 'bar' | 'creating' | 'onCreating' | 'hasDesigns'>;

const WORDS: ListWords = {
  One: 'Design', one: 'Design', many: 'Designs',
  deleting: (rows) => `${rows.length === 1 ? 'Its' : 'Their'} messages, versions and references are deleted. What a repository holds of ${rows.length === 1 ? 'it' : 'them'} stays. This cannot be undone.`
};

/** Directory entries carry no time of their own, and their runner takes only these steps from the list. */
const DRIVER_STEPS: readonly ListStep[] = ['rename', 'archive', 'restore'];

/** A link a runner's Design asked to open from its frame. */
type LinkRequest = { designId: string; host: string; url: string };

/**
 * Designs: one list of This computer's Designs and runners' (the hub's directory's), each
 * opened where it lives. This computer's are its workspace's; a runner's is read and
 * acted on through that runner's client at the hub, by the person's rights, its preview in a
 * sandboxed frame on its preview origin.
 */
export function DesignsPage({ thisComputer, local, session, frames, openLink, creating, onCreating: setCreating, covered, slot, fallbackFocusRef }: {
  /** The page has This computer, whose Designs (`local`) come once its workspace is ready. */
  thisComputer: boolean;
  local?: LocalDesigns;
  session?: HubSession;
  frames?: DesignFrames;
  openLink(url: string): void;
  /** The field of a new Design shows, which the app's own steps open too. */
  creating: boolean;
  onCreating(creating: boolean): void;
  covered: boolean;
  slot?: HTMLElement | null | undefined;
  fallbackFocusRef: RefObject<HTMLElement | null>;
}) {
  const [runnerDesignId, setRunnerDesignId] = useState<string | undefined>(() => frames?.designId);
  const [link, setLink] = useState<LinkRequest>();
  // A Design being made, or refused, is never shown in place of the New Design form that sent it,
  // though the directory lists the place the hub reserved for it a moment.
  const [attempted, setAttempted] = useState<string>();
  const directory = session?.tasks;
  const designs = useMemo(
    () => listedDesigns({ ...(local ? { localHostId: local.host.facts.hostId, local: local.list.designs } : {}), ...(directory ? { directory } : {}) }),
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
    setCreating(false);
    const listed = designs.find((design) => design.id === designId);
    if (!listed) return;
    if (local && listed.hostId === local.host.facts.hostId) {
      setRunnerDesignId(undefined);
      local.list.open(designId);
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

  const runners = session?.runners ?? [];
  // The teams the person may create a Design in, whose repositories New Design lists.
  const teams = new Map((session?.member?.memberships ?? []).filter((membership) => membership.canDrive && membership.repositoryRead)
    .map((membership) => [membership.organizationId, teamLabel(membership)]));
  // A runner's New Design: the teams' runners where the person may create, which New Design offers as places.
  const runnerDesigns: RunnerDesignPlaces | undefined = session && runners.some((runner) => teams.has(runner.organizationId)) ? {
    client: session.client, teams, runners,
    onCreate: async (created, shows) => {
      setAttempted(created.designId);
      await session.host(created.hostId).remote.createDesign({
        designId: created.designId, repositoryId: created.repositoryId, repositoryName: created.repositoryName, brief: created.brief
      });
      await session.reload();
      setAttempted(undefined);
      if (shows()) openRunnerDesign(created.designId);
    }
  } : undefined;
  const occluded = covered || Boolean(link);
  const offersNew = Boolean(runnerDesigns || local?.workspace.onCreateDesign);
  const shownId = shownRunnerId ?? local?.workspace.project?.design.id ?? local?.workspace.selectedDesignId;
  const member = session?.member;
  const kept = useRef<ChatRow[]>([]);
  const rows = useMemo(() => (local && !local.list.read ? undefined : kept.current = keepRows(kept.current, sortedDesignProjects(designs).map((design): ChatRow => {
    if (design.runnerName === undefined) return designRow(design, design.repositoryId && local?.list.repositoryName(design.repositoryId));
    const row = designRow(design, undefined);
    const on = directory?.find((task) => task.taskId === design.id);
    return {
      ...row, steps: on && !design.stranded && runnerDesignRights(on, member).drives ? DRIVER_STEPS : [],
      ...(design.stranded ? { note: { text: design.stranded.label, tone: 'blocked' as const } } : row.state === 'QUIET' && !row.archived ? { note: { text: design.runnerName } } : {})
    };
  }))), [designs, directory, local, member]);
  /** Where a step on a Design goes: to This computer's host, or through the hub to its runner's. */
  const on = <T,>(designId: string, here: (ops: HostClient['ops']) => Promise<T>, there: (remote: HubHostClient['remote']) => Promise<T>): Promise<T> => {
    const listed = designs.find((design) => design.id === designId);
    if (local && (!listed || listed.hostId === local.host.facts.hostId)) return here(local.host.ops);
    if (!session || !listed) return Promise.reject(new Error('The Design is not in the list any more.'));
    return there(session.host(listed.hostId).remote);
  };
  const notHere = () => Promise.reject(new Error('Its computer does not take this step from here.'));
  const list = useListFrame({
    place: 'designs', rows, ...(local?.list.error ? { error: local.list.error } : {}), words: WORDS, open: creating ? undefined : shownId, slot,
    host: {
      open: (designId) => { if (designId) select(designId); else setCreating(true); },
      ...(offersNew ? { begin: () => setCreating(true) } : {}),
      ...(local ? { find: local.list.find } : {}),
      rename: (designId, title) => on<unknown>(designId, (ops) => ops.renameDesign({ designId, title }), (remote) => remote.renameDesign({ designId, title })),
      pin: (taskIds, pinned, before) => local?.host.ops.arrangeChats({ taskIds: [...taskIds], pinned, ...(before ? { before } : {}) }) ?? notHere(),
      mark: (taskId, read) => local?.host.ops.updateChat({ taskId, read }) ?? notHere(),
      archive: (designId) => on<unknown>(designId, (ops) => ops.archiveDesign({ designId }), (remote) => remote.archiveDesign({ designId })),
      restore: (designId) => on<unknown>(designId, (ops) => ops.reopenDesign({ designId }), (remote) => remote.reopenDesign({ designId })),
      // A Design of its own keeps nothing.
      remove: (designId, worktree) => on<unknown>(designId, (ops) => ops.deleteTask({ taskId: designId, removeWorktree: worktree || !designs.find((design) => design.id === designId)?.repositoryId }), notHere),
      search: async (query) => {
        const words = query.toLocaleLowerCase();
        const named = designs.filter((design) => design.title.toLocaleLowerCase().includes(words)).map((design) => design.id);
        return [...named, ...(local ? (await local.host.ops.listDesigns({ query })).map((design) => design.id) : [])];
      },
      refresh: () => Promise.all([local?.list.refresh(), session?.reload()])
    }
  });
  const shared: SharedWorkspace = {
    bar: list.bar,
    creating,
    onCreating: setCreating,
    hasDesigns: designs.length > 0,
    canvasOccluded: occluded || list.covers,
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
      desk={session.drafts.desk}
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
      <DesignsWorkspace {...local.workspace} {...shared} canvasOccluded={shared.canvasOccluded || Boolean(local.workspace.canvasOccluded)} />
    </HostContext.Provider>
  ) : (
    <DesignsWorkspace {...UNSELECTED} {...shared} models={[]} runtimes={[]} desktopCanvasAvailable={false} loading={thisComputer} />
  );
  return (
    <>
      {list.list}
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

type SharedWorkspace = Framed & Pick<DesignsWorkspaceProps, 'canvasOccluded' | 'runnerDesigns'>;

/** One runner's Design, read through its runner's client, in the Designs workspace. */
function RunnerDesign({ host, designId, desk, rights, onTakeWheel, online, frame, shared, onDuplicated }: {
  host: HubHostClient;
  designId: string;
  rights: RunnerDesignRights;
  /** What is written for a runner's Design goes with the person's session. */
  desk: WritingDesk;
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
    <HostContext.Provider value={host}><WritingDeskProvider value={desk}>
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
            <Button disabled={taking || !online} onPress={takeWheel}>Take the wheel</Button>
          )
        } : {})}
        desktopCanvasAvailable={false}
        {...(frame ? { frame } : {})}
        onRefreshCanvas={() => Promise.resolve()}
      />
    </WritingDeskProvider></HostContext.Provider>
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
  onRefreshCanvas: unselected
};
