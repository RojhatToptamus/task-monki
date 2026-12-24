import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type {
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
import { formatAttachmentBytes } from '../model/taskAttachmentDraft';
import { DesignFrame, type DesignFrameSource } from './DesignFrame';
import { StatusGlyph } from './StatusBadge';
import { Tooltip } from './Tooltip';
import { ActionButton, ActionError, useAction } from './useAction';
import {
  UiDesktopIcon,
  UiExternalLinkIcon,
  UiPhoneIcon,
  UiRefreshIcon,
  UiTabletIcon
} from './UiIcons';

/** What the canvas asks to show; whoever serves the Design's host adds which host it is. */
export type DesignCanvasShowRequest = ShowDesignCanvasRequest;
export type DesignCanvasHideRequest = HideDesignCanvasRequest;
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
          {option.id === 'desktop' ? <UiDesktopIcon /> : option.id === 'tablet' ? <UiTabletIcon /> : <UiPhoneIcon />}
        </button></Tooltip>
      ))}
    </div>
    <span className="tm-design-canvas__device-size">{DEVICE_OPTIONS.find((option) => option.id === device)!.size}</span>
    <Tooltip label="Reload preview"><button type="button" className="tm-iconbtn tm-design-canvas__tool" aria-label="Reload preview"
      disabled={!onReload} onClick={onReload}>
      <UiRefreshIcon />
    </button></Tooltip>
    <Tooltip label="Open preview in browser"><button type="button" className="tm-iconbtn tm-design-canvas__tool" aria-label="Open preview in browser"
      disabled={!onOpen} onClick={onOpen}>
      <UiExternalLinkIcon />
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
  // The desktop canvas is a view above the page, hidden under the page's own menus and dialogs; a
  // framed Design is in the page, under them already, and stays loaded: hiding it would end its
  // entry and enter it again.
  const presentation = designCanvasPresentation({
    project, desktopAvailable: desktopAvailable || Boolean(framed), occluded: (occluded && !framed) || setupVisible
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
  const displayedTarget = previewInProgress
    ? project.task.designPreviewTarget : selectedRevision?.target ?? project.task.designPreviewTarget;
  const sourceFile =
    project.projectFiles.find((file) => file.path.endsWith('/index.html') || file.path === 'index.html') ??
    project.projectFiles[0];
  const footerSource = displayedTarget ? (
    <span className="tm-design-canvas__source" title={`${displayedTarget.routeId}${displayedTarget.entryPath}`}>
      {displayedTarget.routeId}{displayedTarget.entryPath}
    </span>
  ) : sourceFile && !viewingEarlierRevision ? (
    <span className="tm-design-canvas__source" title={`${sourceFile.path}, ${formatAttachmentBytes(sourceFile.byteCount)}`}>
      {sourceFile.path}
    </span>
  ) : null;
  const canvasStatus = canvasStatusView(
    project,
    activeOrdinal,
    viewingEarlierRevision ? selectedRevision?.ordinal : undefined
  );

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
        The interactive preview is displayed in the isolated desktop canvas.
      </span>
      {failedGenerationId === generationId ? (
        <div className="tm-design-canvas__placeholder" role="alert">
          <strong>Preview could not load</strong>
          <span>Reload the preview to try again.</span>
          <ActionButton action={canvas} step="refresh" className="primary-button" label="Retry preview" busyLabel="Reloading…" disabled={operation !== undefined} onRun={reload} />
        </div>
      ) : null}
    </div>
  ) : (
    <div className="tm-design-canvas__placeholder" aria-live="polite">
      <strong>{presentation.title}</strong>
      {presentation.kind === 'PLACEHOLDER' && presentation.failed && conversationVisible ? null : <span>{presentation.detail}</span>}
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
              <button
                type="button"
                key={revision.id}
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
              </button>
            );
          })}
          {previewInProgress && latestRevision ? (
            <span aria-current="true" title="Still being checked">
              v{latestRevision.ordinal + 1}
            </span>
          ) : null}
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

      {canvasStatus || footerSource || selectedRevision ? <footer className="tm-design-canvas__footer">
        {canvasStatus ? <span className="tm-design-canvas__state" data-tone={canvasStatus.tone}>
          <StatusGlyph kind={canvasStatus.tone} />
          {canvasStatus.label}
        </span> : null}
        {footerSource}
        <span className="tm-design-canvas__footer-spacer" />
        {selectedRevision ? <time dateTime={selectedRevision.createdAt}>{formatDesignUpdatedAt(selectedRevision.createdAt)}</time> : null}
      </footer> : null}
      <ActionError error={canvas.error} className="tm-design-canvas__error" />
    </section>
  );
}

function canvasStatusView(
  project: DesignProjectDetail,
  ordinal: number,
  viewedOrdinal?: number
): { label: string; tone: 'idle' | 'working' | 'waiting' | 'verified' } | undefined {
  if (viewedOrdinal !== undefined) {
    return { label: `v${viewedOrdinal} preview`, tone: 'idle' };
  }
  if (project.canvas.state === 'PREVIEWING') {
    const candidateOrdinal = project.revisions.length === 0 ? 1 : ordinal + 1;
    return { label: `Checking v${candidateOrdinal}`, tone: 'working' };
  }
  const status = designProjectStatus(project);
  if (status === 'STARTING' || status === 'RUNNING') {
    return { label: `Building v${ordinal}`, tone: 'working' };
  }
  if (status === 'UPDATING') {
    return { label: `Rebuilding v${ordinal + 1}`, tone: 'working' };
  }
  if (status === 'READY') {
    return { label: `v${ordinal} ready`, tone: 'verified' };
  }
  if (status === 'NEEDS_INPUT') {
    return { label: 'Waiting for input', tone: 'waiting' };
  }
  // The Design's own status already says it needs attention.
  if (status === 'NEEDS_ATTENTION') return undefined;
  return { label: `v${ordinal} archived`, tone: 'idle' };
}
