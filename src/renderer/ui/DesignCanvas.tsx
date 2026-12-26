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
import { Icon } from './Icon';
import { DesignFrame, type DesignFrameSource } from './DesignFrame';
import { StatusGlyph } from './StatusBadge';
import { Tooltip } from './Tooltip';
import { ActionButton, ActionError, useAction } from './useAction';

/** What the canvas asks to show; whoever serves the Design's host adds which host it is. */
export type DesignCanvasShowRequest = ShowDesignCanvasRequest;
export type DesignCanvasHideRequest = HideDesignCanvasRequest;
export type DesignCanvasCoverRequest = CoverDesignCanvasRequest;
export type DesignCanvasRefreshRequest = RefreshDesignCanvasRequest;

type CanvasDevice = 'desktop' | 'tablet' | 'phone';
type CanvasOperation = 'refresh' | 'restart' | 'retry' | 'select' | 'restore' | 'open';

const DEVICE_OPTIONS: ReadonlyArray<{
  id: CanvasDevice;
  label: string;
  size: string;
}> = [
  { id: 'desktop', label: 'Desktop', size: '1280 × auto' },
  { id: 'tablet', label: 'Tablet', size: '768 × auto' },
  { id: 'phone', label: 'Phone', size: '390 × auto' }
];

/**
 * The canvas's view controls: its device and that device's size, reload and open in the browser.
 * Without `onReload` or `onOpen` that control waits (a Design not read yet holds both).
 */
export function DesignCanvasViewTools({ device, onDevice, onReload, onOpen }: {
  device: CanvasDevice;
  onDevice(device: CanvasDevice): void;
  onReload?(): void;
  onOpen?(): void;
}) {
  return <>
    <div className="segmented tm-design-canvas__devices" role="group" aria-label="Canvas device">
      {DEVICE_OPTIONS.map((option) => (
        <Tooltip key={option.id} label={option.label}><button
          type="button"
          className="segmented__btn"
          aria-label={option.label}
          aria-pressed={device === option.id}
          onClick={() => onDevice(option.id)}
        >
          {option.id === 'desktop' ? <Icon name="desktop" /> : option.id === 'tablet' ? <Icon name="tablet" /> : <Icon name="phone" />}
        </button></Tooltip>
      ))}
    </div>
    <span className="tm-design-canvas__device-size">{DEVICE_OPTIONS.find((option) => option.id === device)!.size}</span>
    <Tooltip label="Reload preview"><button type="button" className="tm-iconbtn tm-design-canvas__tool" aria-label="Reload preview"
      disabled={!onReload} onClick={onReload}>
      <Icon name="again" />
    </button></Tooltip>
    <Tooltip label="Open preview in browser"><button type="button" className="tm-iconbtn tm-design-canvas__tool" aria-label="Open preview in browser"
      disabled={!onOpen} onClick={onOpen}>
      <Icon name="outside" />
    </button></Tooltip>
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

  const previewContent = presentation.kind === 'NATIVE' && framed ? (
    <div className="tm-design-canvas__native-host" inert={occluded ? true : undefined}>
      {failedGenerationId === generationId ? (
        <div className="tm-design-canvas__placeholder" role="alert">
          <strong>Preview could not load</strong>
          <ActionButton action={canvas} step="refresh" className="primary-button" label="Retry preview" busyLabel="Reloading…" disabled={operation !== undefined} onRun={reload} />
        </div>
      ) : (
        <DesignFrame
          key={`${revision}:${frameEntry}`}
          revision={revision!}
          title={`${project.design.title} preview`}
          source={framed}
          onFailed={frameFailed}
        />
      )}
    </div>
  ) : presentation.kind === 'NATIVE' ? (
    <div
      ref={hostRef}
      className="tm-design-canvas__native-host"
      aria-label={`${project.design.title}${
        viewingEarlierRevision ? ` version ${selectedRevision?.ordinal}` : ''
      } preview`}
    >
      <span className="tm-visually-hidden">
        The preview is shown in the canvas.
      </span>
      {still && still.generationId === generationId ? <img ref={stillImage} className="tm-design-canvas__still" src={still.address} alt="" /> : null}
      {failedGenerationId === generationId ? (
        <div className="tm-design-canvas__placeholder" role="alert">
          <strong>Preview could not load</strong>
          <span>Reload the preview to try again.</span>
          <ActionButton action={canvas} step="refresh" className="primary-button" label="Retry preview" busyLabel="Reloading…" disabled={operation !== undefined} onRun={reload} />
        </div>
      ) : null}
    </div>
  ) : presentation.kind === 'HIDDEN' ? null : (
    <div className="tm-design-canvas__placeholder" aria-live="polite">
      <strong>{presentation.title}</strong>
      {presentation.kind === 'PLACEHOLDER' && presentation.failed && conversationVisible ? null : presentation.detail ? <span>{presentation.detail}</span> : null}
      {presentation.kind === 'PLACEHOLDER' && presentation.restart ? (
        <ActionButton action={canvas} step="restart" className="primary-button" label="Restart preview" busyLabel="Restarting…"
          disabled={operation !== undefined} onRun={() => onRestart(project.design.id)} />
      ) : presentation.kind === 'PLACEHOLDER' && onRetryUpdate ? (
        <ActionButton action={canvas} step="retry" className="primary-button" label="Retry update" busyLabel="Retrying…"
          disabled={operation !== undefined} onRun={onRetryUpdate} />
      ) : null}
    </div>
  );

  return (
    <section className="tm-design-canvas" aria-label="Design canvas">
      <header className="tm-design-canvas__toolbar">
        {setupVisible ? <strong className="tm-design-canvas__setup-title">Preview setup</strong> : <nav className="tm-design-canvas__versions" aria-label="Design versions">
          {project.revisions.length === 0 ? (
            presentation.kind === 'NATIVE' ? <span aria-current="true">v1</span> : null
          ) : project.revisions.map((revision) => {
            const selected =
              !previewInProgress && revision.id === selectedRevision?.id;
            const current = revision.id === latestRevision?.id;
            return (
              <Tooltip key={revision.id} label={versionFacts(revision)}><button
                type="button"
                aria-current={selected ? 'true' : undefined}
                aria-label={
                  selected
                    ? current
                      ? `Current version ${revision.ordinal}`
                      : `Viewing version ${revision.ordinal}`
                    : `View version ${revision.ordinal}`
                }
                disabled={
                  previewInProgress ||
                  selected ||
                  operation !== undefined
                }
                onClick={() => void canvas.run(() => onSelectRevision(revision.id), 'select')}
              >
                v{revision.ordinal}
              </button></Tooltip>
            );
          })}
          {previewInProgress && latestRevision ? (
            <span aria-current="true" title="Still being checked">
              v{latestRevision.ordinal + 1}
            </span>
          ) : null}
          {canvasStatus ? <span className="tm-design-canvas__state" data-tone={canvasStatus.tone} role="status"><StatusGlyph kind={canvasStatus.tone} />{canvasStatus.label}</span> : null}
        </nav>}
        <div className="tm-design-canvas__tools">
          {setup ? <button
            type="button"
            className="outline-button button--sm"
            aria-expanded={setupVisible}
            aria-controls="design-preview-setup"
            onClick={() => setSetupOpen(!setupVisible)}
          >
            {setupVisible ? 'Back to preview' : 'Preview setup'}
          </button> : null}
          {!setupVisible ? <>
          <DesignCanvasViewTools device={device} onDevice={setDevice}
            {...(generationId && operation === undefined ? { onReload: () => void canvas.run(reload, 'refresh') } : {})}
            {...(generationId && routeId && !previewInProgress && onOpen && operation === undefined
              ? { onOpen: () => void canvas.run(() => onOpen(project.task.id, generationId, routeId), 'open') } : {})} />
          </> : null}
        </div>
      </header>

      {!setupVisible && viewingEarlierRevision && selectedRevision && latestRevision ? (
        <div className="tm-design-canvas__revision-actions" aria-label="Earlier version preview">
          <span>Viewing v{selectedRevision.ordinal}</span>
          <div>
            <button
              type="button"
              className="outline-button button--sm"
              disabled={operation !== undefined}
              onClick={() => void canvas.run(() => onSelectRevision(latestRevision.id), 'select')}
            >
              Back to v{latestRevision.ordinal}
            </button>
            {project.actions.canRestore ? <ActionButton action={canvas} step="restore" className="primary-button button--sm"
              aria-label={`Restore version ${selectedRevision.ordinal} as a new version`} label="Restore as new" busyLabel="Restoring…"
              disabled={operation !== undefined} onRun={() => onRestore(selectedRevision.id)} /> : null}
          </div>
        </div>
      ) : null}

      {setupVisible ? <div id="design-preview-setup" className="tm-design-canvas__setup">{setup}</div> : <div className="tm-design-canvas__stage">
        <div className="tm-design-canvas__viewport" data-device={device}>
          {previewContent}
        </div>
      </div>}

      <ActionError error={canvas.error} className="tm-design-canvas__error" />
    </section>
  );
}

/** What the canvas waits for. A version that is ready says so by being there. */
function canvasStatusView(project: DesignProjectDetail, ordinal: number): { label: string; tone: 'working' | 'waiting' } | undefined {
  if (project.canvas.state === 'PREVIEWING') return { label: 'Checking', tone: 'working' };
  switch (designProjectStatus(project)) {
    case 'STARTING':
    case 'RUNNING': return { label: project.revisions.length ? `Building v${ordinal + 1}` : 'Building', tone: 'working' };
    case 'UPDATING': return { label: 'Rebuilding', tone: 'working' };
    case 'NEEDS_INPUT': return { label: 'Waiting for input', tone: 'waiting' };
    // The Design's own row and chat say the rest.
    default: return undefined;
  }
}
