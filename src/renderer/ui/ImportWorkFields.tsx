import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import type { ExistingWorktree, ImportPreview } from '../../shared/contracts';
import { abbreviateHomePath } from '../model/repositories';
import { formatStatusValue } from './display';
import { Bone } from './Skeleton';
import { ChoiceList, type ChoiceListHandle } from './ChoiceList';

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
        <button ref={existingButtonRef} type="submit" className="primary-button" disabled={locked}>Open existing task</button>
        <button type="button" className="outline-button" disabled={locked}
          onClick={() => { onQuery(''); onSelect(''); }}>Pick another checkout</button>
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
          empty={checkouts?.error ? <span className="form-error" role="alert">{checkouts.error}</span> : checkouts?.items.length ? 'No checkout matches' : 'No checkouts'}
          groups={[{ key: 'checkouts', choices: filtered.map((item) => ({
            value: item.worktreePath, label: item.branchName ?? 'Detached HEAD', spoken: `${item.branchName ?? 'Detached HEAD'} at ${item.worktreePath}`,
            detail: item.unavailableReason ?? abbreviateHomePath(item.worktreePath), chosen: selected?.worktreePath === item.worktreePath,
            ...(item.unavailableReason ? { blocked: 'Unavailable' } : { note: item.isPrimary ? 'Primary' : 'Worktree' })
          })) }]} />
      </div>
      {checkouts?.error ? <button type="button" className="ghost-button button--sm" disabled={locked} onClick={onRetry}>Retry</button> : null}
      <small>The agent will work in this folder, not in a copy.</small>
    </div>
    <div className="field">
      <span>Compare against</span>
      <div className="segmented import-work__comparison" role="group" aria-label="Compare against" onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : (index + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next]?.focus(); buttons[next]?.click();
      }}>
        {(['local', 'head', 'commit'] as const).map((value) => <button type="button" key={value}
          className="segmented__btn" aria-pressed={comparison === value} disabled={locked}
          onClick={() => onComparison(value)}>{value === 'local' ? 'Local branch' : value === 'head' ? 'Last commit' : 'A commit'}</button>)}
      </div>
      {comparison === 'commit' ? <input ref={commitInputRef} aria-label="Branch or commit" className="import-work__commit"
        placeholder="Branch or commit id" value={commitRef} disabled={locked}
        aria-invalid={Boolean(previewError)} onChange={(event) => onCommitRef(event.target.value)} /> : null}
      <div className="import-work__preview" aria-busy={comparing}>
        <div className="import-work__preview-summary">
          <div><p role={previewError || preview?.unavailableReason ? 'alert' : 'status'}>{previewMessage}</p>
            {preview ? <code title={preview.baseSha}>{preview.baseRef.replace(/^refs\/heads\//, '')} {preview.baseSha.slice(0, 8)} → {preview.headSha.slice(0, 8)}</code> : comparing ? <code><Bone size="medium" /></code> : null}</div>
          {preview?.unavailableReason ? <button className="ghost-button button--sm" type="button" disabled={locked} onClick={onRetry}>Refresh</button> :
            preview && (preview.commitCount > 0 || preview.fileCount > 0) ? <button className="ghost-button button--sm" type="button"
            aria-expanded={expanded} aria-controls="import-change-list" onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Hide changes' : 'Show changes'}</button> : previewError ?
              <button className="ghost-button button--sm" type="button" disabled={locked} onClick={onRetry}>Retry</button> : null}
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
    </div>
    <div className="field">
      <span className="field__header"><label htmlFor="import-task-title">Title</label>{title !== branchTaskTitle(selected?.branchName) && selected?.branchName ?
        <button type="button" className="ghost-button button--sm field__step" disabled={locked} onClick={() => onTitle(branchTaskTitle(selected.branchName))}>Use branch</button> : null}</span>
      <input id="import-task-title" value={title} disabled={locked} onChange={(event) => onTitle(event.target.value)} />
    </div>
  </>;
}
