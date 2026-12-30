import { isValidElement, useCallback, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { Pending } from './pending';
import { piece, unseen } from './piece';
import { Level } from './Section';
import { StepSide } from './steps';

/**
 * A page's head (DESIGN.md §10): its title, what stands at the end of its line, and under it one quiet line or what the
 * page puts there. What is happening to the page (This computer starting) stands on the title's line, so nothing below it
 * moves, and shows only once the wait passes the pending delay (§6.3, §6.5).
 */
export function PageHead({ title, titleRef, field, onRename, beside, subtitle, status, actions, children }: {
  title: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
  /** Lies over the title while it is changed, so nothing under it moves. */
  field?: ReactNode;
  /** A second press on the title changes it. */
  onRename?: (() => void) | undefined;
  /** The choice of what the page shows. */
  beside?: ReactNode;
  subtitle?: ReactNode;
  status?: string | undefined;
  actions?: ReactNode;
  /** A dialog holds the page still. */
  children?: ReactNode;
}) {
  return (
    <header className="p-pagehead">
      <div className="p-pagehead__line">
        <div className="p-pagehead__name" data-changes={field ? '' : undefined}>
          <h1 ref={titleRef} tabIndex={titleRef ? -1 : undefined} onDoubleClick={onRename}>{title}</h1>
          {field ? <div className="p-pagehead__field">{field}</div> : null}
        </div>
        {beside ? <div className="p-pagehead__beside">{beside}</div> : null}
        {status ? <Pending><span className="p-pagehead__note" role="status">{status}</span></Pending> : null}
        {actions ? <div className="p-pagehead__actions p-quiet">{actions}</div> : null}
      </div>
      {subtitle ? <p className="p-pagehead__note">{subtitle}</p> : null}
      {children}
    </header>
  );
}

/**
 * The first line of a page, on which the window is moved: what is open says its name here where the page shows none. A name that
 * the list beside it says is `said` alone. At the end stand its `steps`, its `menu` and the `door` to its panel.
 */
export function TitleRow({ title, titleRef, field, onRename, said, place, steps, menu, door }: {
  title: string;
  titleRef?: Ref<HTMLHeadingElement>;
  /** Stands in the place of the title while it is changed. */
  field?: ReactNode;
  /** A second press on the title changes it. */
  onRename?: (() => void) | undefined;
  said?: boolean;
  /** Where it belongs, which stands there also while its name is only said. */
  place?: ReactNode;
  steps?: ReactNode;
  menu?: ReactNode;
  /** Opens the panel beside the page. It stands where the panel has its own way to close, so one place does both. */
  door?: ReactNode;
}) {
  return (
    <div className="p-titlerow p-quiet" {...piece('title-row')}>
      {field ? <div className="p-titlerow__field">{field}</div>
        : <h1 ref={titleRef} {...(said ? unseen : { className: 'p-titlerow__name', title })} tabIndex={titleRef ? -1 : undefined} onDoubleClick={onRename}>{title}</h1>}
      {place ? <span className="p-titlerow__place">{place}</span> : null}
      <div className="p-titlerow__steps">{steps}{menu}{door ? <span className="p-titlerow__door">{door}</span> : null}</div>
    </div>
  );
}

/** Hands an element to a ref that was given from outside. */
function give<T>(ref: Ref<T> | undefined, element: T | null): (() => void) | undefined {
  if (typeof ref === 'function') { const gone = ref(element); return typeof gone === 'function' ? gone : undefined; }
  if (ref) ref.current = element;
  return undefined;
}

/**
 * What fills the window's sheet: its name, its tabs, one bar of tools, what is wrong with it, a list beside it, the content that
 * scrolls, and a foot that stays. `read` keeps the lines of long words short, as in a chat, `column` is as wide and begins under the title, `form` keeps a name near its control,
 * as in settings, and `work` stops where rows get too wide to follow. Beside a list with a name it has none: its first section
 * says what the person chose there. With a `label` it is a part of another page, such as the preview of a task: its bar is its
 * head, and stands over its tabs. With `titleScrolls` only its tabs stay while a person reads. What `fills` it, as a chat does, scrolls itself.
 */
export function Page({ ref, id, label, strip, title, titleRef, field, onRename, beside, subtitle, about, status, actions, tabs, panel, bar, notice, side, foot, width, titleScrolls, headed, fills, busy, keeps, scroller, over, onKeyDown, children }: {
  ref?: Ref<HTMLElement>;
  /** Of its content, for the switch that changes it. */
  id?: string;
  label?: string;
  /** Its `TitleRow`, where something else than its title says what is open. */
  strip?: ReactNode;
  title?: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
  /** Lies over the title while it is changed. */
  field?: ReactNode;
  /** A second press on the title changes it. */
  onRename?: (() => void) | undefined;
  /** After its title, the choice of what it shows. */
  beside?: ReactNode;
  subtitle?: ReactNode;
  /** Under its title, what the page is about: where the work stands, a link. */
  about?: ReactNode;
  status?: string | undefined;
  actions?: ReactNode;
  tabs?: ReactNode;
  /** The ids of its content and of the tab that shows it. */
  panel?: { id: string; tab: string };
  bar?: ReactNode;
  /** What the person must know about the whole page. */
  notice?: ReactNode;
  side?: ReactNode;
  foot?: ReactNode;
  /** `edge`: what it holds has its own lines, or goes from edge to edge. `card`: one card in the middle, with which something begins. */
  width?: 'read' | 'column' | 'form' | 'work' | 'card' | 'edge';
  /** Its title leaves with what is read, and its tabs stay at the top. */
  titleScrolls?: boolean;
  /** Its first line has its name, so its first sections are its headings. */
  headed?: boolean;
  /** Its content takes the whole of its room, and scrolls in itself. */
  fills?: boolean;
  /** Its content is still read. */
  busy?: boolean;
  /** How far it was scrolled, kept by the one who opens it: it opens there again. */
  keeps?: RefObject<number>;
  /** The box that scrolls, for a page that moves in it. What it holds is as high as this box at most. */
  scroller?: Ref<HTMLDivElement>;
  /** What lies over all of it, such as a panel in a narrow window. */
  over?: ReactNode;
  /** Keys that count for all of it, such as Escape. */
  onKeyDown?(event: KeyboardEvent): void;
  children?: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const hold = useCallback((element: HTMLDivElement | null) => { body.current = element; return give(scroller, element); }, [scroller]);
  useLayoutEffect(() => { if (keeps && !busy && body.current) body.current.scrollTop = keeps.current; }, [keeps, busy]);
  // Each of its tabs opens at its top. If the step that chose it went away with the last one, the tab takes the focus.
  const main = useRef<HTMLDivElement>(null);
  const tab = panel?.tab;
  const last = useRef(tab);
  useLayoutEffect(() => {
    if (!tab || last.current === tab) return;
    last.current = tab;
    if (!keeps) for (const box of [main.current, body.current]) if (box) box.scrollTop = 0;
    if (!document.activeElement || document.activeElement === document.body) document.getElementById(tab)?.focus({ preventScroll: true });
  }, [keeps, tab]);
  const Element = label ? 'section' : 'main';
  const head = bar ? <div className="p-page__bar p-quiet p-states">{bar}</div> : null;
  const under = isValidElement<{ title?: string }>(side) && Boolean(side.props.title);
  const level = under || headed ? 2 : 3;
  return (
    <Element ref={ref} tabIndex={ref ? -1 : undefined} className="p-page" aria-label={label} data-within={label ? '' : undefined} data-fills={fills || undefined} data-under={under || undefined} data-title-scrolls={titleScrolls || undefined} aria-busy={busy || undefined} onKeyDown={onKeyDown}>
      {side}
      <div ref={main} className="p-page__main">
        {strip ? <div className="p-page__strip">{strip}</div> : null}
        {title ? <PageHead title={title} {...(titleRef ? { titleRef } : {})} field={field} onRename={onRename} beside={beside} subtitle={subtitle} status={status} actions={actions}>{about ? <div className="p-page__about">{about}</div> : null}</PageHead> : null}
        {label ? head : null}
        {tabs ? <div className="p-page__tabs p-quiet">{tabs}</div> : null}
        {label ? null : head}
        <div className="p-page__notice">{notice}</div>
        <div ref={hold} id={id ?? panel?.id} className="p-page__body" {...(scroller ? { 'data-sized': '', tabIndex: -1, ...piece('page-scroller') } : {})} data-width={width} data-fills={fills || undefined} onScroll={keeps ? (event) => { keeps.current = event.currentTarget.scrollTop; } : undefined} {...(panel ? { role: 'tabpanel', 'aria-labelledby': panel.tab } : {})}><StepSide.Provider value={width === 'read' ? 'end' : 'start'}><Level.Provider value={level}><div className="p-page__content">{children}</div></Level.Provider></StepSide.Provider></div>
        {foot ? <div className="p-page__foot" {...piece('sheet-foot')}>{foot}</div> : null}
      </div>
      {over}
    </Element>
  );
}
