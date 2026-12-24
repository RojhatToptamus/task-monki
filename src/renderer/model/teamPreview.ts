import type { TaskPreviewState } from '../../shared/collab/domain';
import type { PointedElement } from '../../shared/collab/previewMessages';

/** What the preview window reports (`openPreviewWindow`'s events). */
export type TeamPreviewEvent =
  | { kind: 'loading' | 'unavailable' | 'cancelled' | 'closed' | 'blocked' }
  | { kind: 'ready'; path: string }
  | { kind: 'pointed'; pointed: PointedElement }
  | { kind: 'failed'; message: string };

/** The task's preview window, as the task page last heard of it. */
export interface TeamPreviewState {
  status: 'closed' | 'loading' | 'ready' | 'unavailable' | 'blocked' | 'failed';
  error?: string;
  /** Kept until dismissed, across the window closing. */
  pointed?: PointedElement;
}

export const CLOSED_PREVIEW: TeamPreviewState = { status: 'closed' };

export function nextPreviewState(current: TeamPreviewState, event: TeamPreviewEvent): TeamPreviewState {
  const keep = current.pointed ? { pointed: current.pointed } : {};
  switch (event.kind) {
    case 'loading':
    case 'ready':
    case 'unavailable':
    case 'closed':
    case 'blocked':
      return { status: event.kind, ...keep };
    case 'failed':
      return { status: 'failed', error: event.message, ...keep };
    case 'pointed':
      return { ...current, status: 'ready', pointed: event.pointed };
    case 'cancelled':
      return current;
  }
}

/** The pointed element as plain text, for the person to paste into a request. */
export function pointedSummary(pointed: PointedElement): string {
  return [
    `Page: ${pointed.path}`,
    `Element: ${pointed.selector}`,
    ...(pointed.text ? [`Text: ${pointed.text}`] : []),
    ...pointed.consoleErrors.map((entry) => `Console error: ${entry.message}`),
    ...pointed.failedRequests.map((entry) => `Failed request: ${entry.method} ${entry.url} (${entry.status || 'no response'})`)
  ].join('\n');
}

/** What the task page's preview window button offers, and why it waits. */
export interface PreviewButtons {
  /** Anyone opens a preview that serves; it is started from the Preview tab. */
  label: 'Open preview';
  disabled: boolean;
  /**
   * Point shows wherever the preview serves and this client can point (its own window, not the
   * system browser's). It opens the window when none is open and waits while its page loads or refuses.
   */
  point?: { disabled: boolean };
  /** Why the button waits, said once under it; `stateReason` when it is what the preview is doing. */
  reason?: string;
  stateReason?: string;
}

/**
 * A runner task's preview window button from the directory's word for the preview and this
 * client's window. The runner being offline is said by the page.
 */
export function previewButtons(input: { state: TaskPreviewState; online: boolean; window: TeamPreviewState; points: boolean }): PreviewButtons {
  const { state, window } = input;
  const canOpen = input.online && state === 'SERVING';
  const stateReason = !input.online ? undefined
    : state === 'UNAVAILABLE' ? 'No preview set up'
    : state === 'STARTING' ? 'The preview is starting'
    : state === 'FAILED' ? 'The preview did not start'
    : state === 'STOPPED' ? 'No preview running'
    : undefined;
  const reason = !input.online ? undefined
    : state !== 'SERVING' ? stateReason
    : window.status === 'blocked' ? 'Pop-ups are blocked'
    : window.status === 'failed' ? window.error
    : window.status === 'loading' ? 'Waiting for the preview'
    : window.status === 'unavailable' ? 'Pointing is blocked on this page'
    : undefined;
  return {
    label: 'Open preview',
    disabled: !canOpen,
    ...(canOpen && input.points ? { point: { disabled: window.status === 'loading' || window.status === 'unavailable' } } : {}),
    ...(reason ? { reason } : {}),
    ...(stateReason ? { stateReason } : {})
  };
}
