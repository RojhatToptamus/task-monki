import type { BoardTaskSummary } from '../../shared/contracts';
import { ChatSkeleton } from './ChatSkeleton';
import { IconButton } from '../parts/IconButton';
import { Bone, RowsSkeleton, Skeleton } from '../parts/Skeleton';
import { opensOn, TaskWork, WorkDoor, type DetailTab } from './TaskHead';
import { Card } from '../parts/Card';
import { Page, TitleRow } from '../parts/Page';
import { useWorkLayout } from '../parts/Pane';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';

/** What the lists already say of a task, while its page reads the rest. */
export interface ListedTaskFacts {
  task: BoardTaskSummary;
  repository?: string;
}

/**
 * The Overview while the task is read: the lines that stand first in it. How far they go
 * is not known yet, so no panel is drawn around them; the panels come with their content.
 */
export function OverviewSkeleton() {
  return (
    <Skeleton open>
      <Stack gap="sections">
        <Card title={<Bone size="medium" />} note={<Bone size="long" />} />
        <Section title={<Bone size="short" />}><RowsSkeleton /></Section>
      </Stack>
    </Skeleton>
  );
}

/**
 * A task's page while its task is read for the first time (DESIGN.md §6.6): its name, its chat, and the view that stands beside
 * it, with the first lines of both. Another view can be chosen meanwhile.
 */
export function TaskPageSkeleton({ tab: chosen, task, title = task?.title, requests, onTab }: {
  /** The view the page opens on. */
  tab?: DetailTab | undefined;
  /** What is known of the task before it is read. */
  task?: Pick<BoardTaskSummary, 'title' | 'workflowPhase' | 'currentRunId'> | undefined;
  title?: string | undefined;
  requests?: boolean;
  onTab?: ((tab: DetailTab) => void) | undefined;
}) {
  const layout = useWorkLayout();
  const tab = chosen ?? opensOn(task, layout);
  const open = (next: DetailTab) => onTab?.(next);
  return <>
    <Page busy fills strip={<TitleRow title={title ?? ''} menu={<IconButton icon="more" label="Task options" disabled />}
      door={tab === 'agent' ? <WorkDoor open={false} onPress={() => open('overview')} /> : null} />}>
      <Skeleton><ChatSkeleton placeholder="Write a message" /></Skeleton>
    </Page>
    {tab === 'agent' ? null : (
      <TaskWork view={tab} {...(requests ? { requests } : {})} layout={layout} name={{ title: title ?? '' }} onView={open} onClose={() => open('agent')}>
        {tab === 'overview' || tab === 'debug' ? <OverviewSkeleton /> : null}
      </TaskWork>
    )}
  </>;
}
