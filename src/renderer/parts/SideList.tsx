import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react';
import { DisclosureChevron } from './Disclosure';
import { usePresenceProps } from './presence';
import { PanelResizeHandle } from './resizeHandle';

/**
 * Where a person can go, from edge to edge beside a page: a name, a search or steps, and the places as a `List` of `Row`, in
 * `SideGroup`s where there are kinds of them. With a `foot` the places scroll between it and the head. A list of files is `wide`.
 */
export function SideList({ ref, label, title, tools, head, foot, scroller, wide, busy, panel, on, children }: {
  ref?: Ref<HTMLElement>;
  label: string;
  title?: string;
  /** What the list is worked with, on the first line of the window. */
  tools?: ReactNode;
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
      {tools ? <div className="p-sidelist__tools p-quiet">{tools}</div> : null}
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

/** Shows and hides the list, in the corner of the window after Forward, at one place whether it is open or not. */
export function ListStep({ children }: { children: ReactNode }) {
  return <div className="p-liststep">{children}</div>;
}
