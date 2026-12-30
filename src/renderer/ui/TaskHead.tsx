import { useRef, type ReactNode, type Ref } from 'react';
import { Icon, type IconName } from '../parts/Icon';
import { FactLine, Line } from '../parts/Line';
import { IconButton } from '../parts/IconButton';
import { DockedPane, Pane, resizeSheet, type SheetLayout, type SheetName } from '../parts/Pane';
import { shortcut } from '../parts/shortcut';
import { Stages, statusGlyphFor } from '../parts/State';
import { Tabs } from '../parts/Tabs';
import { Text, type TextTone } from '../parts/Text';
import { ExpandToggle, isExpandShortcut } from './ExpandToggle';
import type { TaskLifecycleStep } from '../model/taskLifecycle';
import type { Task } from '../../shared/contracts';

/** What stands beside the chat of a task. `agent` is the chat alone. */
export type DetailTab = 'agent' | 'overview' | 'review' | 'preview' | 'debug' | 'requests';
export type WorkView = Exclude<DetailTab, 'agent'>;

/**
 * What a task opens on. Beside the chat stands the Overview. In a window for one of them, a task whose
 * work did not begin opens on what it asks for, with the step that starts it.
 */
export function opensOn(task: Pick<Task, 'workflowPhase' | 'currentRunId'> | undefined, layout: Pick<SheetLayout, 'docked'>): DetailTab {
  return !layout.docked && !task?.currentRunId && (task?.workflowPhase === 'BACKLOG' || task?.workflowPhase === 'READY') ? 'agent' : 'overview';
}

const VIEWS: ReadonlyArray<readonly [WorkView, string]> = [['overview', 'Overview'], ['review', 'Review'], ['preview', 'Preview']];
const PANEL = 'task-work';
const viewId = (view: WorkView) => `task-view-${view}`;

/** Shows the work beside the chat and puts it away, at one place of the window: the end of its first line. */
export function WorkDoor({ ref, open, onPress }: { ref?: Ref<HTMLButtonElement>; open: boolean; onPress(): void }) {
  return <IconButton {...(ref ? { ref } : {})} icon="panel" label={open ? 'Hide the work' : 'Show the work'} shortcut={WORK_SHORTCUT} opens={open} onPress={onPress} />;
}
const WORK_SHORTCUT = shortcut('B', { shift: true });
/** ⇧⌘B (Ctrl+Shift+B). */
export const isWorkShortcut = (event: KeyboardEvent) => (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'b';

/**
 * The work of a task on its own sheet: Overview, Review and Preview, the same while the task is read and once it is. Requests stands
 * on a shared task. Debug opens from the task's menu and from its history, and stands here only while it is open. It lies beside
 * the chat, or over it: because the person wants the room, or because the window has none for both. Then it has the task's `name`.
 */
export function TaskWork({ view, requests = false, layout, whole = false, name, shut, notice, steps, fills, over, onView, onWhole, onClose, children }: {
  view: WorkView;
  requests?: boolean;
  layout: SheetLayout;
  whole?: boolean;
  name?: SheetName;
  /** The step in its head that puts it away. */
  shut?: Ref<HTMLButtonElement>;
  notice?: ReactNode;
  steps?: ReactNode;
  /** What it shows takes the whole of its room, and scrolls in itself. */
  fills?: boolean;
  /** What lies over all of it, such as a side chat in a narrow window. */
  over?: ReactNode;
  onView(view: WorkView): void;
  onWhole?(whole: boolean): void;
  onClose(): void;
  children: ReactNode;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const covers = whole || !layout.docked;
  const views = [...VIEWS, ...(requests ? [['requests', 'Requests'] as const] : []), ...(view === 'debug' ? [['debug', 'Debug'] as const] : [])];
  const resize = onWhole && layout.docked ? (animate: boolean) => resizeSheet(sheet.current, () => onWhole(!whole), animate) : undefined;
  return (
    <DockedPane ref={sheet} layout={layout} covers={covers} label="the work">
      <Pane label="The work" name={covers ? name : undefined} fills={fills} panel={{ id: PANEL, tab: viewId(view) }} notice={notice}
        onKeyDown={(event) => {
          if (!resize || event.defaultPrevented || !isExpandShortcut(event)) return;
          event.preventDefault();
          resize(false);
        }}
        views={<Tabs label="The work" value={view} onChange={onView} options={views.map(([value, label]) => ({ value, label, id: viewId(value), panelId: PANEL }))} />}
        steps={<>
          {steps}
          {resize ? <ExpandToggle expanded={whole} onToggle={resize} subject="the work" /> : null}
          <WorkDoor ref={shut} open onPress={onClose} />
        </>}>
        {children}
      </Pane>
      {over}
    </DockedPane>
  );
}

/** The way of a task through the lanes of the board. Its stage has a sign only where the task needs the person, failed or is being worked on. */
export function TaskStages({ steps }: { steps: readonly TaskLifecycleStep[] }) {
  return <Stages label="Lifecycle" stages={steps.map(({ key, label, state, status, inFlight }) => ({
    key, label, state, ...(status ? { said: status.label, glyph: statusGlyphFor(status.tone, Boolean(inFlight)) } : {})
  }))} />;
}

/** One place that a task belongs to, after its stages: its repository, its branch, its runner. `states` say what is unusual about it. */
export function TaskPlace({ id, icon, label, name, code, states = [] }: {
  id?: string | undefined;
  icon: IconName;
  label?: string;
  name: string;
  code?: boolean;
  states?: ReadonlyArray<{ text: string; tone?: TextTone }>;
}) {
  return (
    <Line>
      <Icon name={icon} size={13} {...(label ? { label } : {})} />
      <Text id={id} role={code ? 'code' : 'note'} tone="quiet" lines={1} title={name}>
        <FactLine facts={[name, ...states.map((state) => (state.tone ? <Text tone={state.tone}>{state.text}</Text> : state.text))]} />
      </Text>
    </Line>
  );
}
