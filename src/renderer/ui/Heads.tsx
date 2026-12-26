import type { ReactNode, Ref } from 'react';
import { Pending } from './pending';

/**
 * A page's head (DESIGN.md §10): its title, what stands at the end of its line, and under it one quiet line or what the
 * page puts there. What is happening to the page (This computer starting) stands on the title's line, so nothing below it
 * moves, and shows only once the wait passes the pending delay (§6.3, §6.5).
 */
export function PageHead({ title, titleRef, subtitle, status, actions, inert, children }: {
  title: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
  subtitle?: ReactNode;
  status?: string | undefined;
  actions?: ReactNode;
  /** A dialog holds the page still. */
  inert?: boolean;
  children?: ReactNode;
}) {
  return (
    <header className="tm-pagehead" inert={inert ? true : undefined} aria-hidden={inert ? true : undefined}>
      <div className="tm-pagehead__line">
        <h1 ref={titleRef} tabIndex={titleRef ? -1 : undefined}>{title}</h1>
        {status ? <Pending><span className="tm-pagehead__note" role="status">{status}</span></Pending> : null}
        {actions ? <div className="tm-pagehead__actions">{actions}</div> : null}
      </div>
      {subtitle ? <p className="tm-pagehead__note">{subtitle}</p> : null}
      {children}
    </header>
  );
}

/** The head of a panel beside a page or over it: its name, and at its end the buttons that change the panel. It is as high as the page's tabs, so their lines meet. */
export function PanelHead({ title, id, children }: { title: ReactNode; id?: string; children?: ReactNode }) {
  return <header className="tm-panelhead"><h2 id={id}>{title}</h2><span className="tm-panelhead__actions">{children}</span></header>;
}

/** The name of a group on a page, and at the end of its line a fact or the one step it has. It is as high with a step as without one. */
export function SectionHead({ title, id, children }: { title: ReactNode; id?: string; children?: ReactNode }) {
  return <div className="tm-sectionhead"><h3 id={id}>{title}</h3>{children}</div>;
}
