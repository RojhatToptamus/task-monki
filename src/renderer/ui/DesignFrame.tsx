import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { designFrameLink } from '../model/runnerDesigns';

/**
 * How the browser frames a runner's Design: a fresh entry to its preview origin for the
 * revision it shows, and a link the Design asks to open, for the page to approve.
 */
export interface DesignFrameSource {
  enter(revision: string): Promise<{ origin: string; url: string }>;
  onLink(link: { url: string; host: string }): void;
}

/**
 * A runner's Design in a sandboxed frame on its preview origin: scripts, its own origin's
 * storage and forms, and nothing else (no popups, top navigation, downloads, modals or
 * permissions). Each revision gets a new frame through a new entry, so nothing the last one
 * stored reaches it. The page takes a message only from this frame's window and its origin.
 */
export function DesignFrame({ revision, title, source, onFailed }: {
  revision: string;
  title: string;
  source: DesignFrameSource;
  onFailed(): void;
}) {
  const [entry, setEntry] = useState<{ revision: string; origin: string; url: string }>();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { enter, onLink } = source;

  useEffect(() => {
    let current = true;
    enter(revision).then((opened) => {
      if (current) setEntry({ revision, ...opened });
    }, () => {
      if (current) onFailed();
    });
    return () => {
      current = false;
    };
  }, [enter, onFailed, revision]);

  const shown = entry?.revision === revision ? entry : undefined;
  // In the commit that puts the frame in the page, where it starts loading: a passive effect runs
  // in a later task, and a message the frame sends before it would be lost.
  useLayoutEffect(() => {
    if (!shown) return;
    const listen = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow || event.origin !== shown.origin) return;
      const link = designFrameLink(event.data);
      if (link) onLink(link);
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [onLink, shown]);

  return shown ? (
    <iframe
      key={shown.revision}
      ref={frameRef}
      className="tm-design-canvas__frame"
      title={title}
      src={shown.url}
      sandbox="allow-scripts allow-same-origin allow-forms"
      allow=""
      referrerPolicy="no-referrer"
    />
  ) : <div className="tm-design-canvas__frame" aria-busy="true" />;
}
