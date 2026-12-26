import type { ReactNode } from 'react';

/** Another page inside this one, at the width of a device, or the whole window drawn small (`window`). */
export function Frame({ label, device, children }: { label: string; device: 'desktop' | 'tablet' | 'phone' | 'window'; children: ReactNode }) {
  return <section className="p-frame" data-device={device} aria-label={label}><div className="p-frame__page" data-device={device} {...(device === 'window' ? { inert: true, 'aria-hidden': true } : {})}>{children}</div></section>;
}
