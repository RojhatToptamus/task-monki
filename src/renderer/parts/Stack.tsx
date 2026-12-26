import { Children, type ReactNode } from 'react';
import { sends } from './sends';

/** How far apart things stand: the lines of one thing, things of one kind, the blocks of a thing, the sections of a page. */
export type Gap = 'lines' | 'items' | 'blocks' | 'sections';

/** One thing under the other. The gap says how they belong together. With `list` a screen reader hears how many there are. */
export function Stack({ gap = 'blocks', list, label, onSubmit, children }: {
  gap?: Gap;
  list?: boolean;
  label?: string;
  /** It is a form: Enter in one of its fields sends it. */
  onSubmit?(): void;
  children: ReactNode;
}) {
  if (onSubmit) return <form className="p-stack" data-gap={gap} aria-label={label} onSubmit={sends(onSubmit)}>{children}</form>;
  return list
    ? <ul className="p-stack" data-gap={gap} aria-label={label}>{Children.map(children, (child) => <li>{child}</li>)}</ul>
    : <div className="p-stack" data-gap={gap} {...(label ? { role: 'group', 'aria-label': label } : {})}>{children}</div>;
}
