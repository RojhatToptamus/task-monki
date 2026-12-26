import { Children, type ReactNode, type Ref } from 'react';
import { sends } from './sends';

/**
 * Things side by side, and at the end of the line what belongs there. With `wraps` they go on in the next line, and with `list` a screen reader hears how many there are.
 * Words that may be cut (`Text` with `lines`) give way to the others.
 */
export function Line({ ref, tools, fills, wraps, end, list, live, label, onSubmit, children }: {
  ref?: Ref<HTMLElement>;
  /** The tools of what stands under them: as in a bar, a plain step has no ground. */
  tools?: boolean;
  /** Its fields share the room that its other controls leave. */
  fills?: boolean;
  wraps?: boolean;
  end?: ReactNode;
  list?: boolean;
  /** Its words change by themselves, and a screen reader reads them out. */
  live?: boolean;
  label?: string;
  /** It is a form: Enter in its field sends it. */
  onSubmit?(): void;
  children?: ReactNode;
}) {
  const last = end ? <span className="p-line__end">{end}</span> : null;
  const props = { className: tools ? 'p-line p-quiet' : 'p-line', 'data-fills': fills || undefined, 'data-wraps': wraps || undefined } as const;
  if (list) return <ul {...props} aria-label={label}>{Children.map(children, (child) => <li>{child}</li>)}{last ? <li className="p-line__end">{end}</li> : null}</ul>;
  if (onSubmit) return <form {...props} ref={ref as Ref<HTMLFormElement>} aria-label={label} onSubmit={sends(onSubmit)}>{children}{last}</form>;
  return (
    <div {...props} ref={ref as Ref<HTMLDivElement>} role={label ? 'group' : undefined} aria-label={label}>
      {live ? <span className="p-line__words" role="status">{children}</span> : children}{last}
    </div>
  );
}

/** Facts in a line of words, each apart from the next and heard as words of its own. The last one is `owed` where the person has to do it. */
export function FactLine({ facts, owed }: { facts: readonly ReactNode[]; owed?: boolean }) {
  return <span className="p-facts" data-words="">{facts.map((fact, index) => <span key={index} data-owed={(owed && index === facts.length - 1) || undefined}>{fact}</span>)}</span>;
}
