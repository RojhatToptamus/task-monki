import { Children, type FocusEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { sends } from './sends';

/** How far apart things stand: the lines of one thing, things of one kind, the blocks of a thing, the sections of a page. */
export type Gap = 'lines' | 'items' | 'blocks' | 'sections';

/** One thing under the other. The gap says how they belong together. With `list` a screen reader hears how many there are. */
export function Stack({ ref, gap = 'blocks', fills, list, label, onSubmit, onKeyDown, onFocus, onBlur, children }: {
  /** Of a form. */
  ref?: Ref<HTMLFormElement>;
  gap?: Gap;
  /** It is as high as its place, and its last thing takes what the others leave. */
  fills?: boolean;
  list?: boolean;
  label?: string;
  /** It is a form: Enter in one of its fields sends it. */
  onSubmit?(): void;
  /** Keys that count for all of it, such as Escape. */
  onKeyDown?(event: KeyboardEvent): void;
  onFocus?(event: FocusEvent): void;
  onBlur?(event: FocusEvent): void;
  children: ReactNode;
}) {
  if (onSubmit) return <form ref={ref} className="p-stack" data-gap={gap} aria-label={label} onSubmit={sends(onSubmit)} onKeyDown={onKeyDown} onFocus={onFocus} onBlur={onBlur}>{children}</form>;
  return list
    ? <ul className="p-stack" data-gap={gap} aria-label={label}>{Children.map(children, (child) => <li>{child}</li>)}</ul>
    : <div className="p-stack" data-gap={gap} data-fills={fills || undefined} onKeyDown={onKeyDown} {...(label ? { role: 'group', 'aria-label': label } : {})}>{children}</div>;
}
