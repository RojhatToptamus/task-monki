import type { Tone } from '../model/viewTypes';
import { Icon, type IconName } from './Icon';

/** A badge: the state word on a tint of its tone. Nothing in it moves (DESIGN.md 6.6). */
export function Chip({ tone, label }: { tone: Tone; label: string }) {
  return (
    <span className={`status-pill status-pill--${tone}`}>
      <span className="status-pill__label">{label}</span>
    </span>
  );
}

/**
 * The glyph beside a status word. A state that needs the user or has failed
 * takes its mark, and it outranks work in flight: a task that needs an approval
 * never shows the working circle. Anything else is a word alone.
 */
export function statusGlyphFor(tone: Tone, inFlight: boolean): StatusGlyphKind | undefined {
  if (tone === 'action') return 'waiting';
  if (tone === 'error') return 'blocked';
  return inFlight ? 'working' : undefined;
}

type StatusGlyphKind = 'working' | 'waiting' | 'blocked' | 'verified' | 'idle';

/** Work in flight holds still; motion belongs to the one line of live text on a surface (DESIGN.md 6.6). */
const GLYPHS: Record<Exclude<StatusGlyphKind, 'idle'>, IconName> = { working: 'working', waiting: 'needs-you', blocked: 'failed', verified: 'done' };

export function StatusGlyph({
  kind,
  className = ''
}: {
  kind: StatusGlyphKind;
  className?: string;
}) {
  if (kind === 'idle') return null;
  return <Icon name={GLYPHS[kind]} size={13} className={['tm-status-glyph', `tm-status-glyph--${kind}`, className].filter(Boolean).join(' ')} />;
}
