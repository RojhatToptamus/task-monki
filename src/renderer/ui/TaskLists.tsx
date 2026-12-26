import { useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import type { AgentInteractionDecision, InteractionRequestRecord, Repository } from '../../shared/contracts';
import { resolveBoardNavigationTarget } from '../model/boardKeyboardNavigation';
import { inboxInteractionDecisions } from '../model/inboxDecisions';
import { type TaskAttentionKind, type TaskAttentionTone } from '../model/taskAttention';
import {
  listColumn,
  listedAttention,
  listedCardVM,
  listInbox,
  listMixesLocations,
  listView,
  runnerPlace,
  type ListedTask,
  type RunnerPlaceVM
} from '../model/taskList';
import {
  BOARD_COLUMNS,
  selectTaskCardRepositoryIdentity,
  shouldShowInboxRepository,
  tasksSpanMultipleRepositories,
  type NavView,
  type TaskCardPullRequest,
  type TaskCardSource,
  type TaskCardVM
} from '../model/taskView';
import { Icon, type IconName } from '../parts/Icon';
import { RunnerTag } from './RunnerTaskParts';
import { formatShortAge } from '../model/timeAgo';
import { PullRequestStateIcon } from './PullRequestIcon';
import { Chip } from '../parts/State';
import { TaskActionsMenu } from './TaskActionsMenu';
import { HostContext } from './hostContext';
import { Bone, RowsSkeleton, Skeleton } from '../parts/Skeleton';
import type { HostClient } from '../api/hostClient';
import { Empty } from '../parts/Empty';
import { unseen } from '../parts/piece';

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
  onRequestDelete?(id: string): void;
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
  items,
  taskTitles,
  whole = true,
  reading = false,
  empty,
  local,
  onSelect
}: {
  items: readonly ListedTask[];
  taskTitles: ReadonlyMap<string, string>;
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
  const cardsByColumn = BOARD_COLUMNS.map((column) => listColumn(items, column));
  const mixed = listMixesLocations(items);
  const showRepository = spansRepositories(items);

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
    <div className="tm-board">
      {BOARD_COLUMNS.map((column, columnIndex) => {
        const cards = cardsByColumn[columnIndex] ?? [];
        const activeTaskId = cards.some((task) => task.id === activeTaskByColumn[column.key])
          ? activeTaskByColumn[column.key]
          : cards[0]?.id;
        return (
          <section className="tm-col" key={column.key}>
            <div className="tm-col__head">
              <h2 className="tm-col__label">{column.label}</h2>
              {whole ? <span className="tm-col__count">{cards.length}</span> : null}
            </div>
            <div className="tm-col__cards">
              {columnIndex === 0 && whole && items.length === 0 ? empty : null}
              {/* A column that already holds cards counts them; a skeleton there would read as one more. */}
              {reading && cards.length === 0 ? <CardSkeleton /> : null}
              {cards.map((item, taskIndex) => (
                <TaskCard
                  key={item.id}
                  vm={listedCardVM(item, {
                    columnKey: column.key,
                    taskTitles,
                    mixed,
                    ...repositoryIdentity(item, repositoriesById, showRepository)
                  })}
                  headingLevel={3}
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
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** A card while its task is not read: its title and one fact as bones. */
function CardSkeleton() {
  return (
    <article className="tm-card tm-unframed" aria-hidden="true">
      <div className="tm-card__body">
        <div className="tm-card__titlerow"><span className="tm-card__title"><Bone /></span></div>
        <div className="tm-card__fact"><Bone size="short" /></div>
      </div>
    </article>
  );
}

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
  const shown = listView(items, view);
  const showRepo = spansRepositories(shown);
  const repositoriesById = new Map((local?.repositories ?? NO_REPOSITORIES).map((repository) => [repository.id, repository]));
  const mixed = listMixesLocations(shown);
  return (
    <div className="tm-grid">
      {reading ? <div className="tm-grid__inner"><CardSkeleton /><CardSkeleton /></div> : shown.length === 0 ? (
        whole ? <Empty>Nothing here right now.</Empty> : null
      ) : (
        <div className="tm-grid__inner">
          {shown.map((item) => (
            <TaskCard
              key={item.id}
              vm={listedCardVM(item, {
                showReviewCount: view === 'review',
                taskTitles,
                columnKey: view === 'active' ? 'progress' : view,
                mixed,
                ...repositoryIdentity(item, repositoriesById, showRepo)
              })}
              headingLevel={2}
              onSelect={(_id, trigger) => onSelect({ id: item.id, hostId: item.hostId, location: item.location }, trigger)}
              {...(local ? { local } : {})}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * One task as a card. A task on this computer carries its menu; a runner task's actions go through
 * the hub, on its page, so its card opens it and offers nothing else.
 */
export function TaskCard({
  vm,
  headingLevel = 3,
  tabIndex = 0,
  buttonRef,
  onFocus,
  onKeyDown,
  onSelect,
  local: actions
}: {
  vm: TaskCardVM & { location?: ListedTask['location']; runner?: RunnerPlaceVM };
  headingLevel?: 2 | 3;
  tabIndex?: number;
  buttonRef?(button: HTMLButtonElement | null): void;
  onFocus?(): void;
  onKeyDown?(event: ReactKeyboardEvent<HTMLButtonElement>): void;
  onSelect(id: string, trigger?: HTMLElement): void;
  /** This computer's card actions, where the list offers them. */
  local?: Omit<LocalListActions, 'repositories'>;
}) {
  const TitleHeading = headingLevel === 2 ? 'h2' : 'h3';
  const local = vm.location !== 'RUNNER';
  return (
    <article className="tm-card" data-location={local ? undefined : 'runner'}>
      {/* Full-card click target sits behind the content so the kebab can be a
          real sibling next to the title (a button can't nest inside a button). */}
      <button
        ref={buttonRef}
        type="button"
        className="tm-card__hit"
        aria-label={`Open ${vm.title}`}
        data-task-id={vm.id}
        tabIndex={tabIndex}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        onClick={(event) => onSelect(vm.id, event.currentTarget)}
      />
      <div className="tm-card__body">
        {vm.meta || vm.runner || vm.showState ? (
          <div className="tm-card__top">
            {vm.runner ? <RunnerTag className="tm-card__meta" name={vm.runner.name} {...(vm.runner.state ? { state: vm.runner.state } : {})} />
              : vm.meta ? <span className="tm-card__meta">{vm.meta}</span> : null}
            {vm.showState ? (
              <Chip tone={vm.stateInFlight && vm.stateTone === 'neutral' ? 'info' : vm.stateTone} label={vm.stateLabel} />
            ) : null}
          </div>
        ) : null}
        <div className="tm-card__titlerow">
          <TitleHeading className="tm-card__title">{vm.title}</TitleHeading>
          {local && actions?.onArchive && actions.onRequestDelete ? (
            <HostContext.Provider value={actions.host}>
              <TaskActionsMenu
                taskId={vm.id}
                title={vm.title}
                archived={vm.archived}
                openTarget={{ type: 'repository', repositoryId: vm.repositoryId }}
                onArchive={actions.onArchive}
                onRequestDelete={actions.onRequestDelete}
                className="tm-card__actions"
              />
            </HostContext.Provider>
          ) : null}
        </div>
        {vm.lineage ? (
          <div className="tm-card__fact">
            <Icon name="branch" size={13} />
            <span>{vm.lineage}</span>
          </div>
        ) : null}
        {vm.findings ? <div className="tm-card__fact">{vm.findings}</div> : null}
        {vm.pullRequest ? (
          <div className="tm-card__foot">
            <CardPullRequest pullRequest={vm.pullRequest} />
          </div>
        ) : null}
      </div>
    </article>
  );
}

/** GitHub's convention: the icon carries the state, the number names the PR. */
function CardPullRequest({ pullRequest }: { pullRequest: TaskCardPullRequest }) {
  const name = pullRequest.label;
  return (
    <span className="tm-card__pr">
      <PullRequestStateIcon state={pullRequest.state} />
      <span className="tm-card__pr-name">{name}</span>
      <span {...unseen}>, {pullRequest.state}</span>
      {pullRequest.note ? <span className="tm-card__pr-note">{pullRequest.note}</span> : null}
    </span>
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

/** How many tasks wait on the person, wherever they live. */
export function inboxSubtitle(items: readonly ListedTask[], personId: string | undefined): string | undefined {
  const waiting = listInbox(items, personId).length;
  return waiting > 0 ? `${waiting} waiting on you` : undefined;
}

/** A Runner task's place in an Inbox row, as its card names it. */
function runnerTagOf(place: RunnerPlaceVM | undefined): ReactNode {
  return place ? <RunnerTag name={place.name} {...(place.state ? { state: place.state } : {})} /> : undefined;
}

/** The Inbox while its tasks are read, in its own list's place. */
export function InboxSkeleton() {
  return (
    <div className="tm-inbox" aria-busy="true"><div className="tm-inbox__inner">
      <Skeleton><RowsSkeleton row="tm-inbox-row" lines={2} /></Skeleton>
    </div></div>
  );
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
  interactionRequests = [],
  onSelect,
  onRespondToInteraction
}: {
  items: readonly ListedTask[];
  personId: string | undefined;
  local?: Pick<LocalListActions, 'repositories'>;
  interactionRequests?: readonly InteractionRequestRecord[];
  onSelect(target: TaskTarget, trigger?: HTMLElement): void;
  onRespondToInteraction?(interaction: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
}) {
  const decisions = listInbox(items, personId);
  const repositories = local?.repositories ?? NO_REPOSITORIES;
  const repositoryNames = new Map(repositories.map((repository) => [repository.id, repository.name]));
  const localDecisions = decisions.flatMap((item) => (item.location === 'LOCAL' ? [item.task as TaskCardSource] : []));
  const showRepository = shouldShowInboxRepository(localDecisions, [...repositories]);
  const mixed = listMixesLocations(decisions);

  return (
    <div className="tm-inbox">
      <div className="tm-inbox__inner">
        {/* Nothing waiting: the title says so, and the list adds nothing. */}
        {decisions.length === 0 ? null : (
          <ul className="tm-inbox__list" aria-label="Waiting on you">
            {decisions.map((item) => (
              <InboxRow
                key={item.id}
                item={item}
                personId={personId}
                place={item.location === 'LOCAL'
                  ? (showRepository || mixed ? repositoryNames.get(item.task.repositoryId) ?? 'Missing repository' : undefined)
                  : runnerTagOf(runnerPlace(item.task, mixed))}
                interaction={item.location === 'LOCAL' ? activeInteractionForTask(interactionRequests, item.id) : undefined}
                onSelect={onSelect}
                onRespondToInteraction={onRespondToInteraction}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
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

/** The kind of decision as one glyph on a tint of its tone. */
function AttentionTile({ kind, tone }: { kind: TaskAttentionKind; tone: TaskAttentionTone }) {
  return (
    <span className="tm-attention-tile" data-tone={tone} aria-hidden="true">
      <Icon name={ATTENTION_ICONS[kind]} />
    </span>
  );
}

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
    <li className="tm-inbox-row">
      <button
        type="button"
        className="tm-inbox-row__hit"
        aria-label={`Open ${item.task.title}`}
        data-task-id={item.id}
        onClick={(event) => onSelect({ id: item.id, hostId: item.hostId, location: item.location }, event.currentTarget)}
      />
      <AttentionTile kind={attention.kind} tone={attention.tone} />
      <div className="tm-inbox-row__main">
        <h2 className="tm-inbox-row__title">{item.task.title}</h2>
        <p className="tm-inbox-row__why">
          <span className="tm-inbox-row__status" data-tone={attention.tone}>{attention.label}</span>
          {inline.subject ? (
            <code id={subjectId} className="tm-inbox-row__subject">{inline.subject}</code>
          ) : inline.question ? (
            <span className="tm-inbox-row__detail">
              {inline.question.text}
              {inline.question.more > 0 ? (
                <span className="tm-inbox-row__more">
                  {inline.question.more} more question{inline.question.more === 1 ? '' : 's'}
                </span>
              ) : null}
            </span>
          ) : attention.detail ? (
            <span className="tm-inbox-row__detail">{attention.detail}</span>
          ) : null}
        </p>
      </div>
      {inline.approve || inline.deny ? (
        <div className="tm-inbox-row__actions">
          {/* Same order as the Agent tab: refusal first, the default beside it. */}
          {inline.deny ? (
            <button type="button" className="outline-button button--sm" disabled={busy} aria-describedby={subjectId}
              onClick={() => void respond(inline.deny!.decision)}>
              {inline.deny.label}
            </button>
          ) : null}
          {inline.approve ? (
            <button type="button" className="primary-button button--sm" disabled={busy} aria-describedby={subjectId}
              onClick={() => void respond(inline.approve!.decision)}>
              {inline.approve.label}
            </button>
          ) : null}
        </div>
      ) : null}
      {place ? <span className="tm-inbox-row__repo">{place}</span> : null}
      {age && updatedAt ? (
        <time className="tm-inbox-row__age" dateTime={updatedAt} title={new Date(updatedAt).toLocaleString()}>{age}</time>
      ) : null}
    </li>
  );
}
