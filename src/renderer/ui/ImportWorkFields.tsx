import { useEffect, useRef, useState } from 'react';
import { TextField } from '../parts/TextField';
import { Field } from '../parts/Field';
import { Bone } from '../parts/Skeleton';
import { Button } from '../parts/Button';
import { Icon } from '../parts/Icon';
import type { ExistingWorktree, ImportPreview } from '../../shared/contracts';
import { abbreviateHomePath } from '../model/repositories';
import { formatStatusValue } from './display';
import { ChoiceList, type ChoiceListHandle } from '../parts/choiceList';
import { Notice } from '../parts/Notice';
import { Segmented } from '../parts/Segmented';

export function branchTaskTitle(branch?: string): string {
  return (branch?.split('/').at(-1) ?? '').replace(/[-_]+/g, ' ');
}

export function ImportWorkFields({
  checkouts, selected, locked, onSelect, query, onQuery, comparison, onComparison, commitRef, onCommitRef,
  preview, previewError, title, onTitle, repositoryName, onRetry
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
  repositoryName?: string;
  onRetry(): void;
}) {
  const [expanded, setExpanded] = useState(false);
  const commitInputRef = useRef<HTMLInputElement>(null);
  const existingButtonRef = useRef<HTMLButtonElement>(null);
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
  useEffect(() => {
    if (selected?.existingTaskId) existingButtonRef.current?.focus();
    return () => { list.current?.focus(); };
  }, [selected?.existingTaskId]);

  if (selected?.existingTaskId) {
    return <div className="import-work__existing">
      <span className="import-work__existing-label"><Icon name="check" />This checkout already has a task</span>
      <strong>{selected.existingTask?.title ?? 'Existing task'}</strong>
      <span className="import-work__meta">
        {selected.existingTask ? <span>{formatStatusValue(selected.existingTask.workflowPhase)}</span> : null}
        <span>{repositoryName}</span>
      </span>
      <code>{selected.branchName}</code>
      <code title={selected.worktreePath}>{selected.worktreePath}</code>
      <div className="import-work__existing-actions">
        <Button ref={existingButtonRef} look="main" submits disabled={locked}>Open existing task</Button>
        <Button disabled={locked} onPress={() => { onQuery(''); onSelect(''); }}>Pick another checkout</Button>
      </div>
    </div>;
  }

  const comparing = Boolean(selected && !preview && !previewError && (comparison !== 'commit' || commitRef.trim()));
  const previewMessage = !selected ? 'Choose a checkout to see its changes.'
    : comparison === 'commit' && !commitRef.trim() ? 'Enter a branch or commit to compare.'
    : previewError ?? preview?.unavailableReason
    ?? (preview ? preview.commitCount || preview.fileCount
      ? `${preview.commitCount} ${preview.commitCount === 1 ? 'commit' : 'commits'} and ${preview.fileCount} uncommitted ${preview.fileCount === 1 ? 'file' : 'files'}`
      : 'No commits or uncommitted files.' : 'Checking changes…');

  return <>
    <div className="field import-work__checkouts">
      <span className="field__header remote-work__header"><span>Checkout</span><small>{checkouts ? `${filtered.length} of ${checkouts.items.length}` : ''}</small></span>
      <div className="tm-choices">
        <ChoiceList ref={list} label="Checkout" disabled={locked} busy={!checkouts} onChoose={onSelect} search={{ placeholder: 'Filter by branch or folder', query, onQuery }}
          empty={checkouts?.error ? <Notice action={<Button disabled={locked} onPress={onRetry}>Retry</Button>}>{checkouts.error}</Notice> : checkouts?.items.length ? 'No checkout matches' : 'No checkouts'}
          groups={[{ key: 'checkouts', choices: filtered.map((item) => ({
            value: item.worktreePath, label: item.branchName ?? 'Detached HEAD', spoken: `${item.branchName ?? 'Detached HEAD'} at ${item.worktreePath}`,
            detail: item.unavailableReason ?? abbreviateHomePath(item.worktreePath), chosen: selected?.worktreePath === item.worktreePath,
            ...(item.unavailableReason ? { blocked: 'Unavailable' } : { note: item.isPrimary ? 'Primary' : 'Worktree' })
          })) }]} />
      </div>
      <small>The agent will work in this folder, not in a copy.</small>
    </div>
    <Field label="Compare against">
      <Segmented fills value={comparison} onChange={onComparison} disabled={locked}
        options={[{ value: 'local', label: 'Local branch' }, { value: 'head', label: 'Last commit' }, { value: 'commit', label: 'A commit' }]} />
      {comparison === 'commit' ? <TextField ref={commitInputRef} label="Branch or commit" placeholder="Branch or commit id" value={commitRef} disabled={locked}
        invalid={Boolean(previewError)} describedBy={previewError ? 'import-preview-line' : undefined} onChange={onCommitRef} /> : null}
      <div className="import-work__preview" aria-busy={comparing}>
        <div className="import-work__preview-summary">
          <div><p id="import-preview-line" role={previewError || preview?.unavailableReason ? 'alert' : 'status'}>{previewMessage}</p>
            {preview ? <code title={preview.baseSha}>{preview.baseRef.replace(/^refs\/heads\//, '')} {preview.baseSha.slice(0, 8)} → {preview.headSha.slice(0, 8)}</code> : comparing ? <code><Bone size="medium" /></code> : null}</div>
          {preview?.unavailableReason ? <Button disabled={locked} onPress={onRetry}>Refresh</Button> :
            preview && (preview.commitCount > 0 || preview.fileCount > 0) ? <Button opens={expanded} controls="import-change-list" onPress={() => setExpanded(!expanded)}>{expanded ? 'Hide changes' : 'Show changes'}</Button> : previewError ?
              <Button disabled={locked} onPress={onRetry}>Retry</Button> : null}
        </div>
        {expanded && preview ? <div className="import-work__changes" id="import-change-list">
          {preview.commits.map((commit) => <div className="import-work__change" key={commit.sha}>
            <code>{commit.sha.slice(0, 8)}</code><span>{commit.subject}</span></div>)}
          {!preview.commitCount ? <p>{preview.baseSha === preview.headSha
            ? 'No commits. This checkout is at the commit you compare with.'
            : 'No commits after this comparison.'}</p> : null}
          {preview.files.map((file) => <div className="import-work__change" key={file.path}>
            <code>{file.status}</code><code>{file.path}</code>
            {file.additions !== undefined ? <code className="import-work__diffstat"><span>+{file.additions}</span><span>−{file.deletions}</span></code> : null}</div>)}
          {preview.commitCount > preview.commits.length || preview.fileCount > preview.files.length ?
            <p>Showing the first {preview.commits.length} commits and {preview.files.length} files.</p> : null}
        </div> : null}
      </div>
    </Field>
    <Field label="Title" end={title !== branchTaskTitle(selected?.branchName) && selected?.branchName
      ? <Button disabled={locked} onPress={() => onTitle(branchTaskTitle(selected.branchName))}>Use branch</Button> : null}>
      <TextField value={title} disabled={locked} onChange={onTitle} />
    </Field>
  </>;
}
