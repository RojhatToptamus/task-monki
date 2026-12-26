import { createContext, useContext, type ReactNode } from 'react';
import type { DomainEvent } from '../../shared/contracts';
import type {
  TaskActivityEvidence,
  TaskActivityItem,
  TaskActivityViewModel
} from '../model/taskActivity';
import { summarizeEvent } from '../model/eventSummary';
import { Button } from '../parts/Button';
import { Disclosure } from '../parts/Disclosure';
import { Empty } from '../parts/Empty';
import { Fact, Facts } from '../parts/Facts';
import { Group } from '../parts/Group';
import { Link } from '../parts/Link';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';

type PersonNamer = (person: NonNullable<TaskActivityItem['person']>) => string;

interface TaskActivityPanelProps {
  view: TaskActivityViewModel;
  variant: 'overview' | 'debug';
  rawEvents?: DomainEvent[];
  /** The Overview shows every entry, not the latest alone. */
  whole?: boolean;
  /** Given while there is more, or less, to show. */
  onToggleWhole?: (() => void) | undefined;
  /** Names the person an entry was, where the page knows people: a Runner task's, "You" for the reader. */
  nameOf?: PersonNamer;
}

const PersonNames = createContext<PersonNamer | undefined>(undefined);

export function TaskActivityPanel({
  view,
  variant,
  rawEvents = [],
  whole = false,
  onToggleWhole,
  nameOf
}: TaskActivityPanelProps) {
  return (
    <PersonNames.Provider value={nameOf}>
      {variant === 'overview'
        ? <OverviewTaskActivity view={view} whole={whole} onToggleWhole={onToggleWhole} />
        : <DebugTaskActivity view={view} rawEvents={rawEvents} />}
    </PersonNames.Provider>
  );
}

/** Who recorded an entry: the person, where the page names people and the host verified who acted. */
function Actor({ item }: { item: TaskActivityItem }) {
  const nameOf = useContext(PersonNames);
  return item.person && nameOf ? nameOf(item.person) : item.actor;
}

/** One entry: what happened, who recorded it, and when. */
function Entry({ item, when, children }: { item: TaskActivityItem; when: 'time' | 'label'; children?: ReactNode }) {
  const timestamp = formatTaskActivityTimestamp(item.at);
  return <Row name={item.title} note={<Actor item={item} />} end={<Text role="note" title={timestamp.full}>{timestamp[when]}</Text>}>{children}</Row>;
}

/**
 * The Overview's History: the latest consequential entries, or all of them, in order, each as
 * what happened, when, and who recorded it, with the date stated once per day.
 * The evidence behind each entry, and the raw audit, stay in the full ledger in
 * Debug, so the Overview never repeats what its step card already says.
 */
function OverviewTaskActivity({ view, whole, onToggleWhole }: {
  view: TaskActivityViewModel;
  whole: boolean;
  onToggleWhole?: (() => void) | undefined;
}) {
  if (!view.items.length) return null;
  return (
    <Group title="History" steps={onToggleWhole ? <Button opens={whole} onPress={onToggleWhole}>{whole ? 'Show less' : 'Full history'}</Button> : undefined}>
      <Stack gap="items">
        {daysOf(view.items).map((day) => (
          <Stack key={day.key} gap="lines">
            <Text role="note">{day.label}</Text>
            <List ordered label={day.label}>{day.items.map((item) => <Entry key={item.id} item={item} when="time" />)}</List>
          </Stack>
        ))}
      </Stack>
    </Group>
  );
}

/** Entries by local day, each day once. */
function daysOf(items: TaskActivityItem[]) {
  const days: { key: string; label: string; items: TaskActivityItem[] }[] = [];
  for (const item of items) {
    const { date, day: label } = formatTaskActivityTimestamp(item.at);
    const day = days.at(-1);
    if (day?.key === date) day.items.push(item);
    else days.push({ key: date, label, items: [item] });
  }
  return days;
}

function DebugTaskActivity({ view, rawEvents }: { view: TaskActivityViewModel; rawEvents: DomainEvent[] }) {
  return (
    <Group title="Task activity" steps={<Text role="note">{view.totalCount} key events</Text>}>
      {view.items.length ? (
        <List ordered>
          {view.items.map((item) => <Entry key={item.id} item={item} when="label">{item.evidence ? <TimelineEvidence evidence={item.evidence} /> : null}</Entry>)}
        </List>
      ) : <Empty size="sm">No key activity yet</Empty>}
      {rawEvents.length > view.totalCount ? <RawEventAudit events={rawEvents} /> : null}
    </Group>
  );
}

function TimelineEvidence({ evidence }: { evidence: TaskActivityEvidence }) {
  if (!evidence.rows?.length) return <Text role="note">{evidence.summary}</Text>;
  return (
    <Disclosure label={evidence.summary}>
      <Facts wraps>
        {evidence.rows.map((row, index) => (
          <Fact key={`${row.label}:${index}`} label={row.href ? <Link href={row.href}>{row.label}</Link> : row.label}>{row.value}</Fact>
        ))}
      </Facts>
    </Disclosure>
  );
}

function RawEventAudit({ events }: { events: DomainEvent[] }) {
  const sortedEvents = events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => compareTimeAscending(a.event.receivedAt, b.event.receivedAt) || a.index - b.index);
  return (
    <Disclosure label="Full event audit" end={`${events.length} events`}>
      <List ordered>
        {sortedEvents.map(({ event }) => {
          const summary = summarizeEvent(event);
          const timestamp = formatTaskActivityTimestamp(event.receivedAt);
          return <Row key={event.id} name={summary.label} note={summary.detail} end={<Text role="note" title={`${event.type}, ${timestamp.full}`}>{timestamp.time}</Text>} />;
        })}
      </List>
    </Disclosure>
  );
}

export interface TaskActivityTimestamp {
  date: string;
  /** The day alone, e.g. "Jul 2", with the year when it is not this year. */
  day: string;
  time: string;
  full: string;
  /** Compact but absolute, e.g. "Jul 2, 10:05 AM" in the system clock format; never relative to now. */
  label: string;
}

// Every time in the app follows the system clock format, as conversation times do.
const ACTIVITY_TIME_FORMAT = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

const ACTIVITY_DAY_FORMAT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

const ACTIVITY_DAY_FORMAT_WITH_YEAR = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

const ACTIVITY_LABEL_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
});

const ACTIVITY_LABEL_FORMAT_WITH_YEAR = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
});

export function formatTaskActivityTimestamp(value: string): TaskActivityTimestamp {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return {
      date: 'Unknown',
      day: 'Unknown date',
      time: '',
      full: 'Unknown time',
      label: 'Unknown time'
    };
  }
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const dateLabel = `${year}-${month}-${day}`;
  const timeLabel = ACTIVITY_TIME_FORMAT.format(date);
  const thisYear = year === new Date().getFullYear();
  const label = (thisYear ? ACTIVITY_LABEL_FORMAT : ACTIVITY_LABEL_FORMAT_WITH_YEAR).format(date);
  return {
    date: dateLabel,
    day: (thisYear ? ACTIVITY_DAY_FORMAT : ACTIVITY_DAY_FORMAT_WITH_YEAR).format(date),
    time: timeLabel,
    full: `${dateLabel} ${timeLabel}`,
    label
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function compareTimeAscending(a: string, b: string): number {
  return timeValue(a) - timeValue(b);
}

function timeValue(value: string): number {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}
