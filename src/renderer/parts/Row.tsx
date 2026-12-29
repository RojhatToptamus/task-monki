import { Children, useId, type ButtonHTMLAttributes, type HTMLAttributes, type MouseEvent, type ReactNode, type Ref } from 'react';
import { Icon } from './Icon';
import { piece } from './piece';
import { Text } from './Text';
import { Tooltip } from './Tooltip';

/**
 * One thing of a list: a sign, its name, a line under it, and at its end a state, a time or controls. It opens a place
 * (`onPress`, `href`), or with `opens` what stands under it, and then it ends in a chevron that turns. The whole line is its
 * press, and its steps stand on it. Its name is one line, and `whole` where a person has to read all of it.
 */
export function Row({ ref, lead, flag, name, code, whole, tip, note, end, steps, label, current, chosen, lifted, arrives, strong, inner, disabled, opens, href, group, and, press, on, field, fieldEnd, onPress, children }: {
  ref?: Ref<HTMLLIElement>;
  lead?: ReactNode;
  /** Of all rows this one is for the person: a sign in the margin before its name, which moves nothing, and its words lead the others. */
  flag?: ReactNode;
  name: ReactNode;
  /** The name is a path or a branch. */
  code?: boolean;
  /** Its name goes on in the next line. */
  whole?: boolean;
  /** The whole name, where it is cut. */
  tip?: string | undefined;
  note?: ReactNode;
  /** What is read at its end. A long state gives way to the name, and a path to what stands there. */
  end?: ReactNode;
  /** What is pressed at its end, beside the row's own press. */
  steps?: ReactNode;
  label?: string;
  current?: boolean;
  /** It is one of several that a step is for. */
  chosen?: boolean;
  /** The pointer holds it, to move it in its list. */
  lifted?: boolean;
  /** It just came into the list, and for a moment it has the ground of a chosen one. */
  arrives?: boolean;
  /** Its line under the name is for the person, and has the ink. */
  strong?: boolean;
  /** It belongs to the one above it. */
  inner?: boolean;
  disabled?: boolean;
  opens?: boolean;
  href?: string;
  /** What it holds belongs together, under this name. */
  group?: string;
  /** Marks of its press, by which its page finds it. */
  and?: Readonly<Record<`data-${string}`, string>>;
  /** What its press does besides, in a list that is worked with. */
  press?: Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'tabIndex' | 'autoFocus' | 'onDoubleClick' | 'onPointerDown' | 'aria-current'>;
  /** What the whole row answers to. */
  on?: Pick<HTMLAttributes<HTMLElement>, 'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur' | 'onContextMenu'>;
  /** Stands in its place while its name is changed. */
  field?: ReactNode;
  /** The step that takes what is in that field. */
  fieldEnd?: ReactNode;
  onPress?(press: HTMLElement, event: MouseEvent<HTMLButtonElement>): void;
  children?: ReactNode;
}) {
  const content = <>
    {flag ? <span className="p-row__flag">{flag}</span> : null}
    {lead}
    <span className="p-row__words">
      {/* The tooltip lies on the name and does not wrap it: a press on an element that is replaced is no click. */}
      <span className="p-row__name" {...piece('list-name')} data-code={code || undefined}>{code ? <span className="p-small">{name}</span> : name}{tip ? <Tooltip label={tip} side="right"><span className="p-row__tip" /></Tooltip> : null}</span>
      {note ? <span className="p-row__note" data-words="">{note}</span> : null}
    </span>
    {end ? <span className="p-row__end" data-gives={typeof end === 'string' || code ? undefined : ''}>{typeof end === 'string' ? <Text role="note">{end}</Text> : end}</span> : null}
    {opens === undefined ? null : <Icon name="chevron-down" size={13} className="p-row__chevron" />}
  </>;
  const underId = useId();
  const under = opens !== false && Children.toArray(children).length > 0;
  const all = <>
    <div className="p-row__line">
      {field ? <div className="p-row__field">{field}</div>
        : href ? <a className="p-row__press" {...and} href={href} target="_blank" rel="noreferrer" aria-label={label}>{content}</a>
        : onPress ? <button type="button" className="p-row__press" aria-label={label} aria-current={current || undefined} aria-pressed={chosen || undefined} aria-expanded={opens} disabled={disabled} aria-controls={opens && under ? underId : undefined} {...and} {...press} onClick={(event) => onPress(event.currentTarget, event)}>{content}</button>
        : <div className="p-row__press">{content}</div>}
      {field ? fieldEnd : steps ? <div className="p-row__steps">{steps}</div> : null}
    </div>
    {under ? <div id={underId} className="p-row__under">{children}</div> : null}
  </>;
  return <li ref={ref} className="p-row" data-current={current || chosen || lifted || undefined} data-whole={whole || undefined} data-inner={inner || undefined} data-flagged={flag ? '' : undefined} data-arrives={arrives || undefined} data-strong={strong || flag ? '' : undefined} {...on}>{group ? <div role="group" aria-label={group}>{all}</div> : all}</li>;
}
