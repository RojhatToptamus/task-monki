import type { CSSProperties } from 'react';
import { LARGE_ICONS, SMALL_ICONS, type IconDrawing, type IconName } from './iconSet';

export type { IconName } from './iconSet';

/**
 * One icon of the app's own set. Its name and its size decide how it looks, its row gives the ink.
 * Beside words it is decoration; `label` says it where it stands for a word. With a `tone` it stands on a tint of it, before a
 * thing that waits for the person. A `mark` gives the ink of a state to the part of the sign that says something.
 */
export function Icon({ name, size = 16, className, label, tone, mark }: { name: IconName; size?: 12 | 13 | 16 | 18; className?: string; label?: string; tone?: 'quiet' | 'waiting' | 'failed'; mark?: 'done' | 'failed' }) {
  const small = size <= 13 ? (SMALL_ICONS as Partial<Record<IconName, IconDrawing>>)[name] : undefined;
  const drawing: IconDrawing = small ?? LARGE_ICONS[name];
  const grid = small ? 16 : 20;
  const drawn = (
    <svg className={className ? `p-icon ${className}` : 'p-icon'} width={size} height={size} viewBox={`0 0 ${grid} ${grid}`} data-mark={mark} data-narrow={name.startsWith('chevron') || undefined}
      style={{ '--icon-grid': grid / size } as CSSProperties} focusable="false" {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      {drawing.map(([kind, path]) => (
        <path key={path} d={path} data-solid={kind.endsWith('s') || undefined} className={kind.startsWith('m') ? 'p-icon__mark' : undefined} />
      ))}
    </svg>
  );
  return tone ? <span className="p-tile" data-tone={tone}>{drawn}</span> : drawn;
}
