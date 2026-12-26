import { useId, type CSSProperties, type ReactNode, type Ref } from 'react';
import { PanelResizeHandle } from './resizeHandle';
import { Level, SectionHead } from './Section';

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
 * Things beside each other: equal columns, as many things as fit in rows of one height (`grid`), a few short texts that wrap (`facts`), a story with its facts at its side (`aside`), or two halves with a line that a
 * person moves (`split`, the width of the first). In a narrow place the facts go under the story. `panes` fill their place from
 * edge to edge: the first takes the room, and one at its end has the width of a panel.
 */
export function Columns({ kind, children }: { kind?: 'grid' | 'facts' | 'aside' | 'panes' | Split; children: ReactNode }) {
  const split = typeof kind === 'object' ? kind : undefined;
  return (
    <div className="p-columns" data-kind={split ? 'split' : kind} style={split ? { '--p-split': `${split.width}px` } as CSSProperties : undefined}>
      {children}
      {split ? <PanelResizeHandle className="p-columns__handle" label={split.label} value={split.width} min={split.min} max={split.max} defaultValue={split.usual} onChange={split.onWidth} /> : null}
    </div>
  );
}

/**
 * One stage of a walk through long output: `words` that stay in view while what they are about passes beside them. In a narrow
 * page they stand over it, and a `line` with the least of them stays (`StageLine`).
 */
export function Stage({ id, label, place, title, steps, words, wordsRef, line, children }: {
  id: string | number;
  label?: string;
  /** In quiet words over its title. */
  place?: string;
  title?: string;
  /** At the end of its title. */
  steps?: ReactNode;
  words: ReactNode;
  wordsRef?: Ref<HTMLDivElement>;
  line?: ReactNode;
  children: ReactNode;
}) {
  const name = useId();
  return (
    <section className="p-stage" data-stage={id} data-line={line ? '' : undefined} {...(label ? { 'aria-label': label } : { 'aria-labelledby': name })}>
      <div ref={wordsRef} className="p-stage__words">{place ? <p className="p-stage__place">{place}</p> : null}{title ? <SectionHead id={name} level={2} title={title}>{steps}</SectionHead> : null}<Level.Provider value={3}>{words}</Level.Provider></div>
      {line}
      <div className="p-stage__output"><Level.Provider value={3}>{children}</Level.Provider></div>
    </section>
  );
}

/** What stays of a stage in a narrow page, once its words have passed. */
export function StageLine({ shown, name, note, code }: { shown: boolean; name: string; note?: string; code?: string | undefined }) {
  return <div className="p-stageline" aria-hidden="true"><div data-shown={shown || undefined}><b>{name}</b>{note ? <span>{note}</span> : null}{code ? <code>{code}</code> : null}</div></div>;
}

/** Shows only while the words of a stage stand beside its output, or only while they stand over it. */
export function Only({ when, children }: { when: 'beside' | 'over'; children: ReactNode }) {
  return <div className="p-only" data-when={when}>{children}</div>;
}
