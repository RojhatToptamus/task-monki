import { parsePreviewMessage, type PointedElement } from '../../shared/collab/previewMessages';

export type PreviewWindowEvent =
  | { kind: 'loading' }
  | { kind: 'ready'; path: string }
  /** No pointing script answered: the page's content security policy or window settings stop it. */
  | { kind: 'unavailable' }
  | { kind: 'pointed'; pointed: PointedElement }
  | { kind: 'cancelled' }
  | { kind: 'closed' }
  /** The browser refused to open a window. */
  | { kind: 'blocked' }
  | { kind: 'failed'; message: string };

const MISSED_HELLOS = 2;

export interface PreviewWindow {
  /** Asks the page to let the person point at an element. */
  point(): void;
  /** Stops listening; the window stays open. */
  release(): void;
}

export interface OpenPreviewWindowOptions {
  taskId: string;
  /** Asks the hub for the preview's origin and a one-time link into it. */
  open: () => Promise<{ origin: string; url: string }>;
  onEvent: (event: PreviewWindowEvent) => void;
  host?: Window;
  helloMs?: number;
  readyWithinMs?: number;
}

/**
 * Opens a shared preview in its own window, from the person's click, and talks to the
 * pointing script there. Only messages from that window and the preview's exact origin are
 * read, and only in the shapes the script sends. The hello repeats and each one is answered,
 * so a page reached by a link inside the preview reconnects, and a page that stops answering
 * (its policy blocks the script) leaves pointing unavailable until one answers again.
 */
export function openPreviewWindow(options: OpenPreviewWindowOptions): PreviewWindow {
  const host = options.host ?? window;
  // Opened in the click: a window opened after waiting for the hub would be blocked.
  const target = host.open('', `task-monki-preview-${options.taskId}`);
  if (!target) {
    options.onEvent({ kind: 'blocked' });
    return { point: () => undefined, release: () => undefined };
  }
  let origin: string | undefined;
  let ready = false;
  let path: string | undefined;
  let unanswered = 0;
  let released = false;
  let readiness: ReturnType<typeof setTimeout> | undefined;

  const listener = (event: MessageEvent) => {
    if (released || !origin || event.origin !== origin || event.source !== target) return;
    const message = parsePreviewMessage(event.data);
    if (!message) return;
    if (message.type === 'ready') {
      unanswered = 0;
      clearTimeout(readiness);
      if (ready && path === message.path) return;
      ready = true;
      path = message.path;
      options.onEvent({ kind: 'ready', path: message.path });
    } else if (message.type === 'pointed') {
      options.onEvent({ kind: 'pointed', pointed: message.pointed });
    } else {
      options.onEvent({ kind: 'cancelled' });
    }
  };
  const release = () => {
    released = true;
    clearInterval(hello);
    clearTimeout(readiness);
    host.removeEventListener('message', listener);
  };
  host.addEventListener('message', listener);
  const hello = setInterval(() => {
    if (target.closed) {
      release();
      options.onEvent({ kind: 'closed' });
      return;
    }
    if (!origin) return;
    // Counted in hellos, not time: a background tab's timers slow down, its answers do not.
    if (ready && ++unanswered > MISSED_HELLOS) {
      ready = false;
      path = undefined;
      options.onEvent({ kind: 'unavailable' });
    }
    target.postMessage({ type: 'task-monki.preview.hello', version: 1 }, origin);
  }, options.helloMs ?? 1_500);

  options.onEvent({ kind: 'loading' });
  options.open().then(({ origin: previewOrigin, url }) => {
    if (released) return;
    origin = previewOrigin;
    target.location.href = url;
    readiness = setTimeout(() => {
      if (!ready && !released) options.onEvent({ kind: 'unavailable' });
    }, options.readyWithinMs ?? 10_000);
  }, (error: unknown) => {
    target.close();
    release();
    options.onEvent({ kind: 'failed', message: error instanceof Error ? error.message : 'The preview could not be opened.' });
  });

  return {
    point() {
      if (!origin || released || target.closed) return;
      target.postMessage({ type: 'task-monki.preview.point', version: 1 }, origin);
      target.focus();
    },
    release
  };
}
