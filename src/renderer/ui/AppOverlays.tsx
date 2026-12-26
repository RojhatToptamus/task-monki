import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Icon } from './Icon';
import {
  BOARD_COLORS,
  type Board,
  type BoardColor,
  type CreateBoardRequest,
  type DeleteTaskResult,
  type GitSnapshotRecord,
  type Repository,
  type RepositoryImpact,
  type Task,
  type TaskLocationValue,
  type WorkflowPhase,
  type WorktreePreparationCreateInspection,
  type WorktreePreparationRecoveryInspection,
  type WorktreeRecord
} from '../../shared/contracts';
import type { RepositoryOption } from '../model/repositories';
import { pluralize } from '../model/formatting';
import { RepositoryPicker } from './RepositoryPicker';
import { StatusGlyph } from './StatusBadge';
import { ConfirmDialog, Dialog, DialogCheck } from './Dialog';
import { usePresence } from './presence';
import { DisclosureChevron } from './DisclosureChevron';
import { usePending } from './pending';
import { StackedLabel } from './StackedLabel';
import { ActionButton, useAction } from './useAction';
import { Select } from './Select';

export type NotificationTone = 'info' | 'success' | 'error';

/** The one step a toast offers on the outcome it reports, such as Undo on "Task archived.". */
export interface NotificationAction {
  label: string;
  onSelect(): void;
}

export interface AppNotification {
  id: string;
  tone: NotificationTone;
  message: string;
  action?: NotificationAction;
  /** Replaced or expired: it stays on screen until its exit ends. */
  leaving?: boolean;
}

/** The phases a view can hold, as the board names them: its Review lane is a review and an open pull request's. */
const BOARD_PHASE_OPTIONS: ReadonlyArray<{ phases: WorkflowPhase[]; label: string }> = [
  { phases: ['BACKLOG'], label: 'Backlog' },
  { phases: ['READY'], label: 'Ready' },
  { phases: ['IN_PROGRESS'], label: 'In progress' },
  { phases: ['REVIEW', 'IN_REVIEW'], label: 'Review' },
  { phases: ['DONE'], label: 'Done' },
  { phases: ['BLOCKED'], label: 'Blocked' },
  { phases: ['CANCELED'], label: 'Canceled' },
  { phases: ['ARCHIVED'], label: 'Archived' }
];

const BOARD_COLOR_LABELS: Record<BoardColor, string> = {
  NEUTRAL: 'Marker 1',
  BLUE: 'Marker 2',
  AMBER: 'Marker 3',
  GREEN: 'Marker 4',
  ROSE: 'Marker 5',
  VIOLET: 'Marker 6'
};

const LOCATION_OPTIONS: ReadonlyArray<{ value: TaskLocationValue; label: string }> = [
  { value: 'LOCAL', label: 'This computer' },
  { value: 'RUNNER', label: 'Runner' }
];

export function BoardEditorModal({
  board,
  repositories,
  offersLocations = false,
  onCancel,
  onSave,
  onDelete,
  fallbackReturnFocusRef
}: {
  board?: Board;
  repositories: RepositoryOption[];
  /** The team is signed in, so the list holds runner tasks too and a view may choose its locations. */
  offersLocations?: boolean;
  onCancel(): void;
  onSave(input: CreateBoardRequest): Promise<void>;
  onDelete(boardId: string): Promise<void>;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const [name, setName] = useState(board?.name ?? '');
  const [color, setColor] = useState<BoardColor>(board?.color ?? 'NEUTRAL');
  // A signed-in person's view may name another computer's repositories: the filter
  // offers This computer's, and keeps the others as they are.
  const [elsewhere] = useState(() => board?.repositoryIds.filter((id) => !repositories.some((repository) => repository.id === id)) ?? []);
  const [repositoryIds, setRepositoryIds] = useState<string[]>(() => board?.repositoryIds.filter((id) => !elsewhere.includes(id)) ?? []);
  const [workflowPhases, setWorkflowPhases] = useState<WorkflowPhase[]>(
    board?.workflowPhases ?? []
  );
  const [locations, setLocations] = useState<TaskLocationValue[]>(board?.locations ?? []);
  const showLocations = offersLocations || locations.length > 0;
  // This computer's repositories hold no runner task: a view of runner tasks alone names none, and
  // where there is none of This computer's to name (the browser), the filter is not offered.
  const runnersOnly = locations.length === 1 && locations[0] === 'RUNNER';
  const offersRepositories = !runnersOnly && repositories.length > 0;
  const toggleLocation = (location: TaskLocationValue) => setLocations((current) =>
    current.includes(location) ? current.filter((candidate) => candidate !== location) : [...current, location]);
  const action = useAction<'save' | 'delete'>();
  const busy = Boolean(action.running);

  const chosen = (phases: WorkflowPhase[]) => phases.some((phase) => workflowPhases.includes(phase));
  const toggleWorkflowPhases = (phases: WorkflowPhase[]) => {
    const others = workflowPhases.filter((phase) => !phases.includes(phase));
    setWorkflowPhases(chosen(phases) ? others : [...others, ...phases]);
  };
  const submit = () => {
    void action.run(async () => {
      if (!name.trim()) throw new Error('Enter a name for this saved view.');
      await onSave({ name, color, repositoryIds: runnersOnly ? [] : [...repositoryIds, ...elsewhere], workflowPhases, locations });
    }, 'save');
  };

  return (
    <Dialog title={board ? 'Edit saved view' : 'New saved view'} step={action} onClose={onCancel} onSubmit={submit} fallbackReturnFocusRef={fallbackReturnFocusRef}
      {...(board ? { aside: <ActionButton action={action} step="delete" className="danger-button" label="Delete view" disabled={busy} onRun={() => onDelete(board.id)} /> } : {})}
      action={<ActionButton action={action} step="save" type="submit" className="primary-button" label="Save view" busyLabel="Saving…" disabled={busy} />}>
      <label className="field">
        <span>Name</span>
        <input
          value={name}
          maxLength={80}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
      </label>

      <fieldset className="tm-board-editor__color">
        <legend>Marker</legend>
        <div className="tm-board-editor__swatches">
          {BOARD_COLORS.map((option) => (
            <label
              className="tm-board-editor__swatch"
              key={option}
              title={BOARD_COLOR_LABELS[option]}
            >
              <input
                type="radio"
                className="tm-visually-hidden"
                name="saved-view-color"
                value={option}
                checked={color === option}
                disabled={busy}
                aria-label={`${BOARD_COLOR_LABELS[option]} saved-view color`}
                onChange={() => setColor(option)}
              />
              <span
                className="tm-board-color"
                data-board-color={option.toLowerCase()}
                aria-hidden="true"
              />
            </label>
          ))}
        </div>
      </fieldset>

      {showLocations ? (
        <ViewFilter name="Locations" all="Both locations" chosen={locations.length} clear="Use both" disabled={busy} onClear={() => setLocations([])}>
          <div className="tm-board-editor__options">
            {LOCATION_OPTIONS.map((option) => (
              <label key={option.value} className="tm-board-editor__option">
                <input type="checkbox" checked={locations.includes(option.value)} disabled={busy} onChange={() => toggleLocation(option.value)} />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </ViewFilter>
      ) : null}
      {offersRepositories ? (
        <ViewFilter name="Repositories" all="All repositories" chosen={repositoryIds.length} disabled={busy} onClear={() => setRepositoryIds([])}>
          <RepositoryPicker options={repositories} selectedIds={repositoryIds} disabled={busy} label="Saved-view repositories" onChange={setRepositoryIds} />
        </ViewFilter>
      ) : null}
      <ViewFilter name="Phases" all="All phases" chosen={BOARD_PHASE_OPTIONS.filter((option) => chosen(option.phases)).length} disabled={busy} onClear={() => setWorkflowPhases([])}>
        <div className="tm-board-editor__options tm-board-editor__options--phases">
          {BOARD_PHASE_OPTIONS.map((option) => (
            <label key={option.label} className="tm-board-editor__option">
              <input type="checkbox" checked={chosen(option.phases)} disabled={busy} onChange={() => toggleWorkflowPhases(option.phases)} />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </ViewFilter>
    </Dialog>
  );
}

/** What a saved view is narrowed to: everything until something is chosen. */
function ViewFilter({ name, all, chosen, clear = 'Use all', disabled, onClear, children }: {
  name: string; all: string; chosen: number; clear?: string; disabled: boolean; onClear(): void; children: ReactNode;
}) {
  return (
    <fieldset className="tm-board-editor__filter">
      <legend>{name}</legend>
      <div className="tm-board-editor__filter-head">
        <small>{chosen === 0 ? all : `${chosen} selected`}</small>
        {chosen > 0 ? <button type="button" className="link-button" disabled={disabled} onClick={onClear}>{clear}</button> : null}
      </div>
      {children}
    </fieldset>
  );
}

/** What sits at a sheet's foot, which a toast is lifted above: a composer, the Review foot. */
const SHEET_FEET = '.tm-composer, .tm-chat-stack, .tm-review__foot';
/** The toast's place at rest above the window's bottom edge. */
const TOAST_INSET = 24;
const TOAST_GAP = 8;

/**
 * The one toast, at the window's bottom center, lifted above a control at the foot beneath it so it
 * never covers one (DESIGN.md 6.5). A new toast replaces the one shown, which leaves as it enters.
 */
export function GlobalNotifier({ notifications, onAction, onHold }: {
  notifications: AppNotification[];
  onAction(id: string): void;
  /** Whether the pointer or the focus is on the toast, which then stands until it is let go. */
  onHold(id: string, held: boolean): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = notifications.filter((notification) => !notification.leaving).at(-1);
  // Measured once as each toast enters: where it would stand, and the top of any foot under it.
  useLayoutEffect(() => {
    const notifier = ref.current;
    const toast = notifier?.lastElementChild;
    if (!notifier || !shown || !toast) return;
    const width = toast.getBoundingClientRect().width;
    const left = (window.innerWidth - width) / 2;
    const tops = [...document.querySelectorAll(SHEET_FEET)].map((foot) => foot.getBoundingClientRect())
      .filter((rect) => rect.height > 0 && rect.right > left && rect.left < left + width && rect.bottom > window.innerHeight - TOAST_INSET - TOAST_GAP)
      .map((rect) => rect.top);
    const bottom = tops.length ? Math.max(TOAST_INSET, window.innerHeight - Math.min(...tops) + TOAST_GAP) : TOAST_INSET;
    notifier.style.setProperty('--tm-notifier-bottom', `${bottom}px`);
  }, [shown?.id]);
  return (
    <div ref={ref} className="tm-notifier" aria-live="polite" aria-atomic="false">
      {notifications.map((notification) => (
        <Toast key={notification.id} notification={notification} onAction={onAction} onHold={onHold} />
      ))}
    </div>
  );
}

function Toast({ notification, onAction, onHold }: {
  notification: AppNotification;
  onAction(id: string): void;
  onHold(id: string, held: boolean): void;
}) {
  const presence = usePresence(!notification.leaving);
  const held = useRef({ pointer: false, focus: false });
  const hold = (part: 'pointer' | 'focus', value: boolean) => {
    held.current = { ...held.current, [part]: value };
    onHold(notification.id, held.current.pointer || held.current.focus);
  };
  if (!presence.mounted) return null;
  return (
    <div
      className={`tm-notifier__item tm-notifier__item--${notification.tone}`}
      {...presence.props}
      onPointerEnter={() => hold('pointer', true)}
      onPointerLeave={() => hold('pointer', false)}
      onFocus={() => hold('focus', true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) hold('focus', false); }}
    >
      <StatusGlyph
        kind={
          notification.tone === 'success'
            ? 'verified'
            : notification.tone === 'error'
              ? 'blocked'
              : 'idle'
        }
      />
      <strong>{notification.message}</strong>
      {notification.action ? (
        <button type="button" className="ghost-button button--sm" onClick={() => onAction(notification.id)}>
          {notification.action.label}
        </button>
      ) : null}
    </div>
  );
}

export function DesignExternalLinkModal({
  destinationHost,
  onCancel,
  onConfirm,
  fallbackReturnFocusRef
}: {
  destinationHost: string;
  onCancel(): void;
  onConfirm(): Promise<boolean>;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const open = useAction();
  const [expired, setExpired] = useState(false);

  const confirm = async () => {
    const opened = await onConfirm().catch(() => {
      throw new Error('The site did not open. Try again.');
    });
    if (opened) {
      onCancel();
      return;
    }
    setExpired(true);
    throw new Error('This link expired. Open it from the Design again.');
  };

  return (
    <Dialog title={`Open ${destinationHost}?`} detail="This link leaves the Design and opens in your browser." width="question" step={open} close={expired ? 'Close' : 'Cancel'}
      onClose={onCancel} fallbackReturnFocusRef={fallbackReturnFocusRef}
      action={<ActionButton action={open} className="primary-button" label="Open site" busyLabel="Opening…" disabled={expired} onRun={confirm} />} />
  );
}

export function PrepareWorktreeModal({
  inspection,
  taskTitle,
  selectedBaseRef,
  busy,
  error,
  onSelectBase,
  onCancel,
  onConfirm,
  fallbackReturnFocusRef,
  returnFocus
}: {
  inspection: WorktreePreparationCreateInspection;
  taskTitle: string;
  selectedBaseRef?: string;
  busy: boolean;
  error?: string;
  onSelectBase(refName: string | undefined): void;
  onCancel(): void;
  onConfirm(): void;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
  returnFocus?: HTMLElement | null;
}) {
  const selectedBase = inspection.bases.find(
    (candidate) => candidate.refName === selectedBaseRef
  );
  const pending = usePending(busy);

  return (
    <Dialog title="Prepare worktree" busy={busy} onClose={onCancel} onSubmit={() => { if (!busy && selectedBase) onConfirm(); }}
      detail={<WorktreeDialogContext taskTitle={taskTitle} repositoryName={inspection.repositoryName} />} {...(error ? { step: { error: new Error(error) } } : {})}
      fallbackReturnFocusRef={fallbackReturnFocusRef} returnFocus={returnFocus}
      action={<button type="submit" className="primary-button" disabled={!busy && !selectedBase} aria-busy={busy || undefined}>
        <StackedLabel shown={pending ? 'Preparing…' : 'Prepare worktree'} labels={['Prepare worktree', 'Preparing…']} centred />
      </button>}>
      <label className="field">
        <span>Base branch</span>
        <Select label="Base branch" fills finds value={selectedBaseRef ?? ''} disabled={busy} onChange={(ref) => onSelectBase(ref || undefined)}
          options={inspection.bases.map((base) => ({ value: base.refName ?? '', label: base.displayName, ...(base.current ? { note: 'Checked out' } : {}) }))} />
      </label>

      <p>The agent works in its own copy of this branch. Uncommitted changes are not copied.</p>

      <details className="tm-raw">
        <summary className="tm-disclosure__label"><DisclosureChevron />Git details</summary>
        <div className="tm-prepare-worktree__commit">
          <span>Commit</span>
          <code>{selectedBase?.sha ?? 'Unavailable'}</code>
        </div>
      </details>
      <p className="tm-dialog__note">Git hooks in this repository can run.</p>
    </Dialog>
  );
}

/** Which task and repository a worktree dialog acts on: the title, then the repository marked by its icon, as in the task's header. */
function WorktreeDialogContext({ taskTitle, repositoryName }: { taskTitle: string; repositoryName: string }) {
  return (
    <span className="tm-prepare-worktree__context">
      <span>{taskTitle}</span>
      <span className="tm-prepare-worktree__repo">
        <Icon name="worktree" size={13} />
        {repositoryName}
      </span>
    </span>
  );
}

export function RecoverWorktreeModal({
  inspection,
  taskTitle,
  busy,
  error,
  onCancel,
  onConfirm,
  fallbackReturnFocusRef,
  returnFocus
}: {
  inspection: WorktreePreparationRecoveryInspection;
  taskTitle: string;
  busy: boolean;
  error?: string;
  onCancel(): void;
  onConfirm(): void;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
  returnFocus?: HTMLElement | null;
}) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const retry = inspection.worktree.status === 'ERROR';
  const title = retry ? 'Retry worktree setup' : 'Restore worktree';
  const busyTitle = retry ? 'Retrying…' : 'Restoring…';
  const pending = usePending(busy);

  return (
    <Dialog title={title} busy={busy} onClose={onCancel} onSubmit={() => { if (!busy) onConfirm(); }}
      detail={<WorktreeDialogContext taskTitle={taskTitle} repositoryName={inspection.repositoryName} />} {...(error ? { step: { error: new Error(error) } } : {})}
      fallbackReturnFocusRef={fallbackReturnFocusRef} returnFocus={returnFocus} initialFocusRef={confirmRef}
      action={<button ref={confirmRef} type="submit" className="primary-button" aria-busy={busy || undefined}>
        <StackedLabel shown={pending ? busyTitle : title} labels={[title, busyTitle]} centred />
      </button>}>
      <div className="tm-prepare-worktree__commit">
        <span>Commit</span>
        <code title={inspection.worktree.headSha ?? inspection.worktree.baseSha}>
          {(inspection.worktree.headSha ?? inspection.worktree.baseSha).slice(0, 12)}
        </code>
      </div>

      <p>
        {retry ? 'Files already in the worktree are kept.' : 'Uncommitted changes cannot be restored.'}
      </p>

      <details className="tm-raw">
        <summary className="tm-disclosure__label"><DisclosureChevron />Git details</summary>
        <div className="tm-prepare-worktree__commit">
          <span>Branch</span>
          <code>{inspection.worktree.branchName}</code>
          <span>Original base</span>
          <code>{inspection.worktree.baseRef ?? 'Detached HEAD'} @ {inspection.worktree.baseSha}</code>
        </div>
      </details>
      <p className="tm-dialog__note">Git hooks in this repository can run.</p>
    </Dialog>
  );
}

export function RepositoryDisconnectModal({
  repository,
  impact,
  onCancel,
  onConfirm,
  fallbackReturnFocusRef
}: {
  repository: Repository;
  impact: RepositoryImpact;
  onCancel(): void;
  onConfirm(): Promise<void>;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const disconnect = useAction();
  return (
    <ConfirmDialog title={`Disconnect ${repository.name}?`} confirmLabel="Disconnect repository" busyLabel="Disconnecting…" action={disconnect} held={impact.blockingReason}
      body={impact.taskCount > 0
        ? `${pluralize(impact.taskCount, 'task')} and all files stay. Agents can work here again once you reconnect it.`
        : 'All files stay.'}
      onCancel={onCancel} onConfirm={onConfirm} fallbackReturnFocusRef={fallbackReturnFocusRef} />
  );
}

export function DeleteTaskModal({
  task,
  worktree,
  gitSnapshot,
  onCancel,
  onConfirm,
  fallbackReturnFocusRef
}: {
  task: Task;
  worktree?: WorktreeRecord;
  gitSnapshot?: GitSnapshotRecord;
  onCancel(): void;
  onConfirm(removeWorktree: boolean): Promise<DeleteTaskResult>;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const [removeWorktree, setRemoveWorktree] = useState(false);
  const deletion = useAction();
  const worktreeRemoval = describeWorktreeRemoval(worktree, gitSnapshot);
  const removable = Boolean(worktreeRemoval && !worktreeRemoval.blocked);
  const external = worktree?.ownership === 'EXTERNAL';
  return (
    <ConfirmDialog title={`Delete “${task.title}”?`} confirmLabel="Delete task" busyLabel="Deleting…" action={deletion}
      body={`Deletes its conversation, reviews and attached files. Its ${external ? 'folder, ' : ''}commits and pull request stay, and the agent may keep its own history.`}
      onCancel={onCancel} onConfirm={() => onConfirm(removable && removeWorktree)} fallbackReturnFocusRef={fallbackReturnFocusRef}>
      {worktreeRemoval ? (
        <DialogCheck checked={removable && removeWorktree} disabled={!removable || Boolean(deletion.running)} onChange={setRemoveWorktree}
          note={worktreeRemoval.blocked ?? 'Its folder is removed from this computer.'}>Also delete its worktree</DialogCheck>
      ) : null}
    </ConfirmDialog>
  );
}

/** The worktree a task's deletion can also remove, with what blocks that; none where the task has no worktree of its own on disk. */
function describeWorktreeRemoval(
  worktree: WorktreeRecord | undefined,
  gitSnapshot: GitSnapshotRecord | undefined
): { blocked?: string } | undefined {
  if (!worktree || worktree.ownership === 'EXTERNAL' || worktree.status === 'MISSING' || worktree.status === 'REMOVED') {
    return undefined;
  }
  if (worktree.status !== 'PRESENT') return { blocked: 'Restore the worktree first.' };
  if (!gitSnapshot) return { blocked: 'Its changes have not been read yet.' };
  const changed = gitSnapshot.stagedCount + gitSnapshot.unstagedCount + gitSnapshot.untrackedCount + gitSnapshot.conflictedCount;
  if (changed > 0 || gitSnapshot.status === 'DIRTY' || gitSnapshot.status === 'CONFLICTED') {
    return { blocked: 'It has uncommitted changes. Commit or discard them first.' };
  }
  return {};
}
