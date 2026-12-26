import { createPortal } from 'react-dom';
import type { BoardTaskSummary } from '../../shared/contracts';
import { describeTaskLifecycle } from '../model/taskLifecycle';
import { ChatSkeleton } from './ChatSkeleton';
import { IconButton } from '../parts/IconButton';
import { Bone, RowsSkeleton, Skeleton } from '../parts/Skeleton';
import { taskPanel, TaskPlace, TaskStages, TaskTabs, type DetailTab } from './TaskHead';
import { Card } from '../parts/Card';
import { Columns } from '../parts/Columns';
import { Group } from '../parts/Group';
import { Page } from '../parts/Page';
import { TitleRow } from '../parts/Window';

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
    <Skeleton open>
      <Columns kind="aside">
        <Card title={<Bone size="medium" />} note={<Bone size="long" />} />
        <Group title={<Bone size="short" />}><RowsSkeleton /></Group>
      </Columns>
    </Skeleton>
  );
}

/**
 * A task's page while its task is read for the first time (DESIGN.md §6.6): its own head and tabs,
 * with what the lists already say of the task, then the first lines of the tab it opens on. Another
 * tab can be chosen meanwhile.
 */
export function TaskPageSkeleton({ tab = 'overview', listed, titlebarSlot, onTab }: {
  /** The tab the page opens on. */
  tab?: DetailTab | undefined;
  listed?: ListedTaskFacts | undefined;
  /** Where the page's title stands on a working tab, as on the page. */
  titlebarSlot?: HTMLElement | null | undefined;
  onTab?: ((tab: DetailTab) => void) | undefined;
}) {
  const reading = tab === 'overview' || tab === 'debug';
  return <>
    {!reading && titlebarSlot && listed ? createPortal(<TitleRow title={listed.task.title} />, titlebarSlot) : null}
    <Page busy {...(reading ? {
      titleScrolls: true, title: listed?.task.title ?? <Bone size="long" />,
      // The menu keeps its place, so a long title breaks where it will.
      actions: <IconButton icon="more" label="Task options" disabled />,
      about: listed ? <>
        <TaskStages steps={describeTaskLifecycle(listed.task)} />
        {listed.repository ? <TaskPlace icon="worktree" name={listed.repository} /> : null}
      </> : <Bone size="long" />
    } : { fills: true })} tabs={<TaskTabs tab={tab} onSelect={(next) => onTab?.(next)} />} panel={taskPanel(tab)}>
      {reading ? <OverviewSkeleton /> : <Skeleton>{tab === 'agent' ? <ChatSkeleton placeholder="Write a message" /> : null}</Skeleton>}
    </Page>
  </>;
}
