import type { ReactNode } from 'react';
import { Pending } from './pending';

/**
 * A page's head: its title, and one quiet line under it where the page has one. What is happening
 * to the page (This computer starting) stands on the title's line, so nothing below it moves, and
 * shows only once the wait passes the pending delay (DESIGN.md 6.3, 6.5).
 */
export function PageHead({ title, subtitle, status }: { title: string; subtitle?: ReactNode; status?: string | undefined }) {
  return (
    <div className="tm-main__head">
      <div className="tm-main__head-copy">
        <h1 className="tm-main__title">{title}</h1>
        {subtitle ? <span className="tm-main__subtitle">{subtitle}</span> : null}
      </div>
      {status ? <HeadStatus status={status} /> : null}
    </div>
  );
}

export function HeadStatus({ status }: { status: string }) {
  return <Pending><span className="tm-main__head-status" role="status">{status}</span></Pending>;
}
