import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  PULL_REQUEST_DESCRIPTION_MAX_LENGTH,
  PULL_REQUEST_TITLE_MAX_LENGTH,
  type ExistingWorktree,
  type WorktreeRecord
} from '../../shared/contracts';
import type { FinishRequirement } from '../model/taskFinish';
import { Checkbox } from '../parts/Checkbox';
import { TextField } from '../parts/TextField';
import { Field } from '../parts/Field';
import { Button } from '../parts/Button';
import { ConfirmDialog, Dialog } from '../parts/Dialog';
import { useAction } from '../parts/useAction';
import { failureMessage } from '../model/failureMessage';
import { Select } from '../parts/Select';
import { Notice } from '../parts/Notice';
import { Fact, Facts } from '../parts/Facts';
import { Group } from '../parts/Group';
import { Line } from '../parts/Line';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';
import { changeWithMotion } from '../parts/expandMotion';
import { DIALOG_MOTION, ExpandToggle, isExpandShortcut } from './ExpandToggle';
import type { PullRequestDraft } from './pullRequestDrafts';

export function ExistingWorkModal({
  mode, worktree, onListCheckouts, onSubmit, onCancel, fallbackReturnFocusRef
}: {
  mode: 'instruction' | 'comparison' | 'reconnect';
  worktree: WorktreeRecord;
  onListCheckouts(repositoryId: string): Promise<ExistingWorktree[]>;
  onSubmit(value: string): Promise<void>;
  onCancel(): void;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  // Work opened from a pull request runs in a worktree Task Monki manages; only an imported checkout is the person's own.
  const imported = worktree.ownership === 'EXTERNAL';
  const [value, setValue] = useState(mode === 'comparison' ? worktree.baseRef ?? '' : '');
  const [checkouts, setCheckouts] = useState<ExistingWorktree[]>();
  const [listError, setListError] = useState<string>();
  const action = useAction();
  const busy = Boolean(action.running);
  useEffect(() => {
    if (mode !== 'reconnect') return;
    let canceled = false;
    void onListCheckouts(worktree.repositoryId).then(
      (items) => { if (!canceled) setCheckouts(items); },
      (caught: unknown) => {
        if (!canceled) setListError(failureMessage(caught, 'Could not list checkouts.'));
      }
    );
    return () => { canceled = true; };
  }, [mode, onListCheckouts, worktree.repositoryId]);
  const label = mode === 'instruction' ? 'Start implementation' : mode === 'comparison' ? 'Change comparison' : 'Reconnect checkout';
  const submit = () => {
    if (!value.trim()) return;
    void action.run(async () => {
      await onSubmit(value.trim());
      onCancel();
    });
  };
  return (
    <Dialog title={label} step={action} onClose={onCancel} onSubmit={submit} fallbackReturnFocusRef={fallbackReturnFocusRef}
      action={<Button look="main" state={action.state()} busy="Working…" submits disabled={!value.trim()}>{label}</Button>}>
      {mode === 'instruction' ? (
        <Field label="What should the agent do?" help={imported ? 'The agent works in your own folder.' : undefined}>
          <TextField lines={8} value={value} disabled={busy} onChange={setValue} />
        </Field>
      ) : mode === 'comparison' ? (
        <Field label="Compare against" help="The review must run again after this.">
          <TextField value={value} disabled={busy} placeholder="Branch or commit" onChange={setValue} />
        </Field>
      ) : (
        <Field label={`Checkout for ${worktree.branchName}`} help="It must be on the same branch of this repository.">
          <Select label={`Checkout for ${worktree.branchName}`} fills value={value} disabled={busy || !checkouts} onChange={setValue}
            placeholder={checkouts ? 'Select a checkout' : 'Loading checkouts…'}
            options={(checkouts ?? []).filter((item) => item.branchName === worktree.branchName).map((item) => ({
              value: item.worktreePath, label: item.worktreePath, ...(item.unavailableReason ? { blocked: item.unavailableReason } : {})
            }))} />
        </Field>
      )}
      <Notice>{listError}</Notice>
    </Dialog>
  );
}

export function CreateDraftPrModal({
  noun,
  draft,
  worktree,
  issueNumber,
  commits,
  onShowCommit,
  disabled,
  disabledReason,
  attribution = [],
  notes = [],
  onChange,
  onCancel,
  onSubmit,
  fallbackReturnFocusRef
}: {
  /** PR on GitHub, MR on GitLab. */
  noun: 'PR' | 'MR';
  draft: PullRequestDraft;
  worktree?: WorktreeRecord;
  /** The issue the task was opened from, as the description writes it: `#42`. */
  issueNumber?: string;
  /** What it commits on its way, in one line. */
  commits?: string | undefined;
  onShowCommit?(): void;
  disabled: boolean;
  disabledReason?: string;
  /** Who stands behind a runner task's pull request, one row per fact, as its description says it. */
  attribution?: ReadonlyArray<{ label: string; value: string }>;
  /** What goes out that the driver did not make, such as another author's commits: read before it is sent. */
  notes?: readonly string[];
  onChange(change: Partial<PullRequestDraft>): void;
  onCancel(): void;
  onSubmit(closeIssue?: boolean): Promise<void>;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const { title, description, baseBranch } = draft;
  const cleanTitle = title.replace(/\s+/g, ' ').trim();
  const [closeIssue, setCloseIssue] = useState(true);
  const create = useAction();
  const busy = Boolean(create.running);
  const external = worktree?.ownership === 'EXTERNAL';
  const confirmDisabled = disabled || !cleanTitle || (external && !baseBranch.trim());
  const submit = () => {
    if (!confirmDisabled) void create.run(() => onSubmit(asksToClose ? closeIssue : undefined));
  };
  // The description says itself whether it closes the issue; the choice stands only where the host writes it.
  const asksToClose = Boolean(issueNumber) && description === undefined;
  const panel = useRef<HTMLElement>(null);
  const titleField = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const changeExpanded = (next: boolean, animate: boolean) => changeWithMotion(animate ? panel.current : undefined, () => setExpanded(next), DIALOG_MOTION);

  return (
    <Dialog title={`Create draft ${noun}`} top step={create} onClose={onCancel} onSubmit={submit} fallbackReturnFocusRef={fallbackReturnFocusRef}
      panelRef={panel} initialFocusRef={titleField} expanded={expanded} onEscape={expanded ? () => changeExpanded(false, false) : onCancel}
      steps={description === undefined ? null : <ExpandToggle expanded={expanded} onToggle={(animate) => changeExpanded(!expanded, animate)} />}
      onKeyDown={(event) => {
        if (description === undefined || !isExpandShortcut(event)) return;
        event.preventDefault();
        changeExpanded(!expanded, false);
      }}
      action={<Button look="main" state={create.state()} busy="Creating…" submits disabled={confirmDisabled}>{`Create draft ${noun}`}</Button>}>
      {worktree ? (
        <Line>
          <Text role="code" tone="quiet" lines={1} title={worktree.branchName}>{worktree.branchName}</Text>
          {external ? null : <Text role="code" tone="quiet">{`→ ${worktree.baseRef ?? 'main'}`}</Text>}
        </Line>
      ) : null}
      {commits ? <Line tools live end={<Button look="plain" disabled={busy} onPress={onShowCommit}>View files</Button>}><Text tone="quiet">{commits}</Text></Line> : null}
      {/* The count matters only near the limit. */}
      <Field label={`${noun} title`} help={cleanTitle.length > PULL_REQUEST_TITLE_MAX_LENGTH * 0.8 ? `${cleanTitle.length} / ${PULL_REQUEST_TITLE_MAX_LENGTH}` : undefined}>
        <TextField ref={titleField} value={title} maxLength={PULL_REQUEST_TITLE_MAX_LENGTH} disabled={busy} onChange={(value) => onChange({ title: value })} />
      </Field>

      {description === undefined ? null : (
        <Field label="Description" help={description.length > PULL_REQUEST_DESCRIPTION_MAX_LENGTH * 0.8 ? `${description.length} / ${PULL_REQUEST_DESCRIPTION_MAX_LENGTH}` : undefined}>
          <TextField lines={10} value={description} maxLength={PULL_REQUEST_DESCRIPTION_MAX_LENGTH} disabled={busy} onChange={(value) => onChange({ description: value })} />
        </Field>
      )}

      {/* The keyword is all Task Monki writes; the platform closes the issue when the change merges into the default branch. */}
      {asksToClose ? (
        <Checkbox label={`Add “Closes ${issueNumber}” to the description`} checked={closeIssue} disabled={busy} onChange={setCloseIssue} />
      ) : null}

      {external ? (
        <Field label="Target branch"><TextField value={baseBranch} disabled={busy} placeholder="main" onChange={(value) => onChange({ baseBranch: value })} /></Field>
      ) : null}

      {attribution.length > 0 ? (
        <Group label="Who stands behind it"><Facts wraps>
          {attribution.map((row) => <Fact key={row.label} label={row.label}>{row.value}</Fact>)}
        </Facts></Group>
      ) : null}

      {notes.map((note) => <Notice key={note} tone="waiting">{note}</Notice>)}
      <Notice tone="waiting">{disabled ? disabledReason : null}</Notice>
    </Dialog>
  );
}

export function MarkDoneModal({
  withIssues,
  hasPullRequest,
  requirements,
  onCancel,
  onConfirm,
  fallbackReturnFocusRef
}: {
  withIssues: boolean;
  hasPullRequest: boolean;
  requirements: FinishRequirement[];
  onCancel(): void;
  onConfirm(): Promise<void>;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
}) {
  const title = withIssues ? 'Mark done anyway' : 'Mark done';
  const confirm = useAction();
  return (
    <ConfirmDialog title={title} body={hasPullRequest ? 'The pull request stays as it is.' : 'No commit or pull request is created.'} danger={false}
      confirmLabel={title} busyLabel="Marking done…" action={confirm} onCancel={onCancel} onConfirm={onConfirm} fallbackReturnFocusRef={fallbackReturnFocusRef}>
      {withIssues && requirements.length > 0 ? (
        <Group><Stack gap="items" list label="Unresolved">
          {requirements.map((requirement) => <Text key={requirement.label}>{requirement.fact}</Text>)}
        </Stack></Group>
      ) : null}
    </ConfirmDialog>
  );
}
