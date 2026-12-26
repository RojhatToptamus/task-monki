import type { ReactNode, Ref } from 'react';
import { piece, unseen } from './piece';

/**
 * Another page inside this one, at the width of a device, or the whole window drawn small (`window`). `note`: what it says
 * while it has no page to show, where the page would begin.
 */
export function Frame({ label, device, note, children }: { label: string; device: 'desktop' | 'tablet' | 'phone' | 'window'; note?: ReactNode; children?: ReactNode }) {
  return (
    <section className="p-frame" data-device={device} aria-label={label}>
      <div className="p-frame__page" data-device={device} {...(device === 'window' ? { inert: true, 'aria-hidden': true } : {})}>
        {children}
        {note ? <div className="p-frame__note">{note}</div> : null}
      </div>
    </section>
  );
}

/** Where the desktop lays a page of its own over this one. While something of this page stands over it, its last picture (`still`) stands there. */
export function FrameView({ ref, label, still }: { ref: Ref<HTMLDivElement>; label: string; still?: { ref: Ref<HTMLImageElement>; address: string } | undefined }) {
  return (
    <div ref={ref} className="p-frame__view" aria-label={label}>
      <span {...unseen}>The preview is shown in the canvas.</span>
      {still ? <img ref={still.ref} {...piece('still')} src={still.address} alt="" /> : null}
    </div>
  );
}

/** A page of another origin: its scripts, its own storage and its forms, and nothing else (no popups, no way to the top, no downloads or permissions). Without an address it is on its way. */
export function FramePage({ ref, title, address, held }: {
  ref: Ref<HTMLIFrameElement>;
  title: string;
  address?: string | undefined;
  /** Something of this page lies over it, and it takes no input. */
  held?: boolean;
}) {
  return address === undefined ? <div className="p-frame__view" aria-busy="true" />
    : <iframe key={address} ref={ref} className="p-frame__view" inert={held || undefined} title={title} src={address} sandbox="allow-scripts allow-same-origin allow-forms" allow="" referrerPolicy="no-referrer" />;
}
