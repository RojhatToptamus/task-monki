import { Children, useId, type ReactNode, type Ref } from 'react';
import { Icon } from './Icon';
import { Text } from './Text';

/**
 * One thing of a list: a sign, its name, a line under it, and at its end a state, a time or controls. It opens a place
 * (`onPress`, `href`), or with `opens` what stands under it, and then it ends in a chevron that turns. The whole line is its
 * press, and its steps stand on it. Its name is one line, and `whole` where a person has to read all of it.
 */
export function Row({ ref, lead, name, code, whole, note, end, steps, label, current, opens, href, group, and, onPress, children }: {
  ref?: Ref<HTMLLIElement>;
  lead?: ReactNode;
  name: ReactNode;
  /** The name is a path or a branch. */
  code?: boolean;
  /** Its name goes on in the next line. */
  whole?: boolean;
  note?: ReactNode;
  /** What is read at its end. A long state gives way to the name, and a path to what stands there. */
  end?: ReactNode;
  /** What is pressed at its end, beside the row's own press. */
  steps?: ReactNode;
  label?: string;
  current?: boolean;
  opens?: boolean;
  href?: string;
  /** What it holds belongs together, under this name. */
  group?: string;
  /** Marks of its press, by which its page finds it. */
  and?: Readonly<Record<`data-${string}`, string>>;
  onPress?(press: HTMLElement): void;
  children?: ReactNode;
}) {
  const content = <>
    {lead}
    <span className="p-row__words">
      <span className="p-row__name" data-code={code || undefined}>{code ? <span className="p-small">{name}</span> : name}</span>
      {note ? <span className="p-row__note" data-words="">{note}</span> : null}
    </span>
    {end ? <span className="p-row__end" data-gives={typeof end === 'string' || code ? undefined : ''}>{typeof end === 'string' ? <Text role="note">{end}</Text> : end}</span> : null}
    {opens === undefined ? null : <Icon name="chevron-down" size={13} className="p-row__chevron" />}
  </>;
  const underId = useId();
  const under = opens !== false && Children.toArray(children).length > 0;
  const all = <>
    <div className="p-row__line">
      {href ? <a className="p-row__press" {...and} href={href} target="_blank" rel="noreferrer" aria-label={label}>{content}</a>
        : onPress ? <button type="button" className="p-row__press" aria-label={label} aria-current={current || undefined} aria-expanded={opens} aria-controls={opens && under ? underId : undefined} {...and} onClick={(event) => onPress(event.currentTarget)}>{content}</button>
        : <div className="p-row__press">{content}</div>}
      {steps ? <div className="p-row__steps">{steps}</div> : null}
    </div>
    {under ? <div id={underId} className="p-row__under">{children}</div> : null}
  </>;
  return <li ref={ref} className="p-row" data-current={current || undefined} data-whole={whole || undefined}>{group ? <div role="group" aria-label={group}>{all}</div> : all}</li>;
}
