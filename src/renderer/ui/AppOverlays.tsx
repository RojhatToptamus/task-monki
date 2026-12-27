import { useRef, useState, type RefObject } from 'react';
import { Checkbox, Checkboxes } from '../parts/Checkbox';
import { DAMAGED_CHECKOUT_KEEPS } from '../model/taskAttention';
import { TextField } from '../parts/TextField';
import { Field } from '../parts/Field';
import { Group } from '../parts/Group';
import { Icon } from '../parts/Icon';
import { FactLine } from '../parts/Line';
import { Swatches } from '../parts/Swatches';
import { Text } from '../parts/Text';
import { Button } from '../parts/Button';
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
import { ignoredFilesNamed } from '../../shared/finishedWork';
import { baseOptions } from '../model/worktreeBase';
import type { RepositoryOption } from '../model/repositories';
import { pluralize } from '../model/formatting';
import { ConfirmDialog, Dialog } from '../parts/Dialog';
import { usePending } from '../parts/pending';
import { useAction } from '../parts/useAction';
import { Select } from '../parts/Select';
import { Disclosure } from '../parts/Disclosure';
import { Fact, Facts } from '../parts/Facts';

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
  const action = useAction<'save' | 'delete'>();
  const busy = Boolean(action.running);

  const phases = BOARD_PHASE_OPTIONS.filter((option) => option.phases.some((phase) => workflowPhases.includes(phase))).map((option) => option.label);
  // One that was chosen keeps what the view held of it.
  const choosePhases = (labels: string[]) => setWorkflowPhases(BOARD_PHASE_OPTIONS.filter((option) => labels.includes(option.label))
    .flatMap((option) => (phases.includes(option.label) ? option.phases.filter((phase) => workflowPhases.includes(phase)) : option.phases)));
  const submit = () => {
    void action.run(async () => {
      if (!name.trim()) throw new Error('Enter a name for this saved view.');
      await onSave({ name, color, repositoryIds: runnersOnly ? [] : [...repositoryIds, ...elsewhere], workflowPhases, locations });
    }, 'save');
  };

  return (
    <Dialog title={board ? 'Edit saved view' : 'New saved view'} step={action} onClose={onCancel} onSubmit={submit} fallbackReturnFocusRef={fallbackReturnFocusRef}
      {...(board ? { aside: <Button look="danger" state={action.state('delete')} disabled={busy} onPress={() => void action.run(() => onDelete(board.id), 'delete')}>Delete view</Button> } : {})}
      action={<Button look="main" state={action.state('save')} busy="Saving…" submits disabled={busy}>Save view</Button>}>
      <Field label="Name"><TextField value={name} maxLength={80} disabled={busy} onChange={setName} /></Field>

      <Field label="Marker">
        <Swatches value={color} disabled={busy} onChange={setColor} options={BOARD_COLORS.map((option) => ({ value: option, label: BOARD_COLOR_LABELS[option] }))} />
      </Field>
      {showLocations ? (
        <Field label="Locations" end={<Narrowed all="Both locations" chosen={locations.length} clear="Use both" disabled={busy} onClear={() => setLocations([])} />}>
          <Checkboxes options={LOCATION_OPTIONS} chosen={locations} disabled={busy} onChange={setLocations} />
        </Field>
      ) : null}
      {offersRepositories ? (
        <Field label="Projects" end={<Narrowed all="All projects" chosen={repositoryIds.length} disabled={busy} onClear={() => setRepositoryIds([])} />}>
          <Checkboxes chosen={repositoryIds} finds="Search projects" disabled={busy} onChange={setRepositoryIds}
            options={repositories.map((option) => ({ value: option.id, label: option.name, note: option.status === 'AVAILABLE' ? option.displayPath : option.status === 'MISSING' ? 'Missing' : 'Invalid' }))} />
        </Field>
      ) : null}
      <Field label="Phases" end={<Narrowed all="All phases" chosen={phases.length} disabled={busy} onClear={() => setWorkflowPhases([])} />}>
        <Checkboxes options={BOARD_PHASE_OPTIONS.map((option) => ({ value: option.label, label: option.label }))} chosen={phases} disabled={busy} onChange={choosePhases} />
      </Field>
    </Dialog>
  );
}

/** What a saved view is narrowed to: everything until something is chosen. */
function Narrowed({ all, chosen, clear = 'Use all', disabled, onClear }: { all: string; chosen: number; clear?: string; disabled: boolean; onClear(): void }) {
  return chosen === 0 ? <Text role="note">{all}</Text> : <Button disabled={disabled} onPress={onClear}>{clear}</Button>;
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
      action={<Button look="main" state={open.state()} busy="Opening…" disabled={expired} onPress={() => void open.run(confirm)}>Open site</Button>} />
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
      detail={<FactLine facts={[taskTitle, <><Icon name="worktree" size={13} /> {inspection.repositoryName}</>]} />} {...(error ? { step: { error: new Error(error) } } : {})}
      fallbackReturnFocusRef={fallbackReturnFocusRef} returnFocus={returnFocus}
      action={<Button look="main" state={{ busy, pending }} busy="Preparing…" submits disabled={!selectedBase}>Prepare worktree</Button>}>
      <Field label="Base branch">
        <Select label="Base branch" fills finds value={selectedBaseRef ?? ''} disabled={busy} onChange={(ref) => onSelectBase(ref || undefined)}
          options={baseOptions(inspection.bases, (base) => base.refName ?? '')} />
      </Field>

      <Text block tone="soft">The agent works in its own copy of this branch. Uncommitted changes are not copied.</Text>

      <Disclosure label="Git details">
        <Group label="Git details"><Facts wraps><Fact label="Commit"><Text role="code">{selectedBase?.sha ?? 'Unavailable'}</Text></Fact></Facts></Group>
      </Disclosure>
      <Text role="note" block>Git hooks in this repository can run.</Text>
    </Dialog>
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
      detail={<FactLine facts={[taskTitle, <><Icon name="worktree" size={13} /> {inspection.repositoryName}</>]} />} {...(error ? { step: { error: new Error(error) } } : {})}
      fallbackReturnFocusRef={fallbackReturnFocusRef} returnFocus={returnFocus} initialFocusRef={confirmRef}
      action={<Button ref={confirmRef} look="main" state={{ busy, pending }} busy={busyTitle} submits>{title}</Button>}>
      <Text block tone="soft">{inspection.worktree.damaged ? DAMAGED_CHECKOUT_KEEPS : retry ? 'Files already in the worktree are kept.' : 'Uncommitted changes cannot be restored.'}</Text>
      <Group label="Worktree"><Facts><Fact label={inspection.worktree.damaged ? 'Recorded commit' : 'Commit'}><Text role="code" title={inspection.worktree.headSha ?? inspection.worktree.baseSha}>{(inspection.worktree.headSha ?? inspection.worktree.baseSha).slice(0, 12)}</Text></Fact></Facts></Group>

      <Disclosure label="Git details">
        <Group label="Git details"><Facts wraps>
          <Fact label="Branch"><Text role="code">{inspection.worktree.branchName}</Text></Fact>
          <Fact label="Original base"><Text role="code">{`${inspection.worktree.baseRef ?? 'Detached HEAD'} @ ${inspection.worktree.baseSha}`}</Text></Fact>
        </Facts></Group>
      </Disclosure>
      {inspection.worktree.damaged ? null : <Text role="note" block>Git hooks in this repository can run.</Text>}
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
    <ConfirmDialog title={`Disconnect ${repository.name}?`} confirmLabel="Disconnect project" busyLabel="Disconnecting…" action={disconnect} held={impact.blockingReason}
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
  ignoredFiles,
  onCancel,
  onConfirm,
  fallbackReturnFocusRef
}: {
  task: Task;
  worktree?: WorktreeRecord;
  gitSnapshot?: GitSnapshotRecord;
  /** What goes with its worktree and is in no commit. */
  ignoredFiles: readonly string[];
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
        <Checkbox label="Also delete its worktree" note={worktreeRemoval.blocked ?? folderGoes(1, ignoredFiles)}
          checked={removable && removeWorktree} disabled={!removable || Boolean(deletion.running)} onChange={setRemoveWorktree} />
      ) : null}
    </ConfirmDialog>
  );
}

/** What goes with the worktrees of deleted tasks. Files that are in no commit are named before the person decides. */
export function folderGoes(folders: number, ignoredFiles: readonly string[]): string {
  return `${folders === 1 ? 'Its folder is' : 'Their folders are'} removed${ignoredFiles.length ? `, with ${ignoredFilesNamed(ignoredFiles)}` : ''}.`;
}

/** The worktree a task's deletion can also remove, with what blocks that; none where the task has no worktree of its own on disk. */
function describeWorktreeRemoval(
  worktree: WorktreeRecord | undefined,
  gitSnapshot: GitSnapshotRecord | undefined
): { blocked?: string } | undefined {
  if (!worktree || worktree.ownership === 'EXTERNAL' || (worktree.status === 'MISSING' && !worktree.damaged) || worktree.status === 'REMOVED') {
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
