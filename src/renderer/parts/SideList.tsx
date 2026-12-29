import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react';
import { DisclosureChevron } from './Disclosure';
import { unseen } from './piece';
import { usePresenceProps } from './presence';
import { PanelResizeHandle } from './resizeHandle';

/**
 * Where a person can go, from edge to edge beside a page: a name, a search or steps, and the places as a `List` of `Row`, in
 * `SideGroup`s where there are kinds of them. With a `foot` the places scroll between it and the head. A list of files is `wide`.
 */
export function SideList({ ref, label, title, head, foot, scroller, wide, busy, panel, on, children }: {
  ref?: Ref<HTMLElement>;
  label: string;
  title?: string;
  head?: ReactNode;
  foot?: ReactNode;
  /** The box that scrolls the places over a foot. */
  scroller?: Ref<HTMLDivElement>;
  wide?: boolean;
  /** The places are still read. */
  busy?: boolean | undefined;
  /** The id of its places, for the switch in its head. */
  panel?: string;
  /** What the whole list answers to. */
  on?: Pick<HTMLAttributes<HTMLElement>, 'onKeyDown' | 'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur'>;
  children: ReactNode;
}) {
  return (
    <nav ref={ref} className="p-sidelist" data-wide={wide || undefined} aria-label={label} {...on}>
      {title ? <h1 className="p-sidelist__title">{title}</h1> : null}
      {head ? <div className="p-sidelist__head">{head}</div> : null}
      {foot === undefined ? children : <>
        <div ref={scroller} id={panel} className="p-sidelist__places" aria-busy={busy || undefined}>{children}</div>
        {foot ? <div className="p-sidelist__foot">{foot}</div> : null}
      </>}
    </nav>
  );
}

/** Places of one kind under their name, with a count or a step at the end of its line. With `onOpen` the name folds them. */
export function SideGroup({ name, count, open = true, steps, onOpen, children }: { name: string; count?: number; open?: boolean; steps?: ReactNode; onOpen?(): void; children: ReactNode }) {
  const words = <><span>{name}</span>{count === undefined ? null : <span className="p-sidegroup__count">{count}</span>}</>;
  return (
    <section className="p-sidegroup" aria-label={name}>
      <div className="p-sidegroup__head">
        <h3>{onOpen ? <button type="button" aria-expanded={open} onClick={onOpen}>{words}<DisclosureChevron /></button> : <span className="p-sidegroup__name">{words}</span>}</h3>
        {steps}
      </div>
      {open ? children : null}
    </section>
  );
}

/**
 * Somebody who works for the person, and under them what they do now: a `Row` for each. They lead the list: their words have the
 * ink, and what follows stands back.
 */
export function SideLead({ label, children }: { label: string; children: ReactNode }) {
  return <section className="p-sidelead" aria-label={label}>{children}</section>;
}

/** A side list as wide as the person makes it. Closed, it lies under the page, whose sheet slides over it. */
export function DockedList({ ref, label, width, least, most, usual, closed, onWidth, children }: {
  ref?: Ref<HTMLDivElement>;
  /** Names the line that changes its width. */
  label: string;
  width: number;
  least: number;
  most: number;
  usual: number;
  closed: boolean;
  onWidth(width: number): void;
  children: ReactNode;
}) {
  return (
    <div ref={ref} className="p-listsheet" data-closed={closed || undefined} inert={closed ? true : undefined} style={{ '--w-list': `${width}px` } as CSSProperties}>
      {children}
      <PanelResizeHandle className="p-listsheet__resize" label={label} value={width} min={least} max={most} defaultValue={usual} onChange={onWidth} />
    </div>
  );
}

/** The same list over a page that has no room beside it. */
export function FloatingList({ ref, width, children }: { ref?: Ref<HTMLDivElement>; width: number; children: ReactNode }) {
  const presence = usePresenceProps();
  return <div ref={ref} {...presence} className="p-listsheet" data-floating="" style={{ '--w-list': `${width}px` } as CSSProperties}>{children}</div>;
}

/**
 * The window's bar over a page with a side list. The `tools` that the list is worked with stand at one place, whether it is open
 * or not. After them, or over the page where the list stands `beside` it, is what is open: its name, where it belongs, its menu,
 * and at the end its steps.
 */
export function ListBar({ ref, width, beside, tools, name, said, place, field, menu, steps, onRename }: {
  /** What is open, which goes with the page when the list opens and closes. */
  ref?: Ref<HTMLDivElement>;
  /** Of the list. */
  width: number;
  beside: boolean;
  tools: ReactNode;
  name: string;
  /** Nothing is open, so the name is only said. */
  said?: boolean;
  place?: string | undefined;
  /** Stands in the place of the name while it is changed. */
  field?: ReactNode;
  menu?: ReactNode;
  steps?: ReactNode;
  /** A second press on the name changes it. */
  onRename?(): void;
}) {
  return (
    <div className="p-listbar p-quiet">
      {tools}
      <div ref={ref} className="p-listbar__page" data-beside={beside || undefined} style={{ '--w-list': `${width}px` } as CSSProperties}>
        {field ? <div className="p-listbar__field">{field}</div> : <h1 {...(said ? unseen : { className: 'p-listbar__name', title: name })} onDoubleClick={onRename}>{name}</h1>}
        {place ? <span className="p-listbar__place">{place}</span> : null}
        {menu}
        {steps ? <div className="p-listbar__steps">{steps}</div> : null}
      </div>
    </div>
  );
}
