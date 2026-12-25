import type { ReactNode, Ref } from 'react';
import { FolderGit2 } from 'lucide-react';
import { AccessibleTab } from './AccessibleTabs';

export type DetailTab = 'agent' | 'overview' | 'review' | 'preview' | 'debug' | 'requests';

/**
 * The task page's head and tab bar, the same elements while the task is read and once it is: what
 * the lists already say of the task stands from the first frame, and the rest comes beside it.
 */
export function TaskMasthead({ title, titleRef, actions, context, after, inert }: {
  title: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
  actions?: ReactNode;
  context?: ReactNode;
  after?: ReactNode;
  /** A dialog holds the page still. */
  inert?: boolean;
}) {
  return (
    <div className="tm-detail__masthead" inert={inert ? true : undefined} aria-hidden={inert ? true : undefined}>
      <div className="tm-detail__row">
        <h1 ref={titleRef} className="tm-detail__title" tabIndex={-1}>{title}</h1>
        {actions ? <div className="tm-detail__titleactions">{actions}</div> : null}
      </div>
      {context ? <div className="tm-detail__context">{context}</div> : null}
      {after}
    </div>
  );
}

/** The repository's name after the lifecycle, with what follows it. */
export function TaskRepository({ name, state }: { name: string; state?: string | undefined }) {
  return (
    <span className="tm-detail__repo">
      <FolderGit2 size={13} aria-hidden="true" />
      <span>{name}</span>
      {state ? <span className="tm-detail__repostate">{state}</span> : null}
    </span>
  );
}

const TABS: ReadonlyArray<readonly [DetailTab, string]> = [['overview', 'Overview'], ['agent', 'Agent'], ['review', 'Review'], ['preview', 'Preview']];

/** Requests stands on a shared task; Debug opens from the task menu and History, and joins the bar only while open. */
export function TaskNav({ tab, requests = false, onSelect, inert, children }: {
  tab: DetailTab;
  requests?: boolean;
  onSelect(tab: DetailTab): void;
  inert?: boolean;
  children?: ReactNode;
}) {
  const tabs = [...TABS, ...(requests ? [['requests', 'Requests'] as const] : []), ...(tab === 'debug' ? [['debug', 'Debug'] as const] : [])];
  return (
    <div className="tm-detail__nav" inert={inert ? true : undefined} aria-hidden={inert ? true : undefined}>
      <div className="tm-tabs" role="tablist" aria-label="Task sections">
        {tabs.map(([key, label]) => (
          <AccessibleTab key={key} id={`task-detail-tab-${key}`} panelId="task-detail-panel" label={label}
            selected={tab === key} onSelect={() => onSelect(key)} />
        ))}
      </div>
      {children}
    </div>
  );
}
