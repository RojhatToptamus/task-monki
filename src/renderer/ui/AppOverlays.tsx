import { FolderGit2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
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
import { useDialogFocusBoundary } from './dialogFocus';
import { usePresence, usePresenceProps } from './presence';
import { DisclosureChevron } from './DisclosureChevron';
import { usePending } from './pending';
import { StackedLabel } from './StackedLabel';
import { ActionButton, ActionError, useAction } from './useAction';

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
  const panelRef = useRef<HTMLFormElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const presence = usePresenceProps();
  useDialogFocusBoundary({
    dialogRef: panelRef,
    initialFocusRef: nameInputRef,
    fallbackReturnFocusRef,
    busy,
    onClose: onCancel
  });

  const chosen = (phases: WorkflowPhase[]) => phases.some((phase) => workflowPhases.includes(phase));
  const toggleWorkflowPhases = (phases: WorkflowPhase[]) => {
    const others = workflowPhases.filter((phase) => !phases.includes(phase));
    setWorkflowPhases(chosen(phases) ? others : [...others, ...phases]);
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void action.run(async () => {
      if (!name.trim()) throw new Error('Enter a name for this saved view.');
      await onSave({ name, color, repositoryIds: runnersOnly ? [] : [...repositoryIds, ...elsewhere], workflowPhases, locations });
    }, 'save');
  };

  return (
    <div {...presence} className="tm-modal" role="dialog" aria-modal="true" aria-labelledby="board-editor-title">
      <div className="tm-modal__scrim" onClick={busy ? undefined : onCancel} />
      <form
        ref={panelRef}
        className="tm-modal__panel tm-board-editor"
        tabIndex={-1}
        onSubmit={submit}
      >
        <h3 id="board-editor-title">{board ? 'Edit saved view' : 'New saved view'}</h3>

        <label className="field">
          <span>Name</span>
          <input
            ref={nameInputRef}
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
          <fieldset className="tm-board-editor__filter">
            <legend>Locations</legend>
            <div className="tm-board-editor__filter-head">
              <small>{locations.length === 0 ? 'Both locations' : `${locations.length} selected`}</small>
              {locations.length > 0 ? (
                <button type="button" disabled={busy} onClick={() => setLocations([])}>
                  Use both
                </button>
              ) : null}
            </div>
            <div className="tm-board-editor__options">
              {LOCATION_OPTIONS.map((option) => (
                <label key={option.value} className="tm-board-editor__option">
                  <input type="checkbox" checked={locations.includes(option.value)} disabled={busy}
                    onChange={() => toggleLocation(option.value)} />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        {offersRepositories ? <fieldset className="tm-board-editor__filter">
          <legend>Repositories</legend>
          <div className="tm-board-editor__filter-head">
            <small>
              {repositoryIds.length === 0 ? 'All repositories' : `${repositoryIds.length} selected`}
            </small>
            {repositoryIds.length > 0 ? (
              <button type="button" disabled={busy} onClick={() => setRepositoryIds([])}>
                Use all
              </button>
            ) : null}
          </div>
          <RepositoryPicker
            options={repositories}
            selectedIds={repositoryIds}
            disabled={busy}
            ariaLabel="Saved-view repositories"
            onChange={setRepositoryIds}
          />
        </fieldset> : null}

        <fieldset className="tm-board-editor__filter">
          <legend>Phases</legend>
          <div className="tm-board-editor__filter-head">
            <small>
              {workflowPhases.length === 0 ? 'All phases' : `${BOARD_PHASE_OPTIONS.filter((option) => chosen(option.phases)).length} selected`}
            </small>
            {workflowPhases.length > 0 ? (
              <button type="button" disabled={busy} onClick={() => setWorkflowPhases([])}>
                Use all
              </button>
            ) : null}
          </div>
          <div className="tm-board-editor__options tm-board-editor__options--phases">
            {BOARD_PHASE_OPTIONS.map((option) => (
              <label key={option.label} className="tm-board-editor__option">
                <input
                  type="checkbox"
                  checked={chosen(option.phases)}
                  disabled={busy}
                  onChange={() => toggleWorkflowPhases(option.phases)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <ActionError error={action.error} className="tm-board-editor__error" />
        <div className="tm-modal__actions tm-board-editor__actions">
          {board ? (
            <ActionButton action={action} step="delete" className="danger-button" label="Delete view" disabled={busy}
              onRun={() => onDelete(board.id)} />
          ) : null}
          <span className="tm-board-editor__actions-spacer" />
          <button type="button" className="outline-button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <ActionButton action={action} step="save" type="submit" className="primary-button" label="Save view" busyLabel="Saving…" disabled={busy} />
        </div>
      </form>
    </div>
  );
}

/** What sits at a sheet's foot, which a toast is lifted above: a composer, the Review foot. */
const SHEET_FEET = '.tm-composer, .tm-review__foot';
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
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const open = useAction();
  const busy = Boolean(open.running);
  const [expired, setExpired] = useState(false);

  const presence = usePresenceProps();
  useDialogFocusBoundary({
    dialogRef: panelRef,
    initialFocusRef: cancelRef,
    fallbackReturnFocusRef,
    busy,
    onClose: onCancel
  });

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
    <div
      {...presence} className="tm-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="design-external-link-title"
      aria-describedby="design-external-link-detail"
    >
      <div className="tm-modal__scrim" onClick={busy ? undefined : onCancel} />
      <div
        ref={panelRef}
        className="tm-modal__panel tm-design-external"
        tabIndex={-1}
      >
        <h3 id="design-external-link-title">Open {destinationHost}?</h3>
        <p id="design-external-link-detail">This link leaves the Design and opens in your browser.</p>
        <ActionError error={open.error} className="tm-modal__error" />
        <div className="tm-modal__actions">
          <button
            ref={cancelRef}
            type="button"
            className="outline-button"
            disabled={busy}
            onClick={onCancel}
          >
            {expired ? 'Close' : 'Cancel'}
          </button>
          <ActionButton action={open} className="primary-button" label="Open site" busyLabel="Opening…" disabled={busy || expired}
            onRun={confirm} />
        </div>
      </div>
    </div>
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
  const panelRef = useRef<HTMLFormElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const selectedBase = inspection.bases.find(
    (candidate) => candidate.refName === selectedBaseRef
  );
  const presence = usePresenceProps();
  useDialogFocusBoundary({
    dialogRef: panelRef,
    initialFocusRef: selectRef,
    fallbackReturnFocusRef,
    returnFocus,
    busy,
    onClose: onCancel
  });
  const pending = usePending(busy);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!busy && selectedBase) {
      onConfirm();
    }
  };

  return (
    <div
      {...presence} className="tm-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="prepare-worktree-title"
    >
      <div className="tm-modal__scrim" onClick={busy ? undefined : onCancel} />
      <form
        ref={panelRef}
        className="tm-modal__panel tm-prepare-worktree"
        tabIndex={-1}
        onSubmit={submit}
      >
        <header className="tm-prepare-worktree__header">
          <h3 id="prepare-worktree-title">Prepare worktree</h3>
          <WorktreeDialogContext taskTitle={taskTitle} repositoryName={inspection.repositoryName} />
        </header>

        <label className="field tm-prepare-worktree__base">
          <span>Base branch</span>
          <select
            ref={selectRef}
            value={selectedBaseRef ?? ''}
            disabled={busy}
            onChange={(event) => onSelectBase(event.target.value || undefined)}
          >
            {inspection.bases.map((base) => (
              <option key={base.refName ?? `detached-${base.sha}`} value={base.refName ?? ''}>
                {base.displayName}{base.current ? ' (checked out)' : ''}
              </option>
            ))}
          </select>
        </label>

        <p>The agent works in its own copy of this branch. Uncommitted changes are not copied.</p>

        <details className="tm-raw">
          <summary className="tm-disclosure__label"><DisclosureChevron />Git details</summary>
          <div className="tm-prepare-worktree__commit">
            <span>Commit</span>
            <code>{selectedBase?.sha ?? 'Unavailable'}</code>
          </div>
        </details>

        {error ? (
          <div className="tm-error tm-prepare-worktree__error" role="alert">
            {error}
          </div>
        ) : null}

        <small className="tm-prepare-worktree__trust">
          Git hooks in this repository can run.
        </small>

        <div className="tm-modal__actions">
          <button type="button" className="outline-button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={!busy && !selectedBase} aria-busy={busy || undefined}>
            <StackedLabel shown={pending ? 'Preparing…' : 'Prepare worktree'} labels={['Prepare worktree', 'Preparing…']} centred />
          </button>
        </div>
      </form>
    </div>
  );
}

/** Which task and repository a worktree dialog acts on: the title, then the repository marked by its icon, as in the task's header. */
function WorktreeDialogContext({ taskTitle, repositoryName }: { taskTitle: string; repositoryName: string }) {
  return (
    <p className="tm-prepare-worktree__context">
      <span>{taskTitle}</span>
      <span className="tm-prepare-worktree__repo">
        <FolderGit2 size={13} aria-hidden="true" />
        {repositoryName}
      </span>
    </p>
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
  const panelRef = useRef<HTMLFormElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const retry = inspection.worktree.status === 'ERROR';
  const title = retry ? 'Retry worktree setup' : 'Restore worktree';
  const busyTitle = retry ? 'Retrying…' : 'Restoring…';
  const pending = usePending(busy);
  const presence = usePresenceProps();
  useDialogFocusBoundary({
    dialogRef: panelRef,
    initialFocusRef: confirmRef,
    fallbackReturnFocusRef,
    returnFocus,
    busy,
    onClose: onCancel
  });

  return (
    <div {...presence} className="tm-modal" role="dialog" aria-modal="true" aria-labelledby="recover-worktree-title">
      <div className="tm-modal__scrim" onClick={busy ? undefined : onCancel} />
      <form
        ref={panelRef}
        className="tm-modal__panel tm-prepare-worktree"
        tabIndex={-1}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onConfirm();
        }}
      >
        <header className="tm-prepare-worktree__header">
          <h3 id="recover-worktree-title">{title}</h3>
          <WorktreeDialogContext taskTitle={taskTitle} repositoryName={inspection.repositoryName} />
        </header>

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

        <small className="tm-prepare-worktree__trust">
          Git hooks in this repository can run.
        </small>

        {error ? (
          <div className="tm-error tm-prepare-worktree__error" role="alert">
            {error}
          </div>
        ) : null}

        <div className="tm-modal__actions">
          <button type="button" className="outline-button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button ref={confirmRef} type="submit" className="primary-button" aria-busy={busy || undefined}>
            <StackedLabel shown={pending ? busyTitle : title} labels={[title, busyTitle]} centred />
          </button>
        </div>
      </form>
    </div>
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
  const busy = Boolean(disconnect.running);
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const presence = usePresenceProps();
  useDialogFocusBoundary({
    dialogRef: panelRef,
    initialFocusRef: cancelRef,
    fallbackReturnFocusRef,
    busy,
    onClose: onCancel
  });
  return (
    <div
      {...presence} className="tm-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="disconnect-repository-title"
    >
      <div className="tm-modal__scrim" onClick={busy ? undefined : onCancel} />
      <div
        ref={panelRef}
        className="tm-modal__panel tm-delete-modal"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <h3 id="disconnect-repository-title">Disconnect {repository.name}?</h3>
        <p>
          {impact.taskCount > 0
            ? `${pluralize(impact.taskCount, 'task')} and all files stay. Agents can work here again once you reconnect it.`
            : 'All files stay.'}
        </p>
        {impact.blockingReason ? <div className="tm-error">{impact.blockingReason}</div> : <ActionError error={disconnect.error} />}
        <div className="tm-modal__actions">
          <button
            ref={cancelRef}
            type="button"
            className="outline-button"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
          <ActionButton action={disconnect} className="danger-button" label="Disconnect repository" busyLabel="Disconnecting…"
            disabled={Boolean(impact.blockingReason)} onRun={onConfirm} />
        </div>
      </div>
    </div>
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
  const busy = Boolean(deletion.running);
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const worktreeRemoval = describeWorktreeRemoval(worktree, gitSnapshot);
  const canRemoveWorktree = Boolean(worktreeRemoval && !worktreeRemoval.blocked);
  const external = worktree?.ownership === 'EXTERNAL';

  const presence = usePresenceProps();
  useDialogFocusBoundary({
    dialogRef: panelRef,
    initialFocusRef: cancelRef,
    fallbackReturnFocusRef,
    busy,
    onClose: onCancel
  });

  useEffect(() => {
    setRemoveWorktree(false);
  }, [task.id]);

  useEffect(() => {
    if (!canRemoveWorktree) {
      setRemoveWorktree(false);
    }
  }, [canRemoveWorktree]);

  return (
    <div {...presence} className="tm-modal" role="dialog" aria-modal="true" aria-labelledby="delete-task-title">
      <div className="tm-modal__scrim" onClick={busy ? undefined : onCancel} />
      <div ref={panelRef} className="tm-modal__panel tm-delete-modal" tabIndex={-1}>
        <h3 id="delete-task-title">Delete “{task.title}”?</h3>
        <p>
          Deletes its conversation, reviews and attached files. Its {external ? 'folder, ' : ''}commits and pull request stay,
          and the agent may keep its own history.
        </p>

        {worktreeRemoval ? (
          <label className={`tm-delete-modal__worktree ${worktreeRemoval.blocked ? 'tm-delete-modal__worktree--disabled' : ''}`}>
            <input
              type="checkbox"
              checked={removeWorktree}
              disabled={!canRemoveWorktree || busy}
              onChange={(event) => setRemoveWorktree(event.target.checked)}
            />
            <span>
              <strong>Also delete its worktree</strong>
              <small>{worktreeRemoval.blocked ?? 'Its folder is removed from this computer.'}</small>
            </span>
          </label>
        ) : null}

        <ActionError error={deletion.error} />
        <div className="tm-modal__actions">
          <button
            ref={cancelRef}
            type="button"
            className="outline-button"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
          <ActionButton action={deletion} className="danger-button" label="Delete task" busyLabel="Deleting…"
            onRun={() => onConfirm(removeWorktree)} />
        </div>
      </div>
    </div>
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
