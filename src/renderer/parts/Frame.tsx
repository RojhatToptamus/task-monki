import type { ReactNode } from 'react';

/** Another page inside this one, at the width of a device. */
export function Frame({ label, device, children }: { label: string; device: 'desktop' | 'tablet' | 'phone'; children: ReactNode }) {
  return <section className="p-frame" aria-label={label}><div className="p-frame__page" data-device={device}>{children}</div></section>;
}
