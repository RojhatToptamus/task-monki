import { useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import type { AgentInteractionDecision, Board, InteractionRequestRecord, Repository } from '../../shared/contracts';
import { resolveBoardNavigationTarget } from '../model/boardKeyboardNavigation';
import { inboxInteractionDecisions } from '../model/inboxDecisions';
import { type TaskAttentionKind, type TaskAttentionTone } from '../model/taskAttention';
import {
  archivable,
  listColumn,
  listedAttention,
  listedCardVM,
  listInbox,
  listMixesLocations,
  listView,
  partArchived,
  runnerPlace,
  type ListedCardVM,
  type ListedTask,
  type RunnerPlaceVM
} from '../model/taskList';
import {
  BOARD_COLUMNS,
  selectTaskCardRepositoryIdentity,
  shouldShowInboxRepository,
  tasksSpanMultipleRepositories,
  type BoardColumnDef,
  type NavView,
  type TaskCardSource,
  type TaskCardVM
} from '../model/taskView';
import { Button } from '../parts/Button';
import { Icon, type IconName } from '../parts/Icon';
import { RunnerTag } from './RunnerTaskParts';
import { formatShortAge } from '../model/timeAgo';
import { pullRequestIcon } from './PullRequestIcon';
import { State } from '../parts/State';
import { Card } from '../parts/Card';
import { Columns } from '../parts/Columns';
import { Disclosure } from '../parts/Disclosure';
import { Line } from '../parts/Line';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';
import { inkOf } from './ink';
import { TaskActionsMenu } from './TaskActionsMenu';
import { HostContext } from './hostContext';
import { Bone, RowsSkeleton, Skeleton } from '../parts/Skeleton';
import type { HostClient } from '../api/hostClient';
import { Empty } from '../parts/Empty';
import { useTaskName } from './useTaskName';
import { BotWaitRow } from './bot/BotWaits';
import { useMinute } from './bot/useMinute';
import type { LocalBots } from '../model/bot/botInbox';

/** A task to open, and where it lives: this computer opens its own page, a runner the hub's view. */
export interface TaskTarget {
  id: string;
  hostId: string;
  location: ListedTask['location'];
}

/** What only a task on this computer offers from the list: its own records and its menu, against its host. */
export interface LocalListActions {
  host: HostClient;
  repositories: readonly Repository[];
  /** Its menu, while This computer can act on it. */
  onArchive?(id: string): void;
  /** Several at once, with one step back for all. `working`: those that stay, because an agent works on them. */
  onArchiveAll?(ids: string[], working: number): Promise<void>;
  onRequestDelete?(id: string): void;
  onRename?(id: string, title: string): Promise<unknown>;
}

const NO_REPOSITORIES: readonly Repository[] = [];

/** A card names its repository only where the list holds more than one. */
const spansRepositories = (items: readonly ListedTask[]) => tasksSpanMultipleRepositories(items.flatMap((item) => (item.location === 'LOCAL' ? [item.task] : [])));

function repositoryIdentity(item: ListedTask, repositoriesById: ReadonlyMap<string, Repository>, showRepository: boolean) {
  return item.location === 'LOCAL'
    ? selectTaskCardRepositoryIdentity(item.task.repositoryId, repositoriesById, showRepository)
    : {};
}

/** The board: the four phase lanes, each with the tasks of both locations it holds. */
export function TaskBoard({
  items: held,
  board,
  taskTitles,
  waitsAfter,
  whole = true,
  reading = false,
  empty,
  local,
  onSelect
}: {
  items: readonly ListedTask[];
  /** The saved view that shows. */
  board?: Board;
  taskTitles: ReadonlyMap<string, string>;
  /** The tasks of a bot that begin when another one is done, with the name of that one. */
  waitsAfter?: ReadonlyMap<string, string>;
  /** Its tasks are not read yet: each lane holds card bones (DESIGN.md §6.6). */
  reading?: boolean;
  /** It holds every task it lists: off while This computer's are missing, when its lanes count nothing. */
  whole?: boolean;
  /** What the first lane says while no lane holds a task, where the first task will appear. */
  empty?: ReactNode;
  local?: LocalListActions;
  onSelect(target: TaskTarget, trigger?: HTMLElement): void;
}) {
  const [activeTaskByColumn, setActiveTaskByColumn] = useState<Record<string, string>>({});
  const taskButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const repositoriesById = new Map((local?.repositories ?? NO_REPOSITORIES).map((repository) => [repository.id, repository]));
  // Those on their way to the archive leave at once; one that could not go comes back.
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const { items, archived } = partArchived(held, board);
  const cardsByColumn = BOARD_COLUMNS.map((column) => listColumn(items.filter((item) => !leaving.has(item.id)), column));
  const mixed = listMixesLocations(held);
  const showRepository = spansRepositories(held);
  const archiveAll = async ({ ids, working }: { ids: string[]; working: number }) => {
    setLeaving(new Set(ids));
    await local?.onArchiveAll?.(ids, working);
    setLeaving(new Set());
  };
  const vmOf = (item: ListedTask, column: BoardColumnDef) => waiting(listedCardVM(item, {
    columnKey: column.key,
    taskTitles,
    mixed,
    ...repositoryIdentity(item, repositoriesById, showRepository)
  }), waitsAfter);

  const moveFocus = (event: ReactKeyboardEvent<HTMLButtonElement>, columnIndex: number, taskIndex: number) => {
    const target = resolveBoardNavigationTarget(
      cardsByColumn.map((cards) => cards.map((task) => task.id)),
      columnIndex,
      taskIndex,
      event.key
    );
    if (!target) return;
    event.preventDefault();
    const targetColumn = BOARD_COLUMNS[target.columnIndex];
    const targetTask = cardsByColumn[target.columnIndex]?.[target.taskIndex];
    if (!targetColumn || !targetTask) return;
    setActiveTaskByColumn((current) => ({ ...current, [targetColumn.key]: targetTask.id }));
    window.requestAnimationFrame(() => taskButtonRefs.current.get(targetTask.id)?.focus());
  };

  return (
    <Columns>
      {BOARD_COLUMNS.map((column, columnIndex) => {
        const cards = cardsByColumn[columnIndex] ?? [];
        const activeTaskId = cards.some((task) => task.id === activeTaskByColumn[column.key])
          ? activeTaskByColumn[column.key]
          : cards[0]?.id;
        const finished = archivable(cards);
        return (
          <Section key={column.key} title={column.label} count={whole ? cards.length : undefined}
            steps={column.key === 'done' && local?.onArchiveAll && finished.ids.length > 1 ? <Button look="plain" onPress={() => void archiveAll(finished)}>Archive all</Button> : null}>
            <Stack gap="items">
              {columnIndex === 0 && whole && held.length === 0 ? empty : null}
              {/* A column that already holds cards counts them; a skeleton there would read as one more. */}
              {reading && cards.length === 0 ? <CardSkeleton /> : null}
              {cards.map((item, taskIndex) => (
                <TaskCard
                  key={item.id}
                  vm={vmOf(item, column)}
                  tabIndex={item.id === activeTaskId ? 0 : -1}
                  buttonRef={(button) => {
                    if (button) taskButtonRefs.current.set(item.id, button);
                    else taskButtonRefs.current.delete(item.id);
                  }}
                  onFocus={() => setActiveTaskByColumn((current) => ({ ...current, [column.key]: item.id }))}
                  onKeyDown={(event) => moveFocus(event, columnIndex, taskIndex)}
                  onSelect={(_id, trigger) => onSelect({ id: item.id, hostId: item.hostId, location: item.location }, trigger)}
                  {...(local ? { local } : {})}
                />
              ))}
              {column.key === 'done' && archived.length ? (
                <ArchivedTasks count={archived.length}>{() => <Stack gap="items">{taskCards(archived, (item) => ({ ...vmOf(item, column), showState: false }), onSelect, local)}</Stack>}</ArchivedTasks>
              ) : null}
            </Stack>
          </Section>
        );
      })}
    </Columns>
  );
}

/** What is archived, at the foot of what is done: one quiet line until the person opens it. The cards are drawn only then, and it says for them all that they are archived. */
function ArchivedTasks({ count, children }: { count: number; children(): ReactNode }) {
  const [open, setOpen] = useState(false);
  return <Disclosure label="Archived" end={<Text role="note">{count}</Text>} open={open} onToggle={setOpen}>{open ? children() : null}</Disclosure>;
}

function taskCards(items: readonly ListedTask[], vmOf: (item: ListedTask) => TaskCardVM, onSelect: (target: TaskTarget, trigger?: HTMLElement) => void, local: LocalListActions | undefined) {
  return items.map((item) => (
    <TaskCard key={item.id} vm={vmOf(item)} onSelect={(_id, trigger) => onSelect({ id: item.id, hostId: item.hostId, location: item.location }, trigger)} {...(local ? { local } : {})} />
  ));
}

/** A card while its task is not read: its title and one fact as bones. */
const CardSkeleton = () => <Card reading title={<Bone />} onOpen={() => undefined}><Text role="note"><Bone size="short" /></Text></Card>;

/** Running, In review or Done: the view's tasks of both locations as cards. */
export function TaskCardGrid({
  items,
  taskTitles,
  view,
  whole = true,
  reading = false,
  local,
  onSelect
}: {
  items: readonly ListedTask[];
  taskTitles: ReadonlyMap<string, string>;
  view: NavView;
  /** Its tasks are not read yet: the grid holds card bones (DESIGN.md §6.6). */
  reading?: boolean;
  /** It holds every task it lists: off while This computer's are missing, when nothing says it is empty. */
  whole?: boolean;
  local?: LocalListActions;
  onSelect(target: TaskTarget, trigger?: HTMLElement): void;
}) {
  const parted = partArchived(items);
  const shown = listView(parted.items, view);
  const archived = view === 'done' ? listView(parted.archived, view) : [];
  const showRepo = spansRepositories([...shown, ...archived]);
  const repositoriesById = new Map((local?.repositories ?? NO_REPOSITORIES).map((repository) => [repository.id, repository]));
  const mixed = listMixesLocations([...shown, ...archived]);
  const vmOf = (item: ListedTask) => listedCardVM(item, {
    showReviewCount: view === 'review',
    taskTitles,
    columnKey: view === 'active' ? 'progress' : view,
    mixed,
    ...repositoryIdentity(item, repositoriesById, showRepo)
  });
  return (<>
    {reading || shown.length ? (
      <Columns kind="grid">
        {reading ? <><CardSkeleton /><CardSkeleton /></> : taskCards(shown, vmOf, onSelect, local)}
      </Columns>
    ) : whole ? <Empty>Nothing here right now.</Empty> : null}
    {archived.length ? <ArchivedTasks count={archived.length}>{() => <Columns kind="grid">{taskCards(archived, (item) => ({ ...vmOf(item), showState: false }), onSelect, local)}</Columns>}</ArchivedTasks> : null}
  </>);
}

/**
 * One task as a card. A task on this computer carries its menu; a runner task's actions go through
 * the hub, on its page, so its card opens it and offers nothing else.
 */
export function TaskCard({
  vm,
  tabIndex = 0,
  buttonRef,
  onFocus,
  onKeyDown,
  onSelect,
  local: actions
}: {
  vm: TaskCardVM & { location?: ListedTask['location']; runner?: RunnerPlaceVM };
  tabIndex?: number;
  buttonRef?(button: HTMLButtonElement | null): void;
  onFocus?(): void;
  onKeyDown?(event: ReactKeyboardEvent<HTMLButtonElement>): void;
  onSelect(id: string, trigger?: HTMLElement): void;
  /** This computer's card actions, where the list offers them. */
  local?: Omit<LocalListActions, 'repositories'>;
}) {
  const open = useRef<HTMLButtonElement | null>(null);
  const name = useTaskName(vm.id, vm.title, vm.location === 'RUNNER' ? undefined : actions?.onRename, open);
  const menu = vm.location !== 'RUNNER' && actions?.onArchive && actions.onRequestDelete ? (
    <HostContext.Provider value={actions.host}>
      <TaskActionsMenu
        taskId={vm.id}
        title={name.title}
        onRename={name.onRename}
        archived={vm.archived}
        openTarget={{ type: 'repository', repositoryId: vm.repositoryId }}
        onArchive={actions.onArchive}
        onRequestDelete={actions.onRequestDelete}
      />
    </HostContext.Provider>
  ) : null;
  const pullRequest = vm.pullRequest;
  return (
    <Card title={name.title} label={name.title} field={name.field(true)} menu={menu}
      place={vm.runner ? <RunnerTag name={vm.runner.name} {...(vm.runner.state ? { state: vm.runner.state } : {})} /> : vm.meta}
      state={vm.showState ? <State tone={vm.stateInFlight && vm.stateTone === 'neutral' ? 'info' : inkOf(vm.stateTone)}>{vm.stateLabel}</State> : null}
      pressRef={(button) => { open.current = button; buttonRef?.(button); }} press={{ 'data-task-id': vm.id, tabIndex, onFocus, onKeyDown }}
      onOpen={(press) => onSelect(vm.id, press)}>
      {vm.lineage ? <Line><Icon name="branch" size={13} /><Text role="note" lines={1}>{vm.lineage}</Text></Line> : null}
      {vm.findings ? <Text role="note">{vm.findings}</Text> : null}
      {/* GitHub's convention: the sign carries the state, the number names it. */}
      {pullRequest ? (
        <Line>
          <Icon name={pullRequestIcon(pullRequest.state)} size={13} label={pullRequest.state} />
          <Text role="note">{pullRequest.label}</Text>
          {pullRequest.note ? <Text role="note" lines={1}>{pullRequest.note}</Text> : null}
        </Line>
      ) : null}
    </Card>
  );
}

function activeInteractionForTask(
  interactionRequests: readonly InteractionRequestRecord[],
  taskId: string
): InteractionRequestRecord | undefined {
  return interactionRequests
    .filter((interaction) => interaction.taskId === taskId && ['PENDING', 'RESPONDING'].includes(interaction.status))
    .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt))[0];
}

/** A task that waits for another one says so in the place of its state. */
function waiting(vm: ListedCardVM, waitsAfter: ReadonlyMap<string, string> | undefined): ListedCardVM {
  const after = waitsAfter?.get(vm.id);
  return after === undefined ? vm : { ...vm, stateLabel: `After ${after}`, stateTone: 'neutral', showState: true };
}

/** How many tasks wait on the person, wherever they live. */
export function inboxSubtitle(items: readonly ListedTask[], personId: string | undefined, bots?: LocalBots): string | undefined {
  const waiting = listInbox(items, personId, bots).length + (bots?.waits.length ?? 0);
  return waiting > 0 ? `${waiting} waiting on you` : undefined;
}

/** A Runner task's place in an Inbox row, as its card names it. */
function runnerTagOf(place: RunnerPlaceVM | undefined): ReactNode {
  return place ? <RunnerTag name={place.name} {...(place.state ? { state: place.state } : {})} /> : undefined;
}

/** The Inbox while its tasks are read, in its own list's place. */
export function InboxSkeleton() {
  return <Skeleton><Card reading><RowsSkeleton lines={2} /></Card></Skeleton>;
}

/**
 * What waits on the person, in both locations. A plain command approval on this computer is
 * answerable in place; a runner task's request is answered on its page, through the hub, by its
 * driver holding the wheel, so its row opens it.
 */
export function TaskInbox({
  items,
  personId,
  local,
  bots,
  interactionRequests = [],
  onSelect,
  onRespondToInteraction
}: {
  items: readonly ListedTask[];
  personId: string | undefined;
  local?: Pick<LocalListActions, 'repositories' | 'host'>;
  /** What its bots ask, before the tasks. */
  bots?: LocalBots;
  interactionRequests?: readonly InteractionRequestRecord[];
  onSelect(target: TaskTarget, trigger?: HTMLElement): void;
  onRespondToInteraction?(interaction: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
}) {
  const decisions = listInbox(items, personId, bots);
  const waits = local && bots ? bots.waits : [];
  const now = useMinute();
  const repositories = local?.repositories ?? NO_REPOSITORIES;
  const repositoryNames = new Map(repositories.map((repository) => [repository.id, repository.name]));
  const localDecisions = decisions.flatMap((item) => (item.location === 'LOCAL' ? [item.task as TaskCardSource] : []));
  const showRepository = shouldShowInboxRepository(localDecisions, [...repositories]);
  const mixed = listMixesLocations(decisions);

  return (
    decisions.length + waits.length === 0 ? <Empty>Nothing is waiting on you.</Empty> : (
      <Card>
        <List asks label="Waiting on you">
          {waits.map((wait) => <BotWaitRow key={wait.key} client={local!.host} wait={wait} now={now} onOpen={bots!.open} />)}
          {decisions.map((item) => (
            <InboxRow
              key={item.id}
              item={item}
              personId={personId}
              place={item.location === 'LOCAL'
                ? (showRepository || mixed ? repositoryNames.get(item.task.repositoryId) ?? 'Missing project' : undefined)
                : runnerTagOf(runnerPlace(item.task, mixed))}
              interaction={item.location === 'LOCAL' ? activeInteractionForTask(interactionRequests, item.id) : undefined}
              onSelect={onSelect}
              onRespondToInteraction={onRespondToInteraction}
            />
          ))}
        </List>
      </Card>
    )
  );
}

const ATTENTION_ICONS: Record<TaskAttentionKind, IconName> = {
  approval: 'permission',
  // It is answered in the task's chat.
  question: 'chats',
  // A teammate's request, raised for the driver: not the agent's own question.
  request: 'person',
  failure: 'failed',
  checkout: 'worktree',
  git: 'branch',
  review: 'review',
  delivery: 'pull-request',
  finish: 'done'
};

const INKS: Record<TaskAttentionTone, 'waiting' | 'failed' | 'quiet'> = { warning: 'waiting', error: 'failed', info: 'quiet' };

/**
 * One task waiting on the person: what it needs, then the task. The whole row opens it; a plain
 * command approval on this computer is answerable in place. `place` is the repository, or the runner,
 * when it tells tasks apart.
 */
export function InboxRow({
  item,
  personId,
  place,
  interaction,
  onSelect,
  onRespondToInteraction
}: {
  item: ListedTask;
  personId?: string;
  place?: ReactNode;
  interaction?: InteractionRequestRecord;
  onSelect(target: TaskTarget, trigger?: HTMLElement): void;
  onRespondToInteraction?(interaction: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const subjectId = useId();
  const attention = listedAttention(item, personId);
  // Inline decisions come straight from the interaction's allowed actions, so
  // answering here drives the same handler the detail page uses.
  const inline = interaction && onRespondToInteraction ? inboxInteractionDecisions(interaction) : {};
  if (!attention) return null;
  const updatedAt = item.location === 'LOCAL' ? item.task.updatedAt : undefined;
  const age = updatedAt ? formatShortAge(updatedAt) : undefined;
  const respond = async (decision: AgentInteractionDecision) => {
    if (!interaction || busy || !onRespondToInteraction) return;
    setBusy(true);
    try {
      await onRespondToInteraction(interaction, decision);
    } catch {
      // The app shell surfaces the error and keeps the row so the user retries.
    } finally {
      setBusy(false);
    }
  };

  return (
    <Row
      label={`Open ${item.task.title}`}
      and={{ 'data-task-id': item.id }}
      onPress={(press) => onSelect({ id: item.id, hostId: item.hostId, location: item.location }, press)}
      lead={<Icon name={ATTENTION_ICONS[attention.kind]} tone={INKS[attention.tone]} />}
      name={item.task.title}
      note={(
        <Line>
          <Text role="note" tone={INKS[attention.tone]}>{attention.label}</Text>
          {inline.subject ? <Text role="code" tone="soft" lines={1} id={subjectId}>{inline.subject}</Text>
            : inline.question ? <Text role="note" lines={1}>{inline.question.text}</Text>
              : attention.detail ? <Text role="note" lines={1}>{attention.detail}</Text> : null}
          {inline.question && inline.question.more > 0 ? <Text role="note">{inline.question.more} more question{inline.question.more === 1 ? '' : 's'}</Text> : null}
        </Line>
      )}
      steps={<>
        {/* Same order as the Agent tab: refusal first, the default beside it. */}
        {inline.deny ? <Button describedBy={inline.subject ? subjectId : undefined} disabled={busy} onPress={() => void respond(inline.deny!.decision)}>{inline.deny.label}</Button> : null}
        {inline.approve ? <Button look="main" describedBy={inline.subject ? subjectId : undefined} disabled={busy} onPress={() => void respond(inline.approve!.decision)}>{inline.approve.label}</Button> : null}
        {place ? <Text role="note" lines={1}>{place}</Text> : null}
        {age && updatedAt ? <Text role="note" title={new Date(updatedAt).toLocaleString()}>{age}</Text> : null}
      </>}
    />
  );
}
