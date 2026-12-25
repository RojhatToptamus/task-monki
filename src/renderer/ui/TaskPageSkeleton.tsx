import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';
import type { BoardTaskSummary } from '../../shared/contracts';
import { describeTaskLifecycle } from '../model/taskLifecycle';
import { ComposerSkeleton, ConversationSkeleton } from './ChatSkeleton';
import { Bone, RowsSkeleton, Skeleton } from './Skeleton';
import { TaskMasthead, TaskNav, TaskRepository, type DetailTab } from './TaskHead';
import { TaskLifecycleTrack } from './TaskLifecycleTrack';
import { OverviewSection } from './TaskOverview';

/** What the lists already say of a task, while its page reads the rest. */
export interface ListedTaskFacts {
  task: BoardTaskSummary;
  repository?: string;
}

/**
 * The Overview while the task is read: the lines that stand first in each column. How far they go
 * is not known yet, so no panel is drawn around them; the panels come with their content.
 */
export function OverviewSkeleton() {
  return (
    <div className="tm-overview" aria-hidden="true">
      <div className="tm-overview__main">
        <div className="tm-slot tm-unframed"><div className="tm-slot__head">
          <h3 className="tm-slot__headline"><Bone size="medium" /></h3>
          <p className="tm-slot__detail"><Bone size="long" /></p>
        </div></div>
      </div>
      <div className="tm-overview__side">
        <OverviewSection title={<Bone size="short" />} inset className="tm-unframed"><div className="tm-props"><RowsSkeleton row="tm-props__row" /></div></OverviewSection>
      </div>
    </div>
  );
}

/** The Agent tab while the task is read: its conversation and its composer, in the session's own columns. */
function AgentSkeleton() {
  return (
    <section className="tm-agent-session" aria-hidden="true">
      <div className="tm-conversation tm-agent-session__conversation">
        <div className="tm-conversation__viewport"><div className="tm-conversation__content">
          <div className="tm-agent-session__column"><ConversationSkeleton /></div>
        </div></div>
      </div>
      <div className="tm-agent-session__dock"><div className="tm-agent-session__footer"><ComposerSkeleton /></div></div>
    </section>
  );
}

/**
 * A task's page while its task is read for the first time (DESIGN.md §6.6): its own head and tabs,
 * with what the lists already say of the task, then the first lines of the tab it opens on.
 */
export function TaskPageSkeleton({ tab = 'overview', listed, titlebarSlot }: {
  /** The tab the page opens on. */
  tab?: DetailTab | undefined;
  listed?: ListedTaskFacts | undefined;
  /** Where the page's title stands on a working tab, as on the page. */
  titlebarSlot?: HTMLElement | null | undefined;
}) {
  const reading = tab === 'overview' || tab === 'debug';
  return (
    <main className={`tm-detail tm-detail--${tab}`} aria-busy="true" aria-label="Loading task">
      {!reading && titlebarSlot && listed ? createPortal(
        <div className="tm-titlebar__task" data-visible="" data-instant=""><h1 className="tm-titlebar__title">{listed.task.title}</h1></div>, titlebarSlot
      ) : null}
      <Skeleton>
        <div className="tm-detail__chrome">
          {reading ? (
            <TaskMasthead title={listed?.task.title ?? <Bone size="long" />}
              // The menu keeps its place, so a long title breaks where it will.
              actions={<button type="button" className="tm-iconbtn" disabled aria-hidden="true"><MoreHorizontal size={16} /></button>}
              context={<>
                {listed ? <TaskLifecycleTrack steps={describeTaskLifecycle(listed.task)} /> : <div className="tm-lifecycle" aria-hidden="true"><Bone size="long" /></div>}
                {listed?.repository ? <div className="tm-detail__meta"><TaskRepository name={listed.repository} /></div> : null}
              </>} />
          ) : null}
          <TaskNav tab={tab} inert onSelect={() => undefined} />
        </div>
        <div className={`tm-detail__body${reading ? '' : ' tm-detail__body--pane'}`}>
          {reading ? <OverviewSkeleton /> : tab === 'agent' ? <AgentSkeleton /> : null}
        </div>
      </Skeleton>
    </main>
  );
}
