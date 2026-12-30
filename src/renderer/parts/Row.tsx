import { Children, useId, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type MouseEvent, type ReactNode, type Ref } from 'react';
import { Icon } from './Icon';
import { piece } from './piece';
import { Tooltip } from './Tooltip';

/**
 * One thing of a list, the same in every list. Its name leads. At its end stands what it says about itself: a word, a number, a
 * step, or the sign that it `needs` somebody. A `note` stands under it only where a person needs that before they open the row. It
 * opens a place (`onPress`, `href`), or with `opens` what stands under it, and then it ends in a chevron that turns. The whole
 * line is its press, and its steps stand on it. Its name is one line, and `whole` where a person has to read all of it.
 */
export function Row({ ref, number, name, code, whole, quiet, note, end, sign, needs, steps, label, current, chosen, lifted, arrives, disabled, opens, href, group, and, press, on, field, fieldEnd, onPress, children }: {
  ref?: Ref<HTMLLIElement>;
  /** Its place in a list whose order counts. */
  number?: number;
  name: ReactNode;
  /** The name is a path or a branch. */
  code?: boolean;
  /** Its name goes on in the next line. */
  whole?: boolean;
  /** Its name steps back: it was read, or it is over. */
  quiet?: boolean;
  note?: ReactNode;
  /** What is read at its end. */
  end?: ReactNode;
  /** Who stands behind it: the mark of a company, or a character. */
  sign?: ReactNode;
  /** Only the person can answer it, or it failed. */
  needs?: 'you' | 'failed' | undefined;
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
  const words = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState<string>();
  // A name that is cut shows as a whole beside its row, never over it.
  const near = () => {
    const box = words.current;
    setCut(box && !whole && box.scrollWidth > box.clientWidth ? box.textContent ?? undefined : undefined);
  };
  const content = <>
    {number === undefined ? null : <span className="p-row__number">{number}</span>}
    <span ref={words} className="p-row__name" data-words="" {...piece('list-name')} data-code={code || undefined}>{code ? <span className="p-small">{name}</span> : name}</span>
    {/* It is heard before what stands at the end. */}
    {note ? <span className="p-row__note" data-words="">{note}</span> : null}
    {end || sign || needs || opens !== undefined ? (
      <span className="p-row__end">
        {typeof end === 'string' ? <span className="p-row__word">{end}</span> : end}
        {needs ? <Icon name={needs === 'you' ? 'needs-you' : 'failed'} label={needs === 'you' ? 'Needs you' : 'Failed'} className={`p-row__needs p-row__needs--${needs}`} /> : null}
        {sign}
        {opens === undefined ? null : <Icon name="chevron-down" size={13} className="p-row__chevron" />}
      </span>
    ) : null}
    {/* The tooltip lies on the row and does not wrap it: a press on an element that is replaced is no click. */}
    {cut ? <Tooltip label={cut} side="right"><span className="p-row__tip" /></Tooltip> : null}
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
  return <li ref={ref} className="p-row" data-current={current || chosen || lifted || undefined} data-whole={whole || undefined} data-quiet={quiet || undefined} data-arrives={arrives || undefined} {...on}
    onPointerEnter={(event) => { near(); on?.onPointerEnter?.(event); }} onFocus={(event) => { near(); on?.onFocus?.(event); }}>{group ? <div role="group" aria-label={group}>{all}</div> : all}</li>;
}
