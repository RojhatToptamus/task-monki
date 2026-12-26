import type { ReactNode, Ref } from 'react';
import type { Tone } from '../model/viewTypes';
import { Icon, type IconName } from './Icon';
import { piece, unseen } from './piece';
import type { TextTone } from './Text';

/** A badge: the state word on a tint of its tone. Nothing in it moves (DESIGN.md 6.6). */
export function Chip({ tone, label }: { tone: Tone; label: string }) {
  return (
    <span className={`status-pill status-pill--${tone}`}>
      <span className="status-pill__label">{label}</span>
    </span>
  );
}

/** A state as a word in its tone, at the end of a row or a head. Alone on its line, a state is a `Chip`. */
export function StateWord({ tone, glyph, id, title, children }: { tone?: Tone | 'waiting' | 'blocked' | undefined; glyph?: StatusGlyphKind; id?: string | undefined; title?: string | undefined; children: ReactNode }) {
  return <span id={id} className="tm-state" {...piece('state')} data-tone={tone} title={title}>{glyph ? <StatusGlyph kind={glyph} /> : null}<span>{children}</span></span>;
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

export type StatusGlyphKind = 'working' | 'waiting' | 'blocked' | 'verified' | 'idle';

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

const SIGNS: Partial<Record<TextTone, StatusGlyphKind>> = { waiting: 'waiting', failed: 'blocked', done: 'verified', info: 'working' };

/** The state of a thing: one word in its tone, with its sign where it needs a person. On a card that opens, in a table and in a bar the place gives it a ground. */
export function State({ ref, id, tone = 'quiet', sign, moving, live, title, children }: {
  ref?: Ref<HTMLElement>;
  id?: string;
  tone?: TextTone;
  sign?: boolean;
  /** It says what happens now, and a light runs through it. */
  moving?: boolean | undefined;
  /** It changes by itself, and a screen reader reads it out. It can take the focus of a step that is gone. */
  live?: boolean;
  title?: string | undefined;
  children: ReactNode;
}) {
  const kind = sign ? SIGNS[tone] : undefined;
  return <span ref={ref} id={id} title={title} className="p-state" {...piece('state')} data-tone={tone} {...(live ? { role: 'status', tabIndex: -1 } : {})}>{kind ? <StatusGlyph kind={kind} /> : null}<span className={moving ? 'p-state__word tm-shimmer' : 'p-state__word'}><span className="p-small">{children}</span></span></span>;
}

/** One stage on the way of a thing: behind it, where it stands, or still to come. */
export interface StageOf {
  key: string;
  label: string;
  state: 'done' | 'current' | 'upcoming';
  /** Where it stands: its sign, and the word for it, which a screen reader hears. */
  glyph?: StatusGlyphKind | undefined;
  said?: string | undefined;
}

/** The way of a thing through its stages, always in the same words, with the one where it stands. */
export function Stages({ label, stages }: { label: string; stages: readonly StageOf[] }) {
  return (
    <ol className="p-stages" aria-label={label}>
      {stages.map((stage, index) => (
        <li key={stage.key} data-state={stage.state} aria-current={stage.state === 'current' ? 'step' : undefined} title={stage.said}>
          {index ? <Icon name="chevron-right" size={13} /> : null}
          {stage.glyph ? <StatusGlyph kind={stage.glyph} /> : null}
          <span className="p-small">{stage.label}</span>
          {stage.said && stage.said !== stage.label ? <span {...unseen}>, {stage.said}</span> : null}
        </li>
      ))}
    </ol>
  );
}
