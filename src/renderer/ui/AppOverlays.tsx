import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Icon } from '../parts/Icon';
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
import { StatusGlyph } from '../parts/State';
import { ConfirmDialog, Dialog, DialogCheck } from '../parts/Dialog';
import { usePresence } from '../parts/presence';
import { usePending } from '../parts/pending';
import { StackedLabel } from '../parts/stackedLabel';
import { ActionButton } from '../parts/Button';
import { useAction } from '../parts/useAction';
import { Select } from '../parts/Select';
import { Disclosure } from '../parts/Disclosure';
import { Fact, Facts } from '../parts/Facts';
import { pieces, unseen, piece } from '../parts/piece';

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
                {...unseen}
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

      <Disclosure label="Git details">
        <Facts wraps><Fact label="Commit"><code>{selectedBase?.sha ?? 'Unavailable'}</code></Fact></Facts>
      </Disclosure>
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
      <Facts><Fact label="Commit"><code title={inspection.worktree.headSha ?? inspection.worktree.baseSha}>{(inspection.worktree.headSha ?? inspection.worktree.baseSha).slice(0, 12)}</code></Fact></Facts>

      <p>
        {retry ? 'Files already in the worktree are kept.' : 'Uncommitted changes cannot be restored.'}
      </p>

      <Disclosure label="Git details">
        <Facts wraps>
          <Fact label="Branch"><code>{inspection.worktree.branchName}</code></Fact>
          <Fact label="Original base"><code>{inspection.worktree.baseRef ?? 'Detached HEAD'} @ {inspection.worktree.baseSha}</code></Fact>
        </Facts>
      </Disclosure>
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
