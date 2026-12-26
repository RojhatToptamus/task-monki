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
