import { useEffect, useRef } from 'react';
import { Icon } from './Icon';
import {
  formatRemoteWorkNumber,
  remoteWorkLabel,
  sameRemoteRepository,
  type RemoteProvider,
  type RemoteRepositoryRef,
  type RemoteWorkKind,
  type RemoteWorkListing,
  type RemoteWorkSummary
} from '../../shared/contracts';
import { ActionMenu } from './ActionMenu';
import { formatStatusValue } from './display';
import { formatShortAge } from '../model/timeAgo';
import { ChoiceList, type ChoiceListHandle } from './ChoiceList';

/**
 * Open issues or pull requests of the checkout's remote repository: one list,
 * searched on the platform, that also takes a pasted link or number.
 */
export function RemoteWorkFields({
  kind, provider: checkoutProvider, listing, loading, error, problemId, selected, locked, query, onQuery, onSelect, onRemote, onRetry, repositoryName
}: {
  kind: RemoteWorkKind;
  /** The checkout's platform, which names things while the list loads. */
  provider: RemoteProvider;
  listing?: RemoteWorkListing;
  loading: boolean;
  /** The request itself failed; a platform problem arrives as `listing.unavailable`. */
  error?: string;
  /** The id of where the list says why it holds nothing, for the control it also holds to name. */
  problemId?: string;
  selected?: RemoteWorkSummary;
  locked: boolean;
  query: string;
  onQuery(value: string): void;
  onSelect(item: RemoteWorkSummary | undefined): void;
  onRemote(remote: RemoteRepositoryRef): void;
  /** Reads the list again; none where nothing can read it now, such as a runner that is away. */
  onRetry?(): void;
  repositoryName?: string;
}) {
  const list = useRef<ChoiceListHandle>(null);
  const existingButtonRef = useRef<HTMLButtonElement>(null);
  const provider = listing?.remote?.provider ?? checkoutProvider;
  const label = remoteWorkLabel(provider, kind);
  const items = listing?.items ?? [];
  const problem = error ?? listing?.unavailable?.message;
  const code = error ? 'FAILED' : listing?.unavailable?.code;
  // A query names another item or repository: searching again is the way out.
  const queryProblem = code === 'OTHER_REPOSITORY' || code === 'WRONG_KIND' || code === 'NOT_FOUND';
  const retryable = Boolean(problem && onRetry) && !queryProblem && code !== 'NO_REMOTE';
  // A problem no search can fix holds the field; a failed request may be the query's own, so the field stays open.
  const searchCannotHelp = code === 'NO_REMOTE' || code === 'SIGNED_OUT';
  // Picking another item swaps the existing task for the search, which takes the focus once it is back.
  useEffect(() => {
    if (selected?.existingTaskId) existingButtonRef.current?.focus();
    return () => { list.current?.focus(); };
  }, [selected?.existingTaskId]);

  if (selected?.existingTaskId) {
    return <div className="import-work__existing">
      <span className="import-work__existing-label"><Icon name="check" />This {label.toLowerCase()} already has a task</span>
      <strong>{selected.existingTaskTitle ?? 'Existing task'}</strong>
      <span className="import-work__meta">
        {selected.existingTaskPhase ? <span>{formatStatusValue(selected.existingTaskPhase)}</span> : null}
        <span>{repositoryName}</span>
      </span>
      <code>{selected.ref.repository.path}{formatRemoteWorkNumber(provider, kind, selected.ref.number)}</code>
      <div className="import-work__existing-actions">
        <button ref={existingButtonRef} type="submit" className="primary-button" disabled={locked}>Open existing task</button>
        <button type="button" className="outline-button" disabled={locked}
          onClick={() => onSelect(undefined)}>Pick another {label.toLowerCase()}</button>
      </div>
    </div>;
  }

  const repositories = listing?.repositories ?? [];
  const remote = listing?.remote;
  return <div className="field import-work__checkouts">
    <span className="field__header remote-work__header">
      <span>{label}</span>
      {remote && repositories.length > 1 ? (
        <ActionMenu look="chip" selection="single" side="bottom" align="end" label="Remote repository"
          disabled={locked} trigger={remote.path}
          items={repositories.map((option) => ({
            id: `${option.host}/${option.path}`,
            label: option.path,
            meta: option.remoteName,
            pressed: sameRemoteRepository(option, remote),
            onSelect: () => onRemote(option)
          }))} />
      ) : remote ? <small>{remote.path}</small> : null}
    </span>
    <div className="tm-choices">
      <ChoiceList ref={list} label={label} disabled={locked || searchCannotHelp} busy={loading} onChoose={(key) => onSelect(items.find((item) => keyOf(item) === key))}
        search={{ placeholder: 'Search or paste a link', query, onQuery }}
        empty={problem ? <span id={problemId} className="remote-work__problem" role="alert">
          <span>{problem}</span>
          {retryable ? <button type="button" className="ghost-button button--sm" disabled={locked} onClick={onRetry}>Retry</button> : null}
        </span> : loading ? `Loading ${label.toLowerCase()}s…` : query.trim() ? `No ${label.toLowerCase()} matches` : `No open ${label.toLowerCase()}s`}
        groups={[{ key: 'items', choices: problem ? [] : items.map((item) => {
          const number = formatRemoteWorkNumber(provider, kind, item.ref.number);
          const forkOwner = item.crossRepository ? item.headRepositoryPath?.split('/')[0] : undefined;
          const note = item.existingTaskId ? 'Has task' : item.draft ? 'Draft' : item.review ? REVIEW_WORDS[item.review] : item.crossRepository && !forkOwner ? 'Fork' : '';
          return {
            value: keyOf(item), before: `${number} `, label: item.title, spoken: `${number} ${item.title}${item.checks ? `, ${CHECK_WORDS[item.checks].toLowerCase()}` : ''}`,
            chosen: Boolean(selected && sameRemoteRepository(selected.ref.repository, item.ref.repository) && selected.ref.number === item.ref.number),
            ...(note ? { note } : {}), ...(!item.existingTaskId && !item.draft && item.review ? { noteTone: item.review === 'APPROVED' ? 'done' as const : 'blocked' as const } : {}),
            detail: <span className="remote-work__meta">
              {/* A fork's head reads as the platform writes it, owner:branch; that names the fork. */}
              {kind === 'PULL_REQUEST' && item.headRefName ? <span>{forkOwner ? `${forkOwner}:` : ''}{item.headRefName}</span> : null}
              {item.author ? <span>{item.author}</span> : null}
              {item.updatedAt ? <span>{formatShortAge(item.updatedAt)}</span> : null}
              {item.checks ? <span>{CHECK_WORDS[item.checks]}</span> : null}
            </span>
          };
        }) }]} />
    </div>
  </div>;
}

const CHECK_WORDS: Record<NonNullable<RemoteWorkSummary['checks']>, string> = {
  FAILING: 'Checks failed',
  PENDING: 'Checks pending',
  PASSING: 'Checks passed'
};
const REVIEW_WORDS: Record<NonNullable<RemoteWorkSummary['review']>, string> = {
  CHANGES_REQUESTED: 'Changes requested',
  APPROVED: 'Approved'
};
const keyOf = (item: RemoteWorkSummary) => `${item.ref.repository.path}#${item.ref.number}`;
