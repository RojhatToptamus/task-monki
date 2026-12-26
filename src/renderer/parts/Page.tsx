import { isValidElement, type ReactNode, type Ref } from 'react';
import { Pending } from './pending';
import { piece } from './piece';
import { Level } from './Section';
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
        {actions ? <div className="tm-pagehead__actions p-quiet">{actions}</div> : null}
      </div>
      {subtitle ? <p className="tm-pagehead__note">{subtitle}</p> : null}
      {children}
    </header>
  );
}

/**
 * What fills the window's sheet: its name, its tabs, one bar of tools, what is wrong with it, a list beside it, the content that
 * scrolls, and a foot that stays. `read` keeps the lines of long words short, as in a chat, `form` keeps a name near its control,
 * as in settings, and `work` stops where rows get too wide to follow. Beside a list with a name it has none: its first section
 * says what the person chose there.
 */
export function Page({ title, titleRef, subtitle, status, actions, tabs, panel, bar, notice, side, foot, width, busy, children }: {
  title?: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
  subtitle?: ReactNode;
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
  width?: 'read' | 'form' | 'work';
  /** Its content is still read. */
  busy?: boolean;
  children?: ReactNode;
}) {
  const under = isValidElement<{ title?: string }>(side) && Boolean(side.props.title);
  return (
    <main className="p-page" data-under={under || undefined} aria-busy={busy || undefined}>
      {side}
      <div className="p-page__main">
        {title ? <PageHead title={title} {...(titleRef ? { titleRef } : {})} subtitle={subtitle} status={status} actions={actions} /> : null}
        {tabs ? <div className="p-page__tabs p-quiet">{tabs}</div> : null}
        {bar ? <div className="p-page__bar p-quiet">{bar}</div> : null}
        <div className="p-page__notice">{notice}</div>
        <div className="p-page__body" data-width={width} {...(panel ? { id: panel.id, role: 'tabpanel', 'aria-labelledby': panel.tab } : {})}><StepSide.Provider value={width === 'read' ? 'end' : 'start'}><Level.Provider value={under ? 2 : 3}><div className="p-page__content">{children}</div></Level.Provider></StepSide.Provider></div>
        {foot ? <div className="p-page__foot" {...piece('sheet-foot')}>{foot}</div> : null}
      </div>
    </main>
  );
}
