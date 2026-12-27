import { useEffect, useRef } from 'react';
import type { ExistingWorktree, ImportPreview } from '../../shared/contracts';
import { pluralize } from '../model/formatting';
import { abbreviateHomePath } from '../model/repositories';
import { Button } from '../parts/Button';
import type { ChoiceListHandle } from '../parts/choiceList';
import { Disclosure } from '../parts/Disclosure';
import { Field } from '../parts/Field';
import { Group } from '../parts/Group';
import { Line } from '../parts/Line';
import { List } from '../parts/List';
import { Notice } from '../parts/Notice';
import { Row } from '../parts/Row';
import { Segmented } from '../parts/Segmented';
import { SelectList } from '../parts/Select';
import { Bone } from '../parts/Skeleton';
import { Text } from '../parts/Text';
import { TextField } from '../parts/TextField';
import { ChangedFiles } from './ChangedFiles';

export function branchTaskTitle(branch?: string): string {
  return (branch?.split('/').at(-1) ?? '').replace(/[-_]+/g, ' ');
}

/** What is wrong with a checkout, and what the person can do. Task Monki changes nothing in somebody's own worktrees. */
const PROBLEMS: Record<NonNullable<ExistingWorktree['problem']>, { word: string; step: string }> = {
  LOCKED: { word: 'Locked in Git', step: 'Unlock it with “git worktree unlock”' },
  MISSING: { word: 'Folder is gone', step: 'Put the folder back, or run “git worktree prune”' },
  NO_BRANCH: { word: 'On no branch', step: 'Switch it to a branch first' }
};

/** Its branch, or its folder where it is on none. */
const nameOf = (item: ExistingWorktree) => item.branchName ?? item.worktreePath.split(/[\\/]/u).at(-1) ?? item.worktreePath;

/** The checkout to work in, what its changes are counted from, and the title. One that already has a task stays in the list, and the dialog opens that task. */
export function ImportWorkFields({
  checkouts, selected, locked, onSelect, query, onQuery, comparison, onComparison, commitRef, onCommitRef,
  preview, previewError, title, onTitle, onRetry
}: {
  checkouts?: { items: ExistingWorktree[]; error?: string };
  selected?: ExistingWorktree;
  locked: boolean;
  onSelect(path: string): void;
  query: string;
  onQuery(value: string): void;
  comparison: 'local' | 'head' | 'commit';
  onComparison(value: 'local' | 'head' | 'commit'): void;
  commitRef: string;
  onCommitRef(value: string): void;
  preview?: ImportPreview;
  previewError?: string;
  title: string;
  onTitle(value: string): void;
  onRetry(): void;
}) {
  const commitInputRef = useRef<HTMLInputElement>(null);
  const list = useRef<ChoiceListHandle>(null);
  const normalizedQuery = query.trim().toLowerCase();
  const matches = (item: ExistingWorktree) => `${item.branchName ?? ''} ${item.worktreePath}`.toLowerCase().includes(normalizedQuery);
  // What is chosen stays in the list, after what the words find.
  const filtered = [...(checkouts?.items.filter(matches) ?? []), ...(checkouts?.items.filter((item) => item.worktreePath === selected?.worktreePath && !matches(item)) ?? [])];
  useEffect(() => {
    if (checkouts && checkouts.items.length > 4) list.current?.focus();
  }, [checkouts]);
  useEffect(() => {
    if (comparison === 'commit') commitInputRef.current?.focus();
  }, [comparison]);

  return <>
    <Field label="Checkout" end={checkouts ? <Text role="note">{`${filtered.length} of ${checkouts.items.length}`}</Text> : null} help="The agent will work in this folder, not in a copy.">
      <SelectList ref={list} label="Checkout" disabled={locked} busy={!checkouts} onChoose={onSelect} search={{ placeholder: 'Filter by branch or folder', query, onQuery }}
        empty={checkouts?.error ? <Notice action={<Button disabled={locked} onPress={onRetry}>Retry</Button>}>{checkouts.error}</Notice> : checkouts?.items.length ? 'No checkout matches' : 'No checkouts'}
        groups={[{ key: 'checkouts', choices: filtered.map((item) => ({
          value: item.worktreePath, label: nameOf(item), spoken: `${nameOf(item)} at ${item.worktreePath}`,
          detail: item.problem ? PROBLEMS[item.problem].step : item.unavailableReason ?? abbreviateHomePath(item.worktreePath), chosen: selected?.worktreePath === item.worktreePath,
          ...(item.unavailableReason ? { blocked: item.problem ? PROBLEMS[item.problem].word : 'Unavailable' } : { note: item.existingTaskId ? 'Has task' : item.isPrimary ? 'Primary' : 'Worktree' })
        })) }]} />
    </Field>
    {selected?.existingTaskId ? null : <>
      <Field label="Compare against">
        <Segmented fills value={comparison} onChange={onComparison} disabled={locked}
          options={[{ value: 'local', label: 'Local branch' }, { value: 'head', label: 'Last commit' }, { value: 'commit', label: 'A commit' }]} />
        {comparison === 'commit' ? <TextField ref={commitInputRef} label="Branch or commit" placeholder="Branch or commit id" value={commitRef} disabled={locked}
          invalid={Boolean(previewError)} describedBy={previewError ? 'import-preview-line' : undefined} onChange={onCommitRef} /> : null}
        <ImportChanges chosen={Boolean(selected)} asksRef={comparison === 'commit' && !commitRef.trim()} preview={preview} error={previewError}
          again={<Button disabled={locked} onPress={onRetry}>{previewError ? 'Retry' : 'Refresh'}</Button>} />
      </Field>
      <Field label="Title" end={title !== branchTaskTitle(selected?.branchName) && selected?.branchName
        ? <Button disabled={locked} onPress={() => onTitle(branchTaskTitle(selected.branchName))}>Use branch</Button> : null}>
        <TextField value={title} disabled={locked} onChange={onTitle} />
      </Field>
    </>}
  </>;
}

/** What the checkout holds beyond what it is compared with: one line, that opens the commits and the files. */
function ImportChanges({ chosen, asksRef, preview, error, again }: { chosen: boolean; asksRef: boolean; preview?: ImportPreview | undefined; error?: string | undefined; again: React.ReactNode }) {
  const problem = error ?? (chosen && !asksRef ? preview?.unavailableReason : undefined);
  if (problem) return <Notice id="import-preview-line" action={again}>{problem}</Notice>;
  if (!chosen || asksRef || !preview) {
    return <Line live end={chosen && !asksRef ? <Bone size="medium" /> : null}><Text role="note">{!chosen ? 'Choose a checkout to see its changes.' : asksRef ? 'Enter a branch or commit to compare.' : 'Checking changes…'}</Text></Line>;
  }
  const range = <Text role="code" tone="quiet" title={preview.baseSha}>{`${preview.baseRef.replace(/^refs\/heads\//, '')} ${preview.baseSha.slice(0, 8)} → ${preview.headSha.slice(0, 8)}`}</Text>;
  if (!preview.commitCount && !preview.fileCount) return <Line live end={range}><Text role="note">No commits or uncommitted files.</Text></Line>;
  const left = preview.commitCount > preview.commits.length || preview.fileCount > preview.files.length;
  return (
    <Disclosure label={`${pluralize(preview.commitCount, 'commit')} and ${pluralize(preview.fileCount, 'uncommitted file')}`} end={range}>
      <Group label="Changes">
        {preview.commits.length ? <List label="Commits">{preview.commits.map((commit) => <Row key={commit.sha} name={commit.subject} end={<Text role="code" tone="quiet">{commit.sha.slice(0, 8)}</Text>} />)}</List> : null}
        {preview.files.length ? <ChangedFiles files={preview.files} /> : null}
      </Group>
      {!preview.commitCount ? <Text role="note" block>{preview.baseSha === preview.headSha ? 'No commits. This checkout is at the commit you compare with.' : 'No commits after this comparison.'}</Text> : null}
      {left ? <Text role="note" block>{`Showing the first ${preview.commits.length} commits and ${preview.files.length} files.`}</Text> : null}
    </Disclosure>
  );
}
