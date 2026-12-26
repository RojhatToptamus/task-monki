import type { ReactNode, Ref } from 'react';
import { Pending } from './pending';
import { piece } from './piece';
import { StepSide } from './steps';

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

/**
 * What fills the window's sheet: its name, its tabs, one bar of tools, a list beside it, the content that scrolls, and a foot
 * that stays. `read` keeps the lines of long words short, as in a chat, and `work` stops where rows get too wide to follow.
 */
export function Page({ title, titleRef, subtitle, status, actions, tabs, bar, side, foot, width, children }: {
  title?: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
  subtitle?: ReactNode;
  status?: string;
  actions?: ReactNode;
  tabs?: ReactNode;
  bar?: ReactNode;
  side?: ReactNode;
  foot?: ReactNode;
  width?: 'read' | 'work';
  children: ReactNode;
}) {
  return (
    <main className="p-page">
      {side}
      <div className="p-page__main">
        {title ? <PageHead title={title} {...(titleRef ? { titleRef } : {})} subtitle={subtitle} status={status} actions={actions} /> : null}
        {tabs ? <div className="p-page__tabs">{tabs}</div> : null}
        {bar ? <div className="p-page__bar p-quiet">{bar}</div> : null}
        <div className="p-page__body" data-width={width}><StepSide.Provider value={width === 'read' ? 'end' : 'start'}><div className="p-page__content">{children}</div></StepSide.Provider></div>
        {foot ? <div className="p-page__foot" {...piece('sheet-foot')}>{foot}</div> : null}
      </div>
    </main>
  );
}
