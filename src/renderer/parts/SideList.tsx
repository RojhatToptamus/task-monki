import type { ReactNode, Ref } from 'react';
import { DisclosureChevron } from './Disclosure';

/**
 * Where a person can go, from edge to edge beside a page: a name, a search or steps, and the places as a `List` of `Row`, in
 * `SideGroup`s where there are kinds of them. With a `foot` the places scroll between it and the head. A list of files is `wide`.
 */
export function SideList({ label, title, head, foot, scroller, wide, busy, panel, children }: {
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
  children: ReactNode;
}) {
  return (
    <nav className="p-sidelist" data-wide={wide || undefined} aria-label={label}>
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
