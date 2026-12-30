import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type {
  CoverDesignCanvasRequest,
  HideDesignCanvasRequest,
  RefreshDesignCanvasRequest,
  ShowDesignCanvasRequest
} from '../../shared/designCanvas';
import {
  designCanvasPresentation,
  designProjectStatus,
  finiteDesignCanvasBounds,
  formatDesignUpdatedAt,
  type DesignProjectDetail
} from '../model/designs';
import { DesignFrame, type DesignFrameSource } from './DesignFrame';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import { Empty } from '../parts/Empty';
import { Frame, FrameView } from '../parts/Frame';
import { Pane, type SheetName } from '../parts/Pane';
import { State } from '../parts/State';
import { ActionError, Notice } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import { Segmented } from '../parts/Segmented';

/** What the canvas asks to show; whoever serves the Design's host adds which host it is. */
export type DesignCanvasShowRequest = ShowDesignCanvasRequest;
export type DesignCanvasHideRequest = HideDesignCanvasRequest;
export type DesignCanvasCoverRequest = CoverDesignCanvasRequest;
export type DesignCanvasRefreshRequest = RefreshDesignCanvasRequest;

type CanvasDevice = 'desktop' | 'tablet' | 'phone';
type CanvasOperation = 'refresh' | 'restart' | 'retry' | 'select' | 'restore' | 'open';

const DEVICE_OPTIONS = [
  { value: 'desktop', label: 'Desktop', icon: 'desktop', tip: 'Desktop, 1280 wide' },
  { value: 'tablet', label: 'Tablet', icon: 'tablet', tip: 'Tablet, 768 wide' },
  { value: 'phone', label: 'Phone', icon: 'phone', tip: 'Phone, 390 wide' }
] as const;

/**
 * The canvas's view controls: its device, reload and open in the browser.
 * Without its step a control waits (a Design that is not read yet holds all of them).
 */
export function DesignCanvasViewTools({ device, onDevice, onReload, onOpen }: {
  device: CanvasDevice;
  onDevice?(device: CanvasDevice): void;
  onReload?(): void;
  onOpen?(): void;
}) {
  return <>
    <Segmented label="Canvas device" value={device} disabled={!onDevice} onChange={(next) => onDevice?.(next)} options={DEVICE_OPTIONS} />
    <IconButton icon="again" label="Reload preview" disabled={!onReload} onPress={onReload} />
    <IconButton icon="outside" label="Open preview in browser" disabled={!onOpen} onPress={onOpen} />
  </>;
}

export interface DesignCanvasProps {
  project: DesignProjectDetail;
  desktopAvailable: boolean;
  occluded?: boolean;
  setup?: ReactNode;
  setupRequired?: boolean;
  /** The conversation beside the canvas already states why an update failed. */
  conversationVisible?: boolean;
  /** The name of the Design, while the canvas covers the page that says it. */
  name?: SheetName;
  /** What changes its sheet, at the end of its head. */
  sheetSteps?: ReactNode;
  onShowCanvas?(request: DesignCanvasShowRequest): void | Promise<void>;
  onHideCanvas?(request: DesignCanvasHideRequest): void;
  onPictureCanvas?(designId: string): Promise<string | undefined>;
  onCoverCanvas?(request: DesignCanvasCoverRequest): void;
  onRefresh(request: DesignCanvasRefreshRequest): Promise<void>;
  onRestart(designId: string): Promise<void>;
  onRetryUpdate?(): Promise<void>;
  onSelectRevision(revisionId: string): Promise<void>;
  onRestore(revisionId: string): Promise<void>;
  onOpen?(taskId: string, generationId: string, routeId: string): Promise<void>;
  /** A runner's Design in the browser: its preview in a sandboxed frame, in place of the desktop canvas. */
  frame?: DesignFrameSource;
}

let canvasRequestSequence = 0;

function nextCanvasRequestId(): number {
  canvasRequestSequence += 1;
  return canvasRequestSequence;
}

export function DesignCanvas({
  project,
  desktopAvailable,
  occluded = false,
  setup,
  setupRequired = false,
  conversationVisible = false,
  name,
  sheetSteps,
  onShowCanvas,
  onHideCanvas,
  onPictureCanvas,
  onCoverCanvas,
  onRefresh,
  onRestart,
  onRetryUpdate,
  onSelectRevision,
  onRestore,
  onOpen,
  frame: framed
}: DesignCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  // One canvas step at a time, named by the control that ran it; why the last failed stands under the canvas.
  const canvas = useAction<CanvasOperation>();
  const operation = canvas.running;
  const [device, setDevice] = useState<CanvasDevice>('desktop');
  const [failedGenerationId, setFailedGenerationId] = useState<string>();
  const [setupOpen, setSetupOpen] = useState<boolean>();
  const setupVisible = Boolean(setup && (setupRequired || setupOpen));
  const presentation = designCanvasPresentation({
    project, desktopAvailable: desktopAvailable || Boolean(framed), occluded: setupVisible
  });
  const generationId = presentation.kind === 'NATIVE' ? presentation.target.generationId : undefined;
  const routeId = presentation.kind === 'NATIVE' ? presentation.target.routeId : undefined;
  // The revision the host's route serves: when it switches, the canvas loads the new one afresh.
  const revision = presentation.kind === 'NATIVE' ? presentation.target.revision : undefined;
  const frameFailed = useCallback(() => setFailedGenerationId(generationId), [generationId]);
  // Reloading a framed Design enters it afresh: a new frame and a new entry.
  const [frameEntry, setFrameEntry] = useState(0);
  const previewInProgress = presentation.kind === 'NATIVE' && presentation.progress;
  const latestRevision = project.revisions.at(-1);
  const presentedRevisionId =
    presentation.kind === 'NATIVE' ? presentation.target.revisionId : undefined;
  const selectedRevision =
    project.revisions.find((revision) => revision.id === presentedRevisionId) ?? latestRevision;
  const viewingEarlierRevision = Boolean(
    latestRevision && selectedRevision && selectedRevision.id !== latestRevision.id
  );
  const activeOrdinal = latestRevision?.ordinal ?? 1;
  const sourceFile =
    project.projectFiles.find((file) => file.path.endsWith('/index.html') || file.path === 'index.html') ??
    project.projectFiles[0];
  /** Where a version comes from and when, for the one who points at it. */
  const versionFacts = (revision: DesignProjectDetail['revisions'][number]) => [
    formatDesignUpdatedAt(revision.createdAt),
    revision.target ? `${revision.target.routeId}${revision.target.entryPath}` : revision.id === latestRevision?.id ? sourceFile?.path : undefined
  ].filter(Boolean).join(', ');
  const canvasStatus = viewingEarlierRevision ? undefined : canvasStatusView(project, activeOrdinal);

  useLayoutEffect(() => {
    if (!generationId || !routeId || !revision || !onShowCanvas || framed) {
      onHideCanvas?.({ designId: project.design.id, requestId: nextCanvasRequestId() });
      return;
    }

    const host = hostRef.current;
    if (!host) {
      onHideCanvas?.({ designId: project.design.id, requestId: nextCanvasRequestId() });
      return;
    }

    let frame: number | undefined;
    let scheduled = false;
    let disposed = false;
    const report = () => {
      const bounds = finiteDesignCanvasBounds(host.getBoundingClientRect());
      if (!bounds) {
        onHideCanvas?.({ designId: project.design.id, requestId: nextCanvasRequestId() });
        return;
      }
      const requestId = nextCanvasRequestId();
      void Promise.resolve(onShowCanvas({
        designId: project.design.id,
        taskId: project.task.id,
        generationId,
        routeId,
        revision,
        requestId,
        bounds
      })).then(() => {
        if (!disposed) setFailedGenerationId(undefined);
      }, () => {
        if (!disposed) setFailedGenerationId(generationId);
      });
    };
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      frame = window.requestAnimationFrame(() => {
        scheduled = false;
        report();
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(host);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    schedule();

    return () => {
      disposed = true;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      onHideCanvas?.({ designId: project.design.id, requestId: nextCanvasRequestId() });
    };
  }, [
    generationId,
    onHideCanvas,
    onShowCanvas,
    project.design.id,
    project.task.id,
    revision,
    routeId,
    framed
  ]);

  // The desktop canvas is a view above the page. While a menu or a dialog of the page is open, its last
  // picture stands in its place, so nothing changes behind them. A framed Design is under them anyway.
  const designId = project.design.id;
  const covered = occluded && !framed && generationId !== undefined;
  const [still, setStill] = useState<{ generationId: string; address: string }>();
  const stillImage = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!covered || !onCoverCanvas) return undefined;
    let current = true;
    void Promise.resolve(onPictureCanvas?.(designId)).catch(() => undefined).then(async (address) => {
      if (!current) return;
      if (address) {
        setStill({ generationId, address });
        // The view leaves once the picture is on the screen.
        await new Promise((resolve) => { window.requestAnimationFrame(resolve); });
        await stillImage.current?.decode().catch(() => undefined);
      }
      if (current) onCoverCanvas({ designId, covered: true });
    });
    return () => {
      current = false;
      onCoverCanvas({ designId, covered: false });
    };
  }, [covered, designId, generationId, onCoverCanvas, onPictureCanvas]);

  const reload = async () => {
    if (framed) {
      setFailedGenerationId(undefined);
      setFrameEntry((entry) => entry + 1);
      return;
    }
    try {
      await onRefresh({
        designId: project.design.id,
        generationId: generationId!,
        requestId: nextCanvasRequestId()
      });
      setFailedGenerationId(undefined);
    } catch (caught) {
      setFailedGenerationId(generationId);
      throw caught;
    }
  };

  const failed = presentation.kind === 'NATIVE' && failedGenerationId === generationId;
  const page = presentation.kind !== 'NATIVE' ? null
    : !framed ? (
      <FrameView ref={hostRef} label={`${project.design.title}${viewingEarlierRevision ? ` version ${selectedRevision?.ordinal}` : ''} preview`}
        still={still?.generationId === generationId ? { ref: stillImage, address: still!.address } : undefined} />
    ) : failed ? null : <DesignFrame key={`${revision}:${frameEntry}`} revision={revision!} title={`${project.design.title} preview`} source={framed} held={occluded} onFailed={frameFailed} />;
  const step = presentation.kind !== 'PLACEHOLDER' ? null
    : presentation.restart ? <Button state={canvas.state('restart')} busy="Restarting…" disabled={operation !== undefined} onPress={() => void canvas.run(() => onRestart(project.design.id), 'restart')}>Restart preview</Button>
      : onRetryUpdate ? <Button state={canvas.state('retry')} busy="Retrying…" disabled={operation !== undefined} onPress={() => void canvas.run(onRetryUpdate, 'retry')}>Retry update</Button> : null;
  // The conversation beside the canvas already says why an update failed.
  const said = presentation.kind === 'NATIVE' || presentation.kind === 'HIDDEN' ? undefined
    : [presentation.title, ...(presentation.kind === 'PLACEHOLDER' && presentation.failed && conversationVisible ? [] : [presentation.detail])].join('. ').replace(/\.\.(?= |$)/gu, '.');
  const note = failed ? <Notice action={<Button state={canvas.state('refresh')} busy="Reloading…" disabled={operation !== undefined} onPress={() => void canvas.run(reload, 'refresh')}>Retry preview</Button>}>Preview could not load</Notice>
    : said ? <Empty live action={step}>{said}</Empty> : null;
  // The version that is made now stands beside the others, chosen, until it is one of them.
  const coming = previewInProgress ? (latestRevision ? latestRevision.ordinal + 1 : 1) : undefined;
  const versions = [
    ...project.revisions.map((revision) => ({ value: revision.id, label: `v${revision.ordinal}`, tip: versionFacts(revision) })),
    ...(coming || (project.revisions.length === 0 && presentation.kind === 'NATIVE') ? [{ value: COMING, label: `v${coming ?? 1}`, tip: coming ? 'Still being checked' : undefined }] : [])
  ];

  return (
    <Pane label="Design canvas" fills={!setupVisible} name={name} title={setupVisible ? 'Preview setup' : undefined}
      {...(setupVisible ? {} : { views: <>
        {versions.length ? <Segmented label="Design versions" value={coming || project.revisions.length === 0 ? COMING : selectedRevision?.id} disabled={previewInProgress || operation !== undefined}
          onChange={(id) => void canvas.run(() => onSelectRevision(id), 'select')} options={versions} /> : null}
        {canvasStatus ? <State live sign tone={canvasStatus.tone}>{canvasStatus.label}</State> : null}
      </> })}
      steps={<>
        {!setupVisible && viewingEarlierRevision && selectedRevision && project.actions.canRestore ? (
          <Button look="main" label={`Restore version ${selectedRevision.ordinal} as a new version`} state={canvas.state('restore')} busy="Restoring…" disabled={operation !== undefined}
            onPress={() => void canvas.run(() => onRestore(selectedRevision.id), 'restore')}>Restore as new</Button>
        ) : null}
        {setup ? <Button opens={setupVisible} onPress={() => setSetupOpen(!setupVisible)}>{setupVisible ? 'Back to preview' : 'Preview setup'}</Button> : null}
        {setupVisible ? null : (
          <DesignCanvasViewTools device={device} onDevice={setDevice}
            {...(generationId && operation === undefined ? { onReload: () => void canvas.run(reload, 'refresh') } : {})}
            {...(generationId && routeId && !previewInProgress && onOpen && operation === undefined
              ? { onOpen: () => void canvas.run(() => onOpen(project.task.id, generationId, routeId), 'open') } : {})} />
        )}
        {sheetSteps}
      </>}>
      {setupVisible ? setup : <Frame label="Preview" device={device} note={note}>{page}</Frame>}
      <ActionError error={canvas.error} place="edge" />
    </Pane>
  );
}

/** The version that has no record yet. */
const COMING = 'coming';

/** What the canvas waits for. A version that is ready says so by being there. */
function canvasStatusView(project: DesignProjectDetail, ordinal: number): { label: string; tone: 'info' | 'waiting' } | undefined {
  if (project.canvas.state === 'PREVIEWING') return { label: 'Checking', tone: 'info' };
  switch (designProjectStatus(project)) {
    case 'STARTING':
    case 'RUNNING': return { label: project.revisions.length ? `Building v${ordinal + 1}` : 'Building', tone: 'info' };
    case 'UPDATING': return { label: 'Rebuilding', tone: 'info' };
    case 'NEEDS_INPUT': return { label: 'Waiting for input', tone: 'waiting' };
    // The Design's own row and chat say the rest.
    default: return undefined;
  }
}
