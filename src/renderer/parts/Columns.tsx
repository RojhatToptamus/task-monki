import type { CSSProperties, ReactNode } from 'react';
import { PanelResizeHandle } from './resizeHandle';

/** The line between two halves, which a person moves. */
export interface Split {
  label: string;
  width: number;
  min: number;
  max: number;
  usual: number;
  onWidth(width: number): void;
}

/**
 * Things beside each other: equal columns, as many things as fit in rows of one height (`grid`), a story with its facts at its side (`aside`), or two halves with a line that a
 * person moves (`split`, the width of the first). In a narrow place the facts go under the story.
 */
export function Columns({ kind, children }: { kind?: 'grid' | 'aside' | Split; children: ReactNode }) {
  const split = typeof kind === 'object' ? kind : undefined;
  return (
    <div className="p-columns" data-kind={split ? 'split' : kind} style={split ? { '--p-split': `${split.width}px` } as CSSProperties : undefined}>
      {children}
      {split ? <PanelResizeHandle className="p-columns__handle" label={split.label} value={split.width} min={split.min} max={split.max} defaultValue={split.usual} onChange={split.onWidth} /> : null}
    </div>
  );
}
