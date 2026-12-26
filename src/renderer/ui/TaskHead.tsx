import type { ReactNode } from 'react';
import { Icon, type IconName } from '../parts/Icon';
import { FactLine, Line } from '../parts/Line';
import { Stages, statusGlyphFor } from '../parts/State';
import { Tabs } from '../parts/Tabs';
import { Text, type TextTone } from '../parts/Text';
import type { TaskLifecycleStep } from '../model/taskLifecycle';

export type DetailTab = 'agent' | 'overview' | 'review' | 'preview' | 'debug' | 'requests';

const TABS: ReadonlyArray<readonly [DetailTab, string]> = [['overview', 'Overview'], ['agent', 'Agent'], ['review', 'Review'], ['preview', 'Preview']];
const tabId = (tab: DetailTab) => `task-detail-tab-${tab}`;

/** What ties a tab of a task to what it shows. */
export const taskPanel = (tab: DetailTab) => ({ id: 'task-detail-panel', tab: tabId(tab) });

/**
 * The tabs of a task, the same while it is read and once it is. Requests stands on a shared task. Debug opens from the task's
 * menu and from its history, and stands here only while it is open.
 */
export function TaskTabs({ tab, requests = false, onSelect, children }: {
  tab: DetailTab;
  requests?: boolean;
  onSelect(tab: DetailTab): void;
  children?: ReactNode;
}) {
  const tabs = [...TABS, ...(requests ? [['requests', 'Requests'] as const] : []), ...(tab === 'debug' ? [['debug', 'Debug'] as const] : [])];
  return (
    <Line end={children}>
      <Tabs label="Task sections" value={tab} onChange={onSelect}
        options={tabs.map(([value, label]) => ({ value, label, id: tabId(value), panelId: 'task-detail-panel' }))} />
    </Line>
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
