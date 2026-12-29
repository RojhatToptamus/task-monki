import type { CSSProperties } from 'react';

/** How much of something is there, from 0 to 100, as a bar. The words beside it say the number. */
export function Meter({ label, percent }: { label: string; percent: number }) {
  return <span className="p-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} style={{ '--p-percent': `${percent}%` } as CSSProperties} />;
}
